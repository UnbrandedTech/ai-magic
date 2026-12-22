// Plot: a special action taken at sorcery speed. The player pays the plot cost and exiles the card from their hand;
// on a later turn they may cast it from exile, as a sorcery, without paying its mana cost. Other cards can make a
// card in exile plotted too, which is what plotCard is for. A permanent's `plot` hook gives the top card of its
// controller's library a plot cost, and lets them plot it from there.
import { type CardDef, type Cost, def, type Mode, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, costText, err } from '../engine/types.ts';

const FLAG = 'plot';
const COSTS = new WeakMap<CardDef, Cost>();
const TRIGGERS = new WeakMap<CardDef, Mode[]>();
const FREE: Cost = { generic: 0, pips: [] };

/**
 * Marks a card as having plot with this cost.
 */
export const withPlot = (cardDef: CardDef, cost: string) => {
  COSTS.set(cardDef, parseCost(cost));
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * A card that plots other cards switches the mechanic on with this.
 */
export const usesPlot = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * The ability of a card that triggers when that card becomes plotted.
 */
export const whenPlotted = (cardDef: CardDef, ...modes: Mode[]) => TRIGGERS.set(cardDef, modes);

const plottedOn = (card: Card): number | undefined => (card as any).plotted;
export const isPlotted = (game: any, card: Card) =>
  plottedOn(card) !== undefined &&
  (card as any).plottedAs === (card.zc ?? 0) &&
  game.players[card.owner].exile.includes(card);

/**
 * Makes a card that is already in its owner's exile plotted, as the object it is there (CR 400.7), and queues its
 * "becomes plotted" ability.
 */
export function plotCard(game: any, card: Card) {
  Object.assign(card, { plotted: game.turn, plottedAs: card.zc ?? 0 });
  game.grants.delete(card.id);
  game.event(`${card.name} becomes plotted.`);
  const modes = TRIGGERS.get(def(card.name));
  if (modes) {
    game.trigQ.push({
      id: game.newId('t'),
      ctrl: card.owner,
      source: '',
      name: card.name,
      trig: { on: 'plotted', modes },
      kws: new Set(),
      ev: { player: card.owner, card },
    });
  }
}

// The cards this player may plot from where they are: those in hand, and the top card of their library when a
// permanent's `plot` hook gives it plot.
const plottable = (game: any, playerIndex: number): Card[] => {
  const { hand, library } = game.players[playerIndex];
  return library.length && game.holders('h:plot').size ? [...hand, library[0]] : hand;
};
// What plotting a card from hand (or the top of the library) costs this player right now, or undefined when the
// card has no plot there.
// ponytail: a permanent changes the cost through a "plotLess" flag worth {2}; give it a hook if a second card needs one.
const plotCost = (game: any, playerIndex: number, card: Card): Cost | undefined => {
  const onTop = game.players[playerIndex].library[0] === card;
  const given = (): string | undefined => {
    for (const source of game.holders('h:plot')) {
      const text = game.defOf(source).h?.plot?.(game, source, playerIndex, def(card.name));
      if (text !== undefined) {
        return text;
      }
    }
    return undefined;
  };
  const text = onTop ? given() : undefined;
  const cost = onTop ? text !== undefined && parseCost(text) : COSTS.get(def(card.name));
  if (!cost) {
    return undefined;
  }
  return { ...cost, generic: Math.max(0, cost.generic - 2 * game.has(playerIndex, 'plotLess')) };
};
const castable = (game: any, playerIndex: number, card: Card) =>
  card.owner === playerIndex && isPlotted(game, card) && plottedOn(card)! < game.turn;

export const plot: Mechanic = {
  name: 'plot',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  legalKey: 'plot',

  legal(game, playerIndex, out) {
    if (!game.sorceryTime(playerIndex)) {
      return;
    }
    for (const card of plottable(game, playerIndex)) {
      const cost = plotCost(game, playerIndex, card);
      const from = game.players[playerIndex].hand.includes(card) ? {} : { from: 'library' };
      if (cost && game.plan(playerIndex, cost)) {
        out.plot.push({ card: card.id, name: card.name, cost: costText(cost), ...from });
      }
    }
    for (const card of game.players[playerIndex].exile as Card[]) {
      if (castable(game, playerIndex, card)) {
        const option = game.castOption(playerIndex, card, FREE);
        if (option) {
          out.cast.push({ ...option, from: 'exile', plotted: true });
        }
      }
    }
  },

  // Casting a plotted card from exile: free, at sorcery speed, on a turn after the one it was plotted on.
  route(game, playerIndex, action) {
    const card: Card | undefined = game.players[playerIndex].exile.find(
      (entry: Card) => (entry.id === action.card || entry.name === action.card) && isPlotted(game, entry),
    );
    if (!card || game.granted(card)) {
      return undefined;
    }
    return {
      card,
      zone: game.players[playerIndex].exile,
      cost: FREE,
      exclude: [],
      exileAfter: false,
      note: ' from exile, where it was plotted,',
      check() {
        if (plottedOn(card)! >= game.turn) {
          throw err('timing', `${card.name} was plotted this turn. It can be cast on a later turn.`);
        }
        if (!game.sorceryTime(playerIndex)) {
          throw err('timing', `A plotted card is cast as a sorcery: during your main phase while the stack is empty.`);
        }
        if (def(card.name).cost.x && action.x) {
          throw err('bad_action', `${card.name} is cast without paying its mana cost, so X is 0.`);
        }
      },
      pay() {
        delete (card as any).plotted;
      },
    };
  },

  actions: {
    plot(game, playerIndex, action) {
      const player = game.players[playerIndex];
      const card: Card =
        plottable(game, playerIndex).find(entry => entry.id === action.card) ?? game.inHand(playerIndex, action.card);
      const fromHand = player.hand.includes(card);
      const cost = plotCost(game, playerIndex, card);
      if (!cost) {
        throw err('no_plot', `${card.name} has no plot cost.`);
      }
      const lock = game.locked();
      if (lock) {
        throw err('timing', lock);
      }
      if (!game.sorceryTime(playerIndex)) {
        throw err('timing', 'You can plot a card only during your own main phase while the stack is empty.');
      }
      const plan = game.plan(playerIndex, cost);
      if (!plan) {
        throw err('insufficient_mana', `You cannot pay ${costText(cost)} to plot ${card.name}.`);
      }
      game.pay(playerIndex, plan);
      const zone = fromHand ? player.hand : player.library;
      player.exile.push(zone.splice(zone.indexOf(card), 1)[0]);
      game.event(
        `${player.name} pays ${costText(cost)} and exiles ${card.name} from ${fromHand ? 'their hand' : 'the top of their library'}.`,
      );
      plotCard(game, card);
      game.passes = 0;
    },
  },
};
