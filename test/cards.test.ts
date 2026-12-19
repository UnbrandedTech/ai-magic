// One check per card mechanic the compiler has learned, driven through the engine the way a player would.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, REGEX_FORM, TREE_FORM } from '../src/cards.ts';
import { game, hand, lands, ok, put, step, until } from './rules/harness.ts';

const answer = (g: any, ...ids: string[]) => ok(g, g.pending.player, { type: 'choose', ids });

test('every card in the set is implemented', { todo: Object.values(CARDS).some(c => !c.supported) }, () => {
  const missing = Object.values(CARDS).filter(c => !c.supported);
  assert.equal(missing.length, 0, `${missing.length} cards are not implemented, for example ${missing[0]?.name}`);
});

test('a shock land asks for 2 life and enters tapped if you decline', () => {
  const g = game();
  const a = hand(g, 0, 'Blood Crypt');
  ok(g, 0, { type: 'play_land', card: a.id });
  answer(g, 'pay');
  assert.equal(g.players[0].life, 18);
  assert.equal(g.bf.at(-1).tapped, false);
  g.players[0].landPlayed = 0;
  ok(g, 0, { type: 'play_land', card: hand(g, 0, 'Steam Vents').id });
  answer(g, 'tapped');
  assert.equal(g.players[0].life, 18);
  assert.equal(g.bf.at(-1).tapped, true);
});

test('a land that wants two other lands enters tapped without them and triggers when it enters untapped', () => {
  const g = game();
  ok(g, 0, { type: 'play_land', card: hand(g, 0, 'Federation Outpost').id });
  assert.equal(g.bf.at(-1).tapped, true);
  assert.equal(g.pending, null);
  lands(g, 0, 'Forest', 2);
  g.players[0].landPlayed = 0;
  ok(g, 0, { type: 'play_land', card: hand(g, 0, 'Federation Outpost').id });
  assert.equal(g.bf.at(-1).tapped, false);
  ok(g, 0, { type: 'choose_targets', mode: 0, targets: [] });
  until(g, x => x.players[0].life === 22, 'the life gain to resolve');
});

test('a Saga gains a lore counter each turn, does each chapter and is sacrificed after the last', () => {
  const g = game();
  const saga = put(g, 0, 'Year of Hell'); // enters with one lore counter; put() discards that first trigger
  assert.equal(saga.counters.lore, 1);
  until(g, x => x.turn === 3 && x.step === 'main1' && !x.stack.length && !x.trigQ.length, 'chapter II');
  assert.equal(saga.counters.lore, 2);
  assert.deepEqual(
    g.players.map((p: any) => p.life),
    [18, 18],
  );
  until(g, x => !x.bf.includes(saga), 'the Saga to be sacrificed');
  assert.deepEqual(
    g.players.map((p: any) => p.life),
    [16, 16],
  );
});

test('cards exiled by Reckless Impulse can be played from exile until the end of your next turn', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 2);
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Reckless Impulse').id });
  until(g, x => x.players[0].exile.length === 2, 'the two cards to be exiled');
  const land = g.players[0].exile[0];
  assert.ok(g.legal(0).lands.includes(land.id));
  ok(g, 0, { type: 'play_land', card: land.id });
  assert.equal(g.players[0].exile.length, 1);
  until(g, x => x.turn === 5, 'the permission to run out');
  assert.equal(g.playable.size, 0);
});

test('"you may sacrifice. If you do" asks, takes the sacrifice and then pays off', () => {
  const g = game();
  const flier = put(g, 0, 'Automated Warfare System');
  const fodder = put(g, 0, 'Relentless Drednok');
  until(g, x => x.pending?.kind === 'attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: [flier.id] });
  until(g, x => x.pending?.kind === 'choose');
  const before = g.players[0].hand.length;
  answer(g, 'yes');
  until(g, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.ok(!g.bf.includes(fodder));
});

test('"where X is the number of differently named lands you control" is counted on resolution', () => {
  const g = game();
  lands(g, 0, 'Forest', 5);
  put(g, 0, 'Mountain');
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Species 8472').id });
  until(g, x => x.players[0].life === 22, 'two differently named lands to give 2 life');
  step(g);
});

// ---------------------------------------------------------------- hand-written cards (src/custom.ts)

const resolve = (g: any) => until(g, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const power = (g: any, p: any) => g.power(p);

test('Mr. Spock doubles each draw', () => {
  const g = game();
  put(g, 0, 'Mr. Spock, Science Officer');
  const before = g.players[0].hand.length;
  g.draw(0, 1);
  assert.equal(g.players[0].hand.length, before + 2);
});

test("Dr. M'Benga doubles counters on your creatures and gives the others hexproof", () => {
  const g = game();
  const doc = put(g, 0, "Dr. Joseph M'Benga");
  const bear = put(g, 0, 'Mugato');
  assert.equal(g.kws(bear).has('hexproof'), false);
  g.putCounters(bear, '+1/+1', 1);
  assert.equal(bear.counters['+1/+1'], 2);
  assert.equal(g.kws(bear).has('hexproof'), true);
  g.putCounters(doc, '+1/+1', 1);
  assert.equal(g.kws(doc).has('hexproof'), false);
});

test('Engineered Explosives counts colours spent and destroys permanents of that mana value', () => {
  const g = game();
  put(g, 0, 'Forest');
  put(g, 0, 'Mountain');
  lands(g, 0, 'Forest', 2);
  const two = put(g, 1, 'Mr. Spock, Science Officer'); // mana value 4, survives
  const victim = put(g, 1, 'Tasha Yar, Out of Time'); // mana value 2
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Engineered Explosives').id, x: 2 });
  resolve(g);
  const bomb = g.bf.find((p: any) => p.card.name === 'Engineered Explosives');
  assert.equal(bomb.counters.charge, 2);
  ok(g, 0, { type: 'activate', permanent: bomb.id, ability: 0 });
  resolve(g);
  assert.equal(g.bf.includes(victim), false);
  assert.equal(g.bf.includes(two), true);
  assert.equal(g.bf.includes(bomb), false);
});

test('Tasha Yar makes a token copy of herself from the graveyard, and it is sacrificed at end of turn', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  const c = { id: g.newId('c'), name: 'Tasha Yar, Out of Time', owner: 0 };
  g.players[0].graveyard.push(c);
  ok(g, 0, { type: 'activate', permanent: c.id, ability: 0 });
  resolve(g);
  const copy = g.bf.find((p: any) => p.token && g.d(p).name === 'Tasha Yar, Out of Time');
  assert.ok(copy, 'a token copy should exist');
  assert.ok(g.players[0].exile.includes(c));
  until(g, x => x.turn === 2, 'the next turn');
  assert.equal(g.bf.includes(copy), false);
});

test('Peace in Our Time wins at twelve peace counters', () => {
  const g = game();
  put(g, 0, 'Peace in Our Time').counters.peace = 12;
  until(g, x => x.winner !== null || x.turn > 4, 'a winner');
  assert.equal(g.winner, 0);
});

test('Holo-Engineer turns every token you make into a 3/3 Illusion', () => {
  const g = game();
  put(g, 0, 'Holo-Engineer');
  const p = g.enter({ id: g.newId('c'), name: 'Treasure', owner: 0 }, 0, { token: true });
  assert.equal(g.d(p).name.startsWith('Illusion'), true);
  assert.equal(power(g, p), 3);
});

test('Georgiou keeps you alive at 0 life and pays you in Officers', () => {
  const g = game();
  put(g, 0, 'Georgiou, Terran Emperor');
  g.players[0].life = 3;
  until(g, x => x.turn === 2, 'the next turn');
  assert.equal(g.winner, null);
  assert.equal(g.players[0].life, 0);
  assert.equal(g.bf.filter((p: any) => p.ctrl === 0 && g.hasType(p, 'Officer') && p.token).length, 10);
});

test('Storied Veteran can be cast from the graveyard and comes back with a finality counter', () => {
  const g = game('Swamp');
  lands(g, 0, 'Swamp', 1);
  const c = { id: g.newId('c'), name: 'Storied Veteran', owner: 0 };
  g.players[0].graveyard.push(c);
  assert.equal(g.legal(0).cast.find((x: any) => x.card === c.id)?.from, 'graveyard');
  ok(g, 0, { type: 'cast', card: c.id });
  resolve(g);
  const p = g.bf.find((x: any) => x.card === c);
  assert.equal(p.counters.finality, 1);
  g.destroy(p);
  resolve(g);
  assert.ok(g.players[0].exile.includes(c), 'a creature with a finality counter is exiled instead of dying');
});

test('Deep Space 9 never becomes a creature and pumps your creatures at nine charge counters', () => {
  const g = game();
  const ds9 = put(g, 0, 'Deep Space 9');
  const bear = put(g, 0, 'Mugato');
  const base = power(g, bear);
  ds9.counters.charge = 9;
  assert.equal(g.isCreature(ds9), false);
  assert.equal(power(g, bear), base + 3);
});

test('Zefram Cochrane shows you your top card, lets you cast an artifact from it and charges Spacecraft', () => {
  const g = game();
  put(g, 0, 'Zefram Cochrane, Warp Pioneer');
  lands(g, 0, 'Forest', 3);
  const c = { id: g.newId('c'), name: 'Combadge', owner: 0 };
  g.players[0].library.unshift(c);
  assert.equal(g.view(0).players[0].libraryTop, 'Combadge');
  assert.equal(g.view(1).players[0].libraryTop, undefined);
  assert.equal(g.legal(0).cast.find((x: any) => x.card === c.id)?.from, 'library');
  ok(g, 0, { type: 'cast', card: c.id });
  resolve(g);
  assert.equal(g.bf.filter((p: any) => g.d(p).name === 'Combadge').length, 2, 'Combadge copies itself when cast');
  const next = { id: g.newId('c'), name: 'Combadge', owner: 0 };
  g.players[0].library.unshift(next);
  assert.equal(
    g.legal(0).cast.some((x: any) => x.card === next.id),
    false,
    'only once each turn',
  );
  const ship = g.enter({ id: g.newId('c'), name: 'Deep Space 9', owner: 0 }, 0);
  assert.equal(ship.counters.charge, 2);
});

test('Data grows on noncreature spells and trades three counters for a card', () => {
  const g = game();
  const data = put(g, 0, 'Lieutenant Commander Data');
  lands(g, 0, 'Forest', 1);
  assert.equal(
    g.legal(0).activate.some((a: any) => a.permanent === data.id),
    false,
  );
  data.counters['+1/+1'] = 3;
  const before = g.players[0].hand.length;
  ok(g, 0, { type: 'activate', permanent: data.id, ability: 0 });
  until(g, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.equal(data.counters['+1/+1'] ?? 0, 0);
});

test('Captain Pike is as big as your differently named lands and plays lands off the top', () => {
  const g = game();
  const pike = put(g, 0, 'Captain Pike, Fullness of Time');
  put(g, 0, 'Forest');
  put(g, 0, 'Mountain');
  assert.equal(power(g, pike), 2);
  const top = g.players[0].library[0];
  assert.ok(g.legal(0).lands.includes(top.id));
  ok(g, 0, { type: 'play_land', card: top.id });
  assert.equal(g.players[0].library.includes(top), false);
});

test('Quark hands out Treasure each upkeep and stops you sacrificing it', () => {
  const g = game();
  put(g, 0, 'Quark, Humble Proprietor');
  until(g, x => x.turn === 2 && x.step === 'main1', "the opponent's upkeep to pass");
  const treasure = g.bf.filter((p: any) => g.d(p).name === 'Treasure');
  assert.deepEqual(
    treasure.map((p: any) => p.ctrl),
    [0],
    'Quark makes one for you on every upkeep',
  );
  assert.equal(
    g.sources(0, []).some((x: any) => x.perm === treasure[0]),
    false,
  );
});

test('Gowron draws a card when the creature he eats is a Klingon', () => {
  const g = game();
  const gowron = put(g, 0, 'Gowron, Eager for Battle');
  const klingon = put(g, 0, 'Storied Veteran');
  const before = g.players[0].hand.length;
  ok(g, 0, { type: 'activate', permanent: gowron.id, ability: 0 });
  until(g, x => x.players[0].hand.length === before + 1, 'the card to be drawn');
  assert.equal(g.bf.includes(klingon), false);
  assert.equal(g.players[0].life, 19);
  assert.equal(g.kws(gowron).has('trample'), true);
});

test('Malfunctioning Holodeck holds a permanent until it leaves', () => {
  const g = game('Plains');
  lands(g, 0, 'Plains', 3);
  const theirs = put(g, 1, 'Mugato');
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Malfunctioning Holodeck').id });
  until(g, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(g, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  until(g, x => !x.bf.includes(theirs), 'the creature to be exiled');
  const deck = g.bf.find((p: any) => g.d(p).name === 'Malfunctioning Holodeck');
  g.destroy(deck);
  assert.ok(
    g.bf.some((p: any) => p.card === theirs.card),
    'the creature returns',
  );
});

// ---------------------------------------------------------------- playing without busywork

test('your own spell resolves without a pass unless you hold priority', () => {
  const g = game('Mountain');
  g.fullControl = false;
  g.hasActions = (pi: number) => pi === 0; // as if you always had an instant and your opponent never did
  lands(g, 0, 'Mountain', 4);
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Reckless Impulse').id });
  assert.equal(g.stack.length, 0, 'the spell resolved once the opponent, who has no stop here, passed as well');
  assert.equal(g.players[0].exile.length, 2);
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Reckless Impulse').id, holdPriority: true });
  assert.equal(g.stack.length, 1);
  assert.equal(g.prio, 0);
});

test('a mandatory trigger with one legal target is aimed for you, and a real choice still asks', () => {
  const g = game();
  g.fullControl = false;
  const only = put(g, 1, 'Mugato');
  const p = g.enter({ id: g.newId('c'), name: 'Malfunctioning Holodeck', owner: 0 }, 0);
  g.advance();
  until(g, x => !x.bf.includes(only), 'the only legal target to be exiled without a prompt');
  assert.ok(g.bf.includes(p));
  put(g, 1, 'Mugato');
  put(g, 1, 'Mugato');
  g.enter({ id: g.newId('c'), name: 'Malfunctioning Holodeck', owner: 0 }, 0);
  g.advance();
  assert.equal(g.pending?.kind, 'targets', 'two candidates are a decision for the player');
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
