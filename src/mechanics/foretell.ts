// Foretell (CR 702.143): any time its owner has priority during their own turn, they may pay {2} and exile the card
// from their hand face down, a special action. On a later turn they may cast it from exile for its foretell cost.
// The cast is an ordinary permission (a grant with the foretell cost), so it is listed with the other casts.
import { type CardDef, type Cost, def, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, costText, err } from '../engine/types.ts';

const FLAG = 'foretell';
const COSTS = new WeakMap<CardDef, Cost>();
const PRICE = parseCost('{2}');

/**
 * Marks a card as having foretell with this cost.
 */
export const withForetell = (cardDef: CardDef, cost: string) => {
  COSTS.set(cardDef, parseCost(cost));
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

const foretellable = (game: any, playerIndex: number) =>
  game.active === playerIndex && !game.pending
    ? (game.players[playerIndex].hand as Card[]).filter(card => COSTS.has(def(card.name)))
    : [];

export const foretell: Mechanic = {
  name: 'foretell',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  legalKey: 'foretell',

  legal(game, playerIndex, out) {
    if (!game.plan(playerIndex, PRICE)) {
      return;
    }
    for (const card of foretellable(game, playerIndex)) {
      out.foretell.push({
        card: card.id,
        name: card.name,
        cost: costText(PRICE),
        castFor: costText(COSTS.get(def(card.name))!),
      });
    }
  },

  actions: {
    foretell(game, playerIndex, action) {
      const card = foretellable(game, playerIndex).find(
        entry => entry.id === action.card || entry.name === action.card,
      );
      if (!card) {
        throw err('no_foretell', 'You may foretell only a card with foretell in your hand, during your own turn.');
      }
      const plan = game.plan(playerIndex, PRICE);
      if (!plan) {
        throw err('insufficient_mana', `You cannot pay ${costText(PRICE)} to foretell ${card.name}.`);
      }
      game.pay(playerIndex, plan);
      game.exileFaceDown([card], [playerIndex]);
      game.event(`${game.pname(playerIndex)} pays ${costText(PRICE)} and foretells a card.`);
      const ref = game.ref(card);
      const { turn } = game;
      game.grant(card, {
        by: playerIndex,
        zone: 'exile',
        spellOnly: true,
        cost: COSTS.get(def(card.name)),
        while: (inner: any) => inner.turn > turn,
        ends: (inner: any) => !inner.same(ref),
      });
      game.passes = 0;
    },
  },
};
