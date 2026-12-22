// Activated abilities that one permanent gives to others, such as an Equipment whose text says the equipped
// creature has an ability in quotes. A card registers, under its name, what it gives to which permanents.
import type { Activated } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

export const GRANTS = new Map<string, (game: any, source: Perm, permanent: Perm) => Activated[]>();

export const grants: Mechanic = {
  name: 'grants',
  uses: cardDef => GRANTS.has(cardDef.name),
  abilities(game, permanent, _cardDef, out) {
    // ponytail: walks the battlefield for each permanent asked about; index the sources if this shows in a profile.
    for (const source of game.battlefield as Perm[]) {
      const give = GRANTS.get(game.defOf(source).name);
      if (give) {
        out.push(...give(game, source, permanent));
      }
    }
  },
};
