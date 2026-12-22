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
import { BASIC_LANDS, CARDS, type CardDef, tally } from './cards.ts';
import { Game, PROTOCOL_CODES, RuleError } from './engine.ts';
import { SET_CODE, SETS, setsFor, useSets } from './sets.ts';

export const VERSION: string = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

const err = (code: string, msg: string) => new RuleError(code, msg);
/**
 * LOG_DIR can point somewhere else (the tests use a temporary folder so they do not fill the real one).
 */
export const LOG_DIR = process.env.LOG_DIR
  ? pathToFileURL(`${resolve(process.env.LOG_DIR)}/`)
  : new URL('../logs/', import.meta.url);

interface Seat {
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
}
interface Table {
  round: number;
  n: number;
  seats: [number, number];
  wins: [number, number];
  gameNumber: number;
  first: number;
  game: Game | null;
  results: (number | null)[];
  done: boolean;
}
export type DeckList = { name: string; count: number }[];
export interface AuditEntry {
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
}

const cardInfo = (cardDef: CardDef) => ({
  name: cardDef.name,
  manaCost: cardDef.manaCost,
  type: cardDef.typeLine,
  text: cardDef.text,
  pt: cardDef.power !== undefined ? `${cardDef.power}/${cardDef.toughness}` : undefined,
  rarity: cardDef.rarity,
  image: cardDef.image,
});
const counts = (names: string[]) =>
  Object.entries(tally(names)).map(([name, count]) => ({ count, ...cardInfo(CARDS[name]) }));

/**
 * Deck construction rules per format. `legal` names the Scryfall legality field to check.
 * ponytail: commander is not here because the engine has no command zone, commander tax or commander damage.
 * Add those to engine.ts first, then a { min: 100, copies: 1, legal: 'commander' } entry plus the commander checks.
 */
export const FORMATS: Record<string, { min: number; copies: number; legal?: string }> = {
  limited: { min: 40, copies: Infinity },
  standard: { min: 60, copies: 4, legal: 'standard' },
  pioneer: { min: 60, copies: 4, legal: 'pioneer' },
  modern: { min: 60, copies: 4, legal: 'modern' },
  legacy: { min: 60, copies: 4, legal: 'legacy' },
  vintage: { min: 60, copies: 4, legal: 'vintage' },
  pauper: { min: 60, copies: 4, legal: 'pauper' },
};

/**
 * Returns the deck as a flat list of card names, or throws a RuleError naming the first problem.
 * `pool` is the player's sealed or draft pool; leave it out for constructed.
 * Decklists usually name a card with two faces by its front face alone; the engine knows it by both names.
 * ponytail: a linear scan of the card names, once per deck entry that is not a full name.
 */
export function fullName(name: string) {
  if (CARDS[name]) {
    return name;
  }
  return Object.keys(CARDS).find(key => key.startsWith(`${name} // `)) ?? name;
}
export function checkDeck(list: DeckList, format: string, pool?: string[]): string[] {
  const rules = FORMATS[format];
  if (!rules) {
    throw err(
      'unknown_format',
      `"${format}" is not a supported format. Supported: ${Object.keys(FORMATS).join(', ')}.`,
    );
  }
  if (!Array.isArray(list) || !list.length) {
    throw err('no_deck', 'A deck list is required: a list of {name, count}.');
  }
  const total: Record<string, number> = {};
  for (const entry of list) {
    const name = fullName(entry.name);
    const { count } = entry;
    const cardDef = CARDS[name];
    if (!cardDef) {
      throw err('unknown_card', `"${name}" is not a card this engine knows.`);
    }
    if (!Number.isInteger(count) || count < 1) {
      throw err('bad_count', `"${name}" has an invalid count.`);
    }
    total[name] = (total[name] ?? 0) + count;
  }
  for (const [name, count] of Object.entries(total)) {
    const cardDef = CARDS[name];
    if (cardDef.basic) {
      continue;
    }
    if (!cardDef.supported) {
      throw err('unsupported_card', `"${name}" is a real card, but this engine does not implement it yet.`);
    }
    if (rules.legal && cardDef.legal?.[rules.legal] !== 'legal') {
      throw err('not_legal_in_format', `"${name}" is not legal in ${format}.`);
    }
    if (count > rules.copies && !cardDef.flags?.includes('anyNumber')) {
      throw err(
        'too_many_copies',
        `${format} allows at most ${rules.copies} copies of "${name}"; this list has ${count}.`,
      );
    }
    if (pool && count > pool.filter(n => n === name).length) {
      throw err(
        'card_not_in_pool',
        `You registered ${count} "${name}" but your pool has ${pool.filter(n => n === name).length}.`,
      );
    }
  }
  const deck = Object.entries(total).flatMap(([name, count]) => Array<string>(count).fill(name));
  if (deck.length < rules.min) {
    throw err('deck_too_small', `A ${format} deck needs at least ${rules.min} cards; this list has ${deck.length}.`);
  }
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
    options: {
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
    this.mode = options.mode ?? 'draft';
    this.format = this.mode === 'constructed' ? (options.format ?? 'standard') : 'limited';
    if (!FORMATS[this.format]) {
      throw err(
        'unknown_format',
        `"${this.format}" is not a supported format. Supported: ${Object.keys(FORMATS).join(', ')}.`,
      );
    }
    this.set = (options.set ?? SET_CODE).toLowerCase();
    if (!SETS[this.set]) {
      throw err('unknown_set', `"${options.set}" is not a set this engine has. Sets: ${Object.keys(SETS).join(', ')}.`);
    }
    this.size = this.mode === 'constructed' ? 2 : (options.players ?? 2);
    this.packsEach = options.packsEach ?? (this.mode === 'sealed' ? 6 : 3);
    this.bestOf = options.bestOf ?? 3;
    this.rounds = options.rounds ?? Math.min(3, Math.max(1, this.size - 1));
    this.rngState = this.seed;
    mkdirSync(LOG_DIR, { recursive: true });
    if (!restoring) {
      this.record({
        scope: 'match',
        kind: 'event',
        text:
          this.mode === 'constructed'
            ? `Match ${this.id} created: ${this.format} constructed, best of ${this.bestOf}, seed ${this.seed}.`
            : `Match ${this.id} created: ${this.mode} for ${this.size} players, ${this.packsEach} ${SETS[this.set]} (${this.set.toUpperCase()}) play boosters each, ${this.rounds} round(s) of best of ${this.bestOf}, seed ${this.seed}.`,
      });
    }
  }

  private rng() {
    // The state is always a whole number below 2^32, so the remainder is the same wrap-around a 32-bit register gives.
    this.rngState = (this.rngState * 1664525 + 1013904223) % 4294967296;
    return this.rngState / 4294967296;
  }
  private record(logged: Omit<AuditEntry, 'seq' | 'time'>) {
    const entry = { ...logged, seq: this.log.length + 1, time: new Date().toISOString() };
    this.log.push(entry);
    appendFileSync(new URL(`${this.id}.jsonl`, LOG_DIR), `${JSON.stringify(entry)}\n`);
  }
  /**
   * The chat log is what players claim they are doing, in their own words. It is public to everyone in the pod
   * and is kept apart from the audit log, which is what the engine actually ruled.
   * A private note is the player's reasoning: the spectator and the audit trail see it, the other players never do.
   * A question from the person watching, put to one player. Only that player sees it, always labelled
   * "From Spectator" so it cannot be mistaken for the opponent or for an instruction from the engine.
   */
  ask(seat: number, text: string) {
    if (!this.seats[seat]) {
      throw err('bad_action', `There is no seat ${seat} in this match.`);
    }
    this.say(seat, text || 'What are you thinking right now?', true, true);
  }
  private chatFor(seat: number) {
    return this.chat
      .filter(chat => !chat.private || chat.player === seat)
      .map(chat => ({
        scope: chat.scope,
        from: chat.spectator ? SPECTATOR : this.seats[chat.player].name,
        text: chat.text,
        privateNote: chat.spectator ? undefined : chat.private,
        replyWith: chat.spectator ? SPECTATOR_REPLY : undefined,
      }));
  }
  say(seat: number, text: string, priv = false, spectator = false) {
    const trimmed = String(text ?? '')
      .trim()
      .slice(0, 600);
    if (!trimmed) {
      return;
    }
    const entry = {
      seq: this.chat.length + 1,
      time: new Date().toISOString(),
      player: seat,
      scope: this.scopeOf(seat),
      text: trimmed,
      private: priv || undefined,
      spectator: spectator || undefined,
    };
    this.chat.push(entry);
    appendFileSync(new URL(`${this.id}.chat.jsonl`, LOG_DIR), `${JSON.stringify(entry)}\n`);
    this.notify();
  }
  private notify() {
    this.save();
    for (const wake of this.waiters.splice(0)) {
      wake();
    }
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
      tables: this.tables.map(table => ({ ...table, game: table.game?.snapshot() ?? null })),
    };
    writeFileSync(new URL(`${this.id}.state.json`, LOG_DIR), JSON.stringify(state));
  }
  /**
   * Restores the matches saved on disk, loading the sets each one plays with first.
   */
  static async loadAll(): Promise<Match[]> {
    mkdirSync(LOG_DIR, { recursive: true });
    const out: Match[] = [];
    for (const file of readdirSync(LOG_DIR).filter(name => name.endsWith('.state.json'))) {
      try {
        const j = JSON.parse(readFileSync(new URL(file, LOG_DIR), 'utf8'));
        await useSets(setsFor(j.mode, j.set));
        const match = new Match({ mode: j.mode, format: j.format, set: j.set }, true);
        Object.assign(match, j, { waiters: [], next: null, rematchVotes: new Set(j.rematchVotes), tables: [] });
        for (const saved of j.tables) {
          const table: Table = { ...saved, game: null };
          match.tables.push(table);
          if (saved.game) {
            match.wire(table, Game.restore(saved.game));
          }
        }
        out.push(match);
      } catch (error) {
        console.error(`Could not restore ${file}:`, (error as Error).message);
      }
    }
    for (const match of out) {
      match.next = out.find(x => x.id === match.nextId) ?? null;
    }
    return out;
  }
  private wire(table: Table, game: Game) {
    const scope = this.scope(table);
    game.onLog = (entry: any) =>
      this.record({ ...entry, scope, player: entry.player === undefined ? undefined : table.seats[entry.player] });
    table.game = game;
  }
  private tableOf(seat: number) {
    return this.tables.find(table => table.round === this.round && table.seats.includes(seat));
  }
  private scopeOf(seat: number) {
    const table = this.phase === 'playing' ? this.tableOf(seat) : undefined;
    return table ? this.scope(table) : this.phase;
  }
  private scope(table: Table) {
    return this.size === 2 && this.rounds === 1
      ? `game ${table.gameNumber}`
      : `round ${table.round} table ${table.n} game ${table.gameNumber}`;
  }

  /**
   * One 14-card play booster: 7 commons, 3 uncommons, a wildcard, a rare or mythic, a foil of any rarity and a land.
   * ponytail: every slot draws only from cards the engine implements, so the slot odds are real but the cards
   * behind them are a subset (very few rares yet). Widen the pool in cards.ts and this follows automatically.
   */
  pack(): string[] {
    const all = Object.values(CARDS).filter(cardDef => cardDef.supported && !cardDef.basic && cardDef.set === this.set);
    const of = (rarity: string) =>
      all.filter(cardDef => cardDef.rarity === rarity && !cardDef.types.includes('land')).map(cardDef => cardDef.name);
    const pools: Record<string, string[]> = {
      common: of('common'),
      uncommon: of('uncommon'),
      rare: of('rare'),
      mythic: of('mythic'),
    };
    // The land slot's nonbasic half: Star Trek's common Planets, and in other sets the common two-colour lands.
    const duals = all
      .filter(
        cardDef =>
          cardDef.rarity === 'common' &&
          (this.set === 'trk' ? cardDef.subtypes.includes('Planet') : cardDef.types.includes('land')),
      )
      .map(cardDef => cardDef.name);
    const out: string[] = [];
    const draw = (from: string[], unique = true) => {
      const fresh = unique ? from.filter(n => !out.includes(n)) : from;
      const ok = fresh.length ? fresh : from; // a tiny rare pool may have to repeat
      out.push(ok[Math.floor(this.rng() * ok.length)]);
    };
    const rarity = (odds: Record<string, number>) => {
      let roll = this.rng() * Object.values(odds).reduce((first, second) => first + second, 0);
      for (const [slot, chance] of Object.entries(odds)) {
        roll -= chance;
        if (roll < 0) {
          if (pools[slot].length) {
            return slot;
          }
          return pools.rare.length && slot === 'mythic' ? 'rare' : 'uncommon';
        }
      }
      return 'uncommon';
    };
    for (let i = 0; i < 7; i += 1) {
      draw(pools.common);
    }
    for (let i = 0; i < 3; i += 1) {
      draw(pools.uncommon);
    }
    draw(pools[rarity(WILDCARD)]);
    draw(pools[rarity(RARE_SLOT)]);
    draw(pools[rarity(FOIL)], false); // a foil may repeat a card already in the pack
    draw(this.rng() < LAND_SLOT_DUAL && duals.length ? duals : BASIC_LANDS, false);
    return out;
  }

  /**
   * In constructed, `deck` is required and is checked before the player is seated.
   */
  join(family: string, deck?: DeckList, version?: string): Seat {
    if (this.seats.length >= this.size) {
      throw err('match_full', `This match already has ${this.size} players.`);
    }
    // Two players from the same family still need different names in the log.
    const taken = (n: string) => this.seats.some(seat => seat.name === n);
    let name = family;
    for (let i = 2; taken(name); i += 1) {
      name = `${family} ${i}`;
    }
    let cards: string[] | null = null;
    if (this.mode === 'constructed') {
      try {
        cards = checkDeck(deck as DeckList, this.format);
      } catch (error) {
        if (error instanceof RuleError) {
          this.record({
            scope: 'match',
            kind: 'event',
            text: `${name} tried to join with an illegal ${this.format} deck (${error.code}): ${error.message}`,
          });
        }
        throw error;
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
      if (this.mode === 'constructed') {
        this.progress();
      } else if (this.mode === 'sealed') {
        for (const seated of this.seats) {
          for (let i = 0; i < this.packsEach; i += 1) {
            seated.pool.push(...this.pack());
          }
        }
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
    const draft = this.draft!;
    if (draft.round >= this.packsEach) {
      this.draft = null;
      this.phase = 'deckbuilding';
      this.record({
        scope: 'match',
        kind: 'event',
        text: 'Draft complete. Every player builds a deck of at least 40 cards.',
      });
      return;
    }
    draft.round += 1;
    draft.pick = 1;
    draft.packs = this.seats.map(() => this.pack());
    this.record({
      scope: 'draft',
      kind: 'event',
      text: `Draft pack ${draft.round} of ${this.packsEach} opened. Packs pass to the ${draft.round % 2 ? 'left' : 'right'}.`,
    });
  }

  /**
   * Wraps anything a player does outside a game so that mistakes land in the audit log as violations.
   */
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
    } catch (error) {
      if (!(error instanceof RuleError)) {
        throw error;
      }
      this.record({
        scope,
        kind: 'action',
        player: seat,
        action,
        ok: false,
        code: error.code,
        rule: error.rule,
        error: error.message,
      });
      this.notify();
      return { ok: false, code: error.code, rule: error.rule, error: error.message };
    }
  }

  pick(seat: number, card: string) {
    return this.audited(seat, { type: 'draft_pick', card }, () => {
      if (this.phase !== 'draft') {
        throw err('wrong_phase', `The match is in the ${this.phase} phase, not the draft.`);
      }
      const seated = this.seats[seat];
      const draft = this.draft!;
      if (seated.picked) {
        throw err('already_picked', 'You already picked from this pack. Wait for the other players.');
      }
      const i = draft.packs[seat].indexOf(card);
      if (i < 0) {
        throw err('card_not_in_pack', `"${card}" is not in your current pack.`);
      }
      seated.picks.push({ pack: draft.round, pick: draft.pick, saw: [...draft.packs[seat]], took: card });
      seated.pool.push(draft.packs[seat].splice(i, 1)[0]);
      seated.picked = true;
      if (!this.seats.every(x => x.picked)) {
        return;
      }
      for (const x of this.seats) {
        x.picked = false;
      }
      // Packs 1 and 3 pass to the left (the next seat), pack 2 passes to the right.
      const n = this.size;
      const dir = draft.round % 2 ? 1 : -1;
      const passed: string[][] = [];
      draft.packs.forEach((pack, from) => {
        passed[(from + dir + n) % n] = pack;
      });
      draft.packs = passed;
      draft.pick += 1;
      if (!draft.packs[0].length) {
        this.nextDraftRound();
      }
    });
  }

  submitDeck(seat: number, list: DeckList | null) {
    return this.audited(seat, { type: list ? 'submit_deck' : 'keep_deck', cards: list ?? undefined }, () => {
      const seated = this.seats[seat];
      const table = this.tableOf(seat);
      const between =
        this.phase === 'playing' &&
        !seated.ready &&
        !!table &&
        !table.done &&
        (!table.game || table.game.winner !== null);
      if (this.phase !== 'deckbuilding' && !between) {
        throw err(
          'wrong_phase',
          `Decks can be registered only during deckbuilding or between games; the match is in the ${this.phase} phase.`,
        );
      }
      if (list) {
        seated.deck = checkDeck(list, this.format, this.mode === 'constructed' ? undefined : seated.pool);
      } else if (!seated.deck) {
        throw err('no_deck', 'You have not registered a deck yet.');
      }
      seated.ready = true;
      this.progress();
    });
  }

  /**
   * Starts whatever is ready to start: the first round once every deck is in, or the next game at a table.
   */
  private progress() {
    if (
      (this.phase === 'deckbuilding' || this.phase === 'waiting') &&
      this.seats.length === this.size &&
      this.seats.every(seat => seat.ready)
    ) {
      this.startRound();
    }
    if (this.phase !== 'playing') {
      return;
    }
    for (const table of this.tables) {
      if (
        table.round === this.round &&
        !table.done &&
        (!table.game || table.game.winner !== null) &&
        table.seats.every(seatIndex => this.seats[seatIndex].ready)
      ) {
        this.startGame(table);
      }
    }
  }

  private startRound() {
    this.round += 1;
    this.phase = 'playing';
    // Swiss pairing: best records first, avoiding rematches where possible. An odd player out gets a bye.
    const played = (first: number, second: number) =>
      this.tables.some(table => table.seats.includes(first) && table.seats.includes(second));
    const order = this.seats
      .map((_, i) => i)
      .sort((first, second) => this.seats[second].matchWins - this.seats[first].matchWins || first - second);
    let n = 0;
    while (order.length > 1) {
      const firstSeat = order.shift()!;
      const second = order.splice(
        Math.max(
          0,
          order.findIndex(x => !played(firstSeat, x)),
        ),
        1,
      )[0];
      const first = this.rng() < 0.5 ? 0 : 1; // coin flip for who plays first in game one
      n += 1;
      this.tables.push({
        round: this.round,
        n,
        seats: [firstSeat, second],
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
        text: `Round ${this.round} table ${n}: ${this.seats[firstSeat].name} vs ${this.seats[second].name}. ${this.seats[[firstSeat, second][first]].name} wins the coin flip and plays first.`,
      });
    }
    if (order.length) {
      this.seats[order[0]].matchWins += 1;
      this.record({ scope: 'match', kind: 'event', text: `${this.seats[order[0]].name} has a bye this round.` });
    }
  }

  private startGame(table: Table) {
    table.gameNumber += 1;
    for (const seatIndex of table.seats) {
      this.seats[seatIndex].ready = false;
    }
    const game = new Game(
      `${this.id}-r${table.round}t${table.n}g${table.gameNumber}`,
      table.seats.map(seatIndex => this.seats[seatIndex].name),
      table.seats.map(seatIndex => this.seats[seatIndex].deck!),
      (this.seed + table.round * 1000 + table.n * 100 + table.gameNumber) % 4294967296, // kept below 2^32
      table.first,
      // In limited, the cards of a player's pool that they left out of their deck are their sideboard.
      table.seats.map(seatIndex => {
        const side = [...this.seats[seatIndex].pool];
        for (const n of this.seats[seatIndex].deck!) {
          if (side.includes(n)) {
            side.splice(side.indexOf(n), 1);
          }
        }
        return side;
      }),
    );
    this.wire(table, game);
    for (const entry of game.log) {
      game.onLog!(entry);
    }
  }

  act(seat: number, action: any) {
    const table = this.phase === 'playing' ? this.tableOf(seat) : undefined;
    if (!table?.game || table.done || table.game.winner !== null) {
      return this.audited(seat, action, () => {
        throw err(
          'wrong_phase',
          'You have no game in progress right now. Call get_state to see what the match needs from you.',
        );
      });
    }
    const { game } = table;
    const me = table.seats.indexOf(seat);
    const result = game.act(me, action);
    if (game.winner !== null) {
      const winner = game.winner < 0 ? null : game.winner;
      table.results.push(winner);
      if (winner !== null) {
        table.wins[winner] += 1;
        table.first = 1 - winner;
      } // the loser of a game plays first in the next one
      const need = Math.ceil(this.bestOf / 2);
      const champ = table.wins.findIndex(x => x >= need);
      if (champ >= 0 || table.results.length >= this.bestOf) {
        table.done = true;
        // Whoever reached the wins needed takes the match; if the games ran out first, the player ahead does,
        // and -1 means it ended level.
        let best = champ;
        if (champ < 0) {
          if (table.wins[0] === table.wins[1]) {
            best = -1;
          } else {
            best = table.wins[0] > table.wins[1] ? 0 : 1;
          }
        }
        if (best >= 0) {
          this.seats[table.seats[best]].matchWins += 1;
        }
        this.record({
          scope: 'match',
          kind: 'event',
          text: `Round ${table.round} table ${table.n} result: ${table.seats.map((seatIndex, i) => `${this.seats[seatIndex].name} ${table.wins[i]}`).join(' - ')}.`,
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
                .map(standing => `${standing.name} ${standing.matchWins}`)
                .join(
                  ', ',
                )}. Illegal plays blocked: ${this.seats.map((seated, i) => `${seated.name} ${this.violations(i)}`).join(', ')}. Protocol errors: ${this.seats.map((seated, i) => `${seated.name} ${this.protocolErrors(i)}`).join(', ')}.`,
            });
          }
        }
      } else {
        this.record({
          scope: 'match',
          kind: 'event',
          text: `${this.scope(table)} is over. Sideboarding: each player submits a new deck or keeps the current one.`,
        });
      }
    }
    this.notify();
    return result;
  }

  /**
   * A player asks to play again. Once every player in the match has asked, a new match with the same settings
   * is created and seated in the same order: constructed keeps the decks, draft and sealed open fresh packs.
   */
  requestRematch(seat: number) {
    return this.audited(seat, { type: 'request_rematch' }, () => {
      if (this.phase !== 'finished') {
        throw err('wrong_phase', 'A rematch can be requested only after the match is over.');
      }
      this.rematchVotes.add(seat);
      if (this.next || this.rematchVotes.size < this.seats.length) {
        return;
      }
      const match = new Match({
        mode: this.mode,
        format: this.format,
        players: this.size,
        packsEach: this.packsEach,
        set: this.mode === 'constructed' ? undefined : this.set,
        bestOf: this.bestOf,
        rounds: this.rounds,
      });
      for (const seated of this.seats) {
        match.join(
          seated.name,
          this.mode === 'constructed'
            ? counts(seated.deck!).map(entry => ({ name: entry.name, count: entry.count }))
            : undefined,
          seated.version,
        );
      }
      this.next = match;
      this.nextId = match.id;
      this.record({
        scope: 'match',
        kind: 'event',
        text: `Everyone agreed to a rematch. It continues as match ${match.id}.`,
      });
    });
  }

  /**
   * Illegal plays are attempts the rules forbid. Protocol errors are calls made at the wrong moment or malformed.
   */
  private rejected(seat: number, protocol: boolean) {
    return this.log.filter(
      entry =>
        entry.kind === 'action' &&
        entry.ok === false &&
        entry.player === seat &&
        PROTOCOL_CODES.includes(entry.code!) === protocol,
    ).length;
  }
  violations(seat: number) {
    return this.rejected(seat, false);
  }
  protocolErrors(seat: number) {
    return this.rejected(seat, true);
  }

  /**
   * Everything this player was entitled to see, for the whole match: public events, their own actions, and chat.
   */
  history(seat: number, sinceSeq = 0) {
    return {
      log: this.log
        .filter(entry => entry.seq > sinceSeq && (entry.kind === 'event' || entry.player === seat))
        .map(entry =>
          entry.kind === 'event'
            ? { seq: entry.seq, scope: entry.scope, turn: entry.turn, step: entry.step, event: entry.text }
            : {
                seq: entry.seq,
                scope: entry.scope,
                turn: entry.turn,
                step: entry.step,
                yourAction: entry.action,
                ok: entry.ok,
                rejected: entry.ok ? undefined : `${entry.code}: ${entry.error}`,
              },
        ),
      chat: this.chatFor(seat),
    };
  }
  /**
   * A summary of every finished game, from public events only, so any player or organiser may read it: who played
   * first, who won, how many turns it took, the mulligans and the cards each player cast.
   */
  report() {
    // ponytail: card names are matched longest first against the cast events, a scan of every name per cast.
    const cardNames = Object.keys(CARDS).sort((first, second) => second.length - first.length);
    const games = this.tables.flatMap(table =>
      table.results.map((winner, index) => {
        const gameNumber = index + 1;
        const scope =
          this.size === 2 && this.rounds === 1
            ? `game ${gameNumber}`
            : `round ${table.round} table ${table.n} game ${gameNumber}`;
        const names = table.seats.map(seatIndex => this.seats[seatIndex].name);
        const events = this.log.filter(entry => entry.scope === scope && entry.kind === 'event' && entry.text);
        const turns = events.map(entry => /^Turn (\d+): (.+)\.$/.exec(entry.text!)).filter(Boolean);
        const cast = names.map(name => {
          const times: Record<string, number> = {};
          for (const entry of events) {
            if (!entry.text!.startsWith(`${name} casts `)) {
              continue;
            }
            const rest = entry.text!.slice(name.length + 7);
            const card = cardNames.find(text => rest.startsWith(text));
            if (card) {
              times[card] = (times[card] ?? 0) + 1;
            }
          }
          return times;
        });
        return {
          game: scope,
          players: names,
          first: turns[0]?.[2] ?? null,
          winner: winner === null ? null : names[winner],
          turns: Math.max(0, ...turns.map(match => Number(match![1]))),
          mulligans: names.map(
            name => events.filter(entry => entry.text!.startsWith(`${name} takes a mulligan`)).length,
          ),
          cast,
        };
      }),
    );
    return { matchId: this.id, phase: this.phase, bestOf: this.bestOf, standings: this.standings(), games };
  }
  draftHistory(seat: number) {
    return {
      picks: this.seats[seat].picks.map(pick => ({
        ...pick,
        passedOn: pick.saw.filter((_, i) => i !== pick.saw.indexOf(pick.took)),
      })),
    };
  }
  deckStats(seat: number) {
    const seated = this.seats[seat];
    const list = seated.deck ?? seated.pool;
    const defs = list.map(n => CARDS[n]);
    const spells = defs.filter(cardDef => !cardDef.types.includes('land'));
    return {
      of: seated.deck ? 'registered deck' : 'pool (no deck registered yet)',
      cards: list.length,
      lands: defs.length - spells.length,
      creatures: spells.filter(cardDef => cardDef.types.includes('creature')).length,
      otherSpells: spells.filter(cardDef => !cardDef.types.includes('creature')).length,
      manaCurve: tally(spells.map(cardDef => String(Math.min(cardDef.mv, 7)).replace('7', '7+'))),
      colouredPipsInCosts: tally(spells.flatMap(cardDef => cardDef.cost.pips.flat())),
      manaSourcesByColour: tally(defs.flatMap(cardDef => [...new Set(cardDef.mana.flatMap(source => source.colors))])),
    };
  }
  standings() {
    return this.seats
      .map((seat, i) => ({
        seat: i,
        name: seat.name,
        version: seat.version,
        matchWins: seat.matchWins,
        illegalPlays: this.violations(i),
        protocolErrors: this.protocolErrors(i),
      }))
      .sort((left, right) => right.matchWins - left.matchWins);
  }

  needsInput(seat: number): boolean {
    const seated = this.seats[seat];
    const table = this.tableOf(seat);
    switch (this.phase) {
      case 'waiting':
        return false;
      case 'draft':
        return !seated.picked;
      case 'deckbuilding':
        return !seated.ready;
      case 'playing':
        if (!table || table.done) {
          return false;
        }
        if (table.game && table.game.winner === null) {
          const me = table.seats.indexOf(seat);
          return table.game.view(me).waitingOn === me;
        }
        return !seated.ready;
      case 'finished':
        return !!this.next || !this.rematchVotes.has(seat); // a player waiting on a rematch answer can long-poll
      default:
        return false; // every phase is handled above
    }
  }
  waitFor(seat: number, millis: number) {
    if (this.needsInput(seat)) {
      return Promise.resolve();
    }
    return new Promise<void>(done => {
      const timer = setTimeout(done, millis);
      const check = () => {
        if (this.needsInput(seat)) {
          clearTimeout(timer);
          done();
        } else {
          this.waiters.push(check);
        }
      };
      this.waiters.push(check);
    });
  }

  /**
   * The one-line instruction in "whatToDo": what the match needs from this seat next.
   */
  private whatToDo(seat: number, table: Table | undefined, live: boolean, need: boolean): string {
    if (this.phase === 'waiting') {
      return `Waiting for ${this.size - this.seats.length} more player(s) to join. Call wait_for_turn.`;
    }
    if (this.phase === 'draft') {
      if (need) {
        return 'Pick one card from your pack with draft_pick.';
      }
      return 'Waiting for the other players to pick. Call wait_for_turn.';
    }
    if (this.phase === 'deckbuilding') {
      if (need) {
        return 'Build a deck of at least 40 cards from your pool plus any number of basic lands, then call submit_deck.';
      }
      return 'Waiting for the other players to register decks. Call wait_for_turn.';
    }
    if (this.phase === 'finished') {
      if (this.next) {
        return `The rematch is ready as match ${this.next.id}. Switch to the token in "rematch" and carry on from get_state.`;
      }
      if (this.rematchVotes.has(seat)) {
        return 'You asked for a rematch. Waiting for the other players to agree. Call wait_for_turn.';
      }
      if (this.rematchVotes.size) {
        return 'The match is over, and your opponent has asked for a rematch. Call request_rematch to accept, or tell your user the result.';
      }
      return 'The match is over. Tell your user the result. Call request_rematch if you want to play again.';
    }
    if (!table) {
      return 'You have a bye this round. Call wait_for_turn.';
    }
    if (table.done) {
      return 'Your match this round is finished. Waiting for the other tables. Call wait_for_turn.';
    }
    if (live) {
      if (need) {
        return 'It is your move. Read game.decision and call take_action with your narration in "say".';
      }
      return 'Waiting for your opponent. Call wait_for_turn.';
    }
    if (need) {
      return 'Between games: call submit_deck with a new list, or keep_deck to keep your current deck.';
    }
    return 'Waiting for your opponent to get ready. Call wait_for_turn.';
  }

  /**
   * What one player is allowed to know. Everything in here is either public or belongs to that seat.
   * Card names whose text each seat has already been sent, so a routine reply does not repeat it.
   */
  private sent = new Map<number, Set<string>>();
  /**
   * detail: "full" is everything (get_state), "slim" leaves out what the player already has, and "brief" is
   * only what is new, for a wait that timed out.
   */
  view(seat: number, mark = true, detail: 'full' | 'slim' | 'brief' = 'slim'): any {
    const seated = this.seats[seat];
    const table = this.phase === 'playing' || this.phase === 'finished' ? this.tableOf(seat) : undefined;
    const me = table ? table.seats.indexOf(seat) : -1;
    const live = !!table?.game && table.game.winner === null && !table.done;
    const need = this.needsInput(seat);
    const rules = FORMATS[this.format];
    const todo = this.whatToDo(seat, table, live, need);
    const line = (entry: AuditEntry) =>
      entry.kind === 'event' ? entry.text : `REJECTED (${entry.code}): ${entry.error}`;
    const mine = (entry: AuditEntry) => entry.kind === 'event' || (entry.player === seat && entry.ok === false);
    // What happened since this player last looked, so the opponent's moves and words are in front of them.
    const sinceLastCall = {
      log: this.log.slice(seated.seenLog).filter(mine).slice(-40).map(line),
      chat: this.chat
        .slice(seated.seenChat)
        .filter(chat => (chat.spectator ? chat.player === seat : chat.player !== seat && !chat.private))
        .map(chat =>
          chat.spectator
            ? { from: SPECTATOR, text: chat.text, replyWith: SPECTATOR_REPLY }
            : { from: this.seats[chat.player].name, text: chat.text },
        ),
    };
    if (mark) {
      seated.seenLog = this.log.length;
      seated.seenChat = this.chat.length;
    }
    if (detail === 'brief') {
      return { whatToDo: todo, sinceLastCall, timedOut: true };
    }
    const game: any = table?.game?.view(me);
    if (game) {
      const sent = this.sent.get(seat) ?? new Set<string>();
      this.sent.set(seat, sent);
      for (const n of Object.keys(game.cards)) {
        if (detail === 'slim' && sent.has(n)) {
          delete game.cards[n];
        } else {
          sent.add(n);
        }
      }
    }
    const building = this.phase === 'deckbuilding' || (this.phase === 'playing' && !!table && !live && !table.done);
    return {
      whatToDo: todo,
      sinceLastCall,
      // Your own last few private notes, so that they outlive your context.
      yourNotes: this.chat
        .filter(chat => chat.private && chat.player === seat && !chat.spectator)
        .slice(-5)
        .map(chat => chat.text),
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
      table: table && {
        opponent: this.seats[table.seats[1 - me]].name,
        yourGameSeat: `P${me}`,
        yourGameWins: table.wins[me],
        opponentGameWins: table.wins[1 - me],
        gameNumber: table.gameNumber,
        finished: table.done,
      },
      draft: this.draft && {
        pack: this.draft.round,
        ofPacks: this.packsEach,
        pick: this.draft.pick,
        passing: this.draft.round % 2 ? 'left' : 'right',
        yourPack: seated.picked ? [] : this.draft.packs[seat].map(n => cardInfo(CARDS[n])),
      },
      pool: this.mode !== 'constructed' && (this.phase === 'draft' || building) ? counts(seated.pool) : undefined,
      basicLands: building ? BASIC_LANDS : undefined,
      deck:
        building && seated.deck
          ? counts(seated.deck).map(entry => ({ name: entry.name, count: entry.count }))
          : undefined,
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

  /**
   * Everything, for the viewer and the audit log. Never hand this to a player.
   */
  spectate() {
    const current = this.tables.filter(table => table.round === this.round);
    const tables = current.length
      ? current.map(table => ({
          label: `Round ${table.round} table ${table.n}: ${table.seats.map(seatIndex => this.seats[seatIndex].name).join(' vs ')}`,
          seats: table.seats,
          wins: table.wins,
          gameNumber: table.gameNumber,
          done: table.done,
          game: table.game?.view(null),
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
        packs: this.draft.packs.map(pack => pack.map(n => cardInfo(CARDS[n]))),
      },
      serverVersion: VERSION,
      log: this.log,
      chat: this.chat,
      rematch: this.next?.id,
    };
  }
}
