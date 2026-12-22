// Sneak: during the declare blockers step, once blockers are declared, a player may cast the card for its sneak
// cost by also returning an unblocked attacker they control to its owner's hand. A permanent cast this way enters
// tapped and attacking whatever the returned creature was attacking. A permanent's `sneak` hook gives cards in its
// controller's graveyard a sneak cost and lets them be cast from there with it.
import { type CardDef, type Cost, def, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, err, type Perm } from '../engine/types.ts';

const FLAG = 'sneak';
const COSTS = new Map<string, Cost>();

/**
 * What a sneak cast remembers: what the returned creature was attacking, and the turn it happened.
 */
interface Paid {
  target?: string;
  turn: number;
  fresh: boolean;
}

/**
 * Marks a card as having sneak with this cost.
 */
export const withSneak = (cardDef: CardDef, cost: string) => {
  COSTS.set(cardDef.name, parseCost(cost));
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * A card that gives other cards sneak (Hooks.sneak) switches the mechanic on with this.
 */
export const givesSneak = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

// The sneak cost a card has where it is: its own in hand, and in its owner's graveyard the one a permanent gives it.
// ponytail: from the graveyard a card's own sneak is used when it has one, and the first permanent's otherwise, so
// a player cannot pick between two; give the action a choice if two costs ever differ in a way that matters.
const sneakCost = (game: any, playerIndex: number, card: Card): Cost | undefined => {
  const player = game.players[playerIndex];
  if (player.hand.includes(card)) {
    return COSTS.get(card.name);
  }
  if (!player.graveyard.includes(card)) {
    return undefined;
  }
  for (const source of game.holders('h:sneak')) {
    const given = game.defOf(source).h?.sneak?.(game, source, playerIndex, def(card.name));
    if (given) {
      return COSTS.get(card.name) ?? parseCost(given);
    }
  }
  return undefined;
};
const sneakable = (game: any, playerIndex: number): Card[] => [
  ...game.players[playerIndex].hand,
  ...(game.holders('h:sneak').size ? game.players[playerIndex].graveyard : []),
];
/**
 * Whether this spell's sneak cost was paid, for an instant or sorcery; a truthy answer says what is being attacked.
 */
export const sneakPaid = (ctx: any): Paid | undefined => ctx.item?.sneak;
/**
 * Whether this permanent's sneak cost was paid, and if `thisTurn` is set, whether that happened this turn.
 */
export const sneakedIn = (game: any, permanent: any, thisTurn = false) =>
  permanent?.sneaked !== undefined && (!thisTurn || permanent.sneaked === game.turn);

// The attackers a player could return: theirs, unblocked, once blockers have been declared.
const unblocked = (game: any, playerIndex: number): Perm[] =>
  game.step === 'declareBlockers' && !game.pending && game.combat
    ? game.combat.attackers
        .filter((attack: any) => !attack.blocked && !attack.blockers.length)
        .map((attack: any) => game.perm(attack.id))
        .filter((permanent?: Perm) => permanent?.ctrl === playerIndex)
    : [];

// ponytail: the engine's timing check has no opening for an alternative cost that changes when a card may be cast,
// so the card is lent flash for the length of that one check. Give CastRoute a timing override and drop this.
let lent: CardDef | undefined;
const takeBack = () => {
  if (lent) {
    lent.keywords.splice(lent.keywords.indexOf('flash'), 1);
  }
  lent = undefined;
};
const lend = (cardDef: CardDef) => {
  takeBack();
  if (cardDef.keywords.includes('flash')) {
    return;
  }
  cardDef.keywords.push('flash');
  lent = cardDef;
};

export const sneak: Mechanic = {
  name: 'sneak',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  legalKey: 'sneak',

  route(game, playerIndex, action) {
    takeBack();
    if (action.sneak === undefined) {
      return undefined;
    }
    const card: Card | undefined = sneakable(game, playerIndex).find(
      entry => entry.id === action.card || entry.name === action.card,
    );
    if (!card) {
      throw err('card_not_in_hand', `${action.card} is not a card you may cast with sneak.`);
    }
    const cardDef = def(card.name);
    const cost = sneakCost(game, playerIndex, card);
    if (!cost) {
      throw err('no_sneak', `${card.name} has no sneak cost there.`);
    }
    const returned = unblocked(game, playerIndex).find(permanent => permanent.id === action.sneak);
    if (!returned) {
      throw err(
        'sneak_cost',
        'Sneak needs "sneak" set to an unblocked attacker you control, during the declare blockers step after blockers are declared; it returns to its owner\'s hand.',
      );
    }
    // Everything the engine's own check could refuse is refused here first, so the lent flash is always taken back.
    const lock = game.locked() ?? cardDef.h?.castable?.(game, playerIndex);
    if (lock) {
      throw err('timing', lock);
    }
    if (!cardDef.supported) {
      throw err('unsupported_card', `${card.name} is not implemented by this engine.`);
    }
    lend(cardDef);
    return {
      card,
      zone: game.whereIs(card).cards,
      cost,
      exclude: [], // the returned creature may still be tapped for mana first (CR 601.2h: costs in any order)
      exileAfter: false,
      note: ` with sneak, returning ${game.label(returned)}`,
      check: takeBack,
      pay() {
        const attack = game.combat.attackers.find((entry: any) => entry.id === returned.id);
        game.sneaks ??= {};
        game.sneaks[card.id] = { target: attack?.target, turn: game.turn, fresh: true } satisfies Paid;
        game.leave(returned, 'hand');
        game.combat.attackers = game.combat.attackers.filter((entry: any) => entry.id !== returned.id);
      },
    };
  },

  legal(game, playerIndex, out) {
    const attackers = unblocked(game, playerIndex);
    if (!attackers.length) {
      return;
    }
    for (const card of sneakable(game, playerIndex)) {
      const cost = sneakCost(game, playerIndex, card);
      if (cost) {
        lend(def(card.name));
        let option: any;
        try {
          option = game.castOption(playerIndex, card, cost);
        } finally {
          takeBack();
        }
        if (option) {
          const from = game.players[playerIndex].hand.includes(card) ? {} : { from: 'graveyard' };
          out.sneak.push({ ...option, ...from, sneakOptions: attackers.map(permanent => permanent.id) });
        }
      }
    }
  },

  // The spell on the stack learns that its sneak cost was paid; any other cast of the card forgets an old payment.
  cast(game, item: any) {
    const paid: Paid | undefined = item.card && game.sneaks?.[item.card.id];
    if (paid?.fresh) {
      paid.fresh = false;
      item.sneak = paid;
    } else if (paid) {
      delete game.sneaks[item.card.id];
    }
  },

  entering(game, permanent) {
    const paid: Paid | undefined = game.sneaks?.[permanent.card.id];
    if (!paid) {
      return;
    }
    delete game.sneaks[permanent.card.id];
    // A sneak spell resolves in the step it was cast in, so anything older is a payment for a spell that was countered.
    if (permanent.cast?.by === undefined || paid.turn !== game.turn || game.step !== 'declareBlockers') {
      return;
    }
    (permanent as any).sneaked = game.turn;
    if (!game.isCreature(permanent)) {
      return;
    }
    permanent.tapped = true;
    // CR 506.4c-style: with the planeswalker it would attack gone, it enters tapped but is not attacking.
    if (!game.combat || (paid.target && !game.perm(paid.target))) {
      return;
    }
    game.combat.attackers.push({ id: permanent.id, blockers: [], blocked: false, target: paid.target });
    game.event(`${game.label(permanent)} enters tapped and attacking.`);
  },
};
