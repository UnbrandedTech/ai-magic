// Plays a deck against the gauntlet many times and writes what the games show: how the deck does in each matchup,
// and which of its cards it casts in the games it wins and in the games it loses.
//
//   node scripts/decktest.ts my-deck.txt                       10 games against every gauntlet deck
//   node scripts/decktest.ts my-deck.txt --games 30 --against mono-red-aggro,dimir-midrange
//   node scripts/decktest.ts my-deck.txt --pilot random        the random bot plays both decks, which costs nothing
//   node scripts/decktest.ts my-deck.txt --field-pilot random  only the gauntlet decks are played at random
//   node scripts/decktest.ts my-deck.txt --pilot anthropic/claude-haiku-5.5 --field-pilot jev
//                                                              a chat model plays the deck, and Jev the gauntlet
//   node scripts/decktest.ts my-deck.txt --effort low          how much a chat model thinks first (its own choice by default)
//   node scripts/decktest.ts my-deck.txt --parallel 8          more games at once (4 by default)
//   node scripts/decktest.ts my-deck.txt --out /tmp/run/report write the report to that path, with .md and .json added
//   node scripts/decktest.ts my-deck.txt --progress json       one line of JSON for each game, for a program to read
//
// A program that runs this script can stop it early with SIGTERM. The games in play are dropped, and the report is
// written from the games that finished.
//
// Both decks are played by a pilot that reaches the game through the MCP tools of a server this script starts, so
// a pilot knows what a player at the table knows and nothing more. The "jev" pilot asks a decision model
// (TypeSafe's Jev, with TYPESAFE_API_KEY) which of the legal plays it is shown is the best one, and makes one
// choice for each decision without playing anything ahead. Any other pilot name but "random" is the id of a chat
// model that is asked the same question. It is reached at OpenRouter with PILOT_KEY, or at PILOT_URL when that is
// set to another service that speaks the same chat completions API, such as a model server on your own computer.
// ponytail: the plays shown to the model are samples from the random bot (test/bot.ts), so a play that bot seldom
// makes, such as one set of blockers out of many, may not be among them. List the plays in full for each kind of
// decision when the pilot's choices are what holds the results back.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readDeck } from '../src/gauntlet.ts';
import { botAction, fallbackAction } from '../test/bot.ts';
import { ask, slim } from './pilot.ts';

const ROOT = new URL('..', import.meta.url).pathname;
const MOST_PLAYS = 16;
const MOST_ACTIONS = 3000;

const flag = (name: string) => {
  const index = process.argv.indexOf(`--${name}`);
  return index < 0 ? undefined : process.argv[index + 1];
};
const PROGRESS = flag('progress') === 'json';
const deckFile = process.argv[2];
const GAMES = Number(flag('games')) || 10;
const PARALLEL = Number(flag('parallel')) || 4;
const PILOT = flag('pilot') ?? 'jev';
const FIELD_PILOT = flag('field-pilot') ?? PILOT;
const EFFORT = flag('effort');
const usage = { tokens: 0, asked: 0, cost: 0 };
// SIGTERM asks for an early end: no new game starts, and the games in play are dropped at their next decision.
let stopped = false;
process.on('SIGTERM', () => {
  stopped = true;
});
/** Prints a line for a person, or nothing when a program is reading the output. */
const tell = (line = '') => PROGRESS || console.log(line);
/** Prints an event for the program that is reading the output. */
const emit = (event: Record<string, unknown>) => PROGRESS && console.log(JSON.stringify(event));

/** Says a play in words, both for the model that chooses among the plays and for the game's public chat. */
function describe(view: any, action: any): string {
  const { decision } = view;
  const name = (id: string | null): string => {
    if (!id) {
      return 'nothing';
    }
    if (/^P\d$/.test(id)) {
      return id === `P${view.you}` ? 'yourself' : 'your opponent';
    }
    const permanent = view.battlefield.find((other: any) => other.id === id);
    if (permanent) {
      return `${permanent.controller === view.you ? 'your' : "your opponent's"} ${permanent.name}`;
    }
    const zones = view.players.flatMap((player: any) => [...(player.hand ?? []), ...player.graveyard, ...player.exile]);
    return [...zones, ...view.stack].find((other: any) => other.id === id)?.name ?? id;
  };
  const names = (ids: (string | null)[]) => ids.filter(Boolean).map(name).join(' and ');
  // What a spell or ability is aimed at and how it is paid for, which a cast, an ability and a trigger share.
  const details = (modes: any[] = []) => {
    const mode = modes.find(other => other.mode === action.mode);
    return [
      modes.length > 1 && mode ? `, choosing "${mode.text.slice(0, 140)}"` : '',
      action.targets?.some(Boolean) ? `, targeting ${names(action.targets)}` : '',
      action.x === undefined ? '' : `, with X = ${action.x}`,
      action.kicked ? ', with its kicker paid' : '',
      action.alt ? ', for its other cost' : '',
      action.sacrifice?.length ? `, sacrificing ${names([action.sacrifice].flat())}` : '',
    ].join('');
  };
  switch (action.type) {
    case 'pass':
      return 'Pass priority and do nothing more for now.';
    case 'play_land':
      return `Play ${name(action.card)} as the land for this turn.`;
    case 'cast': {
      const option = [...decision.cast, ...(decision.beam ?? [])].find((other: any) => other.card === action.card);
      return `Cast ${option.name} for ${option.cost}${details(option.modes)}.`;
    }
    case 'activate': {
      const option = decision.activate.find(
        (other: any) => other.permanent === action.permanent && other.ability === action.ability,
      );
      return `Use the ability of ${option.name} "${option.text.slice(0, 160)}"${details(option.modes)}.`;
    }
    case 'cycle':
    case 'foretell':
    case 'plot':
      return `Use ${action.type} on ${name(action.card)}.`;
    case 'ninjutsu':
      return `Use ninjutsu to swap ${name(action.card)} for ${name(action.attacker)}.`;
    case 'declare_attackers':
      return action.attackers.length ? `Attack with ${names(action.attackers)}.` : 'Attack with nothing.';
    case 'declare_blockers':
      return action.blocks.length
        ? `${action.blocks.map((block: any) => `Block ${name(block.attacker)} with ${name(block.blocker)}`).join('; ')}.`
        : 'Block nothing.';
    case 'choose':
      return action.ids.length
        ? `${action.ids.map((id: string) => decision.options.find((other: any) => other.id === id)?.label ?? name(id)).join('; ')}.`
        : 'Choose nothing.';
    case 'choose_targets':
      return `Choose${details(decision.modes).replace(/^, /, ' ') || ' no targets'}.`;
    case 'assign_damage':
      return `Assign the damage to ${names(action.assignments.map((part: any) => part.to))}.`;
    default:
      return `Answer ${action.name ?? JSON.stringify(action)}.`;
  }
}

/** The legal plays a pilot chooses among, keyed by how they read: two plays that read the same are one choice. */
function plays(view: any, rng: () => number): Map<string, any> {
  const { decision } = view;
  const found = new Map<string, any>();
  const add = (action: any) => found.set(describe(view, action), action);
  let sampled = view;
  if (decision.lands) {
    // The bot plays its first land whenever it has one, so the lands are listed here and it is asked for the rest.
    add({ type: 'pass' });
    for (const card of decision.lands) {
      add({ type: 'play_land', card });
    }
    sampled = { ...view, decision: { ...decision, lands: [] } };
  }
  if (decision.answerWith === 'declare_attackers') {
    add({ type: 'declare_attackers', attackers: decision.mustAttack ?? [] });
  }
  if (decision.answerWith === 'declare_blockers') {
    add({ type: 'declare_blockers', blocks: [] });
  }
  for (let tries = 0; tries < 80 && found.size < MOST_PLAYS; tries += 1) {
    add(botAction(sampled, rng));
  }
  return found;
}

/**
 * One pilot's choice for one decision: the action to send, the sentence that goes with it, and what the question
 * cost. A decision with one play is not put to a model.
 */
async function choose(pilot: string, view: any, cards: Record<string, unknown>, rng: () => number) {
  const options = [...plays(view, rng)];
  let answer = { picked: Math.floor(rng() * options.length), tokens: 0, cost: 0 };
  if (pilot !== 'random' && options.length > 1) {
    const said = options.map(([text]) => text);
    answer = await ask(pilot, slim(view, cards, said), said, EFFORT);
    usage.asked += 1;
    usage.tokens += answer.tokens;
    usage.cost += answer.cost;
  }
  return { say: options[answer.picked][0].slice(0, 590), action: options[answer.picked][1], ...answer };
}

async function freePort(): Promise<number> {
  return new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });
}

if (!deckFile) {
  throw new Error('Give the decklist to test: node scripts/decktest.ts my-deck.txt');
}
if ([PILOT, FIELD_PILOT].includes('jev') && !process.env.TYPESAFE_API_KEY) {
  throw new Error('The jev pilot needs TYPESAFE_API_KEY. Use --pilot random to play without it.');
}
const chat = [PILOT, FIELD_PILOT].some(pilot => !['jev', 'random'].includes(pilot));
if (chat && !process.env.PILOT_KEY && !process.env.PILOT_URL) {
  throw new Error('A chat model pilot needs PILOT_KEY, an OpenRouter key, unless PILOT_URL names another service.');
}
const tested = readDeck(readFileSync(deckFile, 'utf8'));
const port = await freePort();
const server = spawn(process.execPath, ['src/server.ts'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(port), ACTION_DELAY_MS: '0', LOG_DIR: mkdtempSync(join(tmpdir(), 'decktest-')) },
  stdio: ['ignore', 'pipe', 'inherit'],
});
process.on('exit', () => server.kill());
await new Promise(resolve => {
  server.stdout.on('data', chunk => String(chunk).includes('MCP endpoint') && resolve(null));
});
const client = new Client({ name: 'decktest', version: '1' });
await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
const call = async (name: string, args: Record<string, unknown>): Promise<any> => {
  const result: any = await client.callTool({ name, arguments: args });
  return JSON.parse(result.content[0].text);
};

const wanted = flag('against')?.split(',');
const field: any[] = (await call('get_gauntlet', {})).filter(
  (entry: any) => entry.playable && (!wanted || wanted.includes(entry.id)),
);
const checked = await call('check_deck', { deck: tested });
if (checked.ok === false) {
  throw new Error(`The deck is refused: ${checked.error}`);
}
emit({ type: 'start', games: GAMES, field: field.map(({ id, name }) => ({ id, name })) });
tell(
  `Testing ${basename(deckFile)} against ${field.map(entry => entry.id).join(', ')}: ${GAMES} games each, ${PILOT} plays the deck and ${FIELD_PILOT} plays the gauntlet.`,
);

/**
 * Plays one game and returns the report's entry for it, or null when the game did not finish. The input tokens each
 * side's pilot used and the dollars they cost are added to `spent` as the game goes, so they are known for a game
 * that does not finish too.
 */
async function play(opponent: any, n: number, spent: Record<'tokens' | 'cost', Record<string, number>>) {
  const { matchCode } = await call('create_match', { mode: 'constructed', format: 'standard', bestOf: 1 });
  const sides = [
    { name: 'Tested', pilot: PILOT, deck: tested },
    { name: 'Field', pilot: FIELD_PILOT, deck: opponent.deck },
  ];
  if (n % 2) {
    sides.reverse();
  }
  let seed = n * 7919 + opponent.id.length * 31 + 17;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
  const seats: any[] = [];
  for (const side of sides) {
    const joined = await call('join_match', {
      matchId: matchCode,
      family: side.name,
      version: side.pilot,
      deck: side.deck,
    });
    seats.push({ ...side, token: joined.token, cards: {} });
  }
  let turn = 0;
  let idle = 0;
  for (let actions = 0; actions < MOST_ACTIONS && idle < 30 && !stopped; ) {
    const seat = seats[turn];
    let state = await call('wait_for_turn', { token: seat.token, timeoutSeconds: 1 });
    if (state.phase === 'finished') {
      break;
    }
    idle += 1;
    // A reply leaves out the text of cards it has sent before, so each seat keeps what it has been sent.
    while (!stopped && state.game && state.game.winner === null && state.game.waitingOn === state.game.you) {
      idle = 0;
      Object.assign(seat.cards, state.game.cards);
      const { say, action, tokens, cost } = await choose(seat.pilot, state.game, seat.cards, rng);
      spent.tokens[seat.name] += tokens;
      spent.cost[seat.name] += cost;
      let reply = await call('take_action', { token: seat.token, say, ...action });
      if (reply.ok === false) {
        reply = await call('take_action', { token: seat.token, say: 'I will do less.', ...fallbackAction(action) });
      }
      actions += 1;
      if (reply.ok === false || actions >= MOST_ACTIONS) {
        return null;
      }
      ({ state } = reply);
    }
    turn = 1 - turn;
  }
  if (stopped) {
    return null;
  }
  const report = await call('get_match_report', { matchId: matchCode });
  return report.games[0] ?? null;
}

const todo = field.flatMap(opponent => Array.from({ length: GAMES }, (_, n) => ({ opponent, n })));
const results: { opponent: string; game: any }[] = [];
let unfinished = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let job = todo.pop(); job && !stopped; job = todo.pop()) {
      const spent = { tokens: { Tested: 0, Field: 0 }, cost: { Tested: 0, Field: 0 } };
      const game = await play(job.opponent, job.n, spent).catch(error => {
        console.error(`${job.opponent.id} game ${job.n + 1}: ${error.message}`);
        return null;
      });
      if (game?.winner) {
        results.push({ opponent: job.opponent.id, game });
      } else {
        unfinished += 1;
      }
      emit({ type: 'game', opponent: job.opponent.id, n: job.n, game: game?.winner ? game : null, ...spent });
      if (!PROGRESS) {
        process.stdout.write({ Tested: 'W', Field: 'L' }[game?.winner as string] ?? '?');
      }
    }
  }),
);
tell();

// A win rate from few games says little, so each one is shown with the range it could plausibly lie in (the Wilson
// interval at 95%).
const rate = (wins: number, games: number) => {
  if (!games) {
    return 'no games';
  }
  const share = wins / games;
  const z = 1.96;
  const middle = (share + (z * z) / (2 * games)) / (1 + (z * z) / games);
  const spread = (z * Math.sqrt((share * (1 - share)) / games + (z * z) / (4 * games * games))) / (1 + (z * z) / games);
  const percent = (value: number) => `${Math.round(value * 100)}%`;
  return `${percent(share)} (${percent(Math.max(0, middle - spread))} to ${percent(Math.min(1, middle + spread))})`;
};
const won = (list: typeof results) => list.filter(entry => entry.game.winner === 'Tested').length;
const mean = (values: number[]) =>
  values.length ? (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1) : '-';
// The counts behind the report, which go into the JSON file as they are and into the tables below as text.
const matchups = field.map(opponent => {
  const games = results.filter(entry => entry.opponent === opponent.id);
  const first = games.filter(entry => entry.game.first === 'Tested');
  const second = games.filter(entry => entry.game.first !== 'Tested');
  return {
    id: opponent.id,
    name: opponent.name,
    wins: won(games),
    games: games.length,
    playWins: won(first),
    playGames: first.length,
    drawWins: won(second),
    drawGames: second.length,
    turns: mean(games.map(entry => entry.game.turns)),
  };
});
const rows = matchups.map(
  row =>
    `| ${row.name} | ${row.wins}-${row.games - row.wins} | ${rate(row.wins, row.games)} | ${row.playWins}-${row.playGames - row.playWins} | ${row.drawWins}-${row.drawGames - row.drawWins} | ${row.turns} |`,
);
// For each spell of the tested deck: the games it was cast in, and how many of those the deck won.
const printed = await Promise.all(tested.map(card => call('get_card', { name: card.name })));
const cards = tested
  .filter((_, index) => !/\bLand\b/.test(printed[index].type ?? ''))
  .map(card => {
    const games = results.filter(entry => entry.game.cast[entry.game.players.indexOf('Tested')][card.name]);
    return { name: card.name, count: card.count, games: games.length, wins: won(games) };
  })
  .sort((left, right) => right.games - left.games);
const cardRows = cards.map(
  row => `| ${row.count} ${row.name} | ${row.games} | ${row.games ? rate(row.wins, row.games) : '-'} |`,
);
const mulligans = results.map(entry => entry.game.mulligans[entry.game.players.indexOf('Tested')]);
const text = [
  `# Deck test: ${basename(deckFile)}`,
  '',
  `${results.length} games finished and ${unfinished} did not. ${PILOT} played the tested deck and ${FIELD_PILOT} played the gauntlet decks, so the numbers show how the deck does in that pilot's hands.`,
  '',
  `Overall the deck won ${won(results)} of ${results.length} games, ${rate(won(results), results.length)}. It took ${mean(mulligans)} mulligans a game.`,
  '',
  '| Opponent | Won-lost | Win rate (plausible range) | On the play | On the draw | Turns |',
  '|---|---|---|---|---|---|',
  ...rows,
  '',
  '## Cards',
  '',
  'A card that is seldom cast is one the deck often cannot afford or does not want. Lands are left out.',
  '',
  '| Card | Games it was cast in | Win rate in those games |',
  '|---|---|---|',
  ...cardRows,
  '',
  usage.asked
    ? `The models were asked ${usage.asked} questions with ${usage.tokens} input tokens, which cost about $${usage.cost.toFixed(3)}.`
    : 'No model was asked, so the run cost nothing.',
  '',
].join('\n');
const stem =
  flag('out') ??
  join(
    ROOT,
    'reports',
    `deck-test-${new Date().toISOString().slice(0, 10)}-${basename(deckFile).replace(/\.\w+$/, '')}`,
  );
mkdirSync(dirname(stem), { recursive: true });
const summary = {
  finished: results.length,
  unfinished,
  wins: won(results),
  mulligans: mean(mulligans),
  matchups,
  cards,
};
writeFileSync(`${stem}.md`, text);
writeFileSync(
  `${stem}.json`,
  JSON.stringify({ deck: tested, pilot: PILOT, fieldPilot: FIELD_PILOT, usage, summary, results }, null, 1),
);
tell(text);
tell(`Written to ${stem}.md`);
emit({ type: 'done', unfinished, stopped, summary });
await client.close();
server.kill();
