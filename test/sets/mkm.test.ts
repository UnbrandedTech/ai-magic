import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../../src/cards.ts';
import { cloak, FACE_DOWN, turnUp } from '../../src/mechanics/disguise.ts';
import { isSuspected, suspectIt } from '../../src/mechanics/suspect.ts';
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

// Checks for the hand-written cards of Murders at Karlov Manor, each driven through the engine as a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string, n = 1) => {
  for (let i = 0; i < n; i += 1) {
    game.players[playerIndex].graveyard.push(makeCard(game, playerIndex, name));
  }
};
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const said = (game: any, text: string) => game.log.some((entry: any) => entry.text?.includes(text));

test('a card cast with disguise is a nameless 2/2 with ward until its cost turns it face up', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 9);
  const card = hand(game, 0, 'Bubble Smuggler');
  ok(game, 0, { type: 'cast', card: card.id, face: FACE_DOWN });
  assert.equal(said(game, 'Bubble Smuggler'), false, 'the log does not name the card');
  assert.equal(card.name, 'Bubble Smuggler');
  settle(game);
  const [creature] = named(game, FACE_DOWN);
  assert.deepEqual([game.power(creature), game.toughness(creature)], [2, 2]);
  assert.equal(game.defOf(creature).ward, 2);
  assert.equal(
    game.view(1).battlefield.some((permanent: any) => permanent.name === 'Bubble Smuggler'),
    false,
  );
  ok(game, 0, { type: 'activate', permanent: creature.id, ability: abilityAt(game, creature, 'face up') });
  assert.equal(game.stack.length, 0, 'turning face up does not use the stack');
  assert.equal(game.defOf(creature).name, 'Bubble Smuggler');
  assert.equal(creature.counters['+1/+1'], 4, 'its counters arrive as it is turned up');
  assert.equal(abilityAt(game, creature, 'face up'), -1);
});

test('a card without disguise cannot be cast face down', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  hand(game, 0, 'Bubble Smuggler'); // a card with disguise switches the mechanic on
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Marketwatch Phantom').id, face: FACE_DOWN }, 'bad_action');
});

test('a cloaked creature card turns up for its mana cost, and another card stays down', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const creature = cloak(game, 0, makeCard(game, 0, 'Marketwatch Phantom'));
  assert.equal(creature, undefined, 'a card that is in no zone is not cloaked');
  const cards = ['Marketwatch Phantom', 'No Witnesses'].map(name => hand(game, 0, name));
  const [phantom, sorcery] = cards.map(card => cloak(game, 0, card)!);
  assert.equal(abilityAt(game, sorcery, 'face up'), -1);
  assert.equal(turnUp(game, sorcery), false);
  ok(game, 0, { type: 'activate', permanent: phantom.id, ability: abilityAt(game, phantom, 'face up') });
  assert.equal(game.defOf(phantom).name, 'Marketwatch Phantom');
});

test("Karlov Watchdog keeps the opponent face down on its controller's turn", () => {
  const game = newGame('Plains', 'Island');
  put(game, 0, 'Karlov Watchdog');
  const hidden = cloak(game, 1, hand(game, 1, 'Marketwatch Phantom'))!;
  assert.equal(turnUp(game, hidden), false);
  assert.equal(abilityAt(game, hidden, 'face up'), -1);
});

test('a suspected creature has menace and cannot block until Absolving Lammasu clears it', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const guard = put(game, 1, 'Neighborhood Guardian');
  const lammasu = hand(game, 0, 'Absolving Lammasu');
  suspectIt(game, guard);
  assert.equal(game.kws(guard).has('menace'), true);
  assert.equal(game.kws(guard).has("can't block"), true);
  ok(game, 0, { type: 'cast', card: lammasu.id });
  settle(game);
  assert.equal(isSuspected(guard), false);
  assert.equal(game.kws(guard).has('menace'), false);
});

test('Behind the Mask shrinks its target only when evidence was collected', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const wall = put(game, 1, 'Sanctuary Wall');
  const first = hand(game, 0, 'Behind the Mask');
  rejected(game, 0, { type: 'cast', card: first.id, targets: [wall.id], kicked: true }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: first.id, targets: [wall.id] });
  settle(game);
  assert.deepEqual([game.power(wall), game.toughness(wall)], [4, 3]);
  bury(game, 0, 'Absolving Lammasu', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Behind the Mask').id, targets: [wall.id], kicked: true });
  ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  assert.equal(game.players[0].exile.length, 0, 'a choice worth 1 falls short of 6 and is asked again');
  assert.match(game.pending.prompt, /only 1\./);
  ok(game, 0, { type: 'choose', ids: game.players[0].graveyard.slice(0, 2).map((card: any) => card.id) });
  settle(game);
  assert.equal(game.players[0].exile.length, 2);
  assert.deepEqual([game.power(wall), game.toughness(wall)], [1, 1]);
});

test('Call a Surprise Witness returns a flying Spirit', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  bury(game, 0, 'Neighborhood Guardian');
  const [card] = game.players[0].graveyard;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Call a Surprise Witness').id, targets: [card.id] });
  settle(game);
  const [guardian] = named(game, 'Neighborhood Guardian');
  assert.equal(game.kws(guardian).has('flying'), true);
  assert.equal(game.hasType(guardian, 'Spirit'), true);
});

test('Wrench gives its ability to the creature it equips', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const bearer = put(game, 0, 'Neighborhood Guardian', { sick: false });
  const other = put(game, 0, 'Marketwatch Phantom', { sick: false });
  const victim = put(game, 1, 'Marketwatch Phantom');
  put(game, 0, 'Wrench', { attachTo: bearer.id });
  assert.equal(abilityAt(game, other, 'Tap target'), -1);
  ok(game, 0, {
    type: 'activate',
    permanent: bearer.id,
    ability: abilityAt(game, bearer, 'Tap target'),
    targets: [victim.id],
  });
  settle(game);
  assert.equal(bearer.tapped && victim.tapped, true);
  assert.equal(game.power(bearer), 3);
});

test('a Case is solved once its condition holds at the end step', () => {
  const game = newGame('Island');
  const falcon = put(game, 0, 'Case of the Filched Falcon');
  for (let i = 0; i < 3; i += 1) {
    put(game, 0, 'Treasure', { token: true });
  }
  until(game, x => x.turn === 2, 'the second turn');
  assert.equal(falcon.face, CARDS['Case of the Filched Falcon'].solved);
  lands(game, 0, 'Island', 3);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  const [treasure] = named(game, 'Treasure');
  ok(game, 0, {
    type: 'activate',
    permanent: falcon.id,
    ability: abilityAt(game, falcon, 'Sacrifice'),
    targets: [treasure.id],
  });
  settle(game);
  assert.deepEqual([game.power(treasure), game.toughness(treasure)], [4, 4]);
  assert.equal(game.kws(treasure).has('flying') && game.isCreature(treasure), true);
});

test('No Witnesses gives a Clue to each player tied for the most creatures', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Neighborhood Guardian');
  put(game, 1, 'Neighborhood Guardian');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'No Witnesses').id });
  settle(game);
  assert.deepEqual(
    [0, 1].map(seat => named(game, 'Clue').filter((clue: any) => clue.ctrl === seat).length),
    [1, 1],
  );
  assert.equal(named(game, 'Neighborhood Guardian').length, 0);
});

test('Agency Coroner draws two when the sacrificed creature was suspected', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const coroner = put(game, 0, 'Agency Coroner');
  const plain = put(game, 0, 'Snarling Gorehound');
  const guilty = put(game, 0, 'Snarling Gorehound');
  suspectIt(game, guilty);
  const sizes = [plain, guilty].map(victim => {
    const before = game.players[0].hand.length;
    ok(game, 0, { type: 'activate', permanent: coroner.id, ability: 0 });
    if (game.pending) {
      ok(game, 0, { type: 'choose', ids: [victim.id] });
    }
    settle(game);
    return game.players[0].hand.length - before;
  });
  assert.deepEqual(sizes, [1, 2]);
});

test('Glint Weaver puts all three counters on its one target', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  const rookie = put(game, 0, 'Loxodon Eavesdropper');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Glint Weaver').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  rejected(
    game,
    0,
    { type: 'choose_targets', targets: [rookie.id, rookie.id, null], divide: [2, 1, 0] },
    'illegal_target',
  );
  ok(game, 0, { type: 'choose_targets', targets: [rookie.id, null, null] });
  settle(game);
  assert.equal(rookie.counters['+1/+1'], 3);
  assert.equal(game.players[0].life, 20 + 6);
});

test('Glint Weaver divides its counters as it targets, and a target that leaves keeps its share', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  const [first, second] = [put(game, 0, 'Loxodon Eavesdropper'), put(game, 0, 'Loxodon Eavesdropper')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Glint Weaver').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id, null], divide: [1, 2, 0] });
  game.leave(second, 'exile');
  settle(game);
  assert.equal(first.counters['+1/+1'], 1, 'the share of the creature that left is not handed on');
  assert.equal(game.players[0].life, 20 + 4);
});

test('Torch the Witness investigates only for excess damage', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 8);
  const walls = [put(game, 1, 'Sanctuary Wall'), put(game, 1, 'Sanctuary Wall')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Torch the Witness').id, x: 2, targets: [walls[0].id] });
  settle(game);
  assert.equal(named(game, 'Clue').length, 0, 'four damage to a 0/4 is exactly lethal');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Torch the Witness').id, x: 3, targets: [walls[1].id] });
  settle(game);
  assert.equal(named(game, 'Clue').length, 1);
});

test('Fugitive Codebreaker costs less to turn up for each instant and sorcery in the graveyard', () => {
  const game = newGame('Mountain');
  const rogue = cloak(game, 0, hand(game, 0, 'Fugitive Codebreaker'))!;
  bury(game, 0, 'Galvanize', 2);
  bury(game, 0, 'No Witnesses');
  const texts = game.abilities(rogue).map((action: any) => action.text.split(': ')[1]);
  assert.deepEqual(texts, ['{2}{R}', '{1}{R}'], 'its disguise cost less three, and its mana cost for being cloaked');
});

test('Goblin Maskmaker makes face-down spells cheaper for the turn it attacked', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const card = hand(game, 0, 'Fugitive Codebreaker');
  rejected(game, 0, { type: 'cast', card: card.id, face: FACE_DOWN }, 'insufficient_mana');
  game.bump(0, 'faceDownLess');
  ok(game, 0, { type: 'cast', card: card.id, face: FACE_DOWN });
  settle(game);
  assert.equal(game.players[0].stats.faceDownEntered, 1, 'which Tunnel Tipster counts');
});

test('Sample Collector chooses its target only once evidence was collected', () => {
  const game = newGame('Forest');
  const collector = put(game, 0, 'Sample Collector', { sick: false });
  bury(game, 0, 'Agency Coroner');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [collector.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to collect evidence');
  assert.equal(game.stack.length, 0);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending, 'the next decision');
  if (game.pending.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  until(game, x => x.pending?.kind === 'targets', 'the reflexive ability to ask for its target');
  ok(game, 0, { type: 'choose_targets', targets: [collector.id] });
  until(game, () => collector.counters['+1/+1'] === 1, 'the counter');
  assert.equal(game.players[0].exile.length, 1);
});

test('Expose the Culprit turns a creature up, and hides creatures with disguise again', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const hidden = cloak(game, 0, hand(game, 0, 'Dog Walker'))!;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Expose the Culprit').id, mode: 0, targets: [hidden.id] });
  settle(game);
  assert.equal(named(game, 'Dog').length, 2, 'turning it up triggered it');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Expose the Culprit').id, mode: 1 });
  until(game, x => x.pending?.kind === 'choose', 'the choice of creatures');
  ok(game, 0, { type: 'choose', ids: [hidden.id] });
  settle(game);
  assert.equal(named(game, 'Dog Walker').length, 0);
  assert.equal(named(game, FACE_DOWN).length, 1);
});

test('Hedge Whisperer animates a land until it untaps, and tapping it again does not bring the effect back', () => {
  const game = newGame('Forest');
  const whisperer = put(game, 0, 'Hedge Whisperer');
  const forests = lands(game, 0, 'Forest', 5);
  bury(game, 0, 'Absolving Lammasu');
  ok(game, 0, {
    type: 'activate',
    permanent: whisperer.id,
    ability: abilityAt(game, whisperer, 'Collect evidence'),
    targets: [forests[4].id],
  });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  settle(game);
  const land = forests[4];
  assert.equal(game.isCreature(land), true);
  assert.equal(game.hasType(land, 'land'), true);
  assert.deepEqual([game.power(land), game.toughness(land)], [5, 5]);
  assert.deepEqual(game.colorsOf(land), ['G']);
  assert.equal(game.kws(land).has('haste'), true);
  assert.equal(game.subtypes(land).includes('Boar'), true);
  whisperer.perma = [{ p: 0, t: 0, kws: [], blank: true }];
  assert.equal(game.isCreature(land), true, 'the effect outlasts the abilities of the creature that made it');
  game.untap(whisperer);
  assert.equal(game.isCreature(land), false);
  game.tap(whisperer);
  assert.equal(game.isCreature(land), false);
});

test('Lazav becomes a copy of a creature card it exiled when a Clue is sacrificed, until end of turn', () => {
  const game = newGame('Island');
  const lazav = put(game, 0, 'Lazav, Wearer of Faces');
  lands(game, 0, 'Island', 2);
  bury(game, 1, 'Absolving Lammasu');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [lazav.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
  ok(game, 0, { type: 'choose_targets', targets: [game.players[1].graveyard[0].id] });
  until(game, x => x.step === 'main2', 'the second main phase');
  const [clueToken] = named(game, 'Clue');
  ok(game, 0, { type: 'activate', permanent: clueToken.id, ability: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the offer to become a copy');
  ok(game, 0, { type: 'choose', ids: [game.players[1].exile[0].id] });
  settle(game);
  assert.equal(game.defOf(lazav).name, 'Absolving Lammasu');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.defOf(lazav).name, 'Lazav, Wearer of Faces');
});

test('Leyline of the Guildpact makes your permanents all colours and your lands every basic land type', () => {
  const game = newGame('Forest');
  put(game, 0, 'Leyline of the Guildpact');
  const walker = put(game, 0, 'Dog Walker');
  const [forest] = lands(game, 0, 'Forest', 5);
  assert.equal(game.colorsOf(walker).length, 5);
  assert.deepEqual(game.colorsOf(forest), []);
  assert.equal(game.subtypes(forest).includes('Island'), true);
  assert.equal(game.subtypes(put(game, 1, 'Forest')).includes('Island'), false, "an opponent's land is unchanged");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Absolving Lammasu').id });
});

test('Niv-Mizzet, Guildpact counts each different pair of exactly two colours once', () => {
  const game = newGame('Island');
  const niv = put(game, 0, 'Niv-Mizzet, Guildpact');
  for (const name of ['Etrata, Deadly Fugitive', 'Faerie Snoop', 'Dog Walker']) {
    put(game, 0, name);
  }
  const handBefore = game.players[0].hand.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [niv.id] });
  until(game, x => x.pending?.kind === 'targets', 'the combat damage trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1', 'P0'] });
  settle(game);
  assert.equal(game.players[1].life, 20 - 6 - 2);
  assert.equal(game.players[0].hand.length, handBefore + 2);
  assert.equal(game.players[0].life, 22);
});

test('Cryptex taps for mana as it collects evidence, and is sacrificed only with five unlock counters', () => {
  const game = newGame('Island');
  const cryptex = put(game, 0, 'Cryptex');
  bury(game, 0, 'Absolving Lammasu');
  const sacrifice = abilityAt(game, cryptex, 'Surveil');
  rejected(game, 0, { type: 'activate', permanent: cryptex.id, ability: sacrifice });
  ok(game, 0, { type: 'activate', permanent: cryptex.id, ability: abilityAt(game, cryptex, 'Collect evidence') });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  assert.equal(game.stack.length, 0);
  assert.equal(game.players[0].pool.length, 1);
  assert.equal(cryptex.counters.unlock, 1);
  cryptex.counters.unlock = 5;
  ok(game, 0, { type: 'activate', permanent: cryptex.id, ability: sacrifice });
});

test('Melek grows with instants and sorceries, and only the first of them each turn costs {3} less', () => {
  const game = newGame('Island');
  const melek = put(game, 0, 'Melek, Reforged Researcher');
  bury(game, 0, 'Deduce', 2);
  assert.deepEqual([game.power(melek), game.toughness(melek)], [4, 4]);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deduce').id });
  settle(game);
  assert.equal(game.power(melek), 6);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Deduce').id }, 'insufficient_mana');
});

test('Magnetic Snuffler returns an Equipment card attached to itself', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  bury(game, 0, 'Wrench');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Magnetic Snuffler').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: [game.players[0].graveyard[0].id] });
  settle(game);
  const [snuffler] = named(game, 'Magnetic Snuffler');
  assert.equal(named(game, 'Wrench')[0].attached, snuffler.id);
});

test('Branch of Vitu-Ghazi adds two mana of one colour that lasts through the turn when it is turned up', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Branch of Vitu-Ghazi').id, face: FACE_DOWN });
  settle(game);
  const [branch] = named(game, FACE_DOWN);
  ok(game, 0, { type: 'activate', permanent: branch.id, ability: abilityAt(game, branch, 'face up') });
  until(game, x => x.pending?.kind === 'choose', 'the choice of colour');
  ok(game, 0, { type: 'choose', ids: ['R'] });
  settle(game);
  assert.equal(game.hasType(branch, 'land'), true);
  assert.deepEqual(game.players[0].pool, [
    ['R', 'keep'],
    ['R', 'keep'],
  ]);
});

// ------------------------------------------------------------------ cards retried once the engine could say more

const sacrificeClue = (game: any, playerIndex: number) => {
  const clue = put(game, playerIndex, 'Clue', { token: true });
  lands(game, playerIndex, 'Island', 2);
  ok(game, playerIndex, { type: 'activate', permanent: clue.id, ability: 0 });
  return clue;
};

test('Persuasive Interrogators poisons an opponent when its controller sacrifices a Clue, and Curious Cadaver returns', () => {
  const game = newGame('Island');
  put(game, 0, 'Persuasive Interrogators');
  bury(game, 0, 'Curious Cadaver');
  sacrificeClue(game, 0);
  until(game, x => x.pending?.kind === 'targets', 'the poison trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].poison, 2);
  assert.equal(inZone(game, 0, 'hand', 'Curious Cadaver'), true);
  game.sacrifice(put(game, 1, 'Clue', { token: true }));
  settle(game);
  assert.equal(game.players[1].poison, 2, "an opponent's Clue does not count");
});

test('Vengeful Tracker hits an opponent who sacrifices an artifact, and Furtive Courier and the Satchel notice it', () => {
  const game = newGame('Island');
  put(game, 0, 'Vengeful Tracker');
  const courier = put(game, 1, 'Furtive Courier');
  const satchel = put(game, 1, "Detective's Satchel");
  assert.equal(game.kws(courier).has("can't be blocked"), false);
  const thopter = game.defOf(satchel).activated.findIndex((each: any) => each.text.includes('Thopter'));
  assert.match(game.defOf(satchel).activated[thopter].only(game, satchel, 1), /not sacrificed/);
  game.sacrifice(put(game, 1, 'Clue', { token: true }));
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.kws(courier).has("can't be blocked"), true);
  assert.equal(game.defOf(satchel).activated[thopter].only(game, satchel, 1), null);
  sacrificeClue(game, 0);
  settle(game);
  assert.equal(game.players[0].life, 20, "its controller's own sacrifice does not count");
});

test('Burden of Proof grows a Detective you control and shrinks anything else, which then cannot block Detectives', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const detective = put(game, 0, 'Marketwatch Phantom');
  const other = put(game, 1, 'Kraul Whipcracker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burden of Proof').id, targets: [detective.id] });
  settle(game);
  assert.deepEqual([game.power(detective), game.toughness(detective)], [4, 4]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Burden of Proof').id, targets: [other.id] });
  settle(game);
  assert.deepEqual([game.power(other), game.toughness(other)], [1, 1]);
  assert.match(game.blockProblem(other, detective), /can't block Detectives/);
  assert.equal(game.blockProblem(other, put(game, 0, 'Neighborhood Guardian')), null);
});

test("Case of the Gorgon's Kiss targets only a damaged creature and is solved by three creature cards in graveyards", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const hurt = put(game, 1, 'Kraul Whipcracker');
  const fresh = put(game, 1, 'Neighborhood Guardian');
  game.turnLog.damage.push({ src: 'x', ctrl: 0, colors: [], n: 1, combat: false, perm: hurt.id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Case of the Gorgon's Kiss").id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [hurt.id]);
  ok(game, 0, { type: 'choose_targets', targets: [hurt.id] });
  settle(game);
  assert.equal(onBf(game, hurt), false);
  assert.equal(onBf(game, fresh), true);
  const [kiss] = named(game, "Case of the Gorgon's Kiss");
  for (const name of ['Dog Walker', 'Faerie Snoop']) {
    game.destroy(put(game, 1, name));
  }
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length, 'the end step');
  assert.equal(game.isCreature(kiss), true, 'three creature cards went to graveyards this turn');
  assert.deepEqual([game.power(kiss), game.toughness(kiss)], [4, 4]);
  assert.equal(game.kws(kiss).has('deathtouch'), true);
});

test('Case of the Gateway Express has each creature you control deal 1 damage, and counts three attackers', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const creatures = ['Marketwatch Phantom', 'Neighborhood Guardian'].map(name => put(game, 0, name));
  const target = put(game, 1, 'Absolving Lammasu');
  put(game, 1, 'Kraul Whipcracker', { kws: ['protection from white'] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Case of the Gateway Express').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [target.id], 'protection from white');
  ok(game, 0, { type: 'choose_targets', targets: [target.id] });
  settle(game);
  assert.equal(target.damage, 2);
  const sources = game.turnLog.damage
    .filter((record: any) => record.perm === target.id)
    .map((record: any) => record.src);
  assert.deepEqual(sources.sort(), creatures.map(creature => creature.id).sort(), 'each creature is a source');
});

test('Macabre Reconstruction costs {2} less after a creature card reached your graveyard and returns two different cards', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  bury(game, 0, 'Dog Walker', 2);
  game.putIntoGraveyard(0);
  game.turnLog.graveyard.length = 0;
  const [first, second] = game.players[0].graveyard;
  const spell = hand(game, 0, 'Macabre Reconstruction');
  rejected(game, 0, { type: 'cast', card: spell.id, targets: [first.id, second.id] }, 'insufficient_mana');
  game.destroy(put(game, 0, 'Faerie Snoop'));
  rejected(game, 0, { type: 'cast', card: spell.id, targets: [first.id, first.id] });
  ok(game, 0, { type: 'cast', card: spell.id, targets: [first.id, second.id] });
  settle(game);
  assert.equal(game.players[0].hand.filter((card: any) => card.name === 'Dog Walker').length, 2);
});

test('Demand Answers is paid by sacrificing an artifact or by discarding a card', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const clue = put(game, 0, 'Clue', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Demand Answers').id });
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  assert.equal(onBf(game, clue), false);
  assert.equal(game.players[0].stats['sacrificed:artifact'], 1);
  settle(game);
  const kept = hand(game, 0, 'Dog Walker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Demand Answers').id });
  until(game, x => x.pending?.kind === 'choose', 'the discard');
  ok(game, 0, { type: 'choose', ids: [kept.id] });
  assert.equal(inZone(game, 0, 'graveyard', 'Dog Walker'), true);
});

test('Rot Farm Mortipede notices only creature cards leaving your graveyard, and Jaded Analyst loses defender', () => {
  const game = newGame('Swamp');
  const mortipede = put(game, 0, 'Rot Farm Mortipede');
  bury(game, 0, 'Deduce');
  bury(game, 0, 'Dog Walker');
  game.putIntoGraveyard(0);
  const [sorcery, creature] = game.players[0].graveyard;
  game.move(sorcery, 'exile');
  step(game);
  settle(game);
  assert.equal(game.power(mortipede), 3);
  game.move(creature, 'exile');
  step(game);
  settle(game);
  assert.equal(game.power(mortipede), 4);
  assert.equal(game.kws(mortipede).has('menace'), true);
  const analyst = put(game, 0, 'Jaded Analyst');
  game.draw(0, 1);
  settle(game);
  assert.equal(game.kws(analyst).has('defender'), true);
  game.draw(0, 1);
  settle(game);
  assert.equal(game.kws(analyst).has('defender'), false);
  assert.equal(game.kws(analyst).has('vigilance'), true);
});

test('Coerced to Kill takes the creature for whoever controls the Aura and makes it a 1/1 Assassin with deathtouch', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  lands(game, 0, 'Swamp', 1);
  const lammasu = put(game, 1, 'Absolving Lammasu');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Coerced to Kill').id, targets: [lammasu.id] });
  settle(game);
  assert.equal(lammasu.ctrl, 0);
  assert.deepEqual([game.power(lammasu), game.toughness(lammasu)], [1, 1]);
  assert.equal(game.hasType(lammasu, 'Assassin'), true);
  assert.equal(game.kws(lammasu).has('deathtouch'), true);
});

test('Case File Auditor lets you spend mana as any colour on Case spells only', () => {
  const game = newGame('Plains');
  put(game, 0, 'Case File Auditor');
  lands(game, 0, 'Plains', 3);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Deduce').id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Case of the Ransacked Lab').id });
});

test('Alquist Proft draws X cards and gains X life for a sacrificed Clue', () => {
  const game = newGame('Island');
  const proft = put(game, 0, 'Alquist Proft, Master Sleuth');
  put(game, 0, 'Clue', { token: true });
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Island', 4);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: proft.id, ability: abilityAt(game, proft, 'Sacrifice a Clue'), x: 2 });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.equal(game.players[0].life, 22);
});

test('Tenth District Hero becomes a 4/4 Detective, then Mileva, whose other creatures are indestructible', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const hero = put(game, 0, 'Tenth District Hero');
  const friend = put(game, 0, 'Kraul Whipcracker');
  bury(game, 0, 'Absolving Lammasu', 2);
  const mileva = abilityAt(game, hero, 'Collect evidence 4');
  ok(game, 0, { type: 'activate', permanent: hero.id, ability: mileva });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  settle(game);
  assert.equal(game.nameOf(hero), 'Tenth District Hero', 'it was not a Detective yet');
  bury(game, 0, 'Absolving Lammasu', 2);
  ok(game, 0, { type: 'activate', permanent: hero.id, ability: abilityAt(game, hero, 'Collect evidence 2') });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  settle(game);
  assert.deepEqual([game.power(hero), game.toughness(hero)], [4, 4]);
  assert.equal(game.hasType(hero, 'Detective'), true);
  assert.equal(game.kws(hero).has('vigilance'), true);
  assert.equal(game.kws(friend).has('indestructible'), false);
  game.players[0].graveyard.length = 0;
  bury(game, 0, 'Absolving Lammasu');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'activate', permanent: hero.id, ability: mileva });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.players[0].graveyard[0].id] });
  }
  settle(game);
  assert.equal(game.nameOf(hero), 'Mileva, the Stalwart');
  assert.equal(game.isLegendary(hero), true);
  assert.deepEqual([game.power(hero), game.toughness(hero)], [5, 5]);
  assert.equal(game.kws(friend).has('indestructible'), true);
  assert.equal(game.kws(hero).has('indestructible'), false);
});

test('Lost in the Maze taps X targets and stuns only the ones you do not control; your tapped creatures have hexproof', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const mine = put(game, 0, 'Kraul Whipcracker');
  const theirs = put(game, 1, 'Neighborhood Guardian');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lost in the Maze').id, x: 2 });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  assert.equal(game.pending.data.modes[0].targets.length, 2);
  rejected(game, 0, { type: 'choose_targets', targets: [mine.id, mine.id] });
  ok(game, 0, { type: 'choose_targets', targets: [mine.id, theirs.id] });
  settle(game);
  assert.equal(mine.tapped && theirs.tapped, true);
  assert.equal(theirs.counters.stun, 1);
  assert.equal(mine.counters.stun ?? 0, 0);
  assert.equal(game.kws(mine).has('hexproof'), true);
  assert.equal(game.kws(theirs).has('hexproof'), false);
});

test('The Pride of Hull Clade costs less by total toughness, and its ability draws cards equal to toughness', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  for (let i = 0; i < 3; i += 1) {
    put(game, 0, 'Sanctuary Wall');
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Pride of Hull Clade').id });
  settle(game);
  const [pride] = named(game, 'The Pride of Hull Clade');
  pride.sick = false;
  lands(game, 0, 'Island', 4);
  ok(game, 0, {
    type: 'activate',
    permanent: pride.id,
    ability: abilityAt(game, pride, 'Until end of turn'),
    targets: [pride.id],
  });
  settle(game);
  const before = game.players[0].hand.length;
  combat(game, [pride]);
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].hand.length, before + 15);
  game.gainControl(pride, 1);
  game.emit('combatDamage', { perm: pride, player: 0, n: 1 }, pride);
  assert.equal(game.trigQ.at(-1).ctrl, 1, "the ability is the creature's own, so whoever controls it draws");
});

test('Buried in the Garden adds a mana of any colour whenever the enchanted land is tapped for mana', () => {
  const game = newGame('Forest');
  const [forest] = lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Plains', 1);
  const thief = put(game, 1, 'Kraul Whipcracker');
  hand(game, 0, 'Buried in the Garden');
  ok(game, 0, { type: 'cast', card: game.players[0].hand.at(-1).id, targets: [forest.id] });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: [thief.id] });
  settle(game);
  assert.equal(onBf(game, thief), false);
  game.players[0].pool.length = 0;
  forest.tapped = false;
  game.manaMade(0, forest, [['G']]);
  assert.deepEqual(game.players[0].pool, [['W', 'U', 'B', 'R', 'G']]);
});

test('Treacherous Greed needs a creature that dealt damage this turn to sacrifice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 2);
  const creature = put(game, 0, 'Kraul Whipcracker');
  const spell = hand(game, 0, 'Treacherous Greed');
  rejected(game, 0, { type: 'cast', card: spell.id });
  game.turnLog.damage.push({ src: creature.id, ctrl: 0, colors: [], n: 1, combat: false, player: 1 });
  ok(game, 0, { type: 'cast', card: spell.id });
  settle(game);
  assert.equal(onBf(game, creature), false);
  assert.equal(game.players[1].life, 17);
});

test('Insidious Roots lets creature tokens tap for any colour', () => {
  const game = newGame('Forest');
  put(game, 0, 'Insidious Roots');
  for (let i = 0; i < 2; i += 1) {
    put(game, 0, 'Kraul Whipcracker', { token: true });
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deduce').id });
});

test('Slime Against Humanity counts Oozes and Slimes you own in exile and your graveyard, but not face-down cards', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  bury(game, 0, 'Slime Against Humanity');
  bury(game, 0, 'Dog Walker');
  const hidden = makeCard(game, 0, 'Slime Against Humanity');
  game.players[0].hand.push(hidden);
  game.exileFaceDown([hidden], [0]);
  game.players[0].exile.push(makeCard(game, 0, 'Slime Against Humanity'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slime Against Humanity').id });
  settle(game);
  const [ooze] = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(ooze.counters['+1/+1'], 4);
  assert.equal(game.kws(ooze).has('trample'), true);
});

test('Illicit Masquerade exiles an impostor that dies and returns another creature card', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const impostor = put(game, 0, 'Kraul Whipcracker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Illicit Masquerade').id });
  settle(game);
  assert.equal(impostor.counters.impostor, 1);
  bury(game, 0, 'Dog Walker');
  const [walker] = game.players[0].graveyard;
  game.destroy(impostor);
  until(game, x => x.pending?.kind === 'targets', 'the dies trigger');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [walker.id], 'the dying card is not offered');
  ok(game, 0, { type: 'choose_targets', targets: [walker.id] });
  settle(game);
  assert.equal(inZone(game, 0, 'exile', 'Kraul Whipcracker'), true);
  assert.equal(named(game, 'Dog Walker').length, 1);
});

test('Connecting the Dots exiles face down cards nobody sees and puts them into hand for its cost', () => {
  const game = newGame('Mountain');
  const dots = put(game, 0, 'Connecting the Dots');
  const attacker = put(game, 0, 'Kraul Whipcracker');
  const [top] = game.players[0].library;
  combat(game, [attacker]);
  settle(game);
  assert.equal(game.players[0].exile.includes(top), true);
  assert.equal(game.hidden.get(top).length, 0);
  assert.equal(JSON.stringify(game.view(0).players[0].exile).includes(top.id), false);
  lands(game, 0, 'Mountain', 2);
  hand(game, 0, 'Deduce');
  ok(game, 0, { type: 'activate', permanent: dots.id, ability: abilityAt(game, dots, 'Discard your hand') });
  settle(game);
  assert.deepEqual([...game.players[0].hand], [top]);
});

test('Judith gives an instant deathtouch and lifelink, or makes an Imp that hurts the opponent when it dies', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Judith, Carnage Connoisseur');
  lands(game, 0, 'Mountain', 5);
  const target = put(game, 1, 'Sanctuary Wall');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Suspicious Detonation').id, targets: [target.id] });
  until(game, x => x.pending?.kind === 'targets', 'the cast trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  settle(game);
  assert.equal(game.players[0].life, 24);
  assert.equal(onBf(game, target), false);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deduce').id });
  until(game, x => x.pending?.kind === 'targets', 'the cast trigger');
  ok(game, 0, { type: 'choose_targets', mode: 1, targets: [] });
  settle(game);
  const [imp] = named(game, 'Imp');
  game.destroy(imp);
  settle(game);
  assert.equal(game.players[1].life, 18);
});

test('Coveted Falcon gives away any number of permanents and draws for each, and takes back what you own', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const gifts = [put(game, 0, 'Kraul Whipcracker'), put(game, 0, 'Dog Walker')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Coveted Falcon').id, face: FACE_DOWN });
  settle(game);
  const [falcon] = named(game, FACE_DOWN);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: falcon.id, ability: abilityAt(game, falcon, 'face up') });
  until(game, x => x.pending?.kind === 'targets', 'the turned face up trigger');
  // A slot for the opponent and for each of the eight permanents its controller could give away.
  assert.equal(game.pending.data.modes[0].targets.length, 9);
  rejected(game, 0, { type: 'choose_targets', targets: gifts.map(gift => gift.id) });
  ok(game, 0, { type: 'choose_targets', targets: [gifts[0].id, 'P1', gifts[1].id] });
  settle(game);
  assert.equal(
    gifts.every(gift => gift.ctrl === 1),
    true,
  );
  assert.equal(game.players[0].hand.length, before + 2);
  falcon.sick = false;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [falcon.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
  ok(game, 0, { type: 'choose_targets', targets: [gifts[0].id] });
  settle(game);
  assert.equal(gifts[0].ctrl, 0);
});

test('Lumbering Laundry shows its controller face-down creatures until end of turn', () => {
  const game = newGame('Plains');
  const laundry = put(game, 0, 'Lumbering Laundry');
  lands(game, 0, 'Plains', 2);
  const hidden = cloak(game, 1, hand(game, 1, 'Dog Walker'))!;
  const seen = () => game.view(0).battlefield.find((permanent: any) => permanent.id === hidden.id).faceDownCard;
  assert.equal(seen(), undefined);
  ok(game, 0, { type: 'activate', permanent: laundry.id, ability: abilityAt(game, laundry, 'look at') });
  settle(game);
  assert.ok(seen());
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(seen(), undefined);
});

test('Officious Interrogation costs {W}{U} more for each target beyond the first and counts their creatures', () => {
  const game = newGame('Plains', 'Forest');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Island', 1);
  put(game, 0, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  const spell = hand(game, 0, 'Officious Interrogation');
  rejected(game, 0, { type: 'cast', card: spell.id, targets: ['P0', 'P1'] }, 'insufficient_mana');
  lands(game, 0, 'Island', 1);
  ok(game, 0, { type: 'cast', card: spell.id, targets: ['P0', 'P1'] });
  settle(game);
  assert.equal(named(game, 'Clue').length, 3);
});

test("Kylox's Voltstrider casts an instant or sorcery exiled with it, then puts it on the bottom", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const strider = put(game, 0, "Kylox's Voltstrider");
  const strike = makeCard(game, 0, 'Lightning Strike');
  game.players[0].graveyard.push(strike);
  bury(game, 0, 'Bear Cub', 3);
  ok(game, 0, { type: 'activate', permanent: strider.id, ability: abilityAt(game, strider, 'Collect evidence') });
  until(game, x => x.pending?.kind === 'choose', 'the evidence to collect');
  ok(game, 0, { type: 'choose', ids: game.players[0].graveyard.map((card: any) => card.id) });
  settle(game);
  assert.equal(game.isCreature(strider), true);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [strider.id] });
  until(game, x => x.pending?.kind === 'choose', 'the card to cast');
  ok(game, 0, { type: 'choose', ids: [strike.id] });
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].library.at(-1), strike);
});

test('Doppelgang makes X copies of each of its X targets', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  lands(game, 0, 'Island', 4);
  const lions = put(game, 0, 'Savannah Lions');
  const bear = put(game, 1, 'Bear Cub');
  const spell = hand(game, 0, 'Doppelgang');
  rejected(game, 0, { type: 'cast', card: spell.id, x: 2, targets: [lions.id, lions.id] });
  ok(game, 0, { type: 'cast', card: spell.id, x: 2, targets: [lions.id, bear.id] });
  resolveAll(game);
  const copies = game.battlefield.filter((permanent: any) => permanent.token && permanent.ctrl === 0);
  assert.deepEqual(copies.map((permanent: any) => permanent.card.name).sort(), [
    'Bear Cub',
    'Bear Cub',
    'Savannah Lions',
    'Savannah Lions',
  ]);
});

test('Doppelgang makes all its copies in one token event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  lands(game, 0, 'Island', 4);
  const lions = put(game, 0, 'Savannah Lions');
  const bear = put(game, 1, 'Bear Cub');
  const before = game.players[0].stats.tokenEvents ?? 0;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Doppelgang').id, x: 2, targets: [lions.id, bear.id] });
  resolveAll(game);
  assert.equal((game.players[0].stats.tokenEvents ?? 0) - before, 1);
});

test('Case of the Pilfered Proof counters entering Detectives, is solved by three, and then adds a Clue to token events', () => {
  const game = newGame('Plains', 'Plains');
  const proof = put(game, 0, 'Case of the Pilfered Proof');
  const lions = put(game, 0, 'Savannah Lions');
  const first = game.enter(game.newCard('Seasoned Consultant', 0), 0);
  settle(game);
  assert.equal(first.counters['+1/+1'], 1, 'a Detective gets a counter');
  assert.equal(lions.counters['+1/+1'] ?? 0, 0);
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Clue').length, 0, 'unsolved, it adds nothing');
  put(game, 0, 'Seasoned Consultant');
  put(game, 0, 'Seasoned Consultant');
  until(game, x => x.turn === 2, 'the second turn');
  assert.equal(proof.face, CARDS['Case of the Pilfered Proof'].solved);
  game.createTokens(0, [{ name: 'Treasure', n: 2 }]);
  assert.equal(named(game, 'Clue').length, 1);
});

test('Hustle makes the opponent’s creature block this turn if able', () => {
  const game = newGame('Mountain', 'Forest');
  lands(game, 0, 'Mountain', 1);
  const attacker = put(game, 0, 'Savannah Lions');
  const blocker = put(game, 1, 'Savannah Lions');
  const hustle = hand(game, 0, 'Hustle // Bustle');
  until(game, x => x.step === 'main1' && x.prio === 0, 'the main phase');
  ok(game, 0, { type: 'cast', card: hustle.id, face: 'Hustle', targets: [blocker.id] });
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [attacker.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [] }, 'illegal_block');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: blocker.id, attacker: attacker.id }] });
});

test("Aurelia's Vindicator: X is paid once to turn it face up, and that many targets are exiled until it leaves", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const card = hand(game, 0, "Aurelia's Vindicator");
  ok(game, 0, { type: 'cast', card: card.id, face: FACE_DOWN });
  settle(game);
  const [vindicator] = named(game, FACE_DOWN);
  for (const permanent of game.battlefield) {
    permanent.tapped = false;
  }
  lands(game, 0, 'Plains', 3);
  const foe = put(game, 1, 'Savannah Lions');
  bury(game, 1, 'Savannah Lions');
  // {X}{3}{W} with X = 2 is six mana: all six Plains, and no second payment for X.
  ok(game, 0, { type: 'activate', permanent: vindicator.id, ability: abilityAt(game, vindicator, 'face up'), x: 2 });
  assert.equal(game.pending?.kind, 'targets', 'the turned-face-up trigger asks for its targets at once');
  const slots = game.pending.data.modes[0].targets;
  assert.equal(slots.length, 2, 'up to X targets');
  const grave = game.players[1].graveyard[0];
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [foe.id, grave.id] });
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  game.sacrifice(game.perm(vindicator.id));
  settle(game);
  assert.equal(game.players[1].hand.filter((other: any) => other.name === 'Savannah Lions').length, 2);
});

test('Tin Street Gossip: its {R}{G} pays only for face-down spells and turning creatures face up', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Tin Street Gossip');
  put(game, 0, 'Mountain');
  const lions = hand(game, 0, 'Savannah Lions');
  rejected(game, 0, { type: 'cast', card: lions.id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Aurelia's Vindicator").id, face: FACE_DOWN });
});

test('Assemble the Players: once each turn a small creature, or a disguise card face down, from the top of the library', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  put(game, 0, 'Assemble the Players');
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, "Aurelia's Vindicator"));
  const listed = () => game.legal(0).cast.filter((entry: any) => entry.card === library[0].id);
  assert.deepEqual(
    listed().map((entry: any) => entry.face),
    [FACE_DOWN],
    'a 4/2 cannot be cast from there, but a face-down 2/2 can',
  );
  ok(game, 0, { type: 'cast', card: library[0].id, face: FACE_DOWN });
  settle(game);
  library.unshift(makeCard(game, 0, 'Savannah Lions'));
  assert.deepEqual(listed(), [], 'once each turn');
});

test('Outrageous Robbery: a disguise card exiled face down may be cast face down from exile', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  game.players[1].library.unshift(makeCard(game, 1, "Aurelia's Vindicator"));
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Outrageous Robbery').id, targets: ['P1'], x: 1 });
  settle(game);
  const [exiled] = game.players[1].exile;
  assert.equal(exiled.name, "Aurelia's Vindicator");
  const options = game.legal(0).cast.filter((entry: any) => entry.card === exiled.id);
  assert.ok(options.some((entry: any) => entry.face === FACE_DOWN && entry.from === 'exile'));
  ok(game, 0, { type: 'cast', card: exiled.id, face: FACE_DOWN });
  settle(game);
  assert.equal(named(game, FACE_DOWN).length, 1);
});

test('Delney stops power 3 blockers from blocking your small creatures and makes their triggers happen twice', () => {
  const game = newGame('Plains');
  put(game, 0, 'Delney, Streetwise Lookout');
  const small = put(game, 0, 'Bear Cub');
  const big = put(game, 1, 'Bear Cub');
  big.counters['+1/+1'] = 1;
  assert.ok(game.blockProblem(big, small), 'a power 3 creature cannot block it');
  assert.ok(!game.blockProblem(put(game, 1, 'Bear Cub'), small));
  const diver = put(game, 0, 'Merfolk Cave-Diver');
  game.queue.push(() => game.explore(small));
  game.advance();
  settle(game);
  assert.equal(game.power(diver), 2 + 2, 'the Cave-Diver trigger happened twice');
});

test('Essence of Antiquity untaps its creatures as an untap, so one that cannot become untapped stays tapped', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const essence = cloak(game, 0, hand(game, 0, 'Essence of Antiquity'))!;
  const free = put(game, 0, 'Neighborhood Guardian', { tapped: true });
  const stuck = put(game, 0, 'Neighborhood Guardian', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'activate', permanent: essence.id, ability: abilityAt(game, essence, 'face up') });
  settle(game);
  assert.equal(free.tapped, false);
  assert.equal(stuck.tapped, true);
  assert.equal(game.kws(stuck).has('hexproof'), true);
});

test('Griffnaut Tracker takes two different cards from a single graveyard', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  bury(game, 0, 'No Witnesses', 2);
  bury(game, 1, 'No Witnesses');
  const [mine1, mine2] = game.players[0].graveyard;
  const [theirs] = game.players[1].graveyard;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Griffnaut Tracker').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  rejected(game, 0, { type: 'choose_targets', targets: [mine1.id, theirs.id] }, 'illegal_target');
  rejected(game, 0, { type: 'choose_targets', targets: [mine1.id, mine1.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [mine1.id, mine2.id] });
  settle(game);
  assert.equal(game.players[0].exile.length, 2);
  assert.equal(game.players[1].graveyard.length, 1);
});

test('No Witnesses destroys every creature at once, so a death watcher sees them all', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Vein Ripper');
  put(game, 0, 'Neighborhood Guardian');
  put(game, 1, 'Neighborhood Guardian');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'No Witnesses').id });
  settle(game);
  assert.equal(game.players[1].life, 20 - 3 * 2);
});

test('Crimestopper Sprite stuns its target when evidence was collected, even once the Sprite has left', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  bury(game, 0, 'Absolving Lammasu', 2);
  const victim = put(game, 1, 'Neighborhood Guardian');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Crimestopper Sprite').id, kicked: true });
  ok(game, 0, { type: 'choose', ids: game.players[0].graveyard.map((card: any) => card.id) });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  game.leave(named(game, 'Crimestopper Sprite')[0], 'graveyard');
  settle(game);
  assert.equal(victim.tapped, true);
  assert.equal(victim.counters.stun, 1);
});

test("Curious Inquiry's creature investigates even if the Aura leaves before the trigger resolves", () => {
  const game = newGame('Island');
  const bearer = put(game, 0, 'Neighborhood Guardian');
  const aura = put(game, 0, 'Curious Inquiry', { attachTo: bearer.id });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bearer.id] });
  until(game, x => x.stack.length > 0, 'the trigger on the stack');
  game.leave(aura, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Clue').length, 1);
});

test('Dramatic Accusation taps the creature it enchanted even if it leaves before its trigger resolves', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const victim = put(game, 1, 'Neighborhood Guardian');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dramatic Accusation').id, targets: [victim.id] });
  until(game, x => x.stack.some((item: any) => item.kind !== 'spell'), 'the trigger on the stack');
  game.leave(named(game, 'Dramatic Accusation')[0], 'graveyard');
  settle(game);
  assert.equal(victim.tapped, true);
});

test('Out Cold cannot name the same creature for both of its targets', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const victim = put(game, 1, 'Bear Cub');
  const card = hand(game, 0, 'Out Cold');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [victim.id, victim.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, targets: [victim.id, null] });
  settle(game);
  assert.equal(victim.counters.stun, 1);
});

test("Intrude on the Mind's Thopter gets its counters when a replacement of its creation asks first", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const bearer = put(game, 0, 'Bear Cub');
  put(game, 0, 'Moonlit Meditation', { attachTo: bearer.id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Intrude on the Mind').id });
  until(game, x => x.pending?.player === 0, 'the piles');
  ok(game, 0, { type: 'choose', ids: game.players[0].library.slice(0, 2).map((card: any) => card.id) });
  until(game, x => x.pending?.player === 1, 'the opponent choosing a pile');
  ok(game, 1, { type: 'choose', ids: ['first'] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'no'), 'the Meditation asking');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  const thopter = game.battlefield.find((permanent: any) => game.hasType(permanent, 'Thopter'));
  assert.ok(thopter, 'the Thopter survives');
  assert.equal(thopter.counters['+1/+1'], 3);
});

test('Steamcore Scholar does not offer the card it already discarded as the second discard', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Steamcore Scholar').id });
  until(game, x => x.pending?.kind === 'choose' && /Discard a card/.test(x.pending.prompt ?? ''), 'the discard');
  const [first] = game.players[0].hand;
  ok(game, 0, { type: 'choose', ids: [first.id] });
  until(game, x => x.pending?.kind === 'choose', 'the second discard');
  assert.equal(
    game.pending.options.some((option: any) => option.id === first.id),
    false,
  );
});

test('Sudden Setback cannot target a permanent with protection from blue', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const victim = put(game, 1, 'Bear Cub');
  grant(game, victim, 'protection from blue');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Sudden Setback').id, targets: [victim.id] }, 'illegal_target');
});

test('Deadly Cover-Up destroys every creature at once', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  put(game, 0, 'Bear Cub');
  put(game, 1, 'Savannah Lions');
  const calls: number[] = [];
  const destroyAll = game.destroyAll.bind(game);
  game.destroyAll = (permanents: any[]) => {
    calls.push(permanents.length);
    destroyAll(permanents);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deadly Cover-Up').id });
  settle(game);
  assert.deepEqual(calls, [2]);
});

test('Extract a Confession and Polygraph Orb make the opponent sacrifice, which counts as a sacrifice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Extract a Confession').id });
  settle(game);
  assert.equal(game.players[1].stats.sacrificed, 1);
  const orb = put(game, 0, 'Polygraph Orb');
  bury(game, 0, 'Absolving Lammasu');
  ok(game, 0, { type: 'activate', permanent: orb.id, ability: abilityAt(game, orb, 'Collect evidence') });
  until(game, x => x.pending?.player === 0, 'the evidence');
  ok(game, 0, { type: 'choose', ids: game.players[0].graveyard.map((card: any) => card.id) });
  until(game, x => x.pending?.player === 1, 'the opponent choosing');
  ok(game, 1, { type: 'choose', ids: ['sacrifice'] });
  settle(game);
  assert.equal(game.players[1].stats.sacrificed, 2);
});

test('Caught Red-Handed cannot untap a creature that cannot become untapped', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const victim = put(game, 1, 'Bear Cub', { tapped: true });
  grant(game, victim, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Caught Red-Handed').id, targets: [victim.id] });
  settle(game);
  assert.equal(victim.ctrl, 0);
  assert.equal(victim.tapped, true);
});

test("Anzrag's Rampage returns a creature that asked a question as it entered", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  put(game, 1, 'Clue');
  const arachne = makeCard(game, 0, 'Arachne, Psionic Weaver');
  game.players[0].library.unshift(arachne);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Anzrag's Rampage").id });
  until(game, x => x.pending?.options?.some((option: any) => option.id === arachne.id), 'the creature card');
  ok(game, 0, { type: 'choose', ids: [arachne.id] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'artifact'), 'the card type');
  ok(game, 0, { type: 'choose', ids: ['artifact'] });
  settle(game);
  assert.equal(named(game, 'Arachne, Psionic Weaver').length, 1);
  until(game, x => x.step === 'cleanup' || x.turn > 1, 'the end step');
  assert.ok(inZone(game, 0, 'hand', 'Arachne, Psionic Weaver'));
});

test('Convenient Target suspects the creature it enchanted even if it leaves before its trigger resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const victim = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Convenient Target').id, targets: [victim.id] });
  until(game, x => x.stack.some((item: any) => item.kind !== 'spell'), 'the trigger on the stack');
  game.leave(named(game, 'Convenient Target')[0], 'graveyard');
  settle(game);
  assert.equal(isSuspected(victim), true);
});

test('Airtight Alibi untaps the creature it enchanted and gives it hexproof even if it leaves first', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const bearer = put(game, 0, 'Bear Cub', { tapped: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Airtight Alibi').id, targets: [bearer.id] });
  until(game, x => x.stack.some((item: any) => item.kind !== 'spell'), 'the trigger on the stack');
  game.leave(named(game, 'Airtight Alibi')[0], 'graveyard');
  settle(game);
  assert.equal(bearer.tapped, false);
  assert.equal(game.kws(bearer).has('hexproof'), true);
});

test('Expose the Culprit exiles the creatures it cloaks at the same time', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const walkers = [put(game, 0, 'Dog Walker'), put(game, 0, 'Dog Walker')];
  const calls: number[] = [];
  const leaveAll = game.leaveAll.bind(game);
  game.leaveAll = (moves: any[]) => {
    calls.push(moves.length);
    leaveAll(moves);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Expose the Culprit').id, mode: 1 });
  until(game, x => x.pending?.kind === 'choose', 'the choice of creatures');
  ok(game, 0, { type: 'choose', ids: walkers.map(walker => walker.id) });
  settle(game);
  assert.deepEqual(calls, [2]);
  assert.equal(named(game, FACE_DOWN).length, 2);
});

test('Frantic Scapegoat triggers once for creatures that enter together and passes its suspicion to one', () => {
  const game = newGame('Mountain');
  const goat = put(game, 0, 'Frantic Scapegoat');
  suspectIt(game, goat);
  game.createTokens(0, [{ name: 'Goblin 1/1 R', n: 2 }]);
  until(game, x => x.stack.length > 0, 'the trigger on the stack');
  assert.equal(game.stack.length + game.trigQ.length, 1);
  const [goblin] = named(game, 'Goblin');
  until(game, x => x.pending?.options?.some((option: any) => option.id === goblin.id), 'the choice');
  ok(game, 0, { type: 'choose', ids: [goblin.id] });
  settle(game);
  assert.equal(isSuspected(goblin), true);
  assert.equal(isSuspected(goat), false);
});

test('Harried Dronesmith gives its Thopter haste and sacrifices it when a replacement of its creation asks first', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Harried Dronesmith');
  const bearer = put(game, 0, 'Bear Cub');
  put(game, 0, 'Moonlit Meditation', { attachTo: bearer.id });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'no'), 'the Meditation asking');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  const thopter = game.battlefield.find((permanent: any) => game.hasType(permanent, 'Thopter'));
  assert.ok(thopter);
  assert.equal(game.kws(thopter).has('haste'), true);
  until(game, () => !onBf(game, thopter), 'the end step sacrifice');
  assert.equal(game.players[0].stats.sacrificed, 1, 'it was sacrificed');
});

test("Krenko, Baron of Tin Street's Goblin has haste when a replacement of its creation asks first", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Krenko, Baron of Tin Street');
  const bearer = put(game, 0, 'Bear Cub');
  put(game, 0, 'Moonlit Meditation', { attachTo: bearer.id });
  game.leave(put(game, 1, 'Clue'), 'graveyard');
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'yes'), 'the offer to pay');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'no'), 'the Meditation asking');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  const [goblin] = named(game, 'Goblin');
  assert.ok(goblin);
  assert.equal(game.kws(goblin).has('haste'), true);
});

test('Audience with Trostani counts its own Plant when a replacement of its creation asks first', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const bearer = put(game, 0, 'Bear Cub');
  put(game, 0, 'Moonlit Meditation', { attachTo: bearer.id });
  const held = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Audience with Trostani').id });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'no'), 'the Meditation asking');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  assert.equal(named(game, 'Plant').length, 1);
  assert.equal(game.players[0].hand.length, held + 1, 'it draws for the Plant');
});

test("Krenko's Buzzcrusher destroys each player's chosen land at the same time", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const mine = put(game, 0, 'Lush Portico');
  const theirs = put(game, 1, 'Lush Portico');
  const calls: number[] = [];
  const destroyAll = game.destroyAll.bind(game);
  game.destroyAll = (permanents: any[]) => {
    calls.push(permanents.length);
    destroyAll(permanents);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Krenko's Buzzcrusher").id });
  until(game, x => x.pending?.options?.some((option: any) => option.id === mine.id), 'your land');
  ok(game, 0, { type: 'choose', ids: [mine.id] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === theirs.id), 'their land');
  ok(game, 0, { type: 'choose', ids: [theirs.id] });
  settle(game);
  assert.deepEqual(calls, [2]);
  assert.equal(onBf(game, mine) || onBf(game, theirs), false);
});

test('Lamplight Phoenix does not return a card that left its graveyard and came back', () => {
  const game = newGame('Mountain');
  bury(game, 0, 'Absolving Lammasu', 2);
  const phoenix = put(game, 0, 'Lamplight Phoenix');
  game.leave(phoenix, 'graveyard');
  game.move(phoenix.card, 'hand');
  game.move(phoenix.card, 'graveyard');
  let offered = false;
  until(
    game,
    x => {
      if (x.pending?.prompt?.includes('Exile Lamplight Phoenix')) {
        offered = true;
        return true;
      }
      return !x.stack.length && !x.trigQ.length && !x.pending;
    },
    'the trigger to resolve',
  );
  assert.equal(offered, false);
  assert.ok(inZone(game, 0, 'graveyard', 'Lamplight Phoenix'));
});

test('Reckless Detective sacrifices the artifact, which counts as a sacrifice', () => {
  const game = newGame('Mountain');
  const detective = put(game, 0, 'Reckless Detective');
  put(game, 0, 'Clue');
  const held = game.players[0].hand.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [detective.id] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'sacrifice'), 'the choice');
  ok(game, 0, { type: 'choose', ids: ['sacrifice'] });
  until(game, () => game.power(detective) === 2, 'the reward');
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(game.players[0].hand.length, held + 1);
});

test('Torch the Witness does not investigate when its damage is prevented', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const victim = put(game, 1, 'Bear Cub');
  victim.counters.shield = 1;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Torch the Witness').id, x: 2, targets: [victim.id] });
  settle(game);
  assert.equal(victim.damage, 0);
  assert.equal(named(game, 'Clue').length, 0);
});

test('A Killer Among Us makes its three tokens in one event, and reveals only a type it chose', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'A Killer Among Us').id });
  settle(game);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  const tokens = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(tokens.length, 3);
  const [killer] = named(game, 'A Killer Among Us');
  const unchosen = put(game, 0, 'A Killer Among Us');
  const reveal = abilityAt(game, killer, 'Reveal');
  for (const token of tokens) {
    token.sick = false;
  }
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [tokens[0].id] });
  until(game, x => x.step === 'declareBlockers' && !x.pending && x.prio === 0, 'priority after blocks');
  rejected(game, 0, { type: 'activate', permanent: unchosen.id, ability: reveal, targets: [tokens[0].id] });
  assert.ok(onBf(game, unchosen), 'with no type chosen it cannot be sacrificed to reveal one');
  ok(game, 0, { type: 'activate', permanent: killer.id, ability: reveal, targets: [tokens[0].id] });
});

test('Sharp-Eyed Rookie still investigates when it has left before its trigger resolves', () => {
  const game = newGame('Forest');
  const rookie = put(game, 0, 'Sharp-Eyed Rookie');
  game.enter(makeCard(game, 0, 'Sanctuary Wall'), 0);
  until(game, x => x.stack.length > 0, 'the trigger to go on the stack');
  game.leave(rookie, 'exile');
  settle(game);
  assert.equal(named(game, 'Clue').length, 1);
});

test('Blood Spatter Analysis sacrifices itself at five bloodstain counters and returns a creature card', () => {
  const game = newGame('Swamp');
  const analysis = put(game, 0, 'Blood Spatter Analysis');
  analysis.counters.bloodstain = 4;
  bury(game, 0, 'Loxodon Eavesdropper');
  game.destroy(put(game, 1, 'Sanctuary Wall'));
  settle(game);
  assert.equal(onBf(game, analysis), false);
  assert.equal(game.players[0].stats.sacrificed, 1, 'it was sacrificed, not just put into the graveyard');
  assert.ok(inZone(game, 0, 'hand', 'Loxodon Eavesdropper'));
});

test("Granite Witness's untap does not untap a creature that can't become untapped", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const stuck = put(game, 1, 'Sanctuary Wall', { tapped: true, kws: ["can't become untapped"] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Granite Witness').id, face: FACE_DOWN });
  settle(game);
  const [witness] = named(game, FACE_DOWN);
  ok(game, 0, { type: 'activate', permanent: witness.id, ability: abilityAt(game, witness, 'face up') });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  ok(game, 0, { type: 'choose_targets', targets: [stuck.id] });
  until(
    game,
    x => x.pending?.kind === 'choose' && x.pending.options.some((option: any) => option.id === 'Untap'),
    'tap or untap',
  );
  ok(game, 0, { type: 'choose', ids: ['Untap'] });
  settle(game);
  assert.equal(stuck.tapped, true);
});

// How many creatures died together in each batch of creatures dying, to tell one destruction from several.
const deathBatches = (game: any) => {
  const sizes: number[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra?: any) => {
    if (on === 'creaturesDied') {
      sizes.push(event.perms.length);
    }
    return emit(on, event, extra);
  };
  return sizes;
};

test('Kylox, Visionary Inventor sacrifices the creatures it is given and exiles that much power from the top', () => {
  const game = newGame('Island');
  const kylox = put(game, 0, 'Kylox, Visionary Inventor');
  const cub = put(game, 0, 'Bear Cub');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [kylox.id] });
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 0, 'what to sacrifice');
  ok(game, 0, { type: 'choose', ids: [cub.id] });
  assert.equal(game.players[0].stats.sacrificed, 1, 'they are sacrificed, not just put into the graveyard');
  assert.equal(game.players[0].exile.length, game.power(cub));
});

test('Rakdos, Patron of Chaos: the opponent who agrees sacrifices the two permanents', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Rakdos, Patron of Chaos');
  const cubs = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 1, 'the offer to sacrifice');
  ok(game, 1, { type: 'choose', ids: ['yes'] });
  if (game.pending?.kind === 'choose') {
    ok(game, 1, { type: 'choose', ids: cubs.map(cub => cub.id) });
  }
  assert.ok(cubs.every(cub => !onBf(game, cub)));
  assert.equal(game.players[1].stats.sacrificed, 2);
});

test('Relive the Past returns a card that asks a question as it enters, as a 5/5 Elemental creature', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  lands(game, 0, 'Plains', 1);
  bury(game, 0, 'Heraldic Banner');
  const banner = game.players[0].graveyard[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Relive the Past').id, targets: [banner.id, null, null] });
  until(game, x => x.pending?.kind === 'choose', 'the color to choose');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  const [permanent] = named(game, 'Heraldic Banner');
  assert.ok(game.isCreature(permanent));
  assert.deepEqual([game.power(permanent), game.toughness(permanent)], [5, 5]);
  assert.ok(game.subtypes(permanent).includes('Elemental'));
});

test('Urgent Necropsy destroys its targets at the same time', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  lands(game, 0, 'Forest', 1);
  const hullcarver = put(game, 1, 'Hullcarver');
  const cub = put(game, 1, 'Bear Cub');
  bury(game, 0, 'Bear Cub', 3);
  const sizes = deathBatches(game);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Urgent Necropsy').id,
    targets: [hullcarver.id, cub.id, null, null],
  });
  until(game, x => x.pending?.kind === 'choose', 'the evidence to collect');
  ok(game, 0, { type: 'choose', ids: game.players[0].graveyard.map((card: any) => card.id) });
  settle(game);
  assert.deepEqual(sizes, [2]);
});

test('Desist destroys every artifact and enchantment at the same time', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  put(game, 0, 'Hullcarver');
  put(game, 1, 'Monoist Sentry');
  const sizes = deathBatches(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cease // Desist').id, face: 'Desist' });
  settle(game);
  assert.deepEqual(sizes, [2]);
});

test('Vannifar, Evolved Enigma counts a creature made colorless as colorless', () => {
  const game = newGame('Forest');
  put(game, 0, 'Vannifar, Evolved Enigma');
  const cub = put(game, 0, 'Bear Cub');
  cub.mods.push({ p: 0, t: 0, kws: [], colors: [] });
  until(game, x => x.pending?.kind === 'targets', 'the mode to choose');
  ok(game, 0, { type: 'choose_targets', mode: 1, targets: [] });
  settle(game);
  assert.equal(cub.counters['+1/+1'], 1);
});

test('Jetsam mills each opponent the way milling is changed for them', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  put(game, 0, 'The Water Crystal');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Flotsam // Jetsam').id, face: 'Jetsam' });
  settle(game);
  assert.equal(game.players[1].graveyard.length, 7, 'The Water Crystal makes them mill four more');
});

test('Pull: creatures that ask a question as they enter still gain haste and are sacrificed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  bury(game, 1, 'Adaptive Automaton');
  const card = game.players[1].graveyard[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Push // Pull').id, face: 'Pull', targets: [card.id, null] });
  until(game, x => x.pending?.kind === 'choose', 'the creature type to choose');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  const [automaton] = named(game, 'Adaptive Automaton');
  assert.ok(game.kws(automaton).has('haste'));
  until(game, x => !onBf(x, automaton), 'the end step');
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Public Thoroughfare is sacrificed when nothing is tapped for it', () => {
  const game = newGame('Plains');
  const card = hand(game, 0, 'Public Thoroughfare');
  ok(game, 0, { type: 'play_land', card: card.id });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Case of the Stashed Skeleton suspects only the Skeleton, not a Clue a solved Pilfered Proof adds', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  put(game, 0, 'Case of the Pilfered Proof (solved)');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Case of the Stashed Skeleton').id });
  settle(game);
  const [skeleton] = game.battlefield.filter(
    (permanent: any) => permanent.token && game.hasType(permanent, 'Skeleton'),
  );
  const [clue] = named(game, 'Clue');
  assert.ok(clue, 'the solved Case adds a Clue to the event');
  assert.equal(isSuspected(skeleton), true);
  assert.equal(isSuspected(clue), false);
});

test('Case of the Trampled Garden divides its counters as it targets, and a target that leaves keeps its share', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const [first, second] = [put(game, 0, 'Loxodon Eavesdropper'), put(game, 0, 'Loxodon Eavesdropper')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Case of the Trampled Garden').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for targets');
  rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id], divide: [1, 1] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id], divide: [1, 1] });
  game.leave(second, 'exile');
  settle(game);
  assert.equal(first.counters['+1/+1'], 1, 'the share of the creature that left is not handed on');
});

test("Gravestone Strider's mana ability resolves at once, once each turn", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const strider = put(game, 0, 'Gravestone Strider');
  ok(game, 0, { type: 'activate', permanent: strider.id, ability: abilityAt(game, strider, 'Add one') });
  assert.equal(game.stack.length, 0, 'a mana ability does not use the stack');
  assert.equal(game.players[0].pool.length, 1);
  rejected(game, 0, { type: 'activate', permanent: strider.id, ability: abilityAt(game, strider, 'Add one') });
});
