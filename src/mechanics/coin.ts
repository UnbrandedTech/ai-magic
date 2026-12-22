// Coin flips (CR 705). Every card that flips a coin calls flipCoins, so that a permanent with the two-headed coin
// flag is honoured: the first time its controller flips one or more coins in a turn, all of those flips are won.
import type { Mechanic } from '../engine/mechanics.ts';

export const TWO_HEADED = 'twoHeadedCoin';

/**
 * Flips n coins for a player and says which of them were won.
 */
export const flipCoins = (game: any, playerIndex: number, n: number): boolean[] => {
  const first = !game.players[playerIndex].stats.flips;
  const fixed = first && game.flagged(TWO_HEADED).some((permanent: any) => permanent.ctrl === playerIndex);
  game.bump(playerIndex, 'flips', n);
  const won = Array.from({ length: n }, () => fixed || game.rng() < 0.5);
  game.event(`${game.pname(playerIndex)} flips ${n} coin(s) and wins ${won.filter(Boolean).length}.`);
  return won;
};

export const coin: Mechanic = {
  name: 'coin',
  uses: cardDef => !!cardDef.flags?.includes(TWO_HEADED),
};
