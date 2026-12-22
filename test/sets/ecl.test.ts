import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def, tokenName } from '../../src/cards.ts';
import {
  combat,
  hand,
  inZone,
  lands,
  makeCard,
  newGame,
  ok,
  put,
  rejected,
  resolveAll,
  until,
} from '../rules/harness.ts';

// Checks for Lorwyn Eclipsed's hand-written cards, each driven through the engine the way a player would.
const MINUS = '-1/-1';
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(card);
  return card;
};
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const stats = (game: any, permanent: any) => [game.power(permanent), game.toughness(permanent)];

test('-1/-1 counters shrink a creature, cancel +1/+1 counters and kill at zero toughness', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burdened Stoneback').id });
  settle(game);
  const [giant] = named(game, 'Burdened Stoneback');
  assert.deepEqual(stats(game, giant), [2, 2]);
  game.putCounters(giant, '+1/+1', 1);
  game.advance();
  assert.deepEqual([giant.counters[MINUS], giant.counters['+1/+1']], [1, 0]);
  // Removing a counter is the cost of its ability, which is a sorcery-speed one.
  ok(game, 0, { type: 'activate', permanent: giant.id, ability: 0, targets: [giant.id] });
  if (game.pending) {
    choose(game, MINUS);
  }
  settle(game);
  assert.deepEqual(stats(game, giant), [4, 4]);
  assert.equal(game.kws(giant).has('indestructible'), true);
  rejected(game, 0, { type: 'activate', permanent: giant.id, ability: 0, targets: [giant.id] });
  const bear = put(game, 1, 'Bear Cub');
  game.putCounters(bear, MINUS, 2);
  game.advance();
  assert.equal(game.battlefield.includes(bear), false);
});

test('a changeling is every creature type, on the battlefield and in the hand', () => {
  const game = newGame('Plains');
  const wayfinder = put(game, 0, 'Changeling Wayfinder');
  assert.equal(game.subtypes(wayfinder).includes('Kithkin'), true);
  assert.equal(game.subtypes(wayfinder).includes('Merfolk'), true);
  assert.equal(def('Crib Swap').subtypes.includes('Goblin'), true);
  // So it can be beheld: the Aspirant is cast for {W} by revealing it, and costs {2} more without it.
  lands(game, 0, 'Plains', 1);
  const aspirant = hand(game, 0, 'Kinsbaile Aspirant');
  game.leave(wayfinder, 'exile');
  rejected(game, 0, { type: 'cast', card: aspirant.id });
  hand(game, 0, 'Changeling Wayfinder');
  ok(game, 0, { type: 'cast', card: aspirant.id });
  settle(game);
  assert.equal(named(game, 'Kinsbaile Aspirant').length, 1);
});

test('a champion exiles what it beholds and gives it back when it leaves', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const champion = hand(game, 0, 'Champion of the Clachan');
  rejected(game, 0, { type: 'cast', card: champion.id });
  const aspirant = put(game, 0, 'Kinsbaile Aspirant');
  ok(game, 0, { type: 'cast', card: champion.id });
  if (game.pending) {
    choose(game, game.pending.options[0].id);
  }
  assert.equal(game.battlefield.includes(aspirant), false);
  settle(game);
  const [knight] = named(game, 'Champion of the Clachan');
  assert.deepEqual(knight.held, [aspirant.card]);
  const other = put(game, 0, 'Kinsbaile Aspirant');
  assert.deepEqual(stats(game, other), [3, 2]);
  game.leave(knight, 'graveyard');
  settle(game);
  assert.equal(game.players[0].hand.includes(aspirant.card), true);
});

test('Pyrrhic Strike takes both modes only when two counters were put on a creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const rock = put(game, 1, 'Eye of Jace');
  const giant = put(game, 1, 'Ordinary Bear');
  const strike = hand(game, 0, 'Pyrrhic Strike');
  rejected(game, 0, { type: 'cast', card: strike.id, mode: 2, targets: [rock.id, giant.id] });
  rejected(game, 0, { type: 'cast', card: strike.id, mode: 2, targets: [rock.id, giant.id], kicked: true });
  const mine = put(game, 0, 'Ordinary Bear');
  rejected(game, 0, { type: 'cast', card: strike.id, mode: 0, targets: [rock.id], kicked: true });
  ok(game, 0, { type: 'cast', card: strike.id, mode: 2, targets: [rock.id, giant.id], kicked: true });
  settle(game);
  assert.equal(mine.counters[MINUS], 2);
  assert.equal(game.battlefield.includes(rock) || game.battlefield.includes(giant), false);
});

test('Slumbering Walker chooses its target only after a counter is removed', () => {
  const game = newGame('Plains');
  const walker = put(game, 0, 'Slumbering Walker');
  const bear = bury(game, 0, 'Bear Cub');
  bury(game, 0, 'Ordinary Bear');
  until(game, x => x.step === 'end' && x.stack.length > 0, 'the end step trigger');
  assert.deepEqual(game.stack.at(-1).targets, []);
  until(game, x => x.pending?.kind === 'choose', 'the question');
  choose(game, 'yes');
  if (game.pending?.kind === 'choose') {
    choose(game, MINUS);
  }
  until(game, x => x.pending?.kind === 'targets' || x.stack.length > 0, 'the reflexive trigger');
  if (game.pending) {
    // The larger Bear has power 4 and is not offered.
    assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [bear.id]);
    ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  }
  until(game, x => named(x, 'Bear Cub').length === 1, 'the Cub to return');
  assert.equal(walker.counters[MINUS], 1);
});

test('Winnowing keeps the chosen creatures and what shares a type with them', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const aspirant = put(game, 0, 'Kinsbaile Aspirant');
  const changeling = put(game, 0, 'Changeling Wayfinder');
  const giant = put(game, 0, 'Ordinary Bear');
  const bear = put(game, 1, 'Bear Cub');
  const theirs = put(game, 1, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Winnowing').id });
  until(game, x => x.pending?.kind === 'choose', 'the first choice');
  choose(game, aspirant.id);
  until(game, x => x.pending?.kind === 'choose', 'the second choice');
  choose(game, bear.id);
  settle(game);
  assert.deepEqual(
    [aspirant, changeling, giant, bear, theirs].map(permanent => game.battlefield.includes(permanent)),
    [true, true, false, true, false],
  );
});

test('blight is paid as a cost, or mana is paid in its place', () => {
  const game = newGame('Forest', 'Island');
  lands(game, 0, 'Forest', 2);
  lands(game, 1, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  ok(game, 0, { type: 'pass' });
  const [spellItem] = game.stack;
  const unraveling = hand(game, 1, 'Wild Unraveling');
  // No creature to blight and no third land for the {1}.
  rejected(game, 1, { type: 'cast', card: unraveling.id, targets: [spellItem.id] });
  const turtle = put(game, 1, 'Aegis Turtle');
  ok(game, 1, { type: 'cast', card: unraveling.id, targets: [spellItem.id] });
  assert.equal(turtle.counters[MINUS], 2);
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 0);
  assert.deepEqual(stats(game, turtle), [-2, 3]);
});

test('vivid counts the colors among the permanents you control', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  put(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shimmercreep').id });
  settle(game);
  // White from the Lions and black from the Shimmercreep itself; lands have no color.
  assert.deepEqual([game.players[0].life, game.players[1].life], [22, 18]);
});

test('Unbury returns two cards only when they share a creature type', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const [cub, bear, lions] = ['Bear Cub', 'Ordinary Bear', 'Savannah Lions'].map(name => bury(game, 0, name));
  const first = hand(game, 0, 'Unbury');
  rejected(game, 0, { type: 'cast', card: first.id, mode: 1, targets: [cub.id, lions.id] });
  rejected(game, 0, { type: 'cast', card: first.id, mode: 1, targets: [cub.id, cub.id] });
  ok(game, 0, { type: 'cast', card: first.id, mode: 1, targets: [cub.id, bear.id] });
  settle(game);
  assert.deepEqual(
    [cub, bear, lions].map(card => game.players[0].hand.includes(card)),
    [true, true, false],
  );
});

test('Gutsplitter Gang costs 3 life in a turn its controller does not blight', () => {
  const game = newGame('Swamp');
  const gang = put(game, 0, 'Gutsplitter Gang');
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the question on its controller’s next turn');
  choose(game, 'no');
  settle(game);
  assert.equal(game.players[0].life, 17);
  assert.equal(gang.counters[MINUS] ?? 0, 0);
});

test('Soul Immolation takes X from the counters its caster blights', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const turtle = put(game, 0, 'Aegis Turtle');
  const cub = put(game, 1, 'Bear Cub');
  const bear = put(game, 1, 'Ordinary Bear');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Soul Immolation').id });
  // The Turtle has toughness 5, so X is offered from 0 to 5.
  assert.equal(game.pending.options.length, 6);
  choose(game, '3');
  if (game.pending) {
    choose(game, turtle.id);
  }
  settle(game);
  assert.equal(turtle.counters[MINUS], 3);
  assert.equal(game.players[1].life, 17);
  assert.deepEqual([game.battlefield.includes(cub), game.battlefield.includes(bear), bear.damage], [false, true, 3]);
});

test('Soulbright Seeker adds mana the third time its ability resolves in a turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const seeker = put(game, 0, 'Soulbright Seeker');
  for (const expected of [0, 0, 4]) {
    ok(game, 0, { type: 'activate', permanent: seeker.id, ability: 0, targets: [seeker.id] });
    until(game, x => !x.stack.length, 'the ability to resolve');
    assert.equal(game.players[0].pool.length, expected);
  }
  assert.equal(game.kws(seeker).has('trample'), true);
});

test("Squawkroaster's power is the number of colors, wherever the card is", () => {
  const game = newGame('Mountain');
  const roaster = put(game, 0, 'Squawkroaster');
  assert.deepEqual(stats(game, roaster), [1, 4]);
  put(game, 0, 'Savannah Lions');
  put(game, 0, 'Aegis Turtle');
  assert.deepEqual(stats(game, roaster), [3, 4]);
  // In the graveyard it has power 2 with two colors left, so Slumbering Walker's reflexive trigger may take it.
  game.leave(roaster, 'graveyard');
  put(game, 0, 'Slumbering Walker');
  until(game, x => x.step === 'end' && x.pending?.kind === 'choose', 'the end step question');
  choose(game, 'yes');
  if (game.pending?.kind === 'choose') {
    choose(game, MINUS);
  }
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  ok(game, 0, { type: 'choose_targets', targets: [roaster.card.id] });
  until(game, x => named(x, 'Squawkroaster').length === 1, 'Squawkroaster to return');
});

test('an Eclipsed creature takes only one of the kinds of card it names', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const { library } = game.players[0];
  const [lions, elf] = ['Savannah Lions', 'Lys Alana Dignitary'].map(name => makeCard(game, 0, name));
  library.unshift(lions, elf);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Eclipsed Elf').id });
  until(game, x => x.pending?.kind === 'choose', 'the look at the top four cards');
  // The Elf and the two Forests are offered; the Cat is not.
  const offered = game.pending.options.map((option: any) => option.label);
  assert.deepEqual([offered.includes('Savannah Lions'), offered.includes('Lys Alana Dignitary')], [false, true]);
  choose(game, elf.id);
  settle(game);
  assert.equal(game.players[0].hand.includes(elf), true);
  assert.equal(library.slice(-3).includes(lions), true);
});

test('Trystan mills on each transformation and drains only for an exiled Elf', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Swamp', 1);
  const trystan = put(game, 0, 'Trystan, Callous Cultivator // Trystan, Penitent Culler');
  const elf = bury(game, 0, 'Lys Alana Dignitary');
  game.transform(trystan);
  assert.equal(game.defOf(trystan).name, 'Trystan, Penitent Culler');
  until(game, x => x.pending?.kind === 'choose', 'the choice of an Elf card');
  choose(game, elf.id);
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.players[0].graveyard.length, 3);
  game.transform(trystan);
  settle(game);
  // Back on the front face: three more cards, and no Elf card is left in the graveyard to gain life from.
  assert.deepEqual([game.players[0].graveyard.length, game.players[0].life], [6, 20]);
});

test('Springleaf Drum taps a creature you control for one mana of any color', () => {
  const game = newGame('Plains');
  const drum = put(game, 0, 'Springleaf Drum');
  rejected(game, 0, { type: 'activate', permanent: drum.id, ability: 0 }, 'cannot_pay');
  const giant = put(game, 0, 'Burdened Stoneback', { sick: true });
  ok(game, 0, { type: 'activate', permanent: drum.id, ability: 0 });
  if (game.pending) {
    choose(game, giant.id);
  }
  assert.deepEqual([drum.tapped, giant.tapped, game.stack.length], [true, true, 0]);
  assert.deepEqual(game.players[0].pool, [['W', 'U', 'B', 'R', 'G']]);
});

test('Deceit does what the colors of the mana spent on it allow, and evoke sacrifices it', () => {
  const game = newGame('Island', 'Swamp');
  lands(game, 0, 'Island', 6);
  const giant = put(game, 1, 'Burdened Stoneback');
  const deceit = hand(game, 0, 'Deceit');
  ok(game, 0, { type: 'cast', card: deceit.id, spend: ['U', 'U'] });
  until(game, x => x.pending?.kind === 'targets', 'the blue ability to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [giant.id] });
  settle(game);
  assert.equal(game.players[1].hand.includes(giant.card), true, 'the blue ability returned it');
  assert.equal(named(game, 'Deceit').length, 1, 'cast for its mana cost it stays');
  // Evoked with black mana: the black ability and the sacrifice, and not the blue ability.
  until(game, x => x.turn === 3 && x.step === 'main1' && !x.pending, 'my next turn');
  lands(game, 0, 'Swamp', 2);
  for (const island of named(game, 'Island')) {
    island.tapped = true;
  }
  const before = game.players[1].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deceit').id, alt: true, spend: ['B', 'B'] });
  settle(game);
  assert.equal(game.players[1].hand.length, before - 1, 'the opponent discarded the creature card');
  assert.equal(named(game, 'Deceit').length, 1, 'the evoked one was sacrificed');
});

test('Sapling Nursery costs less for Forests, makes Treefolk on landfall and exiles itself to protect them', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sapling Nursery').id });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 2, 'it cost {G}{G}');
  ok(game, 0, { type: 'play_land', card: game.players[0].hand.find((card: any) => card.name === 'Forest').id });
  settle(game);
  const [tree] = named(game, 'Treefolk');
  assert.equal(game.kws(tree).has('reach'), true);
  const giant = put(game, 0, 'Burdened Stoneback');
  const [nursery] = named(game, 'Sapling Nursery');
  ok(game, 0, { type: 'activate', permanent: nursery.id, ability: 0 });
  settle(game);
  assert.equal(
    game.players[0].exile.some((card: any) => card.name === 'Sapling Nursery'),
    true,
  );
  const forest = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Forest');
  assert.deepEqual(
    [tree, forest, giant].map(permanent => game.kws(permanent).has('indestructible')),
    [true, true, false],
  );
});

test('Oko weakens a creature until its next turn, transforms for {G} and makes an emblem for a chosen type', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const oko = put(game, 0, 'Oko, Lorwyn Liege // Oko, Shadowmoor Scion');
  const bear = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: oko.id, ability: 1, targets: [bear.id] });
  settle(game);
  assert.equal(game.power(bear), 0);
  until(game, x => x.turn === 2, "the opponent's turn");
  assert.equal(game.power(bear), 0, 'it lasts through the opponent’s turn');
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the first main phase question');
  assert.equal(game.power(bear), 2, 'and ends as Oko’s controller’s next turn begins');
  choose(game, 'yes');
  settle(game);
  assert.deepEqual([game.defOf(oko).name, oko.counters.loyalty], ['Oko, Shadowmoor Scion', 4]);
  oko.counters.loyalty = 6;
  ok(game, 0, { type: 'activate', permanent: oko.id, ability: 2 });
  until(game, x => x.pending?.kind === 'choose', 'the creature type');
  choose(game, 'Bear');
  settle(game);
  const mine = put(game, 0, 'Bear Cub');
  assert.deepEqual(stats(game, mine), [5, 5]);
  assert.equal(game.kws(mine).has('hexproof') && game.kws(mine).has('vigilance'), true);
  assert.deepEqual(stats(game, bear), [2, 2], 'the emblem is for its owner’s creatures only');
});

test('Aurora Awakener reveals until it has found as many permanent cards as there are colors', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  put(game, 0, 'Savannah Lions');
  const { library } = game.players[0];
  const [spry, cub, lions, bear] = ['Spry and Mighty', 'Bear Cub', 'Savannah Lions', 'Ordinary Bear'].map(name =>
    makeCard(game, 0, name),
  );
  library.unshift(spry, cub, lions, bear);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Aurora Awakener').id });
  until(game, x => x.pending?.kind === 'choose', 'the revealed cards');
  // White and green: two permanent cards are revealed, and the sorcery before them.
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [cub.id, lions.id],
  );
  choose(game, cub.id);
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 1);
  assert.equal(library[0], bear);
  assert.deepEqual(new Set(library.slice(-2)), new Set([spry, lions]));
});

test('Celestial Reunion puts the found card onto the battlefield only when the beheld type matches', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  put(game, 0, 'Kinsbaile Aspirant');
  put(game, 0, 'Kinsbaile Aspirant');
  const { library } = game.players[0];
  const [kithkin, cub] = ['Kinsbaile Aspirant', 'Bear Cub'].map(name => makeCard(game, 0, name));
  library.unshift(kithkin, cub);
  const reunion = hand(game, 0, 'Celestial Reunion');
  ok(game, 0, { type: 'cast', card: reunion.id, x: 2, kicked: true });
  until(game, x => x.pending?.kind === 'choose', 'the creature type');
  choose(game, 'Kithkin');
  choose(game, ...game.pending.options.map((option: any) => option.id));
  until(game, x => x.pending?.kind === 'choose', 'the search');
  choose(game, kithkin.id);
  settle(game);
  assert.equal(named(game, 'Kinsbaile Aspirant').length, 3);
  // Without the additional cost a found card goes to the hand.
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Celestial Reunion').id, x: 2 });
  until(game, x => x.pending?.kind === 'choose', 'the second search');
  choose(game, game.players[0].library.find((card: any) => card.name === 'Bear Cub').id);
  settle(game);
  assert.equal(game.players[0].hand.includes(cub), true);
});

test('Prismabasher takes as many targets as there are colors and gives each +X/+X', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  const [lions, cub, bear] = ['Savannah Lions', 'Bear Cub', 'Ordinary Bear'].map(name => put(game, 0, name));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Prismabasher').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  const slots = game.pending.data.modes[0].targets;
  assert.deepEqual(
    slots.map((slot: any) => slot.candidates.length > 0),
    [true, true, false, false, false],
  );
  ok(game, 0, { type: 'choose_targets', targets: [lions.id, cub.id, null, null, null] });
  settle(game);
  assert.deepEqual([stats(game, lions), stats(game, cub), stats(game, bear)], [[4, 3], [4, 4], stats(game, bear)]);
  assert.equal(game.power(bear), 4);
});

test('Spry and Mighty draws and pumps by the difference between the two powers', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const lions = put(game, 0, 'Savannah Lions');
  const bear = put(game, 0, 'Ordinary Bear');
  put(game, 0, 'Bear Cub');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spry and Mighty').id });
  until(game, x => x.pending?.kind === 'choose', 'the two creatures');
  choose(game, lions.id, bear.id);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.deepEqual(
    [stats(game, lions), stats(game, bear)],
    [
      [4, 3],
      [6, 7],
    ],
  );
  assert.equal(game.kws(lions).has('trample'), true);
});

test('Spry and Mighty does nothing for a player who controls only one creature', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const lions = put(game, 0, 'Savannah Lions');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spry and Mighty').id });
  settle(game);
  assert.equal(game.players[0].hand.length, before);
  assert.equal(game.kws(lions).has('trample'), false);
});

test('Aurora Awakener puts Auras onto the battlefield before the permanents revealed with them', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  const lions = put(game, 0, 'Savannah Lions');
  const [fists, cub] = ['Pitiless Fists', 'Bear Cub'].map(name => makeCard(game, 0, name));
  game.players[0].library.unshift(fists, cub);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Aurora Awakener').id });
  until(game, x => x.pending?.kind === 'choose', 'the revealed cards');
  choose(game, fists.id, cub.id);
  until(game, x => x.pending?.kind === 'choose', 'what the Aura enchants');
  assert.equal(
    game.pending.options.some((option: any) => game.perm(option.id)?.card === cub),
    false,
  );
  choose(game, lions.id);
  until(game, x => x.pending?.kind === 'targets', 'the fight target');
  ok(game, 0, { type: 'choose_targets', targets: [null] });
  settle(game);
  assert.deepEqual([named(game, 'Bear Cub').length, game.power(lions)], [1, 4]);
});

test("Ashling's Command deals 2 damage to each creature a target player controls and gives another Treasure", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Mountain', 2);
  const cub = put(game, 1, 'Bear Cub');
  const bear = put(game, 1, 'Ordinary Bear');
  const mine = put(game, 0, 'Savannah Lions');
  // The sixth pair is the third and fourth modes.
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Ashling's Command").id, mode: 5, targets: ['P1', 'P0'] });
  settle(game);
  assert.deepEqual([game.battlefield.includes(cub), bear.damage, game.battlefield.includes(mine)], [false, 2, true]);
  assert.equal(named(game, 'Treasure').filter((permanent: any) => permanent.ctrl === 0).length, 2);
});

test("Brigid's Command makes the creature you control fight the opponent's when fighting is its second mode", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  lands(game, 0, 'Plains', 1);
  const lions = put(game, 0, 'Savannah Lions');
  const cub = put(game, 1, 'Bear Cub');
  // The fifth pair is the Kithkin token and the fight.
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Brigid's Command").id, mode: 4, targets: ['P0', lions.id, cub.id] });
  settle(game);
  assert.deepEqual([game.battlefield.includes(cub), game.battlefield.includes(lions)], [false, false]);
  assert.equal(named(game, 'Kithkin').length, 1);
});

test("Morcant's Loyalist returns another Elf card, never itself", () => {
  const game = newGame('Swamp');
  const loyalist = put(game, 0, "Morcant's Loyalist");
  game.destroy(loyalist);
  settle(game);
  assert.equal(inZone(game, 0, 'graveyard', "Morcant's Loyalist"), true, 'with no other Elf it has no target');
  const elf = bury(game, 0, 'Lys Alana Dignitary');
  const second = put(game, 0, "Morcant's Loyalist");
  game.destroy(second);
  until(game, x => x.pending?.kind === 'targets', 'the target');
  // The first Loyalist is another Elf card by now; the one that just died is not.
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [loyalist.card.id, elf.id]);
  assert.equal(game.pending.data.modes[0].targets[0].candidates.includes(second.card.id), false);
});

test('Bre of Clan Stoutarm casts the first nonland card for free when the life gained covers its mana value', () => {
  const game = newGame('Plains');
  put(game, 0, 'Bre of Clan Stoutarm');
  const { library } = game.players[0];
  const cub = makeCard(game, 0, 'Bear Cub');
  library.splice(1, 0, cub);
  game.life(0, 2);
  until(game, x => x.step === 'end' && x.pending?.kind === 'choose', 'the offer to cast it');
  choose(game, 'yes');
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 1);
  assert.equal(game.players[0].exile.length, 1, 'the land revealed before it stays in exile');
});

test('Doran makes creatures with more toughness than power cheaper and pumps attackers by the difference', () => {
  const game = newGame('Forest');
  put(game, 0, 'Doran, Besieged by Time');
  lands(game, 0, 'Forest', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ordinary Bear').id });
  settle(game);
  const [bear] = named(game, 'Ordinary Bear');
  bear.sick = false;
  combat(game, [bear]);
  assert.deepEqual(stats(game, bear), [5, 6]);
});

test('Dream Harvest exiles until the mana values reach five and lets its caster cast them for free', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const { library } = game.players[1];
  const [cub, lions, bear] = ['Bear Cub', 'Savannah Lions', 'Ordinary Bear'].map(name => makeCard(game, 1, name));
  library.unshift(cub, lions, bear);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dream Harvest').id });
  settle(game);
  assert.deepEqual([...game.players[1].exile], [cub, lions, bear]);
  ok(game, 0, { type: 'cast', card: bear.id });
  settle(game);
  assert.equal(named(game, 'Ordinary Bear')[0]?.ctrl, 0);
});

test('Deepway Navigator gives Merfolk +1/+0 once three Merfolk have attacked', () => {
  const game = newGame('Island');
  const navigator = put(game, 0, 'Deepway Navigator');
  const token = tokenName('Merfolk', 1, 1, ['W', 'U'], ['Merfolk'], false, []);
  const others = [put(game, 0, token, { token: true }), put(game, 0, token, { token: true })];
  assert.equal(game.power(navigator), 2);
  combat(game, [navigator, ...others]);
  assert.deepEqual([game.power(navigator), game.power(others[0])], [3, 2]);
});

test('Abigale takes the abilities of another creature and gives it three keyword counters', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const percher = put(game, 1, 'Rooftop Percher');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Abigale, Eloquent First-Year').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: [percher.id] });
  settle(game);
  assert.ok(game.blanked(percher));
  assert.deepEqual(
    ['flying', 'first strike', 'lifelink'].map(kind => game.kws(percher).has(kind)),
    [true, true, true],
  );
});

test('Maralen lets its controller cast one card it exiled this turn, with mana value up to the Elves and Faeries', () => {
  const game = newGame('Swamp');
  const maralen = put(game, 0, 'Maralen, Fae Ascendant');
  const cards = ['Savannah Lions', 'Savannah Lions', 'Bear Cub'].map(name => makeCard(game, 1, name));
  game.players[1].exile.push(...cards);
  maralen.exiledWith = { turn: game.turn, cards };
  rejected(game, 0, { type: 'cast', card: cards[2].id });
  ok(game, 0, { type: 'cast', card: cards[0].id });
  rejected(game, 0, { type: 'cast', card: cards[1].id });
  settle(game);
  assert.equal(named(game, 'Savannah Lions')[0]?.ctrl, 0);
});

test('Shadow Urchin exiles a card per counter on a dying creature, playable until its next end step', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Shadow Urchin');
  const cub = put(game, 0, 'Bear Cub');
  game.putCounters(cub, MINUS, 1);
  game.destroy(cub);
  settle(game);
  const [card] = game.players[0].exile;
  assert.equal(game.players[0].exile.length, 1);
  assert.equal(game.grants.has(card.id), true);
  until(game, x => x.step === 'end', 'the end step');
  game.advance();
  assert.equal(game.grants.has(card.id), false);
});

test('Wary Farmer surveils only after another creature entered under its controller this turn', () => {
  const game = newGame('Forest');
  put(game, 0, 'Wary Farmer');
  until(game, x => x.step === 'end', 'the first end step');
  assert.equal(game.stack.length + game.trigQ.length, 0);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  put(game, 0, 'Bear Cub');
  until(game, x => x.step === 'end' && x.stack.length > 0, 'the surveil trigger');
});

test('Tam gives other creatures hexproof from their own colors and can make one all colors', () => {
  const game = newGame('Forest');
  const tam = put(game, 0, 'Tam, Mindful First-Year');
  const lions = put(game, 0, 'Savannah Lions');
  assert.deepEqual(
    [game.kws(lions).has('hexproof from white'), game.kws(tam).has('hexproof from green')],
    [true, false],
  );
  ok(game, 0, { type: 'activate', permanent: tam.id, ability: 0, targets: [lions.id] });
  settle(game);
  assert.equal(game.kws(lions).has('hexproof from blue'), true);
});

test('High Perfect Morcant makes each opponent blight 1 and proliferates by tapping three Elves', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  lands(game, 0, 'Swamp', 2);
  const bear = put(game, 1, 'Bear Cub');
  const elves = ['Lys Alana Dignitary', 'Lys Alana Dignitary'].map(name => put(game, 0, name));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'High Perfect Morcant').id });
  settle(game);
  assert.equal(bear.counters[MINUS], 1);
  const [morcant] = named(game, 'High Perfect Morcant');
  ok(game, 0, { type: 'activate', permanent: morcant.id, ability: 0 });
  until(game, x => x.pending?.prompt?.startsWith('Proliferate'), 'the proliferate choice');
  choose(game, bear.id);
  settle(game);
  assert.equal(bear.counters[MINUS], 2);
  assert.equal(
    elves.every(elf => elf.tapped),
    true,
  );
});

test('Lluwen makes a Worm for each land card in the graveyard, the discarded one included', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const lluwen = put(game, 0, 'Lluwen, Imperfect Naturalist');
  bury(game, 0, 'Swamp');
  hand(game, 0, 'Forest');
  ok(game, 0, { type: 'activate', permanent: lluwen.id, ability: 0 });
  if (game.pending?.kind === 'choose') {
    choose(game, game.pending.options[0].id);
  }
  settle(game);
  assert.equal(named(game, 'Worm').length, 2);
});

test('Dawn-Blessed Pennant remembers its type after it is sacrificed to return a card of that type', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dawn-Blessed Pennant').id });
  until(game, x => x.pending?.kind === 'choose', 'the type');
  choose(game, 'Kithkin');
  settle(game);
  const [pennant] = named(game, 'Dawn-Blessed Pennant');
  const aspirant = bury(game, 0, 'Kinsbaile Aspirant');
  bury(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: pennant.id, ability: 0, targets: [aspirant.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(aspirant), true);
});

test("Puca's Eye draws only with five colors among its controller's permanents", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const eye = put(game, 0, "Puca's Eye");
  const lions = put(game, 0, 'Savannah Lions');
  rejected(game, 0, { type: 'activate', permanent: eye.id, ability: 0 });
  lions.mods.push({ p: 0, t: 0, kws: [], colors: ['W', 'U', 'B', 'R', 'G'] });
  ok(game, 0, { type: 'activate', permanent: eye.id, ability: 0 });
});

test('Gathering Stone puts a card of its type into the hand and makes spells of that type cheaper', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const cub = makeCard(game, 0, 'Bear Cub');
  game.players[0].library.unshift(cub);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gathering Stone').id });
  until(game, x => x.pending?.kind === 'choose', 'the type');
  choose(game, 'Bear');
  until(game, x => x.pending?.kind === 'choose', 'the look at the top card');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    ['hand', 'graveyard', 'top'],
  );
  choose(game, 'hand');
  settle(game);
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: cub.id });
});

test('Sanar exiles one revealed card of each color among its permanents, castable this turn', () => {
  const game = newGame('Island');
  put(game, 0, 'Sanar, Innovative First-Year');
  const [turtle, cub] = ['Aegis Turtle', 'Bear Cub'].map(name => makeCard(game, 0, name));
  // The first card is drawn in the draw step before the first main phase.
  game.players[0].library.splice(1, 0, turtle, cub);
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the blue choice');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [turtle.id],
  );
  choose(game, turtle.id);
  settle(game);
  assert.deepEqual([game.players[0].exile.includes(turtle), game.grants.has(turtle.id)], [true, true]);
  assert.equal(game.players[0].library.includes(cub), true);
});

// ------------------------------------------------------------------ second pass

test('Spiral into Solitude stops its creature attacking or blocking, and blights and sacrifices itself to exile it', () => {
  const game = newGame('Plains');
  const bear = put(game, 1, 'Bear Cub');
  const spiral = put(game, 0, 'Spiral into Solitude', { attachTo: bear.id });
  assert.equal(game.kws(bear).has("can't attack or block"), true);
  const mine = put(game, 0, 'Ordinary Bear');
  lands(game, 0, 'Plains', 2);
  ok(game, 0, { type: 'activate', permanent: spiral.id, ability: 0 });
  if (game.pending) {
    choose(game, mine.id);
  }
  settle(game);
  assert.deepEqual([game.battlefield.includes(bear), game.players[1].exile.includes(bear.card)], [false, true]);
  assert.equal(inZone(game, 0, 'graveyard', 'Spiral into Solitude'), true);
  assert.equal(mine.counters[MINUS], 1);
});

test('Flitterwing Nuisance draws for each creature that deals combat damage to a player or a planeswalker', () => {
  const game = newGame('Island');
  const faerie = put(game, 0, 'Flitterwing Nuisance');
  assert.equal(faerie.counters[MINUS], 1);
  const bear = put(game, 0, 'Bear Cub');
  const walker = put(game, 1, 'Ajani Resolute');
  lands(game, 0, 'Island', 3);
  ok(game, 0, { type: 'activate', permanent: faerie.id, ability: 0 });
  if (game.pending) {
    choose(game, MINUS);
  }
  settle(game);
  const before = game.players[0].hand.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, {
    type: 'declare_attackers',
    attackers: [faerie.id, bear.id],
    attackTargets: { [faerie.id]: walker.id },
  });
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[0].hand.length, before + 2);
});

test('Illusion Spinners has flash with a Faerie and hexproof while untapped', () => {
  const game = newGame('Island');
  const spinners = def('Illusion Spinners');
  assert.equal(game.flashed(0, spinners), false);
  put(game, 0, 'Glamer Gifter');
  assert.equal(game.flashed(0, spinners), true);
  assert.equal(game.flashed(0, def('Bear Cub')), false);
  const permanent = put(game, 0, 'Illusion Spinners');
  assert.equal(game.kws(permanent).has('hexproof'), true);
  permanent.tapped = true;
  assert.equal(game.kws(permanent).has('hexproof'), false);
});

test('Noggle the Mind makes its creature a colorless 1/1 Noggle with no abilities', () => {
  const game = newGame('Island');
  const wayfinder = put(game, 1, 'Changeling Wayfinder');
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Noggle the Mind').id, targets: [wayfinder.id] });
  settle(game);
  assert.deepEqual(stats(game, wayfinder), [1, 1]);
  assert.deepEqual(game.colorsOf(wayfinder), []);
  assert.deepEqual(game.subtypes(wayfinder), ['Noggle']);
  assert.ok(game.blanked(wayfinder));
});

test('Sygg gives a combat damage draw as it enters and protection from colors until your next turn on its back', () => {
  const game = newGame('Island');
  const bear = put(game, 0, 'Bear Cub');
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sygg, Wanderwine Wisdom // Sygg, Wanderbrine Shield').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
  settle(game);
  const before = game.players[0].hand.length;
  combat(game, [bear]);
  assert.equal(game.players[0].hand.length, before + 1);
  const [sygg] = named(game, 'Sygg, Wanderwine Wisdom // Sygg, Wanderbrine Shield');
  assert.equal(game.kws(sygg).has("can't be blocked"), true);
  assert.match(
    def('Sygg, Wanderwine Wisdom // Sygg, Wanderbrine Shield').triggers[1].modes[0].text,
    /^target creature/,
  );
  game.transform(sygg);
  assert.equal(game.kws(sygg).has("can't be blocked"), true);
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
  settle(game);
  assert.equal(game.kws(bear).has('protection from red'), true);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.equal(game.kws(bear).has('protection from white'), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  assert.equal(game.kws(bear).has('protection from red'), false);
});

test("Sygg's draw outlasts a loss of abilities that came before it, and not one that came after", () => {
  const drawsFor = (noggledFirst: boolean) => {
    const game = newGame('Island');
    const bear = put(game, 0, 'Bear Cub');
    if (noggledFirst) {
      put(game, 1, 'Noggle the Mind', { attachTo: bear.id });
    }
    lands(game, 0, 'Island', 2);
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sygg, Wanderwine Wisdom // Sygg, Wanderbrine Shield').id });
    until(game, x => x.pending?.kind === 'targets', 'the target');
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
    settle(game);
    if (!noggledFirst) {
      put(game, 1, 'Noggle the Mind', { attachTo: bear.id });
    }
    const before = game.players[0].hand.length;
    combat(game, [bear]);
    return game.players[0].hand.length - before;
  };
  assert.deepEqual([drawsFor(true), drawsFor(false)], [1, 0]);
});

test('Moonshadow loses a -1/-1 counter when permanent cards are put into its controller graveyard', () => {
  const game = newGame('Swamp');
  const shadow = put(game, 0, 'Moonshadow');
  assert.equal(shadow.counters[MINUS], 6);
  bury(game, 0, 'Bear Cub');
  bury(game, 0, 'Shock');
  game.putIntoGraveyard(0);
  settle(game);
  assert.equal(shadow.counters[MINUS], 5);
  bury(game, 0, 'Shock');
  game.putIntoGraveyard(0);
  settle(game);
  assert.equal(shadow.counters[MINUS], 5, 'an instant is not a permanent card');
  bury(game, 1, 'Bear Cub');
  game.putIntoGraveyard(1);
  settle(game);
  assert.equal(shadow.counters[MINUS], 5, "an opponent's graveyard does not count");
});

test('Mornsong Aria stops drawing and life gain, and each draw step costs 3 life for a tutor', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Mornsong Aria');
  const handSize = game.players[0].hand.length;
  game.draw(0, 1);
  game.life(0, 4);
  assert.deepEqual([game.players[0].hand.length, game.players[0].life], [handSize, 20]);
  const opponent = game.players[1].hand.length;
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 1, 'the search');
  assert.equal(game.players[1].life, 17);
  choose(game, game.pending.options[0].id);
  assert.equal(game.players[1].hand.length, opponent + 1, 'the search, and no draw');
});

test('Taster of Wares exiles a revealed card and lets its controller cast an instant while they control it', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Burnout Bashtronaut');
  const shock = hand(game, 1, 'Shock');
  const cub = hand(game, 1, 'Bear Cub');
  lands(game, 0, 'Swamp', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Taster of Wares').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  until(game, x => x.pending?.player === 1, 'the reveal');
  assert.equal(game.pending.min, 2);
  choose(game, shock.id, cub.id);
  choose(game, shock.id);
  settle(game);
  assert.equal(game.players[1].exile.includes(shock), true);
  lands(game, 0, 'Swamp', 1);
  const listed = () => game.legal(0).cast.some((option: any) => option.card === shock.id);
  assert.equal(listed(), true, 'any type of mana may be spent on it');
  game.leave(named(game, 'Taster of Wares')[0], 'graveyard');
  assert.equal(listed(), false);
});

test('Collective Inferno doubles the damage of sources of the chosen type its controller controls', () => {
  const game = newGame('Mountain');
  const inferno = put(game, 0, 'Collective Inferno');
  inferno.note = 'Bear';
  const [bear, lions] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Savannah Lions')];
  combat(game, [bear, lions]);
  assert.equal(game.players[1].life, 20 - 4 - 2);
});

test('Lavaleaper adds another mana of the type a basic land made', () => {
  const game = newGame('Mountain');
  put(game, 1, 'Lavaleaper');
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  assert.deepEqual(game.players[0].pool, [['R']]);
  assert.equal(game.kws(put(game, 0, 'Bear Cub')).has('haste'), true);
});

test('Spinerock Tyrant copies a single-target instant, and both deal damage as -1/-1 counters', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Spinerock Tyrant');
  const [first, second] = [put(game, 1, 'Ordinary Bear'), put(game, 1, 'Ordinary Bear')];
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: [first.id] });
  until(game, x => x.pending?.kind === 'choose', 'the copy');
  choose(game, 'yes');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [second.id] });
  settle(game);
  assert.deepEqual([first.counters[MINUS], second.counters[MINUS]], [2, 2]);
});

test('Kindle the Inner Flame copies a creature with haste until the end step, and flashes back by beholding', () => {
  const game = newGame('Mountain');
  const emberlings = [0, 1].map(() => put(game, 0, "Chandra's Emberling"));
  hand(game, 0, "Chandra's Emberling");
  const kindle = bury(game, 0, 'Kindle the Inner Flame');
  lands(game, 0, 'Mountain', 2);
  ok(game, 0, { type: 'cast', card: kindle.id, targets: [emberlings[0].id] });
  assert.equal(game.pending.min, 3);
  choose(game, ...game.pending.options.map((option: any) => option.id));
  settle(game);
  const tokens = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(tokens.length, 1);
  assert.equal(game.kws(tokens[0]).has('haste'), true);
  assert.equal(game.players[0].exile.includes(kindle), true);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.battlefield.includes(tokens[0]), false);
});

test('Shimmerwilds Growth makes its land the chosen color and adds a mana of it', () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 2);
  const growth = put(game, 0, 'Shimmerwilds Growth', { attachTo: forest.id });
  growth.note = 'U';
  assert.deepEqual(game.colorsOf(forest), ['U']);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  assert.deepEqual(game.players[0].pool, [['U']]);
});

test('Catharsis pumps for red mana and makes no Kithkin without white mana', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Catharsis').id, spend: ['R', 'R'] });
  settle(game);
  const [catharsis] = named(game, 'Catharsis');
  assert.deepEqual(stats(game, catharsis), [4, 5]);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 0);
});

// ------------------------------------------------------------------ mana for spells and abilities of a type

test('Flamebraider adds two mana of any colors for Elemental spells and abilities only', () => {
  const game = newGame('Mountain');
  const braider = put(game, 0, 'Flamebraider');
  assert.ok(game.plan(0, { generic: 0, pips: ['U', 'R'] }, 0, [], 'hand spell creature Elemental'), 'any two colors');
  assert.ok(game.plan(0, { generic: 2, pips: [] }, 0, [], 'ability source:creature source:Elemental'));
  assert.equal(game.plan(0, { generic: 1, pips: [] }, 0, [], 'hand spell creature Elf'), null);
  const index = game.abilities(braider).findIndex((action: any) => action.text.includes('Add two'));
  ok(game, 0, { type: 'activate', permanent: braider.id, ability: index });
  ok(game, 0, { type: 'choose', ids: ['W'] });
  ok(game, 0, { type: 'choose', ids: ['W'] });
  assert.deepEqual(game.players[0].pool, [['W'], ['W']]);
});

test('Eclipsed Realms adds any color for a spell or ability of the type chosen as it entered', () => {
  const game = newGame('Mountain');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Eclipsed Realms').id });
  ok(game, 0, { type: 'choose', ids: ['Elf'] });
  assert.ok(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'hand spell creature Elf'));
  assert.ok(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'ability source:creature source:Elf'));
  assert.equal(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'hand spell creature Goblin'), null);
  assert.ok(game.plan(0, { generic: 1, pips: [] }, 0, [], 'hand spell creature Goblin'), 'its {C} pays for anything');
});

test('Goliath Daydreamer exiles instants and sorceries cast from hand with dream counters, then casts one free', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const goliath = put(game, 0, 'Goliath Daydreamer');
  const strike = hand(game, 0, 'Lightning Strike');
  ok(game, 0, { type: 'cast', card: strike.id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[0].exile.includes(strike), true);
  assert.equal(strike.counters.dream, 1);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [goliath.id] });
  until(game, x => x.pending?.kind === 'choose', 'the card to cast');
  ok(game, 0, { type: 'choose', ids: [strike.id] });
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 14);
});

test("Morningtide's Light exiles any number of creatures until the next end step and shields its controller", () => {
  const game = newGame('Plains', 'Mountain');
  lands(game, 0, 'Plains', 4);
  lands(game, 1, 'Mountain', 1);
  const lions = put(game, 0, 'Savannah Lions');
  const bear = put(game, 1, 'Bear Cub');
  const light = hand(game, 0, "Morningtide's Light");
  ok(game, 0, { type: 'cast', card: light.id, targets: [lions.id, bear.id] });
  resolveAll(game);
  assert.equal(game.players[0].exile.includes(light), true);
  assert.equal(game.players[1].exile.length, 1);
  game.prio = 1;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: ['P0'] });
  resolveAll(game);
  assert.equal(game.players[0].life, 20, 'the damage was prevented');
  until(
    game,
    x => x.battlefield.filter((permanent: any) => !game.hasType(permanent, 'land')).length === 2,
    'the cards to come back',
  );
  assert.equal(game.turn, 1, 'at the end step of the same turn');
  const back = game.battlefield.filter((permanent: any) =>
    ['Savannah Lions', 'Bear Cub'].includes(permanent.card.name),
  );
  assert.deepEqual(back.map((permanent: any) => [permanent.ctrl, permanent.tapped]).sort(), [
    [0, true],
    [1, true],
  ]);
});

test('Kirol copies a triggered ability its controller controls', () => {
  const game = newGame('Mountain');
  const kirol = put(game, 0, 'Kirol, Attentive First-Year');
  put(game, 0, 'Bear Cub');
  game.enter(makeCard(game, 0, 'Firebender Ascension'), 0);
  until(game, x => x.stack.length > 0, 'the enters trigger on the stack');
  ok(game, 0, { type: 'activate', permanent: kirol.id, ability: 0, targets: [game.stack.at(-1).id] });
  resolveAll(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Soldier')).length, 2);
});

test("Hexing Squelcher's spells can't be countered, and its other creatures have its ward", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const squelcher = put(game, 0, 'Hexing Squelcher');
  const bear = put(game, 0, 'Bear Cub');
  const [ward] = game.ward(bear);
  assert.equal(ward.alt, game.defOf(squelcher).wardAlt);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  const shock = game.stack.at(-1);
  game.exec({ op: 'counter', id: shock.id }, { ctrl: 1, targets: [], name: 'test', kws: new Set() });
  assert.equal(game.stack.includes(shock), true);
});

test('Figure of Fable grows one step at a time and ends with protection from its opponent', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 13);
  const figure = put(game, 0, 'Figure of Fable');
  const use = (has: string) => {
    const ability = game.abilities(figure).findIndex((each: any) => each.text.includes(has));
    ok(game, 0, { type: 'activate', permanent: figure.id, ability });
    resolveAll(game);
  };
  use('Kithkin Soldier');
  assert.equal(game.power(figure), 1, 'not a Scout yet');
  use('Kithkin Scout');
  assert.deepEqual([game.power(figure), game.toughness(figure)], [2, 3]);
  use('Kithkin Soldier');
  assert.deepEqual([game.power(figure), game.toughness(figure)], [4, 5]);
  assert.equal(game.candidates({ zone: 'bf' }, 1).includes(figure.id), true);
  use('Kithkin Avatar');
  assert.deepEqual([game.power(figure), game.toughness(figure)], [7, 8]);
  assert.equal(game.candidates({ zone: 'bf' }, 1).includes(figure.id), false);
  assert.equal(game.candidates({ zone: 'bf' }, 0).includes(figure.id), true);
});

test('Mirrormind Crown may turn the first token event of each turn into copies of the equipped creature', () => {
  const game = newGame();
  const crown = put(game, 0, 'Mirrormind Crown');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(game.pending, null, 'unattached, it does nothing');
  const bear = put(game, 0, 'Savannah Lions');
  crown.attached = bear.id;
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  game.createTokens(0, [{ name: 'Treasure', n: 2 }]);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(named(game, 'Savannah Lions').filter((permanent: any) => permanent.token).length, 2);
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(game.pending, null, 'only the first time each turn');
  assert.equal(named(game, 'Treasure').length, 2);
});

test('Raiding Schemes: a noncreature spell has conspire, tapping two creatures sharing its colour to copy it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Raiding Schemes');
  const first = put(game, 0, 'Brazen Scourge');
  const second = put(game, 0, 'Brazen Scourge');
  put(game, 0, 'Savannah Lions');
  const shock = hand(game, 0, 'Shock');
  const option = game.legal(0).cast.find((entry: any) => entry.card === shock.id);
  assert.deepEqual(option.conspireOptions, [first.id, second.id], 'only the red creatures share a colour with it');
  ok(game, 0, { type: 'cast', card: shock.id, targets: ['P1'], conspire: [first.id, second.id] });
  assert.equal(first.tapped && second.tapped, true);
  until(game, x => x.pending?.kind === 'targets', 'the copy asks for its target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16);
});

test('Twilight Diviner copies one of the creatures returned from a graveyard together, once a turn', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Twilight Diviner');
  // Put into the graveyard as the engine does it, so the engine knows where they come back from.
  const gone = () => {
    const card = makeCard(game, 0, 'Bear Cub');
    game.bury(card, { from: 'library' });
    return card;
  };
  const [bear, cub, again] = [gone(), gone(), gone()];
  game.advance();
  const fresh = makeCard(game, 0, 'Bear Cub');
  game.queue.push(() => {
    for (const card of [bear, cub]) {
      if (game.take(card)) {
        game.enter(card, 0);
      }
    }
  });
  game.advance();
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 3, 'two returned and one copy');
  game.queue.push(() => {
    if (game.take(again)) {
      game.enter(again, 0);
    }
    game.enter(fresh, 0);
  });
  game.advance();
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 5, 'no second copy this turn');
});

test('Isilu gives persist to each other nontoken creature, and Eirdu gives creature spells convoke', () => {
  const game = newGame('Plains');
  const isilu = put(game, 0, 'Eirdu, Carrier of Dawn // Isilu, Carrier of Twilight');
  const card = hand(game, 0, 'Bear Cub');
  put(game, 0, 'Bear Cub');
  put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 3, 'cast by tapping two creatures for convoke');
  game.transform(isilu);
  const [bear] = named(game, 'Bear Cub');
  game.destroy(bear);
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 3);
  assert.ok(
    named(game, 'Bear Cub').some((each: any) => each.counters[MINUS] === 1),
    'it returned with a -1/-1 counter',
  );
});

test('Dawnhand Dissident lets its controller choose which kind of counter each removal takes', () => {
  const game = newGame('Swamp');
  const dissident = put(game, 0, 'Dawnhand Dissident');
  const bear = put(game, 0, 'Bear Cub');
  bear.counters = { '+1/+1': 2, [MINUS]: 2 };
  const exiled = makeCard(game, 0, 'Bear Cub');
  game.players[0].exile.push(exiled);
  dissident.exiledWith = [game.ref(exiled)];
  lands(game, 0, 'Forest', 2);
  ok(game, 0, { type: 'cast', card: exiled.id });
  for (let i = 0; i < 3; i += 1) {
    until(game, x => x.pending?.kind === 'choose', 'a counter to remove');
    const ids = game.pending.options.map((option: any) => option.id);
    ok(game, 0, { type: 'choose', ids: [ids.find((id: string) => id.endsWith(MINUS)) ?? ids[0]] });
  }
  resolveAll(game);
  assert.deepEqual(bear.counters, { '+1/+1': 1, [MINUS]: 0 });
});

test('Blossombind taps the creature it was last attached to when it leaves with its trigger waiting', () => {
  const game = newGame('Island');
  const bear = put(game, 1, 'Bear Cub');
  const aura = game.enter(makeCard(game, 0, 'Blossombind'), 0, { attachTo: bear.id });
  game.leave(aura, 'graveyard');
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
  assert.equal(bear.tapped, true);
});

test('Rooftop Percher exiles two different cards from graveyards, never one card twice', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const [cub, lions] = [bury(game, 1, 'Bear Cub'), bury(game, 0, 'Savannah Lions')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rooftop Percher').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger to ask for targets');
  rejected(game, 0, { type: 'choose_targets', targets: [cub.id, cub.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [cub.id, lions.id] });
  settle(game);
  assert.deepEqual([game.whereIs(cub)?.name, game.whereIs(lions)?.name, game.players[0].life], ['exile', 'exile', 23]);
});

test("Brigid, Doun's Mind adds its mana without using the stack", () => {
  const game = newGame('Plains');
  const brigid = put(game, 0, "Brigid, Clachan's Heart // Brigid, Doun's Mind");
  game.transform(brigid);
  settle(game);
  put(game, 0, 'Bear Cub');
  put(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'activate', permanent: brigid.id, ability: 0 });
  // The color is asked straight away, with nothing on the stack.
  assert.deepEqual([game.pending?.kind, game.stack.length], ['choose', 0]);
  choose(game, 'G');
  // One for each other creature.
  assert.deepEqual(game.players[0].pool, [['G'], ['G']]);
});

test('Brigid does not transform back when it has transformed since its trigger', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const brigid = put(game, 0, "Brigid, Clachan's Heart // Brigid, Doun's Mind");
  until(game, x => x.turn === 3 && x.step === 'main1' && x.stack.length > 0, 'the first main phase trigger');
  game.transform(brigid);
  until(game, x => x.pending?.kind === 'choose', 'the question to pay {G}');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(brigid).name, "Brigid, Doun's Mind");
});

test('Kithkeeper makes its X Kithkin in one token event', () => {
  const game = newGame('Plains');
  put(game, 0, 'Bear Cub');
  let events = 0;
  const create = game.createTokens.bind(game);
  game.createTokens = (...args: any[]) => {
    events += 1;
    return create(...args);
  };
  game.enter(makeCard(game, 0, 'Kithkeeper'), 0);
  settle(game);
  // White from the Kithkeeper and green from the Cub.
  assert.deepEqual([named(game, 'Kithkin').length, events], [2, 1]);
});

test("Evershrike's Gift returns only the card that was in the graveyard when it was activated", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  put(game, 0, 'Ordinary Bear');
  const gift = bury(game, 0, "Evershrike's Gift");
  ok(game, 0, { type: 'activate', permanent: gift.id, ability: 0 });
  until(game, x => x.stack.length > 0, 'the ability on the stack');
  // It leaves the graveyard and comes back as a new object before the ability resolves.
  game.move(gift, 'exile');
  game.move(gift, 'graveyard');
  settle(game);
  assert.equal(game.whereIs(gift)?.name, 'graveyard');
});

test('Rhys gives persist for the turn, which returns only the card that died', () => {
  const setup = () => {
    const game = newGame('Plains');
    lands(game, 0, 'Plains', 2);
    const bear = put(game, 0, 'Bear Cub');
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rhys, the Evermore').id });
    until(game, x => x.pending?.kind === 'targets' || x.stack.some((item: any) => item.kind === 'ability'), 'Rhys');
    if (game.pending?.kind === 'targets') {
      ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
    }
    settle(game);
    assert.equal(game.kws(bear).has('persist'), true);
    game.destroy(bear);
    return { game, bear };
  };
  const first = setup();
  settle(first.game);
  assert.equal(named(first.game, 'Bear Cub')[0]?.counters[MINUS], 1);
  // A card that left the graveyard and came back is a new object, which persist does not return.
  const second = setup();
  second.game.move(second.bear.card, 'exile');
  second.game.move(second.bear.card, 'graveyard');
  settle(second.game);
  assert.equal(named(second.game, 'Bear Cub').length, 0);
});

// Counts the calls of one of the engine's methods on this game, which is how a test sees that several things happen
// as one event.
const calls = (game: any, method: string) => {
  const counter = { n: 0 };
  const original = game[method].bind(game);
  game[method] = (...args: any[]) => {
    counter.n += 1;
    return original(...args);
  };
  return counter;
};

test("Glen Elendra's Answer counters each opposing spell and makes their Faeries in one token event", () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 6);
  lands(game, 1, 'Island', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thirst for Identity').id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thirst for Identity').id });
  ok(game, 0, { type: 'pass' });
  const events = calls(game, 'createTokens');
  ok(game, 1, { type: 'cast', card: hand(game, 1, "Glen Elendra's Answer").id });
  settle(game);
  assert.deepEqual([named(game, 'Faerie').length, events.n], [2, 1]);
  assert.equal(game.players[0].graveyard.filter((card: any) => card.name === 'Thirst for Identity').length, 2);
});

test('Wanderwine Farewell returns both permanents together and makes its Merfolk in one token event', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  put(game, 0, 'Silvergill Mentor');
  const bear = put(game, 1, 'Bear Cub');
  const lions = put(game, 1, 'Savannah Lions');
  const moves = calls(game, 'leaveAll');
  const events = calls(game, 'createTokens');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Wanderwine Farewell').id, targets: [bear.id, lions.id] });
  settle(game);
  assert.equal(game.players[1].hand.length >= 2 && !game.battlefield.includes(bear), true);
  assert.deepEqual([named(game, 'Merfolk').length, events.n, moves.n], [2, 1, 1]);
});

test('Sunderflock returns every non-Elemental creature at once', () => {
  const game = newGame('Island');
  put(game, 0, 'Bear Cub');
  put(game, 1, 'Savannah Lions');
  const moves = calls(game, 'leaveAll');
  const card = makeCard(game, 0, 'Sunderflock');
  game.enter(card, 0, { cast: { by: 0, from: 'hand' } });
  settle(game);
  assert.deepEqual(
    [named(game, 'Bear Cub').length, named(game, 'Savannah Lions').length, named(game, 'Sunderflock').length],
    [0, 0, 1],
  );
  assert.equal(moves.n, 1);
});

test('Winnowing has each player sacrifice their creatures', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const aspirant = put(game, 0, 'Kinsbaile Aspirant');
  put(game, 0, 'Ordinary Bear');
  const bear = put(game, 1, 'Bear Cub');
  put(game, 1, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Winnowing').id });
  until(game, x => x.pending?.kind === 'choose', 'the first choice');
  choose(game, aspirant.id);
  until(game, x => x.pending?.kind === 'choose', 'the second choice');
  choose(game, bear.id);
  settle(game);
  assert.deepEqual([game.players[0].stats.sacrificed, game.players[1].stats.sacrificed], [1, 1]);
});

test("Swat Away can't target a creature with protection from blue", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const knight = put(game, 1, 'Bear Cub', { kws: ['protection from blue'] });
  const bear = put(game, 1, 'Savannah Lions');
  const swat = hand(game, 0, 'Swat Away');
  rejected(game, 0, { type: 'cast', card: swat.id, targets: [knight.id] });
  ok(game, 0, { type: 'cast', card: swat.id, targets: [bear.id] });
});

test('Omni-Changeling enters as a copy that has changeling, which a copy of it has too', () => {
  const game = newGame('Island');
  const lions = put(game, 1, 'Savannah Lions');
  game.enter(makeCard(game, 0, 'Omni-Changeling'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, lions.id);
  settle(game);
  const [omni] = named(game, 'Savannah Lions').filter((permanent: any) => permanent.ctrl === 0);
  assert.equal(game.subtypes(omni).includes('Merfolk'), true);
  game.copyToken(omni, 0);
  settle(game);
  const token = game.battlefield.find((permanent: any) => permanent.token);
  assert.equal(game.subtypes(token).includes('Merfolk'), true);
});

test("Mirrorform's copies have the copied permanent's exceptions", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const lions = put(game, 1, 'Savannah Lions');
  const bear = put(game, 0, 'Bear Cub');
  game.enter(makeCard(game, 0, 'Omni-Changeling'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, lions.id);
  settle(game);
  const [omni] = named(game, 'Savannah Lions').filter((permanent: any) => permanent.ctrl === 0);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mirrorform').id, targets: [omni.id] });
  settle(game);
  assert.deepEqual([game.defOf(bear).name, game.subtypes(bear).includes('Merfolk')], ['Savannah Lions', true]);
});

test('Boggart Mischief makes its two Goblins in one token event', () => {
  const game = newGame('Swamp');
  const bear = put(game, 0, 'Bear Cub');
  const events = calls(game, 'createTokens');
  game.enter(makeCard(game, 0, 'Boggart Mischief'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the question to blight');
  choose(game, 'yes');
  if (game.pending?.kind === 'choose') {
    choose(game, bear.id);
  }
  settle(game);
  assert.deepEqual([named(game, 'Goblin').length, events.n], [2, 1]);
});

test('Graveshifter returns a creature card from its graveyard to its hand as it enters', () => {
  const game = newGame('Swamp');
  const cub = bury(game, 0, 'Bear Cub');
  game.enter(makeCard(game, 0, 'Graveshifter'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: [cub.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(cub), true);
});

test("Mudbutton Cursetosser and Boggart Prankster can't target a creature with protection from black", () => {
  const game = newGame('Swamp');
  const prankster = put(game, 0, 'Boggart Prankster');
  const shielded = put(game, 0, 'Mudbutton Cursetosser', { kws: ['protection from black'] });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [prankster.id, shielded.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger to ask for a target');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [prankster.id]);
  const game2 = newGame('Swamp');
  const mudbutton = put(game2, 0, 'Mudbutton Cursetosser');
  put(game2, 1, 'Savannah Lions', { kws: ['protection from black'] });
  const cub = put(game2, 1, 'Bear Cub');
  game2.destroy(mudbutton);
  until(game2, x => x.pending?.kind === 'targets', 'the dies trigger to ask for a target');
  assert.deepEqual(game2.pending.data.modes[0].targets[0].candidates, [cub.id]);
});

test('Grub does not transform back when it has transformed since its trigger', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const grub = put(game, 0, 'Grub, Storied Matriarch // Grub, Notorious Auntie');
  until(game, x => x.turn === 3 && x.step === 'main1' && x.stack.length > 0, 'the first main phase trigger');
  game.transform(grub);
  until(game, x => x.pending?.kind === 'choose', 'the question to pay {R}');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(grub).name, 'Grub, Notorious Auntie');
});

test("Grub's attacking copy is sacrificed at the end step", () => {
  const game = newGame('Swamp');
  const grub = put(game, 0, 'Grub, Storied Matriarch // Grub, Notorious Auntie');
  game.transform(grub);
  settle(game);
  const bear = put(game, 0, 'Bear Cub');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [grub.id] });
  until(game, x => x.pending?.kind === 'choose', 'the question to blight');
  choose(game, 'yes');
  if (game.pending?.kind === 'choose') {
    choose(game, bear.id);
  }
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(named(game, 'Bear Cub').length, 2);
  const sacrifices = calls(game, 'sacrifice');
  until(game, x => x.turn === 2, 'the next turn');
  assert.deepEqual([named(game, 'Bear Cub').length, sacrifices.n], [1, 1]);
});

test('Twilight Diviner copies a returned creature that has left before its trigger resolves', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Twilight Diviner');
  const card = makeCard(game, 0, 'Bear Cub');
  game.bury(card, { from: 'library' });
  game.advance();
  game.queue.push(() => {
    if (game.take(card)) {
      game.enter(card, 0);
    }
  });
  game.advance();
  const [bear] = named(game, 'Bear Cub');
  game.leave(bear, 'exile');
  settle(game);
  assert.deepEqual(
    named(game, 'Bear Cub').map((permanent: any) => !!permanent.token),
    [true],
  );
});

test('End-Blaze Epiphany exiles as many cards as the creature had power as it last existed', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const berserker = put(game, 0, 'Boneclub Berserker');
  put(game, 0, 'Gristle Glutton');
  assert.equal(game.power(berserker), 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'End-Blaze Epiphany').id, x: 4, targets: [berserker.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of an exiled card');
  assert.equal(game.pending.options.length, 4);
});

test('Champion of the Path deals damage equal to the power the Elemental last had', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Champion of the Path');
  const lions = put(game, 0, 'Savannah Lions');
  const roaster = game.enter(makeCard(game, 0, 'Squawkroaster'), 0, { asked: true });
  // Red and white make it a 2/4; with both gone before the trigger resolves, it still dealt as a 2/4 would.
  assert.equal(game.power(roaster), 2);
  game.leave(roaster, 'exile');
  game.leave(lions, 'exile');
  settle(game);
  assert.equal(game.players[1].life, 18);
});

test("Bloom Tender's ability is a mana ability that automatic payment can use", () => {
  const game = newGame('Forest');
  const tender = put(game, 0, 'Bloom Tender');
  put(game, 0, 'Savannah Lions');
  assert.ok(game.plan(0, { generic: 0, pips: ['G', 'W'] }, 0, [], 'hand spell creature'));
  ok(game, 0, { type: 'activate', permanent: tender.id, ability: 0 });
  assert.equal(game.stack.length, 0);
  assert.deepEqual(game.players[0].pool.map((unit: string[]) => unit[0]).sort(), ['G', 'W']);
});

test('Meek Attack sacrifices the creature it put onto the battlefield', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const meek = put(game, 0, 'Meek Attack');
  const lions = hand(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'activate', permanent: meek.id, ability: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the choice of a creature card');
  choose(game, lions.id);
  const [cat] = named(game, 'Savannah Lions');
  assert.equal(game.kws(cat).has('haste'), true);
  const sacrifices = calls(game, 'sacrifice');
  until(game, x => x.players[0].graveyard.includes(lions), 'the end step sacrifice');
  assert.equal(sacrifices.n, 1);
});

test('Sourbread Auntie makes both Goblins in one token event', () => {
  const game = newGame('Mountain');
  const turtle = put(game, 0, 'Aegis Turtle');
  game.enter(makeCard(game, 0, 'Sourbread Auntie'), 0, { asked: true });
  until(game, x => x.pending?.kind === 'choose', 'the question to blight');
  choose(game, 'yes');
  if (game.pending?.kind === 'choose') {
    choose(game, turtle.id);
  }
  settle(game);
  assert.equal(named(game, 'Goblin').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Ashling does not transform again once it has transformed since its trigger', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const ashling = put(game, 0, 'Ashling, Rekindled // Ashling, Rimebound');
  until(game, x => x.turn === 3 && x.stack.length > 0, 'the first main phase trigger');
  game.transform(ashling);
  assert.equal(game.defOf(ashling).name, 'Ashling, Rimebound');
  until(game, x => x.pending?.kind === 'choose' && /pay/i.test(x.pending.prompt ?? ''), 'the question to pay');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(ashling).name, 'Ashling, Rimebound');
});

test("Goatnap untaps the creature the way any untap does, so one that can't become untapped stays tapped", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const bear = put(game, 1, 'Ordinary Bear', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Goatnap').id, targets: [bear.id] });
  settle(game);
  assert.deepEqual([bear.ctrl, bear.tapped, game.kws(bear).has('haste')], [0, true, true]);
});

test("Lys Alana Dignitary's ability is a mana ability, only with an Elf card in the graveyard", () => {
  const game = newGame('Forest');
  const dignitary = put(game, 0, 'Lys Alana Dignitary');
  rejected(game, 0, { type: 'activate', permanent: dignitary.id, ability: 0 });
  assert.equal(game.plan(0, { generic: 0, pips: ['G', 'G'] }, 0, [], 'hand spell creature'), null);
  bury(game, 0, 'Lys Alana Dignitary');
  assert.ok(game.plan(0, { generic: 0, pips: ['G', 'G'] }, 0, [], 'hand spell creature'));
  ok(game, 0, { type: 'activate', permanent: dignitary.id, ability: 0 });
  assert.equal(game.stack.length, 0);
  assert.deepEqual(game.players[0].pool, [['G'], ['G']]);
});

test("Morcant's Eyes makes all its Elves in one token event, counting itself in the graveyard", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  const eyes = put(game, 0, "Morcant's Eyes");
  bury(game, 0, 'Lys Alana Dignitary');
  ok(game, 0, { type: 'activate', permanent: eyes.id, ability: 0 });
  settle(game);
  assert.equal(named(game, 'Elf').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Trystan does not transform again once it has transformed since its trigger', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const trystan = put(game, 0, 'Trystan, Callous Cultivator // Trystan, Penitent Culler');
  settle(game);
  until(game, x => x.turn === 3 && x.stack.length > 0, 'the first main phase trigger');
  game.transform(trystan);
  assert.equal(game.defOf(trystan).name, 'Trystan, Penitent Culler');
  until(game, x => x.pending?.kind === 'choose' && /pay/i.test(x.pending.prompt ?? ''), 'the question to pay');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(trystan).name, 'Trystan, Penitent Culler');
});

test('a champion does not return a card that left exile and came back, as it is a new object', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const elf = hand(game, 0, 'Lys Alana Dignitary');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Champions of the Perfect').id });
  if (game.pending) {
    choose(game, game.pending.options[0].id);
  }
  settle(game);
  assert.equal(game.players[0].exile.includes(elf), true);
  game.move(elf, 'hand');
  game.move(elf, 'exile');
  const [champion] = named(game, 'Champions of the Perfect');
  game.leave(champion, 'graveyard');
  settle(game);
  assert.equal(game.players[0].exile.includes(elf), true);
});

test('Elder Auntie makes a black and red Goblin, not the red Goblin of other sets', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Elder Auntie').id });
  settle(game);
  const goblins = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(goblins.length, 1);
  assert.deepEqual(game.colorsOf(goblins[0]).sort(), ['B', 'R']);
  assert.equal(game.subtypes(goblins[0]).includes('Goblin'), true);
});

test('Omni-Changeling entering as a copy of a creature with an as-enters choice makes that choice too', () => {
  const game = newGame('Island');
  const nyota = put(game, 1, 'Nyota Uhura, Communications');
  game.enter(makeCard(game, 0, 'Omni-Changeling'), 0);
  choose(game, nyota.id);
  assert.match(game.pending?.prompt ?? '', /choose a number/);
  choose(game, '3');
  const copy = game.battlefield.find((permanent: any) => permanent.card.name === 'Omni-Changeling');
  assert.deepEqual([copy.as, copy.note], ['Nyota Uhura, Communications', 3]);
});
