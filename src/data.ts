// Card text and art belong to Wizards of the Coast, so none of it is kept in this repository. This module
// downloads the set from the Scryfall API into data/ the first time it is needed (or on `npm run fetch-data`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const DIR = new URL('../data/', import.meta.url);
const HEADERS = { 'User-Agent': 'mtg-engine-dev/0.1', Accept: 'application/json' };
const sleep = (millis: number) =>
  new Promise(resolve => {
    setTimeout(resolve, millis);
  });

// Every card of one Scryfall query, following its pages. Scryfall asks for a short pause between requests.
async function search(other: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | undefined =
    `https://api.scryfall.com/cards/search?order=set&unique=cards&q=${encodeURIComponent(other)}`;
  while (url) {
    let res: Response = await fetch(url, { headers: HEADERS });
    // Scryfall answers 429 when asked too quickly: wait as long as it says, or a little longer each time, and retry.
    for (let tries = 1; res.status === 429 && tries <= 6; tries += 1) {
      await sleep(1000 * (Number(res.headers.get('retry-after')) || 2 * tries));
      res = await fetch(url, { headers: HEADERS });
    }
    if (!res.ok) {
      throw new Error(`Scryfall answered ${res.status} for "${other}". The card data could not be downloaded.`);
    }
    const page: any = await res.json();
    out.push(...page.data);
    url = page.has_more ? page.next_page : undefined;
    await sleep(120);
  }
  return out;
}
const image = (card: any): string | undefined => (card.image_uris ?? card.card_faces?.[0]?.image_uris)?.normal;
const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'pauper', 'vintage', 'commander'];

/**
 * The tokens of a set's token sheets by token name, with the art and rules of the first printing there (see
 * TokenData in cards.ts, which compiles a token from them). A name whose printings differ in what they are or do,
 * as creature tokens' do, is marked `ambiguous`. For Standard, the sheets of the sets it has more than a few cards
 * of; a handful of reprints from older sets are not worth a request. `node src/data.ts tokens <set>` downloads
 * these alone, beside the cards already downloaded.
 */
export async function fetchTokens(set: string, cards: any[]) {
  const tokens: Record<string, any> = {};
  const counts: Record<string, number> = {};
  for (const card of cards) {
    counts[card.set] = (counts[card.set] ?? 0) + 1;
  }
  // The full sets come first, so that the art of a token they print is theirs.
  const sheets =
    set === 'standard'
      ? [
          ...Object.keys(counts).filter(text => counts[text] >= 100),
          ...Object.keys(counts).filter(text => counts[text] >= 20 && counts[text] < 100),
        ]
      : [set];
  const rules = (token: any) => ({
    type_line: token.type_line,
    oracle_text: token.oracle_text ?? null,
    power: token.power ?? null,
    toughness: token.toughness ?? null,
    colors: token.colors ?? [],
  });
  for (const text of sheets) {
    for (const token of await search(`set:t${text}`).catch(() => [])) {
      const known = tokens[token.name];
      if (!known) {
        tokens[token.name] = { image: image(token), ...rules(token) };
      } else if (JSON.stringify(rules(token)) !== JSON.stringify(rules(known))) {
        known.ambiguous = true;
      }
    }
  }
  writeFileSync(new URL(`${set}.tokens.json`, DIR), JSON.stringify(tokens));
  return Object.keys(tokens).length;
}

/**
 * `set` is a Scryfall set code, or "standard" for every card that is legal in Standard, whatever set it is from.
 */
export async function fetchData(set: string) {
  mkdirSync(DIR, { recursive: true });
  const cards = (await search(set === 'standard' ? 'f:standard' : `set:${set}`)).map(card => ({
    set: card.set,
    set_name: card.set_name,
    id: card.id,
    name: card.name,
    collector_number: card.collector_number,
    layout: card.layout,
    mana_cost: card.mana_cost ?? null,
    cmc: card.cmc,
    type_line: card.type_line,
    oracle_text: card.oracle_text ?? null,
    power: card.power ?? null,
    toughness: card.toughness ?? null,
    loyalty: card.loyalty ?? null,
    colors: card.colors ?? null,
    color_identity: card.color_identity,
    keywords: card.keywords,
    produced_mana: card.produced_mana ?? null,
    rarity: card.rarity,
    legalities: Object.fromEntries(FORMATS.map(format => [format, card.legalities?.[format]])),
    image: image(card),
    card_faces: card.card_faces ?? null,
  }));
  writeFileSync(new URL(`${set}.json`, DIR), JSON.stringify(cards));
  return { cards: cards.length, tokens: await fetchTokens(set, cards) };
}

// The set's cards and token art, downloaded first if this checkout does not have them yet.
const filesOf = (set: string) => [new URL(`${set}.json`, DIR), new URL(`${set}.tokens.json`, DIR)];
/**
 * Downloads the set's files if this checkout does not have them yet, without reading them.
 */
export async function ensureData(set: string) {
  if (!filesOf(set).every(fileUrl => existsSync(fileUrl))) {
    console.error(
      `Downloading the ${set} card data from Scryfall into data/ (first run only; Standard takes a few minutes).`,
    );
    await fetchData(set);
  }
}
export async function loadData(set: string): Promise<{ cards: any[]; tokens: Record<string, any> }> {
  await ensureData(set);
  const [cards, tokens] = filesOf(set).map(fileUrl => JSON.parse(readFileSync(fileUrl, 'utf8')));
  return { cards, tokens };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (process.argv[2] === 'tokens') {
    const set = process.argv[3] ?? 'trk';
    console.log(await fetchTokens(set, JSON.parse(readFileSync(new URL(`${set}.json`, DIR), 'utf8'))));
  } else {
    console.log(await fetchData(process.argv[2] ?? 'trk'));
  }
}
