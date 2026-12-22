// A permission to cast a spell that also says the permanent enters with extra counters ("If you cast a creature
// spell this way, that creature enters with an additional +1/+1 counter on it"). The card that gives the permission
// marks the spell as it is cast, and the counters are put on as the permanent enters, whether or not the card that
// gave the permission is still on the battlefield by then.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { StackItem } from '../engine/types.ts';

const FLAG = 'castCounters';
export const withCastCounters = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * Marks a spell on the stack: the permanent it becomes enters with these counters.
 */
export const castWithCounters = (game: any, item: StackItem, counters: Record<string, number>) => {
  if (!item.card) {
    return;
  }
  game.castCounters ??= new Map();
  game.castCounters.set(item.card.id, { item, counters });
};
// A marked spell that left the stack without resolving is forgotten, so its card cannot collect the counters later.
const forget = (game: any) => {
  for (const [id, marked] of game.castCounters ?? []) {
    if (!game.stack.includes(marked.item)) {
      game.castCounters.delete(id);
    }
  }
};

export const castCounters: Mechanic = {
  name: 'cast counters',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // ponytail: nothing tells a mechanic that a spell was countered, so the marks are checked whenever a spell is
  // about to be cast and whenever a step begins. Tie the mark to the stack item if StackItem ever reaches enter().
  route(game) {
    forget(game);
    return undefined;
  },
  step: forget,

  entering(game, permanent) {
    const marked = game.castCounters?.get(permanent.card.id);
    if (!marked) {
      return;
    }
    game.castCounters.delete(permanent.card.id);
    if (permanent.cast?.by === undefined) {
      return;
    }
    for (const [kind, n] of Object.entries(marked.counters)) {
      game.putCounters(permanent, kind, n);
    }
  },
};
