/**
 * Sets are plugins. Each one names its card data, the mechanics its cards use and, when it has them, the
 * hand-written cards the compiler cannot express. Nothing is loaded until a match needs it: a draft of one set
 * reads and compiles that set alone, and only a Standard constructed match reads the whole Standard card pool.
 *
 * @module
 */
import { createHash } from 'node:crypto';
import { addCards, coverage, SET_NAMES } from './cards.ts';
import { loadData } from './data.ts';
import { type Mechanic, register } from './engine/mechanics.ts';
import { fra } from './sets/fra.ts';
import { standard } from './sets/standard.ts';
import { trk } from './sets/trk.ts';

export interface SetPlugin {
  code: string; // the Scryfall set code, which is also the name of its file under data/
  name: string;
  draftable?: boolean; // complete enough to open boosters of
  requires?: string[]; // sets that must be loaded first
  /**
   * False for a set whose cards arrive with the Standard download and which only adds hand-written cards to them.
   */
  data?: false;
  mechanics: Mechanic[];
  /**
   * A hash of the wording the hand-written cards were written against. They refer to card text by position in the
   * downloaded text, so a reworded card would shift it.
   * ponytail: one hash for the whole set; if the warning ever fires, re-check the slices in the set's file.
   */
  wording?: string;
  cards?(): void; // finishes the cards the compiler left incomplete
}

/**
 * To add a set: write src/sets/<code>.ts, which exports its plugin under the set code, and list the code here.
 * The two finished sets and Standard are imported outright, because the draftable sets must be known at once. The
 * rest are imported when they are first needed, so a set that is mid-edit cannot stop another set from loading.
 */
export const PLUGINS: Record<string, SetPlugin> = { fra, trk, standard };
const LATER = [
  'fdn',
  'fin',
  'tla',
  'msh',
  'lci',
  'mkm',
  'otj',
  'sos',
  'tdm',
  'dsk',
  'ecl',
  'blb',
  'dft',
  'woe',
  'eoe',
  'tmt',
  'hob',
  'spm',
  'misc',
];
export const CODES = [...Object.keys(PLUGINS), ...LATER];
/**
 * The sets with a download of their own under data/.
 */
export const DATA_SETS = Object.keys(PLUGINS);
/**
 * The plugin that owns a card, from the set code of its printing in the Standard download.
 */
export const pluginOf = (set: string) => {
  if (set === 'big') {
    return 'otj';
  }
  return CODES.includes(set) ? set : 'misc';
};

/**
 * The sets a limited match can open boosters of, by set code. A plugin can say so itself, and any other Standard
 * set joins them once enough of it is implemented, because a booster is made of implemented cards only and a set
 * with holes in it would not play like itself.
 */
export const DRAFTABLE = 0.9;
export const SETS: Record<string, string> = Object.fromEntries(
  Object.values(PLUGINS)
    .filter(plugin => plugin.draftable)
    .map(plugin => [plugin.code, plugin.name]),
);
export const SET_CODE = 'trk';

const loading = new Map<string, Promise<void>>();
// Loads one set, after the sets it requires, unless that has been done or is under way.
function load(name: string): Promise<void> {
  const code = name.toLowerCase();
  if (!CODES.includes(code)) {
    throw new Error(`There is no set plugin for "${name}".`);
  }
  let pending = loading.get(code);
  if (!pending) {
    pending = (async () => {
      PLUGINS[code] ??= (await import(`./sets/${code}.ts`))[code];
      const plugin = PLUGINS[code];
      for (const required of plugin.requires ?? []) {
        await load(required);
      }
      register(...plugin.mechanics);
      if (plugin.data !== false) {
        const data = await loadData(plugin.code);
        addCards(plugin.code, data);
        if (plugin.wording) {
          const wording = createHash('sha256')
            .update(data.cards.map(card => `${card.name}\n${card.oracle_text ?? ''}`).join('\n\n'))
            .digest('hex')
            .slice(0, 16);
          if (wording !== plugin.wording) {
            console.error(
              `Warning: ${plugin.name} card wording from Scryfall has changed (${wording}, expected ${plugin.wording}); hand-written cards may show the wrong text.`,
            );
          }
        }
      }
      plugin.cards?.();
      for (const set of Object.keys(SET_NAMES)) {
        const covered = coverage(set);
        if (covered.of >= 150 && covered.ok / covered.of >= DRAFTABLE) {
          SETS[set] ??= SET_NAMES[set];
        }
      }
    })();
    loading.set(code, pending);
  }
  return pending;
}

/**
 * Loads these sets if they are not loaded yet; with no argument, every set there is.
 */
export async function useSets(codes: string[] = CODES) {
  for (const code of codes) {
    await load(code);
  }
}

/**
 * The sets a match of this kind plays with.
 */
export const setsFor = (mode?: string, set?: string) => (mode === 'constructed' ? CODES : [set ?? SET_CODE]);
