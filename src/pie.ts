// Translates oracle-of-pie's parse tree into the engine's effect format. cards.ts uses the result for every card
// whose abilities it understands in full, and keeps the regex compiler's result beside it so the two can be
// compared (run: node src/cards.ts, -v for detail). The tree's node classes are internal to oracle-of-pie and
// matched here by class name, so this file is pinned to the version in package.json.
// ponytail: covers the wording of the cards in this set; anything else is reported, never guessed.
import { Oracle } from 'oracle-of-pie';
import type { Activated, CardDef, Cost, Effect, Filter, Mode, TargetSpec } from './cards.ts';

/**
 * The two pieces of the regex compiler the translator still leans on, handed in by cards.ts.
 */
interface Helpers {
  script: (text: string) => Mode | null;
  parseCost: (text: string) => Cost;
}
let helpers: Helpers;

class Unknown extends Error {}
const decline = (what: string): never => {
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
type Ref = number | 'self' | 'attached' | 'made';
interface Build {
  targets: TargetSpec[];
  effects: Effect[];
  x?: string;
  last?: Ref;
  subj?: { raw: string; t: Ref };
}
const num = (raw: unknown, build?: Build): any => {
  const text = String(raw).trim();
  if (/^X\b/.test(text)) {
    return build?.x ?? decline('X without a definition');
  }
  const found = /^(\d+|an?|one|two|three|four|five|six|seven)\b/i.exec(text);
  return found ? (NUM[found[1].toLowerCase()] ?? +found[1]) : decline(`amount "${raw}"`);
};
// Where a searched-for card ends up, in the engine's words.
const searchDestination = (destination: string): 'hand' | 'bf' => {
  if (/hand$/.test(destination)) {
    return 'hand';
  }
  if (destination === 'onto the battlefield tapped') {
    return 'bf';
  }
  return decline(`search to "${destination}"`);
};
// How long a card exiled from the top of the library stays playable: `next` is the sentence that grants it.
const playableUntil = (next: any, playEffect: any): 'next' | 'turn' => {
  if (next.condition === 'Until the end of your next turn') {
    return 'next';
  }
  if (playEffect.duration?.text === 'this turn') {
    return 'turn';
  }
  return decline(`play "${next.raw}"`);
};
const sentencesOf = (body: any) => {
  const out: any[] = [];
  for (let sentence = body?.sentences?.[0]; sentence && sentence !== '~'; sentence = sentence.next) {
    out.push(sentence);
  }
  return out;
};

function filterOf(phrase: any): Filter {
  const filter: Filter = {};
  const groups: string[][] = phrase.typeGroups ?? [phrase.types ?? []];
  // [[artifact],[creature]] reads "artifact or creature"; [[artifact, creature]] reads "artifact creature".
  if (groups.some(group => group.length !== 1)) {
    decline(`combined types "${phrase.raw}"`);
  }
  // "creature or Vehicle" arrives as a type and a subtype with nothing to say they are alternatives.
  if (phrase.subtypes?.length && / or /.test(phrase.raw ?? '')) {
    decline(`a type or a subtype "${phrase.raw}"`);
  }
  filter.types = (phrase.subtypes?.length ? phrase.subtypes : groups.flat()) as string[];
  if (!filter.types.length) {
    decline('noun phrase without types');
  }
  if (/^another\b/.test(phrase.determiner ?? '')) {
    filter.other = true;
  }
  for (const modifier of phrase.modifiers ?? []) {
    const k = kind(modifier);
    const n = Number.parseInt(modifier.comparison ?? '', 10);
    if (k === 'ControllerModifier' && modifier.controller === 'you control') {
      filter.ctrl = 'you';
    } else if (
      k === 'ControllerModifier' &&
      /^(an opponent|you don't|your opponents) controls?$/.test(modifier.controller)
    ) {
      filter.ctrl = 'opp';
    } else if (k === 'WithModifier' && modifier.property === 'power' && /^\d+ or greater$/.test(modifier.comparison)) {
      filter.powerGE = n;
    } else if (
      k === 'WithModifier' &&
      modifier.property === 'mana value' &&
      /^\d+ or less$/.test(modifier.comparison)
    ) {
      filter.mvLE = n;
    } else if (k !== 'ZoneModifier' && !(k === 'StateModifier' && modifier.state === 'of their choice')) {
      decline(`modifier ${k} "${modifier.raw}"`);
    }
  }
  // "Artifact, enchantment, or creature with power 4 or greater": in a list of three, "with" is about the last.
  const tail = {
    ...(filter.powerGE !== undefined && { powerGE: filter.powerGE }),
    ...(filter.mvLE !== undefined && { mvLE: filter.mvLE }),
  };
  const owned = (phrase.modifiers ?? []).some((modifier: any) => kind(modifier) === 'ControllerModifier');
  if (groups.length > 2 && !owned && Object.keys(tail).length) {
    delete filter.powerGE;
    delete filter.mvLE;
    filter.or = filter.types.map((type, i) => ({ types: [type], ...(i === filter.types!.length - 1 && tail) }));
  }
  for (const x of phrase.exclusions ?? []) {
    if (x.word === 'token') {
      filter.nontoken = true;
    } else {
      filter.not = [...(filter.not ?? []), x.word];
    }
  }
  for (const qualifier of phrase.qualifiers ?? []) {
    if (qualifier === 'attacking' || qualifier === 'blocking' || qualifier === 'tapped') {
      filter[qualifier as 'attacking'] = true;
    } else {
      decline(`qualifier "${qualifier}"`);
    }
  }
  for (const k of ['adjectives', 'colors', 'statuses', 'withClause']) {
    const value = phrase[k];
    if (value && (!Array.isArray(value) || value.length)) {
      decline(`noun phrase ${k} "${phrase.raw}"`);
    }
  }
  return filter;
}
const gyZone = (phrase: any) =>
  (phrase.modifiers ?? []).find(
    (modifier: any) => kind(modifier) === 'ZoneModifier' && modifier.zoneName === 'graveyard',
  );

// Where an effect points: this permanent, what it is attached to, or a target slot (new, or the one "it" refers to).
function objectOf(list: any, build: Build): Ref {
  const permanents = list?.phrases ?? (list ? [list] : []);
  if (permanents.length !== 1) {
    return decline(`object list of ${permanents.length} "${list?.raw}"`);
  }
  const phrase = permanents[0];
  const slot = (spec: TargetSpec): Ref => {
    build.targets.push(spec);
    build.last = build.targets.length - 1;
    return build.last;
  };
  if (kind(phrase) === 'SelfReference') {
    build.last = 'self';
  } else if (kind(phrase) === 'AttachedReference') {
    build.last = 'attached';
  } else if (kind(phrase) === 'BackReference' && phrase.reference === 'it') {
    return build.last ?? decline('"it" with nothing before it');
  } else if (kind(phrase) === 'AnyTarget') {
    return slot({ zone: 'any' });
  } else if (kind(phrase) === 'PlayerPhrase' && /^target (player|opponent)$/.test(phrase.player)) {
    return slot({ zone: phrase.player === 'target player' ? 'player' : 'opp' });
  } else if (
    kind(phrase) === 'NounPhrase' &&
    /^(another |up to one )?target$/.test(phrase.determiner ?? '') &&
    phrase.count === 1
  ) {
    const optional = /^up to/.test(phrase.determiner);
    const zone = (phrase.modifiers ?? []).find((modifier: any) => kind(modifier) === 'ZoneModifier');
    if (phrase.types?.join() === 'spell' && !zone) {
      return slot({ zone: 'stack', filter: {} });
    }
    if (!zone) {
      return slot({ zone: 'bf', filter: filterOf(phrase), optional });
    }
    if (zone.zoneName !== 'graveyard') {
      return decline(`zone "${zone.zoneName}"`);
    }
    // "artifact, instant, or sorcery card" arrives split between types and qualifiers.
    if (phrase.subtypes?.length && / or /.test(phrase.raw ?? '')) {
      decline(`a type or a subtype "${phrase.raw}"`);
    }
    const named = phrase.subtypes?.length ? phrase.subtypes : [...(phrase.types ?? []), ...(phrase.qualifiers ?? [])];
    const types = named.filter((type: string) => type !== 'card');
    if (types.some((type: string) => /legendary|planeswalker/.test(type)) || / with /.test(phrase.raw ?? '')) {
      decline(`card filter "${phrase.raw}"`);
    }
    return slot({
      zone: 'gy',
      ...(zone.owner === 'your' && { yours: true }),
      ...(types.length && { filter: { types } }),
      optional,
    });
  } else {
    return decline(`object ${kind(phrase)} "${phrase.raw}"`);
  }
  return build.last;
}
const isYou = (sentence: any) => sentence == null || sentence === '~' || sentence.player === 'you';
// "you", "each opponent" or "target player" as the fields our effects use.
function playerOf(sentence: any, build: Build): Partial<Effect> {
  if (isYou(sentence)) {
    return {};
  }
  if (sentence.player === 'each opponent') {
    return { each: 'opp' };
  }
  if (sentence.player === 'each player') {
    return { each: 'all' };
  }
  if (/^target (player|opponent)$/.test(sentence.player)) {
    // "Target player draws two cards and loses 2 life" names one player for both halves of the sentence.
    const prev = build.subj;
    const subj = prev && prev.raw === sentence.raw ? prev : { raw: sentence.raw, t: objectOf(sentence, build) };
    build.subj = subj;
    return { t: subj.t };
  }
  return decline(`player "${sentence.raw ?? sentence}"`);
}
// "+1/+1 until end of turn", "gains menace until end of turn" and "can't block this turn" share one effect in our format.
function pump(effect: any, build: Build, power: any, toughness: any, kws: string[]): Effect {
  if (effect.duration?.text !== 'until end of turn' && kind(effect) !== 'CantEffect') {
    return decline(`duration "${effect.duration?.text}"`);
  }
  const sentence = effect.subject;
  if (kind(sentence) === 'NounPhrase' && sentence.pluralTypes && !/target/.test(sentence.determiner ?? '')) {
    const types = (sentence.typeGroups ?? [sentence.types]).flat().sort().join();
    if (sentence.determiner === 'all other' && types === 'creature' && !sentence.modifiers?.length) {
      return { op: 'pump', all: true, other: true, p: power, tt: toughness, kws };
    }
    const mine =
      !sentence.determiner && sentence.modifiers?.length === 1 && sentence.modifiers[0].controller === 'you control';
    if (!mine || !['creature', 'artifact,creature'].includes(types)) {
      return decline(`group "${sentence.raw}"`);
    }
    return { op: 'pump', team: true, artifactOnly: types !== 'creature', p: power, tt: toughness, kws };
  }
  return { op: 'pump', t: objectOf(sentence, build), p: power, tt: toughness, kws };
}
const signed = (x: any, build: Build) => {
  if (!x) {
    return 0;
  }
  if (typeof x.magnitude === 'number') {
    return (x.sign === '-' ? -1 : 1) * x.magnitude;
  }
  return (x.sign === '-' ? '-' : '') + num(x.magnitude, build);
};
const CANT: Record<string, string> = { block: "can't block", 'be blocked': "can't be blocked" };
const names = (effect: any) => (effect.keywords?.keywords ?? []).map((k: any) => k.name);

// How many cards: a printed number, or X as the sentence defined it.
const count = (effect: any, build: Build) =>
  typeof effect.amount?.value === 'number' ? effect.amount.value : num('X', build);

const EFFECTS: Record<string, (effect: any, build: Build) => Effect> = {
  TapEffect: (effect, build) => ({ op: 'tap', t: objectOf(effect.objects, build) }),
  UntapEffect: (effect, build) => ({ op: 'untap', t: objectOf(effect.objects, build) }),
  DestroyEffect: (effect, build) => ({ op: 'destroy', t: objectOf(effect.objects, build) }),
  FightEffect: (effect, build) => ({
    op: 'fight',
    t: objectOf(effect.subject, build),
    t2: objectOf(effect.objects, build),
  }),
  ExileEffect: (effect, build) => {
    const ref = objectOf(effect.objects, build);
    return typeof ref === 'number' && build.targets[ref].zone === 'gy'
      ? { op: 'exileCard', t: ref }
      : { op: 'exile', t: ref };
  },
  ReturnEffect: (effect, build) => {
    const phrase = effect.objects?.phrases?.[0];
    if (
      kind(phrase) === 'BackReference' &&
      phrase.reference === 'the exiled card' &&
      effect.destination === 'battlefield'
    ) {
      return { op: 'returnHeld' };
    }
    const ref = objectOf(effect.objects, build);
    if (typeof ref === 'number' && build.targets[ref].zone === 'gy' && effect.destination === 'hand') {
      return { op: 'raise', t: ref };
    }
    if (typeof ref === 'number' && build.targets[ref].zone === 'bf' && effect.destination === 'hand') {
      return { op: 'bounce', t: ref };
    }
    return decline(`return to ${effect.destination}`);
  },
  PutEffect: (effect, build) => {
    const ref = objectOf(effect.objects, build);
    const fromGy = typeof ref === 'number' && build.targets[ref].zone === 'gy';
    return fromGy && effect.destination === 'on top of your library'
      ? { op: 'gyTop', t: ref }
      : decline(`put "${effect.raw}"`);
  },
  CounterEffect: (effect, build) => {
    if (!/counter target spell/i.test(effect.raw)) {
      decline('counter with a kind of spell');
    }
    const unless =
      effect.unless == null
        ? undefined
        : +(/^its controller pays \{(\d+)\}$/.exec(effect.unless)?.[1] ?? decline(`unless "${effect.unless}"`));
    return { op: 'counter', t: objectOf(effect.objects, build), ...(unless != null && { unless }) };
  },
  DrawEffect: (effect, build) => ({ op: 'draw', n: count(effect, build), ...playerOf(effect.subject, build) }),
  DiscardEffect: (effect, build) => ({ op: 'discard', n: count(effect, build), ...playerOf(effect.subject, build) }),
  GainLifeEffect: (effect, build) => ({
    op: 'life',
    n: num(effect.amountText, build),
    ...playerOf(effect.subject, build),
  }),
  LoseLifeEffect: (effect, build) => ({ op: 'life', n: -num(effect.amountText), ...playerOf(effect.subject, build) }),
  MillEffect: (effect, build) => ({
    op: 'mill',
    n: effect.amount?.value ?? num(effect.amountText),
    ...playerOf(effect.subject, build),
  }),
  SacrificeEffect: (effect, build) => {
    const each =
      playerOf(effect.subject, build).each ?? decline('sacrifice that is not "each player" or "each opponent"');
    if (effect.objects?.phrases?.length !== 1) {
      return decline('sacrifice of several things');
    }
    return { op: 'sacrifice', each, filter: filterOf(effect.objects.phrases[0]) };
  },
  SearchLibraryEffect: effect => {
    const phrase = effect.wanted?.phrases?.[0];
    if (effect.wanted?.phrases?.length !== 1 || !phrase.qualifiers?.includes('basic') || !effect.shuffles) {
      return decline(`search "${effect.raw}"`);
    }
    const subtypes: string[] = phrase.subtypes ?? [];
    const to = searchDestination(effect.destination);
    const what = subtypes.find(type => type !== 'Planet');
    return {
      op: 'search',
      what: what ?? 'basic',
      ...(what && { basic: true }),
      planet: subtypes.includes('Planet'),
      to,
    };
  },
  DamageEffect: (effect, build) => {
    const n = num(effect.amountText, build);
    const to = effect.targets?.phrases ?? [];
    if (effect.targets?.raw === 'each creature and each player') {
      return { op: 'damageAll', n, opp: false };
    }
    if (effect.targets?.raw === 'each opponent and each creature your opponents control') {
      return { op: 'damageAll', n, opp: true };
    }
    if (to.length !== 1) {
      return decline('damage to several things');
    }
    if (kind(to[0]) === 'PlayerPhrase' && !/^target/.test(to[0].player)) {
      return { op: 'damage', n, ...playerOf(to[0], build) };
    }
    return { op: 'damage', n, t: objectOf(effect.targets, build) };
  },
  PutCountersEffect: (effect, build) => {
    const qualifier = effect.quantities?.[0];
    if (effect.quantities?.length !== 1 || qualifier.kinds?.length !== 1) {
      return decline('several kinds of counter');
    }
    const n = typeof qualifier.amount?.value === 'number' ? qualifier.amount.value : num(qualifier.amount?.raw, build);
    const phrase = effect.objects?.phrases?.[0];
    if (kind(phrase) === 'NounPhrase' && phrase.determiner === 'each') {
      const filter = filterOf(phrase);
      return filter.ctrl === 'you' && filter.types?.join() === 'creature'
        ? { op: 'counters', n, team: true, kind: qualifier.kinds[0] }
        : decline(`counters on "${phrase.raw}"`);
    }
    const ref = objectOf(effect.objects, build);
    return qualifier.kinds[0] === 'stun'
      ? { op: 'stun', t: ref, n }
      : { op: 'counters', kind: qualifier.kinds[0], n, t: ref };
  },
  ModifyPTEffect: (effect, build) =>
    pump(
      effect,
      build,
      signed(effect.modifier?.power, build),
      signed(effect.modifier?.toughness, build),
      names(effect),
    ),
  GrantEffect: (effect, build) =>
    pump(effect, build, 0, 0, effect.keywords ? names(effect) : decline('grant without keywords')),
  CantEffect: (effect, build) => {
    const keyword = (effect.qualifier === 'this turn' && CANT[effect.restriction]) || decline(`can't "${effect.raw}"`);
    return pump(effect, build, 0, 0, [keyword]);
  },
  AddManaEffect: effect =>
    effect.mana === 'two mana of any one color'
      ? { op: 'mana', out: [WUBRG, WUBRG], oneColor: true }
      : decline(`mana "${effect.mana}"`),
  // The tree keeps a token's description as words, so the leaf goes through the sentence compiler in cards.ts.
  CreateTokenEffect: effect => {
    const made =
      helpers.script(`Create ${effect.description}.`)?.effects[0] ?? decline(`token "${effect.description}"`);
    if (effect.subject?.player === 'its controller') {
      return { ...made, theirs: true };
    }
    return isYou(effect.subject) ? made : decline(`token for ${effect.subject.player}`);
  },
  KeywordActionEffect: (effect, build) => {
    if (['surveil', 'scry'].includes(effect.action)) {
      return { op: effect.action, n: num(effect.amountText, build) };
    }
    if (effect.action !== 'investigate') {
      return decline(`keyword action ${effect.action}`);
    }
    if (effect.raw === 'Investigate twice') {
      return { op: 'token', n: 2, token: 'Clue' };
    }
    if (effect.raw === 'Investigate') {
      return { op: 'token', n: 1, token: 'Clue' };
    }
    return decline(`"${effect.raw}"`);
  },
};

// One sentence's effects, with the two places where the engine folds neighbours into one effect.
function run(effects: any[], build: Build) {
  const from = build.effects.length;
  build.subj = undefined;
  for (const effect of effects) {
    const k = kind(effect);
    // "you may search" is how every search is worded; the engine lets a search fail to find.
    if ((effect.isOptional && k !== 'SearchLibraryEffect') || effect.isAlternative) {
      decline(`optional ${k}`);
    }
    if (effect.duration && !['ModifyPTEffect', 'GrantEffect'].includes(k)) {
      decline(`${k} with a duration`);
    }
    const prev = build.effects.length > from ? build.effects.at(-1) : undefined;
    // "gets +1/+0 until end of turn and can't be blocked this turn" is one pump.
    if (k === 'CantEffect' && prev?.op === 'pump' && effect.subject === effects[effects.indexOf(effect) - 1]?.subject) {
      prev.kws.push(CANT[effect.restriction] ?? decline(`can't "${effect.raw}"`));
      continue;
    }
    const built = (EFFECTS[k] ?? (() => decline(k)))(effect, build);
    // "tap it and put a stun counter on it" is the engine's stun; the tap is part of it.
    if (built.op === 'stun' && prev?.op === 'tap' && prev.t === built.t) {
      build.effects.pop();
    }
    build.effects.push(built);
    if (built.op === 'token') {
      build.last = 'made'; // "it" is now the token
    }
  }
}

// "You may sacrifice a creature. If you do, draw a card.": the first sentence is the price of the second.
function ifDo(sentence: any, next: any, build: Build): Effect {
  const effects: any[] = sentence.clauseEffects;
  const cost: any = {};
  for (const effect of effects) {
    const phrase = effect.objects?.phrases?.[0];
    if (kind(effect) === 'SacrificeEffect' && isYou(effect.subject) && kind(phrase) === 'NounPhrase') {
      cost.sac = filterOf(phrase);
    } else if (kind(effect) === 'DiscardEffect' && isYou(effect.subject) && effect.amount?.value === 1) {
      cost.discard = true;
    } else if (kind(effect) === 'PayManaEffect') {
      cost.mana = helpers.parseCost(effect.raw.replace(/^pay /, ''));
    } else if (kind(effect) === 'ExileEffect' && effect.objects?.raw === 'a card from your graveyard') {
      cost.exileGy = true;
    } else {
      decline(`price ${kind(effect)} "${effect.raw}"`);
    }
  }
  // CR 603.12: only "when you do" is a reflexive trigger. The targets of "if you do" are the ability's own, chosen
  // as it is put on the stack (CR 603.3d), so they go in the mode's slots.
  const reflex = kind(next) === 'ReflexiveTriggerSentence' || /^When/.test(next.condition ?? '');
  const after: Build = { targets: reflex ? [] : build.targets, effects: [], last: reflex ? undefined : build.last };
  run(next.clauseEffects, after);
  return {
    op: 'ifDo',
    may: effects.some(effect => effect.isOptional),
    cost,
    after: {
      text: next.raw.replace(/^(If|When) you do, /, ''),
      targets: reflex ? after.targets : [],
      effects: after.effects,
    },
    reflex,
    text: `${sentence.raw} ${next.raw}`,
  };
}

function modeOf(body: any, text: string): Mode & { sorcery?: boolean; once?: boolean } {
  const build: Build = { targets: [], effects: [] };
  const flags: { sorcery?: boolean; once?: boolean } = {};
  const sentences = sentencesOf(body);
  for (let i = 0; i < sentences.length; i += 1) {
    const sentence = sentences[i];
    const next = sentences[i + 1];
    if (kind(sentence) === 'RestrictionSentence') {
      if (
        !/^(Activate only (as a sorcery|once each turn|as a sorcery and only once each turn)|This ability triggers only once each turn)$/.test(
          sentence.text,
        )
      ) {
        decline(`restriction "${sentence.text}"`);
      }
      if (/sorcery/.test(sentence.text)) {
        flags.sorcery = true;
      }
      if (/once each turn/.test(sentence.text)) {
        flags.once = true;
      }
      continue;
    }
    if (kind(sentence) !== 'EffectSentence') {
      decline(`${kind(sentence)} "${sentence.raw}"`);
    }
    const where = sentence.trailingCondition;
    if (where) {
      build.x =
        X_KEYS.find(([pattern]) => /^where X is /.test(where.text) && pattern.test(where.text))?.[1] ??
        decline(`condition "${where.text}"`);
    }
    const effects: any[] = sentence.clauseEffects;
    const then: any = next?.clauseEffects?.[0];
    if (/^(If|When) you do$/.test(next?.condition ?? '')) {
      build.effects.push(ifDo(sentence, next, build));
      i += 1;
    } else if (
      effects.length === 1 &&
      kind(effects[0]) === 'LookAtTopEffect' &&
      effects[0].verb === 'exile' &&
      kind(then) === 'PlayCardsEffect'
    ) {
      // "Exile the top card of your library. You may play that card this turn."
      const until = playableUntil(next, then);
      build.effects.push({ op: 'impulse', n: effects[0].cardCount ? num(effects[0].cardCount) : 1, until });
      i += 1;
    } else if (kind(effects[0]) === 'ChooseObjectsEffect' && kind(then) === 'ShuffleIntoLibraryEffect') {
      // "Choose up to two target cards in graveyards. The owners of those cards shuffle them into their libraries."
      const phrase = effects[0].objects?.phrases?.[0];
      if (!/^up to \w+ target$/.test(phrase?.determiner ?? '') || !gyZone(phrase)) {
        decline(`choose "${effects[0].raw}"`);
      }
      for (let n = 0; n < phrase.count; n += 1) {
        build.targets.push({ zone: 'gy', optional: true });
        build.effects.push({ op: 'gyShuffle', t: build.targets.length - 1 });
      }
      i += 1;
    } else {
      run(effects, build);
    }
  }
  if (!build.effects.length) {
    decline('empty body');
  }
  return { text, targets: build.targets, effects: build.effects, ...flags };
}
// An ability's modes, plus the restrictions its text put on the whole ability.
function modesOf(ability: any) {
  // A mode line reads "• Stun — Tap target creature."; the part before the dash is the mode's name.
  const named = (modifier: any) => {
    const name = modifier.raw.slice(0, modifier.raw.length - modifier.body.raw.length).replace(/^[•\s]+|[\s—]+$/g, '');
    return { ...(name && { name }), ...modeOf(modifier.body, modifier.body.raw) };
  };
  const all = ability.modes?.length ? ability.modes.map(named) : [modeOf(ability.body, ability.body.raw)];
  const flag = (k: 'sorcery' | 'once') => all.some((modifier: any) => modifier[k]) && { [k]: true };
  return { modes: all.map(({ sorcery, once, ...modifier }: any) => modifier), ...flag('sorcery'), ...flag('once') };
}

const self = (event: any) => kind(event.subjectPhrase) === 'SelfReference' && !event.qualifiers?.length;
// "enters untapped" and "while creatures you control have total power 8" arrive as qualifiers on the event.
const only = (event: any, k: string) =>
  event.qualifiers?.length === 1 && kind(event.qualifiers[0]) === k ? event.qualifiers[0] : null;
const EVENTS: Record<string, (event: any) => string | null | false> = {
  EntersEvent: event => {
    if (kind(event.subjectPhrase) === 'SelfReference' && only(event, 'TapState')?.state === 'untapped') {
      return 'etbUntapped';
    }
    if (self(event)) {
      return 'etb';
    }
    if (event.subject === 'a creature you control') {
      return 'creatureEnters';
    }
    return event.subject === 'a land you control' && 'landfall';
  },
  DiesEvent: event => {
    if (self(event)) {
      return 'dies';
    }
    if (event.subject === 'another creature') {
      return 'otherCreatureDies';
    }
    return event.subject === 'a creature' && 'creatureDies';
  },
  AttacksEvent: event => {
    if (self(event)) {
      return 'attacks';
    }
    if (event.subject === 'equipped creature') {
      return 'equippedAttacks';
    }
    return event.subject === 'you' && only(event, 'TotalPowerCondition')?.threshold === 8 && 'attack8';
  },
  BecomesTappedEvent: event => self(event) && 'tapped',
  CastEvent: event => event.subject === 'you' && event.spell === 'a noncreature spell' && 'castNoncreature',
  FacesDilemmaEvent: event => event.raw === 'you face a dilemma' && 'dilemma',
  GainsLifeEvent: event => event.raw === 'you gain life' && 'gainLife',
  DrawsEvent: event => event.raw === 'you draw a card' && 'draw',
  PhaseEvent: event =>
    ({
      'the beginning of your upkeep': 'upkeep',
      'the beginning of combat on your turn': 'combat',
      'the beginning of your end step': 'endStep',
    })[String(event.raw).replace(/^at /i, '')] ?? null,
};

function costOf(cost: any): Activated['cost'] {
  const out: Activated['cost'] = {};
  for (const item of cost?.items ?? []) {
    if (kind(item) === 'SacrificeCost' && kind(item.objects?.phrases?.[0]) === 'SelfReference') {
      out.sac = true;
    } else if (kind(item) !== 'ManaCostItem') {
      decline(`${kind(item)} "${item.raw}"`);
    } else {
      const mana = String(item.symbols).replace(/\{T\}/g, '');
      if (/\{T\}/.test(item.symbols)) {
        out.tap = true;
      }
      if (mana) {
        out.mana = helpers.parseCost(mana);
      }
    }
  }
  return out;
}

export interface Translated {
  triggers: any[];
  activated: any[];
  spell: any[];
  station?: { at: number; kws: string[] };
  unknown: string[];
}
const oracle = new Oracle();
export function translate(cardDef: Pick<CardDef, 'name' | 'typeLine' | 'text'>, given: Helpers): Translated {
  helpers = given;
  const out: Translated = { triggers: [], activated: [], spell: [], unknown: [] };
  const tree: any = oracle.parseFace({ name: cardDef.name, typeLine: cardDef.typeLine, text: cardDef.text }).text;
  const isSpell = /Instant|Sorcery/.test(cardDef.typeLine);
  const one = (ability: any) => {
    const k = kind(ability);
    if (/"/.test(ability.raw ?? '')) {
      decline('an ability in quotes');
    }
    if (/ until [^.]* leaves the battlefield/.test(ability.raw ?? '')) {
      decline('an effect that lasts until its source leaves');
    }
    if (k === 'KeywordAbility') {
      if (/prowess/i.test(ability.raw ?? names(ability).join())) {
        decline('prowess');
      }
      return;
    }
    if (k === 'AbilityWordAbility') {
      one(ability.inner); // "Federation —" and the like only label the ability
      return;
    }
    if (k === 'TriggeredAbility') {
      const on =
        (EVENTS[kind(ability.event)] ?? (() => null))(ability.event) || decline(`trigger "${ability.trigger}"`);
      if (ability.condition) {
        decline(`condition "${ability.condition}"`);
      }
      const { sorcery, ...rest } = modesOf(ability);
      out.triggers.push({ on, ...rest });
    } else if (k === 'ChapterAbility') {
      const chapters = ability.chapters.map((code: string) => ROMAN[code] ?? decline(`chapter ${code}`));
      out.triggers.push({ on: 'chapter', chapters, modes: modesOf(ability).modes });
    } else if (k === 'StationAbility') {
      if (kind(ability.inner) !== 'KeywordAbility') {
        decline('station line that is not keywords');
      }
      out.station = { at: ability.threshold, kws: names(ability.inner) };
    } else if (k === 'ActivatedAbility') {
      if (sentencesOf(ability.body)[0]?.clauseEffects?.some((effect: any) => kind(effect) === 'AddManaEffect')) {
        // A plain "{T}: Add {G}." lives in d.mana. One with a cost, or that makes several mana, is an ability.
        if (/^\{T\}: Add (one mana of any color|\{\w\}(?: or \{\w\})?)\.?$/.test(ability.raw ?? '')) {
          return;
        }
        decline('a mana ability with a cost or more than one mana');
      }
      out.activated.push({ cost: costOf(ability.cost), ...modesOf(ability), text: ability.raw });
    } else if (k === 'SpellAbility' && isSpell) {
      if (out.spell.length) {
        decline('a spell of several paragraphs');
      }
      out.spell.push(...modesOf(ability).modes);
    } else if (k !== 'SpellAbility') {
      decline(k); // static lines on permanents are outside this slice
    }
  };
  for (const ability of tree.abilities) {
    try {
      one(ability);
    } catch (error) {
      if (!(error instanceof Unknown)) {
        throw error;
      }
      out.unknown.push(error.message);
    }
  }
  return out;
}

// ---------------------------------------------------------------- comparison with the regex compiler
// Same data, keys sorted, without the fields that are prose or functions.
const canon = (value: any): any => {
  if (Array.isArray(value)) {
    return value.map(canon);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.keys(value)
      .filter(
        k =>
          !['text', 'name'].includes(k) &&
          typeof value[k] !== 'function' &&
          value[k] !== undefined &&
          value[k] !== false,
      )
      .sort()
      .map(k => [k, canon(value[k])]),
  );
};
export const form = (value: { triggers: any; activated: any; spell: any; station?: any }) =>
  JSON.stringify(
    canon({ triggers: value.triggers, activated: value.activated, spell: value.spell, station: value.station }),
  );
