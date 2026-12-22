// Sagas: a lore counter as the Saga enters and at each of its controller's precombat main phases (CR 714.3b), and
// the Saga is sacrificed once its final chapter has resolved (CR 714.4).
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

export const saga: Mechanic = {
  name: 'saga',
  uses: cardDef => !!cardDef.saga,

  entered(game, permanent, cardDef) {
    if (cardDef.saga) {
      game.putCounters(permanent, 'lore', 1);
    }
  },

  step(game, step, playerIndex) {
    if (step !== 'main1') {
      return;
    }
    for (const permanent of game.battlefield as Perm[]) {
      if (permanent.ctrl === playerIndex && game.defOf(permanent).saga) {
        game.putCounters(permanent, 'lore', 1);
      }
    }
  },

  sba(game, permanent, cardDef) {
    if (
      !cardDef.saga ||
      (permanent.counters.lore ?? 0) < cardDef.saga ||
      game.stack.some((item: any) => item.source === permanent.id) ||
      game.trigQ.some((queued: any) => queued.source === permanent.id)
    ) {
      return false;
    }
    return game.sacrifice(permanent);
  },
};
