// Building blocks for hand-written cards: the pieces more than one set's cards are made of. A set's own file
// under src/sets/ finishes the cards whose text the pattern matcher in cards.ts cannot express, using the same effect
// DSL where a line can be scripted and a closure over the game where it cannot.
import type { Activated, Boost, CardDef, Effect, Filter, Mode, TargetSpec, Trigger } from '../cards.ts';
import { blank, def, expends, parseCost, parseFilter, script, stackMv, TOKENS } from '../cards.ts';

// For cards with more than one face: a Case's "to solve" ability and a craft ability, built from a test or a type.
// Additional costs for `cardDef.addCost` and for the `add` of a permission to cast: discard cards, pay life.
export { craft, discardCost, lifeCost, solving } from '../cards.ts';

export type G = any;
export type Ctx = any;

export const scripted = (text: string, name?: string): Mode => {
  const mode = script(text, name);
  if (!mode) {
    throw new Error(`hand-written card: cannot script "${text}"`);
  }
  return mode;
};
export const effectsOf = (text: string) => scripted(text).effects;
export const fn = (apply: (game: G, ctx: Ctx) => void): Effect => ({ op: 'fn', fn: apply });
export const makeMode = (text: string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({
  text,
  targets,
  effects,
});
export const filterOf = (text: string): Filter => {
  const filter = parseFilter(text);
  if (!filter) {
    throw new Error(`hand-written card: bad filter "${text}"`);
  }
  return filter;
};
export const battlefield = (text: string, overrides: Partial<TargetSpec> = {}): TargetSpec => ({
  zone: 'bf',
  filter: filterOf(text),
  ...overrides,
});
export const OPP: TargetSpec = { zone: 'opp' };
// A target chosen from cards in graveyards that pass a test.
export const graveyardTarget = (
  desc: string,
  test: (cardDef: CardDef) => boolean,
  yours = true,
  optional = false,
): TargetSpec => ({
  zone: 'gy',
  optional,
  desc,
  pick: (game, ctrl) =>
    game.players.flatMap((player: any, i: number) =>
      yours && i !== ctrl
        ? []
        : player.graveyard.filter((card: any) => test(def(card.name))).map((card: any) => card.id),
    ),
});
// Permanents to target that pass a test the filter words cannot express. The engine still leaves out those that
// cannot be targeted (hexproof, protection, shroud), as it does for every pick.
export const pickOf = (
  desc: string,
  test: (game: G, permanent: any, ctrl: number, source?: string) => boolean,
  optional = false,
): TargetSpec => ({
  zone: 'bf',
  desc,
  optional,
  pick: (game, ctrl, source) =>
    game.battlefield
      .filter((permanent: any) => test(game, permanent, ctrl, source))
      .map((permanent: any) => permanent.id),
});
export const onStack = (desc: string, test: (item: any, ctrl: number) => boolean): TargetSpec => ({
  zone: 'stack',
  desc,
  pick: (game, ctrl) => game.stack.filter((item: any) => test(item, ctrl)).map((item: any) => item.id),
});
// A spell or ability on the stack with a single target, for effects that change the target of one (CR 115.7a).
export const singleTarget = (desc = 'a spell or ability with a single target'): TargetSpec =>
  onStack(desc, item => new Set(item.targets.filter(Boolean)).size === 1);
// The spell or ability on the stack that target `slot` of a resolving spell or ability is.
export const stackTarget = (game: G, ctx: Ctx, slot = 0) =>
  game.stack.find((item: any) => item.id === ctx.targets[slot]);
// Changes the single target of the spell or ability that target `slot` is (see retarget in effects.ts).
export const retargetFx = (slot = 0): Effect =>
  fn((game, ctx) => {
    const item = stackTarget(game, ctx, slot);
    if (item) {
      game.retarget(item, ctx.ctrl, { single: true });
    }
  });
// Copies the spell or ability that target `slot` is, `times` times; its controller may choose new targets for each
// copy.
export const copyFx = (slot = 0, times: (game: G, ctx: Ctx) => number = () => 1): Effect =>
  fn((game, ctx) => {
    const item = stackTarget(game, ctx, slot);
    if (!item) {
      return;
    }
    for (let i = times(game, ctx); i > 0; i -= 1) {
      game.queue.unshift(() => {
        if (game.stack.includes(item)) {
          game.copyItem(item, ctx.ctrl);
        }
      });
    }
  });
export const isPermanent = (cardDef: CardDef) =>
  !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery');
export const isLand = (cardDef: CardDef) => cardDef.types.includes('land');
export const mine = (game: G, playerIndex: number, test: (permanent: any) => boolean = () => true) =>
  game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && test(permanent));
export const creatures = (game: G, playerIndex: number) =>
  mine(game, playerIndex, permanent => game.isCreature(permanent));
export const hasCounter = (permanent: any) => Object.values(permanent.counters).some(n => (n as number) > 0);
// Until end of turn: any part of a Boost, colours and card types included ("becomes a blue and black creature").
export const eot = (permanent: any, boost: Partial<Boost>) => permanent.mods.push({ p: 0, t: 0, kws: [], ...boost });
// Shows a player something only they should see, then carries on.
export const show = (game: G, playerIndex: number, text: string, then: () => void = () => {}) =>
  game.choose(playerIndex, text, [{ id: 'ok', label: 'Continue' }], 1, 1, then, true);
export const names = (cards: any[]) => cards.map(card => card.name).join(', ') || 'nothing';
// "Put [some of the cards taken off the top of a library] onto the battlefield and the rest on the bottom in a random
// order." The rest goes down once the others have entered, because a card that does not enter (an Aura with nothing
// to enchant, which stays in the library) is part of the rest.
export const enterRestBottom = (game: G, playerIndex: number, top: any[], entries: any[]) => {
  game.enterAll(entries);
  game.queue.push(() => {
    const rest = top.filter(
      card =>
        !game.battlefield.some((permanent: any) => permanent.card === card) &&
        ['library', undefined].includes(game.whereIs(card)?.name),
    );
    for (const card of rest) {
      game.take(card);
    }
    game.bottomRandom(playerIndex, rest);
  });
};

// Finishes a card: runs the fix, then marks the card as implemented.
export const defineCard = (name: string, apply: (cardDef: CardDef) => void) => {
  // A face of a card (a back face, an adventure, a door, a level, a solved Case) is finished under its own name,
  // and then the card under its full name.
  const cardDef = def(name);
  if (!cardDef) {
    throw new Error(`hand-written card: no card named ${name}`);
  }
  apply(cardDef);
  cardDef.supported = true;
  delete cardDef.unsupported;
};
export const trig = (cardDef: CardDef, on: string, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
  cardDef.triggers.push({ on, modes: [modes].flat(), ...extra });
export const hooks = (cardDef: CardDef) => {
  cardDef.h ??= {};
  return cardDef.h;
};
export const flag = (cardDef: CardDef, flagName: string) => {
  cardDef.flags ??= [];
  cardDef.flags.push(flagName);
};
export const spell = (cardDef: CardDef, ...modes: Mode[]) => {
  cardDef.modes = modes;
};
// Two modes chosen together become one mode; the second mode's target numbers shift past the first's.
export const both = (mode: Mode, second: Mode): Mode => ({
  name: [mode.name, second.name].filter(Boolean).join(' + ') || undefined,
  text: `${mode.text} ${second.text}`,
  targets: [...mode.targets, ...second.targets],
  effects: [
    ...mode.effects,
    ...second.effects.map(effect => {
      if (typeof effect.t === 'number') {
        return { ...effect, t: effect.t + mode.targets.length };
      }
      if (effect.op !== 'fn') {
        return effect;
      }
      return fn((game, ctx) =>
        effect.fn(game, Object.assign(Object.create(ctx), { targets: ctx.targets.slice(mode.targets.length) })),
      );
    }),
  ],
});
export const pairs = (modes: Mode[]) =>
  modes.flatMap((mode, i) =>
    modes.slice(i + 1).map(second => ({ ...both(mode, second), chosen: [i, modes.indexOf(second)] })),
  );
// Every way to choose from `min` to `max` of the modes, in printed order, each recorded as the positions it chose
// (its `chosen`, which the spell or ability keeps). With `repeat` a mode may be chosen more than once.
export const combos = (modes: Mode[], min: number, max: number, repeat = false): Mode[] => {
  const out: Mode[] = [];
  const grow = (picked: number[]) => {
    if (picked.length >= min && picked.length) {
      out.push({ ...picked.map(i => modes[i]).reduce((sum, mode) => both(sum, mode)), chosen: picked });
    }
    if (picked.length === max) {
      return;
    }
    const from = picked.length ? picked[picked.length - 1] + (repeat ? 0 : 1) : 0;
    for (let i = from; i < modes.length; i += 1) {
      grow([...picked, i]);
    }
  };
  grow([]);
  return out;
};
// A `picked` and an `ok` for a mode that may be chosen only once for this permanent, or once each turn with
// `perTurn`: the mode is spent once its trigger is put on the stack, even if that trigger is later countered.
export const notChosen = (key: string, perTurn = false): Pick<Mode, 'ok' | 'picked'> => ({
  ok: (game, self) => !self || !(perTurn ? self.used[`chose:${key}`] === game.turn : `chose:${key}` in self.used),
  picked: (game, self) => {
    if (self) {
      self.used[`chose:${key}`] = game.turn;
    }
  },
});

// Searches a library for up to `max` cards passing the test, then shuffles. The log names what was found only for
// a search that reveals it (searchRevealed); the opponent sees "a card" otherwise. CR 701.23b: a search for "a card"
// states no quality, so it has to find one when the library has any.
const searching =
  (reveal: boolean) =>
  (
    game: G,
    playerIndex: number,
    what: string,
    test: (cardDef: CardDef) => boolean,
    callback: (card: any) => void,
    max = 1,
    after?: () => void,
  ) => {
    const player = game.players[playerIndex];
    const found = player.library.filter((card: any) => test(def(card.name)));
    const opts = max === 1 ? [...new Map(found.map((card: any) => [card.name, card])).values()] : found;
    const least = /^a card\b(?! named)/.test(what) ? 1 : 0;
    game.emit('searched', { player: playerIndex });
    game.pickCards(
      playerIndex,
      `Search your library for ${what}: choose ${least ? 'one' : `up to ${max}, or nothing`}.`,
      opts,
      least,
      max,
      (cards: any[]) => {
        const find = () => {
          for (const card of cards) {
            game.take(card);
            game.event(`${player.name} searches their library and finds ${reveal ? card.name : 'a card'}.`);
            callback(card);
          }
        };
        // Cards that one search puts onto the battlefield enter at the same time.
        if (cards.length > 1) {
          game.together(find);
        } else {
          find();
        }
        game.shuffle(player.library);
        after?.();
      },
    );
  };
export const search = searching(false);
export const searchRevealed = searching(true);
// Mills n cards, then lets the player take a permanent card from among them.
export const millAndTake = (game: G, playerIndex: number, n: number) => {
  const player = game.players[playerIndex];
  const cards = game.mill(playerIndex, n);
  game.event(`${player.name} mills ${names(cards)}.`);
  game.pickCards(
    playerIndex,
    'You may put a permanent card from among the milled cards into your hand.',
    cards.filter((card: any) => isPermanent(def(card.name)) && player.graveyard.includes(card)),
    0,
    1,
    (list: any[]) => {
      for (const card of list) {
        game.move(card, 'hand');
      }
    },
  );
};

// ------------------------------------------------------------------ shared pieces for permanents

export const tokenFx = (text: string) => effectsOf(text)[0];
export const make = (game: G, ctx: Ctx, token: Effect, n = 1, extra: any = {}) =>
  game.exec({ ...token, n, ...extra }, ctx);
export const namedToken = (name: string, overrides: Partial<CardDef>) => {
  TOKENS[name] = { ...blank(name), token: true, ...overrides };
  return name;
};
// Creates one token of a named definition (TOKENS), with any other option of enter() in `extra`. Returns the first
// token made: replacements of token creation may make more of it, or other tokens beside it (see createTokens).
// The return is undefined while a player answers a question about those replacements, so an effect that does
// something to the token passes `afterEntering` in `extra`, which is called with every token as it enters.
export const createNamed = (game: G, playerIndex: number, name: string, extra: any = {}) =>
  game.createTokens(playerIndex, [{ name, n: 1, opts: extra }])[0];
// Replacements of token creation (Hooks.tokens) that the permanent's controller has: `times` as many of the tokens
// that pass the test, or those tokens plus one more of a named token when any of them passes it.
export const moreTokens = (cardDef: CardDef, times: number, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec))
      ? specs.map(spec => (test(game, spec) ? { ...spec, n: spec.n * times } : spec))
      : undefined;
};
// "The first time you would create one or more tokens each turn, you may instead create that many tokens that are
// copies of" the permanent `host` finds, while it finds one. The first token event of the turn is spent whether the
// player accepts or not.
// ponytail: the copies keep only whether the tokens would have entered tapped; counters the replaced tokens would
// have entered with are not carried over.
export const copiesInstead = (cardDef: CardDef, host: (game: G, source: any) => any) => {
  hooks(cardDef).tokensMay = 'Create that many tokens that are copies of it instead?';
  hooks(cardDef).tokens = (game, source, playerIndex, specs) => {
    const of = host(game, source);
    if (playerIndex !== source.ctrl || !of || game.players[playerIndex].stats.tokenEvents) {
      return undefined;
    }
    return [{ copyOf: of, n: specs.reduce((total, spec) => total + spec.n, 0), tapped: specs[0].tapped }];
  };
};
export const plusToken = (cardDef: CardDef, name: string, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec)) ? [...specs, { name, n: 1 }] : undefined;
};
// 'Equipped creature has "Whenever this creature attacks, ..."': the ability is the creature's own (see Boost.gains), so
// the creature's controller controls it, `ctx.source` is the creature, and `when` is asked about the creature.
export const bearerAttacks = (cardDef: CardDef, mode: Mode, when?: Trigger['when']) => {
  const name = namedToken(`"${cardDef.name}"`, { text: mode.text, triggers: [{ on: 'attacks', modes: [mode], when }] });
  cardDef.attach = { p: 0, t: 0, kws: [], ...cardDef.attach, gains: [name] };
};
// The Equipment of that name on the creature whose ability this is, for an ability that names the Equipment.
// Once the creature has left, it is the one that was attached to it as it left.
// ponytail: one that has been moved to another creature in the meantime is not found; remember which Equipment gave
// the ability if something can ever attach it at instant speed.
export const gearOf = (game: G, ctx: Ctx, cardDef: CardDef) => {
  const last = game.lki(ctx.source)?.attachments;
  return game.battlefield.find(
    (x: any) => (last ? last.includes(x.id) : x.attached === ctx.source) && game.nameOf(x) === cardDef.name,
  );
};
// "If one or more tokens would be created under your control, that many of these tokens are created instead", for the
// tokens that pass the test. How they would have entered (tapped, attacking, with counters) stays.
export const insteadTokens = (cardDef: CardDef, name: string, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec))
      ? specs.map(spec => {
          if (!test(game, spec)) {
            return spec;
          }
          const opts = { ...spec.opts, attachTo: undefined, perma: undefined };
          return { name, n: spec.n, tapped: spec.tapped, counters: spec.counters, opts };
        })
      : undefined;
};
export const ability = (
  cardDef: CardDef,
  text: string,
  cost: Omit<Activated['cost'], 'mana'> & { mana?: any },
  mode: Mode | Mode[],
  overrides: Partial<Activated> = {},
) =>
  cardDef.activated.push({
    cost: { ...cost, mana: typeof cost.mana === 'string' ? parseCost(cost.mana) : cost.mana },
    text,
    modes: [mode].flat(),
    ...overrides,
  });
// A choice made as the permanent enters, kept in its note: asked however it comes to enter, before it is on the
// battlefield, and asked of a permanent entering as a copy of this card too (see Zones.settle). `note` makes what is
// kept from the option chosen, which is its id without one.
export const noteAsEnters = (
  cardDef: CardDef,
  prompt: string,
  options: () => (string | { id: string; label: string })[],
  note: (picked: string) => any = picked => picked,
) => {
  hooks(cardDef).asEnters = (game, ctrl, enter) =>
    game.choose(
      ctrl,
      prompt,
      options().map(option => (typeof option === 'string' ? { id: option, label: option } : option)),
      1,
      1,
      ([picked]: string[]) => enter({ note: note(picked) }),
    );
};
// "{T}: Add n mana of any one color": the ability a player activates, and the same ability as a ManaUnit so automatic
// payment can use it too. `only` is what the mana may be spent on, as ManaUnit has it.
export const oneColorMana = (
  cardDef: CardDef,
  text: string,
  n: (game: G, permanent: any) => number,
  only?: (tags: string[]) => boolean,
) => {
  const colors = ['W', 'U', 'B', 'R', 'G'];
  cardDef.mana.push({ colors, oneColor: true, amount: n, ...(only && { only }) });
  ability(
    cardDef,
    text,
    { tap: true },
    makeMode(
      text.slice(text.indexOf(': ') + 2),
      [],
      fn((game, ctx) =>
        game.choose(
          ctx.ctrl,
          'Choose a color.',
          colors.map(color => ({ id: color, label: color })),
          1,
          1,
          ([color]: string[]) => {
            const self = game.perm(ctx.source);
            const out = Array.from({ length: self ? n(game, self) : 0 }, () => [color]);
            game.exec({ op: 'mana', out, ...(only && { only }) }, ctx);
          },
        ),
      ),
    ),
    { mana: true },
  );
};
export const zoneAb = (
  cardDef: CardDef,
  zone: 'hand' | 'graveyard',
  text: string,
  mana: string,
  card: 'discard' | 'exile' | 'bottom',
  mode: Mode,
  sorcery = false,
) => {
  cardDef.zoneAbs ??= [];
  cardDef.zoneAbs.push({
    zone,
    ab: { cost: { mana: parseCost(mana), card }, text, modes: [mode], sorcery },
  });
};
// The permanent loses all abilities for as long as it stays on the battlefield (use eot(permanent, { blank: true })
// for "until end of turn"). Each loss is an effect of its own with its own timestamp (CR 613.7), so an ability the
// permanent is given later stays and one it was given earlier goes. Returns the effect, for a loss that ends sooner.
export const loseAll = (permanent: any) => {
  const loss = { p: 0, t: 0, kws: [], blank: true };
  permanent.perma = [...(permanent.perma ?? []), loss];
  return loss;
};
// The permanent loses all abilities for as long as `source` stays on the battlefield. The loss is part of the
// source's static ability, so it has the source's timestamp, and what that ability gives the permanent stays.
export const blankWhile = (permanent: any, source: any) => {
  const loss: Partial<Boost> = loseAll(permanent);
  loss.ts = source.ts;
  (source.onLeave ??= []).push(() => {
    permanent.perma = permanent.perma?.filter((boost: any) => boost !== loss);
  });
};
// Cost: tap n untapped permanents you control that pass the test.
export const tapN = (n: number, what: string, test: (game: G, x: any) => boolean) => ({
  can: (game: G, _permanent: any, playerIndex: number) =>
    mine(game, playerIndex, x => !x.tapped && test(game, x)).length >= n,
  pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
    game.pickPerms(
      playerIndex,
      `Choose ${n} untapped ${what} you control to tap.`,
      mine(game, playerIndex, x => !x.tapped && test(game, x)),
      n,
      n,
      (permanents: any[]) => {
        for (const x of permanents) {
          game.tap(x);
        }
        next();
      },
    ),
});
// Cost: sacrifice one permanent you control that passes the test. What was sacrificed is remembered in `paid`.
export const sacOne = (what: string, test: (game: G, x: any, permanent: any) => boolean) => ({
  can: (game: G, permanent: any, playerIndex: number) =>
    mine(game, playerIndex, x => test(game, x, permanent) && game.canSacrifice(x)).length > 0,
  pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
    game.pickPerms(
      playerIndex,
      `Choose ${what} to sacrifice.`,
      mine(game, playerIndex, x => test(game, x, permanent) && game.canSacrifice(x)),
      1,
      1,
      ([x]: any[]) => {
        paid.subtypes = game.subtypes(x);
        game.sacrifice(x);
        next();
      },
    ),
});
export const yours = (_game: G, source: any, event: any) => event.player === source.ctrl;
export const lookAtHand = (game: G, me: number, then: (hand: any[]) => void) => {
  const opp = game.players[1 - me];
  show(game, me, `${opp.name}'s hand: ${names(opp.hand)}.`, () => then(opp.hand));
};
export const boost = (cardDef: CardDef, apply: (game: G, source: any, permanent: any) => any) => {
  const prev = cardDef.h?.boost;
  hooks(cardDef).boost = (game, source, permanent) => apply(game, source, permanent) || prev?.(game, source, permanent);
};
// What a "loses all abilities and is a ... with base power and toughness N/N" line makes the permanent, read from
// the line: its colours when it names any, its subtype, whether it is a creature and nothing else, its base power
// and toughness, its name, and the mana a quoted "{T}: Add {C}" gives it.
const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
export const becomesLine = (line: string) => {
  const what = line.match(/\b(?:is|becomes) an? (.+?) with base power and toughness (\d+)\/(\d+)/)!;
  const words = what[1].replace(/,/g, '').split(' ');
  const colors = words.filter(word => COLOR_WORDS[word]).map(word => COLOR_WORDS[word]);
  const mana = line.match(/"\{T\}: Add \{([WUBRGC])\}/)?.[1];
  return {
    colors: colors.length || words.includes('colorless') ? colors : undefined,
    sub: words.find(word => /^[A-Z]/.test(word))!,
    creature: words.includes('creature'),
    base: [+what[2], +what[3]] as [number, number],
    name: line.match(/ named ([^.(]+?)\.?(?: \(|$)/)?.[1],
    mana: mana ? [{ colors: [mana] }] : undefined,
  };
};
// An Aura whose enchanted creature loses all abilities and is what `line` says for as long as the Aura is on it.
// `keep` is what of its subtypes it keeps when the line takes away only its creature types.
// ponytail: as with blankWhile, the loss follows the Aura's first host; no card in the pool moves an Aura yet.
export const blankAura = (cardDef: CardDef, line: string, keep?: (game: G, permanent: any) => string[]) => {
  const change = becomesLine(line);
  hooks(cardDef).entering = (game, source) => {
    const host = game.perm(source.attached);
    if (host) {
      blankWhile(host, source);
    }
  };
  hooks(cardDef).types = (game, source, permanent) =>
    permanent.id === source.attached && {
      ...(change.creature ? { types: ['creature'] } : {}),
      subs: [...(keep?.(game, permanent) ?? []), change.sub],
      base: change.base,
    };
  if (change.colors || change.name) {
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && {
          ...(change.colors ? { colors: change.colors } : {}),
          ...(change.name ? { name: change.name } : {}),
        },
    );
  }
  if (change.mana) {
    hooks(cardDef).mana = (_game, source, permanent) => permanent.id === source.attached && change.mana;
  }
};
export const hit = (game: G, src: any, to: any, n: number) => game.damagePerm(to, n, game.kws(src), src.ctrl, src);
export const after = (row: string) => row.slice(row.indexOf(': ') + 2);
// "Your maximum hand size is N" (CR 402.2), for the permanent's controller.
export const maxHandSize = (cardDef: CardDef, n: number) => {
  hooks(cardDef).handSize = (_game, source, playerIndex) => (playerIndex === source.ctrl ? n - 7 : 0);
};
// "At the beginning of your end step, if you have fewer than N cards in hand, draw cards equal to the difference",
// whose condition is asked again as it resolves.
export const drawUpTo = (cardDef: CardDef, n: number, text: string) =>
  trig(
    cardDef,
    'endStep',
    makeMode(
      text,
      [],
      fn((game, ctx) => game.draw(ctx.ctrl, Math.max(0, n - game.players[ctx.ctrl].hand.length))),
    ),
    { when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].hand.length < n },
  );

// ------------------------------------------------------------------ capabilities shared by every set

// "Whenever you expend N": triggers when the mana its controller has spent this turn reaches N.
export const expend = (cardDef: CardDef, n: number, mode: Mode | Mode[]) =>
  cardDef.triggers.push(expends(n, [mode].flat()));
// A triggered ability of the card that works while it is in a graveyard. `self` is { card, ctrl } there, and the
// effect finds the card as ctx.ev.card; game.same(ctx.ev.ref) says whether it is still that object in the graveyard.
export const fromGraveyard = (cardDef: CardDef, on: string, mode: Mode | Mode[], when: Trigger['when']) => {
  cardDef.gyTrigs ??= [];
  cardDef.gyTrigs.push({ on, modes: [mode].flat(), when });
};
// "Any number of target ...": `max` optional slots of one group, so nothing can be chosen twice.
export const anyNumber = (spec: TargetSpec, max = 6, group = 'any'): TargetSpec[] =>
  Array.from({ length: max }, () => ({ ...spec, optional: true, group }));
// "X target ..." and "up to X target ...": spread into a mode, it gives the mode as many slots like its first target
// as the X its spell or ability is cast or activated with (see Mode's `slots`). "Any number of target ..." with no
// limit is `slots: 'candidates'`.
export const xSlots: Pick<Mode, 'slots' | 'slotsFromX'> = {
  slots: (_game, _self, _ctrl, _event, x) => x ?? 0,
  slotsFromX: true,
};
// The different permanents among a resolving spell's or ability's targets.
export const targetPerms = (game: G, ctx: Ctx): any[] =>
  [...new Set<string>(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
// Exiles the permanents and returns the cards to the battlefield under their owners' control at the beginning of
// the next end step, `tapped` or not. A token exiled this way ceases to exist, and a card that has left exile in the
// meantime stays where it is.
export const exileUntilEnd = (game: G, ctx: Ctx, perms: any[], text: string, tapped = false) => {
  const refs: any[] = [];
  for (const permanent of perms) {
    const { card, token } = permanent;
    game.leave(permanent, 'exile');
    const ref = !token && game.ref(card);
    if (ref?.zone === 'exile') {
      refs.push(ref);
    }
  }
  if (!refs.length) {
    return;
  }
  game.later(ctx.ctrl, ctx.name, text, () => {
    const back = refs.filter(ref => game.same(ref) && game.take(ref.card));
    game.enterAll(back.map(({ card }) => ({ card, ctrl: card.owner, tapped })));
  });
};
// A mode whose amount its controller divides among the targets; the effects marked `divided` deal out the shares.
export const divided = (text: string, n: number | string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({
  text,
  targets,
  divide: n,
  effects: effects.map(effect => ({ ...effect, divided: true })),
});
// Its controller may cast spells that pass the test from the top of their library (and, with `lands`, play lands).
export const topOfLibrary = (cardDef: CardDef, test: (top: CardDef) => boolean, terms: any = {}) => {
  flag(cardDef, 'lookTop');
  hooks(cardDef).permit = (game, _source, playerIndex) => {
    const { library } = game.players[playerIndex];
    const top = library[0];
    return top && test(def(top.name)) ? [{ c: top, zone: library, ...terms }] : [];
  };
};
// Its controller may cast spells that pass the test from their hand without paying their mana costs.
export const freeFromHand = (cardDef: CardDef, test: (held: CardDef) => boolean) => {
  hooks(cardDef).permit = (game, _source, playerIndex) =>
    game.players[playerIndex].hand
      .filter((card: any) => test(def(card.name)))
      .map((card: any) => ({ c: card, zone: game.players[playerIndex].hand, free: true, spellOnly: true }));
};
// Cost: sacrifice any number of permanents that pass the test is `cardDef.addSacAny`; these two are the others.
// Cost: exile n cards from your graveyard.
export const exileFromGraveyard = (n: number, test: (cardDef: CardDef) => boolean = () => true) => ({
  can: (game: G, _held: any, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => test(def(card.name))).length >= n,
  pay: (game: G, _held: any, playerIndex: number, paid: any, next: () => void) =>
    game.pickCards(
      playerIndex,
      `Exile ${n} card(s) from your graveyard as a cost.`,
      game.players[playerIndex].graveyard.filter((card: any) => test(def(card.name))),
      n,
      n,
      (cards: any[]) => {
        paid.exiled = cards;
        for (const card of cards) {
          game.move(card, 'exile');
        }
        next();
      },
    ),
});
// Either of two costs, as forage is: the player is asked which when both can be paid, and `paid.either` remembers
// the answer, 0 for the first cost and 1 for the second, for a spell that cares which was paid.
export const eitherCost = (first: any, second: any, prompt: string) => ({
  can: (game: G, held: any, playerIndex: number, x?: number) =>
    first.can(game, held, playerIndex, x) || second.can(game, held, playerIndex, x),
  pay: (game: G, held: any, playerIndex: number, paid: any, next: () => void) => {
    const payWith = (i: number) => {
      paid.either = i;
      [first, second][i].pay(game, held, playerIndex, paid, next);
    };
    const able = [0, 1].filter(i => [first, second][i].can(game, held, playerIndex, paid.x));
    if (able.length === 1) {
      payWith(able[0]);
    } else {
      game.may(
        playerIndex,
        prompt,
        () => payWith(0),
        () => payWith(1),
      );
    }
  },
});
// Every one of these costs, paid in order: "by paying 2 life and sacrificing an artifact or creature".
export const bothCosts = (...costs: any[]) => ({
  can: (game: G, held: any, playerIndex: number, x?: number) =>
    costs.every(cost => cost.can(game, held, playerIndex, x)),
  pay: (game: G, held: any, playerIndex: number, paid: any, next: () => void) =>
    costs.reduceRight<() => void>((rest, cost) => () => cost.pay(game, held, playerIndex, paid, rest), next)(),
});
// Cost: mana paid as part of an additional cost, as the "pay {2}" of "sacrifice a creature or pay {2}" is. It is
// paid from the sources left once the spell's own mana is paid, and the engine checks that both can be paid. `tags`
// are the spend tags of what it pays for (see spendTags and abilityTag in actions.ts), so mana restricted to that
// may pay it; without them only mana with no restriction that excludes plain payments does.
export const manaCost = (text: string, tags?: string) => {
  const cost = parseCost(text);
  return {
    can: (game: G, _held: any, playerIndex: number) => !!game.plan(playerIndex, cost, 0, [], tags),
    pay: (game: G, _held: any, playerIndex: number, _paid: any, next: () => void) => {
      game.pay(playerIndex, game.plan(playerIndex, cost, 0, [], tags));
      game.event(`${game.pname(playerIndex)} pays ${text}.`);
      next();
    },
  };
};
// Cost: pay X life, where X is what the player chose for the spell or ability and sent as "x". A spell whose only
// X is this one sets `xExtra` on its card.
export const lifeX = {
  can: (game: G, _held: any, playerIndex: number, x?: number) => game.players[playerIndex].life >= (x ?? 0),
  pay: (game: G, _held: any, playerIndex: number, paid: any, next: () => void) => {
    game.payLife(playerIndex, paid.x ?? 0);
    next();
  },
};
// Cost: exert the permanent whose ability this is (CR 701.39), so it won't untap during its controller's next
// untap step.
export const exertCost = {
  can: () => true,
  pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
    game.exert(permanent);
    next();
  },
};

// The mana spent to cast a spell, from its stack item or, for a permanent, from how it was cast: the amount, and
// the number of different colours ("converge"). A copy and a spell cast without paying its mana cost spent none.
export const manaSpent = (spent?: string[]) => spent?.length ?? 0;
// The mana value of a spell on the stack, which counts its X as the number chosen.
export const spellMv = (item: any, spellDef: CardDef) => stackMv(spellDef, item.x);
export const colorsSpent = (spent?: string[]) => new Set((spent ?? []).filter(color => color !== 'C')).size;
// How many mana of one colour were spent: "if {U}{U} was spent to cast it" is `spentOf(permanent.cast?.spent, 'U') >= 2`.
export const spentOf = (spent: string[] | undefined, color: string) =>
  (spent ?? []).filter(paid => paid === color).length;

// CR 702.74: evoke. The card may be cast from hand for `cost` instead of its mana cost, and when it enters, if that
// cost was paid, its controller sacrifices it. The sacrifice is an ordinary trigger, ordered with its others.
export const evoke = (cardDef: CardDef, cost: string) => {
  cardDef.alt = { cost: parseCost(cost), text: `${cost} (evoke)` };
  cardDef.triggers.push({
    on: 'etb',
    when: (_game, permanent, event) => event.perm === permanent && !!permanent.cast?.alt,
    modes: [
      makeMode(
        'Evoke: sacrifice it.',
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            game.sacrifice(permanent);
          }
        }),
      ),
    ],
  });
};

// CR 702.101: extort, as a triggered ability of the card. It shows the card's own Extort line, found by its first
// word, so a card that grants extort passes the text it wants shown instead.
export const extort = (
  cardDef: CardDef,
  text = cardDef.text.split('\n').find(line => line.startsWith('Extort')) ?? '',
) =>
  trig(
    cardDef,
    'cast',
    makeMode(text, [], {
      op: 'ifDo',
      may: true,
      text,
      cost: { mana: parseCost('{W/B}') },
      after: makeMode(
        text,
        [],
        fn((game, ctx) => {
          // The opponent loses 1 life, and the life gained is what they actually lost.
          const opponent = game.players[1 - ctx.ctrl];
          const before = opponent.life;
          game.life(1 - ctx.ctrl, -1);
          if (before > opponent.life) {
            game.life(ctx.ctrl, before - opponent.life);
          }
        }),
      ),
    }),
  );

// CR 702.128: embalm with this mana cost, an ability of a card in a graveyard. A card with its own embalm adds it
// with cardDef.zoneAbs.push({ zone: 'graveyard', ab: embalm(...) }), and an effect that gives embalm to a card for a
// while passes it to game.giveCardAbility. The token is a copy of the card, white, a Zombie as well, and with no mana cost.
export const embalm = (mana: string, text = `Embalm ${mana}`): Activated => ({
  cost: { mana: parseCost(mana), card: 'exile' },
  text,
  sorcery: true,
  modes: [
    makeMode(
      text,
      [],
      fn((game, ctx) => {
        const card = ctx.paid?.card;
        if (!card) {
          return;
        }
        game.copyToken(card.name, ctx.ctrl, {
          except: { colors: ['W'], manaCost: '', cost: parseCost(''), mv: 0, also: { subtypes: ['Zombie'] } },
        });
      }),
    ),
  ],
});

// CR 702.176: impending N. The card may be cast for `cost` instead of its mana cost, from any zone a permission that
// does not set the cost lets it be cast from; then it enters with N time counters, is not a creature while it has
// one, and loses one at the beginning of its controller's end step. Call it after any hand-written `entering` or
// `types` hook of the card, which it keeps and adds to.
// ponytail: while it is not a creature it has no subtypes, which assumes its subtypes are all creature types, as
// every impending card's are.
export const impending = (cardDef: CardDef, n: number, cost: string) => {
  cardDef.alt = { cost: parseCost(cost), text: `${cost} (impending ${n})` };
  const waiting = (permanent: any) => !!permanent.cast?.alt && (permanent.counters.time ?? 0) > 0;
  const entering = cardDef.h?.entering;
  hooks(cardDef).entering = (game, permanent) => {
    if (permanent.cast?.alt) {
      game.putCounters(permanent, 'time', n);
    }
    entering?.(game, permanent);
  };
  const types = cardDef.h?.types;
  hooks(cardDef).types = (game, source, permanent) =>
    (permanent === source &&
      waiting(permanent) && { types: cardDef.types.filter(type => type !== 'creature'), subs: [] }) ||
    types?.(game, source, permanent);
  cardDef.triggers.push({
    on: 'endStep',
    when: (_game, permanent, event) => event.player === permanent.ctrl && waiting(permanent),
    modes: [
      makeMode(
        'Impending: remove a time counter from it.',
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (!permanent || !waiting(permanent)) {
            return;
          }
          permanent.counters.time -= 1;
          game.event(`${game.label(permanent)} has ${permanent.counters.time} time counter(s).`);
        }),
      ),
    ],
  });
};

// Restrictions and records added for hand-written cards; the README's hook section describes each.

// A restriction's `until` for an effect that lasts until end of turn.
export const thisTurn = (game: G) => {
  const { turn } = game;
  return (inner: G) => inner.turn !== turn;
};
// An `until` that is true once the step named has begun again: during a turn of that player, or of anyone without
// one. "Until your next end step" is untilStep(game, 'end', you), "until your next turn" untilStep(game, 'untap',
// you) and "until the next end step" untilStep(game, 'end'). A step that has begun already does not count.
export const untilStep = (game: G, step: string, playerIndex?: number) => {
  const key = `${playerIndex ?? 'any'}:${step}`;
  const seen = game.begun[key] ?? 0;
  return (inner: G) => (inner.begun[key] ?? 0) > seen;
};
// "Until end of turn", for a copy effect: over as the cleanup step begins, as this turn ends at the latest.
export const endOfTurn = (game: G) => {
  const { turn } = game;
  return (inner: G) => inner.turn !== turn || inner.step === 'cleanup';
};
// An `until` or `ends` for "for as long as you control it": true from the moment the permanent leaves the
// battlefield or its controller changes, even when control comes back, and for good after that.
export const lostControl = (game: G, permanent: any) => {
  const { ctrl } = permanent;
  const changes = permanent.ctrlChanges ?? 0;
  let over = !game.here(permanent);
  return (inner: G) => {
    over ||= !inner.here(permanent) || permanent.ctrl !== ctrl || (permanent.ctrlChanges ?? 0) !== changes;
    return over;
  };
};

// Whether a player has descended this turn (a permanent card was put into their graveyard from anywhere), and how
// many times (CR 700.11).
export const descendCount = (game: G, playerIndex: number) =>
  game.putIntoGraveyard(playerIndex).filter((record: any) => isPermanent(def(record.card.name))).length;
export const descended = (game: G, playerIndex: number) => descendCount(game, playerIndex) > 0;
