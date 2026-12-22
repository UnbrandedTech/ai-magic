// Suspect (CR 701.60): a suspected creature has menace and can't block, for as long as it stays on the battlefield
// or until something says it is no longer suspected.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

type Game = any;

export const isSuspected = (permanent: Perm) => !!(permanent as any).suspected;

/**
 * An Aura with this flag stops the permanent it enchants becoming suspected.
 */
export const ALIBI = 'cantBeSuspected';

export function suspectIt(game: Game, permanent?: Perm) {
  if (!permanent || isSuspected(permanent) || !game.here(permanent)) {
    return;
  }
  if (game.flagged(ALIBI).some((source: Perm) => source.attached === permanent.id)) {
    return;
  }
  (permanent as any).suspected = game.stamp(); // when, for a later loss of all abilities (CR 613.7)
  game.event(`${game.label(permanent)} is suspected.`);
}

export function clearSuspicion(game: Game, permanent: Perm) {
  if (!isSuspected(permanent)) {
    return;
  }
  delete (permanent as any).suspected;
  game.event(`${game.label(permanent)} is no longer suspected.`);
}

export const suspect: Mechanic = {
  name: 'suspect',
  uses: cardDef => /suspect/i.test(cardDef.text),
  keywords(_game, permanent, _cardDef, out, lost) {
    if (!isSuspected(permanent) || (permanent as any).suspected < lost) {
      return;
    }
    out.add('menace');
    out.add("can't block");
  },
};
