// Start your engines! A player who controls a permanent with it and has no speed gets speed 1. Once on each of
// their turns, when an opponent loses life, a player with speed gains 1 more, up to 4, which is max speed.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

type Game = any;

const FLAG = 'engines';
export const MAX_SPEED = 4;

export const withEngines = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
export const speedOf = (game: Game, playerIndex: number): number => game.players[playerIndex].speed ?? 0;
export const maxSpeed = (game: Game, playerIndex: number) => speedOf(game, playerIndex) >= MAX_SPEED;
export const setSpeed = (game: Game, playerIndex: number, speed: number) => {
  const player = game.players[playerIndex];
  if (speed === speedOf(game, playerIndex)) {
    return;
  }
  player.speed = speed;
  game.event(`${player.name}'s speed is now ${speed}${speed >= MAX_SPEED ? ' (max speed)' : ''}.`);
};
/**
 * A player with no speed starts at 1. Life an opponent lost earlier in the turn does not count towards the next.
 */
export const startEngines = (game: Game, playerIndex: number) => {
  if (speedOf(game, playerIndex)) {
    return;
  }
  const player = game.players[playerIndex];
  player.speedSeen = { turn: game.turn, lost: game.players[1 - playerIndex].stats.lifeLost ?? 0 };
  setSpeed(game, playerIndex, 1);
};

// The ability a player with speed has: it triggers once each turn, when an opponent loses life on their turn.
const watch = (game: Game) => {
  const playerIndex = game.active;
  const player = game.players[playerIndex];
  const speed = speedOf(game, playerIndex);
  if (!speed || player.speedUp === game.turn) {
    return;
  }
  const seen = player.speedSeen?.turn === game.turn ? player.speedSeen.lost : 0;
  if ((game.players[1 - playerIndex].stats.lifeLost ?? 0) <= seen) {
    return;
  }
  player.speedUp = game.turn;
  if (speed >= MAX_SPEED) {
    return;
  }
  game.stackFnLater(playerIndex, 'Speed', `An opponent lost life: ${player.name}'s speed increases by 1.`, () => {
    if (speedOf(game, playerIndex) < MAX_SPEED) {
      setSpeed(game, playerIndex, speedOf(game, playerIndex) + 1);
    }
  });
};

export const speed: Mechanic = {
  name: 'speed',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // ponytail: the engine asks mechanics about state-based actions once per permanent, so speed is looked after
  // from there. A turn on which nobody controls a permanent at all is not watched.
  sba(game, permanent, cardDef) {
    if (cardDef.flags?.includes(FLAG)) {
      startEngines(game, permanent.ctrl);
    }
    watch(game);
    return false;
  },
};
