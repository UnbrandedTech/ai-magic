// Power-up: an activated ability that can be activated only once for as long as the permanent stays on the
// battlefield. If the permanent entered this turn, the ability costs less by the permanent's own mana cost.
import type { CardDef, Cost, Mode } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

const FLAG = 'powerup';
export const POWERUP_AGAIN = 'powerupAgain'; // flag: power-up abilities of permanents you control may be activated once more
export const POWERUP_LESS = 'powerupLess3'; // flag: power-up abilities of other creatures you control cost {3} less
const ABILITIES = new Map<string, { cost: Cost; text: string; mode: Mode }>();

/**
 * Gives a card its power-up ability. `text` is the ability as the card prints it.
 */
export const withPowerUp = (cardDef: CardDef, cost: Cost, text: string, mode: Mode) => {
  ABILITIES.set(cardDef.name, { cost, text, mode });
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

/**
 * CR 118.7c: a reduction by coloured mana the cost does not contain comes off the generic part.
 */
export const reduce = (cost: Cost, less: Cost): Cost => {
  const pips = [...cost.pips];
  let generic = cost.generic - less.generic;
  for (const pip of less.pips) {
    const i = pips.findIndex(mine => mine.join() === pip.join());
    if (i >= 0) {
      pips.splice(i, 1);
    } else {
      generic -= 1;
    }
  }
  return { ...cost, generic: Math.max(0, generic), pips };
};
/**
 * A turn during which no power-up ability can be activated, by turn number.
 */
export const forbidPowerUps = (game: any, turn: number) => {
  game.noPowerUps = [...(game.noPowerUps ?? []), turn];
};

export const powerup: Mechanic = {
  name: 'power-up',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  abilities(game, permanent: Perm & { powerUps?: number }, cardDef, out) {
    const found = cardDef.flags?.includes(FLAG) && ABILITIES.get(cardDef.name);
    if (!found) {
      return;
    }
    let cost = permanent.used.entered === game.turn ? reduce(found.cost, { ...cardDef.cost, x: false }) : found.cost;
    const helpers = game
      .flagged(POWERUP_LESS)
      .filter((source: Perm) => source.ctrl === permanent.ctrl && source !== permanent).length;
    if (helpers && game.isCreature(permanent)) {
      cost = reduce(cost, { generic: 3 * helpers, pips: [] });
    }
    out.push({
      cost: {
        mana: cost,
        extra: {
          can: () => true,
          pay: (_game, self, _playerIndex, _paid, next) => {
            self.powerUps = (self.powerUps ?? 0) + 1;
            next();
          },
        },
      },
      only: (_game, self, playerIndex) => {
        if (game.noPowerUps?.includes(game.turn)) {
          return "Power-up abilities can't be activated this turn.";
        }
        return (self.powerUps ?? 0) > game.has(playerIndex, POWERUP_AGAIN)
          ? 'That power-up ability has already been activated.'
          : null;
      },
      text: found.text,
      modes: [found.mode],
    });
  },
};
