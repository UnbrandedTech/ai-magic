// One check for each general capability the engine offers to hand-written cards: events, per-turn records,
// replacement hooks, rules for players, targeting, static abilities, casting costs, division and mana. The cards
// here are throwaway definitions made for the test, so that each check exercises the hook and not a real card.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CARDS,
  type CardDef,
  craft,
  def,
  discardCost,
  lifeCost,
  parseCost,
  parseFilter,
  quotedDef,
  script,
  TOKENS,
} from '../src/cards.ts';
import { CANT_SACRIFICE, COMBAT_STEPS, describeTarget, NO_COUNTERS, TOUGHNESS_DAMAGE } from '../src/engine/types.ts';
import { Game } from '../src/engine.ts';
import { airbent } from '../src/mechanics/airbend.ts';
import { crewedBy, withCrew } from '../src/mechanics/crew.ts';
import { FACE_DOWN, isFaceDown, manifestDread, turnUp } from '../src/mechanics/disguise.ts';
import { exhaust } from '../src/mechanics/exhaust.ts';
import { withForetell } from '../src/mechanics/foretell.ts';
import { meld } from '../src/mechanics/meld.ts';
import { suspendCard, timeCounters } from '../src/mechanics/suspend.ts';
import {
  ability,
  anyNumber,
  battlefield,
  bothCosts,
  colorsSpent,
  combos,
  descendCount,
  descended,
  divided,
  eitherCost,
  embalm,
  endOfTurn,
  evoke,
  exertCost,
  expend,
  extort,
  fn,
  freeFromHand,
  fromGraveyard,
  impending,
  lifeX,
  lostControl,
  makeMode,
  manaCost,
  namedToken,
  notChosen,
  sacOne,
  search,
  searchRevealed,
  spentOf,
  tapN,
  thisTurn,
  topOfLibrary,
  untilStep,
} from '../src/sets/shared/index.ts';
import { botAction, fallbackAction } from './bot.ts';
import { combat, hand, inZone, lands, newGame, ok, onBf, put, rejected, step, until } from './rules/harness.ts';

let made = 0;
// A throwaway card. Every one gets a name of its own, so two tests never share a definition.
const card = (overrides: Partial<CardDef>) => {
  made += 1;
  return namedToken(`Capability ${made}`, overrides);
};
const creature = (overrides: Partial<CardDef> = {}) =>
  card({ types: ['creature'], power: 2, toughness: 2, colors: ['G'], ...overrides });
const BEAR = creature();
const tokenDef = (name: string) => TOKENS[name];
const lifeMode = (n: number) => makeMode(`Gain ${n}.`, [], { op: 'life', n });
// A spell that costs nothing unless a cost is given.
const instant = (overrides: Partial<CardDef> = {}) => card({ types: ['instant'], modes: [lifeMode(1)], ...overrides });
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const hear = (game: any, on: string) => {
  const heard: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (name: string, event: any, extra: any) => {
    if (name === on) {
      heard.push(event);
    }
    emit(name, event, extra);
  };
  return heard;
};
const ctxOf = (ctrl: number) => ({ ctrl, targets: [], name: 'test', kws: new Set<string>() });
// Makes a card in one of a player's zones, on top of it for the library.
const makeCardIn = (game: any, playerIndex: number, zone: string, name: string) => {
  const created = game.newCard(name, playerIndex);
  game.players[playerIndex][zone].unshift(created);
  return created;
};

// ------------------------------------------------------------------ events

test('a sacrifice raises an event naming who sacrificed, even from a cost closure that calls leave itself', () => {
  const game = newGame();
  const heard = hear(game, 'sacrificed');
  const first = put(game, 0, BEAR);
  game.sacrifice(first);
  assert.equal(heard.length, 1);
  assert.equal(heard[0].perm, first);
  assert.equal(heard[0].player, 0);
  assert.equal(game.players[0].stats['sacrificed:creature'], 1);
  const altar = put(
    game,
    0,
    card({
      types: ['artifact'],
      activated: [
        {
          cost: { extra: sacOne('a creature', (inner, other) => inner.isCreature(other)) },
          text: 'altar',
          modes: [lifeMode(1)],
        },
      ],
    }),
  );
  put(game, 0, BEAR);
  ok(game, 0, { type: 'activate', permanent: altar.id, ability: 0 });
  assert.equal(heard.length, 2, 'the cost of an ability is a sacrifice too');
  const third = put(game, 0, BEAR);
  game.damagePerm(third, 5, new Set(), 1);
  until(game, x => !onBf(x, third), 'the damaged creature to die');
  assert.equal(heard.length, 2, 'a creature that dies of damage was not sacrificed');
  assert.equal(game.players[0].stats.sacrificed, 2);
});

test('losing life raises an event with the amount, and so does gaining it', () => {
  const game = newGame();
  const lost = hear(game, 'loseLife');
  const gained = hear(game, 'gainLife');
  game.life(0, -3);
  game.life(1, 2);
  assert.deepEqual(lost, [{ player: 0, n: 3 }]);
  assert.deepEqual(gained, [{ player: 1, n: 2 }]);
});

test('a permanent becoming untapped raises an event, in the untap step as well', () => {
  const game = newGame();
  const heard = hear(game, 'untapped');
  const mine = put(game, 0, BEAR, { tapped: true });
  const theirs = put(game, 1, BEAR, { tapped: true });
  game.untap(mine);
  game.untap(mine);
  assert.deepEqual(heard, [{ perm: mine }]);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(heard.at(-1)?.perm, theirs);
});

test('damage events name the source, its controller and the amount, for creatures and players alike', () => {
  const game = newGame();
  const heard = hear(game, 'damage');
  const attacker = put(game, 0, BEAR);
  const blocker = put(game, 1, creature({ power: 1, toughness: 4 }));
  combat(game, [attacker], [[blocker, attacker]]);
  const toBlocker = heard.find(event => event.perm === blocker);
  assert.equal(toBlocker.src, attacker);
  assert.equal(toBlocker.ctrl, 0);
  assert.equal(toBlocker.n, 2);
  assert.equal(toBlocker.combat, true);
  assert.deepEqual(blocker.hurtBy, [attacker.id], 'a creature remembers what dealt damage to it this turn');
  const noncombat = hear(game, 'noncombatDamage');
  const bolt = hand(
    game,
    0,
    instant({ colors: ['R'], modes: [makeMode('Two damage.', [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 })] }),
  );
  ok(game, 0, { type: 'cast', card: bolt.id, targets: ['P1'] });
  settle(game);
  assert.equal(noncombat.length, 1);
  assert.equal(noncombat[0].n, 2);
  assert.equal(noncombat[0].ctrl, 0);
  assert.equal(noncombat[0].by.name, bolt.name, 'a spell is named by its card definition');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(blocker.hurtBy, undefined);
});

test('an ability can trigger at the beginning of the second main phase', () => {
  const game = newGame();
  put(game, 0, card({ types: ['enchantment'], triggers: [{ on: 'main2', modes: [lifeMode(1)] }] }));
  until(game, x => x.step === 'main2', 'the second main phase');
  settle(game);
  assert.equal(game.players[0].life, 21);
});

test('spending mana is counted for the turn, which is what expend reads, and a spell knows what paid for it', () => {
  const game = newGame();
  const [forest] = lands(game, 0, 'Forest', 3);
  const watcher = creature();
  expend(tokenDef(watcher), 2, lifeMode(5));
  put(game, 0, watcher);
  const spell = hand(game, 0, instant({ cost: parseCost('{1}'), manaCost: '{1}', mv: 1 }));
  const second = hand(game, 0, instant({ cost: parseCost('{2}'), manaCost: '{2}', mv: 2 }));
  ok(game, 0, { type: 'cast', card: spell.id });
  assert.deepEqual(game.stack[0].manaFrom, [forest.id]);
  settle(game);
  assert.equal(game.players[0].life, 21, 'one mana spent is not yet two');
  ok(game, 0, { type: 'cast', card: second.id });
  settle(game);
  assert.equal(game.players[0].stats.manaSpent, 3);
  assert.equal(game.players[0].life, 27, 'expend 2 triggered once, as the total passed two');
});

test('the turn records spells cast by type, creatures that died by controller, and graveyard traffic', () => {
  const game = newGame();
  const spell = hand(game, 0, instant({ subtypes: ['Otter'] }));
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.equal(game.players[0].stats['cast:instant'], 1);
  assert.equal(game.players[0].stats['cast:Otter'], 1);
  assert.equal(game.gyNew[0].has(spell.id), true, 'the card was put into the graveyard this turn');
  const doomed = put(game, 1, BEAR);
  game.destroy(doomed);
  assert.equal(game.players[1].stats.diedOwn, 1);
  assert.equal(game.players[0].stats.diedOwn, undefined);
  game.move(spell, 'exile');
  step(game);
  assert.equal(game.players[0].stats.leftGraveyard, 1);
  assert.equal(game.gyNew[0].has(spell.id), false);
});

// ------------------------------------------------------------------ targets

test('a trigger sees its event when its targets are listed, and a mode can rule on two targets together', () => {
  const game = newGame();
  // Targets a creature with less power than the one that died.
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      triggers: [
        {
          on: 'creatureDies',
          modes: [
            makeMode(
              'Counter on a smaller one.',
              [
                {
                  zone: 'bf',
                  pick: (inner, _ctrl, _source, event) =>
                    inner.battlefield
                      .filter((other: any) => inner.isCreature(other) && inner.power(other) < inner.power(event.perm))
                      .map((other: any) => other.id),
                },
              ],
              { op: 'counters', n: 1, t: 0 },
            ),
          ],
        },
      ],
    }),
  );
  const small = put(game, 0, creature({ power: 1 }));
  put(game, 0, creature({ power: 5 }));
  game.destroy(put(game, 1, creature({ power: 3 })));
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for its target');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [small.id]);
  ok(game, 0, { type: 'choose_targets', targets: [small.id] });
  settle(game);
  const pair = hand(
    game,
    0,
    instant({
      modes: [
        {
          text: 'Two creatures of one player.',
          targets: [
            { zone: 'bf', filter: { types: ['creature'] } },
            { zone: 'bf', filter: { types: ['creature'] } },
          ],
          effects: [],
          check: (inner, _ctrl, [first, second]) =>
            inner.perm(first).ctrl === inner.perm(second).ctrl ? null : 'Both must have one controller.',
        },
      ],
    }),
  );
  const theirs = put(game, 1, BEAR);
  rejected(game, 0, { type: 'cast', card: pair.id, targets: [small.id, theirs.id] }, 'illegal_target');
});

test('a divided effect takes its shares with the targets, and one target cannot fill two slots', () => {
  const game = newGame();
  const bear = put(game, 1, creature({ toughness: 5 }));
  const spray = instant({
    modes: [divided('Three damage, divided.', 3, anyNumber({ zone: 'any' }, 3), { op: 'damage' })],
  });
  const first = hand(game, 0, spray);
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  assert.equal(option.modes[0].total, 3);
  assert.equal(option.modes[0].targets[0].distinct, 1);
  rejected(game, 0, { type: 'cast', card: first.id, targets: ['P1', bear.id], divide: [3, 1] }, 'bad_action');
  rejected(game, 0, { type: 'cast', card: first.id, targets: ['P1', 'P1'], divide: [2, 1] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: first.id, targets: ['P1', bear.id], divide: [2, 1, 0] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(bear.damage, 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, spray).id, targets: [bear.id] });
  settle(game);
  assert.equal(bear.damage, 4, 'a single target takes all of it without a division');
});

test('hexproof from a quality, protection and a ward given by a static ability', () => {
  const game = newGame();
  const red = instant({ colors: ['R'], modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 3, t: 0 })] });
  const green = instant({ colors: ['G'], modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 3, t: 0 })] });
  const shy = put(game, 1, creature({ keywords: ['hexproof from red'] }));
  const warded = put(game, 1, creature({ keywords: ['protection from red'], toughness: 9 }));
  const aim = (name: string) => game.candidates({ zone: 'any' }, 0, undefined, { by: tokenDef(name) });
  assert.equal(aim(red).includes(shy.id), false);
  assert.equal(aim(green).includes(shy.id), true);
  assert.equal(aim(red).includes(warded.id), false);
  game.damagePerm(warded, 3, new Set(), 0, tokenDef(red));
  assert.equal(warded.damage, 0, 'damage from a red source is prevented');
  game.damagePerm(warded, 3, new Set(), 0, tokenDef(green));
  assert.equal(warded.damage, 3);
  const redBlocker = put(game, 0, creature({ colors: ['R'] }));
  assert.match(game.blockProblem(redBlocker, warded), /protection/);
  // Another permanent gives its controller's creatures ward {2}.
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: { boost: (inner, source, other) => other.ctrl === source.ctrl && inner.isCreature(other) && { ward: 2 } },
    }),
  );
  assert.deepEqual(game.ward(shy), [{ n: 2 }]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, green).id, targets: [shy.id] });
  assert.match(game.stack.at(-1).name, /ward trigger/);
});

test('shroud, a source that has left and a hand-written pick all follow the targeting rules', () => {
  const game = newGame();
  const black = instant({ colors: ['B'] });
  const mine = put(game, 0, creature({ keywords: ['shroud'] }));
  put(game, 1, creature({ keywords: ['hexproof'] }));
  const warded = put(game, 1, creature({ keywords: ['protection from black'] }));
  const plain = put(game, 1, creature());
  // CR 702.18a: shroud stops its own controller too.
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(mine.id), false);
  // A pick that offers every creature still loses the ones that cannot be targeted.
  const every = (inner: any) => inner.battlefield.map((permanent: any) => permanent.id);
  assert.deepEqual(game.candidates({ zone: 'bf', pick: every }, 0, undefined, { by: tokenDef(black) }), [plain.id]);
  // CR 113.7a: a black source that has died chooses as it last was, so protection from black still counts.
  const source = put(game, 0, creature({ colors: ['B'] }));
  game.destroy(source);
  assert.deepEqual(game.candidates({ zone: 'bf', filter: { ctrl: 'opp' } }, 0, source.id), [plain.id]);
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(warded.id), true);
});

// ------------------------------------------------------------------ replacement and prevention

test('a damage hook replaces the amount, a keyword prevents it, and a flag says it cannot be prevented', () => {
  const game = newGame();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { damage: (_game, source, hit) => (hit.ctrl === source.ctrl ? hit.n * 2 : hit.n) },
    }),
  );
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 16, 'the damage was doubled');
  game.damagePlayer(0, 2, new Set(), 1);
  assert.equal(game.players[0].life, 18);
  const safe = put(game, 1, creature({ keywords: ['prevent all damage'] }));
  game.damagePerm(safe, 3, new Set(), 0);
  assert.equal(safe.damage, 0);
  put(game, 1, card({ types: ['enchantment'], flags: ['noPrevent'] }));
  game.damagePerm(safe, 1, new Set(), 0);
  assert.equal(safe.damage, 2, 'doubled and no longer prevented');
});

test('life gain can be replaced by a hook or forbidden by a flag', () => {
  const game = newGame();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { lifeGain: (_game, source, player, n) => (player === source.ctrl ? n + 1 : n) },
    }),
  );
  game.life(0, 2);
  assert.equal(game.players[0].life, 23);
  put(game, 1, card({ types: ['enchantment'], flags: ['noLifeGain'] }));
  game.life(0, 2);
  assert.equal(game.players[0].life, 23, "players can't gain life");
});

test('a card that would go to a graveyard goes where a replacement says: the library, or exile', () => {
  const game = newGame();
  const died = hear(game, 'dies');
  const colossus = put(game, 0, creature({ gyInstead: 'shuffle' }));
  game.destroy(colossus);
  assert.equal(inZone(game, 0, 'graveyard', colossus.card.name), false);
  assert.equal(inZone(game, 0, 'library', colossus.card.name), true);
  assert.equal(died.length, 0, 'it did not die');
  // A permanent that exiles instants and creatures an opponent controls instead.
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { graveyard: (_game, source, other) => (other.owner !== source.ctrl ? 'exile' : undefined) },
    }),
  );
  const theirs = put(game, 1, BEAR);
  game.destroy(theirs);
  assert.equal(inZone(game, 1, 'exile', BEAR), true);
  assert.equal(died.length, 0);
  const mill = game.players[1].library[0];
  game.exec({ op: 'mill', n: 1 }, ctxOf(1));
  assert.equal(game.players[1].exile.includes(mill), true, 'a milled card is replaced as well');
});

test('hooks see tokens being created, counters put as a cost, and who caused a discard', () => {
  const game = newGame();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokens: (_game, source, player, specs) =>
          player === source.ctrl ? specs.map(spec => ({ ...spec, n: spec.n * 2 })) : undefined,
        counters: (_game, source, other, _kind, n, cost) => (other.ctrl === source.ctrl && !cost ? n * 2 : n),
      },
    }),
  );
  game.exec({ op: 'token', token: BEAR, n: 1 }, ctxOf(0));
  const tokens = game.battlefield.filter((other: any) => other.token);
  assert.equal(tokens.length, 2);
  game.putCounters(tokens[0], '+1/+1', 1);
  game.putCounters(tokens[0], 'loyalty', 1, true);
  assert.deepEqual(tokens[0].counters, { '+1/+1': 2, loyalty: 1 });
  // Discarded by an opponent's effect, this card is put onto the battlefield instead.
  const liege = creature({
    h: {
      discarded: (inner, held, cause) => {
        if (cause === undefined || cause === held.owner) {
          return false;
        }
        inner.enter(held, held.owner);
        return true;
      },
    },
  });
  const first = hand(game, 0, liege);
  const second = hand(game, 0, liege);
  game.discardCards(0, [first], 1);
  game.discardCards(0, [second], 0);
  assert.equal(
    game.battlefield.some((other: any) => other.card === first),
    true,
  );
  assert.equal(game.players[0].graveyard.includes(second), true);
});

// ------------------------------------------------------------------ rules for players and the turn

test("flags give a player hexproof, no maximum hand size and a game they can't lose; ten poison loses", () => {
  const game = newGame();
  const shield = put(game, 0, card({ types: ['enchantment'], flags: ['playerHexproof', 'cantLose', 'noMaxHand'] }));
  assert.deepEqual(game.candidates({ zone: 'player' }, 1), ['P1']);
  for (let i = 0; i < 10; i += 1) {
    hand(game, 0, BEAR);
  }
  const held = game.players[0].hand.length;
  game.players[0].life = 0;
  game.poison(0, 10);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.winner, null);
  assert.equal(game.players[0].hand.length, held, 'nothing was discarded at cleanup');
  assert.equal(game.view(1).players[0].poison, 10);
  game.players[0].life = 5;
  game.leave(shield, 'exile');
  step(game);
  assert.equal(game.winner, 1, 'ten poison counters lose the game once nothing stops it');
});

test('ending the turn exiles the stack and goes straight to cleanup', () => {
  const game = newGame();
  const waiting = hand(game, 0, instant());
  const stop = hand(game, 0, instant({ modes: [makeMode('End the turn.', [], { op: 'endTurn' })] }));
  ok(game, 0, { type: 'cast', card: waiting.id });
  ok(game, 0, { type: 'cast', card: stop.id });
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.players[0].life, 20, 'the spell under it never resolved');
  assert.equal(game.players[0].exile.includes(waiting), true);
  assert.equal(game.players[0].exile.includes(stop), true);
  assert.equal(
    game.log.some((entry: any) => entry.turn === 1 && entry.step === 'declareAttackers'),
    false,
  );
});

test('an additional combat phase follows the first', () => {
  const game = newGame();
  const bear = put(game, 0, creature({ keywords: ['vigilance'] }));
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  game.exec({ op: 'extraCombat', n: 1 }, ctxOf(0));
  until(game, x => x.pending?.kind === 'attackers', 'a second declaration');
  assert.equal(game.turn, 1);
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 16, 'it attacked twice');
});

// ------------------------------------------------------------------ combat

test('a block hook, a creature that must attack and one that must be blocked', () => {
  const game = newGame();
  const noble = put(
    game,
    0,
    creature({
      keywords: ['must attack', 'must be blocked'],
      h: {
        block: (inner, source, attacker, blocker) =>
          source === attacker && inner.hasType(blocker, 'Human') ? "It can't be blocked by Humans." : null,
      },
    }),
  );
  const human = put(game, 1, creature({ subtypes: ['Human'] }));
  const other = put(game, 1, BEAR);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.deepEqual(game.pending.data.mustAttack, [noble.id]);
  rejected(game, 0, { type: 'declare_attackers', attackers: [] }, 'illegal_attack');
  ok(game, 0, { type: 'declare_attackers', attackers: [noble.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  assert.deepEqual(game.pending.data.blockOptions[noble.id], [other.id]);
  assert.deepEqual(game.pending.data.mustBlock, [noble.id]);
  rejected(game, 1, { type: 'declare_blockers', blocks: [] }, 'illegal_block');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: human.id, attacker: noble.id }] }, 'illegal_block');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: other.id, attacker: noble.id }] });
});

test('a menace attacker that must be blocked needs no block from a lone creature', () => {
  const game = newGame();
  const brute = put(game, 0, creature({ keywords: ['must attack', 'must be blocked', 'menace'] }));
  put(game, 1, BEAR);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [brute.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  assert.equal(game.pending.data.mustBlock, undefined);
  ok(game, 1, { type: 'declare_blockers', blocks: [] });
});

// ------------------------------------------------------------------ static abilities

test('a static ability gives other permanents an ability, takes a keyword away and changes what they are', () => {
  const game = newGame();
  const granted = { cost: {}, text: 'granted', modes: [lifeMode(3)] };
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        boost: (_game, source, other) =>
          other !== source && other.ctrl === source.ctrl && { abilities: [granted], lose: ['flying'], colors: ['B'] },
        types: (inner, source, other) =>
          other !== source && inner.isCreature(other) && { add: ['artifact'], subs: ['Food'], base: [1, 1] },
      },
    }),
  );
  const bird = put(game, 0, creature({ keywords: ['flying', 'reach'], subtypes: ['Bird'] }));
  assert.equal(game.abilities(bird).includes(granted), true);
  assert.deepEqual([...game.kws(bird)], ['reach']);
  assert.equal(game.hasType(bird, 'artifact'), true);
  assert.deepEqual(game.subtypes(bird), ['Food']);
  assert.equal(game.power(bird), 1);
  assert.deepEqual(game.colorsOf(bird), ['B']);
  ok(game, 0, { type: 'activate', permanent: bird.id, ability: game.abilities(bird).indexOf(granted) });
  settle(game);
  assert.equal(game.players[0].life, 23);
  // An effect on the permanent itself replaces its card types and its name.
  bird.perma = [{ p: 0, t: 0, kws: [], types: ['artifact'], name: 'Sweet Thing' }];
  assert.equal(game.isCreature(bird), false);
  assert.equal(game.label(bird), `Sweet Thing (${bird.id})`);
  assert.equal(game.view(0).battlefield.find((entry: any) => entry.id === bird.id).name, 'Sweet Thing');
});

test('changeling is every creature type, on the battlefield and anywhere else', () => {
  const changeling = Object.values(CARDS).find(cardDef => cardDef.keywords.includes('changeling'))!;
  assert.ok(changeling, 'the Standard pool has a card with changeling');
  assert.equal(changeling.subtypes.includes('Otter') && changeling.subtypes.includes('Human'), true);
  assert.equal(changeling.subtypes.includes('Equipment'), false);
  const game = newGame();
  const held = hand(game, 0, changeling.name);
  assert.equal(game.cardMatches({ types: ['Dragon'] }, held), true);
});

// ------------------------------------------------------------------ casting

test('an additional cost that is not mana is asked for as the spell is cast, on a permission too', () => {
  const game = newGame();
  game.players[0].hand = [];
  const brew = instant({ addCost: discardCost(1) });
  const first = hand(game, 0, brew);
  rejected(game, 0, { type: 'cast', card: first.id }, 'cannot_pay');
  const fodder = hand(game, 0, BEAR);
  const other = hand(game, 0, BEAR);
  ok(game, 0, { type: 'cast', card: first.id });
  assert.equal(game.pending.kind, 'choose');
  assert.equal(game.stack.length, 0, 'the spell is cast once its cost is paid');
  ok(game, 0, { type: 'choose', ids: [fodder.id] });
  assert.equal(game.stack.length, 1);
  assert.equal(game.players[0].graveyard.includes(fodder), true);
  assert.equal(game.players[0].hand.includes(other), true);
  settle(game);
  // A permission to cast a card from the graveyard that costs 2 life as well.
  const again = game.players[0].graveyard.find((held: any) => held.name === brew);
  const plain = instant();
  const buried = game.newCard(plain, 0);
  game.players[0].graveyard.push(buried);
  game.grant(buried, { by: 0, zone: 'graveyard', add: lifeCost(2) });
  ok(game, 0, { type: 'cast', card: buried.id });
  settle(game);
  assert.equal(game.players[0].life, 20 + 1 - 2 + 1);
  assert.ok(again);
});

test('any number of permanents can be sacrificed as a cost, each making the spell cost less', () => {
  const game = newGame();
  const heard = hear(game, 'sacrificed');
  const viper = hand(
    game,
    0,
    instant({
      cost: parseCost('{2}'),
      manaCost: '{2}',
      addSacAny: { types: ['creature'] },
      h: { less: (_game, _player, _targets, _kicked, sacrificed) => sacrificed ?? 0 },
    }),
  );
  const [first, second] = [put(game, 0, BEAR), put(game, 0, BEAR)];
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === viper.id);
  assert.equal(option, undefined, 'with no lands the full cost cannot be paid, so it is not offered as castable');
  rejected(game, 0, { type: 'cast', card: viper.id, sacrifice: [first.id] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: viper.id, sacrifice: [first.id, second.id] });
  assert.equal(heard.length, 2);
  assert.equal(game.stack[0].paid.sacrificed, 2);
});

test('an alternative cost, a coloured cost reduction and {X}{X}', () => {
  const game = newGame();
  const edict = hand(
    game,
    0,
    instant({ cost: parseCost('{5}'), manaCost: '{5}', alt: { cost: parseCost('{0}'), text: '{0}' } }),
  );
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === edict.id);
  assert.equal(option.altOnly, true);
  rejected(game, 0, { type: 'cast', card: edict.id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: edict.id, alt: true });
  settle(game);
  // Green spells cost {G} less.
  put(game, 0, card({ types: ['enchantment'], h: { discount: () => ['G'] } }));
  lands(game, 0, 'Forest', 1);
  const big = hand(game, 0, instant({ cost: parseCost('{G}{G}'), manaCost: '{G}{G}' }));
  ok(game, 0, { type: 'cast', card: big.id });
  settle(game);
  assert.equal(parseCost('{X}{X}{G}').xn, 2);
  lands(game, 0, 'Forest', 4);
  const common = hand(game, 0, instant({ cost: parseCost('{X}{X}'), manaCost: '{X}{X}' }));
  rejected(game, 0, { type: 'cast', card: common.id, x: 3 }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: common.id, x: 2 });
  // The reduction of {G} comes off the generic mana here, the spell having no green symbol: four mana becomes three.
  assert.equal(game.battlefield.filter((other: any) => other.tapped).length, 4);
});

test('static abilities let spells be cast as though they had flash, for free, from the library, or uncounterably', () => {
  const game = newGame();
  const slow = creature();
  const waiting = hand(game, 0, instant());
  ok(game, 0, { type: 'cast', card: waiting.id });
  const first = hand(game, 0, slow);
  rejected(game, 0, { type: 'cast', card: first.id }, 'timing');
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { flash: (_game, source, player) => player === source.ctrl, noCounter: () => true },
    }),
  );
  ok(game, 0, { type: 'cast', card: first.id });
  game.exec({ op: 'counter', id: game.stack.at(-1).id }, ctxOf(1));
  assert.equal(game.stack.length, 2, 'the spell could not be countered');
  settle(game);
  // Spells from hand without paying, and creature spells from the top of the library.
  const omni = card({ types: ['enchantment'] });
  freeFromHand(tokenDef(omni), () => true);
  put(game, 0, omni);
  const costly = hand(game, 0, instant({ cost: parseCost('{9}'), manaCost: '{9}' }));
  // The card is listed for its ordinary cast as well when that can be paid, and the free cast is chosen by number.
  const listings = game.view(0).decision.cast.filter((entry: any) => entry.card === costly.id);
  assert.deepEqual(
    listings.map((entry: any) => entry.permit),
    [0],
  );
  rejected(game, 0, { type: 'cast', card: costly.id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: costly.id, permit: 0 });
  settle(game);
  const vizier = card({ types: ['enchantment'] });
  topOfLibrary(tokenDef(vizier), top => top.types.includes('creature'), { free: true });
  put(game, 0, vizier);
  const top = game.newCard(slow, 0);
  game.players[0].library.unshift(top);
  assert.equal(game.view(0).players[0].libraryTop, slow);
  assert.equal(game.view(1).players[0].libraryTop, undefined, 'the opponent is not shown it');
  const listed = game.view(0).decision.cast.find((entry: any) => entry.card === top.id);
  assert.equal(listed.from, 'library');
  ok(game, 0, { type: 'cast', card: top.id });
  settle(game);
  assert.equal(
    game.battlefield.some((other: any) => other.card === top),
    true,
  );
});

// ------------------------------------------------------------------ mana

test('mana can be kept between steps, restricted by a subtype, and given to a permanent by another', () => {
  const game = newGame();
  game.exec({ op: 'mana', out: [['R']], keep: true }, ctxOf(0));
  game.exec({ op: 'mana', out: [['R']] }, ctxOf(0));
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.deepEqual(game.players[0].pool, [['R', 'keep']]);
  assert.equal(game.view(0).players[0].availableMana.sourcesByColor.keep, undefined);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.deepEqual(game.players[0].pool, []);
  // Creatures of this player tap for two mana that only Otter spells can use.
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        mana: (inner, source, other) =>
          other.ctrl === source.ctrl &&
          inner.isCreature(other) && [
            { colors: ['G'], only: 'Otter' },
            { colors: ['G'], only: (tags: string[]) => tags.includes('Otter') },
          ],
      },
    }),
  );
  put(game, 0, BEAR);
  const plain = hand(game, 0, instant({ cost: parseCost('{2}'), manaCost: '{2}', mv: 2 }));
  const otter = hand(game, 0, instant({ cost: parseCost('{2}'), manaCost: '{2}', mv: 2, subtypes: ['Otter'] }));
  rejected(game, 0, { type: 'cast', card: plain.id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: otter.id });
});

test('a mana ability with another cost resolves without the stack, and creatures can pay for a convoke ability', () => {
  const game = newGame();
  const engine = card({ types: ['artifact'] });
  ability(
    tokenDef(engine),
    'mana',
    { extra: lifeCost(1) },
    makeMode('Add two.', [], { op: 'mana', out: [['G'], ['G']] }),
    {
      mana: true,
      once: true,
    },
  );
  ability(tokenDef(engine), 'epic', { mana: '{2}', convoke: true }, lifeMode(4));
  const source = put(game, 0, engine);
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 0 });
  assert.equal(game.stack.length, 0);
  assert.equal(game.players[0].pool.length, 2);
  assert.equal(game.players[0].life, 19);
  rejected(game, 0, { type: 'activate', permanent: source.id, ability: 0 }, 'once_per_turn');
  until(game, x => x.step === 'main2', 'the second main phase');
  const helpers = [put(game, 0, BEAR, { sick: true }), put(game, 0, BEAR)];
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 1 });
  assert.deepEqual(
    helpers.map(helper => helper.tapped),
    [true, true],
  );
  settle(game);
  assert.equal(game.players[0].life, 23);
});

// ------------------------------------------------------------------ triggers that outlast their source

test('a card triggers from the graveyard, and a delayed trigger lasts past the turn and takes a target each time', () => {
  const game = newGame();
  const colossus = creature();
  fromGraveyard(
    tokenDef(colossus),
    'landfall',
    makeMode(
      'Return it.',
      [],
      fn((inner, ctx) => inner.move(ctx.ev.card, 'hand')),
    ),
    (_game, self, event) => event.perm.ctrl === self.ctrl,
  );
  const buried = game.newCard(colossus, 0);
  game.players[0].graveyard.push(buried);
  game.enter(game.newCard('Forest', 0), 0);
  settle(game);
  assert.equal(game.players[0].hand.includes(buried), true);
  // Until the end of my next turn, whenever I cast a spell, two damage to a target.
  game.whenever(0, 'Season', 'cast', [makeMode('Two damage.', [{ zone: 'opp' }], { op: 'damage', n: 2, t: 0 })], {
    until: 3,
  });
  const cast = () => {
    ok(game, 0, { type: 'cast', card: hand(game, 0, instant()).id });
    until(game, x => x.pending?.kind === 'targets', 'the delayed trigger to ask for a target');
    ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
    settle(game);
  };
  cast();
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  cast();
  assert.equal(game.players[1].life, 16);
  until(game, x => x.turn === 5 && x.step === 'main1', 'the turn after');
  assert.equal(game.turnTrigs.length, 0);
});

test('a player may begin the game with a card from the opening hand on the battlefield', () => {
  const axe = card({ types: ['artifact'], flags: ['opening'] });
  const game: any = new Game('opening', ['A', 'B'], [Array(40).fill(axe), Array(40).fill('Forest')], 1, 0);
  game.fullControl = true;
  while (game.pending?.options?.some((option: any) => option.id === 'keep')) {
    game.act(game.pending.player, { type: 'choose', ids: ['keep'] });
  }
  assert.match(game.pending.prompt, /Begin the game with/);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(game.turn, 0, 'the game has not started its first turn');
  assert.equal(game.battlefield.length, 1);
  while (game.pending) {
    game.act(0, { type: 'choose', ids: ['no'] });
  }
  assert.equal(game.turn, 1);
  assert.equal(game.players[0].hand.length, 6);
  const replay: any = Game.restore(game.snapshot());
  assert.deepEqual(
    replay.log.map((entry: any) => entry.text),
    game.log.map((entry: any) => entry.text),
  );
});

// ------------------------------------------------------------------ gauntlet capabilities

test('a spell records the colours of the mana spent on it, and its caster may say which colours to spend', () => {
  const game = newGame();
  for (const land of ['Island', 'Island', 'Mountain', 'Forest']) {
    put(game, 0, land);
  }
  const converge = instant({ cost: parseCost('{3}'), manaCost: '{3}', mv: 3, spendColors: true });
  const first = hand(game, 0, converge);
  const listed = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  assert.ok(listed.spend, 'the cast option offers the "spend" choice');
  rejected(game, 0, { type: 'cast', card: first.id, spend: ['X'] }, 'bad_action');
  rejected(game, 0, { type: 'cast', card: first.id, spend: ['W'] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: first.id, spend: ['U', 'U'] });
  const item = game.stack.at(-1);
  assert.equal(spentOf(item.spent, 'U'), 2);
  assert.equal(item.spent.length, 3);
  settle(game);
  // Converge: three colours asked for, and the permanent remembers them.
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  const bear = hand(game, 0, creature({ cost: parseCost('{3}'), manaCost: '{3}', mv: 3, spendColors: true }));
  ok(game, 0, { type: 'cast', card: bear.id, spend: ['G', 'U', 'R'] });
  assert.equal(colorsSpent(game.stack.at(-1).spent), 3);
  settle(game);
  const entered = game.battlefield.find((other: any) => other.card === bear);
  assert.equal(colorsSpent(entered.cast.spent), 3, 'the permanent remembers it');
});

test('mana an effect adds can be restricted to some spells and can give the spell it pays for a rider', () => {
  const game = newGame();
  game.exec(
    {
      op: 'mana',
      out: [['G']],
      only: 'Otter',
      rider: (_game: any, item: any) => {
        item.noCounter = true;
      },
    },
    ctxOf(0),
  );
  const plain = hand(game, 0, instant({ cost: parseCost('{G}'), manaCost: '{G}', mv: 1 }));
  rejected(game, 0, { type: 'cast', card: plain.id }, 'insufficient_mana');
  const otter = hand(game, 0, instant({ cost: parseCost('{G}'), manaCost: '{G}', mv: 1, subtypes: ['Otter'] }));
  ok(game, 0, { type: 'cast', card: otter.id });
  assert.equal(game.stack.at(-1).noCounter, true);
  assert.deepEqual(game.players[0].pool, []);
});

test('a replacement hook changes how many cards a player draws', () => {
  const game = newGame();
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { draw: (_game, source, player, n) => (player === source.ctrl ? n + 1 : n) } }),
  );
  const before = game.players[0].hand.length;
  game.draw(0, 1);
  assert.equal(game.players[0].hand.length, before + 2);
  game.draw(1, 1);
  assert.equal(game.players[1].hand.length, 8);
});

test('targeting a spell raises an event, and targeting what an opponent has is a crime', () => {
  const game = newGame();
  const crimes = hear(game, 'crime');
  const aimed = hear(game, 'spellTargeted');
  const theirs = put(game, 1, BEAR);
  const mine = put(game, 0, BEAR);
  const zap = (zone: 'bf' | 'stack' | 'opp') =>
    instant({ modes: [makeMode('Zap.', [{ zone }], { op: 'life', n: 1 })] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, zap('bf')).id, targets: [mine.id] });
  assert.equal(crimes.length, 0, 'targeting your own creature is no crime');
  const first = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, zap('stack')).id, targets: [first.id], holdPriority: true });
  assert.equal(aimed.length, 1);
  assert.equal(aimed[0].item, first);
  ok(game, 0, { type: 'cast', card: hand(game, 0, zap('bf')).id, targets: [theirs.id], holdPriority: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, zap('opp')).id, targets: ['P1'], holdPriority: true });
  assert.equal(crimes.length, 2);
  assert.equal(game.players[0].stats.crimes, 2);
});

test('damage prevention can be switched off for all damage, for combat damage, or for a turn', () => {
  const game = newGame();
  const hits: any[] = [];
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        damage: (_game, _source, hit) => {
          hits.push({ ...hit });
          return hit.unpreventable ? hit.n : 0;
        },
      },
    }),
  );
  const attackers = [put(game, 0, BEAR), put(game, 0, BEAR)];
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 20, 'the hook prevents it');
  put(game, 0, card({ types: ['enchantment'], flags: ['noPreventCombat'] }));
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 20, 'noncombat damage can still be prevented');
  combat(game, attackers);
  assert.equal(game.players[1].life, 16, 'combat damage cannot');
  const combatHits = hits.filter(hit => hit.combat);
  assert.equal(combatHits.length, 2);
  assert.equal(combatHits[0].batch, combatHits[1].batch, 'dealt at the same time');
  game.players[0].stats.noPrevent = 1;
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 14);
});

test('an ability can be countered while a hook says spells cannot, and a sacrifice records what was sacrificed', () => {
  const game = newGame();
  put(game, 0, card({ types: ['enchantment'], h: { noCounter: (_inner, _source, item) => item.kind === 'spell' } }));
  const engine = card({ types: ['artifact'] });
  ability(tokenDef(engine), 'gain', {}, lifeMode(1));
  ok(game, 0, { type: 'activate', permanent: put(game, 0, engine).id, ability: 0 });
  game.exec({ op: 'counter', id: game.stack.at(-1).id }, ctxOf(1));
  assert.equal(game.stack.length, 0);
  const heard = hear(game, 'sacrificed');
  game.sacrifice(put(game, 0, creature({ subtypes: ['Bear'] })));
  assert.ok(heard[0].types.includes('creature') && heard[0].types.includes('Bear'));
});

test('searching a library raises an event', () => {
  const game = newGame();
  const heard = hear(game, 'searched');
  game.exec({ op: 'search', what: 'basic', to: 'hand' }, ctxOf(0));
  assert.deepEqual(heard, [{ player: 0 }]);
});

test('ninjutsu returns an unblocked attacker and puts the ninja onto the battlefield attacking', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  put(game, 1, BEAR, { tapped: true });
  const scout = put(game, 0, BEAR);
  const ninja = hand(game, 0, creature({ power: 4, toughness: 1, ninjutsu: parseCost('{1}') }));
  assert.deepEqual(game.view(0).decision.ninjutsu, [], 'not before blockers are declared');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [scout.id] });
  until(game, x => x.step === 'declareBlockers' && !x.pending && x.prio === 0, 'priority after blocks');
  const [offer] = game.view(0).decision.ninjutsu;
  assert.deepEqual(offer.attackers, [scout.id]);
  rejected(game, 0, { type: 'ninjutsu', card: ninja.id, attacker: 'nobody' }, 'bad_action');
  ok(game, 0, { type: 'ninjutsu', card: ninja.id, attacker: scout.id });
  assert.equal(inZone(game, 0, 'hand', BEAR), true, 'the attacker returns as a cost');
  settle(game);
  const entered = game.battlefield.find((other: any) => other.card === ninja);
  assert.equal(entered.tapped, true);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 16);
});

test('evoke and impending are alternative costs whose permanent remembers that they were paid', () => {
  const game = newGame();
  const elemental = creature({ cost: parseCost('{5}'), manaCost: '{5}', mv: 5 });
  evoke(tokenDef(elemental), '{0}');
  ok(game, 0, { type: 'cast', card: hand(game, 0, elemental).id, alt: true });
  settle(game);
  assert.equal(inZone(game, 0, 'graveyard', elemental), true, 'it was sacrificed as it entered');
  const titan = creature({ cost: parseCost('{5}'), manaCost: '{5}', mv: 5, types: ['enchantment', 'creature'] });
  impending(tokenDef(titan), 2, '{0}');
  ok(game, 0, { type: 'cast', card: hand(game, 0, titan).id, alt: true });
  settle(game);
  const waiting = game.battlefield.find((other: any) => other.card.name === titan);
  assert.equal(waiting.counters.time, 2);
  assert.equal(game.isCreature(waiting), false);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(waiting.counters.time, 1, 'one counter came off at the end step');
  until(game, x => x.turn === 4, 'two turns on');
  assert.equal(waiting.counters.time, 0);
  assert.equal(game.isCreature(waiting), true);
});

test('damage to a planeswalker that is also a creature marks damage and removes loyalty', () => {
  const game = newGame();
  const both = put(game, 0, creature({ types: ['creature', 'planeswalker'], toughness: 5 }));
  both.counters.loyalty = 3;
  game.damagePerm(both, 2, new Set(), 1);
  assert.equal(both.damage, 2);
  assert.equal(both.counters.loyalty, 1);
});

test('a card with two permissions to be cast is listed once for each, and the caster picks one', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  const spell = instant({ cost: parseCost('{1}'), manaCost: '{1}', mv: 1, flashback: parseCost('{3}') });
  const buried = game.newCard(spell, 0);
  game.players[0].graveyard.push(buried);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        permit: (inner, _source, player) =>
          inner.players[player].graveyard.map((other: any) => ({
            c: other,
            zone: inner.players[player].graveyard,
            exile: true,
            spellOnly: true,
          })),
      },
    }),
  );
  const listed = game.view(0).decision.cast.filter((entry: any) => entry.card === buried.id);
  assert.deepEqual(
    listed.map((entry: any) => entry.permit),
    [0, 1],
  );
  rejected(game, 0, { type: 'cast', card: buried.id, permit: 5 }, 'bad_action');
  ok(game, 0, { type: 'cast', card: buried.id, permit: 1 });
  assert.equal(
    game.battlefield.filter((other: any) => other.tapped).length,
    1,
    'paid its mana cost, not its flashback cost',
  );
});

test('a land makes its as-enters choice as it is played, and a copy keeps the exceptions it entered with', () => {
  const game = newGame();
  const passage = card({
    types: ['land'],
    h: {
      asEnters: (_game, _ctrl, enter) => enter({ note: 'Island', except: { name: 'Passage Copy', add: ['artifact'] } }),
    },
  });
  const played = hand(game, 0, passage);
  ok(game, 0, { type: 'play_land', card: played.id });
  const land = game.battlefield.find((other: any) => other.card === played);
  assert.equal(land.note, 'Island');
  assert.equal(game.nameOf(land), 'Passage Copy');
  const copy = game.copyToken(land, 0);
  assert.equal(game.nameOf(copy), 'Passage Copy');
  assert.equal(game.hasType(copy, 'artifact'), true);
});

test("a land can enter untapped only during its controller's first turns", () => {
  const game = newGame();
  const town = card({ types: ['land'], untappedTurns: 3 });
  assert.equal(game.players[0].turns, 1);
  ok(game, 0, { type: 'play_land', card: hand(game, 0, town).id });
  assert.equal(game.battlefield.at(-1).tapped, false);
  game.players[0].turns = 4;
  assert.equal(game.enter(game.newCard(town, 0), 0).tapped, true);
});

test('a cost that taps other permanents does not count the permanent that taps itself', () => {
  const game = newGame();
  const gene = creature();
  ability(
    tokenDef(gene),
    'tap another',
    { tap: true, extra: tapN(1, 'creature', (inner, other) => inner.isCreature(other)) },
    lifeMode(1),
  );
  const source = put(game, 0, gene);
  rejected(game, 0, { type: 'activate', permanent: source.id, ability: 0 }, 'cannot_pay');
  const helper = put(game, 0, BEAR);
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 0 });
  assert.equal(helper.tapped, true);
});

// ------------------------------------------------------------------ attacking and blocking

test("an Aura's attack hook, a restriction for the turn and an attack tax decide who may attack and at what cost", () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  const other = put(game, 0, BEAR);
  const walker = put(game, 1, card({ types: ['planeswalker'], loyalty: 3 }));
  // An Aura on the bear: it can't attack the Aura's controller or that player's planeswalkers.
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        attack: (_inner, source, attacker, target) =>
          attacker === bear && (target === source.ctrl || target.ctrl === source.ctrl) ? 'It is enchanted.' : null,
      },
    }),
  );
  // Each other creature costs {1} to attack with.
  put(
    game,
    1,
    card({ types: ['enchantment'], h: { attackTax: (_inner, _source, attacker) => (attacker === other ? 1 : 0) } }),
  );
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.deepEqual(game.pending.data.canAttack, [other.id]);
  assert.deepEqual(game.pending.data.attackCosts, { [other.id]: 1 });
  rejected(game, 0, { type: 'declare_attackers', attackers: [bear.id] }, 'illegal_attack');
  rejected(game, 0, { type: 'declare_attackers', attackers: [other.id] }, 'attack_cost');
  const forest = put(game, 0, 'Forest');
  ok(game, 0, { type: 'declare_attackers', attackers: [other.id], attackTargets: { [other.id]: walker.id } });
  assert.equal(forest.tapped, true);
  assert.equal(game.turnLog.attacks.length, 1);
  assert.equal(game.turnLog.attacks[0].target, walker.id);
  assert.equal(game.turnLog.combats, 1);
  // A restriction until end of turn: no creature of player 1 can block.
  game.restrict({ until: thisTurn(game), block: (_inner: any, blocker: any) => (blocker.ctrl === 1 ? 'No.' : null) });
  put(game, 1, BEAR);
  until(game, x => x.pending?.kind === 'blockers' || x.step === 'main2', 'declare blockers');
  assert.notEqual(game.pending?.kind, 'blockers', 'no creature could block');
});

test('"can\'t attack or block", a block tax, block limits, the blocked event and end of combat', () => {
  const game = newGame();
  const big = put(game, 0, creature({ keywords: ["can't be blocked except by two or more creatures"] }));
  const lone = put(game, 0, creature({ keywords: ["can't be blocked by more than one creature"] }));
  const first = put(game, 1, BEAR);
  const second = put(game, 1, BEAR);
  put(game, 1, creature({ keywords: ["can't attack or block"] }));
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { blockTax: (_inner, _source, blocker) => (blocker === second ? 2 : 0) } }),
  );
  const blocked = hear(game, 'becameBlocked');
  const ended = hear(game, 'endCombat');
  let later = 0;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [big.id, lone.id] });
  game.endOfCombat(0, 'test', 'Gain 1 at end of combat.', () => {
    later += 1;
  });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  assert.deepEqual(game.pending.data.canBlock.sort(), [first.id, second.id].sort());
  assert.deepEqual(game.pending.data.blockLimits, { [big.id]: { least: 2 }, [lone.id]: { most: 1 } });
  assert.deepEqual(game.pending.data.blockCosts, { [big.id]: { [second.id]: 2 }, [lone.id]: { [second.id]: 2 } });
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: first.id, attacker: big.id }] }, 'illegal_block');
  const both = [first, second].map(blocker => ({ blocker: blocker.id, attacker: lone.id }));
  rejected(game, 1, { type: 'declare_blockers', blocks: both }, 'illegal_block');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: second.id, attacker: lone.id }] }, 'block_cost');
  lands(game, 1, 'Forest', 2);
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: second.id, attacker: lone.id }] });
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].perm, lone);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(ended.length, 1);
  assert.equal(later, 1);
  assert.equal(game.turnLog.combatDamage.length, 1, 'only the unblocked creature hit the player');
  assert.equal(game.turnLog.combatDamage[0].perm, big.id);
});

// ------------------------------------------------------------------ zone changes

test('cards put into a graveyard or exile this turn are recorded with their types and the zone they left', () => {
  const game = newGame();
  const heard = hear(game, 'toGraveyard');
  const exiled = hear(game, 'exiled');
  const bear = put(game, 0, creature({ subtypes: ['Bear'] }));
  game.destroy(bear);
  game.exec({ op: 'mill', n: 1, who: 'you' }, ctxOf(0));
  assert.equal(descended(game, 0), true);
  const records = game.putIntoGraveyard(0);
  assert.deepEqual(
    records.map((record: any) => record.from),
    ['battlefield', 'library'],
  );
  assert.deepEqual(records[0].types, ['creature', 'Bear']);
  assert.equal(descendCount(game, 0), 2, 'a Forest is a permanent card too');
  assert.equal(heard.length >= 1, true);
  assert.equal(game.players[0].stats.creaturesLeft, 1);
  assert.equal(game.players[0].stats['died:Bear'], 1);
  // A card exiled from the graveyard keeps its graveyard record and gets one for exile.
  game.move(game.players[0].graveyard[0], 'exile');
  assert.equal(game.putIntoExile(0).length, 1);
  assert.equal(game.putIntoExile(0)[0].from, 'graveyard');
  assert.equal(game.players[0].stats.exiled, 1);
  assert.equal(exiled.length, 1);
  assert.equal(game.putIntoGraveyard(0).length, 2);
});

test('a land played and a permanent put onto the battlefield say which zone they came from', () => {
  const game = newGame();
  const played = hear(game, 'landPlayed');
  const forest = hand(game, 0, 'Forest');
  ok(game, 0, { type: 'play_land', card: forest.id });
  assert.equal(played[0].from, 'hand');
  assert.equal(played[0].card, forest);
  const fallen = makeCardIn(game, 0, 'graveyard', BEAR);
  game.gyWatch();
  game.take(fallen);
  const back = game.enter(fallen, 0, {});
  assert.equal(back.from, 'graveyard');
});

// ------------------------------------------------------------------ casting and activating

test('the zone a spell is cast from reaches its spend tags, the tax hook and the turn counts', () => {
  const game = newGame();
  const froms: (string | undefined)[] = [];
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        tax: (_inner, _source, _playerIndex, _cardDef, from) => {
          froms.push(from);
          return 0;
        },
      },
    }),
  );
  game.exec(
    { op: 'mana', out: [['G']], only: (tags: string[]) => tags.includes('from:hand') && tags.includes('spell') },
    ctxOf(0),
  );
  const spell = hand(game, 0, instant({ cost: parseCost('{G}'), manaCost: '{G}', mv: 1 }));
  ok(game, 0, { type: 'cast', card: spell.id });
  assert.equal(froms.includes('hand'), true);
  assert.equal(game.players[0].stats['castFrom:hand'], 1);
});

test('a permanent or a restriction can stop casting and activating, and an ability can cost more', () => {
  const game = newGame();
  const warden = put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        cantCast: (_inner, source, playerIndex, cardDef) =>
          playerIndex !== source.ctrl && cardDef.types.includes('instant') ? 'No instants.' : null,
        abilityTax: (_inner, source, playerIndex) => (playerIndex !== source.ctrl ? 1 : 0),
      },
    }),
  );
  const spell = hand(game, 0, instant());
  rejected(game, 0, { type: 'cast', card: spell.id }, 'timing');
  game.leave(warden, 'graveyard');
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  const engine = card({ types: ['artifact'] });
  ability(tokenDef(engine), 'gain', { mana: '{1}' }, lifeMode(1), { kind: 'gain' });
  const source = put(game, 0, engine);
  // Only the gain ability: a tax on every activated ability would tax the Forests' mana abilities too.
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: { abilityTax: (_inner, _source, _player, _holder, each) => +(each.kind === 'gain') },
    }),
  );
  lands(game, 0, 'Forest', 1);
  rejected(game, 0, { type: 'activate', permanent: source.id, ability: 0 }, 'insufficient_mana');
  lands(game, 0, 'Forest', 1);
  game.restrict({
    until: thisTurn(game),
    activate: (_inner: any, playerIndex: number) => (playerIndex === 0 ? 'Not now.' : null),
  });
  rejected(game, 0, { type: 'activate', permanent: source.id, ability: 0 }, 'timing');
  game.restrictions.length = 0;
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 0 });
});

test('ability mana tags name the source and the kind of ability, and a permanent can let mana be any colour', () => {
  const game = newGame();
  const seen: string[][] = [];
  const engine = card({ types: ['artifact'], subtypes: ['Equipment'] });
  ability(tokenDef(engine), 'go', { mana: '{U}' }, lifeMode(1), { kind: 'equip' });
  const source = put(game, 0, engine);
  put(game, 0, 'Forest');
  rejected(game, 0, { type: 'activate', permanent: source.id, ability: 0 }, 'insufficient_mana');
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        anyColor: (_inner, _source, _playerIndex, tags) => {
          seen.push(tags);
          return tags.includes('kind:equip');
        },
      },
    }),
  );
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 0 });
  const tags = seen.at(-1)!;
  for (const tag of ['ability', 'source:artifact', 'source:Equipment', 'kind:equip']) {
    assert.ok(tags.includes(tag), tag);
  }
  assert.deepEqual(game.lastPaid, ['G'], 'the mana keeps its real colour');
});

// ------------------------------------------------------------------ crew and manifest dread

test('crew counts what the crews hook says, records the crew and names each creature, and can be once a turn', () => {
  const game = newGame();
  const vehicle = card({ types: ['artifact'], subtypes: ['Vehicle'], power: 4, toughness: 4 });
  withCrew(tokenDef(vehicle), 3, { once: true });
  const ship = put(game, 0, vehicle);
  const pilot = put(game, 0, creature({ power: 1, toughness: 3 }));
  const heard = hear(game, 'crewed');
  rejected(game, 0, { type: 'activate', permanent: ship.id, ability: 0 }, 'cannot_pay');
  // The pilot crews using its toughness.
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { crews: (inner, _source, crew) => (crew === pilot ? inner.toughness(crew) : undefined) },
    }),
  );
  ok(game, 0, { type: 'activate', permanent: ship.id, ability: 0 });
  until(game, x => !x.pending, 'the crew to be chosen');
  assert.equal(pilot.tapped, true);
  assert.equal(heard[0].perm, pilot);
  assert.equal(heard[0].vehicle, ship);
  assert.deepEqual(crewedBy(game, ship), [pilot.id]);
  pilot.tapped = false;
  rejected(game, 0, { type: 'activate', permanent: ship.id, ability: 0 });
  ship.perma = [{ p: 0, t: 0, kws: [], blank: true }];
  assert.equal(
    game.abilities(ship).some((entry: any) => entry.kind === 'crew'),
    false,
  );
});

test('manifest dread puts one of the top two cards face down as a 2/2 and the other into the graveyard', () => {
  const game = newGame();
  const bear = creature({ cost: parseCost('{1}{G}'), manaCost: '{1}{G}', mv: 2 });
  const top = makeCardIn(game, 0, 'library', bear);
  const heard = hear(game, 'manifestDread');
  let face: any;
  manifestDread(game, 0, permanent => {
    face = permanent;
  });
  ok(game, 0, { type: 'choose', ids: [top.id] });
  assert.equal(isFaceDown(face), true);
  assert.equal(game.power(face), 2);
  assert.equal(game.kws(face).has('ward'), false);
  assert.equal(heard[0].cards.length, 1);
  assert.equal(game.players[0].graveyard.length, 1);
  lands(game, 0, 'Forest', 2);
  const upward = game.abilities(face).findIndex((entry: any) => entry.kind === 'turnFaceUp');
  ok(game, 0, { type: 'activate', permanent: face.id, ability: upward });
  assert.equal(isFaceDown(face), false);
  assert.equal(game.defOf(face).name, bear);
});

// ------------------------------------------------------------------ copy effects with exceptions and durations

test('a permanent becomes a copy with exceptions until a time, and a token copy takes exceptions and counters', () => {
  const game = newGame();
  const flyer = creature({ power: 3, toughness: 3, keywords: ['flying'], subtypes: ['Bird'] });
  const kept: any = { cost: {}, text: 'its own ability', modes: [lifeMode(1)] };
  const shifter = put(game, 0, creature({ power: 1, toughness: 1, activated: [kept] }));
  game.becomeCopy(shifter, flyer, {
    except: { power: 4, toughness: 4, also: { keywords: ['vigilance'], activated: [kept] } },
    until: endOfTurn(game),
  });
  assert.equal(game.nameOf(shifter), flyer);
  assert.equal(game.power(shifter), 4);
  assert.ok(game.kws(shifter).has('flying') && game.kws(shifter).has('vigilance'));
  assert.ok(game.hasType(shifter, 'Bird'));
  assert.ok(game.abilities(shifter).some((entry: any) => entry.text === 'its own ability'));
  // A copy of the copy has the exceptions, which are part of what it copies.
  const twin = game.copyToken(shifter, 0);
  assert.equal(game.power(twin), 4);
  // A token copy with an added triggered ability and counters it enters with.
  const doomed = game.copyToken(BEAR, 0, {
    except: {
      legendary: true,
      also: {
        keywords: ['haste'],
        triggers: [{ on: 'endStep', when: () => true, modes: [makeMode('Sacrifice it.', [], { op: 'sacSelf' })] }],
      },
    },
    counters: { '+1/+1': 2 },
  });
  assert.equal(game.power(doomed), 4);
  assert.ok(game.kws(doomed).has('haste'));
  assert.equal(game.isLegendary(doomed), true);
  until(game, x => x.step === 'cleanup' || x.turn === 2, 'the end of the turn');
  assert.equal(onBf(game, doomed), false, 'the token sacrificed itself at the end step');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.nameOf(shifter), tokenDef(game.defOf(shifter).name).name);
  assert.notEqual(game.nameOf(shifter), flyer, 'the copy effect ended with the turn');
  assert.equal(game.power(twin), 4, 'the token copied the copiable values, which do not end');
  // A card that returns with no abilities and an added subtype: its enters trigger is not heard.
  const loud = creature({ triggers: [{ on: 'etb', modes: [lifeMode(5)] }] });
  const quiet = game.enter(game.newCard(loud, 1), 1, { blank: true, perma: [{ add: ['Skeleton'] }] });
  assert.equal(game.trigQ.length, 0);
  assert.ok(game.hasType(quiet, 'Skeleton'));
});

// ------------------------------------------------------------------ terms on permissions

test('a permission can hold only under a condition, end at a step, be for one face, and make a land enter tapped', () => {
  const game = newGame();
  const spell = makeCardIn(game, 0, 'exile', instant());
  const used: string[] = [];
  game.grant(spell, {
    by: 0,
    zone: 'exile',
    while: (inner: any, playerIndex: number) =>
      inner.battlefield.some((x: any) => x.ctrl === playerIndex && inner.hasType(x, 'Kavu')),
    ends: untilStep(game, 'end', 0),
    onUse: (_inner: any, used0: any) => used.push(used0.id),
  });
  const listed = () => game.legal(0).cast.some((option: any) => option.card === spell.id);
  assert.equal(listed(), false, 'no Kavu, no permission');
  put(game, 0, creature({ subtypes: ['Kavu'] }));
  assert.equal(listed(), true);
  const land = makeCardIn(game, 0, 'exile', 'Forest');
  game.grant(land, { by: 0, zone: 'exile', tapped: true });
  ok(game, 0, { type: 'play_land', card: land.id });
  assert.equal(game.battlefield.at(-1).tapped, true, 'a land played this way enters tapped');
  until(game, x => x.step === 'end', 'the end step');
  assert.equal(listed(), false, 'the permission lasted until the end step');
  assert.equal(used.length, 0);
  // A permission for one face of a card: the card is cast as its Adventure from the graveyard.
  const adventure = card({ types: ['sorcery'], subtypes: ['Adventure'], modes: [lifeMode(2)] });
  const knight = creature({ faces: [adventure] });
  until(game, x => x.turn === 3 && x.step === 'main1', 'a main phase of the first player');
  const held = makeCardIn(game, 0, 'graveyard', knight);
  game.grant(held, { by: 0, zone: 'graveyard', face: adventure, onUse: (_inner: any, x: any) => used.push(x.id) });
  const option = game.legal(0).cast.find((entry: any) => entry.card === held.id);
  assert.equal(option.castAs, adventure);
  ok(game, 0, { type: 'cast', card: held.id });
  assert.equal(game.stack.at(-1).face, adventure);
  assert.deepEqual(used, [held.id]);
  settle(game);
  assert.equal(game.players[0].life, 22);
  assert.ok(game.players[0].exile.includes(held), 'the resolved Adventure waits in exile');
});

// ------------------------------------------------------------------ lasting rules that no permanent carries

test('a resolving effect can set up rules for a while: prevention, cheaper spells, exile instead of dying', () => {
  const game = newGame();
  game.addRule(
    0,
    'Shelter',
    {
      h: {
        damage: (_inner: any, source: any, hit: any) => (hit.player === source.ctrl ? 0 : hit.n),
        tax: (_inner: any, source: any, playerIndex: number) => (playerIndex === source.ctrl ? -1 : 0),
        graveyard: (inner: any, _source: any, _card: any, permanent: any) =>
          permanent && inner.isCreature(permanent) ? 'exile' : undefined,
      },
    },
    untilStep(game, 'untap', 0),
  );
  game.damagePlayer(0, 3, new Set(), 1);
  assert.equal(game.players[0].life, 20, 'damage to its controller is prevented');
  const cheap = hand(game, 0, instant({ cost: parseCost('{1}'), manaCost: '{1}', mv: 1 }));
  ok(game, 0, { type: 'cast', card: cheap.id });
  settle(game);
  const doomed = put(game, 1, BEAR);
  game.destroy(doomed);
  assert.equal(inZone(game, 1, 'exile', BEAR), true, 'a creature that would die is exiled instead');
  assert.equal(
    game.battlefield.some((x: any) => x.id.startsWith('r')),
    false,
    'the rule is not on the battlefield',
  );
  until(game, x => x.turn === 3, 'the next turn of its controller');
  const before = game.players[0].life;
  game.damagePlayer(0, 3, new Set(), 1);
  assert.equal(game.players[0].life, before - 3, 'the rule ended as its controller began their next turn');
});

test('a permanent can give spells convoke', () => {
  const game = newGame();
  put(game, 0, BEAR);
  const spell = hand(game, 0, creature({ cost: parseCost('{1}'), manaCost: '{1}', mv: 1 }));
  assert.equal(
    game.legal(0).cast.some((option: any) => option.card === spell.id),
    false,
  );
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { convoke: (_inner: any, _source: any, _player: number, cardDef: any) => cardDef.types.includes('creature') },
    }),
  );
  ok(game, 0, { type: 'cast', card: spell.id });
});

// ------------------------------------------------------------------ triggered abilities with a number of targets

test('a trigger can have as many targets as its event says, with a rule across them that the view states', () => {
  const game = newGame();
  const targets = { ...battlefield('creature you control'), optional: true };
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      triggers: [
        {
          on: 'gainLife',
          modes: [
            {
              text: 'Up to that many target creatures you control each get a counter.',
              targets: [targets],
              slots: (_inner: any, _self: any, _ctrl: number, event: any) => event.n,
              check: (inner: any, _ctrl: number, chosen: any[]) =>
                chosen.filter(Boolean).length === 1 && inner.perm(chosen.find(Boolean)).token
                  ? 'not a lone token'
                  : null,
              checkText: 'a token cannot be the only one',
              effects: [
                { op: 'counters', t: 0, n: 1 },
                { op: 'counters', t: 1, n: 1 },
              ],
            },
          ],
        },
      ],
    }),
  );
  const first = put(game, 0, BEAR);
  const second = put(game, 0, BEAR, { token: true });
  game.life(0, 2);
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  const [view] = game.view(0).decision.modes;
  assert.equal(view.targets.length, 2);
  assert.ok(view.targets.every((slot: any) => slot.distinct));
  assert.equal(view.check, 'a token cannot be the only one');
  rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id] }, 'illegal_target');
  rejected(game, 0, { type: 'choose_targets', targets: [second.id] }, 'illegal_target');
  // What the random bot sends when a check refused its choice: no targets at all.
  ok(game, 0, fallbackAction({ type: 'choose_targets', mode: 0, targets: [second.id] }));
  settle(game);
  game.life(0, 2);
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask again');
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id] });
  settle(game);
  assert.equal(first.counters['+1/+1'], 1);
  assert.equal(second.counters['+1/+1'], 1);
});

// ------------------------------------------------------------------ {X} in the cost of an activated ability

test('an activated ability can have {X} in its cost, which its effect reads, and pay X life as well', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 2);
  const grower = put(
    game,
    0,
    creature({
      activated: [
        {
          cost: { mana: parseCost('{X}{X}'), extra: lifeX },
          text: 'grow',
          modes: [makeMode('Put X counters on it.', [], { op: 'counters', t: 'self', n: 'X' })],
        },
      ],
    }),
  );
  const entry = game.legal(0).activate.find((option: any) => option.permanent === grower.id);
  assert.ok(entry.x);
  rejected(game, 0, { type: 'activate', permanent: grower.id, ability: 0 }, 'bad_action');
  rejected(game, 0, { type: 'activate', permanent: grower.id, ability: 0, x: 2 }, 'insufficient_mana');
  ok(game, 0, { type: 'activate', permanent: grower.id, ability: 0, x: 1 });
  settle(game);
  assert.equal(grower.counters['+1/+1'], 1);
  assert.equal(game.players[0].life, 19);
});

// ------------------------------------------------------------------ additional costs paid with mana

test('an additional cost may be mana or not, is checked together with the mana, and remembers the choice', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 2);
  let either: number | undefined;
  const spell = hand(
    game,
    0,
    instant({
      cost: parseCost('{1}'),
      manaCost: '{1}',
      mv: 1,
      addCost: eitherCost(
        manaCost('{2}'),
        sacOne('a creature', (inner, x) => inner.isCreature(x)),
        'Pay {2}?',
      ),
      modes: [
        makeMode(
          'Note the choice.',
          [],
          fn((_inner, ctx) => {
            either = ctx.paid.either;
          }),
        ),
      ],
    }),
  );
  const listed = (id: string) => game.legal(0).cast.some((option: any) => option.card === id);
  assert.equal(listed(spell.id), false, 'two lands pay for the spell or the extra {2}, not both');
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.equal(either, 0);
  // Permanents tapped for a cost are not the ones that paid the mana.
  const game2 = newGame();
  lands(game2, 0, 'Forest', 2);
  const guardian = hand(
    game2,
    0,
    creature({
      cost: parseCost('{1}'),
      manaCost: '{1}',
      mv: 1,
      addCost: tapN(2, 'lands', (inner, x) => inner.hasType(x, 'land')),
    }),
  );
  assert.equal(
    game2.legal(0).cast.some((option: any) => option.card === guardian.id),
    false,
  );
  lands(game2, 0, 'Forest', 1);
  assert.equal(
    game2.legal(0).cast.some((option: any) => option.card === guardian.id),
    true,
  );
  // An X that only an additional cost has: pay X life.
  const game3 = newGame();
  const drain = hand(
    game3,
    0,
    instant({ xExtra: true, addCost: bothCosts(lifeX), modes: [makeMode('Draw X.', [], { op: 'draw', n: 'X' })] }),
  );
  assert.ok(game3.legal(0).cast.find((option: any) => option.card === drain.id).x);
  ok(game3, 0, { type: 'cast', card: drain.id, x: 3 });
  settle(game3);
  assert.equal(game3.players[0].life, 17);
  assert.equal(game3.players[0].hand.length, 10);
});

// ------------------------------------------------------------------ per-turn records

test('the turn records what entered, spells by mana value and supertype, counters by who put them, and taps', () => {
  const game = newGame();
  const relic = put(game, 0, card({ types: ['artifact'], subtypes: ['Zombie'] }));
  game.sacrifice(relic);
  assert.ok(game.turnLog.entered.some((x: any) => x.perm === relic.id && x.types.includes('Zombie') && x.player === 0));
  const big = hand(game, 0, instant({ legendary: true, mv: 4 }));
  ok(game, 0, { type: 'cast', card: big.id });
  settle(game);
  assert.ok(game.turnLog.cast.some((x: any) => x.player === 0 && x.legendary && x.mv >= 4));
  const bear = put(game, 1, BEAR);
  game.exec({ op: 'counters', t: 0, n: 1 }, { ...ctxOf(0), targets: [bear.id] });
  assert.deepEqual(game.turnLog.counters.at(-1), { perm: bear.id, kind: '+1/+1', n: 1, by: 0, creature: true });
  const heard = hear(game, 'tapped');
  game.tap(bear);
  game.untap(bear);
  game.tap(bear);
  assert.equal(game.turnLog.tapped[bear.id], 2);
  assert.deepEqual(
    heard.map(event => event.n),
    [1, 2],
  );
});

// ------------------------------------------------------------------ untap step control

test('untapping can be stopped by a hook, an exert or "can\'t become untapped", and can happen on other turns', () => {
  const game = newGame();
  const holder = put(game, 1, BEAR);
  const held = put(game, 0, BEAR, { tapped: true });
  game.addRule(
    1,
    'Hold',
    { h: { noUntap: (_inner: any, _source: any, x: any) => x === held } },
    lostControl(game, holder),
  );
  const frozen = put(game, 0, BEAR, { tapped: true, kws: ["can't become untapped"] });
  const tireless = put(game, 1, BEAR, { tapped: true, kws: ["untap during each other player's untap step"] });
  const worker = put(
    game,
    0,
    creature({ activated: [{ cost: { tap: true, extra: exertCost }, text: 'work', modes: [lifeMode(1)] }] }),
  );
  ok(game, 0, { type: 'activate', permanent: worker.id, ability: 0 });
  settle(game);
  const batches = hear(game, 'untapStep');
  game.untap(frozen);
  assert.equal(frozen.tapped, true);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(tireless.tapped, false, 'it untaps in the untap step of another player');
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  assert.equal(held.tapped, true);
  assert.equal(frozen.tapped, true);
  assert.equal(worker.tapped, true, 'an exerted creature stays tapped once');
  assert.ok(batches.some(event => event.player === 1 && event.n === 1));
  game.destroy(holder);
  until(game, x => x.turn === 5 && x.step === 'main1', 'the turn after that');
  assert.equal(held.tapped, false, 'the hold ended when its source left');
  assert.equal(worker.tapped, false);
});

// ------------------------------------------------------------------ legendary as a characteristic

test('an effect can make a permanent legendary, a copy of a spell can be nonlegendary, and some are exempt', () => {
  const game = newGame();
  const crowned = put(game, 0, BEAR);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { types: (_inner: any, _source: any, x: any) => x === crowned && { legendary: true } },
    }),
  );
  assert.equal(game.isLegendary(crowned), true);
  const hero = creature({ legendary: true, subtypes: ['Spider'] });
  const exempt = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { noLegendRule: (inner: any, _source: any, x: any) => inner.hasType(x, 'Spider') },
    }),
  );
  put(game, 0, hero);
  put(game, 0, hero);
  settle(game);
  assert.equal(
    game.battlefield.filter((x: any) => game.nameOf(x) === hero).length,
    2,
    'the legend rule does not apply',
  );
  game.destroy(exempt);
  until(game, x => x.pending?.kind === 'choose', 'the legend rule');
  const spell = hand(game, 1, hero);
  game.players[1].hand.push(spell);
  game.stack.push({
    id: 's900',
    ctrl: 1,
    name: hero,
    kind: 'spell',
    card: spell,
    mode: { text: '', targets: [], effects: [] },
    targets: [],
    text: '',
  });
  const copy = game.copySpell(game.stack.at(-1), 1, { legendary: false });
  assert.equal(copy.except.legendary, false);
});

// ------------------------------------------------------------------ casting a card from its own graveyard

test("a card's own permission to be cast from its graveyard can need an extra cost and a condition", () => {
  const game = newGame();
  let able = false;
  const wurm = creature({ gyCast: { add: discardCost(1), while: () => able } });
  const dead = makeCardIn(game, 0, 'graveyard', wurm);
  const listed = () => game.legal(0).cast.some((option: any) => option.card === dead.id);
  hand(game, 0, BEAR);
  assert.equal(listed(), false);
  able = true;
  ok(game, 0, { type: 'cast', card: dead.id });
  until(game, x => !x.pending, 'the discard');
  settle(game);
  assert.ok(game.battlefield.some((x: any) => x.card === dead));
  // A one-shot permission whose permanent enters with a finality counter and an added creature type.
  const other = makeCardIn(game, 0, 'graveyard', BEAR);
  game.grant(other, { by: 0, zone: 'graveyard', finality: true, adds: { add: ['Vampire'] } });
  ok(game, 0, { type: 'cast', card: other.id });
  settle(game);
  const risen = game.battlefield.find((x: any) => x.card === other);
  assert.equal(risen.counters.finality, 1);
  assert.ok(game.hasType(risen, 'Vampire'));
});

// ------------------------------------------------------------------ mana production

test('tapping a permanent for mana, paid automatically or not, can add more mana, and names what was made', () => {
  const game = newGame();
  const [forest] = lands(game, 0, 'Forest', 1);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { manaMade: (_inner: any, _source: any, event: any) => (event.perm === forest ? [['G']] : undefined) },
    }),
  );
  const heard = hear(game, 'tappedForMana');
  const spell = hand(game, 0, instant({ cost: parseCost('{G}'), manaCost: '{G}', mv: 1 }));
  ok(game, 0, { type: 'cast', card: spell.id });
  assert.deepEqual(heard[0].produced, [['G']]);
  assert.deepEqual(game.players[0].pool, [['G']], 'the extra mana is in the pool');
  const activated = hear(game, 'activated');
  const pump = put(game, 0, creature({ activated: [{ cost: {}, text: 'pump', modes: [lifeMode(1)] }] }));
  ok(game, 0, { type: 'activate', permanent: pump.id, ability: 0 });
  assert.equal(activated[0].perm, pump);
});

// ------------------------------------------------------------------ hidden information

test('a card exiled face down is shown only to its lookers, who may still play it, and face-down permanents too', () => {
  const game = newGame();
  const secret = makeCardIn(game, 1, 'library', BEAR);
  const logged = game.log.length;
  game.exileFaceDown([secret], [0]);
  game.grant(secret, { by: 0, zone: 'exile', any: true });
  assert.deepEqual(game.view(0).players[1].exile, [{ id: secret.id, name: BEAR, faceDown: true }]);
  assert.deepEqual(game.view(1).players[1].exile, [{ name: 'face-down card', faceDown: true }]);
  assert.equal(game.view(1).cards[BEAR], undefined, 'its owner is not told what it is');
  assert.ok(game.log.slice(logged).every((entry: any) => !JSON.stringify(entry).includes(BEAR)));
  assert.ok(
    game.legal(0).cast.some((option: any) => option.card === secret.id),
    'the looker may cast it',
  );
  ok(game, 0, { type: 'cast', card: secret.id });
  settle(game);
  assert.ok(game.battlefield.some((x: any) => x.card === secret && x.ctrl === 0));
  assert.equal(game.hidden.has(secret), false);
  // A face-down permanent names its card to its controller and to a player who may look at it, and to no one else.
  const masked = game.enter(game.newCard(BEAR, 0), 0, { face: FACE_DOWN });
  const shown = (seat: number) => game.view(seat).battlefield.find((x: any) => x.id === masked.id).faceDownCard;
  assert.equal(shown(0), BEAR);
  assert.equal(shown(1), undefined);
  assert.equal(game.view(1).cards[FACE_DOWN] !== undefined, true);
  put(game, 1, card({ types: ['enchantment'], flags: ['seeFaceDown'] }));
  assert.equal(shown(1), BEAR);
});

// ------------------------------------------------------------------ who put counters

test('counters an effect puts on a permanent name the player whose effect it was, stun counters included', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  const heard = hear(game, 'countersPut');
  game.exec({ op: 'stun', t: 0, n: 1 }, { ...ctxOf(1), targets: [bear.id] });
  assert.equal(heard[0].by, 1);
  assert.deepEqual(game.turnLog.counters.at(-1), { perm: bear.id, kind: 'stun', n: 1, by: 1, creature: true });
});

// ------------------------------------------------------------------ keywords

test('wither, persist and decayed work as keywords, decayed by a counter too, and spells can gain wither', () => {
  const game = newGame();
  const victim = put(game, 1, creature({ toughness: 4 }));
  game.damagePerm(victim, 2, new Set(['wither']), 0);
  assert.equal(victim.counters['-1/-1'], 2);
  assert.equal(victim.damage, 0);
  const small = put(game, 1, creature({ toughness: 4 }));
  game.damagePerm(small, 1, new Set(['wither', 'deathtouch']), 0);
  game.sba();
  assert.equal(onBf(game, small), false, 'deathtouch damage dealt as counters is still lethal');
  const lasting = put(game, 0, creature({ power: 3, toughness: 3, keywords: ['persist'] }));
  game.destroy(lasting);
  settle(game);
  const back = game.battlefield.find((x: any) => x.card === lasting.card);
  assert.equal(back?.counters['-1/-1'], 1, 'it returns with a -1/-1 counter');
  game.destroy(back);
  settle(game);
  assert.equal(
    game.battlefield.some((x: any) => x.card === lasting.card),
    false,
    'not a second time',
  );
  const zombie = put(game, 0, creature({ keywords: ['decayed'] }));
  assert.match(game.blockProblem(zombie, victim), /can't block/);
  combat(game, [zombie]);
  assert.equal(onBf(game, zombie), false, 'sacrificed at end of combat');
  put(game, 1, card({ types: ['enchantment'], text: 'decayed counter' }));
  const marked = put(game, 1, BEAR);
  game.putCounters(marked, 'decayed', 1);
  assert.ok(game.kws(marked).has('decayed'));
  const bolt = hand(game, 0, instant({ modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 })] }));
  const target = put(game, 1, creature({ toughness: 4 }));
  until(game, x => x.step === 'main2' && !x.stack.length, 'the second main phase');
  ok(game, 0, { type: 'cast', card: bolt.id, targets: [target.id] });
  game.stack.at(-1).kws = ['wither'];
  settle(game);
  assert.equal(target.counters['-1/-1'], 2);
});

test('embalm can be given to a card in a graveyard, and extort drains as its controller casts spells', () => {
  const game = newGame('Plains');
  const dead = makeCardIn(game, 0, 'graveyard', creature({ subtypes: ['Human'] }));
  const { turn } = game;
  game.giveCardAbility(dead, embalm('{0}'), 0, (inner: any) => inner.turn !== turn);
  const entry = game.legal(0).activate.find((x: any) => x.permanent === dead.id);
  assert.equal(entry.from, 'graveyard');
  ok(game, 0, { type: 'activate', permanent: dead.id, ability: entry.ability });
  settle(game);
  const token = game.battlefield.find((x: any) => x.token && game.nameOf(x) === dead.name);
  assert.ok(token);
  assert.deepEqual(game.colorsOf(token), ['W']);
  assert.ok(game.subtypes(token).includes('Zombie') && game.subtypes(token).includes('Human'));
  assert.ok(game.players[0].exile.includes(dead));
  const lord = creature({ text: 'Extort' });
  extort(def(lord));
  put(game, 0, lord);
  lands(game, 0, 'Plains', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, instant()).id });
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(game.players[0].life, 22, 'one from extort and one from the spell');
});

// ------------------------------------------------------------------ turn structure

test('steps and phases can be added after the current one, an added combat can limit attackers, and turns skipped', () => {
  const game = newGame();
  const lander = put(game, 0, creature({ types: ['land', 'creature'] }));
  put(game, 0, BEAR);
  game.addSteps([...COMBAT_STEPS, 'main2'], {
    attack: (_inner: any, attacker: any) =>
      attacker === lander ? null : 'That creature may not attack in this combat.',
  });
  const seen: string[] = [];
  const enter = game.enterStep.bind(game);
  game.enterStep = () => {
    if (game.turn === 1) {
      seen.push(game.step);
    }
    if (game.step === 'end' && !game.added) {
      game.added = true;
      game.addSteps(['end'], { after: 'step' });
    }
    enter();
  };
  const allowed: string[][] = [];
  until(
    game,
    x => {
      if (x.pending?.kind === 'attackers') {
        allowed.push(x.view(0).decision.canAttack);
      }
      return x.turn === 2;
    },
    'the next turn',
  );
  assert.deepEqual(seen, [
    'beginCombat',
    'declareAttackers',
    'endCombat',
    'main2',
    'beginCombat',
    'declareAttackers',
    'endCombat',
    'main2',
    'end',
    'end',
    'cleanup',
  ]);
  assert.deepEqual(allowed[0], [lander.id], 'only the land creature may attack in the added combat');
  assert.equal(allowed[1].length, 2, "both may attack in the turn's own combat");
  const second = newGame();
  second.skipTurns[1] = 1;
  until(second, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.equal(second.active, 0, 'the opponent skipped their turn');
});

test('the turn counts the steps begun, so a card can tell an added end step from the first one', () => {
  const game = newGame();
  until(game, x => x.step === 'end', 'the end step');
  assert.equal(game.turnLog.steps.end, 1);
  game.addSteps(['end'], { after: 'step' });
  const ends = hear(game, 'endStep');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(ends.length, 1, 'one more end step began');
});

// ------------------------------------------------------------------ control with a duration

test('control can follow an Aura and its controller, last as long as a permanent is controlled, and is announced', () => {
  const game = newGame();
  const target = put(game, 1, BEAR);
  const heard = hear(game, 'controlChanged');
  const aura = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { control: (_inner: any, source: any, x: any) => (source.attached === x.id ? source.ctrl : undefined) },
    }),
    { attachTo: target.id },
  );
  game.sba();
  assert.equal(target.ctrl, 0);
  assert.deepEqual([heard[0].from, heard[0].to], [1, 0]);
  game.gainControl(aura, 1);
  game.sba();
  assert.equal(target.ctrl, 1, 'it follows the Aura to its new controller');
  game.gainControl(aura, 0);
  game.sba();
  game.destroy(aura);
  game.sba();
  assert.equal(target.ctrl, 1, 'it goes back once the Aura is gone');
  const vehicle = put(game, 0, BEAR);
  const ended = lostControl(game, vehicle);
  game.controlFor(target, 0, ended);
  assert.equal(target.ctrl, 0);
  game.gainControl(vehicle, 1);
  game.gainControl(vehicle, 0);
  game.sba();
  assert.equal(ended(game), true, 'control lost and regained still ends it');
  assert.equal(target.ctrl, 1);
});

// ------------------------------------------------------------------ craft with several materials

test('craft can take several materials or one of each kind, records them, and announces exiled permanents', () => {
  const game = newGame();
  const creatureCard = (game_: any, x: any) =>
    x.perm ? game_.isCreature(x.perm) : def(x.card.name).types.includes('creature');
  const back = creature({ power: 5, toughness: 5 });
  const relic = card({ types: ['artifact'], back });
  def(relic).activated.push(craft('Craft.', parseCost('{0}'), { min: 2, max: 2, ok: creatureCard }));
  const crafter = put(game, 0, relic);
  const gnome = put(game, 0, BEAR);
  const buried = makeCardIn(game, 0, 'graveyard', BEAR);
  const heard = hear(game, 'craftExiled');
  ok(game, 0, { type: 'activate', permanent: crafter.id, ability: 0 });
  ok(game, 0, { type: 'choose', ids: [gnome.id, buried.id] });
  settle(game);
  const result = game.battlefield.find((x: any) => x.card === crafter.card);
  assert.equal(result.face, back);
  assert.deepEqual(result.crafted, [gnome.card, buried]);
  assert.equal(heard[0].perm, gnome);
  // One of each kind: only a choice that leaves a material for every kind to come is offered.
  const kinds = [
    { name: 'Dinosaur', ok: (inner: any, x: any) => inner.subtypes(x.perm).includes('Dinosaur') },
    { name: 'Pirate', ok: (inner: any, x: any) => inner.subtypes(x.perm).includes('Pirate') },
  ];
  const throne = card({ types: ['artifact'], back });
  def(throne).activated.push(
    craft('Craft.', parseCost('{0}'), { min: 1, ok: (_inner: any, x: any) => !!x.perm, kinds }),
  );
  const seat = put(game, 0, throne);
  const both = put(game, 0, creature({ subtypes: ['Dinosaur', 'Pirate'] }));
  const dino = put(game, 0, creature({ subtypes: ['Dinosaur'] }));
  until(game, x => x.step === 'main2' && !x.stack.length, 'the second main phase');
  ok(game, 0, { type: 'activate', permanent: seat.id, ability: 0 });
  assert.deepEqual(
    game.pending.options.map((x: any) => x.id),
    [dino.id],
  );
  ok(game, 0, { type: 'choose', ids: [dino.id] });
  ok(game, 0, { type: 'choose', ids: [both.id] });
  settle(game);
  assert.deepEqual(game.battlefield.find((x: any) => x.card === seat.card).crafted, [dino.card, both.card]);
});

// ------------------------------------------------------------------ modes

test('a mode can be spent once chosen, spell modes are checked as cast, and the chosen modes are recorded', () => {
  const game = newGame();
  const watcher = creature();
  const modes = [
    { ...makeMode('First.', [], { op: 'life', n: 1 }), ...notChosen('first', true) },
    { ...makeMode('Second.', [], { op: 'life', n: 2 }), ...notChosen('second', true) },
  ];
  def(watcher).triggers.push({ on: 'tapped', modes, when: (_inner, self, event) => event.perm === self });
  const source = put(game, 0, watcher);
  game.tap(source);
  game.untap(source);
  game.tap(source);
  game.placeTriggers?.();
  until(game, x => x.pending?.kind === 'targets' || x.stack.length > 0, 'the first trigger');
  if (game.pending) {
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  }
  until(game, x => x.stack.length === 2 || (!x.pending && !x.trigQ.length), 'both triggers');
  assert.deepEqual(
    game.stack.map((x: any) => x.chosen),
    [[0], [1]],
    'the second trigger could only choose the mode not yet chosen',
  );
  settle(game);
  let open = false;
  const pick = [
    { ...makeMode('A.', [], { op: 'life', n: 1 }), ok: () => open },
    makeMode('B.', [], { op: 'life', n: 1 }),
    makeMode('C.', [], { op: 'life', n: 1 }),
  ];
  const spell = hand(game, 0, instant({ modes: combos(pick, 1, 2) }));
  const views = game.legal(0).cast.find((x: any) => x.card === spell.id).modes;
  assert.equal(
    views.some((x: any) => x.mode === 0),
    false,
  );
  rejected(game, 0, { type: 'cast', card: spell.id, mode: 0 }, 'missing_mode');
  open = true;
  const both = combos(pick, 1, 2).findIndex(mode => mode.chosen?.join() === '0,2');
  ok(game, 0, { type: 'cast', card: spell.id, mode: both });
  assert.deepEqual(game.stack.at(-1).chosen, [0, 2]);
});

// ------------------------------------------------------------------ naming a card

test('a player can choose any card name as free text, checked without listing every card or showing hidden ones', () => {
  const game = newGame();
  const names = Object.keys(CARDS);
  const real = names.find(name => CARDS[name].types.includes('creature'))!;
  const secret = names.find(name => name !== real && CARDS[name].types.includes('instant'))!;
  hand(game, 1, secret);
  makeCardIn(game, 0, 'graveyard', real);
  let named = '';
  game.chooseName(
    0,
    'Name a card that is not a land.',
    (x: CardDef) => !x.types.includes('land'),
    (name: string) => {
      named = name;
    },
  );
  const view = game.view(0);
  assert.equal(view.decision.answerWith, 'name_card');
  assert.ok(view.decision.examples.includes(real));
  assert.equal(view.decision.examples.includes(secret), false, "the opponent's hand is not shown");
  assert.equal(botAction(view, () => 0).type, 'name_card');
  rejected(game, 0, { type: 'name_card', name: 'Forest' }, 'invalid_choice');
  rejected(game, 0, { type: 'name_card', name: 'No Such Card At All' }, 'invalid_choice');
  ok(game, 0, { type: 'name_card', name: secret.toLowerCase() });
  assert.equal(named, secret);
});

// ------------------------------------------------------------------ abilities of other cards

test('a permanent can have the activated, mana and triggered abilities of other cards', () => {
  const game = newGame();
  const donor = creature({
    activated: [{ cost: {}, text: 'Gain.', modes: [lifeMode(3)] }],
    mana: [{ colors: ['R'] }],
    triggers: [{ on: 'tapped', modes: [lifeMode(2)], when: (_inner, self, event) => event.perm === self }],
  });
  const thief = put(
    game,
    0,
    creature({
      h: {
        abilitiesOf: (_inner: any, source: any, x: any) =>
          x === source ? { names: [donor], triggered: true } : undefined,
      },
    }),
  );
  const index = game.abilities(thief).findIndex((x: any) => x.text === 'Gain.');
  assert.ok(index >= 0);
  ok(game, 0, { type: 'activate', permanent: thief.id, ability: index });
  settle(game);
  assert.equal(game.players[0].life, 23);
  assert.ok(game.sources(0, []).some((x: any) => x.perm === thief && x.colors.includes('R')));
  game.tap(thief);
  settle(game);
  assert.equal(game.players[0].life, 25, 'the borrowed trigger triggered');
});

// ------------------------------------------------------------------ damage records

test('the turn records the damage each source dealt, who controlled it and its colours, and a permanent remembers', () => {
  const game = newGame();
  const red = hand(
    game,
    0,
    instant({ colors: ['R'], modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 })] }),
  );
  ok(game, 0, { type: 'cast', card: red.id, targets: ['P1'] });
  const spellId = game.stack.at(-1).id;
  settle(game);
  assert.deepEqual(game.turnLog.damage[0], { src: spellId, ctrl: 0, colors: ['R'], n: 2, combat: false, player: 1 });
  const bear = put(game, 0, BEAR);
  combat(game, [bear]);
  assert.deepEqual(game.turnLog.damage[1], { src: bear.id, ctrl: 0, colors: ['G'], n: 2, combat: true, player: 1 });
  assert.equal(bear.dealtDamage, true);
});

// ------------------------------------------------------------------ more replacement hooks

test('losing life, paying life and milling can be replaced, and a card can go to the bottom of its library instead', () => {
  const game = newGame();
  const doubler = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        lifeLoss: (_inner: any, source: any, x: number, n: number) => (x === source.ctrl ? n : n * 2),
        mill: (_inner: any, source: any, x: number, n: number) => (x === source.ctrl ? n : n + 4),
        payLife: (inner: any, source: any, x: number, n: number) => {
          if (x !== source.ctrl) {
            return false;
          }
          inner.mill(x, n);
          return true;
        },
        graveyard: (_inner: any, _source: any, x: any) => (x.name === BEAR ? 'bottom' : undefined),
      },
    }),
  );
  game.life(1, -2);
  assert.equal(game.players[1].life, 16);
  game.payLife(1, 2);
  assert.equal(game.players[1].life, 14, 'paying life is not losing it to the replacement');
  game.payLife(0, 3);
  assert.equal(game.players[0].life, 20);
  assert.equal(game.players[0].graveyard.length, 3);
  game.exec({ op: 'mill', n: 1 }, ctxOf(1));
  assert.equal(game.players[1].graveyard.length, 5);
  const bear = put(game, 1, BEAR);
  game.destroy(bear);
  assert.equal(game.players[1].library.at(-1), bear.card);
  assert.ok(doubler);
});

// ------------------------------------------------------------------ automatic mana payment

const costing = (mana: string) => instant({ cost: parseCost(mana), manaCost: mana, mv: parseCost(mana).generic });
const ALL = ['W', 'U', 'B', 'R', 'G'];

test('what stops a permanent activating abilities stops its mana abilities in automatic payment, and a hook lets creatures tap as though they had haste', () => {
  const game = newGame();
  const elf = put(game, 0, creature({ mana: [{ colors: ['G'] }], activated: [] }), { sick: true });
  const tapper = put(game, 0, creature({ activated: [{ cost: { tap: true }, text: 'tap', modes: [lifeMode(1)] }] }), {
    sick: true,
  });
  const spell = hand(game, 0, costing('{G}'));
  rejected(game, 0, { type: 'cast', card: spell.id }, 'insufficient_mana');
  rejected(game, 0, { type: 'activate', permanent: tapper.id, ability: 0 }, 'summoning_sick');
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { tapAsHaste: (_inner: any, source: any, x: any) => x.ctrl === source.ctrl } }),
  );
  ok(game, 0, { type: 'activate', permanent: tapper.id, ability: 0 });
  settle(game);
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.equal(elf.tapped, true, 'the summoning-sick creature tapped for mana');
  elf.tapped = false;
  const banner = put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: { cantActivate: (_inner: any, _source: any, _player: number, holder: any) => (holder === elf ? 'no' : null) },
    }),
  );
  const again = hand(game, 0, costing('{G}'));
  rejected(game, 0, { type: 'cast', card: again.id }, 'insufficient_mana');
  game.leave(banner, 'graveyard');
  game.restrict({
    until: () => false,
    activate: (_inner: any, _player: number, holder: any) => (holder === elf ? 'no' : null),
  });
  rejected(game, 0, { type: 'cast', card: again.id }, 'insufficient_mana');
  game.restrictions = [];
  ok(game, 0, { type: 'cast', card: again.id });
});

test('a player may name the sources that pay, and a spell records what made its mana, a Treasure and mana in the pool included', () => {
  const game = newGame();
  const [forest] = lands(game, 0, 'Forest', 1);
  const treasure = put(game, 0, 'Treasure', { token: true });
  const spell = hand(game, 0, costing('{1}'));
  rejected(game, 0, { type: 'cast', card: spell.id, mana: ['nothing'] }, 'insufficient_mana');
  rejected(game, 0, { type: 'cast', card: spell.id, mana: 'all' }, 'bad_action');
  ok(game, 0, { type: 'cast', card: spell.id, mana: [treasure.id] });
  assert.equal(forest.tapped, false, 'the Forest the engine would have chosen is left alone');
  assert.equal(onBf(game, treasure), false);
  assert.deepEqual(
    game.stack[0].manaSources.map((source: any) => [source.id, source.name, source.types.includes('Treasure')]),
    [[treasure.id, 'Treasure', true]],
  );
  settle(game);
  const rock = put(
    game,
    0,
    card({
      types: ['artifact'],
      activated: [
        {
          cost: { tap: true },
          mana: true,
          text: 'add',
          modes: [makeMode('Add {C}.', [], { op: 'mana', out: [['C']] })],
        },
      ],
    }),
  );
  ok(game, 0, { type: 'activate', permanent: rock.id, ability: 0 });
  const second = hand(game, 0, costing('{1}'));
  ok(game, 0, { type: 'cast', card: second.id, mana: ['pool:0'] });
  assert.deepEqual(
    game.stack[0].manaSources.map((source: any) => source.id),
    [rock.id],
    'mana in the pool remembers the permanent that made it',
  );
  assert.equal(forest.tapped, false);
  settle(game);
  const permanent = hand(game, 0, creature({ cost: parseCost('{1}'), manaCost: '{1}', mv: 1 }));
  ok(game, 0, { type: 'cast', card: permanent.id });
  settle(game);
  const entered = game.battlefield.find((x: any) => x.card === permanent);
  assert.deepEqual(entered.cast.manaSources[0].id, forest.id, 'the permanent a spell becomes keeps the record');
});

test('automatic payment uses mana abilities that add several mana of one colour, that cost mana or life, and keeps what is left over', () => {
  const game = newGame();
  const big = put(
    game,
    0,
    creature({ mana: [{ colors: ALL, amount: (inner: any, x: any) => inner.power(x), oneColor: true }] }),
  );
  ok(game, 0, { type: 'cast', card: hand(game, 0, costing('{U}')).id });
  assert.deepEqual(game.stack[0].spent, ['U']);
  assert.deepEqual(game.players[0].pool, [['U']], 'one activation added both, and the other mana stays in the pool');
  settle(game);
  game.players[0].pool = [];
  big.tapped = false;
  rejected(game, 0, { type: 'cast', card: hand(game, 0, costing('{U}{B}')).id }, 'insufficient_mana');
  game.players[0].hand = [];
  // "{1}, {T}: Add {U}{B}" through a hook of the permanent itself, paid for by a Forest.
  const vista = put(
    game,
    0,
    card({
      types: ['land'],
      h: {
        mana: (_inner: any, source: any, x: any) =>
          x === source && [{ colors: ['U'], cost: parseCost('{1}') }, { colors: ['B'] }],
      },
    }),
  );
  big.tapped = true;
  rejected(game, 0, { type: 'cast', card: hand(game, 0, costing('{U}{B}')).id }, 'insufficient_mana');
  const [forest] = lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: game.players[0].hand[0].id });
  assert.deepEqual(game.stack[0].spent, ['U', 'B'], 'the {1} the ability cost is not mana spent on the spell');
  assert.ok(forest.tapped && vista.tapped);
  assert.equal(game.players[0].stats.manaSpent, 4);
  settle(game);
  // "{T}, Pay 1 life: Add one mana of any colour", given by another permanent.
  const cave = put(game, 0, card({ types: ['land'], subtypes: ['Cave'] }));
  put(
    game,
    0,
    card({
      types: ['land'],
      h: {
        mana: (inner: any, source: any, x: any) =>
          x !== source && inner.subtypes(x).includes('Cave') && [{ colors: ALL, life: 1 }],
      },
    }),
  );
  const { life } = game.players[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, costing('{R}')).id });
  assert.ok(cave.tapped);
  assert.equal(game.players[0].life, life - 1);
});

test('the counters hook is told who puts the counters, and a permanent can keep its controller from losing red mana', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        counters: (_inner: any, source: any, _held: any, _kind: string, n: number, _cost: any, byPlayer: number) =>
          byPlayer === source.ctrl ? n + 1 : n,
      },
    }),
  );
  game.putCounters(bear, '+1/+1', 1);
  game.putCounters(bear, '+1/+1', 1, false, 1);
  assert.equal(bear.counters['+1/+1'], 3);
  const keeper = put(game, 0, card({ types: ['enchantment'], flags: ['keepRedMana'] }));
  game.players[0].pool = [['R'], ['G'], ['R', 'G']];
  step(game);
  step(game);
  until(game, x => x.step !== 'main1', 'the step to end');
  assert.deepEqual(game.players[0].pool, [['R']]);
  until(game, x => x.turn === 2, 'the next turn');
  assert.deepEqual(game.players[0].pool, [['R']], 'red mana outlasts the turn too');
  game.leave(keeper, 'graveyard');
  const now = game.step;
  until(game, x => x.step !== now, 'the next step');
  assert.deepEqual(game.players[0].pool, []);
});

test('mana for abilities can pay for abilities of cards in a hand or a graveyard, cycling and ninjutsu included', () => {
  const game = newGame();
  const robot = put(
    game,
    0,
    creature({
      mana: [{ colors: ['U'], only: (tags: string[]) => tags.includes('ability') && tags.includes('source:Robot') }],
    }),
  );
  const cycler = hand(game, 0, card({ types: ['artifact'], subtypes: ['Robot'], cycling: { cost: parseCost('{U}') } }));
  const other = hand(game, 0, card({ types: ['artifact'], cycling: { cost: parseCost('{U}') } }));
  const legal = game.legal(0);
  assert.deepEqual(
    legal.cycle.map((option: any) => option.card),
    [cycler.id],
    'only the Robot card may be cycled with that mana',
  );
  ok(game, 0, { type: 'cycle', card: cycler.id });
  assert.ok(robot.tapped);
  settle(game);
  robot.tapped = false;
  const buried = card({ types: ['creature'], subtypes: ['Robot'] });
  tokenDef(buried).zoneAbs = [
    { zone: 'graveyard', ab: { cost: { mana: parseCost('{U}'), card: 'exile' }, text: 'dig', modes: [lifeMode(2)] } },
  ];
  const dead = makeCardIn(game, 0, 'graveyard', buried);
  assert.ok(game.legal(0).activate.some((option: any) => option.permanent === dead.id));
  ok(game, 0, { type: 'activate', permanent: dead.id, ability: 0 });
  settle(game);
  assert.equal(game.players[0].life, 22);
  assert.equal(game.cardAbilityTag(other, 'cycling'), 'artifact ability source:artifact kind:cycling');
});

test("a spell's spent record is the mana spent to cast it: convoke is left out, and mana paid for an additional cost counts", () => {
  const game = newGame();
  put(game, 0, BEAR);
  lands(game, 0, 'Forest', 3);
  const convoked = hand(game, 0, instant({ cost: parseCost('{1}{G}'), manaCost: '{1}{G}', mv: 2, flags: ['convoke'] }));
  const heard = hear(game, 'manaSpent');
  ok(game, 0, { type: 'cast', card: convoked.id });
  assert.equal(game.stack[0].spent.length, 1, 'the creature tapped for convoke spent no mana');
  assert.equal(heard[0].n, 1);
  settle(game);
  const extra = hand(game, 0, instant({ cost: parseCost('{G}'), manaCost: '{G}', mv: 1, addCost: manaCost('{1}') }));
  ok(game, 0, { type: 'cast', card: extra.id });
  assert.deepEqual(game.stack[0].spent, ['G', 'G'], 'the {1} of the additional cost was spent to cast it');
});

// ------------------------------------------------------------------ zone changes

test('a card put into any zone is a new object, and a reference to the old one no longer finds it', () => {
  const game = newGame();
  const held = makeCardIn(game, 0, 'graveyard', BEAR);
  const ref = game.ref(held);
  assert.equal(ref.zone, 'graveyard');
  assert.equal(game.same(ref), true);
  game.move(held, 'hand');
  assert.equal(game.same(ref), false, 'it left the graveyard');
  game.discardCards(0, [held]);
  assert.equal(game.whereIs(held).name, 'graveyard');
  assert.equal(game.same(ref), false, 'back in the graveyard, it is another object');
  game.move(held, 'exile');
  held.counters = { stash: 1 };
  game.move(held, 'hand');
  assert.equal(held.counters, undefined, 'counters on a card in exile go away as it leaves');
});

test('every way into a graveyard asks the graveyard replacements, and tells them where from and whose it was', () => {
  const game = newGame('Island', 'Island');
  const told: any[] = [];
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        graveyard: (_game, _source, gone, _permanent, burial) => {
          told.push({ name: gone.name, ...burial, after: undefined });
          return gone.name === 'Island' ? 'exile' : undefined;
        },
      },
    }),
  );
  game.mill(1, 1);
  assert.deepEqual(told.at(-1), { name: 'Island', from: 'library', after: undefined });
  assert.equal(game.players[1].exile.length, 1, 'the milled card was exiled instead');
  const spell = hand(game, 0, instant());
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.equal(told.at(-1).ctrl, 0, 'a spell leaving the stack says who controlled it');
  assert.equal(told.at(-1).from, 'stack');
  lands(game, 0, 'Island', 2);
  const cycler = hand(game, 0, 'Airship Crash');
  const discarded = hear(game, 'discarded');
  ok(game, 0, { type: 'cycle', card: cycler.id });
  assert.equal(told.at(-1).name, 'Airship Crash', 'cycling discards through the same path');
  assert.equal(discarded.length, 1);
  assert.equal(discarded[0].cause, 0);
});

test('a hand-picked discard and a "Discard a card" cost both discard, with the player who caused it', () => {
  const game = newGame();
  const discarded = hear(game, 'discarded');
  const picked = hand(game, 1, BEAR);
  game.exec({ op: 'handPick', t: 0 }, { ...ctxOf(0), targets: ['P1'] });
  settle(game);
  assert.equal(discarded.length, 1);
  assert.deepEqual([discarded[0].card, discarded[0].player, discarded[0].cause], [picked, 1, 0]);
  assert.equal(game.players[1].stats.discarded, 1);
  assert.equal(game.turnLog.discarded[0].card, picked, 'the turn keeps the discard, as the card in the graveyard');
  lands(game, 0, 'Mountain', 2);
  const gecko = put(game, 0, 'Flamecache Gecko');
  const fodder = hand(game, 0, BEAR);
  ok(game, 0, { type: 'activate', permanent: gecko.id, ability: 0 });
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: [fodder.id] });
  }
  assert.equal(discarded.length, 2);
  assert.deepEqual([discarded[1].card, discarded[1].cause], [fodder, 0]);
});

test('cards and tokens put into exile at once are one event, each recorded with its controller then', () => {
  const game = newGame();
  const exiled = hear(game, 'exiled');
  const out = hear(game, 'leftExile');
  const mine = put(game, 0, BEAR);
  const theirs = put(game, 1, BEAR);
  const token = put(game, 1, BEAR);
  token.token = true;
  game.gainControl(theirs, 0);
  for (const permanent of [mine, theirs, token]) {
    game.leave(permanent, 'exile');
  }
  game.putIntoExile(0);
  assert.equal(exiled.length, 1, 'one event for the batch, whoever owns the cards');
  assert.deepEqual(
    exiled[0].records.map((record: any) => [record.player, record.ctrl, record.creature, !!record.token]),
    [
      [1, 1, true, true],
      [0, 0, true, false],
      [1, 0, true, false],
    ],
  );
  assert.deepEqual(exiled[0].cards, [mine.card, theirs.card]);
  game.move(mine.card, 'hand');
  game.putIntoExile(0);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].cards, [mine.card]);
});

test('the turn records lands by where they were played from, permanents turned face up, and bending', () => {
  const game = newGame();
  const land = hand(game, 0, 'Forest');
  ok(game, 0, { type: 'play_land', card: land.id });
  assert.deepEqual(game.turnLog.lands, [{ player: 0, card: land, from: 'hand' }]);
  const hidden = game.enter(makeCardIn(game, 0, 'hand', BEAR), 0, { face: FACE_DOWN });
  assert.equal(game.turnLog.entered.at(-1).face, FACE_DOWN);
  turnUp(game, hidden);
  assert.deepEqual(game.turnLog.turnedUp, [{ player: 0, perm: hidden.id }]);
  airbent(game, 0);
  assert.equal(game.players[0].stats.airbent, 1);
});

test('a choice made as a permanent enters is asked however it enters, with what the spell was', () => {
  const asked: any[] = [];
  const chooser = creature({
    h: {
      asEnters: (game: any, ctrl: number, enter: any, info: any) => {
        asked.push(info);
        game.choose(ctrl, 'Pick.', [{ id: 'a', label: 'a' }], 1, 1, () =>
          enter({ note: 'a', counters: { '+1/+1': 1 } }),
        );
      },
    },
  });
  const game = newGame('Forest');
  const reborn = makeCardIn(game, 0, 'graveyard', chooser);
  game.putIntoGraveyard(0);
  assert.equal(game.take(reborn) && game.enter(reborn, 0, { counters: { '+1/+1': 1 } }), undefined, 'still asking');
  ok(game, 0, { type: 'choose', ids: ['a'] });
  const permanent = game.battlefield.find((each: any) => each.card === reborn);
  assert.equal(permanent.note, 'a');
  assert.equal(permanent.counters['+1/+1'], 2, "its own counters and the effect's are added together");
  assert.equal(asked[0].from, 'graveyard');
  const cast = hand(game, 0, chooser);
  ok(game, 0, { type: 'cast', card: cast.id });
  until(game, x => x.pending?.kind === 'choose', 'the question');
  assert.equal(asked[1].item.card, cast);
});

test('two cards meld into the back of both, whose mana value is their total, and leave together', () => {
  const game = newGame('Forest');
  const fang = put(game, 0, "Fang, Fearless l'Cie");
  const vanille = put(game, 0, "Vanille, Cheerful l'Cie");
  const melded = meld(game, [fang, vanille], 'Ragnarok, Divine Deliverance', 0)!;
  assert.equal(game.defOf(melded).name, 'Ragnarok, Divine Deliverance');
  assert.equal(game.defOf(melded).mv, 7);
  assert.equal(CARDS['Ragnarok, Divine Deliverance'], undefined, 'the back is no card of its own');
  game.leave(melded, 'hand');
  assert.deepEqual(
    [...game.players[0].hand]
      .slice(-2)
      .map((each: any) => each.name)
      .sort(),
    ["Fang, Fearless l'Cie", "Vanille, Cheerful l'Cie"],
  );
});

// ------------------------------------------------------------------ one price for every spell

test('a spell an effect casts pays the same price: X is 0 when free, increases apply, and its terms are kept', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  // Every spell costs {1} more.
  put(game, 1, card({ types: ['enchantment'], h: { tax: () => 1 } }));
  const green = makeCardIn(game, 0, 'graveyard', instant({ cost: parseCost('{G}'), manaCost: '{G}', colors: ['G'] }));
  assert.equal(game.canCastNow(0, green, { pay: true }), false, 'red mana does not pay {G}');
  assert.equal(game.canCastNow(0, green, { pay: true, any: true }), true, 'mana of any type can be spent');
  game.players[0].hand.splice(0);
  assert.equal(game.canCastNow(0, green, { add: discardCost(1) }), false, 'an added discard needs a card in hand');
  // Free, from the graveyard, exiled as it leaves the stack: X is 0, and the tax is still paid.
  const big = makeCardIn(game, 0, 'graveyard', instant({ cost: parseCost('{X}'), manaCost: '{X}' }));
  assert.equal(game.castFree(0, big, { exileAfter: true }), true);
  assert.equal(game.stack.at(-1).x, 0);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 1, 'the tax is paid');
  settle(game);
  assert.equal(game.players[0].exile.includes(big), true);
  // Paid for, put on the bottom of its owner's library as it leaves the stack.
  const paid = makeCardIn(game, 0, 'exile', instant({ cost: parseCost('{1}'), manaCost: '{1}' }));
  game.castFree(0, paid, { pay: true, bottom: true });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 3, '{1} and the tax');
  settle(game);
  assert.equal(game.players[0].library.at(-1), paid);
  // A copy leaves the card where it is and ceases to exist as it leaves the stack.
  const copy = game.newCard(paid.name, 0);
  put(game, 1, card({ types: ['enchantment'], h: { tax: () => -2 } }));
  game.castFree(0, copy, { copy: true });
  settle(game);
  assert.equal(game.whereIs(copy), undefined);
  assert.equal(game.turnLog.cast.length, 3, 'each is a spell cast');
});

test('a spell cast as an effect resolves can be stopped, and the effect then does what it does otherwise', () => {
  const game = newGame();
  const aimed = instant({ modes: [makeMode('Gain 1.', [{ zone: 'player' }], { op: 'life', n: 1 })] });
  const spell = makeCardIn(game, 0, 'graveyard', aimed);
  let otherwise = 0;
  const count = () => {
    otherwise += 1;
  };
  assert.equal(game.castFree(0, spell, { otherwise: count }), true);
  const { decision } = game.view(0);
  assert.equal(decision.answerWith, 'choose_targets');
  assert.equal(typeof decision.cancel, 'string');
  assert.equal(otherwise, 0);
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [], cancel: true });
  assert.equal(game.pending, null);
  assert.equal(otherwise, 1, 'stopping the cast is not casting it');
  assert.equal(game.players[0].graveyard.includes(spell), true);
  assert.equal(game.stack.length, 0);
  // A card that cannot be cast this way at all goes the same way, at once.
  const land = makeCardIn(game, 0, 'exile', 'Forest');
  assert.equal(game.castFree(0, land, { otherwise: count }), false);
  assert.equal(otherwise, 2);
});

test('casting from among cards counts only the spells that are cast toward the total', () => {
  const game = newGame();
  const aimed = instant({ mv: 2, modes: [makeMode('Gain 1.', [{ zone: 'player' }], { op: 'life', n: 1 })] });
  const stopped = makeCardIn(game, 0, 'exile', aimed);
  const other = makeCardIn(game, 0, 'exile', instant({ mv: 3 }));
  game.castAmong(0, [stopped, other], { total: 3 });
  ok(game, 0, { type: 'choose', ids: [stopped.id] });
  ok(game, 0, { type: 'choose_targets', cancel: true });
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [other.id],
    'the total is still 3',
  );
  ok(game, 0, { type: 'choose', ids: [other.id] });
  assert.equal(game.stack.length, 1);
});

test('a card whose ability is activated from a graveyard is what chooses its target, then and as it resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const buried = card({ types: ['creature'], colors: ['R'] });
  const hit = makeMode('Hit.', [{ zone: 'bf', filter: { types: ['creature'] } }], { op: 'damage', n: 1, t: 0 });
  tokenDef(buried).zoneAbs = [
    { zone: 'graveyard', ab: { cost: { mana: parseCost('{R}'), card: 'exile' }, text: 'hit', modes: [hit] } },
  ];
  const dead = makeCardIn(game, 0, 'graveyard', buried);
  put(game, 1, creature({ keywords: ['protection from red'] }));
  const plain = put(game, 1, creature({ toughness: 4 }));
  const [offer] = game.view(0).decision.activate.filter((option: any) => option.permanent === dead.id);
  assert.deepEqual(offer.modes[0].targets[0].candidates, [plain.id]);
  ok(game, 0, { type: 'activate', permanent: dead.id, targets: [plain.id] });
  plain.mods.push({ p: 0, t: 0, kws: ['protection from red'] });
  settle(game);
  assert.equal(plain.damage, 0);
  assert.ok(game.log.some((entry: any) => entry.text?.includes('no legal targets left')));
});

test('choosing new targets may leave a target that is no longer legal as it was', () => {
  const game = newGame();
  const slot = { zone: 'bf' as const, filter: { types: ['creature'] } };
  const twice = instant({ modes: [makeMode('Tap two.', [slot, slot], { op: 'tap', t: 0 }, { op: 'tap', t: 1 })] });
  const [first, second, third] = [0, 1, 2].map(() => put(game, 1, creature()));
  ok(game, 0, { type: 'cast', card: hand(game, 0, twice).id, targets: [first.id, second.id] });
  first.mods.push({ p: 0, t: 0, kws: ['shroud'] });
  const item = game.stack.at(-1);
  game.retarget(item, 0);
  ok(game, 0, { type: 'choose_targets', targets: [first.id, third.id] });
  assert.deepEqual(item.targets, [first.id, third.id]);
  settle(game);
  assert.deepEqual([first.tapped, second.tapped, third.tapped], [false, false, true]);
});

test('a search names what it finds only when it reveals it, and a search for "a card" has to find one', () => {
  const game = newGame();
  const wanted = makeCardIn(game, 0, 'library', BEAR);
  const found: any[] = [];
  search(
    game,
    0,
    'a creature card',
    cardDef => cardDef.types.includes('creature'),
    each => found.push(each),
  );
  assert.equal(game.pending.min, 0, 'a search for a quality may find nothing');
  ok(game, 0, { type: 'choose', ids: [wanted.id] });
  assert.deepEqual(found, [wanted]);
  assert.match(game.log.at(-1).text, /finds a card\./);
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes(BEAR)),
    false,
  );
  const shown = makeCardIn(game, 0, 'library', BEAR);
  searchRevealed(
    game,
    0,
    'a card',
    () => true,
    each => found.push(each),
  );
  assert.equal(game.pending.min, 1, 'CR 701.23b: "a card" states no quality');
  ok(game, 0, { type: 'choose', ids: [shown.id] });
  assert.ok(game.log.some((entry: any) => entry.text?.endsWith(`finds ${BEAR}.`)));
});

test('a cost hook changes a spell by its target: more mana, a coloured symbol off, or life', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  // {R}{R}, and one {R} less when it targets its caster; {2} more when it targets the opponent.
  const choosy = instant({
    cost: parseCost('{R}{R}'),
    manaCost: '{R}{R}',
    colors: ['R'],
    modes: [makeMode('Gain 1.', [{ zone: 'player' }], { op: 'life', n: 1 })],
    h: {
      cost: (_game, source, playerIndex, _cardDef, ctx) => {
        assert.equal(source, undefined, "the spell's own hook has no source");
        if (ctx.targets[0] === `P${playerIndex}`) {
          return { removePips: ['R'] };
        }
        return ctx.targets[0] ? { generic: 2 } : undefined;
      },
    },
  });
  const first = hand(game, 0, choosy);
  const listed = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  assert.equal(listed.cost, '{R}', 'the cost shown is the first one the player can pay');
  rejected(game, 0, { type: 'cast', card: first.id, targets: ['P1'] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: first.id, targets: ['P0'] });
  settle(game);
  // A permanent's hook: spells its controller's opponents cast that target it cost 3 life more.
  const guarded = put(
    game,
    0,
    creature({
      h: {
        cost: (_game, source, playerIndex, _cardDef, ctx) =>
          source && playerIndex !== source.ctrl && ctx.targets.includes(source.id) ? { life: 3 } : undefined,
      },
    }),
  );
  const bolt = instant({ modes: [makeMode('Hit.', [battlefield('creature')], { op: 'damage', t: 0, n: 1 })] });
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  ok(game, 1, { type: 'cast', card: hand(game, 1, bolt).id, targets: [guarded.id] });
  assert.equal(game.players[1].life, 17);
});

test('a permission for every player can change the others they have, and each is listed by number', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  const pricey = instant({ cost: parseCost('{5}'), manaCost: '{5}' });
  const buried = makeCardIn(game, 0, 'graveyard', pricey);
  const kept = hand(game, 0, pricey);
  // One permanent lets its controller cast that card from the graveyard; another makes every permission free.
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { permit: inner => [{ c: buried, zone: inner.players[0].graveyard }] } }),
  );
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        permitAll: (_inner, _source, _playerIndex, others) =>
          others.map((held: any) => ({ ...held, cost: undefined, free: true })),
      },
    }),
  );
  const listings = game.view(0).decision.cast.filter((entry: any) => entry.card === buried.id);
  assert.deepEqual(
    listings.map((entry: any) => entry.permit),
    [1],
    'only the free permission can be paid for',
  );
  assert.equal(
    game.view(0).decision.cast.some((entry: any) => entry.card === kept.id),
    false,
  );
  ok(game, 0, { type: 'cast', card: buried.id, permit: 1 });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 0, 'nothing was paid');
});

test("an ability's cost is changed in order: increases, then reductions that see them, X and the targets", () => {
  const game = newGame();
  const seen: any[] = [];
  // Not the Forests' mana abilities, which a tax on every activated ability would reach too.
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: { abilityTax: (_inner, _source, _player, _holder, each) => (each.mana ? 0 : 2) },
    }),
  );
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        abilityTax: (_inner, _source, _playerIndex, _holder, _ability, info) => {
          seen.push(info);
          return info.targets[0] ? -info.soFar.generic : 0;
        },
      },
    }),
  );
  const aimed = {
    cost: { mana: parseCost('{1}') },
    text: '{1}: aimed',
    modes: [makeMode('Hit.', [battlefield('creature')], { op: 'damage', t: 0, n: 1 })],
  };
  const source = put(game, 0, card({ types: ['artifact'], activated: [aimed] }));
  const bear = put(game, 0, BEAR);
  assert.deepEqual(game.abilityCost(0, aimed, source), { generic: 3, pips: [] }, 'no target: {1} and {2} more');
  assert.equal(game.abilityCost(0, aimed, source, 0, [bear.id]).generic, 0, 'the reduction sees the increase');
  assert.equal(seen.at(-1).soFar.generic, 3);
  // With no mana at all, the ability is still listed, since one target makes it free.
  assert.equal(
    game.view(0).decision.activate.some((entry: any) => entry.permanent === source.id),
    true,
  );
  // A cost other than mana can define X: here only X = 2 can be paid. The mana pays the {2} more.
  lands(game, 0, 'Forest', 2);
  const sized = {
    cost: {
      extra: {
        definesX: true,
        can: (_inner: any, _held: any, _player: number, x?: number) => x === undefined || x === 2,
        pay: (_inner: any, _held: any, _player: number, _paid: any, next: () => void) => next(),
      },
    },
    text: 'sized',
    modes: [lifeMode(1)],
  };
  const scale = put(game, 0, card({ types: ['artifact'], activated: [sized] }));
  const entry = game.view(0).decision.activate.find((option: any) => option.permanent === scale.id);
  assert.equal(typeof entry.x, 'string');
  rejected(game, 0, { type: 'activate', permanent: scale.id, ability: 0, x: 1 }, 'cannot_pay');
  ok(game, 0, { type: 'activate', permanent: scale.id, ability: 0, x: 2 });
});

test("a spell's mana value on the stack counts its X, for restricted mana and the turn's record", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  game.exec({ op: 'mana', out: [['R'], ['R']], only: (tags: string[]) => tags.includes('mv3') }, ctxOf(0));
  const big = hand(game, 0, instant({ cost: parseCost('{X}{R}'), manaCost: '{X}{R}', colors: ['R'], mv: 1 }));
  rejected(game, 0, { type: 'cast', card: big.id, x: 1 }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: big.id, x: 2 });
  assert.equal(game.turnLog.cast.at(-1).mv, 3);
});

// ------------------------------------------------------------------ target counts worked out as a spell or ability is put on the stack

test('a spell or ability whose slots follow X or the candidates gets them as it is cast or activated', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const bears = [put(game, 1, BEAR), put(game, 1, BEAR), put(game, 1, BEAR)];
  const tapping = {
    ...makeMode(
      'Tap X target creatures.',
      [battlefield('creature')],
      fn((inner, ctx) => {
        for (const id of ctx.targets) {
          if (id) {
            inner.tap(inner.perm(id));
          }
        }
      }),
    ),
    slots: (_inner: any, _self: any, _ctrl: number, _event: any, x?: number) => x ?? 0,
    slotsFromX: true,
  };
  const wave = hand(game, 0, instant({ cost: parseCost('{X}'), manaCost: '{X}', mv: 0, modes: [tapping] }));
  // Before X is chosen the spell is listed with the most slots any X could fill, and marked so.
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === wave.id);
  assert.equal(option.modes[0].slotsFromX, true);
  assert.equal(option.modes[0].targets.length, 3);
  rejected(game, 0, { type: 'cast', card: wave.id, x: 1, targets: [bears[0].id, bears[1].id] }, 'illegal_target');
  rejected(game, 0, { type: 'cast', card: wave.id, x: 2, targets: [bears[0].id, bears[0].id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: wave.id, x: 2, targets: [bears[0].id, bears[2].id] });
  settle(game);
  assert.deepEqual(
    bears.map(bear => bear.tapped),
    [true, false, true],
  );
  // 'candidates': one optional slot for each different thing it could target, with no fixed limit.
  const many = Array.from({ length: 8 }, () => put(game, 0, BEAR));
  const every = {
    ...makeMode(
      'Any number of target creatures you control gain 1 life each.',
      [battlefield('creature you control', { optional: true })],
      fn((inner, ctx) => inner.life(ctx.ctrl, ctx.targets.filter(Boolean).length)),
    ),
    slots: 'candidates' as const,
  };
  const source = put(game, 0, card({ types: ['artifact'], activated: [{ cost: {}, text: 'every', modes: [every] }] }));
  const entry = game.view(0).decision.activate.find((option2: any) => option2.permanent === source.id);
  assert.equal(entry.modes[0].targets.length, 8, 'more than anyNumber would offer');
  const before = game.players[0].life;
  ok(game, 0, { type: 'activate', permanent: source.id, ability: 0, targets: many.map(bear => bear.id) });
  settle(game);
  assert.equal(game.players[0].life, before + 8);
  // A divided amount the game counts is shown as its total: here the lands its controller has.
  const [view] = game.modeViews([{ ...lifeMode(1), targets: [], divide: 'lands' }], 0);
  assert.equal(view.total, 3);
});

// ------------------------------------------------------------------ copying and retargeting on the stack

test('activated and triggered abilities on the stack can be copied, and their targets changed', () => {
  const game = newGame();
  const triggered = hear(game, 'abilityTriggered');
  const activated = hear(game, 'activated');
  const hurt = makeMode('Deal 1 damage to any target.', [{ zone: 'any' }], { op: 'damage', n: 1, t: 0 });
  const pinger = put(game, 0, card({ types: ['artifact'], activated: [{ cost: {}, text: 'ping', modes: [hurt] }] }));
  ok(game, 0, { type: 'activate', permanent: pinger.id, ability: 0, targets: ['P1'] });
  const item = game.stack.at(-1);
  assert.equal(item.abilityKind, 'activated');
  assert.equal(activated.at(-1).item, item);
  // The copy keeps the source and asks for new targets; it raises no event of its own.
  const copy = game.copyItem(item, 0);
  assert.equal(copy.source, pinger.id);
  assert.equal(copy.copy, true);
  ok(game, 0, { type: 'choose_targets', targets: ['P0'] });
  assert.deepEqual(copy.targets, ['P0']);
  assert.equal(activated.length, 1);
  // Changing the single target of the original: an illegal or unchanged answer keeps it.
  game.retarget(item, 1, { single: true });
  assert.equal(game.pending.player, 1);
  assert.equal(game.pending.data.modes[0].targets[0].candidates.includes('P1'), false);
  ok(game, 1, { type: 'choose_targets', targets: ['nothing'] });
  assert.deepEqual(item.targets, ['P1']);
  game.retarget(item, 1, { single: true });
  ok(game, 1, { type: 'choose_targets', targets: ['P0'] });
  assert.deepEqual(item.targets, ['P0']);
  settle(game);
  assert.equal(game.players[0].life, 18);
  // An ability that can't be copied is refused, and a triggered one says how it got on the stack.
  assert.equal(game.copyItem({ ...item, uncopiable: true }, 0), undefined);
  put(
    game,
    0,
    card({ types: ['enchantment'], triggers: [{ on: 'gainLife', modes: [lifeMode(0)], when: () => true }] }),
  );
  game.life(0, 1);
  settle(game);
  assert.equal(triggered.at(-1).on, 'gainLife');
  assert.equal(triggered.at(-1).item.abilityKind, 'triggered');
});

// ------------------------------------------------------------------ ward, hexproof and protection

test('each ward triggers on its own, ward may cost life, and hooks can switch off hexproof and ward', () => {
  const game = newGame();
  const green = instant({ colors: ['G'], modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 1, t: 0 })] });
  const lifeWard = { text: 'Pay 2 life', pay: (inner: any, who: number) => inner.payLife(who, 2) };
  const warded = put(game, 1, creature({ ward: 1 }));
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: { boost: (_inner, source, other) => other.ctrl === source.ctrl && { ward: 1, wardAlt: lifeWard } },
    }),
  );
  assert.equal(game.ward(warded).length, 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, green).id, targets: [warded.id] });
  assert.equal(game.stack.filter((item: any) => /ward trigger/.test(item.name)).length, 3);
  game.stack.length = 0;
  // Targeting a player is announced too.
  const aimed = hear(game, 'playerTargeted');
  ok(game, 0, { type: 'cast', card: hand(game, 0, green).id, targets: ['P1'] });
  assert.equal(aimed.at(-1).player, 1);
  game.stack.length = 0;
  // Hexproof ignored, and ward switched off, for the opponents of whoever holds the rule.
  const hidden = put(game, 1, creature({ keywords: ['hexproof'] }));
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(hidden.id), false);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        ignoreHexproof: (_inner, source, _chooser, other) => other.ctrl !== source.ctrl,
        noWard: (_inner, source, other) => other.ctrl !== source.ctrl,
      },
    }),
  );
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(hidden.id), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, green).id, targets: [warded.id] });
  assert.equal(game.stack.length, 1, 'no ward trigger');
  game.stack.length = 0;
  // Protection from a player: nothing that player controls targets it, blocks it or damages it.
  const shielded = put(game, 1, creature({ keywords: ['protection from player:P0'] }));
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(shielded.id), false);
  assert.equal(game.candidates({ zone: 'bf' }, 1).includes(shielded.id), true);
  game.damagePerm(shielded, 2, new Set(), 0, tokenDef(green));
  assert.equal(shielded.damage, 0);
  assert.match(game.blockProblem(put(game, 0, BEAR), shielded), /protection/);
  // Counters put on a player can be replaced, as those on a permanent can.
  put(game, 1, card({ types: ['enchantment'], h: { playerCounters: (_inner, _source, _who, _kind, n) => n * 2 } }));
  game.poison(0, 2);
  assert.equal(game.players[0].poison, 4);
});

test('borrowed abilities may each be limited to once a turn, and an exhaust cost may define X', () => {
  const game = newGame();
  const lender = card({ types: ['artifact'], activated: [{ cost: {}, text: 'lend', modes: [lifeMode(1)] }] });
  const borrower = put(
    game,
    0,
    card({
      types: ['artifact'],
      h: {
        abilitiesOf: (_inner, source, permanent) =>
          permanent === source ? { names: [lender], once: true } : undefined,
      },
    }),
  );
  const index = game.abilities(borrower).findIndex((each: any) => each.text === 'lend');
  ok(game, 0, { type: 'activate', permanent: borrower.id, ability: index });
  settle(game);
  rejected(game, 0, { type: 'activate', permanent: borrower.id, ability: index });
  // An exhaust ability keeps a cost that defines X, and says it is an exhaust ability.
  const sized = {
    definesX: true,
    can: (_inner: any, _held: any, _player: number, x?: number) => x === undefined || x === 2,
    pay: (_inner: any, _held: any, _player: number, _paid: any, next: () => void) => next(),
  };
  const engine = card({ types: ['artifact'], activated: [] });
  exhaust(def(engine), 'Exhaust — sized', { extra: sized }, lifeMode(1));
  assert.equal(def(engine).activated[0].kind, 'exhaust');
  const permanent = put(game, 0, engine);
  rejected(game, 0, { type: 'activate', permanent: permanent.id, ability: 0, x: 1 }, 'cannot_pay');
  ok(game, 0, { type: 'activate', permanent: permanent.id, ability: 0, x: 2 });
});

test('every token is made by createTokens, whose replacements apply once each and in the order its player picks', () => {
  const game = newGame();
  const doubler = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokens: (_game, source, player, specs) =>
          player === source.ctrl ? specs.map(spec => ({ ...spec, n: spec.n * 2 })) : undefined,
      },
    }),
  );
  const extra = creature();
  const adder = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokens: (_game, source, player, specs) =>
          player === source.ctrl ? [...specs, { name: extra, n: 1 }] : undefined,
      },
    }),
  );
  const count = (name: string) =>
    game.battlefield.filter((other: any) => other.token && other.card.name === name).length;
  // Doubling first and adding second makes 3; the other order makes 4, so the player is asked.
  game.exec({ op: 'token', token: BEAR, n: 1 }, ctxOf(0));
  assert.equal(game.pending?.kind, 'choose');
  ok(game, 0, { type: 'choose', ids: [doubler.id] });
  assert.equal(count(BEAR), 2);
  assert.equal(count(extra), 1, 'the added token joins the event after the doubling');
  // The opponent's tokens are not theirs to replace.
  game.exec({ op: 'token', token: BEAR, n: 1 }, ctxOf(1));
  assert.equal(game.pending, null);
  assert.equal(count(BEAR), 3);
  game.leave(adder, 'graveyard');
  // A copy goes through the same replacements, and copyToken hands back the first token made.
  const copied = game.copyToken(doubler, 0);
  assert.equal(copied.token, true);
  assert.equal(game.battlefield.filter((other: any) => other.token && other.card.name === doubler.card.name).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 2, 'each event is counted once');
});

test('a token that waits on a replacement choice still reaches the effect that made it, every copy of it', () => {
  const game = newGame();
  const doubler = put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokens: (_game, source, player, specs) =>
          player === source.ctrl ? specs.map(spec => ({ ...spec, n: spec.n * 2 })) : undefined,
      },
    }),
  );
  const extra = creature();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokens: (_game, source, player, specs) =>
          player === source.ctrl ? [...specs, { name: extra, n: 1 }] : undefined,
      },
    }),
  );
  const tagged: any[] = [];
  const first = game.copyToken(BEAR, 0, {}, (token: any) => tagged.push(token));
  assert.equal(first, undefined, 'nothing has entered while the order is being chosen');
  assert.equal(game.pending?.kind, 'choose');
  ok(game, 0, { type: 'choose', ids: [doubler.id] });
  assert.equal(tagged.length, 2, 'both Bears the doubler made were handed to the effect');
  assert.equal(
    tagged.every((token: any) => token.card.name === BEAR),
    true,
  );
});

test('an optional token replacement asks its controller, and "the first time each turn" is spent either way', () => {
  const game = newGame();
  const model = put(game, 0, BEAR);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        tokensMay: 'Copy the model instead?',
        tokens: (inner, source, player, specs) =>
          player === source.ctrl && !inner.players[player].stats.tokenEvents
            ? [{ copyOf: model, n: specs.length }]
            : undefined,
      },
    }),
  );
  const tokens = () => game.battlefield.filter((other: any) => other.token);
  const asked = game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(asked.length, 0, 'nothing is made before the question is answered');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  assert.equal(asked.length, 1, 'the list fills once it is answered');
  assert.equal(game.defOf(asked[0]).name, 'Treasure');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(game.pending, null, 'the first token event of the turn has passed');
  assert.equal(tokens().length, 2);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(tokens().at(-1).card.name, BEAR, 'the copy is made in place of the Treasure');
});

test('no source file puts a token onto the battlefield except through createTokens', async () => {
  const { readdirSync, readFileSync } = await import('node:fs');
  const root = new URL('../src/', import.meta.url);
  const files = readdirSync(root, { recursive: true }).filter((file: any) => String(file).endsWith('.ts'));
  const direct = /\benter(?:All)?\((?:(?!\);).)*?token: true/gs;
  for (const file of files) {
    const text = readFileSync(new URL(String(file), root), 'utf8');
    const found = text.match(direct)?.length ?? 0;
    assert.equal(found, 0, `${file} creates a token with enter()`);
  }
});

test('a named token nothing defines is compiled from the downloaded token data, and creature tokens are not', () => {
  const blood = def('Blood');
  assert.equal(blood.token, true);
  assert.deepEqual(blood.types, ['artifact']);
  assert.equal(blood.activated.length, 1, 'its ability comes from the token data, not from the source');
  assert.equal(def('Spirit'), undefined, 'a creature token name is shared by tokens that differ');
  const game = newGame();
  game.createTokens(0, [{ name: 'Blood', n: 1 }]);
  assert.equal(game.battlefield.filter((other: any) => game.defOf(other).name === 'Blood').length, 1);
});

test('scry puts the cards chosen on the bottom and keeps the others on top', () => {
  const game = newGame();
  const top = makeCardIn(game, 0, 'library', BEAR);
  const second = makeCardIn(game, 0, 'library', BEAR);
  game.exec({ op: 'scry', n: 2 }, ctxOf(0));
  ok(game, 0, { type: 'choose', ids: [second.id] });
  assert.equal(game.players[0].library[0], top);
  assert.equal(game.players[0].library.at(-1), second);
  assert.equal(game.players[0].stats.scried, 1);
});

test('an effect of a permanent’s own that says it loses all abilities, and one that lasts while a counter stays', () => {
  const game = newGame();
  const sky = put(game, 0, 'Leonin Skyhunter');
  assert.equal(game.kws(sky).has('flying'), true);
  sky.perma = [{ p: 0, t: 0, kws: [], blank: true, whileCounter: 'stun' }];
  assert.equal(game.kws(sky).has('flying'), true, 'no counter, no effect');
  sky.counters.stun = 1;
  assert.equal(game.kws(sky).has('flying'), false);
  sky.counters.stun = 0;
  assert.equal(game.kws(sky).has('flying'), true);
  // CR 305.7: a blank land whose subtypes are set taps for the mana of its new basic land types.
  const [land] = lands(game, 0, 'Forest', 1);
  land.perma = [{ p: 0, t: 0, kws: [], blank: true, subs: ['Island'] }];
  assert.deepEqual(
    game
      .sources(0, [])
      .filter((unit: any) => unit.perm === land)
      .map((unit: any) => unit.colors),
    [['U']],
  );
});

test('a filter tells basic permanents from nonbasic ones, and a permanent an effect makes a land counts as one', () => {
  assert.deepEqual(parseFilter('basic land you control'), { ctrl: 'you', basic: true, types: ['land'] });
  assert.deepEqual(parseFilter('nonbasic land'), { basic: false, types: ['land'] });
  const game = newGame();
  const [forest] = lands(game, 0, 'Forest', 1);
  const caves = put(game, 0, 'Bloodfell Caves');
  assert.equal(game.matches(parseFilter('basic land'), forest, 0), true);
  assert.equal(game.matches(parseFilter('basic land'), caves, 0), false);
  assert.equal(game.matches(parseFilter('nonbasic land'), caves, 0), true);
  const bear = put(game, 0, 'Savannah Lions');
  bear.mods.push({ p: 0, t: 0, kws: [], add: ['land'] });
  assert.equal(game.lands(0).includes(bear), true);
});

test('CR 605.1a: every untargeted ability that only adds mana is a mana ability, and payment uses those with {T}', () => {
  const unit = (text: string) => def(quotedDef(text)!).mana[0];
  const compiled = (text: string) => def(quotedDef(text)!).activated[0];
  assert.equal(unit('{T}: Add {C}{C}.').amount?.(null, null), 2, 'one tap, two mana');
  assert.deepEqual(unit('{1}, {T}: Add one mana of any color.').cost, { generic: 1, pips: [] });
  assert.equal(unit('{T}, Sacrifice this creature: Add {B}.').sac, true);
  assert.equal(unit('{T}, Pay 2 life: Add {R}.').life, 2);
  const one = unit('{T}: Add two mana of any one color.');
  assert.deepEqual([one.amount?.(null, null), one.oneColor], [2, true]);
  assert.equal(compiled('{T}: Add {R}{G}.').mana, true, 'two colours from one tap are not one unit');
  assert.equal(compiled('{1}: Add {C}.').mana, true, 'no {T} in its cost');
  assert.equal(compiled('−1: Add {R}.').mana, undefined, 'a loyalty ability uses the stack');
  // A filter pays for a colour the lands cannot make, with a land paying its {1}.
  const game = newGame();
  const filter = put(game, 0, quotedDef('{1}, {T}: Add one mana of any color.')!);
  filter.sick = false;
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Aegis Turtle').id });
  assert.equal(filter.tapped, true);
  // "Add two mana of any one color" outside a unit asks for the colour.
  game.exec(
    {
      op: 'mana',
      out: [
        ['W', 'U', 'B', 'R', 'G'],
        ['W', 'U', 'B', 'R', 'G'],
      ],
      oneColor: true,
    },
    ctxOf(0),
  );
  ok(game, 0, { type: 'choose', ids: ['G'] });
  assert.deepEqual(game.players[0].pool.slice(-2), [['G'], ['G']]);
});

test('an effect that gives a permanent an ability in quotation marks: its triggers, keywords and activated abilities', () => {
  const game = newGame();
  const lions = put(game, 0, 'Savannah Lions');
  const dies = quotedDef('When this creature dies, draw a card')!;
  const attacks = quotedDef('This creature attacks each combat if able.')!;
  assert.equal(quotedDef('This is not an ability anyone can read.'), undefined);
  lions.mods.push({ p: 0, t: 0, kws: [], gains: [dies, attacks] });
  assert.equal(game.kws(lions).has('must attack'), true);
  const before = game.players[0].hand.length;
  game.leave(lions, 'graveyard');
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the trigger');
  assert.equal(game.players[0].hand.length, before + 1);
  const niko = put(game, 0, 'Savannah Lions');
  niko.perma = [{ p: 0, t: 0, kws: [], gains: ['Niko, Light of Hope'] }];
  assert.equal(game.abilities(niko).length, def('Niko, Light of Hope').activated.length);
});

test('a permanent’s spellKws hook gives its controller’s spells keywords as they resolve, and nobody else’s', () => {
  const game = newGame('Mountain', 'Mountain');
  put(game, 0, 'Heartflame Duelist // Heartflame Slash');
  lands(game, 1, 'Mountain', 3);
  const slash = hand(game, 1, 'Heartflame Duelist // Heartflame Slash');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  ok(game, 1, { type: 'cast', card: slash.id, face: 'Heartflame Slash', targets: ['P0'] });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the spell');
  assert.equal(game.players[0].life, 17);
  assert.equal(game.players[1].life, 20, 'the opponent’s spell has no lifelink');
});

// ------------------------------------------------------------------ damage, its sources and its replacements

test('damage names its source, as it last existed once the source has left the battlefield', () => {
  const game = newGame();
  const heard = hear(game, 'damage');
  const bear = put(game, 0, BEAR);
  const victim = put(game, 1, creature({ toughness: 5 }));
  game.damagePerm(victim, 1, new Set(), 0, bear);
  assert.equal(heard[0].srcId, bear.id);
  assert.equal(game.byCreature(heard[0]), true);
  assert.deepEqual(victim.hurtBy, [bear.id]);
  game.leave(bear, 'graveyard');
  game.damagePerm(victim, 1, new Set(), 0, game.lki(bear.id));
  assert.equal(heard[1].src, undefined);
  assert.equal(heard[1].srcId, bear.id, 'the creature that has left still names itself');
  assert.equal(game.byCreature(heard[1]), true, 'and it was a creature when it left');
});

test('a damage hook may send damage elsewhere, and the hooks not yet applied are asked about it there', () => {
  const game = newGame();
  const wall = put(game, 0, creature({ toughness: 9 }));
  const redirect = card({
    types: ['enchantment'],
    h: { damage: (_game, source, hit) => (hit.player === source.ctrl ? { redirect: wall } : undefined) },
  });
  const halve = card({
    types: ['enchantment'],
    h: { damage: (_game, _source, hit) => (hit.perm === wall ? Math.floor(hit.n / 2) : hit.n) },
  });
  put(game, 0, halve);
  put(game, 0, redirect);
  game.damagePlayer(0, 4, new Set(), 1, undefined);
  assert.equal(game.players[0].life, 20);
  assert.equal(wall.damage, 2, 'redirected to the creature, then halved there');
});

test('damage dealt at one time comes as one damageDealt event for each source, with its excess', () => {
  const game = newGame();
  const heard = hear(game, 'damageDealt');
  const bear = put(game, 0, BEAR);
  const [small, big] = [put(game, 1, creature()), put(game, 1, creature({ toughness: 9 }))];
  game.damagePerm(small, 5, new Set(), 0, bear);
  game.damagePerm(big, 1, new Set(), 0, bear);
  game.damagePlayer(1, 2, new Set(), 0, bear);
  assert.equal(heard.length, 0, 'nothing until the batch ends');
  game.flushDamage();
  assert.equal(heard.length, 1);
  assert.equal(heard[0].n, 8);
  assert.equal(heard[0].excess, 3);
  assert.equal(heard[0].hits.length, 3);
  game.flushDamage();
  assert.equal(heard.length, 1, 'an empty batch raises nothing');
});

test('a permanent whose card has keepsDamage keeps its damage through cleanup', () => {
  const game = newGame();
  const keeper = put(game, 0, creature({ toughness: 9, flags: ['keepsDamage'] }));
  const other = put(game, 0, creature({ toughness: 9 }));
  game.damagePerm(keeper, 3, new Set(), 1, undefined);
  game.damagePerm(other, 3, new Set(), 1, undefined);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(keeper.damage, 3);
  assert.equal(other.damage, 0);
});

test('a creature with the toughness keyword, or under a toughnessDamage flag, deals combat damage by toughness', () => {
  const game = newGame();
  const wall = put(game, 0, creature({ power: 1, toughness: 4 }), { kws: [TOUGHNESS_DAMAGE] });
  combat(game, [wall]);
  assert.equal(game.players[1].life, 16);
  const flagged = newGame();
  put(flagged, 0, card({ types: ['enchantment'], flags: ['toughnessDamage'] }));
  const other = put(flagged, 0, creature({ power: 0, toughness: 3 }));
  combat(flagged, [other]);
  assert.equal(flagged.players[1].life, 17);
});

test('a shield counter is removed in place of damage or destruction', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  game.putCounters(bear, 'shield', 2);
  game.damagePerm(bear, 5, new Set(), 1, undefined);
  assert.equal(bear.damage, 0);
  assert.equal(bear.counters.shield, 1);
  game.destroy(bear);
  assert.equal(onBf(game, bear), true);
  assert.equal(bear.counters.shield, 0);
  game.destroy(bear);
  assert.equal(onBf(game, bear), false);
});

// ------------------------------------------------------------------ what can't be done to a permanent

test("a permanent that can't be sacrificed stays, and a cost can't sacrifice it", () => {
  const game = newGame();
  const stuck = put(game, 0, BEAR, { kws: [CANT_SACRIFICE] });
  assert.equal(game.canSacrifice(stuck), false);
  assert.equal(game.sacrifice(stuck), false);
  assert.equal(onBf(game, stuck), true);
  const altar = put(
    game,
    0,
    card({
      types: ['artifact'],
      activated: [{ cost: { sac: true }, text: 'altar', modes: [lifeMode(1)] }],
    }),
    { kws: [CANT_SACRIFICE] },
  );
  rejected(game, 0, { type: 'activate', permanent: altar.id, ability: 0 }, 'cannot_pay');
});

test("a compiled 'Sacrifice another creature' cost offers only what can be sacrificed, and sacrifices it", () => {
  const game = newGame();
  const zahur = put(game, 0, "Zahur, Glory's Past");
  const stuck = put(game, 0, BEAR, { kws: [CANT_SACRIFICE] });
  rejected(game, 0, { type: 'activate', permanent: zahur.id, ability: 0 }, 'cannot_pay');
  const [fodder, spare] = [put(game, 0, BEAR), put(game, 0, BEAR)];
  ok(game, 0, { type: 'activate', permanent: zahur.id, ability: 0 });
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [fodder.id, spare.id],
  );
  ok(game, 0, { type: 'choose', ids: [fodder.id] });
  assert.equal(onBf(game, fodder), false);
  assert.equal(onBf(game, stuck), true);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('sacrificeAll sacrifices several players’ permanents in one event, each by its controller', () => {
  const game = newGame();
  const died = hear(game, 'creaturesDied');
  const mine = put(game, 0, BEAR);
  const theirs = put(game, 1, BEAR);
  const stuck = put(game, 1, BEAR, { kws: [CANT_SACRIFICE] });
  assert.deepEqual(game.sacrificeAll([mine, theirs, stuck]), [mine, theirs]);
  assert.equal(died.length, 1);
  assert.deepEqual(died[0].perms, [mine, theirs]);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(game.players[1].stats.sacrificed, 1);
  assert.equal(onBf(game, stuck), true);
});

test("a permanent that can't have counters put on it gets none", () => {
  const game = newGame();
  const bear = put(game, 0, BEAR, { kws: [NO_COUNTERS] });
  game.putCounters(bear, '+1/+1', 2);
  assert.equal(bear.counters['+1/+1'] ?? 0, 0);
  assert.equal(game.canHaveCounters(bear, '+1/+1'), false);
});

test('a draw hook is asked about each card drawn', () => {
  const game = newGame();
  const asked: number[] = [];
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        draw: (_game, _source, playerIndex, n) => {
          if (playerIndex === 0) {
            asked.push(n);
          }
          return n;
        },
      },
    }),
  );
  const before = game.players[0].hand.length;
  game.draw(0, 3);
  assert.deepEqual(asked, [1, 1, 1]);
  assert.equal(game.players[0].hand.length, before + 3);
});

// ------------------------------------------------------------------ rules for players

test('handSize hooks change the maximum hand size, which the view shows and cleanup keeps to', () => {
  const game = newGame();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { handSize: (_game, source, playerIndex) => (playerIndex === source.ctrl ? -2 : 0) },
    }),
  );
  assert.equal(game.view(0).players[0].maxHandSize, 5);
  assert.equal(game.view(0).players[1].maxHandSize, 7);
  for (let i = 0; i < 8; i += 1) {
    hand(game, 0, 'Forest');
  }
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.players[0].hand.length, 5);
});

test('a playerHexproof hook keeps a player from being targeted by an opponent', () => {
  const game = newGame();
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { playerHexproof: (_game, source, playerIndex) => playerIndex === source.ctrl },
    }),
  );
  assert.deepEqual(game.candidates({ zone: 'player' }, 1), ['P1']);
  assert.deepEqual(game.candidates({ zone: 'player' }, 0), ['P0', 'P1']);
});

test('a restriction on playing cards stops a land from hand, and the land is not listed', () => {
  const game = newGame();
  const forest = hand(game, 0, 'Forest');
  game.restrictions.push({
    until: () => false,
    play: (_game: any, _playerIndex: number, _card: any, from?: string) => (from === 'hand' ? 'not from hand' : null),
  });
  until(game, x => x.step === 'main1' && x.prio === 0, 'the main phase');
  assert.equal(
    game.view(0).decision.lands?.some((entry: any) => entry.card === forest.id),
    false,
  );
  rejected(game, 0, { type: 'play_land', card: forest.id });
});

test('an Aura with enchant player targets a player, is attached to them, and goes with nobody to enchant', () => {
  const game = newGame('Swamp', 'Swamp');
  const curse = card({ types: ['enchantment'], subtypes: ['Aura'], enchantPlayer: 'opp' });
  const cast = hand(game, 0, curse);
  until(game, x => x.step === 'main1' && x.prio === 0, 'the main phase');
  ok(game, 0, { type: 'cast', card: cast.id, targets: ['P1'] });
  settle(game);
  const aura = game.battlefield.find((each: any) => each.card === cast);
  assert.equal(game.enchantedPlayer(aura), 1);
  aura.attached = undefined;
  settle(game);
  ok(game, 0, { type: 'pass' });
  assert.equal(onBf(game, aura), false);
});

// ------------------------------------------------------------------ blocking requirements

test('a creature that must block if able has to block, the view says so, and the bot does', () => {
  const game = newGame();
  const attacker = put(game, 0, BEAR);
  const blocker = put(game, 1, BEAR);
  put(game, 1, BEAR);
  blocker.mods.push({ p: 0, t: 0, kws: [], mustBlock: true });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [attacker.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  assert.deepEqual(game.view(1).decision.mustBlockWith, { [blocker.id]: 'any' });
  rejected(game, 1, { type: 'declare_blockers', blocks: [] }, 'illegal_block');
  const action = botAction(game.view(1), () => 0);
  assert.ok(action.blocks.some((block: any) => block.blocker === blocker.id && block.attacker === attacker.id));
  ok(game, 1, action);
});

// ------------------------------------------------------------------ alternative costs from any zone (CR 118.9)

test('an altCost hook offers an alternative cost from any zone, listed by number with the card’s own', () => {
  const game = newGame();
  const used: number[] = [];
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        altCost: (inner, _source, _player, _spellDef, from) =>
          from === 'graveyard' || from === 'hand'
            ? [{ cost: parseCost('{0}'), text: 'nothing', onUse: () => used.push(inner.turn) }]
            : [],
        permit: (inner, _source, player) =>
          inner.players[player].graveyard.map((other: any) => ({ c: other, zone: inner.players[player].graveyard })),
      },
    }),
  );
  const big = creature({ cost: parseCost('{X}{5}'), manaCost: '{X}{5}', mv: 5 });
  tokenDef(big).cost.x = true;
  evoke(tokenDef(big), '{9}');
  const buried = makeCardIn(game, 0, 'graveyard', big);
  const option = game.legal(0).cast.find((entry: any) => entry.card === buried.id);
  assert.deepEqual(option.altOptions, [1], 'the evoke cost cannot be paid, the permanent’s can');
  assert.equal(option.altOnly, true);
  ok(game, 0, { type: 'cast', card: buried.id, alt: 1 });
  assert.equal(game.stack.at(-1).x, 0, 'an alternative cost without X makes X 0');
  assert.equal(game.stack.at(-1).alt, undefined, 'only the card’s own alternative cost is remembered');
  assert.deepEqual(used, [game.turn]);
  settle(game);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, big).id, alt: 2 }, 'bad_action');
});

test('a permission with flash lets its card be cast at instant speed, and only that card', () => {
  const game = newGame();
  const bear = creature({ cost: parseCost('{0}'), manaCost: '{0}', mv: 0 });
  const exiled = makeCardIn(game, 0, 'exile', bear);
  const held = hand(game, 0, bear);
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { permit: inner => [{ c: exiled, zone: inner.players[0].exile, spellOnly: true, flash: true }] },
    }),
  );
  ok(game, 0, { type: 'cast', card: hand(game, 0, instant()).id });
  rejected(game, 0, { type: 'cast', card: held.id }, 'timing');
  ok(game, 0, { type: 'cast', card: exiled.id });
  assert.equal(game.stack.at(-1).card, exiled);
});

test('improvise taps untapped artifacts and delve exiles graveyard cards to pay generic mana, neither counted as spent', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  const rock = card({ types: ['artifact'] });
  const first = put(game, 0, rock);
  const second = put(game, 0, rock, { sick: true });
  const golem = creature({ cost: parseCost('{2}{G}'), manaCost: '{2}{G}', mv: 3, flags: ['improvise'] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, golem).id });
  assert.equal(first.tapped && second.tapped, true, 'each artifact paid for {1}');
  assert.deepEqual(game.stack.at(-1).spent, ['G'], 'tapping an artifact for improvise is not mana spent');
  settle(game);
  const fresh = newGame();
  lands(fresh, 0, 'Forest', 1);
  for (let i = 0; i < 3; i += 1) {
    makeCardIn(fresh, 0, 'graveyard', BEAR);
  }
  const delver = creature({ cost: parseCost('{2}{G}'), manaCost: '{2}{G}', mv: 3 });
  put(fresh, 0, card({ types: ['enchantment'], h: { delve: (_inner, source, player) => player === source.ctrl } }));
  ok(fresh, 0, { type: 'cast', card: hand(fresh, 0, delver).id });
  assert.equal(fresh.players[0].graveyard.length, 1, 'two cards were exiled to pay {2}');
  assert.equal(fresh.players[0].exile.length, 2);
  assert.deepEqual(fresh.stack.at(-1).spent, ['G']);
});

test('riot, a card’s own or given by a riot hook, asks for a +1/+1 counter or haste as the creature enters', () => {
  const game = newGame();
  const spider = creature({ subtypes: ['Spider'] });
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { riot: (_inner, _source, entering) => entering.subtypes.includes('Spider') } }),
  );
  ok(game, 0, { type: 'cast', card: hand(game, 0, spider).id });
  until(game, x => x.pending || !x.stack.length, 'the spell to resolve');
  assert.equal(game.pending?.kind, 'choose');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    ['counter', 'haste'],
  );
  ok(game, 0, { type: 'choose', ids: ['haste'] });
  const entered = game.battlefield.find((permanent: any) => permanent.card.name === spider);
  assert.equal(game.kws(entered).has('haste'), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, BEAR).id });
  until(game, x => x.pending || !x.stack.length, 'the spell to resolve');
  assert.equal(game.pending, null, 'a creature that is not a Spider has no riot');
});

test('a noCounter hook is asked of abilities as well as spells, and tells them apart by kind', () => {
  const game = newGame();
  const asked: string[] = [];
  put(
    game,
    0,
    card({ types: ['enchantment'], h: { noCounter: (_inner, _source, item) => asked.push(item.kind) > 0 } }),
  );
  game.stack.push({
    id: 's99',
    ctrl: 1,
    name: 'An ability',
    kind: 'ability',
    mode: lifeMode(1),
    targets: [],
    text: '',
  });
  game.exec({ op: 'counter', id: 's99' }, ctxOf(0));
  assert.deepEqual(asked, ['ability']);
  assert.equal(game.stack.length, 1, 'the ability was not countered');
});

test('castableCards lists permitted cards with their permission, and spellIs narrows what the permission casts', () => {
  const game = newGame();
  const small = creature({ cost: parseCost('{0}'), manaCost: '{0}', mv: 0, power: 1 });
  const large = creature({ cost: parseCost('{0}'), manaCost: '{0}', mv: 0, power: 5 });
  const top = makeCardIn(game, 0, 'library', large);
  const tiny = (spellDef: CardDef) => (spellDef.power ?? 0) <= 2;
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: { permit: inner => [{ c: inner.players[0].library[0], zone: inner.players[0].library, spellIs: tiny }] },
    }),
  );
  const listed = game.castableCards(0).find((entry: any) => entry.card === top);
  assert.ok(listed?.held, 'the top card is castable under the permission');
  assert.equal(
    game.legal(0).cast.some((entry: any) => entry.card === top.id),
    false,
    'but not as a 5-power creature spell',
  );
  rejected(game, 0, { type: 'cast', card: top.id }, 'not_allowed');
  const next = makeCardIn(game, 0, 'library', small);
  ok(game, 0, { type: 'cast', card: next.id });
  // A face-down spell carries the faceDown spend tag.
  assert.match(game.spendTags(tokenDef(FACE_DOWN)), /\bfaceDown\b/);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, small).id, face: 'No Such Face' }, 'bad_action');
});

test("a mechanic's optional cast cost is paid with the spell, and its cast hook sees what was paid (casualty)", () => {
  const game = newGame();
  put(game, 0, card({ types: ['enchantment'], h: { casualty: () => 1 } }));
  const bear = put(game, 0, BEAR);
  const spell = hand(game, 0, instant());
  assert.deepEqual(game.legal(0).cast.find((entry: any) => entry.card === spell.id).casualtyOptions, [bear.id]);
  const { life } = game.players[0];
  ok(game, 0, { type: 'cast', card: spell.id, casualty: bear.id });
  assert.equal(onBf(game, bear), false);
  settle(game);
  assert.equal(game.players[0].life, life + 2, 'the spell and its copy each gained 1');
});

test('a draw event marks the first card drawn this turn, and castFree may charge a cost in place of the mana cost', () => {
  const game = newGame('Forest');
  const heard = hear(game, 'draw');
  game.draw(0, 2);
  assert.deepEqual(
    heard.map(event => event.first),
    [true, false],
  );
  lands(game, 0, 'Forest', 1);
  const spell = hand(game, 0, instant({ cost: parseCost('{3}'), manaCost: '{3}', mv: 3 }));
  assert.equal(game.castFree(0, spell, { pay: true, cost: parseCost('{1}') }), true);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 1, 'it cost {1}');
});

test('rebound exiles a spell cast from hand as it resolves and offers it again at the next upkeep', () => {
  const game = newGame();
  const spell = hand(game, 0, instant({ keywords: ['rebound'] }));
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.ok(game.players[0].exile.includes(spell));
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the rebound question');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.ok(game.players[0].graveyard.includes(spell), 'cast from exile, it is not exiled again');
});

test('a suspended card loses a time counter each upkeep of its owner and may then be cast for free', () => {
  const game = newGame();
  const spell = makeCardIn(game, 0, 'exile', instant());
  suspendCard(game, spell, 2);
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  assert.equal(timeCounters(game, spell), 1);
  until(game, x => x.turn === 5 && x.pending?.kind === 'choose', 'the last counter comes off');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.ok(game.players[0].graveyard.includes(spell));
});

test('foretell is a special action on your own turn, and the card is cast from exile on a later turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const sorcery = card({ types: ['sorcery'], modes: [lifeMode(1)], cost: parseCost('{5}'), manaCost: '{5}', mv: 5 });
  withForetell(def(sorcery), '{0}');
  const foretold = hand(game, 0, sorcery);
  ok(game, 0, { type: 'foretell', card: foretold.id });
  assert.equal(game.sees(1, foretold), false);
  assert.equal(
    game.legal(0).cast.some((entry: any) => entry.card === foretold.id),
    false,
  );
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  ok(game, 0, { type: 'cast', card: foretold.id });
});

test("a permanent's plot hook lets the top card of the library be plotted", () => {
  const game = newGame();
  put(game, 0, card({ types: ['enchantment'], flags: ['plot'], h: { plot: () => '{0}' } }));
  const top = makeCardIn(game, 0, 'library', instant());
  const entry = game.legal(0).plot.find((option: any) => option.card === top.id);
  assert.equal(entry.from, 'library');
  ok(game, 0, { type: 'plot', card: top.id });
  assert.ok(game.players[0].exile.includes(top));
});

// ------------------------------------------------------------------ leaving and entering together, and who tapped

test('permanents destroyed together are read as they last existed before any went, and hear each other go', () => {
  const game = newGame();
  const dies = hear(game, 'dies');
  const batches = hear(game, 'creaturesDied');
  // An anthem that also gives persist, and a creature that hears others die.
  const lord = put(
    game,
    0,
    creature({ anthems: [{ p: 0, t: 1, kws: ['persist'], other: true }], power: 3, toughness: 3 }),
  );
  const watcher = put(
    game,
    0,
    creature({ power: 1, toughness: 2, triggers: [{ on: 'otherCreatureDies', modes: [lifeMode(1)] }] }),
  );
  game.destroyAll([lord, watcher]);
  assert.equal(dies.length, 2);
  assert.equal(dies[1].perm, watcher);
  assert.equal(dies[1].lki.toughness, 3, 'its toughness with the anthem that died beside it');
  assert.ok(dies[1].lki.kws.has('persist'));
  assert.equal(batches.length, 1, 'one event for the creatures that died together');
  assert.deepEqual(
    batches[0].lkis.map((lki: any) => lki.power),
    [3, 1],
  );
  // The watcher heard the lord die, and persist brings the watcher back.
  assert.equal(game.trigQ.filter((entry: any) => entry.source === watcher.id).length, 1);
  settle(game);
  assert.ok(game.battlefield.some((x: any) => x.card === watcher.card && x.counters['-1/-1'] === 1));
});

test('the state-based actions gather every creature with lethal damage and they die together', () => {
  const game = newGame();
  const batches = hear(game, 'creaturesDied');
  const first = put(game, 0, BEAR);
  const second = put(game, 1, BEAR);
  first.damage = 2;
  second.damage = 3;
  game.advance();
  assert.equal(batches.length, 1);
  assert.deepEqual(batches[0].perms, [first, second]);
});

test('permanents that enter in one instruction share a batch, and tapping says who tapped', () => {
  const game = newGame();
  const together = hear(game, 'enteredTogether');
  const tapped = hear(game, 'tapped');
  const tappedTogether = hear(game, 'tappedTogether');
  const treasures = game.createTokens(0, [{ name: 'Treasure', n: 2 }]);
  game.flushBatches();
  assert.equal(together.length, 1);
  assert.deepEqual(together[0].perms, treasures);
  const logged = game.turnLog.entered.filter((entry: any) =>
    treasures.some((treasure: any) => treasure.id === entry.perm),
  );
  assert.equal(new Set(logged.map((entry: any) => entry.batch)).size, 1);
  // A tap with no player named is the resolving spell's controller's, else the permanent's controller's.
  const mine = put(game, 0, BEAR);
  const theirs = put(game, 1, BEAR);
  game.resolving = { id: 's0', ctrl: 1 };
  game.tap(mine);
  game.resolving = undefined;
  game.tap(theirs, 0);
  assert.deepEqual(
    tapped.map((event: any) => event.by),
    [1, 0],
  );
  game.flushBatches();
  assert.equal(tappedTogether.length, 2);
  // Paying a cost taps for the payer, whoever's spell is resolving.
  const land = put(game, 1, 'Forest');
  game.resolving = { id: 's0', ctrl: 0 };
  game.pay(1, game.plan(1, parseCost('{G}')));
  game.resolving = undefined;
  assert.equal(tapped.at(-1).perm, land);
  assert.equal(tapped.at(-1).by, 1);
});

test('trigX is told the event and applies to ward and reflexive triggers; noTrigger silences an event', () => {
  const game = newGame();
  const seen: string[] = [];
  const twice = put(game, 1, creature({ ward: 1 }));
  put(
    game,
    1,
    card({
      types: ['enchantment'],
      h: {
        trigX: (_inner, _source, permanent, on, event) => {
          seen.push(`${on}:${!!event}`);
          return permanent === twice ? 1 : 0;
        },
      },
    }),
  );
  const green = instant({ modes: [makeMode('Hit.', [{ zone: 'any' }], { op: 'damage', n: 1, t: 0 })] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, green).id, targets: [twice.id] });
  assert.equal(game.stack.filter((item: any) => /ward trigger/.test(item.name)).length, 2);
  assert.ok(seen.includes('ward:true'));
  game.stack.length = 0;
  // A reflexive trigger of the permanent: "you may pay {0}. When you do, ...".
  game.exec(
    { op: 'ifDo', may: false, cost: { mana: parseCost('{0}') }, after: lifeMode(1), reflex: true },
    { ...ctxOf(1), source: twice.id },
  );
  game.advance();
  settle(game);
  assert.ok(seen.includes('reflex:false'));
  assert.equal(game.players[1].life, 22, 'the reflexive trigger triggered twice');
  // Creatures entering cause no triggers; an artifact entering still does.
  const heard = creature({ triggers: [{ on: 'enters', when: () => true, modes: [lifeMode(1)] }] });
  put(game, 0, heard);
  put(
    game,
    0,
    card({
      types: ['artifact'],
      h: { noTrigger: (inner, _source, on, event) => on === 'enters' && inner.isCreature(event.perm) },
    }),
  );
  game.trigQ.length = 0;
  game.enter(game.newCard(BEAR, 0), 0);
  assert.equal(game.trigQ.length, 0);
  game.enter(game.newCard('Treasure', 0), 0);
  assert.equal(game.trigQ.length, 1);
});

test('explore raises explored after its replacements, attaching raises attached, transforming asks the new face', () => {
  const game = newGame();
  const explored = hear(game, 'explored');
  const diver = put(game, 0, BEAR);
  // "If a creature you control would explore, instead you gain 1 life, then it explores."
  put(
    game,
    0,
    card({
      types: ['enchantment'],
      h: {
        explore: (inner, source, permanent, again) => {
          if (permanent.ctrl !== source.ctrl) {
            return false;
          }
          inner.life(source.ctrl, 1);
          again();
          return true;
        },
      },
    }),
  );
  game.explore(diver);
  assert.equal(game.players[0].life, 21);
  assert.equal(explored.length, 1, 'the replacement applies once');
  assert.equal(explored[0].land, true);
  assert.equal(explored[0].card.name, 'Forest');
  // Equip and an Aura entering attached both raise `attached`.
  const attached = hear(game, 'attached');
  const sword = put(game, 0, card({ types: ['artifact'], subtypes: ['Equipment'] }));
  game.exec({ op: 'attach', t: 0 }, { ...ctxOf(0), source: sword.id, targets: [diver.id] });
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], enchant: parseFilter('creature')! });
  put(game, 0, aura, { attachTo: diver.id });
  assert.deepEqual(
    attached.map((event: any) => [event.perm.card.name, event.to]),
    [
      [sword.card.name, diver],
      [aura, diver],
    ],
  );
  // The face a permanent transforms into is asked before `transformed` is heard.
  const order: string[] = [];
  const back = card({ types: ['creature'], h: { transforming: () => order.push('transforming') } });
  const front = card({ types: ['creature'], back });
  const flipping = put(game, 0, front);
  const transformed = hear(game, 'transformed');
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra: any) => {
    if (on === 'transformed') {
      order.push('transformed');
    }
    emit(on, event, extra);
  };
  game.transform(flipping);
  assert.deepEqual(order, ['transforming', 'transformed']);
  assert.equal(transformed.length, 1);
});

test('activating a mana ability, by hand or by paying with it, raises activated with mana', () => {
  const game = newGame();
  const activated = hear(game, 'activated');
  const elf = creature();
  ability(tokenDef(elf), 'mana', { tap: true }, makeMode('Add G.', [], { op: 'mana', out: [['G']] }), { mana: true });
  const dork = put(game, 0, elf);
  ok(game, 0, { type: 'activate', permanent: dork.id, ability: 0 });
  assert.equal(activated.at(-1).mana, true);
  assert.equal(activated.at(-1).perm, dork);
  const other = put(game, 0, 'Forest');
  game.players[0].pool = [];
  game.pay(0, game.plan(0, parseCost('{G}')));
  assert.equal(activated.at(-1).perm, other);
  assert.equal(activated.at(-1).mana, true);
});

test('an object may fill one slot of each of two "target" groups in a mode, and the view numbers the groups', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 5);
  const thopter = put(game, 0, card({ types: ['artifact', 'creature'], power: 1, toughness: 1, colors: [] }));
  const theirs = put(game, 1, creature());
  const relic = put(game, 1, card({ types: ['artifact'], colors: [] }));
  const grift = hand(game, 0, 'Shifting Grift');
  // Spree with "+ {2}" and "+ {1}": two target creatures and two target artifacts.
  const option = game.legal(0).cast.find((entry: any) => entry.card === grift.id);
  const both = option.modes.find((mode: any) => mode.targets.length === 4 && mode.targets[2].needs === 'artifact');
  assert.deepEqual(
    both.targets.map((slot: any) => slot.distinct),
    [1, 1, 2, 2],
  );
  // The same object twice in one group is refused, and once in each group is fine.
  const twice = [thopter.id, thopter.id, thopter.id, relic.id];
  rejected(game, 0, { type: 'cast', card: grift.id, mode: both.mode, targets: twice }, 'illegal_target');
  ok(game, 0, {
    type: 'cast',
    card: grift.id,
    mode: both.mode,
    targets: [thopter.id, theirs.id, thopter.id, relic.id],
  });
});

test('A compiled creature token is the artifact or enchantment its text names, and keeps the colour it is given', () => {
  const compiled = (text: string) => def(script(text)!.effects[0].token);
  const thopter = compiled('Create a 1/1 colorless Thopter artifact creature token with flying.');
  assert.equal(thopter.name, 'Thopter');
  assert.deepEqual(thopter.types, ['artifact', 'creature']);
  assert.deepEqual(thopter.subtypes, ['Thopter']);
  assert.equal(thopter.typeLine, 'Token Artifact Creature — Thopter');
  assert.deepEqual(compiled('Create a 1/1 white Glimmer enchantment creature token.').types, [
    'enchantment',
    'creature',
  ]);
  // Tokens that share a name and size but not a colour are kept apart.
  const red = compiled('Create a 1/1 red Goblin creature token.');
  const blackRed = compiled('Create a 1/1 black and red Goblin creature token.');
  assert.deepEqual(red.colors, ['R']);
  assert.deepEqual(blackRed.colors, ['B', 'R']);
  assert.equal(blackRed.name, 'Goblin');
  assert.deepEqual(compiled('Create a 1/1 blue Faerie creature token with flying.').colors, ['U']);
  assert.deepEqual(compiled('Create a 1/1 blue and black Faerie creature token with flying.').colors, ['U', 'B']);
});

// ------------------------------------------------------------------ sentence and filter compiling

test('"with flying" after a list of three types is asked of the last only, and the view says so', () => {
  const game = newGame();
  const filter = parseFilter('artifact, enchantment, or creature with flying')!;
  const slab = put(game, 1, card({ types: ['artifact'], colors: [] }));
  const bird = put(game, 1, creature({ keywords: ['flying'] }));
  const bear = put(game, 1, creature());
  assert.equal(game.matches(filter, slab, 0), true, 'an artifact without flying');
  assert.equal(game.matches(filter, bird, 0), true);
  assert.equal(game.matches(filter, bear, 0), false, 'a creature without flying');
  assert.equal(describeTarget({ zone: 'bf', filter }), 'artifact or enchantment or creature with flying');
  // Two types share the qualifier ("creature or planeswalker with mana value 3 or less").
  assert.equal(parseFilter('creature or planeswalker with mana value 3 or less')!.mvLE, 3);
  // And so do three types, when the qualifier follows "an opponent controls".
  const owned = parseFilter('artifact, creature, or enchantment an opponent controls with mana value 3 or greater')!;
  assert.equal(owned.mvGE, 3);
  assert.equal(owned.or, undefined);
});

test('"it" after a token is made is that token, and a target named later takes "it" back', () => {
  const mode = script('Create a 0/0 green Ooze creature token. Put two +1/+1 counters on it.')!;
  assert.equal(mode.effects[1].t, 'made');
  const later = script('Create a 1/1 green Ooze creature token. Tap target creature. Put a +1/+1 counter on it.')!;
  assert.equal(later.effects.at(-1)!.t, 0);
  const game = newGame();
  const spell = hand(game, 0, instant({ modes: [mode] }));
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  const [ooze] = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(ooze.counters['+1/+1'], 2, 'the 0/0 token got the counters and lives');
});

test('"If you do, target ..." is no reflexive trigger: its target is the mode\'s own, chosen first', () => {
  const ifDo = script(
    'Tap target artifact. You may pay {1}. If you do, target creature gets +1/+1 until end of turn.',
  )!;
  assert.equal(ifDo.targets.length, 2);
  const [tap, paid] = ifDo.effects;
  assert.equal(tap.t, 0);
  assert.equal(paid.reflex, false);
  assert.deepEqual(paid.after.targets, []);
  assert.equal(paid.after.effects[0].t, 1, 'the target after "if you do" is the second slot');
  const whenDo = script('You may pay {1}. When you do, target creature gets +1/+1 until end of turn.')!;
  assert.equal(whenDo.targets.length, 0);
  assert.equal(whenDo.effects[0].reflex, true);
  assert.equal(whenDo.effects[0].after.targets.length, 1);
});

test('a plural creature type finds the subtype cards have: Heroes are Heroes and Elves are Elves', () => {
  // A quoted ability is compiled as a card of its own, which is enough for a static line.
  const heroes = quotedDef('Heroes you control get +2/+2.')!;
  const elves = quotedDef('Elves you control get +1/+1.')!;
  const game = newGame();
  put(game, 0, heroes);
  put(game, 0, elves);
  const hero = put(game, 0, creature({ subtypes: ['Human', 'Hero'] }));
  const elf = put(game, 0, creature({ subtypes: ['Elf', 'Warrior'] }));
  assert.equal(game.power(hero), 4);
  assert.equal(game.power(elf), 3);
});

test('an Aura or Equipment line gives ward with its keywords, and a quoted attack trigger to the creature', () => {
  const game = newGame();
  const bear = put(game, 0, creature());
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], attach: { p: 0, t: 0, kws: [], ward: 2 } });
  put(game, 1, aura, { attachTo: bear.id });
  assert.deepEqual(game.ward(bear), [{ n: 2 }]);
  // The trigger an Equipment gives is the creature's: its controller controls it, and "~" in it is the creature.
  const quoted = quotedDef('Whenever ~ attacks, you gain 2 life.')!;
  const axe = card({ types: ['artifact'], subtypes: ['Equipment'], attach: { p: 0, t: 0, kws: [], gains: [quoted] } });
  put(game, 1, axe, { attachTo: bear.id });
  assert.deepEqual(
    game.gained(bear).map((each: CardDef) => each.name),
    [quoted],
  );
  combat(game, [bear]);
  assert.equal(game.players[0].life, 22);
  assert.equal(game.players[1].life, 18);
});

test('a search for a type finds any card of it, and only "basic" asks for the supertype', () => {
  const game = newGame();
  const fountain = card({ types: ['land'], subtypes: ['Plains', 'Island'], colors: [] });
  const sage = creature({ subtypes: ['Wizard'] });
  makeCardIn(game, 0, 'library', fountain);
  makeCardIn(game, 0, 'library', sage);
  makeCardIn(game, 0, 'library', 'Island');
  const offered = (effect: any) => {
    game.pending = null;
    game.exec({ op: 'search', to: 'hand', ...effect }, ctxOf(0));
    const labels = game.pending.options.map((option: any) => option.label).sort();
    game.pending = null;
    return labels;
  };
  assert.deepEqual(offered({ what: 'Island' }), ['Island', fountain].sort(), 'Islandcycling finds a nonbasic Island');
  assert.deepEqual(offered({ what: 'Island', basic: true }), ['Island'], 'a basic Island card');
  assert.deepEqual(offered({ what: 'Wizard' }), [sage], 'Wizardcycling finds a Wizard');
  assert.deepEqual(offered({ what: 'basic' }), ['Forest', 'Island'], 'basic landcycling finds any basic land');
});

// ------------------------------------------------------------------ entering the battlefield

// A permanent that asks its controller for a letter as it enters, and keeps the answer in its note.
const lettered = (prompt = 'Pick a letter.') =>
  card({
    types: ['artifact'],
    h: {
      asEnters: (inner: any, ctrl: number, enter: any) =>
        inner.choose(
          ctrl,
          prompt,
          ['a', 'b'].map(id => ({ id, label: id })),
          1,
          1,
          ([id]: string[]) => enter({ note: id }),
        ),
    },
  });
const named = (game: any, name: string) => game.battlefield.filter((permanent: any) => permanent.card.name === name);

test('cards one effect returns enter at the same time, so the entering triggers of each see the others', () => {
  const game = newGame();
  const watcher = creature({
    triggers: [
      {
        on: 'creatureEnters',
        when: (_inner, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl,
        modes: [lifeMode(1)],
      },
    ],
  });
  const cards = [makeCardIn(game, 0, 'graveyard', watcher), makeCardIn(game, 0, 'graveyard', watcher)];
  game.exec({ op: 'reanimate', ts: [0, 1] }, { ...ctxOf(0), targets: cards.map(each => each.id) });
  assert.equal(named(game, watcher).length, 2);
  assert.equal(game.players[0].graveyard.length, 0);
  assert.equal(game.trigQ.length, 2, 'each one sees the other enter');
  assert.deepEqual(
    game.turnLog.entered.map((entry: any) => entry.batch),
    [game.enterBatch, game.enterBatch],
    'they are one batch',
  );
});

test('the as-enters questions of cards entering together are asked one after another, and none is lost', () => {
  const game = newGame();
  const asking = lettered();
  const holder = put(game, 0, card({ types: ['artifact'] }));
  const held = [makeCardIn(game, 0, 'exile', asking), makeCardIn(game, 0, 'exile', asking)];
  holder.held = [...held];
  game.exec({ op: 'returnHeld' }, { ...ctxOf(0), source: holder.id });
  assert.equal(game.pending?.prompt, 'Pick a letter.');
  ok(game, 0, { type: 'choose', ids: ['b'] });
  assert.equal(game.pending?.prompt, 'Pick a letter.', 'the second card asks once the first is answered');
  assert.equal(named(game, asking).length, 0, 'neither enters before both are answered');
  ok(game, 0, { type: 'choose', ids: ['a'] });
  assert.deepEqual(
    named(game, asking).map((permanent: any) => [permanent.card, permanent.note]),
    [
      [held[0], 'b'],
      [held[1], 'a'],
    ],
  );
  assert.equal(game.players[0].exile.length, 0);
  // Two cards entered one after the other while the first is still asking: the second waits its turn.
  const later = [makeCardIn(game, 0, 'graveyard', asking), makeCardIn(game, 0, 'graveyard', asking)];
  for (const each of later) {
    game.enter(each, 0);
  }
  ok(game, 0, { type: 'choose', ids: ['a'] });
  assert.equal(game.pending?.prompt, 'Pick a letter.', 'the second question was not lost');
  ok(game, 0, { type: 'choose', ids: ['b'] });
  assert.equal(named(game, asking).length, 4);
});

test('a permanent that an as-enters answer has enter as another card is asked that card’s question too', () => {
  const game = newGame();
  const chooser = lettered('Choose a letter for the copy.');
  const clone = card({ types: ['artifact'], h: { asEnters: (_inner, _ctrl, enter) => enter({ as: chooser }) } });
  game.enter(game.newCard(clone, 0), 0);
  assert.equal(game.pending?.prompt, 'Choose a letter for the copy.');
  ok(game, 0, { type: 'choose', ids: ['b'] });
  const [copy] = named(game, clone);
  assert.equal(copy.as, chooser);
  assert.equal(copy.note, 'b');
});

test('what an effect has a permanent enter with joins its as-enters answer: lasting boosts as counters do', () => {
  const game = newGame();
  const rioter = creature({ flags: ['riot'] });
  game.enter(game.newCard(rioter, 0), 0, { perma: [{ p: 0, t: 0, kws: ['flying'] }], counters: { '+1/+1': 1 } });
  ok(game, 0, { type: 'choose', ids: ['haste'] });
  const [entered] = named(game, rioter);
  assert.equal(game.kws(entered).has('haste'), true);
  assert.equal(game.kws(entered).has('flying'), true);
  assert.equal(entered.counters['+1/+1'], 1);
});

test('a token copy has its exceptions as it enters, so what hears it enter sees them', () => {
  const game = newGame();
  const legend = put(game, 0, creature({ legendary: true }));
  const seen: boolean[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra: any) => {
    if (on === 'etb') {
      seen.push(game.isLegendary(event.perm), game.kws(event.perm).has('flying'));
    }
    emit(on, event, extra);
  };
  game.createTokens(0, [{ copyOf: legend, n: 1, nonLegend: true, kws: ['flying'] }]);
  assert.deepEqual(seen, [false, true], 'not legendary, and flying');
});

test('a rule that stops permanents entering from triggering abilities stops landfall too', () => {
  const game = newGame();
  put(game, 0, card({ types: ['artifact'], flags: ['noEtbTriggers'] }));
  put(game, 0, card({ types: ['enchantment'], triggers: [{ on: 'landfall', modes: [lifeMode(1)] }] }));
  game.enter(game.newCard(card({ types: ['artifact', 'land'] }), 0), 0);
  assert.equal(game.trigQ.length, 0, 'an artifact land');
  game.enter(game.newCard(card({ types: ['land'] }), 0), 0);
  assert.equal(game.trigQ.length, 1, 'a land that is neither an artifact nor a creature still triggers it');
});

test('an Aura an effect puts onto the battlefield asks what it enchants, and with nothing to enchant stays put', () => {
  const game = newGame();
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], enchant: parseFilter('creature')! });
  const returned = makeCardIn(game, 0, 'graveyard', aura);
  const raise = () => game.exec({ op: 'reanimate', t: 0 }, { ...ctxOf(0), targets: [returned.id] });
  raise();
  assert.equal(game.pending, null, 'there is nothing to choose');
  assert.ok(game.players[0].graveyard.includes(returned), 'it stays in the graveyard');
  put(game, 0, BEAR);
  const theirs = put(game, 1, BEAR);
  raise();
  assert.equal(game.pending?.kind, 'choose');
  assert.equal(game.players[0].graveyard.includes(returned), true, 'it is still in the graveyard as it asks');
  ok(game, 0, { type: 'choose', ids: [theirs.id] });
  const [entered] = named(game, aura);
  assert.equal(entered.attached, theirs.id);
  game.sba();
  assert.ok(onBf(game, entered), 'attached, it stays on the battlefield');
  // A token Aura with nothing to enchant is not created.
  game.destroyAll(game.battlefield.filter((permanent: any) => game.isCreature(permanent)));
  assert.deepEqual(game.createTokens(0, [{ name: aura, n: 1 }]), []);
});

test('an Equipment that becomes a creature becomes unattached, and an Aura that becomes one is put into the graveyard', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  const gear = put(game, 0, card({ types: ['artifact'], subtypes: ['Equipment'] }), { attachTo: bear.id });
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], enchant: parseFilter('creature')! });
  const charm = put(game, 0, aura, { attachTo: bear.id });
  game.sba();
  assert.equal(gear.attached, bear.id);
  for (const each of [gear, charm]) {
    each.mods.push({ p: 0, t: 0, kws: [], add: ['creature'], base: [1, 1] });
  }
  game.sba();
  assert.equal(gear.attached, undefined);
  assert.ok(onBf(game, gear), 'the Equipment stays on the battlefield');
  assert.equal(onBf(game, charm), false);
});

// ------------------------------------------------------------------ last known information, and amounts worked out as an ability resolves

test("an amount of the source's power reads it as it last existed once the source has left (CR 608.2h)", () => {
  const game = newGame();
  const big = put(game, 0, creature({ power: 5, toughness: 5 }));
  const ctx = { ...ctxOf(0), source: big.id };
  assert.equal(game.amt('selfPower', ctx), 5);
  game.destroy(big);
  assert.equal(game.amt('selfPower', ctx), 5, 'its power as it left');
});

test('"enchanted creature" is the one the Aura was attached to as it last existed, once the Aura has left', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], enchant: parseFilter('creature')! });
  const charm = put(game, 0, aura, { attachTo: bear.id });
  game.destroy(charm);
  game.exec(
    { op: 'pump', t: 'attached', p: 1, tt: 0, kws: ['first strike'] },
    { ...ctxOf(0), source: charm.id, targets: [] },
  );
  assert.ok(game.kws(bear).has('first strike'));
  assert.equal(game.power(bear), 3);
});

test('last known information keeps the counters a permanent had and what was attached to it', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR);
  game.putCounters(bear, '+1/+1', 2);
  const gear = put(game, 0, card({ types: ['artifact'], subtypes: ['Equipment'] }), { attachTo: bear.id });
  const aura = card({ types: ['enchantment'], subtypes: ['Aura'], enchant: parseFilter('creature')! });
  const charm = put(game, 0, aura, { attachTo: bear.id });
  put(game, 0, card({ types: ['artifact'], subtypes: ['Equipment'] }));
  game.destroy(bear);
  const was = game.lki(bear.id);
  assert.deepEqual(was.counters, { '+1/+1': 2 });
  assert.deepEqual(was.attachments, [gear.id, charm.id]);
  bear.counters['+1/+1'] = 5;
  assert.equal(was.counters['+1/+1'], 2, 'a copy, not the departed permanent’s own record');
});

test('a team pump whose amount counts the board works it out once, before any creature is pumped', () => {
  const game = newGame();
  const three = creature({ power: 3, toughness: 3 });
  const team = [put(game, 0, three), put(game, 0, three)];
  game.exec({ op: 'pump', team: true, p: 'greatestPower', tt: 'greatestPower', kws: [] }, ctxOf(0));
  assert.deepEqual(
    team.map(each => game.power(each)),
    [6, 6],
  );
});

test('an ability that triggers on a permanent entering has the X the permanent was cast with (CR 107.3m)', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 2);
  const gain = makeMode('Gain X life.', [], { op: 'life', n: 'X' });
  const grown = hand(
    game,
    0,
    creature({ cost: parseCost('{X}'), manaCost: '{X}', triggers: [{ on: 'etb', modes: [gain] }] }),
  );
  ok(game, 0, { type: 'cast', card: grown.id, x: 2 });
  settle(game);
  assert.equal(game.players[0].life, 22);
});

// ------------------------------------------------------------------ object identity (CR 400.7), transforming, stun

test('a graveyard trigger leaves its card alone once the card has left the graveyard, even to come back', () => {
  const game = newGame('Plains');
  const fear = makeCardIn(game, 0, 'graveyard', 'Fear of Infinity');
  game.enter(game.newCard('Fear of Infinity', 0), 0);
  until(game, x => x.stack.length > 0, 'the eerie trigger on the stack');
  game.move(fear, 'exile');
  game.move(fear, 'graveyard');
  until(game, x => x.pending?.kind === 'choose' || (!x.stack.length && !x.trigQ.length), 'the trigger to resolve');
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: ['yes'] });
  }
  settle(game);
  assert.deepEqual([game.whereIs(fear)?.name, game.stack.length], ['graveyard', 0]);
});

test("a card's own 'return this card from your graveyard' ability does nothing once the card has left and come back", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const ghoul = makeCardIn(game, 0, 'graveyard', 'Blessed Ghoul');
  ok(game, 0, { type: 'activate', permanent: ghoul.id });
  game.move(ghoul, 'exile');
  game.move(ghoul, 'graveyard');
  settle(game);
  assert.equal(game.whereIs(ghoul)?.name, 'graveyard');
});

test('a card exiled until its source leaves stays in exile once it has left exile and been exiled again', () => {
  const game = newGame();
  const source = put(game, 0, BEAR);
  const bear = put(game, 0, BEAR);
  game.exec({ op: 'exileUntil', t: 0 }, { ...ctxOf(0), source: source.id, targets: [bear.id] });
  const exiled = bear.card;
  assert.equal(game.whereIs(exiled)?.name, 'exile');
  game.move(exiled, 'hand');
  game.move(exiled, 'exile');
  game.leave(source, 'graveyard');
  settle(game);
  assert.equal(game.whereIs(exiled)?.name, 'exile');
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === exiled),
    false,
  );
});

test('a permission to play a card from a zone ends as the card leaves that zone, even if it comes back', () => {
  const game = newGame('Mountain');
  const shock = makeCardIn(game, 0, 'graveyard', 'Shock');
  game.grant(shock, { by: 0, zone: 'graveyard', exile: true });
  assert.equal(
    game.permits(0).some((permit: any) => permit.c === shock),
    true,
  );
  game.move(shock, 'hand');
  game.move(shock, 'graveyard');
  assert.equal(
    game.permits(0).some((permit: any) => permit.c === shock),
    false,
  );
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.grants.has(shock.id), false);
});

test('an ability of a permanent does not transform it once it has transformed since the ability went on the stack', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const brigid = put(game, 0, "Brigid, Clachan's Heart // Brigid, Doun's Mind");
  until(game, x => x.turn === 3 && x.step === 'main1' && x.stack.length > 0, 'the first main phase trigger');
  // Twice, so it shows its front face again: it has still transformed since (CR 701.28f).
  game.transform(brigid);
  game.transform(brigid);
  until(game, x => x.pending?.kind === 'choose', 'the question to pay {G}');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.deepEqual([brigid.flips, brigid.face], [2, undefined]);
});

test('an effect that untaps a permanent with a stun counter removes a stun counter instead (CR 122.1d)', () => {
  const game = newGame();
  const bear = put(game, 0, BEAR, { tapped: true });
  bear.counters.stun = 1;
  assert.equal(game.untap(bear), false);
  assert.deepEqual([bear.tapped, bear.counters.stun], [true, 0]);
  game.exec({ op: 'untap', t: 0 }, { ...ctxOf(0), targets: [bear.id] });
  assert.equal(bear.tapped, false);
});
