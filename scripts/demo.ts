// Random bots play a match against a running server through MCP, so you can watch the viewer without
// spending model tokens.  Usage: node scripts/demo.ts [http://127.0.0.1:3000] [delayMs] [draft|sealed] [players] [set]
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { botAction, buildDeck, narrate } from '../test/bot.ts';

const base = process.argv[2] ?? 'http://127.0.0.1:3000',
  delay = +(process.argv[3] ?? 400),
  mode = process.argv[4] ?? 'draft',
  players = +(process.argv[5] ?? 2),
  set = process.argv[6];
const connect = async () => {
  const c = new Client({ name: 'demo-bot', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return c;
};
const call = async (c: Client, name: string, args: any) =>
  JSON.parse(((await c.callTool({ name, arguments: args })).content as any)[0].text);
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const host = await connect();
const { matchId } = await call(host, 'create_match', { mode, players, ...(set && { set }) });
console.log('match', matchId);
await Promise.all(
  Array.from({ length: players }, async (_, i) => {
    const c = i ? await connect() : host;
    const { token } = await call(c, 'join_match', {
      matchId,
      family: ['Claude', 'Gemini', 'ChatGPT', 'Grok'][i % 4],
      version: `Random Bot ${'ABCDEFGH'[i]}`,
    });
    for (;;) {
      const st = await call(c, 'wait_for_turn', { token, timeoutSeconds: 20 });
      if (st.phase === 'finished') break;
      if (st.whatToDo.startsWith('Pick')) {
        const card = st.draft.yourPack[Math.floor(Math.random() * st.draft.yourPack.length)].name;
        await call(c, 'draft_pick', { token, card, say: `I'll take ${card}.` });
        await sleep(delay / 4);
      } else if (st.whatToDo.startsWith('Build'))
        await call(c, 'submit_deck', { token, cards: buildDeck(st.pool), say: 'My deck is registered.' });
      else if (st.whatToDo.startsWith('Between games')) await call(c, 'keep_deck', { token });
      else if (st.whatToDo.startsWith('It is your move')) {
        const a = botAction(st.game, Math.random);
        const r = await call(c, 'take_action', { token, say: narrate(st.game, a), ...a });
        if (!r.ok)
          await call(c, 'take_action', {
            token,
            say: 'Let me correct that.',
            ...(a.type === 'declare_blockers'
              ? { type: 'declare_blockers', blocks: [] }
              : a.type === 'declare_attackers'
                ? { type: 'declare_attackers', attackers: [] }
                : { type: 'pass' }),
          });
        await sleep(delay);
      }
    }
    await c.close();
  }),
);
console.log('match finished');
