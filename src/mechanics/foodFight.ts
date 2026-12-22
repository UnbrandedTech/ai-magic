// Food Fight: while a player controls it, each artifact that player controls has an activated ability that
// sacrifices the artifact to deal damage. Only a mechanic can give abilities to other permanents, which is why one
// card has a file here.
import { type Activated, type CardDef, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'foodFight';
const NAME = 'Food Fight';
let granted: Activated | undefined;

/**
 * Marks the card and records the wording of the ability it gives, taken from the card's own text.
 */
export const withFoodFight = (cardDef: CardDef, text: string) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  granted = {
    cost: { mana: parseCost('{2}'), sac: true },
    text,
    modes: [
      {
        text: text.slice(text.indexOf(': ') + 2),
        targets: [{ zone: 'any' }],
        effects: [
          {
            op: 'fn',
            fn: (game: any, ctx: any) => {
              const copies = game.battlefield.filter(
                (permanent: any) => permanent.ctrl === ctx.ctrl && game.defOf(permanent).name === NAME,
              ).length;
              game.exec({ op: 'damage', n: 1 + copies, t: 0 }, ctx);
            },
          },
        ],
      },
    ],
  };
};

export const foodFight: Mechanic = {
  name: 'food fight',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  abilities(game, permanent, _cardDef, out) {
    if (!granted || !game.hasType(permanent, 'artifact')) {
      return;
    }
    // Each Food Fight gives its own copy of the ability.
    for (let i = game.has(permanent.ctrl, FLAG); i > 0; i -= 1) {
      out.push(granted);
    }
  },
};
