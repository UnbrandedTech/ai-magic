import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  combat,
  hand,
  lands,
  makeCard,
  newGame,
  ok,
  onBf,
  put,
  rejected,
  resolveAll,
  until,
} from '../rules/harness.ts';

// Checks for Aetherdrift's hand-written cards, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const use = (game: any, permanent: any, has: string, extra: any = {}) =>
  ok(game, 0, { type: 'activate', permanent: permanent.id, ability: abilityAt(game, permanent, has), ...extra });
const speedOf = (game: any, playerIndex: number) => game.players[playerIndex].speed ?? 0;
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const target = (game: any, targets: (string | null)[], mode?: number) =>
  ok(game, game.pending.player, { type: 'choose_targets', targets, mode });
// Puts a permanent onto the battlefield with its enters triggers, as an effect would.
const arrive = (game: any, playerIndex: number, name: string) => {
  const permanent = game.enter(makeCard(game, playerIndex, name), playerIndex);
  game.advance();
  return permanent;
};

test('crewing a Vehicle makes it an artifact creature until end of turn', () => {
  const game = newGame();
  const unit = put(game, 0, 'Air Response Unit');
  const pilot = put(game, 0, 'Camera Launcher');
  assert.equal(game.isCreature(unit), false);
  use(game, unit, 'Crew');
  settle(game);
  assert.equal(game.isCreature(unit), true);
  assert.equal(pilot.tapped, true);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.isCreature(unit), false);
});

test('a Mount triggers on attacking only while saddled', () => {
  for (const saddled of [true, false]) {
    const game = newGame();
    const mustang = put(game, 0, 'Brightfield Mustang');
    const rider = put(game, 0, 'Camera Launcher');
    if (saddled) {
      use(game, mustang, 'Saddle');
      if (game.pending) {
        choose(game, rider.id);
      }
      settle(game);
      assert.equal(rider.tapped, true);
    }
    combat(game, [mustang]);
    assert.equal(mustang.counters['+1/+1'] ?? 0, saddled ? 1 : 0);
    assert.equal(mustang.tapped, !saddled, 'the saddled Mustang untaps as it attacks');
  }
});

test('speed starts at 1 and rises once on each of your turns when an opponent loses life', () => {
  const game = newGame();
  game.life(1, -1);
  const walker = put(game, 0, 'Walking Sarcophagus');
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 1, 'life lost before the engines started does not count');
  game.life(1, -1);
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 2);
  game.life(1, -1);
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 2, 'only once each turn');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  game.life(1, -1);
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 2, "not on another player's turn");
  assert.equal(speedOf(game, 1), 0, 'a player with no engines has no speed');
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  game.life(1, -1);
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 3);
  assert.deepEqual([game.power(walker), game.toughness(walker)], [2, 1]);
  game.players[0].speed = 4;
  assert.deepEqual([game.power(walker), game.toughness(walker)], [3, 3], 'its max speed ability applies');
  until(game, x => x.turn === 5 && x.step === 'main1', 'another turn of yours');
  game.life(1, -1);
  game.advance();
  settle(game);
  assert.equal(speedOf(game, 0), 4, 'max speed is 4');
});

test('an exhaust ability is activated once, unless Elvish Refueler allows it again', () => {
  const game = newGame();
  lands(game, 0, 'Island', 10);
  const engineer = put(game, 0, 'Skystreak Engineer');
  put(game, 0, "Rangers' Aetherhive");
  use(game, engineer, 'Exhaust');
  settle(game);
  assert.equal(engineer.counters['+1/+1'], 2);
  assert.equal(
    game.battlefield.filter((permanent: any) => permanent.token).length,
    1,
    'the Aetherhive saw the exhaust ability',
  );
  assert.equal(
    game.legal(0).activate.some((entry: any) => entry.permanent === engineer.id),
    false,
  );
  rejected(game, 0, { type: 'activate', permanent: engineer.id, ability: abilityAt(game, engineer, 'Exhaust') });
  put(game, 0, 'Elvish Refueler');
  rejected(game, 0, { type: 'activate', permanent: engineer.id, ability: abilityAt(game, engineer, 'Exhaust') });
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  use(game, engineer, 'Exhaust');
  settle(game);
  assert.equal(engineer.counters['+1/+1'], 4, 'the first exhaust ability of your turn may be one already used');
  rejected(game, 0, { type: 'activate', permanent: engineer.id, ability: abilityAt(game, engineer, 'Exhaust') });
});

test('cycling discards the card and triggers its own ability', () => {
  const game = newGame();
  lands(game, 0, 'Island', 4);
  const mako = put(game, 0, 'Marauding Mako');
  const wurm = put(game, 1, 'Hazard of the Dunes');
  const heavy = hand(game, 0, "Howler's Heavy");
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: heavy.id, ability: 0 });
  choose(game, ...game.pending.options.map((option: any) => option.id));
  target(game, [wurm.id]);
  settle(game);
  assert.equal(game.power(wurm), 1);
  assert.equal(mako.counters['+1/+1'], 1, 'the Mako saw the discard');
  assert.equal(game.players[0].hand.length, before, 'one card left the hand and one was drawn');
  assert.equal(game.players[0].graveyard.includes(heavy), true);
});

test('Webstrike Elite destroys only a permanent whose mana value is the X that was paid', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 5);
  const launcher = put(game, 1, 'Camera Launcher');
  const matrix = put(game, 1, 'Guidelight Matrix');
  ok(game, 0, { type: 'activate', permanent: hand(game, 0, 'Webstrike Elite').id, ability: 0 });
  choose(game, '3');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [launcher.id]);
  target(game, [launcher.id]);
  settle(game);
  assert.equal(game.battlefield.includes(launcher), false);
  assert.equal(game.battlefield.includes(matrix), true);
  assert.equal(
    game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped).length,
    5,
    'X was paid on top of the two green mana',
  );
});

test('Monument to Endurance offers each mode once a turn', () => {
  const game = newGame();
  put(game, 0, 'Monument to Endurance');
  const cards = Array.from({ length: 4 }, () => hand(game, 0, 'Forest'));
  game.discardCards(0, cards.slice(0, 2));
  game.advance();
  assert.equal(game.pending.data.modes.length, 3);
  target(game, [], 2);
  assert.equal(game.pending.data.modes.length, 2, 'the mode on the stack is not offered to the second trigger');
  target(game, [], 0);
  settle(game);
  assert.equal(game.players[1].life, 17);
  const before = game.players[0].hand.length;
  game.discardCards(0, [cards[2]]);
  game.advance();
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1, 'the one mode left is the Treasure');
  game.discardCards(0, [cards[3]]);
  game.advance();
  settle(game);
  assert.equal(game.players[0].hand.length, before - 2, 'nothing is left to choose for a fourth discard');
});

test('Riverchurn Monument takes each player as a target once at most', () => {
  const game = newGame();
  lands(game, 0, 'Island', 1);
  const monument = put(game, 0, 'Riverchurn Monument');
  const ability = abilityAt(game, monument, 'two cards');
  rejected(game, 0, { type: 'activate', permanent: monument.id, ability, targets: ['P1', 'P1'] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: monument.id, ability, targets: [null, 'P1'] });
  settle(game);
  assert.equal(game.players[1].graveyard.length, 2);
  assert.equal(game.players[0].graveyard.length, 0);
});

test('Cloudspire Skycycle puts its two counters on one target or one on each of two', () => {
  for (const both of [true, false]) {
    const game = newGame();
    const first = put(game, 0, 'Camera Launcher');
    const second = put(game, 0, 'Air Response Unit');
    arrive(game, 0, 'Cloudspire Skycycle');
    rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id] });
    target(game, both ? [first.id, second.id] : [first.id, null]);
    settle(game);
    assert.equal(first.counters['+1/+1'], both ? 1 : 2);
    assert.equal(second.counters['+1/+1'] ?? 0, both ? 1 : 0);
  }
});

test('Rise from the Wreck cannot return one card for two of its targets', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  const mustang = makeCard(game, 0, 'Brightfield Mustang');
  game.players[0].graveyard.push(mustang);
  const rise = hand(game, 0, 'Rise from the Wreck');
  rejected(game, 0, { type: 'cast', card: rise.id, targets: [mustang.id, mustang.id, null, null] });
  ok(game, 0, { type: 'cast', card: rise.id, targets: [null, mustang.id, null, null] });
  settle(game);
  assert.equal(game.players[0].hand.includes(mustang), true);
});

test('a Verge makes its second colour only beside a land of the right type', () => {
  const game = newGame();
  put(game, 0, 'Bleachbone Verge');
  const white = { generic: 0, pips: [['W']] };
  assert.equal(game.plan(0, white), null);
  assert.notEqual(game.plan(0, { generic: 0, pips: [['B']] }), null);
  put(game, 0, 'Swamp');
  assert.notEqual(game.plan(0, white), null);
  assert.equal(game.plan(0, { generic: 0, pips: [['W'], ['B'], ['B']] }), null, 'one land, one mana');
});

test('Dune Drifter returns a card whose mana value is X or less', () => {
  for (const x of [2, 3]) {
    const game = newGame();
    lands(game, 0, 'Plains', 3);
    lands(game, 0, 'Swamp', 2);
    game.players[0].graveyard.push(makeCard(game, 0, 'Camera Launcher'));
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dune Drifter').id, x });
    until(game, now => named(now, 'Dune Drifter').length === 1, 'the Drifter to resolve');
    if (game.pending?.kind === 'targets') {
      target(game, [game.players[0].graveyard[0].id]);
    }
    settle(game);
    assert.equal(named(game, 'Camera Launcher').length, x === 3 ? 1 : 0);
  }
});

test('Midnight Mangler is a creature on other turns only', () => {
  const game = newGame();
  const mangler = put(game, 0, 'Midnight Mangler');
  assert.equal(game.isCreature(mangler), false);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(game.isCreature(mangler), true);
});

test('Spikeshell Harrier slows down an opponent who is ahead, but never below 1', () => {
  for (const [theirs, after] of [
    [3, 2],
    [1, 1],
  ]) {
    const game = newGame();
    game.players[1].speed = theirs;
    const wurm = put(game, 1, 'Hazard of the Dunes');
    arrive(game, 0, 'Spikeshell Harrier');
    if (game.pending?.kind === 'targets') {
      target(game, [wurm.id]);
    }
    settle(game);
    assert.equal(game.battlefield.includes(wurm), false);
    assert.equal(speedOf(game, 1), after);
  }
});

test('Thunderous Velocipede gives one counter to a cheap arrival and three to a costly one', () => {
  const game = newGame();
  assert.equal(put(game, 0, 'Thunderous Velocipede').counters['+1/+1'] ?? 0, 0, 'not itself');
  assert.equal(put(game, 0, 'Camera Launcher').counters['+1/+1'], 1);
  assert.equal(put(game, 0, 'Autarch Mammoth').counters['+1/+1'], 3);
  assert.equal(put(game, 1, 'Camera Launcher').counters['+1/+1'] ?? 0, 0);
  assert.equal(put(game, 0, 'Guidelight Matrix').counters['+1/+1'] ?? 0, 0, 'neither a creature nor a Vehicle');
});

test('Collision Course counts creatures and Vehicles you control', () => {
  const game = newGame();
  lands(game, 0, 'Plains', 2);
  put(game, 0, 'Camera Launcher');
  put(game, 0, 'Air Response Unit');
  put(game, 0, 'Guidelight Matrix');
  const wurm = put(game, 1, 'Hazard of the Dunes');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Collision Course').id, mode: 0, targets: [wurm.id] });
  settle(game);
  assert.equal(wurm.damage, 2);
});

test('Demonic Junker grows only when a creature of yours was destroyed', () => {
  for (const own of [true, false]) {
    const game = newGame();
    const mine = put(game, 0, 'Camera Launcher');
    const theirs = put(game, 1, 'Camera Launcher');
    const junker = arrive(game, 0, 'Demonic Junker');
    target(game, [own ? mine.id : null, theirs.id]);
    settle(game);
    assert.equal(game.battlefield.includes(theirs), false);
    assert.equal(game.battlefield.includes(mine), !own);
    assert.equal(junker.counters['+1/+1'] ?? 0, own ? 2 : 0);
  }
});

test('Night Market asks for its colour as it is played', () => {
  const game = newGame();
  const market = hand(game, 0, 'Night Market');
  ok(game, 0, { type: 'play_land', card: market.id });
  choose(game, 'R');
  const [land] = named(game, 'Night Market');
  assert.equal(land.note, 'R');
  assert.equal(land.tapped, true);
  land.tapped = false;
  assert.notEqual(game.plan(0, { generic: 0, pips: [['R']] }), null);
  assert.equal(game.plan(0, { generic: 0, pips: [['G']] }), null);
});

test('Repurposing Bay finds an artifact that costs one more than the one sacrificed', () => {
  const game = newGame();
  lands(game, 0, 'Island', 2);
  const bay = put(game, 0, 'Repurposing Bay');
  put(game, 0, 'Camera Launcher');
  const board = makeCard(game, 0, "Racers' Scoreboard");
  game.players[0].library.push(board, makeCard(game, 0, 'Skybox Ferry'));
  use(game, bay, 'Sacrifice another artifact');
  until(game, x => !!x.pending, 'the search');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.label),
    ["Racers' Scoreboard"],
  );
  choose(game, game.pending.options[0].id);
  settle(game);
  assert.equal(named(game, "Racers' Scoreboard").length, 1);
  assert.equal(named(game, 'Skybox Ferry').length, 0);
});

test('Alacrian Armory saddles a Mount or wakes a Vehicle at the beginning of combat', () => {
  const game = newGame();
  put(game, 0, 'Alacrian Armory');
  const unit = put(game, 0, 'Air Response Unit');
  until(game, x => x.pending?.kind === 'targets', 'the Armory to trigger');
  target(game, [unit.id]);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.equal(game.isCreature(unit), true);
  assert.equal(game.toughness(unit), 4, 'and it gets the +0/+1 while it is a creature');
});

test("Valor's Flagship cycles for X Pilots, and a Pilot crews as though its power were 2 greater", () => {
  const game = newGame();
  lands(game, 0, 'Plains', 4);
  const flagship = hand(game, 0, "Valor's Flagship");
  ok(game, 0, { type: 'activate', permanent: flagship.id, ability: 0 });
  choose(game, '1');
  settle(game);
  const [pilot] = named(game, 'Pilot 1/1');
  assert.equal(named(game, 'Pilot 1/1').length, 1);
  const ship = put(game, 0, "Valor's Flagship");
  use(game, ship, 'Crew');
  if (game.pending) {
    choose(game, pilot.id);
  }
  settle(game);
  assert.equal(pilot.tapped, true);
  assert.equal(game.isCreature(ship), true, 'a 1/1 Pilot is enough for crew 3');
});

test('Interface Ace crews with its toughness and untaps once on your turn', () => {
  const game = newGame();
  const ace = put(game, 0, 'Interface Ace');
  const ship = put(game, 0, "Valor's Flagship");
  use(game, ship, 'Crew');
  if (game.pending) {
    choose(game, ace.id);
  }
  settle(game);
  assert.equal(game.isCreature(ship), true, 'its toughness of 4 crews a crew 3 Vehicle');
  assert.equal(ace.tapped, false, 'it untapped');
  game.tap(ace);
  game.advance();
  settle(game);
  assert.equal(ace.tapped, true, 'only once each turn');
});

test('Reckless Velocitaur pumps the Vehicle it crews during your main phase', () => {
  const game = newGame();
  const taur = put(game, 0, 'Reckless Velocitaur');
  const unit = put(game, 0, 'Air Response Unit');
  use(game, unit, 'Crew');
  if (game.pending) {
    choose(game, taur.id);
  }
  settle(game);
  assert.equal(game.power(unit), 5);
  assert.equal(game.kws(unit).has('trample'), true);
});

test('a Roads land enters tapped unless you control a Mount or Vehicle', () => {
  const game = newGame();
  assert.equal(arrive(game, 0, 'Country Roads').tapped, true);
  put(game, 0, 'Air Response Unit');
  assert.equal(arrive(game, 0, 'Country Roads').tapped, false);
});

test('Cloudspire Coordinator makes a Pilot for each Mount or Vehicle that entered under your control this turn', () => {
  const game = newGame();
  const coordinator = put(game, 0, 'Cloudspire Coordinator');
  arrive(game, 0, 'Air Response Unit');
  arrive(game, 0, 'Brightfield Mustang');
  arrive(game, 1, 'Air Response Unit');
  arrive(game, 0, 'Camera Launcher');
  settle(game);
  use(game, coordinator, 'Create X');
  settle(game);
  assert.equal(named(game, 'Pilot 1/1').length, 2);
});

test('Lightwheel Enhancements can be cast from your graveyard only at max speed', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  put(game, 0, 'Camera Launcher');
  const aura = makeCard(game, 0, 'Lightwheel Enhancements');
  game.players[0].graveyard.push(aura);
  const listed = () => game.legal(0).cast.some((option: any) => option.card === aura.id);
  assert.equal(listed(), false);
  game.players[0].speed = 4;
  assert.equal(listed(), true);
});

test('Vnwxt doubles draws only at max speed', () => {
  const game = newGame();
  put(game, 0, 'Vnwxt, Verbose Host');
  const before = game.players[0].hand.length;
  game.draw(0, 1);
  assert.equal(game.players[0].hand.length, before + 1);
  game.players[0].speed = 4;
  game.draw(0, 1);
  assert.equal(game.players[0].hand.length, before + 3);
});

test('Hazoret and Sab-Sunen cannot attack or block until their condition holds', () => {
  const game = newGame();
  const hazoret = put(game, 0, 'Hazoret, Godseeker');
  const god = put(game, 0, 'Sab-Sunen, Luxa Embodied');
  assert.equal(game.kws(hazoret).has("can't attack or block"), true);
  game.players[0].speed = 4;
  assert.equal(game.kws(hazoret).has("can't attack or block"), false);
  assert.equal(game.kws(god).has("can't attack or block"), false, 'zero counters is even');
  game.putCounters(god, '+1/+1', 1);
  assert.equal(game.kws(god).has("can't attack or block"), true);
});

test('Sab-Sunen draws two when its first main phase counter leaves it with an odd number', () => {
  for (const start of [0, 1]) {
    const game = newGame();
    const god = put(game, 0, 'Sab-Sunen, Luxa Embodied');
    if (start) {
      game.putCounters(god, '+1/+1', start);
    }
    const before = game.players[0].hand.length;
    until(game, x => x.turn === 3 && x.step === 'main1', 'your next first main phase');
    settle(game);
    assert.equal(god.counters['+1/+1'], start + 1);
    assert.equal(game.players[0].hand.length - before, start === 0 ? 3 : 1, 'two more cards for an odd count');
  }
});

test('Far Fortune adds 1 to damage your sources deal to opponents only at max speed', () => {
  const game = newGame();
  const boss = put(game, 0, 'Far Fortune, End Boss');
  const theirs = put(game, 1, 'Camera Launcher');
  const mine = put(game, 0, 'Camera Launcher');
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 18);
  game.players[0].speed = 4;
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 15);
  game.damagePerm(theirs, 1, new Set(), 0);
  assert.equal(theirs.damage, 2);
  game.damagePerm(mine, 1, new Set(), 0);
  assert.equal(mine.damage, 1, 'not to your own permanents');
  game.damagePlayer(0, 1, new Set(), 1);
  assert.equal(game.players[0].life, 19, "not from an opponent's sources");
  assert.ok(boss);
});

test("Howlsquad Heavy's Goblin token must attack in that combat", () => {
  const game = newGame();
  put(game, 0, 'Howlsquad Heavy');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  const goblin = game.battlefield.find((permanent: any) => permanent.token && game.hasType(permanent, 'Goblin'));
  assert.equal(game.kws(goblin).has('must attack'), true);
  assert.equal(game.kws(goblin).has('haste'), true);
  rejected(game, 0, { type: 'declare_attackers', attackers: [] });
});

test('March of the World Ooze makes your creatures 6/6 Oozes and makes Elephants on other turns', () => {
  const game = newGame();
  put(game, 0, 'March of the World Ooze');
  const launcher = put(game, 0, 'Camera Launcher');
  game.putCounters(launcher, '+1/+1', 1);
  assert.equal(game.power(launcher), 7);
  assert.equal(game.hasType(launcher, 'Ooze'), true);
  const theirs = put(game, 1, 'Camera Launcher');
  assert.equal(game.power(theirs), 2);
});

test("Dredger's Insight gains life only when artifact or creature cards leave your graveyard", () => {
  const game = newGame();
  put(game, 0, "Dredger's Insight");
  const forest = makeCard(game, 0, 'Forest');
  const launcher = makeCard(game, 0, 'Camera Launcher');
  game.players[0].graveyard.push(forest, launcher);
  game.advance();
  settle(game);
  game.move(forest, 'hand');
  game.advance();
  settle(game);
  assert.equal(game.players[0].life, 20);
  game.move(launcher, 'hand');
  game.advance();
  settle(game);
  assert.equal(game.players[0].life, 21);
});

test('Possession Engine steals a creature that cannot attack or block until the Engine leaves', () => {
  const game = newGame();
  const theirs = put(game, 1, 'Camera Launcher');
  const engine = arrive(game, 0, 'Possession Engine');
  if (game.pending?.kind === 'targets') {
    target(game, [theirs.id]);
  }
  settle(game);
  assert.equal(theirs.ctrl, 0);
  assert.equal(game.kws(theirs).has("can't attack or block"), true);
  game.destroy(engine);
  game.advance();
  assert.equal(theirs.ctrl, 1);
  assert.equal(game.kws(theirs).has("can't attack or block"), false);
});

test('a hand-written target list respects protection from the source', () => {
  const game = newGame();
  const theirs = put(game, 1, 'Camera Launcher');
  theirs.mods.push({ p: 0, t: 0, kws: ['protection from artifacts'] });
  const engine = arrive(game, 0, 'Possession Engine');
  assert.equal(game.pending?.kind === 'targets', false, 'there is nothing it may target');
  settle(game);
  assert.equal(theirs.ctrl, 1);
  assert.equal(game.here(engine), true);
});

test('Flood the Engine taps its Vehicle, which loses crew and stays tapped', () => {
  const game = newGame();
  lands(game, 0, 'Island', 3);
  const unit = put(game, 1, 'Air Response Unit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Flood the Engine').id, targets: [unit.id] });
  settle(game);
  assert.equal(unit.tapped, true);
  assert.equal(game.kws(unit).has('flying'), false);
  assert.equal(
    game.abilities(unit).some((entry: any) => entry.kind === 'crew'),
    false,
  );
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(unit.tapped, true);
});

test('Spectacular Pileup destroys indestructible creatures and Vehicles', () => {
  const game = newGame();
  lands(game, 0, 'Plains', 5);
  const hazoret = put(game, 1, 'Hazoret, Godseeker');
  const unit = put(game, 1, 'Air Response Unit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spectacular Pileup').id });
  settle(game);
  assert.equal(game.battlefield.includes(hazoret), false);
  assert.equal(game.battlefield.includes(unit), false);
});

test("Boom Scholar takes {2} off another permanent's exhaust ability, X included", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  put(game, 0, 'Boom Scholar');
  const merfolk = put(game, 0, 'Mindspring Merfolk');
  const before = game.players[0].hand.length;
  use(game, merfolk, 'Draw X cards', { x: 3 });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 3, 'X = 3 cost {1}{U}{U}');
});

test('Full Throttle adds two combat phases that untap the creatures that attacked', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const bear = put(game, 0, 'Camera Launcher');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Full Throttle').id });
  settle(game);
  for (let i = 0; i < 3; i += 1) {
    until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
    assert.equal(bear.tapped, false, `untapped for combat ${i + 1}`);
    ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
    until(game, x => x.pending?.kind !== 'attackers', 'the attack');
  }
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 14);
});

test('Ancient Vendetta exiles up to four cards with the chosen name from the hidden zones', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const cards = ['graveyard', 'hand', 'library'].map(zone => {
    const held = makeCard(game, 1, 'Camera Launcher');
    game.players[1][zone].push(held);
    return held;
  });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ancient Vendetta').id, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'name', 'the name');
  ok(game, 0, { type: 'name_card', name: 'camera launcher' });
  assert.equal(game.pending.options.length, 3);
  choose(game, ...game.pending.options.map((option: any) => option.id));
  settle(game);
  for (const held of cards) {
    assert.equal(game.players[1].exile.includes(held), true);
  }
});

test('Cursecloth Wrappings gives a creature card embalm for its mana cost until end of turn', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 4);
  const wrappings = put(game, 0, 'Cursecloth Wrappings');
  const dead = makeCard(game, 0, 'Camera Launcher');
  game.players[0].graveyard.push(dead);
  use(game, wrappings, 'gains embalm', { targets: [dead.id] });
  settle(game);
  const entry = game.legal(0).activate.find((x: any) => x.permanent === dead.id);
  ok(game, 0, { type: 'activate', permanent: dead.id, ability: entry.ability });
  settle(game);
  const token = game.battlefield.find((x: any) => x.token && game.nameOf(x) === 'Camera Launcher');
  assert.ok(game.subtypes(token).includes('Zombie'));
});

test('Gonti exiles the top card face down after combat damage, and its controller may play it', () => {
  const game = newGame();
  put(game, 0, 'Gonti, Night Minister');
  const bear = put(game, 0, 'Camera Launcher');
  const top = game.players[1].library[0];
  combat(game, [bear]);
  settle(game);
  assert.equal(game.players[1].exile.includes(top), true);
  assert.equal(
    game.view(1).players[1].exile.some((x: any) => x.id === top.id),
    false,
  );
  assert.equal(game.legal(0).lands.includes(top.id), true, 'the exiled land can be played');
});

test('The Aetherspark attaches itself, then gains loyalty equal to the combat damage dealt and cannot be attacked', () => {
  const game = newGame();
  const spark = put(game, 0, 'The Aetherspark');
  spark.counters.loyalty = 4;
  const bear = put(game, 0, 'Camera Launcher');
  use(game, spark, '+1', { targets: [bear.id] });
  settle(game);
  assert.equal(spark.attached, bear.id);
  assert.equal(game.power(bear), 3);
  combat(game, [bear]);
  settle(game);
  assert.equal(spark.counters.loyalty, 8, 'four, one for the +1 and three for the damage');
  const theirs = put(game, 1, 'Camera Launcher');
  until(game, x => x.turn === 2 && x.pending?.kind === 'attackers', "the opponent's attack");
  rejected(game, 1, { type: 'declare_attackers', attackers: [theirs.id], attackTargets: { [theirs.id]: spark.id } });
  spark.attached = undefined;
  ok(game, 1, { type: 'declare_attackers', attackers: [theirs.id], attackTargets: { [theirs.id]: spark.id } });
});

// ------------------------------------------------------------------ mana that may be spent only on some things

test('Guidelight Optimizer mana pays for artifact spells and abilities only', () => {
  const game = newGame('Island');
  put(game, 0, 'Guidelight Optimizer');
  assert.ok(game.plan(0, { generic: 0, pips: ['U'] }, 0, [], 'hand spell artifact'));
  assert.ok(game.plan(0, { generic: 0, pips: ['U'] }, 0, [], 'ability source:creature'));
  assert.equal(game.plan(0, { generic: 0, pips: ['U'] }, 0, [], 'hand spell creature'), null);
});

test('Boommobile adds four mana of one color for abilities, and its exhaust deals X damage and grows it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Boommobile').id });
  until(game, x => !!x.pending, 'the color');
  choose(game, 'R');
  settle(game);
  assert.equal(game.players[0].pool.length, 4);
  assert.equal(game.plan(0, { generic: 1, pips: [] }, 0, [], 'hand spell creature'), null, 'not for spells');
  const [boom] = named(game, 'Boommobile');
  ok(game, 0, {
    type: 'activate',
    permanent: boom.id,
    ability: abilityAt(game, boom, 'Exhaust'),
    x: 1,
    targets: ['P1'],
  });
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(boom.counters['+1/+1'], 1);
  assert.equal(game.players[0].pool.length, 0, 'the pool paid {X}{2}{R} with X = 1');
});

test('Redshift adds its power in mana of one color for abilities, and its exhaust puts permanent cards from hand onto the battlefield', () => {
  const game = newGame('Forest');
  const redshift = put(game, 0, 'Redshift, Rocketeer Chief');
  assert.ok(game.plan(0, { generic: 0, pips: ['G', 'G'] }, 0, [], 'ability source:creature'), 'power 2');
  assert.equal(game.plan(0, { generic: 0, pips: ['G', 'R'] }, 0, [], 'ability source:creature'), null, 'one color');
  assert.equal(game.plan(0, { generic: 1, pips: [] }, 0, [], 'hand spell creature'), null);
  lands(game, 0, 'Forest', 11);
  lands(game, 0, 'Mountain', 1);
  const cards = [hand(game, 0, 'Guidelight Optimizer'), hand(game, 0, 'Forest')];
  ok(game, 0, { type: 'activate', permanent: redshift.id, ability: abilityAt(game, redshift, 'Exhaust') });
  until(game, x => !!x.pending, 'the cards');
  choose(game, ...cards.map(card => card.id));
  settle(game);
  assert.equal(named(game, 'Guidelight Optimizer').length, 1);
  assert.ok(!cards.some(card => game.players[0].hand.includes(card)));
});

test('Mimeoplasm exiles up to X creature cards as it enters, grows for each, and becomes a copy of one for {2}', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Island', 1);
  const elf = makeCard(game, 0, 'Llanowar Elves');
  game.players[0].graveyard.push(elf, makeCard(game, 0, 'Llanowar Elves'), makeCard(game, 0, 'Forest'));
  game.players[0].hand.push(makeCard(game, 0, 'Mimeoplasm, Revered One'));
  const ooze = game.players[0].hand.at(-1);
  ok(game, 0, { type: 'cast', card: ooze.id, x: 1 });
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the exile choice');
  assert.equal(game.pending.options.length, 2, 'only the creature cards');
  ok(game, 0, { type: 'choose', ids: [elf.id] });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
  const mimeoplasm = game.battlefield.find((permanent: any) => permanent.card === ooze);
  assert.equal(mimeoplasm.counters['+1/+1'], 3);
  assert.equal(game.whereIs(elf).name, 'exile');
  const index = game.abilities(mimeoplasm).findIndex((action: any) => action.text.includes('becomes a copy'));
  ok(game, 0, { type: 'activate', permanent: mimeoplasm.id, ability: index, targets: [elf.id] });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
  assert.equal(game.defOf(mimeoplasm).name.startsWith('Llanowar Elves'), true);
  assert.deepEqual([game.power(mimeoplasm), game.toughness(mimeoplasm)], [3, 3], 'a 0/0 copy with its counters');
});

test('Pit Automaton copies the next exhaust ability its controller activates this turn', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const pit = put(game, 0, 'Pit Automaton');
  const launcher = put(game, 0, 'Camera Launcher');
  ok(game, 0, { type: 'activate', permanent: pit.id, ability: abilityAt(game, pit, 'When you next') });
  resolveAll(game);
  ok(game, 0, { type: 'activate', permanent: launcher.id, ability: abilityAt(game, launcher, 'Exhaust') });
  resolveAll(game);
  assert.equal(launcher.counters['+1/+1'], 2);
  assert.equal(game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Thopter')).length, 2);
});

test('Winter, Cursed Rider gives its artifacts its ward and shrinks other nonartifact creatures by X', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Swamp', 2);
  const winter = put(game, 0, 'Winter, Cursed Rider');
  const launcher = put(game, 0, 'Camera Launcher');
  assert.equal(game.ward(launcher)[0].alt, game.defOf(winter).wardAlt);
  const bear = put(game, 1, 'Bear Cub');
  game.players[0].graveyard.push(makeCard(game, 0, 'Pit Automaton'), makeCard(game, 0, 'Camera Launcher'));
  const exhaust = abilityAt(game, winter, 'Exhaust');
  rejected(game, 0, { type: 'activate', permanent: winter.id, ability: exhaust, x: 3 });
  ok(game, 0, { type: 'activate', permanent: winter.id, ability: exhaust, x: 2 });
  resolveAll(game);
  assert.equal(game.players[0].exile.length, 2);
  assert.equal(game.battlefield.includes(bear), false);
  assert.equal(game.battlefield.includes(winter), true);
  assert.equal(game.battlefield.includes(launcher), true);
});

test("Skyseer's Chariot names a nonland card as it enters, and that source's abilities cost {2} more", () => {
  const game = newGame('Plains');
  const blade = put(game, 0, 'Dragonfire Blade');
  const bear = put(game, 0, 'Bear Cub');
  game.enter(makeCard(game, 0, "Skyseer's Chariot"), 0);
  assert.equal(game.pending?.kind, 'name');
  rejected(game, 0, { type: 'name_card', name: 'Forest' });
  ok(game, 0, { type: 'name_card', name: 'Dragonfire Blade' });
  assert.equal(named(game, "Skyseer's Chariot")[0].note, 'Dragonfire Blade');
  const equip = game.abilities(blade).find((ability: any) => ability.kind === 'equip');
  assert.equal(game.abilityCost(0, equip, blade, 0, [bear.id]).generic, 5);
});

test("Skyseer's Chariot taxes a named mana source's mana ability too, which automatic payment pays", () => {
  const game = newGame('Plains');
  const chariot = put(game, 1, "Skyseer's Chariot");
  chariot.note = 'Llanowar Elves';
  const elves = put(game, 0, 'Llanowar Elves');
  const plains = lands(game, 0, 'Plains', 1);
  assert.equal(game.plan(0, { generic: 0, pips: ['G'] }), null, 'the Elves need {2} more to tap for mana');
  plains.push(...lands(game, 0, 'Plains', 1));
  game.pay(0, game.plan(0, { generic: 0, pips: ['G'] }));
  assert.deepEqual(
    [elves, ...plains].map(each => each.tapped),
    [true, true, true],
    'the Plains pay the tax and the Elves the {G}',
  );
});

test('Tune Up makes a returned Vehicle a creature even after it asks a question as it enters', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const chariot = makeCard(game, 0, "Skyseer's Chariot");
  game.players[0].graveyard.push(chariot);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tune Up').id, targets: [chariot.id] });
  until(game, x => x.pending?.kind === 'name', 'the name');
  ok(game, 0, { type: 'name_card', name: 'Dragonfire Blade' });
  settle(game);
  const [returned] = named(game, "Skyseer's Chariot");
  assert.equal(game.isCreature(returned), true);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.isCreature(returned), true, 'for as long as it stays');
});

test('Mu Yanling draws for flyers that deal combat damage in each combat of the turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  put(game, 0, 'Mu Yanling, Wind Rider');
  const flyer = put(game, 0, 'Diversion Unit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Full Throttle').id });
  settle(game);
  const before = game.players[0].hand.length;
  for (let i = 0; i < 3; i += 1) {
    until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [flyer.id] });
    until(game, x => x.pending?.kind !== 'attackers', 'the attack');
  }
  until(game, x => x.step === 'main2', 'the second main phase');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 3);
});

test('Cryptcaller Chariot makes all its Zombies for one discard in one event, tapped', () => {
  const game = newGame();
  put(game, 0, 'Cryptcaller Chariot');
  const cards = [hand(game, 0, 'Forest'), hand(game, 0, 'Forest')];
  game.discardCards(0, cards);
  game.advance();
  settle(game);
  const zombies = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(zombies.length, 2);
  assert.equal(
    zombies.every((zombie: any) => zombie.tapped),
    true,
  );
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Demonic Junker destroys both of its targets at the same time', () => {
  const game = newGame();
  const zek = put(game, 0, 'Grand Nagus Zek');
  const theirs = put(game, 1, 'Camera Launcher');
  arrive(game, 0, 'Demonic Junker');
  target(game, [zek.id, theirs.id]);
  settle(game);
  assert.equal(game.battlefield.includes(zek), false);
  assert.equal(game.battlefield.includes(theirs), false);
  assert.equal(named(game, 'Treasure').length, 1, 'Zek, leaving at the same time, saw the other creature die');
});

test('Momentum Breaker and Daretti sacrifice, which counts as sacrificing', () => {
  const game = newGame();
  put(game, 1, 'Camera Launcher');
  arrive(game, 0, 'Momentum Breaker');
  settle(game);
  assert.equal(game.players[1].stats.sacrificed, 1);
  const relic = put(game, 0, 'Camera Launcher');
  const card = makeCard(game, 0, 'Guidelight Matrix');
  game.players[0].graveyard.push(card);
  arrive(game, 0, 'Daretti, Rocketeer Engineer');
  target(game, [card.id]);
  until(game, x => !!x.pending, 'the choice of what to sacrifice');
  ok(game, 0, { type: 'choose', ids: [relic.id] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(named(game, 'Guidelight Matrix').length, 1);
});

test("Chandra's +2 sacrifices an artifact, which counts as sacrificing, and draws", () => {
  const game = newGame();
  const chandra = put(game, 0, 'Chandra, Spark Hunter');
  put(game, 0, 'Camera Launcher');
  const before = game.players[0].hand.length;
  use(game, chandra, '+2');
  until(game, x => !!x.pending, 'the choice');
  choose(game, 'sacrifice'); // the only artifact is sacrificed without a further question
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Push the Limit wakes and hastes a returned Vehicle that asks a question, then sacrifices it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 7);
  const chariot = makeCard(game, 0, "Skyseer's Chariot");
  game.players[0].graveyard.push(chariot);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Push the Limit').id });
  until(game, x => x.pending?.kind === 'name', 'the name');
  ok(game, 0, { type: 'name_card', name: 'Dragonfire Blade' });
  settle(game);
  const [returned] = named(game, "Skyseer's Chariot");
  assert.equal(game.isCreature(returned), true);
  assert.equal(game.kws(returned).has('haste'), true);
  until(game, x => !x.battlefield.includes(returned), 'the sacrifice at the end step');
  assert.equal(game.turn, 1);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Afterburner Expert does not return if it left the graveyard and came back before its trigger resolved', () => {
  for (const moved of [false, true]) {
    const game = newGame();
    lands(game, 0, 'Forest', 2);
    const card = makeCard(game, 0, 'Afterburner Expert');
    game.players[0].graveyard.push(card);
    const refueler = put(game, 0, 'Elvish Refueler');
    use(game, refueler, 'Exhaust');
    if (moved) {
      game.move(card, 'hand');
      game.move(card, 'graveyard');
    }
    settle(game);
    assert.equal(
      game.battlefield.some((permanent: any) => permanent.card === card),
      !moved,
    );
  }
});

test('Oviya gives trample only to creatures attacking a player, and counters an artifact that asks a question', () => {
  for (const atWalker of [false, true]) {
    const game = newGame();
    put(game, 0, 'Oviya, Automech Artisan');
    const walker = put(game, 1, 'Chandra, Spark Hunter');
    const attacker = put(game, 0, 'Camera Launcher');
    until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
    ok(game, 0, {
      type: 'declare_attackers',
      attackers: [attacker.id],
      ...(atWalker && { attackTargets: { [attacker.id]: walker.id } }),
    });
    assert.equal(game.kws(attacker).has('trample'), !atWalker);
  }
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  const oviya = put(game, 0, 'Oviya, Automech Artisan');
  hand(game, 0, 'Adaptive Automaton');
  use(game, oviya, 'from your hand');
  until(game, x => !!x.pending, 'the card to put');
  choose(game, game.pending.options[0].id);
  until(game, x => !!x.pending, 'the creature type');
  choose(game, game.pending.options[0].id);
  settle(game);
  const [automaton] = named(game, 'Adaptive Automaton');
  assert.equal(automaton.counters['+1/+1'], 2);
});

test('Silken Strength untaps the permanent it enchanted even if it left before its trigger resolved', () => {
  const game = newGame();
  const vehicle = put(game, 0, 'Earthrumbler');
  vehicle.tapped = true;
  const aura = game.enter(makeCard(game, 0, 'Silken Strength'), 0, { attachTo: vehicle.id });
  game.leave(aura, 'graveyard');
  game.advance();
  settle(game);
  assert.equal(vehicle.tapped, false);
});

test('Aatchik makes all its Insects in one event', () => {
  const game = newGame();
  for (const name of ['Camera Launcher', 'Guidelight Matrix']) {
    game.players[0].graveyard.push(makeCard(game, 0, name));
  }
  arrive(game, 0, 'Aatchik, Emerald Radian');
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Coalstoke Gearhulk gives its keywords to a creature that asks a question as it enters, and exiles it later', () => {
  const game = newGame();
  const card = makeCard(game, 1, 'Adaptive Automaton');
  game.players[1].graveyard.push(card);
  arrive(game, 0, 'Coalstoke Gearhulk');
  target(game, [card.id]);
  until(game, x => !!x.pending, 'the creature type');
  choose(game, game.pending.options[0].id);
  settle(game);
  const [automaton] = named(game, 'Adaptive Automaton');
  assert.equal(automaton.ctrl, 0);
  assert.equal(automaton.counters.finality, 1);
  assert.equal(game.kws(automaton).has('haste'), true);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.battlefield.includes(automaton), false);
  assert.equal(game.players[1].exile.includes(card), true);
});

test('Dune Drifter still knows its X when it has left before its trigger resolves', () => {
  const game = newGame();
  lands(game, 0, 'Plains', 4);
  lands(game, 0, 'Swamp', 1);
  game.players[0].graveyard.push(makeCard(game, 0, 'Camera Launcher'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dune Drifter').id, x: 3 });
  until(game, now => named(now, 'Dune Drifter').length === 1, 'the Drifter to resolve');
  until(game, now => now.pending?.kind === 'targets' || now.stack.length > 0, 'the trigger');
  if (game.pending?.kind === 'targets') {
    target(game, [game.players[0].graveyard[0].id]);
  }
  game.leave(named(game, 'Dune Drifter')[0], 'hand');
  settle(game);
  assert.equal(named(game, 'Camera Launcher').length, 1);
});

test('Explosive Getaway does not return a card that left exile and came back', () => {
  for (const moved of [false, true]) {
    const game = newGame('Mountain');
    lands(game, 0, 'Mountain', 4);
    lands(game, 0, 'Plains', 1);
    const cub = put(game, 1, 'Bear Cub');
    const { card } = cub;
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Explosive Getaway').id, targets: [cub.id] });
    settle(game);
    assert.equal(game.whereIs(card).name, 'exile');
    if (moved) {
      game.move(card, 'hand');
      game.move(card, 'exile');
    }
    until(game, x => x.turn === 2, 'the next turn');
    assert.equal(
      game.battlefield.some((permanent: any) => permanent.card === card),
      !moved,
    );
  }
});

test('Haunt the Network makes both Thopters in one event and drains for the artifacts', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  lands(game, 0, 'Swamp', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Haunt the Network').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.players[0].life, 22);
});

test('Lagorin cannot put both of its counters on the same Mount', () => {
  const game = newGame();
  const lagorin = put(game, 0, 'Lagorin, Soul of Alacria');
  const rider = put(game, 0, 'Camera Launcher');
  use(game, lagorin, 'Saddle');
  if (game.pending) {
    choose(game, rider.id);
  }
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [lagorin.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
  rejected(game, 0, { type: 'choose_targets', targets: [lagorin.id, lagorin.id] });
  target(game, [lagorin.id, null]);
  settle(game);
  assert.equal(lagorin.counters['+1/+1'], 1);
});

test("Loot's mana exhaust ability is a mana ability and does not use the stack", () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  const loot = put(game, 0, 'Loot, the Pathfinder');
  use(game, loot, 'Add three mana');
  assert.equal(game.stack.length, 0);
  choose(game, 'R');
  assert.equal(game.players[0].pool.length, 3);
});

test('Sita Varma that has left still sets the base power of the others as it last was', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Island', 1);
  const sita = put(game, 0, 'Sita Varma, Masked Racer');
  const elf = put(game, 0, 'Llanowar Elves');
  use(game, sita, 'Exhaust', { x: 1 });
  game.leave(sita, 'hand');
  until(game, x => !!x.pending || !x.stack.length, 'the choice');
  choose(game, 'yes');
  settle(game);
  assert.deepEqual([game.power(elf), game.toughness(elf)], [2, 2]);
});

test("Veteran Beastrider's untap respects a creature that can't become untapped", () => {
  const game = newGame();
  put(game, 0, 'Veteran Beastrider');
  const stuck = put(game, 0, 'Bear Cub', { tapped: true, kws: ["can't become untapped"] });
  const free = put(game, 0, 'Llanowar Elves', { tapped: true });
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(stuck.tapped, true);
  assert.equal(free.tapped, false);
});

test("Radiant Lotus does not offer an artifact that can't be sacrificed", () => {
  const game = newGame();
  const lotus = put(game, 0, 'Radiant Lotus');
  const kept = put(game, 0, 'Camera Launcher', { kws: ["can't be sacrificed"] });
  use(game, lotus, 'Sacrifice', { targets: ['P0'] });
  until(game, x => !!x.pending, 'the sacrifice');
  assert.ok(!game.pending.options.some((option: any) => option.id === kept.id));
});

test('Lifecraft Engine offers only creature types', () => {
  const game = newGame();
  game.enter(makeCard(game, 0, 'Lifecraft Engine'), 0);
  until(game, x => !!x.pending, 'the creature type');
  const ids = game.pending.options.map((option: any) => option.id);
  assert.ok(ids.includes('Pilot'));
  for (const wrong of ['artifact', 'enchantment', 'Food', 'Vehicle']) {
    assert.ok(!ids.includes(wrong), wrong);
  }
});

test('Nimble Thopterist and Nesting Bot make artifact creature tokens named Thopter and Servo', () => {
  const game = newGame();
  arrive(game, 0, 'Nimble Thopterist');
  settle(game);
  game.destroy(put(game, 0, 'Nesting Bot'));
  game.advance();
  settle(game);
  for (const [name, kws] of [
    ['Thopter', ['flying']],
    ['Servo', []],
  ] as const) {
    const [made] = named(game, name);
    assert.ok(made, name);
    assert.deepEqual(game.defOf(made).types, ['artifact', 'creature']);
    assert.deepEqual(game.subtypes(made), [name]);
    assert.deepEqual([...game.kws(made)], kws);
  }
});

test("Gas Guzzler cannot sacrifice a creature that can't be sacrificed", () => {
  const game = newGame();
  lands(game, 0, 'Swamp', 1);
  const guzzler = put(game, 0, 'Gas Guzzler');
  const kept = put(game, 0, 'Camera Launcher', { kws: ["can't be sacrificed"] });
  game.players[0].speed = 4;
  const ability = abilityAt(game, guzzler, 'Sacrifice another');
  rejected(game, 0, { type: 'activate', permanent: guzzler.id, ability });
  assert.ok(onBf(game, kept));
  const cub = put(game, 0, 'Bear Cub');
  use(game, guzzler, 'Sacrifice another');
  assert.ok(onBf(game, kept));
  assert.ok(!onBf(game, cub));
});

test('Broken Wings asks flying of a creature only', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  const compactor = put(game, 1, 'Scrap Compactor');
  const lagac = put(game, 1, 'Venomsac Lagac');
  const jacket = put(game, 1, 'Aetherjacket');
  const wings = hand(game, 0, 'Broken Wings');
  rejected(game, 0, { type: 'cast', card: wings.id, targets: [lagac.id] });
  ok(game, 0, { type: 'cast', card: wings.id, targets: [compactor.id] });
  settle(game);
  assert.ok(!onBf(game, compactor), 'an artifact without flying is destroyed');
  assert.ok(onBf(game, jacket));
});

test('Camera Launcher makes a Thopter artifact creature token', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 3);
  use(game, put(game, 0, 'Camera Launcher'), 'Exhaust');
  settle(game);
  const [made] = named(game, 'Thopter');
  assert.ok(made);
  assert.deepEqual(game.defOf(made).types, ['artifact', 'creature']);
  assert.deepEqual(game.subtypes(made), ['Thopter']);
});

test('Rover Blades becomes unattached once it is crewed', () => {
  const game = newGame();
  const lagac = put(game, 0, 'Venomsac Lagac');
  const blades = put(game, 0, 'Rover Blades', { attachTo: lagac.id });
  put(game, 0, 'Camera Launcher');
  assert.ok(game.kws(lagac).has('double strike'));
  use(game, blades, 'Crew');
  if (game.pending) {
    choose(game, game.pending.options.find((option: any) => option.id !== lagac.id).id);
  }
  settle(game);
  assert.equal(game.isCreature(blades), true);
  assert.equal(blades.attached, undefined);
  assert.ok(!game.kws(lagac).has('double strike'));
});
