import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../../src/cards.ts';
import {
  castPaid,
  chooseIds,
  chooseTargets,
  combat,
  grant,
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

// Checks for the hand-written cards of Wilds of Eldraine, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const stats = (game: any, permanent: any) => [game.power(permanent), game.toughness(permanent)];

test('bargain takes an artifact, an enchantment or a token, and changes the spell', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bear = put(game, 0, 'Bear Cub');
  const food = put(game, 0, 'Food', { token: true });
  const glory = hand(game, 0, "Archon's Glory");
  rejected(
    game,
    0,
    { type: 'cast', card: glory.id, targets: [bear.id], kicked: true, sacrifice: bear.id },
    'bad_action',
  );
  ok(game, 0, { type: 'cast', card: glory.id, targets: [bear.id], kicked: true, sacrifice: food.id });
  settle(game);
  assert.equal(named(game, 'Food').length, 0);
  assert.deepEqual(stats(game, bear), [4, 4]);
  assert.equal(game.kws(bear).has('flying') && game.kws(bear).has('lifelink'), true);
  const other = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Archon's Glory").id, targets: [other.id] });
  settle(game);
  assert.equal(game.kws(other).has('flying'), false, 'no flying without the bargain');
});

test('a creature token is bargain fodder and a bargained creature remembers it', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const victim = put(game, 1, 'Bear Cub');
  const token = put(game, 0, 'Bear Cub', { token: true });
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Diminisher Witch').id,
    kicked: true,
    sacrifice: token.id,
  });
  until(game, x => x.pending || (!x.stack.length && !x.trigQ.length), 'the trigger');
  if (game.pending) {
    ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  }
  settle(game);
  assert.deepEqual(stats(game, victim), [1, 1], 'the Cursed Role makes it 1/1');
  assert.equal(named(game, 'Cursed Role').length, 1);
});

test('a newer Role replaces the older one its controller put on the creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Monster Role', { token: true, attachTo: bear.id });
  assert.deepEqual(stats(game, bear), [3, 3]);
  assert.equal(game.kws(bear).has('trample'), true);
  put(game, 1, 'Cursed Role', { token: true, attachTo: bear.id });
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Besotted Knight // Betroth the Beast').id,
    face: 'Betroth the Beast',
    targets: [bear.id],
  });
  settle(game);
  assert.equal(named(game, 'Monster Role').length, 0, 'the older Role of the same player is gone');
  assert.equal(named(game, 'Cursed Role').length, 1, "the opponent's Role stays");
  assert.deepEqual(stats(game, bear), [2, 2], 'base 1/1 from the Cursed Role, +1/+1 from the Royal Role');
});

test('the Royal Role gives ward {1} and the Young Hero Role grows a small attacker', () => {
  const game = newGame('Mountain', 'Mountain');
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Royal Role', { token: true, attachTo: bear.id });
  const hero = put(game, 0, 'Bear Cub');
  put(game, 0, 'Young Hero Role', { token: true, attachTo: hero.id });
  until(game, x => x.pending?.kind === 'attackers', 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [hero.id] });
  until(game, x => hero.counters['+1/+1'] === 1 || x.turn > 1, 'the counter');
  assert.equal(hero.counters['+1/+1'], 1);
  until(game, x => x.turn === 2 && x.step === 'main1' && !x.stack.length && x.prio === 1, "the opponent's turn");
  lands(game, 1, 'Mountain', 1);
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [bear.id] });
  assert.equal(game.stack.length, 2, 'the ward trigger is on the stack above the spell');
  until(game, x => x.pending || !x.stack.length, 'the ward payment');
  assert.equal(named(game, 'Bear Cub').length, 2, 'Shock was countered: its controller could not pay');
});

test('celebration counts nonland permanents that entered this turn', () => {
  const game = newGame('Plains');
  const mice = put(game, 0, 'Armory Mice');
  assert.deepEqual(stats(game, mice), [3, 1]);
  lands(game, 0, 'Plains', 2);
  assert.deepEqual(stats(game, mice), [3, 1], 'lands do not count');
  put(game, 0, 'Bear Cub');
  assert.deepEqual(stats(game, mice), [3, 3], 'the Mice themselves and one more');
});

test('Asinine Antics costs {2} more outside your main phase', () => {
  const game = newGame('Island', 'Island');
  lands(game, 1, 'Island', 6);
  const bear = put(game, 0, 'Bear Cub');
  const antics = hand(game, 1, 'Asinine Antics');
  ok(game, 0, { type: 'pass' });
  until(game, x => x.prio === 1 && !x.pending, 'priority for the opponent');
  rejected(game, 1, { type: 'cast', card: antics.id }, 'illegal_target');
  ok(game, 1, { type: 'cast', card: antics.id, kicked: true });
  settle(game);
  assert.deepEqual(stats(game, bear), [1, 1]);
  assert.equal(game.battlefield.filter((x: any) => x.ctrl === 1 && x.tapped).length, 6);
});

test('Break the Spell draws only for your own permanent or a token', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const theirs = put(game, 1, 'Hopeful Vigil');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Break the Spell').id, targets: [theirs.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before, "no card for an opponent's nontoken enchantment");
  const bear = put(game, 1, 'Bear Cub');
  const roleToken = put(game, 1, 'Monster Role', { token: true, attachTo: bear.id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Break the Spell').id, targets: [roleToken.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Regal Bunnicorn counts nonland permanents', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const bunny = put(game, 0, 'Regal Bunnicorn');
  assert.deepEqual(stats(game, bunny), [1, 1]);
  put(game, 0, 'Food', { token: true });
  assert.deepEqual(stats(game, bunny), [2, 2]);
});

test('Three Bowls of Porridge offers each of its modes once', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const bowls = put(game, 0, 'Three Bowls of Porridge');
  const bear = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: bowls.id, ability: 0, mode: 1, targets: [bear.id] });
  settle(game);
  assert.equal(bear.tapped, true);
  // The spent mode is no longer listed, so two modes are left and the old third index is out of range.
  bowls.tapped = false;
  rejected(game, 0, { type: 'activate', permanent: bowls.id, ability: 0, mode: 2 });
  ok(game, 0, { type: 'activate', permanent: bowls.id, ability: 0, mode: 0, targets: [bear.id] });
  settle(game);
  assert.equal(onBf(game, bear), false, 'two damage kills the 2/2');
  lands(game, 0, 'Forest', 2);
  bowls.tapped = false;
  const before = game.players[0].life;
  ok(game, 0, { type: 'activate', permanent: bowls.id, ability: 0, mode: 0 });
  settle(game);
  assert.equal(game.players[0].life, before + 3, 'the last mode left is the sacrifice');
  assert.equal(onBf(game, bowls), false);
});

test('Syr Ginger gives life equal to the power it had when sacrificed', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const ginger = put(game, 0, 'Syr Ginger, the Meal Ender');
  ginger.sick = false;
  game.putCounters(ginger, '+1/+1', 2);
  const before = game.players[0].life;
  ok(game, 0, { type: 'activate', permanent: ginger.id, ability: 0 });
  settle(game);
  assert.equal(onBf(game, ginger), false);
  assert.equal(game.players[0].life, before + 5);
});

test('Stolen Goodies spreads three counters over the creatures named', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const [first, second] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Picnic Ruiner // Stolen Goodies').id,
    face: 'Stolen Goodies',
    targets: [first.id, first.id, second.id],
  });
  settle(game);
  assert.deepEqual([first.counters['+1/+1'], second.counters['+1/+1']], [2, 1]);
});

test('Gruff Triplets brings two copies and leaves its power behind as counters', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gruff Triplets').id });
  settle(game);
  const triplets = named(game, 'Gruff Triplets');
  assert.equal(triplets.length, 3, 'the tokens do not copy themselves again');
  const original = triplets.find((permanent: any) => !permanent.token);
  game.leave(original, 'graveyard');
  settle(game);
  assert.deepEqual(
    named(game, 'Gruff Triplets').map((permanent: any) => permanent.counters['+1/+1']),
    [3, 3],
  );
});

test('Edgewall Inn makes mana of the colour chosen as it enters', () => {
  const game = newGame('Forest');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Edgewall Inn').id });
  ok(game, 0, { type: 'choose', ids: ['R'] });
  const [inn] = named(game, 'Edgewall Inn');
  assert.equal(inn.note, 'R');
  assert.equal(inn.tapped, true);
});

test('Archon of the Wild Rose makes only creatures you enchant 4/4 fliers', () => {
  const game = newGame('Plains');
  put(game, 0, 'Archon of the Wild Rose');
  const bear = put(game, 0, 'Bear Cub');
  const plain = put(game, 0, 'Bear Cub');
  put(game, 0, 'Monster Role', { token: true, attachTo: bear.id });
  assert.deepEqual(stats(game, bear), [5, 5], 'base 4/4 and the Role on top');
  assert.equal(game.kws(bear).has('flying'), true);
  assert.deepEqual(stats(game, plain), [2, 2]);
  const theirs = put(game, 1, 'Bear Cub');
  put(game, 0, 'Monster Role', { token: true, attachTo: theirs.id });
  assert.deepEqual(stats(game, theirs), [3, 3], "an opponent's creature is left alone");
});

test('Squeak By stops blockers with power 3 or greater only', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const bear = put(game, 0, 'Bear Cub');
  const angel = put(game, 1, 'Serra Angel');
  const cub = put(game, 1, 'Bear Cub');
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Cheeky House-Mouse // Squeak By').id,
    face: 'Squeak By',
    targets: [bear.id],
  });
  settle(game);
  assert.deepEqual(stats(game, bear), [3, 3]);
  until(game, x => x.pending?.kind === 'attackers', 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.pending?.kind === 'blockers', 'blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: angel.id, attacker: bear.id }] }, 'illegal_block');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: cub.id, attacker: bear.id }] });
});

test('the Faerie token can block only creatures with flying', () => {
  const game = newGame('Island');
  lands(game, 1, 'Island', 5);
  ok(game, 0, { type: 'pass' });
  until(game, x => x.turn === 2 && x.step === 'main1' && x.prio === 1 && !x.stack.length, "the opponent's turn");
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Into the Fae Court').id });
  settle(game);
  const [token] = game.battlefield.filter((x: any) => x.token && x.ctrl === 1);
  assert.equal(game.kws(token).has('flying'), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  const bear = put(game, 0, 'Bear Cub');
  const angel = put(game, 0, 'Serra Angel');
  until(game, x => x.pending?.kind === 'attackers', 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id, angel.id] });
  until(game, x => x.pending?.kind === 'blockers', 'blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: token.id, attacker: bear.id }] }, 'illegal_block');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: token.id, attacker: angel.id }] });
});

test('Faerie Slumber Party makes Faeries only when an opponent lost a creature', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 12);
  put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Faerie Slumber Party').id });
  settle(game);
  assert.equal(game.battlefield.filter((x: any) => game.isCreature(x)).length, 0);
  put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Faerie Slumber Party').id });
  settle(game);
  assert.equal(game.battlefield.filter((x: any) => x.token && x.ctrl === 0).length, 2);
});

test('Witchstalker Frenzy costs {1} less for each creature that attacked', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const attackers = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  const victim = put(game, 1, 'Serra Angel');
  const frenzy = hand(game, 0, 'Witchstalker Frenzy');
  rejected(game, 0, { type: 'cast', card: frenzy.id, targets: [victim.id] }, 'insufficient_mana');
  combat(game, attackers);
  ok(game, 0, { type: 'cast', card: frenzy.id, targets: [victim.id] });
  settle(game);
  assert.equal(onBf(game, victim), false);
});

test('Blossoming Tortoise makes land abilities cheaper and land creatures bigger', () => {
  const game = newGame('Mountain', 'Plains');
  put(game, 0, 'Blossoming Tortoise');
  const bivouac = put(game, 0, 'Restless Bivouac');
  put(game, 0, 'Mountain');
  put(game, 0, 'Plains');
  ok(game, 0, { type: 'activate', permanent: bivouac.id, ability: 0 });
  settle(game);
  assert.equal(game.battlefield.filter((x: any) => x.tapped).length, 2, 'it cost {R}{W}');
  assert.deepEqual(stats(game, bivouac), [3, 3], 'a 2/2 Ox and +1/+1 from the Tortoise');
  assert.deepEqual(game.colorsOf(bivouac), ['R', 'W']);
  assert.equal(game.hasType(bivouac, 'land'), true);
});

test('Virtue of Strength triples the mana of basic lands only', () => {
  const game = newGame('Forest');
  put(game, 0, 'Virtue of Strength // Garenbrig Growth');
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Llanowar Elves').id });
  assert.equal(game.players[0].pool.length, 2, 'the Forest made three green mana and one was spent');
});

test('Aquatic Alchemist grows for the first instant or sorcery each turn only', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const alchemist = put(game, 0, 'Aquatic Alchemist // Bubble Up');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  assert.deepEqual(stats(game, alchemist), [3, 3]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  assert.deepEqual(stats(game, alchemist), [3, 3]);
});

test('Imodane copies the damage of a spell that targets only that creature', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Imodane, the Pyrohammer');
  const angel = put(game, 1, 'Serra Angel');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: [angel.id] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16, 'a spell aimed at the player is not copied');
});

test('Johann casts one instant or sorcery from the top of the library each turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Johann, Apprentice Sorcerer');
  const { library } = game.players[0];
  const first = makeCard(game, 0, 'Shock');
  const second = makeCard(game, 0, 'Shock');
  library.unshift(first, second);
  assert.equal(game.view(0).players[0].libraryTop, 'Shock');
  ok(game, 0, { type: 'cast', card: first.id, targets: ['P1'] });
  settle(game);
  rejected(game, 0, { type: 'cast', card: second.id, targets: ['P1'] });
});

test('Likeness Looter copies a creature card of mana value X and keeps flying and the ability', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const looter = put(game, 0, 'Likeness Looter');
  const angel = makeCard(game, 0, 'Serra Angel');
  game.players[0].graveyard.push(angel);
  rejected(game, 0, { type: 'activate', permanent: looter.id, ability: 1, x: 4, targets: [angel.id] });
  lands(game, 0, 'Island', 1);
  ok(game, 0, { type: 'activate', permanent: looter.id, ability: 1, x: 5, targets: [angel.id] });
  settle(game);
  assert.equal(game.defOf(looter).name, 'Serra Angel');
  assert.deepEqual(stats(game, looter), [4, 4]);
  assert.equal(game.kws(looter).has('flying'), true);
  assert.ok(
    game.defOf(looter).activated.some((copying: any) => copying.cost.mana?.x),
    'it keeps the copy ability',
  );
});

test('Rowan, Scion of War makes black and red spells cheaper by the life lost this turn', () => {
  const game = newGame('Mountain');
  const rowan = put(game, 0, 'Rowan, Scion of War');
  lands(game, 0, 'Mountain', 1);
  game.life(0, -1);
  ok(game, 0, { type: 'activate', permanent: rowan.id, ability: 0 });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lightning Strike').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17, 'Lightning Strike cost {R}');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Llanowar Elves').id }, 'insufficient_mana');
});

test('Callous Sell-Sword counts creatures that died under your control; Burn Together sacrifices', () => {
  const game = newGame('Swamp', 'Mountain');
  lands(game, 0, 'Swamp', 2);
  const doomed = put(game, 0, 'Bear Cub');
  game.destroy(doomed);
  game.destroy(put(game, 1, 'Bear Cub'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Callous Sell-Sword // Burn Together').id });
  settle(game);
  const [sword] = named(game, 'Callous Sell-Sword // Burn Together');
  assert.equal(sword.counters['+1/+1'], 1, 'only the creature that died under your control counts');
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Callous Sell-Sword // Burn Together').id,
    face: 'Burn Together',
    targets: [sword.id, 'P1'],
  });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(onBf(game, sword), false);
});

test('Expensive Taste hides the cards from their owner and lets the caster play them', () => {
  const game = newGame('Swamp', 'Island');
  lands(game, 0, 'Swamp', 3);
  const top = game.players[1].library.slice(0, 2);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Decadent Dragon // Expensive Taste').id,
    face: 'Expensive Taste',
    targets: ['P1'],
  });
  settle(game);
  assert.ok(top.every((card: any) => game.players[1].exile.includes(card)));
  assert.equal(game.sees(1, top[0]), false);
  assert.equal(game.sees(0, top[0]), true);
  assert.equal(game.grants.get(top[0].id).by, 0);
});

test('Mosswood Dreadknight can be cast from the graveyard as its Adventure until the end of your next turn', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const knight = put(game, 0, 'Mosswood Dreadknight // Dread Whispers');
  game.destroy(knight);
  settle(game);
  const option = () => game.legal(0).cast?.find((entry: any) => entry.card === knight.card.id);
  assert.equal(option().castAs, 'Dread Whispers');
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  assert.ok(option(), 'still there during your next turn');
  until(game, x => x.turn === 4, 'the turn after');
  assert.equal(option(), undefined);
});

test("Agatha's Soul Cauldron lends exiled creature cards' abilities to creatures with +1/+1 counters", () => {
  const game = newGame('Forest');
  const cauldron = put(game, 0, "Agatha's Soul Cauldron");
  const elves = makeCard(game, 1, 'Llanowar Elves');
  game.players[1].graveyard.push(elves);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: cauldron.id, ability: 0, targets: [elves.id] });
  until(game, x => x.pending?.kind === 'targets' || (!x.stack.length && !x.trigQ.length), 'the reflexive trigger');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  settle(game);
  assert.equal(bear.counters['+1/+1'], 1);
  assert.ok(game.players[1].exile.includes(elves));
  assert.ok(game.abilities(bear).length > 0 || game.borrowed(bear).length > 0, 'the Bear has the Elves ability');
});

test('Extraordinary Journey exiles up to X creatures and draws once a turn for creatures from exile', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const bear = put(game, 1, 'Bear Cub');
  const other = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Extraordinary Journey').id, x: 1 });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  assert.equal(game.pending.data.modes[0].targets.length, 1, 'one slot for X = 1');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  settle(game);
  assert.equal(onBf(game, other), true);
  assert.ok(game.players[1].exile.includes(bear.card));
  assert.equal(game.grants.get(bear.card.id).by, 1, 'its owner may play it');
  const before = game.players[0].hand.length;
  game.enter(game.take(bear.card), 1);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'a creature entered from exile');
  const again = makeCard(game, 1, 'Bear Cub');
  game.players[1].exile.push(again);
  game.enter(game.take(again), 1);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'only once each turn');
});

test('Ashiok exiles cards instead of paying life, and counts mana value in exile', () => {
  const game = newGame('Swamp');
  const ashiok = put(game, 0, 'Ashiok, Wicked Manipulator');
  const library = game.players[0].library.length;
  game.payLife(0, 3);
  assert.equal(game.players[0].life, 20);
  assert.equal(game.players[0].library.length, library - 3);
  game.players[0].exile.push(makeCard(game, 0, 'Serra Angel'));
  ashiok.counters.loyalty = 7;
  ok(game, 0, { type: 'activate', permanent: ashiok.id, ability: 2, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].exile.length, 5, 'Serra Angel is 5; basic lands are 0');
});

test("Ashiok's Nightmares get a counter at the beginning of combat once a card was exiled this turn", () => {
  const game = newGame('Swamp');
  const ashiok = put(game, 0, 'Ashiok, Wicked Manipulator');
  ok(game, 0, { type: 'activate', permanent: ashiok.id, ability: 1 });
  settle(game);
  const tokens = game.battlefield.filter((x: any) => x.token && x.ctrl === 0);
  assert.equal(tokens.length, 2);
  game.players[0].exile.push(makeCard(game, 0, 'Bear Cub'));
  until(game, x => x.pending?.kind === 'attackers', 'attackers');
  assert.deepEqual(
    tokens.map((x: any) => x.counters['+1/+1']),
    [1, 1],
  );
});

test('Burn Together cannot have its creature deal damage to itself', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const bear = put(game, 0, 'Bear Cub');
  const card = hand(game, 0, 'Callous Sell-Sword // Burn Together');
  rejected(
    game,
    0,
    { type: 'cast', card: card.id, face: 'Burn Together', targets: [bear.id, bear.id] },
    'illegal_target',
  );
  ok(game, 0, { type: 'cast', card: card.id, face: 'Burn Together', targets: [bear.id, 'P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(onBf(game, bear), false);
});

test("Agatha of the Vile Cauldron takes her power off her creatures' abilities, leaving at least one mana", () => {
  const game = newGame('Mountain');
  const agatha = put(game, 0, 'Agatha of the Vile Cauldron');
  const [pump] = game.abilities(agatha);
  assert.deepEqual(game.abilityCost(0, pump, agatha), { generic: 3, pips: [['R'], ['G']] });
  agatha.mods.push({ p: 9, t: 0, kws: [] });
  assert.equal(game.abilityCost(0, pump, agatha).generic, 0, 'only the generic mana comes off');
});

test('Graceful Takedown has every enchanted creature and up to one other deal damage equal to its power', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const enchanted = [put(game, 0, 'Bear Cub'), put(game, 0, 'Savannah Lions')];
  for (const creature of enchanted) {
    put(game, 0, 'Chorale of the Void', { attachTo: creature.id });
  }
  const plain = put(game, 0, 'Bear Cub');
  const big = put(game, 1, 'Bear Cub');
  big.counters['+1/+1'] = 3; // a 5/5
  const spell = hand(game, 0, 'Graceful Takedown');
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === spell.id);
  assert.equal(option.modes[0].targets.length, 4, 'two enchanted creatures, one other and the victim');
  rejected(game, 0, { type: 'cast', card: spell.id, targets: [plain.id, null, null, big.id] });
  ok(game, 0, { type: 'cast', card: spell.id, targets: [enchanted[0].id, enchanted[1].id, plain.id, big.id] });
  resolveAll(game);
  assert.equal(game.battlefield.includes(big), false, '2 + 1 + 2 damage');
});

test('Heartflame Duelist gives its controller’s instant and sorcery spells lifelink', () => {
  const game = newGame('Mountain', 'Mountain');
  put(game, 0, 'Heartflame Duelist // Heartflame Slash');
  lands(game, 0, 'Mountain', 3);
  const card = hand(game, 0, 'Heartflame Duelist // Heartflame Slash');
  ok(game, 0, { type: 'cast', card: card.id, face: 'Heartflame Slash', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].life, 23);
});

// Runs until a question whose prompt matches, answering the others with the least (trigger order included).
const askedFor = (game: any, prompt: RegExp) =>
  until(game, x => !!x.pending && prompt.test(x.pending.prompt ?? ''), `a question matching ${prompt}`);

test('tapping an opponent’s creature counts only when you tap it, and Sharae draws once a turn however many', () => {
  const game = newGame('Island');
  put(game, 0, 'Solitary Sanctuary');
  const sharae = put(game, 0, 'Sharae of Numbing Depths');
  const sentry = put(game, 0, 'Icewrought Sentry');
  const theirs = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const drawn = game.players[0].hand.length;
  // The opponent taps their own creature while your ability resolves (to pay its cost, say): not you tapping it.
  game.resolving = { id: 's0', ctrl: 0 };
  game.tap(theirs[0], 1);
  game.resolving = undefined;
  game.flushBatches();
  assert.equal(game.trigQ.length, 0);
  theirs[0].tapped = false;
  game.queue.push(() => {
    for (const each of theirs) {
      game.exec({ op: 'tap', t: 0 }, { ctrl: 0, targets: [each.id], name: 'test', kws: new Set() });
    }
  });
  game.advance();
  settle(game);
  assert.equal(game.players[0].hand.length, drawn + 1, 'Sharae draws once for both');
  assert.equal(sharae.counters['+1/+1'] ?? 0, 2, 'the Sanctuary puts a counter for each, on the first creature');
  assert.deepEqual(stats(game, sentry), [2 + 4, 3 + 2]);
  for (const each of theirs) {
    each.tapped = false;
  }
  game.queue.push(() =>
    game.exec({ op: 'tap', t: 0 }, { ctrl: 0, targets: [theirs[0].id], name: 'test', kws: new Set() }),
  );
  game.advance();
  settle(game);
  assert.equal(game.players[0].hand.length, drawn + 1, 'not again this turn');
});

test('Hylda offers {1} for each tapped opponent’s creature, then one mode of three', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  put(game, 0, 'Hylda of the Icy Crown');
  const bear = put(game, 1, 'Bear Cub');
  game.queue.push(() => game.exec({ op: 'tap', t: 0 }, { ctrl: 0, targets: [bear.id], name: 'test', kws: new Set() }));
  askedFor(game, /pay \{1\}/);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'targets', 'the mode to choose');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  settle(game);
  assert.equal(named(game, 'Elemental').length, 1);
});

test('Asinine Antics makes all its Cursed Roles in one token event', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const bears = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Asinine Antics').id });
  settle(game);
  assert.equal(named(game, 'Cursed Role').length, 2);
  for (const bear of bears) {
    assert.deepEqual(stats(game, bear), [1, 1]);
  }
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Return Triumphant attaches its Role to a creature that asks a question as it enters', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const automaton = makeCard(game, 0, 'Adaptive Automaton');
  game.players[0].graveyard.push(automaton);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Return Triumphant').id, targets: [automaton.id] });
  settle(game);
  const [returned] = named(game, 'Adaptive Automaton');
  assert.ok(returned, 'the Automaton is back');
  const roles = named(game, 'Young Hero Role');
  assert.equal(roles.length, 1);
  assert.equal(roles[0].attached, returned.id);
});

test('Virtue of Loyalty untaps through the engine, so a creature that cannot untap stays tapped', () => {
  const game = newGame('Plains');
  put(game, 0, 'Virtue of Loyalty // Ardenvale Fealty');
  const free = put(game, 0, 'Bear Cub', { tapped: true });
  const stuck = put(game, 0, 'Bear Cub', { tapped: true });
  grant(game, stuck, "can't become untapped");
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(free.counters['+1/+1'], 1);
  assert.equal(stuck.counters['+1/+1'], 1);
  assert.equal(free.tapped, false);
  assert.equal(stuck.tapped, true);
});

test("Dutiful Griffin's cost cannot use an enchantment that can't be sacrificed", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const griffin = makeCard(game, 0, 'Dutiful Griffin');
  game.players[0].graveyard.push(griffin);
  put(game, 0, 'Hopeful Vigil');
  const kept = put(game, 0, 'Hopeful Vigil');
  grant(game, kept, "can't be sacrificed");
  rejected(game, 0, { type: 'activate', permanent: griffin.id });
});

test('Virtue of Knowledge doubles a trigger of permanents entering together', () => {
  const game = newGame('Island');
  put(game, 0, 'Virtue of Knowledge // Vantress Visions');
  put(game, 0, 'Satoru, the Infiltrator');
  const before = game.players[0].hand.length;
  game.enter(makeCard(game, 0, 'Bear Cub'), 0);
  game.flushBatches();
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, "Satoru's draw triggers twice");
});

test('Vantress Visions cannot copy an ability that cannot be copied', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const smith = put(game, 0, 'Merfolk Coralsmith');
  ok(game, 0, { type: 'activate', permanent: smith.id, ability: 0 });
  const [ability] = game.stack;
  ability.uncopiable = true;
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Virtue of Knowledge // Vantress Visions').id,
    face: 'Vantress Visions',
    targets: [ability.id],
  });
  settle(game);
  assert.deepEqual(stats(game, smith), [3, 2], 'only the original +1/-1 resolved');
});

test('Beseech the Mirror exiles face down and keeps a card whose free cast is abandoned', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  put(game, 1, 'Bear Cub');
  const food = put(game, 0, 'Food', { token: true });
  const grapple = makeCard(game, 0, 'Candy Grapple');
  game.players[0].library.unshift(grapple);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Beseech the Mirror').id, kicked: true, sacrifice: food.id });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: [grapple.id] });
  assert.equal(game.view(1).players[0].exile[0].name, 'face-down card');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(game.pending?.kind, 'targets');
  ok(game, 0, { type: 'choose_targets', cancel: true });
  settle(game);
  assert.ok(game.players[0].hand.includes(grapple), 'the card goes to the hand');
});

const rats = (game: any, playerIndex: number) =>
  game.battlefield.filter(
    (permanent: any) => permanent.ctrl === playerIndex && permanent.token && game.subtypes(permanent).includes('Rat'),
  );

test('Fell Horseman goes to the bottom only as the card that died, not one that left the graveyard since', () => {
  const game = newGame('Swamp');
  const stays = put(game, 0, 'Fell Horseman // Deathly Ride');
  game.destroy(stays);
  // It leaves the graveyard and comes back before its trigger resolves: a new object (CR 400.7).
  game.move(stays.card, 'hand');
  game.move(stays.card, 'graveyard');
  settle(game);
  assert.ok(game.players[0].graveyard.includes(stays.card));
  const goes = put(game, 0, 'Fell Horseman // Deathly Ride');
  game.destroy(goes);
  settle(game);
  assert.equal(game.players[0].library.at(-1), goes.card);
});

test('Not Dead After All returns the card that died, with a Wicked Role, and not a new object of it', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Not Dead After All').id, targets: [bear.id] });
  settle(game);
  game.destroy(bear);
  settle(game);
  const [back] = named(game, 'Bear Cub');
  assert.ok(back?.tapped, 'it returns tapped');
  assert.ok(
    game.battlefield.some((other: any) => other.attached === back.id),
    'with a Role on it',
  );
  const other = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Not Dead After All').id, targets: [other.id] });
  settle(game);
  game.destroy(other);
  game.move(other.card, 'hand');
  game.move(other.card, 'graveyard');
  settle(game);
  assert.ok(game.players[0].graveyard.includes(other.card), 'the new object stays in the graveyard');
});

test('Tangled Colony makes a Rat for all damage dealt to it this turn, in one token event', () => {
  const game = newGame('Swamp');
  const colony = put(game, 0, 'Tangled Colony');
  // One damage as a -1/-1 counter (wither), then two marked: three damage dealt in all.
  game.damagePerm(colony, 1, new Set(['wither']), 1, undefined);
  game.damagePerm(colony, 2, new Set(), 1, undefined);
  game.advance(); // the state-based actions see the lethal damage
  settle(game);
  assert.equal(onBf(game, colony), false);
  assert.equal(rats(game, 0).length, 3);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Stingblade Assassin can destroy a creature dealt damage as -1/-1 counters this turn', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const bear = put(game, 1, 'Bear Cub');
  game.damagePerm(bear, 1, new Set(['wither']), 0, undefined);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stingblade Assassin').id });
  chooseTargets(game, [bear.id]);
  settle(game);
  assert.equal(onBf(game, bear), false);
});

test('Twisted Sewer-Witch puts a Wicked Role on each Rat in one token event', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const vermin = put(game, 0, 'Voracious Vermin');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Twisted Sewer-Witch').id });
  settle(game);
  const [rat] = rats(game, 0);
  for (const host of [vermin, rat]) {
    assert.ok(game.battlefield.some((other: any) => other.attached === host.id && other.token));
  }
  assert.equal(game.players[0].stats.tokenEvents, 2, 'the Rat, then all the Roles');
});

test("Lich-Knights' Conquest, Rankle's Prank and Lord Skitter's Butcher sacrifice, and only what can be", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const food = put(game, 0, 'Food', { token: true });
  const dead = makeCard(game, 0, 'Bear Cub');
  game.players[0].graveyard.push(dead);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Lich-Knights' Conquest").id });
  chooseIds(game, [food.id]);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(named(game, 'Bear Cub').length, 1);

  lands(game, 0, 'Swamp', 4);
  const kept = put(game, 1, 'Bear Cub');
  grant(game, kept, "can't be sacrificed");
  const gone = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Rankle's Prank").id, mode: 2 });
  settle(game);
  assert.equal(onBf(game, kept), true);
  assert.equal(onBf(game, gone), false);
  assert.equal(game.players[1].stats.sacrificed, 1);

  lands(game, 0, 'Swamp', 3);
  for (const bear of named(game, 'Bear Cub')) {
    if (bear.ctrl === 0) {
      grant(game, bear, "can't be sacrificed");
    }
  }
  const cards = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Lord Skitter's Butcher").id });
  until(game, x => x.pending?.kind === 'targets', 'the mode choice');
  ok(game, 0, { type: 'choose_targets', mode: 1, targets: [] });
  until(game, x => !x.stack.length && !x.trigQ.length && x.pending?.kind !== 'targets', 'the trigger to resolve');
  assert.ok(!game.pending?.options?.length, 'no creature is offered');
  assert.equal(game.players[0].hand.length, cards);
});

test('Song of Totentanz makes its Rats in one token event and they get haste too', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const bear = put(game, 0, 'Bear Cub', { sick: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Song of Totentanz').id, x: 3 });
  settle(game);
  const made = game.battlefield.filter((permanent: any) => permanent.token && permanent.ctrl === 0);
  assert.equal(made.length, 3);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  for (const creature of [bear, ...made]) {
    assert.equal(game.kws(creature).has('haste'), true);
  }
});

test('Twisted Fealty untaps through the engine, so a creature that cannot untap stays tapped', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const theirs = put(game, 1, 'Bear Cub', { tapped: true });
  grant(game, theirs, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Twisted Fealty').id, targets: [theirs.id, null] });
  settle(game);
  assert.equal(theirs.ctrl, 0);
  assert.equal(theirs.tapped, true);
});

test("Rotisserie Elemental can't sacrifice itself when it can't be sacrificed", () => {
  const game = newGame('Mountain');
  const elemental = put(game, 0, 'Rotisserie Elemental');
  grant(game, elemental, "can't be sacrificed");
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [elemental.id] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'yes'), 'the sacrifice question');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.ok(onBf(game, elemental));
  assert.equal(elemental.counters.skewer, 1);
  assert.equal(game.players[0].exile.length, 0, 'nothing is exiled');
});

test("Gnawing Crescendo's delayed trigger shows the card's own words", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const card = hand(game, 0, 'Gnawing Crescendo');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  const [trigger] = game.turnTrigs;
  assert.ok(def('Gnawing Crescendo').text.includes(trigger.text.slice(1)));
});

test('Gruff Triplets makes its two copies in one event, even after it has left', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gruff Triplets').id });
  until(game, x => x.trigQ.length > 0 || x.stack.some((item: any) => !item.card), 'the enters trigger');
  until(game, x => x.stack.some((item: any) => !item.card), 'the trigger on the stack');
  const [original] = named(game, 'Gruff Triplets');
  game.leave(original, 'graveyard');
  until(game, x => x.stack.every((item: any) => item.card) && !x.trigQ.length, 'the enters trigger to resolve');
  settle(game);
  assert.equal(named(game, 'Gruff Triplets').filter((permanent: any) => permanent.token).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Gruff Triplets counts its power as it last existed, beside an anthem that died with it', () => {
  const game = newGame('Plains');
  const company = put(game, 0, "Bard's Company");
  const original = put(game, 0, 'Gruff Triplets');
  const token = put(game, 0, 'Gruff Triplets', { token: true });
  game.destroyAll([company, original]);
  settle(game);
  assert.equal(token.counters['+1/+1'], 4);
});

test("The Huntsman's Redemption sacrifices for its search and won't pump one creature twice", () => {
  const game = newGame('Forest');
  const saga = put(game, 0, "The Huntsman's Redemption");
  const bear = put(game, 0, 'Bear Cub');
  const other = put(game, 0, 'Bear Cub');
  saga.counters.lore = 1;
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt.includes('sacrifice'), 'the sacrifice question');
  ok(game, 0, { type: 'choose', ids: [bear.id] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'targets', 'the chapter III targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [other.id, other.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [other.id, null] });
  settle(game);
  assert.deepEqual(stats(game, other), [4, 4]);
});

test("Redtooth Vanguard doesn't return once it has left the graveyard and come back", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const vanguard = makeCard(game, 0, 'Redtooth Vanguard');
  game.players[0].graveyard.push(vanguard);
  game.enter(makeCard(game, 0, 'Pacifism'), 0, { asked: true, attachTo: put(game, 1, 'Bear Cub').id });
  until(game, x => x.stack.length > 0 || !!x.pending, 'the trigger');
  game.move(vanguard, 'exile');
  game.move(vanguard, 'graveyard');
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'yes') || !x.stack.length, 'the payment');
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: ['yes'] });
  }
  settle(game);
  assert.ok(game.players[0].graveyard.includes(vanguard));
});

test("The Apprentice's Folly makes Reflections that copy as Reflections and sacrifices them together", () => {
  const game = newGame('Forest');
  const saga = put(game, 0, "The Apprentice's Folly");
  const bear = put(game, 0, 'Bear Cub');
  game.putCounters(saga, 'lore', 1);
  chooseTargets(game, [bear.id]);
  settle(game);
  const [reflection] = named(game, 'Bear Cub').filter((permanent: any) => permanent.token);
  assert.ok(game.subtypes(reflection).includes('Reflection') && game.kws(reflection).has('haste'));
  game.copyToken(reflection, 0);
  settle(game);
  assert.equal(
    named(game, 'Bear Cub').filter((permanent: any) => game.subtypes(permanent).includes('Reflection')).length,
    2,
  );
  saga.counters.lore = 2;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.deepEqual(named(game, 'Bear Cub'), [bear]);
  assert.equal(game.players[0].stats.sacrificed, 3, 'both Reflections, and the Saga at its last chapter');
});

test('Yenna attaches a copied Aura only where it could enchant, then untaps and scries', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const yenna = put(game, 0, 'Yenna, Redtooth Regent');
  const bear = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  const aura = put(game, 0, "Shardmage's Rescue", { attachTo: bear.id });
  ok(game, 0, { type: 'activate', permanent: yenna.id, ability: 0, targets: [aura.id] });
  until(game, x => x.pending?.prompt?.includes('attached to'), 'the host question');
  const ids = game.pending.options.map((option: any) => option.id);
  assert.ok(ids.includes(bear.id) && !ids.includes(theirs.id));
  ok(game, 0, { type: 'choose', ids: [bear.id] });
  settle(game);
  assert.equal(named(game, "Shardmage's Rescue").length, 2);
  assert.equal(yenna.tapped, false);
});

test('Ogre Chitterlord and Have for Dinner make their tokens in one token event', () => {
  const game = newGame('Mountain', 'Plains');
  lands(game, 0, 'Mountain', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ogre Chitterlord').id });
  settle(game);
  assert.equal(rats(game, 0).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);

  lands(game, 0, 'Plains', 2);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Devouring Sugarmaw // Have for Dinner').id,
    face: 'Have for Dinner',
  });
  settle(game);
  assert.equal(named(game, 'Food').length, 1);
  assert.equal(game.players[0].stats.tokenEvents, 2, 'the Human and the Food together');
});

test('Devouring Sugarmaw, Malevolent Witchkite and Provisions Merchant sacrifice, and only what can be', () => {
  const game = newGame('Swamp');
  const maw = put(game, 0, 'Devouring Sugarmaw // Have for Dinner');
  const food = put(game, 0, 'Food', { token: true });
  const kept = put(game, 0, 'Food', { token: true });
  grant(game, kept, "can't be sacrificed");
  until(game, x => x.turn === 3 && x.step === 'upkeep' && !!x.pending, 'your next upkeep');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [food.id],
  );
  ok(game, 0, { type: 'choose', ids: [food.id] });
  settle(game);
  assert.equal(maw.tapped, false);
  assert.equal(game.players[0].stats.sacrificed, 1);

  until(game, x => x.step === 'main1', 'the main phase');
  lands(game, 0, 'Swamp', 6);
  const treasure = put(game, 0, 'Treasure', { token: true });
  const cards = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Malevolent Witchkite').id });
  until(game, x => !!x.pending?.prompt?.includes('then draw'), 'the sacrifice question');
  assert.ok(!game.pending.options.some((option: any) => option.id === kept.id));
  ok(game, 0, { type: 'choose', ids: [treasure.id] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 2);
  assert.equal(game.players[0].hand.length, cards + 1);

  const merchant = put(game, 0, 'Provisions Merchant');
  const meal = put(game, 0, 'Food', { token: true });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [merchant.id] });
  until(game, x => !!x.pending?.prompt?.includes('sacrifice a Food'), 'the Food question');
  assert.ok(!game.pending.options.some((option: any) => option.id === kept.id));
  ok(game, 0, { type: 'choose', ids: [meal.id] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 3);
  assert.deepEqual(stats(game, merchant), [4, 4]);
});

test("Eriette's Tempting Apple untaps through the engine, so a creature that cannot untap stays tapped", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const bear = put(game, 1, 'Bear Cub', { tapped: true });
  grant(game, bear, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Eriette's Tempting Apple").id });
  chooseTargets(game, [bear.id]);
  settle(game);
  assert.equal(bear.ctrl, 0);
  assert.equal(bear.tapped, true);
});

test('Stolen Goodies needs at least one target', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Bear Cub');
  const card = hand(game, 0, 'Picnic Ruiner // Stolen Goodies');
  rejected(game, 0, { type: 'cast', card: card.id, face: 'Stolen Goodies', targets: [null, null, null] });
});

test("Syr Ginger's ability can't be activated when it can't be sacrificed", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const ginger = put(game, 0, 'Syr Ginger, the Meal Ender');
  grant(game, ginger, "can't be sacrificed");
  rejected(game, 0, { type: 'activate', permanent: ginger.id, ability: 0 }, 'cannot_pay');
  assert.equal(onBf(game, ginger), true);
});

test('The Irencrag triggers for a creature that is legendary as it enters, not for its card alone', () => {
  const game = newGame('Forest');
  put(game, 0, 'The Irencrag');
  game.enter(makeCard(game, 0, 'Syr Ginger, the Meal Ender'), 0, { perma: [{ legendary: false }] });
  game.flushBatches();
  assert.equal(game.trigQ.length, 0);
  game.enter(makeCard(game, 0, 'Syr Ginger, the Meal Ender'), 0);
  game.flushBatches();
  assert.equal(game.trigQ.length, 1);
});

test('Become Brutes makes both Monster Roles in one token event', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const bears = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Become Brutes').id, targets: bears.map(bear => bear.id) });
  settle(game);
  for (const bear of bears) {
    assert.deepEqual(stats(game, bear), [3, 3]);
  }
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Wildwood Mentor pumps by the power it had when it has left before its trigger resolves', () => {
  const game = newGame('Forest');
  const mentor = put(game, 0, 'Wildwood Mentor');
  game.putCounters(mentor, '+1/+1', 2);
  const bear = put(game, 0, 'Bear Cub');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [mentor.id, bear.id] });
  chooseTargets(game, [bear.id]);
  game.leave(mentor, 'graveyard');
  settle(game);
  assert.deepEqual(stats(game, bear), [2 + 3, 2 + 3]);
});

test('Spider Food can destroy an artifact without flying, but a creature only with flying', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const vault = put(game, 1, "Collector's Vault");
  const bear = put(game, 1, 'Bear Cub');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Spider Food').id, targets: [bear.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spider Food').id, targets: [vault.id] });
  settle(game);
  assert.equal(onBf(game, vault), false);
  assert.equal(named(game, 'Food').length, 1);
});

test("Bestial Bloodline's graveyard ability does nothing once the card has left the graveyard", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const card = makeCard(game, 0, 'Bestial Bloodline');
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'activate', permanent: card.id });
  game.move(card, 'exile');
  settle(game);
  assert.equal(game.players[0].exile.includes(card), true);
  assert.equal(game.players[0].hand.includes(card), false);
});

test("Rootrider Faun's and Scarecrow Guide's costed mana abilities don't use the stack", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const faun = put(game, 0, 'Rootrider Faun');
  const guide = put(game, 0, 'Scarecrow Guide');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(faun.tapped, true, 'a Forest paid {1} and the Faun made the blue mana');
  ok(game, 0, { type: 'activate', permanent: guide.id, ability: 0 });
  assert.equal(game.stack.length, 1, 'only the Turtle');
  assert.equal(game.players[0].pool.length > 0, true);
});

test('Free the Fae mills through game.mill, so a mill replacement changes how many', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  put(game, 1, 'The Water Crystal');
  for (let i = 0; i < 10; i += 1) {
    game.players[0].library.unshift(makeCard(game, 0, 'Bear Cub'));
  }
  const graveyard = game.players[0].graveyard.length;
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Picklock Prankster // Free the Fae').id,
    face: 'Free the Fae',
  });
  settle(game);
  assert.equal(game.players[0].graveyard.length - graveyard, 8);
});

test('Take It Back exiles a flashback spell instead of returning it to hand', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  lands(game, 0, 'Island', 3);
  const card = makeCard(game, 0, "Auron's Inspiration");
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'cast', card: card.id });
  const item = game.stack.at(-1);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Spellscorn Coven // Take It Back').id,
    face: 'Take It Back',
    targets: [item.id],
  });
  settle(game);
  assert.equal(game.players[0].exile.includes(card), true);
  assert.equal(game.players[0].hand.includes(card), false);
});

test('The Irencrag does not trigger for a token copy of a legendary creature that is made not legendary', () => {
  const game = newGame('Forest');
  put(game, 0, 'The Irencrag');
  const ginger = put(game, 0, 'Syr Ginger, the Meal Ender');
  game.createTokens(0, [{ copyOf: ginger, n: 1, nonLegend: true }]);
  game.flushBatches();
  assert.equal(game.trigQ.length, 0);
});
