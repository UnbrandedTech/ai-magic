// Celebration: an ability word for abilities that ask whether two or more nonland permanents entered the
// battlefield under your control this turn. The mechanic keeps that count for each player.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'celebration';
const STAT = 'nonlandEntered';

export const withCelebration = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
export const celebrating = (game: any, playerIndex: number) => (game.players[playerIndex].stats[STAT] ?? 0) >= 2;

export const celebration: Mechanic = {
  name: 'celebration',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  entering(game, permanent) {
    if (!game.hasType(permanent, 'land')) {
      game.bump(permanent.ctrl, STAT);
    }
  },
};
