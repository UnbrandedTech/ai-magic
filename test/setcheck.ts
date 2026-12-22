// `npm run setcheck -- <code>` reports on one set plugin without loading the others, so a set can be worked on
// while its neighbours are mid-edit. It counts the cards the plugin owns, lists the ones still to write, and plays
// random bot games with decks made of the set's working cards.
//
//   node test/setcheck.ts blb                       the counts
//   node test/setcheck.ts blb --todo 40             the next 40 cards to write, with their data
//   node test/setcheck.ts blb --show "Card Name"    one card's data and what the compiler made of it
//   node test/setcheck.ts blb --block "Card Name" "why the engine cannot express it yet"
//   node test/setcheck.ts blb --retry 20 2          the next 20 blocked cards not yet retried in pass 2, with
//                                                   their last reason; --block --pass 2 records a retried card
//   node test/setcheck.ts blb --games 60 --cards "Card A|Card B"   bot games, with those cards in every deck
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { CARDS, TOKENS } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { pluginOf, useSets } from '../src/sets.ts';

const [code, ...rest] = process.argv.slice(2);
const option = (name: string) => (rest.includes(name) ? (rest[rest.indexOf(name) + 1] ?? '') : undefined);
await useSets([code]);
process.env.SETS ??= code; // the bot loads the sets named here, and by default it would load every one
const { botAction, fallbackAction } = await import('./bot.ts');

// Cards an agent could not finish because the engine lacks something, one JSON line each, kept outside the repo.
const LANES = process.env.LANE_DIR ?? '/tmp/ai-magic-lanes';
const blockedFile = `${LANES}/${code}.blocked.jsonl`;
const blocked: Record<string, string> = {};
if (existsSync(blockedFile)) {
  for (const row of readFileSync(blockedFile, 'utf8').split('\n').filter(Boolean)) {
    const entry = JSON.parse(row);
    blocked[entry.name] = entry.why;
  }
}

const number = (raw: any) => parseInt(raw.collector_number, 10) || 0;
const owned: any[] = JSON.parse(readFileSync(new URL('../data/standard.json', import.meta.url), 'utf8'))
  .filter((raw: any) => pluginOf(raw.set) === code && !/^Basic/.test(raw.type_line))
  .sort((first: any, second: any) => first.set.localeCompare(second.set) || number(first) - number(second));
// The back of a meld pair is kept with the tokens (see isMeldBack).
const defOf = (raw: any) => CARDS[raw.name] ?? CARDS[raw.name.split(' // ')[0]] ?? TOKENS[raw.name];
const working = owned.filter(raw => defOf(raw)?.supported);
const broken = owned.filter(raw => !defOf(raw)?.supported);
// Cards of a layout the engine does not have yet wait for it to learn that layout; there are none now.
const layout = broken.filter(raw => /^layout/.test(defOf(raw)?.unsupported ?? ''));
const todo = broken.filter(raw => !layout.includes(raw) && !blocked[raw.name]);
// A blocked card is retried once per pass, after the engine has grown; a block recorded with --pass N marks it done.
const pass = Number(option('--pass') ?? (option('--retry') && rest[rest.indexOf('--retry') + 2])) || 0;
const retry = broken.filter(raw => blocked[raw.name] && !blocked[raw.name].startsWith(`pass ${pass}: `));
const describe = (raw: any) => ({
  name: raw.name,
  manaCost: raw.mana_cost,
  typeLine: raw.type_line,
  ...(raw.power !== null && { pt: `${raw.power}/${raw.toughness}` }),
  ...(raw.loyalty !== null && { loyalty: raw.loyalty }),
  ...(raw.layout !== 'normal' && { layout: raw.layout, faces: raw.card_faces }),
  text: raw.oracle_text,
  compilerSays: defOf(raw)?.unsupported,
});

function deckOf(rng: () => number, forced: string[]) {
  const lands: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
  let colors = [...new Set(forced.flatMap(name => CARDS[name].colors))];
  if (!colors.length) {
    colors = Object.keys(lands)
      .sort(() => rng() - 0.5)
      .slice(0, 2);
  }
  const pool = working
    .map(defOf)
    .filter(
      cardDef => !cardDef.types.includes('land') && cardDef.colors.every((color: string) => colors.includes(color)),
    );
  const deck = forced.slice(0, 12);
  while (deck.length < 23) {
    deck.push(pool.length ? pool[Math.floor(rng() * pool.length)].name : lands[colors[0]]);
  }
  for (let i = 0; i < 17; i += 1) {
    deck.push(lands[colors[i % colors.length]]);
  }
  return deck;
}

function play(games: number, wanted: string[]) {
  const result: any = { games: 0, crashed: 0, stuck: 0, diverged: 0, tooLong: 0, cast: {}, errors: [], rejected: {} };
  for (let seed = 1; seed <= games; seed += 1) {
    let state = seed * 7919;
    const rng = () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
    // Each deck carries a rotating dozen of the wanted cards, so a long list is still seen across the games.
    const forced = () => [...wanted].sort(() => rng() - 0.5).slice(0, 12);
    let last: any;
    try {
      const game: any = new Game(`check${seed}`, ['A', 'B'], [deckOf(rng, forced()), deckOf(rng, forced())], seed, 0);
      const started = Date.now();
      let steps = 0;
      while (game.winner === null && steps < 20000) {
        if (game.battlefield.length > 3000 || Date.now() - started > 20000) {
          result.tooLong += 1;
          break;
        }
        // The player the game is asking, or the one who controls them and so answers (see Turns.driver).
        const asked = game.pending ? game.pending.player : game.prio;
        const seat = game.driver?.(asked) ?? asked;
        last = botAction(game.view(seat), rng);
        const answer = game.act(seat, last);
        if (!answer.ok) {
          result.rejected[answer.code] = (result.rejected[answer.code] ?? 0) + 1;
          // Blocks that no block at all fails either ("must be blocked if able") keep one of the bot's own blocks.
          const alone = (last.blocks ?? []).map((block: any) => ({ type: 'declare_blockers', blocks: [block] }));
          if (!game.act(seat, fallbackAction(last)).ok && !alone.some((each: any) => game.act(seat, each).ok)) {
            result.stuck += 1;
            result.errors.push(`seed ${seed}: stuck after ${JSON.stringify(last)}, waiting on ${game.pending?.prompt}`);
            break;
          }
        }
        steps += 1;
      }
      if (game.winner === null && steps >= 20000) {
        result.stuck += 1;
      }
      for (const entry of game.log) {
        const name = wanted.find(text => entry.text?.includes(`casts ${text}`));
        if (name) {
          result.cast[name] = (result.cast[name] ?? 0) + 1;
        }
      }
      // A finished game must come back identical when it is replayed from its seed and actions.
      const same = JSON.stringify(Game.restore(game.snapshot()).view(null)) === JSON.stringify(game.view(null));
      if (game.winner !== null && !same) {
        result.diverged += 1;
        result.errors.push(`seed ${seed}: the replay differs from the game`);
      }
    } catch (error: any) {
      result.crashed += 1;
      result.errors.push(
        `seed ${seed}: ${error.stack.split('\n').slice(0, 8).join(' | ')} last=${JSON.stringify(last)}`,
      );
    }
    result.games += 1;
  }
  result.errors = result.errors.slice(0, 10);
  result.neverCast = wanted.filter(name => !result.cast[name]);
  delete result.cast;
  return result;
}

if (option('--block') !== undefined) {
  const index = rest.indexOf('--block');
  mkdirSync(LANES, { recursive: true });
  const why = `${option('--pass') ? `pass ${option('--pass')}: ` : ''}${rest[index + 2]}`;
  appendFileSync(blockedFile, `${JSON.stringify({ name: rest[index + 1], why })}\n`);
  console.log(`Recorded ${rest[index + 1]} as blocked.`);
} else if (option('--show') !== undefined) {
  const raw = owned.find(card => card.name === option('--show'));
  console.log(
    JSON.stringify(raw ? { ...describe(raw), supported: !!defOf(raw)?.supported } : 'not a card of this set', null, 1),
  );
} else if (option('--todo') !== undefined) {
  console.log(JSON.stringify(todo.slice(0, Number(option('--todo')) || 40).map(describe), null, 1));
} else if (option('--retry') !== undefined) {
  const next = retry.slice(0, Number(option('--retry')) || 20);
  console.log(
    JSON.stringify(
      next.map(raw => ({ ...describe(raw), lastReason: blocked[raw.name] })),
      null,
      1,
    ),
  );
} else if (option('--games') !== undefined) {
  const wanted = (option('--cards') ?? '').split('|').filter(Boolean);
  const unknown = wanted.filter(name => !CARDS[name]?.supported);
  if (unknown.length) {
    throw new Error(`Not working cards: ${unknown.join(', ')}`);
  }
  console.log(JSON.stringify(play(Number(option('--games')) || 60, wanted), null, 1));
} else {
  console.log(
    JSON.stringify({
      set: code,
      owned: owned.length,
      working: working.length,
      twoFaced: layout.length,
      blocked: broken.filter(raw => blocked[raw.name]).length,
      ...(pass && { retryLeft: retry.length }),
      todo: todo.length,
    }),
  );
}
