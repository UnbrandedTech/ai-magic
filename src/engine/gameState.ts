/**
 * Everything the game knows, plus read-only questions about it: characteristics, targets and mana.
 *
 * @module
 */
import {
  type Activated,
  BASICS,
  type Boost,
  blank as blankDef,
  type CardDef,
  type Cost,
  def,
  type Filter,
  type ManaUnit,
  type Mode,
  type TargetSpec,
  TOKENS,
  type Trigger,
} from '../cards.ts';
import { MECHANICS, type Mechanic, mechanicsOf } from './mechanics.ts';
import {
  type Aim,
  CANT_SACRIFICE,
  type Card,
  type CardRef,
  describeTarget,
  err,
  type Grant,
  type Lki,
  type LogEntry,
  type ManaSource,
  mulberry32,
  newTurnLog,
  type Pending,
  type Perm,
  type Player,
  type Restriction,
  type StackItem,
  type TurnLog,
  type Zone,
} from './types.ts';
import { keepZones } from './zoneList.ts';

const NONE: ReadonlySet<Perm> = new Set();

/**
 * One mana ability with more to it than {T}, as sources() offers it: the units one activation adds, what activating
 * it costs, and whether all its mana is of one colour.
 */
export interface ManaGroup {
  units: ManaPlan;
  cost?: Cost;
  life?: number;
  oneColor?: boolean;
}
/**
 * Units of mana a player may pay with (see sources()), or those a plan spends (see plan()). `nested` marks a unit
 * that pays for a mana ability's own cost rather than for what the plan is paying.
 */
export type ManaPlan = {
  perm?: Perm;
  poolIdx?: number;
  colors: string[];
  sac?: boolean;
  alt?: number | string;
  as?: string;
  rider?: ManaUnit['rider'];
  real?: string[];
  convoke?: boolean; // a creature tapped for convoke, which is not tapped for mana
  improvise?: boolean; // an artifact tapped for improvise (CR 702.126), which pays for {1} and is not mana
  delve?: Card; // a card exiled from the graveyard for delve (CR 702.66), which pays for {1} and is not mana
  group?: ManaGroup;
  src?: ManaUnit;
  from?: ManaSource;
  nested?: boolean;
}[];
const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
// What a card is registered under on the battlefield; worked out once per card definition.
const KEYS = new WeakMap<CardDef, string[]>();
// The entries among a permanent's keywords that are rules about it and not abilities it has.
const NOT_AN_ABILITY = /^(can't|can |must |prevent|deals no |doesn't |exile instead)/;

// The list in timestamp order (CR 613.7), which most lists are in already. Ties keep the order they came in.
function byStamp<T extends { ts?: number }>(list: T[]): T[] {
  for (let i = 1; i < list.length; i += 1) {
    if (list[i - 1].ts! > list[i].ts!) {
      return [...list].sort((one, other) => one.ts! - other.ts!);
    }
  }
  return list;
}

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

// Definitions made while games are played (a copy with exceptions, a rule an effect sets up), each under a key of
// its own in TOKENS so that def() finds it. The key is never shown: what players see is the definition's name.
// ponytail: they are kept for the life of the process, which is a few objects per copy effect; key them by game and
// drop them with it if a long-running server ever notices.
let derived = 0;
export function derive(cardDef: CardDef): string {
  derived += 1;
  const key = `${cardDef.name}#${derived}`;
  TOKENS[key] = cardDef;
  return key;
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
  /**
   * The mechanics switched on in this game, in the order they were registered. See mechanics.ts.
   */
  mechanics: Mechanic[] = [];

  /**
   * Switches on whatever mechanics this card needs. The decks and sideboards do it as the game is set up, and
   * every permanent does it as it enters, which covers tokens and cards that come from outside the game.
   */
  enable(cardDef?: CardDef) {
    if (!cardDef) {
      return;
    }
    const missing = mechanicsOf(cardDef).filter(mechanic => !this.mechanics.includes(mechanic));
    if (!missing.length) {
      return;
    }
    this.mechanics = MECHANICS.filter(mechanic => this.mechanics.includes(mechanic) || missing.includes(mechanic));
  }

  protected index(permanent: Perm) {
    this.ids.set(permanent.id, permanent);
    const printed = def(permanent.face ?? permanent.as ?? permanent.card.name);
    this.enable(printed);
    for (const k of keysOf(printed)) {
      let holders = this.reg.get(k);
      if (!holders) {
        this.reg.set(k, (holders = new Set()));
      }
      holders.add(permanent);
    }
  }
  protected fresh() {
    if (!this.stale) {
      return;
    }
    this.stale = false;
    this.ids.clear();
    this.reg.clear();
    for (const permanent of this.field) {
      this.index(permanent);
    }
  }
  put(...permanents: Perm[]) {
    this.fresh();
    for (const permanent of permanents) {
      permanent.ts = this.stamp(); // CR 613.7d
      this.field.push(permanent);
      this.index(permanent);
    }
  }
  /**
   * A new array each time, so a loop that is walking the battlefield when something leaves finishes its walk.
   */
  drop(...permanents: Perm[]) {
    this.fresh();
    this.field = this.field.filter(x => !permanents.includes(x));
    for (const permanent of permanents) {
      this.ids.delete(permanent.id);
      for (const holders of this.reg.values()) {
        holders.delete(permanent);
      }
    }
  }
  /**
   * The permanent becomes a copy of another card (or stops being one), which changes what it is registered under.
   */
  become(permanent: Perm, copyOf: string | undefined) {
    permanent.as = copyOf;
    if (permanent.face) {
      permanent.face = undefined;
    }
    this.stale = true;
  }
  /**
   * The permanent shows another face of its card (or of the card it is a copy of), or with no face that card
   * itself again, which changes what it is registered under.
   */
  turnFace(permanent: Perm, face: string | undefined) {
    permanent.face = face;
    permanent.ts = this.stamp(); // CR 613.7: a permanent that turns to another face is stamped anew
    this.stale = true;
  }
  here(permanent: Perm) {
    this.fresh();
    return this.ids.get(permanent.id) === permanent;
  }
  /**
   * The permanents registered under a key, in battlefield order. Do not change the battlefield while walking it;
   * copy it first ([...this.holders(k)]) where a hook might.
   */
  holders(key: string): ReadonlySet<Perm> {
    this.fresh();
    const found = this.reg.get(key) ?? NONE;
    if (!this.rules.length) {
      return found;
    }
    const more = this.rules.filter(rule => rule.keys.includes(key) && !rule.until(this)).map(rule => rule.source);
    return more.length ? new Set([...found, ...more]) : found;
  }

  /**
   * Rules a resolving spell or ability sets up for a while that no permanent carries, such as "prevent all damage
   * that would be dealt to you until your next turn" or "spells you cast this turn cost {1} less". Each is a source
   * with the hooks and flags of a card, which the engine asks alongside the permanents' own until `until` is true,
   * and whose `ctrl` is the player who set it up. It is never on the battlefield and its triggers are not heard.
   */
  rules: { source: Perm; until: (game: any) => boolean; keys: string[] }[] = [];
  addRule(ctrl: number, name: string, parts: Pick<Partial<CardDef>, 'h' | 'flags'>, until: (game: any) => boolean) {
    const id = this.newId('r');
    const cardDef = { ...blankDef(name), ...parts };
    const source: Perm = {
      id,
      card: { id, name: derive(cardDef), owner: ctrl },
      ctrl,
      tapped: false,
      sick: false,
      damage: 0,
      dt: false,
      counters: {},
      mods: [],
      token: true,
      used: {},
      ts: this.stamp(),
    };
    this.rules.push({ source, until, keys: keysOf(cardDef).filter(k => !k.startsWith('on:')) });
    return source;
  }

  /**
   * How many times each step has begun, for each player whose turn it was and for anyone ("any:end"), which is how
   * an effect that lasts "until your next end step" knows that it is over.
   */
  begun: Record<string, number> = {};

  stack: StackItem[] = [];

  turn = 0;

  active = 0;

  step = 'pregame';

  prio: number | null = null;

  passes = 0;

  /**
   * target: the planeswalker an attacker is attacking; without one it attacks the defending player.
   */
  combat: { attackers: { id: string; blockers: string[]; blocked: boolean; target?: string }[] } | null = null;

  fsStage = 0;

  fsDealt = new Set<string>();

  pending: Pending | null = null;
  asks: Pending[] = []; // questions waiting behind the pending one (see Zones.ask)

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

  /**
   * Things set to happen later: at the beginning of an end step, or when something happens during this turn.
   */
  delayed: { at: 'end'; yours?: number; ctrl: number; name: string; text: string; fn: () => void }[] = [];

  /**
   * `until` is the last turn it lasts through; without one it ends with this turn. One with `modes` is put on the
   * stack as a triggered ability with those modes and targets; otherwise `fn` is what it does.
   */
  turnTrigs: {
    on: string;
    test: (event: any) => boolean;
    ctrl: number;
    name: string;
    text: string;
    fn?: (event: any) => void;
    modes?: Mode[];
    until?: number;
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
    this.players = names
      .map((name, i) => ({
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
        library: this.shuffle(decks[i].map(n => this.newCard(n, i))),
      }))
      .map(keepZones);
    for (const name of sides.flat()) {
      this.enable(def(name));
    }
  }

  /**
   * Every card object the game makes comes from here, so the mechanics its card needs are switched on with it.
   */
  newCard(name: string, owner: number): Card {
    this.enable(def(name));
    return { id: this.newId('c'), name, owner };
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

  /**
   * Last known information (CR 608.2h) of the permanents that have left the battlefield, by id (see Zones.leaveAll()).
   * ponytail: kept for the whole game, one small record per permanent that left; drop old ones if games get long.
   */
  protected departed = new Map<string, Lki>();
  lki(id?: string | null): Lki | undefined {
    return id ? this.departed.get(id) : undefined;
  }

  /**
   * What a spell is: the face it was cast as, or its card.
   */
  spellDef(item: StackItem): CardDef {
    return this.typed(def(item.face ?? item.card!.name), item.ctrl);
  }

  /**
   * What a card that is not on the battlefield is to the game: its own card, with the subtypes that a `cardSubs`
   * hook gives it ("creature spells you control and creature cards you own that aren't on the battlefield are the
   * chosen type as well"). `owner` is the card's owner, or the controller of a spell.
   * ponytail: asked where the engine itself reads such a card's types, which is casting, the stack and the filters
   * of searches and targets. A hand-written card that reads def(card.name).subtypes sees the printed card.
   */
  typed(cardDef: CardDef, owner: number): CardDef {
    const givers = this.holders('h:cardSubs');
    if (!givers.size) {
      return cardDef;
    }
    const more = [...givers]
      .flatMap(source => this.defOf(source).h?.cardSubs?.(this, source, cardDef, owner) || [])
      .filter(type => !cardDef.subtypes.includes(type));
    if (!more.length) {
      return cardDef;
    }
    const key = `${cardDef.name}+${[...new Set(more)].join(' ')}`;
    let made = this.typedDefs.get(key);
    if (!made) {
      made = { ...cardDef, subtypes: [...new Set([...cardDef.subtypes, ...more])] };
      this.typedDefs.set(key, made);
    }
    return made;
  }

  protected typedDefs = new Map<string, CardDef>();

  /**
   * The card a permanent is before any effect of layer 4 or later: the face it shows, or what it is a copy of.
   */
  protected faceDef(permanent: Perm): CardDef {
    return def(permanent.face ?? permanent.as ?? permanent.card.name);
  }

  defOf(permanent: Perm): CardDef {
    const cardDef = this.faceDef(permanent);
    // The quick answer first: this is asked more than anything else.
    if (!permanent.mods?.length && !permanent.perma?.length && !this.holders('h:types').size) {
      return cardDef;
    }
    const mods = this.typeMods(permanent);
    if (!mods.some(boost => boost.blank)) {
      return cardDef;
    }
    const subs = mods.findLast(boost => boost.subs)?.subs;
    // CR 113.10-style "loses all abilities": the same card with nothing printed in its text box. With its subtypes
    // set by an effect, a land keeps the mana abilities of the basic land types it has now (CR 305.7).
    const key = subs ? `${cardDef.name}|${subs.join(' ')}` : cardDef.name;
    let blank = this.blanks.get(key);
    if (!blank) {
      const mana = (subs ?? []).filter(sub => BASICS[sub]).map(sub => ({ colors: [BASICS[sub]] }));
      blank = { ...cardDef, keywords: [], triggers: [], activated: [], mana, anthems: [], flags: [] };
      for (const k of ['h', 'ward', 'pwGrant', 'prep', 'zoneAbs', 'cda', 'yourTurnKws', 'station', 'attach'] as const) {
        delete blank[k];
      }
      this.blanks.set(key, blank);
    }
    return blank;
  }

  protected blanks = new Map<string, CardDef>();

  /**
   * CR 613.7: the clock that timestamps come from. A permanent takes one as it enters the battlefield, as it becomes
   * attached and as it turns to another face, and an effect takes one when it is made. Within a layer the effects
   * apply in this order, so the latest has the last word.
   */
  protected clock = 0;
  stamp() {
    this.stampNew();
    this.clock += 1;
    return this.clock;
  }
  /**
   * Effects are put on a permanent's lists and on `lasting` without a timestamp, and are given one here: before the
   * next timestamp is handed out, and before they are first read. An exception of a copy effect is part of what the
   * permanent copies (layer 1), so it is older than every other effect.
   * ponytail: effects made between two calls are stamped in the order of the lists (each permanent's `perma`, its
   * `mods`, then `lasting`) and not in the order they were made; stamp them where they are made if two effects of
   * one instruction ever have to be told apart.
   */
  protected stampNew() {
    const next = (effect: { ts?: number; copiable?: boolean }) => {
      if (effect.ts !== undefined) {
        return;
      }
      if (!effect.copiable) {
        this.clock += 1;
      }
      effect.ts = effect.copiable ? 0 : this.clock;
    };
    for (const permanent of this.battlefield) {
      permanent.perma?.forEach(next);
      permanent.mods?.forEach(next);
    }
    this.lasting.forEach(next);
  }

  /**
   * The effects on the permanent itself, in timestamp order.
   */
  own(permanent: Perm): Boost[] {
    // A stand-in for a card that is not on the battlefield, which some questions are asked about, has no effects.
    const mods = permanent.mods ?? [];
    let all = permanent.perma?.length ? [...permanent.perma, ...mods] : mods;
    if (!all.length) {
      return all;
    }
    if (all.some(boost => boost.ts === undefined)) {
      this.stampNew();
      // A permanent that has left the battlefield is still asked about.
      for (const boost of all) {
        boost.ts ??= boost.copiable ? 0 : this.stamp();
      }
    }
    if (all.some(boost => boost.whileCounter)) {
      all = all.filter(boost => !boost.whileCounter || (permanent.counters[boost.whileCounter] ?? 0) > 0);
    }
    return byStamp(all);
  }

  /**
   * How many permanents this player controls whose card carries the flag.
   */
  has(playerIndex: number, flag: string) {
    let n = 0;
    for (const permanent of this.holders(`flag:${flag}`)) {
      if (permanent.ctrl === playerIndex && this.defOf(permanent).flags?.includes(flag)) {
        n += 1;
      }
    }
    return n;
  }
  /**
   * The permanents whose card carries the flag right now, whoever controls them.
   */
  flagged(flag: string) {
    return [...this.holders(`flag:${flag}`)].filter(permanent => this.defOf(permanent).flags?.includes(flag));
  }

  /**
   * The permanent whose type-changing effects are being gathered and the ones found so far, which is what a hook
   * that asks about that permanent is told.
   */
  protected typing: { perm: Perm; seen: Partial<Boost>[] } | null = null;
  /**
   * The effects that change what a permanent is, in timestamp order: its own, and what the static abilities of other
   * permanents say (their `types` hooks). The readers below apply them layer by layer (CR 613.1): types and subtypes
   * in layer 4, the loss of all abilities in layer 6, base power and toughness in layer 7b.
   *
   * CR 613.8: an effect waits for another of its layer that changes what it applies to or what it does. A hook that
   * asks about the permanent is therefore told of every effect but its own, whatever their timestamps, and with more
   * than one hook they are all asked a second time, so that the earlier ones hear what the later ones said.
   * ponytail: two rounds stand in for the ordering by dependency; a chain of three hooks that each wait for the next
   * would need a third. A hook that asks about a different permanent is told of that permanent's own effects only.
   */
  protected typeMods(permanent: Perm): Partial<Boost>[] {
    const own = this.own(permanent);
    const givers = this.holders('h:types');
    if (!givers.size) {
      return own;
    }
    if (this.typing) {
      return this.typing.perm === permanent ? this.typing.seen : own;
    }
    const sources = byStamp([...givers]);
    const found = new Map<Perm, Partial<Boost>>();
    const all = (but?: Perm) => {
      const rest = [...found].flatMap(([source, change]) => (source === but ? [] : [change]));
      return rest.length ? byStamp([...own, ...rest]) : own;
    };
    const typing = { perm: permanent, seen: own as Partial<Boost>[] };
    this.typing = typing;
    try {
      for (let round = sources.length > 1 ? 2 : 1; round > 0; round -= 1) {
        for (const source of sources) {
          typing.seen = all(source);
          const change = this.typeChange(source, permanent);
          if (change) {
            found.set(source, change);
          } else {
            found.delete(source);
          }
        }
      }
    } finally {
      this.typing = null;
    }
    return all();
  }

  /**
   * What the `types` hook of one permanent says of another, with the timestamp of its source. CR 613.6: an effect
   * that starts to apply in one layer goes on applying in the later ones, even if its source loses the ability on
   * the way. So a source that has lost its abilities (layer 6) still does all that its hook says when that changes
   * types (layer 4), and nothing when it would only start in layer 6 or later.
   */
  protected typeChange(source: Perm, permanent: Perm): Partial<Boost> | undefined {
    const live = this.defOf(source).h?.types;
    const change = (live ?? this.faceDef(source).h?.types)?.(this, source, permanent);
    if (!change) {
      return undefined;
    }
    const early = change.types || change.subs || change.add || change.legendary !== undefined;
    return live || early ? { ...change, ts: source.ts } : undefined;
  }

  /**
   * Layer 4 (CR 613.1d): the permanent's card types and subtypes once every effect that changes them has applied, in
   * timestamp order. An effect that sets them replaces what was there, what earlier effects added included
   * (CR 205.1a), and an effect that adds keeps it. A card type is written in lower case and a subtype with a capital.
   */
  protected typeLine(permanent: Perm): { types: string[]; subs: string[] } {
    const cardDef = this.defOf(permanent);
    let { types, subtypes: subs } = cardDef;
    if (!types.includes('creature') && this.mechanics.some(each => each.isCreature?.(this, permanent, cardDef))) {
      types = [...types, 'creature'];
    }
    if (!permanent.mods?.length && !permanent.perma?.length && !this.holders('h:types').size) {
      return { types, subs };
    }
    for (const mod of this.typeMods(permanent)) {
      if (mod.types) {
        types = mod.types;
      }
      if (mod.subs) {
        subs = mod.subs;
      }
      for (const type of mod.add ?? []) {
        if (type[0] !== type[0].toUpperCase()) {
          types = types.includes(type) ? types : [...types, type];
        } else if (!subs.includes(type)) {
          subs = [...subs, type];
        }
      }
    }
    return { types, subs };
  }

  /**
   * Layer 6 (CR 613.1f): the timestamp of the latest effect that takes all of the permanent's abilities away, or -1.
   * The abilities it was given before then went with its own, and the ones it has been given since stay.
   */
  lostAt(permanent: Perm): number {
    if (!permanent.mods?.length && !permanent.perma?.length && !this.holders('h:types').size) {
      return -1;
    }
    return this.typeMods(permanent).findLast(boost => boost.blank)?.ts ?? -1;
  }
  /**
   * Whether an effect has the permanent without its abilities right now.
   */
  blanked(permanent: Perm) {
    return this.lostAt(permanent) >= 0;
  }
  /**
   * The effects whose abilities the permanent has: every effect but those from before it lost all abilities.
   */
  protected granting(permanent: Perm): Boost[] {
    const lost = this.lostAt(permanent);
    const boosts = this.boosts(permanent);
    return lost < 0 ? boosts : boosts.filter(boost => boost.ts! >= lost);
  }

  /**
   * Layer 5 (CR 613.1e), and the name: the latest effect that sets them has the last word.
   * ponytail: an effect that changes colours or the name is read here and nowhere else, so the few places that
   * still read the printed card (a spell's cost reductions, the Federation count) do not see it.
   */
  colorsOf(permanent: Perm): string[] {
    return this.boosts(permanent).findLast(boost => boost.colors)?.colors ?? this.defOf(permanent).colors;
  }

  nameOf(permanent: Perm): string {
    return this.boosts(permanent).findLast(boost => boost.name)?.name ?? this.defOf(permanent).name;
  }

  /**
   * Every instance of ward a permanent has, printed or given to it, each of which triggers on its own (CR 702.21b):
   * `n` for a mana cost, `alt` for a cost that is not mana. Those with a cost that is not mana come first.
   */
  ward(permanent: Perm): { n?: number; alt?: CardDef['wardAlt'] }[] {
    const cardDef = this.defOf(permanent);
    const boosts = this.granting(permanent);
    return [
      ...[cardDef.wardAlt, ...boosts.map(boost => boost.wardAlt)].flatMap(alt => (alt ? [{ alt }] : [])),
      ...[cardDef.ward, ...boosts.map(boost => boost.ward)].flatMap(n => (n ? [{ n }] : [])),
    ];
  }

  /**
   * Whether the quality named after "hexproof from" or "protection from" describes a permanent or a card. `ctrl` is
   * who controls it, which a permanent says itself; "player:P<n>" is a quality of everything that player controls,
   * as "protection from each of your opponents" is written.
   * A permanent that has left is described as it last existed (its Lki).
   */
  describes(quality: string, what?: Perm | Lki | CardDef, ctrl?: number): boolean {
    if (quality === 'everything') {
      return true;
    }
    if (quality.startsWith('player:')) {
      const owner = ctrl ?? (what && 'ctrl' in what ? what.ctrl : undefined);
      return owner !== undefined && quality === `player:P${owner}`;
    }
    if (!what) {
      return false;
    }
    const gone = 'lki' in what ? what : undefined;
    const permanent = !gone && 'ctrl' in what ? (what as Perm) : undefined;
    const cardDef = what as CardDef;
    const colors = permanent ? this.colorsOf(permanent) : (gone ?? cardDef).colors;
    if (COLOR_WORDS[quality]) {
      return colors.includes(COLOR_WORDS[quality]);
    }
    if (quality === 'multicolored') {
      return colors.length > 1;
    }
    if (quality === 'monocolored') {
      return colors.length === 1;
    }
    const one = quality.replace(/ies$/, 'y').replace(/s$/, '');
    // A card type is written in lower case and a subtype with a capital, whichever way the keyword was spelled.
    const names = [one, one[0].toUpperCase() + one.slice(1)];
    if (permanent) {
      return names.some(name => this.hasType(permanent, name));
    }
    if (gone) {
      return names.some(name => gone.types.includes(name));
    }
    return names.some(name => cardDef.types.includes(name) || cardDef.subtypes.includes(name));
  }

  /**
   * Whether one of these keywords ("hexproof from red", "protection from creatures") covers the source, which `ctrl`
   * controls when it is a card and not a permanent.
   */
  guards(kws: Set<string>, prefix: string, what?: Perm | Lki | CardDef, ctrl?: number) {
    for (const keyword of kws) {
      if (keyword.startsWith(prefix) && this.describes(keyword.slice(prefix.length), what, ctrl)) {
        return true;
      }
    }
    return false;
  }

  subtypes(permanent: Perm): string[] {
    return this.typeLine(permanent).subs;
  }

  /**
   * "Strange new worlds" and "Federation" counts.
   */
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
        .flatMap(permanent => this.subtypes(permanent).filter(type => !['Spacecraft', 'Equipment'].includes(type))),
    ).size;
  }

  /**
   * Effects that last past the end of the turn, such as "until your next turn" or "until this card is cast from
   * exile". `until` says when the effect is over; it is asked every time the effect would apply, so an effect that
   * ends on an event stops at that moment, and the list is swept at the start of each turn.
   */
  lasting: { until: (game: any) => boolean; boost: (permanent: Perm) => Boost | undefined; ts?: number }[] = [];

  /**
   * What happened this turn (see TurnLog), and the rules effects have set up for a while (see Restriction).
   */
  turnLog: TurnLog = newTurnLog();

  restrictions: Restriction[] = [];
  restrict(rule: Restriction) {
    this.restrictions.push(rule);
  }

  /**
   * Why something is not allowed: the first answer of the hook `hook` of a permanent, or of a restriction's `kind`.
   * The hook is called as (game, source, ...args) and a restriction's test as (game, ...args).
   */
  protected barred(hook: string, kind: keyof Restriction, ...args: any[]): string | null {
    for (const source of this.holders(`h:${hook}`)) {
      const why = (this.defOf(source).h as any)?.[hook]?.(this, source, ...args);
      if (why) {
        return why;
      }
    }
    for (const rule of this.restrictions) {
      const why = !rule.until(this) && (rule[kind] as any)?.(this, ...args);
      if (why) {
        return why;
      }
    }
    return null;
  }

  phased: Perm[] = [];
  /**
   * Tests set this to stop the engine passing or choosing on a player's behalf.
   */
  fullControl = false;

  extraTurns: number[] = [];

  casts = [0, 0]; // spells each player has cast this game

  atCleanup: (() => void)[] = [];

  /**
   * Abilities that cards in exile have been given, by card id.
   */
  exileAbs = new Map<string, { by: number; ab: any; ref?: CardRef }>();
  /**
   * Abilities that cards in graveyards have been given (see giveCardAbility), by card id.
   */
  gyAbs = new Map<string, { by: number; ab: any; until?: (game: any) => boolean }[]>();

  /**
   * The player an Aura with "enchant player" is attached to.
   */
  enchantedPlayer(permanent: Perm): number | undefined {
    const found = permanent.attached?.match(/^P([01])$/);
    return found ? +found[1] : undefined;
  }

  label(permanent: Perm) {
    return `${this.nameOf(permanent)} (${permanent.id})`;
  }

  pname(i: number) {
    return this.players[i].name;
  }

  isCreature(permanent: Perm) {
    return this.typeLine(permanent).types.includes('creature');
  }

  hasType(permanent: Perm, type: string) {
    const cardDef = this.defOf(permanent);
    // ponytail: an emblem is kept on the battlefield list so its abilities work, but it is not a permanent.
    if (cardDef.types.includes('emblem')) {
      return type === 'emblem';
    }
    if (type === 'permanent') {
      return true;
    }
    const { types, subs } = this.typeLine(permanent);
    return types.includes(type) || subs.includes(type);
  }

  /**
   * Whether a permanent is legendary right now: an effect may make it so or not, and otherwise its card says.
   */
  isLegendary(permanent: Perm): boolean {
    const set = byStamp([...this.typeMods(permanent), ...this.boosts(permanent)]).findLast(
      boost => boost.legendary !== undefined,
    )?.legendary;
    return set ?? (!permanent.nonLegend && this.defOf(permanent).legendary);
  }

  /**
   * A permanent's card types and subtypes as they are right now, effects that change them included.
   */
  kindsOf(permanent: Perm): string[] {
    const { types, subs } = this.typeLine(permanent);
    return [...new Set([...types, ...subs])];
  }

  bump(playerIndex: number, key: string, n = 1) {
    const { stats } = this.players[playerIndex];
    stats[key] = (stats[key] ?? 0) + n;
  }

  inCombatDamage = false;
  /**
   * Permissions effects have handed out to play a card from exile or a graveyard, by card id.
   */
  grants = new Map<string, Grant>();
  /**
   * CR 406.3: cards in exile face down, each with the seats that may look at it. Nobody else is shown what it is,
   * in game.view or in the log. Push a seat onto a card's list for "you may look at that card".
   */
  hidden = new Map<Card, number[]>();
  /**
   * Whether the seat may see what the card is (null is the spectator, who sees everything).
   */
  sees(seat: number | null, card: Card) {
    const lookers = this.hidden.get(card);
    return seat === null || !lookers || lookers.includes(seat);
  }
  /**
   * CR 400.7: the permission is for the card as the object it is in that zone, so it is gone once the card leaves the
   * zone, even if it comes back. A card that is not in that zone when it is granted one gets none.
   * ponytail: `terms` is kept as given (a caller may compare it or have getters on it), with the object added to it.
   */
  grant(card: Card, terms: Grant) {
    const ref = this.ref(card);
    terms.ref = ref?.zone === terms.zone ? ref : undefined;
    this.grants.set(card.id, terms);
  }
  /**
   * The permission an effect has handed out for this card, while it still holds for the card as it is now.
   */
  granted(card: Card): Grant | undefined {
    const terms = this.grants.get(card.id);
    return terms && this.same(terms.ref) ? terms : undefined;
  }
  /**
   * The object a card is now, in the zone it is in (see CardRef), or undefined when it is in none of them.
   */
  ref(card: Card): CardRef | undefined {
    const zone = this.whereIs(card)?.name;
    return zone && { card, zc: card.zc ?? 0, zone };
  }
  /**
   * Whether the card is still the object `ref` describes: it has not been put into any zone since, and is still in
   * that zone.
   */
  same(ref?: CardRef) {
    return !!ref && (ref.card.zc ?? 0) === ref.zc && this.whereIs(ref.card)?.name === ref.zone;
  }
  /**
   * The zone a card is in, by name and as the list itself.
   */
  whereIs(card: Card): { name: Zone; cards: Card[] } | undefined {
    for (const player of this.players) {
      for (const name of ['hand', 'graveyard', 'exile', 'library'] as const) {
        if (player[name].includes(card)) {
          return { name, cards: player[name] };
        }
      }
    }
    return undefined;
  }

  /**
   * A number on an effect is either printed or computed when the effect resolves.
   */
  amt(value: any, ctx: { ctrl: number; source?: string; x?: number }): number {
    if (typeof value !== 'string') {
      return value ?? 0;
    }
    const neg = value[0] === '-';
    const val = this.namedAmount(neg ? value.slice(1) : value, ctx);
    return neg ? -val : val;
  }

  /**
   * The computed amounts a card can name in place of a printed number.
   */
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
        return src ? this.power(src) : (this.lki(ctx.source)?.power ?? 0);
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
      case 'lands':
        return this.battlefield.filter(permanent => permanent.ctrl === me && this.hasType(permanent, 'land')).length;
      default:
        return 0;
    }
  }

  /**
   * Every effect on a permanent that is not about its types, in timestamp order: its own, the lasting ones, and what
   * the static abilities of other permanents give it, each with the timestamp of its source.
   */
  protected boosts(permanent: Perm): Boost[] {
    const out = [...this.own(permanent)];
    const creature = this.isCreature(permanent);
    for (const lasting of this.lasting) {
      if (lasting.ts === undefined) {
        this.stampNew();
      }
      const boost = !lasting.until(this) && lasting.boost(permanent);
      if (boost) {
        out.push({ ...boost, ts: lasting.ts });
      }
    }
    for (const source of this.holders('boost')) {
      const cardDef = this.defOf(source);
      const { ts } = source;
      const boost = cardDef.h?.boost?.(this, source, permanent);
      if (boost) {
        out.push({ p: 0, t: 0, kws: [], ...boost, ts });
      }
      if (source.attached === permanent.id && cardDef.attach) {
        out.push({ ...cardDef.attach, ts });
      }
      if (creature && source.ctrl === permanent.ctrl) {
        for (const anthem of cardDef.anthems) {
          if (
            (!anthem.other || source !== permanent) &&
            (!anthem.artifactOnly || this.hasType(permanent, 'artifact'))
          ) {
            out.push({ ...anthem, ts });
          }
        }
      }
      // CR 613.6: what a source that has lost its abilities (layer 6) says still applies when it sets the name or
      // the colours, which come before that, and then all of it does.
      const face = cardDef.h?.boost ? undefined : this.faceDef(source).h?.boost;
      const early = face?.(this, source, permanent);
      if (early && (early.colors || early.name)) {
        out.push({ p: 0, t: 0, kws: [], ...early, ts });
      }
    }
    return byStamp(out);
  }

  /**
   * Layer 6 (CR 613.1f): the keywords of its card, then what each effect gives and takes away, in timestamp order.
   * An effect from before the permanent lost all abilities gives it no ability any more. What such an effect says
   * the permanent can't or must do is not an ability of the permanent, though the engine keeps it with the keywords
   * ("can't attack or block" from an Aura), so that part of it stays.
   * ponytail: a keyword a mechanic gives (a counter's, say) counts as older than every effect that takes one keyword
   * away; `lost` tells the mechanic when the permanent last lost all abilities, so it can leave out what is older.
   */
  kws(permanent: Perm): Set<string> {
    const cardDef = this.defOf(permanent);
    const k = new Set(cardDef.keywords);
    const lost = this.lostAt(permanent);
    for (const mechanic of this.mechanics) {
      mechanic.keywords?.(this, permanent, cardDef, k, lost);
    }
    if (cardDef.yourTurnKws && this.active === permanent.ctrl) {
      for (const x of cardDef.yourTurnKws) {
        k.add(x);
      }
    }
    for (const boost of this.boosts(permanent)) {
      const gone = boost.ts! < lost;
      for (const x of boost.kws) {
        if (!gone || NOT_AN_ABILITY.test(x)) {
          k.add(x);
        }
      }
      if (gone) {
        continue;
      }
      for (const name of boost.gains ?? []) {
        for (const x of def(name).keywords) {
          k.add(x);
        }
      }
      for (const x of boost.lose ?? []) {
        k.delete(x);
      }
    }
    return k;
  }

  /**
   * Layers 7a and 7b (CR 613.4a-b): base power and toughness are what the latest effect to set them says, whether
   * that is an effect on the permanent or another permanent's `types` hook, and else what the card defines.
   * Layer 7c (CR 613.4c) is in power() and toughness(), which add the counters and every effect that changes them.
   */
  protected basePT(permanent: Perm): [number, number] {
    const cardDef = this.defOf(permanent);
    return (
      this.typeMods(permanent).findLast(boost => boost.base)?.base ??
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
    const boosts = this.boosts(permanent);
    return (
      this.basePT(permanent)[0] +
      (permanent.counters['+1/+1'] ?? 0) -
      (permanent.counters['-1/-1'] ?? 0) +
      boosts.reduce((total, boost) => total + boost.p, 0)
    );
  }

  toughness(permanent: Perm) {
    const boosts = this.boosts(permanent);
    return (
      this.basePT(permanent)[1] +
      (permanent.counters['+1/+1'] ?? 0) -
      (permanent.counters['-1/-1'] ?? 0) +
      boosts.reduce((total, boost) => total + boost.t, 0)
    );
  }

  matches(filter: Filter | undefined, permanent: Perm, ctrl: number, source?: string): boolean {
    if (!filter) {
      return true;
    }
    if (filter.types && !filter.types.some(type => this.hasType(permanent, type))) {
      return false;
    }
    if (filter.not?.some(type => this.hasType(permanent, type))) {
      return false;
    }
    if (filter.nontoken && permanent.token) {
      return false;
    }
    if (filter.token && !permanent.token) {
      return false;
    }
    if (filter.colors && !filter.colors.some(color => this.colorsOf(permanent).includes(color))) {
      return false;
    }
    if (filter.ctrl === 'you' && permanent.ctrl !== ctrl) {
      return false;
    }
    if (filter.ctrl === 'opp' && permanent.ctrl === ctrl) {
      return false;
    }
    if (filter.other && permanent.id === source) {
      return false;
    }
    if (filter.tapped && !permanent.tapped) {
      return false;
    }
    if (filter.attacking || filter.blocking) {
      const att = !!this.combat?.attackers.some(attack => attack.id === permanent.id);
      const blk = !!this.combat?.attackers.some(attack => attack.blockers.includes(permanent.id));
      if (!((filter.attacking && att) || (filter.blocking && blk))) {
        return false;
      }
    }
    if (filter.powerGE !== undefined && this.power(permanent) < filter.powerGE) {
      return false;
    }
    if (filter.mvLE !== undefined && this.defOf(permanent).mv > filter.mvLE) {
      return false;
    }
    if (filter.mvGE !== undefined && this.defOf(permanent).mv < filter.mvGE) {
      return false;
    }
    if (filter.toughnessGE !== undefined && this.toughness(permanent) < filter.toughnessGE) {
      return false;
    }
    if (filter.kw && !this.kws(permanent).has(filter.kw)) {
      return false;
    }
    if (filter.legendary !== undefined && this.isLegendary(permanent) !== filter.legendary) {
      return false;
    }
    if (filter.basic !== undefined && !!this.defOf(permanent).basic !== filter.basic) {
      return false;
    }
    if (filter.counter && !permanent.counters[filter.counter]) {
      return false;
    }
    if (filter.entered && permanent.used.entered !== this.turn) {
      return false;
    }
    return !filter.or || filter.or.some(branch => this.matches(branch, permanent, ctrl, source));
  }

  protected cardMatches(filter: Filter | undefined, card: Card, face?: string): boolean {
    const cardDef = this.typed(def(face ?? card.name), card.owner);
    if (filter?.colors && !filter.colors.some(x => cardDef.colors.includes(x))) {
      return false;
    }
    if (filter?.mvLE !== undefined && cardDef.mv > filter.mvLE) {
      return false;
    }
    if (filter?.mvGE !== undefined && cardDef.mv < filter.mvGE) {
      return false;
    }
    if (filter?.legendary !== undefined && cardDef.legendary !== filter.legendary) {
      return false;
    }
    if (filter?.basic !== undefined && !!cardDef.basic !== filter.basic) {
      return false;
    }
    if (filter?.not?.some(type => cardDef.types.includes(type) || cardDef.subtypes.includes(type))) {
      return false;
    }
    if (filter?.or && !filter.or.some(branch => this.cardMatches(branch, card, face))) {
      return false;
    }
    return (
      !filter?.types ||
      filter.types.some(type =>
        type === 'permanent'
          ? !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery')
          : cardDef.types.includes(type) || cardDef.subtypes.includes(type),
      )
    );
  }

  /**
   * `aim` says what the targets are for: the event behind a triggered ability, and the spell that is choosing.
   */
  candidates(spec: TargetSpec, ctrl: number, source?: string, aim: Aim = {}): string[] {
    const src = this.perm(source);
    // CR 113.7a: an ability whose source has left the battlefield chooses as that source last existed.
    const gone = src ? undefined : this.lki(source);
    const chooser = src ?? gone ?? aim.by;
    const artifact = src ? this.hasType(src, 'artifact') : !!gone?.types.includes('artifact');
    // CR 702.11d and 702.16b: hexproof from a quality stops opponents, protection from one stops everybody, and
    // shroud (CR 702.18a) stops everybody too. An `ignoreHexproof` hook lets the chooser target the permanent as
    // though it had no hexproof.
    const ignores = (permanent: Perm) =>
      [...this.holders('h:ignoreHexproof')].some(holder =>
        this.defOf(holder).h?.ignoreHexproof?.(this, holder, ctrl, permanent),
      );
    const canTarget = (permanent: Perm) => {
      const kws = this.kws(permanent);
      if (kws.has('shroud') || this.guards(kws, 'protection from ', chooser, ctrl)) {
        return false;
      }
      return (
        permanent.ctrl === ctrl ||
        (!(artifact && this.defOf(permanent).flags?.includes('noArtifactAbilities')) &&
          ((!kws.has('hexproof') && !this.guards(kws, 'hexproof from ', chooser, ctrl)) || ignores(permanent)))
      );
    };
    const pls = ['P0', 'P1'].filter(
      (_, i) =>
        i === ctrl ||
        (!this.players[i].stats.hexproof &&
          !this.has(i, 'playerHexproof') &&
          ![...this.holders('h:playerHexproof')].some(giver => this.defOf(giver).h?.playerHexproof?.(this, giver, i))),
    );
    // A hand-written pick says what fits the card; the permanents and players among them must still be
    // targetable.
    if (spec.pick) {
      return spec.pick(this, ctrl, source, aim.ev, aim).filter(id => {
        const permanent = this.perm(id);
        if (/^P[01]$/.test(id)) {
          return pls.includes(id);
        }
        return !permanent || canTarget(permanent);
      });
    }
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
              this.cardMatches(spec.filter, item.card!, item.face) &&
              (!spec.filter?.ctrl || (spec.filter.ctrl === 'you') === (item.ctrl === ctrl)),
          )
          .map(item => item.id);
      case 'gy': {
        // "Another target ... card": not the card the ability comes from, whether it is that card or died as it.
        const self = (src ?? gone)?.card;
        return this.players.flatMap((player, i) =>
          spec.yours && i !== ctrl
            ? []
            : player.graveyard
                .filter(
                  card =>
                    this.cardMatches(spec.filter, card) &&
                    !(spec.filter?.other && (card.id === source || card === self)),
                )
                .map(card => card.id),
        );
      }
      default:
        throw new Error(`unknown target zone "${spec.zone}"`);
    }
  }

  /**
   * What an item on the stack brings to the choice of its targets: the event it answers, its X, and the card that is
   * choosing, which is the spell itself, or the card whose ability was activated from a hand, graveyard or exile.
   */
  protected aimOf(item: StackItem): Aim {
    const card: Card | undefined = item.source ? undefined : item.paid?.card;
    return { ev: item.ev, x: item.x, by: item.card ? this.spellDef(item) : (item.by ?? (card && def(card.name))) };
  }

  /**
   * `keep` is what the slots held before, when new targets are chosen for something on the stack: a target left as it
   * was does not have to be legal (CR 115.7d).
   */
  protected checkTargets(
    mode: Mode,
    given: any,
    ctrl: number,
    source?: string,
    aim?: Aim,
    keep: (string | null)[] = [],
  ): (string | null)[] {
    const targets: (string | null)[] = Array.isArray(given) ? given : [];
    if (targets.length > mode.targets.length) {
      throw err('illegal_target', `This takes ${mode.targets.length} target(s), but ${targets.length} were given.`);
    }
    const chosen = mode.targets.map((spec, i) => {
      const targetId = targets[i] ?? null;
      if (targetId === null) {
        if (spec.optional) {
          return null;
        }
        throw err('missing_target', `Target ${i + 1} is required: ${describeTarget(spec)}.`);
      }
      if (targetId !== keep[i] && !this.candidates(spec, ctrl, source, aim).includes(targetId)) {
        throw err('illegal_target', `${targetId} is not a legal choice for target ${i + 1} (${describeTarget(spec)}).`);
      }
      // CR 115.3: the same thing cannot be chosen twice for one instance of the word "target".
      const { group } = spec;
      if (group && targets.some((other, k) => k < i && other === targetId && mode.targets[k].group === group)) {
        throw err('illegal_target', `${targetId} was chosen twice; each of those targets must be different.`);
      }
      return targetId;
    });
    const bad = mode.check?.(this, ctrl, chosen, aim?.ev, aim?.x);
    if (bad) {
      throw err('illegal_target', bad);
    }
    return chosen;
  }

  /**
   * CR 601.2d: how a divided effect is shared out, announced with the targets. One target takes all of it.
   */
  protected shares(
    mode: Mode,
    targets: (string | null)[],
    given: any,
    ctx: { ctrl: number; source?: string; x?: number },
  ): number[] | undefined {
    if (mode.divide === undefined) {
      return undefined;
    }
    const total = this.amt(mode.divide, ctx);
    const parts: number[] = Array.isArray(given) ? given : [];
    if (!targets.some(Boolean)) {
      return targets.map(() => 0);
    }
    if (!parts.length && targets.filter(Boolean).length === 1) {
      return targets.map(id => (id ? total : 0));
    }
    if (
      parts.length !== targets.length ||
      parts.some((part, i) => !Number.isInteger(part) || (targets[i] ? part < 1 : part !== 0)) ||
      parts.reduce((sum, part) => sum + part, 0) !== total
    ) {
      throw err(
        'bad_action',
        `Send "divide" with one whole number for each target slot: at least 1 for a target you chose, 0 for a slot you left empty, adding up to ${total}.`,
      );
    }
    return parts;
  }

  protected modeOf(modes: Mode[], idx: any): Mode {
    if (modes.length === 1) {
      return modes[0];
    }
    if (!Number.isInteger(idx) || !modes[idx]) {
      throw err('missing_mode', `Choose a mode from 0 to ${modes.length - 1}.`);
    }
    return modes[idx];
  }

  /**
   * CR 601.2c and 603.3d: every target that must be chosen has a candidate, and required slots that may not share
   * a target have as many different candidates as there are slots.
   */
  protected targetable(modes: Mode[], ctrl: number, source?: string, aim?: Aim) {
    return modes.some(mode => {
      const needed = mode.targets.filter(spec => !spec.optional);
      if (!needed.every(spec => this.candidates(spec, ctrl, source, aim).length)) {
        return false;
      }
      const groups = new Set(needed.flatMap(spec => (spec.group ? [spec.group] : [])));
      return [...groups].every(group => {
        const slots = needed.filter(spec => spec.group === group);
        return new Set(slots.flatMap(spec => this.candidates(spec, ctrl, source, aim))).size >= slots.length;
      });
    });
  }

  protected modeViews(modes: Mode[], ctrl: number, source?: string, aim?: Aim) {
    return modes.map((mode, index) => {
      // CR 115.3: slots of one instance of "target" share a group and take different objects. A mode may have more
      // than one such group (Shifting Grift's "two target creatures" and "two target artifacts"), and an object may
      // fill a slot in each, so the view numbers the groups from 1.
      const groups = [...new Set(mode.targets.flatMap(spec => (spec.group ? [spec.group] : [])))];
      return {
        mode: index,
        name: mode.name,
        text: mode.text,
        targets: mode.targets.map(spec => ({
          needs: describeTarget(spec),
          optional: !!spec.optional,
          candidates: this.candidates(spec, ctrl, source, aim),
          ...(spec.group && { distinct: groups.indexOf(spec.group) + 1 }),
        })),
        ...(mode.checkText && { check: mode.checkText }),
        ...(mode.slotsFromX && { slotsFromX: true }),
        ...(mode.divide !== undefined && this.divideView(mode.divide, ctrl, source)),
      };
    });
  }

  /**
   * How a mode that divides an amount says so: the total when it is known now, a printed number or a count of the
   * game such as the lands its controller has, and `divideX` when the total is the X still to be chosen.
   */
  protected divideView(divide: number | string, ctrl: number, source?: string) {
    let total: number | undefined;
    if (typeof divide === 'number') {
      total = divide;
    } else if (divide !== 'X') {
      total = this.amt(divide, { ctrl, source });
    }
    return {
      divide: `send "divide" with one whole number per target slot (at least 1 for each target you choose, 0 for an empty slot), adding up to ${total ?? (divide === 'X' ? 'the X you choose' : 'the amount')}`,
      total,
      ...(divide === 'X' && { divideX: true }),
    };
  }

  /**
   * What a unit of mana in a pool may be spent on and what spending it does, for mana an effect added with a
   * restriction or a rider (see the `mana` op). Unrestricted mana has no entry.
   */
  poolRules = new WeakMap<string[], ManaUnit>();

  /**
   * The cards whose abilities a permanent's own effects, and the Auras and Equipment attached to it, have given it
   * (see Boost.gains).
   */
  gained(permanent: Perm): CardDef[] {
    const names: string[] = [];
    const lost = this.lostAt(permanent);
    for (const source of this.holders('boost')) {
      if (source.attached === permanent.id && source.ts! >= lost) {
        names.push(...(this.defOf(source).attach?.gains ?? []));
      }
    }
    if (permanent.mods?.length || permanent.perma?.length) {
      for (const boost of this.own(permanent)) {
        if (boost.ts! >= lost) {
          names.push(...(boost.gains ?? []));
        }
      }
    }
    return names.map(name => def(name));
  }

  /**
   * The cards whose abilities a permanent has from `abilitiesOf` hooks (see Hooks), with or without the triggered ones.
   */
  borrowed(permanent: Perm, triggered = false): CardDef[] {
    const out: CardDef[] = [];
    for (const source of this.holders('h:abilitiesOf')) {
      const got = this.defOf(source).h?.abilitiesOf?.(this, source, permanent);
      if (got && (!triggered || got.triggered)) {
        out.push(...got.names.map(name => def(name)));
      }
    }
    return out;
  }

  /**
   * Why a permanent's `cantActivate` hook or a restriction stops this player activating the ability.
   */
  protected activateBan(playerIndex: number, holder: any, ability: Activated) {
    if (!this.holders('h:cantActivate').size && !this.restrictions.some(rule => rule.activate)) {
      return null;
    }
    return this.barred('cantActivate', 'activate', playerIndex, holder, ability);
  }

  /**
   * Whether a creature may use its {T} abilities although it has not been under its controller's control since
   * their most recent turn began: haste, or a `tapAsHaste` hook.
   */
  ignoresSickness(permanent: Perm) {
    return (
      this.kws(permanent).has('haste') ||
      [...this.holders('h:tapAsHaste')].some(source => this.defOf(source).h?.tapAsHaste?.(this, source, permanent))
    );
  }

  /**
   * An ability's mana cost as it is activated, in the order of CR 601.2f: the X chosen (each {X} adds that much
   * generic mana), then every increase, then every reduction (its own `less`, then the `abilityTax` hooks that take
   * mana off), generic mana never below zero. `holder` is the permanent whose ability it is, or { card } for a card
   * in a hand, graveyard or exile, and `targets` are those chosen; each hook is told the X, the targets and the cost
   * so far (see Hooks.abilityTax).
   */
  abilityCost(
    playerIndex: number,
    ability: Activated,
    holder?: Perm | { card: Card },
    x = 0,
    targets: (string | null)[] = [],
  ): Cost {
    const printed = ability.cost.mana ?? { generic: 0, pips: [] };
    const cost = x && printed.x ? { ...printed, generic: printed.generic + x * (printed.xn ?? 1) } : printed;
    const source = holder && 'id' in holder ? holder.id : undefined;
    const taxers = holder ? [...this.holders('h:abilityTax')] : [];
    const ask = (taxer: Perm, soFar: Cost) =>
      this.defOf(taxer).h?.abilityTax?.(this, taxer, playerIndex, holder, ability, { x, targets, soFar }) ?? 0;
    const first = taxers.map(taxer => ask(taxer, cost));
    let generic = cost.generic + first.reduce((n, more) => n + Math.max(0, more), 0);
    generic -= ability.cost.less ? this.amt(ability.cost.less, { ctrl: playerIndex, source }) : 0;
    taxers.forEach((taxer, i) => {
      if (first[i] < 0) {
        generic += Math.min(0, ask(taxer, { ...cost, generic: Math.max(0, generic) }));
      }
    });
    return generic === cost.generic ? cost : { ...cost, generic: Math.max(0, generic) };
  }

  /**
   * A permanent as a record of what made some mana (see ManaSource).
   */
  manaSource(permanent: Perm): ManaSource {
    return { id: permanent.id, name: this.nameOf(permanent), types: this.kindsOf(permanent), token: permanent.token };
  }

  /**
   * A permanent that "can't be sacrificed" (that keyword) is not, whatever would sacrifice it; and a cost that
   * sacrifices it can't be paid with it (CR 118.3), which is why every cost and choice of what to sacrifice asks this.
   */
  canSacrifice(permanent: Perm) {
    return !this.kws(permanent).has(CANT_SACRIFICE);
  }

  /**
   * Whether mana with this restriction may be spent on what the tags describe (see spendTags and abilityTag).
   */
  protected maySpend({ only }: Pick<ManaUnit, 'only'>, tags: string[]) {
    if (!only) {
      return true;
    }
    if (typeof only !== 'string') {
      return only(tags);
    }
    return only === 'notHand' ? !tags.includes('hand') : tags.includes(only);
  }

  /**
   * The units of mana a player could pay with, each one mana: what is in their pool, then what their untapped
   * permanents' mana abilities add. `prefer` is the player's own choice of sources, permanent ids and "pool:<index>"
   * entries, and only those are offered when it is given.
   */
  protected sources(playerIndex: number, exclude: string[], tag?: string, prefer?: string[]) {
    const tags = (tag ?? '').split(' ');
    const spendable = (unit: ManaUnit) => this.maySpend(unit, tags);
    // `alt` marks a second mana ability of the same permanent: tapping it for one rules out the other. `as` is the
    // colour the unit is spent as, which plan() fills in, and `rider` what spending it on a spell does.
    const out: ManaPlan = [];
    this.players[playerIndex].pool.forEach((colors, poolIdx) => {
      const rule = this.poolRules.get(colors);
      if (rule && !spendable(rule)) {
        return;
      }
      out.push({
        poolIdx,
        colors: colors.filter(color => color !== 'keep'),
        ...(rule?.rider && { rider: rule.rider }),
        ...(rule?.from && { from: rule.from }),
      });
    });
    // A mana ability with more to it than {T} (see ManaUnit) is a group of its own: one activation adds all of its
    // units, and plan() pays its cost once for the group.
    const group = (permanent: Perm, units: ManaUnit[], alt?: number | string, all = units) => {
      const head = all.find(unit => unit.cost || unit.life);
      const kin: ManaGroup = {
        units: [],
        ...(head?.cost && { cost: head.cost }),
        ...(head?.life && { life: head.life }),
        ...(all.some(unit => unit.oneColor) && { oneColor: true }),
      };
      for (const unit of units) {
        const n = unit.amount ? unit.amount(this, permanent) : 1;
        for (let k = 0; k < n; k += 1) {
          kin.units.push({
            perm: permanent,
            colors: unit.colors,
            alt,
            group: kin,
            src: unit,
            ...(unit.sac && { sac: true }),
          });
        }
      }
      out.push(...kin.units);
    };
    const special = (unit: ManaUnit) => !!(unit.cost || unit.life || unit.amount || unit.oneColor);
    // A mana ability costs more or less as any activated ability does (see abilityCost), which gives a plain one a
    // cost of its own.
    const taxed = !!this.holders('h:abilityTax').size;
    const priced = (permanent: Perm, unit: ManaUnit): ManaUnit => {
      if (!taxed) {
        return unit;
      }
      const ability: Activated = {
        cost: { mana: unit.cost, ...(unit.sac ? { sac: true } : { tap: true }) },
        mana: true,
        modes: [],
        text: 'mana ability',
      };
      const cost = this.abilityCost(playerIndex, ability, permanent);
      if (!unit.cost && !cost.generic && !cost.pips.length) {
        return unit;
      }
      return { ...unit, cost };
    };
    // One mana ability that adds every unit at once, whatever gives it to the permanent: its cost is asked about once,
    // and only the units that may be spent on what the tags describe are offered.
    const together = (permanent: Perm, units: ManaUnit[], alt?: number | string) => {
      const all = units.map(unit => priced(permanent, unit));
      const usable = all.filter(unit => spendable(unit));
      if (all.some(special)) {
        group(permanent, usable, alt, all);
        return;
      }
      for (const unit of usable) {
        out.push({
          perm: permanent,
          colors: unit.colors,
          alt,
          src: unit,
          ...(unit.sac && { sac: true }),
          ...(unit.rider && { rider: unit.rider }),
        });
      }
    };
    // CR 605.3: a mana ability is an activated ability, so whatever stops a permanent's activated abilities stops these.
    // ponytail: every mana ability of a permanent is asked about as one ability with {T} in its cost (or a sacrifice,
    // for a Treasure); a rule that told its mana abilities apart by cost would need each asked about on its own.
    const banning = !!this.holders('h:cantActivate').size || this.restrictions.some(rule => rule.activate);
    const barredMana = (permanent: Perm, sac?: boolean) =>
      banning &&
      !!this.activateBan(playerIndex, permanent, {
        mana: true,
        cost: sac ? { sac } : { tap: true },
        text: 'mana ability',
        modes: [],
      });
    const givers = this.holders('h:mana');
    // CR 702.66: delve. Each card exiled from the graveyard pays for {1}; it is offered after every other unit.
    if (tags.includes('delve')) {
      for (const card of this.players[playerIndex].graveyard) {
        if (!exclude.includes(card.id)) {
          out.push({ colors: [], delve: card });
        }
      }
    }
    for (const permanent of this.battlefield) {
      if (permanent.ctrl !== playerIndex || permanent.tapped || exclude.includes(permanent.id)) {
        continue;
      }
      // CR 702.126: improvise. An untapped artifact pays for {1}, as a second way to tap it beside its mana abilities.
      if (tags.includes('improvise') && this.kindsOf(permanent).includes('artifact')) {
        out.push({ perm: permanent, colors: [], improvise: true, alt: 'improvise' });
      }
      // CR 702.51: convoke. An untapped creature pays for {1} or for one mana of a colour it has.
      if (tags.includes('convoke') && this.isCreature(permanent)) {
        out.push({ perm: permanent, colors: this.colorsOf(permanent), convoke: true });
        continue;
      }
      if (this.isCreature(permanent) && permanent.sick && !this.ignoresSickness(permanent)) {
        continue;
      }
      // CR 118.3: a mana ability that costs a sacrifice can't be activated with a permanent that can't be sacrificed.
      const able = (unit: ManaUnit) => !unit.sac || this.canSacrifice(permanent);
      // The mana abilities a card's definition gives the permanent: the plain ones, any one of which may be used, and
      // those with more to them. The tag lists what the mana is for: "hand" for a spell cast from hand, "convoke",
      // and the spell's card types.
      const manaOf = (cardDef: CardDef) => {
        const all = cardDef.mana
          .filter(x => spendable(x) && able(x))
          .map(x =>
            priced(permanent, {
              ...x,
              colors: x.colors.map(color => (color === 'chosen' ? (permanent.note ?? 'C') : color)),
            }),
          );
        return { plain: all.filter(x => !special(x)), more: all.filter(special) };
      };
      const { plain: abilities, more } = manaOf(this.defOf(permanent));
      if (abilities[0]?.sac && this.defOf(permanent).name === 'Treasure' && this.has(playerIndex, 'noSacTreasure')) {
        continue;
      }
      if (barredMana(permanent, abilities[0]?.sac)) {
        continue;
      }
      // ponytail: a creature given "{T}: Add {G}{G}" is offered as two green units; mixing that with its own mana ability is not modelled.
      if (this.isCreature(permanent) && this.has(playerIndex, 'creaturesTapGG')) {
        together(permanent, [{ colors: ['G'] }, { colors: ['G'] }]);
      } else if (abilities.length) {
        out.push({ perm: permanent, colors: [...new Set(abilities.flatMap(x => x.colors))], sac: abilities[0].sac });
      }
      more.forEach((unit, k) => {
        group(permanent, [unit], `m${k}`);
      });
      // Mana abilities a lasting effect has given this permanent, such as "{T}: Add {C}{C}".
      this.lasting.forEach((lasting, i) => {
        // A mana ability it was given before it lost all abilities is gone with the rest (CR 613.1f).
        const has = !lasting.until(this) && (lasting.ts ?? 0) >= this.lostAt(permanent);
        const mana = (has && lasting.boost(permanent)?.mana) || [];
        together(
          permanent,
          mana.map(colors => ({ colors })),
          i + 1,
        );
      });
      // A mana ability a static ability gives it: one tap adds every unit, in place of its other mana abilities.
      let given = 0;
      for (const source of givers) {
        const units = this.defOf(source).h?.mana?.(this, source, permanent) || [];
        given -= 1;
        if (units.every(able)) {
          together(permanent, units, given);
        }
      }
      // The mana abilities of cards whose abilities it has, with their own costs and amounts.
      if (this.holders('h:abilitiesOf').size) {
        for (const other of this.borrowed(permanent)) {
          const theirs = manaOf(other);
          given -= 1;
          if (theirs.plain.length) {
            out.push({
              perm: permanent,
              colors: [...new Set(theirs.plain.flatMap(x => x.colors))],
              sac: theirs.plain[0].sac,
              alt: given,
            });
          }
          const key = given;
          theirs.more.forEach((unit, k) => {
            group(permanent, [unit], `${key}m${k}`);
          });
        }
      }
      if (this.players[playerIndex].stats.mountainsAddR && this.subtypes(permanent).includes('Mountain')) {
        out.push({ perm: permanent, colors: ['R'] });
      }
    }
    // "You may spend mana as though it were mana of any colour" to pay for what the tags describe. `real` keeps the
    // colours the unit really is, which is what a spell records as spent.
    for (const source of this.holders('h:anyColor')) {
      if (!this.defOf(source).h?.anyColor?.(this, source, playerIndex, tags)) {
        continue;
      }
      for (const unit of out) {
        unit.real ??= unit.colors;
        unit.colors = [...new Set([...unit.colors, 'W', 'U', 'B', 'R', 'G'])];
      }
      break;
    }
    // ponytail: a permanent with a second, larger mana ability is tried for that ability first and for its own
    // last, so coloured costs fall on plain lands. That is a good order and not a search over every combination.
    // A mana ability with more to it than {T} comes after every plain one, and a Treasure after that.
    const two = new Set(out.filter(unit => unit.alt).map(unit => unit.perm));
    const rank = (unit: (typeof out)[0]) => {
      if (unit.group) {
        return 3;
      }
      if (unit.alt) {
        return 0;
      }
      return two.has(unit.perm) ? 2 : 1;
    };
    const key = (unit: (typeof out)[0]) => {
      if (unit.delve) {
        return `graveyard:${unit.delve.id}`;
      }
      return unit.perm ? unit.perm.id : `pool:${unit.poolIdx}`;
    };
    const named = prefer ? out.filter(unit => prefer.includes(key(unit))) : out;
    // Improvise and delve come after every unit of mana, so a cost takes them only when the mana falls short.
    const helper = (unit: (typeof out)[0]) => +!!(unit.improvise || unit.delve);
    return named.sort(
      (left, right) =>
        helper(left) - helper(right) ||
        +!!left.perm - +!!right.perm ||
        +!!left.sac - +!!right.sac ||
        rank(left) - rank(right) ||
        left.colors.length - right.colors.length,
    );
  }

  /**
   * Chooses units to pay a cost, `extra` more generic mana and the cost of any mana ability it uses (see ManaUnit).
   * Returns null when they cannot. What gives something up is used only when nothing less can pay: first the sources
   * that cost nothing, then abilities that cost mana, then life the player can spare, then a sacrifice, then
   * improvise and delve, and last a life payment that would leave the player with none.
   */
  protected plan(
    playerIndex: number,
    cost: Cost,
    extra = 0,
    exclude: string[] = [],
    tag?: string,
    prefer?: string[],
  ): ManaPlan | null {
    const units = this.sources(playerIndex, exclude, tag, prefer);
    const { life } = this.players[playerIndex];
    const burden = (unit: ManaPlan[0]) => {
      if (unit.improvise || unit.delve) {
        return 4;
      }
      if (unit.sac) {
        return 3;
      }
      if (unit.group?.life) {
        return unit.group.life < life ? 2 : 5;
      }
      return unit.group?.cost ? 1 : 0;
    };
    const levels = [...new Set([0, ...units.map(burden)])].sort();
    // With two life payments that are only together too much, the last try is the one that spends it all.
    if (levels.includes(2) && !levels.includes(5)) {
      levels.push(5);
    }
    for (const level of levels) {
      const chosen = this.planWith(
        playerIndex,
        units.filter(unit => burden(unit) <= level),
        cost,
        extra,
        level < 5 ? life - 1 : life,
        (kin: ManaGroup) => {
          const ability = { cost: { mana: kin.cost, tap: true }, mana: true, modes: [], text: 'mana ability' };
          const theirs = (this as any).abilityTag(kin.units[0].perm, ability);
          return {
            tags: theirs.split(' '),
            units: this.sources(playerIndex, exclude, theirs, prefer).filter(unit => burden(unit) <= level),
          };
        },
      );
      if (chosen) {
        return chosen;
      }
    }
    return null;
  }

  /**
   * One try at a plan with these units, that pays no more than `spare` life. `payers` finds what may pay for a mana
   * ability's own cost: mana that may be spent on an ability of that permanent, which leaves out convoke, improvise
   * and delve (CR 702.51a) and mana meant for the spell alone. `helpFirst` is the ability whose cost could not be
   * paid in the order given, so this try has what can't pay for it pay for the spell first.
   */
  private planWith(
    playerIndex: number,
    given: ManaPlan,
    cost: Cost,
    extra: number,
    spare: number,
    payers: (kin: ManaGroup) => { tags: string[]; units: ManaPlan },
    helpFirst?: ManaGroup,
  ): ManaPlan | null {
    for (const unit of given) {
      unit.nested = undefined;
    } // what an earlier try left
    let chosen = this.fit(given, cost, extra, []);
    if (!chosen) {
      return null;
    }
    // A mana ability that is used adds all of its units anyway, so they are spent first, which leaves the other
    // sources free to pay for that ability.
    const used = new Set(chosen.flatMap(unit => (unit.group ? [unit.group] : [])));
    if (used.size) {
      const first = given.filter(unit => unit.group && used.has(unit.group));
      chosen = this.fit([...first, ...given.filter(unit => !first.includes(unit))], cost, extra, []);
      chosen ??= this.fit(given, cost, extra, [])!;
    }
    // A mana ability with a cost of its own is paid for from the units left, which may be mana another ability in
    // the plan adds beyond what is needed. Only one level deep: such an ability is not paid for with another.
    // ponytail: when that cost cannot be paid, the plan is made again in one other order and then without that
    // ability, rather than searched for a better one.
    const same = (unit: ManaPlan[0], other: ManaPlan[0]) =>
      unit.perm ? unit.perm === other.perm : unit.poolIdx === other.poolIdx;
    let life = 0;
    let known = given;
    for (const kin of new Set(chosen.flatMap(unit => (unit.group?.cost || unit.group?.life ? [unit.group] : [])))) {
      const { perm } = kin.units[0];
      life += kin.life ?? 0;
      let nested: ManaPlan | null = [];
      let paying: ManaPlan = [];
      if (kin.cost) {
        const { tags, units } = payers(kin);
        paying = units;
        const plain = (unit: ManaPlan[0]) => unit.perm !== perm && !unit.group?.cost && !unit.group?.life;
        const spent = chosen;
        const beside = known.filter(
          unit =>
            unit.perm &&
            plain(unit) &&
            !spent.includes(unit) &&
            spent.some(other => !other.convoke && other.perm === unit.perm && other.alt === unit.alt) &&
            this.maySpend(unit.src ?? {}, tags),
        );
        const fresh = units.filter(unit => plain(unit) && !spent.some(other => same(unit, other)));
        nested = this.fit([...beside, ...fresh], kin.cost, 0, chosen);
        // What the abilities just added make beyond this cost may pay for the next one.
        const added = nested?.filter(unit => fresh.includes(unit)) ?? [];
        known = [
          ...known.filter(unit => !added.some(other => same(unit, other))),
          ...fresh.filter(unit => added.some(other => same(unit, other))),
        ];
      }
      if (!nested && helpFirst !== kin) {
        const able = (unit: ManaPlan[0]) =>
          !unit.convoke && !unit.improvise && !unit.delve && paying.some(other => same(unit, other));
        const order = [...given.filter(unit => !able(unit)), ...given.filter(able)];
        const other = this.planWith(playerIndex, order, cost, extra, spare, payers, kin);
        if (other) {
          return other;
        }
      }
      if (!nested || life > spare) {
        return this.planWith(
          playerIndex,
          given.filter(unit => unit.group !== kin),
          cost,
          extra,
          spare,
          payers,
        );
      }
      for (const unit of nested) {
        unit.nested = true;
        chosen.push(unit);
      }
    }
    return chosen;
  }

  /**
   * The units, from those given, that pay a cost and `extra` more generic mana, each with the colour it is spent
   * as; null when they cannot. `taken` are units already spent on something else.
   */
  protected fit(units: ManaPlan, cost: Cost, extra: number, taken: ManaPlan): ManaPlan | null {
    const used = new Array(units.length).fill(false);
    for (const unit of units) {
      unit.as = undefined;
    } // what an earlier try left
    // A permanent with two mana abilities is tapped for one of them, never both.
    const clash = (unitIndex: number) =>
      !!units[unitIndex].perm &&
      (units.some(
        (value, k) => used[k] && value.perm === units[unitIndex].perm && value.alt !== units[unitIndex].alt,
      ) ||
        (taken.length > 0 &&
          taken.some(value => value.perm === units[unitIndex].perm && value.alt !== units[unitIndex].alt)));
    // The colour a unit of a mana ability that adds mana of one colour must be spent as, once another of its units
    // has a colour.
    const shade = (unit: ManaPlan[0]) =>
      units.find((value, k) => used[k] && value.group === unit.group && value.as)?.as ??
      taken.find(value => value.group === unit.group && value.as)?.as;
    const solve = (i: number): boolean => {
      if (i === cost.pips.length) {
        return true;
      }
      for (let unitIndex = 0; unitIndex < units.length; unitIndex += 1) {
        const unit = units[unitIndex];
        const fixed = unit.group?.oneColor ? shade(unit) : undefined;
        const colors = fixed ? [fixed] : unit.colors;
        if (used[unitIndex] || clash(unitIndex) || !colors.some(color => cost.pips[i].includes(color))) {
          continue;
        }
        used[unitIndex] = true;
        unit.as = colors.find(color => cost.pips[i].includes(color));
        if (solve(i + 1)) {
          return true;
        }
        used[unitIndex] = false;
        unit.as = undefined;
      }
      return false;
    };
    if (!solve(0)) {
      return null;
    }
    let need = cost.generic + extra;
    for (let unitIndex = 0; unitIndex < units.length && need > 0; unitIndex += 1) {
      if (!used[unitIndex] && !clash(unitIndex)) {
        used[unitIndex] = true;
        need -= 1;
      }
    }
    if (need > 0) {
      return null;
    }
    const chosen = units.filter((_, unitIndex) => used[unitIndex]);
    // The colour each unit is spent as. A unit paying generic mana that could make several colours is spent as one
    // not spent yet where it can be, which is how a player paying for converge taps; "spend" asks for others.
    const spent = new Set(chosen.map(unit => unit.as));
    for (const unit of chosen) {
      const kin = unit.group?.oneColor ? shade(unit) : undefined;
      unit.as ??= kin ?? unit.colors.find(color => !spent.has(color)) ?? unit.colors[0] ?? 'C';
      spent.add(unit.as);
    }
    return chosen;
  }

  /**
   * CR 601.2g-h: a player chooses how to pay. `colors` lists colours the mana spent must include (as converge and
   * "if {U}{U} was spent" ask): each takes a hybrid symbol that allows it, or one generic mana, as a symbol of its
   * own. Returns null when the cost cannot include them all.
   */
  protected spending(cost: Cost, colors: string[]): Cost | null {
    const pips = cost.pips.map(pip => [...pip]);
    const claimed = pips.map(() => false);
    let { generic } = cost;
    const fit = (i: number): boolean => {
      if (i === colors.length) {
        return true;
      }
      const color = colors[i];
      for (let k = 0; k < pips.length; k += 1) {
        if (claimed[k] || !pips[k].includes(color)) {
          continue;
        }
        const was = pips[k];
        pips[k] = [color];
        claimed[k] = true;
        if (fit(i + 1)) {
          return true;
        }
        pips[k] = was;
        claimed[k] = false;
      }
      if (generic < 1) {
        return false;
      }
      generic -= 1;
      pips.push([color]);
      claimed.push(true);
      if (fit(i + 1)) {
        return true;
      }
      generic += 1;
      pips.pop();
      claimed.pop();
      return false;
    };
    return fit(0) ? { ...cost, generic, pips } : null;
  }
}
