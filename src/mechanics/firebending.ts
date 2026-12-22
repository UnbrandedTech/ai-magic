// Firebending N: whenever the creature attacks, its controller adds N red mana, which lasts until end of combat.
// Each time that mana is added a "firebend" event is raised for cards that watch for it.
import type { CardDef, Mode, Trigger } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

type Game = any;
type Amount = number | ((game: Game, permanent: Perm) => number);

/**
 * The engine empties every mana pool as each step ends. This remembers the firebending mana a player has not spent
 * and puts it back as each later step of the same combat begins.
 */
interface Kept {
  turn: number;
  key: string;
  units: string[][][]; // per player, the mana units themselves, which the pool holds by identity
}
const KEPT = new WeakMap<object, Kept>();
const COMBAT = ['declareAttackers', 'declareBlockers', 'combatDamage', 'endCombat'];
const keyOf = (game: Game) => `${game.step}:${game.fsStage}`;

/**
 * Adds N red mana that lasts until end of combat. Outside combat it is ordinary mana, gone when the step ends.
 */
export const fireMana = (game: Game, playerIndex: number, n: number) => {
  if (n <= 0) {
    return;
  }
  const units = Array.from({ length: n }, () => ['R']);
  game.players[playerIndex].pool.push(...units);
  game.event(`${game.pname(playerIndex)} firebends ${n}: adds ${'{R}'.repeat(n)} until end of combat.`);
  if (COMBAT.includes(game.step)) {
    let kept = KEPT.get(game);
    if (!kept || kept.turn !== game.turn) {
      kept = { turn: game.turn, key: keyOf(game), units: [[], []] };
      KEPT.set(game, kept);
    }
    kept.units[playerIndex].push(...units);
  }
  game.bump(playerIndex, 'firebent');
  game.emit('firebend', { player: playerIndex, n });
};

/**
 * The trigger a creature with firebending has. `n` may depend on the game, as with "firebending X".
 */
export const fireTrigger = (text: string, n: Amount, when?: Trigger['when']): Trigger => {
  const mode: Mode = {
    text,
    targets: [],
    effects: [
      {
        op: 'fn',
        fn: (game: Game, ctx: any) => {
          const self = ctx.ev?.perm ?? game.perm(ctx.source);
          let amount = 0;
          if (typeof n === 'number') {
            amount = n;
          } else if (self) {
            amount = n(game, self);
          }
          fireMana(game, ctx.ctrl, amount);
        },
      },
    ],
  };
  return { on: 'attacks', modes: [mode], ...(when && { when }) };
};

/**
 * Gives a card firebending N. The card's own line of text is shown for the trigger.
 */
export const withFirebending = (
  cardDef: CardDef,
  n: Amount,
  text = `Firebending ${typeof n === 'number' ? n : 'X'}`,
) => {
  cardDef.triggers.push(fireTrigger(text, n));
  (cardDef.flags ??= []).push('firebending');
};

/**
 * "Gains firebending N until end of turn": the creature's attack trigger for the rest of this turn.
 */
export const grantFirebending = (game: Game, permanent: Perm, n: number, name: string) => {
  game.turnTrigs.push({
    on: 'attacks',
    test: (event: any) => event.perm === permanent,
    ctrl: permanent.ctrl,
    name,
    text: `Firebending ${n}`,
    fn: () => fireMana(game, permanent.ctrl, n),
  });
};

export const firebending: Mechanic = {
  name: 'firebending',
  uses: cardDef => !!cardDef.flags?.includes('firebending') || /\bfirebend/i.test(cardDef.text),

  // Not a state-based action: the engine asks this of every permanent each time it settles, which is the one moment
  // a mechanic is heard between the pools emptying and the players acting again.
  // ponytail: with no permanent on the battlefield at all the engine never asks, and the mana is lost a step early.
  sba(game) {
    const kept = KEPT.get(game);
    if (!kept) {
      return false;
    }
    if (kept.turn !== game.turn || !COMBAT.includes(game.step)) {
      KEPT.delete(game);
      return false;
    }
    const key = keyOf(game);
    game.players.forEach((player: any, i: number) => {
      if (key === kept.key) {
        kept.units[i] = kept.units[i].filter(unit => player.pool.includes(unit));
      } else {
        player.pool.push(...kept.units[i].filter(unit => !player.pool.includes(unit)));
      }
    });
    kept.key = key;
    return false;
  },
};
