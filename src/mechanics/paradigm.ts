// Paradigm: a Lesson that exiles itself as it resolves. Once a player has resolved a spell with a given name, that
// player may cast a copy of the exiled card without paying for it at the start of each of their first main phases.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card } from '../engine/types.ts';

// What a game remembers: for each player, the exiled card of each name they have resolved, first one only.
const learned = (game: any): Card[][] => {
  game.paradigms ??= [[], []];
  return game.paradigms;
};

export const paradigm: Mechanic = {
  name: 'paradigm',
  uses: cardDef => !!cardDef.flags?.includes('paradigm'),

  // Only a card that resolved comes here: a copy has no card, and a countered or fizzled spell is not "resolved".
  resolved(game, item) {
    const card = item.card!;
    if (!game.spellDef(item).flags?.includes('paradigm')) {
      return false;
    }
    game.players[card.owner].exile.push(card);
    game.event(`${card.name} is exiled.`);
    const mine = learned(game)[item.ctrl];
    if (!mine.some(known => known.name === card.name)) {
      mine.push(card);
    }
    return true;
  },

  step(game, step, playerIndex) {
    if (step !== 'main1') {
      return;
    }
    for (const card of learned(game)[playerIndex]) {
      // The copy is made from the exiled card, so there is nothing to copy once that card has left exile.
      const exiled = () => game.players[card.owner].exile.includes(card);
      if (exiled()) {
        game.stackFnLater(
          playerIndex,
          card.name,
          `Paradigm: you may cast a copy of ${card.name} from exile without paying its mana cost.`,
          () => {
            if (!exiled()) {
              return;
            }
            game.may(playerIndex, `Cast a copy of ${card.name} without paying its mana cost?`, () =>
              game.castFree(playerIndex, game.newCard(card.name, playerIndex), { copy: true }),
            );
          },
        );
      }
    }
  },
};
