// A permanent that lets its controller pay {0} for the first equip ability they activate each turn. The mechanic
// counts equip activations for every player, and offers the free version of an equip ability beside the usual one
// while that permanent's condition holds.
// ponytail: an equip ability is recognised by its text starting with "Equip", which is how the engine and the
// hand-written cards word them. The count starts when a card with this flag is first in the game.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'freeEquip';
const COUNT = 'equips';
const NOTE = ' (pay {0}: your first equip ability this turn)';
const CONDITIONS = new Map<string, (game: any, permanent: any) => boolean>();

/**
 * Marks the card; `holds` says whether its permission applies right now.
 */
export const withFreeEquip = (cardDef: CardDef, holds: (game: any, permanent: any) => boolean) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  CONDITIONS.set(cardDef.name, holds);
};

export const freeEquip: Mechanic = {
  name: FLAG,
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  abilities(game, permanent, _cardDef, out) {
    if (game.players[permanent.ctrl].stats[COUNT]) {
      return;
    }
    const allowed = game
      .flagged(FLAG)
      .some((source: any) => source.ctrl === permanent.ctrl && CONDITIONS.get(game.defOf(source).name)?.(game, source));
    if (!allowed) {
      return;
    }
    for (const equip of out.filter(each => each.text.startsWith('Equip') && !each.text.endsWith(NOTE))) {
      // {0} replaces the whole equip cost, whatever else it asked for.
      out.push({ ...equip, cost: { mana: { generic: 0, pips: [] } }, text: equip.text + NOTE });
    }
  },

  activating(game, playerIndex, _permanent, ability, mode, targets) {
    if (!ability.text.startsWith('Equip')) {
      return undefined;
    }
    return {
      paid() {
        game.bump(playerIndex, COUNT);
        return { mode, targets };
      },
    };
  },
};
