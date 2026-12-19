// PROTOTYPE, not used by the engine. Translates oracle-of-pie's parse tree into the same effect format that
// cards.ts compiles by regex, so the two can be compared card by card (run: node src/pie.ts, -v for detail).
// The tree's node classes are internal to oracle-of-pie and matched here by class name, so this file is
// pinned to the version in package.json.
// ponytail: covers the wording of the cards the regex compiler handles alone; anything else is reported, never guessed.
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
const WUBRG = ['W', 'U', 'B', 'R', 'G'];
// "where X is ..." clauses the engine can evaluate, by the name it knows them under.
const X_KEYS: [RegExp, string][] = [
  [/creature types among non-Borg creatures you control$/, 'fed'],
  [/differently named lands you control$/, 'snw'],
  [/where X is ~'s power$/, 'selfPower'],
  [/one plus the amount of life you gained this turn$/, 'lifeGained+1'],
];
type Ref = number | 'self' | 'attached';
type Build = { targets: TargetSpec[]; effects: Effect[]; x?: string; last?: Ref };
const num = (s: unknown, b?: Build): any => {
  const text = String(s).trim();
  if (/^X\b/.test(text)) return b?.x ?? no('X without a definition');
  const m = /^(\d+|an?|one|two|three|four|five|six|seven)\b/i.exec(text);
  return m ? (NUM[m[1].toLowerCase()] ?? +m[1]) : no(`amount "${s}"`);
};
const sentencesOf = (body: any) => {
  const out: any[] = [];
  for (let s = body?.sentences?.[0]; s && s !== '~'; s = s.next) out.push(s);
  return out;
};

function filterOf(p: any): Filter {
  const f: Filter = {};
  const groups: string[][] = p.typeGroups ?? [p.types ?? []];
  // [[artifact],[creature]] reads "artifact or creature"; [[artifact, creature]] reads "artifact creature".
  if (groups.some(g => g.length !== 1)) no(`combined types "${p.raw}"`);
  f.types = (p.subtypes?.length ? p.subtypes : groups.flat()) as string[];
  if (!f.types.length) no('noun phrase without types');
  if (/^another\b/.test(p.determiner ?? '')) f.other = true;
  for (const m of p.modifiers ?? []) {
    const k = kind(m);
    const n = Number.parseInt(m.comparison ?? '', 10);
    if (k === 'ControllerModifier' && m.controller === 'you control') f.ctrl = 'you';
    else if (k === 'ControllerModifier' && /^(an opponent|you don't|your opponents) controls?$/.test(m.controller))
      f.ctrl = 'opp';
    else if (k === 'WithModifier' && m.property === 'power' && /^\d+ or greater$/.test(m.comparison)) f.powerGE = n;
    else if (k === 'WithModifier' && m.property === 'mana value' && /^\d+ or less$/.test(m.comparison)) f.mvLE = n;
    else if (k !== 'ZoneModifier' && !(k === 'StateModifier' && m.state === 'of their choice'))
      no(`modifier ${k} "${m.raw}"`);
  }
  for (const x of p.exclusions ?? []) {
    if (x.word === 'token') f.nontoken = true;
    else f.not = [...(f.not ?? []), x.word];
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
const gyZone = (p: any) =>
  (p.modifiers ?? []).find((m: any) => kind(m) === 'ZoneModifier' && m.zoneName === 'graveyard');

// Where an effect points: this permanent, what it is attached to, or a target slot (new, or the one "it" refers to).
function objectOf(list: any, b: Build): Ref {
  const ps = list?.phrases ?? (list ? [list] : []);
  if (ps.length !== 1) return no(`object list of ${ps.length} "${list?.raw}"`);
  const p = ps[0];
  const slot = (t: TargetSpec): Ref => {
    b.targets.push(t);
    b.last = b.targets.length - 1;
    return b.last;
  };
  if (kind(p) === 'SelfReference') b.last = 'self';
  else if (kind(p) === 'AttachedReference') b.last = 'attached';
  else if (kind(p) === 'BackReference' && p.reference === 'it') return b.last ?? no('"it" with nothing before it');
  else if (kind(p) === 'AnyTarget') return slot({ zone: 'any' });
  else if (kind(p) === 'PlayerPhrase' && /^target (player|opponent)$/.test(p.player))
    return slot({ zone: p.player === 'target player' ? 'player' : 'opp' });
  else if (kind(p) === 'NounPhrase' && /^(another |up to one )?target$/.test(p.determiner ?? '') && p.count === 1) {
    const optional = /^up to/.test(p.determiner);
    const zone = (p.modifiers ?? []).find((m: any) => kind(m) === 'ZoneModifier');
    if (p.types?.join() === 'spell' && !zone) return slot({ zone: 'stack', filter: {} });
    if (!zone) return slot({ zone: 'bf', filter: filterOf(p), optional });
    if (zone.zoneName !== 'graveyard') return no(`zone "${zone.zoneName}"`);
    // "artifact, instant, or sorcery card" arrives split between types and qualifiers.
    const named = p.subtypes?.length ? p.subtypes : [...(p.types ?? []), ...(p.qualifiers ?? [])];
    const types = named.filter((t: string) => t !== 'card');
    return slot({
      zone: 'gy',
      ...(zone.owner === 'your' && { yours: true }),
      ...(types.length && { filter: { types } }),
      optional,
    });
  } else return no(`object ${kind(p)} "${p.raw}"`);
  return b.last;
}
const isYou = (s: any) => s == null || s === '~' || s.player === 'you';
// "you", "each opponent" or "target player" as the fields our effects use.
function playerOf(s: any, b: Build): Partial<Effect> {
  if (isYou(s)) return {};
  if (s.player === 'each opponent') return { each: 'opp' };
  if (s.player === 'each player') return { each: 'all' };
  if (/^target (player|opponent)$/.test(s.player)) return { t: objectOf(s, b) };
  return no(`player "${s.raw ?? s}"`);
}
// "+1/+1 until end of turn", "gains menace until end of turn" and "can't block this turn" share one effect in our format.
function pump(e: any, b: Build, p: any, tt: any, kws: string[]): Effect {
  if (e.duration?.text !== 'until end of turn' && kind(e) !== 'CantEffect') return no(`duration "${e.duration?.text}"`);
  const s = e.subject;
  if (kind(s) === 'NounPhrase' && s.pluralTypes && !/target/.test(s.determiner ?? '')) {
    const types = (s.typeGroups ?? [s.types]).flat().sort().join();
    if (s.determiner === 'all other' && types === 'creature' && !s.modifiers?.length)
      return { op: 'pump', all: true, other: true, p, tt, kws };
    const mine = !s.determiner && s.modifiers?.length === 1 && s.modifiers[0].controller === 'you control';
    if (!mine || !['creature', 'artifact,creature'].includes(types)) return no(`group "${s.raw}"`);
    return { op: 'pump', team: true, artifactOnly: types !== 'creature', p, tt, kws };
  }
  return { op: 'pump', t: objectOf(s, b), p, tt, kws };
}
const signed = (x: any, b: Build) => {
  if (!x) return 0;
  if (typeof x.magnitude === 'number') return (x.sign === '-' ? -1 : 1) * x.magnitude;
  return (x.sign === '-' ? '-' : '') + num(x.magnitude, b);
};
const CANT: Record<string, string> = { block: "can't block", 'be blocked': "can't be blocked" };
const names = (e: any) => (e.keywords?.keywords ?? []).map((k: any) => k.name);

const EFFECTS: Record<string, (e: any, b: Build) => Effect> = {
  TapEffect: (e, b) => ({ op: 'tap', t: objectOf(e.objects, b) }),
  UntapEffect: (e, b) => ({ op: 'untap', t: objectOf(e.objects, b) }),
  DestroyEffect: (e, b) => ({ op: 'destroy', t: objectOf(e.objects, b) }),
  FightEffect: (e, b) => ({ op: 'fight', t: objectOf(e.subject, b), t2: objectOf(e.objects, b) }),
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
  PutEffect: (e, b) => {
    const t = objectOf(e.objects, b);
    const fromGy = typeof t === 'number' && b.targets[t].zone === 'gy';
    return fromGy && e.destination === 'on top of your library' ? { op: 'gyTop', t } : no(`put "${e.raw}"`);
  },
  CounterEffect: (e, b) => {
    const unless =
      e.unless == null
        ? undefined
        : +(/^its controller pays \{(\d+)\}$/.exec(e.unless)?.[1] ?? no(`unless "${e.unless}"`));
    return { op: 'counter', t: objectOf(e.objects, b), ...(unless != null && { unless }) };
  },
  DrawEffect: (e, b) => ({ op: 'draw', n: e.amount?.value ?? no('draw amount'), ...playerOf(e.subject, b) }),
  DiscardEffect: (e, b) => ({ op: 'discard', n: e.amount?.value ?? no('discard amount'), ...playerOf(e.subject, b) }),
  GainLifeEffect: (e, b) => ({ op: 'life', n: num(e.amountText, b), ...playerOf(e.subject, b) }),
  LoseLifeEffect: (e, b) => ({ op: 'life', n: -num(e.amountText), ...playerOf(e.subject, b) }),
  MillEffect: (e, b) => ({ op: 'mill', n: e.amount?.value ?? num(e.amountText), ...playerOf(e.subject, b) }),
  SacrificeEffect: (e, b) => {
    const each = playerOf(e.subject, b).each ?? no('sacrifice that is not "each player" or "each opponent"');
    if (e.objects?.phrases?.length !== 1) return no('sacrifice of several things');
    return { op: 'sacrifice', each, filter: filterOf(e.objects.phrases[0]) };
  },
  SearchLibraryEffect: e => {
    const p = e.wanted?.phrases?.[0];
    if (e.wanted?.phrases?.length !== 1 || !p.qualifiers?.includes('basic') || !e.shuffles)
      return no(`search "${e.raw}"`);
    const subtypes: string[] = p.subtypes ?? [];
    const to = /hand$/.test(e.destination)
      ? 'hand'
      : e.destination === 'onto the battlefield tapped'
        ? 'bf'
        : no(`search to "${e.destination}"`);
    return {
      op: 'search',
      what: subtypes.find(t => t !== 'Planet') ?? 'basic',
      planet: subtypes.includes('Planet'),
      to,
    };
  },
  DamageEffect: (e, b) => {
    const n = num(e.amountText, b);
    const to = e.targets?.phrases ?? [];
    if (e.targets?.raw === 'each creature and each player') return { op: 'damageAll', n, opp: false };
    if (e.targets?.raw === 'each opponent and each creature your opponents control')
      return { op: 'damageAll', n, opp: true };
    if (to.length !== 1) return no('damage to several things');
    if (kind(to[0]) === 'PlayerPhrase' && !/^target/.test(to[0].player))
      return { op: 'damage', n, ...playerOf(to[0], b) };
    return { op: 'damage', n, t: objectOf(e.targets, b) };
  },
  PutCountersEffect: (e, b) => {
    const q = e.quantities?.[0];
    if (e.quantities?.length !== 1 || q.kinds?.length !== 1) return no('several kinds of counter');
    const n = typeof q.amount?.value === 'number' ? q.amount.value : num(q.amount?.raw, b);
    const p = e.objects?.phrases?.[0];
    if (kind(p) === 'NounPhrase' && p.determiner === 'each') {
      const f = filterOf(p);
      return f.ctrl === 'you' && f.types?.join() === 'creature'
        ? { op: 'counters', n, team: true, kind: q.kinds[0] }
        : no(`counters on "${p.raw}"`);
    }
    const t = objectOf(e.objects, b);
    return q.kinds[0] === 'stun' ? { op: 'stun', t, n } : { op: 'counters', kind: q.kinds[0], n, t };
  },
  ModifyPTEffect: (e, b) => pump(e, b, signed(e.modifier?.power, b), signed(e.modifier?.toughness, b), names(e)),
  GrantEffect: (e, b) => pump(e, b, 0, 0, e.keywords ? names(e) : no('grant without keywords')),
  CantEffect: (e, b) => {
    const kw = (e.qualifier === 'this turn' && CANT[e.restriction]) || no(`can't "${e.raw}"`);
    return pump(e, b, 0, 0, [kw]);
  },
  AddManaEffect: e =>
    e.mana === 'two mana of any one color' ? { op: 'mana', out: [WUBRG, WUBRG] } : no(`mana "${e.mana}"`),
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
        ? {
            op: 'token',
            n: e.raw === 'Investigate twice' ? 2 : e.raw === 'Investigate' ? 1 : no(`"${e.raw}"`),
            token: 'Clue',
          }
        : no(`keyword action ${e.action}`),
};

// One sentence's effects, with the two places where the engine folds neighbours into one effect.
function run(es: any[], b: Build) {
  const from = b.effects.length;
  for (const e of es) {
    const k = kind(e);
    // "you may search" is how every search is worded; the engine lets a search fail to find.
    if ((e.isOptional && k !== 'SearchLibraryEffect') || e.isAlternative) no(`optional ${k}`);
    if (e.duration && !['ModifyPTEffect', 'GrantEffect'].includes(k)) no(`${k} with a duration`);
    const prev = b.effects.length > from ? b.effects.at(-1) : undefined;
    // "gets +1/+0 until end of turn and can't be blocked this turn" is one pump.
    if (k === 'CantEffect' && prev?.op === 'pump' && e.subject === es[es.indexOf(e) - 1]?.subject) {
      prev.kws.push(CANT[e.restriction] ?? no(`can't "${e.raw}"`));
      continue;
    }
    const fx = (EFFECTS[k] ?? (() => no(k)))(e, b);
    // "tap it and put a stun counter on it" is the engine's stun; the tap is part of it.
    if (fx.op === 'stun' && prev?.op === 'tap' && prev.t === fx.t) b.effects.pop();
    b.effects.push(fx);
  }
}

// "You may sacrifice a creature. If you do, draw a card.": the first sentence is the price of the second.
function ifDo(es: any[], next: any): Effect {
  const cost: any = {};
  for (const e of es) {
    const p = e.objects?.phrases?.[0];
    if (kind(e) === 'SacrificeEffect' && isYou(e.subject) && kind(p) === 'NounPhrase') cost.sac = filterOf(p);
    else if (kind(e) === 'DiscardEffect' && isYou(e.subject) && e.amount?.value === 1) cost.discard = true;
    else if (kind(e) === 'PayManaEffect') cost.mana = parseCost(e.raw.replace(/^pay /, ''));
    else if (kind(e) === 'ExileEffect' && e.objects?.raw === 'a card from your graveyard') cost.exileGy = true;
    else no(`price ${kind(e)} "${e.raw}"`);
  }
  const after: Build = { targets: [], effects: [] };
  run(next.clauseEffects, after);
  return {
    op: 'ifDo',
    may: es.some(e => e.isOptional),
    cost,
    after: { text: next.raw, targets: after.targets, effects: after.effects },
    reflex: kind(next) === 'ReflexiveTriggerSentence',
  };
}

function modeOf(body: any, text: string): Mode & { sorcery?: boolean; once?: boolean } {
  const b: Build = { targets: [], effects: [] };
  const flags: { sorcery?: boolean; once?: boolean } = {};
  const ss = sentencesOf(body);
  for (let i = 0; i < ss.length; i++) {
    const s = ss[i];
    const next = ss[i + 1];
    if (kind(s) === 'RestrictionSentence') {
      if (
        !/^(Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)|This ability triggers only once each turn)$/.test(
          s.text,
        )
      )
        no(`restriction "${s.text}"`);
      if (/sorcery/.test(s.text)) flags.sorcery = true;
      if (/once each turn/.test(s.text)) flags.once = true;
      continue;
    }
    if (kind(s) !== 'EffectSentence') no(`${kind(s)} "${s.raw}"`);
    const where = s.trailingCondition;
    if (where)
      b.x =
        X_KEYS.find(([re]) => /^where X is /.test(where.text) && re.test(where.text))?.[1] ??
        no(`condition "${where.text}"`);
    const es: any[] = s.clauseEffects;
    const then: any = next?.clauseEffects?.[0];
    if (/^(If|When) you do$/.test(next?.condition ?? '')) {
      b.effects.push(ifDo(es, next));
      i++;
    } else if (
      es.length === 1 &&
      kind(es[0]) === 'LookAtTopEffect' &&
      es[0].verb === 'exile' &&
      kind(then) === 'PlayCardsEffect'
    ) {
      // "Exile the top card of your library. You may play that card this turn."
      const until =
        next.condition === 'Until the end of your next turn'
          ? 'next'
          : then.duration?.text === 'this turn'
            ? 'turn'
            : no(`play "${next.raw}"`);
      b.effects.push({ op: 'impulse', n: es[0].cardCount ? num(es[0].cardCount) : 1, until });
      i++;
    } else if (kind(es[0]) === 'ChooseObjectsEffect' && kind(then) === 'ShuffleIntoLibraryEffect') {
      // "Choose up to two target cards in graveyards. The owners of those cards shuffle them into their libraries."
      const p = es[0].objects?.phrases?.[0];
      if (!/^up to \w+ target$/.test(p?.determiner ?? '') || !gyZone(p)) no(`choose "${es[0].raw}"`);
      for (let n = 0; n < p.count; n++) {
        b.targets.push({ zone: 'gy', optional: true });
        b.effects.push({ op: 'gyShuffle', t: b.targets.length - 1 });
      }
      i++;
    } else run(es, b);
  }
  if (!b.effects.length) no('empty body');
  return { text, targets: b.targets, effects: b.effects, ...flags };
}
// An ability's modes, plus the restrictions its text put on the whole ability.
function modesOf(a: any) {
  const all = a.modes?.length ? a.modes.map((m: any) => modeOf(m.body, m.raw)) : [modeOf(a.body, a.raw)];
  const flag = (k: 'sorcery' | 'once') => all.some((m: any) => m[k]) && { [k]: true };
  return { modes: all.map(({ sorcery, once, ...m }: any) => m), ...flag('sorcery'), ...flag('once') };
}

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
    if (kind(item) === 'SacrificeCost' && kind(item.objects?.phrases?.[0]) === 'SelfReference') out.sac = true;
    else if (kind(item) !== 'ManaCostItem') no(`${kind(item)} "${item.raw}"`);
    else {
      const mana = String(item.symbols).replace(/\{T\}/g, '');
      if (/\{T\}/.test(item.symbols)) out.tap = true;
      if (mana) out.mana = parseCost(mana);
    }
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
      const { sorcery, ...rest } = modesOf(a);
      out.triggers.push({ on, ...rest });
    } else if (k === 'ChapterAbility') {
      const chapters = a.chapters.map((c: string) => ROMAN[c] ?? no(`chapter ${c}`));
      out.triggers.push({ on: 'chapter', chapters, modes: modesOf(a).modes });
    } else if (k === 'StationAbility') {
      if (kind(a.inner) !== 'KeywordAbility') no('station line that is not keywords');
      out.station = { at: a.threshold, kws: names(a.inner) };
    } else if (k === 'ActivatedAbility') {
      if (sentencesOf(a.body)[0]?.clauseEffects?.some((e: any) => kind(e) === 'AddManaEffect')) return; // mana abilities live in d.mana
      out.activated.push({ cost: costOf(a.cost), ...modesOf(a) });
    } else if (k === 'SpellAbility' && isSpell) out.spell.push(...modesOf(a).modes);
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
