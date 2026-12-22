// Warp: the card may be cast from its owner's hand for its warp cost. A permanent cast that way is exiled at the
// beginning of the next end step, and its owner may cast the card from exile on a later turn. The warped spell is
// modelled as a second face of the card with the warp cost, so the engine's two-faced casting carries it: the
// spell, and the permanent it becomes, show that face, and that is how a card knows it was warped.
import { type CardDef, def, parseCost, TOKENS } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card, Perm } from '../engine/types.ts';

const FLAG = 'warp';
const WARPED = 'warped';
const SUFFIX = ' (warp)';
// The turn in which a spell was last cast for its warp cost, for each game.
const lastWarp = new WeakMap<object, number>();

export const warpedThisTurn = (game: any) => lastWarp.get(game) === game.turn;
/**
 * True for a permanent that was cast for its warp cost, and for a spell on the stack that was.
 */
export const wasWarped = (thing: Perm | { face?: string }) => !!thing.face?.endsWith(SUFFIX);

// The warped face of a card: a copy of its definition as it stands, with the warp cost as its mana cost.
const warpFace = (cardDef: CardDef, cost: string) => {
  const face = cardDef.name + SUFFIX;
  TOKENS[face] = {
    ...cardDef,
    manaCost: cost,
    cost: parseCost(cost),
    faces: undefined,
    flags: [...new Set([...(cardDef.flags ?? []), FLAG, WARPED])],
    h: {
      ...cardDef.h,
      onCast(game, item) {
        lastWarp.set(game, game.turn);
        cardDef.h?.onCast?.(game, item);
      },
    },
  };
  return face;
};

/**
 * Gives a finished card warp with this cost. Call it after the card's other abilities are in place, because the
 * warped face is a copy of the definition as it stands.
 */
export const withWarp = (cardDef: CardDef, cost: string) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  cardDef.faces = [...(cardDef.faces ?? []), warpFace(cardDef, cost)];
};
/**
 * A card that gives other cards warp (Hooks.warp) switches the mechanic on with this.
 */
export const givesWarp = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

// The warp face a permanent's `warp` hook gives a card in this player's hand that has no warp of its own, built the
// first time it is asked for. ponytail: one granted warp cost per card name, which is all one card (Tannuk) needs;
// key the face by its cost too if a second card grants a different one.
const granted = (game: any, playerIndex: number, card: Card): string | undefined => {
  const cardDef = def(card.name);
  if (cardDef.flags?.includes(FLAG) || cardDef.token) {
    return undefined;
  }
  for (const source of game.holders('h:warp')) {
    const cost = game.defOf(source).h?.warp?.(game, source, playerIndex, cardDef);
    if (!cost) {
      continue;
    }
    const face = cardDef.name + SUFFIX;
    if (TOKENS[face]?.manaCost !== cost) {
      warpFace(cardDef, cost);
    }
    return face;
  }
  return undefined;
};

// The warped cards exiled by warp's own trigger, as the objects they became there (card and zone-change stamp).
const exiledWarped = new WeakMap<object, Map<Card, number>>();
/**
 * Whether a card is a warped card in exile (CR 702.185c): exiled by warp and in exile since.
 */
export const isWarpedInExile = (game: any, card: Card) =>
  exiledWarped.get(game)?.get(card) === (card.zc ?? 0) && game.players[card.owner].exile.includes(card);

export const warp: Mechanic = {
  name: 'warp',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // A warp face a permanent gives, cast from hand by sending it as "face".
  route(game, playerIndex, action) {
    if (!action.face?.endsWith(SUFFIX)) {
      return undefined;
    }
    const card: Card | undefined = game.players[playerIndex].hand.find(
      (entry: Card) => entry.id === action.card || entry.name === action.card,
    );
    if (!card || granted(game, playerIndex, card) !== action.face) {
      return undefined;
    }
    const face: string = action.face;
    return {
      card,
      face,
      zone: game.players[playerIndex].hand,
      cost: def(face).cost,
      exclude: [],
      exileAfter: false,
      note: ` as ${face}`,
      check() {},
      pay() {},
    };
  },

  legal(game, playerIndex, out) {
    if (!game.holders('h:warp').size) {
      return;
    }
    for (const card of game.players[playerIndex].hand as Card[]) {
      const face = granted(game, playerIndex, card);
      const option = face && game.castOption(playerIndex, card, def(face).cost, face);
      if (option) {
        out.cast.push(option);
      }
    }
  },

  entered(game, permanent, cardDef) {
    if (!cardDef.flags?.includes(WARPED) || !wasWarped(permanent)) {
      return;
    }
    const { card } = permanent;
    game.later(
      permanent.ctrl,
      cardDef.name,
      'It was cast for its warp cost: exile it. Its owner may cast it from exile on a later turn.',
      () => {
        if (!game.here(permanent)) {
          return;
        }
        game.leave(permanent, 'exile');
        if (!exiledWarped.has(game)) {
          exiledWarped.set(game, new Map());
        }
        exiledWarped.get(game)!.set(card, card.zc ?? 0);
        // ponytail: the permission starts at once, not when the turn ends. No card with warp has flash, so a
        // warped card cannot be cast again during the end step it is exiled in anyway.
        if (!permanent.token && game.players[card.owner].exile.includes(card)) {
          game.grant(card, { by: card.owner, zone: 'exile', spellOnly: true });
        }
      },
    );
  },
};
