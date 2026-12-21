// Keyword counters (CR 122.1b): a permanent with a counter named for a keyword ability has that keyword.
import { KEYWORDS } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

// Keyword counters for keywords the card compiler does not parse from rules text.
const MORE = ['decayed'];
const ALL = [...KEYWORDS, ...MORE];
const NAMED = new RegExp(`\\b(${ALL.join('|')}) counters?\\b`, 'i');

export const keywordCounters: Mechanic = {
  name: 'keywordCounters',
  uses: cardDef => NAMED.test(cardDef.text),
  keywords(_game, permanent, _cardDef, out) {
    for (const [kind, n] of Object.entries(permanent.counters)) if (n > 0 && ALL.includes(kind)) out.add(kind);
  },
};
