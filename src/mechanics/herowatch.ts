// Keeps a count, for the turn, of each player's Heroes that entered the battlefield and that attacked, and of
// the artifacts that entered under each player's control. A card
// that asks "did you attack with a Hero this turn" may arrive after the attack, so the count is kept for the
// whole game once such a card is in a deck, and not by the card's own permanent.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

export const WATCH = 'heroWatch'; // flag: this card reads stats.heroEntered, heroAttacked or artifactEntered
const isHero = (game: any, permanent: Perm) => game.subtypes(permanent).includes('Hero');

export const herowatch: Mechanic = {
  name: 'hero watch',
  uses: cardDef => !!cardDef.flags?.includes(WATCH),

  entered(game, permanent) {
    if (isHero(game, permanent)) {
      game.bump(permanent.ctrl, 'heroEntered');
    }
    if (game.hasType(permanent, 'artifact')) {
      game.bump(permanent.ctrl, 'artifactEntered');
    }
  },

  // The engine tells a mechanic only that the first main phase began, which comes before every combat of the
  // turn, so the watcher for attacks is set up there. It never puts anything on the stack: its test does the
  // counting as the attack is declared and then answers no.
  step(game) {
    game.turnTrigs.push({
      on: 'attacks',
      ctrl: game.active,
      name: 'Hero watch',
      text: '',
      fn: () => {},
      test: (event: { perm: Perm }) => {
        if (isHero(game, event.perm)) {
          game.bump(event.perm.ctrl, 'heroAttacked');
        }
        return false;
      },
    });
  },
};
