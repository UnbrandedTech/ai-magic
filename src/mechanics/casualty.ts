// Casualty N (CR 702.153): as a player casts the spell they may sacrifice a creature with power N or more, and when
// they do, they copy the spell and may choose new targets for the copy. A permanent gives spells casualty through
// its `casualty` hook. A cast entry lists the creatures that could be sacrificed, and the cast action names one in
// "casualty".
import { type CardDef, def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { err, type Perm } from '../engine/types.ts';

type Game = any;

// The casualty N a spell this player casts has, the highest a permanent gives it, or 0 for none.
const casualtyOf = (game: Game, playerIndex: number, cardDef: CardDef): number =>
  Math.max(
    0,
    ...[...game.holders('h:casualty')].map(
      (source: Perm) => game.defOf(source).h?.casualty?.(game, source, playerIndex, cardDef) ?? 0,
    ),
  );
const fodder = (game: Game, playerIndex: number, n: number): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) =>
      permanent.ctrl === playerIndex &&
      game.isCreature(permanent) &&
      game.power(permanent) >= n &&
      game.canSacrifice(permanent),
  );

export const casualty: Mechanic = {
  name: 'casualty',
  uses: cardDef => !!cardDef.h?.casualty,

  legal(game, playerIndex, out) {
    for (const option of out.cast) {
      const n = casualtyOf(game, playerIndex, def(option.castAs ?? option.face ?? option.name));
      const ids = n ? fodder(game, playerIndex, n).map(permanent => permanent.id) : [];
      if (ids.length) {
        option.casualty = `optional: send "casualty" with the id of a creature you control with power ${n} or more, from casualtyOptions, to sacrifice it as you cast this spell; then the spell is copied and you may choose new targets for the copy`;
        option.casualtyOptions = ids;
      }
    }
  },

  castCosts(game, playerIndex, cardDef, action) {
    if (action.casualty === undefined) {
      return [];
    }
    const n = casualtyOf(game, playerIndex, cardDef);
    const fits = () => fodder(game, playerIndex, n).find(permanent => permanent.id === action.casualty);
    if (!n || !fits()) {
      throw err('bad_action', `"casualty" must be a creature you control with power ${n || 'N'} or more to sacrifice.`);
    }
    return [
      {
        can: () => !!fits(),
        pay: (_game, _holder, _playerIndex, paid, next) => {
          game.sacrifice(fits());
          paid.casualty = true;
          next();
        },
      },
    ];
  },

  // "When you do, copy the spell": a reflexive trigger, so the copy goes on the stack above the spell.
  cast(game, item) {
    if (!item.paid?.casualty) {
      return;
    }
    game.stackFnLater(
      item.ctrl,
      item.name,
      'Casualty: copy the spell, and you may choose new targets for the copy.',
      () => {
        if (game.stack.includes(item)) {
          game.copySpell(item, item.ctrl);
        }
      },
    );
  },
};
