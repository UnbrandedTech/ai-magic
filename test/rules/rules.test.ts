// Tests keyed by Comprehensive Rules number (rules dated 2026-11-06). Each one builds a small position and
// checks the engine's ruling. coverage.test.ts accounts for every rule in the book, tested or not.
import assert from 'node:assert/strict';
import { checkDeck, Match } from '../../src/match.ts';
import { combat, game, hand, inZone, lands, ok, onBf, put, rejected, rule, step, until } from './harness.ts';

const life = (g: any) => g.players.map((p: any) => p.life);
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e: any) {
    return `${e.code} ${e.rule}`;
  }
};
// Player 1 can only receive priority on player 0's turn if it has something it could do, so give it an instant.
const armOpponent = (g: any) => {
  lands(g, 1, 'Mountain', 3);
  return hand(g, 1, 'Plasma Cascade');
};

// ---------- 1. Game concepts ----------
rule('100.2a', 'a constructed deck needs sixty cards and at most four copies of a card, basic lands excepted', () => {
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 4 },
          { name: 'Forest', count: 55 },
        ],
        'standard',
      ),
    ),
    'deck_too_small 100.2a',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 5 },
          { name: 'Forest', count: 56 },
        ],
        'standard',
      ),
    ),
    'too_many_copies 100.2a',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 4 },
          { name: 'Forest', count: 56 },
        ],
        'standard',
      ),
    ),
    'ok',
  );
});
rule('100.2b', 'a limited deck needs forty cards from the pool, with any number of basic lands', () => {
  assert.equal(
    code(() => checkDeck([{ name: 'Forest', count: 39 }], 'limited', [])),
    'deck_too_small 100.2b',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 2 },
          { name: 'Forest', count: 38 },
        ],
        'limited',
        ['Moopsy'],
      ),
    ),
    'card_not_in_pool 100.2b',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 1 },
          { name: 'Forest', count: 39 },
        ],
        'limited',
        ['Moopsy'],
      ),
    ),
    'ok',
  );
});
rule('103.1', 'the starting player is chosen at random', () => {
  const deck = [
      { name: 'Moopsy', count: 4 },
      { name: 'Forest', count: 56 },
    ],
    m = new Match({ mode: 'constructed' });
  m.join('A', deck);
  m.join('B', deck);
  assert.ok(m.log.some(e => /wins the coin flip and plays first/.test(e.text ?? '')));
});
rule('103.4', 'each player starts at 20 life', () => assert.deepEqual(life(game()), [20, 20]));
rule(
  '103.5',
  'mulligans are declared in turn order and taken together; each one redraws seven, and a player who keeps bottoms one card per mulligan taken',
  () => {
    const g: any = new (game().constructor)(
      'm',
      ['A', 'B'],
      [Array(40).fill('Forest'), Array(40).fill('Forest')],
      1,
      0,
    );
    assert.equal(g.players[0].hand.length, 7);
    assert.equal(g.pending.player, 0);
    const firstHand = g.players[0].hand.map((c: any) => c.id);
    ok(g, 0, { type: 'choose', ids: ['mulligan'] });
    assert.equal(g.pending.player, 1, 'the other player declares before anyone redraws');
    assert.deepEqual(
      g.players[0].hand.map((c: any) => c.id),
      firstHand,
    );
    ok(g, 1, { type: 'choose', ids: ['keep'] });
    assert.equal(g.pending.player, 0, 'only the player who took a mulligan decides again');
    assert.match(g.pending.prompt, /Keep it or mulligan/, 'the new seven are seen before anything goes to the bottom');
    assert.equal(g.players[0].hand.length, 7);
    ok(g, 0, { type: 'choose', ids: ['keep'] });
    assert.match(g.pending.prompt, /bottom/);
    assert.equal(g.pending.min, 1);
    ok(g, 0, { type: 'choose', ids: [g.players[0].hand[0].id] });
    assert.equal(g.players[0].hand.length, 6);
    assert.equal(g.players[0].library.length, 34);
    assert.equal(g.step, 'main1');
    assert.equal(g.players[1].hand.length, 7);
  },
);
rule(
  ['103.8a', '504.1', '703.4d'],
  'the player who goes first skips their first draw; every later draw step draws one card',
  () => {
    const g = game();
    assert.equal(g.players[0].hand.length, 7);
    until(g, x => x.turn === 2 && x.step === 'main1');
    assert.equal(g.players[1].hand.length, 8);
  },
);
rule(['104.2a', '704.5a'], 'a player at 0 or less life loses and the opponent wins', () => {
  const g = game();
  g.players[1].life = 0;
  g.advance();
  assert.equal(g.winner, 0);
});
rule('104.3a', 'a player may concede at any time, even without priority', () => {
  const g = game();
  ok(g, 1, { type: 'concede' });
  assert.equal(g.winner, 0);
});
rule('104.4a', 'if both players lose at the same time the game is a draw', () => {
  const g = game();
  g.players[0].life = 0;
  g.players[1].life = -3;
  g.advance();
  assert.equal(g.winner, -1);
});
rule(['121.4', '704.5b'], 'drawing from an empty library loses the game', () => {
  const g = game();
  g.players[1].library.length = 0;
  until(g, x => x.winner !== null, 'the game to end');
  assert.equal(g.winner, 0);
});
rule('107.4e', 'a hybrid mana symbol can be paid with either of its colours', () => {
  for (const [land, works] of [
    ['Mountain', true],
    ['Swamp', true],
    ['Forest', false],
  ] as const) {
    const g = game();
    lands(g, 0, land, 2);
    hand(g, 0, 'The Duras Sisters');
    assert.equal(g.act(0, { type: 'cast', card: 'The Duras Sisters' }).ok, works, land);
  }
});
rule('111.7', 'a token that leaves the battlefield ceases to exist', () => {
  const g = game(),
    t = put(g, 0, 'Moopsy', { token: true });
  g.leave(t, 'graveyard');
  assert.equal(g.players[0].graveyard.length, 0);
});
rule(['115.1', '601.2c'], 'a spell with a target needs a legal target as it is cast', () => {
  const g = game();
  lands(g, 0, 'Swamp', 4);
  hand(g, 0, "He's Dead, Jim");
  const land = g.bf[0];
  rejected(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [] }, 'missing_target', '601.2c');
  rejected(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [land.id] }, 'illegal_target', '115.1');
});
rule(
  ['117.1', '117.1a', '307.1', '304.1'],
  'instants can be cast whenever you have priority; sorceries only in your own main phase with an empty stack',
  () => {
    const g = game();
    armOpponent(g);
    hand(g, 1, 'Transporter Malfunction');
    rejected(g, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] }, 'not_your_priority', '117.1');
    ok(g, 0, { type: 'pass' });
    assert.equal(g.prio, 1);
    rejected(g, 1, { type: 'cast', card: 'Transporter Malfunction', targets: ['P0'] }, 'timing', '307.1');
    ok(g, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] });
  },
);
rule(
  ['117.3b', '117.3c', '117.4', '608.3a', '302.1'],
  'the caster keeps priority, the spell resolves when both pass, and the active player then gets priority',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 1);
    hand(g, 0, 'Moopsy');
    ok(g, 0, { type: 'cast', card: 'Moopsy' });
    assert.equal(g.stack.length, 1);
    assert.equal(g.prio, 0);
    ok(g, 0, { type: 'pass' });
    assert.equal(g.stack.length, 1);
    assert.equal(g.prio, 1); // one pass is not enough
    ok(g, 1, { type: 'pass' });
    assert.equal(g.stack.length, 0);
    assert.equal(g.prio, 0);
    assert.ok(g.bf.some((p: any) => p.card.name === 'Moopsy' && p.ctrl === 0));
  },
);
rule(['405.2', '405.5'], 'the stack resolves last in, first out', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  hand(g, 0, 'Plasma Cascade');
  armOpponent(g);
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: ['P1'] });
  ok(g, 0, { type: 'pass' });
  ok(g, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] });
  until(g, x => x.stack.length === 1 && !x.pending, 'the first resolution');
  assert.deepEqual(life(g), [17, 20]); // the response resolved first
  until(g, x => x.stack.length === 0 && !x.pending, 'the second resolution');
  assert.deepEqual(life(g), [17, 17]);
});
rule(['119.3', '120.3a'], 'damage dealt to a player makes them lose that much life', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  hand(g, 0, 'Plasma Cascade');
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: ['P1'] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.deepEqual(life(g), [20, 17]);
});
rule(['120.3e', '120.6', '514.2'], 'damage stays marked on a creature until the cleanup step', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  hand(g, 0, 'Plasma Cascade');
  const big = put(g, 1, 'Mugato');
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: [big.id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.equal(big.damage, 3);
  assert.ok(onBf(g, big));
  until(g, x => x.turn === 2);
  assert.equal(big.damage, 0);
});
rule('122.1a', 'a +1/+1 counter adds to power and toughness', () => {
  const g = game(),
    m = put(g, 0, 'Moopsy');
  m.counters['+1/+1'] = 2;
  assert.deepEqual([g.power(m), g.toughness(m)], [3, 3]);
});
rule(['122.1d', '502.3'], 'permanents untap in the untap step, except that a stun counter is removed instead', () => {
  const g = game(),
    a = put(g, 0, 'Moopsy', { tapped: true }),
    b = put(g, 0, 'Mugato', { tapped: true });
  b.counters.stun = 1;
  until(g, x => x.turn === 3 && x.step === 'main1');
  assert.equal(a.tapped, false);
  assert.equal(b.tapped, true);
  assert.equal(b.counters.stun, 0);
});

// ---------- 3. Card types ----------
rule(
  ['302.6', '702.10'],
  'a creature that came under your control this turn cannot attack, unless it has haste',
  () => {
    const g = game(),
      fresh = put(g, 0, 'Moopsy', { sick: true }),
      hasty = put(g, 0, 'Mugato', { sick: true, kws: ['haste'] });
    until(g, x => x.pending?.kind === 'attackers');
    assert.deepEqual(g.pending.data.canAttack, [hasty.id]);
    rejected(g, 0, { type: 'declare_attackers', attackers: [fresh.id] }, 'summoning_sick', '302.6');
  },
);
rule(
  ['302.6', '602.5a', '118.3', '701.26'],
  'a summoning-sick creature cannot pay a tap cost, and neither can a tapped one',
  () => {
    const g = game(),
      t = put(g, 0, "D'Vana Tendi, Optimistic Ensign", { sick: true }),
      land = put(g, 0, 'Forest', { tapped: true });
    rejected(g, 0, { type: 'activate', permanent: t.id, ability: 0, targets: [land.id] }, 'summoning_sick', '302.6');
    t.sick = false;
    ok(g, 0, { type: 'activate', permanent: t.id, ability: 0, targets: [land.id] });
    rejected(g, 0, { type: 'activate', permanent: t.id, ability: 0, targets: [land.id] }, 'already_tapped', '118.3');
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.equal(land.tapped, false);
  },
);
rule(
  ['305.1', '305.2', '305.3', '116.2a'],
  'one land per turn, on your own turn, and playing it does not use the stack',
  () => {
    const g = game();
    armOpponent(g);
    ok(g, 0, { type: 'play_land', card: 'Forest' });
    assert.equal(g.stack.length, 0);
    assert.equal(g.bf.filter((p: any) => p.ctrl === 0).length, 1);
    rejected(g, 0, { type: 'play_land', card: 'Forest' }, 'land_limit', '305.2');
    ok(g, 0, { type: 'pass' });
    rejected(g, 1, { type: 'play_land', card: 'Forest' }, 'timing', '305.1');
  },
);
rule(
  ['303.4', '702.5', '704.5m'],
  'an Aura enters attached to its target and goes to the graveyard when that creature is gone',
  () => {
    const g = game('Mountain');
    lands(g, 0, 'Mountain', 2);
    hand(g, 0, "Captain's Tutelage");
    const m = put(g, 0, 'Moopsy');
    ok(g, 0, { type: 'cast', card: "Captain's Tutelage", targets: [m.id] });
    until(g, x => x.stack.length === 0 && !x.pending);
    const aura = g.bf.find((p: any) => p.card.name === "Captain's Tutelage");
    assert.equal(aura.attached, m.id);
    assert.equal(g.power(m), 3);
    g.leave(m, 'hand');
    g.advance();
    assert.ok(!onBf(g, aura));
    assert.ok(inZone(g, 0, 'graveyard', "Captain's Tutelage"));
  },
);
rule(
  ['301.5', '702.6', '704.5n'],
  'equip attaches at sorcery speed, and Equipment stays on the battlefield when its creature leaves',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 4);
    const eq = put(g, 0, 'Tricorder'),
      m = put(g, 0, 'Moopsy');
    const idx = g.abilities(eq).findIndex((a: any) => /Equip/i.test(a.text));
    ok(g, 0, { type: 'activate', permanent: eq.id, ability: idx, targets: [m.id] });
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.equal(eq.attached, m.id);
    assert.deepEqual([g.power(m), g.toughness(m)], [2, 2]);
    g.leave(m, 'hand');
    g.advance();
    assert.ok(onBf(g, eq));
    assert.equal(eq.attached, undefined);
  },
);

// ---------- 4. Zones ----------
rule('400.7', 'a card that changes zones becomes a new object', () => {
  const g = game(),
    c = { id: 'c999', name: 'Moopsy', owner: 0 },
    first = g.enter(c, 0);
  first.counters['+1/+1'] = 3;
  g.leave(first, 'hand');
  const second = g.enter(c, 0);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.counters, {});
  assert.equal(second.damage, 0);
});

// ---------- 5. Turn structure ----------
rule(
  ['500.2', '502.4', '503.1', '505.1', '507.1', '513.1'],
  'priority is offered in every step from upkeep to the end step, in order, and never in untap or cleanup',
  () => {
    const g = game('Mountain');
    lands(g, 0, 'Mountain', 3);
    hand(g, 0, 'Plasma Cascade');
    const m = put(g, 0, 'Moopsy');
    put(g, 1, 'Mugato');
    ok(g, 0, { type: 'set_stops', steps: ['upkeep', 'draw', 'beginCombat', 'combatDamage', 'endCombat'] });
    until(g, x => x.turn === 3 && x.prio === 0 && !x.pending);
    const seen: string[] = [];
    while (g.turn === 3) {
      if (!g.pending && g.prio === 0 && seen.at(-1) !== g.step) seen.push(g.step);
      if (g.pending?.kind === 'attackers') ok(g, 0, { type: 'declare_attackers', attackers: [m.id] });
      else step(g);
    }
    assert.deepEqual(seen, [
      'upkeep',
      'draw',
      'main1',
      'beginCombat',
      'declareAttackers',
      'declareBlockers',
      'combatDamage',
      'endCombat',
      'main2',
      'end',
    ]);
  },
);
rule('514.1', 'the active player discards down to seven cards in the cleanup step', () => {
  const g = game();
  for (let i = 0; i < 3; i++) hand(g, 0, 'Moopsy');
  until(g, x => x.pending?.prompt.startsWith('Discard'), 'the discard');
  assert.equal(g.pending.min, 3);
  until(g, x => x.turn === 2);
  assert.equal(g.players[0].hand.length, 7);
});

// ---------- 5. Combat ----------
rule(['508.1a', '509.1a'], 'tapped creatures can neither attack nor block', () => {
  const g = game(),
    a = put(g, 0, 'Mugato'),
    tappedA = put(g, 0, 'Moopsy', { tapped: true }),
    b = put(g, 1, 'Mugato', { tapped: true }),
    b2 = put(g, 1, 'Moopsy');
  until(g, x => x.pending?.kind === 'attackers');
  rejected(g, 0, { type: 'declare_attackers', attackers: [tappedA.id] }, 'illegal_attack', '508.1a');
  ok(g, 0, { type: 'declare_attackers', attackers: [a.id] });
  until(g, x => x.pending?.kind === 'blockers');
  assert.deepEqual(g.pending.data.blockOptions[a.id], [b2.id]);
  rejected(g, 1, { type: 'declare_blockers', blocks: [{ blocker: b.id, attacker: a.id }] }, 'illegal_block', '509.1a');
});
rule(['508.1', '702.20'], 'attacking taps the creature unless it has vigilance', () => {
  const g = game(),
    a = put(g, 0, 'Moopsy'),
    v = put(g, 0, 'Dominion Assault Force');
  until(g, x => x.pending?.kind === 'attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: [a.id, v.id] });
  assert.equal(a.tapped, true);
  assert.equal(v.tapped, false);
});
rule(
  '508.8',
  'with no attackers declared, players still get priority in the declare attackers step, then blockers and damage are skipped',
  () => {
    const g = game();
    put(g, 0, 'Moopsy');
    put(g, 1, 'Moopsy');
    until(g, x => x.pending?.kind === 'attackers');
    ok(g, 0, { type: 'declare_attackers', attackers: [] });
    assert.equal(g.step, 'declareAttackers');
    assert.equal(g.prio, 0);
    assert.equal(g.combat, null);
    const seen: string[] = [];
    while (g.step !== 'main2') {
      seen.push(g.step);
      step(g);
    }
    assert.ok(!seen.includes('declareBlockers') && !seen.includes('combatDamage'));
  },
);
rule('506.4', 'an attacker that leaves the battlefield is removed from combat', () => {
  const g = game(),
    a = put(g, 0, 'Moopsy');
  put(g, 1, 'Mugato');
  until(g, x => x.pending?.kind === 'attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: [a.id] });
  g.leave(a, 'hand');
  until(g, x => x.step === 'main2');
  assert.ok(g.log.some((e: any) => e.text === 'No attacking creatures remain.'));
  assert.deepEqual(life(g), [20, 20]);
});
rule(['510.1a', '510.2'], 'an unblocked attacker deals damage equal to its power to the defending player', () => {
  const g = game(),
    a = put(g, 0, 'Mugato');
  combat(g, [a]);
  assert.deepEqual(life(g), [20, 14]);
});
rule(
  ['509.1h', '510.1c', '510.2', '704.5g'],
  'a blocked attacker and its blocker deal damage to each other at the same time, and lethal damage destroys',
  () => {
    const g = game(),
      a = put(g, 0, 'DOT-7 Repair Squad'),
      b = put(g, 1, 'DOT-7 Repair Squad');
    combat(g, [a], [[b, a]]);
    assert.ok(!onBf(g, a) && !onBf(g, b));
    assert.deepEqual(life(g), [20, 20]);
    assert.ok(inZone(g, 0, 'graveyard', 'DOT-7 Repair Squad') && inZone(g, 1, 'graveyard', 'DOT-7 Repair Squad'));
  },
);
rule(['702.9', '702.9b', '702.17'], 'a creature with flying can be blocked only by flying or reach', () => {
  const g = game(),
    flyer = put(g, 0, 'Melkotian Adjudicator'),
    ground = put(g, 1, 'Moopsy'),
    reach = put(g, 1, 'Mugato'),
    bird = put(g, 1, 'Federation Probe');
  until(g, x => x.pending?.kind === 'attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: [flyer.id] });
  until(g, x => x.pending?.kind === 'blockers');
  assert.deepEqual(g.pending.data.blockOptions[flyer.id].sort(), [reach.id, bird.id].sort());
  rejected(
    g,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: ground.id, attacker: flyer.id }] },
    'illegal_block',
    '702.9b',
  );
  ok(g, 1, { type: 'declare_blockers', blocks: [{ blocker: reach.id, attacker: flyer.id }] });
});
rule(['702.111', '702.111b'], 'a creature with menace must be blocked by two or more creatures', () => {
  const g = game(),
    a = put(g, 0, 'Elim Garak, Simple Tailor'),
    b1 = put(g, 1, 'Moopsy'),
    b2 = put(g, 1, 'Mugato');
  until(g, x => x.pending?.kind === 'attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: [a.id] });
  until(g, x => x.pending?.kind === 'blockers');
  rejected(
    g,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: b1.id, attacker: a.id }] },
    'illegal_block',
    '702.111b',
  );
  ok(g, 1, {
    type: 'declare_blockers',
    blocks: [
      { blocker: b1.id, attacker: a.id },
      { blocker: b2.id, attacker: a.id },
    ],
  });
});
rule(['702.3', '702.3b'], 'a creature with defender cannot attack', () => {
  const g = game(),
    wall = put(g, 0, 'Mugato', { kws: ['defender'] });
  put(g, 0, 'Moopsy');
  until(g, x => x.pending?.kind === 'attackers');
  rejected(g, 0, { type: 'declare_attackers', attackers: [wall.id] }, 'illegal_attack', '702.3b');
});
rule(['702.19', '702.19b'], 'trample assigns lethal damage to the blocker and the rest to the player', () => {
  const g = game(),
    a = put(g, 0, 'Horta'),
    b = put(g, 1, 'Moopsy');
  combat(g, [a], [[b, a]]);
  assert.deepEqual(life(g), [20, 14]); // 7 power, 1 toughness in the way
});
rule(['702.2', '702.2b', '704.5h'], 'any damage from a deathtouch source destroys the creature', () => {
  const g = game(),
    a = put(g, 0, 'Horta'),
    b = put(g, 1, 'Moopsy');
  combat(g, [a], [[b, a]]);
  assert.ok(!onBf(g, a), 'the 7/6 took 1 deathtouch damage');
});
rule(['702.2', '702.19b'], 'with deathtouch and trample, one damage per blocker is lethal', () => {
  const g = game(),
    a = put(g, 0, 'Horta', { kws: ['deathtouch'] }),
    b = put(g, 1, 'Humpback Whales');
  combat(g, [a], [[b, a]]);
  assert.deepEqual(life(g), [20, 14]);
  assert.ok(!onBf(g, b));
});
rule(['510.4', '702.7', '702.7b'], 'first strike deals its damage in an earlier combat damage step', () => {
  const g = game(),
    a = put(g, 0, 'DOT-7 Repair Squad', { kws: ['first strike'] }),
    b = put(g, 1, 'DOT-7 Repair Squad');
  combat(g, [a], [[b, a]]);
  assert.ok(onBf(g, a) && !onBf(g, b));
  assert.equal(a.damage, 0);
});
rule(['702.4', '702.4b'], 'double strike deals damage in both combat damage steps', () => {
  const g = game(),
    a = put(g, 0, 'DOT-7 Repair Squad', { kws: ['double strike'] });
  combat(g, [a]);
  assert.deepEqual(life(g), [20, 14]);
});
rule('702.15', 'lifelink gains its controller life equal to the damage dealt', () => {
  const g = game(),
    a = put(g, 0, 'DOT-7 Repair Squad', { kws: ['lifelink'] });
  combat(g, [a]);
  assert.deepEqual(life(g), [23, 17]);
});
rule('702.12', 'an indestructible creature survives lethal damage and destroy effects', () => {
  const g = game('Swamp');
  lands(g, 0, 'Swamp', 4);
  hand(g, 0, "He's Dead, Jim");
  const a = put(g, 0, 'Horta'),
    b = put(g, 1, 'Moopsy', { kws: ['indestructible'] });
  ok(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [b.id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(onBf(g, b), 'destroy');
  combat(g, [a], [[b, a]]);
  assert.ok(onBf(g, b), 'lethal damage');
});

// ---------- 6. Spells, abilities and effects ----------
rule(
  ['601.2a', '601.2h', '605.3'],
  'casting puts the card on the stack and pays its cost; tapping lands for mana does not use the stack',
  () => {
    const g = game();
    const [l1] = lands(g, 0, 'Forest', 1);
    const c = hand(g, 0, 'Moopsy');
    hand(g, 0, 'Mugato');
    rejected(g, 0, { type: 'cast', card: 'Mugato' }, 'insufficient_mana', '601.2h');
    ok(g, 0, { type: 'cast', card: 'Moopsy' });
    assert.ok(!g.players[0].hand.includes(c));
    assert.deepEqual(
      g.stack.map((s: any) => s.name),
      ['Moopsy'],
    );
    assert.equal(l1.tapped, true);
  },
);
rule(
  ['608.2n', '701.8'],
  'destroy puts the permanent in the graveyard, and the instant follows it there after resolving',
  () => {
    const g = game('Swamp');
    lands(g, 0, 'Swamp', 4);
    hand(g, 0, "He's Dead, Jim");
    const b = put(g, 1, 'Mugato');
    ok(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [b.id] });
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.ok(!onBf(g, b) && inZone(g, 1, 'graveyard', 'Mugato') && inZone(g, 0, 'graveyard', "He's Dead, Jim"));
  },
);
rule('608.2b', 'a spell whose only target has become illegal does not resolve', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  hand(g, 0, 'Plasma Cascade');
  const b = put(g, 1, 'Moopsy');
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: [b.id] });
  g.leave(b, 'hand');
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(g.log.some((e: any) => /no legal targets left and does not resolve/.test(e.text ?? '')));
  assert.ok(inZone(g, 0, 'graveyard', 'Plasma Cascade'));
});
rule(
  ['603.2', '603.3b', '701.7'],
  'an enters trigger goes on the stack and resolves separately from the spell; create makes a token',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 2);
    hand(g, 0, 'Neelix, Moral Support');
    ok(g, 0, { type: 'cast', card: 'Neelix, Moral Support' });
    until(g, x => x.bf.some((p: any) => p.card.name === 'Neelix, Moral Support'), 'Neelix to resolve');
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.ok(g.log.some((e: any) => /Neelix, Moral Support trigger/.test(e.text ?? '')));
    assert.ok(g.bf.some((p: any) => p.card.name === 'Food' && p.token));
  },
);
rule('603.2', 'a dies trigger fires when the creature is put into the graveyard', () => {
  const g = game(),
    d = put(g, 0, 'The Duras Sisters');
  g.leave(d, 'graveyard');
  g.advance();
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(g.bf.some((p: any) => p.token && p.card.name.startsWith('Klingon Warrior')));
});
rule(
  ['602.2', '602.2b', '117.1b'],
  'an activated ability is paid for, goes on the stack, and only its controller can activate it',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 2);
    const m = put(g, 0, 'Moopsy'),
      theirs = put(g, 1, 'Moopsy');
    rejected(g, 0, { type: 'activate', permanent: theirs.id, ability: 0 }, 'not_your_permanent', '602.2');
    ok(g, 0, { type: 'activate', permanent: m.id, ability: 0 });
    assert.equal(g.stack.length, 1);
    assert.ok(!g.kws(m).has('reach'));
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.ok(g.kws(m).has('reach'));
    rejected(g, 0, { type: 'activate', permanent: m.id, ability: 0 }, 'insufficient_mana', '602.2b');
  },
);
rule('701.6', "a countered spell goes to its owner's graveyard without resolving", () => {
  const g = game('Forest', 'Island');
  lands(g, 0, 'Forest', 1);
  hand(g, 0, 'Moopsy');
  lands(g, 1, 'Island', 3);
  hand(g, 1, 'Consider the Prime Directive');
  ok(g, 0, { type: 'cast', card: 'Moopsy' });
  ok(g, 0, { type: 'pass' });
  ok(g, 1, { type: 'cast', card: 'Consider the Prime Directive', mode: 0, targets: [g.stack[0].id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(g, 0, 'graveyard', 'Moopsy'));
  assert.ok(!g.bf.some((p: any) => p.card.name === 'Moopsy'));
});
rule('702.8', 'a card with flash can be cast any time its controller has priority', () => {
  const g = game('Forest', 'Island');
  lands(g, 1, 'Island', 2);
  hand(g, 1, 'Cloistered Telepath');
  ok(g, 0, { type: 'pass' });
  ok(g, 1, { type: 'cast', card: 'Cloistered Telepath' });
});
rule('702.11', "a hexproof permanent cannot be targeted by its controller's opponents", () => {
  const g = game('Swamp', 'Swamp');
  lands(g, 0, 'Swamp', 4);
  hand(g, 0, "He's Dead, Jim");
  const b = put(g, 1, 'Mugato', { kws: ['hexproof'] });
  rejected(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [b.id] }, 'illegal_target', '115.1');
});
rule(
  ['702.21', '702.21a'],
  'ward triggers when an opponent targets the permanent and counters the spell unless they pay',
  () => {
    for (const [swamps, pays] of [
      [4, false],
      [6, true],
    ] as const) {
      const g = game('Swamp');
      lands(g, 0, 'Swamp', swamps);
      hand(g, 0, "He's Dead, Jim");
      const ship = put(g, 1, 'U.S.S. Enterprise-A, Free Spirit');
      ship.counters.charge = 6;
      ok(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [ship.id] }); // castable for its normal cost
      assert.deepEqual(
        g.stack.map((x: any) => [x.ctrl, x.kind]),
        [
          [0, 'spell'],
          [1, 'ability'],
        ],
      );
      ok(g, 0, { type: 'pass' });
      ok(g, 1, { type: 'pass' });
      if (pays) {
        assert.equal(g.pending.player, 0);
        ok(g, 0, { type: 'choose', ids: ['pay'] });
      }
      until(g, x => x.stack.length === 0 && !x.pending);
      assert.equal(
        onBf(g, ship),
        !pays,
        pays ? 'paid, so the spell resolved' : 'could not pay, so the spell was countered',
      );
      assert.ok(inZone(g, 0, 'graveyard', "He's Dead, Jim"));
    }
  },
);
rule(
  ['702.29', '701.9', '701.23', '701.24'],
  'landcycling discards the card, searches the library for a basic land, and shuffles',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 2);
    hand(g, 0, 'Cold-Blooded Crew');
    const before = g.players[0].hand.length;
    ok(g, 0, { type: 'cycle', card: 'Cold-Blooded Crew' });
    until(g, x => !!x.pending, 'the search');
    ok(g, 0, { type: 'choose', ids: [g.pending.options[0].id] });
    assert.ok(inZone(g, 0, 'graveyard', 'Cold-Blooded Crew'));
    assert.equal(g.players[0].hand.length, before); // one card out, one land in
    assert.equal(g.players[0].library.length, 32);
  },
);
rule(
  ['701.21', '119.3'],
  'sacrificing as a cost moves the permanent to the graveyard before the ability resolves',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 2);
    hand(g, 0, 'Neelix, Moral Support');
    ok(g, 0, { type: 'cast', card: 'Neelix, Moral Support' });
    until(g, x => x.bf.some((p: any) => p.card.name === 'Food'), 'the Food token');
    until(g, x => x.turn === 3 && x.step === 'main1' && !x.pending);
    const food = g.bf.find((p: any) => p.card.name === 'Food');
    ok(g, 0, { type: 'activate', permanent: food.id, ability: 0 });
    assert.ok(!onBf(g, food));
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.equal(g.players[0].life, 23);
  },
);
rule('701.25', 'surveil looks at the top card and may put it into the graveyard', () => {
  const g = game('Swamp');
  lands(g, 0, 'Swamp', 4);
  hand(g, 0, "He's Dead, Jim");
  const b = put(g, 1, 'Moopsy');
  ok(g, 0, { type: 'cast', card: "He's Dead, Jim", targets: [b.id] });
  until(g, x => !!x.pending, 'the surveil choice');
  const lib = g.players[0].library.length;
  ok(g, 0, { type: 'choose', ids: g.pending.options.slice(0, 1).map((o: any) => o.id) });
  assert.equal(g.players[0].library.length, lib - 1);
  assert.ok(inZone(g, 0, 'graveyard', 'Swamp'));
});
rule('701.13', 'exile moves a card to the exile zone', () => {
  const g = game();
  lands(g, 0, 'Forest', 1);
  hand(g, 0, 'Test of Courage');
  const c = { id: 'c998', name: 'Moopsy', owner: 1 };
  g.players[1].graveyard.push(c);
  ok(g, 0, { type: 'cast', card: 'Test of Courage', mode: 0, targets: [c.id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(g, 1, 'exile', 'Moopsy') && !inZone(g, 1, 'graveyard', 'Moopsy'));
  assert.equal(g.players[0].life, 22);
});

// ---------- 7. Additional rules ----------
rule('704.3', 'state-based actions are checked before a player would receive priority', () => {
  const g = game(),
    m = put(g, 0, 'Moopsy');
  m.damage = 5;
  ok(g, 0, { type: 'play_land', card: 'Forest' });
  assert.ok(!onBf(g, m));
});
rule('704.5f', 'a creature with toughness 0 or less is put into the graveyard', () => {
  const g = game(),
    m = put(g, 0, 'Moopsy', { kws: ['indestructible'] });
  m.mods.push({ p: 0, t: -1, kws: [] });
  g.advance();
  assert.ok(!onBf(g, m), 'indestructible does not help');
});
rule(['704.5j', '205.4d'], 'the legend rule has the controller choose which permanent of that name to keep', () => {
  const g = game(),
    older = put(g, 0, 'Data, New Life'),
    newer = put(g, 0, 'Data, New Life'),
    theirs = put(g, 1, 'Data, New Life');
  g.advance();
  assert.equal(g.pending.player, 0);
  assert.deepEqual(
    g.pending.options.map((o: any) => o.id),
    [older.id, newer.id],
  );
  ok(g, 0, { type: 'choose', ids: [older.id] });
  assert.ok(onBf(g, older) && !onBf(g, newer) && onBf(g, theirs));
  assert.equal(g.pending, null);
});
rule(
  ['722.1', '722.2', '702.184'],
  "a Spacecraft is not a creature until it has enough charge counters, and station adds counters equal to the tapped creature's power",
  () => {
    const g = game(),
      ship = put(g, 0, 'U.S.S. Enterprise-A, Free Spirit'),
      crew = put(g, 0, 'Mugato');
    assert.equal(g.isCreature(ship), false);
    const idx = g.abilities(ship).findIndex((a: any) => a.modes[0].text === 'Station');
    ok(g, 0, { type: 'activate', permanent: ship.id, ability: idx, targets: [crew.id] });
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.equal(crew.tapped, true);
    assert.equal(ship.counters.charge, 6);
    assert.equal(g.isCreature(ship), true);
    assert.ok(g.kws(ship).has('flying') && g.kws(ship).has('lifelink'));
  },
);
rule('734.1', 'an illegal action is reversed and the game state is left as it was', () => {
  const g = game();
  lands(g, 0, 'Forest', 1);
  hand(g, 0, 'Mugato');
  const before = JSON.stringify({
    bf: g.bf,
    hands: g.players.map((p: any) => p.hand),
    stack: g.stack,
    step: g.step,
    prio: g.prio,
  });
  rejected(g, 0, { type: 'cast', card: 'Mugato' });
  rejected(g, 0, { type: 'cast', card: 'Cold-Blooded Survival' });
  rejected(g, 1, { type: 'pass' });
  assert.equal(
    JSON.stringify({ bf: g.bf, hands: g.players.map((p: any) => p.hand), stack: g.stack, step: g.step, prio: g.prio }),
    before,
  );
});

// ---------- more of the same sections ----------
rule(
  ['401.2', '402.3', '404.2', '406.3'],
  'hands and libraries are hidden from the opponent; graveyards and exile are public',
  () => {
    const g = game();
    g.players[1].graveyard.push({ id: 'c997', name: 'Moopsy', owner: 1 });
    const mine = g.view(0).players[0],
      theirs = g.view(0).players[1];
    assert.equal(mine.hand.length, 7);
    assert.equal(theirs.hand, undefined);
    assert.equal(theirs.handCount, 7);
    assert.equal(theirs.remainingLibrary, undefined);
    assert.equal(theirs.libraryCount, 33);
    assert.equal(theirs.graveyard.length, 1);
    assert.ok(Array.isArray(theirs.exile));
    assert.ok(
      !JSON.stringify(g.view(0)).includes(g.players[1].hand[0].id),
      "the opponent's hand card ids are not in the view",
    );
  },
);
rule('508.1c', "a creature that can't attack alone needs another attacker", () => {
  const g = game(),
    pet = put(g, 0, 'Pet Sehlat'),
    friend = put(g, 0, 'Moopsy');
  until(g, x => x.pending?.kind === 'attackers');
  rejected(g, 0, { type: 'declare_attackers', attackers: [pet.id] }, 'illegal_attack', '508.1c');
  ok(g, 0, { type: 'declare_attackers', attackers: [pet.id, friend.id] });
});
rule(
  ['510.1c', '511.3'],
  'the attacking player divides damage among several blockers, and combat ends with nothing left in it',
  () => {
    const g = game(),
      a = put(g, 0, 'Dominion Assault Force'),
      b1 = put(g, 1, 'Federation Probe'),
      b2 = put(g, 1, 'Federation Probe');
    until(g, x => x.pending?.kind === 'attackers');
    ok(g, 0, { type: 'declare_attackers', attackers: [a.id] });
    until(g, x => x.pending?.kind === 'blockers');
    ok(g, 1, {
      type: 'declare_blockers',
      blocks: [
        { blocker: b1.id, attacker: a.id },
        { blocker: b2.id, attacker: a.id },
      ],
    });
    until(g, x => x.pending?.kind === 'damage', 'the damage assignment');
    assert.equal(g.pending.player, 0);
    assert.equal(g.pending.data.damage, 4);
    rejected(g, 0, { type: 'assign_damage', assignments: [{ to: b1.id, amount: 1 }] }, 'illegal_assignment', '510.1c');
    rejected(
      g,
      0,
      { type: 'assign_damage', assignments: [{ to: 'player', amount: 4 }] },
      'illegal_assignment',
      '510.1c',
    );
    ok(g, 0, {
      type: 'assign_damage',
      assignments: [
        { to: b1.id, amount: 4 },
        { to: b2.id, amount: 0 },
      ],
    }); // all of it on one blocker is allowed
    until(g, x => x.step === 'main2');
    assert.ok(!onBf(g, b1) && onBf(g, b2));
    assert.equal(a.damage, 2);
    assert.deepEqual(life(g), [20, 20]);
    assert.equal(g.combat, null);
  },
);
rule(
  '702.19b',
  'a trampler with several blockers must assign lethal damage to each before any reaches the player',
  () => {
    const g = game(),
      a = put(g, 0, 'Horta'),
      b1 = put(g, 1, 'Federation Probe'),
      b2 = put(g, 1, 'Federation Probe');
    until(g, x => x.pending?.kind === 'attackers');
    ok(g, 0, { type: 'declare_attackers', attackers: [a.id] });
    until(g, x => x.pending?.kind === 'blockers');
    ok(g, 1, {
      type: 'declare_blockers',
      blocks: [
        { blocker: b1.id, attacker: a.id },
        { blocker: b2.id, attacker: a.id },
      ],
    });
    until(g, x => x.pending?.kind === 'damage', 'the damage assignment');
    rejected(
      g,
      0,
      {
        type: 'assign_damage',
        assignments: [
          { to: b1.id, amount: 1 },
          { to: 'player', amount: 6 },
        ],
      },
      'illegal_assignment',
      '702.19b',
    );
    ok(g, 0, {
      type: 'assign_damage',
      assignments: [
        { to: b1.id, amount: 1 },
        { to: b2.id, amount: 1 },
        { to: 'player', amount: 5 },
      ],
    });
    until(g, x => x.step === 'main2');
    assert.deepEqual(life(g), [20, 15]);
    assert.ok(!onBf(g, b1) && !onBf(g, b2));
  },
);
rule(
  '603.3b',
  'simultaneous triggers go on the stack active player first, in the order each player chooses for their own',
  () => {
    const g = game(),
      neelix = put(g, 0, 'Neelix, Moral Support'),
      d0 = put(g, 0, 'The Duras Sisters'),
      d1 = put(g, 1, 'The Duras Sisters');
    g.leave(d1, 'graveyard');
    g.leave(d0, 'graveyard');
    g.life(0, 1);
    g.advance();
    assert.equal(g.pending.player, 0);
    assert.equal(g.pending.min, 2);
    const [dies, gain] = ['The Duras Sisters', 'Neelix'].map(
      n => g.pending.options.find((o: any) => o.label.startsWith(n)).id,
    );
    ok(g, 0, { type: 'choose', ids: [gain, dies] });
    assert.deepEqual(
      g.stack.map((x: any) => `${x.ctrl} ${x.name}`),
      ['0 Neelix, Moral Support trigger', '0 The Duras Sisters trigger', '1 The Duras Sisters trigger'],
    );
    assert.ok(onBf(g, neelix));
  },
);
rule(
  ['604.1', '611.2a', '514.2'],
  'an Equipment bonus applies for as long as it is attached, and an until-end-of-turn effect ends in the cleanup step',
  () => {
    const g = game();
    lands(g, 0, 'Forest', 2);
    const m = put(g, 0, 'Moopsy');
    ok(g, 0, { type: 'activate', permanent: m.id, ability: 0 });
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.ok(g.kws(m).has('reach'));
    until(g, x => x.turn === 2);
    assert.ok(!g.kws(m).has('reach'));
    const eq = put(g, 0, 'Tricorder', { attachTo: m.id });
    assert.equal(g.power(m), 2);
    until(g, x => x.turn === 3);
    assert.equal(g.power(m), 2);
    assert.equal(eq.attached, m.id);
  },
);
rule('608.3b', 'an Aura spell whose target is gone goes to the graveyard and never enters', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 2);
  hand(g, 0, "Captain's Tutelage");
  const m = put(g, 0, 'Moopsy');
  ok(g, 0, { type: 'cast', card: "Captain's Tutelage", targets: [m.id] });
  g.leave(m, 'hand');
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(g, 0, 'graveyard', "Captain's Tutelage"));
  assert.ok(!g.bf.some((p: any) => p.card.name === "Captain's Tutelage"));
});
rule(
  ['118.9', '702.196'],
  'beam me up casts the card from the graveyard for its alternative cost, returns a creature, and exiles the card afterwards',
  () => {
    const g = game('Island');
    lands(g, 0, 'Island', 3);
    const m = put(g, 0, 'Moopsy');
    const c = { id: 'c996', name: 'Open Communications', owner: 0 };
    g.players[0].graveyard.push(c);
    rejected(g, 0, { type: 'cast', card: c.id, beam: 'nothing' }, 'beam_cost', '601.2h');
    const before = g.players[0].hand.length;
    ok(g, 0, { type: 'cast', card: c.id, beam: m.id });
    assert.ok(!onBf(g, m));
    assert.equal(g.players[0].hand.length, before + 1);
    until(g, x => x.stack.length === 0 && !x.pending);
    assert.equal(g.players[0].hand.length, before + 2); // the creature came back, then the spell drew a card
    assert.ok(inZone(g, 0, 'exile', 'Open Communications') && !inZone(g, 0, 'graveyard', 'Open Communications'));
  },
);
rule('702.21a', "ward does not trigger for its controller's own spells", () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 2);
  hand(g, 0, 'Perils of the Past');
  const ship = put(g, 0, 'U.S.S. Enterprise-A, Free Spirit');
  ship.counters.charge = 6;
  ok(g, 0, { type: 'cast', card: 'Perils of the Past', mode: 0, targets: [ship.id] });
  assert.equal(g.stack.length, 1);
});
rule(['704.5g', '120.3e'], 'damage from separate sources in one turn adds up to lethal', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 6);
  hand(g, 0, 'Plasma Cascade');
  hand(g, 0, 'Plasma Cascade');
  const b = put(g, 1, 'Mugato');
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: [b.id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(onBf(g, b));
  until(g, x => x.prio === 0 && !x.pending);
  ok(g, 0, { type: 'cast', card: 'Plasma Cascade', targets: [b.id] });
  until(g, x => x.stack.length === 0 && !x.pending);
  assert.ok(!onBf(g, b));
});

import { readFileSync } from 'node:fs';
// ---------- accounting: every rule in the book is tested, a known gap, a definition, or out of scope ----------
import { test } from 'node:test';
import { CARDS } from '../../src/cards.ts';
import { CITE } from '../../src/engine.ts';
import { covered } from './harness.ts';
import { DEFINITIONS, GAPS, KNOWN_DEVIATIONS, OUT_OF_SCOPE } from './scope.ts';

const read = (f: string) => JSON.parse(readFileSync(new URL(`../../data/${f}`, import.meta.url), 'utf8'));
const index: { rules: Record<string, { title: string; subrules: string[] }>; keywords: Record<string, string> } =
  read('cr-index.json');
const known = new Set(Object.entries(index.rules).flatMap(([k, r]) => [k, ...r.subrules]));
const testedRules = new Set([...covered.keys()].map(n => n.slice(0, 3)));

test('every rule number cited by a test or by a rejection exists in this edition of the rules', () => {
  const cited = [
    ...covered.keys(),
    ...Object.keys(KNOWN_DEVIATIONS),
    ...Object.values(CITE).flatMap(c => (typeof c === 'string' ? [c] : c.map(x => x[1]))),
  ];
  assert.deepEqual(
    cited.filter(n => !known.has(n)),
    [],
  );
});
test('every one of the three-digit rules is accounted for', t => {
  const unaccounted: string[] = [],
    stale: string[] = [];
  for (const r of Object.keys(index.rules)) {
    const listed = DEFINITIONS.includes(r) || r in GAPS || r in OUT_OF_SCOPE;
    if (!testedRules.has(r) && !listed) unaccounted.push(`${r} ${index.rules[r].title}`);
    if (testedRules.has(r) && (r in GAPS || r in OUT_OF_SCOPE)) stale.push(r);
  }
  assert.deepEqual(unaccounted, [], 'rules with neither a test nor an entry in scope.ts');
  assert.deepEqual(stale, [], 'rules listed as untested in scope.ts that now have a test');
  const sub = (rs: string[]) => rs.reduce((n, r) => n + (index.rules[r]?.subrules.length ?? 0), 0);
  const all = Object.keys(index.rules),
    tested = all.filter(r => testedRules.has(r));
  t.diagnostic(`${all.length} rules and ${sub(all)} numbered subrules in the book`);
  t.diagnostic(
    `${tested.length} rules have at least one test, citing ${[...covered.keys()].filter(n => n.includes('.')).length} distinct rule numbers`,
  );
  t.diagnostic(
    `${Object.keys(GAPS).length} rules are known gaps, ${DEFINITIONS.length} are definitions, ${Object.keys(OUT_OF_SCOPE).length} are out of scope (${sub(Object.keys(OUT_OF_SCOPE))} subrules)`,
  );
});

// Keyword actions (701) and abilities (702): which ones the set uses comes from Scryfall's keyword list for each card.
const inSet = new Map<string, { cards: number; supported: number }>();
for (const c of read('trk.json'))
  for (const k of c.keywords ?? []) {
    const e = inSet.get(k.toLowerCase()) ?? { cards: 0, supported: 0 };
    e.cards++;
    if (CARDS[c.name]?.supported) e.supported++;
    inSet.set(k.toLowerCase(), e);
  }
let notInSet = 0;
for (const [n, name] of Object.entries(index.keywords)) {
  const use = inSet.get(name.toLowerCase());
  if (covered.has(n) || [...covered.keys()].some(c => c.startsWith(n) && /^[a-z]?$/.test(c.slice(n.length)))) continue;
  if (!use) {
    notInSet++;
    continue;
  }
  test.todo(`CR ${n} ${name}: on ${use.cards} card(s) in the set, ${use.supported} of them supported, and not tested`);
}
test('keyword entries the set never uses are counted, not tested', t =>
  t.diagnostic(
    `${notInSet} of ${Object.keys(index.keywords).length} keyword actions and abilities appear on no card in the set`,
  ));
for (const [r, why] of Object.entries(GAPS)) test.todo(`CR ${r} ${index.rules[r].title}: ${why}`);
for (const [r, why] of Object.entries(KNOWN_DEVIATIONS)) test.todo(`CR ${r} deviates: ${why}`);
