/**
 * Cards in libraries, hands, graveyards and exile: searching and milling, looking at hidden cards, casting from
 * other zones, hand size, and what was put into a graveyard this turn.
 *
 * @module
 */
import type { CardDef, Effect, Mode, Trigger } from '../../cards.ts';
import { def } from '../../cards.ts';
import { isPermanent } from './board.ts';
import type { Ctx, G } from './define.ts';
import { flag, fn, hooks, makeMode, trig } from './define.ts';

/**
 * Shows a player something only they should see, then carries on.
 */
export const show = (game: G, playerIndex: number, text: string, then: () => void = () => {}) =>
  game.choose(playerIndex, text, [{ id: 'ok', label: 'Continue' }], 1, 1, then, true);

/**
 * The names of these cards with commas between them, or "nothing" for no cards.
 */
export const names = (cards: any[]) => cards.map(card => card.name).join(', ') || 'nothing';

/**
 * "Put [some of the cards taken off the top of a library] onto the battlefield and the rest on the bottom in a random
 * order." The rest goes down once the others have entered, because a card that does not enter (an Aura with nothing
 * to enchant, which stays in the library) is part of the rest.
 */
export const enterRestBottom = (game: G, playerIndex: number, top: any[], entries: any[]) => {
  game.enterAll(entries);
  game.queue.push(() => {
    const rest = top.filter(
      card =>
        !game.battlefield.some((permanent: any) => permanent.card === card) &&
        ['library', undefined].includes(game.whereIs(card)?.name),
    );
    for (const card of rest) {
      game.take(card);
    }
    game.bottomRandom(playerIndex, rest);
  });
};

// Searches a library for up to `max` cards passing the test, then shuffles. The log names what was found only for
// a search that reveals it (searchRevealed); the opponent sees "a card" otherwise. CR 701.23b: a search for "a card"
// states no quality, so it has to find one when the library has any.
const searching =
  (reveal: boolean) =>
  (
    game: G,
    playerIndex: number,
    what: string,
    test: (cardDef: CardDef) => boolean,
    callback: (card: any) => void,
    max = 1,
    after?: () => void,
  ) => {
    const player = game.players[playerIndex];
    const found = player.library.filter((card: any) => test(def(card.name)));
    const opts = max === 1 ? [...new Map(found.map((card: any) => [card.name, card])).values()] : found;
    const least = /^a card\b(?! named)/.test(what) ? 1 : 0;
    game.emit('searched', { player: playerIndex });
    game.pickCards(
      playerIndex,
      `Search your library for ${what}: choose ${least ? 'one' : `up to ${max}, or nothing`}.`,
      opts,
      least,
      max,
      (cards: any[]) => {
        const find = () => {
          for (const card of cards) {
            game.take(card);
            game.event(`${player.name} searches their library and finds ${reveal ? card.name : 'a card'}.`);
            callback(card);
          }
        };
        // Cards that one search puts onto the battlefield enter at the same time.
        if (cards.length > 1) {
          game.together(find);
        } else {
          find();
        }
        game.shuffle(player.library);
        after?.();
      },
    );
  };

/**
 * Searches a player's library for up to `max` cards that pass the test, hands each to `callback` and then shuffles.
 * The log says only that a card was found, since this search does not reveal it.
 *
 * @param what what is searched for, in the words of the card ("a basic land card"), for the question to the player
 * @param after called once the library is shuffled
 */
export const search = searching(false);

/**
 * As `search`, for a search that reveals what it finds: the log names each card.
 */
export const searchRevealed = searching(true);

/**
 * Mills n cards through the engine, so that the `mill` hooks apply, says which cards they were and returns them.
 */
export const mill = (game: G, playerIndex: number, n: number): any[] => {
  const cards = game.mill(playerIndex, n);
  game.event(`${game.players[playerIndex].name} mills ${names(cards)}.`);
  return cards;
};

/**
 * "Scry n" as an effect of a mode.
 */
export const scryFx = (n: number): Effect => ({ op: 'scry', n });

/**
 * Mills n cards, then lets the player take a permanent card from among them.
 */
export const millAndTake = (game: G, playerIndex: number, n: number) => {
  const player = game.players[playerIndex];
  const cards = mill(game, playerIndex, n);
  game.pickCards(
    playerIndex,
    'You may put a permanent card from among the milled cards into your hand.',
    cards.filter((card: any) => isPermanent(def(card.name)) && player.graveyard.includes(card)),
    0,
    1,
    (list: any[]) => {
      for (const card of list) {
        game.move(card, 'hand');
      }
    },
  );
};

/**
 * Shows a player their opponent's hand, then calls `then` with it.
 */
export const lookAtHand = (game: G, me: number, then: (hand: any[]) => void) => {
  const opp = game.players[1 - me];
  show(game, me, `${opp.name}'s hand: ${names(opp.hand)}.`, () => then(opp.hand));
};

/**
 * "Your maximum hand size is N" (CR 402.2), for the permanent's controller.
 */
export const maxHandSize = (cardDef: CardDef, n: number) => {
  hooks(cardDef).handSize = (_game, source, playerIndex) => (playerIndex === source.ctrl ? n - 7 : 0);
};

/**
 * "At the beginning of your end step, if you have fewer than N cards in hand, draw cards equal to the difference",
 * whose condition is asked again as it resolves.
 */
export const drawUpTo = (cardDef: CardDef, n: number, text: string) =>
  trig(
    cardDef,
    'endStep',
    makeMode(
      text,
      [],
      fn((game, ctx) => game.draw(ctx.ctrl, Math.max(0, n - game.players[ctx.ctrl].hand.length))),
    ),
    { when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].hand.length < n },
  );

/**
 * A triggered ability of the card that works while it is in a graveyard. `self` is { card, ctrl } there, and the
 * effect finds the card as ctx.ev.card; game.same(ctx.ev.ref) says whether it is still that object in the graveyard.
 */
export const fromGraveyard = (cardDef: CardDef, on: string, mode: Mode | Mode[], when: Trigger['when']) => {
  cardDef.gyTrigs ??= [];
  cardDef.gyTrigs.push({ on, modes: [mode].flat(), when });
};

/**
 * Exiles the permanents and returns the cards to the battlefield under their owners' control at the beginning of
 * the next end step, `tapped` or not. A token exiled this way ceases to exist, and a card that has left exile in the
 * meantime stays where it is.
 */
export const exileUntilEnd = (game: G, ctx: Ctx, perms: any[], text: string, tapped = false) => {
  const refs: any[] = [];
  for (const permanent of perms) {
    const { card, token } = permanent;
    game.leave(permanent, 'exile');
    const ref = !token && game.ref(card);
    if (ref?.zone === 'exile') {
      refs.push(ref);
    }
  }
  if (!refs.length) {
    return;
  }
  game.later(ctx.ctrl, ctx.name, text, () => {
    const back = refs.filter(ref => game.same(ref) && game.take(ref.card));
    game.enterAll(back.map(({ card }) => ({ card, ctrl: card.owner, tapped })));
  });
};

/**
 * Its controller may cast spells that pass the test from the top of their library (and, with `lands`, play lands).
 */
export const topOfLibrary = (cardDef: CardDef, test: (top: CardDef) => boolean, terms: any = {}) => {
  flag(cardDef, 'lookTop');
  hooks(cardDef).permit = (game, _source, playerIndex) => {
    const { library } = game.players[playerIndex];
    const top = library[0];
    return top && test(def(top.name)) ? [{ c: top, zone: library, ...terms }] : [];
  };
};

/**
 * Its controller may cast spells that pass the test from their hand without paying their mana costs.
 */
export const freeFromHand = (cardDef: CardDef, test: (held: CardDef) => boolean) => {
  hooks(cardDef).permit = (game, _source, playerIndex) =>
    game.players[playerIndex].hand
      .filter((card: any) => test(def(card.name)))
      .map((card: any) => ({ c: card, zone: game.players[playerIndex].hand, free: true, spellOnly: true }));
};

/**
 * Whether a player has descended this turn (a permanent card was put into their graveyard from anywhere), and how
 * many times (CR 700.11).
 */
export const descendCount = (game: G, playerIndex: number) =>
  game.putIntoGraveyard(playerIndex).filter((record: any) => isPermanent(def(record.card.name))).length;

/**
 * Whether the player has descended this turn: a permanent card was put into their graveyard from anywhere.
 */
export const descended = (game: G, playerIndex: number) => descendCount(game, playerIndex) > 0;

/**
 * Casts the card without paying its mana cost, and exiles it in place of anywhere else it would go.
 */
export const castThenExile = (game: G, playerIndex: number, card: any) =>
  game.castFree(playerIndex, card, { exileAfter: true });

/**
 * Exiles the permanent, then returns the card to the battlefield under its owner's control once the rest of the
 * spell or ability has been carried out. A token exiled this way ceases to exist. `extra` is called with what the
 * card enters as, and `counters` are the counters it enters with.
 */
export const blink = (game: G, permanent: any, ctx: Ctx, extra: (returned: any) => void = () => {}, counters?: any) => {
  const { card, token: wasToken } = permanent;
  game.leave(permanent, 'exile');
  if (wasToken) {
    return;
  }
  game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
    if (game.players[card.owner].exile.includes(card) && game.take(card)) {
      game.enter(card, card.owner, { counters, afterEntering: extra });
    }
  });
};

/**
 * Exiles the permanent and returns the card to the battlefield under its owner's control at once, with any option
 * of enter() in `extra`. Returns what the card enters as, which is nothing for a token.
 */
export const flicker = (game: G, permanent: any, extra: any = {}) => {
  const { card, token: wasToken } = permanent;
  game.leave(permanent, 'exile');
  if (wasToken || !game.players[card.owner].exile.includes(card) || !game.take(card)) {
    return undefined;
  }
  return game.enter(card, card.owner, extra);
};

/**
 * "Look at the top n cards of your library. You may reveal a card that passes the test from among them and put it
 * into your hand. Put the rest on the bottom of your library in a random order." `what` names that card for the
 * prompt, `max` is how many may be taken when that is more than one, and `take` does something else with each card
 * taken than putting it into the hand. The player is shown the cards even when none of them can be taken.
 */
export const dig = (
  game: G,
  playerIndex: number,
  n: number,
  test: (cardDef: CardDef) => boolean,
  options: { what?: string; max?: number; take?: (card: any) => void } = {},
) => {
  const player = game.players[playerIndex];
  const top = player.library.splice(0, n);
  if (!top.length) {
    return;
  }
  const {
    max = 1,
    what = max > 1 ? `up to ${max} cards` : 'a card',
    take = (card: any) => player.hand.push(card),
  } = options;
  const finish = (cards: any[]) => {
    if (cards.length) {
      game.event(`${player.name} reveals ${names(cards)}.`);
    }
    for (const card of cards) {
      top.splice(top.indexOf(card), 1);
      take(card);
    }
    game.bottomRandom(playerIndex, top);
  };
  const fits = top.filter((card: any) => test(def(card.name)));
  if (!fits.length) {
    show(game, playerIndex, `You look at ${names(top)}. They go on the bottom of your library in a random order.`, () =>
      finish([]),
    );
    return;
  }
  game.pickCards(
    playerIndex,
    `You look at ${names(top)}. You may reveal ${what} from among them; the rest go on the bottom of your library in a random order.`,
    fits,
    0,
    max,
    finish,
  );
};
