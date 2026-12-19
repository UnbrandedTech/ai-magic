import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { botAction, randomDeck } from './bot.ts';

function rngOf(seed: number) {
  let a = seed;
  return () => {
    a = (a * 1664525 + 1013904223) >>> 0;
    return a / 4294967296;
  };
}

test('random bots finish 200 games without the engine getting stuck', () => {
  const codes: Record<string, number> = {};
  let turns = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const rng = rngOf(seed);
    const g = new Game(`t${seed}`, ['A', 'B'], [randomDeck(rng), randomDeck(rng)], seed);
    for (let i = 0; g.winner === null; i++) {
      assert.ok(i < 20000, `game ${seed} did not finish`);
      const seat = g.pending ? g.pending.player : g.prio!;
      const a = botAction(g.view(seat), rng);
      const r = g.act(seat, a);
      if (!r.ok) {
        codes[r.code!] = (codes[r.code!] ?? 0) + 1;
        // Random blocks and ward costs can be illegal; anything else means legal() and act() disagree.
        // A few spells are only legal with the right mix of X, kicker and targets, which the bot picks blindly.
        const pl = (g as any).players[seat];
        const cast: any =
          a.type === 'cast' &&
          [...pl.hand, ...pl.graveyard, ...pl.exile, ...pl.library].find((c: any) => c.id === a.card);
        const fussy = !!cast && !!def(cast.name).h?.check;
        assert.ok(
          ['illegal_block', 'illegal_attack', 'insufficient_mana'].includes(r.code!) || fussy,
          `seed ${seed}: ${JSON.stringify(a)} -> ${r.error}`,
        );
        const fallback =
          a.type === 'declare_blockers'
            ? { type: 'declare_blockers', blocks: [] }
            : a.type === 'declare_attackers'
              ? { type: 'declare_attackers', attackers: [] }
              : { type: 'pass' };
        assert.ok(g.act(seat, fallback).ok);
      }
    }
    // A game rebuilt from its seed and accepted actions must land in exactly the same state.
    assert.deepEqual(Game.restore(g.snapshot()).view(null), g.view(null), `seed ${seed}: replay diverged`);
    turns += g.turn;
  }
  console.log('average turns', turns / 200, 'rejected', codes);
});

test('illegal actions are rejected, logged and counted as violations', () => {
  const g = new Game(
    'v',
    ['A', 'B'],
    [Array.from({ length: 40 }, (_, i) => (i % 2 ? 'Forest' : 'Moopsy')), Array(40).fill('Mugato')],
    7,
  );
  g.act(0, { type: 'choose', ids: ['keep'] });
  g.act(1, { type: 'choose', ids: ['keep'] });
  const hand = g.view(1).players[1].hand!;
  assert.equal(g.act(1, { type: 'cast', card: hand[0].id }).code, 'not_your_priority');
  assert.equal(g.act(0, { type: 'cast', card: 'Cold-Blooded Survival' }).code, 'card_not_in_hand');
  assert.ok(g.act(0, { type: 'play_land', card: 'Forest' }).ok);
  assert.equal(g.act(0, { type: 'play_land', card: 'Forest' }).code, 'land_limit');
  assert.equal(g.players[0].violations, 2);
  assert.equal(g.players[1].violations, 1);
  assert.equal(g.log.filter(e => e.kind === 'action' && !e.ok).length, 3);
  assert.equal(g.view(0).players[1].hand, undefined, "a player's view must not contain the opponent's hand");
});

test('stops, named turn actions and the block list', () => {
  // P0 has only lands, so with the default stops the engine would run straight through P1's upkeep.
  const g = new Game(
    's',
    ['A', 'B'],
    [Array(40).fill('Forest'), Array.from({ length: 40 }, (_, i) => (i % 2 ? 'Island' : 'Melkotian Adjudicator'))],
    3,
  );
  while (g.pending) g.act(g.pending.player, { type: 'choose', ids: ['keep'] }); // mulligan decisions
  assert.equal(g.act(0, { type: 'set_stops', steps: ['nonsense'] }).code, 'bad_action');
  assert.ok(g.act(1, { type: 'set_stops', steps: ['upkeep'] }).ok);
  assert.ok(g.view(1).players[1].stops?.includes('upkeep'));
  assert.equal(g.step, 'main1');
  assert.match(g.view(0).decision.prompt, /moves to combat/);
  assert.equal(g.act(1, { type: 'end_turn' }).ok, false); // not P1's turn
  assert.ok(g.act(0, { type: 'end_turn' }).ok);
  assert.equal(g.active, 1); // P0's turn ended without an attack prompt
  const v = g.view(0);
  assert.ok(v.players[1].availableMana.total >= 0 && v.players[0].remainingLibrary!.some(c => c.name === 'Forest'));
  assert.equal(g.view(1).players[0].remainingLibrary, undefined);
});
