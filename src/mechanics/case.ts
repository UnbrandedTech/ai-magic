// Cases (CR 719): an enchantment with a condition that solves it, checked at its controller's end step, and an
// ability it has only once solved. The solved Case is a face of the card, under "<name> (solved)".
import type { Mechanic } from '../engine/mechanics.ts';

export const cases: Mechanic = {
  name: 'case',
  uses: cardDef => !!cardDef.solved,

  ops: {
    // The "to solve" ability resolving: the condition has to hold again. "solved" triggers hear the permanent.
    solve(game, effect, _ctx, permanent) {
      const face = permanent && game.defOf(permanent).solved;
      if (!face || (effect.test && !effect.test(game, permanent))) {
        return;
      }
      game.turnFace(permanent, face);
      game.event(`${game.label(permanent)} is solved.`);
      game.emit('solved', { player: permanent.ctrl, perm: permanent });
    },
  },
};
