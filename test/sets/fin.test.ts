import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { flipCoins } from '../../src/mechanics/coin.ts';
import {
  castPaid,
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

// Checks for Final Fantasy's hand-written cards, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const untapped = (game: any, playerIndex: number) => game.lands(playerIndex).filter((land: any) => !land.tapped).length;

test('a tiered spell costs its own cost plus the cost of the chosen tier', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const bear = put(game, 0, 'Snow Villiers');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Restoration Magic').id, mode: 0, targets: [bear.id] });
  settle(game);
  assert.equal(untapped(game, 0), 4, 'the first tier adds nothing');
  assert.equal(game.kws(bear).has('indestructible'), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Restoration Magic').id, mode: 1, targets: [bear.id] });
  settle(game);
  assert.equal(untapped(game, 0), 2, 'the second tier adds one mana');
  assert.equal(game.players[0].life, 23);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Restoration Magic').id, mode: 2 }, 'insufficient_mana');
});

test('crew taps creatures with enough power and makes the Vehicle a creature for the turn', () => {
  const game = newGame('Island');
  const ship = put(game, 0, 'Cargo Ship');
  assert.equal(game.isCreature(ship), false);
  const idx = abilityAt(game, ship, 'Crew');
  rejected(game, 0, { type: 'activate', permanent: ship.id, ability: idx });
  const pilot = put(game, 0, 'Coeurl');
  ok(game, 0, { type: 'activate', permanent: ship.id, ability: idx });
  settle(game);
  assert.equal(pilot.tapped, true);
  assert.equal(game.isCreature(ship), true);
  assert.deepEqual([game.power(ship), game.toughness(ship)], [2, 3]);
});

test("Snow Villiers's power counts creatures, and Adelbert Steiner counts Equipment", () => {
  const game = newGame('Plains');
  const snow = put(game, 0, 'Snow Villiers');
  assert.equal(game.power(snow), 1);
  const steiner = put(game, 0, 'Adelbert Steiner');
  assert.equal(game.power(snow), 2);
  put(game, 0, "Thief's Knife");
  assert.deepEqual([game.power(steiner), game.toughness(steiner)], [3, 2]);
});

test('Aerith Rescue Mission taps up to three different creatures and stuns one of them', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const first = put(game, 1, 'Coeurl');
  const second = put(game, 1, 'Coeurl');
  const card = hand(game, 0, 'Aerith Rescue Mission');
  rejected(game, 0, { type: 'cast', card: card.id, mode: 1, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, mode: 1, targets: [first.id, second.id] });
  until(game, x => x.pending?.kind === 'choose', 'the stun choice');
  choose(game, second.id);
  settle(game);
  assert.deepEqual([first.tapped, second.tapped], [true, true]);
  assert.deepEqual([first.counters.stun ?? 0, second.counters.stun], [0, 1]);
});

test('Zack Fair hands his counters and one Equipment to the creature he protects', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const zack = put(game, 0, 'Zack Fair');
  const knife = put(game, 0, "Thief's Knife", { attachTo: zack.id });
  const heir = put(game, 0, 'Coeurl');
  assert.equal(zack.counters['+1/+1'], 1);
  ok(game, 0, {
    type: 'activate',
    permanent: zack.id,
    ability: abilityAt(game, zack, 'Sacrifice'),
    targets: [heir.id],
  });
  settle(game);
  assert.equal(onBf(game, zack), false);
  assert.equal(heir.counters['+1/+1'], 1);
  assert.equal(knife.attached, heir.id);
  assert.equal(game.kws(heir).has('indestructible'), true);
});

test('Syncopate exiles the spell it counters, and leaves it alone when X is paid', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 2);
  lands(game, 1, 'Island', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Scorpion Sentinel').id });
  const spell = game.stack.at(-1);
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Syncopate').id, x: 2, targets: [spell.id] });
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the counterspell to resolve');
  assert.equal(game.pending, null, 'with no mana left there is nothing to choose');
  assert.equal(
    game.players[0].exile.some((card: any) => card.name === 'Scorpion Sentinel'),
    true,
  );
  assert.equal(named(game, 'Scorpion Sentinel').length, 0);
});

test('Memories Returning deals the five revealed cards out between the two players', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const player = game.players[0];
  const top = ['Coeurl', 'Gaelicat', 'Zack Fair', 'Syncopate', 'Sleep Magic'].map(name => makeCard(game, 0, name));
  player.library.unshift(...top);
  const before = player.library.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Memories Returning').id });
  until(game, x => x.pending?.kind === 'choose', 'the first pick');
  const order = [0, 1, 0, 1];
  for (const [i, seat] of order.entries()) {
    assert.equal(game.pending.player, seat);
    choose(game, top[i].id);
  }
  settle(game);
  assert.deepEqual(
    player.hand.map((card: any) => card.name).filter((name: string) => name !== 'Island'),
    ['Coeurl', 'Zack Fair', 'Sleep Magic'],
  );
  assert.deepEqual(
    player.library.slice(-2).map((card: any) => card.name),
    ['Gaelicat', 'Syncopate'],
  );
  assert.equal(player.library.length, before - 3);
});

test("G'raha Tia draws once a turn when other creatures or artifacts of yours die", () => {
  const game = newGame('Plains');
  put(game, 0, "G'raha Tia");
  const before = game.players[0].hand.length;
  const doomed = [put(game, 0, 'Coeurl'), put(game, 0, 'Cargo Ship'), put(game, 1, 'Coeurl')];
  for (const permanent of doomed) {
    game.destroy(permanent);
  }
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test("Ardyn's token is a copy of the exiled card, except that it is a 5/5 black Demon", () => {
  const game = newGame('Swamp');
  put(game, 0, 'Ardyn, the Usurper');
  const card = makeCard(game, 1, 'Gaelicat');
  game.players[1].graveyard.push(card);
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [card.id] });
  until(game, x => named(x, 'Gaelicat').length > 0, 'the token');
  const [demon] = named(game, 'Gaelicat');
  assert.deepEqual([game.power(demon), game.toughness(demon)], [5, 5]);
  assert.deepEqual(game.subtypes(demon), ['Demon']);
  assert.deepEqual(game.defOf(demon).colors, ['B']);
  for (const keyword of ['flying', 'vigilance', 'menace', 'lifelink', 'haste']) {
    assert.equal(game.kws(demon).has(keyword), true, keyword);
  }
  assert.equal(game.players[1].exile.includes(card), true);
});

test("Vincent's Limit Break sets base power and toughness by tier and brings the creature back tapped", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const cat = put(game, 0, 'Coeurl');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Vincent's Limit Break").id, mode: 1, targets: [cat.id] });
  settle(game);
  assert.equal(untapped(game, 0), 0, 'two for the spell and one for the second tier');
  assert.deepEqual([game.power(cat), game.toughness(cat)], [5, 2]);
  game.destroy(cat);
  settle(game);
  const [back] = named(game, 'Coeurl');
  assert.equal(back.tapped, true);
  assert.deepEqual([game.power(back), game.toughness(back)], [2, 2]);
});

test("Vayne's Treachery is stronger when a permanent was sacrificed for its kicker", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const victim = put(game, 1, 'Scorpion Sentinel');
  const fodder = put(game, 0, 'Coeurl');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Vayne's Treachery").id, targets: [victim.id] });
  settle(game);
  assert.equal(game.toughness(victim), 2);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, "Vayne's Treachery").id,
    targets: [victim.id],
    kicked: true,
    sacrifice: fodder.id,
  });
  settle(game);
  assert.equal(onBf(game, fodder), false);
  assert.equal(onBf(game, victim), false);
});

test('Self-Destruct needs two different targets and hurts both by the power of the first', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const bomb = put(game, 0, 'Scorpion Sentinel');
  const card = hand(game, 0, 'Self-Destruct');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [bomb.id, bomb.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, targets: [bomb.id, 'P1'] });
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(bomb.damage, 1);
});

test('Summon: G.F. Cerberus copies the next instant or sorcery once, and only that one', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const dog = put(game, 0, 'Summon: G.F. Cerberus');
  const wall = put(game, 1, 'Scorpion Sentinel');
  game.putCounters(dog, 'lore', 1);
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fire Magic').id, mode: 0 });
  settle(game);
  assert.equal(wall.damage, 2, 'the spell and its copy each deal 1');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fire Magic').id, mode: 0 });
  settle(game);
  assert.equal(wall.damage, 3, 'the second spell is not copied');
});

test('Summon: Brynhildr lets its exiled card be played only in a turn it got a lore counter', () => {
  const game = newGame('Mountain');
  const card = makeCard(game, 0, 'Mountain');
  game.players[0].library.unshift(card);
  const saga = put(game, 0, 'Summon: Brynhildr');
  saga.counters.lore = 0; // put() drops the first chapter's trigger, so the first lore counter is put again
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.equal(game.players[0].exile.includes(card), true);
  assert.equal(game.grants.get(card.id)?.until, game.turn);
  game.grants.delete(card.id);
  game.putCounters(saga, 'lore', 1);
  assert.equal(game.grants.get(card.id)?.until, game.turn, 'another lore counter gives the permission again');
});

test('Kain changes sides when he connects, and his old controller is paid for it', () => {
  const game = newGame('Swamp');
  const kain = put(game, 0, 'Kain, Traitorous Dragoon');
  const before = game.players[0].hand.length;
  game.emit('combatDamage', { perm: kain, player: 1, n: 2 }, kain);
  settle(game);
  assert.equal(kain.ctrl, 1);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.equal(game.players[0].life, 18);
  const treasures = named(game, 'Treasure');
  assert.deepEqual(
    treasures.map((permanent: any) => [permanent.ctrl, permanent.tapped]),
    [
      [0, true],
      [0, true],
    ],
  );
});

test("the first coins a player flips in a turn are all won while they control Edgar's two-headed coin", () => {
  const game = newGame('Island');
  put(game, 0, 'Edgar, King of Figaro');
  assert.deepEqual(flipCoins(game, 0, 5), [true, true, true, true, true]);
  const later = Array.from({ length: 40 }, () => flipCoins(game, 0, 1)[0]);
  assert.equal(later.includes(false), true, 'later flips in the turn are real flips');
  const theirs = Array.from({ length: 40 }, () => flipCoins(game, 1, 1)[0]);
  assert.equal(theirs.includes(false), true, 'the opponent has no such coin');
});

test('Seifer Almasy gives double strike to a creature that attacks alone', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Seifer Almasy');
  const lone = put(game, 0, 'Scorpion Sentinel');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [lone.id] });
  until(game, x => !x.trigQ.length && !x.stack.length, 'the trigger to resolve');
  assert.equal(game.kws(lone).has('double strike'), true);
});

test("Starting Town enters untapped in its controller's first three turns and taps for any colour for 1 life", () => {
  const game = newGame();
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Starting Town').id });
  const [town] = named(game, 'Starting Town');
  assert.equal(town.tapped, false, 'the first turn');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(game.players[0].life, 19, 'the blue mana cost 1 life');
  assert.equal(town.tapped, true);
  game.players[0].turns = 3;
  assert.equal(game.enter(game.newCard('Starting Town', 0), 0).tapped, false, 'the third turn');
  game.players[0].turns = 4;
  assert.equal(game.enter(game.newCard('Starting Town', 0), 0).tapped, true, 'the fourth turn');
  put(game, 0, 'Starting Town');
  game.players[0].life = 0;
  assert.equal(game.plan(0, { generic: 0, pips: ['U'] }), null, 'no life to pay');
});

test('job select makes a Hero token and attaches the Equipment, which gives its job as a creature type', () => {
  const game = newGame('Mountain');
  const sword = game.enter(makeCard(game, 0, "Warrior's Sword"), 0);
  settle(game);
  const [hero] = named(game, 'Hero');
  assert.equal(sword.attached, hero.id);
  assert.deepEqual([game.power(hero), game.toughness(hero)], [4, 3]);
  assert.deepEqual(game.subtypes(hero), ['Hero', 'Warrior']);
});

test('Triple Triad lets its controller play their exiled card and the cheaper ones for free this turn', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Triple Triad');
  const mine = makeCard(game, 0, 'Gaelicat');
  const cheaper = makeCard(game, 1, 'Coeurl');
  game.players[0].library.unshift(mine);
  game.players[1].library.unshift(cheaper);
  game.emit('upkeep', { player: 0 });
  settle(game);
  assert.equal(game.grants.get(mine.id)?.free, true);
  assert.equal(game.grants.get(cheaper.id)?.by, 0);
  const pricier = makeCard(game, 1, 'Bartz and Boko');
  game.players[0].library.unshift(makeCard(game, 0, 'Coeurl'));
  game.players[1].library.unshift(pricier);
  game.emit('upkeep', { player: 0 });
  settle(game);
  assert.equal(game.grants.has(pricier.id), false, 'a card with greater mana value is not playable');
});

test('Chocobo Kick deals twice the power when a land was returned for its kicker', () => {
  const game = newGame('Forest');
  const [land] = lands(game, 0, 'Forest', 4);
  const kicker = put(game, 0, 'Coeurl');
  const wall = put(game, 1, 'Scorpion Sentinel');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chocobo Kick').id, targets: [kicker.id, wall.id] });
  choose(game);
  settle(game);
  assert.equal(wall.damage, 2);
  wall.damage = 0;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chocobo Kick').id, targets: [kicker.id, wall.id] });
  choose(game, land.id);
  settle(game);
  assert.equal(onBf(game, land), false);
  assert.equal(onBf(game, wall), false, 'four damage kills the 1/4');
});

test('The Earth Crystal makes green spells cheaper and doubles +1/+1 counters on your creatures', () => {
  const game = newGame('Forest');
  put(game, 0, 'The Earth Crystal');
  const cat = put(game, 0, 'Coeurl');
  const theirs = put(game, 1, 'Coeurl');
  game.putCounters(cat, '+1/+1', 1);
  game.putCounters(theirs, '+1/+1', 1);
  assert.deepEqual([cat.counters['+1/+1'], theirs.counters['+1/+1']], [2, 1]);
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chocobo Kick').id, targets: [cat.id, theirs.id] });
});

test("Vaan's combat trigger happens once per damage step however many thieves connect", () => {
  const game = newGame('Mountain');
  const vaan = put(game, 0, 'Vaan, Street Thief');
  const other = put(game, 0, 'Vaan, Street Thief');
  game.emit('combatDamage', { perm: vaan, player: 1, n: 2 }, vaan);
  game.emit('combatDamage', { perm: other, player: 1, n: 2 }, other);
  assert.equal(game.trigQ.filter((queued: any) => queued.source === vaan.id).length, 1);
});

test('Esper Origins cast from a graveyard comes back as its Saga with a finality counter', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Esper Origins // Summon: Esper Maduin').id });
  settle(game);
  const [card] = game.players[0].graveyard.filter((each: any) => each.name.startsWith('Esper Origins'));
  assert.ok(card, 'cast from hand it goes to the graveyard');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  const [saga] = named(game, 'Summon: Esper Maduin');
  assert.equal(saga.counters.finality, 1);
  assert.equal(game.players[0].life, 24);
});

test('Clash of the Eikons can take a lore counter from one Saga and give one to another', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const first = put(game, 0, 'Summon: Choco/Mog');
  const second = put(game, 0, 'Summon: Choco/Mog');
  first.counters.lore = 2;
  second.counters.lore = 1;
  const card = hand(game, 0, 'Clash of the Eikons');
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === card.id);
  const { mode } = option.modes.find(
    (each: any) => each.targets.length === 2 && /Remove/.test(each.text) && /Put/.test(each.text),
  );
  ok(game, 0, { type: 'cast', card: card.id, mode, targets: [first.id, second.id] });
  settle(game);
  assert.deepEqual([first.counters.lore, second.counters.lore], [1, 2]);
});

test("Galuf's Final Act puts counters equal to the dead creature's power on the creature chosen as it dies", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const doomed = put(game, 0, 'Coeurl');
  const heir = put(game, 0, 'Gaelicat');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Galuf's Final Act").id, targets: [doomed.id] });
  settle(game);
  game.destroy(doomed);
  until(game, x => x.pending?.kind === 'targets', 'the dies trigger to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [heir.id] });
  settle(game);
  assert.equal(heir.counters['+1/+1'], 3, 'the 2/2 had +1/+0');
});

test('Reach the Horizon puts two lands with different names onto the battlefield tapped', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  game.players[0].library.unshift(makeCard(game, 0, 'Plains'), makeCard(game, 0, 'Starting Town'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Reach the Horizon').id });
  until(game, x => x.pending?.kind === 'choose', 'the first search');
  const forest = game.pending.options.find((option: any) => option.label === 'Forest');
  choose(game, forest.id);
  assert.equal(
    game.pending.options.some((option: any) => option.label === 'Forest'),
    false,
    'a second Forest cannot be chosen',
  );
  choose(game, game.pending.options.find((option: any) => option.label === 'Starting Town').id);
  settle(game);
  assert.equal(named(game, 'Forest').length, 5);
  assert.equal(named(game, 'Starting Town')[0].tapped, true);
});

test('Torgal gives the first Human creature spell of the turn a counter for each Dog and Wolf', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Torgal, A Fine Hound');
  game.bump(0, 'cast:Human'); // a kindred Human spell, such as one with changeling, is no creature spell
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Town Greeter').id });
  settle(game);
  const [first] = named(game, 'Town Greeter');
  assert.equal(first.counters['+1/+1'], 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Town Greeter').id });
  settle(game);
  const second = named(game, 'Town Greeter').find((permanent: any) => permanent !== first);
  assert.equal(second.counters['+1/+1'] ?? 0, 0, 'only the first Human creature spell');
});

test("Traveling Chocobo makes a land's entering trigger an ability one more time", () => {
  const game = newGame('Forest');
  const track = put(game, 0, 'Chocobo Racetrack');
  game.enter(makeCard(game, 0, 'Forest'), 0);
  assert.equal(game.trigQ.filter((queued: any) => queued.source === track.id).length, 1);
  game.trigQ.length = 0;
  put(game, 0, 'Traveling Chocobo');
  game.enter(makeCard(game, 0, 'Forest'), 0);
  assert.equal(game.trigQ.filter((queued: any) => queued.source === track.id).length, 2);
});

test('Sidequest: Raise a Chocobo transforms at the first main phase once there are four Birds', () => {
  const game = newGame('Forest');
  const quest = put(game, 0, 'Sidequest: Raise a Chocobo // Black Chocobo');
  for (let i = 0; i < 3; i += 1) {
    put(game, 0, 'Bird 2/2 landfall', { token: true });
  }
  game.emit('main1', { player: 0 });
  assert.equal(game.trigQ.length, 0, 'three Birds are not enough');
  put(game, 0, 'Bird 2/2 landfall', { token: true });
  game.emit('main1', { player: 0 });
  settle(game);
  assert.equal(game.defOf(quest).name, 'Black Chocobo');
});

test('Sazh Katzroy puts a counter on the creature, then doubles its counters', () => {
  const game = newGame('Forest');
  const sazh = put(game, 0, 'Sazh Katzroy');
  const cat = put(game, 0, 'Coeurl');
  game.putCounters(cat, '+1/+1', 2);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [sazh.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  until(game, x => !x.stack.length && !x.trigQ.length, 'the trigger to resolve');
  assert.equal(cat.counters['+1/+1'], 6);
});

test('Ride the Shoopuf becomes a 7/7 Beast creature and stays one', () => {
  const game = newGame('Forest');
  const shoopuf = put(game, 0, 'Ride the Shoopuf');
  lands(game, 0, 'Forest', 7);
  ok(game, 0, { type: 'activate', permanent: shoopuf.id, ability: abilityAt(game, shoopuf, '{5}{G}{G}') });
  settle(game);
  assert.equal(game.isCreature(shoopuf), true);
  assert.deepEqual([game.power(shoopuf), game.toughness(shoopuf)], [7, 7]);
  assert.equal(game.subtypes(shoopuf).includes('Beast'), true);
});

test('Tellah, Great Sage counts the mana spent on a noncreature spell', () => {
  const game = newGame('Island');
  const tellah = put(game, 0, 'Tellah, Great Sage');
  const before = game.players[0].hand.length;
  game.emit('castNoncreature', { player: 0, item: { spent: ['U', 'U', 'C', 'C'] } });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, 'four mana draws two cards');
  assert.equal(named(game, 'Hero').length, 1);
  assert.equal(game.here(tellah), true);
  game.emit('castNoncreature', { player: 0, item: { spent: Array(8).fill('C') } });
  settle(game);
  assert.equal(game.here(tellah), false, 'eight mana sacrifices Tellah');
  assert.equal(game.players[1].life, 12);
});

test('The Emperor of Palamecia grows only from spells with four or more mana spent and transforms at three counters', () => {
  const game = newGame('Island');
  const emperor = put(game, 0, 'The Emperor of Palamecia // The Lord Master of Hell');
  game.emit('castNoncreature', { player: 0, item: { spent: ['U', 'U', 'R'] } });
  assert.equal(game.trigQ.length, 0, 'three mana is not enough');
  for (let i = 0; i < 3; i += 1) {
    game.emit('castNoncreature', { player: 0, item: { spent: ['U', 'U', 'R', 'R'] } });
    settle(game);
  }
  assert.equal(game.defOf(emperor).name, 'The Lord Master of Hell');
});

test('Exdeath counts permanent cards in its graveyard for its power and to transform', () => {
  const game = newGame('Swamp');
  const exdeath = put(game, 0, "Exdeath, Void Warlock // Neo Exdeath, Dimension's End");
  game.players[0].graveyard = ['Forest', 'Forest', 'Coeurl', 'Coeurl', 'Coeurl'].map(name => makeCard(game, 0, name));
  game.emit('endStep', { player: 0 });
  assert.equal(game.trigQ.length, 0, 'five permanent cards are not enough');
  game.players[0].graveyard.push(makeCard(game, 0, 'Forest'));
  game.emit('endStep', { player: 0 });
  settle(game);
  assert.equal(game.defOf(exdeath).name, "Neo Exdeath, Dimension's End");
  assert.equal(game.power(exdeath), 6);
});

test('Kefka, Court Mage draws a card for each card type among the discarded cards', () => {
  const game = newGame('Swamp');
  game.players[0].hand = [makeCard(game, 0, 'Forest')];
  game.players[1].hand = [makeCard(game, 1, 'Coeurl')];
  game.active = 1;
  game.enter(makeCard(game, 0, 'Kefka, Court Mage // Kefka, Ruler of Ruin'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the first discard');
  assert.equal(game.pending.player, 1, 'the active player chooses first');
  settle(game);
  assert.equal(game.players[0].hand.length, 2);
  assert.equal(game.players[1].hand.length, 0);
});

test('Golbez returns a creature card at four artifacts and drains its power at eight', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Golbez, Crystal Collector');
  for (let i = 0; i < 8; i += 1) {
    put(game, 0, 'Treasure', { token: true });
  }
  const cat = makeCard(game, 0, 'Coeurl');
  game.players[0].graveyard = [cat];
  game.emit('endStep', { player: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(cat), true);
  assert.equal(game.players[1].life, 20 - game.defOf({ card: cat }).power);
});

test('Elixir shuffles only the nonland cards back and gains that much life', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const elixir = put(game, 0, 'Elixir');
  game.players[0].graveyard = ['Forest', 'Coeurl', 'Coeurl'].map(name => makeCard(game, 0, name));
  ok(game, 0, { type: 'activate', permanent: elixir.id, ability: abilityAt(game, elixir, 'Shuffle') });
  settle(game);
  assert.equal(game.here(elixir), false);
  assert.equal(game.players[0].exile.length, 1);
  assert.deepEqual(
    game.players[0].graveyard.map((card: any) => card.name),
    ['Forest'],
  );
  assert.equal(game.players[0].life, 22);
});

test('The Regalia puts the first land it reveals onto the battlefield tapped and the rest on the bottom', () => {
  const game = newGame('Plains');
  const regalia = put(game, 0, 'The Regalia');
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Coeurl'), makeCard(game, 0, 'Coeurl'), makeCard(game, 0, 'Forest'));
  const size = library.length;
  game.emit('attacks', { perm: regalia });
  settle(game);
  const forest = named(game, 'Forest')[0];
  assert.equal(forest?.tapped, true);
  assert.equal(library.length, size - 1);
  assert.deepEqual(
    library.slice(-2).map((card: any) => card.name),
    ['Coeurl', 'Coeurl'],
  );
});

test('Judgment Bolt deals 5 to the creature and one damage to its controller for each Equipment you control', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  put(game, 0, "Monk's Fist");
  put(game, 0, 'Buster Sword');
  const cat = put(game, 1, 'Coeurl');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Judgment Bolt').id, targets: [cat.id] });
  settle(game);
  assert.equal(game.here(cat), false);
  assert.equal(game.players[1].life, 18);
});

test('Lasting Fayth makes a Hero with a counter for each land you control, and the Town is played from exile after', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  const town = hand(game, 0, 'Zanarkand, Ancient Metropolis // Lasting Fayth');
  ok(game, 0, { type: 'cast', card: town.id, face: 'Lasting Fayth' });
  settle(game);
  const [hero] = named(game, 'Hero');
  assert.equal(hero.counters['+1/+1'], 6);
  assert.equal(game.players[0].exile.includes(town), true);
  ok(game, 0, { type: 'play_land', card: town.id });
  assert.equal(named(game, 'Zanarkand, Ancient Metropolis // Lasting Fayth').length, 1);
});

test('Yuna returns an Aura onto a creature its controller chooses, with a finality counter', () => {
  const game = newGame('Plains');
  put(game, 0, 'Yuna, Hope of Spira');
  const cat = put(game, 0, 'Coeurl');
  const aura = makeCard(game, 0, 'Feather of Flight');
  game.players[0].graveyard = [aura];
  game.emit('endStep', { player: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: [aura.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of what it enchants');
  choose(game, cat.id);
  settle(game);
  const [feather] = named(game, 'Feather of Flight');
  assert.equal(feather?.attached, cat.id);
  assert.equal(feather.counters.finality, 1);
  assert.equal(game.kws(cat).has('flying'), true);
});

test("Sin copies permanent cards from its controller's graveyard as tapped tokens, again after each land", () => {
  const game = newGame('Island');
  const sin = put(game, 0, "Sin, Spira's Punishment");
  game.players[0].graveyard = [
    makeCard(game, 0, 'Forest'),
    makeCard(game, 0, 'Forest'),
    makeCard(game, 0, 'Syncopate'),
  ];
  game.emit('etb', { perm: sin });
  settle(game);
  const forests = named(game, 'Forest');
  assert.equal(forests.length, 2, 'each land exiled starts the process again');
  assert.equal(
    forests.every((forest: any) => forest.token && forest.tapped),
    true,
  );
  assert.deepEqual(
    game.players[0].graveyard.map((card: any) => card.name),
    ['Syncopate'],
  );
  assert.equal(game.players[0].exile.length, 2);
});

test('Esper Terra copies a Saga, which gets its own lore counter and up to three more, each chapter triggering', () => {
  const game = newGame('Mountain');
  const saga = put(game, 0, 'Those Old Scientists');
  game.trigQ.length = 0;
  game.enter(makeCard(game, 0, 'Terra, Magical Adept // Esper Terra'), 0, { face: 'Esper Terra' });
  until(game, x => x.pending?.kind === 'targets', 'the first chapter');
  ok(game, 0, { type: 'choose_targets', targets: [saga.id] });
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt.startsWith('Put up to three'), 'the lore choice');
  const copy = game.battlefield.find((permanent: any) => permanent.token);
  assert.equal(game.kws(copy).has('haste'), true);
  choose(game, '2');
  assert.equal(copy.counters.lore, 3);
  assert.deepEqual(
    game.trigQ
      .filter((queued: any) => queued.source === copy.id)
      .map((queued: any) => queued.ev.n)
      .sort(),
    [1, 2, 3],
  );
});

test('Ring of the Lucii taps for two colorless mana at once, without using the stack', () => {
  const game = newGame('Plains');
  put(game, 0, 'Ring of the Lucii');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Monk's Fist").id });
  assert.equal(game.stack.length, 1);
  assert.equal(named(game, 'Ring of the Lucii')[0].tapped, true);
});

test('Ultimecia, Omnipotent takes an extra turn when Ultimecia transforms into it', () => {
  const game = newGame('Island');
  const ultimecia = put(game, 0, 'Ultimecia, Time Sorceress // Ultimecia, Omnipotent');
  game.transform(ultimecia);
  settle(game);
  assert.deepEqual(game.extraTurns, [0]);
});

test('Buster Sword offers the other spells again when the one chosen cannot be cast', () => {
  const game = newGame('Island');
  const cat = put(game, 0, 'Coeurl');
  put(game, 0, 'Buster Sword', { attachTo: cat.id });
  game.players[0].hand = [makeCard(game, 0, 'Syncopate'), makeCard(game, 0, 'Elixir')];
  const [syncopate, elixir] = game.players[0].hand;
  game.emit('combatDamage', { perm: cat, player: 1, n: 5 }, cat);
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  choose(game, syncopate.id);
  assert.equal(game.pending?.kind, 'choose', 'Syncopate has no spell to target');
  choose(game, elixir.id);
  assert.equal(game.stack.at(-1)?.card, elixir);
});

test('Shantotto grows by the mana spent on a noncreature spell and draws only at four or more', () => {
  const game = newGame('Island');
  const shantotto = put(game, 0, 'Shantotto, Tactician Magician');
  const before = game.players[0].hand.length;
  game.emit('castNoncreature', { player: 0, item: { spent: ['U', 'R', 'C'] } });
  settle(game);
  assert.equal(game.power(shantotto), 3);
  assert.equal(game.players[0].hand.length, before);
  game.emit('castNoncreature', { player: 1, item: { spent: ['U', 'R', 'C', 'C'] } });
  assert.equal(game.trigQ.length, 0, "an opponent's spell does not count");
  game.emit('castNoncreature', { player: 0, item: { spent: ['U', 'R', 'C', 'C'] } });
  settle(game);
  assert.equal(game.power(shantotto), 7);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('The Wandering Minstrel makes an Elemental only with five Towns and pumps the others by the Towns', () => {
  const game = newGame('Forest');
  const minstrel = put(game, 0, 'The Wandering Minstrel');
  const cat = put(game, 0, 'Coeurl');
  lands(game, 0, 'Ishgard, the Holy See // Faith & Grief', 4);
  game.emit('combat', { player: 0 });
  assert.equal(game.trigQ.length, 0, 'four Towns are not enough');
  put(game, 0, 'Eden, Seat of the Sanctum');
  game.emit('combat', { player: 0 });
  settle(game);
  const [elemental] = named(game, 'Elemental');
  assert.equal(game.colorsOf(elemental).length, 5);
  game.players[0].pool.push(...['W', 'U', 'B', 'R', 'G', 'C', 'C', 'C'].map(color => [color]));
  ok(game, 0, { type: 'activate', permanent: minstrel.id, ability: abilityAt(game, minstrel, '{3}') });
  settle(game);
  assert.equal(game.power(cat), 7);
  assert.equal(game.power(minstrel), 1, 'the Minstrel itself is not pumped');
});

test('Deadly Embrace draws a card for each creature that died this turn, either side', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const mine = put(game, 0, 'Coeurl');
  game.leave(mine, 'graveyard');
  const theirs = put(game, 1, 'Coeurl');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deadly Embrace').id, targets: [theirs.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
});

test('Overture mills half the opponent library, rounded down', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  game.players[1].library.length = 15;
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Jidoor, Aristocratic Capital // Overture').id,
    face: 'Overture',
    targets: ['P1'],
  });
  settle(game);
  assert.equal(game.players[1].library.length, 8);
  assert.equal(game.players[1].graveyard.length, 7);
});

test('Eden mills two, and only if it is sacrificed returns another permanent card chosen then', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const eden = put(game, 0, 'Eden, Seat of the Sanctum');
  const cat = makeCard(game, 0, 'Coeurl');
  game.players[0].graveyard = [cat];
  ok(game, 0, { type: 'activate', permanent: eden.id, ability: abilityAt(game, eden, 'Mill two') });
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice choice');
  assert.equal(game.players[0].graveyard.length, 3);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  const ids = game.pending.data.modes[0].targets[0].candidates;
  assert.equal(ids.includes(eden.card.id), false, 'Eden itself is not another card');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(cat), true);
});

test('Xande, Aettir and Priwen, Excalibur II and PuPu UFO read their numbers as they change', () => {
  const game = newGame('Plains');
  const xande = put(game, 0, 'Xande, Dark Mage');
  game.players[0].graveyard = ['Syncopate', 'Elixir', 'Coeurl', 'Forest'].map(name => makeCard(game, 0, name));
  assert.equal(game.power(xande), 5, 'two noncreature, nonland cards');
  const cat = put(game, 0, 'Coeurl');
  put(game, 0, 'Aettir and Priwen', { attachTo: cat.id });
  game.life(0, -7);
  assert.deepEqual([game.power(cat), game.toughness(cat)], [13, 13]);
  const other = put(game, 0, 'Coeurl');
  put(game, 0, 'Excalibur II', { attachTo: other.id });
  game.life(0, 2);
  game.life(0, 1);
  settle(game);
  assert.equal(game.power(other), 4, 'one charge counter for each life gain');
  const ufo = put(game, 0, 'PuPu UFO');
  lands(game, 0, 'Ishgard, the Holy See // Faith & Grief', 3);
  ok(game, 0, { type: 'activate', permanent: ufo.id, ability: abilityAt(game, ufo, 'base power') });
  settle(game);
  assert.deepEqual([game.power(ufo), game.toughness(ufo)], [3, 4]);
});

test('Ultimecia transforms at the end step only when its controller pays and exiles eight cards', () => {
  const game = newGame('Island');
  const ultimecia = put(game, 0, 'Ultimecia, Time Sorceress // Ultimecia, Omnipotent');
  game.players[0].pool.push(...['U', 'U', 'B', 'B', 'C', 'C', 'C', 'C'].map(color => [color]));
  game.players[0].graveyard = Array.from({ length: 7 }, () => makeCard(game, 0, 'Forest'));
  game.emit('endStep', { player: 0 });
  settle(game);
  assert.equal(
    game.defOf(ultimecia).name,
    'Ultimecia, Time Sorceress // Ultimecia, Omnipotent',
    'seven are not enough',
  );
  game.players[0].graveyard.push(makeCard(game, 0, 'Forest'));
  game.emit('endStep', { player: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'choose', 'the cards to exile');
  choose(game, ...game.players[0].graveyard.map((card: any) => card.id));
  settle(game);
  assert.equal(game.defOf(ultimecia).name, 'Ultimecia, Omnipotent');
  assert.equal(game.players[0].exile.length, 8);
  assert.deepEqual(game.extraTurns, [0]);
});

test('Beatrix attaches any number of Equipment to the creature it targets', () => {
  const game = newGame('Plains');
  put(game, 0, 'Beatrix, Loyal General');
  const cat = put(game, 0, 'Coeurl');
  const sword = put(game, 0, 'Buster Sword');
  const fist = put(game, 0, "Monk's Fist");
  game.emit('combat', { player: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the combat trigger');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  until(game, x => x.pending?.kind === 'choose', 'the Equipment to attach');
  choose(game, sword.id, fist.id);
  settle(game);
  assert.deepEqual([sword.attached, fist.attached], [cat.id, cat.id]);
  assert.equal(game.power(cat), 6);
});

test("a job Equipment's quoted ability is the equipped creature's own and moves with the Equipment", () => {
  const game = newGame('Plains');
  const staff = game.enter(makeCard(game, 0, "White Mage's Staff"), 0);
  settle(game);
  const [hero] = named(game, 'Hero');
  assert.equal(staff.attached, hero.id);
  assert.deepEqual(game.subtypes(hero), ['Hero', 'Cleric']);
  hero.sick = false;
  const cat = put(game, 0, 'Coeurl');
  combat(game, [hero, cat]);
  assert.equal(game.players[0].life, 21, 'only the equipped creature gains life as it attacks');
  assert.equal(game.defOf(cat).triggers.length, 0);
});

test("Ninja's Blades loots on combat damage and the damaged player loses the discarded card's mana value", () => {
  const game = newGame('Swamp');
  const cat = put(game, 0, 'Coeurl');
  put(game, 0, "Ninja's Blades", { attachTo: cat.id });
  game.players[0].hand = [makeCard(game, 0, 'Bartz and Boko')];
  game.players[0].library.unshift(makeCard(game, 0, 'Swamp'));
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [cat.id] });
  until(game, x => x.pending?.kind === 'choose', 'the discard');
  const boko = game.players[0].hand.find((card: any) => card.name === 'Bartz and Boko');
  choose(game, boko.id);
  settle(game);
  const dealt = game.power(cat);
  assert.equal(game.players[1].life, 20 - dealt - 5);
});

test("Astrologian's Planisphere grows on the third card drawn each turn, and Dark Knight's Greatsword equips once a turn for life", () => {
  const game = newGame('Island');
  const cat = put(game, 0, 'Coeurl');
  put(game, 0, "Astrologian's Planisphere", { attachTo: cat.id });
  game.draw(0, 2);
  settle(game);
  assert.equal(cat.counters['+1/+1'] ?? 0, 0);
  game.draw(0, 2);
  settle(game);
  assert.equal(cat.counters['+1/+1'], 1, 'the third card only');
  const sword = put(game, 0, "Dark Knight's Greatsword");
  const index = abilityAt(game, sword, 'Equip');
  ok(game, 0, { type: 'activate', permanent: sword.id, ability: index, targets: [cat.id] });
  settle(game);
  assert.equal(sword.attached, cat.id);
  assert.equal(game.players[0].life, 17);
  rejected(game, 0, { type: 'activate', permanent: sword.id, ability: index, targets: [cat.id] }, 'once_per_turn');
});

test("Louisoix's Sacrifice pays {2} or sacrifices a legendary creature, and counters an ability", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const cloud = put(game, 0, 'Cloud, Midgar Mercenary');
  game.stack.push({
    id: 's900',
    kind: 'ability',
    ctrl: 1,
    name: 'A test ability',
    text: '',
    targets: [],
    mode: { text: '', targets: [], effects: [] },
  });
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Louisoix's Sacrifice").id, targets: ['s900'] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of cost');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  assert.equal(untapped(game, 0), 0, 'the {2} was paid');
  assert.ok(onBf(game, cloud));
  settle(game);
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes('A test ability is countered')),
    true,
  );
});

test('Summon: Alexander prevents damage to its controller’s creatures, and The Water Crystal adds four to an opponent’s mill', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 7);
  const fragments = put(game, 0, 'Crystal Fragments // Summon: Alexander');
  const cat = put(game, 0, 'Coeurl');
  ok(game, 0, { type: 'activate', permanent: fragments.id, ability: abilityAt(game, fragments, 'transformed') });
  settle(game);
  const [alexander] = named(game, 'Summon: Alexander');
  assert.ok(alexander);
  game.damagePerm(cat, 5, new Set(), 1);
  assert.equal(cat.damage ?? 0, 0);
  const crystal = put(game, 0, 'The Water Crystal');
  assert.equal(game.mill(1, 1).length, 5);
  assert.equal(game.mill(0, 1).length, 1);
  assert.ok(crystal);
});

test('The Darkness Crystal exiles dying opposing creatures for 2 life and brings one back with two counters', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const crystal = put(game, 0, 'The Darkness Crystal');
  const foe = put(game, 1, 'Coeurl');
  const friend = put(game, 0, 'Coeurl');
  game.destroy(friend);
  assert.equal(game.players[0].graveyard.length, 1, 'its own creatures die as usual');
  game.destroy(foe);
  assert.equal(game.players[1].exile.length, 1);
  assert.equal(game.players[0].life, 22);
  ok(game, 0, {
    type: 'activate',
    permanent: crystal.id,
    ability: abilityAt(game, crystal, 'Put target'),
    targets: [foe.card.id],
  });
  settle(game);
  const [back] = named(game, 'Coeurl');
  assert.equal(back.ctrl, 0);
  assert.equal(back.tapped, true);
  assert.equal(back.counters['+1/+1'], 2);
});

test('Cecil loses life for the damage it deals and turns into the Redeemed Paladin at half life', () => {
  const game = newGame('Swamp');
  const cecil = put(game, 0, 'Cecil, Dark Knight // Cecil, Redeemed Paladin');
  game.players[0].life = 12;
  combat(game, [cecil]);
  assert.equal(game.players[0].life, 10);
  assert.equal(game.defOf(cecil).name, 'Cecil, Redeemed Paladin');
  assert.equal(cecil.tapped, false);
});

test('Zodiark makes each player sacrifice half their non-God creatures and grows for each one', () => {
  const game = newGame('Swamp');
  const mine = [put(game, 0, 'Coeurl'), put(game, 0, 'Coeurl'), put(game, 0, 'Coeurl')];
  const theirs = [put(game, 1, 'Coeurl'), put(game, 1, 'Coeurl')];
  const zodiark = game.enter(makeCard(game, 0, 'Zodiark, Umbral God'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the first sacrifice');
  choose(game, mine[0].id);
  until(game, x => x.pending?.kind === 'choose', 'the second sacrifice');
  choose(game, theirs[0].id);
  settle(game);
  assert.deepEqual(
    [onBf(game, mine[0]), onBf(game, mine[1]), onBf(game, theirs[0]), onBf(game, theirs[1])],
    [false, true, false, true],
  );
  assert.equal(zodiark.counters['+1/+1'], 2);
});

test("Y'shtola Rhul blinks a creature and adds one more end step, only after the first", () => {
  const game = newGame('Island');
  put(game, 0, "Y'shtola Rhul");
  const cat = put(game, 0, 'Coeurl');
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  let most = 0;
  until(
    game,
    x => {
      most = Math.max(most, x.turnLog.steps.end ?? 0);
      return x.turn > 1;
    },
    'the next turn',
  );
  assert.equal(most, 2, 'two end steps, and the second adds no third');
  assert.ok(game.log.some((entry: any) => entry.text?.includes('Coeurl') && entry.text.includes('exile')));
});

test('Firion copies a nontoken Equipment with cheaper equip and sacrifices the copy at the next upkeep', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Firion, Wild Rose Warrior');
  game.enter(makeCard(game, 0, "Monk's Fist"), 0);
  settle(game);
  const fists = named(game, "Monk's Fist");
  const copy = fists.find((permanent: any) => permanent.token);
  const original = fists.find((permanent: any) => !permanent.token);
  const cost = (permanent: any) =>
    game.abilityCost(0, game.abilities(permanent)[abilityAt(game, permanent, 'Equip')], permanent).generic;
  assert.equal(cost(copy), Math.max(0, cost(original) - 2));
  const [hero] = named(game, 'Hero');
  assert.equal(game.kws(hero).has('haste'), true, 'equipped creatures have haste');
  until(game, x => x.turn === 2 && !['untap', 'upkeep'].includes(x.step), 'the next upkeep');
  settle(game);
  assert.equal(onBf(game, copy), false);
  assert.equal(onBf(game, original), true);
});

test('Haste Magic exiles the top card, which stays playable until the next end step', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const cat = put(game, 0, 'Coeurl');
  const top = makeCard(game, 0, 'Mountain');
  game.players[0].library.unshift(top);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Haste Magic').id, targets: [cat.id] });
  settle(game);
  assert.equal(game.players[0].exile.includes(top), true);
  assert.equal(game.kws(cat).has('haste'), true);
  ok(game, 0, { type: 'play_land', card: top.id });
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === top),
    true,
  );
});

test('Crystallized Serah makes the first legendary creature spell cheaper and pumps legendary creatures', () => {
  const game = newGame('Plains');
  const serah = put(game, 0, 'Crystallized Serah');
  const cid = put(game, 0, 'Cid, Timeless Artificer');
  const cat = put(game, 0, 'Coeurl');
  assert.equal(game.power(cid), game.defOf(cid).power + 2);
  assert.equal(game.power(cat), game.defOf(cat).power);
  assert.ok(serah);
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cid, Timeless Artificer').id });
  assert.equal(untapped(game, 0), 2, 'the first one costs {2} less');
  settle(game);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Cid, Timeless Artificer').id }, 'insufficient_mana');
});

test('Lightning, Army of One doubles damage dealt to the player it hit and their permanents', () => {
  const game = newGame('Mountain');
  const lightning = put(game, 0, 'Lightning, Army of One');
  const foe = put(game, 1, 'Coeurl');
  const mine = put(game, 0, 'Coeurl');
  combat(game, [lightning]);
  settle(game);
  game.damagePerm(foe, 1, new Set(), 0);
  game.damagePerm(mine, 1, new Set(), 1);
  assert.equal(foe.damage, 2, 'their permanent takes double');
  assert.equal(mine.damage, 1, 'my own permanent does not');
});

test('Relentless X-ATM092 returns from the graveyard tapped with a finality counter', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  const card = makeCard(game, 0, 'Relentless X-ATM092');
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0 });
  settle(game);
  const [robot] = named(game, 'Relentless X-ATM092');
  assert.equal(robot.tapped, true);
  assert.equal(robot.counters.finality, 1);
});

test('Zidane steals a creature for the turn and makes a Treasure when it goes back', () => {
  const game = newGame('Mountain');
  const foe = put(game, 1, 'Coeurl');
  game.enter(makeCard(game, 0, 'Zidane, Tantalus Thief'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the enter trigger');
  ok(game, 0, { type: 'choose_targets', targets: [foe.id] });
  settle(game);
  assert.equal(foe.ctrl, 0);
  assert.equal(game.kws(foe).has('lifelink'), true);
  const mine = put(game, 0, 'Coeurl');
  game.gainControl(mine, 1);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1);
});

test('Rydia returns a Saga card whose mana value is X with a finality counter and haste', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const rydia = put(game, 0, 'Rydia, Summoner of Mist');
  rydia.sick = false;
  const saga = makeCard(game, 0, 'Summon: Shiva');
  game.players[0].graveyard.push(saga);
  const idx = abilityAt(game, rydia, 'Summon');
  rejected(game, 0, { type: 'activate', permanent: rydia.id, ability: idx, targets: [saga.id], x: 4 });
  ok(game, 0, { type: 'activate', permanent: rydia.id, ability: idx, targets: [saga.id], x: 5 });
  until(game, x => !x.stack.length, 'the ability to resolve');
  const [shiva] = named(game, 'Summon: Shiva');
  assert.equal(shiva.counters.finality, 1);
  assert.equal(game.kws(shiva).has('haste'), true);
});

test('Phoenix returns creature cards with total mana value 6 or less, then comes back as Joshua', () => {
  const game = newGame('Plains');
  const phoenix = put(game, 0, "Joshua, Phoenix's Dominant // Phoenix, Warden of Fire");
  game.transform(phoenix);
  const small = makeCard(game, 0, 'Coeurl');
  const big = makeCard(game, 0, 'Relentless X-ATM092');
  game.players[0].graveyard.push(small, big);
  phoenix.counters.lore = 2;
  game.putCounters(phoenix, 'lore', 1);
  until(game, x => x.pending?.kind === 'targets', 'the third chapter');
  rejected(game, 0, { type: 'choose_targets', targets: [small.id, big.id] });
  ok(game, 0, { type: 'choose_targets', targets: [small.id, null] });
  settle(game);
  assert.equal(named(game, 'Coeurl').length, 1);
  const [joshua] = named(game, "Joshua, Phoenix's Dominant // Phoenix, Warden of Fire");
  assert.equal(joshua.face, undefined, 'it returns front face up');
});

test("Clive's Hideaway exiles a card face down and plays it free with four legendary creatures", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const hidden = makeCard(game, 0, 'Forest');
  game.players[0].library.unshift(hidden);
  const town = game.enter(makeCard(game, 0, "Clive's Hideaway"), 0) ?? named(game, "Clive's Hideaway")[0];
  until(game, x => x.pending, 'the hideaway choice');
  choose(game, hidden.id);
  settle(game);
  assert.equal(game.players[0].exile.includes(hidden), true);
  town.tapped = false;
  const idx = abilityAt(game, town, 'exiled card');
  ok(game, 0, { type: 'activate', permanent: town.id, ability: idx });
  settle(game);
  assert.equal(untapped(game, 0), 2, 'the ability costs {2}');
  assert.equal(game.players[0].exile.includes(hidden), true, 'too few legendary creatures');
  for (const legend of [
    'Cid, Timeless Artificer',
    'Firion, Wild Rose Warrior',
    "Y'shtola Rhul",
    'Lightning, Army of One',
  ]) {
    put(game, 0, legend);
  }
  town.tapped = false;
  ok(game, 0, { type: 'activate', permanent: town.id, ability: idx });
  until(game, x => x.pending, 'the offer to play it');
  choose(game, 'yes');
  settle(game);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === hidden),
    true,
  );
});

test("Stuck in Summoner's Sanctum taps the enchanted permanent, keeps it tapped and stops its abilities, mana included", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const elves = put(game, 1, 'Llanowar Elves');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Stuck in Summoner's Sanctum").id, targets: [elves.id] });
  settle(game);
  assert.ok(elves.tapped);
  elves.tapped = false;
  for (const land of game.lands(1)) {
    game.leave(land, 'graveyard');
  }
  const spell = hand(game, 1, 'Llanowar Elves');
  assert.equal(game.plan(1, { generic: 0, pips: ['G'] }, 0, [], 'hand spell creature'), null, 'the Elves cannot pay');
  rejected(game, 1, { type: 'cast', card: spell.id });
  elves.tapped = true;
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.ok(elves.tapped, 'it does not untap');
});

test('The Gold Saucer makes a Treasure on a won flip and draws by sacrificing two artifacts, never the Treasure that paid', () => {
  const game = newGame('Island');
  const saucer = put(game, 0, 'The Gold Saucer');
  lands(game, 0, 'Island', 2);
  game.rng = () => 0;
  ok(game, 0, { type: 'activate', permanent: saucer.id, ability: abilityAt(game, saucer, 'Flip') });
  settle(game);
  const [treasure] = named(game, 'Treasure');
  assert.ok(treasure, 'the won flip made a Treasure');
  saucer.tapped = false;
  const ships = [put(game, 0, 'Cargo Ship'), put(game, 0, 'Cargo Ship')];
  for (const land of game.lands(0)) {
    land.tapped = false;
  }
  const draw = abilityAt(game, saucer, 'Draw');
  game.leave(ships[1], 'graveyard');
  rejected(game, 0, { type: 'activate', permanent: saucer.id, ability: draw }, 'cannot_pay');
  ships.push(put(game, 0, 'Cargo Ship'));
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: saucer.id, ability: draw });
  assert.equal(named(game, 'Treasure').length, 0, 'the Treasure paid for the mana');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(named(game, 'Cargo Ship').length, 0);
});

test('Vanille and Fang meld into Ragnarok in the first main phase when their owner pays', () => {
  const game = newGame('Forest', 'Forest');
  const vanille = put(game, 0, "Vanille, Cheerful l'Cie");
  put(game, 0, "Fang, Fearless l'Cie");
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Forest', 3);
  until(
    game,
    x => x.turn > 1 && x.active === 0 && x.step === 'main1' && !x.stack.length && !x.trigQ.length && !x.pending,
    'the next first main phase',
  );
  const [ragnarok] = game.battlefield.filter(
    (permanent: any) => game.defOf(permanent).name === 'Ragnarok, Divine Deliverance',
  );
  assert.ok(ragnarok, 'they melded');
  assert.equal(ragnarok.card, vanille.card);
  assert.equal(ragnarok.melded.length, 1);
});

test('Quistis Trepe casts a tiered spell from a graveyard with any mana, paying for the tier, then exiles it', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const bear = put(game, 1, 'Bear Cub');
  const thunder = makeCard(game, 1, 'Thunder Magic');
  game.players[1].graveyard.push(thunder);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Quistis Trepe').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [thunder.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  choose(game, 'yes');
  // Thundara: {R} and {3} more, paid with Islands.
  ok(game, 0, { type: 'choose_targets', mode: 1, targets: [bear.id] });
  settle(game);
  assert.equal(onBf(game, bear), false);
  assert.equal(game.players[1].exile.includes(thunder), true);
  assert.equal(untapped(game, 0), 0);
});

test("Tifa's Limit Break doubles a creature's power and toughness for its second tier", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const bear = put(game, 0, 'Bear Cub');
  const tifa = hand(game, 0, "Tifa's Limit Break");
  rejected(game, 0, { type: 'cast', card: tifa.id, mode: 2, targets: [bear.id] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: tifa.id, mode: 1, targets: [bear.id] });
  settle(game);
  assert.deepEqual([game.power(bear), game.toughness(bear)], [4, 4]);
});

test('Gogo copies an ability it targets X times, with X above 0, and its own ability is not copiable', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const gogo = put(game, 0, 'Gogo, Master of Mimicry');
  const duo = put(game, 0, 'Kindlespark Duo');
  ok(game, 0, { type: 'activate', permanent: duo.id, ability: 0, targets: ['P1'] });
  const ping = game.stack.at(-1);
  rejected(game, 0, { type: 'activate', permanent: gogo.id, ability: 0, x: 0, targets: [ping.id] });
  ok(game, 0, { type: 'activate', permanent: gogo.id, ability: 0, x: 2, targets: [ping.id] });
  assert.equal(game.stack.at(-1).uncopiable, true);
  for (let i = 0; i < 2; i += 1) {
    until(game, x => x.pending?.kind === 'targets', 'targets for a copy');
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  }
  resolveAll(game);
  assert.equal(game.players[1].life, 17);
});

test('Quina, Qu Gourmet adds one Frog to each token event of its controller', () => {
  const game = newGame();
  put(game, 0, 'Quina, Qu Gourmet');
  const frogs = () => game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Frog'));
  game.createTokens(0, [{ name: 'Treasure', n: 2 }]);
  assert.equal(named(game, 'Treasure').length, 2);
  assert.equal(frogs().length, 1, 'one Frog for the event, however many tokens it makes');
  game.createTokens(1, [{ name: 'Treasure', n: 1 }]);
  assert.equal(frogs().length, 1);
});

test('Ultima blights a land so it taps only for {C} while the counter stays, and adds {C} to its controller’s {C}', () => {
  const game = newGame('Forest', 'Forest');
  const ultima = put(game, 0, 'Ultima, Origin of Oblivion');
  lands(game, 1, 'Forest', 1);
  lands(game, 0, 'Forest', 1);
  until(game, x => x.step === 'main1' && x.active === 0, 'my main phase');
  combat(game, [ultima]);
  const forest = game.battlefield.find((x: any) => x.counters.blight);
  assert.ok(forest, 'the attack trigger put a blight counter on a land');
  assert.deepEqual(game.subtypes(forest), []);
  assert.deepEqual(
    game
      .sources(forest.ctrl, [])
      .filter((unit: any) => unit.perm === forest)
      .map((unit: any) => unit.colors),
    [['C']],
  );
  // Ultima's controller gets one more {C} for each tap for {C}.
  const mine = game.battlefield.find((x: any) => x.ctrl === 0 && game.hasType(x, 'land'));
  const before = game.players[0].pool.length;
  game.manaMade(0, mine, [['C']]);
  assert.deepEqual(game.players[0].pool.slice(before), [['C']]);
  game.manaMade(0, mine, [['G']]);
  assert.equal(game.players[0].pool.length, before + 1, 'not for other mana');
  delete forest.counters.blight;
  assert.deepEqual(game.subtypes(forest), ['Forest']);
});

test('Ancient Adamantoise takes the damage meant for its controller and their other permanents, keeps it, and leaves ten Treasures', () => {
  const game = newGame();
  const turtle = put(game, 0, 'Ancient Adamantoise');
  const lions = put(game, 0, 'Savannah Lions');
  game.damagePlayer(0, 3, new Set(), 1, undefined);
  game.damagePerm(lions, 2, new Set(), 1, undefined);
  assert.equal(game.players[0].life, 20);
  assert.equal(lions.damage, 0);
  assert.equal(turtle.damage, 5);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(turtle.damage, 5, 'its damage stays through cleanup');
  game.destroy(turtle);
  settle(game);
  assert.equal(
    game.players[0].exile.some((card: any) => card.name === 'Ancient Adamantoise'),
    true,
  );
  const treasures = game.battlefield.filter((each: any) => each.ctrl === 0 && game.nameOf(each) === 'Treasure');
  assert.equal(treasures.length, 10);
  assert.ok(treasures.every((each: any) => each.tapped));
});

test('The Masamune makes death triggers of Sephiroth and its emblem trigger twice, so Sephiroth turns on the second death', () => {
  const game = newGame('Swamp');
  const sephiroth = put(game, 0, 'Sephiroth, Fabled SOLDIER // Sephiroth, One-Winged Angel');
  const masamune = put(game, 0, 'The Masamune');
  game.attach(masamune, sephiroth, true);
  const bears = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const { life } = game.players[1];
  game.destroy(bears[0]);
  settle(game);
  assert.equal(game.players[1].life, life - 2, 'two triggers for one death');
  assert.notEqual(game.defOf(sephiroth).name, 'Sephiroth, One-Winged Angel');
  game.destroy(bears[1]);
  settle(game);
  assert.equal(game.defOf(sephiroth).name, 'Sephiroth, One-Winged Angel', 'the fourth resolution transforms it');
  assert.equal(named(game, 'Sephiroth, One-Winged Angel emblem').length, 1);
  game.destroy(bears[2]);
  settle(game);
  assert.equal(game.players[1].life, life - 6, 'the emblem triggers twice as well');
});

test("Vanille's meld trigger does nothing once Vanille has left, and asks for no payment", () => {
  const game = newGame('Forest');
  const vanille = put(game, 0, "Vanille, Cheerful l'Cie");
  put(game, 0, "Fang, Fearless l'Cie");
  lands(game, 0, 'Swamp', 3);
  lands(game, 0, 'Forest', 3);
  until(game, x => x.turn === 3 && x.trigQ.length + x.stack.length > 0, 'the meld trigger');
  game.leave(vanille, 'hand');
  let asked = false;
  until(game, x => {
    if (x.pending?.kind === 'choose') {
      asked = true;
    }
    return !x.stack.length && !x.trigQ.length && !x.pending;
  });
  assert.equal(asked, false, 'no payment is offered');
});

test('Coeurl pays {1}{W} and taps itself to tap a nonenchantment creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const cat = put(game, 0, 'Coeurl');
  const target = put(game, 1, 'Gaelicat');
  ok(game, 0, { type: 'activate', permanent: cat.id, ability: 0, targets: [target.id] });
  assert.equal(game.stack[0].text, 'Tap target nonenchantment creature.');
  settle(game);
  assert.equal(cat.tapped, true);
  assert.equal(target.tapped, true);
  assert.equal(untapped(game, 0), 0);
});

test('Stiltzkin, Venat and Summon: Knights of Round show the words of their own lines', () => {
  const game = newGame('Plains');
  const stiltzkin = game.defOf(put(game, 0, 'Stiltzkin, Moogle Merchant')).activated[0].modes[0].text;
  assert.equal(stiltzkin.startsWith('Target opponent gains control'), true, stiltzkin);
  const venat = game.defOf(put(game, 0, 'Venat, Heart of Hydaelyn // Hydaelyn, the Mothercrystal')).activated[0];
  assert.equal(venat.modes[0].text, 'Exile target nonland permanent. Transform ~.');
  const knights = game.defOf(put(game, 0, 'Summon: Knights of Round')).triggers;
  assert.equal(
    knights.find((trig: any) => trig.chapters.includes(5)).modes[0].text.startsWith('V — Ultimate End'),
    true,
  );
});

test('Sidequest: Catch a Fish does not transform back when it has transformed since its trigger', () => {
  const game = newGame('Plains');
  const quest = put(game, 0, 'Sidequest: Catch a Fish // Cooking Campsite');
  game.players[0].library.unshift(makeCard(game, 0, 'Magitek Armor'));
  game.emit('upkeep', { player: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  game.transform(quest);
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(quest).name, 'Cooking Campsite');
  assert.equal(named(game, 'Food').length, 1);
});

test('Zack Fair and Gogo show the words of their abilities after the cost', () => {
  const game = newGame('Plains');
  const zack = game.defOf(put(game, 0, 'Zack Fair')).activated[0].modes[0].text;
  assert.equal(zack.startsWith('Target creature you control gains indestructible'), true, zack);
  const gogo = game.defOf(put(game, 0, 'Gogo, Master of Mimicry')).activated[0].modes[0].text;
  assert.equal(gogo.startsWith('Copy target activated'), true, gogo);
});

test('Qiqirn Merchant can pay {7}, tap and sacrifice itself to draw three cards', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const merchant = put(game, 0, 'Qiqirn Merchant');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: merchant.id, ability: abilityAt(game, merchant, 'Draw three') });
  settle(game);
  assert.equal(onBf(game, merchant), false);
  assert.equal(game.players[0].hand.length, before + 3);
});

test('Sidequest: Card Collection does not transform back when it has transformed since its trigger', () => {
  const game = newGame('Island');
  const quest = put(game, 0, 'Sidequest: Card Collection // Magicked Card');
  game.players[0].graveyard.push(...Array.from({ length: 8 }, () => makeCard(game, 0, 'Island')));
  game.emit('endStep', { player: 0 });
  until(game, x => x.stack.length > 0, 'the trigger on the stack');
  game.transform(quest);
  settle(game);
  assert.equal(game.defOf(quest).name, 'Magicked Card');
});

test('Stolen Uniform unattaches the Equipment when a control effect with a duration hands it back', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 1);
  const mine = put(game, 0, 'Coeurl');
  const theirs = put(game, 1, 'Coeurl');
  const knife = put(game, 1, "Thief's Knife", { attachTo: theirs.id });
  game.controlFor(knife, 1, () => false);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stolen Uniform').id, mode: 0, targets: [mine.id, knife.id] });
  settle(game);
  assert.deepEqual([knife.ctrl, knife.attached], [0, mine.id]);
  until(game, x => x.active === 1, 'the next turn');
  assert.deepEqual([knife.ctrl, knife.attached], [1, undefined]);
});

test('Summon: Leviathan returns the creatures to their owners’ hands at the same time', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 6);
  put(game, 0, 'Coeurl');
  put(game, 1, 'Coeurl');
  const batches: number[] = [];
  const leaveAll = game.leaveAll.bind(game);
  game.leaveAll = (moves: any[]) => {
    if (moves.some(move => move.to === 'hand')) {
      batches.push(moves.length);
    }
    leaveAll(moves);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Summon: Leviathan').id });
  settle(game);
  assert.deepEqual(batches, [2]);
  assert.equal(named(game, 'Coeurl').length, 0);
});

test('Syncopate cannot counter a spell that a permanent says cannot be countered', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  put(game, 0, 'Chimil, the Inner Sun');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Scorpion Sentinel').id });
  const spell = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Syncopate').id, x: 1, targets: [spell.id] });
  settle(game);
  assert.equal(named(game, 'Scorpion Sentinel').length, 1);
});

test('Retrieve the Esper and Circle of Power reach their tokens after a question about the token replacements', () => {
  const game = newGame('Swamp', 'Island');
  lands(game, 0, 'Island', 6);
  lands(game, 0, 'Swamp', 4);
  put(game, 0, 'Quina, Qu Gourmet');
  put(game, 0, 'Doubling Season');
  const esper = makeCard(game, 0, 'Retrieve the Esper');
  game.players[0].graveyard.push(esper);
  ok(game, 0, { type: 'cast', card: esper.id });
  settle(game);
  const robots = game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Robot'));
  assert.equal(robots.length, 2);
  for (const robot of robots) {
    assert.ok(robot.counters['+1/+1'] > 0, 'flashback put counters on each Robot');
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Circle of Power').id });
  settle(game);
  const wizards = game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Wizard'));
  assert.equal(wizards.length, 2);
  for (const wizard of wizards) {
    assert.equal(game.power(wizard), 1);
  }
});

test('Cornered by Black Mages has the opponent sacrifice the creature', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  put(game, 1, 'Coeurl');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cornered by Black Mages').id, targets: ['P1'] });
  settle(game);
  assert.equal(named(game, 'Coeurl').length, 0);
  assert.equal(game.players[1].stats.sacrificed, 1);
});

test('The Final Days and Kain each create all their tokens in one event', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Final Days').id });
  settle(game);
  assert.equal(named(game, 'Horror').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  const kain = put(game, 0, 'Kain, Traitorous Dragoon');
  game.emit('combatDamage', { perm: kain, player: 1, n: 3 }, kain);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 3);
  assert.equal(game.players[0].stats.tokenEvents, 2);
});

test("Braska's Final Aeon has the opponent sacrifice two creatures together", () => {
  const game = newGame('Swamp');
  const jecht = put(game, 0, "Jecht, Reluctant Guardian // Braska's Final Aeon");
  game.transform(jecht);
  put(game, 1, 'Coeurl');
  put(game, 1, 'Coeurl');
  const batches: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra?: any) => {
    if (on === 'creaturesDied') {
      batches.push(event.perms.length);
    }
    return emit(on, event, extra);
  };
  jecht.counters.lore = 2;
  game.putCounters(jecht, 'lore', 1);
  settle(game);
  assert.equal(named(game, 'Coeurl').length, 0);
  assert.equal(game.players[1].stats.sacrificed, 2);
  assert.equal(batches[0], 2, 'both die in one event');
});

test('Summon: Anima, Reno and Rude and The Fire Crystal sacrifice what they get rid of', () => {
  const game = newGame('Mountain');
  const anima = put(game, 0, 'Summon: Anima');
  put(game, 1, 'Coeurl');
  anima.counters.lore = 3;
  game.putCounters(anima, 'lore', 1);
  settle(game);
  assert.equal(game.players[1].stats.sacrificed, 1);
  assert.equal(game.players[1].life, 17);

  const reno = put(game, 0, 'Reno and Rude');
  const fodder = put(game, 0, 'Coeurl');
  const card = makeCard(game, 1, 'Coeurl');
  game.players[1].library.unshift(card);
  game.emit('combatDamage', { perm: reno, player: 1, n: 2 }, reno);
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice question');
  choose(game, fodder.id);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 2, 'the Saga itself at its last chapter, and then the fodder');
  assert.equal(game.grants.get(card.id)?.any, true);

  lands(game, 0, 'Mountain', 6);
  const crystal = put(game, 0, 'The Fire Crystal');
  const cat = put(game, 0, 'Coeurl');
  ok(game, 0, {
    type: 'activate',
    permanent: crystal.id,
    ability: abilityAt(game, crystal, 'Create'),
    targets: [cat.id],
  });
  settle(game);
  assert.equal(named(game, 'Coeurl').length, 2);
  for (const delayed of game.delayed) {
    delayed.fn();
  }
  assert.equal(named(game, 'Coeurl').length, 1);
  assert.equal(game.players[0].stats.sacrificed, 3);
});

test('Qutrub Forayer cannot exile the same graveyard card with both of its targets', () => {
  const game = newGame('Swamp');
  const card = makeCard(game, 1, 'Coeurl');
  game.players[1].graveyard.push(card, makeCard(game, 1, 'Coeurl'));
  game.enter(makeCard(game, 0, 'Qutrub Forayer'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  const mode = game.pending.data.modes.findIndex((each: any) => each.text.includes("an opponent's graveyard"));
  rejected(game, 0, { type: 'choose_targets', mode, targets: [card.id, card.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode, targets: [card.id, null] });
  settle(game);
  assert.equal(game.players[1].exile.includes(card), true);
});

test("Shambling Cie'th returns only the card that was in the graveyard when it triggered", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const asked = (x: any) => !!x.pending?.prompt?.includes('Pay {B}');
  const cieth = makeCard(game, 0, "Shambling Cie'th");
  game.players[0].graveyard.push(cieth);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Poison the Waters').id, mode: 0 });
  until(game, x => asked(x), 'the offer to pay {B}');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.players[0].hand.includes(cieth), true);
  game.move(cieth, 'graveyard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Poison the Waters').id, mode: 0 });
  game.move(cieth, 'exile');
  game.move(cieth, 'graveyard');
  until(game, x => asked(x) || (!x.stack.length && !x.trigQ.length && !x.pending), 'the trigger to resolve');
  assert.equal(asked(game), false, 'a card that left the graveyard and came back is a new object');
  assert.equal(game.players[0].graveyard.includes(cieth), true);
});

test('Vincent Valentine counts power as it last was, and transforms once for two attack triggers', () => {
  const game = newGame('Swamp');
  const vincent = put(game, 0, 'Vincent Valentine // Galian Beast');
  const lord = put(game, 1, 'Captain Jean-Luc Picard');
  const cat = put(game, 1, 'Coeurl');
  const total = game.power(lord) + game.power(cat);
  game.destroyAll([lord, cat]);
  settle(game);
  assert.equal(vincent.counters['+1/+1'], total, "the Coeurl had the Captain's +1/+1 as it died");
  game.emit('attacks', { perm: vincent }, vincent);
  game.emit('attacks', { perm: vincent }, vincent);
  for (let i = 0; i < 2; i += 1) {
    until(game, x => x.pending?.prompt?.startsWith('Transform') || (!x.stack.length && !x.trigQ.length), 'a trigger');
    if (game.pending) {
      choose(game, 'yes');
    }
  }
  settle(game);
  assert.equal(game.defOf(vincent).name, 'Galian Beast');
});

test('Galian Beast does not return a card that left the graveyard and came back', () => {
  const game = newGame('Swamp');
  const vincent = put(game, 0, 'Vincent Valentine // Galian Beast');
  game.transform(vincent);
  game.destroy(vincent);
  game.move(vincent.card, 'exile');
  game.move(vincent.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Vincent Valentine // Galian Beast').length, 0);
  assert.equal(game.players[0].graveyard.includes(vincent.card), true);
});

test('Coral Sword attaches through the engine, so "becomes attached" abilities hear it', () => {
  const game = newGame('Mountain');
  const cat = put(game, 0, 'Coeurl');
  const heard: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra?: any) => {
    if (on === 'attached') {
      heard.push(event.to);
    }
    return emit(on, event, extra);
  };
  game.enter(makeCard(game, 0, 'Coral Sword'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: [cat.id] });
  settle(game);
  assert.deepEqual(heard, [cat]);
  assert.equal(game.kws(cat).has('first strike'), true);
});

test('Random Encounter mills through the mill replacements and puts onto the battlefield only creatures milled into the graveyard', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  put(game, 1, 'Rest in Peace');
  game.players[0].library = Array.from({ length: 4 }, () => makeCard(game, 0, 'Coeurl'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Random Encounter').id });
  settle(game);
  assert.equal(
    named(game, 'Coeurl').length,
    0,
    'the creature cards were exiled instead, so none of them was milled this way',
  );
  assert.equal(game.players[0].exile.filter((card: any) => card.name === 'Coeurl').length, 4);
});

test('Ancient Adamantoise makes its ten Treasures in one token event', () => {
  const game = newGame();
  const turtle = put(game, 0, 'Ancient Adamantoise');
  put(game, 0, 'Quina, Qu Gourmet');
  game.destroy(turtle);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 10);
  assert.equal(
    game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Frog')).length,
    1,
    'Quina adds one Frog to the one event',
  );
});

test('Sidequest: Raise a Chocobo does not transform back if it transformed while its trigger waited', () => {
  const game = newGame('Forest');
  const quest = put(game, 0, 'Sidequest: Raise a Chocobo // Black Chocobo');
  for (let i = 0; i < 4; i += 1) {
    put(game, 0, 'Bird 2/2 landfall', { token: true });
  }
  game.emit('main1', { player: 0 });
  until(game, x => x.stack.length > 0, 'the trigger on the stack');
  game.transform(quest);
  settle(game);
  assert.equal(game.defOf(quest).name, 'Black Chocobo');
});

test('Airship Crash asks flying only of a creature', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const pandora = put(game, 1, 'Lunatic Pandora');
  const giant = put(game, 1, 'Hill Gigas');
  const pixie = put(game, 1, 'Il Mheg Pixie');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Airship Crash').id, targets: [giant.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Airship Crash').id, targets: [pandora.id] });
  settle(game);
  assert.equal(onBf(game, pandora), false);
  assert.equal(onBf(game, pixie), true);
});

test("Capital City's filter ability is a mana ability", () => {
  const game = newGame('Plains');
  const city = put(game, 0, 'Capital City');
  put(game, 0, 'Plains');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(city.tapped, true);
});
