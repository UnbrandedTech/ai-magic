// Storied: while a player controls a permanent with storied and three or more permanents that are artifacts,
// legendary or Sagas, that player gets an enduring story, which they keep for the rest of the game.
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'storied';
export const storiedCard = (cardDef: { flags?: string[] }) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

const earned = (game: any, playerIndex: number) =>
  game.has(playerIndex, FLAG) > 0 &&
  game.battlefield.filter(
    (permanent: any) =>
      permanent.ctrl === playerIndex &&
      !game.hasType(permanent, 'emblem') &&
      (game.hasType(permanent, 'artifact') ||
        (game.defOf(permanent).legendary && !permanent.nonLegend) ||
        game.subtypes(permanent).includes('Saga')),
  ).length >= 3;

/**
 * Whether the player has an enduring story. It is kept on the player once earned, and it is earned the moment the
 * condition holds, so this both asks and remembers.
 */
export const enduring = (game: any, playerIndex: number): boolean => {
  const player = game.players[playerIndex];
  if (!player.story && earned(game, playerIndex)) {
    player.story = true;
  }
  return !!player.story;
};

export const storied: Mechanic = {
  name: FLAG,
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  sba(game, permanent) {
    const player = game.players[permanent.ctrl];
    if (!player.told && enduring(game, permanent.ctrl)) {
      player.told = true;
      game.event(`${player.name} has an enduring story for the rest of the game.`);
    }
    return false;
  },
};
