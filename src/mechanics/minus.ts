// -1/-1 counters (CR 122.1a). The engine counts them in power and toughness; this mechanic adds the state-based
// action that removes a +1/+1 and a -1/-1 counter from a permanent that has both (CR 704.5q). It is switched on by
// any card that mentions the counters, blight, wither or persist.
import type { Mechanic } from '../engine/mechanics.ts';

export const MINUS = '-1/-1';

export const minus: Mechanic = {
  name: 'minus counters',
  uses: cardDef => /-1\/-1|\bblights?\b|\bwither\b|\bpersist\b/i.test(cardDef.text),
  sba(_game, permanent) {
    const both = Math.min(permanent.counters['+1/+1'] ?? 0, permanent.counters[MINUS] ?? 0);
    if (!both) {
      return false;
    }
    permanent.counters['+1/+1'] -= both;
    permanent.counters[MINUS] -= both;
    return true;
  },
};

/**
 * Blight N (a keyword action of Lorwyn Eclipsed): the player puts N -1/-1 counters on a creature they control.
 * `then` receives the creature, and is not called when the player controls no creature.
 * The creatures a player could put -1/-1 counters on to blight, which a cost that blights must have (CR 118.3).
 */
export const blightable = (game: any, playerIndex: number) =>
  game.battlefield.filter(
    (permanent: any) =>
      permanent.ctrl === playerIndex && game.isCreature(permanent) && game.canHaveCounters(permanent, MINUS),
  );

export const blight = (game: any, playerIndex: number, count: number, then: (permanent: any) => void = () => {}) => {
  // A creature that can't have counters put on it is chosen only when no other one could be.
  const all = game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && game.isCreature(permanent));
  const own = blightable(game, playerIndex).length ? blightable(game, playerIndex) : all;
  game.pickPerms(
    playerIndex,
    `Blight ${count}: choose a creature you control to put ${count} -1/-1 counter(s) on.`,
    own,
    1,
    1,
    ([permanent]: any[]) => {
      if (!permanent) {
        return;
      }
      game.putCounters(permanent, MINUS, count);
      game.event(`${game.pname(playerIndex)} blights ${count}: ${game.label(permanent)}.`);
      then(permanent);
    },
  );
};
