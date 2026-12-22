import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../../src/cards.ts';
import { CANT_SACRIFICE } from '../../src/engine/types.ts';
import { voidActive } from '../../src/mechanics/void.ts';
import { namedToken } from '../../src/sets/shared/index.ts';
import {
  chooseTargets,
  combat,
  grant,
  hand,
  inZone,
  lands,
  newGame,
  ok,
  put,
  rejected,
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of Edge of Eternities, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));

test('a warped creature is exiled at the end step and can be cast from exile on a later turn', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 4);
  const knight = hand(game, 0, 'Knight Luminary');
  assert.equal(voidActive(game), false);
  ok(game, 0, { type: 'cast', card: knight.id, face: 'Knight Luminary (warp)' });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped).length, 2);
  assert.equal(voidActive(game), true, 'a spell was warped this turn');
  settle(game);
  assert.equal(named(game, 'Knight Luminary').length, 1);
  assert.equal(named(game, 'Human Soldier').length, 1, 'its enters ability works when warped');
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length, 'the end step');
  assert.equal(named(game, 'Knight Luminary').length, 0);
  assert.equal(inZone(game, 0, 'exile', 'Knight Luminary'), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(voidActive(game), false);
  rejected(game, 0, { type: 'cast', card: knight.id, face: 'Knight Luminary (warp)' });
  ok(game, 0, { type: 'cast', card: knight.id });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped).length, 4);
  settle(game);
  until(game, x => x.turn === 4, 'the turn after');
  assert.equal(named(game, 'Knight Luminary').length, 1, 'cast for its mana cost, it stays');
});

test('void sees a nonland permanent leave the battlefield, and not a land', () => {
  const game = newGame('Plains', 'Plains');
  const [land] = lands(game, 0, 'Plains', 1);
  const drone = put(game, 0, 'Dockworker Drone');
  game.leave(land, 'graveyard');
  assert.equal(voidActive(game), false);
  game.leave(drone, 'graveyard');
  assert.equal(voidActive(game), true);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.equal(voidActive(game), false);
});

test('Scout for Survivors takes different cards with total mana value 3 or less', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 3);
  const bury = (name: string) => {
    const buried = game.newCard(name, 0);
    game.players[0].graveyard.push(buried);
    return buried.id;
  };
  const [drone, security, knight] = [bury('Dockworker Drone'), bury('Starport Security'), bury('Knight Luminary')];
  const scout = hand(game, 0, 'Scout for Survivors');
  rejected(game, 0, { type: 'cast', card: scout.id, targets: [drone, drone] }, 'illegal_target');
  rejected(game, 0, { type: 'cast', card: scout.id, targets: [drone, knight] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: scout.id, targets: [drone, security] });
  settle(game);
  const [back] = named(game, 'Starport Security');
  assert.equal(back.counters['+1/+1'], 1);
  assert.equal(named(game, 'Dockworker Drone')[0].counters['+1/+1'], 2, "its own counter and the spell's");
});

test('Starport Security costs {2} less with a +1/+1 counter around', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 2);
  const guard = put(game, 0, 'Starport Security');
  const other = put(game, 1, 'Starport Security');
  const tapAbility = () => game.legal(0).activate.filter((option: any) => option.permanent === guard.id);
  assert.equal(tapAbility().length, 0, 'two lands do not pay {3}{W}');
  game.putCounters(guard, '+1/+1', 1);
  const [option] = tapAbility();
  assert.ok(option);
  ok(game, 0, { type: 'activate', permanent: guard.id, ability: option.ability, targets: [other.id] });
  settle(game);
  assert.equal(other.tapped, true);
});

test('Pinnacle Starcage holds small permanents and turns them into Robots', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 11);
  const drone = put(game, 1, 'Dockworker Drone');
  put(game, 1, 'Human Soldier 1/1 W', { token: true });
  const big = put(game, 1, 'Dawnstrike Vanguard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pinnacle Starcage').id });
  settle(game);
  assert.equal(game.battlefield.includes(drone), false);
  assert.equal(game.battlefield.includes(big), true);
  assert.equal(inZone(game, 1, 'exile', 'Dockworker Drone'), true);
  const [cage] = named(game, 'Pinnacle Starcage');
  ok(game, 0, { type: 'activate', permanent: cage.id, ability: abilityAt(game, cage, 'Robot') });
  settle(game);
  assert.equal(inZone(game, 1, 'graveyard', 'Dockworker Drone'), true);
  assert.equal(
    game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Robot') && permanent.token).length,
    1,
    'one card went to a graveyard; the token was never a card',
  );
  assert.equal(named(game, 'Pinnacle Starcage').length, 0);
});

const stationWith = (game: any, craft: any, crew: any) => {
  ok(game, 0, {
    type: 'activate',
    permanent: craft.id,
    ability: abilityAt(game, craft, 'Station'),
    targets: [crew.id],
  });
  settle(game);
};
const tokens = (game: any, subtype: string, ctrl = 0) =>
  game.battlefield.filter(
    (permanent: any) => permanent.token && permanent.ctrl === ctrl && game.subtypes(permanent).includes(subtype),
  );

test('a Spacecraft gains its abilities as charge counters reach each threshold', () => {
  const game = newGame('Plains', 'Plains');
  const frigate = put(game, 0, 'Lumen-Class Frigate');
  const small = put(game, 0, 'Brightspear Zealot');
  const big = put(game, 0, 'Bygone Colossus');
  assert.equal(game.power(small), 2);
  stationWith(game, frigate, small);
  assert.equal(frigate.counters.charge, 2);
  assert.equal(game.power(big), 10, 'at 2+ its other creatures get +1/+1');
  assert.equal(game.isCreature(frigate), false);
  stationWith(game, frigate, big);
  assert.equal(frigate.counters.charge, 12);
  assert.equal(game.isCreature(frigate), true);
  assert.equal(game.kws(frigate).has('lifelink'), true);
  assert.equal(game.power(small), 3, 'the earlier ability still works at the higher threshold');
});

test('a Planet stations without becoming a creature and unlocks its ability at 12', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  const world = put(game, 0, 'Kavaron, Memorial World');
  const giant = put(game, 0, 'Bygone Colossus');
  const make = () =>
    game.legal(0).activate.filter((option: any) => option.permanent === world.id && /Robot/.test(option.text));
  assert.equal(make().length, 0);
  stationWith(game, world, giant);
  assert.equal(world.counters.charge, 9);
  assert.equal(make().length, 0);
  world.counters.charge = 12;
  assert.equal(game.isCreature(world), false);
  const [option] = make();
  assert.ok(option);
  ok(game, 0, { type: 'activate', permanent: world.id, ability: option.ability });
  settle(game);
  assert.equal(tokens(game, 'Robot').length, 1);
  assert.equal(game.lands(0).length, 2, 'a land was sacrificed for it');
  assert.equal(game.kws(giant).has('haste'), true);
});

test('a Lander token fetches a basic land tapped', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Sami's Curiosity").id });
  settle(game);
  const [lander] = tokens(game, 'Lander');
  assert.ok(lander);
  assert.equal(game.players[0].life, 22);
  ok(game, 0, { type: 'activate', permanent: lander.id, ability: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(game.lands(0).length, 4);
  assert.equal(tokens(game, 'Lander').length, 0);
});

test('void makes Tragic Trajectory and Plasma Bolt stronger only after something left', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Mountain', 2);
  const first = put(game, 1, 'Bygone Colossus');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tragic Trajectory').id, targets: [first.id] });
  settle(game);
  assert.equal(game.toughness(first), 7);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Plasma Bolt').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  game.leave(put(game, 0, 'Dockworker Drone'), 'exile');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Plasma Bolt').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 15);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tragic Trajectory').id, targets: [first.id] });
  settle(game);
  assert.equal(game.battlefield.includes(first), false);
});

test('second-spell abilities count spells, and Cosmogrand Zenith offers both modes', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 4);
  const zenith = put(game, 0, 'Cosmogrand Zenith');
  const zealot = put(game, 0, 'Brightspear Zealot');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dual-Sun Technique').id, targets: [zealot.id] });
  settle(game);
  assert.equal(game.power(zealot), 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dual-Sun Technique').id, targets: [zenith.id] });
  until(game, x => x.pending?.kind === 'targets', 'the mode choice');
  ok(game, 0, { type: 'choose_targets', mode: 1, targets: [] });
  settle(game);
  assert.equal(zealot.counters['+1/+1'], 1);
  assert.equal(game.power(zealot), 5, 'a counter and +2/+0 for two spells');
  assert.equal(tokens(game, 'Soldier').length, 0);
});

test('Starfield Vocalist doubles a trigger caused by a permanent entering', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 3);
  put(game, 0, 'Starfield Vocalist');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Galactic Wayfarer').id });
  settle(game);
  assert.equal(tokens(game, 'Lander').length, 2);
});

test('Sothera exiles for each death and gives one creature back when a player has none', () => {
  const game = newGame('Swamp', 'Swamp');
  const sothera = put(game, 0, 'Sothera, the Supervoid');
  const mine = put(game, 0, 'Dockworker Drone');
  put(game, 1, 'Bygone Colossus');
  game.leave(mine, 'graveyard');
  settle(game);
  assert.equal(inZone(game, 1, 'exile', 'Bygone Colossus'), true);
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(game.battlefield.includes(sothera), false);
  const [giant] = named(game, 'Bygone Colossus');
  assert.equal(giant.ctrl, 0);
  assert.equal(giant.counters['+1/+1'], 2);
});

test('Survey Mechan costs less for each differently named land', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 5);
  lands(game, 0, 'Plains', 3);
  const mechan = put(game, 0, 'Survey Mechan');
  const options = game.legal(0).activate.filter((option: any) => option.permanent === mechan.id);
  assert.equal(options.length, 1, 'eight lands pay {8}, the price with two land names');
  ok(game, 0, { type: 'activate', permanent: mechan.id, ability: options[0].ability, targets: ['P1', 'P0'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].life, 23);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped).length, 8);
});

test('Tannuk draws on the second resolution each turn only', () => {
  const game = newGame('Forest', 'Forest');
  put(game, 0, 'Tannuk, Memorial Ensign');
  const before = game.players[0].hand.length;
  for (let i = 0; i < 3; i += 1) {
    game.enter(game.newCard('Forest', 0), 0);
    settle(game);
  }
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Divert Disaster counters unless {2} is paid, and a payment makes a Lander', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 14);
  lands(game, 1, 'Island', 4);
  const duel = (answer: string) => {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cerebral Download').id });
    ok(game, 0, { type: 'pass' });
    ok(game, 1, { type: 'cast', card: hand(game, 1, 'Divert Disaster').id, targets: [game.stack[0].id] });
    until(game, x => x.pending?.kind === 'choose', 'the choice to pay');
    ok(game, 0, { type: 'choose', ids: [answer] });
    settle(game);
  };
  duel('pay');
  assert.equal(inZone(game, 0, 'graveyard', 'Cerebral Download'), true, 'it resolved');
  assert.equal(game.players[0].hand.length, 10, 'seven cards and three drawn');
  assert.equal(tokens(game, 'Lander', 1).length, 1);
  duel('decline');
  assert.equal(game.players[0].hand.length, 10, 'countered: nothing more is drawn');
  assert.equal(tokens(game, 'Lander', 1).length, 1);
});

test('Kav Landseeker keeps its Lander through this turn and loses it at the end of the next one', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Kav Landseeker').id });
  settle(game);
  assert.equal(tokens(game, 'Lander').length, 1);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(tokens(game, 'Lander').length, 1);
  until(game, x => x.turn === 4, 'the turn after');
  assert.equal(tokens(game, 'Lander').length, 0);
});

test('Bioengineered Future counts lands that entered this turn', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 3);
  put(game, 0, 'Bioengineered Future');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Galactic Wayfarer').id });
  settle(game);
  assert.equal(named(game, 'Galactic Wayfarer')[0].counters['+1/+1'], 3);
});

test('Alpharael wards with a random discard and halves life only with void', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 1, 'Swamp', 2);
  const cleric = put(game, 0, 'Alpharael, Stonechosen');
  ok(game, 0, { type: 'pass' });
  hand(game, 1, 'Swamp');
  const size = game.players[1].hand.length;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Depressurize').id, targets: [cleric.id] });
  until(game, x => x.pending?.kind === 'choose', 'the ward payment');
  ok(game, 1, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(game.players[1].hand.length, size - 1);
  assert.equal(game.power(cleric), 0);
  assert.equal(game.battlefield.includes(cleric), false, 'a power of 0 or less after -3/-0 destroys it');
});

test('Full Bore gives trample and haste only to a creature that was warped', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 4);
  const plain = put(game, 0, 'Red Tiger Mechan');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Red Tiger Mechan').id, face: 'Red Tiger Mechan (warp)' });
  settle(game);
  const warped = named(game, 'Red Tiger Mechan').find((permanent: any) => permanent !== plain);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Full Bore').id, targets: [plain.id] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Full Bore').id, targets: [warped.id] });
  settle(game);
  assert.equal(game.kws(plain).has('trample'), false);
  assert.equal(game.kws(warped).has('trample'), true);
  assert.deepEqual([game.power(warped), game.toughness(warped)], [6, 5]);
});

test('Quantum Riddler adds one to a draw only while its controller has one or fewer cards in hand', () => {
  const game = newGame();
  put(game, 0, 'Quantum Riddler');
  const me = game.players[0];
  me.hand.splice(1);
  game.draw(0, 1);
  assert.equal(me.hand.length, 3, 'one card in hand: two drawn');
  game.draw(0, 2);
  assert.equal(me.hand.length, 5, 'three cards in hand: no extra card');
  me.hand.length = 0;
  game.draw(0, 2);
  assert.equal(me.hand.length, 3, 'an empty hand: three drawn');
  game.players[1].hand.length = 0;
  game.draw(1, 1);
  assert.equal(game.players[1].hand.length, 1, 'the opponent is unaffected');
});

test('Gene Pollinator taps itself and another untapped permanent for one mana of any colour', () => {
  const game = newGame();
  const pollinator = put(game, 0, 'Gene Pollinator');
  const index = abilityAt(game, pollinator, '{T}');
  rejected(game, 0, { type: 'activate', permanent: pollinator.id, ability: index }, 'cannot_pay');
  const [forest] = lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'activate', permanent: pollinator.id, ability: index });
  until(game, x => !x.pending, 'the tap cost to be paid');
  assert.equal(game.stack.length, 0, 'a mana ability does not use the stack');
  assert.equal(forest.tapped, true);
  assert.equal(pollinator.tapped, true);
  assert.deepEqual(game.players[0].pool, [['W', 'U', 'B', 'R', 'G']]);
});

test('Biotech Specialist makes a Lander and deals 2 damage when its controller sacrifices an artifact', () => {
  const game = newGame();
  game.enter(game.newCard('Biotech Specialist', 0), 0);
  settle(game);
  const [lander] = named(game, 'Lander');
  assert.ok(lander, 'its enters ability creates a Lander');
  game.sacrifice(lander);
  settle(game);
  assert.equal(game.players[1].life, 18);
  game.sacrifice(put(game, 0, 'Gene Pollinator'));
  settle(game);
  assert.equal(game.players[1].life, 16, 'an artifact creature is an artifact');
  game.sacrifice(put(game, 0, 'Quantum Riddler'));
  game.sacrifice(put(game, 1, 'Gene Pollinator'));
  settle(game);
  assert.equal(game.players[1].life, 16, 'a nonartifact, or an artifact the opponent sacrifices, does nothing');
});

test('Frenzied Baloth keeps creature spells from being countered and combat damage from being prevented', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 2);
  const baloth = put(game, 0, 'Frenzied Baloth');
  const counter = () =>
    game.exec({ op: 'counter', id: game.stack.at(-1).id }, { ctrl: 1, targets: [], kws: new Set() });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Gene Pollinator').id, holdPriority: true });
  counter();
  assert.equal(game.stack.length, 1, 'a creature spell cannot be countered');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Giant Growth').id, targets: [baloth.id], holdPriority: true });
  counter();
  assert.equal(game.stack.length, 1, 'an instant can');
  settle(game);
  game.players[1].stats.prevent = 1;
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 20, 'noncombat damage is still prevented');
  combat(game, [baloth]);
  assert.equal(game.players[1].life, 17, 'combat damage is not');
});

const bury = (game: any, playerIndex: number, name: string) => {
  const buried = game.newCard(name, playerIndex);
  game.players[playerIndex].graveyard.push(buried);
  return buried;
};
const answer = (game: any, ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const optionsOf = (game: any, permanent: any) =>
  game.legal(0).activate.filter((option: any) => option.permanent === permanent.id);

test('the Drone token can block only creatures with flying, and Desculpting Blast makes one for an attacker', () => {
  const game = newGame('Island', 'Island');
  lands(game, 1, 'Island', 4);
  const attacker = put(game, 0, 'Bygone Colossus');
  const flier = put(game, 0, 'Astelli Reclaimer');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [attacker.id, flier.id] });
  until(game, x => !x.pending && x.prio === 1, 'priority after attackers');
  const blast = hand(game, 1, 'Desculpting Blast');
  ok(game, 1, { type: 'cast', card: blast.id, targets: [attacker.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  const [drone] = tokens(game, 'Drone', 1);
  assert.ok(drone, 'the target was attacking');
  assert.equal(inZone(game, 0, 'hand', 'Bygone Colossus'), true);
  assert.equal(game.kws(drone).has('flying'), true);
  rejected(game, 1, {
    type: 'declare_blockers',
    blocks: [{ blocker: drone.id, attacker: put(game, 0, 'Brightspear Zealot').id }],
  });
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: drone.id, attacker: flier.id }] });
  settle(game);
  const second = put(game, 0, 'Brightspear Zealot');
  until(game, x => !x.pending && x.prio === 1, 'priority for the second spell');
  const drones = tokens(game, 'Drone', 1).length;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Desculpting Blast').id, targets: [second.id] });
  settle(game);
  assert.equal(inZone(game, 0, 'hand', 'Brightspear Zealot'), true);
  assert.equal(tokens(game, 'Drone', 1).length, drones, 'no Drone for a permanent that was not attacking');
  const shown = [
    def('Desculpting Blast').modes![0].text,
    def('Pinnacle Emissary').triggers[0].modes[0].text,
    def('Station Monitor').triggers[0].modes[0].text,
  ];
  for (const text of shown) {
    assert.equal(text.includes('~'), false, 'the Drone refers to itself, not to the card');
  }
});

test('Astelli Reclaimer returns a card with mana value up to the mana spent to cast it', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 3);
  bury(game, 0, 'Thaumaton Torpedo');
  bury(game, 0, 'The Endstone');
  bury(game, 0, 'Brightspear Zealot');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Astelli Reclaimer').id, face: 'Astelli Reclaimer (warp)' });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  const [slot] = game.pending.data.modes[0].targets;
  assert.deepEqual(
    slot.candidates.map((id: string) => game.players[0].graveyard.find((card: any) => card.id === id).name),
    ['Thaumaton Torpedo'],
    'three mana was spent; a creature card is not a legal target',
  );
  settle(game);
  assert.equal(named(game, 'Thaumaton Torpedo').length, 1);
});

test('Astelli Reclaimer leaves the creatures tapped for convoke out of the mana spent to cast it', () => {
  const game = newGame('Plains', 'Plains');
  namedToken('Convoke Giver', {
    types: ['artifact'],
    h: {
      convoke: (_game, source, playerIndex, spellDef) =>
        playerIndex === source.ctrl && spellDef.types.includes('creature'),
    },
  });
  put(game, 0, 'Convoke Giver', { token: true });
  lands(game, 0, 'Plains', 3);
  put(game, 0, 'Brightspear Zealot');
  put(game, 0, 'Brightspear Zealot');
  bury(game, 0, 'Thaumaton Torpedo');
  bury(game, 0, 'The Eternity Elevator');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Astelli Reclaimer').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  const [slot] = game.pending.data.modes[0].targets;
  assert.deepEqual(
    slot.candidates.map((id: string) => game.players[0].graveyard.find((card: any) => card.id === id).name),
    ['Thaumaton Torpedo'],
    'two creatures convoked, so X is 3',
  );
});

test('Lightstall Inquisitor lets the opponent play the exiled card for {1} more, and a land enters tapped', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 1);
  const land = hand(game, 1, 'Plains');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lightstall Inquisitor').id });
  until(game, x => x.pending?.player === 1, 'the opponent exiling a card');
  answer(game, [land.id]);
  settle(game);
  assert.equal(inZone(game, 1, 'exile', 'Plains'), true);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  ok(game, 1, { type: 'play_land', card: land.id });
  const [played] = game.battlefield.filter((permanent: any) => permanent.card === land);
  assert.equal(played.tapped, true);
  const zealot = game.newCard('Brightspear Zealot', 1);
  game.players[1].exile.push(zealot);
  game.grant(zealot, { by: 1, zone: 'exile', more: 1, tapped: true });
  lands(game, 1, 'Plains', 2);
  rejected(game, 1, { type: 'cast', card: zealot.id }, 'insufficient_mana');
});

test('Mechan Shieldmate attacks only once an artifact entered under its controller this turn', () => {
  const game = newGame('Island', 'Island');
  const wall = put(game, 0, 'Mechan Shieldmate');
  game.turnLog.entered.length = 0;
  assert.equal(game.kws(wall).has("can attack as though it didn't have defender"), false);
  put(game, 1, 'Thaumaton Torpedo');
  assert.equal(game.kws(wall).has("can attack as though it didn't have defender"), false, "an opponent's artifact");
  put(game, 0, 'Thaumaton Torpedo');
  combat(game, [wall]);
  assert.equal(game.players[1].life, 17);
});

test("Mm'menon casts artifacts from the top of the library, and its artifacts' mana is not for spells from hand", () => {
  const game = newGame('Island', 'Island');
  put(game, 0, "Mm'menon, the Right Hand");
  const torpedo = game.newCard('Thaumaton Torpedo', 0);
  game.players[0].library.unshift(torpedo);
  assert.equal(game.view(0).players[0].libraryTop, 'Thaumaton Torpedo');
  put(game, 0, 'Thaumaton Torpedo');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Thaumaton Torpedo').id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: torpedo.id });
  settle(game);
  assert.equal(named(game, 'Thaumaton Torpedo').length, 2);
});

test('Timeline Culler is warped from the graveyard for {B} and 2 life, and is exiled at the end step', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 1);
  const culler = bury(game, 0, 'Timeline Culler');
  const [option] = game.legal(0).cast.filter((entry: any) => entry.card === culler.id);
  assert.equal(option.castAs, 'Timeline Culler (warp)');
  ok(game, 0, { type: 'cast', card: culler.id });
  assert.equal(game.players[0].life, 18);
  settle(game);
  assert.equal(named(game, 'Timeline Culler').length, 1);
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length, 'the end step');
  assert.equal(inZone(game, 0, 'exile', 'Timeline Culler'), true);
});

test('Xu-Ifit returns a creature card as a Skeleton with no abilities', () => {
  const game = newGame('Swamp', 'Swamp');
  const healer = put(game, 0, 'Xu-Ifit, Osteoharmonist');
  const returned = bury(game, 0, 'Astelli Reclaimer');
  bury(game, 0, 'Thaumaton Torpedo');
  ok(game, 0, { type: 'activate', permanent: healer.id, ability: 0, targets: [returned.id] });
  settle(game);
  const [angel] = named(game, 'Astelli Reclaimer');
  assert.ok(angel);
  assert.equal(game.subtypes(angel).includes('Skeleton'), true);
  assert.equal(game.kws(angel).has('flying'), false);
  assert.equal(game.trigQ.length + game.stack.length, 0, 'its enters ability does not trigger');
});

test('Devastating Onslaught makes X hasty copies that are sacrificed at the end step', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 5);
  const zealot = put(game, 0, 'Brightspear Zealot');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Devastating Onslaught').id, targets: [zealot.id], x: 2 });
  settle(game);
  const copies = named(game, 'Brightspear Zealot').filter((permanent: any) => permanent.token);
  assert.equal(copies.length, 2);
  assert.equal(game.kws(copies[0]).has('haste'), true);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(named(game, 'Brightspear Zealot').length, 1);
});

test('Kavaron Harrier may pay {2} for an attacking Robot that is sacrificed at end of combat', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  const harrier = put(game, 0, 'Kavaron Harrier');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [harrier.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  answer(game, ['yes']);
  const [robot] = tokens(game, 'Robot');
  assert.ok(robot);
  assert.equal(robot.tapped, true);
  assert.equal(
    game.combat.attackers.some((attack: any) => attack.id === robot.id),
    true,
  );
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 16);
  assert.equal(tokens(game, 'Robot').length, 0);
});

test("Kavaron Harrier's Robot may attack a planeswalker its controller chooses", () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  const harrier = put(game, 0, 'Kavaron Harrier');
  const walker = put(game, 1, 'Tezzeret, Cruel Captain');
  walker.counters.loyalty = 4;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [harrier.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  answer(game, ['yes']);
  until(game, x => x.pending?.kind === 'choose', 'what the Robot attacks');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    ['P1', walker.id],
  );
  answer(game, [walker.id]);
  const [robot] = tokens(game, 'Robot');
  assert.equal(game.combat.attackers.find((attack: any) => attack.id === robot.id).target, walker.id);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(walker.counters.loyalty, 2);
  assert.equal(game.players[1].life, 18);
});

test('Possibility Technician lets its controller play the exiled card only while they control a Kavu', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 3);
  const top = game.newCard('Plasma Bolt', 0);
  game.players[0].library.unshift(top);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Possibility Technician').id });
  settle(game);
  assert.equal(inZone(game, 0, 'exile', 'Plasma Bolt'), true);
  const castable = () => game.legal(0).cast.some((entry: any) => entry.card === top.id);
  lands(game, 0, 'Mountain', 1);
  assert.equal(castable(), true);
  game.leave(named(game, 'Possibility Technician')[0], 'graveyard');
  assert.equal(castable(), false);
});

test("Meltstrider's Resolve fights as it enters and lets only one creature block", () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 1);
  const colossus = put(game, 0, 'Bygone Colossus');
  const victim = put(game, 1, 'Brightspear Zealot');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Meltstrider's Resolve").id, targets: [colossus.id] });
  settle(game);
  assert.equal(game.battlefield.includes(victim), false);
  assert.equal(game.toughness(colossus), 11);
  const [first, second] = [put(game, 1, 'Brightspear Zealot'), put(game, 1, 'Brightspear Zealot')];
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [colossus.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(game, 1, {
    type: 'declare_blockers',
    blocks: [
      { blocker: first.id, attacker: colossus.id },
      { blocker: second.id, attacker: colossus.id },
    ],
  });
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: first.id, attacker: colossus.id }] });
});

test('Terrasymbiosis draws for counters its controller puts, only once each turn', () => {
  const game = newGame('Forest', 'Forest');
  put(game, 0, 'Terrasymbiosis');
  const zealot = put(game, 0, 'Brightspear Zealot');
  const before = game.players[0].hand.length;
  game.putCounters(zealot, '+1/+1', 2, false, 1);
  settle(game);
  assert.equal(game.players[0].hand.length, before, "the opponent's counters do not count");
  game.exec({ op: 'counters', n: 2, t: 0 }, { ctrl: 0, targets: [zealot.id], kws: new Set() });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
  game.exec({ op: 'counters', n: 1, t: 0 }, { ctrl: 0, targets: [zealot.id], kws: new Set() });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, 'only once each turn');
});

test('Dyadrine enters with a counter for each mana spent and trades two counters for a card and a Robot', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 2);
  lands(game, 0, 'Plains', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dyadrine, Synthesis Amalgam').id, x: 2 });
  settle(game);
  const [dyadrine] = named(game, 'Dyadrine, Synthesis Amalgam');
  assert.equal(dyadrine.counters['+1/+1'], 4);
  const other = put(game, 0, 'Brightspear Zealot');
  game.putCounters(other, '+1/+1', 1);
  dyadrine.sick = false;
  const cards = game.players[0].hand.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [dyadrine.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  answer(game, ['yes']);
  if (game.pending) {
    answer(game, [dyadrine.id, other.id]);
  }
  assert.equal(dyadrine.counters['+1/+1'], 3);
  assert.equal(other.counters['+1/+1'], 0);
  assert.equal(game.players[0].hand.length, cards + 1);
  assert.equal(tokens(game, 'Robot').length, 1);
});

test('Ragost makes artifacts Foods with a life ability, and untaps at an end step after life was gained', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 3);
  const ragost = put(game, 0, 'Ragost, Deft Gastronaut');
  const torpedo = put(game, 0, 'Thaumaton Torpedo');
  const theirs = put(game, 1, 'Thaumaton Torpedo');
  assert.equal(game.subtypes(torpedo).includes('Food'), true);
  assert.equal(game.subtypes(theirs).includes('Food'), false);
  ok(game, 0, { type: 'activate', permanent: torpedo.id, ability: abilityAt(game, torpedo, 'gain 3 life') });
  settle(game);
  assert.equal(game.players[0].life, 23);
  const food = put(game, 0, 'Thaumaton Torpedo');
  ok(game, 0, { type: 'activate', permanent: ragost.id, ability: abilityAt(game, ragost, 'Sacrifice a Food') });
  until(game, x => !x.stack.length && !x.trigQ.length, 'the ability');
  if (game.pending) {
    answer(game, [food.id]);
  }
  settle(game);
  assert.equal(game.players[1].life, 17);
  assert.equal(ragost.tapped, true);
  until(game, x => x.step === 'cleanup' || x.turn === 2, 'the end step');
  assert.equal(ragost.tapped, false);
});

test('The Endstone draws for lands and spells and sets life to 10 at its end step', () => {
  const game = newGame('Plains', 'Plains');
  put(game, 0, 'The Endstone');
  lands(game, 0, 'Plains', 1);
  const cards = game.players[0].hand.length;
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Plains').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lightstall Inquisitor').id });
  settle(game);
  assert.equal(game.players[0].hand.length, cards + 2, 'the two cards played were added to the hand first');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.players[0].life, 10);
});

test('The Eternity Elevator adds X mana of one chosen colour at 20 charge counters', () => {
  const game = newGame('Plains', 'Plains');
  const elevator = put(game, 0, 'The Eternity Elevator');
  const big = optionsOf(game, elevator).filter((option: any) => option.text.includes('any one color'));
  assert.equal(big.length, 0);
  assert.ok(game.plan(0, { generic: 3, pips: [] }), 'its {C}{C}{C} pays for three, all from one tap');
  elevator.counters.charge = 21;
  const [option] = optionsOf(game, elevator).filter((entry: any) => entry.text.includes('any one color'));
  ok(game, 0, { type: 'activate', permanent: elevator.id, ability: option.ability, mode: 2 });
  assert.deepEqual(
    game.players[0].pool,
    Array.from({ length: 21 }, () => ['B']),
  );
});

test('Thaumaton Torpedo costs {3} less after a Spacecraft attacked', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 3);
  const torpedo = put(game, 0, 'Thaumaton Torpedo');
  const target = put(game, 1, 'Brightspear Zealot');
  assert.equal(optionsOf(game, torpedo).length, 0);
  game.turnLog.attacks.push({
    player: 0,
    perm: 'p0',
    card: torpedo.card,
    types: ['artifact', 'Spacecraft'],
    target: 1,
  });
  ok(game, 0, { type: 'activate', permanent: torpedo.id, ability: 0, targets: [target.id] });
  settle(game);
  assert.equal(game.battlefield.includes(target), false);
});

test('Virulent Silencer poisons for nontoken artifact creatures only', () => {
  const game = newGame('Plains', 'Plains');
  put(game, 0, 'Virulent Silencer');
  const robot = put(game, 0, 'Pinnacle Emissary');
  const token = put(game, 0, 'Pinnacle Emissary', { token: true });
  const human = put(game, 0, 'Brightspear Zealot');
  combat(game, [robot, token, human]);
  assert.equal(game.players[1].poison, 2);
});

test('Adagia copies an artifact as a legendary token, and Evendo and Uthros add mana for what they count', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 4);
  const adagia = put(game, 0, 'Adagia, Windswept Bastion');
  const torpedo = put(game, 0, 'Thaumaton Torpedo');
  adagia.counters.charge = 12;
  const [copy] = optionsOf(game, adagia).filter((option: any) => option.text.includes('copy'));
  ok(game, 0, { type: 'activate', permanent: adagia.id, ability: copy.ability, targets: [torpedo.id] });
  settle(game);
  const [made] = named(game, 'Thaumaton Torpedo').filter((permanent: any) => permanent.token);
  assert.equal(game.isLegendary(made), true);
  assert.equal(game.isLegendary(torpedo), false);
  const uthros = put(game, 0, 'Uthros, Titanic Godcore');
  lands(game, 0, 'Island', 1);
  uthros.counters.charge = 12;
  const [many] = optionsOf(game, uthros).filter((option: any) => option.text.includes('for each'));
  ok(game, 0, { type: 'activate', permanent: uthros.id, ability: many.ability });
  assert.equal(game.players[0].pool.length, 2, 'two artifacts');
  const evendo = put(game, 0, 'Evendo, Waking Haven');
  lands(game, 0, 'Forest', 1);
  evendo.counters.charge = 12;
  put(game, 0, 'Brightspear Zealot');
  const [green] = optionsOf(game, evendo).filter((option: any) => option.text.includes('for each'));
  ok(game, 0, { type: 'activate', permanent: evendo.id, ability: green.ability });
  assert.equal(game.players[0].pool.filter((unit: any) => unit.includes('G')).length, 1);
});

// ------------------------------------------------------------------ mana for artifacts, and what paid for a spell

test('Steelswarm Operator taps for {U} for artifact spells or {U}{U} for abilities of artifacts', () => {
  const game = newGame('Island');
  put(game, 0, 'Steelswarm Operator');
  assert.ok(game.plan(0, { generic: 0, pips: ['U'] }, 0, [], 'hand spell artifact'));
  assert.equal(game.plan(0, { generic: 0, pips: ['U', 'U'] }, 0, [], 'hand spell artifact'), null);
  assert.ok(game.plan(0, { generic: 0, pips: ['U', 'U'] }, 0, [], 'artifact ability source:artifact'));
  assert.equal(game.plan(0, { generic: 0, pips: ['U'] }, 0, [], 'ability source:creature'), null);
});

test('Unravel counters a spell and draws when less mana was spent than its mana value, as with convoke', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Island', 3);
  const [swamp] = lands(game, 0, 'Swamp', 1);
  const target = put(game, 1, 'Steelswarm Operator');
  const crew = [0, 1, 2].map(() => put(game, 0, 'Steelswarm Operator'));
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Vote Out').id,
    targets: [target.id],
    mana: [swamp.id, ...crew.map((creature: any) => creature.id)],
  });
  const [vote] = game.stack;
  assert.equal(vote.spent.length, 1, 'three creatures convoked and one Swamp paid');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unravel').id, targets: [vote.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'a card was drawn');
  assert.ok(game.here(target), 'Vote Out was countered');
});

test('Weftwalking lets the first spell each player casts during their own turn be cast free', () => {
  const game = newGame('Island');
  put(game, 0, 'Weftwalking');
  const first = hand(game, 0, 'Lightning Strike');
  const second = hand(game, 0, 'Lightning Strike');
  const free = game.view(0).decision.cast.find((entry: any) => entry.card === first.id);
  ok(game, 0, { type: 'cast', card: first.id, targets: ['P1'], permit: free.permit });
  until(game, x => !x.stack.length, 'the spell to resolve');
  assert.equal(
    game.view(0).decision.cast.some((entry: any) => entry.card === second.id),
    false,
  );
});

test('Tannuk gives red creature cards in hand warp, and Close Encounter may choose the warped card in exile', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  put(game, 0, 'Tannuk, Steadfast Second');
  const boar = hand(game, 0, 'Quaketusk Boar');
  const option = game.legal(0).cast.find((entry: any) => entry.card === boar.id && entry.face);
  assert.equal(option.face, 'Quaketusk Boar (warp)');
  assert.equal(option.cost, '{2}{R}');
  ok(game, 0, { type: 'cast', card: boar.id, face: option.face });
  settle(game);
  until(game, x => x.turn === 2, 'the end step to exile it');
  assert.ok(game.players[0].exile.includes(boar));
  until(game, x => x.turn === 3 && x.step === 'main1', 'your next turn');
  const foe = put(game, 1, 'Quaketusk Boar');
  for (const permanent of game.battlefield) {
    if (permanent.ctrl === 0) {
      permanent.tapped = false;
    }
  }
  game.sacrifice(named(game, 'Tannuk, Steadfast Second')[0]);
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Close Encounter').id, targets: [foe.id] });
  assert.equal(game.pending?.kind, 'choose');
  assert.deepEqual(
    game.pending.options.map((each: any) => each.id),
    [boar.id],
    'no creature on the battlefield, but the warped card in exile',
  );
  answer(game, [boar.id]);
  settle(game);
  assert.equal(game.perm(foe.id), undefined, 'five damage from the warped 5/5');
});

test('Beyond the Quiet exiles everything at once, so a creature leaving with the rest still sees them go', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 5);
  put(game, 0, 'Dour Port-Mage');
  const drone = put(game, 0, 'Dockworker Drone');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Beyond the Quiet').id });
  const held = game.players[0].hand.length;
  settle(game);
  assert.equal(game.battlefield.includes(drone), false);
  assert.equal(game.players[0].hand.length, held + 1, 'Dour Port-Mage left together with the Drone and draws');
});

test('Pinnacle Starcage exiles everything small at once and sacrifices itself', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 11);
  put(game, 0, 'Dour Port-Mage');
  put(game, 0, 'Dockworker Drone');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pinnacle Starcage').id });
  const held = game.players[0].hand.length;
  settle(game);
  assert.equal(game.players[0].hand.length, held + 1, 'Dour Port-Mage left together with the Drone and draws');
  const [cage] = named(game, 'Pinnacle Starcage');
  ok(game, 0, { type: 'activate', permanent: cage.id, ability: abilityAt(game, cage, 'Robot') });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Auxiliary Boosters attaches to its Robot after a question about replacing the token', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 5);
  const drone = put(game, 0, 'Dockworker Drone');
  put(game, 0, 'Moonlit Meditation', { attachTo: drone.id });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Auxiliary Boosters').id });
  until(game, x => x.pending?.kind === 'choose', 'the Moonlit Meditation question');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  const [robot] = tokens(game, 'Robot');
  const [boosters] = named(game, 'Auxiliary Boosters');
  assert.ok(robot);
  assert.equal(boosters.attached, robot.id);
});

test("Tezzeret's 0 does not untap what can't become untapped, and still puts the counter", () => {
  const game = newGame('Plains', 'Plains');
  const tezzeret = put(game, 0, 'Tezzeret, Cruel Captain');
  const drone = put(game, 0, 'Dockworker Drone', { tapped: true, kws: ["can't become untapped"] });
  const before = drone.counters['+1/+1'] ?? 0;
  ok(game, 0, {
    type: 'activate',
    permanent: tezzeret.id,
    ability: abilityAt(game, tezzeret, 'Untap'),
    targets: [drone.id],
  });
  settle(game);
  assert.equal(drone.tapped, true);
  assert.equal(drone.counters['+1/+1'], before + 1);
});

test('Radiant Strike cannot target a creature with protection from white', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 4);
  const guarded = put(game, 1, 'Dockworker Drone', { tapped: true, kws: ['protection from white'] });
  const open = put(game, 1, 'Starport Security', { tapped: true });
  const strike = hand(game, 0, 'Radiant Strike');
  rejected(game, 0, { type: 'cast', card: strike.id, targets: [guarded.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: strike.id, targets: [open.id] });
});

test('Weftblade Enhancer cannot take the same creature for both targets', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 6);
  const body = put(game, 0, 'Emissary Escort');
  const other = put(game, 1, 'Emissary Escort');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Weftblade Enhancer').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [body.id, body.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [body.id, other.id] });
  settle(game);
  assert.equal(body.counters['+1/+1'], 1);
  assert.equal(other.counters['+1/+1'], 1);
});

test('Specimen Freighter cannot take the same creature for both targets', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 6);
  const body = put(game, 1, 'Emissary Escort');
  const other = put(game, 1, 'Emissary Escort');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Specimen Freighter').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [body.id, body.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [body.id, other.id] });
  settle(game);
  assert.equal(named(game, 'Emissary Escort').length, 0);
});

test('Zealous Display removes a stun counter instead of untapping on an opponent turn', () => {
  const game = newGame('Plains', 'Plains');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  lands(game, 0, 'Plains', 3);
  const stunned = put(game, 0, 'Emissary Escort', { tapped: true });
  stunned.counters.stun = 1;
  const free = put(game, 0, 'Emissary Escort', { tapped: true });
  ok(game, 1, { type: 'pass' });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Zealous Display').id });
  settle(game);
  assert.equal(free.tapped, false);
  assert.equal(stunned.tapped, true);
  assert.equal(stunned.counters.stun, 0);
});

test('Cryoshatter destroys the creature even if the Aura left before its trigger resolved', () => {
  const game = newGame('Island', 'Island');
  const victim = put(game, 1, 'Emissary Escort');
  const aura = put(game, 0, 'Cryoshatter', { attachTo: victim.id });
  game.tap(victim, 1);
  game.leave(aura, 'hand');
  settle(game);
  assert.equal(game.battlefield.includes(victim), false);
});

test('Mechanozoa stuns one target once', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 6);
  const target = put(game, 1, 'Emissary Escort');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mechanozoa').id });
  settle(game);
  assert.equal(target.tapped, true);
  assert.equal(target.counters.stun, 1);
});

test('Starfield Vocalist doubles a trigger on creatures entering together', () => {
  const game = newGame('Island', 'Island');
  put(game, 0, 'Starfield Vocalist');
  put(game, 0, 'Satoru, the Infiltrator');
  const before = game.players[0].hand.length;
  game.enter(game.newCard('Emissary Escort', 0), 0);
  game.flushBatches();
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
});

test('Chorale of the Void is sacrificed at the end step without void, which counts as a sacrifice', () => {
  const game = newGame('Swamp', 'Swamp');
  const bearer = put(game, 0, 'Emissary Escort');
  const aura = put(game, 0, 'Chorale of the Void', { attachTo: bearer.id });
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(game.battlefield.includes(aura), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Sothera is sacrificed, and does not return a card that left exile and came back', () => {
  const game = newGame('Swamp', 'Swamp');
  put(game, 0, 'Sothera, the Supervoid');
  const mine = put(game, 0, 'Dockworker Drone');
  put(game, 1, 'Bygone Colossus');
  game.leave(mine, 'graveyard');
  settle(game);
  const exiled = game.players[1].exile.find((card: any) => card.name === 'Bygone Colossus');
  game.move(exiled, 'hand');
  game.move(exiled, 'exile');
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(named(game, 'Bygone Colossus').length, 0, 'it is a new object in exile');
  assert.equal(inZone(game, 1, 'exile', 'Bygone Colossus'), true);
});

test("Faller's Faithful sees damage dealt as -1/-1 counters, so no cards are drawn", () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 3);
  const victim = put(game, 1, 'Emissary Escort');
  game.damagePerm(victim, 1, new Set(['wither']), 0, undefined);
  assert.equal(victim.damage, 0);
  const before = game.players[1].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Faller's Faithful").id });
  chooseTargets(game, [victim.id]);
  settle(game);
  assert.equal(game.battlefield.includes(victim), false);
  assert.equal(game.players[1].hand.length, before);
});

test("Perigee Beckoner's gift returns only the card that died, not one that left the graveyard and came back", () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 7);
  const friend = put(game, 0, 'Emissary Escort');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Perigee Beckoner').id });
  chooseTargets(game, [friend.id]);
  settle(game);
  game.leave(friend, 'graveyard');
  game.move(friend.card, 'hand');
  game.move(friend.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Emissary Escort').length, 0);
  const other = put(game, 0, 'Dockworker Drone');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Perigee Beckoner').id, face: 'Perigee Beckoner (warp)' });
  chooseTargets(game, [other.id]);
  settle(game);
  game.leave(other, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Dockworker Drone')[0]?.tapped, true, 'a card that died returns tapped');
});

test('Zero Point Ballad destroys everything at once, so a creature dying with the rest still sees them die', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 4);
  put(game, 0, 'Garna, Bloodfist of Keld');
  put(game, 0, 'Dockworker Drone');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Zero Point Ballad').id, x: 3 });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length, 0);
  assert.equal(game.players[0].life, 17);
  assert.equal(game.players[1].life, 19, 'Garna died together with the Drone and saw it die');
});

test('Ruinous Rampage exiles the small artifacts at once, so a watcher hears them leave as one event', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 3);
  put(game, 0, 'Dour Port-Mage');
  put(game, 0, 'Dockworker Drone');
  put(game, 0, 'Gene Pollinator');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ruinous Rampage').id, mode: 1 });
  const held = game.players[0].hand.length;
  settle(game);
  assert.equal(named(game, 'Dockworker Drone').length + named(game, 'Gene Pollinator').length, 0);
  assert.equal(game.players[0].hand.length, held + 1, 'one draw for both artifacts leaving together');
});

test('Pain for All has the creature it enchanted deal damage even if the Aura left before its trigger resolved', () => {
  const game = newGame('Mountain', 'Mountain');
  const host = put(game, 0, 'Garna, Bloodfist of Keld');
  const aura = game.enter(game.newCard('Pain for All', 0), 0, { attachTo: host.id });
  chooseTargets(game, ['P1']);
  game.leave(aura, 'hand');
  settle(game);
  assert.equal(game.players[1].life, 16);
});

test('Rust Harvester deals damage equal to its last known power if it left before its ability resolved', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  const harvester = put(game, 0, 'Rust Harvester');
  game.players[0].graveyard.push(game.newCard('Dockworker Drone', 0));
  ok(game, 0, {
    type: 'activate',
    permanent: harvester.id,
    ability: abilityAt(game, harvester, 'Exile an artifact'),
    targets: ['P1'],
  });
  until(game, x => x.stack.length > 0 && !x.pending, 'the ability on the stack');
  game.leave(harvester, 'graveyard');
  settle(game);
  assert.equal(game.players[1].life, 19);
});

test('Lithobraking, Kav Landseeker and Terminal Velocity sacrifice, which counts as a sacrifice', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lithobraking').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of an artifact to sacrifice');
  ok(game, 0, { type: 'choose', ids: [named(game, 'Lander')[0].id] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  game.enter(game.newCard('Kav Landseeker', 0), 0);
  settle(game);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(named(game, 'Lander').length, 1);
  lands(game, 0, 'Mountain', 3);
  const drone = hand(game, 0, 'Dockworker Drone');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Terminal Velocity').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of a card to put onto the battlefield');
  ok(game, 0, { type: 'choose', ids: [drone.id] });
  settle(game);
  assert.equal(game.kws(named(game, 'Dockworker Drone')[0]).has('haste'), true);
  const escort = put(game, 1, 'Emissary Escort');
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(named(game, 'Lander').length + named(game, 'Dockworker Drone').length, 0);
  assert.equal(game.players[0].stats.sacrificed, 2, 'the Lander and the Drone were sacrificed');
  assert.equal(escort.damage, 2, 'the Drone dealt damage equal to its mana value as it left');
});

test('Memorial Vault cannot sacrifice an artifact that cannot be sacrificed', () => {
  const game = newGame('Mountain', 'Mountain');
  const vault = put(game, 0, 'Memorial Vault');
  const drone = put(game, 0, 'Dockworker Drone');
  assert.ok(game.abilities(vault).length, 'the Vault has its ability');
  grant(game, drone, CANT_SACRIFICE);
  rejected(game, 0, { type: 'activate', permanent: vault.id, ability: 0 });
});

test('Larval Scoutlander sacrifices the land or Lander, which counts as a sacrifice', () => {
  const game = newGame('Forest', 'Forest');
  for (let i = 0; i < 3; i += 1) {
    game.players[0].library.push(game.newCard('Forest', 0));
  }
  const lander = put(game, 0, 'Lander', { token: true });
  game.enter(game.newCard('Larval Scoutlander', 0), 0);
  until(game, x => x.pending?.kind === 'choose', 'the offer to sacrifice');
  ok(game, 0, { type: 'choose', ids: [lander.id] });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: game.pending.options.slice(0, 2).map((option: any) => option.id) });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(named(game, 'Forest').length, 2);
});

test('Close Encounter uses the power the chosen creature last had if it has left', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 2);
  const chosen = put(game, 0, 'Galactic Wayfarer');
  const target = put(game, 1, 'Glacier Godmaw');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Close Encounter').id, targets: [target.id] });
  until(game, x => x.pending?.kind === 'choose', 'the creature to choose');
  ok(game, 0, { type: 'choose', ids: [chosen.id] });
  until(game, x => x.stack.length > 0 && !x.pending, 'the spell on the stack');
  chosen.mods.push({ p: 2, t: 0, kws: [] });
  game.leave(chosen, 'graveyard');
  settle(game);
  assert.equal(target.damage, 5, 'its power as it last existed, 3 and 2');
});

test('Famished Worldsire cannot devour a land that cannot be sacrificed', () => {
  const game = newGame('Forest', 'Forest');
  const [kept, eaten] = lands(game, 0, 'Forest', 2);
  grant(game, kept, CANT_SACRIFICE);
  game.enter(game.newCard('Famished Worldsire', 0), 0);
  until(game, x => x.pending?.kind === 'choose', 'the lands to devour');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [eaten.id],
  );
  ok(game, 0, { type: 'choose', ids: [eaten.id] });
  settle(game);
  assert.equal(named(game, 'Famished Worldsire')[0].counters['+1/+1'], 3);
});

test('Biomechan Engineer and Secluded Starforge have each ability once', () => {
  for (const [name, has] of [
    ['Biomechan Engineer', '{8}'],
    ['Secluded Starforge', '{5}'],
  ]) {
    assert.equal(def(name).activated.filter((ability: any) => ability.text.includes(has)).length, 1, name);
  }
});

test('Syr Vondam, Sunstar Exemplar uses the power it had as it left, with an anthem that left with it', () => {
  const game = newGame('Plains', 'Plains');
  const vondam = put(game, 0, 'Syr Vondam, Sunstar Exemplar');
  const leader = put(game, 0, 'Memorial Team Leader');
  vondam.counters['+1/+1'] = 1;
  assert.equal(game.power(vondam), 4);
  game.destroyAll([vondam, leader]);
  assert.ok(game.trigQ.some((queued: any) => queued.trig.modes[0].text.includes('power is 4')));
});

test('Singularity Rupture and Mutinous Massacre destroy their creatures at the same time', () => {
  const rupture = newGame('Swamp', 'Swamp');
  lands(rupture, 0, 'Swamp', 4);
  lands(rupture, 0, 'Island', 2);
  put(rupture, 0, 'Syr Vondam, Sunstar Exemplar');
  put(rupture, 0, 'Chrome Companion');
  ok(rupture, 0, { type: 'cast', card: hand(rupture, 0, 'Singularity Rupture').id, targets: [null, null] });
  settle(rupture);
  assert.equal(rupture.players[0].life, 21, 'Syr Vondam saw the other creature die with it');

  const massacre = newGame('Swamp', 'Swamp');
  lands(massacre, 0, 'Swamp', 4);
  lands(massacre, 0, 'Mountain', 3);
  put(massacre, 0, 'Syr Vondam, Sunstar Exemplar');
  put(massacre, 0, 'Chrome Companion');
  ok(massacre, 0, { type: 'cast', card: hand(massacre, 0, 'Mutinous Massacre').id });
  until(massacre, x => x.pending?.kind === 'choose', 'odd or even');
  ok(massacre, 0, { type: 'choose', ids: ['even'] });
  settle(massacre);
  assert.equal(massacre.players[0].life, 21, 'Syr Vondam saw the other creature die with it');
});

test('Command Bridge is sacrificed when nothing is tapped for it', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 1);
  game.enter(game.newCard('Command Bridge', 0), 0);
  until(game, x => x.pending?.kind === 'choose', 'the permanent to tap');
  ok(game, 0, { type: 'choose', ids: [] });
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(inZone(game, 0, 'graveyard', 'Command Bridge'), true);
});

test('Kavaron and Susur Secundi cannot sacrifice what cannot be sacrificed', () => {
  const game = newGame('Swamp', 'Swamp');
  const kavaron = put(game, 0, 'Kavaron, Memorial World');
  const susur = put(game, 0, 'Susur Secundi, Void Altar');
  kavaron.counters.charge = 12;
  susur.counters.charge = 12;
  for (const permanent of [kavaron, susur, ...lands(game, 0, 'Mountain', 2), ...lands(game, 0, 'Swamp', 2)]) {
    grant(game, permanent, CANT_SACRIFICE);
  }
  grant(game, put(game, 0, 'Chrome Companion'), CANT_SACRIFICE);
  rejected(game, 0, { type: 'activate', permanent: kavaron.id, ability: abilityAt(game, kavaron, 'Sacrifice a land') });
  rejected(game, 0, { type: 'activate', permanent: susur.id, ability: abilityAt(game, susur, 'Pay 2 life') });
});

test('Shattered Wings may destroy an artifact or an enchantment without flying, and a creature only with flying', () => {
  const game = newGame('Forest', 'Forest');
  lands(game, 0, 'Forest', 3);
  const delicacy = put(game, 1, 'Dubious Delicacy');
  const rip = put(game, 1, 'Seam Rip');
  const walker = put(game, 1, 'Eumidian Terrabotanist');
  const wings = hand(game, 0, 'Shattered Wings');
  rejected(game, 0, { type: 'cast', card: wings.id, targets: [walker.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: wings.id, targets: [delicacy.id] });
  settle(game);
  assert.equal(game.battlefield.includes(delicacy), false);
  lands(game, 0, 'Forest', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shattered Wings').id, targets: [rip.id] });
  settle(game);
  assert.equal(game.battlefield.includes(rip), false);
});

test('Hardlight Containment gives the artifact it enchants ward {1}', () => {
  const game = newGame('Plains', 'Plains');
  const host = put(game, 0, 'Dubious Delicacy');
  assert.equal(game.ward(host).length, 0);
  put(game, 0, 'Hardlight Containment', { attachTo: host.id });
  assert.deepEqual(
    game.ward(host).map((each: any) => each.n),
    [1],
  );
});

test('Hemosymbic Mite and Ouroboroid use their last known power once they have left', () => {
  const game = newGame('Forest', 'Forest');
  const mite = put(game, 0, 'Hemosymbic Mite');
  const friend = put(game, 0, 'Hullcarver');
  game.tap(mite);
  chooseTargets(game, [friend.id]);
  until(game, x => x.stack.length === 1, 'the trigger on the stack');
  game.leave(mite, 'graveyard');
  settle(game);
  assert.equal(game.power(friend), 2, 'the Mite had 1 power');

  const growth = newGame('Forest', 'Forest');
  const wurm = put(growth, 0, 'Ouroboroid');
  const other = put(growth, 0, 'Hullcarver');
  until(growth, x => x.stack.length === 1, 'the combat trigger on the stack');
  growth.leave(wurm, 'graveyard');
  settle(growth);
  assert.equal(other.counters['+1/+1'], 1, 'the wurm had 1 power');
});

test('Rescue Skiff returns an Aura card attached to something it can enchant', () => {
  const game = newGame('Plains', 'Plains');
  const host = put(game, 0, 'Dubious Delicacy');
  const aura = game.newCard('Hardlight Containment', 0);
  game.players[0].graveyard.push(aura);
  game.enter(game.newCard('Rescue Skiff', 0), 0);
  chooseTargets(game, [aura.id]);
  until(game, x => x.pending?.kind === 'choose' || (!x.stack.length && !x.trigQ.length), 'what the Aura enchants');
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [host.id] });
  }
  until(game, x => !x.stack.length && !x.trigQ.length && (!x.pending || x.pending.kind === 'targets'), 'the Aura');
  const [containment] = named(game, 'Hardlight Containment');
  assert.equal(containment?.attached, host.id);
});

test('Scout for Survivors returns its targets together', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 3);
  const buried = ['Dockworker Drone', 'Starport Security'].map(name => {
    const card = game.newCard(name, 0);
    game.players[0].graveyard.push(card);
    return card;
  });
  const seen: number[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra: any) => {
    if (on === 'creatureEnters') {
      seen.push(game.battlefield.filter((permanent: any) => buried.includes(permanent.card)).length);
    }
    emit(on, event, extra);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Scout for Survivors').id, targets: buried.map(card => card.id) });
  settle(game);
  assert.deepEqual(seen, [2, 2]);
});

test("The Dominion Bracelet costs less by its creature's power and gives control of the next turn", () => {
  const game = newGame();
  const cub = put(game, 0, 'Bear Cub');
  const bracelet = put(game, 0, 'The Dominion Bracelet', { attachTo: cub.id });
  assert.equal(game.power(cub), 3);
  lands(game, 0, 'Forest', 11);
  const index = abilityAt(game, cub, 'You control target opponent');
  rejected(game, 0, { type: 'activate', permanent: cub.id, ability: index, targets: ['P1'] }, 'insufficient_mana');
  lands(game, 0, 'Forest', 1);
  ok(game, 0, { type: 'activate', permanent: cub.id, ability: index, targets: ['P1'] });
  assert.equal(game.battlefield.includes(bracelet), false, 'exiled as a cost');
  assert.equal(game.players[0].exile.includes(bracelet.card), true);
  settle(game);
  until(game, x => x.active === 1 && x.step === 'main1' && x.prio === 1, "the opponent's turn");
  assert.deepEqual(game.puppet, { of: 1, by: 0 });
});
