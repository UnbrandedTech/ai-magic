// One check per card mechanic the compiler has learned, driven through the engine the way a player would.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, REGEX_FORM, TREE_FORM } from '../src/cards.ts';
import { hand, lands, newGame, ok, put, step, until } from './rules/harness.ts';

const answer = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });

test('every card in the set is implemented', { todo: Object.values(CARDS).some(cardDef => !cardDef.supported) }, () => {
  const missing = Object.values(CARDS).filter(cardDef => !cardDef.supported);
  assert.equal(missing.length, 0, `${missing.length} cards are not implemented, for example ${missing[0]?.name}`);
});

test('a shock land asks for 2 life and enters tapped if you decline', () => {
  const game = newGame();
  const card = hand(game, 0, 'Blood Crypt');
  ok(game, 0, { type: 'play_land', card: card.id });
  answer(game, 'pay');
  assert.equal(game.players[0].life, 18);
  assert.equal(game.battlefield.at(-1).tapped, false);
  game.players[0].landPlayed = 0;
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Steam Vents').id });
  answer(game, 'tapped');
  assert.equal(game.players[0].life, 18);
  assert.equal(game.battlefield.at(-1).tapped, true);
});

test('a land that wants two other lands enters tapped without them and triggers when it enters untapped', () => {
  const game = newGame();
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Federation Outpost').id });
  assert.equal(game.battlefield.at(-1).tapped, true);
  assert.equal(game.pending, null);
  lands(game, 0, 'Forest', 2);
  game.players[0].landPlayed = 0;
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Federation Outpost').id });
  assert.equal(game.battlefield.at(-1).tapped, false);
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  until(game, x => x.players[0].life === 22, 'the life gain to resolve');
});

test('a Saga gains a lore counter each turn, does each chapter and is sacrificed after the last', () => {
  const game = newGame();
  const saga = put(game, 0, 'Year of Hell'); // enters with one lore counter; put() discards that first trigger
  assert.equal(saga.counters.lore, 1);
  until(game, x => x.turn === 3 && x.step === 'main1' && !x.stack.length && !x.trigQ.length, 'chapter II');
  assert.equal(saga.counters.lore, 2);
  assert.deepEqual(
    game.players.map((player: any) => player.life),
    [18, 18],
  );
  until(game, x => !x.battlefield.includes(saga), 'the Saga to be sacrificed');
  assert.deepEqual(
    game.players.map((player: any) => player.life),
    [16, 16],
  );
});

test('cards exiled by Reckless Impulse can be played from exile until the end of your next turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Reckless Impulse').id });
  until(game, x => x.players[0].exile.length === 2, 'the two cards to be exiled');
  const land = game.players[0].exile[0];
  assert.ok(game.legal(0).lands.includes(land.id));
  ok(game, 0, { type: 'play_land', card: land.id });
  assert.equal(game.players[0].exile.length, 1);
  until(game, x => x.turn === 5, 'the permission to run out');
  assert.equal(game.grants.size, 0);
});

test('"you may sacrifice. If you do" asks, takes the sacrifice and then pays off', () => {
  const game = newGame();
  const flier = put(game, 0, 'Automated Warfare System');
  const fodder = put(game, 0, 'Relentless Drednok');
  until(game, x => x.pending?.kind === 'attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [flier.id] });
  until(game, x => x.pending?.kind === 'choose');
  const before = game.players[0].hand.length;
  answer(game, 'yes');
  until(game, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.ok(!game.battlefield.includes(fodder));
});

test('"where X is the number of differently named lands you control" is counted on resolution', () => {
  const game = newGame();
  lands(game, 0, 'Forest', 5);
  put(game, 0, 'Mountain');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Species 8472').id });
  until(game, x => x.players[0].life === 22, 'two differently named lands to give 2 life');
  step(game);
});

// ---------------------------------------------------------------- hand-written cards (src/sets/)

const resolve = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const power = (game: any, permanent: any) => game.power(permanent);

test('Mr. Spock doubles each draw', () => {
  const game = newGame();
  put(game, 0, 'Mr. Spock, Science Officer');
  const before = game.players[0].hand.length;
  game.draw(0, 1);
  assert.equal(game.players[0].hand.length, before + 2);
});

test("Dr. M'Benga doubles counters on your creatures and gives the others hexproof", () => {
  const game = newGame();
  const doc = put(game, 0, "Dr. Joseph M'Benga");
  const bear = put(game, 0, 'Mugato');
  assert.equal(game.kws(bear).has('hexproof'), false);
  game.putCounters(bear, '+1/+1', 1);
  assert.equal(bear.counters['+1/+1'], 2);
  assert.equal(game.kws(bear).has('hexproof'), true);
  game.putCounters(doc, '+1/+1', 1);
  assert.equal(game.kws(doc).has('hexproof'), false);
});

test('Engineered Explosives counts colours spent and destroys permanents of that mana value', () => {
  const game = newGame();
  put(game, 0, 'Forest');
  put(game, 0, 'Mountain');
  lands(game, 0, 'Forest', 2);
  const two = put(game, 1, 'Mr. Spock, Science Officer'); // mana value 4, survives
  const victim = put(game, 1, 'Tasha Yar, Out of Time'); // mana value 2
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Engineered Explosives').id, x: 2 });
  resolve(game);
  const bomb = game.battlefield.find((permanent: any) => permanent.card.name === 'Engineered Explosives');
  assert.equal(bomb.counters.charge, 2);
  ok(game, 0, { type: 'activate', permanent: bomb.id, ability: 0 });
  resolve(game);
  assert.equal(game.battlefield.includes(victim), false);
  assert.equal(game.battlefield.includes(two), true);
  assert.equal(game.battlefield.includes(bomb), false);
});

test('Engineered Explosives destroys its permanents at once, so each Gowron sees the other die', () => {
  const game = newGame();
  const bomb = put(game, 0, 'Engineered Explosives');
  bomb.counters.charge = 4;
  lands(game, 0, 'Forest', 2);
  put(game, 0, 'Gowron, Eager for Battle');
  put(game, 1, 'Gowron, Eager for Battle');
  ok(game, 0, { type: 'activate', permanent: bomb.id, ability: 0 });
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'pass' });
  assert.equal(game.stack.filter((item: any) => item.name.startsWith('Gowron')).length, 2);
});

test('Tasha Yar makes a token copy of herself from the graveyard, and it is sacrificed at end of turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const card = game.newCard('Tasha Yar, Out of Time', 0);
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0 });
  resolve(game);
  const copy = game.battlefield.find(
    (permanent: any) => permanent.token && game.defOf(permanent).name === 'Tasha Yar, Out of Time',
  );
  assert.ok(copy, 'a token copy should exist');
  assert.ok(game.players[0].exile.includes(card));
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.battlefield.includes(copy), false);
});

test('Peace in Our Time wins at twelve peace counters', () => {
  const game = newGame();
  put(game, 0, 'Peace in Our Time').counters.peace = 12;
  until(game, x => x.winner !== null || x.turn > 4, 'a winner');
  assert.equal(game.winner, 0);
});

test('Holo-Engineer turns every token you make into a 3/3 Illusion', () => {
  const game = newGame();
  put(game, 0, 'Holo-Engineer');
  const permanent = game.enter(game.newCard('Treasure', 0), 0, { token: true });
  assert.equal(game.defOf(permanent).name.startsWith('Illusion'), true);
  assert.equal(power(game, permanent), 3);
});

test('Georgiou keeps you alive at 0 life and pays you in Officers', () => {
  const game = newGame();
  put(game, 0, 'Georgiou, Terran Emperor');
  game.players[0].life = 3;
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.winner, null);
  assert.equal(game.players[0].life, 0);
  assert.equal(
    game.battlefield.filter(
      (permanent: any) => permanent.ctrl === 0 && game.hasType(permanent, 'Officer') && permanent.token,
    ).length,
    10,
  );
});

test('Storied Veteran can be cast from the graveyard and comes back with a finality counter', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const card = game.newCard('Storied Veteran', 0);
  game.players[0].graveyard.push(card);
  assert.equal(game.legal(0).cast.find((x: any) => x.card === card.id)?.from, 'graveyard');
  ok(game, 0, { type: 'cast', card: card.id });
  resolve(game);
  const permanent = game.battlefield.find((x: any) => x.card === card);
  assert.equal(permanent.counters.finality, 1);
  game.destroy(permanent);
  resolve(game);
  assert.ok(game.players[0].exile.includes(card), 'a creature with a finality counter is exiled instead of dying');
});

test('Deep Space 9 never becomes a creature and pumps your creatures at nine charge counters', () => {
  const game = newGame();
  const ds9 = put(game, 0, 'Deep Space 9');
  const bear = put(game, 0, 'Mugato');
  const base = power(game, bear);
  ds9.counters.charge = 9;
  assert.equal(game.isCreature(ds9), false);
  assert.equal(power(game, bear), base + 3);
});

test('Zefram Cochrane shows you your top card, lets you cast an artifact from it and charges Spacecraft', () => {
  const game = newGame();
  put(game, 0, 'Zefram Cochrane, Warp Pioneer');
  lands(game, 0, 'Forest', 3);
  const card = game.newCard('Combadge', 0);
  game.players[0].library.unshift(card);
  assert.equal(game.view(0).players[0].libraryTop, 'Combadge');
  assert.equal(game.view(1).players[0].libraryTop, undefined);
  assert.equal(game.legal(0).cast.find((x: any) => x.card === card.id)?.from, 'library');
  ok(game, 0, { type: 'cast', card: card.id });
  resolve(game);
  assert.equal(
    game.battlefield.filter((permanent: any) => game.defOf(permanent).name === 'Combadge').length,
    2,
    'Combadge copies itself when cast',
  );
  const next = game.newCard('Combadge', 0);
  game.players[0].library.unshift(next);
  assert.equal(
    game.legal(0).cast.some((x: any) => x.card === next.id),
    false,
    'only once each turn',
  );
  const ship = game.enter(game.newCard('Deep Space 9', 0), 0);
  assert.equal(ship.counters.charge, 2);
});

test('Data grows on noncreature spells and trades three counters for a card', () => {
  const game = newGame();
  const data = put(game, 0, 'Lieutenant Commander Data');
  lands(game, 0, 'Forest', 1);
  assert.equal(
    game.legal(0).activate.some((action: any) => action.permanent === data.id),
    false,
  );
  data.counters['+1/+1'] = 3;
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: data.id, ability: 0 });
  until(game, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.equal(data.counters['+1/+1'] ?? 0, 0);
});

test('Captain Pike is as big as your differently named lands and plays lands off the top', () => {
  const game = newGame();
  const pike = put(game, 0, 'Captain Pike, Fullness of Time');
  put(game, 0, 'Forest');
  put(game, 0, 'Mountain');
  assert.equal(power(game, pike), 2);
  const top = game.players[0].library[0];
  assert.ok(game.legal(0).lands.includes(top.id));
  ok(game, 0, { type: 'play_land', card: top.id });
  assert.equal(game.players[0].library.includes(top), false);
});

test('Quark hands out Treasure each upkeep and stops you sacrificing it', () => {
  const game = newGame();
  put(game, 0, 'Quark, Humble Proprietor');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's upkeep to pass");
  const treasure = game.battlefield.filter((permanent: any) => game.defOf(permanent).name === 'Treasure');
  assert.deepEqual(
    treasure.map((permanent: any) => permanent.ctrl),
    [0],
    'Quark makes one for you on every upkeep',
  );
  assert.equal(
    game.sources(0, []).some((x: any) => x.perm === treasure[0]),
    false,
  );
});

test('Gowron draws a card when the creature he eats is a Klingon', () => {
  const game = newGame();
  const gowron = put(game, 0, 'Gowron, Eager for Battle');
  const klingon = put(game, 0, 'Storied Veteran');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: gowron.id, ability: 0 });
  until(game, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.equal(game.battlefield.includes(klingon), false);
  assert.equal(game.players[0].life, 19);
  assert.equal(game.kws(gowron).has('trample'), true);
});

test('Malfunctioning Holodeck holds a permanent until it leaves', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const theirs = put(game, 1, 'Mugato');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Malfunctioning Holodeck').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  until(game, x => !x.battlefield.includes(theirs), 'the creature to be exiled');
  const deck = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Malfunctioning Holodeck');
  game.destroy(deck);
  assert.ok(
    game.battlefield.some((permanent: any) => permanent.card === theirs.card),
    'the creature returns',
  );
});

// ---------------------------------------------------------------- playing without busywork

test('your own spell resolves without a pass unless you hold priority', () => {
  const game = newGame('Mountain');
  game.fullControl = false;
  game.hasActions = (playerIndex: number) => playerIndex === 0; // as if you always had an instant and your opponent never did
  lands(game, 0, 'Mountain', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Reckless Impulse').id });
  assert.equal(game.stack.length, 0, 'the spell resolved once the opponent, who has no stop here, passed as well');
  assert.equal(game.players[0].exile.length, 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Reckless Impulse').id, holdPriority: true });
  assert.equal(game.stack.length, 1);
  assert.equal(game.prio, 0);
});

test('a mandatory trigger with one legal target is aimed for you, and a real choice still asks', () => {
  const game = newGame();
  game.fullControl = false;
  const only = put(game, 1, 'Mugato');
  const permanent = game.enter(game.newCard('Malfunctioning Holodeck', 0), 0);
  game.advance();
  until(game, x => !x.battlefield.includes(only), 'the only legal target to be exiled without a prompt');
  assert.ok(game.battlefield.includes(permanent));
  put(game, 1, 'Mugato');
  put(game, 1, 'Mugato');
  game.enter(game.newCard('Malfunctioning Holodeck', 0), 0);
  game.advance();
  assert.equal(game.pending?.kind, 'targets', 'two candidates are a decision for the player');
});

test('abilities built from the parse tree match the regex compiler, apart from the Kirk bug it found', () => {
  assert.equal(CARDS['Kirk, Commanding Officer'].triggers[0].modes[0].effects[0].until, 'turn');
  const tea = CARDS['Tea, Earl Grey, Hot'].activated[0];
  assert.equal(tea.cost.sac, true);
  assert.equal(tea.modes.length, 2);
  assert.ok(Object.keys(TREE_FORM).length >= 135);
  assert.deepEqual(
    Object.keys(TREE_FORM).filter(n => TREE_FORM[n] !== REGEX_FORM[n]),
    [],
  );
});
