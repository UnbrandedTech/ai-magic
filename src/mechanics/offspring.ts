// Offspring: an optional extra cost paid as the creature is cast. If it was paid, the creature brings a 1/1 token
// copy of itself when it enters. The extra cost rides on the engine's kicker, so a cast with "kicked" paid it.
import { type CardDef, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'offspring';

/**
 * Marks a card as having offspring with this cost.
 */
export const withOffspring = (cardDef: CardDef, cost: string) => {
  cardDef.kicker = { mana: parseCost(cost), text: `${cost} (offspring)` };
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const offspring: Mechanic = {
  name: 'offspring',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  entered(game, permanent, cardDef) {
    if (!cardDef.flags?.includes(FLAG) || !permanent.cast?.kicked) {
      return;
    }
    const name = permanent.as ?? permanent.card.name;
    const { ctrl } = permanent;
    game.stackFnLater(
      ctrl,
      cardDef.name,
      'Its offspring cost was paid: create a 1/1 token that is a copy of it.',
      () => {
        game.copyToken(name, ctrl, {}, (token: any) => {
          token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: [], base: [1, 1] }];
        });
      },
      permanent.id,
    );
  },
};
