// Tiered: the spell has several modes and each one adds its own mana cost to the spell's cost (an additional
// cost, CR 601.2f), which the engine's price() adds for the chosen mode however the spell is cast.
import type { CardDef, Cost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const TIERS = new Map<string, Cost[]>();

/**
 * Marks a modal spell as tiered: one extra cost for each of its modes, in order.
 */
export const withTiers = (cardDef: CardDef, costs: Cost[]) => {
  TIERS.set(cardDef.name, costs);
};

export const tiered: Mechanic = {
  name: 'tiered',
  uses: cardDef => TIERS.has(cardDef.name),
  extraCost: (_game, cardDef, mode) => TIERS.get(cardDef.name)?.[mode],
};
