// Random bots play a match against a running server through MCP, so you can watch the viewer without
// spending model tokens.  Usage: node scripts/demo.ts [http://127.0.0.1:3000] [delayMs] [draft|sealed] [players] [set]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { botAction, buildDeck, fallbackAction, narrate } from '../test/bot.ts';

const base = process.argv[2] ?? 'http://127.0.0.1:3000';
const delay = +(process.argv[3] ?? 400);
const mode = process.argv[4] ?? 'draft';
const players = +(process.argv[5] ?? 2);
const set = process.argv[6];
const connect = async () => {
  const client = new Client({ name: 'demo-bot', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
};
const call = async (client: Client, name: string, args: any) =>
  JSON.parse(((await client.callTool({ name, arguments: args })).content as any)[0].text);
const sleep = (millis: number) =>
  new Promise(resolve => {
    setTimeout(resolve, millis);
  });

const host = await connect();
const { matchId } = await call(host, 'create_match', { mode, players, ...(set && { set }) });
console.log('match', matchId);
await Promise.all(
  Array.from({ length: players }, async (_, i) => {
    const client = i ? await connect() : host;
    const { token } = await call(client, 'join_match', {
      matchId,
      family: ['Claude', 'Gemini', 'ChatGPT', 'Grok'][i % 4],
      version: `Random Bot ${'ABCDEFGH'[i]}`,
    });
    for (;;) {
      const state = await call(client, 'wait_for_turn', { token, timeoutSeconds: 20 });
      if (state.phase === 'finished') {
        break;
      }
      if (state.whatToDo.startsWith('Pick')) {
        const card = state.draft.yourPack[Math.floor(Math.random() * state.draft.yourPack.length)].name;
        await call(client, 'draft_pick', { token, card, say: `I'll take ${card}.` });
        await sleep(delay / 4);
      } else if (state.whatToDo.startsWith('Build')) {
        await call(client, 'submit_deck', { token, cards: buildDeck(state.pool), say: 'My deck is registered.' });
      } else if (state.whatToDo.startsWith('Between games')) {
        await call(client, 'keep_deck', { token });
      } else if (state.whatToDo.startsWith('It is your move')) {
        const action = botAction(state.game, Math.random);
        const result = await call(client, 'take_action', { token, say: narrate(state.game, action), ...action });
        if (!result.ok) {
          await call(client, 'take_action', {
            token,
            say: 'Let me correct that.',
            ...fallbackAction(action),
          });
        }
        await sleep(delay);
      }
    }
    await client.close();
  }),
);
console.log('match finished');
