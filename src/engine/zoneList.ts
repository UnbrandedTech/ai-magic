import type { Card, Player } from './types.ts';

// A player's hand, library, graveyard or exile. Every card put into one becomes a new object (CR 400.7), however it
// is put there, so the zone-change stamp needs no help from the many places that move cards. A list made from one
// with filter, map or splice is a plain array, and a player's zone that is assigned a plain array wraps it again
// (see keepZones), which stamps nothing, since no card moved.
// ponytail: assigning a zone a list with cards that were not in it misses their stamp; push them instead.
export class ZoneList extends Array<Card> {
  static get [Symbol.species]() {
    return Array;
  }

  static stamp(cards: Card[]) {
    for (const card of cards) {
      card.zc = (card.zc ?? 0) + 1;
      delete card.counters;
    }
  }

  override push(...cards: Card[]) {
    ZoneList.stamp(cards);
    return super.push(...cards);
  }

  override unshift(...cards: Card[]) {
    ZoneList.stamp(cards);
    return super.unshift(...cards);
  }

  override splice(start: number, deleteCount?: number, ...cards: Card[]): Card[] {
    ZoneList.stamp(cards);
    return deleteCount === undefined ? super.splice(start) : super.splice(start, deleteCount, ...cards);
  }
}
// Makes each zone of a player a ZoneList, now and whenever the zone is assigned a new list.
export function keepZones(player: Player) {
  for (const name of ['hand', 'library', 'graveyard', 'exile'] as const) {
    let list = ZoneList.from(player[name]);
    Object.defineProperty(player, name, {
      enumerable: true,
      get: () => list,
      set: (cards: Card[]) => {
        list = cards instanceof ZoneList ? cards : ZoneList.from(cards);
      },
    });
  }
  return player;
}
