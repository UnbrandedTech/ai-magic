// Rooms (CR 709.5): an enchantment with two doors. The door that was cast is unlocked as the Room enters, and its
// controller may pay a locked door's mana cost, when they could cast a sorcery, to unlock it. A Room has the
// abilities of its unlocked doors only, so each state is a face of the card: no face while both doors are locked,
// one door, or the two together.
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

const isOpen = (permanent: Perm, doors: string[], door: number) =>
  permanent.face === doors[door] || permanent.face === doors[2];

/**
 * Unlocks one door, by 0 for the left and 1 for the right. "unlock" triggers hear which door, and `full` when the
 * Room has no locked door left.
 */
export function unlock(game: any, permanent: Perm, door: number) {
  const { doors } = game.defOf(permanent);
  if (!doors || isOpen(permanent, doors, door)) {
    return;
  }
  const full = isOpen(permanent, doors, 1 - door);
  game.turnFace(permanent, doors[full ? 2 : door]);
  game.event(`${game.pname(permanent.ctrl)} unlocks ${doors[door]}.`);
  game.emit('unlock', { player: permanent.ctrl, perm: permanent, door, full });
}

export const room: Mechanic = {
  name: 'room',
  uses: cardDef => !!cardDef.doors,

  // The door a Room was cast as is unlocked as it enters; a Room put onto the battlefield enters with both locked.
  entered(game, permanent, cardDef) {
    const door = cardDef.doors?.indexOf(permanent.face ?? '') ?? -1;
    if (door === 0 || door === 1) {
      game.emit('unlock', { player: permanent.ctrl, perm: permanent, door, full: false });
    }
  },

  abilities(_game, permanent, cardDef, out) {
    cardDef.doors?.slice(0, 2).forEach((name, door) => {
      if (isOpen(permanent, cardDef.doors!, door)) {
        return;
      }
      const text = `Unlock ${name} ${def(name).manaCost}`;
      out.push({
        cost: { mana: def(name).cost },
        sorcery: true,
        kind: 'unlock',
        text,
        modes: [{ text, targets: [], effects: [{ op: 'unlock', door }] }],
      });
    });
  },

  // CR 709.5e: unlocking a door is a special action, so it happens as the cost is paid and nothing goes on the stack.
  activating(game, _playerIndex, permanent, ability) {
    const [effect] = ability.modes[0].effects;
    if (effect?.op !== 'unlock') {
      return undefined;
    }
    return {
      paid() {
        unlock(game, permanent, effect.door);
        game.passes = 0;
        return null;
      },
    };
  },

  ops: {
    unlock(game, effect, _ctx, permanent) {
      if (permanent) {
        unlock(game, permanent, effect.door);
      }
    },
  },
};
