// Beam me up: cast the card from your graveyard for its beam cost by also returning a creature you control to its
// owner's hand; the spell is exiled afterwards.
import { type CardDef, def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, err, type Perm } from '../engine/types.ts';

// Scotty: during your main phase, each card in your graveyard has beam me up for its own mana cost.
const scotty = (game: any, playerIndex: number) =>
  game.has(playerIndex, 'scotty') && game.active === playerIndex && (game.step === 'main1' || game.step === 'main2');

// Creatures that can pay for beam me up by returning to hand.
const beamable = (game: any, playerIndex: number, cardDef: CardDef): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) =>
      permanent.ctrl === playerIndex &&
      game.isCreature(permanent) &&
      !game.flagged('freeze').some((source: Perm) => source.attached === permanent.id) &&
      (cardDef.beam || !game.defOf(permanent).flags?.includes('scotty')),
  );

export const beam: Mechanic = {
  name: 'beam me up',
  uses: cardDef => !!cardDef.beam || !!cardDef.flags?.includes('scotty'),
  legalKey: 'beam',

  route(game, playerIndex, action) {
    if (action.beam === undefined) {
      return undefined;
    }
    const { graveyard } = game.players[playerIndex];
    const card: Card | undefined = graveyard.find(
      (entry: Card) => entry.id === action.card || entry.name === action.card,
    );
    if (!card) {
      throw err('card_not_in_graveyard', `You have no card "${action.card}" in your graveyard to beam up.`);
    }
    const cardDef = def(card.name);
    const returned: Perm | undefined = game.perm(action.beam);
    return {
      card,
      zone: graveyard,
      cost: cardDef.beam ?? cardDef.cost,
      exclude: returned ? [returned.id] : [],
      exileAfter: true,
      note: ' from the graveyard with beam me up',
      check() {
        if (!cardDef.beam && !scotty(game, playerIndex)) {
          throw err('no_beam', `${card.name} has no beam me up cost.`);
        }
        if (!returned || returned.ctrl !== playerIndex || !game.isCreature(returned)) {
          throw err(
            'beam_cost',
            'Beam me up needs "beam" set to a creature you control, which returns to its owner\'s hand.',
          );
        }
        if (!beamable(game, playerIndex, cardDef).includes(returned)) {
          throw err('beam_cost', `${game.label(returned)} can't be beamed up.`);
        }
      },
      pay() {
        game.leave(returned, 'hand');
      },
    };
  },

  legal(game, playerIndex, out) {
    for (const card of game.players[playerIndex].graveyard as Card[]) {
      const cardDef = def(card.name);
      if (cardDef.beam || scotty(game, playerIndex)) {
        const option = game.castOption(playerIndex, card, cardDef.beam ?? cardDef.cost);
        const creatures = beamable(game, playerIndex, cardDef);
        if (option && creatures.length) {
          out.beam.push({ ...option, beamOptions: creatures.map(permanent => permanent.id) });
        }
      }
    }
  },
};
