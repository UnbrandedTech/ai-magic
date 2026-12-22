import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { timeCounters } from '../../src/mechanics/suspend.ts';
import { eot } from '../../src/sets/shared/index.ts';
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
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of Tarkir: Dragonstorm, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(card);
  return card;
};
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const DRAGON = 'Twinmaw Stormbrood // Charring Bite';

test('mobilize makes tapped, attacking Warriors that are sacrificed at the end step', () => {
  const game = newGame('Plains');
  const beasts = put(game, 0, 'Dalkovan Packbeasts');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [beasts.id] });
  until(game, x => named(x, 'Warrior').length === 3 || x.step === 'main2', 'the Warriors');
  const warriors = named(game, 'Warrior');
  assert.equal(warriors.length, 3);
  assert.ok(warriors.every((token: any) => token.tapped));
  assert.equal(game.combat.attackers.length, 4, 'the tokens are attacking');
  assert.equal(game.players[0].stats.tokenEvents, 1, 'the three Warriors are created in one event');
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 17, 'three unblocked 1/1 Warriors and a 0/4');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(named(game, 'Warrior').length, 0);
});

test('endure offers counters or a Spirit token of that size', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fortress Kin-Guard').id });
  until(game, x => x.pending?.kind === 'choose', 'the endure choice');
  choose(game, 'counters');
  settle(game);
  const [guard] = named(game, 'Fortress Kin-Guard');
  assert.equal(guard.counters['+1/+1'], 1);
  lands(game, 0, 'Swamp', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sandskitter Outrider').id });
  until(game, x => x.pending?.kind === 'choose', 'the endure choice');
  choose(game, 'token');
  settle(game);
  const [spirit] = named(game, 'Spirit');
  assert.deepEqual([game.power(spirit), game.toughness(spirit)], [2, 2]);
  assert.equal(named(game, 'Sandskitter Outrider')[0].counters['+1/+1'], undefined);
});

test('renew exiles the card from the graveyard and keyword counters give their keywords', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  const revenant = bury(game, 0, 'Qarsi Revenant');
  ok(game, 0, { type: 'activate', permanent: revenant.id, targets: [bear.id] });
  settle(game);
  assert.ok(inZone(game, 0, 'exile', 'Qarsi Revenant'));
  for (const keyword of ['flying', 'deathtouch', 'lifelink']) {
    assert.ok(game.kws(bear).has(keyword), keyword);
  }
  assert.equal(game.legal(0).activate.length, 0, 'nothing is left to renew');
});

test('flurry triggers on the second spell of a turn and on no other', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  put(game, 0, 'Wingblade Disciple');
  for (const [i, birds] of [0, 1, 1].entries()) {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unending Whisper').id });
    settle(game);
    assert.equal(named(game, 'Bird').length, birds, `after spell ${i + 1}`);
  }
});

test('beholding a Dragon needs one, and pays off when it happens', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const attacker = put(game, 1, 'Fortress Kin-Guard');
  const second = put(game, 1, 'Fortress Kin-Guard');
  game.combat = {
    attackers: [attacker, second].map(permanent => ({ id: permanent.id, blockers: [], blocked: false })),
  };
  const exhale = hand(game, 0, 'Osseous Exhale');
  rejected(game, 0, { type: 'cast', card: exhale.id, targets: [attacker.id], kicked: true });
  ok(game, 0, { type: 'cast', card: exhale.id, targets: [attacker.id] });
  settle(game);
  assert.equal(game.players[0].life, 20);
  hand(game, 0, DRAGON);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Osseous Exhale').id, targets: [second.id], kicked: true });
  settle(game);
  assert.equal(game.players[0].life, 22);
  assert.ok(!onBf(game, second));
});

test('Caustic Exhale costs {1} more unless a Dragon is beheld', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const victim = put(game, 1, 'Fortress Kin-Guard');
  const exhale = hand(game, 0, 'Caustic Exhale');
  rejected(game, 0, { type: 'cast', card: exhale.id, targets: [victim.id] }, 'insufficient_mana');
  put(game, 0, DRAGON);
  ok(game, 0, { type: 'cast', card: exhale.id, targets: [victim.id], kicked: true });
  settle(game);
  assert.ok(!onBf(game, victim));
});

test('Molten Exhale is a sorcery unless a Dragon is beheld', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 1, 'Mountain', 2);
  const victim = put(game, 0, 'Fortress Kin-Guard');
  const exhale = hand(game, 1, 'Molten Exhale');
  put(game, 1, DRAGON);
  ok(game, 0, { type: 'pass' });
  rejected(game, 1, { type: 'cast', card: exhale.id, targets: [victim.id] });
  ok(game, 1, { type: 'cast', card: exhale.id, targets: [victim.id], kicked: true });
  settle(game);
  assert.ok(!onBf(game, victim));
});

test('harmonize casts from the graveyard, and a tapped creature pays for its power', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const dragon = put(game, 0, DRAGON);
  const whisper = bury(game, 0, 'Unending Whisper');
  rejected(game, 0, { type: 'cast', card: whisper.id }, 'insufficient_mana');
  assert.equal(game.legal(0).harmonize.length, 1);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: whisper.id, harmonize: dragon.id });
  settle(game);
  assert.ok(dragon.tapped);
  assert.equal(game.players[0].hand.length, before + 1);
  assert.ok(inZone(game, 0, 'exile', 'Unending Whisper'));
  // Without a creature the full cost is paid.
  lands(game, 0, 'Island', 6);
  const again = bury(game, 0, 'Unending Whisper');
  ok(game, 0, { type: 'cast', card: again.id });
  settle(game);
  assert.equal(game.players[0].exile.filter((card: any) => card.name === 'Unending Whisper').length, 2);
});

test('Songcrafter Mage lends harmonize for the turn at the mana cost', () => {
  const game = newGame('Island');
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  const blizzard = bury(game, 0, 'Bewildering Blizzard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Songcrafter Mage').id });
  until(game, x => x.pending?.kind === 'targets' || (!x.stack.length && !x.trigQ.length), 'the trigger');
  if (game.pending) {
    ok(game, 0, { type: 'choose_targets', targets: [blizzard.id] });
  }
  settle(game);
  const dragon = put(game, 0, DRAGON);
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: blizzard.id, harmonize: dragon.id });
  settle(game);
  assert.ok(inZone(game, 0, 'exile', 'Bewildering Blizzard'));
});

test('a resolved Omen is shuffled into its library, and the card can also be the Dragon', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const regent = hand(game, 0, 'Marang River Regent // Coil and Catch');
  const size = game.players[0].library.length;
  ok(game, 0, { type: 'cast', card: regent.id, face: 'Coil and Catch' });
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the discard');
  if (game.pending) {
    choose(game, game.pending.options[0].id);
  }
  settle(game);
  assert.ok(game.players[0].library.includes(regent));
  assert.equal(game.players[0].library.length, size - 3 + 1);
  assert.ok(!game.players[0].graveyard.includes(regent));
});

test('a Siege remembers the clan chosen as it entered', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Mountain', 1);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Frostcliff Siege').id });
  until(game, x => x.pending?.kind === 'choose', 'the clan choice');
  choose(game, 'Temur');
  settle(game);
  assert.equal(game.power(bear), 2);
  assert.ok(game.kws(bear).has('haste') && game.kws(bear).has('trample'));
  // The other clan draws once for a whole damage step, however many creatures connect.
  const other = newGame('Island');
  const siege = put(other, 0, 'Frostcliff Siege');
  siege.note = 'Jeskai';
  const attackers = [put(other, 0, 'Fortress Kin-Guard'), put(other, 0, 'Fortress Kin-Guard')];
  const before = other.players[0].hand.length;
  combat(other, attackers);
  assert.equal(other.players[0].hand.length, before + 1);
});

test('targets that must differ are checked for spells and counted once for abilities', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  const rally = hand(game, 0, 'Rally the Monastery');
  rejected(game, 0, { type: 'cast', card: rally.id, mode: 1, targets: [bear.id, bear.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: rally.id, mode: 1, targets: [bear.id] });
  settle(game);
  assert.equal(game.power(bear), 3);
  // Armament Dragon given one creature (it can't be chosen twice) puts all three counters on it.
  const lone = newGame('Forest');
  const only = put(lone, 0, 'Fortress Kin-Guard');
  lands(lone, 0, 'Forest', 2);
  lands(lone, 0, 'Plains', 2);
  lands(lone, 0, 'Swamp', 2);
  ok(lone, 0, { type: 'cast', card: hand(lone, 0, 'Armament Dragon').id });
  until(lone, x => x.pending?.kind === 'targets', 'the targets');
  ok(lone, 0, { type: 'choose_targets', targets: [only.id, null, null] });
  settle(lone);
  assert.equal(only.counters['+1/+1'], 3);
});

test('Rally the Monastery costs {2} less after another spell', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const rally = hand(game, 0, 'Rally the Monastery');
  rejected(game, 0, { type: 'cast', card: rally.id, mode: 0 }, 'insufficient_mana');
  lands(game, 0, 'Island', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unending Whisper').id });
  settle(game);
  for (const permanent of game.battlefield) {
    permanent.tapped = false;
  }
  lands(game, 0, 'Plains', 0);
  const plains = game.battlefield.filter((permanent: any) => game.defOf(permanent).name === 'Plains');
  plains[2].tapped = true;
  named(game, 'Island')[0].tapped = true;
  ok(game, 0, { type: 'cast', card: rally.id, mode: 0 });
  settle(game);
  assert.equal(named(game, 'Monk').length, 2);
});

test('Twin Bolt splits its damage between two targets or gives one target all of it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Twin Bolt').id, targets: ['P1', bear.id] });
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(bear.damage, 1);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Twin Bolt').id, targets: ['P1', 'P1'] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Twin Bolt').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
});

test('Furious Forebear returns for creatures that die after it, not alongside it', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const forebear = put(game, 0, 'Furious Forebear');
  const bear = put(game, 0, 'Fortress Kin-Guard');
  game.leave(forebear, 'graveyard');
  game.leave(bear, 'graveyard');
  game.advance();
  assert.equal(game.stack.length + game.trigQ.length, 0, 'they died together, so nothing triggers');
  const later = put(game, 0, 'Fortress Kin-Guard');
  game.leave(later, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  choose(game, 'yes');
  settle(game);
  assert.ok(inZone(game, 0, 'hand', 'Furious Forebear'));
});

test('storm copies Stormscale Scion once for each spell cast before it', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  lands(game, 0, 'Island', 2);
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unending Whisper').id });
    settle(game);
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stormscale Scion').id });
  settle(game);
  const scions = named(game, 'Stormscale Scion');
  assert.equal(scions.length, 3);
  assert.equal(scions.filter((permanent: any) => permanent.token).length, 2);
  assert.equal(game.power(scions[0]), 6, 'each one is raised by the two others');
});

test('The Sibsig Ceremony replaces creatures that were cast, and only those', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  put(game, 0, 'The Sibsig Ceremony');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sandskitter Outrider').id });
  until(game, x => named(x, 'Zombie Druid').length === 1, 'the Zombie Druid');
  assert.equal(named(game, 'Sandskitter Outrider').length, 0);
  game.enter(makeCard(game, 0, 'Fortress Kin-Guard'), 0);
  until(game, x => !x.trigQ.length && !x.stack.length && !x.pending, 'things to settle');
  assert.equal(named(game, 'Fortress Kin-Guard').length, 1, 'it was put onto the battlefield, not cast');
});

test('Ringing Strike Mastery gives the enchanted creature its own way out', () => {
  const game = newGame('Island', 'Forest');
  lands(game, 0, 'Island', 1);
  lands(game, 1, 'Forest', 5);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ringing Strike Mastery').id, targets: [bear.id] });
  settle(game);
  assert.ok(bear.tapped);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.ok(bear.tapped, 'it stays tapped through its untap step');
  ok(game, 1, { type: 'activate', permanent: bear.id, ability: abilityAt(game, bear, 'Untap') });
  settle(game);
  assert.ok(!bear.tapped);
});

test('Host of the Hereafter hands on the counters of a creature that died with some', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Host of the Hereafter');
  const heir = put(game, 0, 'Fortress Kin-Guard');
  const doomed = put(game, 0, 'Fortress Kin-Guard');
  const plain = put(game, 0, 'Fortress Kin-Guard');
  game.leave(plain, 'graveyard');
  until(game, x => !x.trigQ.length && !x.stack.length && !x.pending, 'things to settle');
  assert.equal(heir.counters['+1/+1'], undefined, 'a creature without counters does not trigger it');
  doomed.counters = { '+1/+1': 2, flying: 1 };
  game.leave(doomed, 'graveyard');
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: [heir.id] });
  settle(game);
  assert.deepEqual(heir.counters, { '+1/+1': 2, flying: 1 });
});

test('Call the Spirit Dragons wins with a Dragon of each colour and not with one of every colour', () => {
  const game = newGame('Plains');
  put(game, 0, 'Call the Spirit Dragons');
  const colours = [
    'Twinmaw Stormbrood // Charring Bite',
    'Marang River Regent // Coil and Catch',
    'Scavenger Regent // Exude Toxin',
    'Stormscale Scion',
    'Bloomvine Regent // Claim Territory',
  ];
  const dragons = colours.map(name => put(game, 0, name));
  assert.ok(game.kws(dragons[0]).has('indestructible'));
  until(game, x => x.winner !== null || x.turn === 4, 'the upkeep trigger');
  assert.equal(game.winner, 0);
  assert.ok(dragons.every((dragon: any) => dragon.counters['+1/+1'] === 1));
});

test('Synchronized Charge puts both counters on a lone target', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  const other = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Synchronized Charge').id, targets: [bear.id] });
  settle(game);
  assert.equal(bear.counters['+1/+1'], 2);
  assert.ok(game.kws(bear).has('trample') && !game.kws(other).has('trample'));
});

test('Rite of Renewal shuffles away only cards of the targeted player and exiles itself', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const mine = bury(game, 0, 'Fortress Kin-Guard');
  const theirs = bury(game, 1, 'Fortress Kin-Guard');
  const rite = hand(game, 0, 'Rite of Renewal');
  rejected(game, 0, { type: 'cast', card: rite.id, targets: [null, null, 'P0', theirs.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: rite.id, targets: [mine.id, null, 'P1', theirs.id] });
  settle(game);
  assert.ok(game.players[0].hand.includes(mine));
  assert.ok(game.players[1].library.includes(theirs));
  assert.ok(game.players[0].exile.includes(rite));
});

test('Hundred-Battle Veteran grows with three kinds of counters and returns once from the graveyard', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  const veteran = bury(game, 0, 'Hundred-Battle Veteran');
  ok(game, 0, { type: 'cast', card: veteran.id });
  settle(game);
  const [onField] = named(game, 'Hundred-Battle Veteran');
  assert.equal(onField.counters.finality, 1);
  assert.equal(game.power(onField), 4);
  bear.counters = { '+1/+1': 1, flying: 1 };
  assert.deepEqual([game.power(onField), game.toughness(onField)], [6, 6]);
  game.leave(onField, 'graveyard');
  assert.ok(inZone(game, 0, 'exile', 'Hundred-Battle Veteran'));
});

test("Zurgo's Vanguard counts creatures for its power wherever it is asked", () => {
  const game = newGame('Mountain');
  const vanguard = put(game, 0, "Zurgo's Vanguard");
  put(game, 0, 'Fortress Kin-Guard');
  assert.equal(game.power(vanguard), 2);
});

test('the lands enter tapped unless a land of either type is there', () => {
  const game = newGame('Plains');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Kishla Village').id });
  assert.ok(named(game, 'Kishla Village')[0].tapped);
  const other = newGame('Swamp');
  lands(other, 0, 'Swamp', 1);
  ok(other, 0, { type: 'play_land', card: hand(other, 0, 'Kishla Village').id });
  assert.ok(!named(other, 'Kishla Village')[0].tapped);
});

test('Sage of the Skies is copied as a second spell, even after the spell itself is countered', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sage of the Skies').id });
  settle(game);
  assert.equal(named(game, 'Sage of the Skies').length, 1, 'the first spell of the turn is not copied');
  for (const permanent of game.battlefield) {
    permanent.tapped = false;
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sage of the Skies').id });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the cast trigger');
  const spell = game.stack.find((item: any) => item.kind === 'spell');
  game.stack.splice(game.stack.indexOf(spell), 1);
  settle(game);
  const sages = named(game, 'Sage of the Skies');
  assert.equal(sages.length, 2);
  assert.equal(sages.filter((permanent: any) => permanent.token).length, 1, 'the copy became a token');
});

test('Tempest Hawk searches only when its controller chooses to', () => {
  const game = newGame('Plains');
  const hawk = put(game, 0, 'Tempest Hawk');
  const { library } = game.players[0];
  library.splice(3, 0, makeCard(game, 0, 'Tempest Hawk'));
  const before = library.map((card: any) => card.id).join();
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [hawk.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to search');
  choose(game, 'no');
  settle(game);
  assert.equal(library.map((card: any) => card.id).join(), before, 'declining leaves the library in order');
  const again = newGame('Plains');
  const second = put(again, 0, 'Tempest Hawk');
  const found = makeCard(again, 0, 'Tempest Hawk');
  again.players[0].library.splice(3, 0, found);
  until(again, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(again, 0, { type: 'declare_attackers', attackers: [second.id] });
  until(again, x => x.pending?.kind === 'choose', 'the offer to search');
  choose(again, 'yes');
  choose(again, found.id);
  settle(again);
  assert.ok(inZone(again, 0, 'hand', 'Tempest Hawk'));
});

test('Fresh Start takes the abilities away for as long as it stays', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const lancer = put(game, 1, 'Dragonback Lancer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fresh Start').id, targets: [lancer.id] });
  settle(game);
  assert.ok(!game.kws(lancer).has('flying'));
  assert.equal(game.power(lancer), -2);
  game.leave(named(game, 'Fresh Start')[0], 'graveyard');
  assert.ok(game.kws(lancer).has('flying'));
  assert.equal(game.power(lancer), 3);
});

test('Surrak draws when an opponent targets a creature or a creature spell of his controller, not when they do', () => {
  const game = newGame('Forest', 'Island');
  const surrak = put(game, 0, 'Surrak, Elusive Hunter');
  lands(game, 0, 'Forest', 3);
  lands(game, 1, 'Island', 3);
  lands(game, 1, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id, holdPriority: true });
  const cub = game.stack.at(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Giant Growth').id, targets: [surrak.id], holdPriority: true });
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Cancel').id, targets: [cub.id] });
  until(game, x => x.prio === 1 && !x.pending && !x.trigQ.length, 'the opponent to have priority again');
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [surrak.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, 'one card for the creature spell and one for Surrak');
  assert.equal(inZone(game, 0, 'graveyard', 'Bear Cub'), true);
});

test('a Devotee pays {1} for one mana of its three colours, once each turn', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const devotee = put(game, 0, 'Mardu Devotee');
  const index = abilityAt(game, devotee, 'Add');
  ok(game, 0, { type: 'activate', permanent: devotee.id, ability: index });
  assert.deepEqual(game.players[0].pool, [['R', 'W', 'B']]);
  rejected(game, 0, { type: 'activate', permanent: devotee.id, ability: index }, 'once_per_turn');
});

test('Rainveil Rejuvenator adds green mana equal to its power, and Mox Jasper needs a Dragon', () => {
  const game = newGame('Forest');
  const elephant = put(game, 0, 'Rainveil Rejuvenator');
  game.putCounters(elephant, '+1/+1', 1);
  ok(game, 0, { type: 'activate', permanent: elephant.id, ability: abilityAt(game, elephant, 'Add') });
  assert.deepEqual(game.players[0].pool, [['G'], ['G'], ['G']]);
  game.players[0].pool = [];
  put(game, 0, 'Mox Jasper');
  const red = { generic: 0, pips: [['R']] };
  assert.equal(game.plan(0, red), null, 'no Dragon, no mana');
  put(game, 0, DRAGON);
  assert.ok(game.plan(0, red));
});

test('Maelstrom of the Spirit Dragon makes coloured mana only for Dragon and Omen spells', () => {
  const game = newGame('Forest');
  put(game, 0, 'Maelstrom of the Spirit Dragon');
  const blue = { generic: 0, pips: [['U']] };
  assert.ok(game.plan(0, blue, 0, [], 'creature Dragon spell'));
  assert.ok(game.plan(0, blue, 0, [], 'sorcery Omen spell'));
  assert.equal(game.plan(0, blue, 0, [], 'creature Bear spell'), null);
  assert.equal(game.plan(0, blue, 0, [], 'ability source:creature source:Dragon'), null);
  assert.ok(game.plan(0, { generic: 1, pips: [] }, 0, [], 'creature Bear spell'), 'colourless for anything');
});

test('Formation Breaker stops weaker blockers and grows while a creature of yours has a counter', () => {
  const game = newGame('Forest');
  const breaker = put(game, 0, 'Formation Breaker');
  const weak = put(game, 1, 'Mardu Devotee');
  const strong = put(game, 1, 'Formation Breaker');
  game.putCounters(strong, '+1/+1', 1);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [breaker.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(
    game,
    1,
    { type: 'declare_blockers', blocks: [{ blocker: weak.id, attacker: breaker.id }] },
    'illegal_block',
  );
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: strong.id, attacker: breaker.id }] });
  assert.deepEqual([game.power(breaker), game.toughness(breaker)], [2, 1]);
  assert.deepEqual([game.power(strong), game.toughness(strong)], [4, 4], 'its own counter counts');
});

test('Karakyk Guardian has hexproof until it has dealt damage', () => {
  const game = newGame('Forest');
  const guardian = put(game, 0, 'Karakyk Guardian');
  assert.ok(game.kws(guardian).has('hexproof'));
  combat(game, [guardian]);
  assert.equal(game.players[1].life, 14);
  assert.ok(!game.kws(guardian).has('hexproof'));
});

test("Voice of Victory stops its controller's opponents casting spells during its controller's turn", () => {
  const game = newGame('Plains', 'Forest');
  put(game, 0, 'Voice of Victory');
  const bear = put(game, 1, 'Mardu Devotee');
  lands(game, 1, 'Forest', 1);
  ok(game, 0, { type: 'pass' });
  rejected(game, 1, { type: 'cast', card: hand(game, 1, 'Snakeskin Veil').id, targets: [bear.id] });
});

test('Essence Anchor makes a Zombie Druid only on your turn after a card left your graveyard', () => {
  const game = newGame('Island');
  const anchor = put(game, 0, 'Essence Anchor');
  rejected(game, 0, { type: 'activate', permanent: anchor.id });
  const card = bury(game, 0, 'Mardu Devotee');
  game.gyWatch();
  game.move(card, 'hand');
  game.gyWatch();
  ok(game, 0, { type: 'activate', permanent: anchor.id });
  settle(game);
  assert.equal(named(game, 'Zombie Druid').length, 1);
});

test('Whirlwing Stormbrood lets its controller cast sorceries as though they had flash', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unending Whisper').id, holdPriority: true });
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Unending Whisper').id });
  put(game, 0, 'Whirlwing Stormbrood // Dynamic Soar');
  ok(game, 0, { type: 'cast', card: game.players[0].hand.at(-1).id });
  assert.equal(game.stack.length, 2);
});

test('Barrensteppe Siege as Mardu makes each opponent sacrifice only after a creature of yours died', () => {
  const game = newGame('Swamp');
  const siege = put(game, 0, 'Barrensteppe Siege');
  siege.note = 'Mardu';
  const victim = put(game, 1, 'Mardu Devotee');
  until(game, x => x.step === 'cleanup' || x.turn === 2, 'the end of the turn');
  assert.ok(onBf(game, victim), 'nothing of yours died');
  const game2 = newGame('Swamp');
  const siege2 = put(game2, 0, 'Barrensteppe Siege');
  siege2.note = 'Mardu';
  const victim2 = put(game2, 1, 'Mardu Devotee');
  game2.leave(put(game2, 0, 'Mardu Devotee'), 'graveyard');
  until(game2, x => !onBf(x, victim2) || x.turn === 2, 'the sacrifice');
  assert.ok(!onBf(game2, victim2));
});

test('Krumar Initiate pays X life and endures X', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const initiate = put(game, 0, 'Krumar Initiate');
  ok(game, 0, { type: 'activate', permanent: initiate.id, ability: abilityAt(game, initiate, 'endures'), x: 2 });
  assert.equal(game.players[0].life, 18);
  until(game, x => x.pending?.kind === 'choose', 'the endure choice');
  choose(game, 'counters');
  settle(game);
  assert.equal(initiate.counters['+1/+1'], 2);
});

test('Stalwart Successor adds a counter only the first time a creature gets counters each turn', () => {
  const game = newGame('Plains');
  put(game, 0, 'Stalwart Successor');
  const bear = put(game, 0, 'Mardu Devotee');
  game.putCounters(bear, '+1/+1', 1);
  settle(game);
  assert.equal(bear.counters['+1/+1'], 2);
  game.putCounters(bear, '+1/+1', 1);
  settle(game);
  assert.equal(bear.counters['+1/+1'], 3);
});

test('Neriv doubles the damage of creatures of yours that entered this turn', () => {
  const game = newGame('Plains');
  put(game, 0, 'Neriv, Heart of the Storm').used.entered = 0;
  const fresh = put(game, 0, 'Mardu Devotee');
  const old = put(game, 0, 'Mardu Devotee');
  old.used.entered = 0;
  combat(game, [fresh, old]);
  assert.equal(game.players[1].life, 17, 'two from the new Devotee and one from the old');
});

test('Arashin Sunshield exiles up to two cards, both from one graveyard', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const mine = [bury(game, 0, 'Mardu Devotee'), bury(game, 0, 'Mardu Devotee')];
  const theirs = bury(game, 1, 'Mardu Devotee');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Arashin Sunshield').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  assert.ok(game.pending.data.modes[0].targets.every((slot: any) => slot.distinct));
  rejected(game, 0, { type: 'choose_targets', targets: [mine[0].id, theirs.id] }, 'illegal_target');
  rejected(game, 0, { type: 'choose_targets', targets: [mine[0].id, mine[0].id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [mine[0].id, mine[1].id] });
  settle(game);
  assert.equal(game.players[0].exile.length, 2);
  assert.equal(game.players[1].graveyard.length, 1);
});

test('Abzan Devotee returns from the graveyard only if it is still there', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const devotee = bury(game, 0, 'Abzan Devotee');
  ok(game, 0, { type: 'activate', permanent: devotee.id });
  game.move(devotee, 'exile');
  settle(game);
  assert.ok(inZone(game, 0, 'exile', 'Abzan Devotee'));
});

test('Sidisi returns a card with mana value one more than the creature sacrificed', () => {
  const game = newGame('Swamp');
  const sidisi = put(game, 0, 'Sidisi, Regent of the Mire');
  const fodder = put(game, 0, 'Mardu Devotee');
  const breaker = bury(game, 0, 'Formation Breaker');
  const index = abilityAt(game, sidisi, 'Sacrifice');
  rejected(game, 0, { type: 'activate', permanent: sidisi.id, ability: index, x: 0, targets: [breaker.id] });
  rejected(game, 0, { type: 'activate', permanent: sidisi.id, ability: index, x: 2, targets: [breaker.id] });
  ok(game, 0, { type: 'activate', permanent: sidisi.id, ability: index, x: 1, targets: [breaker.id] });
  if (game.pending?.kind === 'choose') {
    choose(game, fodder.id);
  }
  settle(game);
  assert.ok(!onBf(game, fodder));
  assert.equal(named(game, 'Formation Breaker').length, 1);
});

test('All-Out Assault adds a combat and a main phase, and untaps your creatures when you next attack', () => {
  const game = newGame('Plains');
  const bear = put(game, 0, 'Mardu Devotee');
  game.enter(makeCard(game, 0, 'All-Out Assault'), 0);
  settle(game);
  assert.deepEqual([game.power(bear), game.toughness(bear)], [2, 3]);
  assert.ok(game.kws(bear).has('deathtouch'));
  combat(game, [bear]);
  assert.ok(!bear.tapped, 'untapped when it attacked');
  combat(game, [bear]);
  assert.equal(game.players[1].life, 16, 'it attacked twice');
  assert.ok(bear.tapped, 'only the first attack untaps');
});

test('New Way Forward prevents the next damage from the chosen source and pays it back', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 3);
  const source = put(game, 1, 'Mardu Devotee');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'New Way Forward').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of source');
  choose(game, source.id);
  settle(game);
  const cards = game.players[0].hand.length;
  game.damagePlayer(0, 3, game.kws(source), 1, source);
  settle(game);
  assert.equal(game.players[0].life, 20);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].hand.length, cards + 3);
  game.damagePlayer(0, 3, game.kws(source), 1, source);
  assert.equal(game.players[0].life, 17, 'only the next time');
});

test("Dragonbroods' Relic makes Reliquary Dragon, which deals 3 damage as it enters", () => {
  const game = newGame('Forest');
  for (const land of ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest']) {
    lands(game, 0, land, 1);
  }
  lands(game, 0, 'Forest', 3);
  const relic = put(game, 0, "Dragonbroods' Relic");
  ok(game, 0, { type: 'activate', permanent: relic.id, ability: abilityAt(game, relic, 'Reliquary') });
  until(game, x => x.pending?.kind === 'targets', 'the token trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  const [dragon] = named(game, 'Reliquary Dragon');
  assert.equal(game.colorsOf(dragon).length, 5);
  assert.ok(game.kws(dragon).has('lifelink'));
  assert.equal(game.players[1].life, 17);
});

test('Clarion Conqueror stops activated abilities of artifacts, creatures and planeswalkers, mana abilities included', () => {
  const game = newGame('Plains');
  put(game, 0, 'Clarion Conqueror');
  const treasure = put(game, 1, 'Treasure', { token: true });
  const island = put(game, 1, 'Island');
  const tap = { mana: true, cost: { tap: true }, text: '', modes: [] };
  assert.ok(game.activateBan(1, treasure, tap));
  assert.ok(game.activateBan(0, treasure, tap), 'for every player');
  assert.equal(game.activateBan(1, island, tap), null, 'lands are not stopped');
  assert.deepEqual(
    game.plan(1, { generic: 2, pips: [] }, 0, [], 'hand spell instant'),
    null,
    'the Treasure cannot pay',
  );
});

test('Dragonfire Blade costs {1} less to equip for each colour of the creature it targets', () => {
  const game = newGame('Forest');
  const blade = put(game, 0, 'Dragonfire Blade');
  const bear = put(game, 0, 'Bear Cub');
  const gold = put(game, 0, 'Agatha of the Vile Cauldron');
  const equip = game.abilities(blade).find((ability: any) => ability.kind === 'equip');
  assert.equal(game.abilityCost(0, equip, blade, 0, [bear.id]).generic, 3);
  assert.equal(game.abilityCost(0, equip, blade, 0, [gold.id]).generic, 2);
});

test("Rot-Curse Rakshasa renews to give X creatures decayed, and Ureni divides its lands' worth of damage", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const bears = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const rakshasa = makeCard(game, 0, 'Rot-Curse Rakshasa');
  game.players[0].graveyard.push(rakshasa);
  ok(game, 0, { type: 'activate', permanent: rakshasa.id, x: 2, targets: [bears[0].id, bears[1].id] });
  resolveAll(game);
  assert.deepEqual(
    bears.map(bear => game.kws(bear).has('decayed')),
    [true, true, false],
  );
  assert.ok(inZone(game, 0, 'exile', 'Rot-Curse Rakshasa'));
  // Ureni: four lands, so four damage among the opponent's creatures.
  game.enter(makeCard(game, 0, 'Ureni, the Song Unending'), 0);
  until(game, x => x.pending?.kind === 'targets', "Ureni's targets");
  assert.equal(game.pending.data.modes[0].total, 4);
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bears[0].id, bears[1].id, null], divide: [2, 1, 0] });
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bears[0].id, bears[1].id, null], divide: [2, 2, 0] });
  resolveAll(game);
  assert.deepEqual(
    bears.map(bear => game.battlefield.includes(bear)),
    [false, false, true],
  );
});

test('Elspeth, Storm Slayer doubles tokens, and its 0 gives counters and flying until its controller’s next turn', () => {
  const game = newGame('Plains', 'Plains');
  const elspeth = put(game, 0, 'Elspeth, Storm Slayer');
  elspeth.counters.loyalty = 5;
  const lions = put(game, 0, 'Savannah Lions');
  const plus = game.abilities(elspeth).findIndex((action: any) => action.text.startsWith('+1'));
  const zero = game.abilities(elspeth).findIndex((action: any) => action.text.startsWith('0:'));
  assert.equal(zero, plus + 1, 'listed in printed order');
  ok(game, 0, { type: 'activate', permanent: elspeth.id, ability: zero });
  settle(game);
  assert.equal(lions.counters['+1/+1'], 1);
  assert.equal(game.kws(lions).has('flying'), true);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(game.kws(lions).has('flying'), true, 'it lasts through the opponent’s turn');
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(game.kws(lions).has('flying'), false);
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Treasure').length, 2);
});

test('Taigam still copies the second spell when it has left the stack, and has nothing to exile then', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Taigam, Master Opportunist');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  const second = hand(game, 0, 'Shock');
  ok(game, 0, { type: 'cast', card: second.id, targets: ['P1'] });
  // As though it were countered before the flurry trigger resolves.
  game.stack = game.stack.filter((item: any) => item.card !== second);
  game.players[0].graveyard.push(second);
  until(game, x => x.pending?.kind === 'targets', 'the copy asks for its target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16, 'the first Shock and the copy dealt damage');
  assert.ok(game.players[0].graveyard.includes(second));
  assert.ok(!timeCounters(game, second));
});

test('Taigam copies your second spell each turn, then exiles that spell with four time counters and suspend', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Taigam, Master Opportunist');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  const second = hand(game, 0, 'Shock');
  ok(game, 0, { type: 'cast', card: second.id, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'targets', 'the copy asks for its target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16, 'the first Shock and the copy dealt damage, the second Shock did not');
  assert.ok(game.players[0].exile.includes(second));
  assert.equal(timeCounters(game, second), 4);
  for (let left = 3; left >= 1; left -= 1) {
    const { turn } = game;
    until(game, x => x.turn === turn + 2 && x.step === 'main1', 'your next turn');
    assert.equal(timeCounters(game, second), left);
  }
  const { turn } = game;
  until(game, x => x.turn === turn + 2 && x.pending?.kind === 'choose', 'the last counter comes off');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.kind === 'targets', 'the suspended Shock asks for its target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 14, 'cast without paying its mana cost');
});

test('Furious Forebear does not return a card that left the graveyard and came back after it triggered', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const forebear = put(game, 0, 'Furious Forebear');
  game.leave(forebear, 'graveyard');
  game.advance();
  const card = game.players[0].graveyard.find((each: any) => each.name === 'Furious Forebear');
  game.leave(put(game, 0, 'Fortress Kin-Guard'), 'graveyard');
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the trigger on the stack');
  game.move(card, 'hand');
  game.move(card, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  choose(game, 'yes');
  settle(game);
  assert.ok(game.players[0].graveyard.includes(card), 'the card is a new object and stays');
});

test('Smile at Death takes two different cards and puts a counter on each', () => {
  const game = newGame('Plains');
  put(game, 0, 'Smile at Death');
  const first = bury(game, 0, 'Poised Practitioner');
  const second = bury(game, 0, 'Poised Practitioner');
  until(game, x => x.pending?.kind === 'targets', 'the upkeep trigger');
  rejected(game, 0, { type: 'choose_targets', targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [first.id, second.id] });
  settle(game);
  const back = named(game, 'Poised Practitioner');
  assert.equal(back.length, 2);
  assert.ok(back.every((permanent: any) => permanent.counters['+1/+1'] === 1));
});

test('Ugin targets only permanents that are one or more colors as they are now', () => {
  const game = newGame('Plains');
  const bear = put(game, 1, 'Fortress Kin-Guard');
  const [spec] = game.defOf(put(game, 0, 'Ugin, Eye of the Storms')).castTrig[0].targets;
  assert.ok(spec.pick(game, 0).includes(bear.id));
  game.lasting.push({
    until: () => false,
    boost: (permanent: any) => (permanent === bear ? { colors: [] } : undefined),
  });
  assert.ok(!spec.pick(game, 0).includes(bear.id), 'a creature made colorless is not a target');
});

test('Marang River Regent returns two different permanents, never one chosen twice', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  const lancer = put(game, 1, 'Dragonback Lancer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Marang River Regent // Coil and Catch').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, bear.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, lancer.id] });
  settle(game);
  assert.ok(!onBf(game, bear) && !onBf(game, lancer));
});

test('Ringing Strike Mastery taps the creature it was on even when it has left before its trigger resolves', () => {
  const game = newGame('Island', 'Forest');
  lands(game, 0, 'Island', 1);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Ringing Strike Mastery').id, targets: [bear.id] });
  until(game, x => named(x, 'Ringing Strike Mastery').length > 0 && x.stack.length > 0, 'the enters trigger');
  game.leave(named(game, 'Ringing Strike Mastery')[0], 'graveyard');
  settle(game);
  assert.ok(bear.tapped);
});

test('Fire-Rim Form gives first strike to the creature it was on even when it has left before its trigger resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fire-Rim Form').id, targets: [bear.id] });
  until(game, x => named(x, 'Fire-Rim Form').length > 0 && x.stack.length > 0, 'the enters trigger');
  game.leave(named(game, 'Fire-Rim Form')[0], 'graveyard');
  settle(game);
  assert.ok(game.kws(bear).has('first strike'));
});

test('Salt Road Skirmish creates its two hasty Warriors in one event and sacrifices them at the end step', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Salt Road Skirmish').id, targets: [bear.id] });
  settle(game);
  assert.ok(!onBf(game, bear));
  const warriors = named(game, 'Warrior');
  assert.equal(warriors.length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1, 'the two Warriors are created in one event');
  assert.ok(warriors.every((token: any) => game.kws(token).has('haste')));
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(named(game, 'Warrior').length, 0);
});

test('Twin Bolt keeps the split it was cast with: the target left after another becomes illegal takes 1', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const bear = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Twin Bolt').id, targets: [bear.id, 'P1'] });
  game.leave(bear, 'graveyard');
  settle(game);
  assert.equal(game.players[1].life, 19);
});

test('Synchronized Charge gives the target still legal one counter when the other has gone', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const kept = put(game, 0, 'Fortress Kin-Guard');
  const gone = put(game, 0, 'Dragonback Lancer');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Synchronized Charge').id, targets: [kept.id, gone.id] });
  game.leave(gone, 'graveyard');
  settle(game);
  assert.equal(kept.counters['+1/+1'], 1);
  assert.ok(game.kws(kept).has('trample'));
});

test('Unsparing Boltcaster can target a creature dealt damage this turn as -1/-1 counters', () => {
  const game = newGame('Mountain');
  const bear = put(game, 1, 'Fortress Kin-Guard');
  game.damagePerm(bear, 1, new Set(['wither']), 0);
  assert.equal(bear.damage, 0);
  const [spec] = game.defOf(put(game, 0, 'Unsparing Boltcaster')).triggers[0].modes[0].targets;
  assert.ok(spec.pick(game, 0).includes(bear.id));
});

test('Armament Dragon does not take the same creature twice as its targets', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Armament Dragon').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets question');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, bear.id, null] }, 'illegal_target');
});

test("Betor untaps through the engine, so a creature that can't become untapped stays tapped", () => {
  const game = newGame('Plains');
  const betor = put(game, 0, 'Betor, Kin to All');
  const stuck = put(game, 0, 'Fortress Kin-Guard', { tapped: true });
  const free = put(game, 0, 'Dragonback Lancer', { tapped: true });
  eot(betor, { t: 20 });
  grant(game, stuck, "can't become untapped");
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  assert.equal(free.tapped, false);
  assert.equal(stuck.tapped, true);
});

test('Call the Spirit Dragons reads the colours a Dragon has now', () => {
  const game = newGame('Forest');
  put(game, 0, 'Call the Spirit Dragons');
  const dragon = put(game, 0, 'Disruptive Stormbrood // Petty Revenge');
  until(game, x => x.turn === 3 && x.step === 'upkeep', 'the upkeep of its controller');
  eot(dragon, { colors: ['W', 'U', 'B', 'R', 'G'] });
  until(game, x => x.step === 'main1', 'the first main phase');
  assert.equal(dragon.counters['+1/+1'], 5, 'one counter for each of its five colours');
});

test('Death Begets Life destroys everything at once, so a dying Host of the Hereafter sees the others die', () => {
  const game = newGame('Forest');
  const host = put(game, 0, 'Host of the Hereafter');
  const bear = put(game, 0, 'Fortress Kin-Guard');
  host.counters['+1/+1'] = 2;
  bear.counters['+1/+1'] = 1;
  lands(game, 0, 'Forest', 6);
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Island', 1);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Death Begets Life').id });
  until(game, x => !x.stack.length, 'the spell to resolve');
  assert.equal(game.players[0].hand.length, before + 2, 'a card for each creature destroyed');
  const heard = [...game.trigQ, ...game.stack].filter((entry: any) => entry.name?.includes('Host of the Hereafter'));
  assert.equal(heard.length + (game.pending?.kind === 'targets' ? 1 : 0), 2, 'Host triggers for itself and the other');
});

test('Felothar sacrifices for real, so the sacrifice is counted', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Forest', 1);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Felothar, Dawn of the Abzan').id });
  until(game, x => x.pending?.prompt?.includes('sacrifice'), 'the sacrifice question');
  choose(game, bear.id);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  assert.equal(named(game, 'Felothar, Dawn of the Abzan')[0].counters['+1/+1'], 1);
});

test('Lie in Wait still deals damage equal to the power of a card that left the graveyard (CR 608.2b)', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Island', 1);
  const lancer = bury(game, 0, 'Dragonback Lancer');
  const target = put(game, 1, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lie in Wait').id, targets: [lancer.id, target.id] });
  game.move(lancer, 'exile');
  settle(game);
  assert.ok(inZone(game, 0, 'exile', 'Dragonback Lancer'), 'the card stays where it went');
  assert.ok(!onBf(game, target), 'the 1/2 took 3 damage');
});

test('Flamehold Grappler still copies the next spell when that spell has left the stack', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Plains', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Flamehold Grappler').id });
  settle(game);
  const shock = hand(game, 0, 'Shock');
  ok(game, 0, { type: 'cast', card: shock.id, targets: ['P1'] });
  // As though it were countered before the copy trigger resolves.
  game.stack = game.stack.filter((item: any) => item.card !== shock);
  game.players[0].graveyard.push(shock);
  until(game, x => x.pending?.kind === 'targets', 'the copy asks for its target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18, 'only the copy dealt damage');
});

test('Jeskai Revelation exiles a spell cast with harmonize instead of returning it to hand', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Plains', 1);
  const shock = hand(game, 0, 'Shock');
  ok(game, 0, { type: 'cast', card: shock.id, targets: ['P1'] });
  const [item] = game.stack;
  item.exileAfter = true; // as though it were cast for its harmonize cost
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jeskai Revelation').id, targets: [item.id, 'P1'] });
  settle(game);
  assert.ok(game.players[0].exile.includes(shock));
  assert.ok(!game.players[0].hand.includes(shock));
});

test('Revival of the Ancestors does not take the same creature twice for its chapter II targets', () => {
  const game = newGame('Plains');
  const saga = put(game, 0, 'Revival of the Ancestors');
  saga.counters.lore = 1;
  const bear = put(game, 0, 'Fortress Kin-Guard');
  until(game, x => x.pending?.kind === 'targets', 'the chapter II targets');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id, bear.id, null] }, 'illegal_target');
});

test("Mardu Siegebreaker doesn't return or copy its card once that card has left exile and come back", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mardu Siegebreaker').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
  settle(game);
  const { card } = bear;
  assert.ok(game.players[0].exile.includes(card));
  // It leaves exile and is exiled again: a new object, not the one the Siegebreaker exiled (CR 400.7).
  game.take(card);
  game.players[0].exile.push(card);
  const [siege] = named(game, 'Mardu Siegebreaker');
  game.leave(siege, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Fortress Kin-Guard').length, 0);
  assert.ok(game.players[0].exile.includes(card));
});

test('Mardu Siegebreaker has one enters trigger, so it exiles one creature', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  const bear = put(game, 0, 'Fortress Kin-Guard');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mardu Siegebreaker').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
  until(game, x => x.pending?.kind === 'targets' || (!x.stack.length && !x.trigQ.length && !x.pending), 'the end');
  assert.notEqual(game.pending?.kind, 'targets', 'no second exile trigger');
});

test('Jeskai, Sultai and Temur Monument each have their sacrifice ability once', () => {
  const game = newGame('Plains');
  for (const name of ['Jeskai Monument', 'Sultai Monument', 'Temur Monument']) {
    const monument = put(game, 0, name);
    assert.equal(game.defOf(monument).activated.filter((activated: any) => activated.cost.sac).length, 1, name);
  }
});

test('Watcher of the Wayside mills through effects that change how many cards a player mills', () => {
  const game = newGame('Plains');
  put(game, 0, 'The Water Crystal');
  lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Watcher of the Wayside').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].graveyard.length, 6);
  assert.equal(game.players[0].life, 22);
});
