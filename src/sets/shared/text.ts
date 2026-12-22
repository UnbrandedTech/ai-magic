/**
 * Reading a card's own wording. A set file writes out no rules text: it finds the line it needs on the card, by a
 * few words of it, and the mode it makes shows that line.
 *
 * @module
 */
import type { CardDef } from '../../cards.ts';

/**
 * The short name a card's text uses for itself, where that is not the part of its name before a comma. A set adds
 * its own cards to this.
 */
export const SHORT_NAMES: Record<string, string> = {};

/**
 * A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
 */
export const clean = (cardDef: CardDef) => {
  // A two-faced card is named for both faces, and its text carries the back face after a "//" line.
  const [own] = cardDef.name.split(' // ');
  const short = SHORT_NAMES[cardDef.name];
  const text = cardDef.text
    .split('\n// ')[0]
    .replace(/\s*\([^)]*\)/g, '')
    .replaceAll(own, '~')
    .replaceAll(own.split(',')[0], '~');
  return (short ? text.replace(new RegExp(`\\b${short}\\b`, 'g'), '~') : text).replace(
    /\bthis (creature|artifact|enchantment|land|planeswalker|Equipment|Aura|Vehicle|Saga|Case|Class|Spacecraft|Planet|Room|token|permanent|spell)\b/gi,
    '~',
  );
};

/**
 * The line of the card's text that has these words, or matches this pattern; its first line without either. A
 * bullet at the start of the line is left out.
 */
export const row = (cardDef: CardDef, has: string | RegExp = '') => {
  const found = clean(cardDef)
    .split('\n')
    .find(line => line && (typeof has === 'string' ? line.includes(has) : has.test(line)));
  if (found === undefined) {
    throw new Error(`${cardDef.name}: no line with ${has}`);
  }
  return found.replace(/^• /, '');
};

/**
 * What a line says after its condition or its cost: the part after the first ", " or ": ".
 */
export const rest = (line: string) => line.slice(line.search(/, |: /) + 2);

/**
 * The card's bulleted lines, without their bullets.
 */
export const bullets = (cardDef: CardDef) =>
  clean(cardDef)
    .split('\n')
    .filter(line => line.startsWith('•'))
    .map(line => line.slice(1).trim());

/**
 * The mana cost written in a line.
 */
export const manaIn = (line: string) => {
  const found = line.match(/(?:\{[^}T]+\})+/);
  if (!found) {
    throw new Error(`no mana cost in "${line}"`);
  }
  return found[0];
};
