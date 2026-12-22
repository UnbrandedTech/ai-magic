// Classes (CR 716): an enchantment that starts at level 1 and gains the next level as a sorcery. Each level is a
// face of the card with the abilities the Class has by then, under "<name> (level N)".
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

export const classes: Mechanic = {
  name: 'class',
  uses: cardDef => !!cardDef.level,

  ops: {
    // The level ability of level N-1 resolving. "level" triggers hear the permanent and the level it reached.
    level(game, effect, _ctx, permanent) {
      const face = permanent && `${game.defOf(permanent).name} (level ${effect.n})`;
      if (!face || !def(face) || game.defOf(permanent).level !== effect.n - 1) {
        return;
      }
      game.turnFace(permanent, face);
      game.event(`${game.label(permanent)} becomes level ${effect.n}.`);
      game.emit('level', { player: permanent.ctrl, perm: permanent, n: effect.n });
    },
  },
};
