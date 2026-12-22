import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../../src/cards.ts';
import {
  castPaid,
  chooseTargets,
  combat,
  grant,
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

// Checks for the hand-written cards of Marvel Super Heroes, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const cast = (game: any, playerIndex: number, name: string, extra: any = {}) =>
  ok(game, playerIndex, { type: 'cast', card: hand(game, playerIndex, name).id, ...extra });

test('teamwork taps creatures with enough power and changes the spell', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const hill = put(game, 0, 'Agent Maria Hill');
  const big = put(game, 1, 'The Thing, Ben Grimm');
  combat(game, [], []);
  // Without teamwork the spell deals 2 damage; it needs an attacking or blocking creature, so set one up by hand.
  game.combat = { attackers: [{ id: big.id, blockers: [], blocked: false }] };
  const before = game.players[0].hand.length;
  cast(game, 0, 'Helicarrier Strike', { targets: [big.id], kicked: true, teamwork: [hill.id] });
  assert.equal(hill.tapped, true, 'the creature was tapped for teamwork');
  settle(game);
  assert.equal(big.damage, 4);
  assert.equal(hill.counters['+1/+1'], 1, 'Maria Hill saw herself tapped for teamwork');
  assert.equal(game.players[0].hand.length, before + 1);
  // She is tapped now, so no team is left.
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Helicarrier Strike').id, targets: [big.id], kicked: true });
  cast(game, 0, 'Helicarrier Strike', { targets: [big.id] });
  settle(game);
  assert.equal(big.damage, 6);
});

test('a teamwork spell takes both modes only when teamwork was paid', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const helper = put(game, 0, 'The Thing, Ben Grimm');
  const first = put(game, 1, 'Agent Maria Hill');
  const second = put(game, 1, 'Brave Brawler');
  const bite = hand(game, 0, "Widow's Bite");
  rejected(game, 0, { type: 'cast', card: bite.id, mode: 2, targets: [helper.id, first.id] }, 'illegal_target');
  rejected(game, 0, { type: 'cast', card: bite.id, mode: 1, targets: [first.id], kicked: true }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: bite.id, mode: 2, targets: [helper.id, first.id], kicked: true });
  settle(game);
  assert.equal(helper.tapped, true);
  assert.equal(game.kws(helper).has('deathtouch'), true);
  assert.equal(game.battlefield.includes(first), false);
  cast(game, 0, "Widow's Bite", { mode: 1, targets: [second.id] });
  settle(game);
  assert.equal(game.battlefield.includes(second), false);
});

test('a power-up ability is cheaper the turn the creature enters and works once', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  cast(game, 0, 'Brave Brawler');
  settle(game);
  const [brawler] = named(game, 'Brave Brawler');
  const idx = abilityAt(game, brawler, 'Power-up');
  // {4}{W} less its own {1}{W} is {3}: with two lands spent on the creature, three are left.
  ok(game, 0, { type: 'activate', permanent: brawler.id, ability: idx });
  settle(game);
  assert.equal(brawler.counters['+1/+1'], 2);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 5);
  for (const permanent of game.battlefield) {
    permanent.tapped = false;
  }
  rejected(game, 0, { type: 'activate', permanent: brawler.id, ability: idx }, 'timing');
  const old = put(game, 0, 'Brave Brawler');
  old.used.entered = 0;
  lands(game, 0, 'Plains', 1).forEach((land: any) => {
    land.tapped = true;
  });
  ok(game, 0, { type: 'activate', permanent: old.id, ability: abilityAt(game, old, 'Power-up') });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 6, 'the full cost is five mana');
});

test('connive draws, discards and rewards a nonland discard', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  game.players[0].hand.length = 0;
  game.fullControl = false;
  game.players[0].library.unshift(game.newCard('Pym Particles', 0));
  cast(game, 0, 'A.I.M. Scientists');
  settle(game);
  const [scientists] = named(game, 'A.I.M. Scientists');
  assert.equal(scientists.counters['+1/+1'], 1, 'the only card in hand was a nonland card');
  assert.equal(game.players[0].graveyard.at(-1).name, 'Pym Particles');
});

test('attacking alone is seen only when one creature attacks', () => {
  const game = newGame('Plains');
  const agents = put(game, 0, 'Agents of S.H.I.E.L.D.');
  const cage = put(game, 0, 'Luke Cage, Power Man');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [cage.id] });
  until(game, x => !x.trigQ.length && !x.stack.length, 'the triggers');
  assert.equal(game.power(cage), 5, '+2/+0 from himself and +1/+1 from the agents');
  assert.equal(game.kws(cage).has('indestructible'), true);
  assert.equal(game.power(agents), 2);
});

test('a Plan pays off when its last counter is put on it', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 8);
  game.fullControl = false;
  const plan = put(game, 0, 'Political Triumph');
  plan.counters.plan = 2;
  const before = game.players[0].hand.length;
  cast(game, 0, 'Brave Brawler');
  settle(game);
  assert.equal(plan.counters.plan, 3);
  assert.equal(game.battlefield.includes(plan), true);
  cast(game, 0, 'Brave Brawler');
  settle(game);
  assert.equal(game.battlefield.includes(plan), false, 'the fourth counter sacrifices it');
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(
    named(game, 'Brave Brawler').every((permanent: any) => permanent.counters['+1/+1'] === 1),
    true,
  );
});

test('a conditional dual land taps for mana the turn it enters or beside a basic land', () => {
  const pip = { generic: 0, pips: [['R']] };
  const game = newGame('Plains');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Dark Fortress').id });
  assert.ok(game.plan(0, pip), 'it entered this turn');
  const [fortress] = named(game, 'Dark Fortress');
  fortress.used.entered = game.turn - 2;
  assert.equal(game.plan(0, pip), null, 'on a later turn, with no basic land, it makes no mana');
  lands(game, 0, 'Plains', 1);
  assert.ok(game.plan(0, pip), 'a basic land switches it back on');
});

test('Iron Man counts an artifact that entered before he did', () => {
  const game = newGame('Island');
  put(game, 0, 'Treasure');
  const iron = put(game, 0, 'Iron Man, Master of Machines');
  assert.equal(game.power(iron), game.defOf(iron).power + 1, 'one other artifact');
  const before = game.players[0].hand.length;
  combat(game, [iron]);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('a choose-one-or-both spell runs both halves in order', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const mine = put(game, 0, 'Brave Brawler');
  const theirs = put(game, 1, 'The Thing, Ben Grimm');
  const size = game.power(mine);
  cast(game, 0, 'Epic Fight', { mode: 2, targets: [mine.id, mine.id, theirs.id] });
  settle(game);
  assert.equal(theirs.damage ?? 0, game.battlefield.includes(theirs) ? size * 2 : 0);
});

test('Wolverine fights as he enters, and damage dealt to him heals the damage he already had', () => {
  const game = newGame('Mountain');
  const cub = put(game, 1, 'Bear Cub');
  const wolverine = game.enter(game.newCard('Wolverine, Fierce Fighter', 0), 0);
  until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
  ok(game, 0, { type: 'choose_targets', targets: [cub.id] });
  settle(game);
  assert.equal(game.battlefield.includes(cub), false, 'the Bear Cub died in the fight');
  assert.equal(wolverine.damage, 2);
  game.damagePerm(wolverine, 3, new Set(), 1);
  assert.equal(wolverine.damage, 3, 'the earlier 2 damage was healed');
  // Two blockers deal their damage at the same time, so neither heals the other's.
  const blockers = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  combat(
    game,
    [wolverine],
    blockers.map(blocker => [blocker, wolverine]),
  );
  assert.equal(game.battlefield.includes(wolverine), true);
  assert.equal(wolverine.damage, 4);
});

const answer = (game: any, ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const aimAt = (game: any, targets: (string | null)[], mode?: number) =>
  ok(game, game.pending.player, { type: 'choose_targets', targets, ...(mode !== undefined && { mode }) });
const toTargets = (game: any) => until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
const toChoice = (game: any) => until(game, x => x.pending?.kind === 'choose', 'a choice');

test('Secret Invasion exiles a creature and makes the enchanted creature a copy of it until it leaves', () => {
  const game = newGame('Island');
  const host = put(game, 0, 'Bear Cub');
  const thing = put(game, 1, 'The Thing, Ben Grimm');
  const aura = game.enter(game.newCard('Secret Invasion', 0), 0, { attachTo: host.id });
  toTargets(game);
  assert.equal(game.pending.data.modes[0].targets[0].candidates.includes(host.id), false);
  aimAt(game, [thing.id]);
  settle(game);
  assert.equal(game.battlefield.includes(thing), false);
  assert.equal(game.defOf(host).name, 'The Thing, Ben Grimm');
  assert.deepEqual(game.ward(host), [{ n: 2 }]);
  game.destroy(aura);
  assert.equal(game.defOf(host).name, 'Bear Cub');
  assert.equal(named(game, 'The Thing, Ben Grimm')[0].ctrl, 1, 'it came back under its owner');
});

test('Baron Zemo boasts by exiling fifteen black mana symbols and casts up to three copies', () => {
  const game = newGame('Swamp');
  const zemo = put(game, 0, 'Baron Helmut Zemo');
  const { graveyard } = game.players[0];
  for (let i = 0; i < 16; i += 1) {
    graveyard.push(game.newCard('Project Deathlok Soldier', 0));
  }
  const idx = abilityAt(game, zemo, 'Boast');
  rejected(game, 0, { type: 'activate', permanent: zemo.id, ability: idx }, 'timing');
  zemo.used.attacked = game.turn;
  ok(game, 0, { type: 'activate', permanent: zemo.id, ability: idx });
  for (let i = 0; i < 15; i += 1) {
    assert.equal(game.pending.min, 1, 'fewer than fifteen symbols so far');
    answer(game, [graveyard.at(-1).id]);
  }
  assert.equal(game.pending.min, 0);
  answer(game, []);
  assert.equal(graveyard.length, 1);
  until(game, x => x.pending?.kind === 'choose' && /copy/.test(x.pending.prompt), 'the copies to cast');
  for (let i = 0; i < 3; i += 1) {
    answer(game, [game.pending.options[0].id]);
    until(game, x => !x.pending || /copy/.test(x.pending.prompt), 'the next copy');
  }
  assert.equal(game.pending, null, 'no fourth copy is offered');
  settle(game);
  assert.equal(named(game, 'Project Deathlok Soldier').length, 3);
  rejected(game, 0, { type: 'activate', permanent: zemo.id, ability: idx }, 'once_per_turn');
});

test('the Astonishing Ant-Man removes any number of counters for that many Insects', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const ant = put(game, 0, 'The Astonishing Ant-Man');
  ant.counters['+1/+1'] = 3;
  ok(game, 0, { type: 'activate', permanent: ant.id, ability: abilityAt(game, ant, 'Remove') });
  answer(game, ['2']);
  settle(game);
  assert.equal(ant.counters['+1/+1'], 1);
  assert.equal(game.battlefield.filter((each: any) => each.token && game.isCreature(each)).length, 2);
});

test('Bullseye shoots only when an artifact was sacrificed or a nonland card discarded', () => {
  const game = newGame('Mountain');
  const treasure = put(game, 0, 'Treasure');
  game.enter(game.newCard('Bullseye, Death Dealer', 0), 0);
  toChoice(game);
  answer(game, [treasure.id]);
  assert.equal(game.players[0].stats.sacrificed, 1, 'the Treasure was sacrificed');
  toTargets(game);
  aimAt(game, ['P1']);
  settle(game);
  assert.equal(game.players[1].life, 18);
  game.players[0].hand = [game.newCard('Mountain', 0)];
  game.enter(game.newCard('Bullseye, Death Dealer', 0), 0);
  settle(game);
  assert.equal(game.players[1].life, 18, 'nothing could be paid, so nothing happens');
});

test('Cloak and Dagger exile a card from the hand until they leave', () => {
  const game = newGame('Plains');
  const strike = hand(game, 1, 'Lightning Strike');
  const bear = put(game, 1, 'Bear Cub');
  const pair = game.enter(game.newCard('Cloak and Dagger, Entwined', 0), 0);
  toTargets(game);
  aimAt(game, ['P1', bear.id]);
  toChoice(game);
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id).sort(),
    [strike.id, bear.id].sort(),
    'nonland cards and the chosen creature',
  );
  answer(game, [strike.id]);
  settle(game);
  assert.equal(game.players[1].exile.includes(strike), true);
  game.destroy(pair);
  assert.equal(game.players[1].hand.includes(strike), true);
});

test('the Ruinous Wrecking Crew offers up to X modes', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Mountain', 1);
  cast(game, 0, 'The Ruinous Wrecking Crew', { x: 1 });
  toTargets(game);
  const modes = game.pending.data.modes.map((mode: any) => mode.text);
  assert.equal(modes.length, 5, 'none, or one of the four');
  aimAt(game, ['P1'], modes.indexOf(modes.find((text: string) => /loses 2 life/.test(text))));
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(named(game, 'The Ruinous Wrecking Crew')[0].counters['+1/+1'], 1);
});

test('Vision Quest finds an artifact creature in the graveyard with X counters', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Mountain', 2);
  const adaptoid = game.newCard('Super-Adaptoid', 0);
  game.players[0].graveyard.push(adaptoid);
  cast(game, 0, 'Vision Quest', { x: 2 });
  toChoice(game);
  answer(game, ['no']);
  answer(game, [adaptoid.id]);
  const entered = game.battlefield.find((each: any) => each.card === adaptoid);
  assert.equal(entered.counters['+1/+1'], 2);
  assert.equal(game.kws(entered).has('haste'), false, 'X was less than 4');
});

test('Winter Soldier grows with Equipment and returns from the graveyard with a finality counter', () => {
  const game = newGame('Plains');
  const soldier = put(game, 0, 'Winter Soldier, Icy Assassin');
  const sword = put(game, 0, 'Iron Man Armor');
  sword.attached = soldier.id;
  assert.equal(game.power(soldier), 2 + 2 + 2);
  game.destroy(soldier);
  lands(game, 0, 'Plains', 3);
  lands(game, 0, 'Swamp', 2);
  const card = game.players[0].graveyard.find((each: any) => each.name === 'Winter Soldier, Icy Assassin');
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0 });
  toChoice(game);
  answer(game, [sword.id]);
  const back = named(game, 'Winter Soldier, Icy Assassin')[0];
  assert.equal(back.counters.finality, 1);
  assert.equal(sword.attached, back.id);
});

test('Worlds Within Worlds swaps the creatures on the battlefield for creatures in hand', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  lands(game, 0, 'Island', 2);
  const mine = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'The Thing, Ben Grimm');
  const held = hand(game, 0, 'Super-Adaptoid');
  cast(game, 0, 'Worlds Within Worlds');
  toChoice(game);
  answer(game, [held.id]);
  assert.deepEqual(
    game.battlefield.filter((each: any) => game.isCreature(each)).map((each: any) => each.card),
    [held],
  );
  assert.equal(game.players[0].hand.includes(mine.card), true);
  assert.equal(game.players[1].hand.includes(theirs.card), true);
  assert.equal(inZone(game, 0, 'exile', 'Worlds Within Worlds'), true);
});

test('Cosmic Cube casts a spell no bigger than the greatest attacking power', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Cosmic Cube');
  const bear = put(game, 0, 'Bear Cub');
  const { library } = game.players[0];
  const big = game.newCard('The Thing, Ben Grimm', 0);
  const strike = game.newCard('Lightning Strike', 0);
  library.unshift(big, strike);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  toChoice(game);
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [strike.id],
  );
  answer(game, [strike.id]);
  toTargets(game);
  aimAt(game, ['P1']);
  assert.equal(library.slice(-5).includes(big), true, 'the rest went to the bottom');
  assert.equal(library.includes(strike), false);
});

test('Cosmic Cube offers the other cards again when the chosen one cannot be cast', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Cosmic Cube');
  const thing = put(game, 0, 'The Thing, Ben Grimm');
  const { library } = game.players[0];
  // Nothing on the stack is a spell, so this one has no target and cannot be cast.
  const unsupported = game.newCard('Essence Scatter', 0);
  const strike = game.newCard('Lightning Strike', 0);
  library.unshift(unsupported, strike);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [thing.id] });
  toChoice(game);
  answer(game, [unsupported.id]);
  toChoice(game);
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [strike.id],
  );
  answer(game, [strike.id]);
  toTargets(game);
  aimAt(game, ['P1']);
  assert.equal(library.slice(-5).includes(unsupported), true);
});

test('Iron Man Armor becomes a creature that counts artifacts and cannot equip while it is one', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bear = put(game, 0, 'Bear Cub');
  const armor = put(game, 0, 'Iron Man Armor');
  put(game, 0, 'Treasure');
  armor.attached = bear.id;
  assert.equal(game.power(bear), 4);
  ok(game, 0, { type: 'activate', permanent: armor.id, ability: abilityAt(game, armor, 'If') });
  settle(game);
  assert.equal(armor.attached, undefined);
  assert.equal(game.power(armor), 2, 'itself and the Treasure');
  assert.equal(game.hasType(armor, 'Equipment'), true);
  ok(game, 0, { type: 'activate', permanent: armor.id, ability: abilityAt(game, armor, 'Equip'), targets: [bear.id] });
  settle(game);
  assert.equal(armor.attached, undefined, 'an Equipment that is a creature does not attach');
});

test('Super-Adaptoid counts legendary creatures and copies keywords as counters', () => {
  const game = newGame('Island');
  put(game, 0, 'The Thing, Ben Grimm');
  const flyer = put(game, 1, 'Bear Cub', { kws: ['flying', 'trample'] });
  const adaptoid = game.enter(game.newCard('Super-Adaptoid', 0), 0);
  toTargets(game);
  aimAt(game, [flyer.id]);
  settle(game);
  assert.equal(game.power(adaptoid), 2, 'the Thing and itself');
  assert.equal(adaptoid.counters.flying, 1);
  assert.equal(adaptoid.counters.trample, 1);
  assert.equal(adaptoid.counters.haste, undefined);
});

test('Ultron copies a nontoken artifact for {2}, and a noncreature copy becomes a 2/2', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  put(game, 0, 'Ultron, Artificial Malevolence');
  game.enter(game.newCard('Cosmic Cube', 0), 0);
  toChoice(game);
  answer(game, ['yes']);
  const [, copy] = named(game, 'Cosmic Cube');
  assert.equal(copy.token, true);
  assert.equal(game.isCreature(copy), true);
  assert.equal(game.power(copy), 2);
  assert.equal(game.hasType(copy, 'Robot'), true);
});

test('The Vision offers only modes not yet chosen this turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const vision = put(game, 0, 'The Vision');
  cast(game, 0, 'Lightning Strike', { targets: ['P1'], holdPriority: true });
  toTargets(game);
  assert.equal(game.pending.data.modes.length, 3);
  aimAt(game, [], 2);
  cast(game, 0, 'Lightning Strike', { targets: ['P1'] });
  toTargets(game);
  assert.equal(game.pending.data.modes.length, 2, 'Technopathy is waiting on the stack');
  assert.equal(
    game.pending.data.modes.some((mode: any) => mode.name === 'Technopathy'),
    false,
  );
  aimAt(game, [], 0);
  settle(game);
  assert.equal(game.kws(vision).has('double strike'), true);
});

test('a mode of The Vision stays chosen when its trigger is countered', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const vision = put(game, 0, 'The Vision');
  const drop = () => {
    game.stack = game.stack.filter((item: any) => item.source !== vision.id);
  };
  cast(game, 0, 'Lightning Strike', { targets: ['P1'], holdPriority: true });
  toTargets(game);
  aimAt(game, [], 2);
  drop();
  cast(game, 0, 'Lightning Strike', { targets: ['P1'], holdPriority: true });
  toTargets(game);
  assert.equal(game.pending.data.modes.length, 2, 'Technopathy was chosen though it never resolved');
  aimAt(game, [], 0);
  drop();
  settle(game);
  lands(game, 0, 'Mountain', 1);
  cast(game, 0, 'Shock', { targets: ['P1'], holdPriority: true });
  until(game, x => x.stack.some((item: any) => item.source === vision.id), 'the last mode on the stack');
  drop();
  settle(game);
  assert.equal(vision.used.vision1, game.turn, 'the only mode left was recorded as it went on the stack');
});

test('She-Hulk keeps opponents from casting on her turn and returns damage once each turn', () => {
  const game = newGame('Mountain', 'Mountain');
  const hulk = put(game, 0, 'Jennifer Walters // The Sensational She-Hulk');
  game.turnFace(hulk, 'The Sensational She-Hulk');
  const bear = put(game, 0, 'Bear Cub');
  lands(game, 1, 'Mountain', 1);
  game.prio = 1;
  rejected(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: ['P0'] }, 'timing');
  game.prio = 0;
  game.damagePerm(bear, 1, new Set(), 1);
  toTargets(game);
  aimAt(game, ['P1']);
  toChoice(game);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(game.players[1].life, 19);
  game.damagePerm(bear, 1, new Set(), 1);
  toTargets(game);
  aimAt(game, ['P1']);
  settle(game);
  assert.equal(game.players[1].life, 19, 'only once each turn');
});

test('the Incredible Hulk grows when dealt damage and, while attacking, untaps for another combat', () => {
  const game = newGame('Forest');
  const hulk = put(game, 0, 'Bruce Banner // The Incredible Hulk');
  game.turnFace(hulk, 'The Incredible Hulk');
  game.damagePerm(hulk, 1, new Set(), 1);
  settle(game);
  assert.equal(hulk.counters['+1/+1'], 1);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [hulk.id] });
  assert.equal(hulk.tapped, true);
  game.damagePerm(hulk, 1, new Set(), 1);
  settle(game);
  assert.equal(hulk.counters['+1/+1'], 2);
  assert.equal(hulk.tapped, false);
  until(game, x => x.turnLog.combats === 2, 'the additional combat');
});

test('Hawkeye adds his power to noncombat damage to opponents, and Mjölnir doubles a worthy wielder', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const hawkeye = put(game, 0, 'Hawkeye, Young Avenger');
  const brawler = put(game, 0, 'Brave Brawler');
  const hammer = put(game, 0, 'Mjölnir, Hammer of Thor');
  const equip = game.legal(0).activate.find((option: any) => option.permanent === hammer.id);
  assert.deepEqual(equip.modes[0].targets[0].candidates, [hawkeye.id], 'only a worthy creature');
  ok(game, 0, { type: 'activate', permanent: hammer.id, ability: equip.ability, targets: [hawkeye.id] });
  settle(game);
  assert.equal(hammer.attached, hawkeye.id);
  cast(game, 0, 'Shock', { targets: [brawler.id] });
  settle(game);
  assert.equal(brawler.damage, 2, 'no bonus against your own creature');
  combat(game, [hawkeye]);
  assert.equal(game.players[1].life, 16, 'combat damage is doubled but gets no bonus');
});

test('Night Nurse returns only a permanent card put into the graveyard this turn, and Red Guardian destroys a creature that dealt damage', () => {
  const game = newGame('Plains');
  game.players[0].graveyard.push(game.newCard('Bear Cub', 0));
  // As though the Bear Cub had been put there on an earlier turn.
  game.putIntoGraveyard(0);
  game.turnLog.graveyard.length = 0;
  const fallen = put(game, 0, 'Brave Brawler');
  game.destroy(fallen);
  const nurse = game.enter(game.newCard('Night Nurse, Healer of Heroes', 0), 0);
  toTargets(game);
  const [slot] = game.pending.data.modes[0].targets;
  assert.deepEqual(slot.candidates, [fallen.card.id]);
  aimAt(game, [fallen.card.id]);
  settle(game);
  assert.ok(inZone(game, 0, 'hand', 'Brave Brawler'));
  assert.ok(nurse);
  const hitter = put(game, 1, 'Bear Cub');
  put(game, 1, 'Brave Brawler');
  game.damagePerm(nurse, 1, new Set(), 1, hitter);
  game.enter(game.newCard('Red Guardian, Super-Soldier', 0), 0);
  toTargets(game);
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [hitter.id]);
});

test('counters you put this turn: Kid Loki gives hexproof, Beast flies, and Knight of Wundagore grows once', () => {
  const game = newGame('Forest');
  put(game, 0, 'Kid Loki');
  const beast = put(game, 0, 'Beast, Erudite Aerialist');
  const knight = put(game, 0, 'Knight of Wundagore');
  const bear = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  game.putCounters(theirs, '+1/+1', 1, false, 1);
  settle(game);
  assert.equal(knight.counters['+1/+1'] ?? 0, 0, 'an opponent put that counter');
  game.putCounters(beast, '+1/+1', 1, false, 0);
  settle(game);
  assert.equal(game.kws(beast).has('flying'), true);
  assert.equal(game.kws(beast).has('hexproof'), true);
  assert.equal(game.kws(bear).has('hexproof'), false);
  assert.equal(knight.counters['+1/+1'], 1);
  game.putCounters(bear, '+1/+1', 1, false, 0);
  settle(game);
  assert.equal(knight.counters['+1/+1'], 1, 'only once each turn');
  assert.equal(game.kws(theirs).has('hexproof'), false);
});

test('Stature is unblockable while small and powers up with X', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const stature = put(game, 0, 'Stature, Size Shifter');
  const wall = put(game, 1, 'Bear Cub');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [stature.id] });
  until(game, x => x.pending?.kind === 'blockers' || x.step === 'main2', 'declare blockers');
  assert.equal(game.step, 'main2', `${game.label(wall)} had no legal block`);
  ok(game, 0, { type: 'activate', permanent: stature.id, ability: abilityAt(game, stature, 'Power-up'), x: 2 });
  settle(game);
  assert.equal(stature.counters['+1/+1'], 2);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 4, '{X}{U}{U} with X = 2');
});

test('Heroic Feast counters as many creatures as life gained, and Robot Domination plans with each creature card', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Heroic Feast');
  const first = put(game, 0, 'Bear Cub');
  const second = put(game, 0, 'Bear Cub');
  game.life(0, 1);
  toTargets(game);
  assert.equal(game.pending.data.modes[0].targets.length, 1);
  aimAt(game, [second.id]);
  settle(game);
  assert.equal(second.counters['+1/+1'], 1);
  assert.equal(first.counters['+1/+1'] ?? 0, 0);
  const plan = put(game, 0, 'Robot Domination');
  plan.counters.plan = 2;
  const before = game.players[0].hand.length;
  game.destroy(first);
  game.putIntoGraveyard(0);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(game.players[0].life, 20);
  assert.equal(game.battlefield.includes(plan), false);
  assert.equal(game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Robot')).length, 3);
});

test('Ronin makes mana only for Equipment, and Captain America untaps a creature the first time it taps on your turn', () => {
  const game = newGame('Swamp');
  const ronin = put(game, 0, 'Ronin, Shadow Stalker');
  put(game, 0, 'Captain America, Living Legend');
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: ronin.id, ability: abilityAt(game, ronin, 'Pay 2 life') });
  toChoice(game);
  ok(game, 0, { type: 'choose', ids: ['B'] });
  assert.equal(game.players[0].life, 18);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id }, 'insufficient_mana');
  rejected(
    game,
    0,
    { type: 'activate', permanent: ronin.id, ability: abilityAt(game, ronin, 'Pay 2 life') },
    'once_per_turn',
  );
  game.tap(bear);
  settle(game);
  assert.equal(bear.tapped, false);
  game.tap(bear);
  settle(game);
  assert.equal(bear.tapped, true, 'only the first time');
});

test('Alien Invasion makes bigger Aliens that must attack, and Ares returns attackers that die', () => {
  const game = newGame('Mountain');
  const invasion = put(game, 0, 'Alien Invasion');
  invasion.counters.invasion = 2;
  const ares = put(game, 0, 'Ares, God of War');
  const blocker = put(game, 1, 'Brave Brawler');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  const [alien] = named(game, 'Alien');
  assert.equal(alien.counters['+1/+1'], 2);
  assert.equal(invasion.counters.invasion, 3);
  rejected(game, 0, { type: 'declare_attackers', attackers: [ares.id] });
  ok(game, 0, { type: 'declare_attackers', attackers: [ares.id, alien.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: blocker.id, attacker: ares.id }] });
  game.destroy(ares);
  settle(game);
  assert.ok(inZone(game, 0, 'hand', 'Ares, God of War'));
});

test('Speed pays {1} so a hasty creature can be blocked only by hasty creatures this turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const speed = put(game, 0, 'Speed, Young Avenger');
  const slow = put(game, 1, 'Bear Cub');
  const fast = put(game, 1, 'Bear Cub', { kws: ['haste'] });
  cast(game, 0, 'Shock', { targets: ['P1'] });
  toChoice(game);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  toTargets(game);
  aimAt(game, [speed.id]);
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [speed.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: slow.id, attacker: speed.id }] });
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: fast.id, attacker: speed.id }] });
});

test('Storm stops flyers attacking you or blocking your creatures and gives targeted creatures flying', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Storm, Windrider');
  const bear = put(game, 0, 'The Sentry, Golden Guardian');
  bear.perma = [{ p: 0, t: 0, kws: [], blank: true }];
  const flyer = put(game, 1, 'Bear Cub', { kws: ['flying'] });
  cast(game, 0, 'Shock', { targets: [bear.id] });
  settle(game);
  assert.equal(game.kws(bear).has('flying'), true);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.pending?.kind === 'blockers' || x.step === 'main2', 'declare blockers');
  assert.equal(game.step, 'main2', 'the flyer had no legal block');
  assert.match(game.attackProblem(flyer, 0), /can't attack you/);
  assert.equal(game.attackProblem(bear, 1), null);
});

test('The Kingpin pays 2 life so creatures assign damage by toughness, and Spider-Woman holds a creature down', () => {
  const game = newGame('Swamp');
  put(game, 0, 'The Kingpin of Crime');
  const wall = put(game, 0, 'Hydraulic Helper');
  grant(game, wall, "can attack as though it didn't have defender");
  const held = put(game, 1, 'Bear Cub');
  const woman = game.enter(game.newCard('Spider-Woman, Secret Agent', 0), 0);
  toTargets(game);
  aimAt(game, [held.id]);
  settle(game);
  assert.equal(held.tapped, true);
  game.untap(held);
  assert.equal(held.tapped, true, "it can't become untapped");
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [wall.id] });
  toChoice(game);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[0].life, 18);
  assert.equal(game.players[1].life, 17, 'the 2/3 dealt 3');
  game.leave(woman, 'hand');
  game.untap(held);
  assert.equal(held.tapped, false);
});

test('The Super Hero Civil War takes up to two creatures with total mana value 6 or less while it stays', () => {
  const game = newGame('Plains');
  const saga = put(game, 0, 'The Super Hero Civil War');
  const small = put(game, 1, 'Bear Cub');
  const big = put(game, 1, 'Captain Mar-Vell, Space-Born');
  saga.counters.lore = 0;
  game.putCounters(saga, 'lore', 1);
  toTargets(game);
  assert.equal(game.view(0).decision.modes[0].check, "the targets' total mana value is 6 or less");
  rejected(game, 0, { type: 'choose_targets', targets: [small.id, big.id] }, 'illegal_target');
  aimAt(game, [small.id, big.id].slice(0, 1));
  settle(game);
  assert.equal(small.ctrl, 0);
  game.leave(saga, 'graveyard');
  game.sba();
  assert.equal(small.ctrl, 1, 'control returns once the Saga leaves');
  assert.equal(big.ctrl, 1);
});

test('Taskmaster copies a creature card in a graveyard until your next turn and keeps his name', () => {
  const game = newGame('Swamp');
  const taskmaster = put(game, 0, 'Taskmaster, Mercenary Mimic');
  const dead = game.newCard('The Sentry, Golden Guardian', 1);
  game.players[1].graveyard.push(dead);
  until(game, x => x.turn === 3 && x.pending?.kind === 'targets', 'the first main phase of your next turn');
  aimAt(game, [dead.id]);
  settle(game);
  assert.equal(game.nameOf(taskmaster), 'Taskmaster, Mercenary Mimic');
  assert.equal(game.power(taskmaster), 5);
  assert.equal(game.kws(taskmaster).has('flying'), true);
  assert.deepEqual(game.subtypes(taskmaster), ['Human', 'Mercenary', 'Villain']);
  assert.equal(game.isLegendary(taskmaster), true);
  until(game, x => x.turn === 5 && x.pending?.kind === 'targets', 'your next turn');
  assert.equal(game.kws(taskmaster).has('flying'), false);
});

test('Avengers Tower mana pays only for Heroes, and Baxter Building draws only beside a creature with toughness 4', () => {
  const game = newGame('Plains');
  const tower = put(game, 0, 'Avengers Tower');
  const baxter = put(game, 0, 'Baxter Building');
  lands(game, 0, 'Plains', 4);
  const drawAt = abilityAt(game, baxter, 'Draw a card');
  rejected(game, 0, { type: 'activate', permanent: baxter.id, ability: drawAt });
  put(game, 0, 'The Sentry, Golden Guardian');
  ok(game, 0, { type: 'activate', permanent: baxter.id, ability: drawAt });
  settle(game);
  for (const permanent of game.battlefield) {
    permanent.tapped = permanent !== tower;
  }
  lands(game, 0, 'Island', 2);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Red Guardian, Super-Soldier').id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Agent 13, Sharon Carter').id });
  assert.equal(tower.tapped, true);
});

test('Avengers Tower asks the order of the cards it puts on the bottom, and Baxter Building adds four chosen colours', () => {
  const game = newGame('Plains');
  const tower = put(game, 0, 'Avengers Tower');
  lands(game, 0, 'Plains', 4);
  const { library } = game.players[0];
  const [first, second, third] = ['Bear Cub', 'Shock', 'Shock'].map(name => game.newCard(name, 0));
  library.unshift(first, second, third);
  ok(game, 0, { type: 'activate', permanent: tower.id, ability: abilityAt(game, tower, 'Look at the top three') });
  until(game, x => x.pending?.min === 3, 'the order of the cards');
  ok(game, 0, { type: 'choose', ids: [third.id, first.id, second.id] });
  assert.deepEqual(library.slice(-3), [third, first, second]);
  const baxter = put(game, 0, 'Baxter Building');
  lands(game, 0, 'Plains', 4);
  ok(game, 0, { type: 'activate', permanent: baxter.id, ability: abilityAt(game, baxter, 'four mana') });
  for (const color of ['G', 'G', 'U', 'R']) {
    ok(game, 0, { type: 'choose', ids: [color] });
  }
  assert.deepEqual(game.players[0].pool.map((unit: string[]) => unit[0]).sort(), ['G', 'G', 'R', 'U']);
});

test('Armor Wars draws nothing for anyone without an artifact', () => {
  const game = newGame('Island');
  const saga = put(game, 0, 'Armor Wars');
  const before = game.players.map((player: any) => player.hand.length);
  saga.counters.lore = 0;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.deepEqual(
    game.players.map((player: any) => player.hand.length),
    before,
  );
});

test('Daredevil exiles the top card, grows for a Hero, and may play it; Armor Wars makes artifacts cheaper', () => {
  const game = newGame('Mountain');
  const daredevil = put(game, 0, 'Daredevil, Man Without Fear');
  const hero = game.newCard('Brave Brawler', 0);
  game.players[0].library.unshift(hero);
  assert.equal(game.view(0).players[0].libraryTop, 'Brave Brawler', 'he may look at the top card any time');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [daredevil.id] });
  toChoice(game);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.ok(inZone(game, 0, 'exile', 'Brave Brawler'));
  assert.equal(game.power(daredevil), game.defOf(daredevil).power + 2);
  until(game, x => x.step === 'main2', 'the second main phase');
  lands(game, 0, 'Plains', 2);
  ok(game, 0, { type: 'cast', card: hero.id });
  settle(game);
  const saga = put(game, 0, 'Armor Wars');
  saga.counters.lore = 1;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Iron Lad, Diverging Destiny').id });
});

// ------------------------------------------------------------------ mana abilities

test('Shang-Chi lets your creatures use tap abilities the turn they arrive and adds two mana of one color for creature abilities', () => {
  const game = newGame('Forest');
  const shang = put(game, 0, 'Shang-Chi, Master of Kung Fu', { sick: true });
  const coulson = put(game, 0, 'Agent Phil Coulson', { sick: true });
  ok(game, 0, { type: 'activate', permanent: coulson.id, ability: abilityAt(game, coulson, 'Put a +1/+1') });
  settle(game);
  assert.ok(coulson.tapped, 'a summoning-sick creature taps as though it had haste');
  const reptil = put(game, 0, 'Reptil, Dinomorpher');
  assert.equal(
    game.plan(0, { generic: 2, pips: [] }, 0, [], 'hand spell creature'),
    null,
    'the mana cannot pay for a spell',
  );
  const forest = put(game, 0, 'Forest');
  ok(game, 0, {
    type: 'activate',
    permanent: reptil.id,
    ability: abilityAt(game, reptil, 'Brontosaurus'),
    mana: [shang.id, forest.id],
  });
  assert.ok(shang.tapped && forest.tapped, 'two mana from the summoning-sick Shang-Chi and one from the Forest');
});

test('Doc Samson adds one more counter of each kind you put on your permanents, and taps for its power in one color', () => {
  const game = newGame('Forest');
  const doc = put(game, 0, 'Doc Samson, Super Psychiatrist');
  const coulson = put(game, 0, 'Agent Phil Coulson');
  const hero = put(game, 0, 'Shang-Chi, Master of Kung Fu');
  ok(game, 0, { type: 'activate', permanent: coulson.id, ability: abilityAt(game, coulson, 'Put a +1/+1') });
  settle(game);
  assert.equal(hero.counters['+1/+1'], 2, 'one counter, plus one');
  game.putCounters(hero, '+1/+1', 1, false, 1);
  assert.equal(hero.counters['+1/+1'], 3, 'an opponent putting counters is not you');
  doc.counters['+1/+1'] = 1;
  ok(game, 0, { type: 'activate', permanent: doc.id, ability: abilityAt(game, doc, 'Add X') });
  ok(game, 0, { type: 'choose', ids: ['R'] });
  assert.deepEqual(game.players[0].pool, [['R'], ['R'], ['R'], ['R']], 'power 4, all red');
});

test('Loki draws the first time each turn something becomes the target of an ability its controller controls', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Loki, God of Mischief');
  const duos = [put(game, 0, 'Kindlespark Duo'), put(game, 0, 'Kindlespark Duo')];
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  resolveAll(game);
  assert.equal(game.players[0].hand.length, before, 'a spell is not an ability');
  for (const duo of duos) {
    ok(game, 0, { type: 'activate', permanent: duo.id, ability: 0, targets: ['P1'] });
    resolveAll(game);
  }
  assert.equal(game.players[0].hand.length, before + 1);
});

test('World War Hulk: chapter I lets the next red or green creature spell this turn be cast for nothing', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'World War Hulk').id });
  settle(game);
  const elves = hand(game, 0, 'Llanowar Elves');
  const lions = hand(game, 0, 'Savannah Lions');
  const listed = (card: any) => game.legal(0).cast.find((entry: any) => entry.card === card.id);
  assert.equal(listed(lions)?.alt, undefined, 'a white creature spell gets nothing');
  assert.ok(listed(elves).alt, 'a green creature spell may be cast for nothing');
  ok(game, 0, { type: 'cast', card: elves.id, alt: true });
  settle(game);
  assert.equal(listed(hand(game, 0, 'Llanowar Elves')), undefined, 'the next one is used up, and no mana is left');
});

test('The Serpent Society’s ward costs five poison counters, and a deathtouch creature dying makes each opponent sacrifice', () => {
  const game = newGame('Swamp');
  const society = put(game, 0, 'The Serpent Society');
  const theirs = put(game, 1, 'Bear Cub');
  const killer = put(game, 0, 'Bear Cub');
  grant(game, killer, 'deathtouch');
  game.wardTriggers({ id: 's9', kind: 'ability', ctrl: 1, name: 'Test', targets: [society.id] });
  until(game, x => !!x.pending, 'the ward question');
  ok(game, 1, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(game.players[1].poison, 5);
  game.destroy(killer);
  settle(game);
  assert.ok(!game.here(theirs), 'the opponent sacrificed their creature');
});

test('Avengers Assemble! gives the Heroes you control +2/+2 and nothing else', () => {
  const game = newGame('Plains');
  put(game, 0, 'Avengers Assemble!');
  const hero = put(game, 0, 'Agent Maria Hill');
  const other = put(game, 0, 'Raft Security Officer');
  const theirs = put(game, 1, 'Agent Maria Hill');
  assert.deepEqual([game.power(hero), game.toughness(hero)], [4, 3]);
  assert.equal(game.power(other), 1, 'not a Hero');
  assert.equal(game.power(theirs), 2, 'not yours');
});

test('Captain America, Wings of Freedom uses his last toughness when he is gone before his attack trigger resolves', () => {
  const game = newGame('Plains');
  const cap = put(game, 0, 'Captain America, Wings of Freedom');
  const hill = put(game, 0, 'Agent Maria Hill');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [cap.id] });
  until(game, x => x.stack.length === 1 && !x.trigQ.length, 'the attack trigger');
  game.destroy(cap);
  until(game, x => !x.stack.length && !x.trigQ.length, 'the trigger to resolve');
  assert.equal(game.power(hill), 3, 'Maria Hill gets +1/+1 from his toughness of 1');
});

test('White Widow cannot put both counters on one creature', () => {
  const game = newGame('Plains');
  const widow = put(game, 0, 'White Widow, Free Agent');
  const hill = put(game, 0, 'Agent Maria Hill');
  const other = put(game, 0, 'Brave Brawler');
  game.emit('etb', { perm: widow, player: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the targets question');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [hill.id, hill.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [hill.id, other.id] });
  settle(game);
  assert.equal(hill.counters['+1/+1'], 1);
  assert.equal(other.counters['+1/+1'], 1);
});

test('Raft Security Officer judges the discount as it is activated, not as it resolves', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const raft = put(game, 0, 'Raft Security Officer');
  const small = put(game, 1, 'Agent Maria Hill');
  const big = put(game, 1, 'Wakandan Drone Flock');
  big.mods.push({ p: 1, t: 0, kws: [] });
  rejected(game, 0, { type: 'activate', permanent: raft.id, ability: 0, targets: [big.id] }, 'illegal_target');
  rejected(game, 0, { type: 'activate', permanent: raft.id, ability: 1, targets: [small.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: raft.id, ability: 0, targets: [small.id] });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 2, 'it cost {1}');
  small.mods.push({ p: 5, t: 0, kws: [] });
  settle(game);
  assert.equal(small.tapped, true, 'the target stayed legal after its power grew');
});

test('a creature that leaves before its connive trigger resolves still connives', () => {
  const game = newGame('Island');
  const scientists = put(game, 0, 'A.I.M. Scientists');
  game.emit('etb', { perm: scientists, player: 0 });
  until(game, x => x.stack.length === 1 && !x.trigQ.length, 'the enters trigger');
  game.destroy(scientists);
  const hand0 = game.players[0].hand.length;
  const library = game.players[0].library.length;
  settle(game);
  assert.equal(game.players[0].library.length, library - 1, 'a card was drawn');
  assert.equal(game.players[0].hand.length, hand0, 'and a card was discarded');
});

test('Nick Fury offers to transform a card that asks a question as it enters', () => {
  const game = newGame('Plains');
  for (const land of ['Island', 'Swamp', 'Mountain', 'Forest']) {
    lands(game, 0, land, 1);
  }
  const fury = put(game, 0, 'Nick Fury, Agent of S.H.I.E.L.D.');
  const monica = game.newCard('Monica Rambeau // Photon, Living Light', 0);
  game.players[0].library.unshift(monica);
  const monicaDef = def('Monica Rambeau // Photon, Living Light');
  const had = monicaDef.h;
  monicaDef.h = {
    ...had,
    asEnters: (eng: any, ctrl: number, enter: any) => eng.may(ctrl, 'A question as it enters', enter, enter),
  };
  try {
    ok(game, 0, { type: 'activate', permanent: fury.id, ability: abilityAt(game, fury, 'Power-up') });
    until(
      game,
      x => x.pending?.kind === 'choose' && x.pending.options.some((option: any) => option.id === monica.id),
      'look',
    );
    ok(game, 0, { type: 'choose', ids: [monica.id] });
    until(game, x => x.pending?.prompt === 'A question as it enters', 'the enters question');
    ok(game, 0, { type: 'choose', ids: ['yes'] });
    until(game, x => x.pending?.prompt?.startsWith('Transform'), 'the transform offer');
    ok(game, 0, { type: 'choose', ids: ['yes'] });
    settle(game);
  } finally {
    monicaDef.h = had;
  }
  assert.equal(fury.counters['+1/+1'], 2);
  assert.deepEqual(named(game, 'Photon, Living Light').length, 1);
});

test('Atlantis Attacks and Rewrite History cannot choose the same object for both of their targets', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const rock = put(game, 1, 'Arc Reactor');
  const spell = hand(game, 0, 'Atlantis Attacks');
  rejected(game, 0, { type: 'cast', card: spell.id, mode: 1, targets: [rock.id, rock.id] }, 'illegal_target');
  const plan = put(game, 0, 'Rewrite History');
  plan.counters.plan = 3;
  const [first, second] = [game.newCard('Shock', 0), game.newCard('Shock', 0)];
  game.players[0].graveyard.push(first, second);
  game.putCounters(plan, 'plan', 1);
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [first.id, second.id] });
  settle(game);
  assert.equal(game.players[0].hand.filter((card: any) => card.name === 'Shock').length, 2);
});

test('Shuri needs two different artifacts', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const shuri = put(game, 0, 'Shuri, Wakandan Inventor');
  const rock = put(game, 0, 'Arc Reactor');
  rejected(
    game,
    0,
    {
      type: 'activate',
      permanent: shuri.id,
      ability: abilityAt(game, shuri, 'becomes a copy'),
      targets: [rock.id, rock.id],
    },
    'illegal_target',
  );
});

test('Super Suit cannot untap a creature that can’t become untapped', () => {
  const game = newGame('Island');
  const held = put(game, 0, 'Agent Maria Hill', { tapped: true, kws: ["can't become untapped"] });
  const suit = put(game, 0, 'Super Suit');
  game.emit('etb', { perm: suit, player: 0 });
  chooseTargets(game, [held.id]);
  settle(game);
  assert.equal(suit.attached, held.id);
  assert.equal(held.tapped, true);
});

test('Kang’s extra turn comes before extra turns already waiting, and that turn has no power-ups', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  const kang = put(game, 0, 'Kang the Conqueror');
  game.extraTurns.push(1);
  ok(game, 0, { type: 'activate', permanent: kang.id, ability: abilityAt(game, kang, 'Power-up') });
  settle(game);
  assert.deepEqual(game.extraTurns, [0, 1]);
  assert.deepEqual(game.noPowerUps, [game.turn + 1]);
});

test('Multiversal Incursion creates all its copies in one event', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  put(game, 0, 'Agent Maria Hill');
  put(game, 0, 'Brave Brawler');
  const events = game.players[0].stats.tokenEvents ?? 0;
  cast(game, 0, 'Multiversal Incursion');
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, events + 1);
});

test('Ms. Marvel leaving does not take away another effect’s lack of a maximum hand size', () => {
  const game = newGame('Island');
  const marvel = put(game, 0, 'Ms. Marvel, Kamala Khan');
  game.power(marvel);
  assert.equal(game.maxHand(0), Infinity);
  game.players[0].noMax = game.turn;
  game.power(marvel);
  game.destroy(marvel);
  settle(game);
  game.power(put(game, 0, 'Agent Maria Hill'));
  assert.equal(game.maxHand(0), Infinity);
  game.players[1].noMax = undefined;
  assert.equal(game.maxHand(1), 7);
});

test('activated abilities with a cost of {N}, {T} show only their effect as the ability’s text', () => {
  for (const [name, has] of [
    ['Echo, Perceptive Prodigy', 'Copy target'],
    ['Shuri, Wakandan Inventor', 'becomes a copy'],
    ['Tony Stark // The Invincible Iron Man', 'Look at'],
    ['Arnim Zola, Bio-Fanatic', 'Create'],
  ]) {
    const activated = def(name).activated.find((each: any) => each.text.includes(has))!;
    assert.match(activated.modes[0].text, /^[A-Z]/, name);
  }
});

test('Swordsman and Baron Strucker have a creature connive even when it has left the battlefield', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Swordsman, Sharp Scoundrel');
  const bearer = put(game, 0, 'Red Room Recruit');
  put(game, 0, 'Stolen Stark Tech', { attachTo: bearer.id });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bearer.id] });
  until(game, x => x.stack.length === 1 && !x.trigQ.length, 'the attack trigger');
  game.destroy(bearer);
  const library = game.players[0].library.length;
  settle(game);
  assert.equal(game.players[0].library.length, library - 1, 'the equipped creature connived as it last existed');

  const other = newGame('Swamp');
  put(other, 0, 'Baron Strucker, HYDRA Overlord');
  const recruit = put(other, 0, 'Red Room Recruit');
  other.emit('enters', { perm: recruit, player: 0 });
  until(other, x => x.stack.length === 1 && !x.trigQ.length, 'the Strucker trigger');
  other.destroy(recruit);
  until(other, x => x.pending?.prompt?.startsWith('Have Red Room Recruit connive'), 'the connive offer');
  const before = other.players[0].library.length;
  ok(other, 0, { type: 'choose', ids: ['yes'] });
  settle(other);
  assert.equal(other.players[0].library.length, before - 1);
});

test('Moonstone and Thunderbolts Conspiracy lose track of a card that left the graveyard and came back', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Moonstone, Harsh Mistress');
  const shock = game.newCard('Shock', 0);
  game.players[0].hand.push(shock);
  game.discardCards(0, [shock]);
  game.take(shock);
  game.players[0].graveyard.push(shock);
  until(game, x => x.pending?.prompt?.startsWith('Exile') || (!x.stack.length && !x.trigQ.length), 'the trigger');
  assert.equal(!!game.pending?.prompt?.startsWith('Exile'), false, 'it is a new object in the graveyard');
  const bolt = game.newCard('Shock', 0);
  game.players[0].hand.push(bolt);
  game.discardCards(0, [bolt]);
  until(game, x => x.pending?.prompt?.startsWith('Exile'), 'the exile offer');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(game.players[0].exile.includes(bolt), true);

  const other = newGame('Swamp');
  put(other, 0, 'Thunderbolts Conspiracy');
  const first = put(other, 0, 'Red Room Recruit');
  other.destroy(first);
  other.take(first.card);
  other.players[0].graveyard.push(first.card);
  settle(other);
  assert.equal(named(other, 'Red Room Recruit').length, 0, 'the card that came back is not returned');
  const second = put(other, 0, 'Red Room Recruit');
  other.destroy(second);
  settle(other);
  const [back] = named(other, 'Red Room Recruit');
  assert.equal(back.counters.finality, 1);
  assert.equal(other.subtypes(back).includes('Hero'), true);
});

test('Death to Our Enemies divides its 7 damage between two different targets', () => {
  const game = newGame('Mountain');
  const plan = put(game, 0, 'Death to Our Enemies');
  const thing = put(game, 1, 'The Thing, Ben Grimm');
  plan.counters.plan = 3;
  game.putCounters(plan, 'plan', 1);
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  rejected(
    game,
    0,
    { type: 'choose_targets', mode: 0, targets: [thing.id, thing.id], divide: [4, 3] },
    'illegal_target',
  );
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [thing.id, 'P1'], divide: [4, 3] });
  const { life } = game.players[1];
  settle(game);
  assert.equal(game.players[1].life, life - 3);
});

test("Evil's Thrall keeps a creature until the end of your next turn, then the earlier control effect applies", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  put(game, 0, 'Fin Fang Foom');
  const cub = put(game, 1, 'Bear Cub');
  // Its owner already holds it by an effect with a duration, so the steal is layered over that one.
  game.controlFor(cub, 1, () => false);
  const start = game.turn;
  cast(game, 0, "Evil's Thrall", { targets: [cub.id] });
  settle(game);
  assert.equal(cub.ctrl, 0);
  until(game, x => x.turn === start + 2 && x.step === 'main1', 'your next turn');
  assert.equal(cub.ctrl, 0, 'still yours during your next turn');
  until(game, x => x.turn === start + 3, "the opponent's turn after that");
  assert.equal(cub.ctrl, 1, 'back once your next turn ends');
});

test('Iron Fist, Jessica Jones and Loki use their power as they last existed once they have left', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const fist = put(game, 0, 'Iron Fist, Living Weapon');
  cast(game, 0, 'Team Tactics', { targets: [fist.id] });
  settle(game);
  ok(game, 0, {
    type: 'activate',
    permanent: fist.id,
    ability: abilityAt(game, fist, 'deals damage'),
    targets: ['P1'],
  });
  game.destroy(fist);
  settle(game);
  assert.equal(game.players[1].life, 18);

  const jessica = put(game, 0, 'Jessica Jones, Private Eye');
  ok(game, 0, { type: 'activate', permanent: jessica.id, ability: abilityAt(game, jessica, 'Exile the top') });
  game.destroy(jessica);
  settle(game);
  assert.equal(game.players[0].exile.length, 2);

  const loki = put(game, 0, 'Loki Laufeyson');
  ok(game, 0, { type: 'activate', permanent: loki.id, ability: abilityAt(game, loki, 'When you next') });
  game.destroy(loki);
  settle(game);
  cast(game, 0, 'Shock', { targets: ['P1'] });
  toTargets(game);
  aimAt(game, ['P1']);
  settle(game);
  assert.equal(game.players[1].life, 14, 'Shock and its copy');
});

test("Red Hulk's reflexive trigger has its own text and deals damage after he has left", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const hulk = put(game, 0, 'Red Hulk');
  cast(game, 0, 'Shock', { targets: [hulk.id] });
  toTargets(game);
  assert.match(game.pending.data.modes[0].text, /^When you do, /);
  aimAt(game, ['P1']);
  game.destroy(hulk);
  settle(game);
  assert.equal(game.players[1].life, 19);
});

test('Jessica Jones, Loki and Misty Knight show only the effect as their ability text', () => {
  for (const name of ['Jessica Jones, Private Eye', 'Loki Laufeyson', 'Misty Knight, Hero for Hire']) {
    const [activated] = def(name).activated;
    assert.equal(activated.modes[0].text, activated.text.slice(activated.text.indexOf(': ') + 2), name);
  }
});

test('Hulkling still grows when the bigger creature has left before his trigger resolves', () => {
  const game = newGame('Forest');
  const hulkling = put(game, 0, 'Hulkling, Burgeoning Bruiser');
  const big = game.enter(makeCard(game, 0, 'Pet Avengers'), 0);
  game.destroy(big);
  settle(game);
  assert.equal(hulkling.counters['+1/+1'], 1);
});

test('Powerful Broker gives a targeted player another poison counter', () => {
  const game = newGame('Forest');
  const broker = put(game, 0, 'Powerful Broker');
  game.players[1].poison = 2;
  ok(game, 0, { type: 'activate', permanent: broker.id, ability: abilityAt(game, broker, '{T}'), targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].poison, 3);
});

test('Avengers: Under Siege chapter III makes all its Treasures in one event', () => {
  const game = newGame('Swamp');
  const saga = put(game, 0, 'Avengers: Under Siege');
  put(game, 0, 'Serpent Specialist');
  put(game, 0, 'Mister Hyde, Monster Within');
  let calls = 0;
  const original = game.createTokens.bind(game);
  game.createTokens = (...args: any[]) => {
    calls += 1;
    return original(...args);
  };
  saga.counters.lore = 2;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 2);
  assert.equal(calls, 1);
});

test('Rick Jones mills as many cards as the engine says a mill of four is', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const rick = put(game, 0, 'Rick Jones, Destined Sidekick');
  put(game, 1, 'The Water Crystal');
  ok(game, 0, { type: 'activate', permanent: rick.id, ability: abilityAt(game, rick, 'Mill four') });
  settle(game);
  assert.equal(game.players[0].graveyard.length, 8, 'The Water Crystal adds four to an opponent’s mill');
});

test('Thanos destroys every creature of the chosen quality at once, so one that watches deaths sees the others die', () => {
  const game = newGame('Plains');
  for (const land of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    lands(game, 0, land, 1);
  }
  put(game, 0, 'Arc Reactor');
  const thanos = put(game, 0, 'Thanos, the Mad Titan');
  put(game, 1, 'Gowron, Eager for Battle');
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'activate', permanent: thanos.id, ability: abilityAt(game, thanos, 'Power-up') });
  until(game, x => x.pending?.kind === 'choose', 'odd or even');
  answer(game, ['even']);
  until(game, x => !x.trigQ.length && !x.pending, 'the triggers on the stack');
  assert.equal(named(game, 'Bear Cub').length, 0);
  assert.equal(game.stack.filter((item: any) => item.name.startsWith('Gowron')).length, 2);
  assert.equal(thanos.counters['+1/+1'], 2);
});

test('Wolverine hit by wither keeps the -1/-1 counters and no marked damage', () => {
  const game = newGame('Mountain');
  const wolverine = put(game, 0, 'Wolverine, Fierce Fighter');
  const cub = put(game, 1, 'Bear Cub', { kws: ['wither'] });
  game.damagePerm(wolverine, 2, new Set(), 1);
  game.damagePerm(wolverine, 3, game.kws(cub), 1, cub);
  settle(game);
  assert.equal(wolverine.counters['-1/-1'], 3);
  assert.equal(wolverine.damage, 0, 'the earlier 2 damage was healed and the wither damage is counters');
  assert.equal(game.battlefield.includes(wolverine), true);
});

test("Castle Doom's colored mana pays for artifact spells but not for abilities of artifacts", () => {
  const game = newGame('Plains');
  put(game, 0, 'Castle Doom');
  const red = { generic: 0, pips: [['R']] };
  assert.notEqual(game.plan(0, red, 0, [], 'hand artifact spell'), null);
  assert.equal(game.plan(0, red, 0, [], 'hand creature spell'), null);
  assert.equal(game.plan(0, red, 0, [], 'artifact ability source:artifact source:Equipment kind:equip'), null);
});

test('Viv Vision draws for her attack trigger by the power she last had when she has left', () => {
  const game = newGame('Island');
  const viv = put(game, 0, 'Viv Vision, Teen Synthezoid');
  viv.counters['+1/+1'] = 2;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [viv.id] });
  until(game, x => x.stack.length > 0, 'the attack trigger');
  const before = game.players[0].hand.length;
  game.destroy(viv);
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the trigger to resolve');
  assert.equal(game.players[0].hand.length, before + 1);
});

test('a conditional dual land always taps for colorless mana', () => {
  const game = newGame('Island');
  const [fortress] = lands(game, 0, 'Dark Fortress', 1);
  fortress.used.entered = game.turn - 2;
  assert.ok(game.plan(0, { generic: 0, pips: [['C']] }), 'its first ability has no condition');
  assert.equal(game.plan(0, { generic: 0, pips: [['R']] }), null);
});

test('War Machine pumps by the power it last had when it has left before its trigger resolves', () => {
  const game = newGame('Mountain');
  const machine = put(game, 0, 'War Machine, Legacy of Iron');
  machine.counters['+1/+1'] = 2;
  const cub = put(game, 0, 'Bear Cub');
  toTargets(game);
  aimAt(game, [cub.id]);
  game.destroy(machine);
  settle(game);
  assert.equal(game.power(cub), game.defOf(cub).power + 3);
});

test('Super Speed gives first strike to the creature it enchanted even if it is gone first', () => {
  const game = newGame('Mountain');
  const cub = put(game, 0, 'Bear Cub');
  const aura = game.enter(game.newCard('Super Speed', 0), 0, { attachTo: cub.id });
  game.destroy(aura);
  settle(game);
  assert.equal(game.kws(cub).has('first strike'), true);
});

test('Super Strength gives the enchanted creature ward {1}', () => {
  const game = newGame('Forest');
  const cub = put(game, 0, 'Bear Cub');
  put(game, 0, 'Super Strength', { attachTo: cub.id });
  assert.deepEqual(game.ward(cub), [{ n: 1 }]);
});

test("Super-Skrull's Wall is colorless", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const skrull = put(game, 0, 'Super-Skrull');
  ok(game, 0, { type: 'activate', permanent: skrull.id, ability: abilityAt(game, skrull, 'Wall') });
  settle(game);
  const wall = game.battlefield.find((permanent: any) => permanent.token);
  assert.equal(game.defOf(wall).name, 'Wall');
  assert.deepEqual(game.defOf(wall).colors, []);
});

test('Project Deathlok Soldier stays in exile when it leaves the graveyard in response', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const card = makeCard(game, 0, 'Project Deathlok Soldier');
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0 });
  game.move(card, 'exile');
  settle(game);
  assert.equal(game.players[0].hand.includes(card), false);
  assert.equal(game.players[0].exile.includes(card), true);
});

test("Surveillance Room's filter ability is a mana ability", () => {
  const game = newGame('Plains');
  const room = put(game, 0, 'Surveillance Room');
  put(game, 0, 'Plains');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(room.tapped, true);
});

test('Whiplash drains for the Equipment that was attached to him when he has left before his trigger resolves', () => {
  const game = newGame('Plains');
  const whiplash = put(game, 0, 'Whiplash, Vengeful Engineer');
  put(game, 0, 'Iron Man Armor', { attachTo: whiplash.id });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [whiplash.id] });
  until(game, x => x.stack.some((item: any) => item.source === whiplash.id), 'his attack trigger');
  game.destroy(whiplash);
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(game.players[0].life, 21);
});

test('Speedball may leave a target that is no longer legal and still choose another for the rest', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const speedball = put(game, 1, 'Speedball, New Warrior');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: [speedball.id] });
  const item = game.stack.find((entry: any) => entry.kind === 'spell');
  speedball.mods.push({ p: 0, t: 0, kws: ['shroud'] });
  until(game, x => x.pending?.kind === 'targets', 'the choice of new targets');
  ok(game, 1, { type: 'choose_targets', targets: [speedball.id] });
  assert.deepEqual(item.targets, [speedball.id]);
});

test('Construct a Cosmic Cube is sacrificed at its seventh plan counter and gives control of the next turn', () => {
  const game = newGame('Swamp', 'Swamp');
  const plan = put(game, 0, 'Construct a Cosmic Cube');
  plan.counters.plan = 6;
  game.draw(0, 1);
  settle(game);
  assert.equal(plan.counters.plan, 6, 'the first card drawn in the turn does nothing');
  game.draw(0, 1);
  settle(game);
  assert.equal(named(game, 'Villain').length, 1);
  assert.equal(game.battlefield.includes(plan), false);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the opponent's turn");
  assert.deepEqual(game.puppet, { of: 1, by: 0 });
});
