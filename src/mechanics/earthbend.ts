// Earthbend N: target land you control becomes a 0/0 creature with haste that is still a land, and gets N +1/+1
// counters. When it dies or is exiled, it returns to the battlefield tapped under the control of the player who
// earthbent it. Each earthbending raises an "earthbend" event for cards that watch for it.
import type { TargetSpec } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

type Game = any;

export const LAND_YOU_CONTROL: TargetSpec = { zone: 'bf', filter: { types: ['land'], ctrl: 'you' } };

export const earthbendLand = (game: Game, land: Perm, n: number, playerIndex: number) => {
  if (!game.here(land)) {
    return;
  }
  const { card, token } = land;
  // Becoming a creature now does not make it able to attack sooner than any other permanent: haste does that.
  land.perma = [...(land.perma ?? []), { p: 0, t: 0, kws: ['haste'], add: ['creature'], base: [0, 0] }];
  game.event(`${game.pname(playerIndex)} earthbends ${n}: ${game.label(land)} becomes a 0/0 creature with haste.`);
  game.putCounters(land, '+1/+1', n);
  if (!token) {
    (land.onLeave ??= []).push(() => {
      const zone = game.whereIs(card)?.name;
      if (zone !== 'graveyard' && zone !== 'exile') {
        return;
      }
      game.stackFnLater(playerIndex, 'Earthbend', `Return ${card.name} to the battlefield tapped.`, () => {
        if (game.whereIs(card)?.name === zone && game.take(card)) {
          game.grants.delete(card.id);
          game.enter(card, playerIndex, { tapped: true });
        }
      });
    });
  }
  game.bump(playerIndex, 'earthbent');
  game.emit('earthbend', { player: playerIndex, perm: land, n });
};

export const earthbend: Mechanic = {
  name: 'earthbend',
  // A card that asks whether a land entered under its controller's control this turn needs the count kept below.
  uses: cardDef => /\bearthbend|\bland entered\b/i.test(cardDef.text),
  entering(game, permanent, cardDef) {
    if (cardDef.types.includes('land')) {
      game.bump(permanent.ctrl, 'landEntered');
    }
  },
  ops: {
    // { op: 'earthbend', t, n }: the target land and the number of counters.
    earthbend(game, effect, ctx, permanent) {
      if (permanent) {
        earthbendLand(game, permanent, Math.max(0, game.amt(effect.n, ctx)), ctx.ctrl);
      }
    },
  },
};
