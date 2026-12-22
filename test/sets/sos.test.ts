import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../../src/cards.ts';
import {
  combat,
  grant,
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
  step,
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of Secrets of Strixhaven, each driven through the engine as a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(card);
  return card;
};
const cast = (game: any, name: string, extra: any = {}) => {
  const card = hand(game, 0, name);
  ok(game, 0, { type: 'cast', card: card.id, ...extra });
  return card;
};
const counters = (permanent: any) => permanent.counters['+1/+1'] ?? 0;

test('repartee answers an instant or sorcery only when a creature is among its targets', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Swamp', 2);
  const mage = put(game, 0, 'Lecturing Scornmage');
  cast(game, 'Rapier Wit', { targets: [mage.id] });
  settle(game);
  assert.equal(counters(mage), 1);
  assert.equal(mage.tapped, true);
  assert.equal(mage.counters.stun, 1, 'it is your turn, so the creature is stunned too');
  cast(game, 'Send in the Pest');
  settle(game);
  assert.equal(counters(mage), 1, 'a spell with no creature target is not repartee');
  assert.equal(named(game, 'Pest').length, 1);
});

test('infusion looks at whether you gained life this turn', () => {
  for (const gain of [0, 1]) {
    const game = newGame('Swamp');
    lands(game, 0, 'Swamp', 3);
    const victim = put(game, 1, 'Summoned Dromedary');
    if (gain) {
      game.life(0, gain);
    }
    cast(game, 'Foolish Fate', { targets: [victim.id] });
    settle(game);
    assert.equal(onBf(game, victim), false);
    assert.equal(game.players[1].life, gain ? 17 : 20);
  }
});

test('a paradigm spell is exiled and offers a free copy in each of your first main phases', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  cast(game, 'Decorum Dissertation', { targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(inZone(game, 0, 'exile', 'Decorum Dissertation'), true);
  until(game, x => x.turn === 3 && x.pending?.kind === 'targets', 'the copy to ask for its target');
  assert.equal(game.step, 'main1');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16);
  assert.equal(game.players[0].exile.filter((card: any) => card.name === 'Decorum Dissertation').length, 1);
  assert.equal(game.players[0].graveyard.length, 0, 'the copy leaves no card behind');
});

test('Emeritus of Conflict becomes prepared on the third spell of a turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const emeritus = put(game, 0, 'Emeritus of Conflict // Lightning Bolt');
  const wall = put(game, 1, 'Summoned Dromedary');
  for (const expected of [false, false, true]) {
    cast(game, 'Duel Tactics', { targets: [wall.id] });
    settle(game);
    assert.equal(!!emeritus.prepared, expected);
  }
});

test('Antiquities on the Loose adds counters only when it was not cast from hand', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 9);
  const card = cast(game, 'Antiquities on the Loose');
  settle(game);
  const spirits = () => game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Spirit'));
  assert.deepEqual(spirits().map(counters), [0, 0]);
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  assert.deepEqual(spirits().map(counters), [1, 1, 1, 1]);
  assert.equal(inZone(game, 0, 'exile', 'Antiquities on the Loose'), true);
});

test('two targets of one spell must be different', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const first = bury(game, 0, 'Lecturing Scornmage');
  const second = bury(game, 0, 'Summoned Dromedary');
  const pull = hand(game, 0, 'Pull from the Grave');
  rejected(game, 0, { type: 'cast', card: pull.id, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: pull.id, targets: [first.id, second.id] });
  settle(game);
  assert.equal(game.players[0].life, 22);
  assert.equal(inZone(game, 0, 'hand', 'Summoned Dromedary'), true);
});

test('Prismari gives storm: one copy for each spell cast earlier in the turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Prismari, the Inspiration');
  const wall = put(game, 1, 'Summoned Dromedary');
  cast(game, 'Duel Tactics', { targets: [wall.id] });
  settle(game);
  assert.equal(wall.damage, 1, 'no spell came before the first one');
  cast(game, 'Duel Tactics', { targets: [wall.id] });
  until(game, x => x.pending?.kind === 'targets', 'the storm copy to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [wall.id] });
  settle(game);
  assert.equal(onBf(game, wall), false, 'the second spell and its one copy finish the 4/3');
});

test('Quandrix cascades into a cheaper nonland card and puts the rest on the bottom', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Island', 3);
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Forest'), makeCard(game, 0, 'Lecturing Scornmage'));
  const size = library.length;
  cast(game, 'Quandrix, the Proof');
  settle(game);
  assert.equal(named(game, 'Quandrix, the Proof').length, 1);
  assert.equal(named(game, 'Lecturing Scornmage').length, 1);
  assert.equal(library.length, size - 1, 'the land that was exiled on the way went back');
  assert.equal(game.players[0].exile.length, 0);
});

test('Moment of Reckoning offers every mix of its two modes up to four', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  lands(game, 0, 'Swamp', 3);
  const modes = CARDS['Moment of Reckoning'].modes!;
  assert.equal(modes.length, 14);
  const first = put(game, 1, 'Summoned Dromedary');
  const second = put(game, 1, 'Lecturing Scornmage');
  const buried = bury(game, 0, 'Summoned Dromedary');
  const mode = modes.findIndex(each => each.name === 'destroy x2, return x1');
  cast(game, 'Moment of Reckoning', { mode, targets: [first.id, second.id, buried.id] });
  settle(game);
  assert.equal(onBf(game, first) || onBf(game, second), false);
  assert.equal(named(game, 'Summoned Dromedary').length, 1);
});

test('Slumbering Trudge enters with three minus X stun counters, tapped for a small X', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  cast(game, 'Slumbering Trudge', { x: 1 });
  settle(game);
  const [small] = named(game, 'Slumbering Trudge');
  assert.deepEqual([small.counters.stun, small.tapped], [2, true]);
  cast(game, 'Slumbering Trudge', { x: 3 });
  settle(game);
  const large = named(game, 'Slumbering Trudge').find((permanent: any) => permanent !== small);
  assert.deepEqual([large.counters.stun ?? 0, large.tapped], [0, false]);
});

test('Growth Curve adds a counter and then doubles them', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Island', 1);
  const mage = put(game, 0, 'Lecturing Scornmage');
  game.putCounters(mage, '+1/+1', 2);
  cast(game, 'Growth Curve', { targets: [mage.id] });
  settle(game);
  // The mage's own repartee resolves first: three counters, then one more, then doubled.
  assert.equal(counters(mage), 8);
});

test('Moseo returns a creature card no bigger than the life gained this turn', () => {
  const game = newGame('Swamp');
  put(game, 0, "Moseo, Vein's New Dean");
  const small = bury(game, 0, 'Lecturing Scornmage');
  bury(game, 0, 'Summoned Dromedary');
  game.life(0, 2);
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger to ask for its target');
  assert.equal(game.step, 'end');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [small.id]);
  ok(game, 0, { type: 'choose_targets', targets: [small.id] });
  until(game, x => named(x, 'Lecturing Scornmage').length === 1, 'the creature to return');
});

test('Pox Plague halves life, hands and permanents, rounding down', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  lands(game, 1, 'Forest', 3);
  cast(game, 'Pox Plague');
  settle(game);
  assert.deepEqual(
    game.players.map((player: any) => player.life),
    [10, 10],
  );
  assert.deepEqual(
    game.players.map((player: any) => player.hand.length),
    [4, 4],
  );
  assert.deepEqual(
    [0, 1].map(playerIndex => game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex).length),
    [3, 2],
  );
});

test('Flow State keeps two cards once an instant and a sorcery are in the graveyard', () => {
  for (const stocked of [false, true]) {
    const game = newGame('Island');
    lands(game, 0, 'Island', 2);
    if (stocked) {
      bury(game, 0, 'Rapier Wit');
      bury(game, 0, 'Duel Tactics');
    }
    const before = game.players[0].hand.length;
    cast(game, 'Flow State');
    settle(game);
    const kept = stocked ? 2 : 1;
    assert.equal(game.players[0].hand.length, before + kept);
    assert.equal(game.players[0].library.length, 33 - kept, 'the rest went to the bottom');
  }
});

test('Leech Collector is prepared by the first life gain of a turn only', () => {
  const game = newGame('Swamp');
  const collector = put(game, 0, 'Leech Collector // Bloodletting');
  game.life(0, 1);
  settle(game);
  assert.equal(collector.prepared, true);
  collector.prepared = false;
  game.life(0, 1);
  settle(game);
  assert.equal(collector.prepared, false);
});

test("Leech Collector does not count an opponent's life gain as your first", () => {
  const game = newGame('Swamp');
  const collector = put(game, 0, 'Leech Collector // Bloodletting');
  game.life(1, 3);
  settle(game);
  assert.equal(!!collector.prepared, false);
  game.life(0, 3);
  settle(game);
  assert.equal(collector.prepared, true);
});

test('Swords to Plowshares gives no life for a creature with negative power', () => {
  for (const drop of [0, 3]) {
    const game = newGame('Plains');
    lands(game, 0, 'Plains', 1);
    const emeritus = put(game, 0, 'Emeritus of Truce // Swords to Plowshares');
    emeritus.prepared = true;
    const victim = put(game, 1, 'Lecturing Scornmage');
    victim.mods.push({ p: -drop, t: 0, kws: [] });
    const ability = game.abilities(emeritus).findIndex((each: any) => each.prep);
    ok(game, 0, { type: 'activate', permanent: emeritus.id, ability, targets: [victim.id] });
    settle(game);
    assert.equal(inZone(game, 1, 'exile', 'Lecturing Scornmage'), true);
    assert.equal(game.players[1].life, drop ? 20 : 21);
    assert.equal(emeritus.prepared, false);
  }
});

test('Homesickness taps and stuns up to two different creatures', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const first = put(game, 1, 'Lecturing Scornmage');
  const second = put(game, 1, 'Summoned Dromedary');
  const before = game.players[0].hand.length;
  const card = hand(game, 0, 'Homesickness');
  rejected(game, 0, { type: 'cast', card: card.id, targets: ['P0', first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, targets: ['P0', first.id, second.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.deepEqual(
    [first, second].map(each => [each.tapped, each.counters.stun]),
    [
      [true, 1],
      [true, 1],
    ],
  );
});

test('Erode lets the controller of the destroyed creature fetch a tapped basic land, or not', () => {
  for (const answer of ['yes', 'no']) {
    const game = newGame('Plains');
    lands(game, 0, 'Plains', 1);
    const victim = put(game, 1, 'Summoned Dromedary');
    cast(game, 'Erode', { targets: [victim.id] });
    until(game, x => x.pending?.kind === 'choose' && x.pending.player === 1, 'the offer to search');
    ok(game, 1, { type: 'choose', ids: [answer] });
    if (answer === 'yes') {
      ok(game, 1, { type: 'choose', ids: [game.pending.options[0].id] });
    }
    settle(game);
    assert.equal(onBf(game, victim), false);
    const fetched = named(game, 'Forest');
    assert.equal(fetched.length, answer === 'yes' ? 1 : 0);
    if (fetched.length) {
      assert.equal(fetched[0].tapped, true);
    }
  }
});

test('Rejoinder untapping an untapped creature leaves its stun counter alone', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const interceptor = put(game, 0, 'Elite Interceptor // Rejoinder');
  interceptor.prepared = true;
  const other = put(game, 0, 'Summoned Dromedary');
  game.putCounters(other, 'stun', 1);
  const ability = game.abilities(interceptor).findIndex((each: any) => each.prep);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: interceptor.id, ability, targets: [other.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice to tap or untap');
  ok(game, 0, { type: 'choose', ids: ['untap'] });
  settle(game);
  assert.deepEqual([other.tapped, other.counters.stun], [false, 1]);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Demonic Tutor has to find a card', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const emeritus = put(game, 0, 'Emeritus of Woe // Demonic Tutor');
  emeritus.prepared = true;
  const before = game.players[0].hand.length;
  const ability = game.abilities(emeritus).findIndex((each: any) => each.prep);
  ok(game, 0, { type: 'activate', permanent: emeritus.id, ability });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  assert.equal(game.pending.min, 1);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Witherbloom makes instants and sorceries cost less for each creature you control', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  put(game, 0, 'Witherbloom, the Balancer');
  const dissertation = hand(game, 0, 'Decorum Dissertation');
  rejected(game, 0, { type: 'cast', card: dissertation.id, targets: ['P1'] }, 'insufficient_mana');
  put(game, 0, 'Lecturing Scornmage');
  put(game, 0, 'Lecturing Scornmage');
  ok(game, 0, { type: 'cast', card: dissertation.id, targets: ['P1'] });
});

test('tokens that enter together prepare Spiritcall Enthusiast with one trigger', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const enthusiast = put(game, 0, 'Spiritcall Enthusiast // Scrollboost');
  cast(game, 'Antiquities on the Loose');
  until(game, x => x.battlefield.filter((permanent: any) => permanent.token).length === 2, 'the tokens');
  step(game);
  assert.equal(game.stack.length + game.trigQ.length, 1);
  settle(game);
  assert.equal(enthusiast.prepared, true);
});

test("Killian's Confidence comes back from the graveyard when your creature connects", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const attacker = put(game, 0, 'Summoned Dromedary');
  bury(game, 0, "Killian's Confidence");
  combat(game, [attacker]);
  assert.equal(game.players[1].life, 16);
  assert.equal(inZone(game, 0, 'hand', "Killian's Confidence"), true);
});

test('Burrog Barrage is stronger after another instant or sorcery this turn', () => {
  for (const warmedUp of [false, true]) {
    const game = newGame('Forest');
    lands(game, 0, 'Forest', 2);
    lands(game, 0, 'Island', 1);
    const mine = put(game, 0, 'Summoned Dromedary');
    const theirs = put(game, 1, 'Slumbering Trudge');
    if (warmedUp) {
      cast(game, 'Fractal Anomaly');
      settle(game);
    }
    cast(game, 'Burrog Barrage', { targets: [mine.id, theirs.id] });
    settle(game);
    assert.equal(theirs.damage, warmedUp ? 5 : 4);
  }
});

test('Ancestral Anger grows with each copy of it in your graveyard', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const mage = put(game, 0, 'Lecturing Scornmage');
  bury(game, 0, 'Ancestral Anger');
  bury(game, 0, 'Ancestral Anger');
  cast(game, 'Ancestral Anger', { targets: [mage.id] });
  settle(game);
  assert.equal(game.power(mage), 1 + 3 + 1, 'three from the spell, and a counter from repartee');
  assert.equal(game.kws(mage).has('trample'), true);
});

test('End of the Hunt takes the permanent with the greatest mana value', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const small = put(game, 1, 'Lecturing Scornmage');
  const large = put(game, 1, 'Summoned Dromedary');
  cast(game, 'End of the Hunt', { targets: ['P1'] });
  settle(game);
  assert.deepEqual([onBf(game, small), onBf(game, large)], [true, false]);
  assert.equal(inZone(game, 1, 'exile', 'Summoned Dromedary'), true);
});

test('Together as One counts the colours of mana spent on it', () => {
  for (const basics of [Array(6).fill('Mountain'), ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest', 'Forest']]) {
    const game = newGame();
    for (const basic of basics) {
      put(game, 0, basic);
    }
    const colours = new Set(basics).size;
    const before = game.players[0].hand.length;
    cast(game, 'Together as One', { targets: ['P0', 'P1'] });
    settle(game);
    assert.equal(game.players[0].hand.length, before + colours);
    assert.equal(game.players[1].life, 20 - colours);
    assert.equal(game.players[0].life, 20 + colours);
  }
});

test('Flashback lets a spell in your graveyard be cast for its mana cost this turn, then exiles it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const joke = bury(game, 0, 'Impractical Joke');
  rejected(game, 0, { type: 'cast', card: joke.id });
  cast(game, 'Flashback', { targets: [joke.id] });
  settle(game);
  ok(game, 0, { type: 'cast', card: joke.id, targets: [null] });
  settle(game);
  assert.equal(inZone(game, 0, 'exile', 'Impractical Joke'), true);
  assert.equal(inZone(game, 0, 'graveyard', 'Impractical Joke'), false);
  // A second one given flashback this turn has lost it by the next turn.
  const later = bury(game, 0, 'Impractical Joke');
  lands(game, 0, 'Mountain', 1);
  cast(game, 'Flashback', { targets: [later.id] });
  settle(game);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  rejected(game, 0, { type: 'cast', card: later.id });
});

test("Impractical Joke's damage, and any other this turn, can't be prevented", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const shielded = put(game, 1, 'Summoned Dromedary');
  const other = put(game, 1, 'Summoned Dromedary');
  grant(game, shielded, 'prevent all damage');
  grant(game, other, 'prevent all damage');
  assert.equal(game.damagePerm(other, 1, new Set(), 0), 0, 'prevented before the spell');
  cast(game, 'Impractical Joke', { targets: [shielded.id] });
  settle(game);
  assert.equal(shielded.damage, 3);
  assert.equal(game.damagePerm(other, 1, new Set(), 0), 1, 'not prevented for the rest of the turn');
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.equal(game.damagePerm(other, 1, new Set(), 1), 0, 'prevented again on the next turn');
});

test('Ambitious Augmenter grows from big spells and leaves its counters on a Fractal', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  const augmenter = put(game, 0, 'Ambitious Augmenter');
  const target = put(game, 0, 'Summoned Dromedary');
  cast(game, 'Giant Growth', { targets: [target.id] });
  settle(game);
  assert.equal(counters(augmenter), 0, 'one mana is not greater than its power or toughness');
  cast(game, 'Titanic Growth', { targets: [target.id] });
  settle(game);
  assert.equal(counters(augmenter), 1);
  game.destroy(augmenter);
  settle(game);
  const [fractal] = named(game, 'Fractal');
  assert.equal(counters(fractal), 1);
  assert.equal(game.power(fractal), 1);
  // One that dies with no counters makes no token.
  game.destroy(put(game, 0, 'Ambitious Augmenter'));
  settle(game);
  assert.equal(named(game, 'Fractal').length, 1);
});

test('Tablet of Discovery mills a card you may play, and taps for two mana only for instants and sorceries', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Mountain', 3);
  cast(game, 'Tablet of Discovery');
  settle(game);
  const [tablet] = named(game, 'Tablet of Discovery');
  const [milled] = game.players[0].graveyard;
  assert.equal(milled.name, 'Forest');
  ok(game, 0, { type: 'play_land', card: milled.id });
  ok(game, 0, { type: 'activate', permanent: tablet.id, ability: 0 });
  assert.equal(game.players[0].pool.length, 2);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Fanatical Firebrand').id }, 'insufficient_mana');
  cast(game, 'Impractical Joke', { targets: [null] });
  assert.equal(game.players[0].pool.length, 1);
});

test('Great Hall of the Biblioplex pays life for spell mana and becomes a Wizard that grows as you cast', () => {
  const game = newGame('Forest');
  const hall = put(game, 0, 'Great Hall of the Biblioplex');
  lands(game, 0, 'Forest', 10);
  ok(game, 0, { type: 'activate', permanent: hall.id, ability: 0 });
  assert.equal(game.players[0].life, 19);
  ok(game, 0, { type: 'activate', permanent: hall.id, ability: 1 });
  settle(game);
  assert.equal(game.isCreature(hall), true);
  assert.equal(game.hasType(hall, 'land'), true);
  assert.equal(game.subtypes(hall).includes('Wizard'), true);
  assert.deepEqual([game.power(hall), game.toughness(hall)], [2, 4]);
  // Once it is a creature, the ability does nothing more.
  ok(game, 0, { type: 'activate', permanent: hall.id, ability: 1 });
  settle(game);
  assert.equal(game.toughness(hall), 4);
  cast(game, 'Impractical Joke', { targets: [null] });
  settle(game);
  assert.equal(game.power(hall), 3);
});

const rainbow = (game: any, playerIndex: number) => {
  for (const land of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    lands(game, playerIndex, land, 1);
  }
};

test('opus does more when five or more mana was spent on the spell, and Muse Seeker discards only below five', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  lands(game, 0, 'Plains', 1);
  const artist = put(game, 0, 'Tackle Artist');
  put(game, 0, 'Muse Seeker');
  const wall = put(game, 1, 'Summoned Dromedary');
  const held = () => game.players[0].hand.length;
  cast(game, 'Duel Tactics', { targets: [wall.id] });
  const size = held();
  settle(game);
  assert.equal(counters(artist), 1);
  assert.equal(held(), size, 'one card drawn and one discarded');
  cast(game, 'Molten Note', { x: 3, targets: [wall.id] });
  const before = held();
  settle(game);
  assert.equal(counters(artist), 3, 'two counters instead of one');
  assert.equal(held(), before + 1, 'no discard after a five-mana spell');
  assert.equal(onBf(game, wall), false, 'Molten Note dealt the five mana spent on it');
});

test('converge counts the colours of mana spent on the creature', () => {
  const game = newGame('Swamp');
  rainbow(game, 0);
  cast(game, 'Rancorous Archaic');
  settle(game);
  assert.equal(counters(named(game, 'Rancorous Archaic')[0]), 5);
  const small = put(game, 1, 'Muse Seeker');
  const big = put(game, 1, 'Tackle Artist');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 5);
  for (const permanent of game.battlefield) {
    if (game.hasType(permanent, 'land')) {
      permanent.tapped = false;
    }
  }
  game.battlefield
    .filter((permanent: any) => ['Island', 'Mountain', 'Forest'].includes(permanent.card.name))
    .forEach((permanent: any) => {
      permanent.tapped = true;
    });
  cast(game, 'Sundering Archaic');
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger to ask for its target');
  const [spec] = game.pending.data.modes[0].targets;
  assert.deepEqual(spec.candidates, [small.id], 'two colours were spent, so only mana value 2 or less');
  assert.equal(big.ctrl, 1);
});

test("Archaic's Agony exiles one card for each point of excess damage", () => {
  const game = newGame('Swamp');
  rainbow(game, 0);
  const victim = put(game, 1, 'Rancorous Archaic');
  const exiled = game.players[0].exile.length;
  cast(game, "Archaic's Agony", { targets: [victim.id] });
  settle(game);
  assert.equal(onBf(game, victim), false);
  assert.equal(game.players[0].exile.length, exiled + 3, 'five damage to a 2/2');
});

test('Wildgrowth Archaic gives a creature spell one more counter per colour spent on it', () => {
  const game = newGame('Swamp');
  const wild = put(game, 0, 'Wildgrowth Archaic');
  game.putCounters(wild, '+1/+1', 2);
  rainbow(game, 0);
  cast(game, 'Rancorous Archaic');
  settle(game);
  assert.equal(counters(named(game, 'Rancorous Archaic')[0]), 10);
});

test('Mana Sculpt adds colourless mana equal to the countered spell at your next main phase', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  put(game, 0, 'Deluge Virtuoso');
  cast(game, 'Snarl Song');
  lands(game, 0, 'Island', 3);
  cast(game, 'Mana Sculpt', { targets: [game.stack[0].id] });
  settle(game);
  assert.equal(inZone(game, 0, 'graveyard', 'Snarl Song'), true);
  assert.equal(game.players[0].pool.length, 0);
  until(game, x => x.step === 'main2' && !x.stack.length && !x.trigQ.length, 'the next main phase');
  assert.deepEqual(
    game.players[0].pool,
    Array.from({ length: 6 }, () => ['C']),
  );
});

test('Tester of the Tangential pays X and then moves X counters onto the target it chose', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const tester = put(game, 0, 'Tester of the Tangential');
  game.putCounters(tester, '+1/+1', 3);
  const friend = put(game, 0, 'Muse Seeker');
  until(game, x => x.pending?.prompt?.startsWith('You may pay'), 'the combat trigger to ask for X');
  ok(game, 0, { type: 'choose', ids: ['2'] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [friend.id] });
  settle(game);
  assert.deepEqual([counters(tester), counters(friend)], [1, 2]);
});

test('Group Project is cast again from the graveyard by tapping three creatures, then exiled', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const creatures = (inner: any) => inner.battlefield.filter((each: any) => inner.isCreature(each));
  const card = cast(game, 'Group Project');
  settle(game);
  const spirits = () => game.battlefield.filter((each: any) => game.subtypes(each).includes('Spirit'));
  put(game, 0, 'Muse Seeker');
  rejected(game, 0, { type: 'cast', card: card.id }, 'cannot_pay');
  put(game, 0, 'Muse Seeker');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  assert.equal(
    creatures(game).every((each: any) => each.tapped || game.subtypes(each).includes('Spirit')),
    true,
  );
  assert.equal(spirits().length, 2);
  assert.equal(inZone(game, 0, 'exile', 'Group Project'), true);
});

test('Soaring Stoneglider pays {1}{W} or exiles two cards from your graveyard', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Soaring Stoneglider').id }, 'cannot_pay');
  bury(game, 0, 'Forest');
  bury(game, 0, 'Forest');
  cast(game, 'Soaring Stoneglider');
  settle(game);
  assert.equal(named(game, 'Soaring Stoneglider').length, 1);
  assert.equal(game.players[0].exile.length, 2);
});

test('Wilt in the Heat costs {2} less once a card left your graveyard, and exiles the creature it kills', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  lands(game, 0, 'Plains', 1);
  const victim = put(game, 1, 'Tackle Artist');
  const wilt = hand(game, 0, 'Wilt in the Heat');
  rejected(game, 0, { type: 'cast', card: wilt.id, targets: [victim.id] }, 'insufficient_mana');
  const gone = bury(game, 0, 'Forest');
  game.putIntoGraveyard(0);
  game.take(gone);
  lands(game, 0, 'Mountain', 2);
  ok(game, 0, { type: 'cast', card: wilt.id, targets: [victim.id] });
  settle(game);
  assert.equal(onBf(game, victim), false);
  assert.equal(inZone(game, 1, 'exile', 'Tackle Artist'), true);
});

test("Fix What's Broken pays X life and returns the artifacts and creatures of mana value X", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Swamp', 2);
  bury(game, 0, 'Muse Seeker');
  bury(game, 0, 'Tackle Artist');
  cast(game, "Fix What's Broken", { x: 2 });
  settle(game);
  assert.equal(game.players[0].life, 18);
  assert.deepEqual([named(game, 'Muse Seeker').length, named(game, 'Tackle Artist').length], [1, 0]);
});

test('Fractalize makes a green and blue Fractal of size X plus 1 until end of turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const target = put(game, 1, 'Tackle Artist');
  cast(game, 'Fractalize', { x: 2, targets: [target.id] });
  settle(game);
  assert.deepEqual([game.power(target), game.toughness(target)], [3, 3]);
  assert.deepEqual(game.colorsOf(target), ['G', 'U']);
  assert.deepEqual(game.subtypes(target), ['Fractal']);
});

test('Applied Geometry copies a permanent as a 0/0 Fractal creature with six counters', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  lands(game, 0, 'Island', 2);
  const tablet = put(game, 0, 'Tablet of Discovery');
  cast(game, 'Applied Geometry', { targets: [tablet.id] });
  settle(game);
  const copy = named(game, 'Tablet of Discovery').find((each: any) => each !== tablet);
  assert.equal(game.isCreature(copy), true);
  assert.equal(game.subtypes(copy).includes('Fractal'), true);
  assert.deepEqual([game.power(copy), game.toughness(copy)], [6, 6]);
});

test("Jadzi's prepared spell is cast with the X its ability paid for, twice over", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const jadzi = put(game, 0, "Jadzi, Steward of Fate // Oracle's Gift");
  jadzi.prepared = true;
  const ability = game.abilities(jadzi).findIndex((each: any) => each.prep);
  ok(game, 0, { type: 'activate', permanent: jadzi.id, ability, x: 2 });
  settle(game);
  const fractals = game.battlefield.filter((each: any) => game.subtypes(each).includes('Fractal'));
  assert.deepEqual(fractals.map(counters), [2, 2]);
  assert.equal(game.players[0].pool.length, 0);
});

test('Rubble Rouser taps and exiles a card for {R}, and the reflexive trigger deals 1 damage', () => {
  const game = newGame('Mountain');
  const rouser = put(game, 0, 'Rubble Rouser');
  const card = bury(game, 0, 'Forest');
  ok(game, 0, { type: 'activate', permanent: rouser.id, ability: 0 });
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: [card.id] });
  }
  assert.equal(game.players[0].pool.length, 1);
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(game.players[0].exile.length, 1);
});

test('Diary of Dreams costs {1} less for each page counter', () => {
  const game = newGame('Mountain');
  const diary = put(game, 0, 'Diary of Dreams');
  lands(game, 0, 'Mountain', 4);
  rejected(game, 0, { type: 'activate', permanent: diary.id, ability: 0 }, 'insufficient_mana');
  const wall = put(game, 1, 'Summoned Dromedary');
  lands(game, 0, 'Mountain', 1);
  cast(game, 'Duel Tactics', { targets: [wall.id] });
  settle(game);
  assert.equal(diary.counters.page, 1);
  ok(game, 0, { type: 'activate', permanent: diary.id, ability: 0 });
  settle(game);
  assert.equal(game.battlefield.filter((each: any) => each.card.name === 'Mountain' && !each.tapped).length, 0);
});

test('Petrified Hamlet stops the non-mana abilities of the land it names and gives those lands {T}: Add {C}', () => {
  const game = newGame('Plains');
  const hall = put(game, 0, 'Great Hall of the Biblioplex');
  lands(game, 0, 'Plains', 5);
  const hamlet = hand(game, 0, 'Petrified Hamlet');
  ok(game, 0, { type: 'play_land', card: hamlet.id });
  until(game, x => x.pending?.kind === 'name', 'the name to be asked for');
  ok(game, 0, { type: 'name_card', name: 'Great Hall of the Biblioplex' });
  settle(game);
  rejected(game, 0, { type: 'activate', permanent: hall.id, ability: 1 });
  ok(game, 0, { type: 'activate', permanent: hall.id, ability: 0 });
  assert.equal(game.players[0].pool.length, 1, 'its mana ability still works');
});

test('Resonating Lute gives your lands two mana of one colour for spells, and draws with seven cards in hand', () => {
  const game = newGame('Forest');
  const lute = put(game, 0, 'Resonating Lute');
  const [forest] = lands(game, 0, 'Forest', 1);
  const given = game.abilities(forest).findIndex((each: any) => each.text.includes('two mana'));
  ok(game, 0, { type: 'activate', permanent: forest.id, ability: given });
  ok(game, 0, { type: 'choose', ids: ['R'] });
  assert.deepEqual(game.players[0].pool, [['R'], ['R']]);
  const draw = game.abilities(lute).length - 1;
  while (game.players[0].hand.length > 6) {
    game.players[0].hand.pop();
  }
  rejected(game, 0, { type: 'activate', permanent: lute.id, ability: draw });
  hand(game, 0, 'Forest');
  ok(game, 0, { type: 'activate', permanent: lute.id, ability: draw });
});

test("Professor Dellian Fel's emblem makes an opponent lose the life you gain", () => {
  const game = newGame('Swamp');
  const fel = put(game, 0, 'Professor Dellian Fel');
  game.putCounters(fel, 'loyalty', 6);
  ok(game, 0, { type: 'activate', permanent: fel.id, ability: 3 });
  settle(game);
  game.life(0, 3);
  settle(game);
  assert.equal(game.players[1].life, 17);
});

test('Scheming Silvertongue becomes prepared in the second main phase only after two life gained', () => {
  for (const gain of [1, 2]) {
    const game = newGame('Swamp');
    const tongue = put(game, 0, 'Scheming Silvertongue // Sign in Blood');
    game.life(0, gain);
    until(game, x => x.step === 'main2' && !x.stack.length && !x.trigQ.length, 'the second main phase');
    assert.equal(!!tongue.prepared, gain >= 2);
  }
});

test('Ennis returns the creature it exiled at the next end step and then grows', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const friend = put(game, 0, 'Muse Seeker');
  cast(game, 'Ennis, Debate Moderator');
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [friend.id] });
  settle(game);
  assert.equal(onBf(game, friend), false);
  until(game, x => x.turn === 2, 'the next turn');
  const [ennis] = named(game, 'Ennis, Debate Moderator');
  assert.equal(named(game, 'Muse Seeker').length, 1);
  assert.equal(counters(ennis), 1);
});

test('Sundering Archaic still exiles by its colours after it has left, and never offers an emblem', () => {
  const game = newGame('Swamp');
  rainbow(game, 0);
  lands(game, 0, 'Plains', 1);
  const big = put(game, 1, 'Tackle Artist');
  game.enter(game.newCard('Professor Dellian Fel emblem', 1), 1, { token: true });
  cast(game, 'Sundering Archaic');
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger to ask for its target');
  const [spec] = game.pending.data.modes[0].targets;
  assert.deepEqual(spec.candidates, [big.id], 'the emblem is not a permanent');
  ok(game, 0, { type: 'choose_targets', targets: [big.id] });
  game.leave(named(game, 'Sundering Archaic')[0], 'graveyard');
  settle(game);
  assert.equal(inZone(game, 1, 'exile', 'Tackle Artist'), true);
});

test('Fractals are created through the effects that change how many tokens are made', () => {
  const game = newGame('Forest');
  game.addRule(
    0,
    'tripling',
    {
      h: {
        tokens: (_game: any, _source: any, _player: number, specs: any[]) =>
          specs.map(spec => ({ ...spec, n: 3 * spec.n })),
      },
    },
    () => false,
  );
  lands(game, 0, 'Forest', 6);
  cast(game, 'Snarl Song');
  settle(game);
  const fractals = game.battlefield.filter((each: any) => game.subtypes(each).includes('Fractal'));
  assert.deepEqual(fractals.map(counters), [1, 1, 1, 1, 1, 1]);
});

test('Brush Off costs {1}{U} less when it counters an instant or sorcery spell', () => {
  const game = newGame('Island');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lightning Strike').id, targets: ['P1'] });
  const strike = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Brush Off').id, targets: [strike.id] });
  settle(game);
  assert.equal(game.players[1].life, 20);
});

test('Zaffai and the Tempests lets one instant or sorcery from hand be cast free each turn', () => {
  const game = newGame('Island');
  put(game, 0, 'Zaffai and the Tempests');
  const first = hand(game, 0, 'Lightning Strike');
  const second = hand(game, 0, 'Lightning Strike');
  const free = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  ok(game, 0, { type: 'cast', card: first.id, targets: ['P1'], permit: free.permit });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(
    game.view(0).decision.cast.some((entry: any) => entry.card === second.id),
    false,
    'once each turn',
  );
});

test('Divergent Equation returns up to X instants and sorceries, then exiles itself', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const cards = ['Shock', 'Lightning Strike', 'Bear Cub'].map(name => makeCard(game, 0, name));
  game.players[0].graveyard.push(...cards);
  const spell = hand(game, 0, 'Divergent Equation');
  rejected(game, 0, { type: 'cast', card: spell.id, x: 2, targets: [cards[0].id, cards[2].id] });
  ok(game, 0, { type: 'cast', card: spell.id, x: 2, targets: [cards[0].id, null] });
  resolveAll(game);
  assert.equal(game.players[0].hand.includes(cards[0]), true);
  assert.equal(game.players[0].graveyard.includes(cards[1]), true);
  assert.equal(game.players[0].exile.includes(spell), true);
});

test('Rabid Attack gives each target +1/+0 and a dies trigger that draws a card, until end of turn', () => {
  const game = newGame('Swamp', 'Swamp');
  const [first, second] = [put(game, 0, 'Savannah Lions'), put(game, 0, 'Savannah Lions')];
  lands(game, 0, 'Swamp', 2);
  const card = hand(game, 0, 'Rabid Attack');
  ok(game, 0, { type: 'cast', card: card.id, targets: [first.id, second.id] });
  settle(game);
  assert.equal(game.power(first), 3);
  const before = game.players[0].hand.length;
  game.leave(first, 'graveyard');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.power(second), 2);
  const later = game.players[0].hand.length;
  game.leave(second, 'graveyard');
  settle(game);
  assert.equal(game.players[0].hand.length, later, 'the ability ended with the turn');
});

test('Choreographed Sparks copies a creature spell into a hasty token that is sacrificed at the end step, and cannot be copied', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Plains', 1);
  const lionsCard = hand(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: lionsCard.id });
  const lionsSpell = game.stack.at(-1);
  const sparks = hand(game, 0, 'Choreographed Sparks');
  ok(game, 0, { type: 'cast', card: sparks.id, mode: 1, targets: [lionsSpell.id] });
  assert.equal(game.stack.at(-1).uncopiable, true);
  assert.equal(game.copySpell(game.stack.at(-1), 0), undefined);
  settle(game);
  const token = named(game, 'Savannah Lions').find((x: any) => x.token);
  assert.ok(token, 'the copy became a token');
  assert.equal(game.kws(token).has('haste'), true);
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(game.battlefield.includes(token), false);
  assert.equal(named(game, 'Savannah Lions').length, 1);
});

test('Silverquill: an instant may be cast with casualty 1, sacrificing a creature to copy it', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  put(game, 0, 'Silverquill, the Disputant');
  const lions = put(game, 0, 'Savannah Lions');
  const opt = hand(game, 0, 'Opt');
  const option = game.legal(0).cast.find((entry: any) => entry.card === opt.id);
  assert.ok(option.casualtyOptions.includes(lions.id));
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: opt.id, casualty: lions.id });
  assert.equal(onBf(game, lions), false, 'the creature was sacrificed as the spell was cast');
  settle(game);
  assert.equal(game.players[0].hand.length, before - 1 + 2, 'Opt and its copy each drew a card');
  const other = put(game, 0, 'Savannah Lions');
  const creatureSpell = { type: 'cast', card: hand(game, 0, 'Savannah Lions').id, casualty: other.id };
  rejected(game, 0, creatureSpell, 'bad_action');
});

test('Lorehold: the first instant or sorcery drawn in a turn may be cast for its miracle cost of {2}', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Lorehold, the Historian');
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Shock'), makeCard(game, 0, 'Shock'));
  game.draw(0, 1);
  until(game, x => x.pending?.kind === 'choose', 'the miracle question');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.kind === 'targets', 'the spell’s target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 2, 'it cost {2}');
  game.draw(0, 1);
  assert.equal(game.trigQ.length + game.stack.length, 0, 'the second card drawn this turn is no miracle');
});

test('Emeritus of Truce counts creatures only after its Inkling has entered', () => {
  for (const theirs of [3, 4]) {
    const game = newGame('Plains');
    lands(game, 0, 'Plains', 3);
    const host = put(game, 0, 'Summoned Dromedary');
    // Moonlit Meditation asks whether to copy instead, so the Inkling waits for that answer.
    put(game, 0, 'Moonlit Meditation', { attachTo: host.id });
    for (let i = 0; i < theirs; i += 1) {
      put(game, 1, 'Summoned Dromedary');
    }
    cast(game, 'Emeritus of Truce // Swords to Plowshares');
    until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P0'] });
    until(game, x => x.pending?.kind === 'choose', 'the offer to copy instead');
    ok(game, 0, { type: 'choose', ids: ['no'] });
    settle(game);
    const [emeritus] = named(game, 'Emeritus of Truce // Swords to Plowshares');
    assert.equal(named(game, 'Inkling').length, 1);
    assert.equal(!!emeritus.prepared, theirs === 4, `${theirs} creatures against your three`);
  }
});

test('Scrollboost cannot target the same creature twice', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const enthusiast = put(game, 0, 'Spiritcall Enthusiast // Scrollboost');
  enthusiast.prepared = true;
  const ability = game.abilities(enthusiast).findIndex((each: any) => each.prep);
  const act = (targets: string[]) => ({ type: 'activate', permanent: enthusiast.id, ability, targets });
  rejected(game, 0, act([enthusiast.id, enthusiast.id]), 'illegal_target');
  ok(game, 0, act([enthusiast.id]));
  settle(game);
  assert.equal(game.power(enthusiast), 5);
});

test('Rabid Attack can target any number of creatures, more than six too', () => {
  const game = newGame('Swamp');
  const lions = Array.from({ length: 7 }, () => put(game, 0, 'Savannah Lions'));
  lands(game, 0, 'Swamp', 2);
  cast(game, 'Rabid Attack', { targets: lions.map(lion => lion.id) });
  settle(game);
  assert.deepEqual(
    lions.map(lion => game.power(lion)),
    Array(7).fill(3),
  );
});

test('Arnyn looks at a creature as it last existed, with a lord that died beside it', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Arnyn, Deathbloom Botanist');
  const lord = put(game, 0, "Bard's Company");
  const mage = put(game, 0, 'Lecturing Scornmage');
  assert.equal(game.power(mage), 2);
  game.destroyAll([lord, mage]);
  settle(game);
  assert.equal(game.players[1].life, 20, 'the 1/1 died as a 2/2');
  const small = put(game, 0, 'Lecturing Scornmage');
  game.destroy(small);
  settle(game);
  assert.equal(game.players[1].life, 18);
});

test('Withering Curse with infusion destroys all creatures at once', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  put(game, 0, 'Lecturing Scornmage');
  put(game, 1, 'Summoned Dromedary');
  game.life(0, 1);
  const batches: number[] = [];
  const destroyAll = game.destroyAll.bind(game);
  game.destroyAll = (permanents: any[]) => {
    batches.push(permanents.length);
    return destroyAll(permanents);
  };
  cast(game, 'Withering Curse');
  settle(game);
  assert.deepEqual(batches, [2]);
  assert.equal(game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length, 0);
});

test('Pox Plague sacrifices, and does not count an emblem as a permanent', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const fel = put(game, 0, 'Professor Dellian Fel');
  game.putCounters(fel, 'loyalty', 6);
  ok(game, 0, { type: 'activate', permanent: fel.id, ability: 3 });
  settle(game);
  const isEmblem = (permanent: any) => game.defOf(permanent).types.includes('emblem');
  const ours = () => game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && !isEmblem(permanent));
  assert.equal(ours().length, 7);
  cast(game, 'Pox Plague');
  settle(game);
  assert.equal(ours().length, 4, 'half of seven permanents, rounded down, are sacrificed');
  assert.equal(game.battlefield.filter(isEmblem).length, 1);
  assert.equal(game.players[0].stats.sacrificed, 3);
});

test('Postmortem Professor returns only the card that was in the graveyard as it was activated', () => {
  for (const moved of [false, true]) {
    const game = newGame('Swamp');
    lands(game, 0, 'Swamp', 2);
    const professor = bury(game, 0, 'Postmortem Professor');
    bury(game, 0, 'Duel Tactics');
    ok(game, 0, { type: 'activate', permanent: professor.id, ability: 0 });
    until(game, x => x.stack.length === 1 && !x.pending, 'the ability on the stack');
    if (moved) {
      game.move(professor, 'exile');
      game.move(professor, 'graveyard');
    }
    settle(game);
    assert.equal(named(game, 'Postmortem Professor').length, moved ? 0 : 1);
  }
});

test('Mica sacrifices the artifact it is given, and copies the spell', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const mica = put(game, 0, 'Mica, Reader of Ruins');
  const ark = put(game, 0, 'Ark of Hunger');
  cast(game, 'Germination Practicum');
  until(game, x => x.pending?.kind === 'choose', 'the choice of an artifact to sacrifice');
  ok(game, 0, { type: 'choose', ids: [ark.id] });
  settle(game);
  assert.equal(onBf(game, ark), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(counters(mica), 4, 'the spell and its copy each put two counters on Mica');
});

test('Planar Engineering sacrifices its two lands', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  cast(game, 'Planar Engineering');
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 2);
});

test('Pestbrood Sloth makes its two Pests in one event', () => {
  const game = newGame('Forest');
  const sloth = put(game, 0, 'Pestbrood Sloth');
  const made: number[] = [];
  const createTokens = game.createTokens.bind(game);
  game.createTokens = (playerIndex: number, specs: any[]) => {
    made.push(specs.reduce((total, spec) => total + spec.n, 0));
    return createTokens(playerIndex, specs);
  };
  game.destroy(sloth);
  settle(game);
  assert.deepEqual(made, [2]);
  assert.equal(named(game, 'Pest').length, 2);
});

test('Emil puts the counters on the Fractal it makes, one for each differently named land', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Island', 2);
  const emil = put(game, 0, 'Emil, Vastlands Roamer');
  const ability = game.abilities(emil).findIndex((each: any) => each.text?.startsWith('{4}{G}'));
  ok(game, 0, { type: 'activate', permanent: emil.id, ability });
  settle(game);
  const [fractal] = named(game, 'Fractal');
  assert.equal(counters(fractal), 2);
  assert.equal(counters(emil), 0);
});

test('Bind to Life and Ark of Hunger mill the way the engine does, through its replacements', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  put(game, 1, 'The Water Crystal');
  const scavenger = put(game, 0, 'Vastlands Scavenger // Bind to Life');
  scavenger.prepared = true;
  const prep = game.abilities(scavenger).findIndex((each: any) => each.prep);
  ok(game, 0, { type: 'activate', permanent: scavenger.id, ability: prep });
  settle(game);
  assert.equal(game.players[0].graveyard.length, 11, 'seven cards plus four');
  const ark = put(game, 0, 'Ark of Hunger');
  ok(game, 0, { type: 'activate', permanent: ark.id, ability: 0 });
  settle(game);
  assert.equal(game.players[0].graveyard.length, 16, 'one card plus four');
});

test("Conciliator's Duelist does not return a card that left exile and came back as a new object", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, "Conciliator's Duelist");
  const victim = put(game, 1, 'Summoned Dromedary');
  cast(game, 'Duel Tactics', { targets: [victim.id] });
  until(game, x => x.pending?.kind === 'targets', 'the repartee target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [victim.id] });
  settle(game);
  const { card } = victim;
  assert.equal(game.players[1].exile.includes(card), true);
  game.take(card);
  game.players[1].exile.push(card);
  until(game, x => x.step === 'end', 'the end step');
  settle(game);
  assert.equal(named(game, 'Summoned Dromedary').length, 0);
  assert.equal(game.players[1].exile.includes(card), true);
});

test("Dina's Guidance puts the card into the graveyard through the graveyard's replacements", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Forest', 1);
  put(game, 1, 'Rest in Peace');
  const found = makeCard(game, 0, 'Summoned Dromedary');
  game.players[0].library.unshift(found);
  cast(game, "Dina's Guidance");
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: [found.id] });
  until(game, x => x.pending?.kind === 'choose', 'hand or graveyard');
  ok(game, 0, { type: 'choose', ids: ['graveyard'] });
  settle(game);
  assert.equal(game.players[0].exile.includes(found), true, 'Rest in Peace exiles it instead');
});

test('Nita cannot sacrifice a creature that cannot be sacrificed', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const nita = put(game, 0, 'Nita, Forum Conciliator');
  const lions = put(game, 0, 'Savannah Lions');
  grant(game, lions, "can't be sacrificed");
  const spent = bury(game, 1, 'Duel Tactics');
  const ability = game.abilities(nita).findIndex((each: any) => each.text?.startsWith('{2}'));
  rejected(game, 0, { type: 'activate', permanent: nita.id, ability, targets: [spent.id] }, 'cannot_pay');
  assert.equal(onBf(game, lions), true);
});

test("Teacher's Pest does not return a card that left the graveyard and came back (CR 400.7)", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Forest', 2);
  const pest = bury(game, 0, "Teacher's Pest");
  ok(game, 0, { type: 'activate', permanent: pest.id, ability: 0 });
  game.move(pest, 'exile');
  game.move(pest, 'graveyard');
  settle(game);
  assert.equal(game.players[0].graveyard.includes(pest), true);
  assert.equal(named(game, "Teacher's Pest").length, 0);
  ok(game, 0, { type: 'activate', permanent: pest.id, ability: 0 });
  settle(game);
  assert.equal(named(game, "Teacher's Pest")[0]?.tapped, true);
});

test('Zaffai and the Tempests lets the instant face of an adventurer card be cast free', () => {
  const game = newGame('Island');
  put(game, 0, 'Zaffai and the Tempests');
  const virtue = hand(game, 0, 'Virtue of Loyalty // Ardenvale Fealty');
  const permits = game.permits(0).filter((each: any) => each.c === virtue);
  const which = permits.findIndex((each: any) => each.face === 'Ardenvale Fealty');
  assert.notEqual(which, -1);
  ok(game, 0, { type: 'cast', card: virtue.id, permit: which });
  settle(game);
  assert.equal(named(game, 'Knight').length, 1);
});

test('Additive Evolution puts its three counters on the Fractal, not on itself', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  cast(game, 'Additive Evolution');
  settle(game);
  const [token] = named(game, 'Fractal');
  assert.equal(counters(token), 3);
  assert.equal(counters(named(game, 'Additive Evolution')[0]), 0);
});

test('Wild Hypothesis makes an X/X Fractal and surveils 2', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  cast(game, 'Wild Hypothesis', { x: 3 });
  until(game, x => x.pending?.prompt?.startsWith('Surveil 2'), 'the surveil');
  ok(game, 0, { type: 'choose', ids: [] });
  settle(game);
  const [token] = named(game, 'Fractal');
  assert.equal(counters(token), 3);
  assert.equal(game.power(token), 3);
});
