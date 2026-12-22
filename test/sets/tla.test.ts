import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, TOKENS } from '../../src/cards.ts';
import {
  castPaid,
  chooseIds,
  combat,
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

// Checks for the hand-written cards of Avatar: The Last Airbender, each driven through the engine as a player would.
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
const cast = (game: any, name: string, extra: any = {}) =>
  ok(game, 0, { type: 'cast', card: hand(game, 0, name).id, ...extra });
// Answers the targets a triggered ability is waiting for.
const aim = (game: any, targets: (string | null)[], mode = 0) => {
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'a trigger asking for its targets');
  ok(game, game.pending.player, { type: 'choose_targets', mode, targets });
};

test('airbending exiles a permanent and lets its owner cast it for two generic mana', () => {
  const game = newGame('Plains', 'Forest');
  lands(game, 0, 'Plains', 3);
  lands(game, 1, 'Forest', 2);
  const bear = put(game, 1, 'Savannah Lions');
  const { card } = bear;
  cast(game, 'Airbending Lesson', { targets: [bear.id] });
  settle(game);
  assert.equal(onBf(game, bear), false);
  assert.equal(game.players[1].exile.includes(card), true);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1 && !x.pending, "the opponent's main phase");
  ok(game, 1, { type: 'cast', card: card.id });
  settle(game);
  assert.equal(named(game, 'Savannah Lions').length, 1);
  assert.equal(
    game.lands(1).filter((land: any) => land.tapped).length,
    2,
    'it cost {2}; the Forests could not have paid its own white cost',
  );
});

test('an earthbent land is a 0/0 creature with haste and counters, and comes back tapped when it dies', () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 4);
  cast(game, 'Earthbending Lesson', { targets: [forest.id] });
  settle(game);
  assert.equal(game.isCreature(forest), true);
  assert.equal(game.hasType(forest, 'land'), true);
  assert.deepEqual([game.power(forest), game.toughness(forest)], [4, 4]);
  assert.equal(game.kws(forest).has('haste'), true);
  const { card } = forest;
  game.destroy(forest);
  settle(game);
  const back = game.battlefield.find((permanent: any) => permanent.card === card);
  assert.ok(back, 'the land returned');
  assert.equal(back.tapped, true);
  assert.equal(game.isCreature(back), false);
});

test('firebending mana arrives on attack and lasts until the end of combat', () => {
  const game = newGame('Mountain');
  const sages = put(game, 0, 'Fire Sages');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [sages.id] });
  until(game, x => x.pending?.kind === 'blockers' || x.step === 'declareBlockers', 'the declare blockers step');
  assert.equal(game.players[0].pool.length, 1, 'the red mana is still there in a later combat step');
  assert.deepEqual(game.players[0].pool[0], ['R']);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[0].pool.length, 0, 'it is gone once combat is over');
});

test('firebending X counts the creatures there are as the trigger resolves', () => {
  const game = newGame('Mountain');
  const warriors = put(game, 0, 'Sun Warriors');
  put(game, 0, 'Jibbirik Omnivore');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [warriors.id] });
  until(game, x => x.players[0].pool.length > 0 || x.step === 'main2', 'the mana');
  assert.equal(game.players[0].pool.length, 2);
});

test('a waterbend cost can be paid by tapping creatures and artifacts', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const koi = put(game, 0, 'Giant Koi');
  const index = abilityAt(game, koi, 'Waterbend');
  rejected(game, 0, { type: 'activate', permanent: koi.id, ability: index });
  const helpers = [put(game, 0, 'Jibbirik Omnivore'), put(game, 0, 'Jibbirik Omnivore')];
  ok(game, 0, { type: 'activate', permanent: koi.id, ability: index });
  until(game, x => x.pending?.kind !== 'choose', 'the helpers to be chosen');
  settle(game);
  assert.equal(game.kws(koi).has("can't be blocked"), true);
  // The Koi may tap itself to help pay, since it is one of its controller's untapped creatures.
  assert.equal(
    [koi, ...helpers].filter(permanent => permanent.tapped).length +
      game.lands(0).filter((land: any) => land.tapped).length,
    3,
  );
});

test('a spell with a waterbend cost needs that much more, in mana or in tapped helpers', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const spirit = hand(game, 0, 'Benevolent River Spirit');
  rejected(game, 0, { type: 'cast', card: spirit.id });
  for (let i = 0; i < 3; i += 1) {
    put(game, 0, 'Jibbirik Omnivore');
  }
  lands(game, 0, 'Island', 2);
  const helpers = named(game, 'Jibbirik Omnivore');
  ok(game, 0, { type: 'cast', card: spirit.id });
  settle(game);
  assert.equal(named(game, 'Benevolent River Spirit').length, 1);
  const tapped =
    helpers.filter((permanent: any) => permanent.tapped).length +
    game.lands(0).filter((land: any) => land.tapped).length;
  assert.equal(tapped, game.defOf(named(game, 'Benevolent River Spirit')[0]).mv + 5);
});

test('Accumulate Wisdom keeps one card, or all three with three Lessons in the graveyard', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  let before = game.players[0].hand.length;
  cast(game, 'Accumulate Wisdom');
  until(game, x => x.pending?.kind === 'choose', 'the choice of a card');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  bury(game, 0, 'Airbending Lesson', 2);
  before = game.players[0].hand.length;
  cast(game, 'Accumulate Wisdom');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 3, 'the first copy in the graveyard is the third Lesson');
});

test('Fancy Footwork cannot name the same creature twice', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const bear = put(game, 0, 'Jibbirik Omnivore', { tapped: true });
  const footwork = hand(game, 0, 'Fancy Footwork');
  rejected(game, 0, { type: 'cast', card: footwork.id, targets: [bear.id, bear.id] });
  ok(game, 0, { type: 'cast', card: footwork.id, targets: [bear.id, null] });
  settle(game);
  assert.equal(bear.tapped, false);
  assert.deepEqual([game.power(bear), game.toughness(bear)], [5, 4]);
});

test("Earth Rumble's fight takes its targets only after the land is earthbent", () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 4);
  const theirs = put(game, 1, 'Jibbirik Omnivore');
  const rumble = hand(game, 0, 'Earth Rumble');
  rejected(game, 0, { type: 'cast', card: rumble.id, targets: [forest.id, forest.id, theirs.id] });
  ok(game, 0, { type: 'cast', card: rumble.id, targets: [forest.id] });
  until(game, x => game.isCreature(forest) && !!x.pending, 'the reflexive trigger');
  aim(game, [forest.id, theirs.id]);
  settle(game);
  assert.equal(onBf(game, theirs), false, 'the 2/2 land creature fought the 3/2');
  assert.equal(onBf(game, forest), false);
});

test("Toph's power counts the +1/+1 counters on lands", () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 4);
  cast(game, 'Toph, the Blind Bandit');
  aim(game, [forest.id]);
  settle(game);
  const [toph] = named(game, 'Toph, the Blind Bandit');
  assert.equal(game.power(toph), 2);
  game.putCounters(forest, '+1/+1', 3);
  assert.equal(game.power(toph), 5);
});

test('Raucous Audience taps for two green with a creature of power 4 or more', () => {
  const game = newGame('Forest');
  const audience = put(game, 0, 'Raucous Audience');
  const units = () => game.sources(0, []).filter((unit: any) => unit.perm === audience).length;
  assert.equal(units(), 1);
  put(game, 0, 'Quakestrider Ceratops');
  assert.equal(units(), 2);
});

test('Bumi, King of Three Trials offers as many choices as there are Lessons', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  bury(game, 0, 'Airbending Lesson', 1);
  cast(game, 'Bumi, King of Three Trials');
  until(game, x => !!x.pending, 'the modes');
  const [bumi] = named(game, 'Bumi, King of Three Trials');
  const { modes } = game.defOf(bumi).triggers[0];
  const allowed = modes.filter((mode: any) => !mode.ok || mode.ok(game, bumi, 0));
  assert.equal(allowed.length, 4, 'nothing, or any one of the three');
  bury(game, 0, 'Airbending Lesson', 1);
  assert.equal(modes.filter((mode: any) => !mode.ok || mode.ok(game, bumi, 0)).length, 7);
});

test("Zuko's Conviction returns the card to hand, or to the battlefield tapped when kicked", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  bury(game, 0, 'Jibbirik Omnivore', 2);
  const [first, second] = game.players[0].graveyard;
  cast(game, "Zuko's Conviction", { targets: [first.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(first), true);
  cast(game, "Zuko's Conviction", { targets: [second.id], kicked: true });
  settle(game);
  assert.equal(named(game, 'Jibbirik Omnivore')[0]?.tapped, true);
});

test("Katara, the Fearless makes an Ally's trigger happen twice", () => {
  const game = newGame('Plains');
  put(game, 0, 'Katara, the Fearless');
  put(game, 0, 'Avatar Enthusiasts');
  const enthusiasts = named(game, 'Avatar Enthusiasts')[0];
  put(game, 0, 'Glider Kids');
  game.trigQ.length = 0;
  game.enter(makeCard(game, 0, 'Glider Kids'), 0);
  settle(game);
  assert.equal(enthusiasts.counters['+1/+1'], 2);
});

test('Secret Tunnel only works on two creatures that share a creature type', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 8);
  const tunnel = put(game, 0, 'Secret Tunnel');
  const [bear, other] = [put(game, 0, 'Jibbirik Omnivore'), put(game, 0, 'Jibbirik Omnivore')];
  const dreadmaw = put(game, 0, 'Quakestrider Ceratops');
  const index = abilityAt(game, tunnel, '{4}');
  rejected(game, 0, { type: 'activate', permanent: tunnel.id, ability: index, targets: [bear.id, dreadmaw.id] });
  rejected(game, 0, { type: 'activate', permanent: tunnel.id, ability: index, targets: [bear.id, bear.id] });
  ok(game, 0, { type: 'activate', permanent: tunnel.id, ability: index, targets: [bear.id, other.id] });
  settle(game);
  assert.equal(game.kws(bear).has("can't be blocked") && game.kws(other).has("can't be blocked"), true);
});

test('Abandoned Air Temple enters tapped unless its controller has a basic land', () => {
  const game = newGame('Plains');
  const alone = game.enter(makeCard(game, 0, 'Abandoned Air Temple'), 0);
  assert.equal(alone.tapped, true, 'another nonbasic land is not a basic land');
  lands(game, 0, 'Plains', 1);
  assert.equal(game.enter(makeCard(game, 0, 'Abandoned Air Temple'), 0).tapped, false);
});

test('Suki attacks with a tapped Ally token beside her, and her power counts it', () => {
  const game = newGame('Plains');
  const suki = put(game, 0, 'Suki, Kyoshi Warrior');
  assert.equal(game.power(suki), 1);
  combat(game, [suki]);
  assert.equal(named(game, 'Ally').length, 1);
  assert.equal(named(game, 'Ally')[0].tapped, true);
  assert.equal(game.players[1].life, 20 - 2 - 1, 'Suki dealt 2 and the token 1');
});

test('Avatar Destiny mills by the dead creature power with the Aura and returns to hand', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  bury(game, 0, 'Jibbirik Omnivore', 1);
  const bear = put(game, 0, 'Jibbirik Omnivore');
  cast(game, 'Avatar Destiny', { targets: [bear.id] });
  settle(game);
  assert.equal(game.power(bear), 4);
  assert.equal(game.subtypes(bear).includes('Avatar'), true);
  const library = game.players[0].library.length;
  game.destroy(bear);
  settle(game);
  assert.equal(game.players[0].library.length, library - 4, 'its power as it last was, before it joined the graveyard');
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Avatar Destiny'),
    true,
  );
});

test('Wan Shi Tong grows by X and draws half of it, then grows and draws whenever an opponent searches', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const before = game.players[0].hand.length;
  cast(game, 'Wan Shi Tong, Librarian', { x: 5 });
  settle(game);
  const [owl] = named(game, 'Wan Shi Tong, Librarian');
  assert.equal(owl.counters['+1/+1'], 5);
  assert.equal(game.players[0].hand.length, before + 2, 'half of five, rounded down');
  const ctxOf = (ctrl: number) => ({ ctrl, targets: [], name: 'test', kws: new Set<string>() });
  game.exec({ op: 'search', what: 'basic', to: 'hand' }, ctxOf(0));
  settle(game);
  assert.equal(owl.counters['+1/+1'], 5, 'his own controller searching does nothing');
  const drawn = game.players[0].hand.length;
  game.exec({ op: 'search', what: 'basic', to: 'hand' }, ctxOf(1));
  settle(game);
  assert.equal(owl.counters['+1/+1'], 6);
  assert.equal(game.players[0].hand.length, drawn + 1);
});

test('Obsessive Pursuit makes Clues and gives counters for each permanent sacrificed, with lifelink from three', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  cast(game, 'Obsessive Pursuit');
  settle(game);
  assert.deepEqual([game.players[0].life, named(game, 'Clue').length], [19, 1]);
  const bear = put(game, 0, 'Jibbirik Omnivore');
  const fodder = lands(game, 0, 'Swamp', 5);
  for (const land of fodder.slice(0, 2)) {
    game.sacrifice(land);
  }
  combat(game, [bear]);
  assert.equal(bear.counters['+1/+1'], 2);
  assert.equal(game.kws(bear).has('lifelink'), false);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next upkeep');
  assert.deepEqual([game.players[0].life, named(game, 'Clue').length], [18, 2]);
  for (const land of fodder.slice(2)) {
    game.sacrifice(land);
  }
  combat(game, [bear]);
  assert.equal(bear.counters['+1/+1'], 5);
  assert.equal(game.kws(bear).has('lifelink'), true);
  assert.equal(game.players[0].life, 18 + game.power(bear));
});

test('Tiger-Dillo attacks only beside another creature with power 4 or more, and The Lion-Turtle with three Lessons', () => {
  const game = newGame('Mountain');
  const dillo = put(game, 0, 'Tiger-Dillo');
  const turtle = put(game, 0, 'The Lion-Turtle');
  assert.deepEqual([game.canAttack(dillo), game.canAttack(turtle)], [false, false]);
  put(game, 0, 'Jibbirik Omnivore');
  bury(game, 0, 'Airbending Lesson', 2);
  assert.deepEqual([game.canAttack(dillo), game.canAttack(turtle)], [false, false], 'power 3 and two Lessons');
  put(game, 0, 'Quakestrider Ceratops');
  bury(game, 0, 'Airbending Lesson', 1);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [dillo.id, turtle.id] });
});

test('the Spirit token can block and be blocked only by Spirits', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const realm = put(game, 0, 'Realm of Koh');
  ok(game, 0, { type: 'activate', permanent: realm.id, ability: abilityAt(game, realm, '{3}{B}') });
  settle(game);
  const [spirit] = game.battlefield.filter((permanent: any) => permanent.token);
  spirit.sick = false;
  const bear = put(game, 1, 'Jibbirik Omnivore');
  assert.equal(game.blockProblem(bear, spirit) !== null, true);
  assert.equal(game.blockProblem(spirit, bear) !== null, true);
});

test('Path to Redemption stops its creature, then exiles it for an Ally during your turn', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const bear = put(game, 1, 'Jibbirik Omnivore');
  const path = put(game, 0, 'Path to Redemption', { attachTo: bear.id });
  assert.equal(game.kws(bear).has("can't attack or block"), true);
  ok(game, 0, { type: 'activate', permanent: path.id, ability: abilityAt(game, path, '{5}') });
  settle(game);
  assert.equal(onBf(game, bear), false);
  assert.equal(game.players[1].exile.includes(bear.card), true);
  assert.equal(named(game, game.defOf(game.battlefield.find((x: any) => x.token)).name).length, 1);
});

test('Sandbender Scavengers grows as you sacrifice, then returns a creature card no bigger than its power', () => {
  const game = newGame('Swamp');
  const scavengers = put(game, 0, 'Sandbender Scavengers');
  game.sacrifice(put(game, 0, 'Swamp'));
  settle(game);
  assert.equal(game.power(scavengers), 2);
  bury(game, 0, 'Quakestrider Ceratops', 1);
  bury(game, 0, 'Jibbirik Omnivore', 1);
  game.destroy(scavengers);
  until(game, x => x.pending?.kind === 'choose', 'the choice to exile it');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'the reflexive trigger');
  const [mode] = game.pending.data.modes;
  const omnivore = game.players[0].graveyard.find((card: any) => card.name === 'Jibbirik Omnivore');
  assert.deepEqual(mode.targets[0].candidates, [omnivore.id], 'the 2-mana card, and not the 6-mana one');
  aim(game, [omnivore.id]);
  settle(game);
  assert.equal(named(game, 'Jibbirik Omnivore').length, 1);
  assert.equal(game.players[0].exile.includes(scavengers.card), true);
});

test('Tolls of War makes one Ally a turn, and only for sacrifices during your turn', () => {
  const game = newGame('Plains');
  put(game, 0, 'Tolls of War');
  const fodder = lands(game, 0, 'Plains', 3);
  const allies = () => game.battlefield.filter((permanent: any) => permanent.token).length;
  game.sacrifice(fodder[0]);
  game.sacrifice(fodder[1]);
  settle(game);
  assert.equal(allies(), 1);
  until(game, x => x.active === 1 && x.step === 'main1', "the opponent's turn");
  game.sacrifice(fodder[2]);
  settle(game);
  assert.equal(allies(), 1);
});

test('Phoenix Fleet Airship copies itself at your end step after a sacrifice, and flies as a creature from eight', () => {
  const game = newGame('Swamp');
  const ship = put(game, 0, 'Phoenix Fleet Airship');
  assert.equal(game.isCreature(ship), false);
  until(game, x => x.step === 'cleanup', 'the end of the turn');
  assert.equal(named(game, 'Phoenix Fleet Airship').length, 1, 'nothing was sacrificed');
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  game.sacrifice(put(game, 0, 'Swamp'));
  until(game, x => x.step === 'cleanup', 'the end of the turn');
  assert.equal(named(game, 'Phoenix Fleet Airship').length, 2);
  for (let i = 0; i < 6; i += 1) {
    put(game, 0, 'Phoenix Fleet Airship');
  }
  assert.equal(game.isCreature(ship), true);
});

test("Hermitic Herbalist's two mana are for Lesson spells only", () => {
  const game = newGame('Forest');
  const herbalist = put(game, 0, 'Hermitic Herbalist');
  const units = (tag: string) => game.sources(0, [], tag).filter((unit: any) => unit.perm === herbalist).length;
  assert.equal(units('spell sorcery Lesson'), 3, 'its own ability and the two Lesson mana');
  assert.equal(units('spell creature'), 1);
});

test('Flopsie keeps a creature with power 4 or more from being blocked by more than one', () => {
  const game = newGame('Forest');
  put(game, 0, "Flopsie, Bumi's Buddy");
  const bear = put(game, 0, 'Jibbirik Omnivore');
  const flopsie = named(game, "Flopsie, Bumi's Buddy")[0];
  const limit = "can't be blocked by more than one creature";
  assert.deepEqual([game.kws(flopsie).has(limit), game.kws(bear).has(limit)], [true, false]);
});

test('Wolfbat returns from the graveyard with a finality counter on your second draw, if you pay {B}', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  bury(game, 0, 'Wolfbat', 1);
  game.draw(0, 1);
  settle(game);
  game.draw(0, 1);
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  const [bat] = named(game, 'Wolfbat');
  assert.equal(bat.counters.finality, 1);
});

test('Serpent of the Pass has flash from three Lessons and costs less for each noncreature, nonland card', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  bury(game, 0, 'Airbending Lesson', 2);
  const serpent = hand(game, 0, 'Serpent of the Pass');
  until(game, x => x.prio === 0 && x.step === 'end', 'the end step');
  rejected(game, 0, { type: 'cast', card: serpent.id });
  bury(game, 0, 'Airbending Lesson', 1);
  ok(game, 0, { type: 'cast', card: serpent.id });
  assert.equal(game.lands(0).filter((land: any) => land.tapped).length, 4, 'seven less the three Lessons');
  settle(game);
  assert.equal(named(game, 'Serpent of the Pass').length, 1);
  assert.equal(game.flashed(0, { name: 'Savannah Lions' }), false, 'on the battlefield it gives other spells no flash');
});

test('Fated Firepower adds its fire counters to damage your sources deal to opponents and their permanents', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  cast(game, 'Fated Firepower', { x: 2 });
  settle(game);
  const [firepower] = named(game, 'Fated Firepower');
  assert.equal(firepower.counters.fire, 2);
  const mine = put(game, 0, 'Jibbirik Omnivore');
  const theirs = put(game, 1, 'Quakestrider Ceratops');
  game.damagePlayer(1, 1, new Set(), 0);
  game.damagePerm(theirs, 1, new Set(), 0);
  game.damagePerm(mine, 1, new Set(), 0);
  assert.deepEqual([game.players[1].life, theirs.damage, mine.damage], [17, 3, 1]);
});

test("Ty Lee's target stays tapped for as long as you control her", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const theirs = put(game, 1, 'Jibbirik Omnivore');
  cast(game, 'Ty Lee, Chi Blocker');
  aim(game, [theirs.id]);
  settle(game);
  assert.equal(theirs.tapped, true);
  until(game, x => x.active === 1 && x.step === 'main1', "the opponent's turn");
  assert.equal(theirs.tapped, true);
  game.destroy(named(game, 'Ty Lee, Chi Blocker')[0]);
  until(game, x => x.active === 1 && x.turn === 4 && x.step === 'main1', "the opponent's next turn");
  assert.equal(theirs.tapped, false);
});

test('The Fire Nation Drill destroys a small creature when tapped and strips hexproof and indestructible', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const small = put(game, 1, 'Jibbirik Omnivore');
  const big = put(game, 1, 'Quakestrider Ceratops');
  big.mods.push({ p: 0, t: 0, kws: ['hexproof', 'indestructible'] });
  cast(game, 'The Fire Nation Drill');
  until(game, x => x.pending?.kind === 'choose', 'the choice to tap it');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'the reflexive trigger');
  assert.deepEqual(
    game.pending.data.modes[0].targets[0].candidates,
    [small.id],
    'only the creature with power 4 or less',
  );
  aim(game, [small.id]);
  settle(game);
  assert.equal(onBf(game, small), false);
  const [drill] = named(game, 'The Fire Nation Drill');
  ok(game, 0, { type: 'activate', permanent: drill.id, ability: abilityAt(game, drill, '{1}:') });
  settle(game);
  assert.deepEqual([game.kws(big).has('hexproof'), game.kws(big).has('indestructible')], [false, false]);
});

test('Fire Lord Zuko puts counters on your creatures when you cast from exile or a permanent enters from exile', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const zuko = put(game, 0, 'Fire Lord Zuko');
  const lions = put(game, 0, 'Savannah Lions');
  cast(game, 'Airbending Lesson', { targets: [lions.id] });
  settle(game);
  assert.equal(zuko.counters['+1/+1'] ?? 0, 0);
  ok(game, 0, { type: 'cast', card: lions.card.id });
  settle(game);
  assert.equal(zuko.counters['+1/+1'], 1, 'cast from exile; it entered from the stack');
  game.enter(makeCard(game, 0, 'Savannah Lions'), 0);
  assert.equal(zuko.counters['+1/+1'], 1, 'a card from the hand is not from exile');
});

test("Avatar's Wrath airbends every other creature and keeps opponents to their hands until your next turn", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const kept = put(game, 0, 'Savannah Lions');
  const gone = put(game, 1, 'Jibbirik Omnivore');
  cast(game, "Avatar's Wrath", { targets: [kept.id] });
  settle(game);
  assert.deepEqual([onBf(game, kept), onBf(game, gone)], [true, false]);
  assert.equal(inZone(game, 0, 'exile', "Avatar's Wrath"), true);
  lands(game, 1, 'Forest', 2);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the opponent's main phase");
  rejected(game, 1, { type: 'cast', card: gone.card.id });
});

test('Appa airbends any number of your other nonland permanents and makes an Ally for each spell cast from exile', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const lions = [put(game, 0, 'Savannah Lions'), put(game, 0, 'Savannah Lions')];
  cast(game, 'Appa, Steadfast Guardian');
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'the enters trigger');
  assert.equal(game.pending.data.modes[0].targets.length, 2);
  aim(game, [lions[0].id, lions[1].id]);
  settle(game);
  assert.equal(
    lions.some(lion => onBf(game, lion)),
    false,
  );
  ok(game, 0, { type: 'cast', card: lions[0].card.id });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 1);
});

test('The Last Agni Kai adds the excess damage as red mana, which lasts through the turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const big = put(game, 0, 'Quakestrider Ceratops');
  const small = put(game, 1, 'Jibbirik Omnivore');
  cast(game, 'The Last Agni Kai', { targets: [big.id, small.id] });
  settle(game);
  assert.equal(onBf(game, small), false);
  assert.equal(game.players[0].pool.length, 10, 'twelve damage to a creature with toughness 2');
  until(game, x => x.step === 'end', 'the end step');
  assert.equal(game.players[0].pool.length, 10);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.players[0].pool.length, 0);
});

test('Ozai turns mana that would be lost into red mana, and flies with six or more', () => {
  const game = newGame('Swamp');
  const ozai = put(game, 0, 'Ozai, the Phoenix King');
  game.players[0].pool.push(['U'], ['G'], ['B'], ['W'], ['R'], ['R']);
  settle(game);
  assert.equal(game.kws(ozai).has('flying'), true);
  until(game, x => x.step === 'beginCombat' || x.step === 'declareAttackers', 'the combat phase');
  const colours = game.players[0].pool.map((unit: string[]) => unit.filter(color => color !== 'keep').join(''));
  assert.deepEqual(colours, ['R', 'R', 'R', 'R', 'R', 'R']);
  game.players[0].pool.splice(0, 1);
  settle(game);
  assert.equal(game.kws(ozai).has('flying'), false);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.equal(game.players[0].pool.length, 5, 'the mana outlasts the turn as red mana');
});

test('Bumi, Unleashed untaps your lands and adds a combat in which only land creatures attack', () => {
  const game = newGame('Forest');
  const bumi = put(game, 0, 'Bumi, Unleashed');
  const forest = put(game, 0, 'Forest', { tapped: true });
  const lion = put(game, 0, 'Savannah Lions');
  game.exec({ op: 'earthbend', t: 0, n: 1 }, { ctrl: 0, targets: [forest.id], name: 'test', kws: new Set() });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bumi.id] });
  until(game, x => x.pending?.kind === 'attackers', 'the added combat');
  assert.equal(forest.tapped, false);
  rejected(game, 0, { type: 'declare_attackers', attackers: [lion.id] });
  ok(game, 0, { type: 'declare_attackers', attackers: [forest.id] });
});

test('Hama exiles a noncreature, nonland card the opponent milled, castable on your turn by waterbending', () => {
  const game = newGame('Swamp', 'Island');
  lands(game, 0, 'Swamp', 5);
  const lesson = makeCard(game, 1, 'Airbending Lesson');
  game.players[1].library.unshift(lesson);
  cast(game, 'Hama, the Bloodbender');
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'the enters trigger');
  step(game);
  until(game, x => x.pending?.kind === 'choose', 'the card to exile');
  ok(game, 0, { type: 'choose', ids: [lesson.id] });
  settle(game);
  assert.equal(game.players[1].exile.includes(lesson), true);
  const helpers = [put(game, 0, 'Savannah Lions'), put(game, 0, 'Savannah Lions'), put(game, 0, 'Savannah Lions')];
  const theirs = put(game, 1, 'Jibbirik Omnivore');
  ok(game, 0, { type: 'cast', card: lesson.id, targets: [theirs.id] });
  settle(game);
  const tapped = [...helpers, ...named(game, 'Hama, the Bloodbender')].filter(helper => helper.tapped);
  assert.equal(tapped.length, 3, 'waterbend {3} paid by tapping three creatures');
  assert.equal(onBf(game, theirs), false);
});

test('Lo and Li find a Lesson or Noble card, and give your Lesson spells lifelink while you control them', () => {
  const game = newGame('Swamp', 'Mountain');
  lands(game, 0, 'Swamp', 5);
  const [lesson, lion] = [makeCard(game, 0, 'Firebending Lesson'), makeCard(game, 0, 'Savannah Lions')];
  game.players[0].library.unshift(lesson, lion);
  cast(game, 'Lo and Li, Twin Tutors');
  until(game, x => x.pending?.kind === 'choose', 'the search');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [lesson.id],
    'a creature card that is not a Noble is not offered',
  );
  ok(game, 0, { type: 'choose', ids: [lesson.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(lesson), true);
  lands(game, 0, 'Mountain', 1);
  game.players[0].life = 10;
  const theirs = put(game, 1, 'Jibbirik Omnivore');
  ok(game, 0, { type: 'cast', card: lesson.id, targets: [theirs.id] });
  settle(game);
  assert.equal(game.players[0].life, 12, 'two damage dealt by a Lesson spell with lifelink');
});

test('The Legend of Kuruk scries and draws, and Avatar Kuruk makes Spirits and takes an extra turn', () => {
  const game = newGame('Island');
  const saga = put(game, 0, 'The Legend of Kuruk // Avatar Kuruk');
  saga.counters.lore = 0; // put() drops the first chapter's trigger, so the first lore counter is put again
  const [bottom, kept] = [makeCard(game, 0, 'Savannah Lions'), makeCard(game, 0, 'Jibbirik Omnivore')];
  game.players[0].library.unshift(bottom, kept);
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'choose', 'the scry');
  ok(game, 0, { type: 'choose', ids: [bottom.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(kept), true, 'the draw comes after the scry');
  assert.equal(game.players[0].library.at(-1), bottom);

  const avatar = put(game, 0, 'Avatar Kuruk');
  lands(game, 0, 'Plains', 1);
  cast(game, 'Savannah Lions');
  settle(game);
  assert.equal(named(game, 'Spirit').length, 1);
  lands(game, 0, 'Island', 19);
  const index = abilityAt(game, avatar, 'Exhaust');
  ok(game, 0, { type: 'activate', permanent: avatar.id, ability: index });
  settle(game);
  assert.deepEqual(game.extraTurns, [0]);
  rejected(game, 0, { type: 'activate', permanent: avatar.id, ability: index });
});

test('Avatar Aang draws for each kind of bending and transforms once all four were done this turn', () => {
  const game = newGame('Island');
  const aang = put(game, 0, 'Avatar Aang // Aang, Master of Elements');
  const before = game.players[0].hand.length;
  for (const [kind, done] of [
    ['waterbend', 'waterbent'],
    ['earthbend', 'earthbent'],
    ['firebend', 'firebent'],
  ]) {
    game.bump(0, done);
    game.emit(kind, { player: 0 });
  }
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
  assert.equal(game.players[0].hand.length, before + 3);
  assert.equal(aang.face, undefined, 'three of the four are not enough');
  game.bump(0, 'airbent');
  game.emit('airbend', { player: 0 });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
  assert.equal(game.defOf(aang).name, 'Aang, Master of Elements');
});

test('Crashing Wave taps up to X creatures, then its controller spreads three stun counters', () => {
  const game = newGame('Island', 'Forest');
  lands(game, 0, 'Island', 4);
  const bears = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const wave = hand(game, 0, 'Crashing Wave');
  rejected(game, 0, { type: 'cast', card: wave.id, x: 1, targets: [bears[0].id, bears[1].id] });
  ok(game, 0, { type: 'cast', card: wave.id, x: 2, targets: [bears[0].id, bears[1].id] });
  until(game, x => x.pending?.kind === 'choose', 'the first stun counter');
  assert.equal(game.pending.options.length, 2, 'only the tapped creatures');
  for (const bear of [bears[0], bears[0], bears[1]]) {
    until(game, x => x.pending?.kind === 'choose', 'a stun counter to place');
    ok(game, 0, { type: 'choose', ids: [bear.id] });
  }
  resolveAll(game);
  assert.deepEqual(
    bears.map(bear => bear.counters.stun ?? 0),
    [2, 1, 0],
  );
});

test('Foggy Swamp Visions copies X creature cards from graveyards until the next end step', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  bury(game, 1, 'Bear Cub', 1);
  bury(game, 0, 'Savannah Lions', 1);
  const targets = [game.players[1].graveyard[0].id, game.players[0].graveyard[0].id];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Foggy Swamp Visions').id, x: 2, targets });
  resolveAll(game);
  const copies = game.battlefield.filter((permanent: any) => permanent.token && permanent.ctrl === 0);
  assert.deepEqual(copies.map((permanent: any) => permanent.card.name).sort(), ['Bear Cub', 'Savannah Lions']);
  assert.equal(game.players[1].exile.length, 1);
  until(game, x => x.step === 'cleanup' || x.turn === 2, 'the end step');
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 0);
});

test('Foggy Swamp Visions sacrifices every token a replacement adds to its copies', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  put(game, 0, 'Doubling Season');
  bury(game, 1, 'Bear Cub', 1);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Foggy Swamp Visions').id,
    x: 1,
    targets: [game.players[1].graveyard[0].id],
  });
  resolveAll(game);
  const copies = () =>
    game.battlefield.filter((permanent: any) => permanent.token && permanent.card.name === 'Bear Cub');
  assert.equal(copies().length, 2);
  until(game, x => x.step === 'cleanup' || x.turn === 2, 'the end step');
  assert.equal(copies().length, 0);
});

test('The Rise of Sozin returns transformed after its third chapter', () => {
  const game = newGame('Swamp');
  const saga = put(game, 0, 'The Rise of Sozin // Fire Lord Sozin');
  saga.counters.lore = 2;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.deepEqual(
    game.battlefield
      .filter((permanent: any) => permanent.ctrl === 0)
      .map((permanent: any) => game.defOf(permanent).name),
    ['Fire Lord Sozin'],
  );
});

test('Fire Lord Sozin pays X to take creature cards with total mana value X or less', () => {
  const game = newGame('Mountain');
  const sozin = put(game, 0, 'Fire Lord Sozin');
  bury(game, 1, 'Bear Cub', 1);
  bury(game, 1, 'Lightning Strike', 1);
  bury(game, 1, 'Savannah Lions', 1);
  const [bear, , lions] = game.players[1].graveyard;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [sozin.id] });
  until(game, x => x.pending?.prompt?.startsWith('You may pay {X}'), 'the offer to pay X');
  assert.equal(game.pending.options.at(-1).id, '3', 'the firebending mana can pay');
  ok(game, 0, { type: 'choose', ids: ['2'] });
  until(game, x => x.pending?.kind === 'targets', 'the creature cards to take');
  const slots = game.pending.data.modes[0].targets;
  assert.equal(slots.length, 2, 'one slot for each creature card');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, lions.id] });
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, null] });
  resolveAll(game);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === bear && permanent.ctrl === 0),
    true,
  );
  assert.equal(game.players[1].graveyard.includes(lions), true);
});

test('Firebender Ascension copies an attack trigger once it has four quest counters', () => {
  const game = newGame('Mountain');
  const ascension = put(game, 0, 'Firebender Ascension');
  ascension.counters.quest = 2;
  const soldier = Object.keys(TOKENS).find(key => key.startsWith('Soldier') && key.includes('firebending 1'))!;
  const first = game.enter(makeCard(game, 0, soldier), 0, { token: true });
  const second = game.enter(makeCard(game, 0, soldier), 0, { token: true });
  first.sick = false;
  second.sick = false;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [first.id, second.id] });
  until(game, x => x.pending?.prompt?.startsWith('Copy'), 'the offer to copy');
  assert.equal(ascension.counters.quest, 4);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the triggers to resolve');
  assert.equal(game.players[0].pool.length, 3, 'two attack triggers and one copy');
});

test('Redirect Lightning changes the single target of a spell, and keeps it when no new one is given', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 3);
  lands(game, 1, 'Mountain', 1);
  const bear = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  game.prio = 1;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [bear.id] });
  const shock = game.stack.at(-1);
  ok(game, 1, { type: 'pass' });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Redirect Lightning').id, targets: [shock.id] });
  until(game, x => x.pending?.prompt?.includes('additional cost'), 'the additional cost');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  until(game, x => x.pending?.kind === 'targets', 'the new target');
  assert.equal(game.pending.data.modes[0].targets[0].candidates.includes(bear.id), false);
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  resolveAll(game);
  assert.equal(game.players[0].life, 20, 'the {2} was paid rather than the life');
  assert.equal(game.battlefield.includes(bear), true);
  assert.equal(game.battlefield.includes(theirs), false);
});

test('Honest Work makes the creature a Citizen that taps for {C}; Zhao with a counter makes nonbasic lands Mountains', () => {
  const game = newGame();
  const lions = put(game, 1, 'Savannah Lions');
  lions.counters['+1/+1'] = 2;
  game.enter(game.newCard('Honest Work', 0), 0, { attachTo: lions.id });
  settle(game);
  assert.equal(lions.tapped, true);
  assert.deepEqual(lions.counters, {});
  assert.deepEqual(game.subtypes(lions), ['Citizen']);
  assert.deepEqual([game.power(lions), game.toughness(lions)], [1, 1]);
  lions.tapped = false;
  assert.ok(game.sources(1, []).some((unit: any) => unit.perm === lions && unit.colors.includes('C')));

  const zhao = put(game, 0, 'Zhao, the Moon Slayer');
  const caves = game.enter(game.newCard('Bloodfell Caves', 1), 1);
  settle(game);
  assert.equal(caves.tapped, true, 'a nonbasic land enters tapped');
  caves.tapped = false;
  assert.equal(game.subtypes(caves).includes('Mountain'), false);
  zhao.counters.conqueror = 1;
  assert.deepEqual(game.subtypes(caves), ['Mountain']);
  const units = game.sources(1, []).filter((unit: any) => unit.perm === caves);
  assert.deepEqual(
    units.map((unit: any) => unit.colors),
    [['R']],
  );
});

test('Toph makes its controller’s nontoken artifacts lands, and earthbends 2 at the end step', () => {
  const game = newGame('Forest', 'Forest');
  put(game, 0, 'Toph, the First Metalbender');
  const scroll = put(game, 0, 'Waterbending Scroll');
  const theirs = put(game, 1, 'Waterbending Scroll');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(game.hasType(scroll, 'land'), true);
  assert.equal(game.hasType(scroll, 'artifact'), true);
  assert.equal(game.hasType(theirs, 'land'), false);
  assert.equal(game.lands(0).includes(scroll), true);
  assert.equal(game.lands(0).filter((x: any) => x.token).length, 0, 'not a token');
  until(
    game,
    x => x.step === 'end' && x.active === 0 && !x.stack.length && !x.trigQ.length && !x.pending,
    'my end step',
  );
  assert.equal(game.battlefield.filter((x: any) => x.ctrl === 0 && x.counters['+1/+1'] === 2).length, 1);
});

test('Koh exiles a creature, and has the abilities of the creature card last chosen with its ability', () => {
  const game = newGame('Swamp', 'Swamp');
  const niko = put(game, 1, 'Niko, Light of Hope');
  const koh = game.enter(game.newCard('Koh, the Face Stealer', 0), 0);
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [niko.id] });
  settle(game);
  assert.equal(game.battlefield.includes(niko), false);
  const own = game.abilities(koh).length;
  const pay = game.abilities(koh).findIndex((x: any) => x.text.startsWith('Pay'));
  koh.sick = false;
  ok(game, 0, { type: 'activate', permanent: koh.id, ability: pay });
  settle(game);
  assert.equal(game.players[0].life, 19);
  assert.equal(koh.kohChosen, 'Niko, Light of Hope');
  assert.equal(game.abilities(koh).length, own + 1);
});

test('Azula, Cunning Usurper: the opponent exiles a creature and a card, which Azula’s controller casts with flash', () => {
  const game = newGame('Island', 'Forest');
  lands(game, 0, 'Island', 5);
  const bear = put(game, 1, 'Llanowar Elves');
  const elves = bear.card;
  const buried = makeCard(game, 1, 'Opt');
  game.players[1].graveyard.push(buried);
  game.players[0].hand.push(makeCard(game, 0, 'Azula, Cunning Usurper'));
  const azula = game.players[0].hand.at(-1);
  // Mana of any type pays: Islands cast both the green creature and the blue instant.
  game.players[0].pool.push(['B'], ['B'], ['U'], ['U'], ['B']);
  ok(game, 0, { type: 'cast', card: azula.id });
  until(game, x => x.pending, 'the enters trigger');
  aim(game, ['P1']);
  settle(game);
  assert.ok(game.players[1].exile.includes(elves) && game.players[1].exile.includes(buried));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Opt').id });
  const listed = game.legal(0).cast.map((entry: any) => entry.card);
  assert.ok(listed.includes(elves.id), 'a creature card is cast as though it had flash, with the stack not empty');
  ok(game, 0, { type: 'cast', card: elves.id });
  settle(game);
  // Once it has left exile it is a new object, which is not exiled with Azula even if it is exiled again.
  game.leave(
    game.battlefield.find((permanent: any) => permanent.card === elves),
    'exile',
  );
  assert.ok(game.players[1].exile.includes(elves));
  assert.ok(!game.legal(0).cast.some((entry: any) => entry.card === elves.id), 'exiled again by something else');
  until(game, x => x.turn === 2 && x.step === 'main1', 'the opponent’s turn');
  game.prio = 0;
  assert.ok(!game.legal(0).cast.some((entry: any) => entry.card === buried.id), 'only during your turn');
});

test("Sozin's Comet: foretold for {2} on your turn, then cast from exile on a later turn for its foretell cost", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const comet = hand(game, 0, "Sozin's Comet");
  assert.deepEqual(
    game.legal(0).foretell.map((entry: any) => entry.card),
    [comet.id],
  );
  ok(game, 0, { type: 'foretell', card: comet.id });
  assert.ok(game.players[0].exile.includes(comet));
  assert.equal(game.sees(1, comet), false, 'the opponent does not see the foretold card');
  rejected(game, 0, { type: 'cast', card: comet.id }, 'card_not_in_hand');
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  const bear = put(game, 0, 'Brazen Scourge');
  ok(game, 0, { type: 'cast', card: comet.id });
  settle(game);
  assert.equal(
    game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped).length,
    3,
    'it cost {2}{R}',
  );
  assert.ok(
    game.turnTrigs.some((trig: any) => trig.test({ perm: bear })),
    'the creature has firebending this turn',
  );
});

test('Avatar Aang transforms once when two bending triggers resolve after all four were done', () => {
  const game = newGame('Island');
  const aang = put(game, 0, 'Avatar Aang // Aang, Master of Elements');
  for (const done of ['waterbent', 'earthbent', 'firebent', 'airbent']) {
    game.bump(0, done);
  }
  game.emit('waterbend', { player: 0 });
  game.emit('earthbend', { player: 0 });
  settle(game);
  assert.equal(game.defOf(aang).name, 'Aang, Master of Elements', 'the second trigger does not transform him back');
});

test("Aang's Journey kicked is one search: one searched event, a basic land and a Shrine", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  game.players[0].library.push(makeCard(game, 0, 'Southern Air Temple'));
  let searches = 0;
  const emit = game.emit.bind(game);
  game.emit = (on: string, ...rest: any[]) => {
    if (on === 'searched') {
      searches += 1;
    }
    return emit(on, ...rest);
  };
  const before = game.players[0].hand.length;
  cast(game, "Aang's Journey", { kicked: true });
  until(game, x => x.pending?.prompt?.includes('basic land'), 'the land search');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.prompt?.includes('Shrine'), 'the Shrine search');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(searches, 1);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.ok(inZone(game, 0, 'hand', 'Southern Air Temple'));
  assert.equal(game.players[0].life, 22);
});

test("Aang's Iceberg's waterbend ability sacrifices it", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const iceberg = put(game, 0, "Aang's Iceberg");
  ok(game, 0, { type: 'activate', permanent: iceberg.id, ability: abilityAt(game, iceberg, 'Waterbend') });
  settle(game);
  assert.equal(onBf(game, iceberg), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Airbender Ascension still flickers when it has left before its end step trigger resolves', () => {
  const game = newGame('Plains');
  const ascension = put(game, 0, 'Airbender Ascension');
  ascension.counters.quest = 4;
  const bear = put(game, 0, 'Savannah Lions');
  until(game, x => x.pending?.kind === 'targets' || x.pending?.kind === 'trigger', 'the end step trigger');
  aim(game, [bear.id]);
  game.leave(ascension, 'graveyard');
  settle(game);
  assert.equal(onBf(game, bear), false, 'the old object is gone');
  assert.ok(
    game.battlefield.some((permanent: any) => permanent.card === bear.card),
    'it came back',
  );
});

test('Destined Confrontation sacrifices the creatures nobody keeps', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Savannah Lions');
  put(game, 1, 'Savannah Lions');
  cast(game, 'Destined Confrontation');
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length, 0);
  assert.deepEqual([game.players[0].stats.sacrificed, game.players[1].stats.sacrificed], [1, 1]);
});

test("Fancy Footwork untaps through the engine, so a creature that can't become untapped stays tapped", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const stuck = put(game, 0, 'Savannah Lions', { tapped: true, kws: ["can't become untapped"] });
  cast(game, 'Fancy Footwork', { targets: [stuck.id, null] });
  settle(game);
  assert.equal(stuck.tapped, true);
  assert.equal(game.power(stuck), 4);
});

test('Gather the White Lotus creates its Allies as one token event', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  let events = 0;
  const create = game.createTokens.bind(game);
  game.createTokens = (...args: any[]) => {
    events += 1;
    return create(...args);
  };
  cast(game, 'Gather the White Lotus');
  settle(game);
  assert.equal(events, 1);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 5);
});

test('The Legend of Yangchen chapter I exiles both chosen permanents at once', () => {
  const game = newGame('Plains', 'Forest');
  const first = put(game, 1, 'Aang, the Last Airbender');
  const second = put(game, 1, 'Appa, Loyal Sky Bison');
  let batches = 0;
  const leaveAll = game.leaveAll.bind(game);
  game.leaveAll = (moves: any[]) => {
    if (moves.length === 2) {
      batches += 1;
    }
    return leaveAll(moves);
  };
  game.enter(makeCard(game, 0, 'The Legend of Yangchen // Avatar Yangchen'), 0);
  until(game, x => x.pending?.player === 0 && x.pending?.prompt?.includes('exile'), 'the first choice');
  ok(game, 0, { type: 'choose', ids: [first.id] });
  until(game, x => x.pending?.player === 1 && x.pending?.prompt?.includes('exile'), 'the second choice');
  ok(game, 1, { type: 'choose', ids: [second.id] });
  settle(game);
  assert.equal(batches, 1);
  assert.equal(onBf(game, first) || onBf(game, second), false);
});

test('Vengeful Villagers sacrifices what pays for the stun counter', () => {
  const game = newGame('Plains', 'Forest');
  const villagers = put(game, 0, 'Vengeful Villagers');
  const fodder = put(game, 0, 'Savannah Lions');
  const bear = put(game, 1, 'Savannah Lions');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [villagers.id] });
  aim(game, [bear.id]);
  until(game, x => x.pending?.prompt?.includes('stun'), 'the offer to sacrifice');
  ok(game, 0, { type: 'choose', ids: [fodder.id] });
  settle(game);
  assert.equal(bear.tapped, true);
  assert.equal(bear.counters.stun, 1);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Honest Work taps and clears its creature even if the Aura is gone before its trigger resolves', () => {
  const game = newGame();
  const lions = put(game, 1, 'Savannah Lions');
  lions.counters['+1/+1'] = 2;
  const aura = game.enter(game.newCard('Honest Work', 0), 0, { attachTo: lions.id });
  until(game, x => x.stack.length > 0, 'the enters trigger on the stack');
  game.leave(aura, 'graveyard');
  settle(game);
  assert.equal(lions.tapped, true);
  assert.deepEqual(lions.counters, {});
});

test("Ember Island Production's 4/4 Hero is part of the token's copiable values", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const pakku = put(game, 0, 'Master Pakku');
  cast(game, 'Ember Island Production', { mode: 0, targets: [pakku.id] });
  settle(game);
  const [hero] = game.battlefield.filter((permanent: any) => permanent.token);
  assert.deepEqual([game.power(hero), game.toughness(hero)], [4, 4]);
  assert.equal(game.subtypes(hero).includes('Hero'), true);
  assert.equal(game.isLegendary(hero), false);
  game.copyToken(hero, 0);
  const again = game.battlefield.filter((permanent: any) => permanent.token).at(-1);
  assert.notEqual(again, hero);
  assert.deepEqual([game.power(again), game.toughness(again)], [4, 4], 'a copy of the token is a 4/4 Hero too');
  assert.equal(game.subtypes(again).includes('Hero'), true);
});

test('Watery Grasp still shuffles away the creature it enchanted when the Aura is gone before the ability resolves', () => {
  const game = newGame('Island', 'Forest');
  lands(game, 0, 'Island', 5);
  const lions = put(game, 1, 'Savannah Lions');
  const grasp = put(game, 0, 'Watery Grasp', { attachTo: lions.id });
  ok(game, 0, { type: 'activate', permanent: grasp.id, ability: abilityAt(game, grasp, 'Waterbend') });
  until(game, x => x.stack.length > 0, 'the ability on the stack');
  game.leave(grasp, 'graveyard');
  settle(game);
  assert.equal(onBf(game, lions), false);
  assert.equal(game.players[1].library.includes(lions.card), true);
});

// Counts the calls of leaveAll that move this many permanents at once.
const batchesOf = (game: any, size: number) => {
  const seen = { n: 0 };
  const leaveAll = game.leaveAll.bind(game);
  game.leaveAll = (moves: any[]) => {
    if (moves.length === size) {
      seen.n += 1;
    }
    return leaveAll(moves);
  };
  return seen;
};

test('Day of Black Sun destroys its creatures at once', () => {
  const game = newGame('Swamp', 'Forest');
  lands(game, 0, 'Swamp', 3);
  put(game, 0, 'Savannah Lions');
  put(game, 1, 'Savannah Lions');
  const seen = batchesOf(game, 2);
  cast(game, 'Day of Black Sun', { x: 1 });
  settle(game);
  assert.equal(seen.n, 1);
  assert.equal(named(game, 'Savannah Lions').length, 0);
});

test('The Rise of Sozin chapter I destroys all creatures at once', () => {
  const game = newGame('Swamp', 'Forest');
  put(game, 0, 'Savannah Lions');
  put(game, 1, 'Savannah Lions');
  const seen = batchesOf(game, 2);
  game.enter(makeCard(game, 0, 'The Rise of Sozin // Fire Lord Sozin'), 0);
  settle(game);
  assert.equal(seen.n, 1);
  assert.equal(named(game, 'Savannah Lions').length, 0);
});

test("Fire Navy Trebuchet's Ballistic Boulder is sacrificed at the next end step", () => {
  const game = newGame('Swamp');
  put(game, 0, 'Fire Navy Trebuchet');
  const lions = put(game, 0, 'Savannah Lions');
  combat(game, [lions]);
  assert.equal(named(game, 'Ballistic Boulder').length, 1);
  until(game, x => !named(x, 'Ballistic Boulder').length, 'the end step');
  assert.equal(game.turn, 1);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test("June can't pay her cost with a creature that can't be sacrificed", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const june = put(game, 0, 'June, Bounty Hunter');
  put(game, 0, 'Savannah Lions', { kws: ["can't be sacrificed"] });
  rejected(game, 0, { type: 'activate', permanent: june.id, ability: abilityAt(game, june, 'Sacrifice') });
  put(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'activate', permanent: june.id, ability: abilityAt(game, june, 'Sacrifice') });
});

test('Sold Out makes a Clue for a creature dealt damage as -1/-1 counters this turn', () => {
  const game = newGame('Swamp', 'Forest');
  lands(game, 0, 'Swamp', 4);
  const colony = put(game, 1, 'Buzzard-Wasp Colony');
  game.damagePerm(colony, 1, new Set(['wither']), 0, undefined);
  assert.equal(colony.damage, 0);
  cast(game, 'Sold Out', { targets: [colony.id] });
  settle(game);
  assert.equal(onBf(game, colony), false);
  assert.equal(named(game, 'Clue').length, 1);
});

test('a card that leaves exile and comes back is no longer exiled with Koh', () => {
  const game = newGame('Swamp', 'Swamp');
  const niko = put(game, 1, 'Niko, Light of Hope');
  const koh = game.enter(game.newCard('Koh, the Face Stealer', 0), 0);
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [niko.id] });
  settle(game);
  const { card } = niko;
  game.move(card, 'graveyard');
  game.move(card, 'exile');
  koh.sick = false;
  ok(game, 0, { type: 'activate', permanent: koh.id, ability: abilityAt(game, koh, 'Pay') });
  settle(game);
  assert.equal(koh.kohChosen, undefined);
});

test('a card that leaves exile and comes back is no longer exiled with Boiling Rock Rioter', () => {
  const game = newGame('Swamp', 'Swamp');
  const rioter = put(game, 0, 'Boiling Rock Rioter');
  bury(game, 0, 'Mai, Scornful Striker', 1);
  const [card] = game.players[0].graveyard;
  ok(game, 0, {
    type: 'activate',
    permanent: rioter.id,
    ability: abilityAt(game, rioter, 'Exile target'),
    targets: [card.id],
  });
  settle(game);
  assert.equal(game.players[0].exile.includes(card), true);
  game.move(card, 'graveyard');
  game.move(card, 'exile');
  rioter.tapped = false;
  lands(game, 0, 'Swamp', 2);
  let [asked, offered] = [false, false];
  const choose = game.pickCards.bind(game);
  game.pickCards = (player: number, prompt: string, cards: any[], ...rest: any[]) => {
    asked ||= prompt.includes('Ally spell');
    if (cards.includes(card)) {
      offered = true;
    }
    return choose(player, prompt, cards, ...rest);
  };
  combat(game, [rioter]);
  assert.deepEqual([asked, offered], [true, false]);
});

// Counts the token events that make tokens of a name containing `has`, and how many each one makes.
const tokenEvents = (game: any, has: string) => {
  const seen: number[] = [];
  const create = game.createTokens.bind(game);
  game.createTokens = (ctrl: number, specs: any[], ...rest: any[]) => {
    const n = specs.filter(spec => String(spec.name ?? '').includes(has)).reduce((sum, spec) => sum + spec.n, 0);
    if (n) {
      seen.push(n);
    }
    return create(ctrl, specs, ...rest);
  };
  return seen;
};

test('Crescent Island Temple makes its Monks for each Shrine as one token event', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Kyoshi Island Plaza');
  const seen = tokenEvents(game, 'Monk');
  game.enter(makeCard(game, 0, 'Crescent Island Temple'), 0);
  settle(game);
  assert.equal(seen[0], 2);
});

test('Fire Nation Attacks creates its two Soldiers as one token event', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const seen = tokenEvents(game, 'Soldier');
  cast(game, 'Fire Nation Attacks');
  settle(game);
  assert.deepEqual(seen, [2]);
});

test("Jet's Brainwashing kicked untaps through the engine, so a creature that can't become untapped stays tapped", () => {
  const game = newGame('Mountain', 'Forest');
  lands(game, 0, 'Mountain', 4);
  const stuck = put(game, 1, 'Savannah Lions', { tapped: true, kws: ["can't become untapped"] });
  cast(game, "Jet's Brainwashing", { targets: [stuck.id], kicked: true });
  settle(game);
  assert.equal(stuck.ctrl, 0);
  assert.equal(stuck.tapped, true);
});

test('Ran and Shaw make no copy when the graveyard no longer has three Dragons or Lessons as the trigger resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  bury(game, 0, 'Firebending Lesson', 3);
  cast(game, 'Ran and Shaw');
  until(game, x => named(x, 'Ran and Shaw').length === 1 && x.stack.length > 0, 'the enters trigger on the stack');
  game.players[0].graveyard.length = 0;
  settle(game);
  assert.equal(named(game, 'Ran and Shaw').length, 1);
});

test('Ran and Shaw have flying as well as firebending 2', () => {
  const game = newGame('Mountain');
  const dragons = put(game, 0, 'Ran and Shaw');
  assert.equal(game.kws(dragons).has('flying'), true);
});

test('Avatar Destiny on an earthbent land mills by its full last power, as a land card is not a creature card', () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 8);
  bury(game, 0, 'Jibbirik Omnivore', 1);
  cast(game, 'Earthbending Lesson', { targets: [forest.id] });
  settle(game);
  cast(game, 'Avatar Destiny', { targets: [forest.id] });
  settle(game);
  assert.equal(game.power(forest), 5);
  const library = game.players[0].library.length;
  game.destroy(forest);
  settle(game);
  assert.equal(game.players[0].library.length, library - 5);
});

test('Earth Kingdom General still offers the life when it has left before its trigger resolves', () => {
  const game = newGame('Forest');
  const general = put(game, 0, 'Earth Kingdom General');
  const bear = put(game, 0, 'Jibbirik Omnivore');
  game.putCounters(bear, '+1/+1', 2, false, 0);
  game.destroy(general);
  chooseIds(game, ['yes']);
  settle(game);
  assert.equal(game.players[0].life, 22);
});

test('Earthbender Ascension checks its four quest counters again as the reflexive trigger resolves', () => {
  const game = newGame('Forest');
  const ascension = put(game, 0, 'Earthbender Ascension');
  const bear = put(game, 0, 'Jibbirik Omnivore');
  ascension.counters.quest = 3;
  put(game, 0, 'Forest');
  game.emit('landfall', { perm: game.lands(0).at(-1) });
  aim(game, [bear.id]);
  ascension.counters.quest = 0;
  settle(game);
  assert.equal(bear.counters['+1/+1'] ?? 0, 0);
});

test('Invasion Tactics draws again in an additional combat', () => {
  const game = newGame('Forest');
  put(game, 0, 'Invasion Tactics');
  const haru = put(game, 0, 'Haru, Hidden Talent', { kws: ['vigilance'] });
  const drawn = game.players[0].hand.length;
  game.extraCombats = 1;
  for (let i = 0; i < 2; i += 1) {
    until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
    ok(game, 0, { type: 'declare_attackers', attackers: [haru.id] });
    until(game, x => x.pending?.kind === 'attackers' || x.step === 'main2', 'the next combat');
  }
  assert.equal(game.players[0].hand.length, drawn + 2);
});

test('Leaves from the Vine chapter II cannot target the same creature twice', () => {
  const game = newGame('Forest');
  const saga = put(game, 0, 'Leaves from the Vine');
  const bear = put(game, 0, 'Jibbirik Omnivore');
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'trigger' || x.pending?.kind === 'targets', 'the chapter II targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, bear.id] }, 'illegal_target');
});

test('Diligent Zookeeper counts a creature type once, even when an effect adds one it already has', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Diligent Zookeeper');
  const kyoshi = put(game, 0, 'Avatar Kyoshi');
  const before = game.power(kyoshi);
  cast(game, 'Avatar Destiny', { targets: [kyoshi.id] });
  settle(game);
  assert.equal(game.power(kyoshi), before);
});

// Takes every Lesson card out of a player's graveyard, as a graveyard-hate spell in response would.
const unbury = (game: any, playerIndex: number) => {
  const player = game.players[playerIndex];
  player.graveyard = player.graveyard.filter((card: any) => !CARDS[card.name]?.subtypes.includes('Lesson'));
};

test('Walltop Sentries gains no life when the Lesson has left the graveyard before its trigger resolves', () => {
  const game = newGame('Forest');
  const sentries = put(game, 0, 'Walltop Sentries');
  bury(game, 0, 'Earthbending Lesson', 1);
  game.destroy(sentries);
  until(game, x => x.stack.length > 0, 'the dies trigger on the stack');
  unbury(game, 0);
  settle(game);
  assert.equal(game.players[0].life, 20);
});

test('Dragonfly Swarm draws nothing when the Lesson has left the graveyard before its trigger resolves', () => {
  const game = newGame('Island');
  const swarm = put(game, 0, 'Dragonfly Swarm');
  bury(game, 0, 'Earthbending Lesson', 1);
  const drawn = game.players[0].hand.length;
  game.destroy(swarm);
  until(game, x => x.stack.length > 0, 'the dies trigger on the stack');
  unbury(game, 0);
  settle(game);
  assert.equal(game.players[0].hand.length, drawn);
});

test("Turtle-Duck's ability sets only its base power, keeping a base toughness an earlier effect set", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const duck = put(game, 0, 'Turtle-Duck');
  duck.mods.push({ p: 0, t: 0, kws: [], base: [1, 1] });
  ok(game, 0, { type: 'activate', permanent: duck.id, ability: abilityAt(game, duck, '{3}') });
  settle(game);
  assert.deepEqual([game.power(duck), game.toughness(duck)], [4, 1]);
});

test('Aang, Swift Savior activated twice transforms once, not back again', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 16);
  const aang = put(game, 0, "Aang, Swift Savior // Aang and La, Ocean's Fury");
  settle(game);
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'activate', permanent: aang.id, ability: abilityAt(game, aang, 'Waterbend') });
    chooseIds(game, []);
  }
  settle(game);
  assert.equal(game.defOf(aang).name, "Aang and La, Ocean's Fury");
});

test('Hei Bai sacrifices, so a creature that cannot be sacrificed is not offered', () => {
  const game = newGame('Plains');
  put(game, 0, 'Savannah Lions', { kws: ["can't be sacrificed"] });
  const lions = put(game, 0, 'Savannah Lions');
  const heiBai = put(game, 0, 'Hei Bai, Spirit of Balance');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [heiBai.id] });
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice choice');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [lions.id],
  );
  chooseIds(game, [lions.id]);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(heiBai.counters['+1/+1'], 2);
});

test("Avatar Aang's triggers show their whole line", () => {
  const front = CARDS['Avatar Aang // Aang, Master of Elements'].triggers.find(trigger => trigger.on === 'waterbend');
  assert.ok(front?.modes[0].text.startsWith('Whenever you waterbend'));
  const back = (CARDS['Aang, Master of Elements'] ?? TOKENS['Aang, Master of Elements']).triggers[0];
  assert.ok(back.modes[0].text.startsWith('At the beginning of each upkeep'));
});

test("Sokka, Tenacious Tactician's other Allies have prowess that triggers", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  put(game, 0, 'Sokka, Tenacious Tactician');
  const ally = put(game, 0, 'White Lotus Reinforcements');
  cast(game, 'Opt');
  settle(game);
  assert.deepEqual([game.power(ally), game.toughness(ally)], [3, 4]);
});

test('Planetarium of Wan Shi Tong still offers the free cast after it has left the battlefield', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const planetarium = put(game, 0, 'Planetarium of Wan Shi Tong');
  for (let i = 0; i < 2; i += 1) {
    game.players[0].library.unshift(makeCard(game, 0, 'Savannah Lions'));
  }
  cast(game, 'Opt');
  until(game, x => x.stack.some((item: any) => item.source === planetarium.id), 'the scry trigger');
  game.leave(planetarium, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the offer to cast the top card');
  chooseIds(game, ['yes']);
  settle(game);
  assert.equal(named(game, 'Savannah Lions').length, 1);
});

test("Toph, Hardheaded Teacher's target is chosen before the discard", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Forest', 2);
  hand(game, 0, 'Opt');
  cast(game, 'Toph, Hardheaded Teacher');
  settle(game);
  assert.equal(inZone(game, 0, 'hand', 'Opt'), true, 'with no instant in the graveyard the trigger does nothing');
  assert.equal(game.players[0].graveyard.length, 0);

  const again = newGame('Mountain');
  lands(again, 0, 'Mountain', 2);
  lands(again, 0, 'Forest', 2);
  bury(again, 0, 'Opt', 1);
  const mountain = hand(again, 0, 'Mountain');
  ok(again, 0, { type: 'cast', card: hand(again, 0, 'Toph, Hardheaded Teacher').id });
  until(again, x => x.pending?.kind === 'targets', 'the target');
  ok(again, 0, { type: 'choose_targets', mode: 0, targets: [again.players[0].graveyard[0].id] });
  chooseIds(again, [mountain.id]);
  settle(again);
  assert.equal(inZone(again, 0, 'hand', 'Opt'), true);
  assert.equal(inZone(again, 0, 'graveyard', 'Mountain'), true);
});

test("Rumble Arena's {1}, {T} ability is a mana ability", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const arena = put(game, 0, 'Rumble Arena');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(arena.tapped, true);
});

test('Trusty Boomerang returns even when the creature that threw it is gone', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const lions = put(game, 0, 'Savannah Lions');
  const target = put(game, 1, 'Savannah Lions');
  put(game, 0, 'Trusty Boomerang', { attachTo: lions.id });
  ok(game, 0, {
    type: 'activate',
    permanent: lions.id,
    ability: abilityAt(game, lions, 'Tap target creature'),
    targets: [target.id],
  });
  game.leave(lions, 'graveyard');
  settle(game);
  assert.equal(target.tapped, true);
  assert.equal(inZone(game, 0, 'hand', 'Trusty Boomerang'), true);
});

test("Barrels of Blasting Jelly's {1} ability is a mana ability, once each turn", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const barrels = put(game, 0, 'Barrels of Blasting Jelly');
  const index = abilityAt(game, barrels, 'Add one mana');
  ok(game, 0, { type: 'activate', permanent: barrels.id, ability: index });
  assert.equal(game.stack.length, 0, 'a mana ability does not use the stack');
  assert.equal(game.players[0].pool.length, 1);
  rejected(game, 0, { type: 'activate', permanent: barrels.id, ability: index }, 'once_per_turn');
});

test('Merchant of Many Hats returns from the graveyard, but not from exile once it has left', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const [first, second] = [makeCard(game, 0, 'Merchant of Many Hats'), makeCard(game, 0, 'Merchant of Many Hats')];
  game.players[0].graveyard.push(first, second);
  ok(game, 0, { type: 'activate', permanent: first.id, ability: 0 });
  settle(game);
  assert.equal(game.players[0].hand.includes(first), true);
  ok(game, 0, { type: 'activate', permanent: second.id, ability: 0 });
  game.move(second, 'exile'); // exiled in response
  settle(game);
  assert.equal(game.players[0].exile.includes(second), true, 'CR 400.7: the card in exile is a new object');
});

test('Solstice Revelations puts the card into the hand when its free cast is stopped', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const lesson = makeCard(game, 0, 'Firebending Lesson');
  game.players[0].library.unshift(lesson);
  put(game, 1, 'Savannah Lions');
  cast(game, 'Solstice Revelations');
  until(game, x => x.pending?.kind === 'choose', 'the offer to cast it');
  chooseIds(game, ['yes']);
  until(game, x => x.pending?.kind === 'targets', 'the cast');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [], cancel: true });
  settle(game);
  assert.ok(game.players[0].hand.includes(lesson));
});

test('Secret of Bloodbending controls a combat phase, or the whole turn when its waterbend cost was paid', () => {
  for (const kicked of [false, true]) {
    const game = newGame('Island', 'Island');
    lands(game, 0, 'Island', kicked ? 14 : 4);
    put(game, 1, 'Bear Cub'); // a creature, so that they are asked for attackers
    const secret = hand(game, 0, 'Secret of Bloodbending');
    ok(game, 0, { type: 'cast', card: secret.id, targets: ['P1'], ...(kicked && { kicked }) });
    settle(game);
    assert.equal(game.players[0].exile.includes(secret), true, 'it exiles itself');
    until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the opponent's turn");
    assert.equal(game.puppet?.by, kicked ? 0 : undefined);
    until(game, x => x.active === 1 && x.pending?.kind === 'attackers', 'their attackers');
    assert.equal(game.puppet?.by, 0);
    until(game, x => x.step === 'main2', 'their second main phase');
    assert.equal(game.puppet?.by, kicked ? 0 : undefined);
  }
});
