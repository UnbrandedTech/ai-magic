/**
 * Modes chosen together, modes that may be chosen once, and modes whose amount is divided among their targets.
 *
 * @module
 */
import type { Effect, Mode, TargetSpec } from '../../cards.ts';
import { fn } from './define.ts';

/**
 * Two modes chosen together become one mode; the second mode's target numbers shift past the first's.
 */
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

/**
 * Every two different modes chosen together as one mode, for "choose two". Each records the positions it chose as
 * its `chosen`.
 */
export const pairs = (modes: Mode[]) =>
  modes.flatMap((mode, i) =>
    modes.slice(i + 1).map(second => ({ ...both(mode, second), chosen: [i, modes.indexOf(second)] })),
  );

/**
 * Every way to choose from `min` to `max` of the modes, in printed order, each recorded as the positions it chose
 * (its `chosen`, which the spell or ability keeps). With `repeat` a mode may be chosen more than once.
 */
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

/**
 * A `picked` and an `ok` for a mode that may be chosen only once for this permanent, or once each turn with
 * `perTurn`: the mode is spent once its trigger is put on the stack, even if that trigger is later countered.
 */
export const notChosen = (key: string, perTurn = false): Pick<Mode, 'ok' | 'picked'> => ({
  ok: (game, self) => !self || !(perTurn ? self.used[`chose:${key}`] === game.turn : `chose:${key}` in self.used),
  picked: (game, self) => {
    if (self) {
      self.used[`chose:${key}`] = game.turn;
    }
  },
});

/**
 * A mode whose amount its controller divides among the targets; the effects marked `divided` deal out the shares.
 */
export const divided = (text: string, n: number | string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({
  text,
  targets,
  divide: n,
  effects: effects.map(effect => ({ ...effect, divided: true })),
});
