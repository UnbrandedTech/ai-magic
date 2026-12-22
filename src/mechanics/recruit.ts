// Recruit, a keyword action: the player draws a card, then discards a card, and gets a 1/1 white Human Soldier
// creature token when the discarded card was not a land.
import { def, type Effect, tokenName } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'recruit';
export const soldier = () => tokenName('Human Soldier', 1, 1, ['W'], ['Human', 'Soldier'], false, []);

export const recruitNow = (game: any, playerIndex: number) => {
  const player = game.players[playerIndex];
  game.draw(playerIndex, 1);
  game.event(`${player.name} recruits.`);
  game.pickCards(playerIndex, 'Recruit: discard a card.', player.hand, 1, 1, ([card]: any[]) => {
    if (!card) {
      return;
    }
    game.discardCards(playerIndex, [card]);
    if (!def(card.name).types.includes('land')) {
      game.createTokens(playerIndex, [{ name: soldier(), n: 1 }]);
    }
  });
};

/**
 * The effect a card's ability uses to recruit; the card is marked with recruitCard so the mechanic is switched on.
 */
export const recruitFx: Effect = { op: FLAG };
export const recruitCard = (cardDef: { flags?: string[] }) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const recruit: Mechanic = {
  name: FLAG,
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  ops: { [FLAG]: (game, _effect, ctx) => recruitNow(game, ctx.ctrl) },
};
