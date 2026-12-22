/**
 * Creating tokens, and the replacement effects that change which tokens are created.
 *
 * @module
 */
import type { CardDef, Effect } from '../../cards.ts';
import { blank, TOKENS } from '../../cards.ts';
import type { Ctx, G } from './define.ts';
import { effectsOf, hooks } from './define.ts';

/**
 * The token effect the compiler makes from a sentence such as "Create a 1/1 white Soldier creature token."
 */
export const tokenFx = (text: string) => effectsOf(text)[0];

/**
 * Creates `n` tokens from a token effect, with any other field of that effect in `extra`.
 */
export const make = (game: G, ctx: Ctx, token: Effect, n = 1, extra: any = {}) =>
  game.exec({ ...token, n, ...extra }, ctx);

/**
 * Defines a token under a name and returns the name. `overrides` gives what it is: its types, subtypes, colours,
 * power and toughness, and any abilities.
 */
export const namedToken = (name: string, overrides: Partial<CardDef>) => {
  TOKENS[name] = { ...blank(name), token: true, ...overrides };
  return name;
};

/**
 * Creates one token of a named definition (TOKENS), with any other option of enter() in `extra`. Returns the first
 * token made: replacements of token creation may make more of it, or other tokens beside it (see createTokens).
 * The return is undefined while a player answers a question about those replacements, so an effect that does
 * something to the token passes `afterEntering` in `extra`, which is called with every token as it enters.
 */
export const createNamed = (game: G, playerIndex: number, name: string, extra: any = {}) =>
  game.createTokens(playerIndex, [{ name, n: 1, opts: extra }])[0];

/**
 * Replacements of token creation (Hooks.tokens) that the permanent's controller has: `times` as many of the tokens
 * that pass the test, or those tokens plus one more of a named token when any of them passes it.
 */
export const moreTokens = (cardDef: CardDef, times: number, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec))
      ? specs.map(spec => (test(game, spec) ? { ...spec, n: spec.n * times } : spec))
      : undefined;
};

/**
 * "The first time you would create one or more tokens each turn, you may instead create that many tokens that are
 * copies of" the permanent `host` finds, while it finds one. The first token event of the turn is spent whether the
 * player accepts or not.
 * ponytail: the copies keep only whether the tokens would have entered tapped; counters the replaced tokens would
 * have entered with are not carried over.
 */
export const copiesInstead = (cardDef: CardDef, host: (game: G, source: any) => any) => {
  hooks(cardDef).tokensMay = 'Create that many tokens that are copies of it instead?';
  hooks(cardDef).tokens = (game, source, playerIndex, specs) => {
    const of = host(game, source);
    if (playerIndex !== source.ctrl || !of || game.players[playerIndex].stats.tokenEvents) {
      return undefined;
    }
    return [{ copyOf: of, n: specs.reduce((total, spec) => total + spec.n, 0), tapped: specs[0].tapped }];
  };
};

/**
 * "If one or more tokens would be created under your control, those tokens plus a [name] token are created
 * instead", whenever one of those tokens passes the test.
 */
export const plusToken = (cardDef: CardDef, name: string, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec)) ? [...specs, { name, n: 1 }] : undefined;
};

/**
 * "If one or more tokens would be created under your control, that many of these tokens are created instead", for the
 * tokens that pass the test. How they would have entered (tapped, attacking, with counters) stays.
 */
export const insteadTokens = (cardDef: CardDef, name: string, test: (game: G, spec: any) => boolean = () => true) => {
  hooks(cardDef).tokens = (game, source, playerIndex, specs) =>
    playerIndex === source.ctrl && specs.some(spec => test(game, spec))
      ? specs.map(spec => {
          if (!test(game, spec)) {
            return spec;
          }
          const opts = { ...spec.opts, attachTo: undefined, perma: undefined };
          return { name, n: spec.n, tapped: spec.tapped, counters: spec.counters, opts };
        })
      : undefined;
};
