// Airbend: exile the permanent or spell. While its card stays exiled, its owner may cast it for {2} rather than
// its mana cost. Each airbending raises an "airbend" event for cards that watch for it.
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card, Perm, StackItem } from '../engine/types.ts';

type Game = any;

// The permission an airbent card carries. A land card gets none, since a land is played and not cast.
const allow = (game: Game, card: Card) => {
  if (!game.players[card.owner].exile.includes(card)) {
    return;
  }
  game.grant(card, { by: card.owner, zone: 'exile', cost: { generic: 2, pips: [] }, spellOnly: true });
};

/**
 * Counts the airbend for the turn ("if you've airbended this turn") and announces it.
 */
export const airbent = (game: Game, playerIndex: number) => {
  game.bump(playerIndex, 'airbent');
  game.emit('airbend', { player: playerIndex });
};

/**
 * Airbends a permanent. A token simply stops existing. `quiet` leaves out the event, for a caller that airbends
 * several things as one action and raises the event itself.
 */
export const airbendPerm = (game: Game, permanent: Perm, playerIndex: number, quiet = false) => {
  if (!game.here(permanent)) {
    return;
  }
  const { card, token } = permanent;
  game.leave(permanent, 'exile');
  if (!token) {
    allow(game, card);
  }
  if (!quiet) {
    airbent(game, playerIndex);
  }
};

/**
 * Airbends a spell: it leaves the stack for exile without resolving. A copy of a spell stops existing.
 */
export const airbendSpell = (game: Game, item: StackItem, playerIndex: number) => {
  if (!game.stack.includes(item)) {
    return;
  }
  game.stack = game.stack.filter((entry: StackItem) => entry !== item);
  game.event(`${item.name} is airbent and exiled.`);
  if (item.card && !item.copy) {
    game.players[item.card.owner].exile.push(item.card);
    allow(game, item.card);
  }
  airbent(game, playerIndex);
};

export const airbend: Mechanic = {
  name: 'airbend',
  uses: cardDef => /\bairbend/i.test(cardDef.text),
  ops: {
    // { op: 'airbend', t }: the target permanent.
    airbend(game, _effect, ctx, permanent) {
      if (permanent) {
        airbendPerm(game, permanent, ctx.ctrl);
      }
    },
  },
};
