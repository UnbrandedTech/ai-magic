// Activated abilities that an Aura or Equipment gives to the permanent it is attached to ("Enchanted creature
// has '{5}: Untap this creature.'"). The ability belongs to the permanent that was given it, so its controller is
// the one who may activate it and it is that permanent the ability calls its source.
import type { Activated } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

/**
 * What each such card gives, by the card's name. A set file adds its cards here as it finishes them.
 */
export const GRANTED = new Map<string, Activated[]>();

export const grantedAbilities: Mechanic = {
  name: 'granted abilities',
  uses: cardDef => GRANTED.has(cardDef.name),
  abilities(game, permanent, _cardDef, out) {
    for (const source of game.battlefield as Perm[]) {
      if (source.attached === permanent.id) {
        out.push(...(GRANTED.get(game.defOf(source).name) ?? []));
      }
    }
  },
};
