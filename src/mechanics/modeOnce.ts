// "Choose one that hasn't been chosen": an activated ability whose modes can each be chosen once for as long as
// the permanent stays on the battlefield. The ability is handed to each permanent with only its unchosen modes,
// so a spent mode is neither offered nor accepted, and the choice is recorded as the ability is activated.
import type { Activated, CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'modeOnce';
const ABILITIES = new WeakMap<CardDef, Activated[]>();
const chosen = (permanent: any): string[] => permanent.note?.modesChosen ?? [];

/**
 * Marks the card and takes its activated abilities over; the mechanic gives them back mode by mode.
 */
export const withModeOnce = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
  ABILITIES.set(cardDef, cardDef.activated.splice(0));
};

export const modeOnce: Mechanic = {
  name: 'mode once',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  abilities(_game, permanent, cardDef, out) {
    for (const ability of ABILITIES.get(cardDef) ?? []) {
      const modes = ability.modes.filter(mode => !chosen(permanent).includes(mode.text));
      if (modes.length) {
        out.push({ ...ability, modes });
      }
    }
  },

  activating(game, _playerIndex, permanent: any, _ability, mode, targets) {
    const mine = ABILITIES.get(game.defOf(permanent))?.some(ability => ability.modes.includes(mode));
    if (!mine) {
      return undefined;
    }
    return {
      paid() {
        permanent.note = { ...permanent.note, modesChosen: [...chosen(permanent), mode.text] };
        return { mode, targets };
      },
    };
  },
};
