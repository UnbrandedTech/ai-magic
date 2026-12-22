// The gauntlet: Standard decks kept in decks/gauntlet/ for testing a deck against the decks people play. Each file
// is a plain decklist, one "<count> <card name>" line per card, with comment lines starting "#"; the first comment
// is the deck's name.
import { readdirSync, readFileSync } from 'node:fs';
import type { DeckList } from './match.ts';

const DIR = new URL('../decks/gauntlet/', import.meta.url);

/**
 * Reads a decklist in the usual text form. Lines that are blank, a comment, or a "Sideboard" heading are skipped,
 * and so is everything after the heading, because a match plays the main deck only.
 */
export function readDeck(text: string): DeckList {
  const list: DeckList = [];
  for (const line of text.split('\n').map(row => row.trim())) {
    if (/^sideboard\b/i.test(line)) {
      break;
    }
    const entry = /^(\d+)x?\s+(.+)$/.exec(line);
    if (entry) {
      list.push({ name: entry[2], count: Number(entry[1]) });
    }
  }
  return list;
}

export interface GauntletDeck {
  id: string; // the file name without .txt
  name: string;
  source?: string;
  deck: DeckList;
}

export function gauntlet(): GauntletDeck[] {
  return readdirSync(DIR)
    .filter(file => file.endsWith('.txt'))
    .sort()
    .map(file => {
      const text = readFileSync(new URL(file, DIR), 'utf8');
      const comments = text
        .split('\n')
        .filter(line => line.startsWith('#'))
        .map(line => line.slice(1).trim());
      return {
        id: file.slice(0, -4),
        name: comments[0] ?? file.slice(0, -4),
        source: comments.find(line => line.startsWith('http')),
        deck: readDeck(text),
      };
    });
}
