// Disappear: an ability word for abilities that ask whether a permanent left the battlefield under your control
// this turn. Nothing in the engine counts that, so while a card with the word is in the game every permanent that
// enters is given a note to leave behind, and the count lives in the player's turn statistics.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'disappear';
export const withDisappear = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * Whether a permanent left the battlefield under this player's control this turn.
 */
export const disappeared = (game: any, playerIndex: number) => !!game.players[playerIndex].stats.leftBattlefield;

export const disappear: Mechanic = {
  name: 'disappear',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // ponytail: a permanent already on the battlefield when the first disappear card joins the game mid-way (as a
  // token copy, say) is not counted. Decks and sideboards switch the mechanic on before the first turn.
  entering(game, permanent) {
    permanent.onLeave = [...(permanent.onLeave ?? []), () => game.bump(permanent.ctrl, 'leftBattlefield')];
  },
};
