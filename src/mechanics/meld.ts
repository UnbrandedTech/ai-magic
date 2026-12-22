// CR 712.4 and 701.42: meld. Two cards that are exiled together become one permanent, the back of both, which is
// the definition kept with the tokens under the back's name (see isMeldBack in cards.ts).
import { def, TOKENS } from '../cards.ts';
import type { Card, Perm } from '../engine/types.ts';
import type { Game } from '../engine.ts';

/**
 * CR 712.4d: the melded permanent's mana value is the total of its fronts'. `fronts` are the names of the pair.
 */
export const meldPair = (back: string, ...fronts: string[]) => {
  TOKENS[back].mv = fronts.reduce((n, front) => n + def(front).mv, 0);
};

/**
 * Exiles both permanents and melds their cards into the back under `ctrl`'s control. Both must be the player's own
 * cards on the battlefield (CR 701.42b), or nothing happens; if one of them does not reach exile, nothing melds.
 */
export const meld = (game: Game, pair: Perm[], back: string, ctrl: number): Perm | undefined => {
  const engine: any = game;
  const own = (permanent: Perm) => engine.here(permanent) && !permanent.token && permanent.card.owner === ctrl;
  if (!pair.every(own)) {
    return undefined;
  }
  const cards: Card[] = pair.map(permanent => permanent.card);
  for (const permanent of pair) {
    engine.leave(permanent, 'exile');
  }
  if (!cards.every(card => engine.players[ctrl].exile.includes(card))) {
    return undefined;
  }
  for (const card of cards) {
    engine.take(card);
  }
  const melded: Perm = engine.enter(cards[0], ctrl, { face: back, asked: true });
  melded.melded = cards.slice(1);
  engine.event(`${cards.map(card => card.name).join(' and ')} meld into ${back}.`);
  return melded;
};
