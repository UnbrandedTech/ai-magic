// Harmonize: the card may be cast from its owner's graveyard for its harmonize cost, and the spell is exiled
// afterwards. The plain cast is the ordinary permission a card with an alternative graveyard cost has (the set file
// stores the harmonize cost where flashback keeps its own, since the two are paid and exiled alike). What this
// file adds is the other half: tapping an untapped creature you control to pay {X} less, where X is its power,
// by sending "harmonize" with that creature's id along with the cast.
import { type Cost, def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, err, type Perm } from '../engine/types.ts';

// The harmonize cost of a card in a graveyard: its own, or one an effect has given it for now.
const costOf = (game: any, playerIndex: number, card: Card): Cost | undefined => {
  const cardDef = def(card.name);
  if (/^Harmonize /m.test(cardDef.text)) {
    return cardDef.flashback;
  }
  const given = game.granted(card);
  return given?.harmonize && given.by === playerIndex ? given.cost : undefined;
};
const tappable = (game: any, playerIndex: number): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) => permanent.ctrl === playerIndex && !permanent.tapped && game.isCreature(permanent),
  );
// CR 702.180: the reduction takes generic mana only, so a negative remainder is simply nothing left to pay.
const reduced = (game: any, cost: Cost, creature: Perm): Cost => ({
  ...cost,
  generic: cost.generic - Math.max(0, game.power(creature)),
});

export const harmonize: Mechanic = {
  name: 'harmonize',
  uses: cardDef => /harmonize/i.test(cardDef.text),
  legalKey: 'harmonize',

  route(game, playerIndex, action) {
    if (action.harmonize === undefined) {
      return undefined;
    }
    const { graveyard } = game.players[playerIndex];
    const card: Card | undefined = graveyard.find(
      (entry: Card) => entry.id === action.card || entry.name === action.card,
    );
    if (!card) {
      throw err('card_not_in_graveyard', `You have no card "${action.card}" in your graveyard.`);
    }
    const cost = costOf(game, playerIndex, card);
    const creature: Perm | undefined = game.perm(action.harmonize);
    return {
      card,
      zone: graveyard,
      cost: cost && creature ? reduced(game, cost, creature) : (cost ?? def(card.name).cost),
      exclude: creature ? [creature.id] : [],
      exileAfter: true,
      note: ' from the graveyard with harmonize, tapping a creature',
      check() {
        if (!cost) {
          throw err('no_harmonize', `${card.name} has no harmonize cost.`);
        }
        if (!creature || !tappable(game, playerIndex).includes(creature)) {
          throw err(
            'harmonize_cost',
            'Send "harmonize" with the id of an untapped creature you control to tap, or leave it out to pay the full harmonize cost.',
          );
        }
      },
      pay() {
        game.tap(creature);
      },
    };
  },

  legal(game, playerIndex, out) {
    for (const card of game.players[playerIndex].graveyard as Card[]) {
      const cost = costOf(game, playerIndex, card);
      const creatures = tappable(game, playerIndex);
      if (!cost || !creatures.length) {
        continue;
      }
      // The option is priced for the strongest creature; a weaker one may still be named and leaves more to pay.
      const best = creatures.reduce((first, second) => (game.power(second) > game.power(first) ? second : first));
      const option = game.castOption(playerIndex, card, reduced(game, cost, best));
      if (option) {
        out.harmonize.push({ ...option, harmonizeOptions: creatures.map(permanent => permanent.id) });
      }
    }
  },
};
