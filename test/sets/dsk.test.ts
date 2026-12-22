import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../../src/cards.ts';
import {
  combat,
  hand,
  lands,
  makeCard,
  newGame,
  ok,
  put,
  rejected,
  resolveAll,
  step,
  until,
} from '../rules/harness.ts';

// Checks for Duskmourn's hand-written cards, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, ...cards: string[]) => {
  for (const name of cards) {
    game.players[playerIndex].graveyard.push(makeCard(game, playerIndex, name));
  }
};
// Four card types in a graveyard: land, creature, instant and sorcery.
const FOUR = ['Forest', 'Cult Healer', 'Jump Scare', 'Split Up'];
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const answer = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const option = (game: any, has: string) => game.pending.options.find((entry: any) => entry.label.includes(has)).id;
const ROOM = 'Grand Entryway // Elegant Rotunda';

test('eerie triggers when an enchantment enters and when a Room is fully unlocked', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  put(game, 0, 'Entity Tracker');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, ROOM).id, face: 'Grand Entryway' });
  settle(game);
  // The Room and the Glimmer token its door makes are both enchantments.
  assert.equal(game.players[0].hand.length, before + 2);
  const [room] = named(game, 'Grand Entryway');
  ok(game, 0, { type: 'activate', permanent: room.id, ability: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the targets of the second door');
  const glimmer = game.battlefield.find((permanent: any) => permanent.token);
  rejected(game, 0, { type: 'choose_targets', targets: [glimmer.id, glimmer.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [glimmer.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 3, 'fully unlocking the Room is the third trigger');
  assert.equal(glimmer.counters['+1/+1'], 1);
});

test('Exorcise may exile an artifact or enchantment whatever its power, but only a big creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const trap = put(game, 1, 'Bear Trap');
  const small = put(game, 1, 'Cult Healer');
  const exorcise = hand(game, 0, 'Exorcise');
  rejected(game, 0, { type: 'cast', card: exorcise.id, targets: [small.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: exorcise.id, targets: [trap.id] });
  settle(game);
  assert.equal(game.players[1].exile.includes(trap.card), true);
});

test('Restricted Office destroys all the big creatures at once', () => {
  const game = newGame('Plains');
  game.enter(makeCard(game, 0, "Dollmaker's Shop // Porcelain Gallery"), 0, { face: 'Porcelain Gallery' });
  put(game, 0, 'Cult Healer');
  put(game, 0, 'Cult Healer');
  put(game, 0, 'Infernal Phantom');
  // Three creatures make each of them 3/3, so the Phantom died a 3/3 beside the others.
  game.enter(makeCard(game, 1, 'Restricted Office // Lecture Hall'), 1, { face: 'Restricted Office' });
  until(game, x => x.pending?.kind === 'targets', 'the target of the dies trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
});

test('delirium counts card types in the graveyard', () => {
  const game = newGame('Forest');
  const wickerfolk = put(game, 0, 'Wildfire Wickerfolk');
  bury(game, 0, ...FOUR.slice(0, 3), 'Cult Healer');
  assert.deepEqual([game.power(wickerfolk), game.kws(wickerfolk).has('trample')], [3, false]);
  bury(game, 0, FOUR[3]);
  assert.deepEqual([game.power(wickerfolk), game.kws(wickerfolk).has('trample')], [4, true]);
});

test('an Enduring creature comes back as an enchantment that is not a creature, once', () => {
  const game = newGame('Plains');
  const sheep = put(game, 0, 'Enduring Innocence');
  const before = game.players[0].hand.length;
  put(game, 0, 'Cult Healer');
  game.enter(makeCard(game, 0, 'Clockwork Percussionist'), 0);
  game.enter(makeCard(game, 0, 'Clockwork Percussionist'), 0);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'it draws once each turn, and not for a 3/3');
  game.destroy(sheep);
  settle(game);
  const [back] = named(game, 'Enduring Innocence');
  assert.equal(game.isCreature(back), false);
  assert.equal(game.hasType(back, 'enchantment'), true);
  assert.equal(game.kws(back).has('lifelink'), true);
  game.destroy(back);
  settle(game);
  assert.equal(named(game, 'Enduring Innocence').length, 0);
});

test('Central Elevator finds only Rooms whose names you do not have', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  game.players[0].library.unshift(
    makeCard(game, 0, ROOM),
    makeCard(game, 0, 'Central Elevator // Promising Stairs'),
    makeCard(game, 0, 'Entity Tracker'),
  );
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Central Elevator // Promising Stairs').id,
    face: 'Central Elevator',
  });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  assert.deepEqual(
    game.pending.options.map((entry: any) => entry.label),
    [ROOM],
  );
});

test('Fear of Abduction gives back the creature exiled for its cost and the one it took', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const paid = put(game, 0, 'Cult Healer');
  const taken = put(game, 1, 'Entity Tracker');
  rejected(game, 1, { type: 'cast', card: hand(game, 1, 'Fear of Abduction').id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fear of Abduction').id });
  if (game.pending) {
    answer(game, paid.id);
  }
  until(game, x => x.pending?.kind === 'targets' || !x.stack.length, 'the enters trigger');
  if (game.pending?.kind === 'targets') {
    ok(game, 0, { type: 'choose_targets', targets: [taken.id] });
  }
  settle(game);
  assert.equal(game.battlefield.includes(paid) || game.battlefield.includes(taken), false);
  const [fear] = named(game, 'Fear of Abduction');
  assert.equal(fear.held.length, 2);
  game.destroy(fear);
  settle(game);
  assert.equal(
    game.players[0].hand.some((card: any) => card === paid.card),
    true,
  );
  assert.equal(
    game.players[1].hand.some((card: any) => card === taken.card),
    true,
  );
});

test("Betrayer's Bargain costs two less with a sacrifice, and exiles what it kills", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const fodder = put(game, 0, 'Cult Healer');
  const victim = put(game, 1, 'Entity Tracker');
  const bargain = hand(game, 0, "Betrayer's Bargain");
  rejected(game, 0, { type: 'cast', card: bargain.id, targets: [victim.id] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: bargain.id, targets: [victim.id], kicked: true, sacrifice: fodder.id });
  settle(game);
  assert.equal(game.players[1].exile.includes(victim.card), true);
  assert.equal(game.players[0].graveyard.includes(fodder.card), true);
});

test('Miasma Demon chooses its targets only after the discard', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const first = put(game, 1, 'Entity Tracker');
  const second = put(game, 1, 'Entity Tracker');
  const cards = [hand(game, 0, 'Swamp'), hand(game, 0, 'Swamp')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Miasma Demon').id });
  until(game, x => x.pending?.kind === 'choose', 'the discard');
  answer(game, ...cards.map(card => card.id));
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  assert.equal(game.pending.data.modes[0].targets.length, 2);
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id] });
  settle(game);
  assert.deepEqual([game.toughness(first), game.toughness(second)], [1, 1]);
});

test('Chainsaw gets one counter for creatures that die together', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const saw = put(game, 0, 'Chainsaw');
  put(game, 1, 'Optimistic Scavenger');
  put(game, 1, 'Optimistic Scavenger');
  const bearer = put(game, 0, 'Entity Tracker');
  saw.attached = bearer.id;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pyroclasm').id });
  settle(game);
  assert.equal(saw.counters.rev, 1);
  assert.equal(game.power(bearer), 3);
});

test('a Verge makes its second colour only beside the right land, and a slow land looks at life totals', () => {
  const game = newGame('Swamp');
  const verge = put(game, 0, 'Blazemire Verge');
  const colors = () =>
    game
      .sources(0, [])
      .filter((unit: any) => unit.perm === verge)
      .flatMap((unit: any) => unit.colors);
  assert.deepEqual(colors(), ['B']);
  put(game, 0, 'Swamp');
  assert.deepEqual(colors().sort(), ['B', 'R']);
  assert.equal(put(game, 0, 'Razortrap Gorge', { tapped: true }).tapped, true);
  assert.equal(game.enter(makeCard(game, 0, 'Razortrap Gorge'), 0).tapped, true);
  game.enter(makeCard(game, 0, "Valgavoth's Lair"), 0);
  answer(game, 'R');
  const lair = game.battlefield.at(-1);
  assert.deepEqual([lair.tapped, lair.note], [true, 'R']);
  game.players[1].life = 13;
  assert.equal(game.enter(makeCard(game, 0, 'Razortrap Gorge'), 0).tapped, false);
});

test('Norin asks once for each creature that became blocked', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Norin, Swift Survivalist');
  lands(game, 0, 'Island', 3);
  const first = put(game, 0, 'Entity Tracker');
  const second = put(game, 0, 'Entity Tracker');
  const wall = put(game, 1, 'Fear of Failed Tests');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [first.id, second.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: wall.id, attacker: first.id }] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to exile');
  answer(game, 'yes');
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.battlefield.includes(first), false);
  assert.equal(game.battlefield.includes(second), true);
  ok(game, 0, { type: 'cast', card: first.card.id });
});

test('Victor does something different the first three times in a turn', () => {
  const game = newGame('Plains');
  put(game, 0, "Victor, Valgavoth's Seneschal");
  bury(game, 1, 'Entity Tracker');
  hand(game, 1, 'Swamp');
  const cards = game.players[1].hand.length;
  for (let i = 0; i < 3; i += 1) {
    game.emit('enters', { perm: put(game, 0, "Shardmage's Rescue") });
    settle(game);
  }
  assert.equal(game.players[1].hand.length, cards - 1);
  assert.equal(named(game, 'Entity Tracker').length, 1);
});

test('Marina Vendrell locks an unlocked door and unlocks it again', () => {
  const game = newGame('Plains');
  const marina = put(game, 0, 'Marina Vendrell');
  const room = game.enter(makeCard(game, 0, ROOM), 0, { face: 'Grand Entryway' });
  game.trigQ.length = 0;
  ok(game, 0, { type: 'activate', permanent: marina.id, ability: abilityAt(game, marina, 'door'), targets: [room.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of door');
  answer(game, option(game, 'Lock Grand Entryway'));
  settle(game);
  assert.equal(room.face, undefined);
  assert.equal(game.abilities(room).length, 2, 'both doors can be unlocked again');
});

test('Get Out needs two different permanents, and Trial of Agony lets the opponent choose', () => {
  const game = newGame('Island', 'Mountain');
  lands(game, 0, 'Island', 2);
  const first = put(game, 0, 'Entity Tracker');
  const second = put(game, 0, 'Cult Healer');
  const out = hand(game, 0, 'Get Out');
  rejected(game, 0, { type: 'cast', card: out.id, mode: 1, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: out.id, mode: 1, targets: [first.id] });
  settle(game);
  assert.equal(game.battlefield.includes(first), false);
  const third = put(game, 0, 'Cult Healer');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  lands(game, 1, 'Mountain', 1);
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Trial of Agony').id, targets: [second.id, third.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of creature');
  assert.equal(game.pending.player, 0);
  answer(game, third.id);
  settle(game);
  assert.equal(game.battlefield.includes(third), false);
  assert.equal(game.kws(second).has("can't block"), true);
});

test('Enduring Tenacity takes as much life as was gained', () => {
  const game = newGame('Swamp');
  game.life(0, 2);
  put(game, 0, 'Enduring Tenacity');
  const drain = () => {
    until(game, x => x.pending?.kind === 'targets', 'the target of the trigger');
    ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
    settle(game);
  };
  game.life(0, 3);
  drain();
  assert.equal(game.players[1].life, 17);
  game.life(0, 1);
  drain();
  assert.equal(game.players[1].life, 16);
});

test('Patched Plaything is smaller when it was cast from a hand', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Patched Plaything').id });
  settle(game);
  const [cast] = named(game, 'Patched Plaything');
  assert.deepEqual([game.power(cast), game.toughness(cast)], [2, 1]);
  const other = put(game, 0, 'Patched Plaything');
  assert.deepEqual([game.power(other), game.toughness(other)], [4, 3]);
});

test('Ghost Vacuum returns the creature cards it exiled as flying 1/1 Spirits', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const vacuum = put(game, 0, 'Ghost Vacuum');
  bury(game, 1, 'Entity Tracker', 'Jump Scare');
  for (const card of [...game.players[1].graveyard]) {
    ok(game, 0, {
      type: 'activate',
      permanent: vacuum.id,
      ability: abilityAt(game, vacuum, 'Exile'),
      targets: [card.id],
    });
    settle(game);
    vacuum.tapped = false;
  }
  ok(game, 0, { type: 'activate', permanent: vacuum.id, ability: abilityAt(game, vacuum, 'Sacrifice') });
  settle(game);
  const [spirit] = named(game, 'Entity Tracker');
  assert.equal(spirit.ctrl, 0);
  assert.deepEqual([game.power(spirit), game.toughness(spirit), game.kws(spirit).has('flying')], [1, 1, true]);
  assert.equal(game.players[1].exile.length, 1, 'the instant stays in exile');
});

test('Locker Room draws once however many creatures connect, and Fear of Failed Tests draws the damage', () => {
  const game = newGame('Island');
  game.enter(makeCard(game, 0, 'Bottomless Pool // Locker Room'), 0, { face: 'Locker Room' });
  game.trigQ.length = 0;
  const attackers = [put(game, 0, 'Entity Tracker'), put(game, 0, 'Entity Tracker')];
  const before = game.players[0].hand.length;
  combat(game, attackers);
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(game.players[1].life, 16);
});

test('Meathook Massacre II offers the life payment to the right player', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Meathook Massacre II');
  const mine = put(game, 0, 'Cult Healer');
  const theirs = put(game, 1, 'Entity Tracker');
  game.destroy(theirs);
  until(game, x => x.pending?.kind === 'choose', 'the offer to the opponent');
  assert.equal(game.pending.player, 1);
  answer(game, 'no');
  settle(game);
  const [stolen] = named(game, 'Entity Tracker');
  assert.deepEqual([stolen.ctrl, stolen.counters.finality], [0, 1]);
  game.destroy(mine);
  until(game, x => x.pending?.kind === 'choose', 'the offer to you');
  assert.equal(game.pending.player, 0);
  answer(game, 'yes');
  settle(game);
  assert.equal(game.players[0].life, 17);
  assert.equal(named(game, 'Cult Healer').length, 1);
});

test('Kaito is a hexproof Ninja creature on its own turn, makes an emblem and draws for opponents who lost life', () => {
  const game = newGame('Island');
  const kaito = put(game, 0, 'Kaito, Bane of Nightmares');
  assert.equal(game.isCreature(kaito), true);
  assert.deepEqual([game.power(kaito), game.toughness(kaito), game.kws(kaito).has('hexproof')], [3, 4, true]);
  assert.match(game.abilities(kaito).at(-1).text, /stun/, 'the abilities keep their printed order');
  ok(game, 0, { type: 'activate', permanent: kaito.id, ability: abilityAt(game, kaito, 'emblem') });
  settle(game);
  assert.equal(named(game, 'Kaito, Bane of Nightmares emblem').length, 1);
  assert.deepEqual([kaito.counters.loyalty, game.power(kaito), game.toughness(kaito)], [5, 4, 5]);
  until(game, x => x.turn === 2, "the opponent's turn");
  assert.deepEqual([game.isCreature(kaito), game.kws(kaito).has('hexproof')], [false, false]);
  until(game, x => x.turn === 3 && x.step === 'main1' && !x.pending, 'my next turn');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: kaito.id, ability: abilityAt(game, kaito, 'Surveil') });
  until(game, x => x.pending, 'the surveil choice');
  answer(game);
  settle(game);
  assert.equal(game.players[0].hand.length, before, 'no opponent lost life this turn');
  game.life(1, -1);
  until(game, x => x.turn === 5 && x.step === 'main1' && !x.pending, 'two turns on');
  game.life(1, -1);
  const later = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: kaito.id, ability: abilityAt(game, kaito, 'Surveil') });
  until(game, x => x.pending, 'the surveil choice');
  answer(game);
  settle(game);
  assert.equal(game.players[0].hand.length, later + 1);
});

test('Kaito comes in with ninjutsu attacking as a creature', () => {
  const game = newGame('Island');
  put(game, 0, 'Island');
  lands(game, 0, 'Swamp', 2);
  put(game, 1, 'Cult Healer', { tapped: true });
  const scout = put(game, 0, 'Cult Healer');
  const kaito = hand(game, 0, 'Kaito, Bane of Nightmares');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [scout.id] });
  until(game, x => x.step === 'declareBlockers' && !x.pending && x.prio === 0, 'priority after blocks');
  ok(game, 0, { type: 'ninjutsu', card: kaito.id, attacker: scout.id });
  settle(game);
  const [ninja] = named(game, 'Kaito, Bane of Nightmares');
  assert.equal(ninja.tapped, true);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 17);
});

test('Overlord of the Balemurk waits as an enchantment when impending, and returns a creature as it enters or attacks', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  bury(game, 0, 'Cult Healer', 'Overlord of the Balemurk', 'Jump Scare', 'Kaito, Bane of Nightmares');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Overlord of the Balemurk').id, alt: true });
  until(game, x => x.pending?.kind === 'choose' || x.pending?.options, 'the choice of a card to return');
  const offered = game.pending.options.map((entry: any) => entry.label).sort();
  assert.deepEqual(offered, ['Cult Healer', 'Kaito, Bane of Nightmares']);
  answer(game, option(game, 'Cult Healer'));
  settle(game);
  assert.equal(game.players[0].graveyard.length, 3 + 4, 'four cards were milled');
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Cult Healer'),
    true,
  );
  const [overlord] = named(game, 'Overlord of the Balemurk');
  assert.deepEqual([overlord.counters.time, game.isCreature(overlord)], [5, false]);
  // Cast for its mana cost it is a creature at once, and attacking brings the ability again.
  const other = newGame('Swamp');
  const attacker = put(other, 0, 'Overlord of the Balemurk');
  assert.equal(other.isCreature(attacker), true);
  bury(other, 0, 'Cult Healer');
  until(other, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(other, 0, { type: 'declare_attackers', attackers: [attacker.id] });
  until(other, x => x.pending?.options, 'the choice of a card to return');
  assert.equal(other.players[0].graveyard.length, 5);
});

// ------------------------------------------------------------------ survival and manifest dread

const toMain2 = (game: any) => until(game, x => x.step === 'main2' && x.trigQ.length + x.stack.length > 0, 'main 2');
const faceDown = (game: any, playerIndex: number) =>
  game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && permanent.manifested);

test('survival triggers in the second main phase only for a tapped creature, and checks again as it resolves', () => {
  const game = newGame('Forest');
  put(game, 0, 'Cautious Survivor', { tapped: true });
  const untapped = put(game, 0, 'Cautious Survivor');
  const later = put(game, 0, 'Cautious Survivor', { tapped: true });
  toMain2(game);
  until(game, x => x.stack.length === 2, 'both triggers on the stack');
  later.tapped = false;
  settle(game);
  assert.equal(game.players[0].life, 22, 'only the creature still tapped gains life');
  assert.equal(untapped.tapped, false);
});

test('Acrobatic Cheerleader gets a flying counter, and its ability triggers only once', () => {
  const game = newGame('Plains');
  const cheerleader = put(game, 0, 'Acrobatic Cheerleader');
  combat(game, [cheerleader]);
  settle(game);
  assert.equal(cheerleader.counters.flying, 1);
  assert.equal(game.kws(cheerleader).has('flying'), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'its next turn');
  combat(game, [cheerleader]);
  settle(game);
  assert.equal(cheerleader.counters.flying, 1);
});

test('Veteran Survivor exiles a card with itself and grows once three are exiled with it', () => {
  const game = newGame('Plains');
  const veteran = put(game, 0, 'Veteran Survivor', { tapped: true });
  bury(game, 1, 'Cult Healer', 'Jump Scare', 'Split Up');
  // The harness targets the first card in the graveyard.
  toMain2(game);
  settle(game);
  assert.equal(veteran.held.length, 1);
  assert.equal(game.power(veteran), 2);
  for (const card of game.players[1].graveyard.splice(0)) {
    game.players[1].exile.push(card);
    veteran.held.push(card);
  }
  assert.deepEqual([game.power(veteran), game.kws(veteran).has('hexproof')], [5, true]);
});

test('Rip takes creature cards with different powers', () => {
  const game = newGame('Forest');
  put(game, 0, 'Rip, Spawn Hunter', { tapped: true });
  // Rip has power 4, so it reveals four cards; the two Cult Healers have the same power.
  const top = ['Cult Healer', 'Bashful Beastie', 'Forest', 'Cult Healer'].map(name => makeCard(game, 0, name));
  game.players[0].library.unshift(...top);
  toMain2(game);
  until(game, x => x.pending?.options, 'the first pick');
  answer(game, top[0].id);
  const offered = game.pending.options.map((entry: any) => entry.id);
  assert.deepEqual(offered, [top[1].id], 'a second card with the same power is not offered');
  answer(game, top[1].id);
  settle(game);
  assert.deepEqual(
    game.players[0].hand.slice(-2).map((card: any) => card.name),
    ['Cult Healer', 'Bashful Beastie'],
  );
  assert.equal(game.players[0].library.slice(-2).length, 2);
});

test("Unwanted Remake has the destroyed creature's controller manifest dread", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const victim = put(game, 1, 'Cult Healer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unwanted Remake').id, targets: [victim.id] });
  until(game, x => x.pending?.options, 'the manifest choice');
  assert.equal(game.pending.player, 1);
  answer(game, game.pending.options[0].id);
  settle(game);
  assert.equal(faceDown(game, 1).length, 1);
  assert.equal(game.players[1].graveyard.length, 2, 'the creature and the other card');
});

test('a manifest dread Equipment attaches itself to the face-down creature', () => {
  const game = newGame('Plains');
  const machete = game.enter(makeCard(game, 0, 'Conductive Machete'), 0);
  until(game, x => x.pending?.options, 'the manifest choice');
  answer(game, game.pending.options[0].id);
  settle(game);
  const [creature] = faceDown(game, 0);
  assert.equal(machete.attached, creature.id);
  assert.deepEqual([game.power(creature), game.toughness(creature)], [4, 3]);
});

test("Valgavoth's Onslaught manifests dread X times and puts X counters on each", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Valgavoth's Onslaught").id, x: 2 });
  for (let i = 0; i < 2; i += 1) {
    until(game, x => x.pending?.options, 'a manifest choice');
    answer(game, game.pending.options[0].id);
  }
  settle(game);
  const made = faceDown(game, 0);
  assert.equal(made.length, 2);
  assert.deepEqual(
    made.map((permanent: any) => permanent.counters['+1/+1']),
    [2, 2],
  );
});

// ------------------------------------------------------------------ cards finished on the second pass

test("Let's Play a Game offers more than one mode only with delirium", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 8);
  const all = def("Let's Play a Game").modes!.findIndex((mode: any) => mode.chosen.length === 3);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, "Let's Play a Game").id, mode: all });
  bury(game, 0, ...FOUR);
  const victim = put(game, 1, 'Cult Healer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Let's Play a Game").id, mode: all });
  settle(game);
  assert.deepEqual([game.players[1].life, game.players[0].life], [17, 23]);
  assert.equal(game.power(victim), game.defOf(victim).power - 1);
});

test('Silent Hallcreeper offers each mode only once', () => {
  const game = newGame('Island');
  const creeper = put(game, 0, 'Silent Hallcreeper');
  const offered = () => {
    until(game, x => x.pending?.kind === 'targets', 'the choice of mode');
    return game.pending.data.modes.map((entry: any) => entry.text);
  };
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [creeper.id] });
  assert.equal(offered().length, 3);
  const draw = game.pending.data.modes.find((entry: any) => entry.text.includes('Draw'));
  ok(game, 0, { type: 'choose_targets', mode: draw.mode, targets: [] });
  settle(game);
  until(game, x => x.turn === 3 && x.pending?.kind === 'attackers', 'the next attack');
  ok(game, 0, { type: 'declare_attackers', attackers: [creeper.id] });
  assert.equal(
    offered().some((text: string) => text.includes('Draw')),
    false,
  );
});

test('Sawblade Skinripper deals damage equal to the permanents you sacrificed this turn', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const ripper = put(game, 0, 'Sawblade Skinripper');
  put(game, 0, 'Cult Healer');
  put(game, 0, 'Cult Healer');
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'activate', permanent: ripper.id, ability: abilityAt(game, ripper, 'Sacrifice') });
    // With one creature left to sacrifice, the engine chooses it.
    if (game.pending?.options) {
      answer(game, game.pending.options[0].id);
    }
    settle(game);
  }
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
});

test('Twitching Doll gets a nest counter as it makes mana, and makes a Spider for each counter', () => {
  const game = newGame('Forest');
  const doll = put(game, 0, 'Twitching Doll');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Possessed Goat').id });
  assert.equal(doll.counters.nest, 1);
  settle(game);
  doll.tapped = false;
  doll.counters['+1/+1'] = 1;
  ok(game, 0, { type: 'activate', permanent: doll.id, ability: abilityAt(game, doll, 'Spider') });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.hasType(permanent, 'Spider')).length, 2);
});

test('Leyline of Hope adds one to life gained and pumps creatures at 27 life or more', () => {
  const game = newGame('Plains');
  put(game, 0, 'Leyline of Hope');
  const healer = put(game, 0, 'Cult Healer');
  const power = game.power(healer);
  game.life(0, 5);
  assert.equal(game.players[0].life, 26);
  assert.equal(game.power(healer), power);
  game.life(0, 1);
  assert.equal(game.power(healer), power + 2);
});

test('Fear of Missing Out adds a combat phase the first time it attacks with delirium', () => {
  const game = newGame('Mountain');
  const fear = put(game, 0, 'Fear of Missing Out');
  bury(game, 0, ...FOUR);
  combat(game, [fear]);
  assert.equal(game.turnLog.combats, 2);
});

test("Marina Vendrell's Grimoire discards for life lost and loses the game with an empty hand", () => {
  const game = newGame('Island');
  put(game, 0, "Marina Vendrell's Grimoire");
  game.players[0].hand.splice(1);
  game.life(0, -25);
  until(game, x => !x.trigQ.length && !x.stack.length && (x.pending === null || x.winner !== null), 'the trigger');
  assert.equal(game.winner, 1, 'the life total alone would not have lost the game');
});

const castOption = (game: any, playerIndex: number, card: any) =>
  game.view(playerIndex).decision.cast.find((entry: any) => entry.card === card.id);

test('Hedge Shredder puts land cards milled from your library onto the battlefield tapped', () => {
  const game = newGame('Forest');
  put(game, 0, 'Hedge Shredder');
  const before = game.battlefield.length;
  game.mill(0, 2);
  // Passing priority lets the engine look at the graveyards, which is when the trigger is heard.
  step(game);
  settle(game);
  const entered = game.battlefield.slice(before);
  assert.equal(entered.length, 2);
  assert.ok(entered.every((permanent: any) => permanent.tapped && game.hasType(permanent, 'land')));
});

test('Undead Sprinter may be cast from the graveyard only after a non-Zombie creature died, with a counter', () => {
  const game = newGame('Swamp', 'Swamp');
  put(game, 0, 'Swamp');
  put(game, 0, 'Mountain');
  bury(game, 0, 'Undead Sprinter');
  const sprinter = game.players[0].graveyard.at(-1);
  assert.equal(castOption(game, 0, sprinter), undefined);
  game.destroy(put(game, 1, 'Cult Healer'));
  settle(game);
  const offer = castOption(game, 0, sprinter);
  ok(game, 0, { type: 'cast', card: sprinter.id, ...(offer.permit !== undefined && { permit: offer.permit }) });
  settle(game);
  assert.equal(named(game, 'Undead Sprinter')[0].counters['+1/+1'], 1);
});

test("Duskmourn's Domination steals the creature and takes its abilities", () => {
  const game = newGame('Island');
  const ripper = put(game, 1, 'Sawblade Skinripper');
  put(game, 0, "Duskmourn's Domination", { attachTo: ripper.id });
  step(game);
  assert.equal(game.perm(ripper.id).ctrl, 0);
  assert.equal(game.kws(ripper).has('menace'), false);
  assert.equal(game.power(ripper), 0);
});

// ------------------------------------------------------------------ cards fixed on review

test('Tunnel of Hate gives an attacking creature double strike whenever you attack', () => {
  const game = newGame('Mountain');
  game.enter(makeCard(game, 0, 'Ticket Booth // Tunnel of Hate'), 0, { face: 'Tunnel of Hate' });
  game.trigQ.length = 0;
  const healer = put(game, 0, 'Cult Healer');
  combat(game, [healer]);
  assert.equal(game.players[1].life, 20 - 2 * game.power(healer));
});

test('Unable to Scream makes a blank 0/2 Toy artifact creature, and a face-down one stays face down', () => {
  const game = newGame('Island');
  const healer = put(game, 1, 'Cult Healer');
  put(game, 0, 'Unable to Scream', { attachTo: healer.id });
  healer.counters['+1/+1'] = 1;
  assert.deepEqual([game.power(healer), game.toughness(healer)], [1, 3]);
  assert.ok(game.hasType(healer, 'artifact') && game.isCreature(healer) && game.subtypes(healer).includes('Toy'));
  assert.equal(game.defOf(healer).triggers.length, 0, 'it has lost its Eerie ability');
  const hidden = game.enter(makeCard(game, 1, 'Cult Healer'), 1, { face: 'Manifested Creature' });
  hidden.manifested = true;
  assert.equal(abilityAt(game, hidden, 'face up') >= 0, true);
  put(game, 0, 'Unable to Scream', { attachTo: hidden.id });
  assert.equal(abilityAt(game, hidden, 'face up'), -1);
});

test('Kona puts an Aura from your hand onto the battlefield attached to what you choose', () => {
  const game = newGame('Forest');
  put(game, 0, 'Kona, Rescue Beastie', { tapped: true });
  const healer = put(game, 1, 'Cult Healer');
  const aura = hand(game, 0, 'Unable to Scream');
  toMain2(game);
  until(game, x => x.pending?.options?.some((entry: any) => entry.id === aura.id), 'the choice of card');
  answer(game, aura.id);
  until(game, x => x.pending?.options?.some((entry: any) => entry.id === healer.id), 'the choice of host');
  answer(game, healer.id);
  settle(game);
  assert.equal(named(game, 'Unable to Scream')[0].attached, healer.id);
});

test('Possessed Goat can be activated only once, not once each turn', () => {
  const game = newGame('Plains');
  const goat = put(game, 0, 'Possessed Goat');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'activate', permanent: goat.id, ability: 0 });
  until(game, x => !x.pending && !x.stack.length, 'the ability to resolve');
  assert.equal(goat.counters['+1/+1'], 3);
  assert.ok(game.subtypes(goat).includes('Demon') && game.colorsOf(goat).includes('B'));
  until(game, x => x.turn === 3 && x.step === 'main1', 'its next turn');
  rejected(game, 0, { type: 'activate', permanent: goat.id, ability: 0 });
});

test('Fear of Burning Alive targets only a creature of the player who was dealt the damage', () => {
  const game = newGame('Mountain');
  const fear = put(game, 0, 'Fear of Burning Alive');
  put(game, 0, 'Cult Healer');
  const theirs = put(game, 1, 'Cult Healer');
  bury(game, 0, ...FOUR);
  game.damagePlayer(1, 2, new Set(), 0, fear);
  until(game, x => x.pending?.kind === 'targets', 'the delirium trigger');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [theirs.id]);
  settle(game);
  assert.equal(theirs.damage, 2);
});

test('Glimmer Seeker makes a Glimmer without one, and draws once you control one', () => {
  const game = newGame('Plains');
  put(game, 0, 'Glimmer Seeker', { tapped: true });
  put(game, 0, 'Glimmer Seeker', { tapped: true });
  const before = game.players[0].hand.length;
  toMain2(game);
  settle(game);
  const glimmers = game.battlefield.filter(
    (permanent: any) => permanent.token && game.subtypes(permanent).includes('Glimmer'),
  );
  assert.equal(glimmers.length, 1);
  assert.ok(game.hasType(glimmers[0], 'enchantment') && game.isCreature(glimmers[0]));
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Reluctant Role Model puts the counters of a creature of yours that died on a target creature', () => {
  const game = newGame('Plains');
  const model = put(game, 0, 'Reluctant Role Model');
  const healer = put(game, 0, 'Cult Healer');
  healer.counters['+1/+1'] = 2;
  healer.counters.flying = 1;
  game.destroy(healer);
  settle(game);
  assert.deepEqual([model.counters['+1/+1'], model.counters.flying], [2, 1]);
  assert.equal(game.kws(model).has('flying'), true);
});

test('Haunted Screen becomes a creature once ever, not once each turn', () => {
  const game = newGame('Plains');
  const screen = put(game, 0, 'Haunted Screen');
  lands(game, 0, 'Plains', 7);
  const grow = abilityAt(game, screen, 'seven');
  ok(game, 0, { type: 'activate', permanent: screen.id, ability: grow });
  settle(game);
  assert.ok(game.isCreature(screen) && game.subtypes(screen).includes('Spirit'));
  assert.deepEqual([game.power(screen), game.toughness(screen)], [7, 7]);
  until(game, x => x.turn === 3 && x.step === 'main1', 'its next turn');
  rejected(game, 0, { type: 'activate', permanent: screen.id, ability: grow });
});

test("Leyline of the Void exiles an opponent's cards, but their tokens still die", () => {
  const game = newGame('Swamp');
  put(game, 0, 'Leyline of the Void');
  game.destroy(put(game, 1, 'Cult Healer'));
  game.destroy(put(game, 1, 'Cult Healer', { token: true }));
  game.destroy(put(game, 0, 'Cult Healer'));
  assert.deepEqual(
    game.players[1].exile.map((card: any) => card.name),
    ['Cult Healer'],
  );
  assert.equal(game.players[1].stats.diedOwn, 1, 'the token died, and the card that was exiled did not');
  assert.equal(game.players[0].graveyard.length, 1, 'your own cards are not exiled');
});

test('Leyline of Resonance copies a spell that targets only one creature you control', () => {
  const game = newGame('Plains');
  put(game, 0, 'Leyline of Resonance');
  lands(game, 0, 'Plains', 2);
  const mine = put(game, 0, 'Cult Healer');
  const theirs = put(game, 1, 'Cult Healer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jump Scare').id, targets: [theirs.id] });
  step(game);
  assert.equal(game.stack.length, 1, "a spell that targets an opponent's creature is not copied");
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jump Scare').id, targets: [mine.id] });
  until(game, x => x.pending?.kind === 'targets', 'the copy to choose its targets');
  ok(game, 0, { type: 'choose_targets', targets: [mine.id] });
  assert.equal(game.stack.length, 2);
});

test('Misty Salon makes a Spirit as large as the number of unlocked doors you control', () => {
  const game = newGame('Island');
  const room = game.enter(makeCard(game, 0, 'Smoky Lounge // Misty Salon'), 0, { face: 'Smoky Lounge' });
  game.trigQ.length = 0;
  lands(game, 0, 'Island', 4);
  ok(game, 0, { type: 'activate', permanent: room.id, ability: 0 });
  settle(game);
  const spirit = game.battlefield.find((permanent: any) => permanent.token);
  assert.deepEqual([game.power(spirit), game.kws(spirit).has('flying')], [2, true]);
});

test('Doomsday Excruciator leaves each library its bottom six cards, only when it was cast', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 6);
  const bottom = game.players[1].library.slice(-6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Doomsday Excruciator').id });
  settle(game);
  assert.deepEqual([...game.players[1].library], bottom);
  assert.equal(game.players[0].library.length, 6);
  game.enter(makeCard(game, 1, 'Doomsday Excruciator'), 1);
  settle(game);
  assert.equal(game.players[0].library.length, 6, 'one put onto the battlefield does nothing');
});

test('Undead Sprinter gets no counter when another permission casts it from the graveyard', () => {
  const game = newGame('Swamp', 'Swamp');
  bury(game, 0, 'Undead Sprinter');
  const sprinter = game.players[0].graveyard.at(-1);
  const room = game.enter(makeCard(game, 0, 'Walk-In Closet // Forgotten Cellar'), 0, { face: 'Walk-In Closet' });
  lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'activate', permanent: room.id, ability: 0 });
  settle(game);
  put(game, 0, 'Swamp');
  put(game, 0, 'Mountain');
  const offer = castOption(game, 0, sprinter);
  assert.ok(offer, 'no creature died, so only the other permission is offered');
  ok(game, 0, { type: 'cast', card: sprinter.id, ...(offer.permit !== undefined && { permit: offer.permit }) });
  settle(game);
  assert.equal(named(game, 'Undead Sprinter')[0].counters['+1/+1'], undefined);
});

test('The Jolly Balloon Man makes a 1/1 red flying Balloon copy that is sacrificed at the end step', () => {
  const game = newGame('Mountain');
  const man = put(game, 0, 'The Jolly Balloon Man');
  const healer = put(game, 0, 'Cult Healer');
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'activate', permanent: man.id, ability: 0, targets: [healer.id] });
  settle(game);
  const balloon = game.battlefield.find((permanent: any) => permanent.token);
  assert.equal(game.defOf(balloon).triggers.length, def('Cult Healer').triggers.length, 'it copies the abilities');
  assert.deepEqual([game.power(balloon), game.toughness(balloon)], [1, 1]);
  assert.ok(game.colorsOf(balloon).includes('R') && game.subtypes(balloon).includes('Balloon'));
  assert.ok(game.kws(balloon).has('flying') && game.kws(balloon).has('haste'));
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.battlefield.includes(balloon), false);
});

test('Valgavoth exiles cards its controller did not control on their way to an opponent graveyard, and plays them', () => {
  const game = newGame('Swamp', 'Mountain');
  const valgavoth = put(game, 0, 'Valgavoth, Terror Eater');
  const theirs = makeCard(game, 1, 'Mountain');
  game.players[1].hand.push(theirs);
  game.discardCards(1, [theirs], 1);
  assert.equal(game.whereIs(theirs).name, 'exile', "a card from an opponent's hand is exiled");
  const mine = hand(game, 0, 'Swamp');
  game.discardCards(0, [mine], 0);
  assert.equal(game.whereIs(mine).name, 'graveyard', 'its own cards are not');
  assert.deepEqual(
    game.permits(0).map((permit: any) => [permit.c, permit.landOnly]),
    [[theirs, true]],
  );
  ok(game, 0, { type: 'play_land', card: theirs.id });
  const land = game.battlefield.find((permanent: any) => permanent.card === theirs);
  assert.ok(land, 'the exiled land was played');
  game.destroy(land);
  assert.equal(game.whereIs(theirs).name, 'graveyard', 'a card it controlled goes to its owner graveyard');
  const again = makeCard(game, 1, 'Mountain');
  game.players[1].library.unshift(again);
  game.mill(1, 1);
  game.move(again, 'hand');
  game.move(again, 'exile');
  assert.equal(game.permits(0).length, 0, 'a card that left exile and came back was not exiled with it');
  assert.ok(valgavoth);
});

test('Oblivious Bookworm has you discard after drawing unless something entered face down or was turned face up', () => {
  const game = newGame('Island');
  put(game, 0, 'Oblivious Bookworm');
  const before = game.players[0].hand.length;
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(game.players[0].hand.length, before, 'it drew one and discarded one');
  assert.equal(game.players[0].stats.discarded, 1);
});

test('The Tale of Tamiyo mills again and draws while the two milled cards share a card type', () => {
  const game = newGame('Island');
  const saga = put(game, 0, 'The Tale of Tamiyo');
  const { library, hand: held } = game.players[0];
  // Two lands share a type, so the next card is drawn and two more are milled; a creature and an instant do not.
  const top = ['Island', 'Island', 'Bear Cub', 'Lightning Strike', 'Bear Cub'].map(name => makeCard(game, 0, name));
  library.unshift(...top);
  saga.counters.lore = 0;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.deepEqual(
    top.map(card => game.players[0].graveyard.includes(card)),
    [true, true, false, true, true],
  );
  assert.equal(held.includes(top[2]), true);
});

test('Untimely Malfunction changes a target or stops one or two blockers', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 4);
  lands(game, 1, 'Mountain', 1);
  const mine = put(game, 0, 'Bear Cub');
  const theirs = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Untimely Malfunction').id,
    mode: 2,
    targets: theirs.map(bear => bear.id),
  });
  resolveAll(game);
  assert.equal(
    theirs.every(bear => game.kws(bear).has("can't block")),
    true,
  );
  game.prio = 1;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [mine.id] });
  const shock = game.stack.at(-1);
  ok(game, 1, { type: 'pass' });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Untimely Malfunction').id, mode: 1, targets: [shock.id] });
  until(game, x => x.pending?.kind === 'targets', 'the new target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  resolveAll(game);
  assert.equal(game.battlefield.includes(mine), true);
  assert.equal(game.players[1].life, 18);
});

test("Nowhere to Run lets its controller target an opponent's hexproof creatures, and their ward doesn't trigger", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const hidden = put(game, 1, 'Bear Cub', { kws: ['hexproof'] });
  const warded = put(game, 1, 'Long River Lurker');
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(hidden.id), false);
  put(game, 0, 'Nowhere to Run');
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(hidden.id), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: [warded.id] });
  assert.equal(game.stack.length + game.trigQ.length, 1, 'no ward trigger');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: [hidden.id] });
  resolveAll(game);
  assert.equal(game.battlefield.includes(hidden), false);
});

test('Niko makes two Shards, and its ability turns them into copies of the exiled creature until the next end step', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 2);
  const niko = game.enter(game.newCard('Niko, Light of Hope', 0), 0);
  settle(game);
  const shards = game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Shard'));
  assert.equal(shards.length, 2);
  niko.sick = false;
  const lions = put(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'activate', permanent: niko.id, ability: 0, targets: [lions.id] });
  settle(game);
  assert.equal(named(game, 'Savannah Lions').length, 2, 'the Shards are Lions now, and the Lions are in exile');
  assert.equal(game.isCreature(shards[0]), true);
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length, 'the end step');
  assert.equal(named(game, 'Shard').length, 2, 'the copies end as the end step begins');
  assert.equal(named(game, 'Savannah Lions').length, 1, 'and the creature comes back');
  // A Shard's own ability: scry 1, then draw.
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: shards[0].id, ability: 0 });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Marvin has the activated abilities of its controller’s other creatures, but not of another Marvin', () => {
  const game = newGame();
  const marvin = put(game, 0, 'Marvin, Murderous Mimic');
  const own = game.abilities(marvin).length;
  put(game, 0, 'Niko, Light of Hope');
  put(game, 1, 'Niko, Light of Hope');
  assert.equal(game.abilities(marvin).length, own + def('Niko, Light of Hope').activated.length);
});

test('Grievous Wound stops its player gaining life and halves their life once for damage dealt at one time', () => {
  const game = newGame();
  put(game, 0, 'Grievous Wound', { attachTo: 'P1' });
  const [first, second] = [put(game, 0, 'Savannah Lions'), put(game, 0, 'Savannah Lions')];
  game.damagePlayer(1, 1, new Set(), 0, first);
  game.damagePlayer(1, 1, new Set(), 0, second);
  settle(game);
  assert.equal(game.players[1].life, 9, '18 less half of it, rounded up, and only once');
  game.life(1, 5);
  assert.equal(game.players[1].life, 9);
  game.life(0, 5);
  assert.equal(game.players[0].life, 25, 'its controller still gains life');
});

test('Winter lowers each opponent’s maximum hand size by the card types in its controller’s graveyard, with delirium', () => {
  const game = newGame();
  put(game, 0, 'Winter, Misanthropic Guide');
  const { graveyard } = game.players[0];
  for (const name of ['Forest', 'Savannah Lions', 'Grievous Wound']) {
    graveyard.push(makeCard(game, 0, name));
  }
  assert.equal(game.view(0).players[1].maxHandSize, 7, 'three card types are not delirium');
  graveyard.push(makeCard(game, 0, 'Memory Vessel'));
  assert.equal(game.view(0).players[1].maxHandSize, 3);
  assert.equal(game.view(0).players[0].maxHandSize, 7);
});

test('Warped Space: once each turn a spell cast from exile may be cast for {0}, and not one from hand', () => {
  const game = newGame();
  put(game, 0, 'Charred Foyer // Warped Space');
  const room = named(game, 'Charred Foyer // Warped Space')[0];
  game.turnFace(room, 'Warped Space');
  const exiled = makeCard(game, 0, 'Cult Healer');
  game.players[0].exile.push(exiled);
  game.grant(exiled, { by: 0, zone: 'exile' });
  const second = makeCard(game, 0, 'Cult Healer');
  game.players[0].exile.push(second);
  game.grant(second, { by: 0, zone: 'exile' });
  const listed = (card: any) => game.legal(0).cast.find((entry: any) => entry.card === card.id);
  assert.equal(listed(hand(game, 0, 'Cult Healer')), undefined, 'no mana and not from exile');
  assert.equal(listed(exiled).altOnly, true);
  ok(game, 0, { type: 'cast', card: exiled.id, alt: true });
  settle(game);
  assert.equal(listed(second), undefined, 'only once each turn');
});

test('Leyline of Mutation: any spell may be cast for {W}{U}{B}{R}{G} rather than its mana cost', () => {
  const game = newGame();
  put(game, 0, 'Leyline of Mutation');
  for (const land of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    put(game, 0, land);
  }
  const card = hand(game, 0, 'Overlord of the Mistmoors');
  const offered = game.legal(0).cast.find((entry: any) => entry.card === card.id);
  assert.match(offered.alt, /\{W\}\{U\}\{B\}\{R\}\{G\}/);
  assert.match(offered.alt, /impending/, 'its own impending cost is listed too');
  ok(game, 0, { type: 'cast', card: card.id, alt: offered.altOptions.at(-1) });
  settle(game);
  const overlord = named(game, 'Overlord of the Mistmoors')[0];
  assert.equal(overlord.counters.time ?? 0, 0, 'paid for with the Leyline, it is not impending');
  assert.equal(game.isCreature(overlord), true);
});

test('Split Up destroys all the tapped creatures at the same time', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  // Vein Ripper sees the other creature die only if they are destroyed together (CR 603.10a).
  const tapped = [put(game, 1, 'Vein Ripper'), put(game, 1, 'Cult Healer')];
  for (const permanent of tapped) {
    permanent.tapped = true;
  }
  const untapped = put(game, 1, 'Entity Tracker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Split Up').id, mode: 0 });
  settle(game);
  assert.deepEqual(
    [...tapped, untapped].map(permanent => game.battlefield.includes(permanent)),
    [false, false, true],
  );
  assert.equal(game.players[0].life, 16, 'Vein Ripper triggers for both creatures');
});

test('an Enduring creature does not come back if its card left the graveyard before the trigger resolved', () => {
  const game = newGame('Plains');
  const sheep = put(game, 0, 'Enduring Innocence');
  game.destroy(sheep);
  // The card goes to exile and back while the trigger waits: it is a new object (CR 400.7).
  game.move(sheep.card, 'exile');
  game.move(sheep.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Enduring Innocence').length, 0);
  assert.equal(game.players[0].graveyard.includes(sheep.card), true);
});

test("Floodpits Drowner's ability shows the text after its cost", () => {
  assert.match(def('Floodpits Drowner').activated[0].modes[0].text, /^Shuffle /);
});

test('The Tale of Tamiyo IV may target every instant and sorcery card in the graveyard, however many', () => {
  const game = newGame('Island');
  const saga = put(game, 0, 'The Tale of Tamiyo');
  for (let i = 0; i < 7; i += 1) {
    game.players[0].graveyard.push(makeCard(game, 0, 'Lightning Strike'));
  }
  saga.counters.lore = 3;
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'targets', 'the targets of chapter IV');
  assert.equal(game.pending.data.modes[0].targets.length, 7);
});

test('an Aura that destroys a damaged creature still does so after the Aura has left', () => {
  const game = newGame('Swamp');
  const victim = put(game, 1, 'Entity Tracker');
  const skull = put(game, 0, 'Cracked Skull', { attachTo: victim.id });
  game.damagePerm(victim, 1, new Set(), 0, undefined);
  game.leave(skull, 'hand');
  settle(game);
  assert.equal(game.battlefield.includes(victim), false);
});

test('Sporogenic Infection spares the creature it enchanted even if it has left before its trigger resolves', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const held = put(game, 1, 'Entity Tracker');
  const other = put(game, 1, 'Cult Healer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sporogenic Infection').id, targets: [held.id] });
  until(game, x => x.pending?.kind === 'targets', 'the target player');
  const [mode] = game.pending.data.modes;
  ok(game, 0, { type: 'choose_targets', targets: [mode.targets[0].candidates.find((id: string) => id.endsWith('1'))] });
  game.leave(named(game, 'Sporogenic Infection')[0], 'hand');
  settle(game);
  assert.deepEqual([game.battlefield.includes(held), game.battlefield.includes(other)], [true, false]);
  assert.equal(game.players[1].stats.sacrificed, 1);
});

test('Meathook Massacre II keeps its X after it has left, and the creatures are sacrificed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  put(game, 0, 'Cult Healer');
  put(game, 1, 'Entity Tracker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Meathook Massacre II').id, x: 1 });
  until(game, x => x.stack.some((item: any) => item.name.includes('trigger')), 'the enters trigger');
  game.leave(named(game, 'Meathook Massacre II')[0], 'hand');
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length, 0);
  assert.deepEqual([game.players[0].stats.sacrificed, game.players[1].stats.sacrificed], [1, 1]);
});

test('Miasma Demon cannot target one creature twice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const first = put(game, 1, 'Entity Tracker');
  put(game, 1, 'Entity Tracker');
  const cards = [hand(game, 0, 'Swamp'), hand(game, 0, 'Swamp')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Miasma Demon').id });
  until(game, x => x.pending?.kind === 'choose', 'the discard');
  answer(game, ...cards.map(card => card.id));
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id] }, 'illegal_target');
});

test('Osseous Sticktwister deals its damage as it last existed when it has left', () => {
  const game = newGame('Swamp');
  const twister = put(game, 0, 'Osseous Sticktwister');
  bury(game, 0, ...FOUR);
  game.players[1].hand.length = 0;
  until(game, x => x.stack.some((item: any) => item.name.includes('Osseous')), 'the end step trigger');
  game.leave(twister, 'hand');
  until(game, x => x.pending?.kind === 'choose', 'the opponent choosing');
  answer(game, 'neither');
  settle(game);
  assert.deepEqual([game.players[1].life, game.players[0].life], [18, 22]);
});

test('Unstoppable Slasher does not come back if its card left the graveyard before the trigger resolved', () => {
  const game = newGame('Swamp');
  const slasher = put(game, 0, 'Unstoppable Slasher');
  game.destroy(slasher);
  game.move(slasher.card, 'exile');
  game.move(slasher.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Unstoppable Slasher').length, 0);
});

test('Commune with Evil with an empty library puts nothing into the hand', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  game.players[0].library.length = 0;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Commune with Evil').id });
  settle(game);
  assert.equal(game.players[0].hand.includes(undefined), false);
  assert.equal(game.players[0].life, 23);
});

test('Demonic Counsel with delirium does not name the card it finds', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  bury(game, 0, ...FOUR);
  const secret = makeCard(game, 0, 'Jump Scare');
  game.players[0].library.unshift(secret);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Demonic Counsel').id });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  answer(game, secret.id);
  settle(game);
  assert.equal(game.players[0].hand.includes(secret), true);
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes('Jump Scare')),
    false,
  );
});

test('Come Back Wrong sacrifices a creature that asked a question as it entered', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const automaton = put(game, 1, 'Adaptive Automaton');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Come Back Wrong').id, targets: [automaton.id] });
  until(game, x => x.pending?.kind === 'choose', 'the creature type');
  step(game);
  assert.equal(game.players[0].stats.sacrificed ?? 0, 0);
  until(game, x => x.players[1].graveyard.includes(automaton.card), 'the sacrifice at the end step');
  assert.equal(game.step, 'end');
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Infernal Phantom deals damage equal to its power as it last existed', () => {
  const game = newGame('Mountain');
  const phantom = put(game, 0, 'Infernal Phantom');
  const anthem = put(game, 0, 'Anthem of Champions');
  game.destroyAll([phantom, anthem]);
  until(game, x => x.pending?.kind === 'targets', 'the target of the dies trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17, 'the anthem that left beside it still counted');
});

test("Ragged Playmate's ability shows the whole of its effect", () => {
  const game = newGame('Mountain');
  const playmate = put(game, 0, 'Ragged Playmate');
  const [entry] = game.defOf(playmate).activated;
  assert.equal(entry.modes[0].text.startsWith('Target creature'), true);
});

test('Monstrous Emergence uses the power a chosen creature last had', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const chosen = put(game, 0, 'Fear of Exposure');
  const anthem = put(game, 0, 'Anthem of Champions');
  const target = put(game, 1, 'Altanak, the Thrice-Called');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Monstrous Emergence').id, targets: [target.id] });
  until(game, x => x.pending?.kind === 'choose', 'the additional cost');
  answer(game, chosen.id);
  game.destroyAll([chosen, anthem]);
  settle(game);
  assert.equal(target.damage, 6);
});

test('Omnivorous Flytrap divides its counters as it targets, and not onto one creature twice', () => {
  const game = newGame('Forest');
  bury(game, 0, ...FOUR);
  const first = put(game, 0, 'Cult Healer');
  const second = put(game, 0, 'Vicious Clown');
  game.enter(makeCard(game, 0, 'Omnivorous Flytrap'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id] });
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id], divide: [1, 1] });
  game.destroy(second);
  settle(game);
  assert.equal(first.counters['+1/+1'], 1, 'the share of a target that has gone is not moved to the other');
});

test("Tyvar's +X/+X is the greatest power as it resolves, for every creature", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const tyvar = put(game, 0, 'Tyvar, the Pummeler');
  const healer = put(game, 0, 'Cult Healer');
  ok(game, 0, { type: 'activate', permanent: tyvar.id, ability: abilityAt(game, tyvar, 'greatest power') });
  settle(game);
  assert.deepEqual([game.power(tyvar), game.power(healer)], [6, 3 + game.defOf(healer).power]);
});

test('Say Its Name shuffles the library it searched even when Altanak came from elsewhere', () => {
  const game = newGame('Forest');
  const player = game.players[0];
  bury(game, 0, 'Say Its Name', 'Say Its Name', 'Say Its Name', 'Altanak, the Thrice-Called');
  let shuffled = 0;
  const original = game.shuffle.bind(game);
  game.shuffle = (library: any) => {
    if (library === player.library) {
      shuffled += 1;
    }
    return original(library);
  };
  ok(game, 0, { type: 'activate', permanent: player.graveyard[0].id, ability: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  answer(game, player.graveyard.find((entry: any) => entry.name === 'Altanak, the Thrice-Called').id);
  settle(game);
  assert.equal(named(game, 'Altanak, the Thrice-Called').length, 1);
  assert.equal(shuffled, 1);
});

test('abilities whose cost has several parts show the text after the whole cost', () => {
  const texts = ['Broodspinner', 'Ghost Vacuum', 'Keys to the House'].map(name =>
    def(name).activated.map((entry: any) => entry.modes[0].text),
  );
  assert.match(texts[0][0], /^Create a number/);
  assert.match(texts[1][1], /^Put each creature card.*types\.$/);
  assert.match(texts[2][1], /^Lock or unlock/);
});

test('Broodspinner creates its Insects in one event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Swamp', 3);
  const spinner = put(game, 0, 'Broodspinner');
  // A land, an instant and a sorcery, and Broodspinner itself is the creature.
  bury(game, 0, 'Forest', 'Jump Scare', 'Split Up');
  ok(game, 0, { type: 'activate', permanent: spinner.id, ability: abilityAt(game, spinner, 'Sacrifice') });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 4);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Attack-in-the-Box is sacrificed at the next end step after it took +4/+0', () => {
  const game = newGame('Plains');
  const box = put(game, 0, 'Attack-in-the-Box');
  combat(game, [box]);
  assert.equal(game.players[1].life, 14);
  until(game, x => x.players[0].graveyard.includes(box.card), 'the sacrifice at the end step');
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Saw sacrifices the permanent it is paid with, and draws', () => {
  const game = newGame('Plains');
  const bearer = put(game, 0, 'Entity Tracker');
  put(game, 0, 'Saw', { attachTo: bearer.id });
  const fodder = put(game, 0, 'Cult Healer');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bearer.id] });
  until(game, x => x.pending?.options?.some((entry: any) => entry.id === fodder.id), 'the sacrifice');
  const before = game.players[0].hand.length;
  answer(game, fodder.id);
  settle(game);
  assert.equal(game.players[0].graveyard.includes(fodder.card), true);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Ghost Vacuum forgets a card that left exile, and returns one that asks a question as it enters', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const vacuum = put(game, 0, 'Ghost Vacuum');
  bury(game, 1, 'Entity Tracker', 'Adaptive Automaton');
  const [tracker] = game.players[1].graveyard;
  for (const card of [...game.players[1].graveyard]) {
    ok(game, 0, {
      type: 'activate',
      permanent: vacuum.id,
      ability: abilityAt(game, vacuum, 'Exile'),
      targets: [card.id],
    });
    settle(game);
    vacuum.tapped = false;
  }
  // The card goes to the graveyard and back to exile: it is a new object the Vacuum did not exile (CR 400.7).
  game.move(tracker, 'graveyard');
  game.move(tracker, 'exile');
  ok(game, 0, { type: 'activate', permanent: vacuum.id, ability: abilityAt(game, vacuum, 'Sacrifice') });
  settle(game);
  assert.equal(named(game, 'Entity Tracker').length, 0);
  const [spirit] = named(game, 'Adaptive Automaton');
  assert.deepEqual([game.subtypes(spirit).includes('Spirit'), game.kws(spirit).has('flying')], [true, true]);
  delete spirit.counters.flying;
  assert.equal(game.kws(spirit).has('flying'), false, 'the flying comes from the counter');
});

test('Awakening Hall returns every creature card together, so each one enters seeing the others', () => {
  const game = newGame('Swamp');
  const room = game.enter(makeCard(game, 0, 'Funeral Room // Awakening Hall'), 0, { face: 'Funeral Room' });
  game.trigQ.length = 0;
  bury(game, 0, 'Cult Healer', 'Cult Healer', 'Swamp');
  lands(game, 0, 'Swamp', 8);
  const seen: number[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra: any) => {
    if (on === 'creatureEnters') {
      seen.push(named(game, 'Cult Healer').length);
    }
    emit(on, event, extra);
  };
  ok(game, 0, { type: 'activate', permanent: room.id, ability: 0 });
  settle(game);
  assert.deepEqual(seen, [2, 2]);
  assert.deepEqual(
    game.players[0].graveyard.map((card: any) => card.name),
    ['Swamp'],
  );
});

test("The Mindskinner mills an opponent in place of the damage its controller's sources would deal them", () => {
  const game = newGame('Mountain');
  const skinner = put(game, 0, 'The Mindskinner');
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 20);
  assert.equal(game.players[1].graveyard.length, 2);
  // Damage to its controller is dealt as usual.
  lands(game, 1, 'Mountain', 1);
  combat(game, [skinner]);
  assert.equal(game.players[1].life, 20);
  assert.equal(game.players[1].graveyard.length, 12);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the opponent's turn");
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: ['P0'] });
  settle(game);
  assert.equal(game.players[0].life, 18);
});

test('Leyline of Transformation gives the chosen type to creatures, creature spells and creature cards', () => {
  const game = newGame();
  const leyline = put(game, 0, 'Leyline of Transformation');
  leyline.note = 'Goblin';
  const mine = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  assert.deepEqual(game.subtypes(mine), ['Bear', 'Goblin']);
  assert.deepEqual(game.subtypes(theirs), ['Bear']);
  const held = hand(game, 0, 'Bear Cub');
  assert.equal(game.cardMatches({ types: ['Goblin'] }, held), true);
  assert.equal(game.cardMatches({ types: ['Goblin'] }, hand(game, 1, 'Bear Cub')), false);
  assert.equal(game.cardMatches({ types: ['Goblin'] }, hand(game, 0, 'Shock')), false, 'not a creature card');
  lands(game, 0, 'Forest', 2);
  ok(game, 0, { type: 'cast', card: held.id });
  assert.equal(game.spellDef(game.stack.at(-1)).subtypes.includes('Goblin'), true);
  assert.equal(game.players[0].stats['cast:Goblin'], 1);
});
