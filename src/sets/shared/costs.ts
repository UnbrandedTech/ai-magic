/**
 * Costs of spells and abilities beyond their mana cost.
 *
 * @module
 */
import type { CardDef } from '../../cards.ts';
import { def, parseCost } from '../../cards.ts';
import { mine } from './board.ts';
import type { G } from './define.ts';
import { names } from './zones.ts';

// Additional costs for `cardDef.addCost` and for the `add` of a permission to cast: discard cards, pay life.
export { discardCost, lifeCost } from '../../cards.ts';

/**
 * Cost: tap n untapped permanents you control that pass the test.
 */
export const tapN = (n: number, what: string, test: (game: G, x: any) => boolean) => ({
  can: (game: G, _permanent: any, playerIndex: number) =>
    mine(game, playerIndex, x => !x.tapped && test(game, x)).length >= n,
  pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
    game.pickPerms(
      playerIndex,
      `Choose ${n} untapped ${what} you control to tap.`,
      mine(game, playerIndex, x => !x.tapped && test(game, x)),
      n,
      n,
      (permanents: any[]) => {
        for (const x of permanents) {
          game.tap(x);
        }
        next();
      },
    ),
});

/**
 * Cost: sacrifice one permanent you control that passes the test. What was sacrificed is remembered in `paid`, as
 * its definition (`def`) and its subtypes.
 */
export const sacOne = (what: string, test: (game: G, x: any, permanent: any) => boolean) => ({
  can: (game: G, permanent: any, playerIndex: number) =>
    mine(game, playerIndex, x => test(game, x, permanent) && game.canSacrifice(x)).length > 0,
  pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
    game.pickPerms(
      playerIndex,
      `Choose ${what} to sacrifice.`,
      mine(game, playerIndex, x => test(game, x, permanent) && game.canSacrifice(x)),
      1,
      1,
      ([x]: any[]) => {
        Object.assign(paid, { def: game.defOf(x), subtypes: game.subtypes(x) });
        game.sacrifice(x);
        next();
      },
    ),
});

/**
 * Cost: sacrifice any number of permanents that pass the test is `cardDef.addSacAny`; these two are the others.
 * Cost: exile n cards from your graveyard.
 */
export const exileFromGraveyard = (n: number, test: (cardDef: CardDef) => boolean = () => true) => ({
  can: (game: G, _held: any, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => test(def(card.name))).length >= n,
  pay: (game: G, _held: any, playerIndex: number, paid: any, next: () => void) =>
    game.pickCards(
      playerIndex,
      `Exile ${n} card(s) from your graveyard as a cost.`,
      game.players[playerIndex].graveyard.filter((card: any) => test(def(card.name))),
      n,
      n,
      (cards: any[]) => {
        paid.exiled = cards;
        for (const card of cards) {
          game.move(card, 'exile');
        }
        game.event(`${game.pname(playerIndex)} exiles ${names(cards)} from their graveyard.`);
        next();
      },
    ),
});

/**
 * Either of two costs, as forage is: the player is asked which when both can be paid, and `paid.either` remembers
 * the answer, 0 for the first cost and 1 for the second, for a spell that cares which was paid.
 */
export const eitherCost = (first: any, second: any, prompt: string) => ({
  can: (game: G, held: any, playerIndex: number, x?: number) =>
    first.can(game, held, playerIndex, x) || second.can(game, held, playerIndex, x),
  pay: (game: G, held: any, playerIndex: number, paid: any, next: () => void) => {
    const payWith = (i: number) => {
      paid.either = i;
      [first, second][i].pay(game, held, playerIndex, paid, next);
    };
    const able = [0, 1].filter(i => [first, second][i].can(game, held, playerIndex, paid.x));
    if (able.length === 1) {
      payWith(able[0]);
    } else {
      game.may(
        playerIndex,
        prompt,
        () => payWith(0),
        () => payWith(1),
      );
    }
  },
});

/**
 * Every one of these costs, paid in order: "by paying 2 life and sacrificing an artifact or creature".
 */
export const bothCosts = (...costs: any[]) => ({
  can: (game: G, held: any, playerIndex: number, x?: number) =>
    costs.every(cost => cost.can(game, held, playerIndex, x)),
  pay: (game: G, held: any, playerIndex: number, paid: any, next: () => void) =>
    costs.reduceRight<() => void>((rest, cost) => () => cost.pay(game, held, playerIndex, paid, rest), next)(),
});

/**
 * Cost: mana paid as part of an additional cost, as the "pay {2}" of "sacrifice a creature or pay {2}" is. It is
 * paid from the sources left once the spell's own mana is paid, and the engine checks that both can be paid. `tags`
 * are the spend tags of what it pays for (see spendTags and abilityTag in actions.ts), so mana restricted to that
 * may pay it; without them only mana with no restriction that excludes plain payments does.
 */
export const manaCost = (text: string, tags?: string) => {
  const cost = parseCost(text);
  return {
    can: (game: G, _held: any, playerIndex: number) => !!game.plan(playerIndex, cost, 0, [], tags),
    pay: (game: G, _held: any, playerIndex: number, _paid: any, next: () => void) => {
      game.pay(playerIndex, game.plan(playerIndex, cost, 0, [], tags));
      game.event(`${game.pname(playerIndex)} pays ${text}.`);
      next();
    },
  };
};

/**
 * Cost: pay X life, where X is what the player chose for the spell or ability and sent as "x". A spell whose only
 * X is this one sets `xExtra` on its card.
 */
export const lifeX = {
  can: (game: G, _held: any, playerIndex: number, x?: number) => game.players[playerIndex].life >= (x ?? 0),
  pay: (game: G, _held: any, playerIndex: number, paid: any, next: () => void) => {
    game.payLife(playerIndex, paid.x ?? 0);
    next();
  },
};

/**
 * Cost: exert the permanent whose ability this is (CR 701.39), so it won't untap during its controller's next
 * untap step.
 */
export const exertCost = {
  can: () => true,
  pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
    game.exert(permanent);
    next();
  },
};

/**
 * Cost: remove n counters of a kind from the permanent whose ability this is.
 */
export const removeCounters = (kind: string, n: number) => ({
  can: (_game: G, permanent: any) => (permanent.counters[kind] ?? 0) >= n,
  pay: (_game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
    permanent.counters[kind] -= n;
    next();
  },
});
