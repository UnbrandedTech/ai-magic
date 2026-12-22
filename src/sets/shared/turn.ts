/**
 * What has happened this turn. The engine keeps all of it and starts afresh each turn: counts in each player's
 * `stats`, and the records of `game.turnLog` (see TurnLog), which say what each thing was at the time. A card asks
 * through these, so no set keeps a count of its own or reads the wording of the game log.
 *
 * @module
 */
import { type CardDef, def } from '../../cards.ts';
import type { G } from './define.ts';

const stat = (game: G, playerIndex: number, key: string): number => game.players[playerIndex].stats[key] ?? 0;

/**
 * Life the player has gained this turn.
 */
export const lifeGained = (game: G, playerIndex: number) => stat(game, playerIndex, 'lifeGained');
/**
 * Life the player has lost this turn.
 */
export const lifeLost = (game: G, playerIndex: number) => stat(game, playerIndex, 'lifeLost');
/**
 * Whether the player has gained life exactly once this turn, which is so while their first gain is being announced.
 */
export const firstGain = (game: G, playerIndex: number) => stat(game, playerIndex, 'lifeGains') === 1;
/**
 * Cards the player has drawn this turn.
 */
export const cardsDrawn = (game: G, playerIndex: number) => stat(game, playerIndex, 'drawn');
/**
 * Creatures that have died this turn: all of them, those the player controlled, and those their opponents controlled.
 */
export const creaturesDied = (game: G) => stat(game, 0, 'died');
/**
 * Creatures the player controlled that have died this turn.
 */
export const ownCreaturesDied = (game: G, playerIndex: number) => stat(game, playerIndex, 'diedOwn');
/**
 * Creatures the player's opponents controlled that have died this turn.
 */
export const opposingCreaturesDied = (game: G, playerIndex: number) =>
  creaturesDied(game) - ownCreaturesDied(game, playerIndex);
/**
 * Spells the player has cast this turn, or with a test only those whose card passes it.
 */
export const spellsCast = (game: G, playerIndex: number, test?: (cardDef: CardDef) => boolean): number =>
  test
    ? game.turnLog.cast.filter((entry: any) => entry.player === playerIndex && test(def(entry.name))).length
    : stat(game, playerIndex, 'spells');
/**
 * Whether the player has attacked with a creature this turn.
 */
export const attacked = (game: G, playerIndex: number) =>
  game.turnLog.attacks.some((entry: any) => entry.player === playerIndex);
/**
 * Permanents of a type that have entered under the player's control this turn, those that have left since included.
 */
export const permanentsEntered = (game: G, playerIndex: number, type: string): number =>
  game.turnLog.entered.filter((entry: any) => entry.player === playerIndex && entry.types.includes(type)).length;
