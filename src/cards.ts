// Card database: loads a Scryfall set dump and compiles oracle text into a small effect DSL.
// ponytail: this is a pattern matcher, not a rules-text parser. A card is `supported` only when
// every line of its text matched a known pattern; unsupported cards are kept out of packs.
// To grow the pool, add a pattern here and the matching op in engine.ts.
import { createHash } from 'node:crypto';
import { customize } from './custom.ts';
import { loadData } from './data.ts';
import { form, translate } from './pie.ts';

export interface Cost {
  generic: number;
  pips: string[][];
  x?: boolean;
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
}
export interface TargetSpec {
  zone: 'bf' | 'any' | 'player' | 'opp' | 'stack' | 'gy';
  filter?: Filter;
  optional?: boolean;
  yours?: boolean;
  pick?: (game: any, ctrl: number, source?: string) => string[]; // hand-written list of legal targets
  desc?: string;
}
export interface Effect {
  op: string;
  t?: number | 'self' | 'attached';
  n?: any;
  [k: string]: any;
}
export interface Mode {
  name?: string;
  text: string;
  targets: TargetSpec[];
  effects: Effect[];
  ok?: (game: any, self: any, ctrl: number) => boolean; // whether this mode may be chosen right now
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
}
// Hand-written rules for cards the pattern matcher cannot express. `g` is the game, `s` the permanent with the rule.
export interface Hooks {
  boost?: (game: any, source: any, permanent: any) => Partial<Boost> | undefined | false; // a static effect on permanent p
  base?: (game: any, permanent: any) => [number, number]; // characteristic-defining power and toughness
  counters?: (game: any, source: any, permanent: any, kind: string, n: number) => number; // changes how many counters are put on p
  enters?: (game: any, source: any, permanent: any) => void; // another permanent p is entering
  entering?: (game: any, permanent: any) => void; // this permanent is entering
  trigX?: (game: any, source: any, permanent: any, on: string) => number; // extra times a trigger of p triggers
  less?: (game: any, playerIndex: number, targets: (string | null)[], kicked?: boolean) => number; // generic mana this spell costs less
  permit?: (game: any, source: any, playerIndex: number) => any[]; // cards its controller may play from other zones
  onCast?: (game: any, item: any) => void;
  tax?: (game: any, source: any, playerIndex: number, cardDef: CardDef) => number; // generic mana more (or, when negative, less) a spell of player pi costs
  castable?: (game: any, playerIndex: number) => string | null; // why this card cannot be cast at all right now
  asEnters?: (game: any, ctrl: number, enter: (options?: any) => any) => void; // a choice made as this permanent enters
  check?: (
    game: any,
    playerIndex: number,
    choice: { x: number; kicked: boolean; targets: (string | null)[] },
  ) => string | null; // why this cast is illegal // "when you cast this spell"
}
export interface Activated {
  cost: {
    mana?: Cost;
    loyalty?: number | 'X'; // loyalty counters added, or removed when negative; 'X' removes a chosen number
    tap?: boolean;
    sac?: boolean;
    less?: string; // costs this much less generic mana, as an amount key
    card?: 'discard' | 'exile' | 'bottom'; // for abilities of cards in hand or graveyard: where the card goes
    extra?: {
      can: (game: any, permanent: any, playerIndex: number) => boolean;
      pay: (game: any, permanent: any, playerIndex: number, paid: any, next: () => void) => void;
    };
  };
  only?: (game: any, permanent: any, playerIndex: number) => string | null; // a further condition; returns why not
  modes: Mode[];
  sorcery?: boolean;
  once?: boolean;
  prep?: boolean; // casts the spell of a prepared creature
  text: string;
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
  mana: { colors: string[]; sac?: boolean; only?: string }[];
  h?: Hooks;
  flags?: string[];
  kicker?: { mana?: Cost; sac?: Filter; text: string };
  addSac?: Filter; // additional cost: sacrifice a permanent
  zoneAbs?: { zone: 'hand' | 'graveyard'; ab: Activated }[];
  castFrom?: 'graveyard' | 'exile';
  castTrig?: Mode[]; // "When you cast this spell": the modes of that trigger of the card itself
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
const num = (text: string) => NUM[text.toLowerCase()] ?? (/^\d+$/.test(text) ? +text : NaN);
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

export function parseCost(text: string): Cost {
  const cost: Cost = { generic: 0, pips: [] };
  for (const [, sym] of text.matchAll(/\{([^}]+)\}/g)) {
    if (/^\d+$/.test(sym)) cost.generic += +sym;
    else if (sym === 'X') cost.x = true;
    else cost.pips.push(sym.split('/'));
  }
  return cost;
}

function parseKws(text: string): { kws: string[]; ward?: number } | null {
  const out: { kws: string[]; ward?: number } = { kws: [] };
  for (const part of text.toLowerCase().split(/, | and /)) {
    const words = part.match(/^ward \{(\d+)\}$/);
    if (words) out.ward = +words[1];
    else if (KEYWORDS.includes(part)) out.kws.push(part);
    else return null;
  }
  return out;
}

function parseFilter(rawText: string): Filter | null {
  const filter: Filter = {};
  let found: RegExpMatchArray | null;
  let text = rawText.trim();
  for (let again = true; again; ) {
    again = false;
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
      if (found[2] === 'less') filter.mvLE = +found[1];
      else filter.mvGE = +found[1];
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
      if (found[1] === 'flying') filter.kw = 'flying';
      else filter.counter = '+1/+1';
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
  for (let again = true; again; ) {
    again = false;
    found = text.match(
      /^(tapped|attacking or blocking|attacking|nonland|nonartifact|noncreature|nontoken|nonlegendary|legendary|other|another|(?:white|blue|black|red|green)(?: or (?:white|blue|black|red|green))?)(?:,? |$)/,
    );
    if (found) {
      const word = found[1];
      if (word === 'tapped') filter.tapped = true;
      else if (word === 'nontoken') filter.nontoken = true;
      else if (COLORS[word.split(' ')[0]]) filter.colors = word.split(' or ').map(color => COLORS[color]);
      else if (word === 'attacking') filter.attacking = true;
      else if (word === 'attacking or blocking') {
        // Blocking is set first because the chained assignment this replaced set it first, and key order shows in dumps.
        filter.blocking = true;
        filter.attacking = true;
      } else if (word === 'other' || word === 'another') filter.other = true;
      else if (word.endsWith('legendary')) filter.legendary = word === 'legendary';
      else (filter.not ??= []).push(word.slice(3));
      text = text.slice(found[0].length);
      again = true;
    }
  }
  if (!text && Object.keys(filter).length) return filter;
  const types = text.split(/, or |, | or | and\/or /).map(piece => {
    if (!/^(creature|artifact|land|permanent) token$/.test(piece)) return piece;
    filter.token = true;
    return piece.split(' ')[0];
  });
  for (const piece of types) if (!CARD_TYPES.includes(piece) && !/^[A-Z][A-Za-z'-]+$/.test(piece)) return null;
  filter.types = types;
  return filter;
}

function parseTarget(text: string): TargetSpec | null {
  if (/^any target$/i.test(text)) return { zone: 'any' };
  const found = text.match(/^(up to one )?(another |other )?target (.+)$/i);
  if (!found) return null;
  if (found[3] === 'opponent') return { zone: 'opp' };
  if (found[3] === 'player') return { zone: 'player' };
  const filter = parseFilter(found[3]);
  if (!filter) return null;
  if (found[2]) filter.other = true;
  return { zone: 'bf', filter, optional: !!found[1] };
}

function parseManaOut(text: string): string[][] | null {
  if (text === 'one mana of any color') return [['W', 'U', 'B', 'R', 'G']];
  if (text === 'two mana of any one color') {
    return [
      ['W', 'U', 'B', 'R', 'G'],
      ['W', 'U', 'B', 'R', 'G'],
    ];
  } // ponytail: the two may differ
  const found = text.match(/^\{(\w)\} or \{(\w)\}$/);
  if (found) return [[found[1], found[2]]];
  if (/^(\{\w\})+$/.test(text)) return [...text.matchAll(/\{(\w)\}/g)].map(hit => [hit[1]]);
  return null;
}

// Token art from the set's token sheet on Scryfall, by token name.
// The sets a limited match can open boosters of, by set code. The two complete sets are named here; any other
// Standard set joins them by itself once enough of it is implemented (see DRAFTABLE below).
export const SETS: Record<string, string> = { fra: 'Reality Fracture', trk: 'Star Trek' };
export const SET_CODE = 'trk';
// Every set that has cards loaded, by set code, whether or not it can be drafted yet.
export const SET_NAMES: Record<string, string> = { ...SETS };
// Downloaded from Scryfall on first use; see data.ts. Nothing of the cards' text or art lives in the repository.
// "standard" is every card legal in Standard; each of its cards says which set it is from.
const DATA: Record<string, { cards: any[]; tokens: Record<string, string> }> = {};
for (const text of [...Object.keys(SETS), 'standard']) DATA[text] = await loadData(text);
const TOKEN_IMAGES: Record<string, string> = Object.assign({}, ...Object.values(DATA).map(data => data.tokens));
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
  power: number,
  toughness: number,
  colors: string[],
  subtypes: string[],
  artifact: boolean,
  kws: string[],
): string {
  const key = `${name} ${power}/${toughness}${kws.length ? ` ${kws.join(',')}` : ''}`;
  TOKENS[key] ??= {
    ...blank(name),
    token: true,
    types: artifact ? ['artifact', 'creature'] : ['creature'],
    subtypes,
    colors,
    power,
    toughness,
    keywords: kws,
    typeLine: `Token ${artifact ? 'Artifact ' : ''}Creature — ${subtypes.join(' ')}`,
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

// Compiles one mode's worth of rules text ("Destroy target creature. Surveil 1.") or returns null.
export function script(text: string, name?: string): Mode | null {
  const mode: Mode = { name, text, targets: [], effects: [] };
  let xKey: string | undefined;
  const amountOf = (piece: string): any => (piece.toUpperCase() === 'X' ? (xKey ?? 'X') : num(piece));
  const statOf = (piece: string): any => {
    if (!/X/.test(piece)) return +piece;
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
    if (!then || sac === null) return null;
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
      reflex: /when/i.test(found[8]) || then.targets.length > 0,
      text: text.slice((found[1]?.length ?? -2) + 2),
    };
    body = found[1] ?? '';
  }
  const addT = (piece: string): number | null => {
    const spec = parseTarget(piece);
    return spec ? mode.targets.push(spec) - 1 : null;
  };
  const lastTarget = (): number | 'self' => (mode.targets.length ? mode.targets.length - 1 : 'self');
  const who = (piece: string): number | 'self' | 'attached' | null => {
    if (piece === '~') return 'self';
    if (/^it$/i.test(piece)) return lastTarget();
    if (/^enchanted creature$/i.test(piece)) return 'attached';
    return addT(piece);
  };
  const kwsOf = (piece: string) => parseKws(piece)?.kws ?? null;

  const one = (piece: string): boolean => {
    let hit: RegExpMatchArray | null;
    const push = (effect: Effect | null) => {
      if (effect) mode.effects.push(effect);
      return !!effect;
    };
    const withT = (targetText: string, apply: (target: any) => Effect | null) => {
      const target = who(targetText);
      return target === null ? false : push(apply(target));
    };

    hit = piece.match(/^untap (it|~)$/i);
    if (hit) return withT(hit[1], target => ({ op: 'untap', t: target }));
    hit = piece.match(/^untap all (.+?)s you control$/i);
    if (hit && parseFilter(hit[1])) {
      return push({ op: 'untap', filter: { ...parseFilter(hit[1])!, ctrl: 'you' } });
    }
    // Copies of spells. The copy's controller is always offered new targets, which costs nothing when the card
    // does not allow them, since they may send the same ones.
    if (/^you may choose new targets for the cop(y|ies)$/i.test(piece)) return mode.effects.at(-1)?.op === 'copySpell';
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
    if (hit) return push({ op: 'empower', n: amountOf(hit[1]) });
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
      return push({ op: 'madeGain', kws: kwsOf(hit[1]) });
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
      if (!kws) return false;
      if (hit[6]) kws.push("can't be blocked");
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
    if (/^sacrifice ~$/i.test(piece)) return push({ op: 'sacSelf' });
    hit = piece.match(/^(?:you )?draws? (\w+) cards?$/i);
    if (hit) return push({ op: 'draw', n: amountOf(hit[1]) });
    hit = piece.match(/^target (player|opponent) draws (\w+) cards?$/i);
    if (hit) {
      return withT(`target ${hit[1]}`, target => ({ op: 'draw', n: num(hit![2]), t: target }));
    }
    hit = piece.match(/^(?:you )?discard (\w+) cards?$/i);
    if (hit) return push({ op: 'discard', n: num(hit[1]) });
    hit = piece.match(/^each opponent discards (\w+) cards?$/i);
    if (hit) {
      return push({ op: 'discard', n: num(hit[1]), each: 'opp' });
    }
    hit = piece.match(/^(?:you )?gain (\d+|X) life$/i);
    if (hit) return push({ op: 'life', n: amountOf(hit[1]) });
    hit = piece.match(/^(?:you )?lose (\d+) life$/i);
    if (hit) return push({ op: 'life', n: -Number(hit[1]) });
    hit = piece.match(/^each (opponent|player) loses (\d+) life$/i);
    if (hit) {
      return push({ op: 'life', n: -Number(hit[2]), each: hit[1] === 'player' ? 'all' : 'opp' });
    }
    hit = piece.match(/^target opponent loses (\d+) life$/i);
    if (hit) {
      return withT('target opponent', target => ({ op: 'life', n: -Number(hit![1]), t: target }));
    }
    hit = piece.match(
      /^(?:(its controller) )?creates? (a tapped|\w+) (\d+)\/(\d+) (colorless|white|blue|black|red|green)(?: and (white|blue|black|red|green))? ((?:[A-Z][\w'-]+ )+)(artifact )?creature tokens?(?: named ([A-Z][\w']+))?(?: with ([a-z ,]+))?$/i,
    );
    if (hit) {
      const theirs = !!hit[1];
      hit = hit.slice(1) as RegExpMatchArray;
      const kws = hit[9] ? kwsOf(hit[9]) : [];
      if (!kws) return false;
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
          !!hit[7],
          kws,
        ),
      });
    }
    hit = piece.match(/^create a (Treasure|Food) token$/i);
    if (hit) return push({ op: 'token', n: 1, token: hit[1] });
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
    if (hit) return push({ op: 'surveil', n: +hit[1] });
    hit = piece.match(/^mill (\w+) cards?$/i);
    if (hit) return push({ op: 'mill', n: num(hit[1]) });
    hit = piece.match(
      /^counter target (noncreature |(?:white|blue|black|red|green) or (?:white|blue|black|red|green) )?spell(?: with mana value (\d+) or less)?(?: unless its controller pays \{(\d+)\})?$/i,
    );
    if (hit) {
      const word = hit[1]?.trim();
      const spellFilter: Filter = {};
      if (hit[2]) spellFilter.mvLE = +hit[2];
      if (word === 'noncreature') spellFilter.not = ['creature'];
      else if (word) spellFilter.colors = word.split(' or ').map(color => COLORS[color]);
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
        planet: !!hit[2],
        to: hit[3].startsWith('into') ? 'hand' : 'bf',
      });
    }
    hit = piece.match(
      /^return (up to one )?(?:another )?target ([\w, -]+?) card( with mana value \d+ or less)? from your graveyard to your hand$/i,
    );
    if (hit && parseFilter(hit[2] + (hit[3] ?? ''))) {
      mode.targets.push({
        zone: 'gy',
        yours: true,
        filter: parseFilter(hit[2] + (hit[3] ?? ''))!,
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
    if (/^exile a card from your hand$/i.test(piece)) return push({ op: 'exileFromHand' });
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
    if (/^rummage$/.test(piece)) return push({ op: 'rummage' });
    hit = piece.match(/^add (.+)$/i);
    if (hit) {
      const out = parseManaOut(hit[1]);
      return out ? push({ op: 'mana', out }) : false;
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
    .replace(/, reveal it/g, '')
    .replace(/you may discard a card\. if you do, draw a card/i, 'rummage');
  for (let piece of cleaned.split(/(?<=\.)\s+|, then /)) {
    piece = piece
      .trim()
      .replace('; The owners', '. The owners')
      .replace(/\.$/, '')
      .replace(/^then /i, '');
    if (!piece) continue;
    const words = piece.match(/^(.*?),? where X is (.+)$/i);
    if (words) {
      xKey = X_KEYS.find(([pattern]) => pattern.test(words[2]))?.[1];
      if (!xKey) return null;
      [, piece] = words;
    }
    if (one(piece)) continue;
    const parts = piece.split(' and ');
    if (parts.length !== 2 || !one(parts[0]) || !one(parts[1])) return null;
  }
  if (tail) mode.effects.push(tail);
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
            if (plan) game.pay(playerIndex, plan);
            game.life(playerIndex, -life);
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
          (permanent: any) => permanent.ctrl === playerIndex && game.matches(filter, permanent, playerIndex),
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
            for (const id of ids) game.leave(game.perm(id), 'graveyard');
          },
          true,
        );
      },
    };
  }
  return null;
}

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
export const def = (name: string): CardDef => CARDS[name] ?? TOKENS[name];

function compileActivated(line: string, modes?: Mode[]): Activated | null {
  const found = line.match(
    /^((?:\{[^}]+\}|Sacrifice (?:~|another [^:,]+|an? [^:,]+)|Discard an? (?:legendary )?card|Exile ~|, )+|\[?[+−-]?(?:\d+|X)\]?): (.+)$/,
  );
  if (!found) return null;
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
  } else if (/ Activate only as a sorcery\.$/.test(body)) ability.sorcery = true;
  else if (/ Activate only once each turn\.$/.test(body)) ability.once = true;
  body = body.replace(/ Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)\.$/, '');
  if (/ Activate only /.test(body)) return null;
  for (const part of found[1] ? found[1].split(', ') : []) {
    const x = part.match(/^(Discard an? (legendary )?card|Sacrifice (another|an?) (.+)|Exile ~)$/);
    if (x && part !== 'Sacrifice ~') {
      const filter = x[4] ? parseFilter(x[4]) : undefined;
      if (filter === null) return null;
      if (filter && x[3] === 'another') filter.other = true;
      const hand = (game: any, playerIndex: number) =>
        game.players[playerIndex].hand.filter((card: any) => !x[2] || def(card.name).legendary);
      const perms = (game: any, permanent: any, playerIndex: number) =>
        game.battlefield.filter(
          (other: any) =>
            other.ctrl === playerIndex &&
            game.matches({ ...filter, ctrl: undefined }, other, playerIndex, permanent.id),
        );
      if (/^Discard/.test(part)) {
        ability.cost.extra = {
          can: (game, _permanent, playerIndex) => hand(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(playerIndex, `${part}.`, hand(game, playerIndex), 1, 1, ([card]: any[]) => {
              game.move(card, 'graveyard');
              game.event(`${game.pname(playerIndex)} discards ${card.name}.`);
              game.bump(playerIndex, 'discarded');
              game.emit('discard', { player: playerIndex, n: 1 });
              next();
            }),
        };
      } else if (filter) {
        ability.cost.extra = {
          can: (game, permanent, playerIndex) => perms(game, permanent, playerIndex).length > 0,
          pay: (game, permanent, playerIndex, paid, next) =>
            game.pickPerms(playerIndex, `${part}.`, perms(game, permanent, playerIndex), 1, 1, ([other]: any[]) => {
              paid.def = game.defOf(other);
              game.leave(other, 'graveyard');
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
    if (part === '{T}') ability.cost.tap = true;
    else if (part === 'Sacrifice ~') ability.cost.sac = true;
    else if (/^(\{[^}]+\})+$/.test(part) && !part.includes('{T}')) ability.cost.mana = parseCost(part);
    else return null;
  }
  if (ability.cost.mana?.x) return null;
  const mode = modes ? null : script(body);
  if (!modes && !mode) return null;
  ability.modes = modes ?? [mode!];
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
  if (!['normal', 'saga', 'prepare'].includes(raw.layout)) fail(`layout ${raw.layout}`);
  if (raw.loyalty) cardDef.loyalty = +raw.loyalty;
  if (faces) {
    const face = faces[1];
    const mode = script(face.oracle_text.replace(/\s*\([^)]*\)/g, '').replaceAll(face.name, '~'));
    if (!mode) fail(`prepared spell: ${face.oracle_text}`);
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
  for (const sub of cardDef.subtypes) if (BASICS[sub]) cardDef.mana.push({ colors: [BASICS[sub]] });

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
    /\bthis (creature|artifact|enchantment|land|Spacecraft|Equipment|Aura|Saga|token|permanent|spell|planeswalker)\b/gi,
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
      if (!modes) continue;
      line = line.replace(/choose one —$/i, '').trim();
    }
    const body = (rest: string): Mode[] | null => modes ?? (script(rest) ? [script(rest)!] : null);

    // Saga chapters: "I, II — text" becomes a trigger that fires when the lore counter reaches those numbers.
    found = line.match(/^((?:I|II|III|IV|V)(?:, (?:I|II|III|IV|V))*) — (.+)$/);
    if (found && cardDef.subtypes.includes('Saga')) {
      const chapters = found[1].split(', ').map(rarity => ['I', 'II', 'III', 'IV', 'V'].indexOf(rarity) + 1);
      cardDef.saga = Math.max(cardDef.saga ?? 0, ...chapters);
      const built = body(found[2]);
      if (built) cardDef.triggers.push({ on: 'chapter', chapters, modes: built });
      else fail(line);
      continue;
    }
    const keyword = parseKws(line);
    if (keyword && !modes) {
      cardDef.keywords.push(...keyword.kws);
      if (keyword.ward) cardDef.ward = keyword.ward;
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
    if (/^~ enters prepared\.$/.test(line)) continue;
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
      const what = found[2].replace(/^(\w+?)s$/, '$1').replace(/^(\w+) tokens$/, '$1 token');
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
    // Equipment that also gives the creature an attack trigger.
    found = line.match(/^(Equipped creature .+?) and (?:has )?"Whenever ~ attacks, (.+)"$/);
    if (found && script(found[2])) {
      cardDef.triggers.push({ on: 'equippedAttacks', modes: [script(found[2])!] });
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
              effects: [{ op: 'fn', fn: (game: any, ctx: any) => game.move(ctx.paid.card, 'hand') }],
            },
          ];
        }
        ability.text = line;
        if (found[2].startsWith('Exile')) ability.cost.card = 'exile';
        else if (found[2]) ability.cost.card = 'discard';
        else ability.cost.card = undefined;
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
      const kws = found[3] ? parseKws(found[3])?.kws : [];
      if (kws) {
        cardDef.attach = { p: +(found[1] ?? 0), t: +(found[2] ?? 0), kws };
        continue;
      }
    }
    found = line.match(/^(basic landcycling|cycling|(\w+)cycling) (\{.+\})$/i);
    if (found) {
      // Plain cycling searches for nothing, "Islandcycling" for that land type, and basic landcycling for any basic.
      let search: string | undefined = 'basic';
      if (found[2]) search = found[2][0].toUpperCase() + found[2].slice(1);
      else if (found[1].toLowerCase() === 'cycling') search = undefined;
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
    found = line.match(/^\{T\}: Add (.+)\.$/);
    if (found) {
      const out = parseManaOut(found[1]);
      if (out?.length === 1) {
        cardDef.mana.push({ colors: out[0] });
        continue;
      }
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
      if (how) rest = rest.slice(how[0].length);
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
      if (cardDef.modes) built = modes || cardDef.modes.length > 1 ? null : body(whole);
      else if (line) built = body(line);
      else built = modes;
      if (built) {
        cardDef.modes = built;
        spell = whole;
        continue;
      }
    }
    fail(line || 'modal');
  }
  cardDef.keywords
    .filter(k => k === 'prowess')
    .forEach(() => {
      cardDef.triggers.push({ on: 'castNoncreature', modes: [script('~ gets +1/+1 until end of turn.')!] });
    });
  if ((cardDef.types.includes('instant') || cardDef.types.includes('sorcery')) && !cardDef.modes) {
    fail('no spell effect');
  }
  if (cardDef.subtypes.includes('Aura') && !cardDef.enchant) fail('aura without enchant');
  return cardDef;
}

builtinTokens();
// A card's triggered and activated abilities and its spell modes come from oracle-of-pie's parse tree (pie.ts)
// when the translator understands every ability on the card. The regex compiler still decides whether the card is
// supported and supplies everything else, and its version of the abilities is kept in REGEX_FORM as a cross-check.
export const REGEX_FORM: Record<string, string> = {};
export const TREE_FORM: Record<string, string> = {};
export const TREE_GAPS: Record<string, string[]> = {};
for (const [file, raw] of Object.entries(DATA).flatMap(([name, data]) =>
  data.cards.map(card => [name, card] as const),
)) {
  if (CARDS[raw.name]) continue; // basic lands are in every set, and the Standard file repeats the two full sets
  const cardDef = compile(raw);
  const set = file === 'standard' ? raw.set : file;
  cardDef.set = set;
  SET_NAMES[set] ??= raw.set_name;
  CARDS[cardDef.name] = cardDef;
  if (cardDef.basic) continue;
  const translated = translate(cardDef, { script, parseCost });
  // The comparison below cannot see functions, so a card whose regex result carries one keeps the regex result.
  const coded = cardDef.triggers.some(x => x.when) || cardDef.activated.some(x => x.cost.extra || x.only);
  if (translated.unknown.length || !cardDef.supported || coded) {
    TREE_GAPS[cardDef.name] = coded ? ['a hand-written test'] : translated.unknown;
    continue;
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
  if (cardDef.modes) cardDef.modes = translated.spell;
}
// custom.ts refers to card wording by position in the downloaded text, so a reworded card would shift it.
// ponytail: one hash for the whole set; if this warning ever fires, re-check the slices in custom.ts and update it.
const WORDING = '6644478dfee4e05c';
const wording = createHash('sha256')
  // ponytail: only Star Trek has hand-written cards so far, so only its wording is hashed.
  .update(DATA.trk.cards.map(card => `${card.name}\n${card.oracle_text ?? ''}`).join('\n\n'))
  .digest('hex')
  .slice(0, 16);
if (wording !== WORDING) {
  console.error(
    `Warning: card wording from Scryfall has changed (${wording}, expected ${WORDING}); hand-written cards may show the wrong text.`,
  );
}
customize(CARDS, { script, parseCost, parseFilter, tokenName, blank, TOKENS, act, compileActivated });
// A set can be drafted once nearly all of it is implemented, because a booster is made of implemented cards only
// and a set with holes in it would not play like itself.
export const DRAFTABLE = 0.9;
export function coverage(set: string) {
  const of = Object.values(CARDS).filter(cardDef => cardDef.set === set && !cardDef.basic);
  return { of: of.length, ok: of.filter(cardDef => cardDef.supported).length };
}
for (const text of Object.keys(SET_NAMES)) {
  const covered = coverage(text);
  if (covered.of >= 150 && covered.ok / covered.of >= DRAFTABLE) SETS[text] ??= SET_NAMES[text];
}
export const BASIC_LANDS = Object.keys(BASICS);

// Counts how many times each string appears.
export function tally(keys: string[]) {
  const counts: Record<string, number> = {};
  for (const k of keys) counts[k] = (counts[k] ?? 0) + 1;
  return counts;
}

// `npm run coverage` prints how much of the set the compiler understands.
if (process.argv[1] === new URL(import.meta.url).pathname) {
  const all = Object.values(CARDS);
  for (const text of Object.keys(SETS)) {
    for (const rarity of ['common', 'uncommon', 'rare', 'mythic']) {
      const of = all.filter(cardDef => cardDef.rarity === rarity && cardDef.set === text);
      console.log(`${text} ${rarity}: ${of.filter(cardDef => cardDef.supported).length}/${of.length} supported`);
    }
  }
  // The rest of Standard, one line per set that is not complete enough to draft yet.
  const rest = Object.keys(SET_NAMES).filter(text => !SETS[text] && coverage(text).of >= 20);
  for (const text of rest.sort(
    (first, second) => coverage(second).ok / coverage(second).of - coverage(first).ok / coverage(first).of,
  )) {
    const covered = coverage(text);
    console.log(
      `${text} ${SET_NAMES[text]}: ${covered.ok}/${covered.of} supported (${Math.round((100 * covered.ok) / covered.of)}%)`,
    );
  }
  const std = all.filter(cardDef => cardDef.legal?.standard === 'legal' && !cardDef.basic);
  console.log(`Standard as a whole: ${std.filter(cardDef => cardDef.supported).length}/${std.length} supported`);
  if (process.argv.includes('-v')) {
    for (const cardDef of all.filter(spellDef => !spellDef.supported)) {
      console.log(`  ${cardDef.rarity[0]} ${cardDef.name}: ${cardDef.unsupported}`);
    }
  }
  // How many cards take their abilities from the parse tree, and whether the regex compiler agrees with it.
  const tree = Object.keys(TREE_FORM);
  const differ = tree.filter(n => TREE_FORM[n] !== REGEX_FORM[n]);
  console.log(
    `abilities from the parse tree: ${tree.length} cards, ${differ.length} where the regex compiler disagrees`,
  );
  if (process.argv.includes('-v')) {
    for (const n of differ) console.log(`  DIFFERENT ${n}\n    regex ${REGEX_FORM[n]}\n    tree  ${TREE_FORM[n]}`);
    const lacks = tally(Object.values(TREE_GAPS).flatMap(group => group.map(gap => gap.replace(/ ".*/, ''))));
    const top = Object.entries(lacks).sort((left, right) => right[1] - left[1]);
    console.log(
      `  ${Object.keys(TREE_GAPS).length} cards stay on regex or hand-written code; the translator lacks: ${top.map(([k, n]) => `${k} ${n}`).join(', ')}`,
    );
  }
}
