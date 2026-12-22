// Exhaust: an activated ability that can be activated only once for as long as the permanent stays on the
// battlefield. Activating one raises an "exhaust" event for cards that watch for it.
import type { Activated, CardDef, Mode } from '../cards.ts';
import { parseCost } from '../cards.ts';
import type { Perm } from '../engine/types.ts';

type Game = any;

/**
 * A permanent with this flag lets its controller, on their own turn, activate exhaust abilities as though they had
 * not been activated, for as long as they have activated none this turn.
 */
export const REFUEL = 'refuelExhaust';
const refuelled = (game: Game, playerIndex: number) =>
  game.active === playerIndex && !game.players[playerIndex].stats.exhausted && game.has(playerIndex, REFUEL) > 0;

/**
 * Adds an exhaust ability to a card. `text` is the ability's line on the card and tells its abilities apart.
 */
export const exhaust = (
  cardDef: CardDef,
  text: string,
  cost: Omit<Activated['cost'], 'mana'> & { mana?: string },
  mode: Mode,
  overrides: Partial<Activated> = {},
) => {
  const key = `exhaust:${text}`;
  const { extra } = cost;
  cardDef.activated.push({
    text,
    modes: [mode],
    kind: 'exhaust', // for cards that care about exhaust abilities being activated
    ...overrides,
    only: (game: Game, permanent: Perm, playerIndex: number) =>
      permanent.used[key] && !refuelled(game, playerIndex)
        ? 'That exhaust ability has already been activated.'
        : (overrides.only?.(game, permanent, playerIndex) ?? null),
    cost: {
      ...cost,
      mana: cost.mana === undefined ? undefined : parseCost(cost.mana),
      extra: {
        // A cost of its own that defines X, such as "exile X artifact cards from your graveyard", still does.
        ...(extra?.definesX && { definesX: true }),
        can: (game: Game, permanent: Perm, playerIndex: number, x?: number) =>
          (!permanent.used[key] || refuelled(game, playerIndex)) &&
          (extra?.can(game, permanent, playerIndex, x) ?? true),
        pay: (game: Game, permanent: Perm, playerIndex: number, paid: any, next: () => void) => {
          Object.assign(permanent.used, { [key]: 1 });
          game.bump(playerIndex, 'exhausted');
          game.emit('exhaust', { player: playerIndex, perm: permanent });
          if (extra) {
            extra.pay(game, permanent, playerIndex, paid, next);
          } else {
            next();
          }
        },
      },
    },
  });
};
