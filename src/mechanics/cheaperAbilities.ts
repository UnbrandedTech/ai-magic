// Static abilities that make the activated abilities of other permanents cost less generic mana to activate. The
// engine asks each ability for its own cost, so the discount is applied to the list of abilities a permanent has.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

/**
 * How much less the abilities of `permanent` cost because of `source`, by the name of the source's card. A set file
 * adds its cards here as it finishes them.
 */
export const CHEAPER = new Map<string, (game: any, source: Perm, permanent: Perm) => number>();

export const cheaperAbilities: Mechanic = {
  // ponytail: mechanics add abilities in name order, and this one has to come after every mechanic that adds an
  // ability with a mana cost (the last of them today is "station"). Give Mechanic an ability-cost hook if one that
  // sorts later ever does.
  name: 'token ability costs',
  uses: cardDef => CHEAPER.has(cardDef.name),
  abilities(game, permanent, _cardDef, out) {
    let less = 0;
    for (const source of game.battlefield as Perm[]) {
      less += CHEAPER.get(game.defOf(source).name)?.(game, source, permanent) ?? 0;
    }
    if (!less) {
      return;
    }
    out.forEach((ability, i) => {
      const { mana } = ability.cost;
      if (!mana?.generic) {
        return;
      }
      out[i] = { ...ability, cost: { ...ability.cost, mana: { ...mana, generic: Math.max(0, mana.generic - less) } } };
    });
  },
};
