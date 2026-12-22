import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chooseTargets,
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
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of Marvel's Spider-Man, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const bury = (game: any, playerIndex: number, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(card);
  return card;
};

test('web-slinging returns a tapped creature and the spell remembers it', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 8);
  const bear = put(game, 0, 'Bear Cub', { tapped: true });
  const fresh = put(game, 0, 'Bear Cub');
  const horde = hand(game, 0, 'Spiders-Man, Heroic Horde');
  rejected(game, 0, { type: 'cast', card: horde.id, webSling: fresh.id }, 'web_slinging_cost');
  assert.equal(game.legal(0).webSling[0].webSlingOptions.join(), bear.id);
  ok(game, 0, { type: 'cast', card: horde.id, webSling: bear.id });
  assert.equal(game.battlefield.filter((land: any) => land.tapped).length, 6, 'the web-slinging cost was paid');
  assert.equal(inZone(game, 0, 'hand', 'Bear Cub'), true);
  settle(game);
  assert.equal(game.players[0].life, 23);
  assert.equal(named(game, 'Spider').length, 2);
  // Cast for its mana cost, the same card does nothing as it enters.
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spiders-Man, Heroic Horde').id });
  settle(game);
  assert.equal(game.players[0].life, 23);
  assert.equal(named(game, 'Spider').length, 2);
});

test('Scarlet Spider counts the mana value of the creature web-slinging returned', () => {
  const game = newGame('Forest', 'Mountain');
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Bear Cub', { tapped: true });
  const bear = named(game, 'Bear Cub')[0];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Scarlet Spider, Ben Reilly').id, webSling: bear.id });
  settle(game);
  const [spider] = named(game, 'Scarlet Spider, Ben Reilly');
  assert.equal(spider.counters['+1/+1'], 2);
  assert.equal(game.power(spider), 6);
});

test('Amazing Spider-Man gives web-slinging to legendary spells with a colour, faces included', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Island', 1);
  const peter = put(game, 0, 'Peter Parker // Amazing Spider-Man');
  const bear = put(game, 0, 'Bear Cub', { tapped: true });
  const plain = hand(game, 0, 'Web-Warriors');
  const eddie = hand(game, 0, 'Eddie Brock // Venom, Lethal Protector');
  rejected(game, 0, { type: 'cast', card: eddie.id, face: 'Venom, Lethal Protector', webSling: bear.id });
  game.transform(peter);
  assert.equal(game.defOf(peter).name, 'Amazing Spider-Man');
  rejected(game, 0, { type: 'cast', card: plain.id, webSling: bear.id }, 'no_web_slinging');
  ok(game, 0, { type: 'cast', card: eddie.id, face: 'Venom, Lethal Protector', webSling: bear.id });
  settle(game);
  assert.equal(named(game, 'Venom, Lethal Protector').length, 1);
  assert.equal(onBf(game, bear), false);
});

test('mayhem lets a card be cast from the graveyard only in the turn it was discarded', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const target = put(game, 1, 'Bear Cub');
  const bolt = hand(game, 0, "Electro's Bolt");
  const old = bury(game, 0, "Electro's Bolt");
  assert.equal(
    game.legal(0).cast.some((option: any) => option.card === old.id),
    false,
    'a card that was not discarded has no permission',
  );
  game.discardCards(0, [bolt]);
  const option = game.legal(0).cast.find((entry: any) => entry.card === bolt.id);
  assert.equal(option.cost, '{1}{R}');
  ok(game, 0, { type: 'cast', card: bolt.id, targets: [target.id] });
  settle(game);
  assert.equal(onBf(game, target), false);
  assert.equal(inZone(game, 0, 'graveyard', "Electro's Bolt"), true);
  const later = hand(game, 0, "Electro's Bolt");
  game.discardCards(0, [later]);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(
    game.legal(0).cast.some((entry: any) => entry.card === later.id),
    false,
  );
});

test("Sandman's Quicksand spares its controller's creatures when its mayhem cost was paid", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 7);
  const [mine] = [put(game, 0, 'Bear Cub')];
  put(game, 1, 'Bear Cub');
  const sand = hand(game, 0, "Sandman's Quicksand");
  game.discardCards(0, [sand]);
  ok(game, 0, { type: 'cast', card: sand.id });
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 1);
  assert.equal(onBf(game, mine), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Sandman's Quicksand").id });
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 0);
});

test('Arachne taxes spells of the chosen type for both players', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Arachne, Psionic Weaver').id });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'ok'), 'the look at the hand');
  choose(game, 'ok');
  choose(game, 'enchantment');
  settle(game);
  const rent = hand(game, 0, 'Rent Is Due');
  assert.equal(game.legal(0).cast.find((option: any) => option.card === rent.id).cost, '{1}{W}');
});

test('Amazing Acrobatics cannot tap the same creature twice', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const [first, second] = [put(game, 1, 'Bear Cub'), put(game, 1, 'Bear Cub')];
  const card = hand(game, 0, 'Amazing Acrobatics');
  rejected(game, 0, { type: 'cast', card: card.id, mode: 1, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, mode: 1, targets: [first.id, second.id] });
  settle(game);
  assert.equal(first.tapped && second.tapped, true);
});

test('Behold the Sinister Six! takes creature cards with different names', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 7);
  const [first, twin, other] = [bury(game, 0, 'Bear Cub'), bury(game, 0, 'Bear Cub'), bury(game, 0, 'Web-Warriors')];
  const card = hand(game, 0, 'Behold the Sinister Six!');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [first.id, twin.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, targets: [first.id, other.id] });
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 1);
  assert.equal(named(game, 'Web-Warriors').length, 1);
});

test('Rent Is Due draws for two tapped permanents and is sacrificed otherwise', () => {
  const game = newGame('Plains');
  const rent = put(game, 0, 'Rent Is Due');
  const [first, second] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  const before = game.players[0].hand.length;
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'yes'), 'the offer');
  choose(game, 'yes');
  if (game.pending) {
    choose(game, first.id, second.id);
  }
  assert.equal(game.players[0].hand.length, before + 1);
  assert.equal(onBf(game, rent), true);
  const lone = put(game, 1, 'Rent Is Due');
  until(game, x => x.turn === 2 && x.step === 'cleanup', "the opponent's end step");
  assert.equal(onBf(game, lone), false);
});

test("Rent Is Due is sacrificed, so it stays when it can't be sacrificed", () => {
  const game = newGame('Plains');
  const rent = put(game, 0, 'Rent Is Due', { kws: ["can't be sacrificed"] });
  until(game, x => x.turn === 2, 'the end of my turn');
  assert.equal(onBf(game, rent), true);
});

test('Villainous Wrath destroys every creature at once, so each sees the others die', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 5);
  put(game, 1, 'Agent Venom');
  put(game, 1, 'Bear Cub');
  const before = game.players[1].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Villainous Wrath').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].hand.length, before + 1, 'Agent Venom saw the Bear Cub die');
  assert.equal(game.players[1].life, 20 - 2 - 1);
});

test('Lady Octopus counts only the first two cards drawn each turn', () => {
  const game = newGame('Island');
  const lady = put(game, 0, 'Lady Octopus, Inspired Inventor');
  game.draw(0, 3);
  settle(game);
  assert.equal(lady.counters.ingenuity, 2);
  const bot = hand(game, 0, 'Spider-Bot');
  hand(game, 0, 'Iron Spider, Stark Upgrade');
  ok(game, 0, { type: 'activate', permanent: lady.id, ability: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the choice of artifact');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [bot.id],
  );
  choose(game, bot.id);
  settle(game);
  assert.equal(named(game, 'Spider-Bot').length, 1);
});

test('The Death of Gwen Stacy takes 3 life from each player who keeps their hand', () => {
  const game = newGame('Swamp');
  const saga = put(game, 0, 'The Death of Gwen Stacy');
  saga.counters.lore = 1;
  hand(game, 0, 'Bear Cub');
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.pending?.kind === 'choose' && x.pending.max === 1, 'the first choice');
  choose(game, game.pending.options[0].id);
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 1, 'the second choice');
  choose(game);
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [20, 17]);
});

test('Morlun enters with X counters and deals X damage', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Morlun, Devourer of Spiders').id, x: 3 });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  const [morlun] = named(game, 'Morlun, Devourer of Spiders');
  assert.equal(game.power(morlun), 5);
  assert.equal(game.players[1].life, 17);
  assert.equal(game.players[0].life, 23, 'lifelink');
});

test("Kraven's Last Hunt chooses its target once the cards are milled", () => {
  const game = newGame('Forest');
  const saga = put(game, 0, "Kraven's Last Hunt");
  const target = put(game, 1, 'Web-Warriors');
  game.players[0].library.unshift(makeCard(game, 0, 'Rhino, Barreling Brute'));
  saga.counters.lore = 0;
  game.putCounters(saga, 'lore', 1);
  until(game, x => x.stack.length === 1, 'chapter I');
  assert.deepEqual(game.stack[0].targets, [], 'no target yet');
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  assert.equal(game.players[0].graveyard.length, 5);
  ok(game, 0, { type: 'choose_targets', targets: [target.id] });
  settle(game);
  assert.equal(onBf(game, target), false, 'six damage from the Rhino card');
});

test('Spider-Man Noir rewards a creature that attacks alone', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Spider-Man Noir');
  const bear = put(game, 0, 'Bear Cub');
  combat(game, [bear]);
  assert.equal(bear.counters['+1/+1'], 1);
});

test('Friendly Neighborhood gives its ability to the enchanted land', () => {
  const game = newGame('Plains');
  const [land] = lands(game, 0, 'Plains', 2);
  const bear = put(game, 0, 'Bear Cub');
  put(game, 0, 'Friendly Neighborhood', { attachTo: land.id });
  const index = abilityAt(game, land, 'Target creature');
  ok(game, 0, { type: 'activate', permanent: land.id, ability: index, targets: [bear.id] });
  settle(game);
  assert.equal(game.power(bear), 3);
  assert.equal(land.tapped, true);
});

test('The Spot returns what it exiled when it goes to the bottom of the library', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 3);
  lands(game, 0, 'Plains', 2);
  const theirs = put(game, 1, 'Bear Cub');
  const dead = bury(game, 1, 'Web-Warriors');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Spot, Living Portal').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  ok(game, 0, { type: 'choose_targets', targets: [theirs.id, dead.id] });
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  const [spot] = named(game, 'The Spot, Living Portal');
  game.destroy(spot);
  settle(game);
  assert.equal(game.players[0].library.at(-1).name, 'The Spot, Living Portal');
  assert.equal(inZone(game, 1, 'hand', 'Bear Cub') && inZone(game, 1, 'hand', 'Web-Warriors'), true);
});

test('Shriek chooses the creature that cannot block only after the discard', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Shriek, Treblemaker');
  const blocker = put(game, 1, 'Bear Cub');
  const card = hand(game, 0, 'Swamp');
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the offer in my next first main phase');
  choose(game, card.id);
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  ok(game, 0, { type: 'choose_targets', targets: [blocker.id] });
  settle(game);
  assert.equal(game.kws(blocker).has("can't block"), true);
});

test('Spider-Sense counters a triggered ability but not an activated one', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 1, 'Forest', 3);
  lands(game, 1, 'Island', 4);
  const guy = put(game, 1, 'Guy in the Chair');
  put(game, 1, 'Web-Warriors');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  const sense = hand(game, 0, 'Spider-Sense');
  ok(game, 1, {
    type: 'activate',
    permanent: guy.id,
    ability: abilityAt(game, guy, 'Spider'),
    targets: [named(game, 'Web-Warriors')[0].id],
  });
  ok(game, 1, { type: 'pass' });
  rejected(game, 0, { type: 'cast', card: sense.id, targets: [game.stack[0].id] }, 'illegal_target');
  settle(game);
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Sun-Spider, Nimble Webber').id });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the enters trigger');
  until(game, x => x.prio === 0, 'my priority');
  ok(game, 0, { type: 'cast', card: sense.id, targets: [game.stack.at(-1).id] });
  settle(game);
  assert.equal(
    game.log.some((entry: any) => /trigger is countered/.test(entry.text ?? '')),
    true,
  );
});

test('The Soul Stone works only once it is harnessed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 7);
  const stone = put(game, 0, 'The Soul Stone');
  const bear = put(game, 0, 'Bear Cub');
  bury(game, 0, 'Web-Warriors');
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  assert.equal(named(game, 'Web-Warriors').length, 0, 'not harnessed yet');
  ok(game, 0, { type: 'activate', permanent: stone.id, ability: abilityAt(game, stone, 'Harness') });
  if (game.pending) {
    choose(game, bear.id);
  }
  settle(game);
  assert.equal(inZone(game, 0, 'exile', 'Bear Cub'), true);
  until(game, x => x.turn === 5 && x.pending?.kind === 'targets', 'the upkeep after');
  ok(game, 0, { type: 'choose_targets', targets: [game.players[0].graveyard[0].id] });
  settle(game);
  assert.equal(named(game, 'Web-Warriors').length, 1);
});

test('Iron Spider removes two counters from among artifacts to draw', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const iron = put(game, 0, 'Iron Spider, Stark Upgrade');
  const index = abilityAt(game, iron, 'Draw');
  rejected(game, 0, { type: 'activate', permanent: iron.id, ability: index }, 'cannot_pay');
  game.putCounters(iron, '+1/+1', 2);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: iron.id, ability: index });
  settle(game);
  assert.equal(iron.counters['+1/+1'], 0);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Urban Retreat comes in from the hand for a tapped creature', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const bear = put(game, 0, 'Bear Cub', { tapped: true });
  const retreat = hand(game, 0, 'Urban Retreat');
  ok(game, 0, { type: 'activate', permanent: retreat.id, ability: 0 });
  if (game.pending) {
    choose(game, bear.id);
  }
  settle(game);
  const [land] = named(game, 'Urban Retreat');
  assert.equal(land.tapped, true);
  assert.equal(inZone(game, 0, 'hand', 'Bear Cub'), true);
  assert.equal(game.players[0].landPlayed, 0, 'it was not played');
});

test('Passenger Ferry makes another attacker unblockable when {U} is paid', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const ferry = put(game, 0, 'Passenger Ferry');
  const [pilot, bear] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  ok(game, 0, { type: 'activate', permanent: ferry.id, ability: abilityAt(game, ferry, 'Crew') });
  if (game.pending) {
    choose(game, pilot.id);
  }
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [ferry.id, bear.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  choose(game, 'yes');
  until(game, x => x.pending?.kind === 'targets' || x.stack.at(-1)?.targets.length, 'the reflexive trigger');
  if (game.pending?.kind === 'targets') {
    ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  }
  until(game, x => !x.stack.length && !x.pending, 'it to resolve');
  assert.equal(game.kws(bear).has("can't be blocked"), true);
});

test('Parker Luck costs each player the mana value of the other card', () => {
  const game = newGame('Swamp', 'Swamp');
  put(game, 0, 'Parker Luck');
  game.players[0].library.unshift(makeCard(game, 0, 'Web-Warriors'));
  game.players[1].library.unshift(makeCard(game, 1, 'Bear Cub'));
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: ['P0', 'P1'] });
  settle(game);
  assert.deepEqual([game.players[0].life, game.players[1].life], [18, 15]);
  assert.equal(inZone(game, 0, 'hand', 'Web-Warriors') && inZone(game, 1, 'hand', 'Bear Cub'), true);
});

test("Mysterio's Illusions are exiled when he leaves", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  put(game, 0, 'Shriek, Treblemaker');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mysterio, Master of Illusion').id });
  settle(game);
  assert.equal(named(game, 'Illusion Villain').length, 2);
  game.destroy(named(game, 'Mysterio, Master of Illusion')[0]);
  settle(game);
  assert.equal(named(game, 'Illusion Villain').length, 0);
});

test('Spider-Man No More leaves a 1/1 Citizen with defender until it goes', () => {
  const game = newGame('Island');
  const cat = put(game, 1, 'Agent Venom');
  const aura = put(game, 0, 'Spider-Man No More', { attachTo: cat.id });
  assert.deepEqual([game.power(cat), game.toughness(cat)], [1, 1]);
  assert.deepEqual([...game.kws(cat)], ['defender']);
  assert.deepEqual(game.subtypes(cat), ['Citizen']);
  game.destroy(aura);
  assert.equal(game.kws(cat).has('menace'), true);
  assert.equal(game.power(cat), 2);
});

test('Kraven the Hunter watches for the largest creature an opponent controls', () => {
  const game = newGame('Forest');
  const kraven = put(game, 0, 'Kraven the Hunter');
  const small = put(game, 1, 'Bear Cub');
  const big = put(game, 1, 'Web-Warriors');
  game.destroy(small);
  settle(game);
  assert.equal(kraven.counters['+1/+1'] ?? 0, 0);
  game.destroy(big);
  settle(game);
  assert.equal(kraven.counters['+1/+1'], 1);
});

test('Venom trades a creature for cards and a permanent of that size', () => {
  const game = newGame('Swamp');
  const eddie = put(game, 0, 'Eddie Brock // Venom, Lethal Protector');
  game.transform(eddie);
  const food = put(game, 0, 'Web-Warriors');
  const big = hand(game, 0, 'Rhino, Barreling Brute');
  const fits = hand(game, 0, 'Agent Venom');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [eddie.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  choose(game, 'yes');
  if (game.pending?.options?.some((option: any) => option.id === food.id)) {
    choose(game, food.id);
  }
  until(game, x => x.pending?.kind === 'choose', 'the card to put onto the battlefield');
  assert.equal(
    game.pending.options.some((option: any) => option.id === big.id),
    false,
  );
  choose(game, fits.id);
  assert.equal(named(game, 'Agent Venom').length, 1);
  assert.equal(game.players[0].hand.length, 7 + 1 + 5);
});

test("Venom cannot sacrifice a creature that can't be sacrificed", () => {
  const game = newGame('Swamp');
  const eddie = put(game, 0, 'Eddie Brock // Venom, Lethal Protector');
  game.transform(eddie);
  const kept = put(game, 0, 'Web-Warriors', { kws: ["can't be sacrificed"] });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [eddie.id] });
  settle(game);
  assert.equal(onBf(game, kept), true);
});

test('Black Cat plays the cards she exiled with mana of any type', () => {
  const game = newGame('Swamp', 'Forest');
  lands(game, 0, 'Swamp', 7);
  const wanted = makeCard(game, 1, 'Bear Cub');
  game.players[1].library.unshift(wanted);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Black Cat, Cunning Thief').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.pending?.kind === 'choose', 'the nine cards');
  assert.equal(game.pending.options.length, 9);
  choose(game, wanted.id, game.pending.options[1].id);
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  assert.equal(game.players[1].library.length, 40 - 7 + 1 - 2);
  assert.deepEqual([game.sees(0, wanted), game.sees(1, wanted)], [true, false], 'exiled face down');
  ok(game, 0, { type: 'cast', card: wanted.id });
  settle(game);
  assert.equal(named(game, 'Bear Cub')[0].ctrl, 0);
});

test('Spider-Ham helps the animals his text names', () => {
  const game = newGame('Forest');
  put(game, 0, 'Spider-Ham, Peter Porker');
  const [bear, human] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Guy in the Chair')];
  assert.equal(game.power(bear), 3);
  assert.equal(game.power(human), 2);
  assert.equal(game.power(named(game, 'Spider-Ham, Peter Porker')[0]), 2);
});

test('Mary Jane Watson draws for the first Spider each turn only', () => {
  const game = newGame('Forest');
  put(game, 0, 'Mary Jane Watson');
  const before = game.players[0].hand.length;
  game.enter(makeCard(game, 0, 'Spider-Bot'), 0);
  game.enter(makeCard(game, 0, 'Spider-Bot'), 0);
  until(game, x => !x.stack.length && !x.trigQ.length, 'the triggers');
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Cheering Crowd pays whoever takes its offer', () => {
  const game = newGame('Forest');
  const crowd = put(game, 0, 'Cheering Crowd');
  until(game, x => x.turn === 2 && x.pending?.kind === 'choose' && x.pending.player === 1, "the opponent's offer");
  choose(game, 'yes');
  assert.equal(crowd.counters['+1/+1'], 1);
  assert.deepEqual(game.players[1].pool, [['C']]);
});

test("Spider-Woman taps the opponent's artifacts and creatures as they enter", () => {
  const game = newGame('Plains');
  put(game, 0, 'Spider-Woman, Stunning Savior');
  assert.equal(game.enter(makeCard(game, 1, 'Bear Cub'), 1).tapped, true);
  assert.equal(game.enter(makeCard(game, 1, 'Forest'), 1).tapped, false);
  assert.equal(game.enter(makeCard(game, 0, 'Bear Cub'), 0).tapped, false);
});

test('Biorganic Carapace draws a card for each modified creature', () => {
  const game = newGame('Island');
  const [bear, other] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  put(game, 0, 'Biorganic Carapace', { attachTo: bear.id });
  game.putCounters(other, '+1/+1', 1);
  put(game, 0, 'Skyward Spider');
  const before = game.players[0].hand.length;
  assert.equal(game.kws(named(game, 'Skyward Spider')[0]).has('flying'), false);
  combat(game, [bear]);
  assert.equal(game.players[1].life, 16);
  assert.equal(game.players[0].hand.length, before + 2);
});

test('Secret Identity sets the creature type and size until end of turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Secret Identity').id, mode: 1, targets: [bear.id] });
  settle(game);
  assert.deepEqual(game.subtypes(bear), ['Hero']);
  assert.deepEqual([game.power(bear), game.toughness(bear), game.kws(bear).has('flying')], [3, 4, true]);
});

test('Strength of Will turns damage into counters', () => {
  const game = newGame('Forest', 'Mountain');
  lands(game, 0, 'Forest', 2);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Strength of Will').id, targets: [bear.id] });
  settle(game);
  game.damagePerm(bear, 3, new Set(), 1);
  settle(game);
  assert.equal(onBf(game, bear), true);
  assert.equal(bear.counters['+1/+1'], 3);
});

test('Madame Web casts noncreature spells and Spiders from the top of the library', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  put(game, 0, 'Madame Web, Clairvoyant');
  const [bear, bot] = [makeCard(game, 0, 'Bear Cub'), makeCard(game, 0, 'Spider-Bot')];
  game.players[0].library.unshift(bear);
  rejected(game, 0, { type: 'cast', card: bear.id });
  game.players[0].library.unshift(bot);
  ok(game, 0, { type: 'cast', card: bot.id });
  assert.equal(game.players[0].library[0], bear);
});

test('Impostor Syndrome copies a nontoken creature that connects, without the legend', () => {
  const game = newGame('Island');
  put(game, 0, 'Impostor Syndrome');
  const venom = put(game, 0, 'Agent Venom');
  combat(game, [venom]);
  assert.equal(named(game, 'Agent Venom').length, 2);
});

test('Mister Negative draws for the life he gives away', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  lands(game, 0, 'Plains', 3);
  game.players[1].life = 14;
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mister Negative').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  choose(game, 'yes');
  assert.deepEqual([game.players[0].life, game.players[1].life], [14, 20]);
  assert.equal(game.players[0].hand.length, before + 6);
});

test('Green Goblin, Revenant draws for every card discarded this turn', () => {
  const game = newGame('Swamp');
  const goblin = put(game, 0, 'Green Goblin, Revenant');
  game.discardCards(0, [game.players[0].hand[0]]);
  const before = game.players[0].hand.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [goblin.id] });
  until(game, x => x.pending?.kind === 'choose', 'the discard');
  choose(game, game.pending.options[0].id);
  assert.equal(game.players[0].hand.length, before - 1 + 2);
});

test('Sandman is as large as his lands and brings one back with him', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const sandman = bury(game, 0, 'Sandman, Shifting Scoundrel');
  const land = bury(game, 0, 'Forest');
  ok(game, 0, { type: 'activate', permanent: sandman.id, ability: 0, targets: [land.id] });
  settle(game);
  const [onField] = named(game, 'Sandman, Shifting Scoundrel');
  assert.deepEqual([game.power(onField), game.toughness(onField), onField.tapped], [6, 6, true]);
  const kraven = put(game, 0, 'Kraven, Proud Predator');
  assert.deepEqual([game.power(kraven), game.toughness(kraven)], [3, 4]);
});

test('Living Brain animates an artifact for the turn', () => {
  const game = newGame('Forest');
  put(game, 0, 'Living Brain, Mechanical Marvel');
  const ferry = put(game, 0, 'Passenger Ferry', { tapped: true });
  until(game, x => x.pending?.kind === 'targets', 'the beginning of combat');
  ok(game, 0, { type: 'choose_targets', targets: [ferry.id] });
  until(game, x => !x.stack.length && !x.pending, 'it to resolve');
  assert.deepEqual([game.isCreature(ferry), game.power(ferry), ferry.tapped], [true, 3, false]);
});

test('Multiversal Passage is the basic land type chosen as it enters, and enters tapped unless 2 life is paid', () => {
  const game = newGame('Forest');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Multiversal Passage').id });
  choose(game, 'Island');
  choose(game, 'pay');
  const passage = game.battlefield.find((permanent: any) => permanent.card.name === 'Multiversal Passage');
  assert.deepEqual([passage.tapped, game.players[0].life], [false, 18]);
  assert.equal(game.hasType(passage, 'Island'), true);
  assert.equal(game.hasType(passage, 'Forest'), false);
  assert.deepEqual(game.sources(0, []).find((unit: any) => unit.perm === passage).colors, ['U']);
  until(game, x => x.turn === 3 && x.step === 'main1', "its controller's next turn");
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Multiversal Passage').id });
  choose(game, 'Swamp');
  choose(game, 'tapped');
  const second = game.battlefield.findLast((permanent: any) => permanent.card.name === 'Multiversal Passage');
  assert.deepEqual([second.tapped, game.players[0].life, game.hasType(second, 'Swamp')], [true, 18, true]);
});

test('Superior Spider-Man copies a creature card in a graveyard with his own name, size and types, then exiles it', () => {
  const game = newGame('Island', 'Swamp');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Swamp', 2);
  const angel = bury(game, 1, 'Serra Angel');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Superior Spider-Man').id });
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, angel.id);
  const hero = game.battlefield.find((permanent: any) => permanent.card.name === 'Superior Spider-Man');
  assert.equal(game.nameOf(hero), 'Superior Spider-Man');
  assert.deepEqual([game.power(hero), game.toughness(hero)], [4, 4]);
  assert.ok(['Angel', 'Spider', 'Human', 'Hero'].every(type => game.hasType(hero, type)));
  assert.equal(game.kws(hero).has('flying'), true, 'he has the copied abilities');
  assert.equal(game.defOf(hero).legendary, false, 'and is not legendary, as the copied card is not');
  settle(game);
  assert.equal(inZone(game, 1, 'exile', 'Serra Angel'), true);
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Swamp', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Superior Spider-Man').id });
  settle(game);
  assert.equal(named(game, 'Serra Angel').length, 1, 'with nothing to copy he enters as himself, beside the copy');
  const himself = game.battlefield.findLast((permanent: any) => permanent.card.name === 'Superior Spider-Man');
  assert.equal(game.defOf(himself).name, 'Superior Spider-Man');
});

test('Anti-Venom turns damage into +1/+1 counters, and still gets them when the damage cannot be prevented', () => {
  const game = newGame('Plains');
  const venom = put(game, 0, 'Anti-Venom, Horrifying Healer');
  game.damagePerm(venom, 3, new Set(), 1);
  assert.deepEqual([venom.damage, venom.counters['+1/+1']], [0, 3]);
  game.players[1].stats.noPrevent = 1;
  game.damagePerm(venom, 2, new Set(), 1);
  assert.deepEqual([venom.damage, venom.counters['+1/+1']], [2, 5]);
});

test('Hydro-Man grows from blue spells as a creature and is a land that taps for blue until his next turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const hydro = put(game, 0, 'Hydro-Man, Fluid Felon');
  const bear = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unsummon').id, targets: [bear.id] });
  settle(game);
  assert.equal(game.power(hydro), 3);
  hydro.tapped = true;
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length, 'the end step');
  assert.deepEqual([hydro.tapped, game.isCreature(hydro), game.hasType(hydro, 'land')], [false, false, true]);
  assert.equal(game.hasType(hydro, 'Elemental'), false);
  assert.deepEqual(game.sources(0, []).find((unit: any) => unit.perm === hydro).colors, ['U']);
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  assert.equal(game.isCreature(hydro), false);
  until(game, x => x.turn === 3 && x.step === 'main1', 'his next turn');
  assert.equal(game.isCreature(hydro), true);
});

test('Gwenom lets you cast the top card of your library for life equal to its mana value', () => {
  const game = newGame('Swamp');
  const gwenom = put(game, 0, 'Gwenom, Remorseless');
  const bear = makeCard(game, 0, 'Bear Cub');
  game.players[0].library.unshift(bear);
  combat(game, [gwenom]);
  assert.equal(game.view(0).players[0].libraryTop, 'Bear Cub');
  const { life } = game.players[0];
  ok(game, 0, { type: 'cast', card: bear.id });
  settle(game);
  assert.equal(game.players[0].life, life - 2);
  assert.equal(named(game, 'Bear Cub').length, 1);
  // Cast this way, a spell with {X} has X = 0 and costs life equal to its mana value then.
  const morlun = makeCard(game, 0, 'Morlun, Devourer of Spiders');
  game.players[0].library.unshift(morlun);
  rejected(game, 0, { type: 'cast', card: morlun.id, x: 3 }, 'bad_action');
  ok(game, 0, { type: 'cast', card: morlun.id, x: 0 });
  until(game, x => x.pending?.kind === 'targets' || (!x.stack.length && !x.trigQ.length), 'Morlun to resolve');
  assert.equal(game.players[0].life, life - 4);
  assert.equal(named(game, 'Morlun, Devourer of Spiders')[0].counters['+1/+1'] ?? 0, 0);
});

test('Ghost-Spider removes two counters to exile a card, and grows when it is played from exile', () => {
  const game = newGame('Mountain');
  const gwen = put(game, 0, 'Gwen Stacy // Ghost-Spider');
  game.transform(gwen);
  gwen.counters['+1/+1'] = 1;
  gwen.counters.shield = 1;
  const land = makeCard(game, 0, 'Mountain');
  game.players[0].library.unshift(land);
  ok(game, 0, { type: 'activate', permanent: gwen.id, ability: abilityAt(game, gwen, 'Exile the top') });
  choose(game, 'shield');
  settle(game);
  assert.deepEqual([gwen.counters['+1/+1'], gwen.counters.shield], [0, 0]);
  ok(game, 0, { type: 'play_land', card: land.id });
  settle(game);
  assert.equal(gwen.counters['+1/+1'], 1);
});

test('Maximum Carnage makes creatures attack, and attack the player rather than a planeswalker', () => {
  const game = newGame('Mountain');
  const saga = put(game, 0, 'Maximum Carnage');
  const bear = put(game, 0, 'Bear Cub');
  const walker = put(game, 1, 'Chandra, Flameshaper');
  saga.counters.lore = 0;
  game.putCounters(saga, 'lore', 1);
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  rejected(game, 0, { type: 'declare_attackers', attackers: [] }, 'illegal_attack');
  rejected(
    game,
    0,
    { type: 'declare_attackers', attackers: [bear.id], attackTargets: { [bear.id]: walker.id } },
    'illegal_attack',
  );
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
});

test('Shadow of the Goblin deals 1 damage for a spell cast from anywhere but your hand', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Shadow of the Goblin');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  settle(game);
  assert.equal(game.players[1].life, 20);
  const exiled = makeCard(game, 0, 'Bear Cub');
  game.players[0].exile.push(exiled);
  game.grant(exiled, { by: 0, zone: 'exile' });
  ok(game, 0, { type: 'cast', card: exiled.id });
  settle(game);
  assert.equal(game.players[1].life, 19);
});

test('Spider-Verse copies the first spell each turn cast from outside your hand, and spares Spiders the legend rule', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  const verse = put(game, 0, 'Spider-Verse');
  put(game, 0, 'Spider-Ham, Peter Porker');
  put(game, 0, 'Spider-Ham, Peter Porker');
  settle(game);
  assert.equal(named(game, 'Spider-Ham, Peter Porker').length, 2);
  const cast = () => {
    const exiled = makeCard(game, 0, 'Bear Cub');
    game.players[0].exile.push(exiled);
    game.grant(exiled, { by: 0, zone: 'exile' });
    ok(game, 0, { type: 'cast', card: exiled.id });
  };
  cast();
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, 'yes');
  settle(game);
  const bears = named(game, 'Bear Cub');
  assert.equal(bears.length, 2);
  assert.equal(bears.filter((bear: any) => game.kws(bear).has('haste')).length, 1, 'the copy has haste');
  cast();
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 3, 'only once each turn');
  // Another Spider-Verse has its own once each turn, and its trigger still copies after it has left the battlefield.
  const other = put(game, 0, 'Spider-Verse');
  game.leave(verse, 'graveyard');
  cast();
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the trigger on the stack');
  game.leave(other, 'graveyard');
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt.startsWith('Legend rule'), 'the legend rule');
  choose(game, named(game, 'Spider-Ham, Peter Porker')[0].id);
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, 'yes');
  settle(game);
  assert.equal(named(game, 'Bear Cub').length, 5);
});

test('Ultimate Spider-Man doubles counters as you attack and turns colorless with Camouflage', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const spidey = put(game, 0, 'Miles Morales // Ultimate Spider-Man');
  game.transform(spidey);
  ok(game, 0, { type: 'activate', permanent: spidey.id, ability: abilityAt(game, spidey, 'Camouflage') });
  settle(game);
  assert.deepEqual([spidey.counters['+1/+1'], game.colorsOf(spidey).length], [1, 0]);
  assert.equal(game.kws(spidey).has('hexproof'), true);
  const bear = put(game, 0, 'Bear Cub');
  bear.counters['+1/+1'] = 1;
  combat(game, [spidey]);
  assert.deepEqual([spidey.counters['+1/+1'], bear.counters['+1/+1']], [2, 1], 'only Spiders and legends');
});

test('Supportive Parents taps two creatures for one mana of any colour', () => {
  const game = newGame('Forest');
  const parents = put(game, 0, 'Supportive Parents', { sick: true });
  put(game, 0, 'Bear Cub', { sick: true });
  ok(game, 0, { type: 'activate', permanent: parents.id, ability: abilityAt(game, parents, 'Add') });
  until(game, x => x.pending?.kind !== 'choose' || x.pending.min === 0, 'the payment');
  assert.equal(game.players[0].pool.length, 1);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 2);
});

test('Wall Crawl pumps Spiders, gains life for each, and stops defenders blocking them', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Wall Crawl').id });
  settle(game);
  const [spider] = named(game, 'Spider');
  assert.deepEqual([game.power(spider), game.players[0].life], [3, 21]);
  const wall = put(game, 1, 'Bear Cub', { kws: ['defender'] });
  const guard = put(game, 1, 'Bear Cub');
  spider.sick = false;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [spider.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: wall.id, attacker: spider.id }] });
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: guard.id, attacker: spider.id }] });
});

test("Jackal copies a creature spell whose mana value equals his power, and the copy isn't legendary", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  lands(game, 0, 'Mountain', 1);
  const jackal = put(game, 0, 'Jackal, Genius Geneticist');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  settle(game);
  assert.deepEqual([named(game, 'Bear Cub').length, jackal.counters['+1/+1'] ?? 0], [1, 0], 'mana value 2, power 1');
  game.putCounters(jackal, '+1/+1', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spider-Ham, Peter Porker').id });
  settle(game);
  const spiders = named(game, 'Spider-Ham, Peter Porker');
  assert.deepEqual([spiders.length, jackal.counters['+1/+1']], [2, 2]);
  assert.equal(spiders.filter((spider: any) => game.isLegendary(spider)).length, 1);
});

test('Interdimensional Web Watch makes two mana of any colours, only for spells cast from exile', () => {
  const game = newGame('Island');
  put(game, 0, 'Interdimensional Web Watch');
  const held = hand(game, 0, 'Bear Cub');
  rejected(game, 0, { type: 'cast', card: held.id });
  const exiled = makeCard(game, 0, 'Bear Cub');
  game.players[0].exile.push(exiled);
  game.grant(exiled, { by: 0, zone: 'exile' });
  ok(game, 0, { type: 'cast', card: exiled.id });
});

test("Peter Parker's Camera spends a film counter to copy an ability you control", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const camera = game.enter(makeCard(game, 0, "Peter Parker's Camera"), 0);
  assert.equal(camera.counters.film, 3);
  const bear = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Miles Morales // Ultimate Spider-Man').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id, null] });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the trigger on the stack');
  const [trigger] = game.stack.filter((item: any) => item.kind === 'ability');
  ok(game, 0, { type: 'activate', permanent: camera.id, ability: 0, targets: [trigger.id] });
  until(game, x => x.pending?.kind === 'targets', 'the copy targets');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id, null] });
  settle(game);
  assert.deepEqual([bear.counters['+1/+1'], camera.counters.film], [2, 2]);
});

test('Spider-Slayer destroys a Spider it deals damage to', () => {
  const game = newGame('Forest');
  const slayer = put(game, 0, 'Spider-Slayer, Hatred Honed');
  const spider = put(game, 1, 'Spinneret and Spiderling');
  const bear = put(game, 1, 'Bear Cub');
  game.damagePerm(bear, 1, new Set(), 0, slayer);
  game.damagePerm(spider, 1, new Set(), 0, slayer);
  settle(game);
  assert.deepEqual([onBf(game, spider), onBf(game, bear)], [false, true]);
});

test('Oscorp Industries costs 2 life only when it enters from a graveyard', () => {
  const game = newGame('Swamp');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Oscorp Industries').id });
  settle(game);
  assert.equal(game.players[0].life, 20);
  const card = hand(game, 0, 'Oscorp Industries');
  game.discardCards(0, [card]);
  game.gyWatch();
  game.players[0].landPlayed = 0;
  ok(game, 0, { type: 'play_land', card: card.id });
  settle(game);
  assert.equal(game.players[0].life, 18);
});

test('Electro keeps your red mana as steps and turns end, and leaving lets you pay X to deal X damage to a player', () => {
  const game = newGame('Mountain');
  const electro = put(game, 0, 'Electro, Assaulting Battery');
  game.players[0].pool.push(['R'], ['G']);
  until(game, x => x.step === 'main2', 'a later step');
  assert.deepEqual(game.players[0].pool, [['R']], 'the red mana stays and the green goes');
  until(game, x => x.turn === 2 && x.step === 'main1', 'the next turn');
  assert.deepEqual(game.players[0].pool, [['R']], 'it outlasts the turn');
  lands(game, 0, 'Mountain', 1);
  game.leave(electro, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the payment');
  ok(game, 0, { type: 'choose', ids: ['2'] });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18);
  assert.deepEqual(game.players[0].pool, []);
});

test('Green Goblin gives mayhem to the nonland cards you discarded this turn while they stay in the graveyard', () => {
  const game = newGame('Island');
  const goblin = put(game, 0, 'Norman Osborn // Green Goblin');
  game.transform(goblin);
  const spell = hand(game, 0, 'Norman Osborn // Green Goblin');
  const land = hand(game, 0, 'Island');
  game.discardCards(0, [spell, land], 0);
  assert.deepEqual(
    game.permits(0).map((permit: any) => permit.c),
    [spell],
  );
  game.move(spell, 'hand');
  game.bury(spell);
  assert.equal(game.permits(0).length, 0, 'put back without a discard, it has no mayhem');
});

test('Spider-Man 2099 cannot be cast during your first three turns', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  const spider = hand(game, 0, 'Spider-Man 2099');
  game.players[0].turns = 3;
  rejected(game, 0, { type: 'cast', card: spider.id });
  game.players[0].turns = 4;
  ok(game, 0, { type: 'cast', card: spider.id });
});

test('Rhino, Barreling Brute draws as it attacks only after a spell of mana value 4 or greater', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const rhino = put(game, 0, 'Rhino, Barreling Brute');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Goliath Daydreamer').id });
  settle(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [rhino.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Hide on the Ceiling exiles X artifacts and creatures until the next end step', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const bear = put(game, 1, 'Bear Cub');
  const treasure = put(game, 1, 'Treasure', { token: true });
  const lions = put(game, 0, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hide on the Ceiling').id, x: 2, targets: [bear.id, treasure.id] });
  resolveAll(game);
  assert.equal(game.battlefield.includes(bear), false);
  assert.equal(game.battlefield.includes(lions), true);
  until(game, x => x.battlefield.some((permanent: any) => permanent.card === bear.card), 'the Bear Cub to come back');
  assert.equal(game.turn, 1);
  assert.equal(game.battlefield.find((permanent: any) => permanent.card === bear.card).ctrl, 1);
  assert.equal(game.battlefield.includes(treasure), false, 'a token does not come back');
});

test("Lizard, Connors's Curse makes another creature a green 4/4 Lizard with no abilities", () => {
  const game = newGame();
  const sky = put(game, 1, 'Leonin Skyhunter');
  game.enter(game.newCard("Lizard, Connors's Curse", 0), 0);
  chooseTargets(game, [sky.id]);
  settle(game);
  assert.deepEqual([game.power(sky), game.toughness(sky)], [4, 4]);
  assert.deepEqual(game.subtypes(sky), ['Lizard']);
  assert.deepEqual(game.colorsOf(sky), ['G']);
  assert.equal(game.kws(sky).has('flying'), false);
});

test('Carnage returns a small creature card that must attack and is sacrificed after it hits a player', () => {
  const game = newGame('Swamp', 'Swamp');
  const lionsCard = makeCard(game, 0, 'Savannah Lions');
  game.players[0].graveyard.push(lionsCard);
  game.enter(game.newCard('Carnage, Crimson Chaos', 0), 0);
  chooseTargets(game, [lionsCard.id]);
  settle(game);
  const lions = game.battlefield.find((x: any) => x.card === lionsCard);
  assert.ok(lions);
  assert.equal(game.kws(lions).has('must attack'), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'my next turn');
  combat(game, [lions]);
  assert.equal(game.battlefield.includes(lions), false, 'sacrificed after it dealt combat damage to a player');
});

test('Symbiote Spider-Man from the graveyard gives a creature a counter and its combat damage trigger', () => {
  const game = newGame('Island', 'Island');
  const card = makeCard(game, 0, 'Symbiote Spider-Man');
  game.players[0].graveyard.push(card);
  const lions = put(game, 0, 'Savannah Lions');
  lands(game, 0, 'Island', 3);
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0, targets: [lions.id] });
  settle(game);
  assert.equal(lions.counters['+1/+1'], 1);
  assert.equal(game.players[0].exile.includes(card), true);
  const inHand = game.players[0].hand.length;
  const graveyard = game.players[0].graveyard.length;
  combat(game, [lions]);
  settle(game);
  assert.equal(game.players[0].hand.length, inHand + 1, 'one of the three cards seen goes to the hand');
  assert.equal(game.players[0].graveyard.length, graveyard + 2);
});

test('Spinneret and Spiderling exiles the top card of its controller’s library when it deals 4 or more damage at once', () => {
  const game = newGame();
  const spinneret = put(game, 0, 'Spinneret and Spiderling');
  game.damagePlayer(1, 3, new Set(), 0, spinneret);
  game.flushDamage();
  settle(game);
  assert.equal(game.players[0].exile.length, 0);
  game.damagePlayer(1, 2, new Set(), 0, spinneret);
  game.damagePlayer(1, 2, new Set(), 0, spinneret);
  game.flushDamage();
  settle(game);
  assert.equal(game.players[0].exile.length, 1, 'two hits at one time add up to four');
});

test('Spider-Man 2099 deals damage equal to his last known power after he has left', () => {
  const game = newGame('Island');
  const spidey = put(game, 0, 'Spider-Man 2099');
  game.turnLog.cast.push({ player: 0, from: 'graveyard' });
  until(game, x => x.step === 'end' && x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', mode: game.pending.data.modes[0].mode, targets: ['P1'] });
  game.leave(spidey, 'hand');
  resolveAll(game);
  assert.equal(game.players[1].life, 18);
});

test('Kraven the Hunter compares a creature with those that died beside it', () => {
  const game = newGame('Forest');
  const kraven = put(game, 0, 'Kraven the Hunter');
  const before = game.players[0].hand.length;
  game.destroyAll([put(game, 1, 'Bear Cub'), put(game, 1, 'Web-Warriors')]);
  settle(game);
  assert.equal(kraven.counters['+1/+1'], 1, 'only the largest of them triggered');
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Carnage gives its abilities to a creature that enters with a riot choice', () => {
  const game = newGame('Swamp', 'Swamp');
  put(game, 0, 'Spider-Punk');
  const spiderCard = bury(game, 0, 'Radioactive Spider');
  game.enter(game.newCard('Carnage, Crimson Chaos', 0), 0);
  chooseTargets(game, [spiderCard.id]);
  until(game, x => x.pending?.kind === 'choose' && /Riot/.test(x.pending.prompt ?? x.pending.text ?? ''), 'riot');
  choose(game, 'counter');
  settle(game);
  const spider = game.battlefield.find((x: any) => x.card === spiderCard);
  assert.ok(spider);
  assert.equal(game.kws(spider).has('must attack'), true);
});

test('Cheering Crowd: the player who takes the offer is the one who puts the counter', () => {
  const game = newGame('Forest');
  const crowd = put(game, 0, 'Cheering Crowd');
  until(game, x => x.turn === 2 && x.pending?.kind === 'choose' && x.pending.player === 1, "the opponent's offer");
  game.players[0].stats.extraPlusOne = 1;
  choose(game, 'yes');
  assert.equal(crowd.counters['+1/+1'], 1, 'the opponent put it, so the bonus for your own counters does not apply');
});

test('The Spot returns only the exiled cards that are still the objects he exiled', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 3);
  lands(game, 0, 'Plains', 2);
  const theirs = put(game, 1, 'Bear Cub');
  const dead = bury(game, 1, 'Web-Warriors');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Spot, Living Portal').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  ok(game, 0, { type: 'choose_targets', targets: [theirs.id, dead.id] });
  settle(game);
  // The graveyard card leaves exile and comes back: a new object, which his dies trigger does not return.
  game.move(dead, 'hand');
  game.move(dead, 'exile');
  game.destroy(named(game, 'The Spot, Living Portal')[0]);
  settle(game);
  assert.equal(inZone(game, 1, 'hand', 'Bear Cub'), true);
  assert.equal(inZone(game, 1, 'exile', 'Web-Warriors'), true);
});

test('The Spot does nothing when he has left the graveyard before his dies trigger resolves', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 3);
  lands(game, 0, 'Plains', 2);
  const theirs = put(game, 1, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Spot, Living Portal').id });
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  ok(game, 0, { type: 'choose_targets', targets: [theirs.id] });
  settle(game);
  const [spot] = named(game, 'The Spot, Living Portal');
  game.destroy(spot);
  // He goes to exile and back to the graveyard before the trigger resolves, so he is a new object there.
  game.move(spot.card, 'exile');
  game.move(spot.card, 'graveyard');
  settle(game);
  assert.equal(inZone(game, 0, 'graveyard', 'The Spot, Living Portal'), true);
  assert.equal(inZone(game, 1, 'exile', 'Bear Cub'), true);
});

test('Superior Spider-Man does not exile a copied card that left the graveyard and came back', () => {
  const game = newGame('Island', 'Swamp');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Swamp', 2);
  const angel = bury(game, 1, 'Serra Angel');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Superior Spider-Man').id });
  until(game, x => x.pending?.kind === 'choose', 'the copy choice');
  choose(game, angel.id);
  game.move(angel, 'hand');
  game.move(angel, 'graveyard');
  settle(game);
  assert.equal(inZone(game, 1, 'graveyard', 'Serra Angel'), true);
});

test("Living Brain doesn't untap an artifact that can't become untapped", () => {
  const game = newGame('Forest');
  put(game, 0, 'Living Brain, Mechanical Marvel');
  const ferry = put(game, 0, 'Passenger Ferry', { tapped: true, kws: ["can't become untapped"] });
  until(game, x => x.pending?.kind === 'targets', 'the beginning of combat');
  ok(game, 0, { type: 'choose_targets', targets: [ferry.id] });
  until(game, x => !x.stack.length && !x.pending, 'it to resolve');
  assert.deepEqual([game.isCreature(ferry), ferry.tapped], [true, true]);
});

test('Mister Negative draws for the life he actually lost, after a replacement doubles it', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  lands(game, 0, 'Plains', 3);
  put(game, 1, 'Bloodletter of Aclazotz');
  game.players[1].life = 14;
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mister Negative').id });
  until(game, x => x.pending?.kind === 'targets', 'the target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.pending?.kind === 'choose', 'the offer');
  // Bloodletter doubles life loss during its controller's turn, as if this happened then.
  game.active = 1;
  choose(game, 'yes');
  game.active = 0;
  assert.equal(game.players[0].life, 8);
  assert.equal(game.players[0].hand.length, before + 12);
});

test('Daily Bugle Building targets only a creature that is legendary now', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const bugle = put(game, 0, 'Daily Bugle Building');
  const hero = put(game, 0, 'Anti-Venom, Horrifying Healer');
  const copy = put(game, 0, 'Anti-Venom, Horrifying Healer');
  copy.nonLegend = true;
  const index = abilityAt(game, bugle, 'Smear Campaign');
  rejected(game, 0, { type: 'activate', permanent: bugle.id, ability: index, targets: [copy.id] });
  ok(game, 0, { type: 'activate', permanent: bugle.id, ability: index, targets: [hero.id] });
  settle(game);
  assert.equal(game.kws(hero).has('menace'), true);
});

test('Urban Retreat does nothing if the card left the hand and came back before the ability resolved', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const bear = put(game, 0, 'Bear Cub', { tapped: true });
  const retreat = hand(game, 0, 'Urban Retreat');
  ok(game, 0, { type: 'activate', permanent: retreat.id, ability: 0 });
  if (game.pending) {
    choose(game, bear.id);
  }
  const player = game.players[0];
  player.hand = player.hand.filter((card: any) => card !== retreat);
  player.graveyard.push(retreat);
  player.graveyard = player.graveyard.filter((card: any) => card !== retreat);
  player.hand.push(retreat);
  settle(game);
  assert.equal(named(game, 'Urban Retreat').length, 0);
  assert.equal(inZone(game, 0, 'hand', 'Urban Retreat'), true);
});

test('Steel Wrecking Ball is discarded from the hand to destroy an artifact, and the discard is counted', () => {
  const game = newGame('Mountain', 'Forest');
  lands(game, 0, 'Mountain', 2);
  const train = put(game, 1, 'Subway Train');
  const ball = hand(game, 0, 'Steel Wrecking Ball');
  ok(game, 0, { type: 'activate', permanent: ball.id, ability: 0, targets: [train.id] });
  assert.equal(inZone(game, 0, 'graveyard', 'Steel Wrecking Ball'), true);
  assert.equal(game.players[0].stats.discarded, 1);
  settle(game);
  assert.equal(named(game, 'Subway Train').length, 0);
});

test("Web-Shooters gives the equipped creature an attack trigger that the creature's controller controls", () => {
  const game = newGame('Forest');
  const bear = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  // As if player 0 had gained control of a creature that player 1's Web-Shooters was attached to.
  put(game, 1, 'Web-Shooters', { attachTo: bear.id });
  assert.equal(game.kws(bear).has('reach'), true);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
  assert.equal(game.pending.player, 0);
  assert.deepEqual(
    game.pending.data.modes[0].targets[0].candidates,
    [theirs.id],
    'a creature an opponent of 0 controls',
  );
  chooseTargets(game, [theirs.id]);
  resolveAll(game);
  assert.equal(theirs.tapped, true);
});

test('Carnage gives its abilities to a creature that chose haste for riot, which keeps haste', () => {
  const game = newGame('Swamp', 'Swamp');
  put(game, 0, 'Spider-Punk');
  const spiderCard = bury(game, 0, 'Radioactive Spider');
  game.enter(game.newCard('Carnage, Crimson Chaos', 0), 0);
  chooseTargets(game, [spiderCard.id]);
  until(game, x => x.pending?.kind === 'choose' && /Riot/.test(x.pending.prompt ?? ''), 'riot');
  choose(game, 'haste');
  settle(game);
  const spider = game.battlefield.find((x: any) => x.card === spiderCard);
  assert.deepEqual([game.kws(spider).has('must attack'), game.kws(spider).has('haste')], [true, true]);
});
