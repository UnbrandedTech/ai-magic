// Conspire (CR 702.78): as a player casts the spell they may tap two untapped creatures they control that each share
// a colour with it, and when they do, they copy the spell and may choose new targets for the copy (a copy of a
// permanent spell becomes a token). A permanent gives spells conspire through its `conspire` hook. A cast entry
// lists the creatures that could be tapped, and the cast action names two in "conspire".
import { type CardDef, def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { err, type Perm } from '../engine/types.ts';

type Game = any;

const hasConspire = (game: Game, playerIndex: number, cardDef: CardDef) =>
  [...game.holders('h:conspire')].some((source: Perm) =>
    game.defOf(source).h?.conspire?.(game, source, playerIndex, cardDef),
  );
const helpers = (game: Game, playerIndex: number, cardDef: CardDef): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) =>
      permanent.ctrl === playerIndex &&
      !permanent.tapped &&
      game.isCreature(permanent) &&
      game.colorsOf(permanent).some((color: string) => cardDef.colors.includes(color)),
  );

export const conspire: Mechanic = {
  name: 'conspire',
  uses: cardDef => !!cardDef.h?.conspire,

  legal(game, playerIndex, out) {
    for (const option of out.cast) {
      const spellDef = def(option.castAs ?? option.face ?? option.name);
      if (!hasConspire(game, playerIndex, spellDef)) {
        continue;
      }
      const ids = helpers(game, playerIndex, spellDef).map(permanent => permanent.id);
      if (ids.length >= 2) {
        option.conspire = `optional: send "conspire" with the ids of two untapped creatures you control from conspireOptions, which share a colour with this spell, to tap them as you cast it; then the spell is copied and you may choose new targets for the copy. Creatures you tap for mana cannot also be tapped for this`;
        option.conspireOptions = ids;
      }
    }
  },

  castCosts(game, playerIndex, cardDef, action) {
    if (action.conspire === undefined) {
      return [];
    }
    const ids: string[] = [action.conspire].flat();
    const chosen = () => {
      const ready = helpers(game, playerIndex, cardDef);
      const found = ids.map(id => ready.find(permanent => permanent.id === id));
      return new Set(ids).size === 2 && found.every(Boolean) ? (found as Perm[]) : undefined;
    };
    if (!hasConspire(game, playerIndex, cardDef) || !chosen()) {
      throw err(
        'bad_action',
        '"conspire" must be two untapped creatures you control that share a colour with the spell.',
      );
    }
    return [
      {
        can: () => !!chosen(),
        pay: (_game, _holder, _playerIndex, paid, next) => {
          for (const permanent of chosen() ?? []) {
            game.tap(permanent);
          }
          paid.conspire = true;
          next();
        },
      },
    ];
  },

  cast(game, item) {
    if (!item.paid?.conspire) {
      return;
    }
    game.stackFnLater(
      item.ctrl,
      item.name,
      'Conspire: copy the spell, and you may choose new targets for the copy.',
      () => {
        if (game.stack.includes(item)) {
          game.copySpell(item, item.ctrl);
        }
      },
    );
  },
};
