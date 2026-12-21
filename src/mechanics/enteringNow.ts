// For abilities that care which permanent's entering made a triggered ability trigger ("If a land or Bird you
// control entering the battlefield causes a triggered ability to trigger, it triggers an additional time"). The
// triggers of an entering permanent are put on the queue while it enters, so the mechanic remembers which
// permanent is entering from the moment it starts until its enters triggers have been queued.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'enteringNow';
export const withEnteringNow = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
// The permanent whose entering the game is in the middle of, if it is.
export const enteringNow = (game: any) => game.enteringNow?.at(-1);

export const enteringNowMechanic: Mechanic = {
  name: 'entering now',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  entering(game, permanent) {
    game.enteringNow ??= [];
    game.enteringNow.push(permanent);
  },
  entered(game, permanent) {
    game.enteringNow = (game.enteringNow ?? []).filter((other: any) => other !== permanent);
  },
};
