/**
 * Mana abilities, and what was spent to cast a spell.
 *
 * @module
 */
import type { CardDef } from '../../cards.ts';
import { stackMv } from '../../cards.ts';
import type { G } from './define.ts';
import { ability, fn, makeMode } from './define.ts';

/**
 * "{T}: Add n mana of any one color": the ability a player activates, and the same ability as a ManaUnit so automatic
 * payment can use it too. `only` is what the mana may be spent on, as ManaUnit has it.
 */
export const oneColorMana = (
  cardDef: CardDef,
  text: string,
  n: (game: G, permanent: any) => number,
  only?: (tags: string[]) => boolean,
) => {
  const colors = ['W', 'U', 'B', 'R', 'G'];
  cardDef.mana.push({ colors, oneColor: true, amount: n, ...(only && { only }) });
  ability(
    cardDef,
    text,
    { tap: true },
    makeMode(
      text.slice(text.indexOf(': ') + 2),
      [],
      fn((game, ctx) =>
        game.choose(
          ctx.ctrl,
          'Choose a color.',
          colors.map(color => ({ id: color, label: color })),
          1,
          1,
          ([color]: string[]) => {
            const self = game.perm(ctx.source);
            const out = Array.from({ length: self ? n(game, self) : 0 }, () => [color]);
            game.exec({ op: 'mana', out, ...(only && { only }) }, ctx);
          },
        ),
      ),
    ),
    { mana: true },
  );
};

/**
 * The mana spent to cast a spell, from its stack item or, for a permanent, from how it was cast: the amount, and
 * the number of different colours ("converge"). A copy and a spell cast without paying its mana cost spent none.
 */
export const manaSpent = (spent?: string[]) => spent?.length ?? 0;

/**
 * The mana value of a spell on the stack, which counts its X as the number chosen.
 */
export const spellMv = (item: any, spellDef: CardDef) => stackMv(spellDef, item.x);

/**
 * How many different colours of mana were spent. Colourless mana is not a colour and is not counted.
 */
export const colorsSpent = (spent?: string[]) => new Set((spent ?? []).filter(color => color !== 'C')).size;

/**
 * How many mana of one colour were spent: "if {U}{U} was spent to cast it" is `spentOf(permanent.cast?.spent, 'U') >= 2`.
 */
export const spentOf = (spent: string[] | undefined, color: string) =>
  (spent ?? []).filter(paid => paid === color).length;

/**
 * The five colours, for mana of any colour.
 */
export const WUBRG = ['W', 'U', 'B', 'R', 'G'];

/**
 * The five colours as the options of a choice.
 */
export const COLORS = [
  { id: 'W', label: 'White' },
  { id: 'U', label: 'Blue' },
  { id: 'B', label: 'Black' },
  { id: 'R', label: 'Red' },
  { id: 'G', label: 'Green' },
];
