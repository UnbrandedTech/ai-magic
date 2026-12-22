/**
 * Shared types, constants and the rule-citation table for the engine.
 *
 * @module
 */
import type { Activated, Boost, CardDef, Cost, Mode, TargetSpec } from '../cards.ts';
import type { CopyExcept } from './effects.ts';

/**
 * Keywords the engine reads itself. A permanent that can't be sacrificed is not, and a cost can't sacrifice it; one
 * that can't have counters put on it gets none, and a cost can't put them there (CR 118.3); and a creature with the
 * third assigns combat damage equal to its toughness while that is greater than its power.
 */
export const CANT_SACRIFICE = "can't be sacrificed";
export const NO_COUNTERS = "can't have counters put on it";
export const TOUGHNESS_DAMAGE = 'assigns combat damage equal to its toughness';

export const newTurnLog = (): TurnLog => ({
  combats: 0,
  attacks: [],
  combatDamage: [],
  graveyard: [],
  exiled: [],
  entered: [],
  cast: [],
  counters: [],
  turnedUp: [],
  lands: [],
  discarded: [],
  tapped: {},
  damage: [],
  steps: {},
});

/**
 * Which Comprehensive Rules number a rejection falls under. Keyed by reason code, then narrowed by the wording
 * of the message where one code covers several rules. Protocol errors have no rule except acting without priority.
 */
export const CITE: Record<string, string | [RegExp, string][]> = {
  not_your_priority: '117.1',
  land_limit: '305.2',
  not_a_land: '305.1',
  not_a_spell: '305.1',
  illegal_target: '115.1',
  missing_target: '601.2c',
  missing_mode: '601.2b',
  once_per_turn: '602.5b',
  loyalty: '606.3',
  already_tapped: '118.3',
  summoning_sick: '302.6',
  not_your_permanent: '602.2',
  beam_cost: '601.2h',
  timing: [
    [/play a land/, '305.1'],
    [/can be cast only/, '307.1'],
    [/ability can be activated only/, '602.5d'],
  ],
  insufficient_mana: [
    [/ for .+ with your untapped/, '601.2h'],
    [/./, '602.2b'],
  ],
  illegal_attack: [
    [/has defender/, '702.3b'],
    [/attack alone/, '508.1c'],
    [/./, '508.1a'],
  ],
  attack_cost: '508.1h',
  block_cost: '509.1d',
  illegal_assignment: [
    [/defending player/, '702.19b'],
    [/./, '510.1c'],
  ],
  illegal_block: [
    [/has flying/, '702.9b'],
    [/has menace/, '702.111b'],
    [/can't block\.|can't be blocked/, '509.1b'],
    [/./, '509.1a'],
  ],
  deck_too_small: [
    [/limited/, '100.2b'],
    [/./, '100.2a'],
  ],
  too_many_copies: '100.2a',
  card_not_in_pool: '100.2b',
};
export function citeRule(code: string, message: string) {
  const citation = CITE[code];
  return typeof citation === 'string' ? citation : citation?.find(([pattern]) => pattern.test(message))?.[1];
}

export class RuleError extends Error {
  code: string;
  rule?: string; // the Comprehensive Rules number the action broke, when there is one
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.rule = citeRule(code, message);
    if (this.rule) {
      this.message += ` (CR ${this.rule})`;
    }
  }
}
export const err = (code: string, msg: string) => new RuleError(code, msg);

export interface Card {
  id: string;
  name: string;
  owner: number;
  /**
   * CR 400.7: how many times the card has been put into a hand, library, graveyard or exile. Each time makes it a
   * new object, which only identity checks read (see CardRef); `id` stays the same so maps keyed by it keep working.
   */
  zc?: number;
  /**
   * Counters on the card while it is in a zone that is not the battlefield, such as stash counters in exile. They
   * go away as it moves.
   */
  counters?: Record<string, number>;
}
export type Zone = 'hand' | 'graveyard' | 'exile' | 'library';
/**
 * One object a card was: the card, its zone-change stamp then and the zone it was in. game.same(ref) says whether
 * the card is still that object, so "return that card" finds nothing once it has moved, even if it came back.
 */
export interface CardRef {
  card: Card;
  zc: number;
  zone: Zone;
}
/**
 * The terms on which a card may be played from somewhere other than its owner's hand. Every route to doing that
 * (an effect, flashback, a card that says it may be cast from a graveyard, a permanent's static ability) is
 * described by this one record.
 */
export interface Terms {
  cost?: Cost; // paid instead of the mana cost, as with flashback
  free?: boolean; // without paying its mana cost
  more?: number; // costs this much more generic mana
  any?: boolean; // mana of any type can be spent
  finality?: boolean; // the permanent enters with a finality counter
  exile?: boolean; // the spell is exiled as it leaves the stack
  landOnly?: boolean;
  spellOnly?: boolean;
  add?: Extra; // a cost that is not mana, paid as well: a discard, a sacrifice, life
  face?: string; // the card may be cast this way only as this face or half of it
  tapped?: boolean; // a land played this way enters tapped
  /**
   * Asked each time the permission would be used, such as "if you control a Kavu".
   */
  while?: (game: any, playerIndex: number) => boolean;
  /**
   * Once this is true the permission is over for good: "until your next end step", "for as long as you control it".
   */
  ends?: (game: any) => boolean;
  adds?: Partial<Boost>; // what a permanent spell cast this way also is from the moment it enters ("is a Vampire")
  onUse?: (game: any, card: Card) => void; // called as the card is cast or played this way
  /**
   * Cast while an effect resolves (see castFree): timing rules do not apply and the card is taken from wherever it
   * is; `copy` casts it as a copy, a new card from no zone.
   */
  resolving?: boolean;
  copy?: boolean;
  bottom?: boolean; // the spell is put on the bottom of its owner's library instead of into a graveyard
  flash?: boolean; // the card may be cast this way as though it had flash
  /**
   * The permission covers only a spell that is this ("a creature spell with power 2 or less"), asked of what the
   * card is cast as: the card itself, or a face-down 2/2 when it is cast face down.
   */
  spellIs?: (cardDef: any) => boolean;
  /**
   * X is 0: the spell is cast for an alternative cost that has no X in it (CR 107.3b).
   */
  noX?: boolean;
}
/**
 * A cost that is not mana, as an activated ability, a spell and a permission to cast all describe one.
 */
export type Extra = NonNullable<Activated['cost']['extra']>;
/**
 * What a target is being chosen for: the event that triggered the ability, and the spell or card doing the choosing.
 */
export interface Aim {
  ev?: any;
  by?: CardDef;
  x?: number; // the X chosen for an activated ability with {X} in its cost
}
/**
 * A permission an effect has handed out for one card. It holds while the card stays in that zone, and through the
 * turn numbered `until` when there is one.
 */
export type Grant = Terms & { by: number; zone: Zone; until?: number; ref?: CardRef };
/**
 * A permission as the casting code meets it: the card, the zone it sits in and the terms.
 */
export type Permit = Terms & { c: Card; zone: Card[]; once?: Perm }; // once: the permanent whose once-a-turn permission this uses
export interface Perm {
  id: string;
  card: Card;
  ctrl: number;
  tapped: boolean;
  sick: boolean;
  damage: number;
  dt: boolean;
  counters: Record<string, number>;
  mods: Boost[]; // until end of turn
  perma?: Boost[]; // for as long as it stays on the battlefield
  as?: string; // the card it is a copy of
  /**
   * The face of its card it is showing, when that is not the card itself: a back face, a door, a level (see cards.ts)
   */
  face?: string;
  nonLegend?: boolean;
  onLeave?: (() => void)[];
  ts?: number; // CR 613.7: its timestamp, from when it entered, last became attached or last turned to another face
  counterTs?: Record<string, number>; // when the first counter of each kind it has now was put on it
  /**
   * How it was cast, if it was: by whom and from which zone, as well as what was chosen and paid.
   * `spent` is the colours of the mana spent to cast it, one letter per mana; `alt` says an alternative cost was paid.
   */
  cast?: {
    x?: number;
    kicked?: boolean;
    colors?: number;
    by?: number;
    from?: Zone;
    spent?: string[];
    alt?: boolean;
    manaSources?: ManaSource[];
  };
  note?: any; // a choice made as it entered
  from?: Origin; // the zone its card entered the battlefield from, "stack" when it was cast; a token has none
  attached?: string;
  held?: Card[]; // cards exiled with this permanent
  heldAs?: CardRef[]; // those cards as the objects they were in exile (see Zones.hold)
  exiled?: CardRef; // the card it last exiled "until it leaves the battlefield", as the object it became in exile
  melded?: Card[]; // CR 712.4: the other cards of a melded permanent, whose own card is the first of them
  token: boolean;
  used: Record<string, number>;
  hurtBy?: string[]; // ids of the permanents that have dealt damage to it this turn
  prepared?: boolean; // CR-style status of a prepare card: while true its controller may cast a copy of its spell
  /**
   * Copy effects with a duration, latest last (see becomeCopy), and what it was before the first of them.
   */
  copies?: { as: string; perma: Boost[]; until?: (game: any) => boolean }[];
  uncopied?: { as?: string; face?: string };
  exerted?: boolean; // CR 701.39: it won't untap during its controller's next untap step
  flips?: number; // how many times it has transformed (CR 701.28f)
  crafted?: Card[]; // the cards exiled to craft it (CR 702.167), kept on the permanent its card returned as
  ctrlChanges?: number; // how many times its controller has changed since it entered
  /**
   * Control-changing effects with a duration (see controlFor): who controls it while each lasts, latest last.
   */
  control?: { ts: number; ctrl: number; until: (game: any) => boolean }[];
  baseCtrl?: { ctrl: number; ts: number }; // its controller under no effect with a duration, and since when
  dealtDamage?: boolean; // it has dealt damage since it entered the battlefield
  witherDt?: boolean; // a deathtouch source dealt it damage as -1/-1 counters, which is lethal as marked damage is
}
/**
 * One kind of token an event creates (see createTokens): `n` tokens of the definition `name`, or copies of a
 * permanent or of a card by name (`copyOf`). `except` is a copy's exceptions (CR 707.9), `kws` keywords a copy has for
 * as long as it stays, and `opts` any other option of enter(), such as the permanent an Aura token is attached to.
 */
export interface TokenSpec {
  name?: string;
  copyOf?: Perm | string;
  n: number;
  tapped?: boolean;
  counters?: Record<string, number>;
  except?: CopyExcept;
  kws?: string[];
  nonLegend?: boolean;
  opts?: Record<string, any>;
}
export interface StackItem {
  id: string;
  ctrl: number;
  name: string;
  kind: 'spell' | 'ability';
  /**
   * An ability's kind: activated (by activate and activateCard) or triggered (placeTrigger and ward). A copy keeps it.
   */
  abilityKind?: 'activated' | 'triggered';
  by?: CardDef; // the card whose ability it is, when that is not a permanent's
  uncopiable?: boolean; // "this ability can't be copied": copyItem refuses it
  card?: Card;
  face?: string; // the face or half of the card this spell was cast as, when that is not the card itself
  mode: Mode;
  targets: (string | null)[];
  source?: string;
  exileAfter?: boolean;
  bottomAfter?: boolean; // put on the bottom of its owner's library instead of into a graveyard as it leaves the stack
  text: string;
  x?: number;
  kicked?: boolean;
  colors?: number; // colours of mana spent, for sunburst
  finality?: boolean;
  hold?: boolean; // its controller asked to keep priority after putting it on the stack
  copy?: boolean; // a copy of a spell: it has no card
  uncast?: boolean; // a copy that was put on the stack without being cast (CR 707.10)
  prepared?: boolean; // cast from a prepared creature
  flashback?: boolean; // cast from a graveyard with flashback
  from?: Zone; // the zone it was cast from; a copy that was never cast has none
  noCounter?: boolean; // an effect says this spell can't be countered
  ev?: any; // the event that triggered it
  flips?: number; // how many times its source had transformed as it was put on the stack (CR 701.28f)
  paid?: any; // what was given up to pay its cost
  divide?: number[]; // how its damage or counters are divided, one share per target
  manaFrom?: string[]; // ids of the permanents whose mana paid for it
  /**
   * What made each mana spent to cast it, one entry per mana whose maker is known: the permanent tapped or
   * sacrificed for it, or the one whose ability put it in the pool, as that permanent was then.
   */
  manaSources?: ManaSource[];
  /**
   * The colours of the mana spent to cast it, one letter per mana ("C" for colourless): its length is the amount
   * spent. A copy, and a spell cast without paying its mana cost, spent none.
   */
  spent?: string[];
  alt?: boolean; // its alternative cost (`alt` of its card: evoke, impending) was paid
  except?: Partial<Boost>; // the exceptions of a copy of a permanent spell, which the token it becomes has
  adds?: Partial<Boost>; // what the permanent it becomes also is, from the permission it was cast with
  /**
   * The positions of the printed modes chosen for it, once each time a mode was chosen; only a modal spell or
   * ability has it. Its length is "the number of times you chose a mode".
   */
  chosen?: number[];
  kws?: string[]; // keywords an effect gave this spell, such as wither
}
/**
 * Last known information (CR 608.2h): a permanent as it last existed on the battlefield, which leave() records under
 * its id. `types` holds its card types and subtypes then, `kws` its keywords, and `power` and `toughness` its power
 * and toughness, read before anything that left with it had gone (see Zones.leaveAll).
 */
export interface Lki {
  lki: true;
  id: string;
  card: Card;
  def: CardDef;
  types: string[];
  colors: string[];
  kws: Set<string>;
  ctrl: number;
  creature: boolean;
  power: number;
  toughness: number;
  token: boolean;
  attached?: string; // what it was attached to, for an Aura or Equipment
  counters: Record<string, number>;
  attachments: string[]; // ids of the Auras and Equipment that were attached to it
}
/**
 * A permanent that made mana, as it was when it made it, which outlasts the permanent (a Treasure is gone once it
 * pays). `types` holds its card types and subtypes then.
 */
export interface ManaSource {
  id: string;
  name: string;
  types: string[];
  token: boolean;
}
export interface Option {
  id: string;
  label: string;
}
/**
 * What a graveyard replacement (Hooks.graveyard) is told about a card on its way to a graveyard: the zone it comes
 * from, who controlled it there (a permanent's controller, or a spell's), and the player whose spell or ability made
 * it go, when the engine knows. A replacement that wants the card once it is where it went pushes onto `after`.
 */
export interface Burial {
  from?: Origin;
  ctrl?: number;
  cause?: number;
  after?: ((card: Card) => void)[];
}
/**
 * Where a card was before it reached a graveyard or exile, or a permanent before it entered the battlefield.
 */
export type Origin = Zone | 'battlefield' | 'stack';
export interface ZoneRecord {
  player: number;
  card: Card;
  types: string[];
  from?: Origin;
  zc?: number;
  ctrl?: number;
  creature?: boolean;
  token?: boolean;
  perm?: string;
  zone?: 'graveyard' | 'exile'; // for a token, which of the two it went to
}
/**
 * What happened during the current turn, kept by the engine whatever card is watching and reset as each turn
 * begins. A record outlasts the permanent or card it describes, so a creature that attacked and then died still
 * counts as having attacked. `types` lists the card types and subtypes it had at the time.
 */
export interface TurnLog {
  combats: number; // combat phases begun this turn
  attacks: { player: number; perm: string; card: Card; types: string[]; target: number | string }[];
  /**
   * Combat damage dealt to a player: by which permanent, its card, what it was, and how much.
   */
  combatDamage: {
    player: number;
    perm: string;
    card: Card;
    ctrl: number;
    types: string[];
    legendary: boolean;
    n: number;
  }[];
  /**
   * Cards put into a graveyard or exile (`player` is the owner), with where each came from and `zc`, the object it
   * became there (see CardRef). One that left the battlefield has `ctrl`, its controller then, and its `types` and
   * `creature` are as it last existed there. A token that left the battlefield for one of them is recorded too, with
   * `token` and `perm`, though it never reaches the zone and is in no `cards` list of the events.
   */
  graveyard: ZoneRecord[];
  exiled: ZoneRecord[];
  /**
   * Permanents that entered the battlefield (`player` is the controller it entered under), with what it was then.
   * `face` is the face it entered showing, if not its front, such as face down. `batch` is the same for permanents
   * that entered at the same time (see Zones.flushBatches).
   */
  entered: {
    player: number;
    perm: string;
    card: Card;
    types: string[];
    token: boolean;
    batch: number;
    face?: string;
  }[];
  /**
   * Spells cast, by the player who cast them: the card's name, types and subtypes, whether it is legendary, its
   * mana value and the zone it was cast from.
   */
  cast: { player: number; name: string; types: string[]; legendary: boolean; mv: number; from?: string }[];
  /**
   * Counters put on permanents: on which, what kind, how many, the player who put them there and whether the
   * permanent was a creature then.
   */
  counters: { perm: string; kind: string; n: number; by: number; creature: boolean }[];
  turnedUp: { player: number; perm: string }[]; // permanents turned face up, by the player who controlled each
  lands: { player: number; card: Card; from?: Zone }[]; // lands played, and the zone each was played from
  /**
   * Cards discarded, each as the object it became where it went (see CardRef); one that went to no zone (onto the
   * battlefield instead) is not listed. `ref.card.owner` is who discarded it.
   */
  discarded: CardRef[];
  tapped: Record<string, number>; // how many times each permanent became tapped, by permanent id
  /**
   * Damage dealt: `src` is the permanent that dealt it, or the stack item id of the spell that did; `ctrl` is who
   * controlled that source, `colors` its colours then, `perm` or `player` what it was dealt to, and `combat` whether
   * it was combat damage.
   */
  damage: {
    src?: string;
    ctrl: number;
    colors: string[];
    n: number;
    combat: boolean;
    perm?: string;
    player?: number;
  }[];
  steps: Record<string, number>; // how many times each step has begun this turn, by step name
}
/**
 * A rule an effect sets up for a while, such as "creatures can't attack you this turn" or "your opponents can't cast
 * spells this turn". Each test returns why the thing is not allowed, or null. The rule ends once `until` is true.
 */
export interface Restriction {
  until: (game: any) => boolean;
  attack?: (game: any, attacker: Perm, target: number | Perm) => string | null | undefined;
  block?: (game: any, blocker: Perm, attacker: Perm) => string | null | undefined;
  cast?: (game: any, playerIndex: number, cardDef: CardDef, from?: Zone) => string | null | undefined;
  activate?: (game: any, playerIndex: number, holder: any, ability: Activated) => string | null | undefined;
  /**
   * Why the player can't play this card (cast it, or play it as a land) from that zone.
   */
  play?: (game: any, playerIndex: number, card: Card, from?: Zone) => string | null | undefined;
}
export interface Pending {
  player: number;
  kind: 'choose' | 'attackers' | 'blockers' | 'targets' | 'damage' | 'name';
  prompt: string;
  options?: Option[];
  min?: number;
  max?: number;
  data?: any;
  answer: (answer: any) => void;
}
export interface Ctx {
  ctrl: number;
  targets: (string | null)[];
  source?: string;
  name: string;
  kws: Set<string>;
  x?: number; // the value chosen for X when the spell was cast
  kicked?: boolean;
  ev?: any;
  paid?: any;
  item?: StackItem;
  made?: Perm[]; // tokens this resolution created, for "sacrifice it at the beginning of the next end step"
  lastCtrl?: number; // who controlled the permanent this resolution just destroyed
  sacrificed?: any; // the card definition of a permanent sacrificed as part of this resolution
  moved?: Card[]; // cards this resolution exiled, for "return that card to the battlefield"
  divide?: number[]; // the share of a divided effect each target gets
  tapMana?: boolean; // a mana ability with {T} in its cost is resolving, so the mana it adds was tapped for
}
export interface Player {
  name: string;
  life: number;
  library: Card[];
  hand: Card[];
  graveyard: Card[];
  exile: Card[];
  pool: string[][];
  landPlayed: number;
  yieldTurn: number;
  mulligans: number;
  drewEmpty: boolean;
  violations: number;
  stops: string[];
  side: string[]; // sideboard: names of the cards this player owns outside the game
  last?: Record<string, number>; // the same counts for the turn before
  stats: Record<string, number>; // things counted during the current turn, such as life gained
  noMax?: number; // no maximum hand size through this turn number
  poison?: number; // poison counters (CR 122.1f); ten of them lose the game
  turns?: number; // how many turns this player has begun this game, the current one included
}
export interface LogEntry {
  seq: number;
  kind: 'action' | 'event';
  turn: number;
  step: string;
  player?: number;
  action?: any;
  ok?: boolean;
  code?: string;
  rule?: string;
  error?: string;
  text?: string;
}

export const STEPS = [
  'untap',
  'upkeep',
  'draw',
  'main1',
  'beginCombat',
  'declareAttackers',
  'declareBlockers',
  'combatDamage',
  'endCombat',
  'main2',
  'end',
  'cleanup',
];
export const STOPS = ['main1', 'declareAttackers', 'declareBlockers', 'main2', 'end'];
/**
 * The steps of a combat phase, which is what an additional combat phase is made of (see addSteps).
 * The events a permanent's entering raises, in the order it raises them (see Zones.enterAll): `etbUntapped` only if it
 * enters untapped, `landfall` only for a land and `creatureEnters` only for a creature.
 */
export const ENTER_EVENTS = ['etb', 'etbUntapped', 'landfall', 'creatureEnters', 'enters'];

export const COMBAT_STEPS = ['beginCombat', 'declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'];
// The steps that end a phase, after which steps added "after this phase" begin.
const PHASE_ENDS = ['draw', 'main1', 'endCombat', 'main2'];
export const endsPhase = (step: string) => PHASE_ENDS.includes(step);
/**
 * Rejections for acting at the wrong moment or sending a malformed call, as opposed to trying an illegal play.
 */
export const PROTOCOL_CODES = [
  'not_your_priority',
  'not_your_decision',
  'decision_pending',
  'wrong_time',
  'wrong_phase',
  'bad_action',
  'game_over',
  'already_picked',
];
export const ACTION_FOR: Record<string, string> = {
  choose: 'choose',
  attackers: 'declare_attackers',
  blockers: 'declare_blockers',
  targets: 'choose_targets',
  damage: 'assign_damage',
  name: 'name_card',
};

// The seeded generator is 32-bit integer arithmetic, which only the bitwise operators can express.
/* eslint-disable no-bitwise */
export function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
/* eslint-enable no-bitwise */
export const costText = (cost: Cost) =>
  (cost.generic ? `{${cost.generic}}` : '') + cost.pips.map(pip => `{${pip.join('/')}}`).join('') || '{0}';

export function describeTarget(spec: TargetSpec): string {
  if (spec.desc) {
    return spec.desc;
  }
  if (spec.zone === 'any') {
    return 'any target (a creature, a planeswalker or a player, as P0 or P1)';
  }
  if (spec.zone === 'player') {
    return 'a player (P0 or P1)';
  }
  if (spec.zone === 'opp') {
    return 'an opponent';
  }
  if (spec.zone === 'stack') {
    return `a spell on the stack${spec.filter?.mvLE !== undefined ? ` with mana value ${spec.filter.mvLE} or less` : ''}`;
  }
  if (spec.zone === 'gy') {
    return `${spec.filter?.other ? 'another' : 'a'} ${spec.filter?.types?.join(' or ') ?? ''} card in ${spec.yours ? 'your' : 'a'} graveyard`.replace(
      '  ',
      ' ',
    );
  }
  const filter = spec.filter ?? {};
  return [
    filter.other && 'another',
    filter.tapped && 'tapped',
    filter.attacking && (filter.blocking ? 'attacking or blocking' : 'attacking'),
    ...(filter.not ?? []).map(n => `non${n}`),
    filter.or
      ? filter.or
          .map(branch =>
            [
              branch.types?.join(' or '),
              branch.kw && `with ${branch.kw}`,
              branch.powerGE !== undefined && `with power ${branch.powerGE} or greater`,
              branch.mvLE !== undefined && `with mana value ${branch.mvLE} or less`,
            ]
              .filter(Boolean)
              .join(' '),
          )
          .join(' or ')
      : filter.types?.join(' or '),
    filter.ctrl === 'you' && 'you control',
    filter.ctrl === 'opp' && 'an opponent controls',
    filter.powerGE !== undefined && `with power ${filter.powerGE} or greater`,
    filter.mvLE !== undefined && `with mana value ${filter.mvLE} or less`,
  ]
    .filter(Boolean)
    .join(' ');
}
