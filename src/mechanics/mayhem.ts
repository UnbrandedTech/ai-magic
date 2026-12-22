// Mayhem: a card with it may be cast from its owner's graveyard for its mayhem cost, or played from there if it
// is a land, during a turn in which it was discarded. The usual timing rules apply.
import { type CardDef, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card } from '../engine/types.ts';

const FLAG = 'mayhem';

/**
 * Marks a card as having mayhem. A land has no mayhem cost and is played, not cast.
 * ponytail: the card learns of its discard from the engine's "discarded" event, which game.discardCards sends.
 * Effects that move a card from hand to graveyard by other means (the rummage op, a discard paid as a cost) do
 * not send it, so mayhem does not see those discards; route them through discardCards and it will.
 */
export const withMayhem = (cardDef: CardDef, cost?: string) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  const before = cardDef.h?.onCast;
  cardDef.h ??= {};
  cardDef.h.onCast = (game, item) => {
    before?.(game, item);
    // The permission is used up by the cast, so the record of the discard is what says the mayhem cost was paid.
    if (item.from === 'graveyard' && game.mayhem?.[item.card.id] === game.turn) {
      item.mayhem = true;
    }
    if (game.mayhem) {
      delete game.mayhem[item.card.id];
    }
  };
  (cardDef.gyTrigs ??= []).push({
    on: 'discarded',
    modes: [],
    // Never triggers: this only watches for the card's own discard and hands out the permission for the turn.
    when: (game, self: { card: Card }, event) => {
      if (event.card !== self.card) {
        return false;
      }
      game.mayhem ??= {};
      game.mayhem[self.card.id] = game.turn;
      game.grant(self.card, {
        by: self.card.owner,
        zone: 'graveyard',
        until: game.turn,
        ...(cost ? { cost: parseCost(cost), spellOnly: true } : { landOnly: true }),
      });
      return false;
    },
  });
};
/**
 * Whether this spell's mayhem cost was paid.
 */
export const mayhemPaid = (ctx: any): boolean => !!ctx.item?.mayhem;
/**
 * Whether this land card was discarded this turn, which is when mayhem lets it be played from the graveyard.
 */
export const mayhemTurn = (game: any, card: Card): boolean => game.mayhem?.[card.id] === game.turn;

export const mayhem: Mechanic = {
  name: 'mayhem',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
};
