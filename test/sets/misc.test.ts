import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  castPaid,
  combat,
  hand,
  lands,
  makeCard,
  newGame,
  ok,
  put,
  rejected,
  resolveAll,
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of the other Standard cards, each driven through the engine the way a player
// would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const stats = (game: any, permanent: any) => [game.power(permanent), game.toughness(permanent)];
const toBlockers = (game: any, attackers: any[]) => {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: attackers.map(attacker => attacker.id) });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
};
const block = (blocker: any, attacker: any) => ({
  type: 'declare_blockers',
  blocks: [{ blocker: blocker.id, attacker: attacker.id }],
});

test('Gingerbrute can be blocked only by creatures with haste once its ability resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const brute = put(game, 0, 'Gingerbrute');
  const bear = put(game, 1, 'Bear Cub');
  const hasty = put(game, 1, 'Gingerbrute');
  ok(game, 0, { type: 'activate', permanent: brute.id, ability: 1 });
  settle(game);
  toBlockers(game, [brute]);
  rejected(game, 1, block(bear, brute), 'illegal_block');
  ok(game, 1, block(hasty, brute));
});

test('skulk reads power as it is now', () => {
  const game = newGame('Island');
  const prodigy = put(game, 0, 'Ingenious Prodigy');
  game.putCounters(prodigy, '+1/+1', 1);
  const bear = put(game, 1, 'Bear Cub');
  const brute = put(game, 1, 'Gingerbrute');
  toBlockers(game, [prodigy]);
  rejected(game, 1, block(bear, prodigy), 'illegal_block');
  ok(game, 1, block(brute, prodigy));
});

test('Ingenious Prodigy trades a +1/+1 counter for a card in its upkeep only while it has one', () => {
  const game = newGame('Island');
  const prodigy = put(game, 0, 'Ingenious Prodigy');
  game.putCounters(prodigy, '+1/+1', 1);
  game.players[0].hand.length = 0;
  const handSize = () => game.players[0].hand.length;
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the upkeep question');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.turn === 3 && x.step === 'main1', 'the main phase');
  assert.equal(prodigy.counters['+1/+1'], 0);
  assert.equal(handSize(), 2, 'one card for the counter and one for the draw step');
  until(game, x => x.turn === 5 && x.step === 'main1', 'the next turn');
  assert.equal(handSize(), 3, 'without a counter there is no trigger');
});

test('Eriette stops enchanted creatures attacking its controller and drains for each Aura', () => {
  const game = newGame('Plains');
  put(game, 1, 'Eriette of the Charmed Apple');
  const bear = put(game, 0, 'Bear Cub');
  const free = put(game, 0, 'Bear Cub');
  put(game, 1, 'Pacifism', { attachTo: free.id });
  put(game, 1, 'Alien Symbiosis', { attachTo: bear.id });
  const plain = put(game, 0, 'Bear Cub');
  assert.deepEqual(stats(game, bear), [3, 3]);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  rejected(game, 0, { type: 'declare_attackers', attackers: [free.id] });
  ok(game, 0, { type: 'declare_attackers', attackers: [plain.id] });
  until(game, x => x.turn === 2 && x.step === 'cleanup', "the opponent's end step");
  assert.deepEqual(
    [game.players[0].life, game.players[1].life],
    [18, 20],
    'two Auras drain 2 after the attack dealt 2',
  );
});

test('Restless Spire has first strike only during its controller turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  const spire = put(game, 0, 'Restless Spire');
  ok(game, 0, { type: 'activate', permanent: spire.id, ability: game.abilities(spire).length - 1 });
  settle(game);
  assert.equal(game.isCreature(spire), true);
  assert.deepEqual(game.colorsOf(spire), ['U', 'R']);
  assert.equal(game.kws(spire).has('first strike'), true);
  game.active = 1;
  assert.equal(game.kws(spire).has('first strike'), false);
  game.active = 0;
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.isCreature(spire), false);
});

test('Chimil keeps its controller spells from being countered', () => {
  const game = newGame('Island', 'Island');
  put(game, 0, 'Chimil, the Inner Sun');
  lands(game, 0, 'Forest', 2);
  lands(game, 1, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  const spell = game.stack[0];
  game.exec({ op: 'counter', id: spell.id }, { ctrl: 1 });
  assert.ok(game.stack.includes(spell), 'the spell stays on the stack');
});

test('Alien Symbiosis is cast from the graveyard by discarding a card as well', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const bear = put(game, 0, 'Bear Cub');
  const card = makeCard(game, 0, 'Alien Symbiosis');
  game.players[0].graveyard.push(card);
  game.players[0].hand.length = 0;
  rejected(game, 0, { type: 'cast', card: card.id, targets: [bear.id] });
  const discard = hand(game, 0, 'Forest');
  ok(game, 0, { type: 'cast', card: card.id, targets: [bear.id] });
  until(game, x => !x.pending, 'the discard');
  settle(game);
  assert.ok(game.players[0].graveyard.includes(discard));
  assert.ok(game.subtypes(bear).includes('Symbiote'));
  assert.equal(game.kws(bear).has('menace'), true);
});

test("Troyan's mana pays only for spells with mana value 5 or more or with {X}", () => {
  const game = newGame('Forest');
  const troyan = put(game, 0, 'Troyan, Gutsy Explorer');
  ok(game, 0, { type: 'activate', permanent: troyan.id, ability: 1 });
  assert.equal(game.players[0].pool.length, 2);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Goose Mother').id, x: 0 });
  settle(game);
  // Mana value 8 with no {X}: six Plains and Troyan's two mana pay for it.
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  lands(game, 0, 'Plains', 6);
  ok(game, 0, { type: 'activate', permanent: troyan.id, ability: 1 });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Moonshaker Cavalry').id });
});

test('The Clone Saga copies the next creature spell without legendary, then draws for a named creature', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 4);
  const saga = put(game, 0, 'The Clone Saga');
  saga.counters.lore = 1;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jazal Goldmane').id });
  settle(game);
  const jazals = named(game, 'Jazal Goldmane');
  assert.equal(jazals.length, 2, 'the legend rule leaves the copy alone');
  assert.equal(jazals.filter((permanent: any) => game.isLegendary(permanent)).length, 1);
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'name', 'the name question');
  ok(game, 0, { type: 'name_card', name: 'Bear Cub' });
  settle(game);
  const bear = put(game, 0, 'Bear Cub');
  const before = game.players[0].hand.length;
  combat(game, [bear]);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Imprisoned in the Moon makes a creature a colorless land that taps for {C}', () => {
  const game = newGame('Island');
  const bear = put(game, 1, 'Bear Cub');
  put(game, 0, 'Imprisoned in the Moon', { attachTo: bear.id });
  assert.equal(game.isCreature(bear), false);
  assert.equal(game.hasType(bear, 'land'), true);
  assert.deepEqual(game.colorsOf(bear), []);
  assert.deepEqual(game.subtypes(bear), []);
  const forest = put(game, 1, 'Forest');
  put(game, 0, 'Imprisoned in the Moon', { attachTo: forest.id });
  assert.deepEqual(game.subtypes(forest), ['Forest']);
});

test('Bolt Bend moves the single target of a spell to another legal one and costs {3} less with a big creature', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Mountain', 1);
  game.putCounters(put(game, 0, 'Bear Cub'), '+1/+1', 2);
  const first = put(game, 1, 'Bear Cub');
  const second = put(game, 1, 'Bear Cub');
  const pacifism = hand(game, 0, 'Pacifism');
  ok(game, 0, { type: 'cast', card: pacifism.id, targets: [first.id] });
  const aura = game.stack[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bolt Bend').id, targets: [aura.id] });
  until(game, x => x.pending?.kind === 'choose', 'the new target');
  assert.ok(!game.pending.options.some((option: any) => option.id === first.id), 'the old target is not offered');
  ok(game, 0, { type: 'choose', ids: [second.id] });
  settle(game);
  const [placed] = named(game, 'Pacifism');
  assert.equal(placed.attached, second.id);
});

test('Muldrotha lets each permanent type be cast from the graveyard once a turn, the type chosen for a card with two', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Muldrotha, the Gravetide');
  const { graveyard } = game.players[0];
  const brute = makeCard(game, 0, 'Gingerbrute');
  const otherBrute = makeCard(game, 0, 'Gingerbrute');
  const bear = makeCard(game, 0, 'Bear Cub');
  const forest = makeCard(game, 0, 'Forest');
  graveyard.push(brute, otherBrute, bear, forest);
  ok(game, 0, { type: 'cast', card: brute.id });
  until(game, x => x.pending?.kind === 'choose', 'the type question');
  ok(game, 0, { type: 'choose', ids: ['artifact'] });
  settle(game);
  ok(game, 0, { type: 'cast', card: otherBrute.id });
  assert.equal(game.pending, null, 'only the creature permission is left, so nothing is asked');
  settle(game);
  rejected(game, 0, { type: 'cast', card: bear.id });
  ok(game, 0, { type: 'play_land', card: forest.id });
});

test('Secluded Courtyard adds any color for creature spells and creature abilities of the chosen type', () => {
  const game = newGame('Forest');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Secluded Courtyard').id });
  ok(game, 0, { type: 'choose', ids: ['Elf'] });
  assert.ok(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'hand spell creature Elf'));
  assert.ok(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'ability source:creature source:Elf'));
  assert.equal(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'hand spell sorcery Elf'), null, 'a creature spell');
  assert.equal(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'ability source:artifact source:Elf'), null);
  assert.equal(game.plan(0, { generic: 0, pips: ['G'] }, 0, [], 'hand spell creature Goblin'), null);
});

test("Elusive Otter can't be blocked by smaller creatures, and Grove's Bounty divides X counters", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const otter = put(game, 0, "Elusive Otter // Grove's Bounty");
  const bears = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  const card = hand(game, 0, "Elusive Otter // Grove's Bounty");
  const cast = { type: 'cast', card: card.id, face: "Grove's Bounty", x: 3 };
  rejected(game, 0, { ...cast, targets: [bears[0].id, bears[1].id, null], divide: [1, 1, 0] });
  ok(game, 0, { ...cast, targets: [bears[0].id, bears[1].id, null], divide: [2, 1, 0] });
  resolveAll(game);
  assert.deepEqual(
    bears.map(bear => bear.counters['+1/+1'] ?? 0),
    [2, 1],
  );
  otter.counters['+1/+1'] = 1; // a 3/3 with the prowess from the Bounty
  const small = put(game, 1, 'Bear Cub');
  assert.match(game.blockProblem(small, otter) ?? '', /can't block/);
  const large = put(game, 1, 'Bear Cub');
  large.counters['+1/+1'] = 1;
  assert.equal(game.blockProblem(large, otter), null);
});

test('Massacre Girl’s creatures have wither, and she draws when an opponent’s creature dies with toughness below 1', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Massacre Girl, Known Killer');
  const [small, big] = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const drawn = game.players[0].hand.length;
  game.destroy(big);
  small.counters['-1/-1'] = 2;
  game.advance();
  settle(game);
  assert.equal(game.players[0].hand.length, drawn + 1, 'one card, for the creature that died of its counters');
  assert.ok(game.kws(named(game, 'Massacre Girl, Known Killer')[0]).has('wither'));
});

test('Fumigate destroys every creature at once, so one that watches deaths sees the others die', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  put(game, 1, 'Gowron, Eager for Battle');
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fumigate').id });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  assert.equal(game.players[0].life, 23);
  assert.equal(game.stack.filter((item: any) => item.name.startsWith('Gowron')).length, 2);
});

test('Maelstrom Pulse destroys the permanents of that name together and goes by the name they have now', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Forest', 1);
  const bee = put(game, 1, 'Great Fierce Bee');
  put(game, 1, 'Great Fierce Bee');
  const bear = put(game, 1, 'Bear Cub');
  const chameleon = game.enter(makeCard(game, 1, 'Chameleon, Master of Disguise'), 1, {
    copyOf: bear,
    except: { name: 'Chameleon, Master of Disguise' },
    asked: true,
  });
  game.trigQ.length = 0;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Maelstrom Pulse').id, targets: [bee.id] });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  assert.equal(named(game, 'Great Fierce Bee').length, 0);
  assert.equal(
    game.stack.filter((item: any) => item.name.startsWith('Great Fierce Bee')).length,
    2,
    'each saw the other die',
  );
  settle(game);
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Maelstrom Pulse').id, targets: [bear.id] });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  assert.ok(game.here(chameleon), 'a copy with another name is not destroyed');
});

test('Threefold Thunderhulk makes tokens equal to its power as it last existed once it has left', () => {
  const game = newGame('Plains');
  const banner = put(game, 0, 'Patchwork Banner');
  const hulk = put(game, 0, 'Threefold Thunderhulk');
  hulk.counters['+1/+1'] = 3;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  banner.note = 'Gnome';
  ok(game, 0, { type: 'declare_attackers', attackers: [hulk.id] });
  game.destroy(hulk);
  game.destroy(banner);
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 4);
});

test("Windcrag Siege's Mardu mode has an attack-with-total-power-8 trigger trigger again", () => {
  const game = newGame('Plains');
  const siege = put(game, 0, 'Windcrag Siege');
  const officer = put(game, 0, 'Tactical Officer');
  const big = put(game, 0, 'Bear Cub');
  big.counters['+1/+1'] = 8;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  siege.note = 'Mardu';
  ok(game, 0, { type: 'declare_attackers', attackers: [big.id] });
  settle(game);
  assert.equal(officer.counters['+1/+1'], 2);
});

test('Prowler connives even when it has left before the trigger resolves', () => {
  const game = newGame('Swamp');
  const prowler = put(game, 0, 'Prowler, Clawed Thief');
  game.enter(makeCard(game, 0, 'Superior Foes of Spider-Man'), 0, { asked: true });
  game.destroy(prowler);
  const before = game.players[0].hand.length;
  settle(game);
  assert.equal(game.players[0].hand.length, before, 'drew one and discarded one');
  assert.equal(game.players[0].graveyard.length, 2, 'Prowler and the discarded card');
});

test('Eaten Alive sacrifices the creature it is cast with', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  put(game, 0, 'Bear Cub');
  const target = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Eaten Alive').id, targets: [target.id] });
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Aftermath Analyst returns every land, asking each one that makes a choice as it enters in turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const analyst = put(game, 0, 'Aftermath Analyst');
  game.players[0].graveyard.push(makeCard(game, 0, 'Secluded Courtyard'), makeCard(game, 0, 'Secluded Courtyard'));
  game.players[0].graveyard.push(makeCard(game, 0, 'Forest'));
  ok(game, 0, { type: 'activate', permanent: analyst.id, ability: 0 });
  settle(game);
  const courtyards = named(game, 'Secluded Courtyard');
  assert.equal(courtyards.length, 2);
  assert.ok(courtyards.every((permanent: any) => permanent.tapped && permanent.note));
  assert.deepEqual(
    game.players[0].graveyard.map((card: any) => card.name),
    ['Aftermath Analyst'],
  );
});

test('Daily Bugle Reporters puts its counters on two different creatures', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Daily Bugle Reporters').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets of the enters trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, bear.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, null] });
  settle(game);
  assert.equal(bear.counters['+1/+1'], 1);
});

test("Doc Ock's Henchmen connives even when it has left before the trigger resolves", () => {
  const game = newGame('Island');
  const henchmen = put(game, 0, "Doc Ock's Henchmen");
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [henchmen.id] });
  game.destroy(henchmen);
  const sizes = () => [game.players[0].hand.length, game.players[0].graveyard.length];
  const [held, buried] = sizes();
  settle(game);
  assert.deepEqual(sizes(), [held, buried + 1], 'drew one and discarded one');
});

test('Scout the City offers only the milled cards that reached the graveyard', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Forest', 2);
  put(game, 1, 'Rest in Peace');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Scout the City').id, mode: 0 });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  assert.equal(game.pending, null, 'the exiled Plains are not offered');
  assert.equal(game.players[0].exile.filter((card: any) => card.name === 'Plains').length, 3);
});

test("Rhino's Rampage reads the excess from the damage that was dealt", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  put(game, 0, 'Tomik, Izzet Sparkmage');
  const bear = put(game, 0, 'Bear Cub');
  const victim = put(game, 1, 'Bear Cub');
  victim.counters['+1/+1'] = 1;
  const closet = put(game, 1, 'Costume Closet');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Rhino's Rampage").id, targets: [bear.id, victim.id] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [closet.id] });
  settle(game);
  assert.equal(game.here(closet), false, 'Tomik made the 3 damage 4, one past lethal');
});

test('The Goose Mother makes its Food in one event and has one attack trigger', () => {
  const game = newGame('Forest');
  const goose = game.enter(makeCard(game, 0, 'The Goose Mother'), 0, {
    asked: true,
    cast: { by: 0, from: 'hand', x: 3 },
  });
  settle(game);
  assert.equal(named(game, 'Food').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  goose.sick = false;
  ok(game, 0, { type: 'declare_attackers', attackers: [goose.id] });
  assert.equal(game.trigQ.length + game.stack.length, 1);
});

test('Rite of Replication, Goldvein Hydra and Rapacious Dragon make their tokens in one event', () => {
  const rite = newGame('Island');
  lands(rite, 0, 'Island', 9);
  const bear = put(rite, 1, 'Bear Cub');
  ok(rite, 0, { type: 'cast', card: hand(rite, 0, 'Rite of Replication').id, targets: [bear.id], kicked: true });
  settle(rite);
  assert.equal(named(rite, 'Bear Cub').filter((permanent: any) => permanent.ctrl === 0).length, 5);
  assert.equal(rite.players[0].stats.tokenEvents, 1);

  const hydra = newGame('Forest');
  const body = put(hydra, 0, 'Goldvein Hydra');
  body.counters['+1/+1'] = 2;
  put(hydra, 0, 'Angelic Destiny', { attachTo: body.id });
  hydra.destroy(body);
  settle(hydra);
  const treasures = named(hydra, 'Treasure');
  assert.equal(treasures.length, 6, 'its power as it last existed, with the Aura that has left since');
  assert.ok(treasures.every((permanent: any) => permanent.tapped));
  assert.equal(hydra.players[0].stats.tokenEvents, 1);

  const dragon = newGame('Mountain');
  dragon.enter(makeCard(dragon, 0, 'Rapacious Dragon'), 0, { asked: true });
  settle(dragon);
  assert.equal(named(dragon, 'Treasure').length, 2);
  assert.equal(dragon.players[0].stats.tokenEvents, 1);
});

test('Expel the Interlopers destroys the creatures at once, so one that watches deaths sees the others die', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  put(game, 1, 'Gowron, Eager for Battle');
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Expel the Interlopers').id });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  ok(game, 0, { type: 'choose', ids: ['0'] });
  assert.equal(game.stack.filter((item: any) => item.name.startsWith('Gowron')).length, 2);
});

test("Steel Hellkite's ability destroys at once, even after the Hellkite has left", () => {
  const game = newGame('Plains');
  const kite = put(game, 0, 'Steel Hellkite');
  combat(game, [kite]);
  const mine = put(game, 0, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  lands(game, 0, 'Plains', 2);
  ok(game, 0, { type: 'activate', permanent: kite.id, ability: 1, x: 2 });
  game.destroy(kite);
  settle(game);
  assert.deepEqual(named(game, 'Bear Cub'), [mine], 'only the damaged player loses permanents');
});

test('Deadly Brew sacrifices the creatures it takes', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Forest', 1);
  put(game, 0, 'Bear Cub');
  put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deadly Brew').id });
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 0);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(game.players[1].stats.sacrificed, 1);
});

test('Claim Jumper repeats its search when the first one was declined', () => {
  const game = newGame('Plains');
  lands(game, 1, 'Plains', 3);
  game.enter(makeCard(game, 0, 'Claim Jumper'), 0, { asked: true });
  until(game, x => x.pending?.kind === 'choose', 'the first search question');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  until(game, x => x.pending?.kind === 'choose', 'the second search question');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'choose', 'the Plains to find');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(game.lands(0).length, 1);
});

test('Make Your Move asks for power 4 or greater only of creatures', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const boots = put(game, 1, 'Swiftfoot Boots');
  const bear = put(game, 1, 'Bear Cub');
  const card = hand(game, 0, 'Make Your Move');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [bear.id] });
  ok(game, 0, { type: 'cast', card: card.id, targets: [boots.id] });
  settle(game);
  assert.ok(!game.battlefield.includes(boots), 'the Equipment is destroyed');
});

test('Prophetic Prism makes mana without using the stack', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const prism = put(game, 0, 'Prophetic Prism');
  castPaid(game, 0, 'Savannah Lions');
  assert.equal(prism.tapped, true, 'the Island paid {1} and the Prism made the white mana');
});

test('Robotics Mastery makes two Robot artifact creature tokens', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Robotics Mastery').id, targets: [bear.id] });
  settle(game);
  const robots = named(game, 'Robot');
  assert.equal(robots.length, 2);
  assert.ok(robots.every((robot: any) => game.hasType(robot, 'artifact') && game.isCreature(robot)));
  assert.ok(robots.every((robot: any) => game.kws(robot).has('flying')));
});

test('Sheltered by Ghosts gives the enchanted creature ward {2}', () => {
  const game = newGame('Plains');
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Sheltered by Ghosts', { attachTo: bear.id });
  assert.deepEqual(game.ward(bear), [{ n: 2 }]);
  assert.ok(game.kws(bear).has('lifelink'));
});
