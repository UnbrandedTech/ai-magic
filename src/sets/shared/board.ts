// Questions about cards and about the permanents a player controls, and damage from one permanent to another.

import type { CardDef } from '../../cards.ts';
import type { G } from './define.ts';

export const isPermanent = (cardDef: CardDef) =>
  !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery');

export const isLand = (cardDef: CardDef) => cardDef.types.includes('land');

export const mine = (game: G, playerIndex: number, test: (permanent: any) => boolean = () => true) =>
  game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && test(permanent));

export const creatures = (game: G, playerIndex: number) =>
  mine(game, playerIndex, permanent => game.isCreature(permanent));

export const hasCounter = (permanent: any) => Object.values(permanent.counters).some(n => (n as number) > 0);

export const hit = (game: G, src: any, to: any, n: number) => game.damagePerm(to, n, game.kws(src), src.ctrl, src);
