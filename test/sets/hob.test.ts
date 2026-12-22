import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, tokenName } from '../../src/cards.ts';
import { COMBAT_STEPS } from '../../src/engine/types.ts';
import { hand, lands, makeCard, newGame, ok, onBf, put, rejected, resolveAll, step, until } from '../rules/harness.ts';

// Checks for The Hobbit's hand-written cards, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const asked = (game: any, kind = 'choose') => until(game, x => x.pending?.kind === kind, `a ${kind} question`);
const answer = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const aim = (game: any, targets: (string | null)[], mode = 0) => {
  asked(game, 'targets');
  ok(game, game.pending.player, { type: 'choose_targets', mode, targets });
};
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const token = (game: any, playerIndex: number, name: string) =>
  game.enter(makeCard(game, playerIndex, name), playerIndex, { token: true });
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));

test('The Hobbit is written or blocked, with nothing left half done', () => {
  const storied = Object.values(CARDS).filter(cardDef => cardDef.supported && cardDef.flags?.includes('storied'));
  assert.equal(storied.length >= 5, true, 'the storied Dwarves are written');
});

test('recruit draws, discards and makes a Soldier only for a nonland card', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const spare = hand(game, 0, 'Old Thrush');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Patient Instructor').id });
  asked(game);
  assert.equal(game.pending.prompt.startsWith('Recruit'), true);
  answer(game, spare.id);
  settle(game);
  assert.equal(named(game, 'Human Soldier').length, 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Patient Instructor').id });
  asked(game);
  answer(game, game.players[0].hand.find((card: any) => card.name === 'Plains').id);
  settle(game);
  assert.equal(named(game, 'Human Soldier').length, 1, 'a discarded land makes no Soldier');
});

test('an enduring story is earned with three artifacts, legendaries or Sagas and is kept', () => {
  const game = newGame('Plains');
  const ori = put(game, 0, 'Ori, Keeper of Songs');
  const first = put(game, 0, 'Treasure', { token: true });
  assert.equal(game.power(ori), 3, 'two is not enough');
  put(game, 0, 'Treasure', { token: true });
  assert.equal(game.power(ori), 4);
  assert.equal(game.kws(ori).has('vigilance'), true);
  game.leave(first, 'graveyard');
  assert.equal(game.power(ori), 4, 'the story stays once it is earned');
  const other = put(game, 1, 'Ori, Keeper of Songs');
  assert.equal(game.power(other), 3, 'the opponent has no story of their own');
});

test('the first equip ability each turn is free beside Kíli with an enduring story', () => {
  const game = newGame('Plains');
  const kili = put(game, 0, 'Kíli the Resourceful');
  const sword = put(game, 0, 'Dwarven Shortsword');
  assert.equal(abilityAt(game, sword, 'pay {0}'), -1, 'no story yet');
  const axe = put(game, 0, 'Axe', { token: true });
  const free = abilityAt(game, sword, 'pay {0}');
  assert.equal(free >= 0, true);
  ok(game, 0, { type: 'activate', permanent: sword.id, ability: free, targets: [kili.id] });
  settle(game);
  assert.equal(sword.attached, kili.id);
  assert.equal(abilityAt(game, axe, 'pay {0}'), -1, 'only the first equip ability of the turn');
  rejected(game, 0, { type: 'activate', permanent: axe.id, ability: 0, targets: [kili.id] }, 'insufficient_mana');
});

test('amass makes a Goblin Army once and then grows the same one', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const tidings = hand(game, 0, 'Tidings of War');
  ok(game, 0, { type: 'cast', card: tidings.id });
  settle(game);
  const [army] = named(game, 'Goblin Army');
  assert.equal(game.power(army), 1);
  ok(game, 0, { type: 'cast', card: tidings.id });
  settle(game);
  assert.equal(named(game, 'Goblin Army').length, 1);
  assert.equal(game.power(army), 4, 'three more when it is cast from the graveyard');
  assert.equal(game.players[0].exile.includes(tidings), true);
});

test('Belladonna Took counts how often her ability has resolved this turn', () => {
  const game = newGame('Plains');
  const took = put(game, 0, 'Belladonna Took');
  const before = game.players[0].hand.length;
  token(game, 0, 'Treasure');
  settle(game);
  assert.equal(game.players[0].life, 21);
  token(game, 0, 'Treasure');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  token(game, 0, 'Treasure');
  settle(game);
  assert.equal(took.counters['+1/+1'], 1);
  token(game, 0, 'Treasure');
  settle(game);
  assert.deepEqual([game.players[0].life, took.counters['+1/+1']], [21, 1], 'a fourth time does nothing');
});

test("Burglar's Plot wants two different permanents that share a card type", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const bird = put(game, 0, 'Old Thrush');
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  const aura = put(game, 1, 'Fateful Discovery');
  const card = hand(game, 0, "Bilbo, Luckwearer // Burglar's Plot");
  const cast = (targets: string[]) => ({ type: 'cast', card: card.id, face: "Burglar's Plot", targets });
  rejected(game, 0, cast([bird.id, bird.id]), 'illegal_target');
  rejected(game, 0, cast([bird.id, aura.id]), 'illegal_target');
  ok(game, 0, cast([bird.id, dog.id]));
  settle(game);
  assert.deepEqual([bird.ctrl, dog.ctrl], [1, 0]);
});

test('Gaze in Wonder taps one or two creatures and never the same one twice', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  const card = hand(game, 0, 'Velvetwing Butterflies // Gaze in Wonder');
  rejected(
    game,
    0,
    { type: 'cast', card: card.id, face: 'Gaze in Wonder', targets: [dog.id, dog.id] },
    'illegal_target',
  );
  ok(game, 0, { type: 'cast', card: card.id, face: 'Gaze in Wonder', targets: [dog.id] });
  settle(game);
  assert.equal(dog.tapped, true);
});

test('Magnificent End is cheaper against a tapped creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const fresh = put(game, 1, 'Old Fat Spider');
  const spent = put(game, 1, 'Old Fat Spider', { tapped: true });
  const card = hand(game, 0, 'Magnificent End');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [fresh.id] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: card.id, targets: [spent.id] });
  settle(game);
  assert.equal(spent.damage, 5);
});

test('Gollum, Riddle Master offers each mode once', () => {
  const game = newGame('Swamp');
  game.enter(makeCard(game, 0, 'Gollum, Riddle Master'), 0);
  answer(game, 'even');
  const gollum = game.battlefield.at(-1);
  const riddle = () => game.emit('cast', { player: 1, item: { card: { name: 'Old Thrush' } }, d: CARDS['Old Thrush'] });
  riddle();
  aim(game, [], 1);
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [22, 18]);
  riddle();
  asked(game, 'targets');
  assert.equal(game.pending.data.modes.length, 2, 'the mode already chosen is gone');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  settle(game);
  assert.equal(gollum.counters['+1/+1'], 1);
  const before = game.players[0].hand.length;
  riddle();
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  riddle();
  settle(game);
  assert.deepEqual([game.players[0].life, gollum.counters['+1/+1'], game.players[0].hand.length], [22, 1, before + 1]);
  game.emit('cast', { player: 1, item: { card: { name: 'Lake-town Lookout' } }, d: CARDS['Lake-town Lookout'] });
  assert.equal(game.trigQ.length, 0, 'an odd spell is not the chosen quality');
});

test('The Lonely Mountain charges less for each Equipment', () => {
  const game = newGame('Mountain');
  const mountain = put(game, 0, 'The Lonely Mountain');
  lands(game, 0, 'Mountain', 3);
  rejected(game, 0, { type: 'activate', permanent: mountain.id, ability: 0 }, 'insufficient_mana');
  put(game, 0, 'Dwarven Shortsword');
  put(game, 0, 'Dwarven Shortsword');
  rejected(game, 0, { type: 'activate', permanent: mountain.id, ability: 0 }, 'timing');
  ok(game, 0, { type: 'activate', permanent: mountain.id, ability: 2 });
  settle(game);
  assert.equal(named(game, 'Dwarf').length, 1);
});

test("Thranduil's Company allows a second land only beside another Elf", () => {
  const game = newGame('Forest');
  const company = put(game, 0, "Thranduil's Company");
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Forest').id });
  aim(game, [company.id]);
  settle(game);
  rejected(game, 0, { type: 'play_land', card: hand(game, 0, 'Forest').id }, 'land_limit');
  put(game, 0, 'Wood Elves');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Forest').id });
});

test('Sting comes with a hone counter for each creature the opponent controls', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const bird = put(game, 0, 'Old Thrush');
  put(game, 1, 'Old Fat Spider');
  put(game, 1, 'Old Fat Spider');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Sting, Bilbo's Sword").id });
  aim(game, ['P1', bird.id]);
  settle(game);
  const [sting] = named(game, "Sting, Bilbo's Sword");
  assert.equal(sting.counters.hone, 2);
  assert.equal(sting.attached, bird.id);
  assert.equal(game.power(bird), 3);
});

test('The Notary Hobbits copy themselves and tap for a mana for each Halfling', () => {
  const game = newGame('Forest');
  const forests = lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Notary Hobbits').id });
  settle(game);
  const hobbits = named(game, 'The Notary Hobbits');
  assert.equal(hobbits.length, 3, 'the copies are not legendary and make no copies of their own');
  for (const each of hobbits) {
    each.sick = false;
  }
  assert.equal(
    forests.every((forest: any) => forest.tapped),
    true,
  );
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Long-Bodied Grey Dog').id });
  assert.equal(hobbits.filter((each: any) => each.tapped).length, 1, 'one of them pays all three');
});

test('Bolg of the North amasses for the excess damage', () => {
  const game = newGame('Swamp');
  const spider = put(game, 0, 'Old Fat Spider');
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  game.enter(makeCard(game, 0, 'Bolg of the North'), 0);
  asked(game);
  answer(game, spider.id);
  aim(game, [dog.id]);
  settle(game);
  const [army] = named(game, 'Goblin Army');
  assert.equal(game.power(army), 4, 'six damage to a 2/2 leaves four over');
});

test("Wizard's Staff makes the equipped creature's abilities trigger twice", () => {
  const game = newGame('Island');
  const healer = put(game, 0, 'Lakeshore Apothecary');
  put(game, 0, "Wizard's Staff", { attachTo: healer.id });
  game.draw(0, 2);
  settle(game);
  assert.equal(healer.counters['+1/+1'], 2);
  game.emit('castNoncreature', { player: 0, item: {} });
  settle(game);
  assert.equal(game.power(healer), 1 + 2 + 2, 'prowess twice');
});

test("Thranduil's Decree exiles a permanent spell and lets its caster's opponent cast it free", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  const thrush = hand(game, 0, 'Old Thrush');
  ok(game, 0, { type: 'cast', card: thrush.id });
  const spell = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Thranduil's Decree").id, targets: [spell.id] });
  settle(game);
  assert.equal(game.players[0].exile.includes(thrush), true);
  ok(game, 0, { type: 'cast', card: thrush.id });
  settle(game);
  assert.equal(named(game, 'Old Thrush').length, 1);
});

test('Troop of Ponies puts one land onto the battlefield and the other into hand', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const ponies = put(game, 0, 'Troop of Ponies');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: ponies.id, ability: 0 });
  asked(game);
  answer(game, ...game.pending.options.slice(0, 2).map((option: any) => option.id));
  asked(game);
  answer(game, game.pending.options[0].id);
  settle(game);
  assert.equal(named(game, 'Plains').length, 3);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Gleaming Splendor answers the second card an opponent draws', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const splendor = put(game, 0, 'Gleaming Splendor');
  game.draw(1, 2);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1);
  const sizes = game.players.map((player: any) => player.hand.length);
  rejected(game, 0, { type: 'activate', permanent: splendor.id, ability: 0, targets: ['P0', 'P0'] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: splendor.id, ability: 0, targets: ['P0', 'P1'] });
  settle(game);
  assert.deepEqual(
    game.players.map((player: any) => player.hand.length),
    sizes.map((size: number) => size + 1),
  );
});

test("Dáin Ironfoot's Axe is attached by a second ability that takes its target later", () => {
  const game = newGame('Mountain');
  const bird = put(game, 0, 'Old Thrush');
  game.enter(makeCard(game, 0, 'Dáin Ironfoot'), 0);
  until(game, x => named(x, 'Axe').length === 1, 'the Axe');
  assert.equal(named(game, 'Axe')[0].attached, undefined);
  aim(game, [bird.id]);
  settle(game);
  assert.equal(named(game, 'Axe')[0].attached, bird.id);
  assert.equal(game.power(bird), 2);
});

test('Gollum the Abandoned comes back from the graveyard for a sacrifice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const dog = put(game, 0, 'Long-Bodied Grey Dog');
  const gollum = makeCard(game, 0, 'Gollum the Abandoned');
  game.players[0].graveyard.push(gollum);
  ok(game, 0, { type: 'activate', permanent: gollum.id, ability: 0 });
  settle(game);
  assert.equal(game.battlefield.includes(dog), false);
  assert.equal(game.players[0].hand.includes(gollum), true);
});

test('Roads Go Ever, Ever On keeps its Plains and pumps a creature when its controller attacks', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const bird = put(game, 0, 'Old Thrush');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Roads Go Ever, Ever On').id });
  asked(game);
  answer(game, ...game.pending.options.slice(0, 2).map((option: any) => option.id));
  settle(game);
  const [saga] = named(game, 'Roads Go Ever, Ever On');
  assert.equal(saga.held.length, 2);
  assert.equal(game.players[0].life, 22);
  game.putCounters(saga, 'lore', 1);
  asked(game);
  answer(game, game.pending.options[0].id);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(game.players[0].exile.length, 1);
  game.putCounters(saga, 'lore', 2);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.equal(game.battlefield.includes(saga), false, 'the Saga is gone before combat');
  ok(game, 0, { type: 'declare_attackers', attackers: [bird.id] });
  aim(game, [bird.id]);
  until(game, x => !x.stack.length && !x.trigQ.length, 'the pump to resolve');
  assert.equal(game.power(bird), 1 + 2, 'one for each Plains');
});

test('Silvan Reveler puts a discarded land onto the battlefield and can be bought back', () => {
  const game = newGame('Forest');
  const reveler = makeCard(game, 0, 'Silvan Reveler');
  game.players[0].graveyard.push(reveler);
  put(game, 0, 'Forest');
  put(game, 0, 'Island');
  put(game, 0, 'Island');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Forest').id });
  asked(game);
  answer(game, 'yes');
  settle(game);
  assert.equal(game.players[0].hand.includes(reveler), true);
  game.enter(reveler, 0);
  game.players[0].hand.splice(game.players[0].hand.indexOf(reveler), 1);
  asked(game);
  const land = game.players[0].hand.find((card: any) => card.name === 'Forest');
  answer(game, land.id);
  settle(game);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === land && permanent.tapped),
    true,
  );
});

test("Eagle's Rescue returns from the graveyard onto a small creature", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bird = put(game, 0, 'Old Thrush');
  const spider = put(game, 0, 'Old Fat Spider');
  const aura = makeCard(game, 0, "Eagle's Rescue");
  game.players[0].graveyard.push(aura);
  rejected(game, 0, { type: 'activate', permanent: aura.id, ability: 0, targets: [spider.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: aura.id, ability: 0, targets: [bird.id] });
  settle(game);
  assert.equal(named(game, "Eagle's Rescue")[0].attached, bird.id);
  assert.deepEqual([game.power(bird), game.toughness(bird)], [3, 4]);
});

test("Last Light of Durin's Day trades its sixth quest counter for a Dragon", () => {
  const game = newGame('Mountain');
  const light = put(game, 0, "Last Light of Durin's Day");
  light.counters.quest = 5;
  const smaug = hand(game, 0, 'Smaug the Magnificent');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Mountain').id });
  asked(game);
  answer(game, smaug.id);
  settle(game);
  assert.equal(game.battlefield.includes(light), false);
  assert.equal(named(game, 'Smaug the Magnificent').length, 1);
});

test('Riddles in the Dark gives the pile the opponent picks', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Riddles in the Dark').id });
  asked(game);
  answer(game, game.pending.options[0].id);
  asked(game);
  assert.equal(game.pending.player, 1);
  answer(game, 'up');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 3);
  assert.equal(game.players[0].graveyard.filter((card: any) => card.name === 'Island').length, 1);
});

test('The Sackville-Bagginses make an opponent lose 1 life whenever their controller sacrifices a token', () => {
  const game = newGame();
  const treasure = token(game, 0, 'Treasure');
  game.enter(makeCard(game, 0, 'The Sackville-Bagginses'), 0);
  asked(game);
  answer(game, 'yes');
  settle(game);
  assert.equal(game.battlefield.includes(treasure), false);
  assert.equal(game.players[1].life, 19, 'the Treasure sacrificed to its enters ability was a token');
  assert.equal(named(game, 'Treasure').length, 1, 'and it made a new one');
  game.sacrifice(named(game, 'Treasure')[0]);
  settle(game);
  assert.equal(game.players[1].life, 18);
  game.sacrifice(put(game, 0, 'Old Thrush'));
  game.sacrifice(token(game, 1, 'Treasure'));
  settle(game);
  assert.equal(game.players[1].life, 18, 'a nontoken, or a token the opponent sacrifices, does nothing');
});

// ------------------------------------------------------------------ cards finished on a later pass

const kind = (name: string, power: number, ...subtypes: string[]) =>
  tokenName(name, power, power, ['G'], subtypes, false, []);
const goblin = kind('Goblin', 2, 'Goblin');
const wolf = kind('Wolf', 2, 'Wolf');

test("Bilbo's Gambit returns a spell, and with the gift promised nobody casts spells for the turn", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const thrush = hand(game, 0, 'Old Thrush');
  ok(game, 0, { type: 'cast', card: thrush.id });
  const item = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Bilbo's Gambit").id, kicked: true, targets: [item.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(thrush), true);
  assert.equal(named(game, 'Treasure').length, 1, 'the opponent got the Treasure');
  assert.equal(named(game, 'Treasure')[0].ctrl, 1);
  lands(game, 0, 'Plains', 2);
  rejected(game, 0, { type: 'cast', card: thrush.id });
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  ok(game, 0, { type: 'cast', card: thrush.id });
});

test('Dáin makes creatures pay {1} each to attack his controller once there is an enduring story', () => {
  const game = newGame();
  put(game, 1, 'Dáin, Lord of the Iron Hills');
  const bear = put(game, 0, goblin);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.equal(game.pending.data.attackCosts, undefined, 'no story yet');
  for (let i = 0; i < 3; i += 1) {
    token(game, 1, 'Treasure');
  }
  ok(game, 0, { type: 'declare_attackers', attackers: [] });
  until(game, x => x.turn === 3 && x.pending?.kind === 'attackers', 'the next attack');
  assert.deepEqual(game.pending.data.attackCosts, { [bear.id]: 1 });
});

test('Along the Crooked Way amasses once for each creature card that leaves its graveyard', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Along the Crooked Way');
  const cards = ['Old Thrush', 'Old Thrush', 'Swamp'].map(name => makeCard(game, 0, name));
  game.players[0].graveyard.push(...cards);
  step(game);
  for (const card of cards) {
    game.move(card, 'hand');
  }
  step(game);
  settle(game);
  const [army] = game.battlefield.filter((x: any) => game.subtypes(x).includes('Army'));
  assert.equal(army.counters['+1/+1'], 2);
});

test('Head of the Hunt exiles dying creatures of an opponent and makes a Wolf for each', () => {
  const game = newGame();
  put(game, 0, 'Head of the Hunt');
  const theirs = put(game, 1, goblin);
  const mine0 = put(game, 0, 'Old Thrush');
  game.destroy(theirs);
  game.destroy(mine0);
  settle(game);
  assert.equal(game.players[0].graveyard.includes(mine0.card), true, 'its own controller is not affected');
  assert.equal(
    game.battlefield.filter((x: any) => x.token && x.ctrl === 0 && game.subtypes(x).includes('Wolf')).length,
    1,
  );
  assert.equal(game.players[1].exile.includes(theirs.card), true);
});

test('The Master of Lake-town mills whoever loses life, and draws for each full graveyard when it dies', () => {
  const game = newGame();
  const master = put(game, 0, 'The Master of Lake-town');
  game.life(1, -3);
  settle(game);
  assert.equal(game.players[1].graveyard.length, 3);
  game.life(1, -4);
  settle(game);
  const before = game.players[0].hand.length;
  game.destroy(master);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'only the opponent has seven cards in their graveyard');
});

test('Stir Up Trouble is paid for by a sacrifice or by {4}', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const fodder = put(game, 0, goblin);
  const first = put(game, 1, goblin);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stir Up Trouble').id, targets: [first.id] });
  settle(game);
  assert.deepEqual([onBf(game, fodder), onBf(game, first)], [false, false]);
  const second = put(game, 1, goblin);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Stir Up Trouble').id, targets: [second.id] });
  lands(game, 0, 'Swamp', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stir Up Trouble').id, targets: [second.id] });
  settle(game);
  assert.equal(onBf(game, second), false);
  assert.equal(game.battlefield.filter((x: any) => x.ctrl === 0 && x.tapped).length, 6);
});

test('Supper for Spiders takes the creature cards that died this turn as Food artifacts', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const dead = put(game, 1, 'Old Thrush');
  game.destroy(dead);
  game.players[1].graveyard.push(makeCard(game, 1, 'Old Thrush'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Supper for Spiders').id });
  settle(game);
  const [food] = game.battlefield.filter((x: any) => x.card === dead.card);
  assert.equal(food.ctrl, 0);
  assert.deepEqual(
    [game.isCreature(food), game.hasType(food, 'artifact'), game.subtypes(food)],
    [false, true, ['Food']],
  );
  assert.equal(game.players[1].graveyard.length, 1, 'the card milled or discarded stays');
  assert.equal(
    game.abilities(food).some((each: any) => each.cost.sac),
    true,
  );
});

test('Bombur untaps only with an enduring story', () => {
  const game = newGame();
  const bombur = put(game, 0, 'Bombur, Gentle Dreamer', { tapped: true });
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(bombur.tapped, true);
  for (let i = 0; i < 3; i += 1) {
    token(game, 0, 'Treasure');
  }
  until(game, x => x.turn === 5 && x.step === 'main1', 'the turn after');
  assert.equal(bombur.tapped, false);
});

test('Desert Were-Worm counts Mountains and adds a combat after an attack with total power 12', () => {
  const game = newGame('Mountain');
  const worm = put(game, 0, 'Desert Were-Worm');
  game.players[1].life = 100;
  lands(game, 0, 'Mountain', 5);
  assert.equal(game.power(worm), 10);
  put(game, 0, 'Mountain');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [worm.id] });
  settle(game);
  assert.equal(worm.tapped, false);
  until(game, x => x.pending?.kind === 'attackers', 'the added combat');
  assert.equal(game.turnLog.combats, 2);
  ok(game, 0, { type: 'declare_attackers', attackers: [worm.id] });
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.turnLog.combats, 2, 'only the first time each turn');
});

test('Desert Were-Worm knows of an attack with total power 12 made before it was on the battlefield', () => {
  const game = newGame('Mountain');
  game.players[1].life = 100;
  game.enable(CARDS['Desert Were-Worm']); // as a deck with the card in it does from the start
  const big = put(game, 0, kind('Giant', 12, 'Giant'));
  until(game, x => x.turn === 3 && x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [big.id] });
  const worm = put(game, 0, 'Desert Were-Worm');
  game.addSteps([...COMBAT_STEPS]);
  lands(game, 0, 'Mountain', 6);
  until(game, x => x.turnLog.combats === 2 && x.pending?.kind === 'attackers', 'the second combat');
  worm.sick = false;
  ok(game, 0, { type: 'declare_attackers', attackers: [worm.id] });
  settle(game);
  assert.equal(worm.tapped, true, 'the first attack of 12 or more was earlier this turn');
});

test('Desolation of Smaug spares Dragons and adds mana only for Dragon spells', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const dragon = put(game, 1, tokenName('Dragon', 6, 6, ['R'], ['Dragon'], false, []));
  const bear = put(game, 1, kind('Bear', 4, 'Bear'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Desolation of Smaug').id });
  settle(game);
  assert.deepEqual([dragon.damage, bear.damage], [0, 3]);
  assert.equal(game.players[0].pool.length, 4);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Old Thrush').id }, 'insufficient_mana');
});

test('Flameshape exiles two cards face down that can be played only while you control a Wizard', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const top = game.players[0].library.slice(0, 2);
  const card = hand(game, 0, "Gandalf, Goblins' Bane // Flameshape");
  ok(game, 0, { type: 'cast', card: card.id, face: 'Flameshape' });
  settle(game);
  assert.deepEqual(
    top.map((each: any) => game.players[0].exile.includes(each)),
    [true, true],
  );
  assert.equal(
    game.view(1).players[0].exile.some((each: any) => each.id === top[0].id),
    false,
  );
  const listed = () => JSON.stringify(game.legal(0)).includes(top[0].id);
  assert.equal(listed(), false, 'no Wizard');
  put(game, 0, tokenName('Wizard', 1, 1, ['U'], ['Wizard'], false, []));
  assert.equal(listed(), true);
});

test('Gandalf, Spark Starter divides 3 damage among one to three different targets', () => {
  const game = newGame('Mountain');
  const bear = put(game, 1, kind('Bear', 4, 'Bear'));
  game.enter(makeCard(game, 0, 'Gandalf, Spark Starter'), 0);
  asked(game, 'targets');
  rejected(game, 0, { type: 'choose_targets', targets: ['P1', 'P1', null], divide: [2, 1, 0] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1', bear.id, null], divide: [2, 1, 0] });
  settle(game);
  assert.deepEqual([game.players[1].life, bear.damage], [18, 1]);
});

test('Thorin, Mountain-king attaches Equipment, and only then the creature deals its power in damage', () => {
  const game = newGame('Mountain');
  const swords = [put(game, 0, 'Dwarven Shortsword'), put(game, 0, 'Dwarven Shortsword')];
  const bear = put(game, 0, kind('Bear', 3, 'Bear'));
  const victim = put(game, 1, kind('Bear', 9, 'Bear'));
  game.enter(makeCard(game, 0, 'Thorin, Mountain-king'), 0);
  asked(game, 'targets');
  const slots = game.pending.data.modes[0].targets.length;
  assert.equal(slots, 3, 'a slot for each Equipment its controller has, then the creature');
  const targets: (string | null)[] = Array(slots).fill(null);
  targets[0] = swords[0].id;
  targets[1] = swords[1].id;
  targets[slots - 1] = bear.id;
  ok(game, 0, { type: 'choose_targets', targets });
  aim(game, [victim.id]);
  settle(game);
  assert.deepEqual(
    swords.map(sword => sword.attached),
    [bear.id, bear.id],
  );
  assert.equal(victim.damage, game.power(bear));
});

test('Radagast makes the first creature spell each turn cost {2} less and castable as though it had flash', () => {
  const game = newGame();
  put(game, 0, 'Radagast of Rhosgobel');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Old Thrush').id });
  settle(game);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Old Thrush').id }, 'insufficient_mana');
});

test('Woodland Weavemaster adds mana equal to its power that only Elves may spend', () => {
  const game = newGame();
  const weaver = put(game, 0, 'Woodland Weavemaster');
  const index = abilityAt(game, weaver, 'Add X');
  ok(game, 0, { type: 'activate', permanent: weaver.id, ability: index, mode: 4 });
  assert.equal(game.players[0].pool.length, 1);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Old Thrush').id }, 'insufficient_mana');
  token(game, 0, kind('Elf', 1, 'Elf'));
  settle(game);
  assert.equal(game.power(weaver), 2, 'another Elf entered');
});

test("Chief Warg's Company attacks only beside two other Wolves, and Duskwatch Hunter can't be blocked by tokens", () => {
  const game = newGame();
  const chief = put(game, 0, "Chief Warg's Company");
  const hunter = put(game, 0, 'Duskwatch Hunter');
  const blocker = put(game, 1, goblin, { token: true });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [chief.id] }, 'illegal_attack');
  put(game, 0, wolf);
  ok(game, 0, { type: 'declare_attackers', attackers: [chief.id, hunter.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: blocker.id, attacker: hunter.id }] });
});

test('The Great Goblin answers counters its controller puts on its kin, and exiles a card when one dies', () => {
  const game = newGame();
  put(game, 0, 'The Great Goblin');
  const kin = put(game, 0, goblin);
  game.putCounters(kin, '+1/+1', 1, false, 1);
  assert.equal(game.trigQ.length, 0, 'the opponent put them there');
  game.putCounters(kin, '+1/+1', 1);
  asked(game, 'targets');
  assert.equal(game.pending.data.modes[0].text.startsWith('~ deals 2 damage'), true, 'the text after its condition');
  aim(game, ['P1']);
  settle(game);
  assert.equal(game.players[1].life, 18);
  const top = game.players[0].library[0];
  game.destroy(kin);
  settle(game);
  assert.equal(game.players[0].exile.includes(top), true);
  assert.equal(JSON.stringify(game.legal(0)).includes(top.id), true);
});

test('Thranduil, the Elvenking has the activated abilities of the Elf cards in its graveyard', () => {
  const game = newGame();
  const king = put(game, 0, 'Thranduil, the Elvenking');
  assert.equal(abilityAt(game, king, 'Add X'), -1);
  game.players[0].graveyard.push(makeCard(game, 0, 'Woodland Weavemaster'));
  assert.equal(abilityAt(game, king, 'Add X') >= 0, true);
});

test('Tom, Bert, and William draw by the power sacrificed and come back as an artifact', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 1);
  const trolls = put(game, 0, 'Tom, Bert, and William');
  const fodder = put(game, 0, kind('Bear', 3, 'Bear'));
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: trolls.id, ability: 0 });
  settle(game);
  assert.equal(onBf(game, fodder), false);
  assert.equal(game.players[0].hand.length, before + 2, 'three drawn, one discarded');
  game.destroy(trolls);
  settle(game);
  const [back] = game.battlefield.filter((x: any) => x.card === trolls.card);
  assert.deepEqual([game.isCreature(back), game.hasType(back, 'artifact')], [false, true]);
});

test('Inside Information lets you play the exiled cards this turn for life equal to their mana value', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const thrush = makeCard(game, 1, 'Old Thrush');
  game.players[1].library.unshift(thrush);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Inside Information').id, x: 2, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  ok(game, 0, { type: 'cast', card: thrush.id });
  assert.equal(game.players[0].life, 18);
});

test('Inside Information casts an X spell only with X = 0', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const spell = makeCard(game, 1, 'Inside Information');
  game.players[1].library.unshift(spell);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Inside Information').id, x: 1, targets: ['P1'] });
  settle(game);
  rejected(game, 0, { type: 'cast', card: spell.id, x: 3, targets: ['P1'] }, 'cannot_pay');
  ok(game, 0, { type: 'cast', card: spell.id, x: 0, targets: ['P1'] });
  assert.equal(game.players[0].life, 18, 'life equal to its mana value');
});

// ------------------------------------------------------------------ what paid for a spell

test('Smaug makes a tapped Treasure for each opposing artifact and draws when Treasure mana paid for a spell', () => {
  const game = newGame('Mountain');
  put(game, 1, 'Treasure', { token: true });
  put(game, 1, 'Treasure', { token: true });
  lands(game, 0, 'Mountain', 3);
  lands(game, 0, 'Swamp', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Smaug, Wicked Worm').id });
  settle(game);
  const mine = named(game, 'Treasure').filter((treasure: any) => treasure.ctrl === 0);
  assert.equal(mine.length, 2);
  assert.ok(mine.every((treasure: any) => treasure.tapped));
  mine[0].tapped = false;
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tidings of War').id, mana: [mine[0].id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'one card drawn');
  assert.equal(game.players[0].life, 19);
  const mountain = put(game, 0, 'Mountain');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tidings of War').id, mana: [mountain.id] });
  settle(game);
  assert.equal(game.players[0].life, 19, 'no Treasure, no draw');
});

test('Uncover the Moon-Letters draws the mana spent on a noncreature spell, then discards two', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Uncover the Moon-Letters');
  lands(game, 0, 'Mountain', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tidings of War').id });
  until(game, x => x.pending?.kind === 'choose', 'the may');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  const drawn = game.players[0].hand.length;
  asked(game);
  ok(game, 0, { type: 'choose', ids: game.players[0].hand.slice(0, 2).map((card: any) => card.id) });
  settle(game);
  assert.equal(game.players[0].hand.length, drawn - 2);
  const hands = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sunshot Militia').id });
  settle(game);
  assert.equal(game.players[0].hand.length, hands, 'a creature spell does not trigger it');
});

test('The Eagles Are Coming! returns any number of creatures once kicked, and Birds come at the next upkeep', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const bears = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  const theirs = put(game, 1, 'Bear Cub');
  const spell = hand(game, 0, 'The Eagles Are Coming!');
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === spell.id);
  assert.equal(option.modes[0].targets.length, 2, 'only creatures its controller owns');
  assert.equal(option.modes[0].targets[0].candidates.includes(theirs.id), false);
  rejected(game, 0, { type: 'cast', card: spell.id, targets: bears.map(bear => bear.id) });
  ok(game, 0, { type: 'cast', card: spell.id, kicked: true, targets: bears.map(bear => bear.id) });
  resolveAll(game);
  assert.equal(game.players[0].hand.filter((card: any) => card.name === 'Bear Cub').length, 2);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next upkeep');
  resolveAll(game);
  const birds = game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Bird'));
  assert.equal(birds.length, 2);
  assert.equal(birds[0].ctrl, 0);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the upkeep after');
  resolveAll(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Bird')).length, 2);
});

test("The Eagles Are Coming! counts a token it returns to its owner's hand", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const cub = put(game, 0, 'Bear Cub', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Eagles Are Coming!').id, targets: [cub.id] });
  resolveAll(game);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next upkeep');
  resolveAll(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Bird')).length, 1);
});

test('The Eagles Are Coming! cannot target a creature with protection from white', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const cub = put(game, 0, 'Bear Cub');
  cub.perma = [{ p: 0, t: 0, kws: ['protection from white'] }];
  rejected(
    game,
    0,
    { type: 'cast', card: hand(game, 0, 'The Eagles Are Coming!').id, targets: [cub.id] },
    'illegal_target',
  );
});

test('Thorin gives ward {1} with an enduring story, and Dwarven Mattock gives its Dwarf ward {1} of its own', () => {
  const game = newGame('Mountain');
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Thorin Oakenshield');
  assert.deepEqual(game.ward(bear), []);
  put(game, 0, 'Treasure', { token: true });
  put(game, 0, 'Treasure', { token: true });
  assert.deepEqual(game.ward(bear), [{ n: 1 }]);
  const dwarf = game.enter(makeCard(game, 0, tokenName('Dwarf', 2, 2, ['R'], ['Dwarf'], false, [])), 0, {
    token: true,
  });
  lands(game, 0, 'Mountain', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dwarven Mattock').id });
  until(game, x => x.pending?.kind === 'targets', 'the Mattock to enter');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [dwarf.id] });
  resolveAll(game);
  assert.equal(game.power(dwarf), 4);
  assert.deepEqual(game.ward(dwarf), [{ n: 1 }, { n: 1 }], 'two wards, each triggering on its own');
});

test('Bard, King of Dale draws two for each card except the first of its controller’s draw step, and doubles tokens', () => {
  const game = newGame('Island', 'Island');
  put(game, 0, 'Bard, King of Dale');
  const size = () => game.players[0].hand.length;
  let before = size();
  game.draw(0, 1);
  assert.equal(size() - before, 2, 'a draw in the main phase is doubled');
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  // The turn's draw was the first card of the draw step, drawn once; the one after it is doubled.
  before = size();
  game.draw(0, 2);
  assert.equal(size() - before, 4);
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Treasure').length, 2);
});

test('Elrond draws once a turn when you activate a creature’s ability, and exiles your permanents until the end step', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 14);
  const elrond = put(game, 0, 'Elrond, Moon-Reader');
  const bear = put(game, 0, 'Bear Cub');
  const drawn = game.players[0].hand.length;
  const flicker = abilityAt(game, elrond, 'Exile');
  ok(game, 0, { type: 'activate', permanent: elrond.id, ability: flicker, targets: [bear.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, drawn + 1);
  assert.equal(named(game, 'Bear Cub').length, 0, 'exiled until the next end step');
  ok(game, 0, { type: 'activate', permanent: elrond.id, ability: flicker, targets: [] });
  settle(game);
  assert.equal(game.players[0].hand.length, drawn + 1, 'once each turn');
  until(game, x => named(x, 'Bear Cub').length === 1, 'the Bear Cub back at the end step');
});

test('Settle the Wreckage exiles all the attackers at once, so each sees the others go', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  // Syr Vondam is exiled first in battlefield order and still hears the Dog exiled beside it.
  const vondam = put(game, 1, 'Syr Vondam, Sunstar Exemplar');
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  game.combat = { attackers: [{ id: vondam.id }, { id: dog.id }] };
  const { life } = game.players[1];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Settle the Wreckage').id, targets: ['P1'] });
  asked(game);
  answer(game, 'no');
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  assert.equal(game.players[1].life, life + 1);
});

test('Vow to Erebor untaps its target the way the rules do, so a creature that cannot untap stays tapped', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const dog = put(game, 0, 'Long-Bodied Grey Dog', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Vow to Erebor').id, targets: [dog.id] });
  settle(game);
  assert.deepEqual([dog.tapped, game.power(dog)], [true, 4]);
});

test("Burglar's Plot cannot target a permanent with protection from blue", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const bird = put(game, 0, 'Old Thrush');
  const dog = put(game, 1, 'Long-Bodied Grey Dog', { kws: ['protection from blue'] });
  const card = hand(game, 0, "Bilbo, Luckwearer // Burglar's Plot");
  rejected(
    game,
    0,
    { type: 'cast', card: card.id, face: "Burglar's Plot", targets: [bird.id, dog.id] },
    'illegal_target',
  );
});

test('An Unexpected Party chooses its creature type before it is on the battlefield', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const dog = put(game, 0, 'Long-Bodied Grey Dog');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'An Unexpected Party // At the Door').id });
  asked(game);
  assert.equal(named(game, 'An Unexpected Party // At the Door').length, 0, 'asked as it enters');
  answer(game, 'Dog');
  settle(game);
  assert.equal(game.power(dog), 4);
});

test("Enchanted River's Grasp still taps its creature when the Aura is gone before its trigger resolves", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  dog.counters['+1/+1'] = 2;
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Enchanted River's Grasp").id, targets: [dog.id] });
  until(game, x => named(x, "Enchanted River's Grasp").length > 0, 'the Aura');
  const [aura] = named(game, "Enchanted River's Grasp");
  game.leave(aura, 'graveyard');
  settle(game);
  assert.equal(dog.tapped, true);
  assert.equal(dog.counters['+1/+1'] ?? 0, 0);
});

test("Wizard's Staff's prowess still pumps the creature when the Staff is gone before it resolves", () => {
  const game = newGame('Island');
  const healer = put(game, 0, 'Lakeshore Apothecary');
  const staff = put(game, 0, "Wizard's Staff", { attachTo: healer.id });
  game.emit('castNoncreature', { player: 0, item: {} });
  game.leave(staff, 'graveyard');
  settle(game);
  assert.equal(game.power(healer), 1 + 2, 'both prowess triggers resolve');
});

test('Gone Fishing exiles both targets at once, so each sees the other go', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const vondam = put(game, 0, 'Syr Vondam, Sunstar Exemplar');
  const dog = put(game, 0, 'Long-Bodied Grey Dog');
  const { life } = game.players[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gone Fishing').id, targets: [vondam.id, dog.id] });
  settle(game);
  assert.equal(game.players[0].life, life + 1, 'Syr Vondam hears the Dog exiled beside it');
});

test('Crude Bent Blade makes the opponent sacrifice, which their sacrifice triggers hear', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  put(game, 1, 'The Sackville-Bagginses');
  const treasure = token(game, 1, 'Treasure');
  const soldier = put(game, 1, 'Old Thrush', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Crude Bent Blade').id });
  aim(game, ['P1']);
  asked(game, 'choose');
  answer(game, soldier.id);
  settle(game);
  assert.equal(onBf(game, soldier), false);
  assert.equal(onBf(game, treasure), true);
  assert.equal(game.players[0].life, 19, 'the token was sacrificed');
});

test('Rhovanion Rampager sacrifices, so a token it sacrifices is heard by The Sackville-Bagginses', () => {
  const game = newGame('Swamp');
  const rampager = put(game, 0, 'Rhovanion Rampager');
  put(game, 0, 'The Sackville-Bagginses');
  const flunkies = put(game, 0, 'Goblin-town Flunkies', { token: true });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [rampager.id] });
  asked(game);
  answer(game, flunkies.id);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(rampager.counters['+1/+1'], 1);
  assert.equal(game.players[1].life, 15, 'four combat damage and one life from the token sacrificed');
});

test("Last Light of Durin's Day and The Misty Mountains Cold sacrifice themselves", () => {
  const game = newGame('Mountain');
  const light = put(game, 0, "Last Light of Durin's Day");
  light.counters.quest = 5;
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Mountain').id });
  settle(game);
  assert.equal(onBf(game, light), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
  lands(game, 0, 'Mountain', 3);
  for (let i = 0; i < 3; i += 1) {
    token(game, 0, 'Treasure');
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Misty Mountains Cold').id });
  settle(game);
  assert.equal(named(game, 'The Misty Mountains Cold').length, 0);
  assert.equal(game.players[0].stats.sacrificed, 2);
  assert.equal(named(game, 'Dragon').length, 1);
});

test("Beorn's Hospitality becomes a creature for good even while another effect makes it one for the turn", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  const hospitality = put(game, 0, "Beorn's Hospitality");
  hospitality.mods.push({ p: 0, t: 0, kws: [], add: ['creature'] });
  ok(game, 0, { type: 'activate', permanent: hospitality.id, ability: 0 });
  settle(game);
  hospitality.mods.length = 0;
  assert.equal(game.isCreature(hospitality), true);
  assert.equal(game.subtypes(hospitality).includes('Bear'), true);
  assert.equal(game.power(hospitality), 7);
});

test('Cantankerous Keepers takes only the Elf cards milled into the graveyard', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  put(game, 0, 'Festival of Embers');
  const elf = makeCard(game, 0, 'Boughside Wanderers');
  game.players[0].library.unshift(elf);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cantankerous Keepers').id });
  settle(game);
  assert.equal(game.players[0].hand.includes(elf), false);
  assert.equal(game.players[0].exile.includes(elf), true, 'Festival of Embers exiled it instead');
});

test('Little Bear untaps the way the rules do, so a creature that cannot untap stays tapped', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const dog = put(game, 0, 'Long-Bodied Grey Dog', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Little Bear').id });
  aim(game, [dog.id]);
  settle(game);
  assert.equal(dog.tapped, true);
});

test('The Notary Hobbits and Smaug make their tokens in one event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Notary Hobbits').id });
  settle(game);
  assert.equal(game.players[0].stats.tokenEvents, 1, 'two copies, one event');
  put(game, 0, 'Treasure', { token: true });
  put(game, 0, 'Treasure', { token: true });
  game.enter(makeCard(game, 1, 'Smaug, Wicked Worm'), 1);
  settle(game);
  assert.equal(game.players[1].stats.tokenEvents, 1, 'two Treasures, one event');
});

test('Bolg of the North sacrifices the creature, so the sacrifice is counted', () => {
  const game = newGame('Swamp');
  const flunkies = put(game, 0, 'Goblin-town Flunkies', { token: true });
  const dog = put(game, 1, 'Long-Bodied Grey Dog');
  game.enter(makeCard(game, 0, 'Bolg of the North'), 0);
  asked(game);
  answer(game, flunkies.id);
  aim(game, [dog.id]);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('My Precious shows its equip line as its equip ability', () => {
  const game = newGame('Swamp');
  const precious = put(game, 0, 'My Precious // Allure of Power');
  assert.equal(game.abilities(precious)[0].text.startsWith('Equip—'), true);
});

test('Silvan Rally and Gleam of Death take only the cards milled into the graveyard', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  put(game, 0, 'Festival of Embers');
  const land = makeCard(game, 0, 'Forest');
  const spell = makeCard(game, 0, 'Gaze in Wonder');
  game.players[0].library.unshift(land, spell);
  const card = hand(game, 0, 'Thranduil, Sindarin Liege // Silvan Rally');
  ok(game, 0, { type: 'cast', card: card.id, face: 'Silvan Rally' });
  until(game, x => x.pending?.kind === 'choose' || (!x.stack.length && !x.pending), 'the choice of lands');
  const offered = (game.pending?.options ?? []).map((option: any) => option.id);
  assert.equal(offered.includes(land.id), false, 'Festival of Embers exiled it instead');
  settle(game);
  game.players[0].library.unshift(spell);
  game.players[0].exile.splice(game.players[0].exile.indexOf(spell), 1);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Glamdring, Foe-hammer // Gleam of Death').id,
    face: 'Gleam of Death',
  });
  settle(game);
  assert.equal(game.players[0].hand.includes(spell), false);
});

test('Orcrist makes its Treasures in one event', () => {
  const game = newGame('Mountain');
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Bear Cub');
  const orcrist = put(game, 0, 'Orcrist, Goblin-cleaver');
  orcrist.attached = bear.id;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.pending?.kind === 'blockers' || x.pending?.kind === 'choose', 'blockers or the type');
  if (game.pending.kind === 'blockers') {
    ok(game, 1, { type: 'declare_blockers', blocks: [] });
  }
  asked(game);
  answer(game, 'Bear');
  settle(game);
  assert.equal(named(game, 'Treasure').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1, 'two Treasures, one event');
});

test('Halflingcycling discards Hobbit Hole to find a Halfling card, not a basic land', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Plains'));
  library.unshift(makeCard(game, 0, 'Belladonna Took'));
  const hole = hand(game, 0, 'Hobbit Hole');
  ok(game, 0, { type: 'cycle', card: hole.id });
  assert.equal(game.players[0].graveyard.includes(hole), true, 'the card is discarded as the cost');
  asked(game);
  const offered = game.pending.options.map((option: any) => option.label);
  assert.deepEqual(offered, ['Belladonna Took']);
  answer(game, game.pending.options[0].id);
  settle(game);
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Belladonna Took'),
    true,
  );
});
