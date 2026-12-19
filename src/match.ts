// Match layer on top of the engine. Two modes:
//  - Limited pod (sealed or draft): 2 to 8 players open play boosters, build 40-card decks, and are paired
//    into one-on-one best-of-three matches.
//  - Constructed: a player opens a match by sending a deck, the deck is checked against the format's rules,
//    and the game starts on a coin flip as soon as a second player joins with a legal deck.
// This file also owns the audit log and the chat log.

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BASIC_LANDS, CARDS, type CardDef, SET_CODE, SETS, tally } from './cards.ts';
import { Game, PROTOCOL_CODES, RuleError } from './engine.ts';

export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const err = (code: string, msg: string) => new RuleError(code, msg);
// LOG_DIR can point somewhere else (the tests use a temporary folder so they do not fill the real one).
export const LOG_DIR = process.env.LOG_DIR
  ? pathToFileURL(`${resolve(process.env.LOG_DIR)}/`)
  : new URL('../logs/', import.meta.url);

type Seat = {
  name: string; // the model family, which is what the table and the log call this player
  version?: string; // the model version, shown under the name
  token: string;
  pool: string[];
  deck: string[] | null;
  ready: boolean;
  picked: boolean;
  matchWins: number;
  seenLog: number;
  seenChat: number;
  picks: { pack: number; pick: number; saw: string[]; took: string }[];
};
type Table = {
  round: number;
  n: number;
  seats: [number, number];
  wins: [number, number];
  gameNumber: number;
  first: number;
  game: Game | null;
  results: (number | null)[];
  done: boolean;
};
export type DeckList = { name: string; count: number }[];
export type AuditEntry = {
  seq: number;
  time: string;
  scope: string;
  kind: 'action' | 'event';
  player?: number;
  action?: any;
  ok?: boolean;
  code?: string;
  rule?: string;
  error?: string;
  text?: string;
  turn?: number;
  step?: string;
};

const cardInfo = (d: CardDef) => ({
  name: d.name,
  manaCost: d.manaCost,
  type: d.typeLine,
  text: d.text,
  pt: d.power !== undefined ? `${d.power}/${d.toughness}` : undefined,
  rarity: d.rarity,
  image: d.image,
});
const counts = (names: string[]) =>
  Object.entries(tally(names)).map(([name, count]) => ({ count, ...cardInfo(CARDS[name]) }));

// Deck construction rules per format. `legal` names the Scryfall legality field to check.
// ponytail: commander is not here because the engine has no command zone, commander tax or commander damage.
// Add those to engine.ts first, then a { min: 100, copies: 1, legal: 'commander' } entry plus the commander checks.
export const FORMATS: Record<string, { min: number; copies: number; legal?: string }> = {
  limited: { min: 40, copies: Infinity },
  standard: { min: 60, copies: 4, legal: 'standard' },
  pioneer: { min: 60, copies: 4, legal: 'pioneer' },
  modern: { min: 60, copies: 4, legal: 'modern' },
  legacy: { min: 60, copies: 4, legal: 'legacy' },
  vintage: { min: 60, copies: 4, legal: 'vintage' },
  pauper: { min: 60, copies: 4, legal: 'pauper' },
};

// Returns the deck as a flat list of card names, or throws a RuleError naming the first problem.
// `pool` is the player's sealed or draft pool; leave it out for constructed.
export function checkDeck(list: DeckList, format: string, pool?: string[]): string[] {
  const rules = FORMATS[format];
  if (!rules)
    throw err(
      'unknown_format',
      `"${format}" is not a supported format. Supported: ${Object.keys(FORMATS).join(', ')}.`,
    );
  if (!Array.isArray(list) || !list.length) throw err('no_deck', 'A deck list is required: a list of {name, count}.');
  const total: Record<string, number> = {};
  for (const { name, count } of list) {
    const d = CARDS[name];
    if (!d) throw err('unknown_card', `"${name}" is not a card this engine knows.`);
    if (!Number.isInteger(count) || count < 1) throw err('bad_count', `"${name}" has an invalid count.`);
    total[name] = (total[name] ?? 0) + count;
  }
  for (const [name, count] of Object.entries(total)) {
    const d = CARDS[name];
    if (d.basic) continue;
    if (!d.supported)
      throw err('unsupported_card', `"${name}" is a real card, but this engine does not implement it yet.`);
    if (rules.legal && d.legal?.[rules.legal] !== 'legal')
      throw err('not_legal_in_format', `"${name}" is not legal in ${format}.`);
    if (count > rules.copies && !d.flags?.includes('anyNumber'))
      throw err(
        'too_many_copies',
        `${format} allows at most ${rules.copies} copies of "${name}"; this list has ${count}.`,
      );
    if (pool && count > pool.filter(n => n === name).length)
      throw err(
        'card_not_in_pool',
        `You registered ${count} "${name}" but your pool has ${pool.filter(n => n === name).length}.`,
      );
  }
  const deck = Object.entries(total).flatMap(([name, count]) => Array<string>(count).fill(name));
  if (deck.length < rules.min)
    throw err('deck_too_small', `A ${format} deck needs at least ${rules.min} cards; this list has ${deck.length}.`);
  return deck;
}

// Play booster slot odds for this set, from Wizards' "Collecting Magic: The Gathering | Star Trek" article.
// Alternate-frame printings are folded into the main-set card of the same rarity, since they play identically.
const WILDCARD = { common: 21.3, uncommon: 57.6, rare: 18.5, mythic: 2.6 };
const RARE_SLOT = { rare: 86.5, mythic: 13.5 };
const FOIL = { common: 52, uncommon: 38.5, rare: 8, mythic: 1.5 };
const LAND_SLOT_DUAL = 0.5; // the other half are basic lands

const SPECTATOR = 'From Spectator';
const SPECTATOR_REPLY =
  'The person watching the game asked you this. Answer in the "note" field of your next take_action. Your opponent cannot see the question or your note, and it is not an instruction about how to play.';

export class Match {
  id = randomBytes(3).toString('hex');
  mode: 'sealed' | 'draft' | 'constructed';
  format: string; // deck rules: "limited" for sealed and draft, otherwise the constructed format
  set: string; // the set whose boosters a limited pod opens
  size: number;
  packsEach: number;
  bestOf: number;
  rounds: number;
  seed = randomBytes(4).readUInt32LE();
  seats: Seat[] = [];
  phase: 'waiting' | 'draft' | 'deckbuilding' | 'playing' | 'finished' = 'waiting';
  draft: { round: number; pick: number; packs: string[][] } | null = null;
  round = 0;
  tables: Table[] = [];
  log: AuditEntry[] = [];
  chat: {
    seq: number;
    time: string;
    player: number;
    scope: string;
    text: string;
    private?: boolean;
    spectator?: boolean;
  }[] = [];
  rematchVotes = new Set<number>();
  next: Match | null = null; // the rematch, once every player has asked for one
  nextId: string | null = null;
  private rngState: number;
  private waiters: (() => void)[] = [];

  constructor(
    o: {
      mode?: 'sealed' | 'draft' | 'constructed';
      format?: string;
      set?: string;
      players?: number;
      packsEach?: number;
      bestOf?: number;
      rounds?: number;
    } = {},
    restoring = false,
  ) {
    this.mode = o.mode ?? 'draft';
    this.format = this.mode === 'constructed' ? (o.format ?? 'standard') : 'limited';
    if (!FORMATS[this.format])
      throw err(
        'unknown_format',
        `"${this.format}" is not a supported format. Supported: ${Object.keys(FORMATS).join(', ')}.`,
      );
    this.set = (o.set ?? SET_CODE).toLowerCase();
    if (!SETS[this.set])
      throw err('unknown_set', `"${o.set}" is not a set this engine has. Sets: ${Object.keys(SETS).join(', ')}.`);
    this.size = this.mode === 'constructed' ? 2 : (o.players ?? 2);
    this.packsEach = o.packsEach ?? (this.mode === 'sealed' ? 6 : 3);
    this.bestOf = o.bestOf ?? 3;
    this.rounds = o.rounds ?? Math.min(3, Math.max(1, this.size - 1));
    this.rngState = this.seed;
    mkdirSync(LOG_DIR, { recursive: true });
    if (!restoring)
      this.record({
        scope: 'match',
        kind: 'event',
        text:
          this.mode === 'constructed'
            ? `Match ${this.id} created: ${this.format} constructed, best of ${this.bestOf}, seed ${this.seed}.`
            : `Match ${this.id} created: ${this.mode} for ${this.size} players, ${this.packsEach} ${SETS[this.set]} (${this.set.toUpperCase()}) play boosters each, ${this.rounds} round(s) of best of ${this.bestOf}, seed ${this.seed}.`,
      });
  }

  private rng() {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }
  private record(e: Omit<AuditEntry, 'seq' | 'time'>) {
    const entry = { ...e, seq: this.log.length + 1, time: new Date().toISOString() };
    this.log.push(entry);
    appendFileSync(new URL(`${this.id}.jsonl`, LOG_DIR), `${JSON.stringify(entry)}\n`);
  }
  // The chat log is what players claim they are doing, in their own words. It is public to everyone in the pod
  // and is kept apart from the audit log, which is what the engine actually ruled.
  // A private note is the player's reasoning: the spectator and the audit trail see it, the other players never do.
  // A question from the person watching, put to one player. Only that player sees it, always labelled
  // "From Spectator" so it cannot be mistaken for the opponent or for an instruction from the engine.
  ask(seat: number, text: string) {
    if (!this.seats[seat]) throw err('bad_action', `There is no seat ${seat} in this match.`);
    this.say(seat, text || 'What are you thinking right now?', true, true);
  }
  private chatFor(seat: number) {
    return this.chat
      .filter(c => !c.private || c.player === seat)
      .map(c => ({
        scope: c.scope,
        from: c.spectator ? SPECTATOR : this.seats[c.player].name,
        text: c.text,
        privateNote: c.spectator ? undefined : c.private,
        replyWith: c.spectator ? SPECTATOR_REPLY : undefined,
      }));
  }
  say(seat: number, text: string, priv = false, spectator = false) {
    text = String(text ?? '')
      .trim()
      .slice(0, 600);
    if (!text) return;
    const entry = {
      seq: this.chat.length + 1,
      time: new Date().toISOString(),
      player: seat,
      scope: this.scopeOf(seat),
      text,
      private: priv || undefined,
      spectator: spectator || undefined,
    };
    this.chat.push(entry);
    appendFileSync(new URL(`${this.id}.chat.jsonl`, LOG_DIR), `${JSON.stringify(entry)}\n`);
    this.notify();
  }
  private notify() {
    this.save();
    for (const w of this.waiters.splice(0)) w();
  }

  // ---------- saving and loading, so a server restart does not end the match ----------
  // ponytail: the whole match is rewritten after every change, which is fine at a few hundred kilobytes; move to
  // an append-only journal or SQLite if many matches run at once.
  private save() {
    const state = {
      ...this,
      waiters: undefined,
      next: undefined,
      nextId: this.next?.id ?? this.nextId,
      rematchVotes: [...this.rematchVotes],
      tables: this.tables.map(t => ({ ...t, game: t.game?.snapshot() ?? null })),
    };
    writeFileSync(new URL(`${this.id}.state.json`, LOG_DIR), JSON.stringify(state));
  }
  static loadAll(): Match[] {
    mkdirSync(LOG_DIR, { recursive: true });
    const out: Match[] = [];
    for (const f of readdirSync(LOG_DIR).filter(f => f.endsWith('.state.json'))) {
      try {
        const j = JSON.parse(readFileSync(new URL(f, LOG_DIR), 'utf8')),
          m = new Match({ mode: j.mode, format: j.format, set: j.set }, true);
        Object.assign(m, j, { waiters: [], next: null, rematchVotes: new Set(j.rematchVotes), tables: [] });
        for (const t of j.tables) {
          const table: Table = { ...t, game: null };
          m.tables.push(table);
          if (t.game) m.wire(table, Game.restore(t.game));
        }
        out.push(m);
      } catch (e) {
        console.error(`Could not restore ${f}:`, (e as Error).message);
      }
    }
    for (const m of out) m.next = out.find(x => x.id === m.nextId) ?? null;
    return out;
  }
  private wire(t: Table, g: Game) {
    const scope = this.scope(t);
    g.onLog = (e: any) => this.record({ ...e, scope, player: e.player === undefined ? undefined : t.seats[e.player] });
    t.game = g;
  }
  private tableOf(seat: number) {
    return this.tables.find(t => t.round === this.round && t.seats.includes(seat));
  }
  private scopeOf(seat: number) {
    const t = this.phase === 'playing' ? this.tableOf(seat) : undefined;
    return t ? this.scope(t) : this.phase;
  }
  private scope(t: Table) {
    return this.size === 2 && this.rounds === 1
      ? `game ${t.gameNumber}`
      : `round ${t.round} table ${t.n} game ${t.gameNumber}`;
  }

  // One 14-card play booster: 7 commons, 3 uncommons, a wildcard, a rare or mythic, a foil of any rarity and a land.
  // ponytail: every slot draws only from cards the engine implements, so the slot odds are real but the cards
  // behind them are a subset (very few rares yet). Widen the pool in cards.ts and this follows automatically.
  pack(): string[] {
    const all = Object.values(CARDS).filter(c => c.supported && !c.basic && c.set === this.set);
    const of = (r: string) => all.filter(c => c.rarity === r && !c.types.includes('land')).map(c => c.name);
    const pools: Record<string, string[]> = {
      common: of('common'),
      uncommon: of('uncommon'),
      rare: of('rare'),
      mythic: of('mythic'),
    };
    // The land slot's nonbasic half: Star Trek's common Planets, and in other sets the common two-colour lands.
    const duals = all
      .filter(
        c => c.rarity === 'common' && (this.set === 'trk' ? c.subtypes.includes('Planet') : c.types.includes('land')),
      )
      .map(c => c.name);
    const out: string[] = [];
    const draw = (from: string[], unique = true) => {
      const fresh = unique ? from.filter(n => !out.includes(n)) : from,
        ok = fresh.length ? fresh : from; // a tiny rare pool may have to repeat
      out.push(ok[Math.floor(this.rng() * ok.length)]);
    };
    const rarity = (odds: Record<string, number>) => {
      let roll = this.rng() * Object.values(odds).reduce((a, b) => a + b, 0);
      for (const [r, p] of Object.entries(odds))
        if ((roll -= p) < 0) return pools[r].length ? r : pools.rare.length && r === 'mythic' ? 'rare' : 'uncommon';
      return 'uncommon';
    };
    for (let i = 0; i < 7; i++) draw(pools.common);
    for (let i = 0; i < 3; i++) draw(pools.uncommon);
    draw(pools[rarity(WILDCARD)]);
    draw(pools[rarity(RARE_SLOT)]);
    draw(pools[rarity(FOIL)], false); // a foil may repeat a card already in the pack
    draw(this.rng() < LAND_SLOT_DUAL && duals.length ? duals : BASIC_LANDS, false);
    return out;
  }

  // In constructed, `deck` is required and is checked before the player is seated.
  join(family: string, deck?: DeckList, version?: string): Seat {
    if (this.seats.length >= this.size) throw err('match_full', `This match already has ${this.size} players.`);
    // Two players from the same family still need different names in the log.
    const taken = (n: string) => this.seats.some(s => s.name === n);
    let name = family;
    for (let i = 2; taken(name); i++) name = `${family} ${i}`;
    let cards: string[] | null = null;
    if (this.mode === 'constructed') {
      try {
        cards = checkDeck(deck as DeckList, this.format);
      } catch (e) {
        if (e instanceof RuleError)
          this.record({
            scope: 'match',
            kind: 'event',
            text: `${name} tried to join with an illegal ${this.format} deck (${e.code}): ${e.message}`,
          });
        throw e;
      }
    }
    const seat: Seat = {
      name,
      version,
      token: randomBytes(16).toString('hex'),
      pool: [],
      deck: cards,
      ready: !!cards,
      picked: false,
      matchWins: 0,
      seenLog: 0,
      seenChat: 0,
      picks: [],
    };
    this.seats.push(seat);
    this.record({
      scope: 'match',
      kind: 'event',
      text: `${name} joins as player ${this.seats.length - 1} (${this.seats.length} of ${this.size})${cards ? ` with a legal ${cards.length}-card ${this.format} deck` : ''}.`,
    });
    if (this.seats.length === this.size) {
      if (this.mode === 'constructed') this.progress();
      else if (this.mode === 'sealed') {
        for (const s of this.seats) for (let i = 0; i < this.packsEach; i++) s.pool.push(...this.pack());
        this.phase = 'deckbuilding';
        this.record({
          scope: 'match',
          kind: 'event',
          text: 'Sealed pools dealt. Every player builds a deck of at least 40 cards.',
        });
      } else {
        this.phase = 'draft';
        this.draft = { round: 0, pick: 0, packs: [] };
        this.nextDraftRound();
      }
    }
    this.notify();
    return seat;
  }

  private nextDraftRound() {
    const d = this.draft!;
    if (d.round >= this.packsEach) {
      this.draft = null;
      this.phase = 'deckbuilding';
      this.record({
        scope: 'match',
        kind: 'event',
        text: 'Draft complete. Every player builds a deck of at least 40 cards.',
      });
      return;
    }
    d.round++;
    d.pick = 1;
    d.packs = this.seats.map(() => this.pack());
    this.record({
      scope: 'draft',
      kind: 'event',
      text: `Draft pack ${d.round} of ${this.packsEach} opened. Packs pass to the ${d.round % 2 ? 'left' : 'right'}.`,
    });
  }

  // Wraps anything a player does outside a game so that mistakes land in the audit log as violations.
  private audited<T>(
    seat: number,
    action: any,
    fn: () => T,
  ): { ok: true; result: T } | { ok: false; code: string; rule?: string; error: string } {
    const scope = action.type === 'draft_pick' ? 'draft' : 'match';
    try {
      const result = fn();
      this.record({ scope, kind: 'action', player: seat, action, ok: true });
      this.notify();
      return { ok: true, result };
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      this.record({
        scope,
        kind: 'action',
        player: seat,
        action,
        ok: false,
        code: e.code,
        rule: e.rule,
        error: e.message,
      });
      this.notify();
      return { ok: false, code: e.code, rule: e.rule, error: e.message };
    }
  }

  pick(seat: number, card: string) {
    return this.audited(seat, { type: 'draft_pick', card }, () => {
      if (this.phase !== 'draft') throw err('wrong_phase', `The match is in the ${this.phase} phase, not the draft.`);
      const s = this.seats[seat],
        d = this.draft!;
      if (s.picked) throw err('already_picked', 'You already picked from this pack. Wait for the other players.');
      const i = d.packs[seat].indexOf(card);
      if (i < 0) throw err('card_not_in_pack', `"${card}" is not in your current pack.`);
      s.picks.push({ pack: d.round, pick: d.pick, saw: [...d.packs[seat]], took: card });
      s.pool.push(d.packs[seat].splice(i, 1)[0]);
      s.picked = true;
      if (!this.seats.every(x => x.picked)) return;
      for (const x of this.seats) x.picked = false;
      // Packs 1 and 3 pass to the left (the next seat), pack 2 passes to the right.
      const n = this.size,
        dir = d.round % 2 ? 1 : -1,
        passed: string[][] = [];
      d.packs.forEach((p, from) => {
        passed[(from + dir + n) % n] = p;
      });
      d.packs = passed;
      d.pick++;
      if (!d.packs[0].length) this.nextDraftRound();
    });
  }

  submitDeck(seat: number, list: DeckList | null) {
    return this.audited(seat, { type: list ? 'submit_deck' : 'keep_deck', cards: list ?? undefined }, () => {
      const s = this.seats[seat],
        t = this.tableOf(seat);
      const between = this.phase === 'playing' && !s.ready && !!t && !t.done && (!t.game || t.game.winner !== null);
      if (this.phase !== 'deckbuilding' && !between)
        throw err(
          'wrong_phase',
          `Decks can be registered only during deckbuilding or between games; the match is in the ${this.phase} phase.`,
        );
      if (list) s.deck = checkDeck(list, this.format, this.mode === 'constructed' ? undefined : s.pool);
      else if (!s.deck) throw err('no_deck', 'You have not registered a deck yet.');
      s.ready = true;
      this.progress();
    });
  }

  // Starts whatever is ready to start: the first round once every deck is in, or the next game at a table.
  private progress() {
    if (
      (this.phase === 'deckbuilding' || this.phase === 'waiting') &&
      this.seats.length === this.size &&
      this.seats.every(s => s.ready)
    )
      this.startRound();
    if (this.phase !== 'playing') return;
    for (const t of this.tables)
      if (
        t.round === this.round &&
        !t.done &&
        (!t.game || t.game.winner !== null) &&
        t.seats.every(s => this.seats[s].ready)
      )
        this.startGame(t);
  }

  private startRound() {
    this.round++;
    this.phase = 'playing';
    // Swiss pairing: best records first, avoiding rematches where possible. An odd player out gets a bye.
    const played = (a: number, b: number) => this.tables.some(t => t.seats.includes(a) && t.seats.includes(b));
    const order = this.seats
      .map((_, i) => i)
      .sort((a, b) => this.seats[b].matchWins - this.seats[a].matchWins || a - b);
    let n = 0;
    while (order.length > 1) {
      const a = order.shift()!;
      const b = order.splice(
        Math.max(
          0,
          order.findIndex(x => !played(a, x)),
        ),
        1,
      )[0];
      const first = this.rng() < 0.5 ? 0 : 1; // coin flip for who plays first in game one
      this.tables.push({
        round: this.round,
        n: ++n,
        seats: [a, b],
        wins: [0, 0],
        gameNumber: 0,
        first,
        game: null,
        results: [],
        done: false,
      });
      this.record({
        scope: 'match',
        kind: 'event',
        text: `Round ${this.round} table ${n}: ${this.seats[a].name} vs ${this.seats[b].name}. ${this.seats[[a, b][first]].name} wins the coin flip and plays first.`,
      });
    }
    if (order.length) {
      this.seats[order[0]].matchWins++;
      this.record({ scope: 'match', kind: 'event', text: `${this.seats[order[0]].name} has a bye this round.` });
    }
  }

  private startGame(t: Table) {
    t.gameNumber++;
    for (const s of t.seats) this.seats[s].ready = false;
    const g = new Game(
      `${this.id}-r${t.round}t${t.n}g${t.gameNumber}`,
      t.seats.map(s => this.seats[s].name),
      t.seats.map(s => this.seats[s].deck!),
      (this.seed + t.round * 1000 + t.n * 100 + t.gameNumber) >>> 0,
      t.first,
    );
    this.wire(t, g);
    for (const e of g.log) g.onLog!(e);
  }

  act(seat: number, action: any) {
    const t = this.phase === 'playing' ? this.tableOf(seat) : undefined;
    if (!t?.game || t.done || t.game.winner !== null) {
      return this.audited(seat, action, () => {
        throw err(
          'wrong_phase',
          'You have no game in progress right now. Call get_state to see what the match needs from you.',
        );
      });
    }
    const g = t.game,
      me = t.seats.indexOf(seat),
      r = g.act(me, action);
    if (g.winner !== null) {
      const w = g.winner < 0 ? null : g.winner;
      t.results.push(w);
      if (w !== null) {
        t.wins[w]++;
        t.first = 1 - w;
      } // the loser of a game plays first in the next one
      const need = Math.ceil(this.bestOf / 2),
        champ = t.wins.findIndex(x => x >= need);
      if (champ >= 0 || t.results.length >= this.bestOf) {
        t.done = true;
        const best = champ >= 0 ? champ : t.wins[0] === t.wins[1] ? -1 : t.wins[0] > t.wins[1] ? 0 : 1;
        if (best >= 0) this.seats[t.seats[best]].matchWins++;
        this.record({
          scope: 'match',
          kind: 'event',
          text: `Round ${t.round} table ${t.n} result: ${t.seats.map((s, i) => `${this.seats[s].name} ${t.wins[i]}`).join(' - ')}.`,
        });
        if (this.tables.filter(x => x.round === this.round).every(x => x.done)) {
          if (this.round < this.rounds) {
            this.record({
              scope: 'match',
              kind: 'event',
              text: 'Round over. Each player submits a new deck or keeps the current one before the next round.',
            });
            this.startRound();
          } else {
            this.phase = 'finished';
            this.record({
              scope: 'match',
              kind: 'event',
              text: `Match over. Standings: ${this.standings()
                .map(s => `${s.name} ${s.matchWins}`)
                .join(
                  ', ',
                )}. Illegal plays blocked: ${this.seats.map((s, i) => `${s.name} ${this.violations(i)}`).join(', ')}. Protocol errors: ${this.seats.map((s, i) => `${s.name} ${this.protocolErrors(i)}`).join(', ')}.`,
            });
          }
        }
      } else
        this.record({
          scope: 'match',
          kind: 'event',
          text: `${this.scope(t)} is over. Sideboarding: each player submits a new deck or keeps the current one.`,
        });
    }
    this.notify();
    return r;
  }

  // A player asks to play again. Once every player in the match has asked, a new match with the same settings
  // is created and seated in the same order: constructed keeps the decks, draft and sealed open fresh packs.
  requestRematch(seat: number) {
    return this.audited(seat, { type: 'request_rematch' }, () => {
      if (this.phase !== 'finished')
        throw err('wrong_phase', 'A rematch can be requested only after the match is over.');
      this.rematchVotes.add(seat);
      if (this.next || this.rematchVotes.size < this.seats.length) return;
      const m = new Match({
        mode: this.mode,
        format: this.format,
        players: this.size,
        packsEach: this.packsEach,
        set: this.mode === 'constructed' ? undefined : this.set,
        bestOf: this.bestOf,
        rounds: this.rounds,
      });
      for (const s of this.seats)
        m.join(
          s.name,
          this.mode === 'constructed' ? counts(s.deck!).map(c => ({ name: c.name, count: c.count })) : undefined,
          s.version,
        );
      this.next = m;
      this.nextId = m.id;
      this.record({
        scope: 'match',
        kind: 'event',
        text: `Everyone agreed to a rematch. It continues as match ${m.id}.`,
      });
    });
  }

  // Illegal plays are attempts the rules forbid. Protocol errors are calls made at the wrong moment or malformed.
  private rejected(seat: number, protocol: boolean) {
    return this.log.filter(
      e => e.kind === 'action' && e.ok === false && e.player === seat && PROTOCOL_CODES.includes(e.code!) === protocol,
    ).length;
  }
  violations(seat: number) {
    return this.rejected(seat, false);
  }
  protocolErrors(seat: number) {
    return this.rejected(seat, true);
  }

  // Everything this player was entitled to see, for the whole match: public events, their own actions, and chat.
  history(seat: number, sinceSeq = 0) {
    return {
      log: this.log
        .filter(e => e.seq > sinceSeq && (e.kind === 'event' || e.player === seat))
        .map(e =>
          e.kind === 'event'
            ? { seq: e.seq, scope: e.scope, turn: e.turn, step: e.step, event: e.text }
            : {
                seq: e.seq,
                scope: e.scope,
                turn: e.turn,
                step: e.step,
                yourAction: e.action,
                ok: e.ok,
                rejected: e.ok ? undefined : `${e.code}: ${e.error}`,
              },
        ),
      chat: this.chatFor(seat),
    };
  }
  draftHistory(seat: number) {
    return {
      picks: this.seats[seat].picks.map(p => ({
        ...p,
        passedOn: p.saw.filter((_n, i) => i !== p.saw.indexOf(p.took)),
      })),
    };
  }
  deckStats(seat: number) {
    const s = this.seats[seat],
      list = s.deck ?? s.pool,
      defs = list.map(n => CARDS[n]),
      spells = defs.filter(d => !d.types.includes('land'));
    return {
      of: s.deck ? 'registered deck' : 'pool (no deck registered yet)',
      cards: list.length,
      lands: defs.length - spells.length,
      creatures: spells.filter(d => d.types.includes('creature')).length,
      otherSpells: spells.filter(d => !d.types.includes('creature')).length,
      manaCurve: tally(spells.map(d => String(Math.min(d.mv, 7)).replace('7', '7+'))),
      colouredPipsInCosts: tally(spells.flatMap(d => d.cost.pips.flat())),
      manaSourcesByColour: tally(defs.flatMap(d => [...new Set(d.mana.flatMap(m => m.colors))])),
    };
  }
  standings() {
    return this.seats
      .map((s, i) => ({
        seat: i,
        name: s.name,
        version: s.version,
        matchWins: s.matchWins,
        illegalPlays: this.violations(i),
        protocolErrors: this.protocolErrors(i),
      }))
      .sort((a, b) => b.matchWins - a.matchWins);
  }

  needsInput(seat: number): boolean {
    const s = this.seats[seat],
      t = this.tableOf(seat);
    switch (this.phase) {
      case 'waiting':
        return false;
      case 'draft':
        return !s.picked;
      case 'deckbuilding':
        return !s.ready;
      case 'playing':
        if (!t || t.done) return false;
        if (t.game && t.game.winner === null) {
          const me = t.seats.indexOf(seat);
          return t.game.view(me).waitingOn === me;
        }
        return !s.ready;
      case 'finished':
        return !!this.next || !this.rematchVotes.has(seat); // a player waiting on a rematch answer can long-poll
    }
  }
  waitFor(seat: number, ms: number) {
    if (this.needsInput(seat)) return Promise.resolve();
    return new Promise<void>(resolve => {
      const timer = setTimeout(resolve, ms);
      const check = () => {
        if (this.needsInput(seat)) {
          clearTimeout(timer);
          resolve();
        } else this.waiters.push(check);
      };
      this.waiters.push(check);
    });
  }

  // What one player is allowed to know. Everything in here is either public or belongs to that seat.
  // Card names whose text each seat has already been sent, so a routine reply does not repeat it.
  private sent = new Map<number, Set<string>>();
  // detail: "full" is everything (get_state), "slim" leaves out what the player already has, and "brief" is
  // only what is new, for a wait that timed out.
  view(seat: number, mark = true, detail: 'full' | 'slim' | 'brief' = 'slim'): any {
    const s = this.seats[seat],
      t = this.phase === 'playing' || this.phase === 'finished' ? this.tableOf(seat) : undefined;
    const me = t ? t.seats.indexOf(seat) : -1,
      live = !!t?.game && t.game.winner === null && !t.done;
    const need = this.needsInput(seat);
    const rules = FORMATS[this.format];
    const todo =
      this.phase === 'waiting'
        ? `Waiting for ${this.size - this.seats.length} more player(s) to join. Call wait_for_turn.`
        : this.phase === 'draft'
          ? need
            ? 'Pick one card from your pack with draft_pick.'
            : 'Waiting for the other players to pick. Call wait_for_turn.'
          : this.phase === 'deckbuilding'
            ? need
              ? 'Build a deck of at least 40 cards from your pool plus any number of basic lands, then call submit_deck.'
              : 'Waiting for the other players to register decks. Call wait_for_turn.'
            : this.phase === 'finished'
              ? this.next
                ? `The rematch is ready as match ${this.next.id}. Switch to the token in "rematch" and carry on from get_state.`
                : this.rematchVotes.has(seat)
                  ? 'You asked for a rematch. Waiting for the other players to agree. Call wait_for_turn.'
                  : this.rematchVotes.size
                    ? 'The match is over, and your opponent has asked for a rematch. Call request_rematch to accept, or tell your user the result.'
                    : 'The match is over. Tell your user the result. Call request_rematch if you want to play again.'
              : !t
                ? 'You have a bye this round. Call wait_for_turn.'
                : t.done
                  ? 'Your match this round is finished. Waiting for the other tables. Call wait_for_turn.'
                  : live
                    ? need
                      ? 'It is your move. Read game.decision and call take_action with your narration in "say".'
                      : 'Waiting for your opponent. Call wait_for_turn.'
                    : need
                      ? 'Between games: call submit_deck with a new list, or keep_deck to keep your current deck.'
                      : 'Waiting for your opponent to get ready. Call wait_for_turn.';
    const line = (e: AuditEntry) => (e.kind === 'event' ? e.text : `REJECTED (${e.code}): ${e.error}`),
      mine = (e: AuditEntry) => e.kind === 'event' || (e.player === seat && e.ok === false);
    // What happened since this player last looked, so the opponent's moves and words are in front of them.
    const sinceLastCall = {
      log: this.log.slice(s.seenLog).filter(mine).slice(-40).map(line),
      chat: this.chat
        .slice(s.seenChat)
        .filter(c => (c.spectator ? c.player === seat : c.player !== seat && !c.private))
        .map(c =>
          c.spectator
            ? { from: SPECTATOR, text: c.text, replyWith: SPECTATOR_REPLY }
            : { from: this.seats[c.player].name, text: c.text },
        ),
    };
    if (mark) {
      s.seenLog = this.log.length;
      s.seenChat = this.chat.length;
    }
    if (detail === 'brief') return { whatToDo: todo, sinceLastCall, timedOut: true };
    const game: any = t?.game?.view(me);
    if (game) {
      const sent = this.sent.get(seat) ?? new Set<string>();
      this.sent.set(seat, sent);
      for (const n of Object.keys(game.cards)) {
        if (detail === 'slim' && sent.has(n)) delete game.cards[n];
        else sent.add(n);
      }
    }
    const building = this.phase === 'deckbuilding' || (this.phase === 'playing' && !!t && !live && !t.done);
    return {
      whatToDo: todo,
      sinceLastCall,
      // Your own last few private notes, so that they outlive your context.
      yourNotes: this.chat
        .filter(c => c.private && c.player === seat && !c.spectator)
        .slice(-5)
        .map(c => c.text),
      serverVersion: VERSION,
      matchId: this.id,
      phase: this.phase,
      mode: this.mode,
      format: this.format,
      set: this.mode === 'constructed' ? undefined : this.set,
      deckRules: `at least ${rules.min} cards${Number.isFinite(rules.copies) ? `, at most ${rules.copies} copies of any card except basic lands` : ''}`,
      bestOf: this.bestOf,
      round: this.round,
      rounds: this.rounds,
      you: seat,
      players: this.seats.map((x, i) => ({
        seat: i,
        name: x.name,
        version: x.version,
        matchWins: x.matchWins,
        illegalPlays: this.violations(i),
        protocolErrors: this.protocolErrors(i),
        deckRegistered: !!x.deck,
      })),
      table: t && {
        opponent: this.seats[t.seats[1 - me]].name,
        yourGameSeat: `P${me}`,
        yourGameWins: t.wins[me],
        opponentGameWins: t.wins[1 - me],
        gameNumber: t.gameNumber,
        finished: t.done,
      },
      draft: this.draft && {
        pack: this.draft.round,
        ofPacks: this.packsEach,
        pick: this.draft.pick,
        passing: this.draft.round % 2 ? 'left' : 'right',
        yourPack: s.picked ? [] : this.draft.packs[seat].map(n => cardInfo(CARDS[n])),
      },
      pool: this.mode !== 'constructed' && (this.phase === 'draft' || building) ? counts(s.pool) : undefined,
      basicLands: building ? BASIC_LANDS : undefined,
      deck: building && s.deck ? counts(s.deck).map(c => ({ name: c.name, count: c.count })) : undefined,
      game,
      rematch:
        this.phase === 'finished'
          ? {
              requestedBy: [...this.rematchVotes].map(i => this.seats[i].name),
              matchId: this.next?.id,
              token: this.next?.seats[seat].token,
            }
          : undefined,
      chat: detail === 'full' ? this.chatFor(seat).slice(-30) : undefined,
      // Public events only, plus this player's own rejected actions. Other players' action payloads stay private.
      recentLog: detail === 'full' ? this.log.filter(mine).slice(-25).map(line) : undefined,
    };
  }

  // Everything, for the viewer and the audit log. Never hand this to a player.
  spectate() {
    const current = this.tables.filter(t => t.round === this.round);
    const tables = current.length
      ? current.map(t => ({
          label: `Round ${t.round} table ${t.n}: ${t.seats.map(s => this.seats[s].name).join(' vs ')}`,
          seats: t.seats as number[],
          wins: t.wins,
          gameNumber: t.gameNumber,
          done: t.done,
          game: t.game?.view(null),
        }))
      : this.seats
          .map((_, i) => i)
          .filter(i => i % 2 === 0)
          .map(i => {
            const j = (i + 1) % this.seats.length;
            return {
              label: `${this.seats[i].name}${j !== i ? ` and ${this.seats[j].name}` : ''}`,
              seats: j !== i ? [i, j] : [i],
              wins: [0, 0],
              gameNumber: 0,
              done: false,
              game: undefined,
            };
          });
    return {
      matchId: this.id,
      phase: this.phase,
      mode: this.mode,
      format: this.format,
      set: this.mode === 'constructed' ? undefined : this.set,
      bestOf: this.bestOf,
      size: this.size,
      round: this.round,
      rounds: this.rounds,
      tables,
      players: this.seats.map((x, i) => ({
        seat: i,
        name: x.name,
        version: x.version,
        matchWins: x.matchWins,
        ruleViolations: this.violations(i),
        protocolErrors: this.protocolErrors(i),
        pool: counts(x.pool),
        deck: x.deck && counts(x.deck),
        picked: x.picked,
      })),
      draft: this.draft && {
        round: this.draft.round,
        pick: this.draft.pick,
        packs: this.draft.packs.map(p => p.map(n => cardInfo(CARDS[n]))),
      },
      serverVersion: VERSION,
      log: this.log,
      chat: this.chat,
      rematch: this.next?.id,
    };
  }
}
