// Card database: loads a Scryfall set dump and compiles oracle text into a small effect DSL.
// ponytail: this is a pattern matcher, not a rules-text parser. A card is `supported` only when
// every line of its text matched a known pattern; unsupported cards are kept out of packs.
// To grow the pool, add a pattern here and the matching op in engine.ts.
import { createHash } from 'node:crypto';
import { customize } from './custom.ts';
import { loadData } from './data.ts';
import { form, translate } from './pie.ts';

export type Cost = { generic: number; pips: string[][]; x?: boolean };
export type Filter = {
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
};
export type TargetSpec = {
  zone: 'bf' | 'any' | 'player' | 'opp' | 'stack' | 'gy';
  filter?: Filter;
  optional?: boolean;
  yours?: boolean;
  pick?: (g: any, ctrl: number, source?: string) => string[]; // hand-written list of legal targets
  desc?: string;
};
export type Effect = { op: string; t?: number | 'self' | 'attached'; n?: any; [k: string]: any };
export type Mode = {
  name?: string;
  text: string;
  targets: TargetSpec[];
  effects: Effect[];
  ok?: (g: any, self: any, ctrl: number) => boolean; // whether this mode may be chosen right now
};
export type Trigger = {
  on: string;
  modes: Mode[];
  once?: boolean;
  chapters?: number[];
  when?: (g: any, self: any, ev: any) => boolean; // replaces the usual test of whether the event concerns this permanent
};
export type Boost = { p: number; t: number; kws: string[]; subs?: string[]; add?: string[]; base?: [number, number] };
// Hand-written rules for cards the pattern matcher cannot express. `g` is the game, `s` the permanent with the rule.
export type Hooks = {
  boost?: (g: any, s: any, p: any) => Partial<Boost> | undefined | false; // a static effect on permanent p
  base?: (g: any, p: any) => [number, number]; // characteristic-defining power and toughness
  counters?: (g: any, s: any, p: any, kind: string, n: number) => number; // changes how many counters are put on p
  enters?: (g: any, s: any, p: any) => void; // another permanent p is entering
  entering?: (g: any, p: any) => void; // this permanent is entering
  trigX?: (g: any, s: any, p: any, on: string) => number; // extra times a trigger of p triggers
  less?: (g: any, pi: number, targets: (string | null)[], kicked?: boolean) => number; // generic mana this spell costs less
  permit?: (g: any, s: any, pi: number) => any[]; // cards its controller may play from other zones
  onCast?: (g: any, item: any) => void;
  tax?: (g: any, s: any, pi: number, d: CardDef) => number; // generic mana more (or, when negative, less) a spell of player pi costs
  castable?: (g: any, pi: number) => string | null; // why this card cannot be cast at all right now
  asEnters?: (g: any, ctrl: number, enter: (o?: any) => any) => void; // a choice made as this permanent enters
  check?: (g: any, pi: number, c: { x: number; kicked: boolean; targets: (string | null)[] }) => string | null; // why this cast is illegal // "when you cast this spell"
};
export type Activated = {
  cost: {
    mana?: Cost;
    loyalty?: number | 'X'; // loyalty counters added, or removed when negative; 'X' removes a chosen number
    tap?: boolean;
    sac?: boolean;
    less?: string; // costs this much less generic mana, as an amount key
    card?: 'discard' | 'exile' | 'bottom'; // for abilities of cards in hand or graveyard: where the card goes
    extra?: {
      can: (g: any, p: any, pi: number) => boolean;
      pay: (g: any, p: any, pi: number, paid: any, next: () => void) => void;
    };
  };
  only?: (g: any, p: any, pi: number) => string | null; // a further condition; returns why not
  modes: Mode[];
  sorcery?: boolean;
  once?: boolean;
  prep?: boolean; // casts the spell of a prepared creature
  text: string;
};
export type CardDef = {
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
  wardAlt?: { text: string; pay: (g: any, pi: number, counter: () => void) => void }; // ward with a non-mana cost
  modes?: Mode[];
  triggers: Trigger[];
  activated: Activated[];
  mana: { colors: string[]; sac?: boolean; only?: string }[];
  h?: Hooks;
  flags?: string[];
  kicker?: { mana?: Cost; sac?: Filter; text: string };
  addSac?: Filter; // additional cost: sacrifice a permanent
  zoneAbs?: { zone: 'hand' | 'graveyard'; ab: Activated }[];
  castFrom?: 'graveyard' | 'exile';
  gyTrigs?: Trigger[]; // abilities that trigger while this card is in a graveyard
  uncounterable?: boolean;
  anthems: { artifactOnly?: boolean; other?: boolean; p: number; t: number; kws: string[] }[];
  attach?: { p: number; t: number; kws: string[] };
  equip?: Cost;
  enchant?: Filter;
  station?: { at: number; kws: string[]; never?: boolean }; // never: stationing does not make it a creature
  saga?: number; // number of the final chapter
  entersTapped?: boolean;
  tappedUnlessLands?: number; // enters tapped unless its controller has this many other lands
  payOrTapped?: number; // as it enters, its controller may pay this much life, or it enters tapped
  cda?: string;
  yourTurnKws?: string[];
  cycling?: { cost: Cost; search?: string };
  loyalty?: number; // a planeswalker's starting loyalty
  pwGrant?: Activated[]; // loyalty abilities this permanent gives to planeswalkers its controller controls
  // The spell half of a prepare card: while the creature is prepared, its controller may cast a copy of it.
  prep?: { name: string; manaCost: string; cost: Cost; instant: boolean; text: string; modes: Mode[]; enters: boolean };
  flashback?: Cost;
  tappedUnless?: string; // enters tapped unless its controller controls a permanent of this type
  beam?: Cost;
  token?: boolean;
  supported: boolean;
  unsupported?: string;
  legal?: Record<string, string>;
};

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
const num = (s: string) => NUM[s.toLowerCase()] ?? (/^\d+$/.test(s) ? +s : NaN);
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
const BASICS: Record<string, string> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const CARD_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'permanent', 'instant', 'sorcery', 'planeswalker'];

export function parseCost(s: string): Cost {
  const c: Cost = { generic: 0, pips: [] };
  for (const [, sym] of s.matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(sym)) c.generic += +sym;
    else if (sym === 'X') c.x = true;
    else c.pips.push(sym.split('/'));
  }
  return c;
}

function parseKws(s: string): { kws: string[]; ward?: number } | null {
  const out: { kws: string[]; ward?: number } = { kws: [] };
  for (const part of s.toLowerCase().split(/, | and /)) {
    const w = part.match(/^ward \{(\d+)\}$/);
    if (w) out.ward = +w[1];
    else if (KEYWORDS.includes(part)) out.kws.push(part);
    else return null;
  }
  return out;
}

function parseFilter(s: string): Filter | null {
  const f: Filter = {};
  let m: RegExpMatchArray | null;
  s = s.trim();
  for (let again = true; again; ) {
    again = false;
    if (/ you control$/.test(s)) {
      f.ctrl = 'you';
      s = s.replace(/ you control$/, '');
      again = true;
    }
    if (/ an opponent controls$/.test(s)) {
      f.ctrl = 'opp';
      s = s.replace(/ an opponent controls$/, '');
      again = true;
    }
    if ((m = s.match(/ with power (\d+) or greater$/))) {
      f.powerGE = +m[1];
      s = s.slice(0, m.index);
      again = true;
    }
    if ((m = s.match(/ with mana value (\d+) or (less|greater)$/))) {
      if (m[2] === 'less') f.mvLE = +m[1];
      else f.mvGE = +m[1];
      s = s.slice(0, m.index);
      again = true;
    }
    if ((m = s.match(/ with toughness (\d+) or greater$/))) {
      f.toughnessGE = +m[1];
      s = s.slice(0, m.index);
      again = true;
    }
    if ((m = s.match(/ with (flying|a \+1\/\+1 counter on it)$/))) {
      if (m[1] === 'flying') f.kw = 'flying';
      else f.counter = '+1/+1';
      s = s.slice(0, m.index);
      again = true;
    }
    if ((m = s.match(/ that's (white|blue|black|red|green) or (white|blue|black|red|green)$/))) {
      f.colors = [COLORS[m[1]], COLORS[m[2]]];
      s = s.slice(0, m.index);
      again = true;
    }
    if ((m = s.match(/ that entered this turn$/))) {
      f.entered = true;
      s = s.slice(0, m.index);
      again = true;
    }
  }
  for (let again = true; again; ) {
    again = false;
    if (
      (m = s.match(
        /^(tapped|attacking or blocking|attacking|nonland|nonartifact|noncreature|nontoken|nonlegendary|legendary|other|another|(?:white|blue|black|red|green)(?: or (?:white|blue|black|red|green))?)(?:,? |$)/,
      ))
    ) {
      const w = m[1];
      if (w === 'tapped') f.tapped = true;
      else if (w === 'nontoken') f.nontoken = true;
      else if (COLORS[w.split(' ')[0]]) f.colors = w.split(' or ').map(c => COLORS[c]);
      else if (w === 'attacking') f.attacking = true;
      else if (w === 'attacking or blocking') f.attacking = f.blocking = true;
      else if (w === 'other' || w === 'another') f.other = true;
      else if (w.endsWith('legendary')) f.legendary = w === 'legendary';
      else (f.not ??= []).push(w.slice(3));
      s = s.slice(m[0].length);
      again = true;
    }
  }
  if (!s && Object.keys(f).length) return f;
  const types = s.split(/, or |, | or | and\/or /).map(t => {
    if (!/^(creature|artifact|land|permanent) token$/.test(t)) return t;
    f.token = true;
    return t.split(' ')[0];
  });
  for (const t of types) if (!CARD_TYPES.includes(t) && !/^[A-Z][A-Za-z'-]+$/.test(t)) return null;
  f.types = types;
  return f;
}

function parseTarget(s: string): TargetSpec | null {
  if (/^any target$/i.test(s)) return { zone: 'any' };
  const m = s.match(/^(up to one )?(another |other )?target (.+)$/i);
  if (!m) return null;
  if (m[3] === 'opponent') return { zone: 'opp' };
  if (m[3] === 'player') return { zone: 'player' };
  const f = parseFilter(m[3]);
  if (!f) return null;
  if (m[2]) f.other = true;
  return { zone: 'bf', filter: f, optional: !!m[1] };
}

function parseManaOut(s: string): string[][] | null {
  if (s === 'one mana of any color') return [['W', 'U', 'B', 'R', 'G']];
  if (s === 'two mana of any one color')
    return [
      ['W', 'U', 'B', 'R', 'G'],
      ['W', 'U', 'B', 'R', 'G'],
    ]; // ponytail: the two may differ
  const or = s.match(/^\{(\w)\} or \{(\w)\}$/);
  if (or) return [[or[1], or[2]]];
  if (/^(\{\w\})+$/.test(s)) return [...s.matchAll(/\{(\w)\}/g)].map(m => [m[1]]);
  return null;
}

const T = '((?:up to one )?(?:another |other )?target [^.]+?|any target)';
const PT = String.raw`([+-](?:\d+|X))\/([+-](?:\d+|X))`;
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

// Compiles one mode's worth of rules text ("Destroy target creature. Surveil 1.") or returns null.
export function script(text: string, name?: string): Mode | null {
  const mode: Mode = { name, text, targets: [], effects: [] };
  let xKey: string | undefined;
  const N = (t: string): any => (t.toUpperCase() === 'X' ? (xKey ?? 'X') : num(t));
  const P = (t: string): any => (/X/.test(t) ? (t[0] === '-' ? '-' : '') + (xKey ?? 'X') : +t);
  // "You may pay {1}. If you do, draw a card." is one effect with a cost and a follow-up.
  let tail: Effect | undefined;
  const fd = text.match(IF_DO);
  if (fd) {
    const then = script(fd[9]);
    const sac = fd[7] ? parseFilter(fd[7]) : undefined;
    if (!then || sac === null) return null;
    const cost = {
      mana: fd[4] ? parseCost(fd[4]) : undefined,
      exileGy: !!fd[5],
      life: fd[6] ? +fd[6] : undefined,
      sac,
      exileHand: /^exile a card from your hand$/i.test(fd[3]),
      discard: /^discard a card$/i.test(fd[3]),
    };
    tail = {
      op: 'ifDo',
      may: !!fd[2],
      cost,
      after: then,
      reflex: /when/i.test(fd[8]) || then.targets.length > 0,
      text: text.slice((fd[1]?.length ?? -2) + 2),
    };
    text = fd[1] ?? '';
  }
  const addT = (s: string): number | null => {
    const t = parseTarget(s);
    return t ? mode.targets.push(t) - 1 : null;
  };
  const it = (): number | 'self' => (mode.targets.length ? mode.targets.length - 1 : 'self');
  const who = (s: string): number | 'self' | 'attached' | null =>
    s === '~' ? 'self' : /^it$/i.test(s) ? it() : /^enchanted creature$/i.test(s) ? 'attached' : addT(s);
  const kwsOf = (s: string) => parseKws(s)?.kws ?? null;

  const one = (s: string): boolean => {
    let m: RegExpMatchArray | null;
    const push = (e: Effect | null) => {
      if (e) mode.effects.push(e);
      return !!e;
    };
    const withT = (ts: string, f: (t: any) => Effect | null) => {
      const t = who(ts);
      return t === null ? false : push(f(t));
    };

    if ((m = s.match(/^untap (it|~)$/i))) return withT(m[1], t => ({ op: 'untap', t }));
    if ((m = s.match(/^empower Jace (\d+|X)$/i))) return push({ op: 'empower', n: N(m[1]) });
    if ((m = s.match(new RegExp(`^exile ${T} until ~ leaves the battlefield$`, 'i'))))
      return withT(m[1], t => ({ op: 'exileUntil', t }));
    if ((m = s.match(/^create (a|two|three)( tapped)? Heartwood tokens?$/i)))
      return push({ op: 'token', n: num(m[1]), token: 'Heartwood', tapped: !!m[2] });
    if ((m = s.match(new RegExp(`^${T} has base power and toughness (\\d+)\\/(\\d+) until end of turn$`, 'i'))))
      return withT(m[1], t => ({ op: 'setBase', t, base: [+m![2], +m![3]] }));
    if ((m = s.match(/^loses (\d+) life$/i)) && mode.targets.length) return push({ op: 'life', n: -m[1], t: it() });
    if ((m = s.match(new RegExp(`^${T} becomes prepared$`, 'i')))) return withT(m[1], t => ({ op: 'prepare', t }));
    if ((m = s.match(/^handpick (permanent|any) (exile|discard)$/))) {
      mode.targets.push({ zone: 'opp' });
      return push({
        op: 'handPick',
        t: mode.targets.length - 1,
        permanent: m[1] === 'permanent',
        exile: m[2] === 'exile',
      });
    }
    if ((m = s.match(new RegExp(`^return ${T} to its owner's hand$`, 'i'))))
      return withT(m[1], t => ({ op: 'bounce', t }));
    if ((m = s.match(new RegExp(`^tap ${T} and put (a|two) stun counters? on it$`, 'i'))))
      return withT(m[1], t => ({ op: 'stun', t, n: num(m![2]) }));
    if ((m = s.match(/^put (a|two) stun counters? on it$/i))) return push({ op: 'stun', t: it(), n: num(m[1]) });
    if (
      (m = s.match(
        new RegExp(`^(?:~|it|he|she|they) deals? (\\d+|X|twice X) damage to (?:${T}|(each opponent))$`, 'i'),
      ))
    ) {
      const n = /^twice/i.test(m[1]) ? 'XX' : N(m[1]);
      return m[3] ? push({ op: 'damage', n, each: 'opp' }) : withT(m[2], t => ({ op: 'damage', n, t }));
    }
    if (
      (m = s.match(
        /^(?:~|it|he|she|they) deals? (\d+) damage to each (opponent|creature) and each (player|creature your opponents control)$/i,
      ))
    )
      return push({ op: 'damageAll', n: +m[1], opp: m[2] === 'opponent' });
    if ((m = s.match(/^all (other )?creatures get ([+-](?:\d+|X))\/([+-](?:\d+|X)) until end of turn$/i)))
      return push({ op: 'pump', all: true, other: !!m[1], p: P(m[2]), tt: P(m[3]), kws: [] });
    if ((m = s.match(/^impulse (\d+) (next|turn)$/))) return push({ op: 'impulse', n: +m[1], until: m[2] });
    if (/^(sacrifice|exile) (it|them|those tokens) at the beginning of the next end step$/i.test(s))
      return push({ op: 'madeLater', how: /^exile/i.test(s) ? 'exile' : 'sacrifice' });
    if (
      (m = s.match(/^(?:that token|those tokens|it) gains? (.+?)(?: until end of turn)?$/i)) &&
      mode.effects.at(-1)?.op === 'token' &&
      kwsOf(m[1])
    )
      return push({ op: 'madeGain', kws: kwsOf(m[1]) });
    if ((m = s.match(/^(?:that player )?discards (\w+) cards?$/i)) && mode.targets.length)
      return push({ op: 'discard', n: num(m[1]), t: it() });
    if ((m = s.match(/^target (opponent|player) discards (\w+) cards?$/i)))
      return withT(`target ${m[1]}`, t => ({ op: 'discard', n: num(m![2]), t }));
    if (
      (m = s.match(
        new RegExp(
          `^(${T}|~|it|enchanted creature) gets ${PT}(?: and gains (.+?))? until end of turn( and can't be blocked this turn)?$`,
          'i',
        ),
      ))
    ) {
      const kws = m[5] ? kwsOf(m[5]) : [];
      if (!kws) return false;
      if (m[6]) kws.push("can't be blocked");
      return withT(m[1], t => ({ op: 'pump', t, p: P(m![3]), tt: P(m![4]), kws }));
    }
    if ((m = s.match(new RegExp(`^(${T}|~|it|enchanted creature) gains (.+?) until end of turn$`, 'i')))) {
      const kws = kwsOf(m[3]);
      return kws ? withT(m[1], t => ({ op: 'pump', t, p: 0, tt: 0, kws })) : false;
    }
    if ((m = s.match(new RegExp(`^${T} can't block this turn$`, 'i'))))
      return withT(m[1], t => ({ op: 'pump', t, p: 0, tt: 0, kws: ["can't block"] }));
    if (
      (m = s.match(new RegExp(`^(artifact )?creatures you control (?:get ${PT}|gain (.+?)) until end of turn$`, 'i')))
    ) {
      const kws = m[4] ? kwsOf(m[4]) : [];
      return kws
        ? push({ op: 'pump', team: true, artifactOnly: !!m[1], p: P(m[2] ?? '+0'), tt: P(m[3] ?? '+0'), kws })
        : false;
    }
    if (
      (m = s.match(
        new RegExp(
          `^put (a|two|three|X) (\\+1\\/\\+1|-1\\/-1|charge|quest|peace|promotion|loyalty) counters? on (?:(${T}|~|it|her|him)|(each creature you control))$`,
          'i',
        ),
      ))
    )
      return m[5]
        ? push({ op: 'counters', n: N(m[1]), team: true, kind: m[2] })
        : withT(/^(her|him)$/i.test(m[3]) ? '~' : m[3], t => ({ op: 'counters', n: N(m![1]), t, kind: m![2] }));
    if (
      (m = s.match(/^put (a|two) (\+1\/\+1|loyalty) counters? on each (other )?(.+)$/i)) &&
      !/^creature you control$/i.test(m[4]) &&
      parseFilter(m[4])
    )
      return push({ op: 'counters', n: num(m[1]), kind: m[2], filter: { ...parseFilter(m[4])!, other: !!m[3] } });
    if (/^sacrifice ~$/i.test(s)) return push({ op: 'sacSelf' });
    if ((m = s.match(/^(?:you )?draws? (\w+) cards?$/i))) return push({ op: 'draw', n: N(m[1]) });
    if ((m = s.match(/^target (player|opponent) draws (\w+) cards?$/i)))
      return withT(`target ${m[1]}`, t => ({ op: 'draw', n: num(m![2]), t }));
    if ((m = s.match(/^(?:you )?discard (\w+) cards?$/i))) return push({ op: 'discard', n: num(m[1]) });
    if ((m = s.match(/^each opponent discards (\w+) cards?$/i)))
      return push({ op: 'discard', n: num(m[1]), each: 'opp' });
    if ((m = s.match(/^(?:you )?gain (\d+|X) life$/i))) return push({ op: 'life', n: N(m[1]) });
    if ((m = s.match(/^(?:you )?lose (\d+) life$/i))) return push({ op: 'life', n: -m[1] });
    if ((m = s.match(/^each (opponent|player) loses (\d+) life$/i)))
      return push({ op: 'life', n: -m[2], each: m[1] === 'player' ? 'all' : 'opp' });
    if ((m = s.match(/^target opponent loses (\d+) life$/i)))
      return withT('target opponent', t => ({ op: 'life', n: -m![1], t }));
    if (
      (m = s.match(
        /^(?:(its controller) )?creates? (a tapped|\w+) (\d+)\/(\d+) (colorless|white|blue|black|red|green)(?: and (white|blue|black|red|green))? ((?:[A-Z][\w'-]+ )+)(artifact )?creature tokens?(?: named ([A-Z][\w']+))?(?: with ([a-z ,]+))?$/i,
      ))
    ) {
      const theirs = !!m[1];
      m = m.slice(1) as RegExpMatchArray;
      const kws = m[9] ? kwsOf(m[9]) : [];
      if (!kws) return false;
      const subtypes = m[6].trim().split(' ');
      return push({
        op: 'token',
        n: /tapped/.test(m[1]) ? 1 : N(m[1]),
        tapped: /tapped/.test(m[1]),
        theirs,
        token: tokenName(
          m[8] ?? subtypes.join(' '),
          +m[2],
          +m[3],
          [m[4], m[5]].filter(c => c && c !== 'colorless').map(c => COLORS[c.toLowerCase()]),
          subtypes,
          !!m[7],
          kws,
        ),
      });
    }
    if ((m = s.match(/^create a (Treasure|Food) token$/i))) return push({ op: 'token', n: 1, token: m[1] });
    if ((m = s.match(/^investigate( twice)?$/i))) return push({ op: 'token', n: m[1] ? 2 : 1, token: 'Clue' });
    if (/^create a tapped Planet land token named New Planet with "\{T\}: Add one mana of any color\.?"$/i.test(s))
      return push({ op: 'token', n: 1, token: 'New Planet', tapped: true });
    if ((m = s.match(/^surveil (\d+)$/i))) return push({ op: 'surveil', n: +m[1] });
    if ((m = s.match(/^mill (\w+) cards?$/i))) return push({ op: 'mill', n: num(m[1]) });
    if (
      (m = s.match(
        /^counter target (noncreature |(?:white|blue|black|red|green) or (?:white|blue|black|red|green) )?spell(?: with mana value (\d+) or less)?(?: unless its controller pays \{(\d+)\})?$/i,
      ))
    ) {
      const w = m[1]?.trim();
      mode.targets.push({
        zone: 'stack',
        filter: {
          ...(m[2] && { mvLE: +m[2] }),
          ...(w === 'noncreature' ? { not: ['creature'] } : w ? { colors: w.split(' or ').map(c => COLORS[c]) } : {}),
        },
      });
      return push({ op: 'counter', t: mode.targets.length - 1, unless: m[3] ? +m[3] : undefined });
    }
    if (
      (m = s.match(
        /^(?:you may )?search your library for a basic (\w+) card( or Planet card)?, put (?:it|that card) (into your hand|onto the battlefield tapped)$/i,
      ))
    )
      return push({
        op: 'search',
        what: m[1].toLowerCase() === 'land' ? 'basic' : m[1],
        planet: !!m[2],
        to: m[3].startsWith('into') ? 'hand' : 'bf',
      });
    if (
      (m = s.match(
        /^return (up to one )?(?:another )?target ([\w, -]+?) card( with mana value \d+ or less)? from your graveyard to your hand$/i,
      )) &&
      parseFilter(m[2] + (m[3] ?? ''))
    ) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(m[2] + (m[3] ?? ''))!, optional: !!m[1] });
      return push({ op: 'raise', t: mode.targets.length - 1 });
    }
    if ((m = s.match(/^put target ([\w ]+?) card from your graveyard on top of your library$/i)) && parseFilter(m[1])) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(m[1])! });
      return push({ op: 'gyTop', t: mode.targets.length - 1 });
    }
    if ((m = s.match(/^exile (up to one )?target card from a graveyard$/i))) {
      mode.targets.push({ zone: 'gy', optional: !!m[1] });
      return push({ op: 'exileCard', t: mode.targets.length - 1 });
    }
    if ((m = s.match(/^target creature you control fights (up to one )?target creature an opponent controls$/i))) {
      mode.targets.push(
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } },
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' }, optional: !!m[1] },
      );
      return push({ op: 'fight', t: mode.targets.length - 2, t2: mode.targets.length - 1 });
    }
    if ((m = s.match(/^each (opponent|player) sacrifices an? (.+?) of their choice$/i)) && parseFilter(m[2]))
      return push({ op: 'sacrifice', each: m[1] === 'player' ? 'all' : 'opp', filter: parseFilter(m[2]) });
    if ((m = s.match(/^sacrifice an? (.+)$/i)) && parseFilter(m[1]))
      return push({ op: 'sacrifice', filter: parseFilter(m[1]) });
    if ((m = s.match(/^each player draws (\w+) cards?$/i))) return push({ op: 'draw', n: num(m[1]), each: 'all' });
    if ((m = s.match(/^(?:~|it) deals (\d+) damage to each player$/i)))
      return push({ op: 'damage', n: +m[1], each: 'all' });
    if (/^return the exiled card to the battlefield under its owner's control$/i.test(s))
      return push({ op: 'returnHeld' });
    if (/^exile a card from your hand$/i.test(s)) return push({ op: 'exileFromHand' });
    if (
      (m = s.match(
        /^return target ([\w ]+?) card( with mana value \d+ or less)? from your graveyard to the battlefield( tapped)?( with an additional \+1\/\+1 counter on it)?$/i,
      )) &&
      parseFilter(m[1] + (m[2] ?? ''))
    ) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(m[1] + (m[2] ?? ''))! });
      return push({ op: 'reanimate', t: mode.targets.length - 1, tapped: !!m[3], counter: !!m[4] });
    }
    if (
      /^choose up to two target cards in graveyards\. the owners of those cards shuffle them into their libraries$/i.test(
        s,
      )
    ) {
      mode.targets.push({ zone: 'gy', optional: true }, { zone: 'gy', optional: true });
      return push({ op: 'gyShuffle', t: 0 }) && push({ op: 'gyShuffle', t: 1 });
    }
    if (/^you gain life equal to the greatest power among creatures you control$/i.test(s))
      return push({ op: 'life', n: 'greatestPower' as any });
    if ((m = s.match(new RegExp(`^(destroy|exile|tap|untap) ${T}$`, 'i'))))
      return withT(m[2], t => ({ op: m![1].toLowerCase(), t }));
    if (/^rummage$/.test(s)) return push({ op: 'rummage' });
    if ((m = s.match(/^add (.+)$/i))) {
      const out = parseManaOut(m[1]);
      return out ? push({ op: 'mana', out }) : false;
    }
    return false;
  };

  const cleaned = text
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
    .replace(/, reveal it/g, '')
    .replace(/you may discard a card\. if you do, draw a card/i, 'rummage');
  for (let s of cleaned.split(/(?<=\.)\s+|, then /)) {
    s = s
      .trim()
      .replace('; The owners', '. The owners')
      .replace(/\.$/, '')
      .replace(/^then /i, '');
    if (!s) continue;
    const w = s.match(/^(.*?),? where X is (.+)$/i);
    if (w) {
      xKey = X_KEYS.find(([re]) => re.test(w[2]))?.[1];
      if (!xKey) return null;
      s = w[1];
    }
    if (one(s)) continue;
    const parts = s.split(' and ');
    if (parts.length !== 2 || !one(parts[0]) || !one(parts[1])) return null;
  }
  if (tail) mode.effects.push(tail);
  return mode.effects.length ? mode : null;
}

type When = (g: any, p: any, c: any) => boolean;
const kind = (g: any, x: any, ...ts: string[]) => ts.some(t => g.d(x).types.includes(t));
const TRIGGERS: [RegExp, string, When?][] = [
  [/^when ~ enters untapped,\s*/i, 'etbUntapped'],
  [/^when ~ enters?,\s*/i, 'etb'],
  [/^when ~ dies?,\s*/i, 'dies'],
  [/^whenever ~ attacks,\s*/i, 'attacks'],
  [/^whenever ~ becomes tapped,\s*/i, 'tapped'],
  [/^whenever a land you control enters,\s*/i, 'landfall'],
  [/^whenever you cast a noncreature spell,\s*/i, 'castNoncreature'],
  [/^at the beginning of your upkeep,\s*/i, 'upkeep'],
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
  [/^whenever ~ or another creature you control enters,\s*/i, 'creatureEnters'],
  [
    /^whenever another creature you control enters,\s*/i,
    'creatureEnters',
    (_g, p, c) => c.perm !== p && c.perm.ctrl === p.ctrl,
  ],
  [
    /^whenever another creature or planeswalker you control enters,\s*/i,
    'enters',
    (g, p, c) => c.perm !== p && c.perm.ctrl === p.ctrl && (g.isCreature(c.perm) || kind(g, c.perm, 'planeswalker')),
  ],
  [
    /^whenever another creature or planeswalker you control dies,\s*/i,
    'leaves',
    (g, p, c) =>
      c.to === 'graveyard' && c.perm !== p && c.perm.ctrl === p.ctrl && kind(g, c.perm, 'creature', 'planeswalker'),
  ],
  [/^whenever a creature you control dies,\s*/i, 'creatureDies', (_g, p, c) => c.perm.ctrl === p.ctrl],
  [/^whenever ~ deals combat damage to a player,\s*/i, 'combatDamage', (_g, p, c) => c.perm === p],
  [/^at the beginning of (?:the|each) end step,\s*/i, 'eachEnd', () => true],
  [/^at the beginning of each upkeep,\s*/i, 'eachUpkeep', () => true],
  [
    /^whenever you cast a creature spell,\s*/i,
    'cast',
    (_g, p, c) => c.player === p.ctrl && c.d.types.includes('creature'),
  ],
  // ponytail: "you put" is read as "a planeswalker you control receives"; an opponent adding loyalty to yours is rare.
  [
    /^whenever you put one or more loyalty counters on a planeswalker,\s*/i,
    'countersPut',
    (_g, p, c) => c.kind === 'loyalty' && c.perm.ctrl === p.ctrl,
  ],
  [/^whenever a (Plains|Island|Swamp|Mountain|Forest) you control enters,\s*/i, 'landfall'],
  [
    /^whenever (?:one or more opponents are|an opponent is) dealt noncombat damage,\s*/i,
    'noncombatDamage',
    (_g, p, c) => c.player !== p.ctrl,
  ],
  [
    /^whenever another nontoken creature you control enters,\s*/i,
    'creatureEnters',
    (_g, p, c) => c.perm !== p && c.perm.ctrl === p.ctrl && !c.perm.token,
  ],
  [/^whenever a player discards one or more cards,\s*/i, 'discard', () => true],
  [
    /^whenever you cast an artifact or creature spell,\s*/i,
    'cast',
    (_g, p, c) => c.player === p.ctrl && (c.d.types.includes('artifact') || c.d.types.includes('creature')),
  ],
];

// Token art from the set's token sheet on Scryfall, by token name.
// The sets the engine knows, oldest first. A limited match opens boosters of one of them.
export const SETS: Record<string, string> = { fra: 'Reality Fracture', trk: 'Star Trek' };
export const SET_CODE = 'trk';
// Downloaded from Scryfall on first use; see data.ts. Nothing of the cards' text or art lives in the repository.
const DATA: Record<string, { cards: any[]; tokens: Record<string, string> }> = {};
for (const s of Object.keys(SETS)) DATA[s] = await loadData(s);
const TOKEN_IMAGES: Record<string, string> = Object.assign({}, ...Object.values(DATA).map(d => d.tokens));
const blank = (name: string): CardDef => ({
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
function tokenName(
  name: string,
  p: number,
  t: number,
  colors: string[],
  subtypes: string[],
  artifact: boolean,
  kws: string[],
): string {
  const key = `${name} ${p}/${t}${kws.length ? ` ${kws.join(',')}` : ''}`;
  TOKENS[key] ??= {
    ...blank(name),
    token: true,
    types: artifact ? ['artifact', 'creature'] : ['creature'],
    subtypes,
    colors,
    power: p,
    toughness: t,
    keywords: kws,
    typeLine: `Token ${artifact ? 'Artifact ' : ''}Creature — ${subtypes.join(' ')}`,
    text: kws.join(', '),
  };
  return key;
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

function compileActivated(line: string, modes?: Mode[]): Activated | null {
  const m = line.match(
    /^((?:\{[^}]+\}|Sacrifice (?:~|another [^:,]+|an? [^:,]+)|Discard an? (?:legendary )?card|Exile ~|, )+|\[?[+−-]?(?:\d+|X)\]?): (.+)$/,
  );
  if (!m) return null;
  let body = m[2];
  const a: Activated = { cost: {}, modes: [], text: line };
  const loyal = m[1].match(/^\[?([+−-]?)(\d+|X)\]?$/);
  if (loyal) {
    a.cost.loyalty = loyal[2] === 'X' ? 'X' : (loyal[1] === '+' || !loyal[1] ? 1 : -1) * +loyal[2];
    m[1] = '';
  }
  if (/ Activate only as a sorcery and only once each turn\.$/.test(body)) a.sorcery = a.once = true;
  else if (/ Activate only as a sorcery\.$/.test(body)) a.sorcery = true;
  else if (/ Activate only once each turn\.$/.test(body)) a.once = true;
  body = body.replace(/ Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)\.$/, '');
  if (/ Activate only /.test(body)) return null;
  for (const part of m[1] ? m[1].split(', ') : []) {
    const x = part.match(/^(Discard an? (legendary )?card|Sacrifice (another|an?) (.+)|Exile ~)$/);
    if (x && part !== 'Sacrifice ~') {
      const f = x[4] ? parseFilter(x[4]) : undefined;
      if (f === null) return null;
      if (f && x[3] === 'another') f.other = true;
      const hand = (g: any, pi: number) => g.players[pi].hand.filter((c: any) => !x[2] || def(c.name).legendary);
      const perms = (g: any, p: any, pi: number) =>
        g.bf.filter((q: any) => q.ctrl === pi && g.matches({ ...f, ctrl: undefined }, q, pi, p.id));
      a.cost.extra = /^Discard/.test(part)
        ? {
            can: (g, _p, pi) => hand(g, pi).length > 0,
            pay: (g, _p, pi, _paid, next) =>
              g.pickCards(pi, `${part}.`, hand(g, pi), 1, 1, ([c]: any[]) => {
                g.move(c, 'graveyard');
                g.event(`${g.pname(pi)} discards ${c.name}.`);
                g.bump(pi, 'discarded');
                g.emit('discard', { player: pi, n: 1 });
                next();
              }),
          }
        : f
          ? {
              can: (g, p, pi) => perms(g, p, pi).length > 0,
              pay: (g, p, pi, paid, next) =>
                g.pickPerms(pi, `${part}.`, perms(g, p, pi), 1, 1, ([q]: any[]) => {
                  paid.def = g.d(q);
                  g.leave(q, 'graveyard');
                  next();
                }),
            }
          : {
              can: () => true,
              pay: (g, p, _pi, _paid, next) => {
                g.leave(p, 'exile');
                next();
              },
            };
      continue;
    }
    if (part === '{T}') a.cost.tap = true;
    else if (part === 'Sacrifice ~') a.cost.sac = true;
    else if (/^(\{[^}]+\})+$/.test(part) && !part.includes('{T}')) a.cost.mana = parseCost(part);
    else return null;
  }
  if (a.cost.mana?.x) return null;
  const mode = modes ? null : script(body);
  if (!modes && !mode) return null;
  a.modes = modes ?? [mode!];
  return a;
}

function compile(raw: any): CardDef {
  // A prepare card is a creature with a second, spell face; the card itself has the first face's characteristics.
  const faces = raw.layout === 'prepare' ? raw.card_faces : null;
  if (faces)
    raw = {
      ...raw,
      ...faces[0],
      name: raw.name,
      colors: raw.colors,
      text: `${faces[0].oracle_text}\n// ${faces[1].name} ${faces[1].mana_cost} (${faces[1].type_line}): ${faces[1].oracle_text}`,
    };
  const self = faces ? faces[0].name : raw.name;
  const [left, right = ''] = raw.type_line.split(' — ');
  const leftWords = left.toLowerCase().split(' ');
  const d: CardDef = {
    ...blank(raw.name),
    manaCost: raw.mana_cost ?? '',
    cost: parseCost(raw.mana_cost ?? ''),
    mv: raw.cmc ?? 0,
    typeLine: raw.type_line,
    types: leftWords.filter((w: string) => CARD_TYPES.includes(w)),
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
    d.power = +raw.power || 0;
    d.toughness = +raw.toughness || 0;
  }
  const fail = (why: string) => {
    d.supported = false;
    d.unsupported = d.unsupported ? `${d.unsupported} | ${why}` : why;
  };
  if (!['normal', 'saga', 'prepare'].includes(raw.layout)) fail(`layout ${raw.layout}`);
  if (raw.loyalty) d.loyalty = +raw.loyalty;
  if (faces) {
    const f = faces[1];
    const mode = script(f.oracle_text.replace(/\s*\([^)]*\)/g, '').replaceAll(f.name, '~'));
    if (!mode) fail(`prepared spell: ${f.oracle_text}`);
    d.prep = {
      name: f.name,
      manaCost: f.mana_cost,
      cost: parseCost(f.mana_cost),
      instant: f.type_line === 'Instant',
      text: f.oracle_text,
      modes: mode ? [mode] : [],
      enters: /enters prepared/.test(faces[0].oracle_text),
    };
    // The copy on the stack needs a definition of its own to resolve as.
    TOKENS[f.name] ??= {
      ...blank(f.name),
      types: [f.type_line.toLowerCase()],
      typeLine: f.type_line,
      manaCost: f.mana_cost,
      cost: d.prep.cost,
      text: f.oracle_text,
      modes: d.prep.modes,
      image: raw.image,
    };
  }
  for (const sub of d.subtypes) if (BASICS[sub]) d.mana.push({ colors: [BASICS[sub]] });

  let text = (raw.oracle_text ?? '')
    .replace(/\s*\([^)]*\)/g, '')
    .replaceAll(self, '~')
    .replaceAll(self.split(',')[0], '~');
  if (d.legendary) {
    // Legendary cards refer to themselves by short names ("Captain Burnham", "Neelix").
    const words = new Set(
      raw.name
        .replace(/,/g, '')
        .split(' ')
        .filter((w: string) => /^[A-Z]/.test(w) && w.length > 2),
    );
    text = text.replace(/\b(When|Whenever|At|If|Then) (?=[A-Z])/g, '$1\u0001 ');
    text = text.replace(/(?<![\w~] )\b(?:[A-Z][\w.'-]*)(?: (?:and|[A-Z][\w.'-]*))*/g, (run: string) =>
      run.split(' ').every(w => words.has(w) || w === 'and') &&
      run.split(' ').some(w => words.has(w)) &&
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
    /\bthis (creature|artifact|enchantment|land|Spacecraft|Equipment|Aura|Saga|token|permanent|spell|planeswalker)\b/gi,
    '~',
  );

  const lines = text
    .split('\n')
    .map((l: string) => l.trim())
    .filter(Boolean);
  let spell = '';
  // A static ability that applies while a condition holds, as a boost hook.
  const COND: [RegExp, (g: any, ctrl: number) => boolean][] = [
    [/^there are seven or more cards in your graveyard$/i, (g, c) => g.players[c].graveyard.length >= 7],
    [
      /^you control a Jace planeswalker$/i,
      (g, c) => g.bf.some((p: any) => p.ctrl === c && g.subtypes(p).includes('Jace')),
    ],
    [/^an opponent was dealt noncombat damage this turn$/i, (g, c) => !!g.players[1 - c].stats.noncombat],
    [/^you've scried or surveilled this turn$/i, (g, c) => !!g.players[c].stats.scried],
  ];
  const addBoost = (f: (g: any, s: any, p: any) => any) => {
    const prev = d.h?.boost;
    d.h = { ...d.h, boost: (g, s, p) => f(g, s, p) || prev?.(g, s, p) };
  };
  const addTax = (f: NonNullable<Hooks['tax']>) => {
    const prev = d.h?.tax;
    d.h = { ...d.h, tax: (g, s, pi, c) => f(g, s, pi, c) + (prev?.(g, s, pi, c) ?? 0) };
  };
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    let m: RegExpMatchArray | null;
    // Gather "choose one —" bullets into modes.
    let modes: Mode[] | null | undefined;
    if (/choose one —$/i.test(line)) {
      modes = [];
      while (lines[i + 1]?.startsWith('•')) {
        const b = lines[++i].slice(1).trim();
        const named = b.match(/^([^—.]+) — (.+)$/);
        const mode = script(named ? named[2] : b, named?.[1]);
        if (!mode) {
          fail(b);
          modes = null;
          break;
        }
        modes.push(mode);
      }
      if (!modes) continue;
      line = line.replace(/choose one —$/i, '').trim();
    }
    const body = (rest: string): Mode[] | null => modes ?? (script(rest) ? [script(rest)!] : null);

    // Saga chapters: "I, II — text" becomes a trigger that fires when the lore counter reaches those numbers.
    if ((m = line.match(/^((?:I|II|III|IV|V)(?:, (?:I|II|III|IV|V))*) — (.+)$/)) && d.subtypes.includes('Saga')) {
      const chapters = m[1].split(', ').map(r => ['I', 'II', 'III', 'IV', 'V'].indexOf(r) + 1);
      d.saga = Math.max(d.saga ?? 0, ...chapters);
      const ms = body(m[2]);
      if (ms) d.triggers.push({ on: 'chapter', chapters, modes: ms });
      else fail(line);
      continue;
    }
    const kw = parseKws(line);
    if (kw && !modes) {
      d.keywords.push(...kw.kws);
      if (kw.ward) d.ward = kw.ward;
      continue;
    }
    if ((m = line.match(/^(\d+)\+ \| (.+)$/)) && parseKws(m[2])) {
      d.station = { at: +m[1], kws: parseKws(m[2])!.kws };
      continue;
    }
    if (/^station$/i.test(line)) {
      d.station ??= { at: 0, kws: [] };
      continue;
    }
    if (/^~ enters tapped\.$/.test(line)) {
      d.entersTapped = true;
      continue;
    }
    if (/^~ enters prepared\.$/.test(line)) continue;
    if (
      (m =
        line.match(new RegExp(`^(?:Threshold — )?()~ (?:gets ${PT})?(?: and )?(?:has (.+?))? as long as (.+)\\.$`)) ??
        line.match(/^(As long as) (.+?), ~ ()()has (.+)\.$/))
    ) {
      const [p, t, kwText, condText] = m[1] ? [m[3], m[4], m[5], m[2]] : [m[2], m[3], m[4], m[5]];
      const cond = COND.find(([re]) => re.test(condText))?.[1];
      const kws = kwText ? parseKws(kwText)?.kws : [];
      if (cond && kws) {
        addBoost((g, s, q) => q === s && cond(g, s.ctrl) && { p: +(p || 0), t: +(t || 0), kws });
        continue;
      }
    }
    // "Thopters you control have haste", "Each other creature you control with a +1/+1 counter on it has haste".
    if (
      (m = line.match(
        new RegExp(
          `^(?:Each )?(other )?(.+?) you control( with [^.]+?)? (?:gets? ${PT})?(?: and )?(?:ha(?:ve|s) (.+))?\\.$`,
        ),
      )) &&
      !/^(artifact )?creatures$/i.test(m[2]) &&
      (m[4] || m[6])
    ) {
      const what = m[2].replace(/^(\w+?)s$/, '$1').replace(/^(\w+) tokens$/, '$1 token');
      const f = parseFilter(
        `${/^[A-Z]/.test(what) && !/^[A-Z]\w+ /.test(what) && CARD_TYPES.includes(what.toLowerCase()) ? what.toLowerCase() : what}${m[3] ?? ''}`,
      );
      const kws = m[6] ? parseKws(m[6])?.kws : [];
      const other = !!m[1];
      if (f && kws) {
        const b = { p: +(m[4] ?? 0), t: +(m[5] ?? 0), kws };
        addBoost((g, s, q) => q.ctrl === s.ctrl && (!other || q !== s) && g.matches(f, q, s.ctrl) && b);
        continue;
      }
    }
    if (
      (m = line.match(
        /^(Noncreature|Planeswalker) spells (you|your opponents) cast cost \{(\d)\} (less|more) to cast\.$/,
      ))
    ) {
      const [, what, who, n, dir] = m;
      addTax((_g, s, pi, c) =>
        (who === 'you') === (pi === s.ctrl) &&
        (what === 'Planeswalker' ? c.types.includes('planeswalker') : !c.types.includes('creature'))
          ? (dir === 'more' ? 1 : -1) * +n
          : 0,
      );
      continue;
    }
    if (
      (m = line.match(
        /^~ costs \{(\d|X)\} less to cast(?: if (.+?)|, where X is the greatest (power|toughness) among creatures you control)\.$/,
      ))
    ) {
      const [, n, cond, stat] = m;
      const test: ((g: any, pi: number) => boolean) | undefined =
        cond === 'you control a legendary creature'
          ? (g, pi) => g.bf.some((p: any) => p.ctrl === pi && g.isCreature(p) && g.d(p).legendary)
          : cond === "you've cast a noncreature spell this turn"
            ? (g, pi) => !!g.players[pi].stats.noncreature
            : undefined;
      if (stat || test) {
        d.h = {
          ...d.h,
          less: (g, pi) =>
            stat
              ? Math.max(0, ...g.bf.filter((p: any) => p.ctrl === pi && g.isCreature(p)).map((p: any) => g[stat](p)))
              : test!(g, pi)
                ? +n
                : 0,
        };
        continue;
      }
    }
    if (/^~ can't be countered\.$/.test(line)) {
      d.uncounterable = true;
      continue;
    }
    // Equipment that also gives the creature an attack trigger.
    if ((m = line.match(/^(Equipped creature .+?) and (?:has )?"Whenever ~ attacks, (.+)"$/)) && script(m[2])) {
      d.triggers.push({ on: 'equippedAttacks', modes: [script(m[2])!] });
      lines[i--] = `${m[1]}.`;
      continue;
    }
    if (/^~ enters tapped unless you control a planeswalker\.$/.test(line)) {
      d.tappedUnless = 'planeswalker';
      continue;
    }
    if ((m = line.match(/^flashback (\{.+\})$/i))) {
      d.flashback = parseCost(m[1]);
      continue;
    }
    if ((m = line.match(/^~ enters with (a|two|three|X) \+1\/\+1 counters? on it\.$/))) {
      const n = m[1];
      d.h = { ...d.h, entering: (g, p) => g.putCounters(p, '+1/+1', n === 'X' ? (p.cast?.x ?? 0) : num(n)) };
      continue;
    }
    if (/^at the beginning of your upkeep, if ~ isn't prepared, it becomes prepared\.$/i.test(line)) {
      d.triggers.push({
        on: 'upkeep',
        when: (_g, p, c) => c.player === p.ctrl && !p.prepared,
        modes: [{ text: line, targets: [], effects: [{ op: 'prepare', t: 'self' }] }],
      });
      continue;
    }
    // Loyalty abilities that a permanent gives to its controller's planeswalkers.
    if ((m = line.match(/^Planeswalkers you control have "(\[[+−-]?\d+\]: .+)"$/))) {
      const a = compileActivated(m[1].replace(/\.$/, '.').replace(/this planeswalker/gi, '~'));
      if (a) {
        (d.pwGrant ??= []).push(a);
        continue;
      }
    }
    // Abilities of the card while it is in a graveyard or a hand.
    if (
      (m = line.match(/^((?:\{[^}]+\})+), (Exile this card from your graveyard|Discard this card): (.+)$/)) ||
      (m = line.match(/^((?:\{[^}]+\})+)(): (Return this card from your graveyard to your hand\.)$/))
    ) {
      const a = compileActivated(`${m[1]}: ${m[2] ? m[3] : 'Draw a card.'}`);
      if (a) {
        if (!m[2])
          a.modes = [
            {
              text: m[3],
              targets: [],
              effects: [{ op: 'fn', fn: (g: any, ctx: any) => g.move(ctx.paid.card, 'hand') }],
            },
          ];
        a.text = line;
        a.cost.card = m[2].startsWith('Exile') ? 'exile' : m[2] ? 'discard' : undefined;
        (d.zoneAbs ??= []).push({ zone: m[2].startsWith('Discard') ? 'hand' : 'graveyard', ab: a });
        continue;
      }
    }
    if ((m = line.match(/^~ enters tapped unless you control (\w+) or more other lands\.$/))) {
      d.tappedUnlessLands = num(m[1]);
      continue;
    }
    if ((m = line.match(/^As ~ enters, you may pay (\d+) life\. If you don't, it enters tapped\.$/))) {
      d.payOrTapped = +m[1];
      continue;
    }
    if ((m = line.match(/^enchant (.+)$/i)) && parseFilter(m[1])) {
      d.enchant = parseFilter(m[1])!;
      continue;
    }
    if ((m = line.match(/^equip (\{.+\})$/i))) {
      d.equip = parseCost(m[1]);
      continue;
    }
    if (
      (m = line.match(
        new RegExp(`^(?:enchanted|equipped) (?:creature|permanent) (?:gets ${PT})?(?: and )?(?:has (.+))?\\.$`, 'i'),
      )) &&
      (m[1] || m[3])
    ) {
      const kws = m[3] ? parseKws(m[3])?.kws : [];
      if (kws) {
        d.attach = { p: +(m[1] ?? 0), t: +(m[2] ?? 0), kws };
        continue;
      }
    }
    if ((m = line.match(/^(basic landcycling|cycling|(\w+)cycling) (\{.+\})$/i))) {
      d.cycling = {
        cost: parseCost(m[3]),
        search: m[2] ? m[2][0].toUpperCase() + m[2].slice(1) : m[1].toLowerCase() === 'cycling' ? undefined : 'basic',
      };
      continue;
    }
    if ((m = line.match(/^beam me up (\{.+\})$/i))) {
      d.beam = parseCost(m[1]);
      continue;
    }
    if ((m = line.match(new RegExp(`^(other )?(artifact )?creatures you control (?:get ${PT}|have (.+))\\.$`, 'i')))) {
      const kws = m[5] ? parseKws(m[5])?.kws : [];
      if (kws) {
        d.anthems.push({ other: !!m[1], artifactOnly: !!m[2], p: +(m[3] ?? 0), t: +(m[4] ?? 0), kws });
        continue;
      }
    }
    if (/^~ can't attack alone\.$/.test(line)) {
      d.keywords.push("can't attack alone");
      continue;
    }
    if (/^~ can't block\.$/.test(line)) {
      d.keywords.push("can't block");
      continue;
    }
    if (/^~ can't be blocked by creatures with power 2 or less\.$/.test(line)) {
      d.keywords.push('daunt');
      continue;
    }
    if ((m = line.match(/^during your turn, ~ has (.+)\.$/i)) && parseKws(m[1])) {
      d.yourTurnKws = parseKws(m[1])!.kws;
      continue;
    }
    if (/^~'s power is equal to the number of artifact creatures you control\.$/.test(line)) {
      d.cda = 'artifactCreatures';
      continue;
    }

    line = line.replace(/^(Landfall|Strange new worlds|Federation|Threshold|Reckless Behavior) — /, '');
    if ((m = line.match(/^\{T\}: Add (.+)\.$/))) {
      const out = parseManaOut(m[1]);
      if (out?.length === 1) {
        d.mana.push({ colors: out[0] });
        continue;
      }
    }
    if (/^(\{[^}]+\}|Sacrifice (~|an|another)\b|[+−-]?(\d+|X):)/.test(line)) {
      const a = compileActivated(modes ? `${line} x` : line, modes ?? undefined);
      if (a) {
        d.activated.push(a);
        continue;
      }
      fail(line);
      continue;
    }
    if ((m = line.match(/^when ~ enters or dies, (.+)$/i))) {
      const ms = body(m[1]);
      if (ms) {
        d.triggers.push({ on: 'etb', modes: ms }, { on: 'dies', modes: ms });
        continue;
      }
    }
    const trig = TRIGGERS.find(([re]) => re.test(line));
    if (trig) {
      let rest = line.replace(trig[0], '');
      const once = / This ability triggers only once each turn\.$/.test(rest);
      rest = rest.replace(/ This ability triggers only once each turn\.$/, '');
      // A trigger about some other object says "it" or "that creature" for that object, which the sentence
      // compiler would read as this permanent, so those are left to hand-written code.
      const ms =
        trig[2] && /\b(it|its|they|that (creature|card|player|permanent|spell))\b/i.test(rest) ? null : body(rest);
      const basic = line.match(trig[0])?.[1]; // "whenever a Plains you control enters"
      const when: When | undefined = basic
        ? (g, p, c) => c.perm.ctrl === p.ctrl && g.subtypes(c.perm).includes(basic)
        : trig[2];
      if (ms) {
        d.triggers.push({ on: trig[1], modes: ms, once, ...(when && { when }) });
        continue;
      }
      fail(line);
      continue;
    }
    if (d.types.includes('instant') || d.types.includes('sorcery')) {
      // A spell's paragraphs are one set of instructions, carried out in order.
      const whole = spell ? `${spell} ${line}` : line;
      const ms = d.modes ? (modes || d.modes.length > 1 ? null : body(whole)) : line ? body(line) : modes;
      if (ms) {
        d.modes = ms;
        spell = whole;
        continue;
      }
    }
    fail(line || 'modal');
  }
  for (const _ of d.keywords.filter(k => k === 'prowess'))
    d.triggers.push({ on: 'castNoncreature', modes: [script('~ gets +1/+1 until end of turn.')!] });
  if ((d.types.includes('instant') || d.types.includes('sorcery')) && !d.modes) fail('no spell effect');
  if (d.subtypes.includes('Aura') && !d.enchant) fail('aura without enchant');
  return d;
}

builtinTokens();
export const CARDS: Record<string, CardDef> = {};
// A card's triggered and activated abilities and its spell modes come from oracle-of-pie's parse tree (pie.ts)
// when the translator understands every ability on the card. The regex compiler still decides whether the card is
// supported and supplies everything else, and its version of the abilities is kept in REGEX_FORM as a cross-check.
export const REGEX_FORM: Record<string, string> = {};
export const TREE_FORM: Record<string, string> = {};
export const TREE_GAPS: Record<string, string[]> = {};
for (const [set, raw] of Object.entries(DATA).flatMap(([set, d]) => d.cards.map(c => [set, c] as const))) {
  if (CARDS[raw.name]) continue; // basic lands are in every set
  const d = compile(raw);
  d.set = set;
  CARDS[d.name] = d;
  if (d.basic) continue;
  const t = translate(d, { script, parseCost });
  // The comparison below cannot see functions, so a card whose regex result carries one keeps the regex result.
  const coded = d.triggers.some(x => x.when) || d.activated.some(x => x.cost.extra || x.only);
  if (t.unknown.length || !d.supported || coded) {
    TREE_GAPS[d.name] = coded ? ['a hand-written test'] : t.unknown;
    continue;
  }
  const station = d.station && { at: d.station.at, kws: d.station.kws };
  REGEX_FORM[d.name] = form({ triggers: d.triggers, activated: d.activated, spell: d.modes ?? [], station });
  TREE_FORM[d.name] = form(t);
  d.triggers = t.triggers;
  d.activated = t.activated;
  if (d.modes) d.modes = t.spell;
}
// custom.ts refers to card wording by position in the downloaded text, so a reworded card would shift it.
// ponytail: one hash for the whole set; if this warning ever fires, re-check the slices in custom.ts and update it.
const WORDING = '6644478dfee4e05c';
const wording = createHash('sha256')
  // ponytail: only Star Trek has hand-written cards so far, so only its wording is hashed.
  .update(DATA.trk.cards.map(c => `${c.name}\n${c.oracle_text ?? ''}`).join('\n\n'))
  .digest('hex')
  .slice(0, 16);
if (wording !== WORDING)
  console.error(
    `Warning: card wording from Scryfall has changed (${wording}, expected ${WORDING}); hand-written cards may show the wrong text.`,
  );
customize(CARDS, { script, parseCost, parseFilter, tokenName, blank, TOKENS, act, compileActivated });
export const def = (name: string): CardDef => CARDS[name] ?? TOKENS[name];
export const BASIC_LANDS = Object.keys(BASICS);

// `npm run coverage` prints how much of the set the compiler understands.
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const all = Object.values(CARDS);
  for (const s of Object.keys(SETS))
    for (const r of ['common', 'uncommon', 'rare', 'mythic']) {
      const of = all.filter(c => c.rarity === r && c.set === s);
      console.log(`${s} ${r}: ${of.filter(c => c.supported).length}/${of.length} supported`);
    }
  if (process.argv.includes('-v'))
    for (const c of all.filter(c => !c.supported)) console.log(`  ${c.rarity[0]} ${c.name}: ${c.unsupported}`);
  // How many cards take their abilities from the parse tree, and whether the regex compiler agrees with it.
  const tree = Object.keys(TREE_FORM);
  const differ = tree.filter(n => TREE_FORM[n] !== REGEX_FORM[n]);
  console.log(
    `abilities from the parse tree: ${tree.length} cards, ${differ.length} where the regex compiler disagrees`,
  );
  if (process.argv.includes('-v')) {
    for (const n of differ) console.log(`  DIFFERENT ${n}\n    regex ${REGEX_FORM[n]}\n    tree  ${TREE_FORM[n]}`);
    const lacks = tally(Object.values(TREE_GAPS).flatMap(g => g.map(u => u.replace(/ ".*/, ''))));
    const top = Object.entries(lacks).sort((a, b) => b[1] - a[1]);
    console.log(
      `  ${Object.keys(TREE_GAPS).length} cards stay on regex or hand-written code; the translator lacks: ${top.map(([k, n]) => `${k} ${n}`).join(', ')}`,
    );
  }
}

// Counts how many times each string appears.
export function tally(keys: string[]) {
  const counts: Record<string, number> = {};
  for (const k of keys) counts[k] = (counts[k] ?? 0) + 1;
  return counts;
}
