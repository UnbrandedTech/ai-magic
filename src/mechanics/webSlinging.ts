// Web-slinging: a spell with it may be cast for its web-slinging cost if its controller also returns a tapped
// creature they control to its owner's hand. The cost is an alternative one, so the spell keeps its own timing.
import { type CardDef, type Cost, def, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, err, type Perm } from '../engine/types.ts';

const FLAG = 'web-slinging';
const COSTS = new Map<string, Cost>();
// Permanents that give web-slinging to their controller's spells: the cost, and the spells that get it.
const GIVERS = new Map<string, { cost: Cost; test: (spellDef: CardDef) => boolean }>();

/**
 * What a web-slinging cast remembers: the mana value of the creature that was returned.
 */
interface Paid {
  mv: number;
  fresh: boolean;
}

/**
 * Marks a card as having web-slinging with this cost.
 */
export const withWebSlinging = (cardDef: CardDef, cost: string) => {
  COSTS.set(cardDef.name, parseCost(cost));
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  const before = cardDef.h?.onCast;
  cardDef.h ??= {};
  // The spell on the stack learns that it was web-slung; any other cast of the card forgets an old payment.
  cardDef.h.onCast = (game, item) => {
    before?.(game, item);
    const paid: Paid | undefined = game.webs?.[item.card.id];
    if (paid?.fresh) {
      paid.fresh = false;
      item.webSlung = paid;
    } else if (paid) {
      delete game.webs[item.card.id];
    }
  };
};
/**
 * Marks a permanent as giving web-slinging with this cost to the spells its controller casts that pass the test.
 */
export const givesWebSlinging = (cardDef: CardDef, cost: string, test: (spellDef: CardDef) => boolean) => {
  GIVERS.set(cardDef.name, { cost: parseCost(cost), test });
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * Whether this spell was cast using web-slinging; a truthy answer carries the returned creature's mana value.
 */
export const webSlungSpell = (ctx: any): Paid | undefined => ctx.item?.webSlung;
/**
 * The same for a permanent that was cast using web-slinging.
 */
export const webSlung = (permanent: any): Paid | undefined => permanent?.webSlung;

const tapped = (game: any, playerIndex: number): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) => permanent.ctrl === playerIndex && permanent.tapped && game.isCreature(permanent),
  );
// Every web-slinging cost the card could be cast for as this face: its own first, then what permanents give it.
const costsOf = (game: any, playerIndex: number, spellDef: CardDef): Cost[] => {
  const own = COSTS.get(spellDef.name);
  const given = (game.battlefield as Perm[])
    .filter(permanent => permanent.ctrl === playerIndex)
    .map(permanent => GIVERS.get(game.defOf(permanent).name))
    .filter(giver => giver?.test(spellDef))
    .map(giver => giver!.cost);
  return [...(own ? [own] : []), ...given];
};

export const webSlinging: Mechanic = {
  // The name sorts ahead of "faces" on purpose: a cast that names both a face and a creature to return is a
  // web-slinging cast of that face, and the first mechanic to claim a cast action keeps it.
  name: 'alternative cost: web-slinging',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  legalKey: 'webSling',

  // ponytail: web-slinging is offered for cards in hand only, as sneak is. A card played from exile with a
  // permission could be web-slung too; CastRoute would need to carry that permission's terms to do it.
  route(game, playerIndex, action) {
    if (action.webSling === undefined) {
      return undefined;
    }
    const card: Card = game.inHand(playerIndex, action.card);
    const { face } = action;
    if (face !== undefined && !def(card.name).faces?.includes(face)) {
      throw err('bad_action', `${card.name} cannot be cast as "${face}".`);
    }
    const spellDef = def(face ?? card.name);
    const costs = costsOf(game, playerIndex, spellDef);
    const cost = costs[action.webCost ?? 0];
    if (!cost) {
      throw err(
        'no_web_slinging',
        `${spellDef.name} has no web-slinging cost${costs.length ? ' with that number' : ''}.`,
      );
    }
    // ponytail: the creature must already be tapped when the spell is cast. The engine pays mana by itself, so a
    // creature cannot be tapped for mana first and then returned as CR 601.2h would allow.
    const returned = tapped(game, playerIndex).find(permanent => permanent.id === action.webSling);
    if (!returned) {
      throw err(
        'web_slinging_cost',
        'Web-slinging needs "webSling" set to a tapped creature you control; it returns to its owner\'s hand.',
      );
    }
    return {
      card,
      face,
      zone: game.players[playerIndex].hand,
      cost,
      exclude: [],
      exileAfter: false,
      note: `${face ? ` as ${face}` : ''} using web-slinging, returning ${game.label(returned)}`,
      check() {},
      pay() {
        if (COSTS.has(spellDef.name)) {
          game.webs ??= {};
          game.webs[card.id] = { mv: game.defOf(returned).mv, fresh: true } satisfies Paid;
        }
        game.leave(returned, 'hand');
      },
    };
  },

  legal(game, playerIndex, out) {
    const creatures = tapped(game, playerIndex);
    if (!creatures.length) {
      return;
    }
    for (const card of game.players[playerIndex].hand as Card[]) {
      for (const face of [undefined, ...(def(card.name).faces ?? [])]) {
        costsOf(game, playerIndex, def(face ?? card.name)).forEach((cost, webCost) => {
          const option = game.castOption(playerIndex, card, cost, face);
          if (option) {
            out.webSling.push({ ...option, webCost, webSlingOptions: creatures.map(creature => creature.id) });
          }
        });
      }
    }
  },

  entering(game, permanent) {
    const paid: Paid | undefined = game.webs?.[permanent.card.id];
    if (!paid) {
      return;
    }
    delete game.webs[permanent.card.id];
    // A payment that is still fresh never reached a spell, and a permanent that was not cast was not web-slung.
    if (permanent.cast?.by === undefined || paid.fresh) {
      return;
    }
    (permanent as any).webSlung = paid;
  },
};
