/**
 * The list that a hand, a library, a graveyard or exile is kept in.
 *
 * @module
 */
import type { Card, Player } from './types.ts';

/**
 * A player's hand, library, graveyard or exile. Every card put into one becomes a new object (CR 400.7), however it
 * is put there, so the zone-change stamp needs no help from the many places that move cards. A list made from one
 * with filter, map or splice is a plain array, and a player's zone that is assigned a plain array wraps it again
 * (see keepZones), which stamps nothing, since no card moved.
 * ponytail: assigning a zone a list with cards that were not in it misses their stamp; push them instead.
 */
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

  /**
   * Where a card was when it was last cut out of a zone, for one that turns out to stay there (see Zones.settle).
   */
  private static cutFrom = new WeakMap<Card, { list: ZoneList; at: number; zc: number }>();

  /**
   * Puts a card that is in no zone back where it was cut from, as the object it was; nothing if it has moved since.
   */
  static restore(card: Card) {
    const was = ZoneList.cutFrom.get(card);
    if (was && was.zc === (card.zc ?? 0)) {
      Array.prototype.splice.call(was.list, was.at, 0, card);
    }
  }

  private cut(cards: Card[], where: number) {
    for (const card of cards) {
      ZoneList.cutFrom.set(card, { list: this, at: where, zc: card.zc ?? 0 });
    }
    return cards;
  }

  override shift() {
    const card = super.shift();
    if (card) {
      this.cut([card], 0);
    }
    return card;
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
    const gone = deleteCount === undefined ? super.splice(start) : super.splice(start, deleteCount, ...cards);
    return this.cut(gone, start);
  }
}
/**
 * Makes each zone of a player a ZoneList, now and whenever the zone is assigned a new list.
 */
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
