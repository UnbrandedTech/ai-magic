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
  not?: string[];
  nontoken?: boolean;
  token?: boolean;
  colors?: string[];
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
  less?: (g: any, pi: number, targets: (string | null)[]) => number; // generic mana this spell costs less
  permit?: (g: any, s: any, pi: number) => any[]; // cards its controller may play from other zones
  onCast?: (g: any, item: any) => void;
  asEnters?: (g: any, ctrl: number, enter: (o?: any) => any) => void; // a choice made as this permanent enters
  check?: (g: any, pi: number, c: { x: number; kicked: boolean; targets: (string | null)[] }) => string | null; // why this cast is illegal // "when you cast this spell"
};
export type Activated = {
  cost: {
    mana?: Cost;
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
  image?: string;
  keywords: string[];
  ward?: number;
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
];
const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
const BASICS: Record<string, string> = { Plains: 'W', Island: 'U', Swamp: 'B', Mountain: 'R', Forest: 'G' };
const CARD_TYPES = ['creature', 'artifact', 'enchantment', 'land', 'permanent', 'instant', 'sorcery'];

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
    if ((m = s.match(/ with mana value (\d+) or less$/))) {
      f.mvLE = +m[1];
      s = s.slice(0, m.index);
      again = true;
    }
  }
  for (let again = true; again; ) {
    again = false;
    if (
      (m = s.match(
        /^(tapped|attacking or blocking|attacking|nonland|nonartifact|noncreature|nontoken|other|another|(?:white|blue|black|red|green)(?: or (?:white|blue|black|red|green))?) /,
      ))
    ) {
      const w = m[1];
      if (w === 'tapped') f.tapped = true;
      else if (w === 'nontoken') f.nontoken = true;
      else if (COLORS[w.split(' ')[0]]) f.colors = w.split(' or ').map(c => COLORS[c]);
      else if (w === 'attacking') f.attacking = true;
      else if (w === 'attacking or blocking') f.attacking = f.blocking = true;
      else if (w === 'other' || w === 'another') f.other = true;
      else (f.not ??= []).push(w.slice(3));
      s = s.slice(m[0].length);
      again = true;
    }
  }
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
          `^put (a|two|three|X) (\\+1\\/\\+1|charge|quest|peace|promotion) counters? on (?:(${T}|~|it|her|him)|(each creature you control))$`,
          'i',
        ),
      ))
    )
      return m[5]
        ? push({ op: 'counters', n: N(m[1]), team: true, kind: m[2] })
        : withT(/^(her|him)$/i.test(m[3]) ? '~' : m[3], t => ({ op: 'counters', n: N(m![1]), t, kind: m![2] }));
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
        /^(?:(its controller) )?creates? (a tapped|\w+) (\d+)\/(\d+) (colorless|white|blue|black|red|green)(?: and (white|blue|black|red|green))? ((?:[A-Z][\w'-]+ )+)(artifact )?creature tokens?(?: with ([a-z ,]+))?$/i,
      ))
    ) {
      const theirs = !!m[1];
      m = m.slice(1) as RegExpMatchArray;
      const kws = m[8] ? kwsOf(m[8]) : [];
      if (!kws) return false;
      const subtypes = m[6].trim().split(' ');
      return push({
        op: 'token',
        n: /tapped/.test(m[1]) ? 1 : N(m[1]),
        tapped: /tapped/.test(m[1]),
        theirs,
        token: tokenName(
          subtypes.join(' '),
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
        /^counter target spell(?: with mana value (\d+) or less)?(?: unless its controller pays \{(\d+)\})?$/i,
      ))
    ) {
      mode.targets.push({ zone: 'stack', filter: m[1] ? { mvLE: +m[1] } : {} });
      return push({ op: 'counter', t: mode.targets.length - 1, unless: m[2] ? +m[2] : undefined });
    }
    if (
      (m = s.match(
        /^(?:you may )?search your library for a basic (\w+) card( or Planet card)?, put it (into your hand|onto the battlefield tapped)$/i,
      ))
    )
      return push({
        op: 'search',
        what: m[1].toLowerCase() === 'land' ? 'basic' : m[1],
        planet: !!m[2],
        to: m[3].startsWith('into') ? 'hand' : 'bf',
      });
    if (
      (m = s.match(/^return (up to one )?target ([\w, -]+?) card from your graveyard to your hand$/i)) &&
      parseFilter(m[2])
    ) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(m[2])!, optional: !!m[1] });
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
    if ((m = s.match(/^return target ([\w ]+?) card from your graveyard to the battlefield$/i)) && parseFilter(m[1])) {
      mode.targets.push({ zone: 'gy', yours: true, filter: parseFilter(m[1])! });
      return push({ op: 'reanimate', t: mode.targets.length - 1 });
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

const TRIGGERS: [RegExp, string][] = [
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
];

// Token art from the set's token sheet on Scryfall, by token name.
export const SET_CODE = 'trk';
// Downloaded from Scryfall on first use; see data.ts. Nothing of the cards' text or art lives in the repository.
const DATA = await loadData(SET_CODE);
const TOKEN_IMAGES = DATA.tokens;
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
  const m = line.match(/^((?:\{[^}]+\}|Sacrifice ~|, )+): (.+)$/);
  if (!m) return null;
  let body = m[2];
  const a: Activated = { cost: {}, modes: [], text: line };
  if (/ Activate only as a sorcery and only once each turn\.$/.test(body)) a.sorcery = a.once = true;
  else if (/ Activate only as a sorcery\.$/.test(body)) a.sorcery = true;
  else if (/ Activate only once each turn\.$/.test(body)) a.once = true;
  body = body.replace(/ Activate only .*$/, '');
  for (const part of m[1].split(', ')) {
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
    text: raw.oracle_text ?? '',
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
  if (raw.layout !== 'normal' && raw.layout !== 'saga') fail(`layout ${raw.layout}`);
  for (const sub of d.subtypes) if (BASICS[sub]) d.mana.push({ colors: [BASICS[sub]] });

  let text = d.text
    .replace(/\s*\([^)]*\)/g, '')
    .replaceAll(raw.name, '~')
    .replaceAll(raw.name.split(',')[0], '~');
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
  }
  text = text.replace(
    /\bthis (creature|artifact|enchantment|land|Spacecraft|Equipment|Aura|Saga|token|permanent|spell)\b/gi,
    '~',
  );

  const lines = text
    .split('\n')
    .map((l: string) => l.trim())
    .filter(Boolean);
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
    if (/^(\{[^}]+\}|Sacrifice ~)/.test(line)) {
      const a = compileActivated(modes ? `${line} x` : line, modes ?? undefined);
      if (a) {
        d.activated.push(a);
        continue;
      }
      fail(line);
      continue;
    }
    const trig = TRIGGERS.find(([re]) => re.test(line));
    if (trig) {
      let rest = line.replace(trig[0], '');
      const once = / This ability triggers only once each turn\.$/.test(rest);
      rest = rest.replace(/ This ability triggers only once each turn\.$/, '');
      const ms = body(rest);
      if (ms) {
        d.triggers.push({ on: trig[1], modes: ms, once });
        continue;
      }
      fail(line);
      continue;
    }
    if ((d.types.includes('instant') || d.types.includes('sorcery')) && !d.modes) {
      const ms = line ? body(line) : modes;
      if (ms) {
        d.modes = ms;
        continue;
      }
    }
    fail(line || 'modal');
  }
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
for (const raw of DATA.cards) {
  const d = compile(raw);
  CARDS[d.name] = d;
  if (d.basic) continue;
  const t = translate(d, { script, parseCost });
  if (t.unknown.length || !d.supported) {
    TREE_GAPS[d.name] = t.unknown;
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
  .update(DATA.cards.map(c => `${c.name}\n${c.oracle_text ?? ''}`).join('\n\n'))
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
  for (const r of ['common', 'uncommon', 'rare', 'mythic']) {
    const of = all.filter(c => c.rarity === r);
    console.log(`${r}: ${of.filter(c => c.supported).length}/${of.length} supported`);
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
