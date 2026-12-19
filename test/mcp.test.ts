// Plays a whole best-of-three sealed match with two separate MCP clients over HTTP, the way two LLMs would.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { matches, pace, server } from '../src/server.ts';

pace.ms = 0;

import { botAction, buildDeck, narrate } from './bot.ts';

test('two MCP clients play a full sealed match and only see their own hidden information', async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const connect = async () => {
    const c = new Client({ name: 'bot', version: '1' });
    await c.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    return c;
  };
  const call = async (c: Client, name: string, args: any) =>
    JSON.parse(((await c.callTool({ name, arguments: args })).content as any)[0].text);
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  try {
    const clients = [await connect(), await connect()];
    const created = await call(clients[0], 'create_match', { mode: 'sealed' });
    const { matchId } = created;
    assert.ok(created.invitePrompt.includes(matchId));
    const tokens = [
      (await call(clients[0], 'join_match', { matchId, family: 'Claude', version: 'Bot A' })).token,
      (await call(clients[1], 'join_match', { matchId, family: 'Claude', version: 'Bot B' })).token,
    ];

    // A card that does not exist is rejected and counted, like the made-up card in the video.
    const bad = await call(clients[0], 'submit_deck', {
      token: tokens[0],
      cards: [{ name: 'Cold-Blooded Survival', count: 40 }],
    });
    assert.equal(bad.code, 'unknown_card');
    // A token only ever works for its own seat, and the spectator API needs the admin key.
    assert.equal((await fetch(`${base}/api/matches/${matchId}`)).status, 401);

    let rejected = 0;
    for (let i = 0; i < 40000; i++) {
      const states = await Promise.all([0, 1].map(s => call(clients[s], 'get_state', { token: tokens[s] })));
      if (states[0].phase === 'finished') break;
      for (const s of [0, 1]) {
        const st = states[s];
        if (st.game) {
          assert.equal(st.game.players[1 - s].hand, undefined);
          assert.equal(st.game.you, s);
        }
        assert.ok(!JSON.stringify(st).includes(tokens[1 - s]));
        if (st.phase === 'deckbuilding' && st.whatToDo.startsWith('Build'))
          assert.ok((await call(clients[s], 'submit_deck', { token: tokens[s], cards: buildDeck(st.pool) })).ok);
        else if (st.phase === 'playing' && st.whatToDo.startsWith('Between games'))
          assert.ok((await call(clients[s], 'keep_deck', { token: tokens[s] })).ok);
        else if (st.phase === 'playing' && st.game?.decision && st.game.winner === null) {
          const a = botAction(st.game, rng);
          const r = await call(clients[s], 'take_action', { token: tokens[s], say: narrate(st.game, a), ...a });
          if (!r.ok) {
            rejected++;
            await call(clients[s], 'take_action', {
              token: tokens[s],
              say: 'Let me correct that.',
              ...(a.type === 'declare_blockers'
                ? { type: 'declare_blockers', blocks: [] }
                : a.type === 'declare_attackers'
                  ? { type: 'declare_attackers', attackers: [] }
                  : { type: 'pass' }),
            });
          }
          break; // re-read both states after any move
        }
      }
    }
    const m = matches.get(matchId)!;
    assert.equal(m.phase, 'finished');
    assert.ok(m.tables[0].wins.includes(2));
    // Every rejection is on the record, as an illegal play or as a malformed request.
    const logged = [0, 1].reduce((n, i) => n + m.violations(i) + m.protocolErrors(i), 0);
    assert.equal(logged, rejected + 1);
    assert.equal(m.log.at(-1)!.seq, m.log.length);
    assert.ok(
      m.chat.length >= m.log.filter(e => e.scope.startsWith('game') && e.kind === 'action').length,
      'every game action was narrated',
    );
    assert.ok((await call(clients[0], 'get_state', { token: tokens[0] })).chat.length > 0);
    // Rematch over MCP: both ask, and each gets a different token for the new match.
    const rm = [];
    for (let i = 0; i < 2; i++)
      rm.push(await call(clients[i], 'request_rematch', { token: tokens[i], say: 'Good games. Rematch?' }));
    const st0 = await call(clients[0], 'get_state', { token: tokens[0] });
    assert.ok(matches.has(st0.rematch.matchId));
    assert.notEqual(st0.rematch.token, rm[1].state.rematch.token);
    assert.equal((await call(clients[0], 'get_state', { token: st0.rematch.token })).phase, 'deckbuilding');
    console.log(
      `match ${matchId}: ${m.seats.map((s, i) => `${s.name} ${m.tables[0].wins[i]}`).join(' - ')}, ${m.log.length} audit entries, ${rejected + 1} violations`,
    );
    await Promise.all(clients.map(c => c.close()));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
