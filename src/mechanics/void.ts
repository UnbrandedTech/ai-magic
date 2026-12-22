// Void: an ability that is stronger, or only works, if a nonland permanent left the battlefield this turn or a
// spell was warped this turn. The game keeps no count of permanents that left, so this reads the turn's log: every
// permanent that leaves the battlefield is logged by the engine under its name and permanent id.
import { def } from '../cards.ts';
import { warpedThisTurn } from './warp.ts';

const LEFT =
  /^(.+) \(p\d+\) (?:dies|is put into the graveyard|returns to its owner's hand|is exiled|is put on the (?:top|bottom) of its owner's library)\.$/;
const known = new WeakMap<object, { at: number; turn: number; left: boolean }>();

export const leftThisTurn = (game: any): boolean => {
  const cached = known.get(game);
  if (cached && cached.at === game.log.length && cached.turn === game.turn) {
    return cached.left;
  }
  let left = false;
  for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn && !left; i -= 1) {
    const name = game.log[i].kind === 'event' && game.log[i].text.match(LEFT)?.[1];
    left = !!name && !def(name)?.types.includes('land');
  }
  known.set(game, { at: game.log.length, turn: game.turn, left });
  return left;
};

export const voidActive = (game: any): boolean => warpedThisTurn(game) || leftThisTurn(game);
