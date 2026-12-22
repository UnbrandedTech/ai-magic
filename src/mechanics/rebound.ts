// Rebound (CR 702.88): a spell with rebound that was cast from its owner's hand is exiled as it resolves, instead of
// being put anywhere else, and at the beginning of its owner's next upkeep they may cast it from exile without
// paying its mana cost. A spell has rebound through its card's keyword or when an effect gives it (giveRebound).
import type { Mechanic } from '../engine/mechanics.ts';
import type { StackItem } from '../engine/types.ts';

const FLAG = 'rebound';
const given = new WeakSet<StackItem>();

/**
 * The spell on the stack gains rebound (Ojer Pakpatiq).
 */
export const giveRebound = (item: StackItem) => given.add(item);
/**
 * A card that gives spells rebound switches the mechanic on with this.
 */
export const givesRebound = (cardDef: { flags?: string[] }) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const rebound: Mechanic = {
  name: 'rebound',
  uses: cardDef => !!cardDef.flags?.includes(FLAG) || cardDef.keywords.includes('rebound'),

  resolved(game, item) {
    const { card } = item;
    const has = given.has(item) || game.spellDef(item).keywords.includes('rebound');
    if (!card || item.copy || item.exileAfter || item.bottomAfter || item.from !== 'hand' || !has) {
      return false;
    }
    game.players[card.owner].exile.push(card);
    game.event(`${card.name} is exiled with rebound.`);
    const ref = game.ref(card);
    let done = false;
    game.turnTrigs.push({
      on: 'upkeep',
      ctrl: card.owner,
      name: card.name,
      text: `Rebound: you may cast ${card.name} from exile without paying its mana cost.`,
      until: Number.POSITIVE_INFINITY,
      test: (event: any) => {
        if (done || event.player !== card.owner) {
          return false;
        }
        done = true;
        return true;
      },
      fn: () => {
        if (!game.same(ref)) {
          return;
        }
        game.may(card.owner, `Rebound: cast ${card.name} from exile without paying its mana cost?`, () =>
          game.castFree(card.owner, card),
        );
      },
    });
    return true;
  },
};
