// Shared types, constants and the rule-citation table for the engine.
import type { Boost, Cost, Mode, TargetSpec } from '../cards.ts';

// Which Comprehensive Rules number a rejection falls under. Keyed by reason code, then narrowed by the wording
// of the message where one code covers several rules. Protocol errors have no rule except acting without priority.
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
  const c = CITE[code];
  return typeof c === 'string' ? c : c?.find(([re]) => re.test(message))?.[1];
}

export class RuleError extends Error {
  code: string;
  rule?: string; // the Comprehensive Rules number the action broke, when there is one
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.rule = citeRule(code, message);
    if (this.rule) this.message += ` (CR ${this.rule})`;
  }
}
export const err = (code: string, msg: string) => new RuleError(code, msg);

export type Card = { id: string; name: string; owner: number };
export type Perm = {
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
  nonLegend?: boolean;
  onLeave?: (() => void)[];
  blank?: number | true; // has lost all abilities: for that turn number, or until something clears it
  cast?: { x?: number; kicked?: boolean; colors?: number }; // how it was cast, if it was
  note?: any; // a choice made as it entered
  attached?: string;
  held?: Card[]; // cards exiled with this permanent
  token: boolean;
  used: Record<string, number>;
  prepared?: boolean; // CR-style status of a prepare card: while true its controller may cast a copy of its spell
};
export type StackItem = {
  id: string;
  ctrl: number;
  name: string;
  kind: 'spell' | 'ability';
  card?: Card;
  mode: Mode;
  targets: (string | null)[];
  source?: string;
  exileAfter?: boolean;
  text: string;
  x?: number;
  kicked?: boolean;
  colors?: number; // colours of mana spent, for sunburst
  finality?: boolean;
  hold?: boolean; // its controller asked to keep priority after putting it on the stack
  copy?: boolean; // a copy of a spell: it has no card
  prepared?: boolean; // cast from a prepared creature
  flashback?: boolean; // cast from a graveyard with flashback
  noCounter?: boolean; // an effect says this spell can't be countered
  ev?: any; // the event that triggered it
  paid?: any; // what was given up to pay its cost
};
export type Option = { id: string; label: string };
export type Pending = {
  player: number;
  kind: 'choose' | 'attackers' | 'blockers' | 'targets' | 'damage';
  prompt: string;
  options?: Option[];
  min?: number;
  max?: number;
  data?: any;
  answer: (a: any) => void;
};
export type Ctx = {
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
};
export type Player = {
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
  last?: Record<string, number>; // the same counts for the turn before
  stats: Record<string, number>; // things counted during the current turn, such as life gained
  noMax?: number; // no maximum hand size through this turn number
};
export type LogEntry = {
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
};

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
// Rejections for acting at the wrong moment or sending a malformed call, as opposed to trying an illegal play.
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
};

export function mulberry32(a: number) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export const costText = (c: Cost) =>
  (c.generic ? `{${c.generic}}` : '') + c.pips.map(p => `{${p.join('/')}}`).join('') || '{0}';

export function describeTarget(s: TargetSpec): string {
  if (s.desc) return s.desc;
  if (s.zone === 'any') return 'any target (a creature, a planeswalker or a player, as P0 or P1)';
  if (s.zone === 'player') return 'a player (P0 or P1)';
  if (s.zone === 'opp') return 'an opponent';
  if (s.zone === 'stack')
    return `a spell on the stack${s.filter?.mvLE !== undefined ? ` with mana value ${s.filter.mvLE} or less` : ''}`;
  if (s.zone === 'gy')
    return `a ${s.filter?.types?.join(' or ') ?? ''} card in ${s.yours ? 'your' : 'a'} graveyard`.replace('  ', ' ');
  const f = s.filter ?? {};
  return [
    f.other && 'another',
    f.tapped && 'tapped',
    f.attacking && (f.blocking ? 'attacking or blocking' : 'attacking'),
    ...(f.not ?? []).map(n => `non${n}`),
    f.types?.join(' or '),
    f.ctrl === 'you' && 'you control',
    f.ctrl === 'opp' && 'an opponent controls',
    f.powerGE !== undefined && `with power ${f.powerGE} or greater`,
    f.mvLE !== undefined && `with mana value ${f.mvLE} or less`,
  ]
    .filter(Boolean)
    .join(' ');
}
