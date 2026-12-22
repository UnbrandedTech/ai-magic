/**
 * How long an effect lasts: each of these makes the `until` of a restriction, a rule or a control effect. The
 * README's section on hand-written cards describes what takes one.
 *
 * @module
 */
import type { G } from './define.ts';

/**
 * A restriction's `until` for an effect that lasts until end of turn.
 */
export const thisTurn = (game: G) => {
  const { turn } = game;
  return (inner: G) => inner.turn !== turn;
};

/**
 * An `until` that is true once the step named has begun again: during a turn of that player, or of anyone without
 * one. "Until your next end step" is untilStep(game, 'end', you), "until your next turn" untilStep(game, 'untap',
 * you) and "until the next end step" untilStep(game, 'end'). A step that has begun already does not count.
 */
export const untilStep = (game: G, step: string, playerIndex?: number) => {
  const key = `${playerIndex ?? 'any'}:${step}`;
  const seen = game.begun[key] ?? 0;
  return (inner: G) => (inner.begun[key] ?? 0) > seen;
};

/**
 * "Until end of turn", for a copy effect: over as the cleanup step begins, as this turn ends at the latest.
 */
export const endOfTurn = (game: G) => {
  const { turn } = game;
  return (inner: G) => inner.turn !== turn || inner.step === 'cleanup';
};

/**
 * An `until` or `ends` for "for as long as you control it": true from the moment the permanent leaves the
 * battlefield or its controller changes, even when control comes back, and for good after that.
 */
export const lostControl = (game: G, permanent: any) => {
  const { ctrl } = permanent;
  const changes = permanent.ctrlChanges ?? 0;
  let over = !game.here(permanent);
  return (inner: G) => {
    over ||= !inner.here(permanent) || permanent.ctrl !== ctrl || (permanent.ctrlChanges ?? 0) !== changes;
    return over;
  };
};

/**
 * An `until` for "until the end of your next turn".
 */
export const endOfNextTurn = (game: G, playerIndex: number) => {
  const next = (game.players[playerIndex].turns ?? 0) + 1;
  return (inner: G) => {
    const turns = inner.players[playerIndex].turns ?? 0;
    return turns > next || (turns === next && (inner.active !== playerIndex || inner.step === 'cleanup'));
  };
};
