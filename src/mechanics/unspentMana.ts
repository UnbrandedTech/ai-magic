// Unspent mana a player keeps as steps and phases end (CR 500.5 and 106.4a): "until end of turn, you don't lose
// unspent red mana as steps and phases end", and "if you would lose unspent mana, that mana becomes red instead".
//
// The engine empties the pools as each step ends and keeps only the units marked "keep", which go as the turn ends.
// This mechanic is heard between the pools emptying and the players acting again, from the engine's state-based
// check, which asks it each time the game settles, the same moment firebending uses.
// ponytail: with no permanent on the battlefield at all the engine never asks, and the mana is lost as usual.
import type { Mechanic } from '../engine/mechanics.ts';

type Game = any;

// The players who don't lose unspent red mana this turn.
const RED = new WeakMap<object, { turn: number; players: Set<number> }>();
// The pools as they were last seen, and in which turn.
const SEEN = new WeakMap<object, { turn: number; pools: string[][][] }>();

// A unit of mana in a pool is a list of the colours it may be spent as, with "keep" when it outlasts its step.
// ponytail: a unit that may still be spent as any of several colours is not red mana, so it is not kept.
const isRed = (unit: string[]) => unit.includes('R') && unit.every(color => color === 'R' || color === 'keep');

// Puts a unit in place of another in a pool, keeping any rule about what it may be spent on.
const replace = (game: Game, pool: string[][], i: number, unit: string[]) => {
  const rule = game.poolRules.get(pool[i]);
  pool[i] = unit;
  if (rule) {
    game.poolRules.set(unit, rule);
  }
};

// Marks the red mana of those players as mana that is kept until the turn ends. The unit is replaced rather than
// changed, since a card's own list of the mana it adds may be the very list in the pool.
const markRed = (game: Game) => {
  const kept = RED.get(game);
  if (!kept || kept.turn !== game.turn) {
    return;
  }
  for (const playerIndex of kept.players) {
    const { pool } = game.players[playerIndex];
    pool.forEach((unit: string[], i: number) => {
      if (isRed(unit) && !unit.includes('keep')) {
        replace(game, pool, i, [...unit, 'keep']);
      }
    });
  }
};

/**
 * "Until end of turn, you don't lose unspent red mana as steps and phases end."
 */
export const keepRedMana = (game: Game, playerIndex: number) => {
  let kept = RED.get(game);
  if (!kept || kept.turn !== game.turn) {
    kept = { turn: game.turn, players: new Set() };
    RED.set(game, kept);
  }
  kept.players.add(playerIndex);
  markRed(game);
};

// The units this mechanic marked to be kept for a player who controls Ozai, each with the step it was marked in.
const MARKED = new WeakMap<string[], string>();

// The flag "manaBecomesRed" on a permanent: its controller's unspent mana becomes red instead of being lost. Each
// unit is marked to be kept as the step ends, and a marked unit still there in a later step is made red, since it
// would have been lost then. The turn's end empties even the kept mana, so mana that was in the pool when last seen
// in the turn before and is gone now was lost, and comes back as red mana; mana spent is no longer there by the
// time the pool is last seen, since the game settles after every action. A player who no longer has the flag loses
// the marks, so that mana goes as the step ends.
const becomeRed = (game: Game) => {
  const steps = Object.values(game.turnLog.steps).reduce((sum: number, n: any) => sum + n, 0);
  const key = `${game.turn}:${steps}:${game.fsStage}`;
  const seen = SEEN.get(game);
  const red = RED.get(game);
  game.players.forEach((player: any, playerIndex: number) => {
    const { pool } = player;
    if (!game.has(playerIndex, 'manaBecomesRed')) {
      pool.forEach((unit: string[], i: number) => {
        const keptRed = !!red && red.turn === game.turn && red.players.has(playerIndex) && isRed(unit);
        if (!MARKED.has(unit) || keptRed) {
          return;
        }
        const plain = unit.filter(color => color !== 'keep');
        replace(game, pool, i, plain);
      });
      return;
    }
    if (seen && seen.turn !== game.turn) {
      for (const unit of seen.pools[playerIndex]) {
        if (pool.includes(unit)) {
          continue;
        }
        pool.push(['R']);
        const rule = game.poolRules.get(unit);
        if (rule) {
          game.poolRules.set(pool.at(-1), rule);
        }
      }
    }
    pool.forEach((unit: string[], i: number) => {
      const marked = MARKED.get(unit);
      let next: string[] | undefined;
      if (marked === undefined && !unit.includes('keep')) {
        next = [...unit, 'keep'];
      } else if (marked !== undefined && marked !== key && !isRed(unit)) {
        next = ['R', 'keep'];
      }
      if (!next) {
        return;
      }
      replace(game, pool, i, next);
      MARKED.set(next, key);
    });
  });
  SEEN.set(game, { turn: game.turn, pools: game.players.map((player: any) => [...player.pool]) });
};

export const unspentMana: Mechanic = {
  name: 'unspentMana',
  uses: cardDef => !!cardDef.flags?.includes('unspentMana'),
  sba(game) {
    markRed(game);
    becomeRed(game);
    return false;
  },
};
