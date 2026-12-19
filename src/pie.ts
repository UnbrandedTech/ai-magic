// PROTOTYPE, not used by the engine. Translates oracle-of-pie's parse tree into the same effect format that
// cards.ts compiles by regex, so the two can be compared card by card (run: node src/pie.ts, -v for detail).
// The tree's node classes are internal to oracle-of-pie and matched here by class name, so this file is
// pinned to the version in package.json.
// ponytail: covers the common effect kinds; anything it does not know is reported, never guessed.
import { Oracle } from 'oracle-of-pie';
import {
  type Activated,
  CARDS,
  type CardDef,
  type Effect,
  type Filter,
  type Mode,
  parseCost,
  script,
  type TargetSpec,
} from './cards.ts';

class Unknown extends Error {}
const no = (what: string): never => {
  throw new Unknown(what);
};
const kind = (n: any): string => n?.constructor?.name ?? typeof n;
const NUM: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7 };
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 };
// Amounts the tree leaves as words. "X" is looked up in the sentence's "where X is ..." clause.
const X_KEYS: [RegExp, string][] = [
  [/^creature types among non-Borg creatures you control$/, 'fed'],
  [/^differently named lands you control$/, 'snw'],
];
type Build = { targets: TargetSpec[]; effects: Effect[]; x?: string };
const num = (s: unknown, b?: Build): any => {
  const text = String(s).trim();
  if (/^X\b/.test(text)) return b?.x ?? no('X without a definition');
  const m = /^(\d+|an?|one|two|three|four|five|six|seven)\b/i.exec(text);
  return m ? (NUM[m[1].toLowerCase()] ?? +m[1]) : no(`amount "${s}"`);
};

function filterOf(p: any): Filter {
  const f: Filter = {};
  const groups: string[][] = p.typeGroups ?? [p.types ?? []];
  // [[artifact],[creature]] reads "artifact or creature"; [[artifact, creature]] reads "artifact creature".
  if (groups.some(g => g.length !== 1)) no(`combined types "${p.raw}"`);
  f.types = (p.subtypes?.length ? p.subtypes : groups.flat()) as string[];
  if (!f.types.length) no('noun phrase without types');
  if (p.determiner === 'another') f.other = true;
  for (const m of p.modifiers ?? []) {
    if (kind(m) === 'ControllerModifier' && m.controller === 'you control') f.ctrl = 'you';
    else if (kind(m) === 'ControllerModifier' && /^(an opponent|you don't) controls?$/.test(m.controller))
      f.ctrl = 'opp';
    else if (kind(m) !== 'ZoneModifier') no(`modifier ${kind(m)} "${m.raw}"`);
  }
  for (const x of p.exclusions ?? []) {
    if (x.word === 'token') f.nontoken = true;
    else no(`exclusion "${x.word}"`);
  }
  for (const q of p.qualifiers ?? []) {
    if (q === 'attacking' || q === 'blocking' || q === 'tapped') f[q as 'attacking'] = true;
    else no(`qualifier "${q}"`);
  }
  for (const k of ['adjectives', 'colors', 'statuses', 'withClause']) {
    const v = p[k];
    if (v && (!Array.isArray(v) || v.length)) no(`noun phrase ${k} "${p.raw}"`);
  }
  return f;
}

// Where an effect points: this permanent, a new target slot, or nothing.
function objectOf(list: any, b: Build): number | 'self' {
  const ps = list?.phrases ?? (list ? [list] : []);
  if (ps.length !== 1) return no(`object list of ${ps.length} "${list?.raw}"`);
  const p = ps[0];
  if (kind(p) === 'SelfReference') return 'self';
  if (kind(p) === 'NounPhrase' && /^(up to one )?target$/.test(p.determiner ?? '') && p.count === 1) {
    const optional = /^up to/.test(p.determiner);
    const zone = (p.modifiers ?? []).find((m: any) => kind(m) === 'ZoneModifier');
    if (zone?.zoneName === 'graveyard') {
      const named = p.subtypes?.length ? p.subtypes : p.qualifiers?.length ? p.qualifiers : p.types;
      const types = (named ?? []).filter((t: string) => t !== 'card');
      b.targets.push({
        zone: 'gy',
        ...(zone.owner === 'your' && { yours: true }),
        ...(types.length && { filter: { types } }),
        optional,
      });
    } else if (zone) no(`zone "${zone.zoneName}"`);
    else b.targets.push({ zone: 'bf', filter: filterOf(p), optional });
    return b.targets.length - 1;
  }
  if (kind(p) === 'PlayerPhrase' && p.player === 'target player') {
    b.targets.push({ zone: 'player' });
    return b.targets.length - 1;
  }
  return no(`object ${kind(p)} "${p.raw}"`);
}
const isYou = (s: any) => s == null || s === '~' || s.player === 'you';
// "you", "each opponent" or "target player" as the fields our effects use.
function playerOf(s: any, b: Build): Partial<Effect> {
  if (isYou(s)) return {};
  if (s.player === 'each opponent') return { each: 'opp' };
  if (s.player === 'each player') return { each: 'all' };
  if (s.player === 'target player' || s.player === 'target opponent') {
    b.targets.push(s.player === 'target player' ? { zone: 'player' } : { zone: 'opp' });
    return { t: b.targets.length - 1 };
  }
  return no(`player "${s.raw ?? s}"`);
}
// "+1/+1 until end of turn" and "gain menace until end of turn" share one effect in our format.
function pump(e: any, b: Build, p: number, tt: number, kws: string[]): Effect {
  if (e.duration?.text !== 'until end of turn') return no(`duration "${e.duration?.text}"`);
  const s = e.subject;
  if (kind(s) === 'NounPhrase' && s.pluralTypes && !s.determiner) {
    const types = (s.typeGroups ?? []).flat().sort().join();
    const mine = s.modifiers?.length === 1 && s.modifiers[0].controller === 'you control';
    if (!mine || !['creature', 'artifact,creature'].includes(types)) return no(`group "${s.raw}"`);
    return { op: 'pump', team: true, artifactOnly: types !== 'creature', p, tt, kws };
  }
  return { op: 'pump', t: objectOf(s, b), p, tt, kws };
}
const signed = (x: any) =>
  x ? (x.sign === '-' ? -1 : 1) * (typeof x.magnitude === 'number' ? x.magnitude : no('variable power')) : 0;

const EFFECTS: Record<string, (e: any, b: Build) => Effect> = {
  TapEffect: (e, b) => ({ op: 'tap', t: objectOf(e.objects, b) }),
  UntapEffect: (e, b) => ({ op: 'untap', t: objectOf(e.objects, b) }),
  DestroyEffect: (e, b) => ({ op: 'destroy', t: objectOf(e.objects, b) }),
  ExileEffect: (e, b) => {
    const t = objectOf(e.objects, b);
    return typeof t === 'number' && b.targets[t].zone === 'gy' ? { op: 'exileCard', t } : { op: 'exile', t };
  },
  ReturnEffect: (e, b) => {
    const p = e.objects?.phrases?.[0];
    if (kind(p) === 'BackReference' && p.reference === 'the exiled card' && e.destination === 'battlefield')
      return { op: 'returnHeld' };
    const t = objectOf(e.objects, b);
    if (typeof t === 'number' && b.targets[t].zone === 'gy' && e.destination === 'hand') return { op: 'raise', t };
    if (typeof t === 'number' && b.targets[t].zone === 'bf' && e.destination === 'hand') return { op: 'bounce', t };
    return no(`return to ${e.destination}`);
  },
  DrawEffect: (e, b) => ({ op: 'draw', n: e.amount?.value ?? no('draw amount'), ...playerOf(e.subject, b) }),
  GainLifeEffect: (e, b) => ({ op: 'life', n: num(e.amountText, b), ...playerOf(e.subject, b) }),
  LoseLifeEffect: (e, b) => ({ op: 'life', n: -num(e.amountText), ...playerOf(e.subject, b) }),
  MillEffect: (e, b) => ({ op: 'mill', n: e.amount?.value ?? num(e.amountText), ...playerOf(e.subject, b) }),
  DamageEffect: (e, b) => {
    const to = e.targets?.phrases?.[0];
    if (e.targets?.phrases?.length !== 1) return no('damage to several things');
    if (kind(to) === 'PlayerPhrase' && to.player !== 'target player')
      return { op: 'damage', n: num(e.amountText, b), ...playerOf(to, b) };
    if (/^any target$/.test(to.raw)) {
      b.targets.push({ zone: 'any' });
      return { op: 'damage', n: num(e.amountText, b), t: b.targets.length - 1 };
    }
    return { op: 'damage', n: num(e.amountText, b), t: objectOf(e.targets, b) };
  },
  PutCountersEffect: (e, b) => {
    const q = e.quantities?.[0];
    if (e.quantities?.length !== 1 || q.kinds?.length !== 1) return no('several kinds of counter');
    return { op: 'counters', kind: q.kinds[0], n: q.amount?.value ?? no('counter amount'), t: objectOf(e.objects, b) };
  },
  ModifyPTEffect: (e, b) =>
    pump(
      e,
      b,
      signed(e.modifier?.power),
      signed(e.modifier?.toughness),
      (e.keywords?.keywords ?? []).map((k: any) => k.name),
    ),
  GrantEffect: (e, b) =>
    pump(
      e,
      b,
      0,
      0,
      (e.keywords?.keywords ?? no('grant without keywords')).map((k: any) => k.name),
    ),
  // The tree keeps a token's description as words, so the leaf goes through the sentence compiler in cards.ts.
  CreateTokenEffect: e => {
    const made = script(`Create ${e.description}.`)?.effects[0] ?? no(`token "${e.description}"`);
    if (e.subject?.player === 'its controller') return { ...made, theirs: true };
    return isYou(e.subject) ? made : no(`token for ${e.subject.player}`);
  },
  KeywordActionEffect: (e, b) =>
    ['surveil', 'scry'].includes(e.action)
      ? { op: e.action, n: num(e.amountText, b) }
      : e.action === 'investigate'
        ? { op: 'token', n: 1, token: 'Clue' }
        : no(`keyword action ${e.action}`),
};

function modeOf(body: any, text: string): Mode & { sorcery?: boolean; once?: boolean } {
  const b: Build = { targets: [], effects: [] };
  const flags: { sorcery?: boolean; once?: boolean } = {};
  for (let s = body?.sentences?.[0]; s && s !== '~'; s = s.next) {
    if (kind(s) === 'RestrictionSentence') {
      if (!/^Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)$/.test(s.text))
        no(`restriction "${s.text}"`);
      if (/sorcery/.test(s.text)) flags.sorcery = true;
      if (/once each turn/.test(s.text)) flags.once = true;
      continue;
    }
    if (kind(s) !== 'EffectSentence') no(kind(s));
    const where = s.trailingCondition;
    if (where) {
      const key = where.variable === 'X' && X_KEYS.find(([re]) => re.test(where.constraint?.objectText ?? ''))?.[1];
      b.x = key || no(`condition "${where.text}"`);
    }
    for (const e of s.clauseEffects) {
      if (e.isOptional || e.isAlternative) no(`optional ${kind(e)}`);
      if (e.duration && !['ModifyPTEffect', 'GrantEffect'].includes(kind(e))) no(`${kind(e)} with a duration`);
      b.effects.push((EFFECTS[kind(e)] ?? (() => no(kind(e))))(e, b));
    }
  }
  if (!b.effects.length) no('empty body');
  return { text, targets: b.targets, effects: b.effects, ...flags };
}
const modesOf = (a: any) =>
  a.modes?.length ? a.modes.map((m: any) => modeOf(m.body, m.raw)) : [modeOf(a.body, a.raw)];

const self = (ev: any) => kind(ev.subjectPhrase) === 'SelfReference' && !ev.qualifiers?.length;
// "enters untapped" and "while creatures you control have total power 8" arrive as qualifiers on the event.
const only = (ev: any, k: string) =>
  ev.qualifiers?.length === 1 && kind(ev.qualifiers[0]) === k ? ev.qualifiers[0] : null;
const EVENTS: Record<string, (ev: any) => string | null | false> = {
  EntersEvent: ev =>
    kind(ev.subjectPhrase) === 'SelfReference' && only(ev, 'TapState')?.state === 'untapped'
      ? 'etbUntapped'
      : self(ev)
        ? 'etb'
        : ev.subject === 'a creature you control'
          ? 'creatureEnters'
          : ev.subject === 'a land you control' && 'landfall',
  DiesEvent: ev =>
    self(ev)
      ? 'dies'
      : ev.subject === 'another creature'
        ? 'otherCreatureDies'
        : ev.subject === 'a creature' && 'creatureDies',
  AttacksEvent: ev =>
    self(ev)
      ? 'attacks'
      : ev.subject === 'equipped creature'
        ? 'equippedAttacks'
        : ev.subject === 'you' && only(ev, 'TotalPowerCondition')?.threshold === 8 && 'attack8',
  BecomesTappedEvent: ev => self(ev) && 'tapped',
  CastEvent: ev => ev.subject === 'you' && ev.spell === 'a noncreature spell' && 'castNoncreature',
  FacesDilemmaEvent: ev => ev.raw === 'you face a dilemma' && 'dilemma',
  GainsLifeEvent: ev => ev.raw === 'you gain life' && 'gainLife',
  DrawsEvent: ev => ev.raw === 'you draw a card' && 'draw',
  PhaseEvent: ev =>
    ({
      'the beginning of your upkeep': 'upkeep',
      'the beginning of combat on your turn': 'combat',
      'the beginning of your end step': 'endStep',
    })[String(ev.raw).replace(/^at /i, '')] ?? null,
};

function costOf(c: any): Activated['cost'] {
  const out: Activated['cost'] = {};
  for (const item of c?.items ?? []) {
    if (kind(item) !== 'ManaCostItem') no(kind(item));
    const mana = String(item.symbols).replace(/\{T\}/g, '');
    if (/\{T\}/.test(item.symbols)) out.tap = true;
    if (mana) out.mana = parseCost(mana);
  }
  return out;
}

export type Translated = {
  triggers: any[];
  activated: any[];
  spell: any[];
  station?: { at: number; kws: string[] };
  unknown: string[];
};
const oracle = new Oracle();
export function translate(d: Pick<CardDef, 'name' | 'typeLine' | 'text'>): Translated {
  const out: Translated = { triggers: [], activated: [], spell: [], unknown: [] };
  const tree: any = (oracle.parseFace({ name: d.name, typeLine: d.typeLine, text: d.text }) as any).text;
  const isSpell = /Instant|Sorcery/.test(d.typeLine);
  const one = (a: any) => {
    const k = kind(a);
    if (k === 'KeywordAbility') return;
    if (k === 'AbilityWordAbility') return one(a.inner); // "Federation —" and the like only label the ability
    if (k === 'TriggeredAbility') {
      const on = (EVENTS[kind(a.event)] ?? (() => null))(a.event) || no(`trigger "${a.trigger}"`);
      if (a.condition) no(`condition "${a.condition}"`);
      out.triggers.push({ on, modes: modesOf(a) });
    } else if (k === 'ChapterAbility') {
      out.triggers.push({
        on: 'chapter',
        chapters: a.chapters.map((c: string) => ROMAN[c] ?? no(`chapter ${c}`)),
        modes: modesOf(a),
      });
    } else if (k === 'StationAbility') {
      if (kind(a.inner) !== 'KeywordAbility') no('station line that is not keywords');
      out.station = { at: a.threshold, kws: a.inner.keywords.keywords.map((x: any) => x.name) };
    } else if (k === 'ActivatedAbility') {
      if (a.body?.sentences?.[0]?.clauseEffects?.some((e: any) => kind(e) === 'AddManaEffect')) return; // mana abilities live in d.mana
      const [{ sorcery, once, ...mode }] = modesOf(a);
      out.activated.push({ cost: costOf(a.cost), modes: [mode], ...(sorcery && { sorcery }), ...(once && { once }) });
    } else if (k === 'SpellAbility' && isSpell) out.spell.push(...modesOf(a));
    else if (k !== 'SpellAbility') no(k); // static lines on permanents are outside this slice
  };
  for (const a of tree.abilities) {
    try {
      one(a);
    } catch (e) {
      if (!(e instanceof Unknown)) throw e;
      out.unknown.push(e.message);
    }
  }
  return out;
}

// ---------------------------------------------------------------- comparison with the regex compiler
if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('./custom.ts', import.meta.url), 'utf8');
  const custom = new Set(
    [...src.matchAll(/card\(\s*(['"])((?:\\.|(?!\1).)*)\1/g)].map(m => m[2].replace(/\\(.)/g, '$1')),
  );
  // Same data, keys sorted, without the fields that are prose or functions.
  const canon = (v: any): any =>
    Array.isArray(v)
      ? v.map(canon)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v)
              .filter(
                k =>
                  !['text', 'name'].includes(k) && typeof v[k] !== 'function' && v[k] !== undefined && v[k] !== false,
              )
              .sort()
              .map(k => [k, canon(v[k])]),
          )
        : v;
  const same = (a: any, b: any) => JSON.stringify(canon(a)) === JSON.stringify(canon(b));
  const verbose = process.argv.includes('-v');
  const cards = Object.values(CARDS).filter(c => !c.basic && !custom.has(c.name));
  const tally = { cards: cards.length, translatedInFull: 0, identical: 0, different: 0 };
  const gaps: Record<string, number> = {};
  for (const c of cards) {
    const t = translate(c);
    for (const u of t.unknown) {
      const key = u.replace(/ ".*/, '');
      gaps[key] = (gaps[key] ?? 0) + 1;
    }
    if (t.unknown.length) continue;
    tally.translatedInFull++;
    const station = c.station && { at: c.station.at, kws: c.station.kws };
    const ours = { triggers: c.triggers, activated: c.activated, spell: c.modes ?? [], station };
    const mine = { triggers: t.triggers, activated: t.activated, spell: t.spell, station: t.station };
    if (same(ours, mine)) tally.identical++;
    else {
      tally.different++;
      if (verbose)
        console.log(
          `DIFFERENT ${c.name}\n  regex ${JSON.stringify(canon(ours))}\n  tree  ${JSON.stringify(canon(mine))}`,
        );
    }
  }
  console.log(tally);
  console.log(
    'not yet handled, by count of abilities:',
    Object.entries(gaps)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => `${k} ${n}`)
      .join(', '),
  );
}
