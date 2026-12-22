/**
 * What a spell or ability may target: permanents, cards in graveyards, and spells and abilities on the stack.
 *
 * @module
 */
import type { CardDef, Effect, Filter, Mode, TargetSpec } from '../../cards.ts';
import { def, parseFilter } from '../../cards.ts';
import type { Ctx, G } from './define.ts';
import { fn, hooks } from './define.ts';

/**
 * Reads the words a card uses for a kind of permanent, such as "creature you control", into a Filter. Throws when
 * the words are not ones the compiler knows.
 */
export const filterOf = (text: string): Filter => {
  const filter = parseFilter(text);
  if (!filter) {
    throw new Error(`hand-written card: bad filter "${text}"`);
  }
  return filter;
};

/**
 * A target on the battlefield, described in the words a card uses.
 *
 * @param text for example 'creature', 'creature you control' or 'other nonland permanent an opponent controls'
 * @param overrides other fields of the TargetSpec, such as `optional: true` for "up to one target"
 */
export const battlefield = (text: string, overrides: Partial<TargetSpec> = {}): TargetSpec => ({
  zone: 'bf',
  filter: filterOf(text),
  ...overrides,
});

/**
 * A target opponent.
 */
export const OPP: TargetSpec = { zone: 'opp' };

/**
 * A target chosen from cards in graveyards that pass a test.
 */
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

/**
 * Permanents to target that pass a test the filter words cannot express. The engine still leaves out those that
 * cannot be targeted (hexproof, protection, shroud), as it does for every pick.
 */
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

/**
 * A target spell or ability on the stack that passes the test. `desc` is what the players are shown.
 */
export const onStack = (desc: string, test: (item: any, ctrl: number) => boolean): TargetSpec => ({
  zone: 'stack',
  desc,
  pick: (game, ctrl) => game.stack.filter((item: any) => test(item, ctrl)).map((item: any) => item.id),
});

/**
 * A spell or ability on the stack with a single target, for effects that change the target of one (CR 115.7a).
 */
export const singleTarget = (desc = 'a spell or ability with a single target'): TargetSpec =>
  onStack(desc, item => new Set(item.targets.filter(Boolean)).size === 1);

/**
 * The spell or ability on the stack that target `slot` of a resolving spell or ability is.
 */
export const stackTarget = (game: G, ctx: Ctx, slot = 0) =>
  game.stack.find((item: any) => item.id === ctx.targets[slot]);

/**
 * Changes the single target of the spell or ability that target `slot` is (see retarget in effects.ts).
 */
export const retargetFx = (slot = 0): Effect =>
  fn((game, ctx) => {
    const item = stackTarget(game, ctx, slot);
    if (item) {
      game.retarget(item, ctx.ctrl, { single: true });
    }
  });

/**
 * Copies the spell or ability that target `slot` is, `times` times; its controller may choose new targets for each
 * copy.
 */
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

/**
 * "Any number of target ...": `max` optional slots of one group, so nothing can be chosen twice.
 */
export const anyNumber = (spec: TargetSpec, max = 6, group = 'any'): TargetSpec[] =>
  Array.from({ length: max }, () => ({ ...spec, optional: true, group }));

/**
 * "X target ..." and "up to X target ...": spread into a mode, it gives the mode as many slots like its first target
 * as the X its spell or ability is cast or activated with (see Mode's `slots`). "Any number of target ..." with no
 * limit is `slots: 'candidates'`.
 */
export const xSlots: Pick<Mode, 'slots' | 'slotsFromX'> = {
  slots: (_game, _self, _ctrl, _event, x) => x ?? 0,
  slotsFromX: true,
};

/**
 * The different permanents among a resolving spell's or ability's targets.
 */
export const targetPerms = (game: G, ctx: Ctx): any[] =>
  [...new Set<string>(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);

/**
 * The targets of the card's spell or ability must all be different.
 */
export const distinct = (cardDef: CardDef) => {
  const prev = hooks(cardDef).check;
  hooks(cardDef).check = (game, playerIndex, choice) => {
    const chosen = choice.targets.filter(Boolean);
    if (new Set(chosen).size !== chosen.length) {
      return 'Each target must be different.';
    }
    return prev?.(game, playerIndex, choice) ?? null;
  };
};
