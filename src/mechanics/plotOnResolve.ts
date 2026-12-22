// "Exile that spell instead of putting it into your graveyard as it resolves. If you do, it becomes plotted." An
// ability marks the instant or sorcery spell on the stack with `plotOnResolve`; if the spell resolves, its card goes
// to exile and becomes plotted, and if it is countered or has no legal targets left it goes to the graveyard as usual.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { plotCard } from './plot.ts';

const FLAG = 'plotOnResolve';

/**
 * Marks a card whose ability makes spells plotted as they resolve, which switches the mechanic on.
 */
export const usesPlotOnResolve = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const plotOnResolve: Mechanic = {
  name: 'plotOnResolve',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  resolved(game, item) {
    if (!(item as any).plotOnResolve || !item.card) {
      return false;
    }
    game.players[item.card.owner].exile.push(item.card);
    game.event(`${item.card.name} is exiled instead of being put into the graveyard.`);
    plotCard(game, item.card);
    return true;
  },
};
