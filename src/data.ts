// Card text and art belong to Wizards of the Coast, so none of it is kept in this repository. This module
// downloads the set from the Scryfall API into data/ the first time it is needed (or on `npm run fetch-data`).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const DIR = new URL('../data/', import.meta.url);
const HEADERS = { 'User-Agent': 'mtg-engine-dev/0.1', Accept: 'application/json' };
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// Every card of one Scryfall query, following its pages. Scryfall asks for a short pause between requests.
async function search(q: string): Promise<any[]> {
  const out: any[] = [];
  let url: string | undefined =
    `https://api.scryfall.com/cards/search?order=set&unique=cards&q=${encodeURIComponent(q)}`;
  while (url) {
    const res: Response = await fetch(url, { headers: HEADERS });
    if (!res.ok) throw new Error(`Scryfall answered ${res.status} for "${q}". The card data could not be downloaded.`);
    const page: any = await res.json();
    out.push(...page.data);
    url = page.has_more ? page.next_page : undefined;
    await sleep(120);
  }
  return out;
}
const image = (c: any): string | undefined => (c.image_uris ?? c.card_faces?.[0]?.image_uris)?.normal;
const FORMATS = ['standard', 'pioneer', 'modern', 'legacy', 'pauper', 'vintage', 'commander'];

export async function fetchData(set: string) {
  mkdirSync(DIR, { recursive: true });
  const cards = (await search(`set:${set}`)).map(c => ({
    id: c.id,
    name: c.name,
    collector_number: c.collector_number,
    layout: c.layout,
    mana_cost: c.mana_cost ?? null,
    cmc: c.cmc,
    type_line: c.type_line,
    oracle_text: c.oracle_text ?? null,
    power: c.power ?? null,
    toughness: c.toughness ?? null,
    loyalty: c.loyalty ?? null,
    colors: c.colors ?? null,
    color_identity: c.color_identity,
    keywords: c.keywords,
    produced_mana: c.produced_mana ?? null,
    rarity: c.rarity,
    legalities: Object.fromEntries(FORMATS.map(f => [f, c.legalities?.[f]])),
    image: image(c),
    card_faces: c.card_faces ?? null,
  }));
  writeFileSync(new URL(`${set}.json`, DIR), JSON.stringify(cards));
  // Token art by token name; the first printing on the token sheet is used.
  const tokens: Record<string, string> = {};
  for (const t of await search(`set:t${set}`)) if (image(t)) tokens[t.name] ??= image(t)!;
  writeFileSync(new URL(`${set}.tokens.json`, DIR), JSON.stringify(tokens));
  return { cards: cards.length, tokens: Object.keys(tokens).length };
}

// The set's cards and token art, downloaded first if this checkout does not have them yet.
export async function loadData(set: string): Promise<{ cards: any[]; tokens: Record<string, string> }> {
  const files = [new URL(`${set}.json`, DIR), new URL(`${set}.tokens.json`, DIR)];
  if (!files.every(f => existsSync(f))) {
    console.error(`Downloading the ${set} card data from Scryfall into data/ (first run only).`);
    await fetchData(set);
  }
  const [cards, tokens] = files.map(f => JSON.parse(readFileSync(f, 'utf8')));
  return { cards, tokens };
}

if (import.meta.url === `file://${process.argv[1]}`) console.log(await fetchData(process.argv[2] ?? 'trk'));
