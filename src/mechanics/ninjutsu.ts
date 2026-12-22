// CR 702.49: ninjutsu. Once blockers are declared, a player may pay the cost, reveal the card from their hand and
// return an unblocked attacking creature they control to its owner's hand. That puts an ability on the stack which
// puts the card onto the battlefield tapped and attacking whatever the returned creature was attacking.
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, costText, err, type Perm } from '../engine/types.ts';

// ponytail: the end of combat step is left out, because the engine forgets the attackers as that step begins.
const AFTER_BLOCKS = ['declareBlockers', 'combatDamage'];

// The attacks of this player's creatures that went unblocked, once blockers have been declared.
const unblocked = (game: any, playerIndex: number): { id: string; blocked: boolean; target?: string }[] =>
  game.combat && AFTER_BLOCKS.includes(game.step) && game.active === playerIndex
    ? game.combat.attackers.filter((attack: any) => !attack.blocked && game.perm(attack.id)?.ctrl === playerIndex)
    : [];

export const ninjutsu: Mechanic = {
  name: 'ninjutsu',
  uses: cardDef => !!cardDef.ninjutsu,
  legalKey: 'ninjutsu',

  legal(game, playerIndex, out) {
    const attacks = unblocked(game, playerIndex);
    if (!attacks.length || game.locked()) {
      return;
    }
    for (const card of game.players[playerIndex].hand as Card[]) {
      const cost = def(card.name).ninjutsu;
      if (cost && game.plan(playerIndex, cost, 0, [], game.cardAbilityTag(card, 'ninjutsu'))) {
        out.ninjutsu.push({
          card: card.id,
          name: card.name,
          cost: costText(cost),
          attackers: attacks.map(attack => attack.id),
        });
      }
    }
  },

  actions: {
    ninjutsu(game, playerIndex, action) {
      const card: Card = game.inHand(playerIndex, action.card);
      const cost = def(card.name).ninjutsu;
      if (!cost) {
        throw err('bad_action', `${card.name} has no ninjutsu ability.`);
      }
      const lock = game.locked();
      if (lock) {
        throw err('timing', lock);
      }
      const attack = unblocked(game, playerIndex).find(each => each.id === action.attacker);
      if (!attack) {
        throw err('bad_action', 'Send "attacker" with the id of an unblocked attacking creature you control.');
      }
      const plan = game.plan(playerIndex, cost, 0, [], game.cardAbilityTag(card, 'ninjutsu'));
      if (!plan) {
        throw err('insufficient_mana', `You cannot pay ${costText(cost)} for ninjutsu.`);
      }
      game.pay(playerIndex, plan);
      const returned: Perm = game.perm(attack.id);
      game.event(`${game.pname(playerIndex)} reveals ${card.name} for ninjutsu.`);
      game.combat.attackers = game.combat.attackers.filter((each: any) => each !== attack);
      game.leave(returned, 'hand');
      const text = `Put ${card.name} onto the battlefield tapped and attacking.`;
      game.stack.push({
        id: game.newId('s'),
        ctrl: playerIndex,
        name: `${card.name} ninjutsu`,
        kind: 'ability',
        mode: {
          text,
          targets: [],
          effects: [
            {
              op: 'fn',
              fn: () => {
                if (!game.players[playerIndex].hand.includes(card) || !game.take(card)) {
                  return;
                }
                const afterEntering = (ninja: Perm) => {
                  // CR 506.3: only a creature can be attacking, and combat may have ended meanwhile.
                  if (!game.combat || !game.isCreature(ninja)) {
                    return;
                  }
                  game.combat.attackers.push({ id: ninja.id, blockers: [], blocked: false, target: attack.target });
                  game.event(`${game.label(ninja)} is attacking.`);
                };
                game.enter(card, playerIndex, { tapped: true, afterEntering });
              },
            },
          ],
        },
        targets: [],
        text,
      });
      game.event(`${game.pname(playerIndex)} activates ninjutsu of ${card.name}: ${text}`);
      game.emit('activated', { player: playerIndex, name: card.name });
      game.passes = 0;
    },
  },
};
