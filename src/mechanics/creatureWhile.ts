// A permanent that is a creature only while a condition holds, such as a Vehicle that is an artifact creature
// during other players' turns.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

type Test = (game: any, permanent: Perm) => boolean;
const TESTS = new WeakMap<CardDef, Test>();

/**
 * Marks a card as a creature for as long as the test passes.
 */
export const creatureWhile = (cardDef: CardDef, test: Test) => {
  TESTS.set(cardDef, test);
};

export const whileCreature: Mechanic = {
  name: 'creatureWhile',
  uses: cardDef => TESTS.has(cardDef),
  isCreature: (game, permanent, cardDef) => !!TESTS.get(cardDef)?.(game, permanent),
};
