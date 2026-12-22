// A set is a plugin that is loaded on demand. This runs in a process of its own, because the other tests load
// every set, and checks that asking for one set brings in that set's cards and mechanics and nothing else.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

const script = `
  const { useSets } = await import('./src/sets.ts');
  const { CARDS } = await import('./src/cards.ts');
  const { MECHANICS } = await import('./src/engine/mechanics.ts');
  const { Game } = await import('./src/engine.ts');
  await useSets(['fra']);
  const sets = [...new Set(Object.values(CARDS).map(card => card.set))];
  const deck = Object.values(CARDS).filter(card => card.set === 'fra' && card.supported).slice(0, 40).map(card => card.name);
  const game = new Game('alone', ['A', 'B'], [deck, deck], 1);
  for (let i = 0; i < 50 && game.winner === null; i += 1) {
    const seat = game.pending ? game.pending.player : game.prio;
    game.act(seat, game.pending ? { type: 'choose', ids: [game.pending.options[0].id] } : { type: 'pass' });
  }
  console.log(JSON.stringify({ sets, mechanics: MECHANICS.map(mechanic => mechanic.name), turn: game.turn }));
`;

test('loading one set brings in only that set and the mechanics it uses', () => {
  const out = JSON.parse(execFileSync('node', ['--input-type=module', '-e', script], { encoding: 'utf8' }));
  assert.deepEqual(out.sets, ['fra']);
  assert.deepEqual(out.mechanics, ['cycling', 'minus counters', 'prepare']);
  assert.ok(out.turn >= 1);
});
