import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chooseIds,
  chooseTargets,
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

// Checks for the hand-written Foundations cards whose logic branches or counts something, each driven through
// the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string, n: number) => {
  for (let i = 0; i < n; i += 1) {
    game.players[playerIndex].graveyard.push(makeCard(game, playerIndex, name));
  }
};
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const size = (game: any, permanent: any) => [game.power(permanent), game.toughness(permanent)];

test('Hare Apparent makes a Rabbit for each other Hare Apparent you control', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  put(game, 0, 'Hare Apparent');
  put(game, 0, 'Hare Apparent');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hare Apparent').id });
  settle(game);
  assert.equal(named(game, 'Rabbit').length, 2);
});

test('creatures that count something follow the count', () => {
  const game = newGame('Island');
  const drake = put(game, 0, 'Enigma Drake');
  const runner = put(game, 0, 'Ghitu Lavarunner');
  assert.deepEqual(size(game, drake), [0, 4]);
  assert.equal(game.kws(runner).has('haste'), false);
  bury(game, 0, 'Burst Lightning', 2);
  bury(game, 0, 'Hare Apparent', 1);
  assert.deepEqual(size(game, drake), [2, 4]);
  assert.deepEqual(size(game, runner), [2, 2]);
  assert.equal(game.kws(runner).has('haste'), true);
  const crusader = put(game, 0, 'Crusader of Odric');
  assert.deepEqual(size(game, crusader), [3, 3]);
  const djinn = put(game, 0, 'Tempest Djinn');
  lands(game, 0, 'Island', 3);
  put(game, 0, 'Temple of Deceit');
  assert.deepEqual(size(game, djinn), [3, 4]);
});

test('Twinblade Paladin has double strike only at 25 or more life', () => {
  const game = newGame('Plains');
  const paladin = put(game, 0, 'Twinblade Paladin');
  assert.equal(game.kws(paladin).has('double strike'), false);
  game.players[0].life = 25;
  assert.equal(game.kws(paladin).has('double strike'), true);
});

test('Death Baron helps Skeletons and other Zombies, and not itself', () => {
  const game = newGame('Swamp');
  const baron = put(game, 0, 'Death Baron');
  const other = put(game, 0, 'Death Baron');
  const hare = put(game, 0, 'Hare Apparent');
  put(game, 0, 'Blanchwood Armor', { attachTo: hare.id });
  lands(game, 0, 'Forest', 2);
  assert.deepEqual(size(game, baron), [3, 3], 'one other Baron counts it as another Zombie');
  assert.equal(game.kws(other).has('deathtouch'), true);
  assert.deepEqual(size(game, hare), [4, 4], 'the Armor counts two Forests and the Baron ignores a Rabbit');
});

test('Burst Lightning deals four damage only when it was kicked', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P1'], kicked: true });
  settle(game);
  assert.equal(game.players[1].life, 14);
});

test('Tolarian Terror and Sanguine Indulgence cost less when their conditions hold', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const terror = hand(game, 0, 'Tolarian Terror');
  rejected(game, 0, { type: 'cast', card: terror.id });
  bury(game, 0, 'Burst Lightning', 6);
  ok(game, 0, { type: 'cast', card: terror.id });
  settle(game);
  assert.equal(named(game, 'Tolarian Terror').length, 1);

  const second = newGame('Swamp');
  lands(second, 0, 'Swamp', 1);
  const indulgence = hand(second, 0, 'Sanguine Indulgence');
  rejected(second, 0, { type: 'cast', card: indulgence.id, targets: [null, null] });
  second.life(0, 3);
  ok(second, 0, { type: 'cast', card: indulgence.id, targets: [null, null] });
});

test('Krenko makes a Goblin for each Goblin you control', () => {
  const game = newGame('Mountain');
  const krenko = put(game, 0, 'Krenko, Mob Boss');
  put(game, 0, 'Volley Veteran');
  ok(game, 0, { type: 'activate', permanent: krenko.id, ability: abilityAt(game, krenko, '{T}') });
  settle(game);
  assert.equal(named(game, 'Goblin').length, 2);
});

test('Exsanguinate drains X', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Exsanguinate').id, x: 3 });
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [23, 17]);
});

test('Cemetery Recruitment draws a card only for a Zombie', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  bury(game, 0, 'Death Baron', 1);
  bury(game, 0, 'Hare Apparent', 1);
  const [baron, hare] = game.players[0].graveyard;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cemetery Recruitment').id, targets: [hare.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, 8, 'seven cards and the returned creature');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cemetery Recruitment').id, targets: [baron.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, 10, 'the returned Zombie and a drawn card');
});

test('Mild-Mannered Librarian transforms once and never again', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 8);
  const librarian = put(game, 0, 'Mild-Mannered Librarian');
  const before = size(game, librarian);
  ok(game, 0, { type: 'activate', permanent: librarian.id, ability: 0 });
  settle(game);
  assert.deepEqual(size(game, librarian), [before[0] + 2, before[1] + 2]);
  assert.equal(game.subtypes(librarian).includes('Werewolf'), true);
  rejected(game, 0, { type: 'activate', permanent: librarian.id, ability: 0 });
});

test('Scavenging Ooze grows and gains life only for a creature card', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const ooze = put(game, 0, 'Scavenging Ooze');
  bury(game, 1, 'Burst Lightning', 1);
  bury(game, 1, 'Hare Apparent', 1);
  const [bolt, hare] = game.players[1].graveyard;
  ok(game, 0, { type: 'activate', permanent: ooze.id, ability: 0, targets: [bolt.id] });
  settle(game);
  assert.deepEqual([ooze.counters['+1/+1'] ?? 0, game.players[0].life], [0, 20]);
  ok(game, 0, { type: 'activate', permanent: ooze.id, ability: 0, targets: [hare.id] });
  settle(game);
  assert.deepEqual([ooze.counters['+1/+1'], game.players[0].life], [1, 21]);
  assert.equal(game.players[1].graveyard.length, 0);
});

test('Gnarlid Colony enters with counters only when kicked', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gnarlid Colony').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gnarlid Colony').id, kicked: true });
  settle(game);
  assert.deepEqual(
    named(game, 'Gnarlid Colony')
      .map((colony: any) => colony.counters['+1/+1'] ?? 0)
      .sort(),
    [0, 2],
  );
});

test('Garna pings the opponent when a creature that was not attacking dies', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Garna, Bloodfist of Keld');
  game.destroy(put(game, 0, 'Hare Apparent'));
  settle(game);
  assert.equal(game.players[1].life, 19);
});

test('Mazemind Tome is exiled for four life at four page counters', () => {
  const game = newGame('Island');
  const tome = put(game, 0, 'Mazemind Tome');
  game.putCounters(tome, 'page', 3);
  settle(game);
  assert.equal(game.battlefield.includes(tome), true);
  ok(game, 0, { type: 'activate', permanent: tome.id, ability: 0 });
  settle(game);
  assert.equal(game.battlefield.includes(tome), false);
  assert.equal(game.players[0].life, 24);
});

test('Prime Speaker Zegana takes the greatest power and draws that many plus one', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Forest', 3);
  put(game, 0, 'Volley Veteran');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Prime Speaker Zegana').id });
  settle(game);
  const [zegana] = named(game, 'Prime Speaker Zegana');
  assert.equal(zegana.counters['+1/+1'], 4);
  assert.equal(game.players[0].hand.length, 7 + 5);
});

test("Heroes' Bane doubles its counters", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 9);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Heroes' Bane").id });
  settle(game);
  const [bane] = named(game, "Heroes' Bane");
  assert.equal(bane.counters['+1/+1'], 4);
  ok(game, 0, { type: 'activate', permanent: bane.id, ability: 0 });
  settle(game);
  assert.equal(bane.counters['+1/+1'], 8);
});

test("Hidetsugu's Second Rite needs the player to be at exactly ten life", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 8);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Hidetsugu's Second Rite").id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 20);
  game.players[1].life = 10;
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Hidetsugu's Second Rite").id, targets: ['P1'] });
  until(game, x => x.winner !== null || (!x.stack.length && !x.pending), 'the spell to resolve');
  assert.equal(game.players[1].life, 0);
});

test('Exemplar of Light draws only once a turn for its counters', () => {
  const game = newGame('Plains');
  put(game, 0, 'Exemplar of Light');
  game.life(0, 1);
  settle(game);
  game.life(0, 1);
  settle(game);
  assert.equal(named(game, 'Exemplar of Light')[0].counters['+1/+1'], 2);
  assert.equal(game.players[0].hand.length, 8);
});

test('Cryptic Caves draws only with five lands, and Crawling Barrens can wake up', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const barrens = put(game, 0, 'Crawling Barrens');
  ok(game, 0, { type: 'activate', permanent: barrens.id, ability: abilityAt(game, barrens, '{4}') });
  until(game, x => !!x.pending || !x.stack.length, 'the ability to resolve');
  assert.equal(barrens.counters['+1/+1'], 2);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(game.isCreature(barrens), true);
  assert.deepEqual(size(game, barrens), [2, 2]);
  assert.equal(game.hasType(barrens, 'land'), true);

  const second = newGame('Forest');
  lands(second, 0, 'Forest', 3);
  const caves = put(second, 0, 'Cryptic Caves');
  rejected(second, 0, { type: 'activate', permanent: caves.id, ability: abilityAt(second, caves, 'Sacrifice') });
  lands(second, 0, 'Forest', 1);
  ok(second, 0, { type: 'activate', permanent: caves.id, ability: abilityAt(second, caves, 'Sacrifice') });
  settle(second);
  assert.equal(second.players[0].hand.length, 8);
});

test('Chart a Course makes you discard when you have not attacked', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chart a Course').id });
  settle(game);
  assert.equal(game.players[0].hand.length, 8, 'seven cards, two drawn and one discarded');
});

test('Squad Rallier reads the power a card defines for itself, even in the library', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const rallier = put(game, 0, 'Squad Rallier');
  bury(game, 0, 'Burst Lightning', 3);
  const drake = makeCard(game, 0, 'Enigma Drake');
  const hare = makeCard(game, 0, 'Hare Apparent');
  game.players[0].library.unshift(drake, hare);
  const before = game.players[0].library.length;
  ok(game, 0, { type: 'activate', permanent: rallier.id, ability: 0 });
  until(game, x => !!x.pending, 'the choice of a card');
  const offered = JSON.stringify(game.pending);
  assert.equal(offered.includes(hare.id), true);
  assert.equal(offered.includes(drake.id), false, 'the Drake has power 3 with three spells in the graveyard');
  ok(game, 0, { type: 'choose', ids: [hare.id] });
  assert.equal(game.players[0].hand.includes(hare), true);
  assert.equal(game.players[0].library.length, before - 1, 'the other three went to the bottom');
});

test('Fiery Annihilation exiles only an Equipment that is on the creature it targets', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const victim = put(game, 1, 'Hare Apparent');
  const other = put(game, 1, 'Hare Apparent');
  const armor = put(game, 1, 'Celestial Armor', { attachTo: other.id });
  const first = hand(game, 0, 'Fiery Annihilation');
  rejected(game, 0, { type: 'cast', card: first.id, targets: [victim.id, armor.id] });
  ok(game, 0, { type: 'cast', card: first.id, targets: [other.id, armor.id] });
  settle(game);
  assert.equal(game.battlefield.includes(armor), false);
  assert.equal(game.players[1].exile.includes(armor.card), true);
  assert.equal(game.players[1].exile.includes(other.card), true, 'it would have died, so it is exiled');
  assert.equal(game.battlefield.includes(victim), true);
});

test('Uncharted Voyage surveils after the creature has been put on its library', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const hare = put(game, 0, 'Hare Apparent');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Uncharted Voyage').id, targets: [hare.id] });
  until(game, x => !!x.pending, 'the choice of top or bottom');
  ok(game, 0, { type: 'choose', ids: ['top'] });
  until(game, x => !!x.pending, 'the surveil');
  assert.equal(game.players[0].library[0], hare.card);
  assert.equal(JSON.stringify(game.pending).includes('Hare Apparent'), true);
});

test('Crystal Barricade prevents noncombat damage to your other creatures and gives you hexproof', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Crystal Barricade');
  const hare = put(game, 0, 'Hare Apparent');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: [hare.id] });
  settle(game);
  assert.equal(game.battlefield.includes(hare), true);
  assert.equal(game.candidates({ zone: 'player' }, 1).includes('P0'), false);
  assert.equal(game.candidates({ zone: 'player' }, 0).includes('P1'), true);
});

test('Twinflame Tyrant doubles damage to an opponent only', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Twinflame Tyrant');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P1'] });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P0'] });
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [18, 16]);
});

test('Elenda grows with the life you have above your starting total', () => {
  const game = newGame('Plains');
  const elenda = put(game, 0, 'Elenda, Saint of Dusk');
  assert.deepEqual(size(game, elenda), [4, 4]);
  game.players[0].life = 21;
  assert.deepEqual(size(game, elenda), [5, 5]);
  assert.equal(game.kws(elenda).has('menace'), true);
  game.players[0].life = 30;
  assert.deepEqual(size(game, elenda), [10, 10]);
});

test('Knight of Grace gets +1/+0 while any player controls a black permanent', () => {
  const game = newGame('Plains');
  const knight = put(game, 0, 'Knight of Grace');
  assert.deepEqual(size(game, knight), [2, 2]);
  put(game, 1, 'Hungry Ghoul');
  assert.deepEqual(size(game, knight), [3, 2]);
});

test('Blasphemous Edict costs {B} only with thirteen creatures on the battlefield', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  for (let i = 0; i < 6; i += 1) {
    put(game, 0, 'Hare Apparent');
  }
  for (let i = 0; i < 6; i += 1) {
    put(game, 1, 'Hare Apparent');
  }
  const edict = hand(game, 0, 'Blasphemous Edict');
  rejected(game, 0, { type: 'cast', card: edict.id, alt: true });
  put(game, 1, 'Hare Apparent');
  ok(game, 0, { type: 'cast', card: edict.id, alt: true });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length, 0);
});

test('Giada gives each other Angel a counter for each Angel already there', () => {
  const game = newGame('Plains');
  put(game, 0, 'Giada, Font of Hope');
  const first = put(game, 0, 'Vanguard Seraph');
  const second = put(game, 0, 'Vanguard Seraph');
  assert.deepEqual([first.counters['+1/+1'], second.counters['+1/+1']], [1, 2]);
});

test('Biogenic Upgrade divides three counters and then doubles them', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  const first = put(game, 0, 'Hare Apparent');
  const second = put(game, 1, 'Hare Apparent');
  const card = hand(game, 0, 'Biogenic Upgrade');
  ok(game, 0, { type: 'cast', card: card.id, targets: [first.id, second.id, null], divide: [2, 1, 0] });
  settle(game);
  assert.deepEqual([first.counters['+1/+1'], second.counters['+1/+1']], [4, 2]);
});

test('Quilled Greatwurm counts all the combat damage a creature dealt at once', () => {
  const game = newGame('Forest');
  const wurm = put(game, 0, 'Quilled Greatwurm');
  const blocker = put(game, 1, 'Hare Apparent');
  combat(game, [wurm], [[blocker, wurm]]);
  settle(game);
  assert.equal(wurm.counters['+1/+1'], 7, 'two to the blocker and five to the player');
  assert.equal(game.players[1].life, 15);
});

test('Aurelia untaps your creatures and adds a combat on her first attack only', () => {
  const game = newGame('Plains');
  const aurelia = put(game, 0, 'Aurelia, the Warleader');
  const hare = put(game, 0, 'Hare Apparent');
  combat(game, [aurelia, hare]);
  assert.equal(game.turnLog.combats, 2);
  assert.equal(hare.tapped, false);
});

test('Sorcerous Spyglass stops the activated abilities of the named card', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const cavalry = put(game, 0, 'Axgard Cavalry');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sorcerous Spyglass').id });
  until(game, x => x.pending?.kind === 'name', 'the name to choose');
  ok(game, 0, { type: 'name_card', name: 'Axgard Cavalry' });
  settle(game);
  rejected(game, 0, { type: 'activate', permanent: cavalry.id, ability: 0, targets: [cavalry.id] });
});

test('Ramos gets a counter for each colour of a spell you cast', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  lands(game, 0, 'Forest', 1);
  const ramos = put(game, 0, 'Ramos, Dragon Engine');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ruby, Daring Tracker').id });
  settle(game);
  assert.equal(ramos.counters['+1/+1'], 2);
});

test('Soul-Shackled Zombie exiles from a single graveyard and drains for a creature card', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  bury(game, 0, 'Hare Apparent', 1);
  bury(game, 1, 'Hare Apparent', 1);
  bury(game, 1, 'Burst Lightning', 1);
  const [mine] = game.players[0].graveyard;
  const [hare, bolt] = game.players[1].graveyard;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Soul-Shackled Zombie').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [mine.id, hare.id] });
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [hare.id, bolt.id] });
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [22, 18]);
  assert.equal(game.players[1].exile.length, 2);
});

test('Fishing Pole baits with the equipped creature and makes a Fish as it untaps', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const hare = put(game, 0, 'Hare Apparent');
  const pole = put(game, 0, 'Fishing Pole', { attachTo: hare.id });
  ok(game, 0, { type: 'activate', permanent: hare.id, ability: abilityAt(game, hare, 'bait') });
  settle(game);
  assert.deepEqual([hare.tapped, pole.tapped, pole.counters.bait], [true, true, 1]);
  game.untap(hare);
  settle(game);
  assert.equal(pole.counters.bait, 0);
  assert.equal(named(game, 'Fish').length, 1);
});

test('Ordeal of Nylea puts the counter on the attacker even once it has left, and goes at three counters', () => {
  const game = newGame('Forest');
  const hare = put(game, 0, 'Hare Apparent');
  const ordeal = put(game, 0, 'Ordeal of Nylea', { attachTo: hare.id });
  hare.counters['+1/+1'] = 1;
  game.emit('equippedAttacks', { perm: hare });
  game.leave(ordeal, 'graveyard');
  settle(game);
  assert.equal(hare.counters['+1/+1'], 2);
  const second = put(game, 0, 'Hare Apparent');
  const again = put(game, 0, 'Ordeal of Nylea', { attachTo: second.id });
  second.counters['+1/+1'] = 2;
  game.emit('equippedAttacks', { perm: second });
  settle(game);
  assert.equal(second.counters['+1/+1'], 3);
  assert.equal(game.battlefield.includes(again), false);
});

test("Dropkick Bomber's gained trigger belongs to whoever controls the Goblin", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const bomber = put(game, 0, 'Dropkick Bomber');
  const goblin = put(game, 0, 'Goblin Smuggler');
  ok(game, 0, {
    type: 'activate',
    permanent: bomber.id,
    ability: abilityAt(game, bomber, 'flying'),
    targets: [goblin.id],
  });
  settle(game);
  assert.equal(game.kws(goblin).has('flying'), true);
  const [gained] = game.turnTrigs.slice(-1);
  goblin.ctrl = 1;
  assert.equal(gained.ctrl, 1);
});

test('Dryad Militant exiles instant and sorcery cards on their way to a graveyard, from the stack or the library', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Dryad Militant');
  lands(game, 0, 'Swamp', 1);
  const target = put(game, 1, 'Llanowar Elves');
  const stab = hand(game, 0, 'Stab');
  ok(game, 0, { type: 'cast', card: stab.id, targets: [target.id] });
  settle(game);
  assert.equal(game.whereIs(stab).name, 'exile');
  assert.equal(game.whereIs(target.card).name, 'graveyard', 'a creature card still goes to the graveyard');
  game.players[1].library.unshift(makeCard(game, 1, 'Stab'));
  game.mill(1, 1);
  assert.equal(game.players[1].exile.length, 1);
});

test('Wilt-Leaf Liege enters instead when an opponent makes you discard it, and pumps green and white twice', () => {
  const game = newGame('Plains');
  const liege = hand(game, 0, 'Wilt-Leaf Liege');
  game.exec({ op: 'handPick', t: 0 }, { ctrl: 1, targets: ['P0'], name: 'test', kws: new Set() });
  settle(game);
  const [onField] = named(game, 'Wilt-Leaf Liege');
  assert.ok(onField, 'it was put onto the battlefield');
  assert.equal(onField.card, liege);
  const own = hand(game, 0, 'Wilt-Leaf Liege');
  game.discardCards(0, [own], 0);
  assert.equal(game.whereIs(own).name, 'graveyard', 'discarding it yourself puts it in the graveyard');
  const elf = put(game, 0, 'Llanowar Elves');
  const lion = put(game, 0, 'Savannah Lions');
  const theirs = put(game, 1, 'Llanowar Elves');
  assert.deepEqual(size(game, elf), [2, 2]);
  assert.deepEqual(size(game, lion), [3, 2]);
  assert.deepEqual(size(game, theirs), [1, 1]);
  assert.deepEqual(size(game, onField), [4, 4], 'it does not pump itself');
});

test('Tinybones stashes a card an opponent discards and lets you play it during your turn while it stays there', () => {
  const game = newGame('Swamp');
  const tinybones = put(game, 0, 'Tinybones, Bauble Burglar');
  lands(game, 0, 'Swamp', 4);
  game.players[1].hand.splice(0);
  const elf = hand(game, 1, 'Llanowar Elves');
  ok(game, 0, { type: 'activate', permanent: tinybones.id, ability: abilityAt(game, tinybones, 'Each opponent') });
  settle(game);
  assert.equal(game.whereIs(elf).name, 'exile');
  assert.equal(elf.counters.stash, 1);
  assert.ok(game.permits(0).some((permit: any) => permit.c === elf && permit.any));
  assert.equal(game.permits(1).length, 0, 'only its controller may play it');
  game.move(elf, 'hand');
  game.move(elf, 'exile');
  assert.equal(game.permits(0).length, 0, 'back in exile without a stash counter, it is not playable');
});

test("Valkyrie's Call returns a nontoken non-Angel creature as an Angel, and Infernal Vessel returns only once", () => {
  const game = newGame('Swamp');
  put(game, 0, "Valkyrie's Call");
  const elf = put(game, 0, 'Llanowar Elves');
  game.destroy(elf);
  settle(game);
  const [back] = named(game, 'Llanowar Elves');
  assert.ok(back, 'the Elves came back');
  assert.ok(game.hasType(back, 'Angel') && game.kws(back).has('flying'));
  assert.equal(back.counters['+1/+1'], 1);
  game.destroy(back);
  settle(game);
  assert.equal(named(game, 'Llanowar Elves').length, 0, 'an Angel stays dead');
  const vessel = put(game, 1, 'Infernal Vessel');
  game.destroy(vessel);
  settle(game);
  const [demon] = named(game, 'Infernal Vessel');
  assert.ok(demon && game.hasType(demon, 'Demon'));
  assert.equal(demon.counters['+1/+1'], 2);
  game.destroy(demon);
  settle(game);
  assert.equal(named(game, 'Infernal Vessel').length, 0, 'a Demon does not return');
});

test('Nine-Lives Familiar enters with eight revival counters only when cast, and comes back with one fewer', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const cat = hand(game, 0, 'Nine-Lives Familiar');
  ok(game, 0, { type: 'cast', card: cat.id });
  settle(game);
  const [familiar] = named(game, 'Nine-Lives Familiar');
  assert.equal(familiar.counters.revival, 8);
  game.destroy(familiar);
  settle(game);
  assert.equal(game.whereIs(cat).name, 'graveyard', 'it waits for the end step');
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  const [again] = named(game, 'Nine-Lives Familiar');
  assert.equal(again.counters.revival, 7);
  const other = put(game, 1, 'Nine-Lives Familiar');
  assert.equal(other.counters.revival, undefined, 'put onto the battlefield, it has none');
});

test('Abyssal Harvester exiles a creature card put into a graveyard this turn and makes a Nightmare copy of it', () => {
  const game = newGame('Swamp');
  const harvester = put(game, 0, 'Abyssal Harvester');
  harvester.sick = false;
  const elf = put(game, 1, 'Savannah Lions');
  game.destroy(elf);
  const index = abilityAt(game, harvester, 'Exile target creature card');
  const view = game.view(0).decision.activate.find((each: any) => each.permanent === harvester.id);
  assert.deepEqual(view.modes[0].targets[0].candidates, [elf.card.id]);
  ok(game, 0, { type: 'activate', permanent: harvester.id, ability: index, targets: [elf.card.id] });
  settle(game);
  const [copy] = named(game, 'Savannah Lions');
  assert.ok(copy.token && game.hasType(copy, 'Nightmare'));
  assert.equal(game.whereIs(elf.card).name, 'exile');
});

test('Divine Resilience takes one creature, or once kicked as many as its controller has', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const bears = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  const ids = bears.map(bear => bear.id);
  const first = hand(game, 0, 'Divine Resilience');
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  assert.equal(option.modes[0].targets.length, 3, 'one slot for each creature it could target');
  rejected(game, 0, { type: 'cast', card: first.id, targets: [ids[0], ids[1], null] });
  ok(game, 0, { type: 'cast', card: first.id, targets: [ids[0], null, null] });
  resolveAll(game);
  assert.equal(game.kws(bears[0]).has('indestructible'), true);
  assert.equal(game.kws(bears[1]).has('indestructible'), false);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Divine Resilience').id, kicked: true, targets: ids });
  resolveAll(game);
  assert.equal(
    bears.every(bear => game.kws(bear).has('indestructible')),
    true,
  );
});

test('Doubling Season doubles its controller’s tokens and the counters effects put, but not counters paid as a cost', () => {
  const game = newGame();
  put(game, 0, 'Doubling Season');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Treasure').length, 2);
  game.createTokens(1, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Treasure').length, 3, 'the opponent’s token is made once');
  const [mine] = named(game, 'Treasure');
  game.putCounters(mine, '+1/+1', 1);
  game.putCounters(mine, 'loyalty', 1, true);
  assert.deepEqual(mine.counters, { '+1/+1': 2, loyalty: 1 });
});

test('Witness Protection and Eaten by Piranhas take away abilities and set what the creature is', () => {
  const game = newGame();
  const sky = put(game, 0, 'Leonin Skyhunter');
  const aura = put(game, 1, 'Witness Protection', { attachTo: sky.id });
  assert.equal(game.kws(sky).has('flying'), false);
  assert.deepEqual([game.power(sky), game.toughness(sky)], [1, 1]);
  assert.deepEqual(game.subtypes(sky), ['Citizen']);
  assert.deepEqual(game.colorsOf(sky).sort(), ['G', 'W']);
  assert.notEqual(game.nameOf(sky), 'Leonin Skyhunter');
  game.leave(aura, 'graveyard');
  assert.equal(game.kws(sky).has('flying'), true);
  assert.equal(game.nameOf(sky), 'Leonin Skyhunter');
  put(game, 1, 'Eaten by Piranhas', { attachTo: sky.id });
  assert.deepEqual(game.colorsOf(sky), ['B']);
  assert.deepEqual(game.subtypes(sky), ['Skeleton']);
  assert.equal(game.kws(sky).has('flying'), false);
});

test('Felidar Savior cannot put both of its counters on one creature by targeting it twice', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const guide = put(game, 0, 'Armasaur Guide');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Felidar Savior').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger’s targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [guide.id, guide.id] }, 'illegal_target');
});

test('Faebloom Trick makes two Faeries and then taps, also after a question about token replacements', () => {
  for (const replaced of [false, true]) {
    const game = newGame('Island');
    lands(game, 0, 'Island', 3);
    if (replaced) {
      put(game, 0, 'Moonlit Meditation', { attachTo: put(game, 0, 'Armasaur Guide').id });
    }
    const theirs = put(game, 1, 'Armasaur Guide');
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Faebloom Trick').id });
    if (replaced) {
      until(game, x => x.pending?.kind === 'choose', 'the Moonlit Meditation question');
      ok(game, 0, { type: 'choose', ids: ['no'] });
    }
    until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger’s target');
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
    settle(game);
    assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 2);
    assert.equal(theirs.tapped, true);
  }
});

test('Valkyrie’s Call shows what its trigger does, not part of its condition', () => {
  const game = newGame('Plains');
  const call = put(game, 0, "Valkyrie's Call");
  assert.match(game.defOf(call).triggers[0].modes[0].text, /^return that card/);
});

test('Crypt Feaster asks for threshold again as its attack trigger resolves', () => {
  for (const emptied of [false, true]) {
    const game = newGame('Swamp');
    const feaster = put(game, 0, 'Crypt Feaster');
    bury(game, 0, 'Swamp', 7);
    until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [feaster.id] });
    until(game, x => x.stack.length > 0, 'the attack trigger on the stack');
    if (emptied) {
      game.players[0].graveyard.length = 0;
    }
    until(game, x => !x.stack.length, 'the attack trigger to resolve');
    assert.equal(game.power(feaster), emptied ? 3 : 5);
  }
});

test('Alesha and Ashroot Animist read their power as it last was when they leave before their trigger resolves', () => {
  const game = newGame('Mountain');
  const alesha = put(game, 0, 'Alesha, Who Laughs at Fate');
  bury(game, 0, 'Hare Apparent', 1);
  const [hare] = game.players[0].graveyard;
  combat(game, [alesha]);
  until(game, x => x.pending?.kind === 'targets', 'the raid trigger’s target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [hare.id] });
  game.destroy(alesha);
  settle(game);
  assert.equal(named(game, 'Hare Apparent').length, 1);

  const second = newGame('Forest');
  const animist = put(second, 0, 'Ashroot Animist');
  const guide = put(second, 0, 'Armasaur Guide');
  const before = second.power(guide);
  until(second, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(second, 0, { type: 'declare_attackers', attackers: [animist.id] });
  until(second, x => x.pending?.kind === 'targets', 'the attack trigger’s target');
  ok(second, 0, { type: 'choose_targets', mode: 0, targets: [guide.id] });
  second.destroy(animist);
  until(second, x => !x.stack.length, 'the attack trigger to resolve');
  assert.equal(second.power(guide), before + 4);
});

test('Fiendish Panda counts a lord that died with it in its power', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Fiendish Panda');
  put(game, 0, 'Captain Jean-Luc Picard');
  bury(game, 0, 'Ashroot Animist', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Day of Judgment').id });
  settle(game);
  assert.equal(named(game, 'Ashroot Animist').length, 1, 'the Panda was 4/3 as it died');
});

test('Zimone cannot choose the same creature for both of its targets', () => {
  const game = newGame('Forest');
  const zimone = put(game, 0, 'Zimone, Paradox Sculptor');
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Island', 1);
  const ability = abilityAt(game, zimone, '{T}');
  rejected(
    game,
    0,
    { type: 'activate', permanent: zimone.id, ability, targets: [zimone.id, zimone.id] },
    'illegal_target',
  );
  ok(game, 0, { type: 'activate', permanent: zimone.id, ability, targets: [zimone.id, null] });
});

test('Day of Judgment and Aetherize move their creatures at the same time', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Spinner of Souls');
  put(game, 0, 'Armasaur Guide');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Day of Judgment').id });
  let asked = false;
  until(game, x => {
    asked ||= !!x.pending?.prompt?.includes('Reveal cards');
    return !x.stack.length && !x.trigQ.length && !x.pending;
  });
  assert.ok(asked, 'Spinner of Souls saw the Guide die beside it');

  const second = newGame('Island');
  lands(second, 0, 'Island', 4);
  const mage = put(second, 0, 'Dour Port-Mage');
  const guide = put(second, 0, 'Armasaur Guide');
  until(second, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(second, 0, { type: 'declare_attackers', attackers: [mage.id, guide.id] });
  const cards = second.players[0].hand.length;
  ok(second, 0, { type: 'cast', card: hand(second, 0, 'Aetherize').id });
  settle(second);
  assert.equal(second.players[0].hand.length, cards + 2 + 1, 'both creatures return and the Port-Mage draws');
});

test("An Offer You Can't Refuse makes both Treasures in one event", () => {
  const game = newGame('Island');
  lands(game, 0, 'Mountain', 1);
  lands(game, 0, 'Island', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P1'] });
  const spell = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "An Offer You Can't Refuse").id, targets: [spell.id] });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  assert.equal(game.players[1].life, 20);
});

test('Exsanguinate gains as much life as the opponent really lost', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  put(game, 0, 'Bloodletter of Aclazotz');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Exsanguinate').id, x: 3 });
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [26, 14]);
});

test('Macabre Waltz cannot return the same creature card twice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  bury(game, 0, 'Hare Apparent', 1);
  const [hare] = game.players[0].graveyard;
  const waltz = hand(game, 0, 'Macabre Waltz');
  rejected(game, 0, { type: 'cast', card: waltz.id, targets: [hare.id, hare.id] });
  ok(game, 0, { type: 'cast', card: waltz.id, targets: [hare.id, null] });
});

test('Involuntary Employment cannot untap a creature that cannot become untapped', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const hare = put(game, 1, 'Hare Apparent', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Involuntary Employment').id, targets: [hare.id] });
  settle(game);
  assert.equal(hare.ctrl, 0);
  assert.equal(hare.tapped, true);
  assert.equal(named(game, 'Treasure').length, 1);
});

test("Dwynen's Elite asks again for another Elf as its trigger resolves", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const other = put(game, 0, "Dwynen's Elite");
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Dwynen's Elite").id });
  until(game, x => named(x, "Dwynen's Elite").length === 2 && x.stack.length === 1, 'the enters trigger');
  game.destroy(other);
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 0);
});

// Sacrifices made by one event leave together, so a Vengeful Bloodwitch sacrificed first still sees the rest die.
const sacrificeFirst = (game: any, wanted: any[]) =>
  until(game, x => {
    const { pending } = x;
    const offered = wanted.filter(perm => pending?.options?.some((option: any) => option.id === perm.id));
    if (pending?.kind === 'choose' && pending.player === 1 && offered.length) {
      ok(x, 1, { type: 'choose', ids: offered.slice(0, pending.min).map(perm => perm.id) });
      return false;
    }
    return !x.stack.length && !x.trigQ.length && !pending;
  });

test('Liliana, Dreadhorde General: each player sacrifices two creatures at once', () => {
  const game = newGame('Swamp');
  const liliana = put(game, 0, 'Liliana, Dreadhorde General');
  const witch = put(game, 1, 'Vengeful Bloodwitch');
  const hare = put(game, 1, 'Hare Apparent');
  const kept = put(game, 1, 'Hare Apparent');
  ok(game, 0, { type: 'activate', permanent: liliana.id, ability: abilityAt(game, liliana, '−4') });
  sacrificeFirst(game, [witch, hare]);
  assert.deepEqual(
    game.battlefield.filter((permanent: any) => permanent.ctrl === 1),
    [kept],
  );
  assert.equal(game.players[0].life, 18, 'the Bloodwitch saw both creatures die');
});

test('Liliana, Dreadhorde General: the opponent sacrifices the rest at once', () => {
  const game = newGame('Swamp');
  const liliana = put(game, 0, 'Liliana, Dreadhorde General');
  liliana.counters.loyalty = 9;
  put(game, 1, 'Vengeful Bloodwitch');
  put(game, 1, 'Hare Apparent');
  const kept = put(game, 1, 'Hare Apparent');
  ok(game, 0, { type: 'activate', permanent: liliana.id, ability: abilityAt(game, liliana, '−9') });
  sacrificeFirst(game, [kept]);
  assert.deepEqual(
    game.battlefield.filter((permanent: any) => permanent.ctrl === 1),
    [kept],
  );
  assert.equal(game.players[0].life, 18, 'the Bloodwitch saw both creatures die');
});

test('Nessian Hornbeetle asks again for a big creature as its combat trigger resolves', () => {
  for (const gone of [false, true]) {
    const game = newGame('Forest');
    const beetle = put(game, 0, 'Nessian Hornbeetle');
    const dragon = put(game, 0, 'Ancestor Dragon');
    until(game, x => x.stack.length > 0, 'the combat trigger on the stack');
    if (gone) {
      game.destroy(dragon);
    }
    until(game, x => !x.stack.length, 'the combat trigger to resolve');
    assert.equal(beetle.counters['+1/+1'] ?? 0, gone ? 0 : 1);
  }
});

test('Surrak asks again for total power 8 as its combat trigger resolves', () => {
  for (const gone of [false, true]) {
    const game = newGame('Forest');
    const surrak = put(game, 0, 'Surrak, the Hunt Caller');
    const rhino = put(game, 0, 'Gnarlback Rhino');
    chooseTargets(game, [rhino.id]);
    if (gone) {
      game.destroy(surrak);
    }
    until(game, x => !x.stack.length, 'the combat trigger to resolve');
    assert.equal(game.kws(rhino).has('haste'), !gone);
  }
});

test('Vivien Reid can destroy an artifact or an enchantment without flying', () => {
  const game = newGame('Forest');
  const vivien = put(game, 0, 'Vivien Reid');
  const hart = put(game, 1, 'Burnished Hart');
  const banner = put(game, 1, 'Heraldic Banner');
  const guide = put(game, 1, 'Nessian Hornbeetle');
  const minus = abilityAt(game, vivien, '−3');
  rejected(game, 0, { type: 'activate', permanent: vivien.id, ability: minus, targets: [guide.id] });
  ok(game, 0, { type: 'activate', permanent: vivien.id, ability: minus, targets: [hart.id] });
  settle(game);
  assert.equal(game.here(hart), false);
  assert.equal(game.here(banner), true);
});

test('Thousand-Year Storm copies a spell that was countered before its trigger resolved', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 10);
  put(game, 0, 'Thousand-Year Storm');
  const ooze = put(game, 0, 'Scavenging Ooze');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Overrun').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Overrun').id });
  until(game, x => x.stack.length === 2, 'the copy trigger on the stack');
  const overrun = game.stack.find((item: any) => item.kind === 'spell');
  game.exec({ op: 'counter', id: overrun.id }, { ctrl: 1, targets: [] });
  settle(game);
  assert.deepEqual(size(game, ooze), [8, 8], 'the first Overrun and the copy of the countered one');
});

test('Adventuring Gear and Starlight Snare still reach their creature when they leave first', () => {
  const game = newGame('Forest');
  const ooze = put(game, 0, 'Scavenging Ooze');
  const gear = put(game, 0, 'Adventuring Gear', { attachTo: ooze.id });
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Forest').id });
  until(game, x => x.stack.length > 0, 'the landfall trigger on the stack');
  game.leave(gear, 'graveyard');
  settle(game);
  assert.deepEqual(size(game, ooze), [4, 4]);

  const second = newGame('Island');
  const target = put(second, 1, 'Scavenging Ooze');
  const snare = put(second, 0, 'Starlight Snare', { attachTo: target.id });
  second.trigQ.length = 0;
  second.emit('etb', { perm: snare }, snare);
  until(second, x => x.stack.length > 0, 'the tap trigger on the stack');
  second.leave(snare, 'graveyard');
  settle(second);
  assert.equal(target.tapped, true);
});

test('Heraldic Banner reads the colour a creature has now, not its printed one', () => {
  const game = newGame('Swamp');
  const banner = put(game, 0, 'Heraldic Banner');
  banner.note = 'B';
  const ooze = put(game, 0, 'Scavenging Ooze');
  assert.equal(game.power(ooze), 2);
  put(game, 1, 'Eaten by Piranhas', { attachTo: ooze.id });
  assert.equal(game.power(ooze), 2, 'a black 1/1 with +1/+0');
});

test('New Horizons gives its land two mana of one colour, not two colours', () => {
  const game = newGame('Forest');
  const land = put(game, 0, 'Forest');
  put(game, 0, 'New Horizons', { attachTo: land.id });
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Proctor of Potential').id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Charming Prince').id });
});

test('Sanguine Indulgence cannot target the same card twice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  bury(game, 0, 'Midnight Reaper', 1);
  const [reaper] = game.players[0].graveyard;
  const indulgence = hand(game, 0, 'Sanguine Indulgence');
  rejected(game, 0, { type: 'cast', card: indulgence.id, targets: [reaper.id, reaper.id] }, 'illegal_target');
});

test('Demonic Pact spends a mode even when its trigger loses its target', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Demonic Pact');
  const victim = put(game, 1, 'Midnight Reaper');
  const pactTargets = (x: any) => x.pending?.kind === 'targets' && x.active === 0 && x.step === 'upkeep';
  until(game, pactTargets, 'the first Pact trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [victim.id] });
  game.leave(victim, 'hand');
  settle(game);
  assert.equal(game.players[1].life, 20, 'the trigger did nothing');
  until(game, x => x.step !== 'upkeep', 'the upkeep to end');
  until(game, pactTargets, 'the second Pact trigger');
  const offered = game.pending.data.modes.map((mode: any) => JSON.stringify(mode));
  assert.equal(offered.length, 3);
  assert.equal(
    offered.some((mode: string) => mode.includes('4 damage')),
    false,
  );
});

test("River's Rebuke returns the permanents all at once", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  put(game, 0, 'Dour Port-Mage');
  put(game, 0, 'Midnight Reaper');
  put(game, 0, 'Charming Prince');
  const rebuke = hand(game, 0, "River's Rebuke");
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: rebuke.id, targets: ['P0'] });
  settle(game);
  assert.equal(
    game.players[0].hand.length,
    before - 1 + 3 + 1,
    'three permanents back and one draw from the Port-Mage',
  );
});

test('Charming Prince does not return a card that has left exile and come back', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const reaper = put(game, 0, 'Midnight Reaper');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Charming Prince').id });
  until(game, x => x.pending?.kind === 'targets', 'the Prince trigger');
  ok(game, 0, { type: 'choose_targets', mode: 2, targets: [reaper.id] });
  settle(game);
  const { card } = reaper;
  assert.equal(game.players[0].exile.includes(card), true);
  game.move(card, 'hand');
  game.move(card, 'exile');
  until(game, x => x.turn > 1, 'the next turn');
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === card),
    false,
  );
});

test('Goblin Smuggler cannot target a creature with protection from red', () => {
  const game = newGame('Mountain');
  const goblin = put(game, 0, 'Goblin Smuggler');
  const shielded = put(game, 0, 'Charming Prince', { kws: ['protection from red'] });
  const plain = put(game, 0, 'Charming Prince');
  const action = (target: any) => ({
    type: 'activate',
    permanent: goblin.id,
    ability: abilityAt(game, goblin, '{T}'),
    targets: [target.id],
  });
  rejected(game, 0, action(shielded), 'illegal_target');
  ok(game, 0, action(plain));
});

test('Dread Summons counts only the creature cards that reached a graveyard', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 4);
  put(game, 1, 'Leyline of the Void');
  game.players[0].library.unshift(makeCard(game, 0, 'Midnight Reaper'));
  game.players[1].library.unshift(makeCard(game, 1, 'Midnight Reaper'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dread Summons').id, x: 1 });
  settle(game);
  assert.equal(named(game, 'Zombie').length, 1, "the opponent's Reaper was exiled instead");
});

test('Halana and Alena still give their power in counters when they leave before the trigger resolves', () => {
  const game = newGame('Forest');
  const pair = put(game, 0, 'Halana and Alena, Partners');
  const rhino = put(game, 0, 'Gnarlback Rhino');
  until(game, x => x.pending?.kind === 'targets', 'the beginning of combat trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [rhino.id] });
  game.leave(pair, 'graveyard');
  settle(game);
  assert.equal(rhino.counters['+1/+1'], 2);
  assert.equal(game.kws(rhino).has('haste'), true);
});

test('Prime Speaker Zegana draws by its last power when it leaves before its trigger resolves', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  lands(game, 0, 'Island', 2);
  put(game, 0, 'Gnarlback Rhino');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Prime Speaker Zegana').id });
  until(game, x => x.stack.some((item: any) => item.kind !== 'spell'), 'the enters trigger');
  const zegana = named(game, 'Prime Speaker Zegana')[0];
  assert.deepEqual(size(game, zegana), [5, 5]);
  const before = game.players[0].hand.length;
  game.leave(zegana, 'graveyard');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 5);
});

test('Ovika makes all its Goblins in one event, and they have haste', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  put(game, 0, 'Ovika, Enigma Goliath');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tribute to Hunger').id, targets: ['P1'] });
  settle(game);
  const goblins = named(game, 'Phyrexian Goblin');
  assert.equal(goblins.length, 3);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  assert.ok(goblins.every((goblin: any) => game.kws(goblin).has('haste')));
});

test('Venom Connoisseur counts its second resolution even after it has left', () => {
  const game = newGame('Forest');
  const connoisseur = put(game, 0, 'Venom Connoisseur');
  const first = game.enter(makeCard(game, 0, 'Gnarlback Rhino'), 0);
  game.enter(makeCard(game, 0, 'Gnarlback Rhino'), 0);
  until(game, x => x.stack.length === 2, 'both Alliance triggers on the stack');
  game.leave(connoisseur, 'graveyard');
  settle(game);
  assert.equal(game.kws(first).has('deathtouch'), true);
});

test('Teach by Example copies a spell that was countered before its trigger resolved', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Teach by Example').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burst Lightning').id, targets: ['P1'] });
  until(game, x => x.stack.length === 2, 'the copy trigger on the stack');
  const bolt = game.stack.find((item: any) => item.kind === 'spell');
  game.exec({ op: 'counter', id: bolt.id }, { ctrl: 1, targets: [] });
  chooseTargets(game, ['P1']);
  settle(game);
  assert.equal(game.players[1].life, 18, 'the copy still deals its damage');
});

test('Hoarding Dragon does not return a card that has left exile and come back', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const cane = makeCard(game, 0, "Feldon's Cane");
  game.players[0].library.unshift(cane);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hoarding Dragon').id });
  chooseIds(game, [cane.id]);
  settle(game);
  assert.equal(game.players[0].exile.includes(cane), true);
  game.move(cane, 'hand');
  game.move(cane, 'exile');
  game.leave(named(game, 'Hoarding Dragon')[0], 'graveyard');
  settle(game);
  assert.equal(game.players[0].exile.includes(cane), true);
});

test('Adaptive Automaton has its chosen type as it enters, so a Cat trigger sees it', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  put(game, 0, 'Arahbo, the First Fang');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Adaptive Automaton').id });
  chooseIds(game, ['Cat']);
  settle(game);
  assert.equal(named(game, 'Cat').length, 1);
});

test('Exemplar of Light draws only for counters its controller puts on it', () => {
  const game = newGame('Plains');
  const exemplar = put(game, 0, 'Exemplar of Light');
  const cards = game.players[0].hand.length;
  game.putCounters(exemplar, '+1/+1', 1, false, 1);
  settle(game);
  assert.equal(game.players[0].hand.length, cards, 'an opponent put that counter');
  game.putCounters(exemplar, '+1/+1', 1);
  settle(game);
  assert.equal(game.players[0].hand.length, cards + 1);
});

test('Linden, the Steadfast Queen reads the colour a creature has now', () => {
  const game = newGame('Plains');
  put(game, 0, 'Linden, the Steadfast Queen');
  const rhino = put(game, 0, 'Gnarlback Rhino');
  rhino.mods.push({ p: 0, t: 0, kws: [], colors: ['W'] });
  combat(game, [rhino]);
  assert.equal(game.players[0].life, 21);
});

test('Drakuseth cannot choose the same target twice', () => {
  const game = newGame('Mountain');
  const drakuseth = put(game, 0, 'Drakuseth, Maw of Flames');
  const guide = put(game, 1, 'Armasaur Guide');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [drakuseth.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger’s targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1', 'P1', null] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [guide.id, 'P1', null] });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(onBf(game, guide), false);
});

test('Frenzied Goblin chooses its target as the attack trigger goes on the stack', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const goblin = put(game, 0, 'Frenzied Goblin');
  const guide = put(game, 1, 'Armasaur Guide');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [goblin.id] });
  until(game, x => x.pending, 'the attack trigger');
  assert.equal(game.pending.kind, 'targets', 'the target comes before the {R} is paid');
  chooseTargets(game, [guide.id]);
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay {R}');
  chooseIds(game, ['yes']);
  until(game, x => x.step === 'main2', 'combat to end');
  assert.equal(game.players[1].life, 19, 'Armasaur Guide could not block');
});

test('Three Tree Mascot makes its mana without using the stack, once each turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const mascot = put(game, 0, 'Three Tree Mascot');
  ok(game, 0, { type: 'activate', permanent: mascot.id, ability: 0 });
  assert.equal(game.stack.length, 0, 'a mana ability does not use the stack');
  assert.deepEqual(game.players[0].pool, [['W', 'U', 'B', 'R', 'G']]);
  rejected(game, 0, { type: 'activate', permanent: mascot.id, ability: 0 });
});

test('Hedron Archive makes its two mana without using the stack', () => {
  const game = newGame('Forest');
  put(game, 0, 'Hedron Archive');
  assert.ok(game.plan(0, { generic: 2, pips: [] }), 'one tap pays for two');
  assert.equal(game.plan(0, { generic: 3, pips: [] }), null);
});
