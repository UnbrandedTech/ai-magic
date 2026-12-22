// Omen: the spell face of a Dragon card. A resolved Omen is shuffled into its owner's library instead of going to
// the graveyard. Casting the face from hand is the work of faces.ts, which every card with a second face uses.
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

export const omen: Mechanic = {
  name: 'omen',
  uses: cardDef =>
    cardDef.subtypes.includes('Omen') || !!cardDef.faces?.some(face => def(face)?.subtypes.includes('Omen')),

  resolved(game, item) {
    if (!game.spellDef(item).subtypes.includes('Omen') || item.exileAfter) {
      return false;
    }
    const card = item.card!;
    const { library } = game.players[card.owner];
    library.push(card);
    game.shuffle(library);
    game.event(`${card.name} is shuffled into ${game.pname(card.owner)}'s library.`);
    return true;
  },
};
