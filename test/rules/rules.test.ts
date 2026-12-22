// Tests keyed by Comprehensive Rules number (rules dated 2026-11-06). Each one builds a small position and
// checks the engine's ruling. coverage.test.ts accounts for every rule in the book, tested or not.
import '../allSets.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CARDS } from '../../src/cards.ts';
import { CITE } from '../../src/engine.ts';
import { checkDeck, Match } from '../../src/match.ts';
import {
  chooseTargets,
  combat,
  covered,
  hand,
  inZone,
  lands,
  makeCard,
  newGame,
  ok,
  onBf,
  put,
  rejected,
  resolveAll,
  rule,
  step,
  until,
} from './harness.ts';
import { DEFINITIONS, GAPS, KNOWN_DEVIATIONS, OUT_OF_SCOPE } from './scope.ts';

const life = (game: any) => game.players.map((player: any) => player.life);
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (error: any) {
    return `${error.code} ${error.rule}`;
  }
};
// Player 1 can only receive priority on player 0's turn if it has something it could do, so give it an instant.
const armOpponent = (game: any) => {
  lands(game, 1, 'Mountain', 3);
  return hand(game, 1, 'Plasma Cascade');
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
  ];
  const match = new Match({ mode: 'constructed' });
  match.join('A', deck);
  match.join('B', deck);
  assert.ok(match.log.some(entry => /wins the coin flip and plays first/.test(entry.text ?? '')));
});
rule('103.4', 'each player starts at 20 life', () => assert.deepEqual(life(newGame()), [20, 20]));
rule(
  '103.5',
  'mulligans are declared in turn order and taken together; each one redraws seven, and a player who keeps bottoms one card per mulligan taken',
  () => {
    const game: any = new (newGame().constructor)(
      'm',
      ['A', 'B'],
      [Array(40).fill('Forest'), Array(40).fill('Forest')],
      1,
      0,
    );
    assert.equal(game.players[0].hand.length, 7);
    assert.equal(game.pending.player, 0);
    const firstHand = game.players[0].hand.map((card: any) => card.id);
    ok(game, 0, { type: 'choose', ids: ['mulligan'] });
    assert.equal(game.pending.player, 1, 'the other player declares before anyone redraws');
    assert.deepEqual(
      game.players[0].hand.map((card: any) => card.id),
      firstHand,
    );
    ok(game, 1, { type: 'choose', ids: ['keep'] });
    assert.equal(game.pending.player, 0, 'only the player who took a mulligan decides again');
    assert.match(
      game.pending.prompt,
      /Keep it or mulligan/,
      'the new seven are seen before anything goes to the bottom',
    );
    assert.equal(game.players[0].hand.length, 7);
    ok(game, 0, { type: 'choose', ids: ['keep'] });
    assert.match(game.pending.prompt, /bottom/);
    assert.equal(game.pending.min, 1);
    ok(game, 0, { type: 'choose', ids: [game.players[0].hand[0].id] });
    assert.equal(game.players[0].hand.length, 6);
    assert.equal(game.players[0].library.length, 34);
    assert.equal(game.step, 'main1');
    assert.equal(game.players[1].hand.length, 7);
  },
);
rule(
  ['103.8a', '504.1', '703.4d'],
  'the player who goes first skips their first draw; every later draw step draws one card',
  () => {
    const game = newGame();
    assert.equal(game.players[0].hand.length, 7);
    until(game, x => x.turn === 2 && x.step === 'main1');
    assert.equal(game.players[1].hand.length, 8);
  },
);
rule(['104.2a', '704.5a'], 'a player at 0 or less life loses and the opponent wins', () => {
  const game = newGame();
  game.players[1].life = 0;
  game.advance();
  assert.equal(game.winner, 0);
});
rule('104.3a', 'a player may concede at any time, even without priority', () => {
  const game = newGame();
  ok(game, 1, { type: 'concede' });
  assert.equal(game.winner, 0);
});
rule('104.4a', 'if both players lose at the same time the game is a draw', () => {
  const game = newGame();
  game.players[0].life = 0;
  game.players[1].life = -3;
  game.advance();
  assert.equal(game.winner, -1);
});
rule(['121.4', '704.5b'], 'drawing from an empty library loses the game', () => {
  const game = newGame();
  game.players[1].library.length = 0;
  until(game, x => x.winner !== null, 'the game to end');
  assert.equal(game.winner, 0);
});
rule('107.4e', 'a hybrid mana symbol can be paid with either of its colours', () => {
  for (const [land, works] of [
    ['Mountain', true],
    ['Swamp', true],
    ['Forest', false],
  ] as const) {
    const game = newGame();
    lands(game, 0, land, 2);
    hand(game, 0, 'The Duras Sisters');
    assert.equal(game.act(0, { type: 'cast', card: 'The Duras Sisters' }).ok, works, land);
  }
});
rule('111.7', 'a token that leaves the battlefield ceases to exist', () => {
  const game = newGame();
  const token = put(game, 0, 'Moopsy', { token: true });
  game.leave(token, 'graveyard');
  assert.equal(game.players[0].graveyard.length, 0);
});
rule(['115.1', '601.2c'], 'a spell with a target needs a legal target as it is cast', () => {
  const game = newGame();
  lands(game, 0, 'Swamp', 4);
  hand(game, 0, "He's Dead, Jim");
  const land = game.battlefield[0];
  rejected(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [] }, 'missing_target', '601.2c');
  rejected(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [land.id] }, 'illegal_target', '115.1');
});
rule(
  ['117.1', '117.1a', '307.1', '304.1'],
  'instants can be cast whenever you have priority; sorceries only in your own main phase with an empty stack',
  () => {
    const game = newGame();
    armOpponent(game);
    hand(game, 1, 'Transporter Malfunction');
    rejected(game, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] }, 'not_your_priority', '117.1');
    ok(game, 0, { type: 'pass' });
    assert.equal(game.prio, 1);
    rejected(game, 1, { type: 'cast', card: 'Transporter Malfunction', targets: ['P0'] }, 'timing', '307.1');
    ok(game, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] });
  },
);
rule(
  ['117.3b', '117.3c', '117.4', '608.3a', '302.1'],
  'the caster keeps priority, the spell resolves when both pass, and the active player then gets priority',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 1);
    hand(game, 0, 'Moopsy');
    ok(game, 0, { type: 'cast', card: 'Moopsy' });
    assert.equal(game.stack.length, 1);
    assert.equal(game.prio, 0);
    ok(game, 0, { type: 'pass' });
    assert.equal(game.stack.length, 1);
    assert.equal(game.prio, 1); // one pass is not enough
    ok(game, 1, { type: 'pass' });
    assert.equal(game.stack.length, 0);
    assert.equal(game.prio, 0);
    assert.ok(game.battlefield.some((permanent: any) => permanent.card.name === 'Moopsy' && permanent.ctrl === 0));
  },
);
rule(['405.2', '405.5'], 'the stack resolves last in, first out', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  hand(game, 0, 'Plasma Cascade');
  armOpponent(game);
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: ['P1'] });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: 'Plasma Cascade', targets: ['P0'] });
  until(game, x => x.stack.length === 1 && !x.pending, 'the first resolution');
  assert.deepEqual(life(game), [17, 20]); // the response resolved first
  until(game, x => x.stack.length === 0 && !x.pending, 'the second resolution');
  assert.deepEqual(life(game), [17, 17]);
});
rule(['119.3', '120.3a'], 'damage dealt to a player makes them lose that much life', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  hand(game, 0, 'Plasma Cascade');
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: ['P1'] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.deepEqual(life(game), [20, 17]);
});
rule(['120.3e', '120.6', '514.2'], 'damage stays marked on a creature until the cleanup step', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  hand(game, 0, 'Plasma Cascade');
  const big = put(game, 1, 'Mugato');
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: [big.id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.equal(big.damage, 3);
  assert.ok(onBf(game, big));
  until(game, x => x.turn === 2);
  assert.equal(big.damage, 0);
});
rule('122.1a', 'a +1/+1 counter adds to power and toughness', () => {
  const game = newGame();
  const permanent = put(game, 0, 'Moopsy');
  permanent.counters['+1/+1'] = 2;
  assert.deepEqual([game.power(permanent), game.toughness(permanent)], [3, 3]);
});
rule(['122.1d', '502.3'], 'permanents untap in the untap step, except that a stun counter is removed instead', () => {
  const game = newGame();
  const action = put(game, 0, 'Moopsy', { tapped: true });
  const second = put(game, 0, 'Mugato', { tapped: true });
  second.counters.stun = 1;
  until(game, x => x.turn === 3 && x.step === 'main1');
  assert.equal(action.tapped, false);
  assert.equal(second.tapped, true);
  assert.equal(second.counters.stun, 0);
});

// ---------- 3. Card types ----------
rule(
  ['302.6', '702.10'],
  'a creature that came under your control this turn cannot attack, unless it has haste',
  () => {
    const game = newGame();
    const fresh = put(game, 0, 'Moopsy', { sick: true });
    const hasty = put(game, 0, 'Mugato', { sick: true, kws: ['haste'] });
    until(game, x => x.pending?.kind === 'attackers');
    assert.deepEqual(game.pending.data.canAttack, [hasty.id]);
    rejected(game, 0, { type: 'declare_attackers', attackers: [fresh.id] }, 'summoning_sick', '302.6');
  },
);
rule(
  ['302.6', '602.5a', '118.3', '701.26'],
  'a summoning-sick creature cannot pay a tap cost, and neither can a tapped one',
  () => {
    const game = newGame();
    const token = put(game, 0, "D'Vana Tendi, Optimistic Ensign", { sick: true });
    const land = put(game, 0, 'Forest', { tapped: true });
    rejected(
      game,
      0,
      { type: 'activate', permanent: token.id, ability: 0, targets: [land.id] },
      'summoning_sick',
      '302.6',
    );
    token.sick = false;
    ok(game, 0, { type: 'activate', permanent: token.id, ability: 0, targets: [land.id] });
    rejected(
      game,
      0,
      { type: 'activate', permanent: token.id, ability: 0, targets: [land.id] },
      'already_tapped',
      '118.3',
    );
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.equal(land.tapped, false);
  },
);
rule(
  ['305.1', '305.2', '305.3', '116.2a'],
  'one land per turn, on your own turn, and playing it does not use the stack',
  () => {
    const game = newGame();
    armOpponent(game);
    ok(game, 0, { type: 'play_land', card: 'Forest' });
    assert.equal(game.stack.length, 0);
    assert.equal(game.battlefield.filter((permanent: any) => permanent.ctrl === 0).length, 1);
    rejected(game, 0, { type: 'play_land', card: 'Forest' }, 'land_limit', '305.2');
    ok(game, 0, { type: 'pass' });
    rejected(game, 1, { type: 'play_land', card: 'Forest' }, 'timing', '305.1');
  },
);
rule(
  ['303.4', '702.5', '704.5m'],
  'an Aura enters attached to its target and goes to the graveyard when that creature is gone',
  () => {
    const game = newGame('Mountain');
    lands(game, 0, 'Mountain', 2);
    hand(game, 0, "Captain's Tutelage");
    const permanent = put(game, 0, 'Moopsy');
    ok(game, 0, { type: 'cast', card: "Captain's Tutelage", targets: [permanent.id] });
    until(game, x => x.stack.length === 0 && !x.pending);
    const aura = game.battlefield.find((candidate: any) => candidate.card.name === "Captain's Tutelage");
    assert.equal(aura.attached, permanent.id);
    assert.equal(game.power(permanent), 3);
    game.leave(permanent, 'hand');
    game.advance();
    assert.ok(!onBf(game, aura));
    assert.ok(inZone(game, 0, 'graveyard', "Captain's Tutelage"));
  },
);
rule(
  ['301.5', '702.6', '704.5n'],
  'equip attaches at sorcery speed, and Equipment stays on the battlefield when its creature leaves',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 4);
    const permanent = put(game, 0, 'Tricorder');
    const other = put(game, 0, 'Moopsy');
    const idx = game.abilities(permanent).findIndex((action: any) => /Equip/i.test(action.text));
    ok(game, 0, { type: 'activate', permanent: permanent.id, ability: idx, targets: [other.id] });
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.equal(permanent.attached, other.id);
    assert.deepEqual([game.power(other), game.toughness(other)], [2, 2]);
    game.leave(other, 'hand');
    game.advance();
    assert.ok(onBf(game, permanent));
    assert.equal(permanent.attached, undefined);
  },
);

// ---------- 4. Zones ----------
rule('400.7', 'a card that changes zones becomes a new object', () => {
  const game = newGame();
  const card = { id: 'c999', name: 'Moopsy', owner: 0 };
  const first = game.enter(card, 0);
  first.counters['+1/+1'] = 3;
  game.leave(first, 'hand');
  const second = game.enter(card, 0);
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.counters, {});
  assert.equal(second.damage, 0);
});

// ---------- 5. Turn structure ----------
rule(
  ['500.2', '502.4', '503.1', '505.1', '507.1', '513.1'],
  'priority is offered in every step from upkeep to the end step, in order, and never in untap or cleanup',
  () => {
    const game = newGame('Mountain');
    lands(game, 0, 'Mountain', 3);
    hand(game, 0, 'Plasma Cascade');
    const permanent = put(game, 0, 'Moopsy');
    put(game, 1, 'Mugato');
    ok(game, 0, { type: 'set_stops', steps: ['upkeep', 'draw', 'beginCombat', 'combatDamage', 'endCombat'] });
    until(game, x => x.turn === 3 && x.prio === 0 && !x.pending);
    const seen: string[] = [];
    while (game.turn === 3) {
      if (!game.pending && game.prio === 0 && seen.at(-1) !== game.step) {
        seen.push(game.step);
      }
      if (game.pending?.kind === 'attackers') {
        ok(game, 0, { type: 'declare_attackers', attackers: [permanent.id] });
      } else {
        step(game);
      }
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
  const game = newGame();
  for (let i = 0; i < 3; i += 1) {
    hand(game, 0, 'Moopsy');
  }
  until(game, x => x.pending?.prompt.startsWith('Discard'), 'the discard');
  assert.equal(game.pending.min, 3);
  until(game, x => x.turn === 2);
  assert.equal(game.players[0].hand.length, 7);
});

// ---------- 5. Combat ----------
rule(['508.1a', '509.1a'], 'tapped creatures can neither attack nor block', () => {
  const game = newGame();
  const action = put(game, 0, 'Mugato');
  const tappedA = put(game, 0, 'Moopsy', { tapped: true });
  const second = put(game, 1, 'Mugato', { tapped: true });
  const third = put(game, 1, 'Moopsy');
  until(game, x => x.pending?.kind === 'attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [tappedA.id] }, 'illegal_attack', '508.1a');
  ok(game, 0, { type: 'declare_attackers', attackers: [action.id] });
  until(game, x => x.pending?.kind === 'blockers');
  assert.deepEqual(game.pending.data.blockOptions[action.id], [third.id]);
  rejected(
    game,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: second.id, attacker: action.id }] },
    'illegal_block',
    '509.1a',
  );
});
rule(['508.1', '702.20'], 'attacking taps the creature unless it has vigilance', () => {
  const game = newGame();
  const action = put(game, 0, 'Moopsy');
  const value = put(game, 0, 'Dominion Assault Force');
  until(game, x => x.pending?.kind === 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [action.id, value.id] });
  assert.equal(action.tapped, true);
  assert.equal(value.tapped, false);
});
rule(
  '508.8',
  'with no attackers declared, players still get priority in the declare attackers step, then blockers and damage are skipped',
  () => {
    const game = newGame();
    put(game, 0, 'Moopsy');
    put(game, 1, 'Moopsy');
    until(game, x => x.pending?.kind === 'attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [] });
    assert.equal(game.step, 'declareAttackers');
    assert.equal(game.prio, 0);
    assert.equal(game.combat, null);
    const seen: string[] = [];
    while (game.step !== 'main2') {
      seen.push(game.step);
      step(game);
    }
    assert.ok(!seen.includes('declareBlockers') && !seen.includes('combatDamage'));
  },
);
rule('506.4', 'an attacker that leaves the battlefield is removed from combat', () => {
  const game = newGame();
  const action = put(game, 0, 'Moopsy');
  put(game, 1, 'Mugato');
  until(game, x => x.pending?.kind === 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [action.id] });
  game.leave(action, 'hand');
  until(game, x => x.step === 'main2');
  assert.ok(game.log.some((error: any) => error.text === 'No attacking creatures remain.'));
  assert.deepEqual(life(game), [20, 20]);
});
rule(['510.1a', '510.2'], 'an unblocked attacker deals damage equal to its power to the defending player', () => {
  const game = newGame();
  const action = put(game, 0, 'Mugato');
  combat(game, [action]);
  assert.deepEqual(life(game), [20, 14]);
});
rule(
  ['509.1h', '510.1c', '510.2', '704.5g'],
  'a blocked attacker and its blocker deal damage to each other at the same time, and lethal damage destroys',
  () => {
    const game = newGame();
    const action = put(game, 0, 'DOT-7 Repair Squad');
    const second = put(game, 1, 'DOT-7 Repair Squad');
    combat(game, [action], [[second, action]]);
    assert.ok(!onBf(game, action) && !onBf(game, second));
    assert.deepEqual(life(game), [20, 20]);
    assert.ok(inZone(game, 0, 'graveyard', 'DOT-7 Repair Squad') && inZone(game, 1, 'graveyard', 'DOT-7 Repair Squad'));
  },
);
rule(['702.9', '702.9b', '702.17'], 'a creature with flying can be blocked only by flying or reach', () => {
  const game = newGame();
  const flyer = put(game, 0, 'Melkotian Adjudicator');
  const ground = put(game, 1, 'Moopsy');
  const reach = put(game, 1, 'Mugato');
  const bird = put(game, 1, 'Federation Probe');
  until(game, x => x.pending?.kind === 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [flyer.id] });
  until(game, x => x.pending?.kind === 'blockers');
  assert.deepEqual(game.pending.data.blockOptions[flyer.id].sort(), [reach.id, bird.id].sort());
  rejected(
    game,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: ground.id, attacker: flyer.id }] },
    'illegal_block',
    '702.9b',
  );
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: reach.id, attacker: flyer.id }] });
});
rule(['702.111', '702.111b'], 'a creature with menace must be blocked by two or more creatures', () => {
  const game = newGame();
  const action = put(game, 0, 'Elim Garak, Simple Tailor');
  const second = put(game, 1, 'Moopsy');
  const third = put(game, 1, 'Mugato');
  until(game, x => x.pending?.kind === 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [action.id] });
  until(game, x => x.pending?.kind === 'blockers');
  rejected(
    game,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: second.id, attacker: action.id }] },
    'illegal_block',
    '702.111b',
  );
  ok(game, 1, {
    type: 'declare_blockers',
    blocks: [
      { blocker: second.id, attacker: action.id },
      { blocker: third.id, attacker: action.id },
    ],
  });
});
rule(['702.3', '702.3b'], 'a creature with defender cannot attack', () => {
  const game = newGame();
  const wall = put(game, 0, 'Mugato', { kws: ['defender'] });
  put(game, 0, 'Moopsy');
  until(game, x => x.pending?.kind === 'attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [wall.id] }, 'illegal_attack', '702.3b');
});
rule(['702.19', '702.19b'], 'trample assigns lethal damage to the blocker and the rest to the player', () => {
  const game = newGame();
  const action = put(game, 0, 'Horta');
  const second = put(game, 1, 'Moopsy');
  combat(game, [action], [[second, action]]);
  assert.deepEqual(life(game), [20, 14]); // 7 power, 1 toughness in the way
});
rule(['702.2', '702.2b', '704.5h'], 'any damage from a deathtouch source destroys the creature', () => {
  const game = newGame();
  const action = put(game, 0, 'Horta');
  const second = put(game, 1, 'Moopsy');
  combat(game, [action], [[second, action]]);
  assert.ok(!onBf(game, action), 'the 7/6 took 1 deathtouch damage');
});
rule(['702.2', '702.19b'], 'with deathtouch and trample, one damage per blocker is lethal', () => {
  const game = newGame();
  const action = put(game, 0, 'Horta', { kws: ['deathtouch'] });
  const second = put(game, 1, 'Humpback Whales');
  combat(game, [action], [[second, action]]);
  assert.deepEqual(life(game), [20, 14]);
  assert.ok(!onBf(game, second));
});
rule(['510.4', '702.7', '702.7b'], 'first strike deals its damage in an earlier combat damage step', () => {
  const game = newGame();
  const action = put(game, 0, 'DOT-7 Repair Squad', { kws: ['first strike'] });
  const second = put(game, 1, 'DOT-7 Repair Squad');
  combat(game, [action], [[second, action]]);
  assert.ok(onBf(game, action) && !onBf(game, second));
  assert.equal(action.damage, 0);
});
rule(['702.4', '702.4b'], 'double strike deals damage in both combat damage steps', () => {
  const game = newGame();
  const action = put(game, 0, 'DOT-7 Repair Squad', { kws: ['double strike'] });
  combat(game, [action]);
  assert.deepEqual(life(game), [20, 14]);
});
rule('702.15', 'lifelink gains its controller life equal to the damage dealt', () => {
  const game = newGame();
  const action = put(game, 0, 'DOT-7 Repair Squad', { kws: ['lifelink'] });
  combat(game, [action]);
  assert.deepEqual(life(game), [23, 17]);
});
rule('702.12', 'an indestructible creature survives lethal damage and destroy effects', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  hand(game, 0, "He's Dead, Jim");
  const action = put(game, 0, 'Horta');
  const second = put(game, 1, 'Moopsy', { kws: ['indestructible'] });
  ok(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [second.id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(onBf(game, second), 'destroy');
  combat(game, [action], [[second, action]]);
  assert.ok(onBf(game, second), 'lethal damage');
});

// ---------- 6. Spells, abilities and effects ----------
rule(
  ['601.2a', '601.2h', '605.3'],
  'casting puts the card on the stack and pays its cost; tapping lands for mana does not use the stack',
  () => {
    const game = newGame();
    const [permanent] = lands(game, 0, 'Forest', 1);
    const card = hand(game, 0, 'Moopsy');
    hand(game, 0, 'Mugato');
    rejected(game, 0, { type: 'cast', card: 'Mugato' }, 'insufficient_mana', '601.2h');
    ok(game, 0, { type: 'cast', card: 'Moopsy' });
    assert.ok(!game.players[0].hand.includes(card));
    assert.deepEqual(
      game.stack.map((item: any) => item.name),
      ['Moopsy'],
    );
    assert.equal(permanent.tapped, true);
  },
);
rule(
  ['608.2n', '701.8'],
  'destroy puts the permanent in the graveyard, and the instant follows it there after resolving',
  () => {
    const game = newGame('Swamp');
    lands(game, 0, 'Swamp', 4);
    hand(game, 0, "He's Dead, Jim");
    const second = put(game, 1, 'Mugato');
    ok(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [second.id] });
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.ok(
      !onBf(game, second) && inZone(game, 1, 'graveyard', 'Mugato') && inZone(game, 0, 'graveyard', "He's Dead, Jim"),
    );
  },
);
rule('608.2b', 'a spell whose only target has become illegal does not resolve', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  hand(game, 0, 'Plasma Cascade');
  const second = put(game, 1, 'Moopsy');
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: [second.id] });
  game.leave(second, 'hand');
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(game.log.some((error: any) => /no legal targets left and does not resolve/.test(error.text ?? '')));
  assert.ok(inZone(game, 0, 'graveyard', 'Plasma Cascade'));
});
rule(
  ['603.2', '603.3b', '701.7'],
  'an enters trigger goes on the stack and resolves separately from the spell; create makes a token',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    hand(game, 0, 'Neelix, Moral Support');
    ok(game, 0, { type: 'cast', card: 'Neelix, Moral Support' });
    until(
      game,
      x => x.battlefield.some((permanent: any) => permanent.card.name === 'Neelix, Moral Support'),
      'Neelix to resolve',
    );
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.ok(game.log.some((error: any) => /Neelix, Moral Support trigger/.test(error.text ?? '')));
    assert.ok(game.battlefield.some((permanent: any) => permanent.card.name === 'Food' && permanent.token));
  },
);
rule('603.2', 'a dies trigger fires when the creature is put into the graveyard', () => {
  const game = newGame();
  const permanent = put(game, 0, 'The Duras Sisters');
  game.leave(permanent, 'graveyard');
  game.advance();
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(
    game.battlefield.some((candidate: any) => candidate.token && candidate.card.name.startsWith('Klingon Warrior')),
  );
});
rule(
  ['602.2', '602.2b', '117.1b'],
  'an activated ability is paid for, goes on the stack, and only its controller can activate it',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    const permanent = put(game, 0, 'Moopsy');
    const theirs = put(game, 1, 'Moopsy');
    rejected(game, 0, { type: 'activate', permanent: theirs.id, ability: 0 }, 'not_your_permanent', '602.2');
    ok(game, 0, { type: 'activate', permanent: permanent.id, ability: 0 });
    assert.equal(game.stack.length, 1);
    assert.ok(!game.kws(permanent).has('reach'));
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.ok(game.kws(permanent).has('reach'));
    rejected(game, 0, { type: 'activate', permanent: permanent.id, ability: 0 }, 'insufficient_mana', '602.2b');
  },
);
rule('701.6', "a countered spell goes to its owner's graveyard without resolving", () => {
  const game = newGame('Forest', 'Island');
  lands(game, 0, 'Forest', 1);
  hand(game, 0, 'Moopsy');
  lands(game, 1, 'Island', 3);
  hand(game, 1, 'Consider the Prime Directive');
  ok(game, 0, { type: 'cast', card: 'Moopsy' });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: 'Consider the Prime Directive', mode: 0, targets: [game.stack[0].id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(game, 0, 'graveyard', 'Moopsy'));
  assert.ok(!game.battlefield.some((permanent: any) => permanent.card.name === 'Moopsy'));
});
rule('702.8', 'a card with flash can be cast any time its controller has priority', () => {
  const game = newGame('Forest', 'Island');
  lands(game, 1, 'Island', 2);
  hand(game, 1, 'Cloistered Telepath');
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: 'Cloistered Telepath' });
});
rule('702.11', "a hexproof permanent cannot be targeted by its controller's opponents", () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 4);
  hand(game, 0, "He's Dead, Jim");
  const second = put(game, 1, 'Mugato', { kws: ['hexproof'] });
  rejected(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [second.id] }, 'illegal_target', '115.1');
});
rule(
  ['702.21', '702.21a'],
  'ward triggers when an opponent targets the permanent and counters the spell unless they pay',
  () => {
    for (const [swamps, pays] of [
      [4, false],
      [6, true],
    ] as const) {
      const game = newGame('Swamp');
      lands(game, 0, 'Swamp', swamps);
      hand(game, 0, "He's Dead, Jim");
      const ship = put(game, 1, 'U.S.S. Enterprise-A, Free Spirit');
      ship.counters.charge = 6;
      ok(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [ship.id] }); // castable for its normal cost
      assert.deepEqual(
        game.stack.map((x: any) => [x.ctrl, x.kind]),
        [
          [0, 'spell'],
          [1, 'ability'],
        ],
      );
      ok(game, 0, { type: 'pass' });
      ok(game, 1, { type: 'pass' });
      if (pays) {
        assert.equal(game.pending.player, 0);
        ok(game, 0, { type: 'choose', ids: ['pay'] });
      }
      until(game, x => x.stack.length === 0 && !x.pending);
      assert.equal(
        onBf(game, ship),
        !pays,
        pays ? 'paid, so the spell resolved' : 'could not pay, so the spell was countered',
      );
      assert.ok(inZone(game, 0, 'graveyard', "He's Dead, Jim"));
    }
  },
);
rule(
  ['702.29', '701.9', '701.23', '701.24'],
  'landcycling discards the card, searches the library for a basic land, and shuffles',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    hand(game, 0, 'Cold-Blooded Crew');
    const before = game.players[0].hand.length;
    ok(game, 0, { type: 'cycle', card: 'Cold-Blooded Crew' });
    until(game, x => !!x.pending, 'the search');
    ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
    assert.ok(inZone(game, 0, 'graveyard', 'Cold-Blooded Crew'));
    assert.equal(game.players[0].hand.length, before); // one card out, one land in
    assert.equal(game.players[0].library.length, 32);
  },
);
rule(
  ['701.21', '119.3'],
  'sacrificing as a cost moves the permanent to the graveyard before the ability resolves',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    hand(game, 0, 'Neelix, Moral Support');
    ok(game, 0, { type: 'cast', card: 'Neelix, Moral Support' });
    until(game, x => x.battlefield.some((permanent: any) => permanent.card.name === 'Food'), 'the Food token');
    until(game, x => x.turn === 3 && x.step === 'main1' && !x.pending);
    const food = game.battlefield.find((permanent: any) => permanent.card.name === 'Food');
    ok(game, 0, { type: 'activate', permanent: food.id, ability: 0 });
    assert.ok(!onBf(game, food));
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.equal(game.players[0].life, 23);
  },
);
rule('701.25', 'surveil looks at the top card and may put it into the graveyard', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  hand(game, 0, "He's Dead, Jim");
  const second = put(game, 1, 'Moopsy');
  ok(game, 0, { type: 'cast', card: "He's Dead, Jim", targets: [second.id] });
  until(game, x => !!x.pending, 'the surveil choice');
  const lib = game.players[0].library.length;
  ok(game, 0, { type: 'choose', ids: game.pending.options.slice(0, 1).map((other: any) => other.id) });
  assert.equal(game.players[0].library.length, lib - 1);
  assert.ok(inZone(game, 0, 'graveyard', 'Swamp'));
});
rule('701.13', 'exile moves a card to the exile zone', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  hand(game, 0, 'Test of Courage');
  const card = { id: 'c998', name: 'Moopsy', owner: 1 };
  game.players[1].graveyard.push(card);
  ok(game, 0, { type: 'cast', card: 'Test of Courage', mode: 0, targets: [card.id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(game, 1, 'exile', 'Moopsy') && !inZone(game, 1, 'graveyard', 'Moopsy'));
  assert.equal(game.players[0].life, 22);
});

// ---------- 7. Additional rules ----------
rule('704.3', 'state-based actions are checked before a player would receive priority', () => {
  const game = newGame();
  const permanent = put(game, 0, 'Moopsy');
  permanent.damage = 5;
  ok(game, 0, { type: 'play_land', card: 'Forest' });
  assert.ok(!onBf(game, permanent));
});
rule('704.5f', 'a creature with toughness 0 or less is put into the graveyard', () => {
  const game = newGame();
  const permanent = put(game, 0, 'Moopsy', { kws: ['indestructible'] });
  permanent.mods.push({ p: 0, t: -1, kws: [] });
  game.advance();
  assert.ok(!onBf(game, permanent), 'indestructible does not help');
});
rule(['704.5j', '205.4d'], 'the legend rule has the controller choose which permanent of that name to keep', () => {
  const game = newGame();
  const older = put(game, 0, 'Data, New Life');
  const newer = put(game, 0, 'Data, New Life');
  const theirs = put(game, 1, 'Data, New Life');
  game.advance();
  assert.equal(game.pending.player, 0);
  assert.deepEqual(
    game.pending.options.map((other: any) => other.id),
    [older.id, newer.id],
  );
  ok(game, 0, { type: 'choose', ids: [older.id] });
  assert.ok(onBf(game, older) && !onBf(game, newer) && onBf(game, theirs));
  assert.equal(game.pending, null);
});
rule(
  ['722.1', '722.2', '702.184'],
  "a Spacecraft is not a creature until it has enough charge counters, and station adds counters equal to the tapped creature's power",
  () => {
    const game = newGame();
    const ship = put(game, 0, 'U.S.S. Enterprise-A, Free Spirit');
    const crew = put(game, 0, 'Mugato');
    assert.equal(game.isCreature(ship), false);
    const idx = game.abilities(ship).findIndex((action: any) => action.modes[0].text === 'Station');
    ok(game, 0, { type: 'activate', permanent: ship.id, ability: idx, targets: [crew.id] });
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.equal(crew.tapped, true);
    assert.equal(ship.counters.charge, 6);
    assert.equal(game.isCreature(ship), true);
    assert.ok(game.kws(ship).has('flying') && game.kws(ship).has('lifelink'));
  },
);
rule('734.1', 'an illegal action is reversed and the game state is left as it was', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  hand(game, 0, 'Mugato');
  const before = JSON.stringify({
    bf: game.battlefield,
    hands: game.players.map((player: any) => player.hand),
    stack: game.stack,
    step: game.step,
    prio: game.prio,
  });
  rejected(game, 0, { type: 'cast', card: 'Mugato' });
  rejected(game, 0, { type: 'cast', card: 'Cold-Blooded Survival' });
  rejected(game, 1, { type: 'pass' });
  assert.equal(
    JSON.stringify({
      bf: game.battlefield,
      hands: game.players.map((player: any) => player.hand),
      stack: game.stack,
      step: game.step,
      prio: game.prio,
    }),
    before,
  );
});

// ---------- more of the same sections ----------
rule(
  ['401.2', '402.3', '404.2', '406.3'],
  'hands and libraries are hidden from the opponent; graveyards and exile are public',
  () => {
    const game = newGame();
    game.players[1].graveyard.push({ id: 'c997', name: 'Moopsy', owner: 1 });
    const mine = game.view(0).players[0];
    const theirs = game.view(0).players[1];
    assert.equal(mine.hand.length, 7);
    assert.equal(theirs.hand, undefined);
    assert.equal(theirs.handCount, 7);
    assert.equal(theirs.remainingLibrary, undefined);
    assert.equal(theirs.libraryCount, 33);
    assert.equal(theirs.graveyard.length, 1);
    assert.ok(Array.isArray(theirs.exile));
    assert.ok(
      !JSON.stringify(game.view(0)).includes(game.players[1].hand[0].id),
      "the opponent's hand card ids are not in the view",
    );
  },
);
rule('508.1c', "a creature that can't attack alone needs another attacker", () => {
  const game = newGame();
  const pet = put(game, 0, 'Pet Sehlat');
  const friend = put(game, 0, 'Moopsy');
  until(game, x => x.pending?.kind === 'attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [pet.id] }, 'illegal_attack', '508.1c');
  ok(game, 0, { type: 'declare_attackers', attackers: [pet.id, friend.id] });
});
rule(
  ['510.1c', '511.3'],
  'the attacking player divides damage among several blockers, and combat ends with nothing left in it',
  () => {
    const game = newGame();
    const action = put(game, 0, 'Dominion Assault Force');
    const second = put(game, 1, 'Federation Probe');
    const third = put(game, 1, 'Federation Probe');
    until(game, x => x.pending?.kind === 'attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [action.id] });
    until(game, x => x.pending?.kind === 'blockers');
    ok(game, 1, {
      type: 'declare_blockers',
      blocks: [
        { blocker: second.id, attacker: action.id },
        { blocker: third.id, attacker: action.id },
      ],
    });
    until(game, x => x.pending?.kind === 'damage', 'the damage assignment');
    assert.equal(game.pending.player, 0);
    assert.equal(game.pending.data.damage, 4);
    rejected(
      game,
      0,
      { type: 'assign_damage', assignments: [{ to: second.id, amount: 1 }] },
      'illegal_assignment',
      '510.1c',
    );
    rejected(
      game,
      0,
      { type: 'assign_damage', assignments: [{ to: 'player', amount: 4 }] },
      'illegal_assignment',
      '510.1c',
    );
    ok(game, 0, {
      type: 'assign_damage',
      assignments: [
        { to: second.id, amount: 4 },
        { to: third.id, amount: 0 },
      ],
    }); // all of it on one blocker is allowed
    until(game, x => x.step === 'main2');
    assert.ok(!onBf(game, second) && onBf(game, third));
    assert.equal(action.damage, 2);
    assert.deepEqual(life(game), [20, 20]);
    assert.equal(game.combat, null);
  },
);
rule(
  '702.19b',
  'a trampler with several blockers must assign lethal damage to each before any reaches the player',
  () => {
    const game = newGame();
    const action = put(game, 0, 'Horta');
    const second = put(game, 1, 'Federation Probe');
    const third = put(game, 1, 'Federation Probe');
    until(game, x => x.pending?.kind === 'attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [action.id] });
    until(game, x => x.pending?.kind === 'blockers');
    ok(game, 1, {
      type: 'declare_blockers',
      blocks: [
        { blocker: second.id, attacker: action.id },
        { blocker: third.id, attacker: action.id },
      ],
    });
    until(game, x => x.pending?.kind === 'damage', 'the damage assignment');
    rejected(
      game,
      0,
      {
        type: 'assign_damage',
        assignments: [
          { to: second.id, amount: 1 },
          { to: 'player', amount: 6 },
        ],
      },
      'illegal_assignment',
      '702.19b',
    );
    ok(game, 0, {
      type: 'assign_damage',
      assignments: [
        { to: second.id, amount: 1 },
        { to: third.id, amount: 1 },
        { to: 'player', amount: 5 },
      ],
    });
    until(game, x => x.step === 'main2');
    assert.deepEqual(life(game), [20, 15]);
    assert.ok(!onBf(game, second) && !onBf(game, third));
  },
);
rule(
  '603.3b',
  'simultaneous triggers go on the stack active player first, in the order each player chooses for their own',
  () => {
    const game = newGame();
    const neelix = put(game, 0, 'Neelix, Moral Support');
    const permanent = put(game, 0, 'The Duras Sisters');
    const other = put(game, 1, 'The Duras Sisters');
    game.leave(other, 'graveyard');
    game.leave(permanent, 'graveyard');
    game.life(0, 1);
    game.advance();
    assert.equal(game.pending.player, 0);
    assert.equal(game.pending.min, 2);
    const [dies, gain] = ['The Duras Sisters', 'Neelix'].map(
      n => game.pending.options.find((option: any) => option.label.startsWith(n)).id,
    );
    ok(game, 0, { type: 'choose', ids: [gain, dies] });
    assert.deepEqual(
      game.stack.map((x: any) => `${x.ctrl} ${x.name}`),
      ['0 Neelix, Moral Support trigger', '0 The Duras Sisters trigger', '1 The Duras Sisters trigger'],
    );
    assert.ok(onBf(game, neelix));
  },
);
rule(
  ['604.1', '611.2a', '514.2'],
  'an Equipment bonus applies for as long as it is attached, and an until-end-of-turn effect ends in the cleanup step',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    const permanent = put(game, 0, 'Moopsy');
    ok(game, 0, { type: 'activate', permanent: permanent.id, ability: 0 });
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.ok(game.kws(permanent).has('reach'));
    until(game, x => x.turn === 2);
    assert.ok(!game.kws(permanent).has('reach'));
    const other = put(game, 0, 'Tricorder', { attachTo: permanent.id });
    assert.equal(game.power(permanent), 2);
    until(game, x => x.turn === 3);
    assert.equal(game.power(permanent), 2);
    assert.equal(other.attached, permanent.id);
  },
);
rule('608.3b', 'an Aura spell whose target is gone goes to the graveyard and never enters', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  hand(game, 0, "Captain's Tutelage");
  const permanent = put(game, 0, 'Moopsy');
  ok(game, 0, { type: 'cast', card: "Captain's Tutelage", targets: [permanent.id] });
  game.leave(permanent, 'hand');
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(inZone(game, 0, 'graveyard', "Captain's Tutelage"));
  assert.ok(!game.battlefield.some((candidate: any) => candidate.card.name === "Captain's Tutelage"));
});
rule(
  ['118.9', '702.196'],
  'beam me up casts the card from the graveyard for its alternative cost, returns a creature, and exiles the card afterwards',
  () => {
    const game = newGame('Island');
    lands(game, 0, 'Island', 3);
    const permanent = put(game, 0, 'Moopsy');
    const card = { id: 'c996', name: 'Open Communications', owner: 0 };
    game.enable(CARDS[card.name]); // the card was not in a deck, so nothing has switched beam me up on yet
    game.players[0].graveyard.push(card);
    rejected(game, 0, { type: 'cast', card: card.id, beam: 'nothing' }, 'beam_cost', '601.2h');
    const before = game.players[0].hand.length;
    ok(game, 0, { type: 'cast', card: card.id, beam: permanent.id });
    assert.ok(!onBf(game, permanent));
    assert.equal(game.players[0].hand.length, before + 1);
    until(game, x => x.stack.length === 0 && !x.pending);
    assert.equal(game.players[0].hand.length, before + 2); // the creature came back, then the spell drew a card
    assert.ok(inZone(game, 0, 'exile', 'Open Communications') && !inZone(game, 0, 'graveyard', 'Open Communications'));
  },
);
rule('702.21a', "ward does not trigger for its controller's own spells", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  hand(game, 0, 'Perils of the Past');
  const ship = put(game, 0, 'U.S.S. Enterprise-A, Free Spirit');
  ship.counters.charge = 6;
  ok(game, 0, { type: 'cast', card: 'Perils of the Past', mode: 0, targets: [ship.id] });
  assert.equal(game.stack.length, 1);
});
rule(['724.1', '724.3', '724.5'], 'a player who controls another decides for them and sees their hand', () => {
  const game = newGame();
  game.controlPlayer(0, 1);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1 && !x.pending, "the other player's turn");
  assert.deepEqual(game.puppet, { of: 1, by: 0 });
  const mine = game.view(0);
  assert.equal(mine.waitingOn, 0);
  assert.equal(mine.decision.decidingFor, 1);
  assert.equal(mine.players[1].hand.length, game.players[1].hand.length);
  assert.equal(game.view(1).decision, null);
  assert.equal(game.view(1).waitingOn, 0);
  rejected(game, 1, { type: 'pass' }, 'not_your_decision');
  // The land is theirs: it comes from their hand and they control it.
  const [land] = game.players[1].hand;
  ok(game, 0, { type: 'play_land', card: land.id });
  assert.equal(game.battlefield.find((permanent: any) => permanent.card === land)?.ctrl, 1);
  until(game, x => x.active === 0, 'the turn after');
  assert.equal(game.puppet, null);
  assert.equal(game.view(0).players[1].hand, undefined);
});
rule('724.1', 'control during a combat phase begins and ends with that phase', () => {
  const game = newGame();
  game.controlPlayer(0, 1, 'combat');
  put(game, 1, 'Bear Cub'); // a creature, so that they are asked for attackers
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the other player's first main phase");
  assert.equal(game.puppet, null);
  until(game, x => x.active === 1 && x.pending?.kind === 'attackers', 'their attackers');
  assert.equal(game.puppet?.by, 0);
  assert.equal(game.view(0).decision.decidingFor, 1);
  until(game, x => x.step === 'main2', 'their second main phase');
  assert.equal(game.puppet, null);
});
rule('724.6', 'a player who controls another cannot make them concede', () => {
  const game = newGame();
  game.controlPlayer(0, 1);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the other player's turn");
  ok(game, 0, { type: 'concede' });
  assert.equal(game.winner, 1, 'the player who sent it is the one who conceded');
});
// CR 613: the layers. An effect is put on a permanent as the cards' own code does, and gets its timestamp there.
const effect = (change: object) => ({ p: 0, t: 0, kws: [], ...change });
const size = (game: any, permanent: any) => [game.power(permanent), game.toughness(permanent)];

rule(
  ['613.4b', '613.7'],
  'effects that set base power and toughness apply in timestamp order, whether a spell or a static ability made them',
  () => {
    const game = newGame();
    const bear = put(game, 0, 'Bear Cub');
    bear.mods.push(effect({ base: [4, 4] }));
    assert.deepEqual(size(game, bear), [4, 4]);
    put(game, 0, 'March of the World Ooze');
    assert.deepEqual(size(game, bear), [6, 6], 'the enchantment is the later of the two');
    bear.mods.push(effect({ base: [1, 1] }));
    assert.deepEqual(size(game, bear), [1, 1], 'and an effect made after it entered is later still');
  },
);
rule(
  ['613.4c', '613.4a'],
  'counters and effects that change power and toughness apply after the ones that set them',
  () => {
    const game = newGame();
    const bear = put(game, 0, 'Bear Cub');
    game.putCounters(bear, '+1/+1', 1);
    bear.mods.push(effect({ p: 2, t: 2 }));
    bear.mods.push(effect({ base: [0, 1] }));
    assert.deepEqual(size(game, bear), [3, 4]);
  },
);
rule(
  ['613.1f', '613.1'],
  'a creature that loses all abilities loses the ones it was given before, and keeps the ones it is given after',
  () => {
    const game = newGame();
    const angel = put(game, 0, 'Serra Angel');
    put(game, 0, 'Abigale, Eloquent First-Year'); // a card that names keyword counters, so that they count
    angel.mods.push(effect({ kws: ['trample', "can't block"] }));
    game.putCounters(angel, 'lifelink', 1);
    assert.deepEqual([...game.kws(angel)].sort(), ["can't block", 'flying', 'lifelink', 'trample', 'vigilance']);
    angel.mods.push(effect({ blank: true }));
    assert.deepEqual([...game.kws(angel)], ["can't block"], 'which an effect says of it, and is no ability of its own');
    angel.mods.push(effect({ kws: ['haste'] }));
    game.putCounters(angel, 'reach', 1);
    assert.deepEqual([...game.kws(angel)].sort(), ["can't block", 'haste', 'reach']);
  },
);
rule('613.7', 'an effect that takes one ability away and an effect that gives it apply in the order they began', () => {
  const game = newGame();
  const angel = put(game, 0, 'Serra Angel');
  angel.mods.push(effect({ lose: ['flying'] }));
  assert.equal(game.kws(angel).has('flying'), false);
  angel.mods.push(effect({ kws: ['flying'] }));
  assert.equal(game.kws(angel).has('flying'), true);
  angel.mods.push(effect({ lose: ['flying'] }));
  assert.equal(game.kws(angel).has('flying'), false);
});
rule(
  '613.1d',
  'an effect that sets card types replaces what earlier effects added, and a later one adds to it again',
  () => {
    const game = newGame();
    const land = put(game, 0, 'Forest');
    land.mods.push(effect({ add: ['creature', 'Elemental'], base: [3, 3] }));
    assert.ok(game.isCreature(land) && game.hasType(land, 'land') && game.hasType(land, 'Elemental'));
    land.mods.push(effect({ types: ['artifact'] }));
    assert.ok(!game.isCreature(land) && !game.hasType(land, 'land') && game.hasType(land, 'artifact'));
    assert.ok(game.hasType(land, 'Elemental'), 'the subtypes were not set');
    land.mods.push(effect({ add: ['creature'] }));
    assert.ok(game.isCreature(land) && game.hasType(land, 'artifact'));
  },
);
rule(
  '613.6',
  'a creature that loses its abilities still changes types with the ability it had, since types come first',
  () => {
    const game = newGame();
    const zhao = put(game, 0, 'Zhao, the Moon Slayer');
    zhao.counters.conqueror = 1;
    const land = put(game, 1, 'Crossroads Village');
    assert.ok(game.hasType(land, 'Mountain'));
    zhao.mods.push(effect({ blank: true }));
    assert.equal(game.defOf(zhao).h, undefined);
    // The effect began in the layer of types, so all of it goes on, the mana ability of CR 305.7 included.
    assert.ok(game.hasType(land, 'Mountain'));
    assert.deepEqual(
      game.defOf(land).mana.map((unit: any) => unit.colors),
      [['R']],
    );
  },
);
rule(['613.8', '613.8a'], 'an effect waits for a later effect of its layer that changes what it applies to', () => {
  const game = newGame();
  put(game, 0, 'March of the World Ooze');
  // A spell makes one land a creature, and a static ability makes another one.
  const [byEffect, byStatic] = [put(game, 0, 'Forest'), put(game, 0, 'Forest')];
  byEffect.mods.push(effect({ add: ['creature'], base: [1, 1] }));
  game.addRule(
    0,
    'Living Lands',
    { h: { types: (_game: any, _source: any, each: any) => each === byStatic && { add: ['creature'] } } },
    () => false,
  );
  for (const land of [byEffect, byStatic]) {
    assert.ok(game.hasType(land, 'Ooze'), 'the creature is an Ooze as well');
  }
  assert.deepEqual(size(game, byStatic), [6, 6]);
  assert.deepEqual(size(game, byEffect), [1, 1], 'whose base power and toughness the later effect sets');
});
rule(
  '613.8',
  'a static ability of a permanent that has lost its abilities gives nothing in the same layer or a later one',
  () => {
    const game = newGame();
    const giver = put(game, 0, 'Command Subadjunct');
    const other = put(game, 0, 'Data, New Life');
    assert.equal(game.kws(other).has('vigilance'), true);
    giver.mods.push(effect({ blank: true }));
    assert.equal(game.kws(other).has('vigilance'), false);
  },
);
rule('613.7', 'an Equipment takes a new timestamp as it becomes attached', () => {
  const game = newGame();
  const sword = put(game, 0, 'Aettir and Priwen');
  const bear = put(game, 0, 'Bear Cub');
  bear.mods.push(effect({ base: [1, 1] }));
  game.attach(sword, bear);
  assert.deepEqual(size(game, bear), [20, 20], 'it was attached after the other effect began');
  bear.mods.push(effect({ base: [1, 1] }));
  assert.deepEqual(size(game, bear), [1, 1]);
});
rule('613.1e', 'the latest effect to set a colour has the last word', () => {
  const game = newGame();
  const bear = put(game, 0, 'Bear Cub');
  bear.perma = [effect({ colors: ['U'] })];
  assert.deepEqual(game.colorsOf(bear), ['U']);
  bear.mods.push(effect({ colors: ['B'] }));
  assert.deepEqual(game.colorsOf(bear), ['B']);
  bear.perma.push(effect({ colors: ['R'] }));
  assert.deepEqual(game.colorsOf(bear), ['R'], 'though the effect that lasts is listed before the one for the turn');
});

// Nothing is left to resolve and nobody is being asked anything.
const settled = (game: any) => !game.stack.length && !game.trigQ.length && !game.pending;

rule('701.10', 'doubling a life total gains that much life', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Live Long and Prosper').id });
  until(game, x => x.players[0].life !== 20 || settled(x), 'the spell to resolve');
  assert.equal(game.players[0].life, 40);
});
rule(
  ['701.14', '715.2', '715.3'],
  'a Saga gets a lore counter as it enters, and its first chapter has two creatures fight',
  () => {
    const game = newGame();
    lands(game, 0, 'Forest', 3);
    const mine = put(game, 0, 'Mugato');
    const theirs = put(game, 1, 'Command Subadjunct');
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Amok Time').id });
    chooseTargets(game, [mine.id, theirs.id]);
    until(game, settled, 'the chapter to resolve');
    const saga = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Amok Time');
    assert.equal(saga.counters.lore, 1);
    assert.equal(mine.damage, 2);
    assert.ok(!onBf(game, theirs));
  },
);
rule(
  ['701.16', '715.4', '607.2a'],
  'a Saga is sacrificed after its last chapter, which returns the card its first chapter exiled',
  () => {
    const game = newGame('Plains');
    lands(game, 0, 'Plains', 3);
    const theirs = put(game, 1, 'Command Subadjunct');
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Measure of a Man').id });
    chooseTargets(game, [theirs.id]);
    until(game, settled, 'chapter I');
    assert.ok(!onBf(game, theirs));
    const clues = () => game.battlefield.filter((permanent: any) => game.defOf(permanent).name === 'Clue').length;
    until(game, x => x.turn === 3 && x.step === 'main1' && settled(x), 'chapter II');
    assert.equal(clues(), 1);
    until(game, x => x.turn === 5 && x.step === 'main1' && settled(x), 'chapter III');
    assert.ok(game.battlefield.some((permanent: any) => permanent.card === theirs.card && permanent.ctrl === 1));
    assert.ok(!game.battlefield.some((permanent: any) => game.defOf(permanent).name === 'The Measure of a Man'));
  },
);
rule('701.17', 'milling puts cards from the top of the library into the graveyard', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  const before = game.players[0].library.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Temporal Conqueror').id });
  until(game, x => x.players[0].library.length < before, 'the mill');
  assert.equal(game.players[0].library.length, before - 3);
});
rule(
  '701.44',
  "a creature that explores a land card puts it into its controller's hand, and otherwise gets a counter",
  () => {
    const game = newGame();
    put(game, 0, 'Captain Kathryn Janeway');
    const cards = game.players[0].hand.length;
    const first = game.enter(makeCard(game, 0, 'Command Subadjunct'), 0);
    game.advance();
    until(game, settled, 'the first to explore');
    assert.equal(game.players[0].hand.length, cards + 1);
    assert.equal(first.counters['+1/+1'] ?? 0, 0);
    game.players[0].library.unshift(makeCard(game, 0, 'Mugato'));
    const second = game.enter(makeCard(game, 0, 'Command Subadjunct'), 0);
    game.advance();
    until(game, settled, 'the second to explore');
    assert.equal(second.counters['+1/+1'], 1);
  },
);
rule('701.57', 'discover exiles down to a nonland card that is cheap enough, which is cast or taken', () => {
  const game = newGame();
  const { library } = game.players[0];
  const found = makeCard(game, 0, 'Command Subadjunct');
  library.unshift(makeCard(game, 0, 'Forest'), found);
  game.enter(makeCard(game, 0, 'U.S.S. Discovery, at Black Alert'), 0);
  game.advance();
  until(game, settled, 'the discovery');
  assert.equal(library.includes(found), false);
  assert.ok(
    game.players[0].hand.includes(found) || game.battlefield.some((permanent: any) => permanent.card === found),
  );
});
rule(['701.69', '614.1a'], 'a creature that would be destroyed is healed instead when a replacement says so', () => {
  const game = newGame('Plains');
  put(game, 0, 'Dr. McCoy, Surly Surgeon');
  const hurt = put(game, 0, 'Mugato');
  hurt.counters['+1/+1'] = 1;
  hurt.damage = 7;
  game.advance();
  assert.ok(onBf(game, hurt));
  assert.equal(hurt.damage, 0);
  assert.equal(hurt.counters['+1/+1'] ?? 0, 0);
});
rule('701.72', 'an assimilated card enters under your control as a Borg artifact creature with a counter', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Death Is Irrelevant');
  const dead = makeCard(game, 1, 'Mugato');
  game.players[1].graveyard.push(dead);
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [dead.id] });
  until(game, settled, 'the trigger');
  const borg = game.battlefield.find((permanent: any) => permanent.card === dead);
  assert.equal(borg.ctrl, 0);
  assert.equal(borg.counters['+1/+1'], 1);
  assert.ok(game.hasType(borg, 'Borg') && game.hasType(borg, 'artifact') && !game.hasType(borg, 'Ape'));
});
rule('702.33', 'a kicked spell does what it says it does if it was kicked', () => {
  for (const kicked of [false, true]) {
    const game = newGame('Swamp');
    lands(game, 0, 'Swamp', 2);
    const fodder = put(game, 0, 'Command Subadjunct');
    const big = put(game, 1, 'Mugato');
    ok(game, 0, {
      type: 'cast',
      card: hand(game, 0, 'Eject the Warp Core').id,
      targets: [big.id],
      ...(kicked && { kicked, sacrifice: fodder.id }),
    });
    resolveAll(game);
    assert.equal(onBf(game, fodder), !kicked);
    assert.equal(onBf(game, big), !kicked);
  }
});
rule('702.41', 'affinity makes a spell cost one less for each permanent of that kind', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  lands(game, 0, 'Swamp', 1);
  const cube = hand(game, 0, 'Borg Cube');
  rejected(game, 0, { type: 'cast', card: cube.id }, 'insufficient_mana');
  put(game, 0, 'Mugato'); // a creature that is not an artifact
  put(game, 0, 'Command Subadjunct');
  rejected(game, 0, { type: 'cast', card: cube.id }, 'insufficient_mana');
  put(game, 0, 'Command Subadjunct');
  ok(game, 0, { type: 'cast', card: cube.id });
  assert.equal(game.stack.length, 1);
});
rule('702.44', 'sunburst counts the colors of mana spent to cast the permanent', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Island', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Engineered Explosives').id, x: 2 });
  until(game, settled, 'it to enter');
  const bomb = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Engineered Explosives');
  assert.equal(bomb.counters.charge, 2);
});
rule(
  ['615.1', '615.6'],
  'damage that is prevented is not dealt, and what a prevention effect does instead happens',
  () => {
    const game = newGame('Mountain');
    put(game, 0, 'The Mindskinner');
    lands(game, 0, 'Mountain', 1);
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
    resolveAll(game);
    assert.equal(game.players[1].life, 20);
    assert.equal(game.players[1].graveyard.length, 2);
  },
);
rule('707.10', 'a copy of a spell is put onto the stack and resolves as the spell does', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  game.copyItem(game.stack.at(-1), 0, { newTargets: false });
  game.advance();
  until(game, x => settled(x) && x.stack.length === 0, 'both to resolve');
  assert.equal(game.players[1].life, 16);
});
rule('106.4', 'mana a player has not spent empties from their pool as the step ends', () => {
  const game = newGame();
  game.exec({ op: 'mana', out: [['G']] }, { ctrl: 0, targets: [], kws: new Set(), name: 'a mana ability', x: 0 });
  assert.equal(game.players[0].pool.length, 1);
  until(game, x => x.step !== 'main1', 'the next step');
  assert.equal(game.players[0].pool.length, 0);
});
rule(['704.5g', '120.3e'], 'damage from separate sources in one turn adds up to lethal', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  hand(game, 0, 'Plasma Cascade');
  hand(game, 0, 'Plasma Cascade');
  const second = put(game, 1, 'Mugato');
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: [second.id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(onBf(game, second));
  until(game, x => x.prio === 0 && !x.pending);
  ok(game, 0, { type: 'cast', card: 'Plasma Cascade', targets: [second.id] });
  until(game, x => x.stack.length === 0 && !x.pending);
  assert.ok(!onBf(game, second));
});

// ---------- accounting: every rule in the book is tested, a known gap, a definition, or out of scope ----------

const read = (file: string) => JSON.parse(readFileSync(new URL(`../../data/${file}`, import.meta.url), 'utf8'));
const index: { rules: Record<string, { title: string; subrules: string[] }>; keywords: Record<string, string> } =
  read('cr-index.json');
const known = new Set(Object.entries(index.rules).flatMap(([k, ruleId]) => [k, ...ruleId.subrules]));
const testedRules = new Set([...covered.keys()].map(n => n.slice(0, 3)));

test('every rule number cited by a test or by a rejection exists in this edition of the rules', () => {
  const cited = [
    ...covered.keys(),
    ...Object.keys(KNOWN_DEVIATIONS),
    ...Object.values(CITE).flatMap(citation => (typeof citation === 'string' ? [citation] : citation.map(x => x[1]))),
  ];
  assert.deepEqual(
    cited.filter(n => !known.has(n)),
    [],
  );
});
test('every one of the three-digit rules is accounted for', testContext => {
  const unaccounted: string[] = [];
  const stale: string[] = [];
  for (const ruleId of Object.keys(index.rules)) {
    const listed = DEFINITIONS.includes(ruleId) || ruleId in GAPS || ruleId in OUT_OF_SCOPE;
    if (!testedRules.has(ruleId) && !listed) {
      unaccounted.push(`${ruleId} ${index.rules[ruleId].title}`);
    }
    if (testedRules.has(ruleId) && (ruleId in GAPS || ruleId in OUT_OF_SCOPE)) {
      stale.push(ruleId);
    }
  }
  assert.deepEqual(unaccounted, [], 'rules with neither a test nor an entry in scope.ts');
  assert.deepEqual(stale, [], 'rules listed as untested in scope.ts that now have a test');
  const sub = (rules: string[]) => rules.reduce((n, ruleId) => n + (index.rules[ruleId]?.subrules.length ?? 0), 0);
  const all = Object.keys(index.rules);
  const tested = all.filter(ruleId => testedRules.has(ruleId));
  testContext.diagnostic(`${all.length} rules and ${sub(all)} numbered subrules in the book`);
  testContext.diagnostic(
    `${tested.length} rules have at least one test, citing ${[...covered.keys()].filter(n => n.includes('.')).length} distinct rule numbers`,
  );
  testContext.diagnostic(
    `${Object.keys(GAPS).length} rules are known gaps, ${DEFINITIONS.length} are definitions, ${Object.keys(OUT_OF_SCOPE).length} are out of scope (${sub(Object.keys(OUT_OF_SCOPE))} subrules)`,
  );
});

// Keyword actions (701) and abilities (702): which ones the set uses comes from Scryfall's keyword list for each card.
const inSet = new Map<string, { cards: number; supported: number }>();
for (const cardDef of read('trk.json')) {
  for (const k of cardDef.keywords ?? []) {
    const counts = inSet.get(k.toLowerCase()) ?? { cards: 0, supported: 0 };
    counts.cards += 1;
    if (CARDS[cardDef.name]?.supported) {
      counts.supported += 1;
    }
    inSet.set(k.toLowerCase(), counts);
  }
}
let notInSet = 0;
for (const [n, name] of Object.entries(index.keywords)) {
  const use = inSet.get(name.toLowerCase());
  if (covered.has(n) || [...covered.keys()].some(key => key.startsWith(n) && /^[a-z]?$/.test(key.slice(n.length)))) {
    continue;
  }
  if (!use) {
    notInSet += 1;
    continue;
  }
  test.todo(`CR ${n} ${name}: on ${use.cards} card(s) in the set, ${use.supported} of them supported, and not tested`);
}
test('keyword entries the set never uses are counted, not tested', testContext =>
  testContext.diagnostic(
    `${notInSet} of ${Object.keys(index.keywords).length} keyword actions and abilities appear on no card in the set`,
  ));
for (const [ruleId, why] of Object.entries(GAPS)) {
  test.todo(`CR ${ruleId} ${index.rules[ruleId].title}: ${why}`);
}
for (const [ruleId, why] of Object.entries(KNOWN_DEVIATIONS)) {
  test.todo(`CR ${ruleId} deviates: ${why}`);
}
