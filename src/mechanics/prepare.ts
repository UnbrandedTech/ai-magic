// Prepare: a creature that carries a spell. While the creature is prepared its controller may cast a copy of that
// spell, which unprepares the creature.
import type { Mechanic } from '../engine/mechanics.ts';

export const prepare: Mechanic = {
  name: 'prepare',
  uses: cardDef => !!cardDef.prep,

  entering(_game, permanent, cardDef) {
    if (cardDef.prep?.enters) {
      permanent.prepared = true;
    }
  },

  abilities(_game, permanent, cardDef, out) {
    if (!cardDef.prep || !permanent.prepared) {
      return;
    }
    out.push({
      cost: { mana: cardDef.prep.cost },
      sorcery: !cardDef.prep.instant,
      prep: true,
      text: `Cast a copy of ${cardDef.prep.name} ${cardDef.prep.manaCost} (this creature becomes unprepared): ${cardDef.prep.text}`,
      modes: cardDef.prep.modes,
    });
  },

  activating(game, playerIndex, permanent, ability, mode, targets, x = 0) {
    if (!ability.prep) {
      return undefined;
    }
    return {
      paid() {
        const prep = game.defOf(permanent).prep!;
        permanent.prepared = false;
        game.casts[playerIndex] += 1;
        game.bump(playerIndex, 'spells');
        game.bump(playerIndex, 'noncreature');
        game.stack.push({
          id: game.newId('s'),
          ctrl: playerIndex,
          name: prep.name,
          kind: 'spell',
          card: game.newCard(prep.name, playerIndex),
          mode,
          targets,
          text: mode.text,
          x, // the X chosen for the ability is the X of the copy, which its mana cost paid for
          copy: true,
          prepared: true,
          spent: game.lastPaid, // the mana paid for the ability is the mana spent to cast the copy
        });
        game.event(
          `${game.pname(playerIndex)} casts ${prep.name}, the prepared spell of ${game.label(permanent)}${targets.some(Boolean) ? `, targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
        );
        game.afterCast(playerIndex, game.stack.at(-1), false);
        return null;
      },
    };
  },

  ops: {
    prepare(game, _effect, _ctx, permanent) {
      if (permanent && game.defOf(permanent).prep && !permanent.prepared) {
        permanent.prepared = true;
        game.event(`${game.label(permanent)} becomes prepared.`);
      }
    },
  },
};
