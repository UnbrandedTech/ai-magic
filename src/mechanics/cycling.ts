// Cycling: pay the cost and discard the card from your hand to draw a card, or to search for a card of a type.
import { type Cost, def, type Effect } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, costText, err } from '../engine/types.ts';

// Cycling is an activated ability of the card in hand, so what changes the costs of abilities changes it too.
const cyclingCost = (game: any, playerIndex: number, card: Card): Cost | undefined => {
  const cycle = def(card.name).cycling;
  if (!cycle) {
    return undefined;
  }
  const ability = { cost: { mana: cycle.cost }, kind: 'cycling', text: 'Cycling', modes: [] };
  return game.abilityCost(playerIndex, ability, { card });
};

export const cycling: Mechanic = {
  name: 'cycling',
  uses: cardDef => !!cardDef.cycling,
  legalKey: 'cycle',

  legal(game, playerIndex, out) {
    for (const card of game.players[playerIndex].hand as Card[]) {
      const cost = cyclingCost(game, playerIndex, card);
      if (cost && game.plan(playerIndex, cost, 0, [], game.cardAbilityTag(card, 'cycling'))) {
        out.cycle.push({ card: card.id, name: card.name, cost: costText(cost) });
      }
    }
  },

  actions: {
    cycle(game, playerIndex, action) {
      const card: Card = game.inHand(playerIndex, action.card);
      const cardDef = def(card.name);
      const player = game.players[playerIndex];
      if (!cardDef.cycling) {
        throw err('no_cycling', `${card.name} has no cycling ability.`);
      }
      const cost = cyclingCost(game, playerIndex, card)!;
      const plan = game.plan(playerIndex, cost, 0, [], game.cardAbilityTag(card, 'cycling'));
      if (!plan) {
        throw err('insufficient_mana', `You cannot pay ${costText(cost)} to cycle ${card.name}.`);
      }
      game.pay(playerIndex, plan);
      game.discardCards(playerIndex, [card], playerIndex, true);
      const effect: Effect = cardDef.cycling.search
        ? { op: 'search', what: cardDef.cycling.search, to: 'hand' }
        : { op: 'draw', n: 1 };
      game.stack.push({
        id: game.newId('s'),
        ctrl: playerIndex,
        name: `${card.name} cycling`,
        kind: 'ability',
        mode: { text: 'cycling', targets: [], effects: [effect] },
        targets: [],
        text: 'cycling',
      });
      game.event(`${player.name} cycles ${card.name}.`);
      game.passes = 0;
    },
  },
};
