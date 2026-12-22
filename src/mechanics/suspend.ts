// Suspend (CR 702.62) for a card an effect exiles with time counters and gives suspend (Taigam). At the beginning
// of its owner's upkeep they remove a time counter from it, and when the last is removed they may cast it without
// paying its mana cost; a creature spell cast this way has haste.
// ponytail: a card's own printed suspend (paying its suspend cost from hand) is not modelled, only suspend an
// effect gives a card in exile, and "play" is a cast, since an effect only suspends spells.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card } from '../engine/types.ts';

const FLAG = 'suspend';
// The suspended cards of each game with their time counters, as the objects they are in exile (zone-change stamp).
const suspended = new WeakMap<object, Map<Card, { zc: number; n: number }>>();
const castBySuspend = new WeakSet<Card>();

const table = (game: any) => {
  if (!suspended.has(game)) {
    suspended.set(game, new Map());
  }
  return suspended.get(game)!;
};
/**
 * How many time counters a suspended card in exile has, or undefined when it is not suspended.
 */
export const timeCounters = (game: any, card: Card) => {
  const entry = table(game).get(card);
  return entry && entry.zc === (card.zc ?? 0) && game.players[card.owner].exile.includes(card) ? entry.n : undefined;
};
const tick = (game: any, card: Card) => {
  const n = timeCounters(game, card);
  if (!n) {
    return;
  }
  table(game).get(card)!.n = n - 1;
  game.event(`A time counter is removed from ${card.name}; it has ${n - 1}.`);
  if (n > 1) {
    return;
  }
  game.stackFnLater(
    card.owner,
    card.name,
    'Suspend: when the last time counter is removed, you may cast it without paying its mana cost.',
    () => {
      if (timeCounters(game, card) !== 0) {
        return;
      }
      table(game).delete(card);
      game.may(card.owner, `Cast ${card.name} without paying its mana cost?`, () => {
        castBySuspend.add(card);
        game.castFree(card.owner, card, { otherwise: () => castBySuspend.delete(card) });
      });
    },
  );
};
/**
 * Puts n time counters on a card in its owner's exile and gives it suspend: at the beginning of each of its owner's
 * upkeeps a counter comes off, while it stays suspended. ponytail: the turn trigger stays in game.turnTrigs once
 * the card is gone and never fires again; prune spent ones if a game ever suspends hundreds of cards.
 */
export const suspendCard = (game: any, card: Card, n: number) => {
  table(game).set(card, { zc: card.zc ?? 0, n });
  game.event(`${card.name} is exiled with ${n} time counters on it and has suspend.`);
  game.turnTrigs.push({
    on: 'upkeep',
    ctrl: card.owner,
    name: card.name,
    text: 'Suspend: remove a time counter from it.',
    until: Number.POSITIVE_INFINITY,
    test: (event: any) => event.player === card.owner && !!timeCounters(game, card),
    fn: () => tick(game, card),
  });
};
/**
 * A card that suspends other cards switches the mechanic on with this.
 */
export const usesSuspend = (cardDef: { flags?: string[] }) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const suspend: Mechanic = {
  name: 'suspend',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // ponytail: haste lasts while it stays on the battlefield, not only while its caster controls it.
  entering(game, permanent) {
    if (!castBySuspend.has(permanent.card)) {
      return;
    }
    castBySuspend.delete(permanent.card);
    if (permanent.cast && game.isCreature(permanent)) {
      permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: ['haste'] }];
    }
  },
};
