/**
 * Questions about cards and about the permanents a player controls, and damage from one permanent to another.
 *
 * @module
 */
import type { CardDef } from '../../cards.ts';
import type { Ctx, G } from './define.ts';

/**
 * Whether a card is a permanent card: any card that is not an instant or a sorcery.
 */
export const isPermanent = (cardDef: CardDef) =>
  !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery');

/**
 * Whether a card is a land card.
 */
export const isLand = (cardDef: CardDef) => cardDef.types.includes('land');

/**
 * The permanents a player controls, or only those that pass the test.
 */
export const mine = (game: G, playerIndex: number, test: (permanent: any) => boolean = () => true) =>
  game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && test(permanent));

/**
 * The creatures a player controls, as they are now with every effect applied.
 */
export const creatures = (game: G, playerIndex: number) =>
  mine(game, playerIndex, permanent => game.isCreature(permanent));

/**
 * Whether a permanent has one or more counters of any kind on it.
 */
export const hasCounter = (permanent: any) => Object.values(permanent.counters).some(n => (n as number) > 0);

/**
 * Damage from one permanent to another: `src` deals `n` damage to `to`, with the keywords `src` has now, so
 * deathtouch and lifelink apply.
 */
export const hit = (game: G, src: any, to: any, n: number) => game.damagePerm(to, n, game.kws(src), src.ctrl, src);

/**
 * Whether a permanent has one or more of these subtypes now.
 */
export const sub = (game: G, permanent: any, ...types: string[]) =>
  types.some(type => game.subtypes(permanent).includes(type));

/**
 * Whether a card is an instant or sorcery card.
 */
export const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');

/**
 * Whether a card is a creature card.
 */
export const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');

/**
 * Whether a card is a basic land card.
 */
export const basicLand = (cardDef: CardDef) => cardDef.basic && isLand(cardDef);

/**
 * Whether a creature is modified (CR 700.9): it has a counter on it, is equipped, or is enchanted by an Aura its
 * controller controls.
 */
export const modified = (game: G, permanent: any) =>
  game.isCreature(permanent) &&
  (hasCounter(permanent) ||
    game.battlefield.some(
      (other: any) =>
        other.attached === permanent.id &&
        (sub(game, other, 'Equipment') || (sub(game, other, 'Aura') && other.ctrl === permanent.ctrl)),
    ));

/**
 * Damage to a player from the source of a resolving spell or ability.
 */
export const burn = (game: G, ctx: Ctx, playerIndex: number, n: number) =>
  game.damagePlayer(playerIndex, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
