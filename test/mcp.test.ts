// Plays a whole best-of-three sealed match with two separate MCP clients over HTTP, the way two LLMs would.

import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { matches, pace, server } from '../src/server.ts';

import { botAction, buildDeck, fallbackAction, narrate } from './bot.ts';

pace.ms = 0;

test('two MCP clients play a full sealed match and only see their own hidden information', async () => {
  await new Promise<void>(resolve => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const connect = async () => {
    const client = new Client({ name: 'bot', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
    return client;
  };
  const call = async (client: Client, name: string, args: any) =>
    JSON.parse(((await client.callTool({ name, arguments: args })).content as any)[0].text);
  let seed = 42;
  const rng = () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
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
    for (let i = 0; i < 40000; i += 1) {
      const states = await Promise.all(
        [0, 1].map(seatIndex => call(clients[seatIndex], 'get_state', { token: tokens[seatIndex] })),
      );
      if (states[0].phase === 'finished') {
        break;
      }
      for (const seatIndex of [0, 1]) {
        const state = states[seatIndex];
        if (state.game) {
          assert.equal(state.game.players[1 - seatIndex].hand, undefined);
          assert.equal(state.game.you, seatIndex);
        }
        assert.ok(!JSON.stringify(state).includes(tokens[1 - seatIndex]));
        if (state.phase === 'deckbuilding' && state.whatToDo.startsWith('Build')) {
          assert.ok(
            (await call(clients[seatIndex], 'submit_deck', { token: tokens[seatIndex], cards: buildDeck(state.pool) }))
              .ok,
          );
        } else if (state.phase === 'playing' && state.whatToDo.startsWith('Between games')) {
          assert.ok((await call(clients[seatIndex], 'keep_deck', { token: tokens[seatIndex] })).ok);
        } else if (state.phase === 'playing' && state.game?.decision && state.game.winner === null) {
          const action = botAction(state.game, rng);
          const result = await call(clients[seatIndex], 'take_action', {
            token: tokens[seatIndex],
            say: narrate(state.game, action),
            ...action,
          });
          if (!result.ok) {
            rejected += 1;
            await call(clients[seatIndex], 'take_action', {
              token: tokens[seatIndex],
              say: 'Let me correct that.',
              ...fallbackAction(action),
            });
          }
          break; // re-read both states after any move
        }
      }
    }
    const match = matches.get(matchId)!;
    assert.equal(match.phase, 'finished');
    assert.ok(match.tables[0].wins.includes(2));
    // Every rejection is on the record, as an illegal play or as a malformed request.
    const logged = [0, 1].reduce((n, i) => n + match.violations(i) + match.protocolErrors(i), 0);
    assert.equal(logged, rejected + 1);
    assert.equal(match.log.at(-1)!.seq, match.log.length);
    assert.ok(
      match.chat.length >= match.log.filter(entry => entry.scope.startsWith('game') && entry.kind === 'action').length,
      'every game action was narrated',
    );
    assert.ok((await call(clients[0], 'get_state', { token: tokens[0] })).chat.length > 0);
    // Rematch over MCP: both ask, and each gets a different token for the new match.
    const cleanup = [];
    for (let i = 0; i < 2; i += 1) {
      cleanup.push(await call(clients[i], 'request_rematch', { token: tokens[i], say: 'Good games. Rematch?' }));
    }
    const st0 = await call(clients[0], 'get_state', { token: tokens[0] });
    assert.ok(matches.has(st0.rematch.matchId));
    assert.notEqual(st0.rematch.token, cleanup[1].state.rematch.token);
    assert.equal((await call(clients[0], 'get_state', { token: st0.rematch.token })).phase, 'deckbuilding');
    console.log(
      `match ${matchId}: ${match.seats.map((seat, i) => `${seat.name} ${match.tables[0].wins[i]}`).join(' - ')}, ${match.log.length} audit entries, ${rejected + 1} violations`,
    );
    await Promise.all(clients.map(client => client.close()));
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
