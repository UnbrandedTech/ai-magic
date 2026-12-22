/**
 * Card database: loads a Scryfall set dump and compiles oracle text into a small effect DSL.
 * ponytail: this is a pattern matcher, not a rules-text parser. A card is `supported` only when
 * every line of its text matched a known pattern; unsupported cards are kept out of packs.
 * To grow the pool, add a pattern here and the matching op in src/engine/effects.ts.
 *
 * @module
 */
import type { Burial, ManaSource, Terms, TokenSpec } from './engine/types.ts';
import { form, translate } from './pie.ts';

export interface Cost {
  generic: number;
  pips: string[][];
  x?: boolean;
  xn?: number; // how many times {X} is in the cost, when that is more than once
}
export interface Filter {
  types?: string[];
  ctrl?: 'you' | 'opp';
  other?: boolean;
  tapped?: boolean;
  attacking?: boolean;
  blocking?: boolean;
  powerGE?: number;
  mvLE?: number;
  mvGE?: number;
  toughnessGE?: number;
  kw?: string; // has this keyword
  legendary?: boolean;
  counter?: string; // has a counter of this kind
  not?: string[];
  nontoken?: boolean;
  token?: boolean;
  colors?: string[];
  entered?: boolean; // entered the battlefield this turn
  basic?: boolean; // has the basic supertype, or with false does not ("nonbasic")
  /**
   * Matches when any one of these does, beside the rest of the filter: "artifact, enchantment, or creature with
   * flying" is three branches, and only the creature's asks for flying.
   */
  or?: Filter[];
}
export interface TargetSpec {
  zone: 'bf' | 'any' | 'player' | 'opp' | 'stack' | 'gy';
  filter?: Filter;
  optional?: boolean;
  yours?: boolean;
  /**
   * A hand-written list of legal targets. `event` is the event that triggered the ability, when one did.
   */
  pick?: (game: any, ctrl: number, source?: string, event?: any, aim?: any) => string[]; // `aim` as candidates() has it
  desc?: string;
  group?: string; // slots that share a group are one "any number of targets": the same thing cannot fill two of them
}
export interface Effect {
  op: string;
  t?: number | 'self' | 'attached' | 'made'; // 'made': each token the mode's last `token` effect made
  n?: any;
  [k: string]: any;
}
export interface Mode {
  name?: string;
  text: string;
  targets: TargetSpec[];
  effects: Effect[];
  ok?: (game: any, self: any, ctrl: number, event?: any) => boolean; // whether this mode may be chosen right now
  /**
   * A rule that spans several targets, such as two cards from one graveyard. Returns why the choice is illegal.
   * `x` is the X chosen for an activated ability with {X} in its cost.
   */
  check?: (game: any, ctrl: number, targets: (string | null)[], event?: any, x?: number) => string | null;
  checkText?: string; // what `check` asks for, in words, which the view shows players with the targets
  /**
   * A mode whose number of targets is worked out as it is put on the stack ("tap X target creatures", "up to that
   * many target creatures", "any number of target creatures"): that many slots like the first of `targets`, none of
   * which may share a target, followed by the rest of `targets`. A triggered ability works it out as it triggers,
   * and a spell or an activated ability as it is cast or activated, where `x` is the X chosen. 'candidates' gives one
   * optional slot for each different thing the first target could be, for "any number of target" with no limit.
   */
  slots?: ((game: any, self: any, ctrl: number, event?: any, x?: number) => number) | 'candidates';
  /**
   * The slots follow the X of the spell or ability, so a player chooses X first and then fills that many slots.
   */
  slotsFromX?: boolean;
  /**
   * The total its controller divides among the targets as they are chosen; effects marked `divided` deal the shares.
   */
  divide?: number | string;
  /**
   * Called as this mode of a triggered ability is chosen, so that a card offering each mode only once can record it.
   */
  picked?: (game: any, self: any, ctrl: number, event?: any) => void;
  /**
   * The positions of the printed modes this one stands for, when it is several chosen together ("choose one or
   * more"), once for each time a mode is chosen. A spell or ability cast with it records them as its `chosen`.
   */
  chosen?: number[];
}
export interface Trigger {
  on: string;
  modes: Mode[];
  once?: boolean;
  chapters?: number[];
  when?: (game: any, self: any, event: any) => boolean; // replaces the usual test of whether the event concerns this permanent
}
export interface Boost {
  p: number;
  t: number;
  kws: string[];
  subs?: string[];
  add?: string[];
  base?: [number, number];
  mana?: string[][]; // a mana ability it is given: one entry per mana produced, each listing the colours it may be
  lose?: string[]; // keywords it loses
  types?: string[]; // its card types, in place of the printed ones (use `add` to keep those)
  colors?: string[]; // its colours, in place of the printed ones
  name?: string; // its name, in place of the printed one
  abilities?: Activated[]; // activated abilities it is given
  ward?: number; // ward with a mana cost it is given, which triggers apart from every other ward it has
  wardAlt?: CardDef['wardAlt']; // ward with a cost that is not mana it is given, such as "Ward—Pay 2 life"
  copiable?: boolean; // an exception of "enter as a copy of ..., except", which a copy of the permanent copies too
  legendary?: boolean; // it is legendary, or with false it is not, whatever its card says
  /**
   * It loses all abilities (CR 613.1f). Read from the permanent's own effects and from `types` hooks, as the types
   * are; a land whose subtypes the same effects set has the mana abilities of its basic land types (CR 305.7).
   */
  blank?: boolean;
  whileCounter?: string; // one of the permanent's own effects that lasts as long as it has a counter of this kind
  /**
   * The cards (by name) whose keywords and triggered and activated abilities it has, as an effect that says it
   * "gains" an ability in quotation marks gives it (see quotedDef). Triggered ones are read from its own effects.
   */
  gains?: string[];
  /**
   * CR 509.1c: it blocks this combat if able, or with an attacker's id, it blocks that attacker if able.
   */
  mustBlock?: true | string;
  /**
   * CR 613.7: when the effect began, which the engine fills in (see GameState.stampNew). Effects of one layer apply
   * in this order.
   */
  ts?: number;
}
/**
 * Hand-written rules for cards the pattern matcher cannot express. `g` is the game, `s` the permanent with the rule.
 */
export interface Hooks {
  boost?: (game: any, source: any, permanent: any) => Partial<Boost> | undefined | false; // a static effect on permanent p
  base?: (game: any, permanent: any) => [number, number]; // characteristic-defining power and toughness
  /**
   * Changes how many counters are put on p. `cost` is true when they are put there to pay a cost, and `byPlayer` is
   * the player putting them there.
   */
  counters?: (
    game: any,
    source: any,
    permanent: any,
    kind: string,
    n: number,
    cost: boolean,
    byPlayer: number,
  ) => number;
  enters?: (game: any, source: any, permanent: any) => void; // another permanent p is entering
  entering?: (game: any, permanent: any) => void; // this permanent is entering
  /**
   * Extra times a triggered ability of `permanent` triggers on this event; `entry` is the trigger as it would be
   * queued (its `trig`, `name` and `source`). See Zones.trigTimes.
   */
  trigX?: (game: any, source: any, permanent: any, on: string, event: any, entry: any) => number;
  /**
   * CR 603.2g: true when this event causes no abilities to trigger ("creatures entering don't cause abilities to
   * trigger").
   */
  noTrigger?: (game: any, source: any, on: string, event: any) => boolean;
  /**
   * CR 614.1a: a creature would explore. Return true when the hook does something else instead; `explore` carries the
   * exploration out, which a hook that has the creature explore after all calls once it is done.
   */
  explore?: (game: any, source: any, permanent: any, explore: () => void) => boolean;
  /**
   * This permanent is transforming into this face, before anything hears that it has (CR 701.27f's "as it transforms").
   */
  transforming?: (game: any, permanent: any) => void;
  /**
   * Generic mana this spell costs less. `sacrificed` counts the permanents sacrificed for its additional cost.
   */
  less?: (game: any, playerIndex: number, targets: (string | null)[], kicked?: boolean, sacrificed?: number) => number;
  permit?: (game: any, source: any, playerIndex: number) => any[]; // cards its controller may play from other zones
  /**
   * Cards any player (not only the controller) may play on these terms, from any zone. `others` is every other
   * permission that player has, for a permission that changes how those cards may be cast ("Dragon spells").
   */
  permitAll?: (game: any, source: any, playerIndex: number, others: any[]) => any[];
  onCast?: (game: any, item: any) => void;
  /**
   * Generic mana more (or, when negative, less) an activated ability costs the player. `holder` is the permanent
   * whose ability it is, or { card } for a card in a hand, graveyard or exile. `info` has the X and the targets
   * chosen, and `soFar`, the cost after X, every increase and the reductions asked before this one (CR 601.2f), so
   * a reduction that "can't reduce the mana in that cost to less than one mana" can stop there.
   */
  abilityTax?: (
    game: any,
    source: any,
    playerIndex: number,
    holder: any,
    ability: Activated,
    info: { x: number; targets: (string | null)[]; soFar: Cost },
  ) => number;
  /**
   * Generic mana more (or, when negative, less) a spell of the player costs, cast from that zone.
   */
  tax?: (game: any, source: any, playerIndex: number, cardDef: CardDef, from?: string) => number;
  /**
   * A change to the cost of a spell being cast that may depend on its targets, X, kicker or mode: `generic` more
   * (less when negative), coloured `pips` more, coloured symbols taken off (`removePips`, CR 118.7c) and `life` more.
   * Asked of every permanent and rule with the hook, and of the spell's own card (with `source` undefined). Increases
   * are applied before reductions (CR 601.2f).
   */
  cost?: (
    game: any,
    source: any,
    playerIndex: number,
    cardDef: CardDef,
    ctx: { targets: (string | null)[]; from?: string; x: number; kicked: boolean; mode: number },
  ) => { generic?: number; pips?: string[][]; removePips?: string[]; life?: number } | undefined;
  castable?: (game: any, playerIndex: number, card?: any) => string | null; // why this card cannot be cast at all right now
  /**
   * A choice made as this permanent enters (CR 614.12), which Zones.enterAll asks however it enters: `enter` puts it
   * onto the battlefield with the options the answer adds (see EnterOptions), which is how the answer is in place
   * before anything sees it enter. It returns the permanent only once that has entered, which for one entering
   * beside others that are still to answer is later. `info` is the spell it was, when it resolved from the stack,
   * with its X and the mana spent on it, and the zone it came from.
   */
  asEnters?: (
    game: any,
    ctrl: number,
    enter: (options?: any) => any,
    info: { item?: any; x?: number; spent?: any; from?: string },
  ) => void;
  check?: (
    game: any,
    playerIndex: number,
    choice: { x: number; kicked: boolean; targets: (string | null)[]; mode: number },
  ) => string | null; // why this cast is illegal // "when you cast this spell"
  // ---- Replacement and prevention (CR 614, 615). `source` is the permanent with the rule.
  // The damage dealt in place of hit.n; 0 prevents it. hit: { src, lki, srcId, by, ctrl, perm, player, n, combat },
  // where src is the permanent dealing it (if one is), lki that permanent as it last existed once it has left the
  // battlefield, srcId the id of either, by its card definition, and perm or player what it is dealt to (see
  // game.byCreature(hit) for "damage dealt by a creature"). { redirect } deals it to that permanent or player number
  // instead (with { n } a new amount too); each hook applies once to an event, so a redirect is safe (see Zones.hit).
  damage?: (game: any, source: any, hit: any) => number | { n?: number; redirect?: any } | undefined;
  lifeGain?: (game: any, source: any, playerIndex: number, n: number) => number; // the life gained instead; 0 for none
  /**
   * Where a card goes instead of a graveyard. `permanent` is set when it is a permanent leaving the battlefield.
   * "bottom" puts it on the bottom of its owner's library.
   * `burial` says where the card comes from and who controlled it there, when the engine knows (see Burial).
   */
  graveyard?: (
    game: any,
    source: any,
    card: any,
    permanent?: any,
    burial?: Burial,
  ) => 'exile' | 'shuffle' | 'bottom' | undefined;
  /**
   * The life a player loses instead of n (n is positive); 0 for none. Damage makes a player lose life too.
   */
  lifeLoss?: (game: any, source: any, playerIndex: number, n: number) => number;
  /**
   * A player would pay n life: true when the hook has done something else instead, so no life is paid.
   */
  payLife?: (game: any, source: any, playerIndex: number, n: number) => boolean;
  /**
   * How many cards a player who would mill n cards mills instead.
   */
  mill?: (game: any, source: any, playerIndex: number, n: number) => number;
  /**
   * The cards (by name) whose activated abilities, mana abilities included, a permanent has as well as its own, as
   * a card that lends a permanent the abilities of an exiled card needs; with `triggered` it has their triggered
   * abilities too.
   * The abilities are those printed on the cards, and they come after the permanent's own in its list.
   * With `once`, each of those activated abilities may be activated only once each turn.
   * Keywords a spell on the stack has from this permanent, such as lifelink for "instant spells you control have
   * lifelink"; read as the spell resolves.
   */
  spellKws?: (game: any, source: any, item: any) => string[] | undefined;
  abilitiesOf?: (
    game: any,
    source: any,
    permanent: any,
  ) => { names: string[]; triggered?: boolean; once?: boolean } | undefined;
  /**
   * Whether a player's spells and abilities may target the permanent as though it didn't have hexproof (or hexproof
   * from a quality). `chooser` is the player choosing the targets.
   */
  ignoreHexproof?: (game: any, source: any, chooser: number, permanent: any) => boolean;
  noWard?: (game: any, source: any, permanent: any) => boolean; // the permanent's ward abilities don't trigger
  /**
   * How many counters of a kind are put on a player who would get n of them (poison, CR 122.1f), as Hooks.counters
   * does for permanents. `byPlayer` is the player putting them there, when the game knows it.
   */
  playerCounters?: (game: any, source: any, playerIndex: number, kind: string, n: number, byPlayer?: number) => number;
  /**
   * Who controls another permanent because of this one, as an Aura that steals its creature says; undefined when it
   * doesn't apply. The latest of these and of the control effects with a duration wins (see controlFor).
   */
  control?: (game: any, source: any, permanent: any) => number | undefined;
  /**
   * CR 614.1a: an event would create these tokens under the player's control. Returns what it creates instead, or
   * undefined when this replacement does not apply. Each one applies once to an event, and the player orders them when
   * several do (CR 616.1); see createTokens.
   */
  tokens?: (game: any, source: any, playerIndex: number, specs: TokenSpec[]) => TokenSpec[] | undefined;
  tokensMay?: string; // the `tokens` replacement is optional: its controller is asked this, and may decline
  /**
   * This card is being discarded: true when the hook has put it somewhere else. `by` controls the effect.
   */
  discarded?: (game: any, card: any, by?: number) => boolean;
  // ---- Static abilities.
  // What another permanent is: its card types, subtypes and base power and toughness, as { types, add, subs, base }
  // of a Boost. Asking the game what that permanent is from inside the hook gives the answer without these hooks.
  // (The older `boost` hook gives power, toughness, keywords, abilities, colours and a name, and none of these.)
  types?: (game: any, source: any, permanent: any) => Partial<Boost> | undefined | false;
  /**
   * The subtypes a card that is not on the battlefield has in addition to its own. `owner` is the card's owner, or
   * the controller of a spell (see GameState.typed).
   */
  cardSubs?: (game: any, source: any, cardDef: CardDef, owner: number) => string[] | undefined | false;
  /**
   * A mana ability the permanent is given: every entry is one mana it adds when it is tapped for it.
   */
  mana?: (game: any, source: any, permanent: any) => ManaUnit[] | undefined | false;
  block?: (game: any, source: any, attacker: any, blocker: any) => string | null | undefined; // why this block is illegal
  /**
   * Why the attacker can't attack the target, which is the defending player's number or a planeswalker.
   */
  attack?: (game: any, source: any, attacker: any, target: any) => string | null | undefined;
  /**
   * Generic mana a player pays to declare this creature as an attacker of that target, or as a blocker of that attacker.
   */
  attackTax?: (game: any, source: any, attacker: any, target: any) => number;
  blockTax?: (game: any, source: any, blocker: any, attacker: any) => number;
  /**
   * Why a player can't cast this spell from that zone ("from" is undefined for a copy), or can't activate this
   * ability of a permanent or of a card (`holder` is the permanent, or { card } for a card in a hand or graveyard).
   */
  cantCast?: (
    game: any,
    source: any,
    playerIndex: number,
    cardDef: CardDef,
    from?: string,
  ) => string | null | undefined;
  cantActivate?: (
    game: any,
    source: any,
    playerIndex: number,
    holder: any,
    ability: Activated,
  ) => string | null | undefined;
  /**
   * Whether the permanent's controller may activate its abilities, mana abilities included, as though it had haste.
   */
  tapAsHaste?: (game: any, source: any, permanent: any) => boolean;
  /**
   * Whether a player may spend mana as though it were mana of any colour on what these spend tags describe.
   */
  anyColor?: (game: any, source: any, playerIndex: number, tags: string[]) => boolean;
  /**
   * What a creature counts for as it crews, saddles or stations (`kind`) another permanent, in place of its power.
   */
  crews?: (game: any, source: any, creature: any, vehicle: any, kind: string) => number | undefined;
  /**
   * Whether a player may cast this spell as though it had flash. On a card's own hooks `source` is undefined.
   */
  flash?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => boolean;
  discount?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => string[]; // coloured mana a spell costs less, one letter each
  /**
   * This spell or ability on the stack can't be countered; `item.kind` is 'spell' or 'ability'.
   */
  noCounter?: (game: any, source: any, item: any) => boolean;
  /**
   * CR 614.11: how many cards a player who would draw n cards draws instead. It is asked of each card drawn, so n is 1.
   */
  draw?: (game: any, source: any, playerIndex: number, n: number) => number;
  /**
   * Whether the player has hexproof because of this permanent, for "as long as ..., you have hexproof".
   */
  playerHexproof?: (game: any, source: any, playerIndex: number) => boolean;
  /**
   * How much the player's maximum hand size (CR 402.2) is above seven, or below it when negative (see Turns.maxHand).
   */
  handSize?: (game: any, source: any, playerIndex: number) => number;
  /**
   * Alternative costs (CR 118.9) this permanent or rule lets a player pay rather than the mana cost of a spell they
   * cast from that zone ("hand", "exile", ...), as "you may pay {0} rather than pay the mana cost" says. Each is
   * offered as a cast option's "alt"; `onUse` is called as the spell is cast for it, for "once each turn".
   */
  altCost?: (game: any, source: any, playerIndex: number, cardDef: CardDef, from?: string) => AltCost[] | undefined;
  /**
   * Whether a spell this player is casting has convoke (CR 702.51), as "creature spells you cast have convoke" says.
   */
  convoke?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => boolean;
  improvise?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => boolean; // CR 702.126, as convoke
  /**
   * Casualty N (CR 702.153) a spell this player casts has because of this permanent; 0 or undefined for none.
   */
  casualty?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => number | undefined;
  /**
   * Whether a spell this player casts has conspire (CR 702.78) because of this permanent.
   */
  conspire?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => boolean;
  /**
   * The sneak cost, as text, a card in this player's graveyard has because of this permanent, which also lets them
   * cast it from there with sneak.
   */
  sneak?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => string | undefined;
  /**
   * The plot cost, as text, the top card of this player's library has because of this permanent, which also lets
   * them plot it from there; undefined when it has none.
   */
  plot?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => string | undefined;
  /**
   * The warp cost (CR 702.185) a card in this player's hand has because of this permanent, as text ("{2}{R}").
   */
  warp?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => string | undefined;
  /**
   * Whether a permanent entering under this player's control has riot (CR 702.136) because of this one.
   */
  riot?: (game: any, source: any, cardDef: CardDef, ctrl: number) => boolean;
  delve?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => boolean; // CR 702.66, as convoke
  /**
   * True when the permanent doesn't untap during its controller's untap step.
   */
  noUntap?: (game: any, source: any, permanent: any) => boolean;
  /**
   * True when the "legend rule" doesn't apply to the permanent.
   */
  noLegendRule?: (game: any, source: any, permanent: any) => boolean;
  /**
   * A permanent was tapped for mana (event: { perm, player, produced }, `produced` one list of colours per mana).
   * Returns mana it adds as well, one list of colours per mana as the `mana` effect takes it, or nothing.
   */
  manaMade?: (game: any, source: any, event: any) => string[][] | undefined;
}
/**
 * One mana a source adds, and what it may be spent on: a tag of the spell (a card type, a subtype, "x" for a cost
 * with {X}, "mv4" for its mana value), or a test of all its tags.
 */
export interface ManaUnit {
  colors: string[];
  sac?: boolean;
  only?: string | ((tags: string[]) => boolean);
  /**
   * What spending this mana on a spell does to that spell, such as "that spell can't be countered". `item` is the
   * spell on the stack.
   */
  rider?: (game: any, item: any) => void;
  /**
   * A mana ability with more to it than {T}. Each of these units is a mana ability of its own (with the other units
   * a `mana` hook returns, one ability): `cost` is mana its controller pays to activate it and `life` life they pay,
   * `amount` how many of this unit one activation adds, and `oneColor` that all the mana it adds is of one colour,
   * chosen as it is activated.
   */
  cost?: Cost;
  life?: number;
  amount?: (game: any, permanent: any) => number;
  oneColor?: boolean;
  /**
   * For mana in a pool: the permanent that made it.
   */
  from?: ManaSource;
}
type Extra = NonNullable<Activated['cost']['extra']>;
/**
 * An alternative cost: what is paid instead of the mana cost, its text, a cost that is not mana paid with it, when it
 * may be used, and what using it does (see Hooks.altCost).
 */
export interface AltCost {
  cost: Cost;
  text: string;
  add?: Extra;
  ok?: (game: any, playerIndex: number) => boolean;
  onUse?: (game: any) => void;
}
export interface Activated {
  cost: {
    mana?: Cost;
    loyalty?: number | 'X'; // loyalty counters added, or removed when negative; 'X' removes a chosen number
    tap?: boolean;
    sac?: boolean;
    less?: string; // costs this much less generic mana, as an amount key
    card?: 'discard' | 'exile' | 'bottom'; // for abilities of cards in hand or graveyard: where the card goes
    convoke?: boolean; // each mana in the cost may be paid by tapping an untapped creature instead
    extra?: {
      // `x` is the X chosen for the spell or ability, once it is known (an X life payment reads it from `paid.x`).
      can: (game: any, permanent: any, playerIndex: number, x?: number) => boolean;
      // The X of the ability is in this cost and not in its mana cost ("exile artifacts with total mana value X"):
      // the ability is listed with an "x" field and its X is sent with the activation.
      definesX?: boolean;
      pay: (game: any, permanent: any, playerIndex: number, paid: any, next: () => void) => void;
    };
  };
  only?: (game: any, permanent: any, playerIndex: number) => string | null; // a further condition; returns why not
  modes: Mode[];
  sorcery?: boolean;
  once?: boolean;
  prep?: boolean; // casts the spell of a prepared creature
  mana?: boolean; // a mana ability (CR 605): it resolves as it is activated and never uses the stack
  /**
   * What sort of ability it is, for mana that may be spent only on some: "equip", "crew", "unlock", "station" or
   * "turnFaceUp". Its spend tags carry it as "kind:<kind>".
   */
  kind?: string;
  text: string;
  uncopiable?: boolean; // "This ability can't be copied": its stack item is marked so, and copy effects skip it
  /**
   * The key in the permanent's `used` that `once` is counted under, when that is not its place in the list (an
   * ability it borrows from another card, whose place can change).
   */
  onceKey?: string;
}
export interface CardDef {
  name: string;
  manaCost: string;
  cost: Cost;
  mv: number;
  typeLine: string;
  types: string[];
  subtypes: string[];
  legendary: boolean;
  basic: boolean;
  power?: number;
  toughness?: number;
  colors: string[];
  text: string;
  rarity: string;
  set?: string; // the set code the card was loaded from
  image?: string;
  keywords: string[];
  ward?: number;
  wardAlt?: { text: string; pay: (game: any, playerIndex: number, counter: () => void) => void }; // ward with a non-mana cost
  modes?: Mode[];
  triggers: Trigger[];
  activated: Activated[];
  mana: ManaUnit[];
  h?: Hooks;
  flags?: string[];
  kicker?: { mana?: Cost; sac?: Filter; text: string };
  addSac?: Filter; // additional cost: sacrifice a permanent
  addSacAny?: Filter; // additional cost: sacrifice any number of these, sent as a list in "sacrifice"
  addCost?: Extra; // any other additional cost that is not mana, such as discarding a card
  /**
   * A cost its caster may pay instead of the mana cost (CR 118.9), from any zone the card may be cast from under a
   * permission that does not set the cost itself, by sending "alt".
   */
  alt?: AltCost;
  gyInstead?: 'exile' | 'shuffle'; // where the card goes if it would be put into a graveyard from anywhere
  zoneAbs?: { zone: 'hand' | 'graveyard'; ab: Activated }[];
  castFrom?: 'graveyard' | 'exile';
  /**
   * The card's own permission to be cast from its owner's graveyard, on these terms: an additional cost in `add`, a
   * condition in `while`, a cost in place of the mana cost (flashback with a cost that is not mana).
   */
  gyCast?: Terms;
  xExtra?: boolean; // the card has an X that is not in its mana cost, such as "pay X life": "x" is sent with the cast
  castTrig?: Mode[]; // "When you cast this spell": the modes of that trigger of the card itself
  gyTrigs?: Trigger[]; // abilities that trigger while this card is in a graveyard
  uncounterable?: boolean;
  anthems: { artifactOnly?: boolean; other?: boolean; p: number; t: number; kws: string[] }[];
  attach?: Boost; // what an Aura or Equipment gives the permanent it is attached to
  equip?: Cost;
  enchant?: Filter;
  /**
   * "Enchant player" or "Enchant opponent": an Aura that targets a player as it is cast and is attached to them, as
   * "P0" or "P1" in its `attached` (see game.enchantedPlayer).
   */
  enchantPlayer?: 'any' | 'opp';
  station?: { at: number; kws: string[]; never?: boolean }; // never: stationing does not make it a creature
  saga?: number; // number of the final chapter
  entersTapped?: boolean;
  tappedUnlessLands?: number; // enters tapped unless its controller has this many other lands
  payOrTapped?: number; // as it enters, its controller may pay this much life, or it enters tapped
  untappedTurns?: number; // enters tapped unless it is its controller's turn numbered this or lower of the game
  /**
   * Its text asks which colours of mana were spent to cast it, so its cast option offers the "spend" choice.
   */
  spendColors?: boolean;
  ninjutsu?: Cost; // CR 702.49, see src/mechanics/ninjutsu.ts
  cda?: string;
  yourTurnKws?: string[];
  cycling?: { cost: Cost; search?: string };
  loyalty?: number; // a planeswalker's starting loyalty
  pwGrant?: Activated[]; // loyalty abilities this permanent gives to planeswalkers its controller controls
  /**
   * The spell half of a prepare card: while the creature is prepared, its controller may cast a copy of it.
   */
  prep?: { name: string; manaCost: string; cost: Cost; instant: boolean; text: string; modes: Mode[]; enters: boolean };
  flashback?: Cost;
  tappedUnless?: string; // enters tapped unless its controller controls a permanent of this type
  beam?: Cost;
  /**
   * Cards with more than one face or state (CR 709, 712, 715 to 719). Every face other than the card itself is a
   * definition of its own, found with def() under the name given here, and a spell or permanent names the one it
   * is in its `face`. See src/mechanics/faces.ts, room.ts, class.ts and case.ts.
   */
  faces?: string[]; // what the card may be cast as from hand instead of itself: an adventure, a back face, a split half
  back?: string; // the face it transforms into
  doors?: string[]; // a Room: its left door, its right door, and the two unlocked together
  level?: number; // a Class: the level this definition is; level N of a card is under "<name> (level N)"
  solved?: string; // a Case: the definition it becomes when it is solved
  token?: boolean;
  faceDown?: boolean; // what a face-down permanent shows (CR 708): only those allowed to may see the card it is
  supported: boolean;
  unsupported?: string;
  legal?: Record<string, string>;
}

const NUM: Record<string, number> = {
  a: 1,
  an: 1,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
export const num = (text: string) => NUM[text.toLowerCase()] ?? (/^\d+$/.test(text) ? +text : NaN);
export const KEYWORDS = [
  'flying',
  'first strike',
  'double strike',
  'deathtouch',
  'lifelink',
  'vigilance',
  'trample',
  'menace',
  'reach',
  'haste',
  'defender',
  'flash',
  'hexproof',
  'indestructible',
  'prowess',
];
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
export const BASICS: Record<string, string> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const CARD_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'permanent', 'instant', 'sorcery', 'planeswalker'];

/**
 * CR 202.3e: the mana value of a spell on the stack counts each {X} in its cost as the X chosen.
 */
export const stackMv = (cardDef: CardDef, x = 0) => cardDef.mv + (cardDef.cost.x ? x * (cardDef.cost.xn ?? 1) : 0);

export function parseCost(text: string): Cost {
  const cost: Cost = { generic: 0, pips: [] };
  for (const [, sym] of text.matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(sym)) {
      cost.generic += +sym;
    } else if (sym === 'X') {
      if (cost.x) {
        cost.xn = (cost.xn ?? 1) + 1;
      }
      cost.x = true;
    } else {
      cost.pips.push(sym.split('/'));
    }
  }
  return cost;
}

function parseKws(text: string): { kws: string[]; ward?: number } | null {
  const out: { kws: string[]; ward?: number } = { kws: [] };
  // "Protection from red and from blue" is two keywords, and so is the same sentence with hexproof.
  const spread = text
    .toLowerCase()
    .replace(/\b(protection|hexproof) from (\w+) and from (\w+)$/, '$1 from $2, $1 from $3');
  for (const part of spread.split(/, | and /)) {
    const words = part.match(/^ward \{(\d+)\}$/);
    if (words) {
      out.ward = +words[1];
    } else if (KEYWORDS.includes(part) || part === 'changeling' || /^(hexproof|protection) from \w+$/.test(part)) {
      out.kws.push(part);
    } else {
      return null;
    }
  }
  return out;
}

export function parseFilter(rawText: string): Filter | null {
  const filter: Filter = {};
  let found: RegExpMatchArray | null;
  let text = rawText.trim();
  // The qualifiers after "you control" or "an opponent controls", which are about the whole list of types.
  const outer = new Set<string>();
  for (let again = true; again; ) {
    again = false;
    if (/ (you|an opponent) controls?$/.test(text)) {
      for (const k of Object.keys(filter)) {
        outer.add(k);
      }
    }
    if (/ you control$/.test(text)) {
      filter.ctrl = 'you';
      text = text.replace(/ you control$/, '');
      again = true;
    }
    if (/ an opponent controls$/.test(text)) {
      filter.ctrl = 'opp';
      text = text.replace(/ an opponent controls$/, '');
      again = true;
    }
    found = text.match(/ with power (\d+) or greater$/);
    if (found) {
      filter.powerGE = +found[1];
      text = text.slice(0, found.index);
      again = true;
    }
    found = text.match(/ with mana value (\d+) or (less|greater)$/);
    if (found) {
      if (found[2] === 'less') {
        filter.mvLE = +found[1];
      } else {
        filter.mvGE = +found[1];
      }
      text = text.slice(0, found.index);
      again = true;
    }
    found = text.match(/ with toughness (\d+) or greater$/);
    if (found) {
      filter.toughnessGE = +found[1];
      text = text.slice(0, found.index);
      again = true;
    }
    found = text.match(/ with (flying|a \+1\/\+1 counter on it)$/);
    if (found) {
      if (found[1] === 'flying') {
        filter.kw = 'flying';
      } else {
        filter.counter = '+1/+1';
      }
      text = text.slice(0, found.index);
      again = true;
    }
    found = text.match(/ that's (white|blue|black|red|green) or (white|blue|black|red|green)$/);
    if (found) {
      filter.colors = [COLORS[found[1]], COLORS[found[2]]];
      text = text.slice(0, found.index);
      again = true;
    }
    found = text.match(/ that entered this turn$/);
    if (found) {
      filter.entered = true;
      text = text.slice(0, found.index);
      again = true;
    }
  }
  // What a "with ..." or "that ..." right after the types asks, which in a list of three or more types is asked of
  // the last alone ("artifact, enchantment, or creature with flying").
  const tail = Object.fromEntries(Object.entries(filter).filter(([k]) => k !== 'ctrl' && !outer.has(k))) as Filter;
  for (let again = true; again; ) {
    again = false;
    found = text.match(
      /^(tapped|attacking or blocking|attacking|nonbasic|basic|nonland|nonartifact|noncreature|nontoken|nonlegendary|legendary|other|another|(?:white|blue|black|red|green)(?: or (?:white|blue|black|red|green))?)(?:,? |$)/,
    );
    if (found) {
      const word = found[1];
      if (word === 'tapped') {
        filter.tapped = true;
      } else if (word === 'nontoken') {
        filter.nontoken = true;
      } else if (COLORS[word.split(' ')[0]]) {
        filter.colors = word.split(' or ').map(color => COLORS[color]);
      } else if (word === 'attacking') {
        filter.attacking = true;
      } else if (word === 'attacking or blocking') {
        // Blocking is set first because the chained assignment this replaced set it first, and key order shows in dumps.
        filter.blocking = true;
        filter.attacking = true;
      } else if (word === 'other' || word === 'another') {
        filter.other = true;
      } else if (word.endsWith('legendary')) {
        filter.legendary = word === 'legendary';
      } else if (word.endsWith('basic')) {
        filter.basic = word === 'basic';
      } else {
        (filter.not ??= []).push(word.slice(3));
      }
      text = text.slice(found[0].length);
      again = true;
    }
  }
  if (!text && Object.keys(filter).length) {
    return filter;
  }
  const types = text.split(/, or |, | or | and\/or /).map(piece => {
    if (!/^(creature|artifact|land|permanent) token$/.test(piece)) {
      return piece;
    }
    filter.token = true;
    return piece.split(' ')[0];
  });
  for (const piece of types) {
    if (!CARD_TYPES.includes(piece) && !/^[A-Z][A-Za-z'-]+$/.test(piece)) {
      return null;
    }
  }
  filter.types = types;
  if (/, or /.test(text) && Object.keys(tail).length) {
    for (const k of Object.keys(tail)) {
      delete filter[k as keyof Filter];
    }
    filter.or = types.map((type, i) => ({ types: [type], ...(i === types.length - 1 && tail) }));
  }
  return filter;
}

function parseTarget(text: string): TargetSpec | null {
  if (/^any target$/i.test(text)) {
    return { zone: 'any' };
  }
  const found = text.match(/^(up to one )?(another |other )?target (.+)$/i);
  if (!found) {
    return null;
  }
  if (found[3] === 'opponent') {
    return { zone: 'opp' };
  }
  if (found[3] === 'player') {
    return { zone: 'player' };
  }
  const filter = parseFilter(found[3]);
  if (!filter) {
    return null;
  }
  if (found[2]) {
    filter.other = true;
  }
  return { zone: 'bf', filter, optional: !!found[1] };
}

// What "Add ..." adds, one list of colours per mana, and whether all of it is of one colour chosen as it is added.
function parseManaOut(text: string): { out: string[][]; oneColor?: boolean } | null {
  const any = ['W', 'U', 'B', 'R', 'G'];
  if (text === 'one mana of any color') {
    return { out: [any] };
  }
  const many = text.match(/^(\w+) mana of any one color$/);
  if (many && num(many[1]) > 0) {
    return { out: Array.from({ length: num(many[1]) }, () => any), oneColor: true };
  }
  const found = text.match(/^\{(\w)\} or \{(\w)\}$/);
  if (found) {
    return { out: [[found[1], found[2]]] };
  }
  if (/^(\{\w\})+$/.test(text)) {
    return { out: [...text.matchAll(/\{(\w)\}/g)].map(hit => [hit[1]]) };
  }
  return null;
}

// CR 605.1a: a mana ability with {T} in its cost that a ManaUnit can express, which automatic payment then uses:
// the rest of its cost mana, life or sacrificing the permanent itself, and every mana it adds the same. Any other
// mana ability is an activated ability marked `mana` (see compileActivated).
function manaUnit(line: string): ManaUnit | null {
  const found = line.match(/^((?:\{[^}]+\}|Sacrifice ~|Pay \d+ life|, )+): Add (.+)\.$/);
  const made = found && parseManaOut(found[2]);
  if (!made || made.out.some(colors => colors.join() !== made.out[0].join())) {
    return null;
  }
  const unit: ManaUnit = { colors: made.out[0] };
  let tap = false;
  for (const part of found[1].split(', ')) {
    if (part === '{T}') {
      tap = true;
    } else if (part === 'Sacrifice ~') {
      unit.sac = true;
    } else if (/^Pay \d+ life$/.test(part)) {
      unit.life = +part.split(' ')[1];
    } else if (/^(\{[^}]+\})+$/.test(part) && !part.includes('{T}')) {
      unit.cost = parseCost(part);
    } else {
      return null;
    }
  }
  if (!tap || unit.cost?.x) {
    return null;
  }
  if (made.out.length > 1) {
    unit.amount = () => made.out.length;
  }
  if (made.oneColor) {
    unit.oneColor = true;
  }
  return unit;
}

/**
 * Every set that has cards loaded, by set code. Sets are loaded on demand by sets.ts, so this fills up as they are.
 */
export const SET_NAMES: Record<string, string> = {};
// Token art from the token sheets of the loaded sets, by token name.
const TOKEN_IMAGES: Record<string, string> = {};
export const blank = (name: string): CardDef => ({
  name,
  image: TOKEN_IMAGES[name],
  manaCost: '',
  cost: { generic: 0, pips: [] },
  mv: 0,
  typeLine: '',
  types: [],
  subtypes: [],
  legendary: false,
  basic: false,
  colors: [],
  text: '',
  rarity: 'token',
  keywords: [],
  triggers: [],
  activated: [],
  mana: [],
  anthems: [],
  supported: true,
});

export const TOKENS: Record<string, CardDef> = {};
// Every subtype on a card or token of the loaded sets, gathered before a set's cards are compiled (see addCards).
const SUBTYPES = new Set<string>();
// "Heroes" is Hero and "Horses" is Horse: the singular is the subtype a card has, tried in this order.
const singular = (plural: string) =>
  [plural.replace(/ies$/, 'y'), plural.replace(/ves$/, 'f'), plural.replace(/es$/, ''), plural.replace(/s$/, '')].find(
    word => word !== plural && SUBTYPES.has(word),
  ) ?? plural.replace(/s$/, '');
// CR 702.108a: what prowess is, which the keyword alone does not do.
const prowess = (): Trigger => ({
  on: 'castNoncreature',
  modes: [
    {
      text: '~ gets +1/+1 until end of turn.',
      targets: [],
      effects: [{ op: 'pump', t: 'self', p: 1, tt: 1, kws: [] }],
    },
  ],
});

export function tokenName(
  name: string,
  power: number,
  toughness: number,
  colors: string[],
  subtypes: string[],
  // true for an artifact creature token.
  kind: boolean | 'artifact' | 'enchantment',
  kws: string[],
): string {
  const type = kind === true ? 'artifact' : kind || '';
  // The key tells apart tokens that share a name and size but differ in colour or in being an artifact or enchantment; the name
  // players see is the token's name alone.
  const hue = [...colors].sort((one, two) => 'WUBRG'.indexOf(one) - 'WUBRG'.indexOf(two)).join('');
  const key = [`${name} ${power}/${toughness}`, hue, type, kws.join(',')].filter(Boolean).join(' ');
  TOKENS[key] ??= {
    ...blank(name),
    token: true,
    types: type ? [type, 'creature'] : ['creature'],
    subtypes,
    colors,
    power,
    toughness,
    keywords: kws,
    triggers: kws.includes('prowess') ? [prowess()] : [],
    typeLine: `Token ${type && `${type[0].toUpperCase()}${type.slice(1)} `}Creature — ${subtypes.join(' ')}`,
    text: kws.join(', '),
  };
  return key;
}

const TARGET = '((?:up to one )?(?:another |other )?target [^.]+?|any target)';
const STATS = String.raw`([+-](?:\d+|X))\/([+-](?:\d+|X))`;
// "where X is ..." phrases, and the key the engine computes each one from when the effect resolves.
const X_KEYS: [RegExp, string][] = [
  [/^the number of differently named lands you control$/i, 'snw'],
  [/^the number of creature types among non-Borg creatures you control$/i, 'fed'],
  [/^~'s power$/i, 'selfPower'],
  [/^one plus the amount of life you gained this turn$/i, 'lifeGained+1'],
  [/^the number of cards in your hand$/i, 'handSize'],
  [/^the greatest power among creatures you control$/i, 'greatestPower'],
  [/^the number of creatures you control$/i, 'creatures'],
  [/^the number of artifacts you control$/i, 'artifacts'],
  [/^the number of Islands you control$/i, 'islands'],
  [/^the number of cards in your graveyard$/i, 'graveyard'],
  [/^the amount of life you gained this turn$/i, 'lifeGained'],
];
const IF_DO =
  /^(?:(.+?)\. )?(you may )?(pay ((?:\{[^}]+\})+)( and exile a card from your graveyard)?|pay (\d+) life|sacrifice (?:an? )?([^.]+?)|exile a card from your hand|discard a card)\. (if|when) you do, (.+)$/i;

/**
 * Compiles one mode's worth of rules text ("Destroy target creature. Surveil 1.") or returns null.
 */
export function script(text: string, name?: string): Mode | null {
  const mode: Mode = { name, text, targets: [], effects: [] };
  let xKey: string | undefined;
  const amountOf = (piece: string): any => (piece.toUpperCase() === 'X' ? (xKey ?? 'X') : num(piece));
  const statOf = (piece: string): any => {
    if (!/X/.test(piece)) {
      return +piece;
    }
    const sign = piece[0] === '-' ? '-' : '';
    return sign + (xKey ?? 'X');
  };
  // "You may pay {1}. If you do, draw a card." is one effect with a cost and a follow-up.
  let tail: Effect | undefined;
  let body = text;
  const found = text.match(IF_DO);
  if (found) {
    const then = script(found[9]);
    const sac = found[7] ? parseFilter(found[7]) : undefined;
    if (!then || sac === null) {
      return null;
    }
    const cost = {
      mana: found[4] ? parseCost(found[4]) : undefined,
      exileGy: !!found[5],
      life: found[6] ? +found[6] : undefined,
      sac,
      exileHand: /^exile a card from your hand$/i.test(found[3]),
      discard: /^discard a card$/i.test(found[3]),
    };
    tail = {
      op: 'ifDo',
      may: !!found[2],
      cost,
      after: then,
      // CR 603.12: only "when you do" is a reflexive trigger. The targets of "if you do" are the ability's own,
      // chosen as it is put on the stack (CR 603.3d), so they join the mode's below.
      reflex: /when/i.test(found[8]),
      text: text.slice((found[1]?.length ?? -2) + 2),
    };
    body = found[1] ?? '';
  }
  const addT = (piece: string): number | null => {
    const spec = parseTarget(piece);
    return spec ? mode.targets.push(spec) - 1 : null;
  };
  // "Create a 0/0 Fractal creature token. Put three +1/+1 counters on it.": "it" is the token, until a target follows.
  let madeAt = -1;
  const lastTarget = (): number | 'self' | 'made' => {
    if (madeAt === mode.targets.length) {
      return 'made';
    }
    return mode.targets.length ? mode.targets.length - 1 : 'self';
  };
  const who = (piece: string): number | 'self' | 'attached' | 'made' | null => {
    if (piece === '~') {
      return 'self';
    }
    if (/^(it|them)$/i.test(piece)) {
      return lastTarget();
    }
    if (/^enchanted creature$/i.test(piece)) {
      return 'attached';
    }
    return addT(piece);
  };
  const kwsOf = (piece: string) => parseKws(piece)?.kws ?? null;

  const one = (piece: string): boolean => {
    let hit: RegExpMatchArray | null;
    const push = (effect: Effect | null) => {
      if (effect) {
        mode.effects.push(effect);
      }
      if (effect?.op === 'token') {
        madeAt = mode.targets.length;
      }
      return !!effect;
    };
    const withT = (targetText: string, apply: (target: any) => Effect | null) => {
      const target = who(targetText);
      return target === null ? false : push(apply(target));
    };

    hit = piece.match(/^untap (it|~)$/i);
    if (hit) {
      return withT(hit[1], target => ({ op: 'untap', t: target }));
    }
    hit = piece.match(/^untap all (.+?)s you control$/i);
    if (hit && parseFilter(hit[1])) {
      return push({ op: 'untap', filter: { ...parseFilter(hit[1])!, ctrl: 'you' } });
    }
    // Copies of spells. The copy's controller is always offered new targets, which costs nothing when the card
    // does not allow them, since they may send the same ones.
    if (/^you may choose new targets for the cop(y|ies)$/i.test(piece)) {
      return mode.effects.at(-1)?.op === 'copySpell';
    }
    if (/^copy (it|that spell|this spell)(,? and you may choose new targets for the copy)?$/i.test(piece)) {
      return push({ op: 'copySpell' });
    }
    hit = piece.match(
      /^copy target (instant or sorcery |instant |sorcery |creature )?spell( you control)?(,? and you may choose new targets for the copy)?$/i,
    );
    if (hit) {
      const types = hit[1]?.trim().split(' or ');
      mode.targets.push({ zone: 'stack', filter: { ...(types && { types }), ...(hit[2] && { ctrl: 'you' }) } });
      return push({ op: 'copySpell', t: mode.targets.length - 1 });
    }
    hit = piece.match(/^empower Jace (\d+|X)$/i);
    if (hit) {
      return push({ op: 'empower', n: amountOf(hit[1]) });
    }
    hit = piece.match(new RegExp(`^exile ${TARGET} until ~ leaves the battlefield$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'exileUntil', t: target }));
    }
    hit = piece.match(/^create (a|two|three)( tapped)? Heartwood tokens?$/i);
    if (hit) {
      return push({ op: 'token', n: num(hit[1]), token: 'Heartwood', tapped: !!hit[2] });
    }
    hit = piece.match(new RegExp(`^${TARGET} has base power and toughness (\\d+)\\/(\\d+) until end of turn$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'setBase', t: target, base: [+hit![2], +hit![3]] }));
    }
    hit = piece.match(/^loses (\d+) life$/i);
    if (hit && mode.targets.length) {
      return push({ op: 'life', n: -Number(hit[1]), t: lastTarget() });
    }
    hit = piece.match(new RegExp(`^${TARGET} becomes prepared$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'prepare', t: target }));
    }
    hit = piece.match(/^handpick (permanent|any) (exile|discard)$/);
    if (hit) {
      mode.targets.push({ zone: 'opp' });
      return push({
        op: 'handPick',
        t: mode.targets.length - 1,
        permanent: hit[1] === 'permanent',
        exile: hit[2] === 'exile',
      });
    }
    hit = piece.match(new RegExp(`^return ${TARGET} to its owner's hand$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'bounce', t: target }));
    }
    hit = piece.match(new RegExp(`^tap ${TARGET} and put (a|two) stun counters? on it$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'stun', t: target, n: num(hit![2]) }));
    }
    hit = piece.match(/^put (a|two) stun counters? on it$/i);
    if (hit) {
      return push({ op: 'stun', t: lastTarget(), n: num(hit[1]) });
    }
    hit = piece.match(
      new RegExp(`^(?:~|it|he|she|they) deals? (\\d+|X|twice X) damage to (?:${TARGET}|(each opponent))$`, 'i'),
    );
    if (hit) {
      const n = /^twice/i.test(hit[1]) ? 'XX' : amountOf(hit[1]);
      return hit[3]
        ? push({ op: 'damage', n, each: 'opp' })
        : withT(hit[2], target => ({ op: 'damage', n, t: target }));
    }
    hit = piece.match(
      /^(?:~|it|he|she|they) deals? (\d+) damage to each (opponent|creature) and each (player|creature your opponents control)$/i,
    );
    if (hit) {
      return push({ op: 'damageAll', n: +hit[1], opp: hit[2] === 'opponent' });
    }
    hit = piece.match(/^all (other )?creatures get ([+-](?:\d+|X))\/([+-](?:\d+|X)) until end of turn$/i);
    if (hit) {
      return push({ op: 'pump', all: true, other: !!hit[1], p: statOf(hit[2]), tt: statOf(hit[3]), kws: [] });
    }
    hit = piece.match(/^impulse (\d+) (next|turn)$/);
    if (hit) {
      return push({ op: 'impulse', n: +hit[1], until: hit[2] });
    }
    if (/^(sacrifice|exile) (it|them|those tokens) at the beginning of the next end step$/i.test(piece)) {
      return push({ op: 'madeLater', how: /^exile/i.test(piece) ? 'exile' : 'sacrifice' });
    }
    hit = piece.match(/^(?:that token|those tokens|it) gains? (.+?)(?: until end of turn)?$/i);
    if (hit && mode.effects.at(-1)?.op === 'token' && kwsOf(hit[1])) {
      return push({ op: 'pump', t: 'made', p: 0, tt: 0, kws: kwsOf(hit[1]) });
    }
    hit = piece.match(/^(?:that player )?discards (\w+) cards?$/i);
    if (hit && mode.targets.length) {
      return push({ op: 'discard', n: num(hit[1]), t: lastTarget() });
    }
    hit = piece.match(/^target (opponent|player) discards (\w+) cards?$/i);
    if (hit) {
      return withT(`target ${hit[1]}`, target => ({ op: 'discard', n: num(hit![2]), t: target }));
    }
    hit = piece.match(
      new RegExp(
        `^(${TARGET}|~|it|enchanted creature) gets ${STATS}(?: and gains (.+?))? until end of turn( and can't be blocked this turn)?$`,
        'i',
      ),
    );
    if (hit) {
      const kws = hit[5] ? kwsOf(hit[5]) : [];
      if (!kws) {
        return false;
      }
      if (hit[6]) {
        kws.push("can't be blocked");
      }
      return withT(hit[1], target => ({ op: 'pump', t: target, p: statOf(hit![3]), tt: statOf(hit![4]), kws }));
    }
    hit = piece.match(new RegExp(`^(${TARGET}|~|it|enchanted creature) gains (.+?) until end of turn$`, 'i'));
    if (hit) {
      const kws = kwsOf(hit[3]);
      return kws ? withT(hit[1], target => ({ op: 'pump', t: target, p: 0, tt: 0, kws })) : false;
    }
    hit = piece.match(new RegExp(`^${TARGET} can't block this turn$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'pump', t: target, p: 0, tt: 0, kws: ["can't block"] }));
    }
    hit = piece.match(
      new RegExp(`^(artifact )?creatures you control (?:get ${STATS}|gain (.+?)) until end of turn$`, 'i'),
    );
    if (hit) {
      const kws = hit[4] ? kwsOf(hit[4]) : [];
      return kws
        ? push({
            op: 'pump',
            team: true,
            artifactOnly: !!hit[1],
            p: statOf(hit[2] ?? '+0'),
            tt: statOf(hit[3] ?? '+0'),
            kws,
          })
        : false;
    }
    hit = piece.match(
      new RegExp(
        `^put (a|two|three|X) (\\+1\\/\\+1|-1\\/-1|charge|quest|peace|promotion|loyalty) counters? on (?:(${TARGET}|~|it|her|him)|(each creature you control))$`,
        'i',
      ),
    );
    if (hit) {
      return hit[5]
        ? push({ op: 'counters', n: amountOf(hit[1]), team: true, kind: hit[2] })
        : withT(/^(her|him)$/i.test(hit[3]) ? '~' : hit[3], target => ({
            op: 'counters',
            n: amountOf(hit![1]),
            t: target,
            kind: hit![2],
          }));
    }
    hit = piece.match(/^put (a|two) (\+1\/\+1|loyalty) counters? on each (other )?(.+)$/i);
    if (hit && !/^creature you control$/i.test(hit[4]) && parseFilter(hit[4])) {
      return push({
        op: 'counters',
        n: num(hit[1]),
        kind: hit[2],
        filter: { ...parseFilter(hit[4])!, other: !!hit[3] },
      });
    }
    if (/^sacrifice ~$/i.test(piece)) {
      return push({ op: 'sacSelf' });
    }
    hit = piece.match(/^(?:you )?draws? (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'draw', n: amountOf(hit[1]) });
    }
    hit = piece.match(/^target (player|opponent) draws (\w+) cards?$/i);
    if (hit) {
      return withT(`target ${hit[1]}`, target => ({ op: 'draw', n: num(hit![2]), t: target }));
    }
    hit = piece.match(/^(?:you )?discard (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'discard', n: num(hit[1]) });
    }
    hit = piece.match(/^each opponent discards (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'discard', n: num(hit[1]), each: 'opp' });
    }
    hit = piece.match(/^(?:you )?gain (\d+|X) life$/i);
    if (hit) {
      return push({ op: 'life', n: amountOf(hit[1]) });
    }
    hit = piece.match(/^(?:you )?lose (\d+) life$/i);
    if (hit) {
      return push({ op: 'life', n: -Number(hit[1]) });
    }
    hit = piece.match(/^each (opponent|player) loses (\d+) life$/i);
    if (hit) {
      return push({ op: 'life', n: -Number(hit[2]), each: hit[1] === 'player' ? 'all' : 'opp' });
    }
    hit = piece.match(/^target opponent loses (\d+) life$/i);
    if (hit) {
      return withT('target opponent', target => ({ op: 'life', n: -Number(hit![1]), t: target }));
    }
    hit = piece.match(
      // Case-sensitive, so that the capitalised subtypes stop before a lowercase "artifact" or "enchantment".
      /^(?:([Ii]ts controller) )?[Cc]reates? (a tapped|\w+) (\d+)\/(\d+) (colorless|white|blue|black|red|green)(?: and (white|blue|black|red|green))? ((?:[A-Z][\w'-]+ )+)(artifact |enchantment )?creature tokens?(?: named ([A-Z][\w']+))?(?: with ([a-z ,]+))?$/,
    );
    if (hit) {
      const theirs = !!hit[1];
      hit = hit.slice(1) as RegExpMatchArray;
      const kws = hit[9] ? kwsOf(hit[9]) : [];
      if (!kws) {
        return false;
      }
      const subtypes = hit[6].trim().split(' ');
      return push({
        op: 'token',
        n: /tapped/.test(hit[1]) ? 1 : amountOf(hit[1]),
        tapped: /tapped/.test(hit[1]),
        theirs,
        token: tokenName(
          hit[8] ?? subtypes.join(' '),
          +hit[2],
          +hit[3],
          [hit[4], hit[5]].filter(color => color && color !== 'colorless').map(color => COLORS[color.toLowerCase()]),
          subtypes,
          (hit[7]?.trim() as 'artifact' | 'enchantment' | undefined) ?? false,
          kws,
        ),
      });
    }
    hit = piece.match(/^create a (Treasure|Food) token$/i);
    if (hit) {
      return push({ op: 'token', n: 1, token: hit[1] });
    }
    hit = piece.match(/^investigate( twice)?$/i);
    if (hit) {
      return push({ op: 'token', n: hit[1] ? 2 : 1, token: 'Clue' });
    }
    if (
      /^create a tapped Planet land token named New Planet with "\{T\}: Add one mana of any color\.?"$/i.test(piece)
    ) {
      return push({ op: 'token', n: 1, token: 'New Planet', tapped: true });
    }
    hit = piece.match(/^surveil (\d+)$/i);
    if (hit) {
      return push({ op: 'surveil', n: +hit[1] });
    }
    hit = piece.match(/^mill (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'mill', n: num(hit[1]) });
    }
    hit = piece.match(
      /^counter target (noncreature |(?:white|blue|black|red|green) or (?:white|blue|black|red|green) )?spell(?: with mana value (\d+) or less)?(?: unless its controller pays \{(\d+)\})?$/i,
    );
    if (hit) {
      const word = hit[1]?.trim();
      const spellFilter: Filter = {};
      if (hit[2]) {
        spellFilter.mvLE = +hit[2];
      }
      if (word === 'noncreature') {
        spellFilter.not = ['creature'];
      } else if (word) {
        spellFilter.colors = word.split(' or ').map(color => COLORS[color]);
      }
      mode.targets.push({ zone: 'stack', filter: spellFilter });
      return push({ op: 'counter', t: mode.targets.length - 1, unless: hit[3] ? +hit[3] : undefined });
    }
    hit = piece.match(
      /^(?:you may )?search your library for a basic (\w+) card( or Planet card)?, put (?:it|that card) (into your hand|onto the battlefield tapped)$/i,
    );
    if (hit) {
      return push({
        op: 'search',
        what: hit[1].toLowerCase() === 'land' ? 'basic' : hit[1],
        ...(hit[1].toLowerCase() !== 'land' && { basic: true }),
        planet: !!hit[2],
        to: hit[3].startsWith('into') ? 'hand' : 'bf',
      });
    }
    hit = piece.match(
      /^return (up to one )?(another )?target ([\w, -]+?) card( with mana value \d+ or less)? from your graveyard to your hand$/i,
    );
    if (hit && parseFilter(hit[3] + (hit[4] ?? ''))) {
      mode.targets.push({
        zone: 'gy',
        yours: true,
        filter: { ...parseFilter(hit[3] + (hit[4] ?? ''))!, ...(hit[2] && { other: true }) },
        optional: !!hit[1],
      });
      return push({ op: 'raise', t: mode.targets.length - 1 });
    }
    hit = piece.match(/^put target ([\w ]+?) card from your graveyard on top of your library$/i);
    if (hit && parseFilter(hit[1])) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(hit[1])! });
      return push({ op: 'gyTop', t: mode.targets.length - 1 });
    }
    hit = piece.match(/^exile (up to one )?target card from a graveyard$/i);
    if (hit) {
      mode.targets.push({ zone: 'gy', optional: !!hit[1] });
      return push({ op: 'exileCard', t: mode.targets.length - 1 });
    }
    hit = piece.match(/^target creature you control fights (up to one )?target creature an opponent controls$/i);
    if (hit) {
      mode.targets.push(
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } },
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' }, optional: !!hit[1] },
      );
      return push({ op: 'fight', t: mode.targets.length - 2, t2: mode.targets.length - 1 });
    }
    hit = piece.match(/^each (opponent|player) sacrifices an? (.+?) of their choice$/i);
    if (hit && parseFilter(hit[2])) {
      return push({ op: 'sacrifice', each: hit[1] === 'player' ? 'all' : 'opp', filter: parseFilter(hit[2]) });
    }
    hit = piece.match(/^sacrifice an? (.+)$/i);
    if (hit && parseFilter(hit[1])) {
      return push({ op: 'sacrifice', filter: parseFilter(hit[1]) });
    }
    hit = piece.match(/^each player draws (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'draw', n: num(hit[1]), each: 'all' });
    }
    hit = piece.match(/^(?:~|it) deals (\d+) damage to each player$/i);
    if (hit) {
      return push({ op: 'damage', n: +hit[1], each: 'all' });
    }
    if (/^return the exiled card to the battlefield under its owner's control$/i.test(piece)) {
      return push({ op: 'returnHeld' });
    }
    if (/^exile a card from your hand$/i.test(piece)) {
      return push({ op: 'exileFromHand' });
    }
    hit = piece.match(
      /^return target ([\w ]+?) card( with mana value \d+ or less)? from your graveyard to the battlefield( tapped)?( with an additional \+1\/\+1 counter on it)?$/i,
    );
    if (hit && parseFilter(hit[1] + (hit[2] ?? ''))) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(hit[1] + (hit[2] ?? ''))! });
      return push({ op: 'reanimate', t: mode.targets.length - 1, tapped: !!hit[3], counter: !!hit[4] });
    }
    if (
      /^choose up to two target cards in graveyards\. the owners of those cards shuffle them into their libraries$/i.test(
        piece,
      )
    ) {
      mode.targets.push({ zone: 'gy', optional: true }, { zone: 'gy', optional: true });
      return push({ op: 'gyShuffle', t: 0 }) && push({ op: 'gyShuffle', t: 1 });
    }
    if (/^you gain life equal to the greatest power among creatures you control$/i.test(piece)) {
      return push({ op: 'life', n: 'greatestPower' as any });
    }
    hit = piece.match(new RegExp(`^(destroy|exile|tap|untap) ${TARGET}$`, 'i'));
    if (hit) {
      return withT(hit[2], target => ({ op: hit![1].toLowerCase(), t: target }));
    }
    if (/^rummage$/.test(piece)) {
      return push({ op: 'rummage' });
    }
    hit = piece.match(new RegExp(`^transform (~|it|${TARGET})$`, 'i'));
    if (hit) {
      return withT(hit[1], target => ({ op: 'transform', t: target }));
    }
    hit = piece.match(
      /^return (?:it|~|this card) (?:to the battlefield )?(tapped and )?transformed under (its owner's|your) control(?: with (\w+) (\w+) counters? on it)?$/i,
    );
    if (hit && (!hit[3] || num(hit[3]) > 0)) {
      const counters = hit[3] && { counters: { [hit[4]]: num(hit[3]) } };
      return push({ op: 'returnTransformed', tapped: !!hit[1], yours: hit[2] === 'your', ...counters });
    }
    hit = piece.match(/^add (.+)$/i);
    if (hit) {
      const made = parseManaOut(hit[1]);
      return made ? push({ op: 'mana', ...made }) : false;
    }
    return false;
  };

  const cleaned = body
    .replace(
      /Exile the top (card|two cards) of your library\. (?:Until the end of your next turn, you may play (?:that card|those cards)|You may play that card this turn)/gi,
      (all, n) => `impulse ${n === 'card' ? 1 : 2} ${/this turn$/i.test(all) ? 'turn' : 'next'}`,
    )
    // ponytail: with two players, "for each opponent ... that player controls" is one opponent.
    .replace(/for each opponent, (.+?) that player controls/gi, '$1 an opponent controls')
    .replace(
      /Target opponent reveals their hand\. You choose a (nonland|nonland permanent) card from it\. (That player discards|Exile) that card/gi,
      (_all, what, how) =>
        `handpick ${/permanent/.test(what) ? 'permanent' : 'any'} ${/exile/i.test(how) ? 'exile' : 'discard'}`,
    )
    .replace(/\b(?:you )?gain life equal to (the [^.]+)/gi, 'you gain X life, where X is $1')
    .replace(/\bdraw cards equal to (the [^.]+)/gi, 'draw X cards, where X is $1')
    .replace(/(Choose up to two target cards in graveyards)\. (The owners)/i, '$1; $2')
    .replace(/, then shuffle/g, '')
    .replace(/exile ~, then (return it to the battlefield (?:tapped and )?transformed)/gi, '$1')
    .replace(/, reveal it/g, '')
    .replace(/you may discard a card\. if you do, draw a card/i, 'rummage');
  for (let piece of cleaned.split(/(?<=\.)\s+|, then /)) {
    piece = piece
      .trim()
      .replace('; The owners', '. The owners')
      .replace(/\.$/, '')
      .replace(/^then /i, '');
    if (!piece) {
      continue;
    }
    const words = piece.match(/^(.*?),? where X is (.+)$/i);
    if (words) {
      xKey = X_KEYS.find(([pattern]) => pattern.test(words[2]))?.[1];
      if (!xKey) {
        return null;
      }
      [, piece] = words;
    }
    if (one(piece)) {
      continue;
    }
    const parts = piece.split(' and ');
    if (parts.length !== 2 || !one(parts[0]) || !one(parts[1])) {
      return null;
    }
  }
  if (tail) {
    if (!tail.reflex && tail.after.targets.length) {
      const offset = mode.targets.length;
      const shift = (slot: any) => (typeof slot === 'number' ? slot + offset : slot);
      mode.targets.push(...tail.after.targets);
      tail.after = {
        ...tail.after,
        targets: [],
        effects: tail.after.effects.map((effect: Effect) => ({
          ...effect,
          ...(effect.t !== undefined && { t: shift(effect.t) }),
          ...(effect.t2 !== undefined && { t2: shift(effect.t2) }),
        })),
      };
    }
    mode.effects.push(tail);
  }
  return mode.effects.length ? mode : null;
}

// Ward with a cost that is not mana (CR 702.21): what the opponent is asked to do, or have the spell countered.
// ponytail: the costs Standard prints most; a new kind of cost is one more branch here.
function wardCost(text: string): CardDef['wardAlt'] | null {
  let found: RegExpMatchArray | null;
  const ask = `or choose nothing and have your spell or ability countered`;
  found = text.match(/^(?:(\{\d+\}), )?pay (\d+) life$/i);
  if (found) {
    const mana = found[1] ? parseCost(found[1]) : undefined;
    const life = +found[2];
    return {
      text: text.toLowerCase(),
      pay: (game, playerIndex, counter) => {
        const plan = mana && game.plan(playerIndex, mana);
        if (game.players[playerIndex].life < life || (mana && !plan)) {
          counter();
          return;
        }
        game.may(
          playerIndex,
          `Pay ${text.replace(/^P/, 'p')} for ward? If you don't, your spell or ability is countered.`,
          () => {
            if (plan) {
              game.pay(playerIndex, plan);
            }
            game.payLife(playerIndex, life);
          },
          counter,
        );
      },
    };
  }
  if (/^discard a card$/i.test(text)) {
    return {
      text: 'discard a card',
      pay: (game, playerIndex, counter) =>
        game.pickCards(
          playerIndex,
          `Discard a card for ward, ${ask}.`,
          game.players[playerIndex].hand,
          0,
          1,
          (cards: any[]) => (cards.length ? game.discardCards(playerIndex, cards) : counter()),
        ),
    };
  }
  found = text.match(/^sacrifice (an?|two|three) (.+?)s?$/i);
  if (found && parseFilter(found[2])) {
    const n = num(found[1]);
    const filter = parseFilter(found[2])!;
    return {
      text: text.toLowerCase(),
      pay: (game, playerIndex, counter) => {
        const mine = game.battlefield.filter(
          (permanent: any) =>
            permanent.ctrl === playerIndex &&
            game.matches(filter, permanent, playerIndex) &&
            game.canSacrifice(permanent),
        );
        if (mine.length < n) {
          counter();
          return;
        }
        game.choose(
          playerIndex,
          `Sacrifice ${n} for ward (${text.toLowerCase()}), ${ask}.`,
          mine.map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
          0,
          n,
          (ids: string[]) => {
            if (ids.length < n) {
              counter();
              return;
            }
            game.sacrificeAll(ids.map(id => game.perm(id)));
          },
          true,
        );
      },
    };
  }
  return null;
}

// Lines that are a keyword the engine knows by another name, a flag, or where the card goes instead of a graveyard.
const FIXED: [RegExp, { kws?: string[]; flag?: string; gyInstead?: 'exile' | 'shuffle' }][] = [
  [/^~ attacks each combat if able\.$/, { kws: ['must attack'] }],
  [/^~ must be blocked if able\.$/, { kws: ['must be blocked'] }],
  [/^Prevent all combat damage that would be dealt to ~\.$/, { kws: ['prevent combat damage'] }],
  [/^Prevent all combat damage that would be dealt by ~\.$/, { kws: ['deals no combat damage'] }],
  [
    /^Prevent all combat damage that would be dealt to and dealt by ~\.$/,
    { kws: ['prevent combat damage', 'deals no combat damage'] },
  ],
  [/^Prevent all damage that would be dealt to ~\.$/, { kws: ['prevent all damage'] }],
  [/^You have no maximum hand size\.$/, { flag: 'noMaxHand' }],
  [/^You have hexproof\.$/, { flag: 'playerHexproof' }],
  [/^Players can't gain life\.$/, { flag: 'noLifeGain' }],
  [/^Your opponents can't gain life\.$/, { flag: 'oppNoLifeGain' }],
  [/^You can't lose the game and your opponents can't win the game\.$/, { flag: 'cantLose' }],
  [/^If ~ is in your opening hand, you may begin the game with it on the battlefield\.$/, { flag: 'opening' }],
  [
    /^If ~ would be put into a graveyard from anywhere, (?:reveal ~ and )?shuffle it into its owner's library instead\.$/,
    { gyInstead: 'shuffle' },
  ],
  [/^If ~ would be put into a graveyard from anywhere, exile it instead\.$/, { gyInstead: 'exile' }],
];
/**
 * Additional costs that are not mana, for a spell or a permission to cast. Each asks its question as it is paid.
 */
export const discardCost = (n: number): Extra => ({
  can: (game, held, playerIndex) =>
    game.players[playerIndex].hand.filter((card: any) => card !== held.card).length >= n,
  pay: (game, _held, playerIndex, paid, next) =>
    game.pickCards(
      playerIndex,
      `Discard ${n} card(s) as an additional cost.`,
      game.players[playerIndex].hand,
      n,
      n,
      (cards: any[]) => {
        paid.discarded = cards;
        game.discardCards(playerIndex, cards, playerIndex);
        next();
      },
    ),
});
export const lifeCost = (n: number): Extra => ({
  can: (game, _held, playerIndex) => game.players[playerIndex].life >= n,
  pay: (game, _held, playerIndex, _paid, next) => {
    game.payLife(playerIndex, n);
    next();
  },
});
/**
 * CR 700.14: a player expends N when the total mana they have spent this turn reaches N.
 */
export const expends = (n: number, modes: Mode[]): Trigger => ({
  on: 'manaSpent',
  when: (_game, permanent, event) => event.player === permanent.ctrl && event.before < n && event.total >= n,
  modes,
});

type When = (game: any, permanent: any, event: any) => boolean;
const kind = (game: any, x: any, ...types: string[]) => types.some(text => game.defOf(x).types.includes(text));
const TRIGGERS: [RegExp, string, When?][] = [
  [/^when ~ enters untapped,\s*/i, 'etbUntapped'],
  [/^when ~ enters?,\s*/i, 'etb'],
  [/^when ~ dies?,\s*/i, 'dies'],
  [/^whenever ~ attacks,\s*/i, 'attacks'],
  [/^whenever ~ becomes tapped,\s*/i, 'tapped'],
  [/^whenever a land you control enters,\s*/i, 'landfall'],
  [/^whenever you cast a noncreature spell,\s*/i, 'castNoncreature'],
  [/^at the beginning of your upkeep,\s*/i, 'upkeep'],
  [/^at the beginning of your first main phase,\s*/i, 'main1'],
  [/^at the beginning of your second main phase,\s*/i, 'main2'],
  [/^whenever you lose life,\s*/i, 'loseLife'],
  [/^whenever ~ becomes untapped,\s*/i, 'untapped'],
  [/^at the beginning of combat on your turn,\s*/i, 'combat'],
  [/^at the beginning of your end step,\s*/i, 'endStep'],
  [/^whenever you gain life,\s*/i, 'gainLife'],
  [/^whenever you draw a card,\s*/i, 'draw'],
  [/^whenever another creature dies,\s*/i, 'otherCreatureDies'],
  [/^whenever a creature dies,\s*/i, 'creatureDies'],
  [/^whenever a creature you control enters,\s*/i, 'creatureEnters'],
  [/^whenever you face a dilemma,\s*/i, 'dilemma'],
  [/^whenever you attack while creatures you control have total power 8 or greater,\s*/i, 'attack8'],
  [/^whenever equipped creature attacks,\s*/i, 'equippedAttacks'],
  [/^whenever you scry or surveil,\s*/i, 'scry'],
  [/^whenever you activate a loyalty ability,\s*/i, 'loyalty'],
  [/^whenever ~ transforms into ~,\s*/i, 'transformed'],
  [/^whenever you unlock a door,\s*/i, 'unlock'],
  [/^whenever ~ or another creature you control enters,\s*/i, 'creatureEnters'],
  [
    /^whenever another creature you control enters,\s*/i,
    'creatureEnters',
    (_game, permanent, event) => event.perm !== permanent && event.perm.ctrl === permanent.ctrl,
  ],
  [
    /^whenever another creature or planeswalker you control enters,\s*/i,
    'enters',
    (game, permanent, event) =>
      event.perm !== permanent &&
      event.perm.ctrl === permanent.ctrl &&
      (game.isCreature(event.perm) || kind(game, event.perm, 'planeswalker')),
  ],
  [
    /^whenever another creature or planeswalker you control dies,\s*/i,
    'leaves',
    (game, permanent, event) =>
      event.to === 'graveyard' &&
      event.perm !== permanent &&
      event.perm.ctrl === permanent.ctrl &&
      kind(game, event.perm, 'creature', 'planeswalker'),
  ],
  [
    /^whenever a creature you control dies,\s*/i,
    'creatureDies',
    (_game, permanent, event) => event.perm.ctrl === permanent.ctrl,
  ],
  [
    /^whenever ~ deals combat damage to a player,\s*/i,
    'combatDamage',
    (_game, permanent, event) => event.perm === permanent,
  ],
  [/^at the beginning of (?:the|each) end step,\s*/i, 'eachEnd', () => true],
  [/^at the beginning of each upkeep,\s*/i, 'eachUpkeep', () => true],
  [
    /^whenever you cast a creature spell,\s*/i,
    'cast',
    (_game, permanent, event) => event.player === permanent.ctrl && event.d.types.includes('creature'),
  ],
  // ponytail: "you put" is read as "a planeswalker you control receives"; an opponent adding loyalty to yours is rare.
  [
    /^whenever you put one or more loyalty counters on a planeswalker,\s*/i,
    'countersPut',
    (_game, permanent, event) => event.kind === 'loyalty' && event.perm.ctrl === permanent.ctrl,
  ],
  [/^whenever a (Plains|Island|Swamp|Mountain|Forest) you control enters,\s*/i, 'landfall'],
  [
    /^whenever (?:one or more opponents are|an opponent is) dealt noncombat damage,\s*/i,
    'noncombatDamage',
    (_game, permanent, event) => event.player !== permanent.ctrl,
  ],
  [
    /^whenever another nontoken creature you control enters,\s*/i,
    'creatureEnters',
    (_game, permanent, event) => event.perm !== permanent && event.perm.ctrl === permanent.ctrl && !event.perm.token,
  ],
  [/^whenever a player discards one or more cards,\s*/i, 'discard', () => true],
  [/^whenever an opponent loses life,\s*/i, 'loseLife', (_game, permanent, event) => event.player !== permanent.ctrl],
  [
    /^whenever you cast an instant or sorcery spell,\s*/i,
    'cast',
    (_game, permanent, event) =>
      event.player === permanent.ctrl && (event.d.types.includes('instant') || event.d.types.includes('sorcery')),
  ],
  [
    /^whenever you cast an artifact or creature spell,\s*/i,
    'cast',
    (_game, permanent, event) =>
      event.player === permanent.ctrl && (event.d.types.includes('artifact') || event.d.types.includes('creature')),
  ],
];

export const CARDS: Record<string, CardDef> = {};
// A definition made the first time its name is looked up (see dataToken, which sets it once it is defined).
// Functions defined further down that earlier code calls, filled in where they are defined.
const late: { token: (name: string) => CardDef | undefined; quoted: (text: string) => string | undefined } = {
  token: () => undefined,
  quoted: () => undefined,
};
export const def = (name: string): CardDef => CARDS[name] ?? TOKENS[name] ?? late.token(name)!;

function compileActivated(line: string, modes?: Mode[]): Activated | null {
  const found = line.match(
    /^((?:\{[^}]+\}|Sacrifice (?:~|another [^:,]+|an? [^:,]+)|Discard an? (?:legendary )?card|Exile ~|, )+|\[?[+−-]?(?:\d+|X)\]?): (.+)$/,
  );
  if (!found) {
    return null;
  }
  let body = found[2];
  const ability: Activated = { cost: {}, modes: [], text: line };
  const loyal = found[1].match(/^\[?([+−-]?)(\d+|X)\]?$/);
  if (loyal) {
    ability.cost.loyalty = loyal[2] === 'X' ? 'X' : (loyal[1] === '+' || !loyal[1] ? 1 : -1) * +loyal[2];
    found[1] = '';
  }
  if (/ Activate only as a sorcery and only once each turn\.$/.test(body)) {
    ability.once = true;
    ability.sorcery = true;
  } else if (/ Activate only as a sorcery\.$/.test(body)) {
    ability.sorcery = true;
  } else if (/ Activate only once each turn\.$/.test(body)) {
    ability.once = true;
  }
  body = body.replace(/ Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)\.$/, '');
  if (/ Activate only /.test(body)) {
    return null;
  }
  for (const part of found[1] ? found[1].split(', ') : []) {
    const x = part.match(/^(Discard an? (legendary )?card|Sacrifice (another|an?) (.+)|Exile ~)$/);
    if (x && part !== 'Sacrifice ~') {
      const filter = x[4] ? parseFilter(x[4]) : undefined;
      if (filter === null) {
        return null;
      }
      if (filter && x[3] === 'another') {
        filter.other = true;
      }
      const hand = (game: any, playerIndex: number) =>
        game.players[playerIndex].hand.filter((card: any) => !x[2] || def(card.name).legendary);
      const perms = (game: any, permanent: any, playerIndex: number) =>
        game.battlefield.filter(
          (other: any) =>
            other.ctrl === playerIndex &&
            game.canSacrifice(other) &&
            game.matches({ ...filter, ctrl: undefined }, other, playerIndex, permanent.id),
        );
      if (/^Discard/.test(part)) {
        ability.cost.extra = {
          can: (game, _permanent, playerIndex) => hand(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(playerIndex, `${part}.`, hand(game, playerIndex), 1, 1, ([card]: any[]) => {
              game.discardCards(playerIndex, [card], playerIndex);
              next();
            }),
        };
      } else if (filter) {
        ability.cost.extra = {
          can: (game, permanent, playerIndex) => perms(game, permanent, playerIndex).length > 0,
          pay: (game, permanent, playerIndex, paid, next) =>
            game.pickPerms(playerIndex, `${part}.`, perms(game, permanent, playerIndex), 1, 1, ([other]: any[]) => {
              paid.def = game.defOf(other);
              game.sacrifice(other);
              next();
            }),
        };
      } else {
        ability.cost.extra = {
          can: () => true,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            game.leave(permanent, 'exile');
            next();
          },
        };
      }
      continue;
    }
    if (part === '{T}') {
      ability.cost.tap = true;
    } else if (part === 'Sacrifice ~') {
      ability.cost.sac = true;
    } else if (/^(\{[^}]+\})+$/.test(part) && !part.includes('{T}')) {
      ability.cost.mana = parseCost(part);
    } else {
      return null;
    }
  }
  if (ability.cost.mana?.x) {
    return null;
  }
  const mode = modes ? null : script(body);
  if (!modes && !mode) {
    return null;
  }
  ability.modes = modes ?? [mode!];
  // CR 605.1a: an ability that only adds mana, has no target and is not a loyalty ability is a mana ability.
  if (
    ability.cost.loyalty === undefined &&
    ability.modes.every(
      each => !each.targets.length && each.effects.length && each.effects.every(effect => effect.op === 'mana'),
    )
  ) {
    ability.mana = true;
  }
  return ability;
}

const act = (text: string): Activated => compileActivated(text)!;
function builtinTokens() {
  TOKENS.Treasure = {
    ...blank('Treasure'),
    token: true,
    types: ['artifact'],
    subtypes: ['Treasure'],
    typeLine: 'Token Artifact — Treasure',
    text: '{T}, Sacrifice this token: Add one mana of any color.',
    mana: [{ colors: ['W', 'U', 'B', 'R', 'G'], sac: true }],
  };
  TOKENS.Clue = {
    ...blank('Clue'),
    token: true,
    types: ['artifact'],
    subtypes: ['Clue'],
    typeLine: 'Token Artifact — Clue',
    text: '{2}, Sacrifice this token: Draw a card.',
    activated: [act('{2}, Sacrifice ~: Draw a card.')],
  };
  TOKENS.Food = {
    ...blank('Food'),
    token: true,
    types: ['artifact'],
    subtypes: ['Food'],
    typeLine: 'Token Artifact — Food',
    text: '{2}, {T}, Sacrifice this token: You gain 3 life.',
    activated: [act('{2}, {T}, Sacrifice ~: You gain 3 life.')],
  };
  TOKENS.Heartwood = {
    ...blank('Heartwood'),
    token: true,
    types: ['artifact'],
    subtypes: ['Heartwood'],
    colors: ['R', 'G'],
    typeLine: 'Token Artifact — Heartwood',
    text: '{T}: Add {R} or {G}.',
    mana: [{ colors: ['R', 'G'] }],
  };
  TOKENS.Jace = {
    ...blank('Jace'),
    token: true,
    types: ['planeswalker'],
    subtypes: ['Jace'],
    colors: ['U'],
    typeLine: 'Token Planeswalker — Jace',
    text: '−1: Surveil 1.\n−3: Draw a card.',
    activated: [act('−1: Surveil 1.'), act('−3: Draw a card.')],
  };
  TOKENS['New Planet'] = {
    ...blank('New Planet'),
    token: true,
    types: ['land'],
    subtypes: ['Planet'],
    typeLine: 'Token Land — Planet',
    text: '{T}: Add one mana of any color.',
    mana: [{ colors: ['W', 'U', 'B', 'R', 'G'] }],
  };
}

/**
 * A Case's "to solve" ability (CR 719.3): at its controller's end step, and again as the ability resolves, the test
 * decides whether the Case becomes solved.
 */
export const solving = (text: string, test: (game: any, permanent: any) => boolean): Trigger => ({
  on: 'endStep',
  when: (game, permanent, event) => event.player === permanent.ctrl && test(game, permanent),
  modes: [{ text, targets: [], effects: [{ op: 'solve', t: 'self', test }] }],
});

/**
 * Craft (CR 702.167): pay the cost, exile this permanent and its materials, and return the card transformed.
 * `using` is a card type or subtype for one material of that type, or a CraftWith for anything else. The cards
 * exiled as materials (tokens are not cards) are kept in `paid.materials`, and the permanent the card returns as
 * has them as its `crafted`. Each permanent exiled as a material triggers "craftExiled" ({ perm, player }).
 */
export interface CraftWith {
  min: number;
  max?: number; // no limit when it is left out
  ok?: (game: any, material: CraftMaterial) => boolean; // what may be a material
  /**
   * One material for each of these, no two the same, for a craft that names several creature types one by one;
   * `min` and `max` are then ignored.
   */
  kinds?: { name: string; ok: (game: any, material: CraftMaterial) => boolean }[];
}
/**
 * A possible material: another permanent its controller controls (`perm`), or a card in their graveyard.
 */
export interface CraftMaterial {
  id: string;
  label: string;
  perm?: any;
  card: any;
}
export function craft(text: string, mana: Cost, using: string | CraftWith): Activated {
  const spec: CraftWith =
    typeof using === 'string'
      ? {
          min: 1,
          max: 1,
          ok: (game, material) =>
            material.perm
              ? game.hasType(material.perm, using)
              : [...def(material.card.name).types, ...def(material.card.name).subtypes].includes(using),
        }
      : using;
  const materials = (game: any, permanent: any, playerIndex: number): CraftMaterial[] =>
    [
      ...game.battlefield
        .filter((other: any) => other !== permanent && other.ctrl === playerIndex)
        .map((other: any) => ({ id: other.id, label: game.label(other), perm: other, card: other.card })),
      ...game.players[playerIndex].graveyard.map((card: any) => ({
        id: card.id,
        label: `${card.name} (in your graveyard)`,
        card,
      })),
    ].filter(material => !spec.ok || spec.ok(game, material));
  // Whether the kinds can each still get a material of their own from the pool.
  const fits = (game: any, pool: CraftMaterial[], kinds: NonNullable<CraftWith['kinds']>): boolean =>
    !kinds.length ||
    pool.some(
      material =>
        kinds[0].ok(game, material) &&
        fits(
          game,
          pool.filter(other => other !== material),
          kinds.slice(1),
        ),
    );
  const exile = (game: any, permanent: any, playerIndex: number, chosen: string[], paid: any, next: () => void) => {
    paid.materials = [];
    for (const id of chosen) {
      const other = game.perm(id);
      if (other) {
        game.leave(other, 'exile');
        if (!other.token) {
          paid.materials.push(other.card);
        }
        game.emit('craftExiled', { perm: other, player: playerIndex }, other);
      } else {
        const card = game.gyCard(id);
        game.move(card, 'exile');
        paid.materials.push(card);
      }
    }
    paid.card = permanent.card;
    game.leave(permanent, 'exile');
    paid.ref = game.ref(permanent.card);
    next();
  };
  const opts = (list: CraftMaterial[]) => list.map(({ id, label }) => ({ id, label }));
  return {
    cost: {
      mana,
      extra: {
        can: (game, permanent, playerIndex) => {
          const pool = materials(game, permanent, playerIndex);
          return spec.kinds ? fits(game, pool, spec.kinds) : pool.length >= Math.max(1, spec.min);
        },
        pay: (game, permanent, playerIndex, paid, next) => {
          const { kinds } = spec;
          if (!kinds) {
            const pool = materials(game, permanent, playerIndex);
            game.choose(
              playerIndex,
              `Craft: choose what to exile with ${game.label(permanent)}.`,
              opts(pool),
              spec.min,
              Math.min(spec.max ?? pool.length, pool.length),
              (ids: string[]) => exile(game, permanent, playerIndex, ids, paid, next),
            );
            return;
          }
          // One kind at a time, offering only materials that leave one for each kind still to come.
          const pick = (chosen: string[]) => {
            const i = chosen.length;
            if (i === kinds.length) {
              exile(game, permanent, playerIndex, chosen, paid, next);
              return;
            }
            const pool = materials(game, permanent, playerIndex).filter(material => !chosen.includes(material.id));
            const open = pool.filter(
              material =>
                kinds[i].ok(game, material) &&
                fits(
                  game,
                  pool.filter(other => other !== material),
                  kinds.slice(i + 1),
                ),
            );
            game.choose(
              playerIndex,
              `Craft: choose the ${kinds[i].name} to exile with ${game.label(permanent)}.`,
              opts(open),
              1,
              1,
              ([id]: string[]) => pick([...chosen, id]),
            );
          };
          pick([]);
        },
      },
    },
    sorcery: true,
    text,
    modes: [{ text, targets: [], effects: [{ op: 'returnTransformed' }] }],
  };
}

function compile(rawCard: any): CardDef {
  // A prepare card is a creature with a second, spell face; the card itself has the first face's characteristics.
  const faces = rawCard.layout === 'prepare' ? rawCard.card_faces : null;
  let raw = rawCard;
  if (faces) {
    raw = {
      ...rawCard,
      ...faces[0],
      name: rawCard.name,
      colors: rawCard.colors,
      text: `${faces[0].oracle_text}\n// ${faces[1].name} ${faces[1].mana_cost} (${faces[1].type_line}): ${faces[1].oracle_text}`,
    };
  }
  const self = faces ? faces[0].name : raw.name;
  const [left, right = ''] = raw.type_line.split(' — ');
  const leftWords = left.toLowerCase().split(' ');
  const cardDef: CardDef = {
    ...blank(raw.name),
    manaCost: raw.mana_cost ?? '',
    cost: parseCost(raw.mana_cost ?? ''),
    mv: raw.cmc ?? 0,
    typeLine: raw.type_line,
    types: leftWords.filter((word: string) => CARD_TYPES.includes(word)),
    subtypes: right ? right.split(' ') : [],
    legendary: leftWords.includes('legendary'),
    basic: leftWords.includes('basic'),
    colors: raw.colors ?? [],
    text: raw.text ?? raw.oracle_text ?? '',
    rarity: raw.rarity,
    image: raw.image,
    legal: raw.legalities,
  };
  if (raw.power !== undefined && raw.power !== null) {
    cardDef.power = +raw.power || 0;
    cardDef.toughness = +raw.toughness || 0;
  }
  const fail = (why: string) => {
    cardDef.supported = false;
    cardDef.unsupported = cardDef.unsupported ? `${cardDef.unsupported} | ${why}` : why;
  };
  if (!['normal', 'saga', 'prepare'].includes(raw.layout)) {
    fail(`layout ${raw.layout}`);
  }
  if (raw.loyalty) {
    cardDef.loyalty = +raw.loyalty;
  }
  if (faces) {
    const face = faces[1];
    const mode = script(face.oracle_text.replace(/\s*\([^)]*\)/g, '').replaceAll(face.name, '~'));
    if (!mode) {
      fail(`prepared spell: ${face.oracle_text}`);
    }
    cardDef.prep = {
      name: face.name,
      manaCost: face.mana_cost,
      cost: parseCost(face.mana_cost),
      instant: face.type_line === 'Instant',
      text: face.oracle_text,
      modes: mode ? [mode] : [],
      enters: /enters prepared/.test(faces[0].oracle_text),
    };
    // The copy on the stack needs a definition of its own to resolve as.
    TOKENS[face.name] ??= {
      ...blank(face.name),
      types: [face.type_line.toLowerCase()],
      typeLine: face.type_line,
      manaCost: face.mana_cost,
      cost: cardDef.prep.cost,
      text: face.oracle_text,
      modes: cardDef.prep.modes,
      image: raw.image,
    };
  }
  for (const sub of cardDef.subtypes) {
    if (BASICS[sub]) {
      cardDef.mana.push({ colors: [BASICS[sub]] });
    }
  }

  let text = (raw.oracle_text ?? '')
    .replace(/\s*\([^)]*\)/g, '')
    .replaceAll(self, '~')
    .replaceAll(self.split(',')[0], '~');
  if (cardDef.legendary) {
    // Legendary cards refer to themselves by short names ("Captain Burnham", "Neelix").
    const words = new Set(
      raw.name
        .replace(/,/g, '')
        .split(' ')
        .filter((word: string) => /^[A-Z]/.test(word) && word.length > 2),
    );
    text = text.replace(/\b(When|Whenever|At|If|Then) (?=[A-Z])/g, '$1\u0001 ');
    text = text.replace(/(?<![\w~] )\b(?:[A-Z][\w.'-]*)(?: (?:and|[A-Z][\w.'-]*))*/g, (run: string) =>
      run.split(' ').every(word => words.has(word) || word === 'and') &&
      run.split(' ').some(word => words.has(word)) &&
      !/^(When|Whenever|At|Put|Draw)$/.test(run) &&
      !KEYWORDS.includes(run.toLowerCase())
        ? '~'
        : run,
    );
    text = text.replaceAll('\u0001', '').replace(/\b(her|his|their) power\b/g, "~'s power");
    // "Put a counter on Ajani", "untap Arni": the short name after a word, which the pass above leaves alone.
    const short = self.split(/[ ,]/)[0];
    text = text
      .replace(new RegExp(`\\b(on|untap|Untap) ${short}\\b`, 'g'), '$1 ~')
      .replace(/\b(on|untap) (her|him)\b/g, '$1 ~')
      .replace(/\b(He|She) gains\b/g, '~ gains')
      .replace(/mpower ~/g, 'mpower Jace');
  }
  text = text.replace(
    /\bthis (creature|artifact|enchantment|land|Spacecraft|Equipment|Aura|Saga|token|permanent|spell|planeswalker|Class|Case|Room)\b/gi,
    '~',
  );

  const lines = text
    .split('\n')
    .map((line: string) => line.trim())
    .filter(Boolean);
  let spell = '';
  // A static ability that applies while a condition holds, as a boost hook.
  const COND: [RegExp, (game: any, ctrl: number) => boolean][] = [
    [
      /^there are seven or more cards in your graveyard$/i,
      (game, controller) => game.players[controller].graveyard.length >= 7,
    ],
    [
      /^you control a Jace planeswalker$/i,
      (game, controller) =>
        game.battlefield.some(
          (permanent: any) => permanent.ctrl === controller && game.subtypes(permanent).includes('Jace'),
        ),
    ],
    [
      /^an opponent was dealt noncombat damage this turn$/i,
      (game, controller) => !!game.players[1 - controller].stats.noncombat,
    ],
    [/^you've scried or surveilled this turn$/i, (game, controller) => !!game.players[controller].stats.scried],
  ];
  const addBoost = (apply: (game: any, source: any, permanent: any) => any) => {
    const prev = cardDef.h?.boost;
    cardDef.h = {
      ...cardDef.h,
      boost: (game, source, permanent) => apply(game, source, permanent) || prev?.(game, source, permanent),
    };
  };
  const addTax = (apply: NonNullable<Hooks['tax']>) => {
    const prev = cardDef.h?.tax;
    cardDef.h = {
      ...cardDef.h,
      tax: (game, source, playerIndex, spellDef) =>
        apply(game, source, playerIndex, spellDef) + (prev?.(game, source, playerIndex, spellDef) ?? 0),
    };
  };
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i];
    let found: RegExpMatchArray | null;
    // Gather "choose one —" bullets into modes.
    let modes: Mode[] | null | undefined;
    if (/choose one —$/i.test(line)) {
      modes = [];
      while (lines[i + 1]?.startsWith('•')) {
        i += 1;
        const body = lines[i].slice(1).trim();
        const named = body.match(/^([^—.]+) — (.+)$/);
        const mode = script(named ? named[2] : body, named?.[1]);
        if (!mode) {
          fail(body);
          modes = null;
          break;
        }
        modes.push(mode);
      }
      if (!modes) {
        continue;
      }
      line = line.replace(/choose one —$/i, '').trim();
    }
    const body = (rest: string): Mode[] | null => modes ?? (script(rest) ? [script(rest)!] : null);

    // Saga chapters: "I, II — text" becomes a trigger that fires when the lore counter reaches those numbers.
    found = line.match(/^((?:I|II|III|IV|V)(?:, (?:I|II|III|IV|V))*) — (.+)$/);
    if (found && cardDef.subtypes.includes('Saga')) {
      const chapters = found[1].split(', ').map(rarity => ['I', 'II', 'III', 'IV', 'V'].indexOf(rarity) + 1);
      cardDef.saga = Math.max(cardDef.saga ?? 0, ...chapters);
      const built = body(found[2]);
      if (built) {
        cardDef.triggers.push({ on: 'chapter', chapters, modes: built });
      } else {
        fail(line);
      }
      continue;
    }
    // A Class gains its next level as a sorcery (CR 716.2), and an ability may trigger as it reaches a level.
    found = line.match(/^((?:\{[^}]+\})+): Level (\d)$/);
    if (found) {
      cardDef.activated.push({
        cost: { mana: parseCost(found[1]) },
        sorcery: true,
        text: line,
        modes: [{ text: line, targets: [], effects: [{ op: 'level', t: 'self', n: +found[2] }] }],
      });
      continue;
    }
    // "When this Class becomes level N" and a Room's "when you unlock this door", whose door compileRoom numbered.
    found = line.match(/^When (~ becomes level|you unlock door) (\d), (.+)$/);
    if (found && body(found[3])) {
      const [on, key] = found[1] === '~ becomes level' ? ['level', 'n'] : ['unlock', 'door'];
      const wanted = +found[2];
      cardDef.triggers.push({
        on,
        when: (_game, permanent, event) => event.perm === permanent && event[key] === wanted,
        modes: body(found[3])!,
      });
      continue;
    }
    found = line.match(/^Craft with (artifact|creature|Island|Cave) (\{.+\})$/);
    if (found) {
      cardDef.activated.push(craft(line, parseCost(found[2]), found[1]));
      continue;
    }
    found = line.match(/^To solve — (.+?)\.?$/);
    const solve = found && COND.find(([pattern]) => pattern.test(found![1]))?.[1];
    if (solve) {
      cardDef.triggers.push(solving(line, (game, permanent) => solve(game, permanent.ctrl)));
      continue;
    }
    const keyword = parseKws(line);
    if (keyword && !modes) {
      cardDef.keywords.push(...keyword.kws);
      if (keyword.ward) {
        cardDef.ward = keyword.ward;
      }
      continue;
    }
    found = line.match(/^(\d+)\+ \| (.+)$/);
    if (found && parseKws(found[2])) {
      cardDef.station = { at: +found[1], kws: parseKws(found[2])!.kws };
      continue;
    }
    if (/^station$/i.test(line)) {
      cardDef.station ??= { at: 0, kws: [] };
      continue;
    }
    if (/^~ enters tapped\.$/.test(line)) {
      cardDef.entersTapped = true;
      continue;
    }
    if (/^~ enters prepared\.$/.test(line)) {
      continue;
    }
    found =
      line.match(new RegExp(`^(?:Threshold — )?()~ (?:gets ${STATS})?(?: and )?(?:has (.+?))? as long as (.+)\\.$`)) ??
      line.match(/^(As long as) (.+?), ~ ()()has (.+)\.$/);
    if (found) {
      const [power, toughness, kwText, condText] = found[1]
        ? [found[3], found[4], found[5], found[2]]
        : [found[2], found[3], found[4], found[5]];
      const cond = COND.find(([pattern]) => pattern.test(condText))?.[1];
      const kws = kwText ? parseKws(kwText)?.kws : [];
      if (cond && kws) {
        addBoost(
          (game, source, other) =>
            other === source && cond(game, source.ctrl) && { p: +(power || 0), t: +(toughness || 0), kws },
        );
        continue;
      }
    }
    // "Thopters you control have haste", "Each other creature you control with a +1/+1 counter on it has haste".
    found = line.match(
      new RegExp(
        `^(?:Each )?(other )?(.+?) you control( with [^.]+?)? (?:gets? ${STATS})?(?: and )?(?:ha(?:ve|s) (.+))?\\.$`,
      ),
    );
    if (found && !/^(artifact )?creatures$/i.test(found[2]) && (found[4] || found[6])) {
      const what = found[2].replace(/^(\w+?s)$/, singular).replace(/^(\w+) tokens$/, '$1 token');
      const filter = parseFilter(
        `${/^[A-Z]/.test(what) && !/^[A-Z]\w+ /.test(what) && CARD_TYPES.includes(what.toLowerCase()) ? what.toLowerCase() : what}${found[3] ?? ''}`,
      );
      const kws = found[6] ? parseKws(found[6])?.kws : [];
      const other = !!found[1];
      if (filter && kws) {
        const boost = { p: +(found[4] ?? 0), t: +(found[5] ?? 0), kws };
        addBoost(
          (game, source, candidate) =>
            candidate.ctrl === source.ctrl &&
            (!other || candidate !== source) &&
            game.matches(filter, candidate, source.ctrl) &&
            boost,
        );
        continue;
      }
    }
    found = line.match(
      /^(Noncreature|Planeswalker) spells (you|your opponents) cast cost \{(\d)\} (less|more) to cast\.$/,
    );
    if (found) {
      const [, what, who, n, dir] = found;
      const change = (dir === 'more' ? 1 : -1) * +n;
      addTax((_game, source, playerIndex, spellDef) => {
        const rightCaster = (who === 'you') === (playerIndex === source.ctrl);
        const rightSpell =
          what === 'Planeswalker' ? spellDef.types.includes('planeswalker') : !spellDef.types.includes('creature');
        return rightCaster && rightSpell ? change : 0;
      });
      continue;
    }
    found = line.match(
      /^~ costs \{(\d|X)\} less to cast(?: if (.+?)|, where X is the greatest (power|toughness) among creatures you control)\.$/,
    );
    if (found) {
      const [, n, cond, stat] = found;
      let test: ((game: any, playerIndex: number) => boolean) | undefined;
      if (cond === 'you control a legendary creature') {
        test = (game, playerIndex) =>
          game.battlefield.some(
            (permanent: any) =>
              permanent.ctrl === playerIndex && game.isCreature(permanent) && game.defOf(permanent).legendary,
          );
      } else if (cond === "you've cast a noncreature spell this turn") {
        test = (game, playerIndex) => !!game.players[playerIndex].stats.noncreature;
      }
      if (stat || test) {
        cardDef.h = {
          ...cardDef.h,
          less: (game, playerIndex) => {
            if (stat) {
              return Math.max(
                0,
                ...game.battlefield
                  .filter((permanent: any) => permanent.ctrl === playerIndex && game.isCreature(permanent))
                  .map((permanent: any) => game[stat](permanent)),
              );
            }
            return test!(game, playerIndex) ? +n : 0;
          },
        };
        continue;
      }
    }
    if (/^~ can't be countered\.$/.test(line)) {
      cardDef.uncounterable = true;
      continue;
    }
    // Equipment that also gives the creature an attack trigger, which is the creature's own: its controller controls
    // it and "~" in it is the creature. When the card names itself inside the quotation marks, "~" there may be the
    // Equipment, so that one stays a trigger of the Equipment.
    found = line.match(/^(Equipped creature .+?) and (?:has )?"(Whenever ~ attacks, (.+))"$/);
    const named = found && raw.oracle_text.match(/"[^"]*"/g)?.some((quote: string) => quote.includes(self));
    const quoted = found && !named && late.quoted(found[2]);
    if (found && (quoted || script(found[3]))) {
      if (quoted) {
        cardDef.attach = { p: 0, t: 0, kws: [], gains: [quoted] };
      } else {
        cardDef.triggers.push({ on: 'equippedAttacks', modes: [script(found[3])!] });
      }
      lines[i] = `${found[1]}.`;
      i -= 1;
      continue;
    }
    if (/^~ enters tapped unless you control a planeswalker\.$/.test(line)) {
      cardDef.tappedUnless = 'planeswalker';
      continue;
    }
    found = line.match(/^ward—(.+?)\.?$/i);
    if (found && wardCost(found[1])) {
      cardDef.wardAlt = wardCost(found[1])!;
      continue;
    }
    // "When you cast this spell": a trigger of the card itself, which the engine queues as the spell is cast.
    found = line.match(/^when you cast (?:this spell|~), (.+)$/i);
    if (found && !cardDef.castTrig && body(found[1])) {
      cardDef.castTrig = body(found[1])!;
      continue;
    }
    found = line.match(/^flashback (\{.+\})$/i);
    if (found) {
      cardDef.flashback = parseCost(found[1]);
      continue;
    }
    found = line.match(/^~ enters with (a|two|three|X) \+1\/\+1 counters? on it\.$/);
    if (found) {
      const n = found[1];
      cardDef.h = {
        ...cardDef.h,
        entering: (game, permanent) =>
          game.putCounters(permanent, '+1/+1', n === 'X' ? (permanent.cast?.x ?? 0) : num(n)),
      };
      continue;
    }
    if (/^at the beginning of your upkeep, if ~ isn't prepared, it becomes prepared\.$/i.test(line)) {
      cardDef.triggers.push({
        on: 'upkeep',
        when: (_game, permanent, event) => event.player === permanent.ctrl && !permanent.prepared,
        modes: [{ text: line, targets: [], effects: [{ op: 'prepare', t: 'self' }] }],
      });
      continue;
    }
    // Loyalty abilities that a permanent gives to its controller's planeswalkers.
    found = line.match(/^Planeswalkers you control have "(\[[+−-]?\d+\]: .+)"$/);
    if (found) {
      const ability = compileActivated(found[1].replace(/\.$/, '.').replace(/this planeswalker/gi, '~'));
      if (ability) {
        (cardDef.pwGrant ??= []).push(ability);
        continue;
      }
    }
    // Abilities of the card while it is in a graveyard or a hand.
    found =
      line.match(/^((?:\{[^}]+\})+), (Exile this card from your graveyard|Discard this card): (.+)$/) ??
      line.match(/^((?:\{[^}]+\})+)(): (Return this card from your graveyard to your hand\.)$/);
    if (found) {
      const ability = compileActivated(`${found[1]}: ${found[2] ? found[3] : 'Draw a card.'}`);
      if (ability) {
        if (!found[2]) {
          ability.modes = [
            {
              text: found[3],
              targets: [],
              effects: [
                {
                  op: 'fn',
                  // CR 400.7: a card that has left the graveyard since, even to come back, is a new object.
                  fn: (game: any, ctx: any) => game.same(ctx.paid.ref) && game.move(ctx.paid.card, 'hand'),
                },
              ],
            },
          ];
        }
        ability.text = line;
        if (found[2].startsWith('Exile')) {
          ability.cost.card = 'exile';
        } else if (found[2]) {
          ability.cost.card = 'discard';
        } else {
          ability.cost.card = undefined;
        }
        (cardDef.zoneAbs ??= []).push({ zone: found[2].startsWith('Discard') ? 'hand' : 'graveyard', ab: ability });
        continue;
      }
    }
    found = line.match(/^~ enters tapped unless you control (\w+) or more other lands\.$/);
    if (found) {
      cardDef.tappedUnlessLands = num(found[1]);
      continue;
    }
    found = line.match(/^As ~ enters, you may pay (\d+) life\. If you don't, it enters tapped\.$/);
    if (found) {
      cardDef.payOrTapped = +found[1];
      continue;
    }
    found = line.match(/^enchant (.+)$/i);
    if (found && parseFilter(found[1])) {
      cardDef.enchant = parseFilter(found[1])!;
      continue;
    }
    found = line.match(/^equip (\{.+\})$/i);
    if (found) {
      cardDef.equip = parseCost(found[1]);
      continue;
    }
    found = line.match(
      new RegExp(`^(?:enchanted|equipped) (?:creature|permanent) (?:gets ${STATS})?(?: and )?(?:has (.+))?\\.$`, 'i'),
    );
    if (found && (found[1] || found[3])) {
      const given = found[3] ? parseKws(found[3]) : { kws: [] };
      if (given) {
        cardDef.attach = {
          ...cardDef.attach, // the quoted ability the line split off below gave it
          p: +(found[1] ?? 0),
          t: +(found[2] ?? 0),
          kws: given.kws,
          ...(given.ward && { ward: given.ward }),
        };
        continue;
      }
    }
    found = line.match(/^(basic landcycling|cycling|(\w+)cycling) (\{.+\})$/i);
    if (found) {
      // Plain cycling searches for nothing, "Islandcycling" for any card of that type, basic or not, and basic
      // landcycling for any basic land (see the search op).
      let search: string | undefined = 'basic';
      if (found[2]) {
        search = found[2][0].toUpperCase() + found[2].slice(1);
      } else if (found[1].toLowerCase() === 'cycling') {
        search = undefined;
      }
      cardDef.cycling = { cost: parseCost(found[3]), search };
      continue;
    }
    found = line.match(/^beam me up (\{.+\})$/i);
    if (found) {
      cardDef.beam = parseCost(found[1]);
      continue;
    }
    found = line.match(new RegExp(`^(other )?(artifact )?creatures you control (?:get ${STATS}|have (.+))\\.$`, 'i'));
    if (found) {
      const kws = found[5] ? parseKws(found[5])?.kws : [];
      if (kws) {
        cardDef.anthems.push({
          other: !!found[1],
          artifactOnly: !!found[2],
          p: +(found[3] ?? 0),
          t: +(found[4] ?? 0),
          kws,
        });
        continue;
      }
    }
    // Rules that are a keyword or a flag as far as the engine is concerned.
    const fixed = FIXED.find(([pattern]) => pattern.test(line));
    if (fixed) {
      cardDef.keywords.push(...(fixed[1].kws ?? []));
      if (fixed[1].flag) {
        (cardDef.flags ??= []).push(fixed[1].flag);
      }
      if (fixed[1].gyInstead) {
        cardDef.gyInstead = fixed[1].gyInstead;
      }
      continue;
    }
    // "Can't be blocked by Walls", "by creatures with power 2 or greater".
    found = line.match(/^~ can't be blocked by (.+?)\.$/);
    const barred = found && parseFilter(found[1].replace(/^creatures\b/, 'creature').replace(/^[A-Z]\w+s$/, singular));
    if (found && barred) {
      const what = found[1];
      cardDef.h = {
        ...cardDef.h,
        block: (game, source, attacker, blocker) =>
          source === attacker && game.matches(barred, blocker, blocker.ctrl)
            ? `${game.label(attacker)} can't be blocked by ${what}.`
            : null,
      };
      continue;
    }
    found = line.match(/^As an additional cost to cast (?:this spell|~), (discard a card|pay (\d+) life)\.$/);
    if (found) {
      cardDef.addCost = found[2] ? lifeCost(+found[2]) : discardCost(1);
      continue;
    }
    found = line.match(/^whenever you expend (\d+), (.+)$/i);
    if (found && body(found[2])) {
      cardDef.triggers.push(expends(+found[1], body(found[2])!));
      continue;
    }
    // "Whenever you sacrifice a Food": the sentence may not speak of the sacrificed permanent, which it would call "it".
    found = line.match(/^whenever you sacrifice (a|an|another) ([^,]+), (.+)$/i);
    const given = found && parseFilter(found[2]);
    if (found && given && !/\b(it|its|that (creature|card|permanent))\b/i.test(found[3]) && body(found[3])) {
      const other = found[1].toLowerCase() === 'another';
      cardDef.triggers.push({
        on: 'sacrificed',
        when: (game, permanent, event) =>
          event.player === permanent.ctrl &&
          (!other || event.perm !== permanent) &&
          game.matches({ ...given, ctrl: undefined }, event.perm, permanent.ctrl),
        modes: body(found[3])!,
      });
      continue;
    }
    if (/^~ can't attack alone\.$/.test(line)) {
      cardDef.keywords.push("can't attack alone");
      continue;
    }
    if (/^~ can't block\.$/.test(line)) {
      cardDef.keywords.push("can't block");
      continue;
    }
    if (/^~ can't be blocked by creatures with power 2 or less\.$/.test(line)) {
      cardDef.keywords.push('daunt');
      continue;
    }
    found = line.match(/^during your turn, ~ has (.+)\.$/i);
    if (found && parseKws(found[1])) {
      cardDef.yourTurnKws = parseKws(found[1])!.kws;
      continue;
    }
    if (/^~'s power is equal to the number of artifact creatures you control\.$/.test(line)) {
      cardDef.cda = 'artifactCreatures';
      continue;
    }

    line = line.replace(/^(Landfall|Strange new worlds|Federation|Threshold|Reckless Behavior) — /, '');
    const unit = manaUnit(line);
    if (unit) {
      cardDef.mana.push(unit);
      continue;
    }
    if (/^(\{[^}]+\}|Sacrifice (~|an|another)\b|[+−-]?(\d+|X):)/.test(line)) {
      const ability = compileActivated(modes ? `${line} x` : line, modes ?? undefined);
      if (ability) {
        cardDef.activated.push(ability);
        continue;
      }
      fail(line);
      continue;
    }
    found = line.match(/^whenever ~ enters or transforms into ~, (.+)$/i);
    if (found && body(found[1])) {
      cardDef.triggers.push({ on: 'etb', modes: body(found[1])! }, { on: 'transformed', modes: body(found[1])! });
      continue;
    }
    found = line.match(/^when ~ enters or dies, (.+)$/i);
    if (found) {
      const built = body(found[1]);
      if (built) {
        cardDef.triggers.push({ on: 'etb', modes: built }, { on: 'dies', modes: built });
        continue;
      }
    }
    const trig = TRIGGERS.find(([pattern]) => pattern.test(line));
    if (trig) {
      let rest = line.replace(trig[0], '');
      // "When ~ enters, if you cast it" and its relatives ask how the permanent got to the battlefield.
      const how =
        trig[1] === 'etb' &&
        rest.match(
          /^if (?:you (didn't )?cast (?:it|him|her|them|~)|(?:it|he|she|~) (was|wasn't) cast)(?: from (your hand|your graveyard|a graveyard|exile))?, /i,
        );
      if (how) {
        rest = rest.slice(how[0].length);
      }
      const cast: When | undefined = how
        ? (_game, permanent, event) => {
            const zone = how[3]?.split(' ').pop();
            const yes = zone ? permanent.cast?.from === zone : permanent.cast?.by !== undefined;
            return event.perm === permanent && yes === !(how[1] || how[2] === "wasn't");
          }
        : undefined;
      const once = / This ability triggers only once each turn\.$/.test(rest);
      rest = rest.replace(/ This ability triggers only once each turn\.$/, '');
      // A trigger about some other object says "it" or "that creature" for that object, which the sentence
      // compiler would read as this permanent, so those are left to hand-written code.
      const built =
        trig[2] && /\b(it|its|they|that (creature|card|player|permanent|spell))\b/i.test(rest) ? null : body(rest);
      const basic = line.match(trig[0])?.[1]; // "whenever a Plains you control enters"
      const when: When | undefined = basic
        ? (game, permanent, event) => event.perm.ctrl === permanent.ctrl && game.subtypes(event.perm).includes(basic)
        : (cast ?? trig[2]);
      if (built) {
        cardDef.triggers.push({ on: trig[1], modes: built, once, ...(when && { when }) });
        continue;
      }
      fail(line);
      continue;
    }
    if (cardDef.types.includes('instant') || cardDef.types.includes('sorcery')) {
      // A spell's paragraphs are one set of instructions, carried out in order.
      const whole = spell ? `${spell} ${line}` : line;
      let built: Mode[] | null | undefined;
      if (cardDef.modes) {
        built = modes || cardDef.modes.length > 1 ? null : body(whole);
      } else if (line) {
        built = body(line);
      } else {
        built = modes;
      }
      if (built) {
        cardDef.modes = built;
        spell = whole;
        continue;
      }
    }
    fail(line || 'modal');
  }
  // Each instance of prowess triggers on its own (CR 702.108b).
  for (const keyword of cardDef.keywords) {
    if (keyword === 'prowess') {
      cardDef.triggers.push(prowess());
    }
  }
  if ((cardDef.types.includes('instant') || cardDef.types.includes('sorcery')) && !cardDef.modes) {
    fail('no spell effect');
  }
  if (cardDef.subtypes.includes('Aura') && !cardDef.enchant) {
    fail('aura without enchant');
  }
  return cardDef;
}

// One face, half or state of a card, compiled as a card of its own. A face has the mana value and colours of its
// own mana cost unless the data says otherwise.
function faceDef(raw: any, face: any, extra: any = {}): CardDef {
  const cost = parseCost(face.mana_cost ?? '');
  return compile({
    ...raw,
    ...face,
    layout: 'normal',
    card_faces: null,
    cmc: cost.generic + cost.pips.length,
    colors: face.colors ?? [...'WUBRG'].filter(color => cost.pips.flat().includes(color)),
    power: face.power ?? null,
    toughness: face.toughness ?? null,
    loyalty: face.loyalty ?? null,
    ...extra,
  });
}
// The card is implemented when each of its faces is, and it says what the faces could not read.
function allOf(main: CardDef, ...parts: CardDef[]) {
  const whys = [main, ...parts].flatMap(cardDef => cardDef.unsupported?.split(' | ') ?? []);
  main.supported = !whys.length;
  if (whys.length) {
    main.unsupported = [...new Set(whys)].join(' | ');
  }
  return main;
}
const listed = (faces: any[]) =>
  faces.map(face => `${face.name} ${face.mana_cost} (${face.type_line}): ${face.oracle_text}`).join('\n// ');

// An adventurer card, a transforming card or a modal double-faced card (CR 715, 712): the card is its first face
// everywhere, and the second face is what it is cast as, or turns into.
function compileTwoFaced(raw: any): CardDef {
  const [front, other] = raw.card_faces;
  const main = faceDef(raw, front, { cmc: raw.cmc, text: `${front.oracle_text}\n// ${listed([other])}` });
  main.name = raw.name;
  // CR 712.8d: the back of a transforming card has the mana value of its front.
  TOKENS[other.name] = faceDef(raw, other, raw.layout === 'transform' && { cmc: raw.cmc });
  if (raw.layout !== 'transform') {
    main.faces = [other.name];
  }
  if (raw.layout !== 'adventure') {
    main.back = other.name;
  }
  return allOf(main, TOKENS[other.name]);
}

// A split card (CR 709): it is cast as one half, and everywhere else it has the characteristics of both. A Room
// (CR 709.5) is a split permanent whose halves are doors: the card itself is the Room with both doors locked, each
// door alone is a definition, and so are the two unlocked together.
function compileSplit(raw: any): CardDef {
  const room = / Room\b/.test(raw.type_line);
  const sides = room
    ? raw.card_faces.map((face: any, i: number) => ({
        ...face,
        text: face.oracle_text,
        oracle_text: face.oracle_text.replace(/\bthis door\b/g, `door ${i}`),
      }))
    : raw.card_faces;
  const halves: CardDef[] = sides.map((face: any) => faceDef(raw, face));
  for (const half of halves) {
    TOKENS[half.name] = half;
  }
  const main: CardDef = {
    ...blank(raw.name),
    manaCost: raw.mana_cost,
    mv: raw.cmc,
    typeLine: raw.type_line,
    types: [...new Set(halves.flatMap(half => half.types))],
    subtypes: [...new Set(halves.flatMap(half => half.subtypes))],
    colors: raw.colors ?? [],
    text: listed(raw.card_faces),
    rarity: raw.rarity,
    image: raw.image,
    legal: raw.legalities,
    // ponytail: with no modes of its own the card cannot be cast without choosing a half, which also keeps an
    // effect that casts a card for free from casting a split card. Let castFree ask for the half if one should.
    modes: [],
    faces: halves.map(half => half.name),
    h: { castable: () => `${raw.name} is cast as one of its halves: send "face" with the name of the half.` },
  };
  if (!room) {
    return allOf(main, ...halves);
  }
  const [left, right] = sides;
  const open = faceDef(raw, {
    ...left,
    mana_cost: left.mana_cost + right.mana_cost,
    oracle_text: `${left.oracle_text}\n${right.oracle_text.replaceAll(right.name, left.name)}`,
  });
  open.name = raw.name;
  open.text = main.text;
  const doors = [left.name, right.name, `${raw.name} (unlocked)`];
  TOKENS[doors[2]] = open;
  for (const cardDef of [main, ...halves, open]) {
    cardDef.doors = doors;
  }
  return allOf(main, ...halves, open);
}

// A Class (CR 716) is compiled once for each level, with the abilities it has at that level and the ability that
// gains the next one. The card itself is level 1.
function compileClass(raw: any): CardDef {
  const lines: string[] = raw.oracle_text.split('\n');
  const ups = lines.flatMap((line, i) => (/: Level \d$/.test(line) ? [i] : []));
  const levels = [...ups, lines.length].map((end, n) => {
    const kept = lines.filter((_line, i) => i <= end && !ups.slice(0, n).includes(i));
    const cardDef = compile({ ...raw, layout: 'normal', oracle_text: kept.join('\n'), text: raw.oracle_text });
    cardDef.level = n + 1;
    if (n) {
      TOKENS[`${raw.name} (level ${n + 1})`] = cardDef;
    }
    return cardDef;
  });
  return allOf(levels[0], ...levels.slice(1));
}

// A Case (CR 719) is compiled unsolved, with its "to solve" ability, and solved, with its "solved" ability.
function compileCase(raw: any): CardDef {
  const lines: string[] = raw.oracle_text.split('\n');
  const always = lines.filter(line => !/^(To solve|Solved) — /.test(line));
  const text = (prefix: string) =>
    [...always, ...lines.filter(line => line.startsWith(prefix))].join('\n').replace(/^Solved — /gm, '');
  const main = compile({ ...raw, layout: 'normal', oracle_text: text('To solve'), text: raw.oracle_text });
  main.solved = `${raw.name} (solved)`;
  TOKENS[main.solved] = compile({ ...raw, layout: 'normal', oracle_text: text('Solved'), text: raw.oracle_text });
  return allOf(main, TOKENS[main.solved]);
}

// The layouts with more than one face or state, and what compiles each. Meld is three cards and is not supported.
// ponytail: these faces are kept with the tokens, under their own names, so a face named like another card would
// be shadowed by it; no Standard card is.
const LAYOUTS: Record<string, (raw: any) => CardDef> = {
  meld: raw => compile({ ...raw, layout: 'normal' }),
  adventure: compileTwoFaced,
  transform: compileTwoFaced,
  modal_dfc: compileTwoFaced,
  split: compileSplit,
  class: compileClass,
  case: compileCase,
};

builtinTokens();
/**
 * A card's triggered and activated abilities and its spell modes come from oracle-of-pie's parse tree (pie.ts)
 * when the translator understands every ability on the card. The regex compiler still decides whether the card is
 * supported and supplies everything else, and its version of the abilities is kept in REGEX_FORM as a cross-check.
 */
export const REGEX_FORM: Record<string, string> = {};
export const TREE_FORM: Record<string, string> = {};
export const TREE_GAPS: Record<string, string[]> = {};
/**
 * CR 712.4: a meld card's front faces are cards like any other, and the back, which has no mana cost, is half of
 * two cards' backs that only melding puts onto the battlefield. It is kept with the tokens so that no deck has it.
 */
export const isMeldBack = (raw: any) => raw.layout === 'meld' && !raw.mana_cost;
function addCard(file: string, raw: any) {
  // Basic lands are in every set, and the Standard file repeats the two full sets. A token a set plugin named after
  // a real card (fra's Ajani's Pridemate) does not keep that card out of the game.
  // ponytail: a card's name means one definition, so that token is then made as the card, with its mana value of 2
  // where the token's is 0; give TOKENS their own key space if a token's mana value ever matters.
  if (CARDS[raw.name] || (TOKENS[raw.name] && !TOKENS[raw.name].token)) {
    return;
  }
  const cardDef = (LAYOUTS[raw.layout] ?? compile)(raw);
  if (isMeldBack(raw)) {
    cardDef.set = file === 'standard' ? raw.set : file;
    TOKENS[cardDef.name] = cardDef;
    return;
  }
  const set = file === 'standard' ? raw.set : file;
  cardDef.set = set;
  SET_NAMES[set] ??= raw.set_name;
  CARDS[cardDef.name] = cardDef;
  // A card with several faces keeps the pattern matcher's reading, because the parse tree is of one face's text.
  if (cardDef.basic || LAYOUTS[raw.layout]) {
    return;
  }
  const translated = translate(cardDef, { script, parseCost });
  // The comparison below cannot see functions, so a card whose regex result carries one keeps the regex result.
  const coded = cardDef.triggers.some(x => x.when) || cardDef.activated.some(x => x.cost.extra || x.only);
  if (translated.unknown.length || !cardDef.supported || coded) {
    TREE_GAPS[cardDef.name] = coded ? ['a hand-written test'] : translated.unknown;
    return;
  }
  const station = cardDef.station && { at: cardDef.station.at, kws: cardDef.station.kws };
  REGEX_FORM[cardDef.name] = form({
    triggers: cardDef.triggers,
    activated: cardDef.activated,
    spell: cardDef.modes ?? [],
    station,
  });
  TREE_FORM[cardDef.name] = form(translated);
  cardDef.triggers = translated.triggers;
  cardDef.activated = translated.activated;
  if (cardDef.modes) {
    cardDef.modes = translated.spell;
  }
}
// Subtypes a creature card can carry that are not creature types.
const OTHER_SUBTYPES = ['Equipment', 'Vehicle', 'Food', 'Treasure', 'Clue', 'Blood', 'Saga', 'Spacecraft', 'Aura'];
// CR 702.73: a card with changeling is every creature type, in every zone, so its definition lists them all.
// ponytail: "every creature type" is every one found on a loaded card or token, and not the list in CR 205.3m,
// so the list is rebuilt whenever a set is loaded.
function changelings() {
  const all = [...Object.values(CARDS), ...Object.values(TOKENS)];
  const kinds = new Set<string>();
  for (const cardDef of all) {
    if (!cardDef.types.includes('creature') || cardDef.keywords.includes('changeling')) {
      continue;
    }
    for (const sub of cardDef.subtypes) {
      if (!OTHER_SUBTYPES.includes(sub) && !BASICS[sub]) {
        kinds.add(sub);
      }
    }
  }
  for (const cardDef of all) {
    // A definition that works its subtypes out when it is asked for them (a getter) keeps itself up to date.
    if (cardDef.keywords.includes('changeling') && Object.getOwnPropertyDescriptor(cardDef, 'subtypes')?.writable) {
      cardDef.subtypes = [...new Set([...cardDef.subtypes, ...[...kinds].sort()])];
    }
  }
}
/**
 * Compiles one downloaded set into CARDS. `file` is the set code, or "standard" for the file that holds every
 * Standard-legal card, each of which says which set it is from.
 * The abilities in quotation marks that an effect gives a permanent ("gains 'When this creature dies, draw a card'"),
 * compiled as a card of their own so that a permanent may have them through Boost.gains or an `abilitiesOf` hook.
 * Returns the name it is kept under, or nothing when the compiler cannot read all of it.
 */
export function quotedDef(text: string): string | undefined {
  const name = `"${text}"`;
  if (!TOKENS[name]) {
    // A quoted ability that ends a sentence of its own comes without its full stop.
    const oracle = /[.!]$/.test(text) ? text : `${text}.`;
    const cardDef = compile({ name, layout: 'normal', type_line: 'Creature', oracle_text: oracle, colors: [], cmc: 0 });
    if (!cardDef.supported) {
      return undefined;
    }
    TOKENS[name] = cardDef;
  }
  return name;
}
/**
 * What the token data of a set (see fetchTokens in data.ts) holds for one token name. An older download holds only
 * the art, as a string; `ambiguous` says its printings differ in what they are or do.
 */
export type TokenData =
  | string
  | {
      image?: string;
      type_line?: string;
      oracle_text?: string | null;
      power?: string | null;
      toughness?: string | null;
      colors?: string[];
      ambiguous?: boolean;
    };
const TOKEN_DATA: Record<string, Exclude<TokenData, string>> = {};
// A token definition compiled from the token data, for a named token that nothing has a hand-made definition of
// (Blood): def() asks for it the first time the name is looked up and not found, so a definition a set makes always
// wins. Its rules come from the download, so none of its wording is kept in the source. Only a token that is not a
// creature and whose printings agree is compiled, because creature tokens share names (Spirit, Beast) and are made
// with tokenName; and only one whose text the compiler reads in full.
function dataToken(name: string): CardDef | undefined {
  const data = TOKEN_DATA[name];
  if (!data?.type_line || data.ambiguous || data.power != null) {
    return undefined;
  }
  if (!/^Token /.test(data.type_line) || data.type_line.includes('//')) {
    return undefined;
  }
  const cardDef = compile({
    name,
    layout: 'normal',
    type_line: data.type_line,
    oracle_text: data.oracle_text ?? '',
    colors: data.colors ?? [],
    mana_cost: '',
    cmc: 0,
    rarity: 'token',
    image: data.image,
  });
  if (!cardDef.supported || cardDef.types.includes('creature')) {
    return undefined;
  }
  TOKENS[name] = { ...cardDef, token: true };
  return TOKENS[name];
}
late.token = dataToken;
late.quoted = quotedDef;
export function addCards(file: string, data: { cards: any[]; tokens: Record<string, TokenData> }) {
  for (const [name, token] of Object.entries(data.tokens)) {
    const image = typeof token === 'string' ? token : token.image;
    if (image) {
      TOKEN_IMAGES[name] = image;
    }
    if (typeof token !== 'string') {
      TOKEN_DATA[name] = token;
    }
  }
  for (const token of Object.values(TOKENS)) {
    token.image = TOKEN_IMAGES[token.name] ?? token.image;
  }
  const typeLines = [...data.cards.flatMap(raw => [raw, ...(raw.card_faces ?? [])]), ...Object.values(TOKEN_DATA)];
  for (const each of typeLines) {
    for (const sub of each.type_line?.split(' — ')[1]?.split(' ') ?? []) {
      SUBTYPES.add(sub);
    }
  }
  for (const raw of data.cards) {
    addCard(file, raw);
  }
  changelings();
}
export function coverage(set: string) {
  const of = Object.values(CARDS).filter(cardDef => cardDef.set === set && !cardDef.basic);
  return { of: of.length, ok: of.filter(cardDef => cardDef.supported).length };
}
export const BASIC_LANDS = Object.keys(BASICS);

/**
 * Counts how many times each string appears.
 */
export function tally(keys: string[]) {
  const counts: Record<string, number> = {};
  for (const k of keys) {
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}
