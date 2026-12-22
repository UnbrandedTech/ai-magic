// Face-down permanents (CR 708): a card cast face down with disguise (CR 702.168) or put onto the battlefield
// face down by cloak (CR 701.56) is a 2/2 creature with ward {2} and nothing else, until its controller turns it
// face up as a special action by paying its disguise cost, or its mana cost when a cloaked card is a creature card.
// A card manifested with manifest dread (CR 701.62) is the same without ward. The face-down permanent shows one of
// the definitions below as its `face`; turning it up clears the face.
import { blank, type CardDef, type Cost, def, parseCost, TOKENS } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, costText, err, type Perm } from '../engine/types.ts';

type Game = any;

export const FACE_DOWN = 'Face-Down Creature';
export const MANIFESTED = 'Manifested Creature';
const MASK = 'a face-down spell';
const masked = new WeakMap<Card, string>();

TOKENS[FACE_DOWN] = {
  ...blank(FACE_DOWN),
  faceDown: true,
  rarity: 'common',
  typeLine: 'Creature',
  types: ['creature'],
  power: 2,
  toughness: 2,
  ward: 2,
  h: {
    // "Face-down spells you cast this turn cost {1} less": cards count the reduction in a stat of the turn.
    less: (game: Game, playerIndex: number) => game.players[playerIndex].stats.faceDownLess ?? 0,
    // ponytail: the engine's cast line names the card, which would tell the opponent what was cast face down, so
    // the route below hides the name while that line is written and this puts it back. Give CastRoute a public
    // name for the log if another mechanic ever needs the same.
    onCast(_game: Game, item: any) {
      const real = masked.get(item.card);
      if (real) {
        item.card.name = real;
      }
      masked.delete(item.card);
    },
  },
};

TOKENS[MANIFESTED] = {
  ...blank(MANIFESTED),
  faceDown: true,
  rarity: 'common',
  typeLine: 'Creature',
  types: ['creature'],
  power: 2,
  toughness: 2,
};

const COSTS = new Map<CardDef, Cost | null>();
/**
 * The disguise cost printed on a card, or null when it has none.
 */
export function disguiseOf(cardDef: CardDef): Cost | null {
  if (!COSTS.has(cardDef)) {
    const found = cardDef.text.match(/^Disguise ((?:\{[^}]+\})+)/m);
    COSTS.set(cardDef, found ? parseCost(found[1]) : null);
  }
  return COSTS.get(cardDef)!;
}

export const isFaceDown = (permanent: Perm) => permanent.face === FACE_DOWN || permanent.face === MANIFESTED;
/**
 * The card a face-down permanent really is.
 */
export const hiddenDef = (permanent: Perm) => def(permanent.as ?? permanent.card.name);
const permanentCard = (cardDef: CardDef) => !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery');

/**
 * "As this permanent is turned face up": what a card does at that moment, by card name. It is not a trigger.
 */
export const AS_TURNED_UP = new Map<string, (game: Game, permanent: Perm, x: number) => void>();
/**
 * A permanent with this flag stops its controller's opponents turning permanents face up during its controller's turn.
 */
export const LOCK = 'faceDownLock';
// A permanent can't be turned face up while a LOCK applies to it or while it has "can't be turned face up".
const locked = (game: Game, permanent: Perm) =>
  game.flagged(LOCK).some((source: Perm) => source.ctrl !== permanent.ctrl && game.active === source.ctrl) ||
  game.kws(permanent).has("can't be turned face up");

/**
 * Turns a face-down permanent face up. An instant or sorcery card stays face down (CR 708.9). `x` is the value
 * chosen for X in the cost that was paid, for abilities that ask.
 */
export function turnUp(game: Game, permanent: Perm, x = 0) {
  if (!isFaceDown(permanent) || !game.here(permanent) || !permanentCard(hiddenDef(permanent))) {
    return false;
  }
  if (locked(game, permanent)) {
    return false;
  }
  game.turnFace(permanent, undefined);
  delete (permanent as any).cloaked;
  delete (permanent as any).manifested;
  game.event(`${game.pname(permanent.ctrl)} turns ${game.label(permanent)} face up.`);
  AS_TURNED_UP.get(game.defOf(permanent).name)?.(game, permanent, x);
  game.turnLog.turnedUp.push({ player: permanent.ctrl, perm: permanent.id });
  game.emit('turnedUp', { perm: permanent, player: permanent.ctrl, x });
  return true;
}

/**
 * Cloak: the card goes onto the battlefield face down under that player's control.
 */
export function cloak(game: Game, playerIndex: number, card: Card): Perm | undefined {
  if (!game.take(card)) {
    return undefined;
  }
  const permanent = game.enter(card, playerIndex, { face: FACE_DOWN });
  permanent.cloaked = true;
  return permanent;
}

/**
 * Manifest dread: the player looks at the top two cards of their library, puts one of them onto the battlefield face
 * down as a 2/2 creature and the other into their graveyard. `then` receives the face-down permanent, if there was a
 * card to manifest, and the cards put into the graveyard this way, and the `manifestDread` event names the same as
 * `perm` and `cards`. Like a cloaked card, it can be turned face up for its mana cost when it is a creature card.
 */
export function manifestDread(
  game: Game,
  playerIndex: number,
  then?: (permanent: Perm | undefined, buried: Card[]) => void,
) {
  const top: Card[] = game.players[playerIndex].library.slice(0, 2);
  const finish = (chosen?: Card) => {
    let permanent: Perm | undefined;
    if (chosen && game.take(chosen)) {
      permanent = game.enter(chosen, playerIndex, { face: MANIFESTED });
      (permanent as any).manifested = true;
    }
    const buried = top.filter(card => card !== chosen);
    for (const card of buried) {
      game.move(card, 'graveyard');
    }
    game.event(
      `${game.pname(playerIndex)} manifests dread${buried.length ? ` and puts ${buried.map(card => card.name).join(', ')} into their graveyard` : ''}.`,
    );
    game.emit('manifestDread', { player: playerIndex, perm: permanent, cards: buried });
    then?.(permanent, buried);
  };
  game.pickCards(
    playerIndex,
    'Manifest dread: choose the card to put onto the battlefield face down as a 2/2 creature; the other goes into your graveyard.',
    top,
    1,
    1,
    ([chosen]: Card[]) => finish(chosen),
  );
}

/**
 * Generic mana a card's disguise cost is reduced by, by card name.
 */
export const DISGUISE_LESS = new Map<string, (game: Game, permanent: Perm) => number>();

// The costs its controller may pay to turn this face-down permanent face up.
function upCosts(game: Game, permanent: Perm): Cost[] {
  const cardDef = hiddenDef(permanent);
  const out: Cost[] = [];
  const cost = disguiseOf(cardDef);
  const less = DISGUISE_LESS.get(cardDef.name)?.(game, permanent) ?? 0;
  if (cost) {
    out.push({ ...cost, generic: Math.max(0, cost.generic - less) });
  }
  if (((permanent as any).cloaked || (permanent as any).manifested) && cardDef.types.includes('creature')) {
    out.push(cardDef.cost);
  }
  return out;
}

// The cards with disguise this player could cast face down now, from their hand or under a permission that allows a
// face-down creature spell, with where each is.
const maskable = (game: Game, playerIndex: number): { card: Card; zone: Card[]; held?: any }[] =>
  game
    .castableCards(playerIndex)
    .filter(
      (entry: any) =>
        disguiseOf(def(entry.card.name)) &&
        !entry.held?.face &&
        (!entry.held?.spellIs || entry.held.spellIs(TOKENS[FACE_DOWN])),
    );

export const disguise: Mechanic = {
  name: 'disguise',
  uses: cardDef =>
    cardDef.name === FACE_DOWN ||
    cardDef.name === MANIFESTED ||
    /\b(disguise|cloaks?|manifests? dread|face[- ]down|face up)\b/i.test(cardDef.text),

  // A card with disguise is cast face down for {3} from wherever its owner may cast it (CR 702.168a): the hand, or a
  // zone a permission covers, as long as that permission allows a face-down 2/2 creature spell.
  route(game, playerIndex, action) {
    if (action.face !== FACE_DOWN) {
      return undefined;
    }
    const named = (entry: { card: Card }) => entry.card.id === action.card || entry.card.name === action.card;
    const found = maskable(game, playerIndex).find(named);
    if (!found) {
      const held = game.castableCards(playerIndex).find(named);
      if (!held) {
        throw err('card_not_in_hand', `You cannot cast a card "${action.card}" from where it is.`);
      }
      throw err('bad_action', `${held.card.name} has no disguise you may use there, so it cannot be cast face down.`);
    }
    const { card } = found;
    const real = card.name;
    return {
      card,
      face: FACE_DOWN,
      zone: found.zone,
      ...(found.held && { permit: found.held }),
      cost: parseCost('{3}'),
      exclude: [],
      exileAfter: false,
      note: '',
      check() {},
      pay() {
        masked.set(card, real);
        card.name = MASK;
      },
    };
  },

  legal(game, playerIndex, out) {
    for (const { card, held } of maskable(game, playerIndex)) {
      const option = game.castOption(playerIndex, card, parseCost('{3}'), FACE_DOWN);
      if (option) {
        out.cast.push({ ...option, ...(held && { from: game.whereIs(card)?.name }) });
      }
    }
  },

  // Counted for cards that ask whether a face-down creature entered under a player's control this turn.
  entered(game, permanent, cardDef) {
    if (cardDef.name === FACE_DOWN || cardDef.name === MANIFESTED) {
      game.bump(permanent.ctrl, 'faceDownEntered');
    }
  },

  // Turning face up is offered as an ability of the face-down permanent, one for each cost that may be paid.
  abilities(game, permanent, _cardDef, out) {
    if (!isFaceDown(permanent) || locked(game, permanent)) {
      return;
    }
    for (const cost of upCosts(game, permanent)) {
      const text = `Turn ${hiddenDef(permanent).name} face up: ${cost.x ? '{X}' : ''}${costText(cost)}`;
      out.push({
        cost: { mana: cost },
        text,
        kind: 'turnFaceUp',
        modes: [{ text, targets: [], effects: [] }],
        turnUp: true,
      } as any);
    }
  },

  // It is a special action (CR 116.2b): once the cost is paid the permanent turns up, and nothing uses the stack.
  // The X of a disguise cost with {X} is the x sent with the action, which the engine has charged already.
  activating(game, _playerIndex, permanent, ability, _mode, _targets, x = 0) {
    if (!(ability as any).turnUp) {
      return undefined;
    }
    return {
      paid() {
        turnUp(game, permanent, ability.cost.mana?.x ? x : 0);
        return null;
      },
    };
  },
};
