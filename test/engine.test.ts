import './allSets.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { def } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { botAction, fallbackAction, randomDeck } from './bot.ts';

function rngOf(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

// The battlefield index must always be what a rebuild from the battlefield itself would give.
function indexOf(game: any) {
  game.perm('');
  return JSON.stringify([
    [...game.ids.keys()],
    [...game.reg]
      .filter(([, holders]: any) => holders.size)
      .map(([k, holders]: any) => [k, [...holders].map((permanent: any) => permanent.id)])
      .sort(),
  ]);
}
function checkIndex(game: any, where: string) {
  const kept = indexOf(game);
  game.stale = true;
  assert.equal(kept, indexOf(game), `${where}: the battlefield index drifted from the battlefield`);
}

// Zones.bury() is the one way into a graveyard but a permanent's leave(), so that graveyard replacements (Rest in
// Peace, Dryad Militant) see every card on its way there. Pushing a card onto a graveyard list anywhere else skips them.
test('no file but zones.ts puts cards onto a graveyard list itself', () => {
  const root = new URL('../src/', import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter(name => String(name).endsWith('.ts'));
  const pushes = files.flatMap(name => {
    if (String(name) === 'engine/zones.ts') {
      return [];
    }
    return readFileSync(new URL(String(name), root), 'utf8')
      .split('\n')
      .flatMap((line, i) =>
        /(?<!turnLog)\.graveyard\.(push|unshift)\(|\.graveyard\.splice\([^,()]+,[^,()]+,/.test(line)
          ? [`${name}:${i + 1}`]
          : [],
      );
  });
  assert.deepEqual(pushes, []);
});

test('random bots finish 200 games without the engine getting stuck', () => {
  const codes: Record<string, number> = {};
  let turns = 0;
  for (let seed = 1; seed <= 200; seed += 1) {
    const rng = rngOf(seed);
    const game = new Game(`t${seed}`, ['A', 'B'], [randomDeck(rng), randomDeck(rng)], seed);
    for (let i = 0; game.winner === null; i += 1) {
      assert.ok(i < 20000, `game ${seed} did not finish`);
      const seat = game.pending ? game.pending.player : game.prio!;
      const view = game.view(seat);
      const action = botAction(view, rng);
      const result = game.act(seat, action);
      if (i % 25 === 0) {
        checkIndex(game, `seed ${seed}, action ${i}`);
      }
      if (!result.ok) {
        codes[result.code!] = (codes[result.code!] ?? 0) + 1;
        // Random blocks and ward costs can be illegal; anything else means legal() and act() disagree.
        // A few spells are only legal with the right mix of X, kicker and targets, which the bot picks blindly.
        // The card may be another player's, such as one cast from an opponent's exile.
        const cast: any =
          action.type === 'cast' &&
          (game as any).players
            .flatMap((player: any) => [...player.hand, ...player.graveyard, ...player.exile, ...player.library])
            .find((card: any) => card.id === action.card);
        // The check may belong to the face that was cast, such as the Adventure half of a card.
        const fussy = !!cast && !!(def(cast.name).h?.check || (action.face && def(action.face).h?.check));
        // So are abilities whose mode checks the targets against each other or against X, as the view says.
        const ability =
          action.type === 'activate' &&
          (view as any).decision.activate?.find(
            (option: any) => option.permanent === action.permanent && option.ability === action.ability,
          );
        // A triggered ability's targets are chosen from the decision, whose modes say the same.
        const modes = action.type === 'choose_targets' ? (view as any).decision.modes : ability?.modes;
        const checked = !!modes?.[action.mode ?? 0]?.check && result.code === 'illegal_target';
        assert.ok(
          ['illegal_block', 'illegal_attack', 'insufficient_mana'].includes(result.code!) || fussy || checked,
          `seed ${seed}: ${JSON.stringify(action)} -> ${result.error}`,
        );
        assert.ok(game.act(seat, fallbackAction(action)).ok);
      }
    }
    // A game rebuilt from its seed and accepted actions must land in exactly the same state.
    assert.deepEqual(Game.restore(game.snapshot()).view(null), game.view(null), `seed ${seed}: replay diverged`);
    turns += game.turn;
  }
  console.log('average turns', turns / 200, 'rejected', codes);
});

test('illegal actions are rejected, logged and counted as violations', () => {
  const game = new Game(
    'v',
    ['A', 'B'],
    [Array.from({ length: 40 }, (_, i) => (i % 2 ? 'Forest' : 'Moopsy')), Array(40).fill('Mugato')],
    7,
  );
  game.act(0, { type: 'choose', ids: ['keep'] });
  game.act(1, { type: 'choose', ids: ['keep'] });
  const hand = game.view(1).players[1].hand!;
  assert.equal(game.act(1, { type: 'cast', card: hand[0].id }).code, 'not_your_priority');
  assert.equal(game.act(0, { type: 'cast', card: 'Cold-Blooded Survival' }).code, 'card_not_in_hand');
  assert.ok(game.act(0, { type: 'play_land', card: 'Forest' }).ok);
  assert.equal(game.act(0, { type: 'play_land', card: 'Forest' }).code, 'land_limit');
  assert.equal(game.players[0].violations, 2);
  assert.equal(game.players[1].violations, 1);
  assert.equal(game.log.filter(entry => entry.kind === 'action' && !entry.ok).length, 3);
  assert.equal(game.view(0).players[1].hand, undefined, "a player's view must not contain the opponent's hand");
});

test('stops, named turn actions and the block list', () => {
  // P0 has only lands, so with the default stops the engine would run straight through P1's upkeep.
  const game = new Game(
    's',
    ['A', 'B'],
    [Array(40).fill('Forest'), Array.from({ length: 40 }, (_, i) => (i % 2 ? 'Island' : 'Melkotian Adjudicator'))],
    3,
  );
  while (game.pending) {
    game.act(game.pending.player, { type: 'choose', ids: ['keep'] });
  } // mulligan decisions
  assert.equal(game.act(0, { type: 'set_stops', steps: ['nonsense'] }).code, 'bad_action');
  assert.ok(game.act(1, { type: 'set_stops', steps: ['upkeep'] }).ok);
  assert.ok(game.view(1).players[1].stops?.includes('upkeep'));
  assert.equal(game.step, 'main1');
  assert.match(game.view(0).decision.prompt, /moves to combat/);
  assert.equal(game.act(1, { type: 'end_turn' }).ok, false); // not P1's turn
  assert.ok(game.act(0, { type: 'end_turn' }).ok);
  assert.equal(game.active, 1); // P0's turn ended without an attack prompt
  const value = game.view(0);
  assert.ok(
    value.players[1].availableMana.total >= 0 &&
      value.players[0].remainingLibrary!.some(entry => entry.name === 'Forest'),
  );
  assert.equal(game.view(1).players[0].remainingLibrary, undefined);
});

test('a game switches a mechanic on only when one of its cards is in the game', () => {
  const plain = new Game('plain', ['A', 'B'], [Array(40).fill('Forest'), Array(40).fill('Forest')], 1) as any;
  assert.deepEqual(plain.mechanics, []);
  assert.deepEqual(Object.keys(plain.legal(0)), ['lands', 'cast', 'activate']);
  plain.newCard('Open Communications', 0); // a card with beam me up arrives from outside the decks
  assert.deepEqual(
    plain.mechanics.map((mechanic: any) => mechanic.name),
    ['beam me up'],
  );
  assert.ok('beam' in plain.legal(0));
  const decked = new Game('decked', ['A', 'B'], [Array(40).fill('Cold-Blooded Crew'), Array(40).fill('Forest')], 1);
  assert.deepEqual(
    (decked as any).mechanics.map((mechanic: any) => mechanic.name),
    ['cycling'],
  );
});
