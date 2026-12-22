// For abilities that ask whether a creature entered the battlefield under a player's control this turn: the
// mechanic counts them for each player as they enter, so one that has since left the battlefield still counts.
import type { Mechanic } from '../engine/mechanics.ts';

const STAT = 'creaturesEntered';
const COUNTED = 'enteredAsCreatureOf';

/**
 * How many creatures other than `self` entered under the control of its controller this turn.
 */
export const othersEntered = (game: any, self: any) =>
  (game.players[self.ctrl].stats[STAT] ?? 0) -
  (self.used.entered === game.turn && self.used[COUNTED] === self.ctrl + 1 ? 1 : 0);

export const creaturesEntered: Mechanic = {
  name: 'creaturesEntered',
  uses: cardDef => /creatures? (?:that )?entered the battlefield under your control this turn/i.test(cardDef.text),

  entering(game, permanent) {
    if (!game.isCreature(permanent)) {
      return;
    }
    game.bump(permanent.ctrl, STAT);
    // Remembered on the permanent, so that it is not counted as "another" creature for its own ability.
    permanent.used[COUNTED] = permanent.ctrl + 1;
  },
};
