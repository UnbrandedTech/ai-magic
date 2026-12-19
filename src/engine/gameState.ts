// Everything the game knows, plus read-only questions about it: characteristics, targets and mana.
import {
  type Boost,
  type CardDef,
  type Cost,
  def,
  type Filter,
  type Mode,
  type TargetSpec,
  type Trigger,
} from '../cards.ts';
import {
  type Card,
  describeTarget,
  err,
  type Grant,
  type LogEntry,
  mulberry32,
  type Pending,
  type Perm,
  type Player,
  type StackItem,
  type Zone,
} from './types.ts';

const NONE: ReadonlySet<Perm> = new Set();
// What a card is registered under on the battlefield; worked out once per card definition.
const KEYS = new WeakMap<CardDef, string[]>();
function keysOf(cardDef: CardDef) {
  let k = KEYS.get(cardDef);
  if (!k) {
    k = [
      ...cardDef.triggers.map(trigger => `on:${trigger.on}`),
      ...Object.keys(cardDef.h ?? {}).map(hook => `h:${hook}`),
      ...(cardDef.flags ?? []).map(flag => `flag:${flag}`),
      ...(cardDef.pwGrant ? ['pwGrant'] : []),
      ...(cardDef.h?.boost || cardDef.attach || cardDef.anthems.length ? ['boost'] : []),
    ];
    KEYS.set(cardDef, (k = [...new Set(k)]));
  }
  return k;
}

export class GameState {
  id: string;

  seed: number;

  rng: () => number;

  players: Player[];

  // ---------------------------------------------------------------- the battlefield and its index
  // `battlefield` is the battlefield in the order things entered. Beside it the engine keeps two lookups, so that finding a
  // permanent by id, or finding the permanents that care about an event, does not mean reading every permanent:
  //   ids:  permanent id -> permanent
  //   reg:  a key -> the permanents whose card has it. A key is "on:<event>" for a triggered ability,
  //         "h:<hook>" for a hand-written hook, "flag:<flag>", "pwGrant", or "boost" for a card that changes
  //         other permanents' characteristics.
  // A permanent is registered under what its card prints, even while it has lost its abilities, so a holder is a
  // candidate and the caller still reads this.defOf(p) for what it has right now.
  // enter() and leave() keep both current. Anything else that changes the battlefield or what a permanent is a
  // copy of must go through put(), drop() or become(); assigning `battlefield` wholesale works too and rebuilds on next use.
  protected field: Perm[] = [];
  protected ids = new Map<string, Perm>();
  protected reg = new Map<string, Set<Perm>>();
  protected stale = false;
  get battlefield(): Perm[] {
    return this.field;
  }
  set battlefield(value: Perm[]) {
    this.field = value;
    this.stale = true;
  }
  protected index(permanent: Perm) {
    this.ids.set(permanent.id, permanent);
    for (const k of keysOf(def(permanent.as ?? permanent.card.name))) {
      let holders = this.reg.get(k);
      if (!holders) this.reg.set(k, (holders = new Set()));
      holders.add(permanent);
    }
  }
  protected fresh() {
    if (!this.stale) return;
    this.stale = false;
    this.ids.clear();
    this.reg.clear();
    for (const permanent of this.field) this.index(permanent);
  }
  put(...permanents: Perm[]) {
    this.fresh();
    for (const permanent of permanents) {
      this.field.push(permanent);
      this.index(permanent);
    }
  }
  // A new array each time, so a loop that is walking the battlefield when something leaves finishes its walk.
  drop(...permanents: Perm[]) {
    this.fresh();
    this.field = this.field.filter(x => !permanents.includes(x));
    for (const permanent of permanents) {
      this.ids.delete(permanent.id);
      for (const holders of this.reg.values()) holders.delete(permanent);
    }
  }
  // The permanent becomes a copy of another card (or stops being one), which changes what it is registered under.
  become(permanent: Perm, copyOf: string | undefined) {
    permanent.as = copyOf;
    this.stale = true;
  }
  here(permanent: Perm) {
    this.fresh();
    return this.ids.get(permanent.id) === permanent;
  }
  // The permanents registered under a key, in battlefield order. Do not change the battlefield while walking it;
  // copy it first ([...this.holders(k)]) where a hook might.
  holders(key: string): ReadonlySet<Perm> {
    this.fresh();
    return this.reg.get(key) ?? NONE;
  }

  stack: StackItem[] = [];

  turn = 0;

  active = 0;

  step = 'pregame';

  prio: number | null = null;

  passes = 0;

  // target: the planeswalker an attacker is attacking; without one it attacks the defending player.
  combat: { attackers: { id: string; blockers: string[]; blocked: boolean; target?: string }[] } | null = null;

  fsStage = 0;

  fsDealt = new Set<string>();

  pending: Pending | null = null;

  queue: (() => void)[] = [];

  trigQ: {
    id: string;
    ctrl: number;
    source: string;
    name: string;
    trig: Trigger;
    kws: Set<string>;
    ordered?: boolean;
    ev?: any;
  }[] = [];

  // Things set to happen later: at the beginning of an end step, or when something happens during this turn.
  delayed: { at: 'end'; yours?: number; ctrl: number; name: string; text: string; fn: () => void }[] = [];

  turnTrigs: {
    on: string;
    test: (event: any) => boolean;
    ctrl: number;
    name: string;
    text: string;
    fn: (event: any) => void;
  }[] = [];

  protected assigned: Record<string, Record<string, number>> = {}; // combat damage divisions chosen for this damage step, by attacker id

  log: LogEntry[] = [];

  winner: number | null = null; // seat, or -1 for a draw

  onLog?: (entry: LogEntry) => void;

  protected n = 0;

  protected init: { id: string; names: string[]; decks: string[][]; seed: number; first: number; sides: string[][] };

  // `sides` is each player's sideboard by card name: the cards they own "outside the game" (CR 400.11).
  constructor(
    id: string,
    names: string[],
    decks: string[][],
    seed = Date.now() % 2 ** 32,
    first = 0,
    sides: string[][] = [],
  ) {
    this.init = { id, names, decks, seed, first, sides };
    this.id = id;
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.active = first;
    this.players = names.map((name, i) => ({
      name,
      life: 20,
      hand: [],
      graveyard: [],
      exile: [],
      pool: [],
      landPlayed: 0,
      yieldTurn: -1,
      mulligans: 0,
      drewEmpty: false,
      violations: 0,
      stops: [],
      stats: {},
      side: [...(sides[i] ?? [])],
      library: this.shuffle(decks[i].map(n => ({ id: this.newId('c'), name: n, owner: i }))),
    }));
  }

  newId(prefix: string) {
    this.n += 1;
    return `${prefix}${this.n}`;
  }

  shuffle<T>(items: T[]): T[] {
    for (let i = items.length - 1; i > 0; i -= 1) {
      const j = Math.floor(this.rng() * (i + 1));
      [items[i], items[j]] = [items[j], items[i]];
    }
    return items;
  }

  event(text: string) {
    this.push({ seq: this.log.length + 1, kind: 'event', turn: this.turn, step: this.step, text });
  }

  protected push(entry: LogEntry) {
    this.log.push(entry);
  }

  perm(id?: string | null) {
    this.fresh();
    return this.ids.get(id ?? '');
  }

  defOf(permanent: Perm): CardDef {
    const cardDef = def(permanent.as ?? permanent.card.name);
    if (permanent.blank !== true && permanent.blank !== this.turn) return cardDef;
    // CR 113.10-style "loses all abilities": the same card with nothing printed in its text box.
    let blank = this.blanks.get(cardDef.name);
    if (!blank) {
      blank = { ...cardDef, keywords: [], triggers: [], activated: [], mana: [], anthems: [], flags: [] };
      for (const k of ['h', 'ward', 'pwGrant', 'prep', 'zoneAbs', 'cda', 'yourTurnKws', 'station'] as const) {
        delete blank[k];
      }
      this.blanks.set(cardDef.name, blank);
    }
    return blank;
  }

  protected blanks = new Map<string, CardDef>();

  own(permanent: Perm) {
    return permanent.perma ? [...permanent.perma, ...permanent.mods] : permanent.mods;
  }

  // How many permanents this player controls whose card carries the flag.
  has(playerIndex: number, flag: string) {
    let n = 0;
    for (const permanent of this.holders(`flag:${flag}`)) {
      if (permanent.ctrl === playerIndex && this.defOf(permanent).flags?.includes(flag)) n += 1;
    }
    return n;
  }
  // The permanents whose card carries the flag right now, whoever controls them.
  flagged(flag: string) {
    return [...this.holders(`flag:${flag}`)].filter(permanent => this.defOf(permanent).flags?.includes(flag));
  }

  subtypes(permanent: Perm): string[] {
    const own = this.own(permanent);
    return [
      ...(own.findLast(boost => boost.subs)?.subs ?? this.defOf(permanent).subtypes),
      ...own.flatMap(boost => boost.add ?? []),
    ];
  }

  // "Strange new worlds" and "Federation" counts.
  snw(playerIndex: number) {
    return new Set(
      this.battlefield
        .filter(permanent => permanent.ctrl === playerIndex && this.defOf(permanent).types.includes('land'))
        .map(permanent => this.defOf(permanent).name),
    ).size;
  }

  fed(playerIndex: number) {
    return new Set(
      this.battlefield
        .filter(
          permanent => permanent.ctrl === playerIndex && this.isCreature(permanent) && !this.hasType(permanent, 'Borg'),
        )
        .flatMap(permanent =>
          this.subtypes(permanent).filter(type => !['Spacecraft', 'Equipment', 'artifact', 'creature'].includes(type)),
        ),
    ).size;
  }

  // Effects that last past the end of the turn, such as "until your next turn" or "until this card is cast from
  // exile". `until` says when the effect is over; it is asked every time the effect would apply, so an effect that
  // ends on an event stops at that moment, and the list is swept at the start of each turn.
  lasting: { until: (game: any) => boolean; boost: (permanent: Perm) => Boost | undefined }[] = [];

  phased: Perm[] = [];
  // Tests set this to stop the engine passing or choosing on a player's behalf.
  fullControl = false;

  extraTurns: number[] = [];

  casts = [0, 0]; // spells each player has cast this game

  atCleanup: (() => void)[] = [];

  // Abilities that cards in exile have been given, by card id.
  exileAbs = new Map<string, { by: number; ab: any }>();

  label(permanent: Perm) {
    return `${this.defOf(permanent).name} (${permanent.id})`;
  }

  pname(i: number) {
    return this.players[i].name;
  }

  charged(permanent: Perm) {
    const { station } = this.defOf(permanent);
    return !!station && station.at > 0 && (permanent.counters.charge ?? 0) >= station.at;
  }

  isCreature(permanent: Perm) {
    return (
      this.defOf(permanent).types.includes('creature') ||
      (this.charged(permanent) && !this.defOf(permanent).station!.never) ||
      this.own(permanent).some(boost => boost.add?.includes('creature'))
    );
  }

  hasType(permanent: Perm, type: string) {
    const cardDef = this.defOf(permanent);
    // ponytail: an emblem is kept on the battlefield list so its abilities work, but it is not a permanent.
    if (cardDef.types.includes('emblem')) return type === 'emblem';
    return (
      type === 'permanent' ||
      (type === 'creature' ? this.isCreature(permanent) : cardDef.types.includes(type)) ||
      this.subtypes(permanent).includes(type)
    );
  }

  bump(playerIndex: number, key: string, n = 1) {
    const { stats } = this.players[playerIndex];
    stats[key] = (stats[key] ?? 0) + n;
  }

  inCombatDamage = false;
  // Permissions effects have handed out to play a card from exile or a graveyard, by card id.
  grants = new Map<string, Grant>();
  grant(card: Card, terms: Grant) {
    this.grants.set(card.id, terms);
  }
  // The zone a card is in, by name and as the list itself.
  whereIs(card: Card): { name: Zone; cards: Card[] } | undefined {
    for (const player of this.players) {
      for (const name of ['hand', 'graveyard', 'exile', 'library'] as const) {
        if (player[name].includes(card)) return { name, cards: player[name] };
      }
    }
    return undefined;
  }

  // A number on an effect is either printed or computed when the effect resolves.
  amt(value: any, ctx: { ctrl: number; source?: string; x?: number }): number {
    if (typeof value !== 'string') return value ?? 0;
    const neg = value[0] === '-';
    const val = this.namedAmount(neg ? value.slice(1) : value, ctx);
    return neg ? -val : val;
  }

  // The computed amounts a card can name in place of a printed number.
  protected namedAmount(key: string, ctx: { ctrl: number; source?: string; x?: number }): number {
    const me = ctx.ctrl;
    const src = this.perm(ctx.source);
    const mine = this.battlefield.filter(permanent => permanent.ctrl === me && this.isCreature(permanent));
    switch (key) {
      case 'XX':
        return 2 * (ctx.x ?? 0);
      case 'X':
        return ctx.x ?? 0;
      case 'snw':
        return this.snw(me);
      case 'fed':
        return this.fed(me);
      case 'selfPower':
        return src ? this.power(src) : 0;
      case 'greatestPower':
        return Math.max(0, ...mine.map(permanent => this.power(permanent)));
      case 'handSize':
        return this.players[me].hand.length;
      case 'lifeGained+1':
        return 1 + (this.players[me].stats.lifeGained ?? 0);
      case 'lifeGained':
        return this.players[me].stats.lifeGained ?? 0;
      case 'creatures':
        return mine.length;
      case 'artifacts':
        return this.battlefield.filter(permanent => permanent.ctrl === me && this.hasType(permanent, 'artifact'))
          .length;
      case 'islands':
        return this.battlefield.filter(
          permanent => permanent.ctrl === me && this.subtypes(permanent).includes('Island'),
        ).length;
      case 'graveyard':
        return this.players[me].graveyard.length;
      default:
        return 0;
    }
  }

  protected boosts(permanent: Perm): Boost[] {
    const out = [...this.own(permanent)];
    const creature = this.isCreature(permanent);
    for (const lasting of this.lasting) {
      const boost = !lasting.until(this) && lasting.boost(permanent);
      if (boost) out.push(boost);
    }
    for (const source of this.holders('boost')) {
      const cardDef = this.defOf(source);
      const boost = cardDef.h?.boost?.(this, source, permanent);
      if (boost) out.push({ p: 0, t: 0, kws: [], ...boost });
      if (source.attached === permanent.id && cardDef.attach) out.push(cardDef.attach);
      if (creature && source.ctrl === permanent.ctrl) {
        for (const anthem of cardDef.anthems) {
          if (
            (!anthem.other || source !== permanent) &&
            (!anthem.artifactOnly || this.hasType(permanent, 'artifact'))
          ) {
            out.push(anthem);
          }
        }
      }
    }
    return out;
  }

  kws(permanent: Perm): Set<string> {
    const cardDef = this.defOf(permanent);
    const k = new Set(cardDef.keywords);
    if (this.charged(permanent)) for (const x of cardDef.station!.kws) k.add(x);
    if (cardDef.yourTurnKws && this.active === permanent.ctrl) for (const x of cardDef.yourTurnKws) k.add(x);
    for (const boost of this.boosts(permanent)) for (const x of boost.kws) k.add(x);
    return k;
  }

  protected basePT(permanent: Perm): [number, number] {
    const cardDef = this.defOf(permanent);
    return (
      this.own(permanent).findLast(boost => boost.base)?.base ??
      cardDef.h?.base?.(this, permanent) ?? [
        cardDef.cda === 'artifactCreatures'
          ? this.battlefield.filter(x => x.ctrl === permanent.ctrl && this.isCreature(x) && this.hasType(x, 'artifact'))
              .length
          : (cardDef.power ?? 0),
        cardDef.toughness ?? 0,
      ]
    );
  }

  power(permanent: Perm) {
    return (
      this.basePT(permanent)[0] +
      (permanent.counters['+1/+1'] ?? 0) +
      this.boosts(permanent).reduce((total, boost) => total + boost.p, 0)
    );
  }

  toughness(permanent: Perm) {
    return (
      this.basePT(permanent)[1] +
      (permanent.counters['+1/+1'] ?? 0) +
      this.boosts(permanent).reduce((total, boost) => total + boost.t, 0)
    );
  }

  matches(filter: Filter | undefined, permanent: Perm, ctrl: number, source?: string) {
    if (!filter) return true;
    if (filter.types && !filter.types.some(type => this.hasType(permanent, type))) return false;
    if (filter.not?.some(type => this.hasType(permanent, type))) return false;
    if (filter.nontoken && permanent.token) return false;
    if (filter.token && !permanent.token) return false;
    if (filter.colors && !filter.colors.some(color => this.defOf(permanent).colors.includes(color))) return false;
    if (filter.ctrl === 'you' && permanent.ctrl !== ctrl) return false;
    if (filter.ctrl === 'opp' && permanent.ctrl === ctrl) return false;
    if (filter.other && permanent.id === source) return false;
    if (filter.tapped && !permanent.tapped) return false;
    if (filter.attacking || filter.blocking) {
      const att = !!this.combat?.attackers.some(attack => attack.id === permanent.id);
      const blk = !!this.combat?.attackers.some(attack => attack.blockers.includes(permanent.id));
      if (!((filter.attacking && att) || (filter.blocking && blk))) return false;
    }
    if (filter.powerGE !== undefined && this.power(permanent) < filter.powerGE) return false;
    if (filter.mvLE !== undefined && this.defOf(permanent).mv > filter.mvLE) return false;
    if (filter.mvGE !== undefined && this.defOf(permanent).mv < filter.mvGE) return false;
    if (filter.toughnessGE !== undefined && this.toughness(permanent) < filter.toughnessGE) return false;
    if (filter.kw && !this.kws(permanent).has(filter.kw)) return false;
    if (filter.legendary !== undefined && this.defOf(permanent).legendary !== filter.legendary) return false;
    if (filter.counter && !permanent.counters[filter.counter]) return false;
    if (filter.entered && permanent.used.entered !== this.turn) return false;
    return true;
  }

  protected cardMatches(filter: Filter | undefined, card: Card) {
    const cardDef = def(card.name);
    if (filter?.colors && !filter.colors.some(x => cardDef.colors.includes(x))) return false;
    if (filter?.mvLE !== undefined && cardDef.mv > filter.mvLE) return false;
    if (filter?.mvGE !== undefined && cardDef.mv < filter.mvGE) return false;
    if (filter?.legendary !== undefined && cardDef.legendary !== filter.legendary) return false;
    if (filter?.not?.some(type => cardDef.types.includes(type) || cardDef.subtypes.includes(type))) return false;
    return (
      !filter?.types ||
      filter.types.some(type =>
        type === 'permanent'
          ? !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery')
          : cardDef.types.includes(type) || cardDef.subtypes.includes(type),
      )
    );
  }

  candidates(spec: TargetSpec, ctrl: number, source?: string): string[] {
    if (spec.pick) return spec.pick(this, ctrl, source);
    const src = this.perm(source);
    const canTarget = (permanent: Perm) =>
      permanent.ctrl === ctrl ||
      (!this.kws(permanent).has('hexproof') &&
        !(src && this.hasType(src, 'artifact') && this.defOf(permanent).flags?.includes('noArtifactAbilities')));
    const pls = ['P0', 'P1'].filter((_, i) => i === ctrl || !this.players[i].stats.hexproof);
    switch (spec.zone) {
      case 'bf':
        return this.battlefield
          .filter(permanent => this.matches(spec.filter, permanent, ctrl, source) && canTarget(permanent))
          .map(permanent => permanent.id);
      case 'any':
        return [
          ...pls,
          ...this.battlefield
            .filter(
              permanent =>
                (this.isCreature(permanent) || this.hasType(permanent, 'planeswalker')) && canTarget(permanent),
            )
            .map(permanent => permanent.id),
        ];
      case 'player':
        return pls;
      case 'opp':
        return pls.filter(x => x !== `P${ctrl}`);
      case 'stack':
        return this.stack
          .filter(
            item =>
              item.kind === 'spell' &&
              this.cardMatches(spec.filter, item.card!) &&
              (!spec.filter?.ctrl || (spec.filter.ctrl === 'you') === (item.ctrl === ctrl)),
          )
          .map(item => item.id);
      case 'gy':
        return this.players.flatMap((player, i) =>
          spec.yours && i !== ctrl
            ? []
            : player.graveyard.filter(card => this.cardMatches(spec.filter, card)).map(card => card.id),
        );
      default:
        throw new Error(`unknown target zone "${spec.zone}"`);
    }
  }

  protected checkTargets(mode: Mode, given: any, ctrl: number, source?: string): (string | null)[] {
    const targets: (string | null)[] = Array.isArray(given) ? given : [];
    if (targets.length > mode.targets.length) {
      throw err('illegal_target', `This takes ${mode.targets.length} target(s), but ${targets.length} were given.`);
    }
    return mode.targets.map((spec, i) => {
      const targetId = targets[i] ?? null;
      if (targetId === null) {
        if (spec.optional) return null;
        throw err('missing_target', `Target ${i + 1} is required: ${describeTarget(spec)}.`);
      }
      if (!this.candidates(spec, ctrl, source).includes(targetId)) {
        throw err('illegal_target', `${targetId} is not a legal choice for target ${i + 1} (${describeTarget(spec)}).`);
      }
      return targetId;
    });
  }

  protected modeOf(modes: Mode[], idx: any): Mode {
    if (modes.length === 1) return modes[0];
    if (!Number.isInteger(idx) || !modes[idx]) {
      throw err('missing_mode', `Choose a mode from 0 to ${modes.length - 1}.`);
    }
    return modes[idx];
  }

  protected targetable(modes: Mode[], ctrl: number, source?: string) {
    return modes.some(mode => mode.targets.every(spec => spec.optional || this.candidates(spec, ctrl, source).length));
  }

  protected modeViews(modes: Mode[], ctrl: number, source?: string) {
    return modes.map((mode, index) => ({
      mode: index,
      name: mode.name,
      text: mode.text,
      targets: mode.targets.map(spec => ({
        needs: describeTarget(spec),
        optional: !!spec.optional,
        candidates: this.candidates(spec, ctrl, source),
      })),
    }));
  }

  protected sources(playerIndex: number, exclude: string[], tag?: string) {
    // `alt` marks a second mana ability of the same permanent: tapping it for one rules out the other.
    const out: { perm?: Perm; poolIdx?: number; colors: string[]; sac?: boolean; alt?: number }[] = this.players[
      playerIndex
    ].pool.map((colors, poolIdx) => ({ poolIdx, colors }));
    const tags = (tag ?? '').split(' ');
    for (const permanent of this.battlefield) {
      if (permanent.ctrl !== playerIndex || permanent.tapped || exclude.includes(permanent.id)) continue;
      // CR 702.51: convoke. An untapped creature pays for {1} or for one mana of a colour it has.
      if (tags.includes('convoke') && this.isCreature(permanent)) {
        out.push({ perm: permanent, colors: this.defOf(permanent).colors });
        continue;
      }
      if (this.isCreature(permanent) && permanent.sick && !this.kws(permanent).has('haste')) continue;
      // The tag lists what the mana is for: "hand" for a spell cast from hand, "convoke", and the spell's card types.
      const abilities = this.defOf(permanent)
        .mana.filter(x => {
          if (!x.only) return true;
          return x.only === 'notHand' ? !tags.includes('hand') : tags.includes(x.only);
        })
        .map(x => ({ ...x, colors: x.colors.map(color => (color === 'chosen' ? (permanent.note ?? 'C') : color)) }));
      if (abilities[0]?.sac && this.defOf(permanent).name === 'Treasure' && this.has(playerIndex, 'noSacTreasure')) {
        continue;
      }
      // ponytail: a creature given "{T}: Add {G}{G}" is offered as two green units; mixing that with its own mana ability is not modelled.
      if (this.isCreature(permanent) && this.has(playerIndex, 'creaturesTapGG')) {
        out.push({ perm: permanent, colors: ['G'] }, { perm: permanent, colors: ['G'] });
      } else if (abilities.length) {
        out.push({ perm: permanent, colors: [...new Set(abilities.flatMap(x => x.colors))], sac: abilities[0].sac });
      }
      // Mana abilities a lasting effect has given this permanent, such as "{T}: Add {C}{C}".
      this.lasting.forEach((lasting, i) => {
        for (const colors of (!lasting.until(this) && lasting.boost(permanent)?.mana) || []) {
          out.push({ perm: permanent, colors, alt: i + 1 });
        }
      });
      if (this.players[playerIndex].stats.mountainsAddR && this.subtypes(permanent).includes('Mountain')) {
        out.push({ perm: permanent, colors: ['R'] });
      }
    }
    // ponytail: a permanent with a second, larger mana ability is tried for that ability first and for its own
    // last, so coloured costs fall on plain lands. That is a good order and not a search over every combination.
    const two = new Set(out.filter(unit => unit.alt).map(unit => unit.perm));
    const rank = (unit: (typeof out)[0]) => {
      if (unit.alt) return 0;
      return two.has(unit.perm) ? 2 : 1;
    };
    return out.sort(
      (left, right) =>
        +!!left.perm - +!!right.perm ||
        +!!left.sac - +!!right.sac ||
        rank(left) - rank(right) ||
        left.colors.length - right.colors.length,
    );
  }

  protected plan(playerIndex: number, cost: Cost, extra = 0, exclude: string[] = [], tag?: string) {
    const units = this.sources(playerIndex, exclude, tag);
    const used = new Array(units.length).fill(false);
    // A permanent with two mana abilities is tapped for one of them, never both.
    const clash = (unitIndex: number) =>
      !!units[unitIndex].perm &&
      units.some((value, k) => used[k] && value.perm === units[unitIndex].perm && value.alt !== units[unitIndex].alt);
    const solve = (i: number): boolean => {
      if (i === cost.pips.length) return true;
      for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
        if (
          used[unitIndex] ||
          clash(unitIndex) ||
          !units[unitIndex].colors.some(color => cost.pips[i].includes(color))
        ) {
          continue;
        }
        used[unitIndex] = true;
        if (solve(i + 1)) return true;
        used[unitIndex] = false;
      }
      return false;
    };
    if (!solve(0)) return null;
    let need = cost.generic + extra;
    for (let unitIndex = 0; unitIndex < units.length && need > 0; unitIndex += 1) {
      if (!used[unitIndex] && !clash(unitIndex)) {
        used[unitIndex] = true;
        need -= 1;
      }
    }
    return need > 0 ? null : units.filter((_, unitIndex) => used[unitIndex]);
  }
}
