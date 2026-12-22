import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { castPaid, grant, hand, lands, makeCard, newGame, ok, put, rejected, until } from '../rules/harness.ts';

// Checks for the hand-written Teenage Mutant Ninja Turtles cards, each driven through the engine as a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(card);
  return card;
};
// Attacks with the given creatures and stops in the declare blockers step with blockers declared.
const attackWith = (game: any, attackers: any[], blocks: [any, any][] = []) => {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: attackers.map(attacker => attacker.id) });
  until(game, x => x.step === 'declareBlockers', 'declare blockers');
  if (game.pending?.kind === 'blockers') {
    ok(game, 1, {
      type: 'declare_blockers',
      blocks: blocks.map(([blocker, attacker]) => ({ blocker: blocker.id, attacker: attacker.id })),
    });
  }
};
const ready = (permanent: any) => Object.assign(permanent, { sick: false });

test('sneak returns an unblocked attacker and the creature enters tapped and attacking', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  const blocked = ready(put(game, 0, 'Squirrelanoids'));
  const wall = put(game, 1, 'Squirrelanoids');
  const leo = hand(game, 0, 'Leonardo, Leader in Blue');
  rejected(game, 0, { type: 'cast', card: leo.id, sneak: bear.id }, 'sneak_cost');
  attackWith(game, [bear, blocked], [[wall, blocked]]);
  rejected(game, 0, { type: 'cast', card: leo.id, sneak: blocked.id }, 'sneak_cost');
  assert.deepEqual(game.legal(0).sneak[0].sneakOptions, [bear.id]);
  ok(game, 0, { type: 'cast', card: leo.id, sneak: bear.id });
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Squirrelanoids'),
    true,
  );
  settle(game);
  const [entered] = named(game, 'Leonardo, Leader in Blue');
  assert.equal(entered.tapped, true);
  assert.equal(
    game.combat.attackers.some((attack: any) => attack.id === entered.id),
    true,
  );
  assert.equal(game.power(entered), 4, 'his sneak cost was paid, so his team gets +2/+0');
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 16);
  assert.equal(game.defOf(entered).keywords.includes('flash'), false);
});

test('a creature cast normally does not count as sneaked', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Leonardo, Leader in Blue').id });
  settle(game);
  const [entered] = named(game, 'Leonardo, Leader in Blue');
  assert.equal(entered.tapped, false);
  assert.equal(game.power(entered), 2);
});

test("The Last Ronin's Technique makes attacking tokens only when its sneak cost was paid", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, "The Last Ronin's Technique").id });
  settle(game);
  const first = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(first.length, 3);
  assert.equal(
    first.every((permanent: any) => !permanent.tapped),
    true,
  );
  attackWith(game, [bear]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "The Last Ronin's Technique").id, sneak: bear.id });
  settle(game);
  const made = game.battlefield.filter((permanent: any) => permanent.token && !first.includes(permanent));
  assert.equal(made.length, 3);
  assert.equal(
    made.every((permanent: any) => permanent.tapped),
    true,
  );
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[1].life, 17);
});

test('Karai returns the card to the battlefield only on the turn her sneak cost was paid', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Swamp', 2);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  const dead = bury(game, 0, 'Squirrelanoids');
  attackWith(game, [bear]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Karai, Future of the Foot').id, sneak: bear.id });
  settle(game);
  until(game, x => x.pending?.kind === 'targets' || x.step === 'main2', 'her trigger');
  if (game.pending) {
    ok(game, 0, { type: 'choose_targets', targets: [dead.id] });
  }
  until(game, x => x.step === 'main2' && !x.stack.length && !x.pending, 'the second main phase');
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === dead),
    true,
  );
});

test("Leonardo's Technique refuses the same card twice", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const one = bury(game, 0, 'Squirrelanoids');
  const two = bury(game, 0, 'Squirrelanoids');
  const technique = hand(game, 0, "Leonardo's Technique");
  rejected(game, 0, { type: 'cast', card: technique.id, targets: [one.id, one.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: technique.id, targets: [one.id, two.id] });
  settle(game);
  assert.equal(named(game, 'Squirrelanoids').length, 2);
});

test('disappear abilities ask whether a permanent left under your control this turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const mikey = put(game, 0, 'Michelangelo, Game Master');
  const bear = put(game, 0, 'Squirrelanoids');
  until(game, x => x.step === 'main2', 'the second main phase');
  game.leave(bear, 'graveyard');
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(mikey.counters['+1/+1'], 1);
  until(game, x => x.active === 0 && x.step === 'main1', 'the next turn');
  until(game, x => x.active === 1, "the opponent's turn again");
  assert.equal(mikey.counters['+1/+1'], 1, 'nothing left this turn');
});

test('Michelangelo, Weirdness to 11 adds one to the +1/+1 counters put on your creatures', () => {
  const game = newGame('Forest');
  put(game, 0, 'Michelangelo, Weirdness to 11');
  const bear = put(game, 0, 'Squirrelanoids');
  const theirs = put(game, 1, 'Squirrelanoids');
  game.putCounters(bear, '+1/+1', 1);
  game.putCounters(theirs, '+1/+1', 1);
  assert.deepEqual([bear.counters['+1/+1'], theirs.counters['+1/+1']], [2, 1]);
});

test('a Mutagen token is spent at sorcery speed for a +1/+1 counter', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Crustacean Commando').id });
  settle(game);
  const [token] = named(game, 'Mutagen');
  const [crab] = named(game, 'Crustacean Commando');
  ok(game, 0, { type: 'activate', permanent: token.id, ability: 0, targets: [crab.id] });
  settle(game);
  assert.equal(crab.counters['+1/+1'], 1);
  assert.equal(named(game, 'Mutagen').length, 0);
});

test("Shredder's Technique costs life only when an enchantment is destroyed", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const bear = put(game, 1, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Shredder's Technique").id, targets: [bear.id] });
  settle(game);
  assert.equal(game.players[0].life, 20);
  const aura = put(game, 1, "Leader's Talent");
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Shredder's Technique").id, targets: [aura.id] });
  settle(game);
  assert.equal(game.players[0].life, 18);
});

test("Michelangelo's Technique keeps the two creatures within the total mana value", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Squirrelanoids'), makeCard(game, 0, 'Foot Ninjas'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Michelangelo's Technique").id });
  until(game, x => x.pending?.kind === 'choose', 'the first pick');
  const ninjas = game.pending.options.find((option: any) => /Foot Ninjas/.test(option.label));
  ok(game, 0, { type: 'choose', ids: [ninjas.id] });
  settle(game);
  assert.equal(named(game, 'Foot Ninjas').length, 1);
  assert.equal(named(game, 'Squirrelanoids').length, 0, 'a six-drop leaves no room for a second creature');
});

test('Stomped by the Foot shrinks more when a permanent was sacrificed for its kicker', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const fodder = put(game, 0, 'Squirrelanoids');
  const [big, bigger] = [put(game, 1, 'Foot Ninjas'), put(game, 1, 'Foot Ninjas')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Stomped by the Foot').id, targets: [big.id] });
  settle(game);
  assert.equal(game.toughness(big), 3);
  const stomp = hand(game, 0, 'Stomped by the Foot');
  ok(game, 0, { type: 'cast', card: stomp.id, targets: [bigger.id], kicked: true, sacrifice: fodder.id });
  settle(game);
  assert.equal(game.battlefield.includes(fodder), false);
  assert.equal(game.battlefield.includes(bigger), false);
});

test('Koya returns the exiled creature at the end step unless her controller pays', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const victim = put(game, 1, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Koya, Death from Above').id });
  until(game, x => x.pending?.kind === 'targets', 'her trigger');
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  settle(game);
  assert.equal(game.players[1].exile.includes(victim.card), true);
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(named(game, 'Squirrelanoids').length, 1, 'with no black mana to pay, it comes back');
});

test('Turncoat Kunoichi cast normally gives the creature back when she leaves', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const victim = put(game, 1, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Turncoat Kunoichi').id });
  until(game, x => x.pending?.kind === 'targets', 'her trigger');
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  settle(game);
  assert.equal(named(game, 'Squirrelanoids').length, 0);
  game.leave(named(game, 'Turncoat Kunoichi')[0], 'graveyard');
  assert.equal(named(game, 'Squirrelanoids').length, 1);
});

test('Paramecia Coloniex chooses its target only once it has been exiled', () => {
  const game = newGame('Swamp');
  const worm = put(game, 0, 'Paramecia Coloniex');
  const dead = bury(game, 0, 'Squirrelanoids');
  game.leave(worm, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the choice to exile it');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  ok(game, 0, { type: 'choose_targets', targets: [dead.id] });
  settle(game);
  assert.equal(game.players[0].library[0], dead);
  assert.equal(game.players[0].exile.includes(worm.card), true);
});

test('Putrid Pals enters with counters only if a permanent left under your control this turn', () => {
  const game = newGame('Swamp');
  const plain = put(game, 0, 'Putrid Pals');
  assert.equal(plain.counters['+1/+1'] ?? 0, 0);
  game.leave(plain, 'graveyard');
  assert.equal(put(game, 0, 'Putrid Pals').counters['+1/+1'], 2);
  assert.equal(put(game, 1, 'Putrid Pals').counters['+1/+1'] ?? 0, 0, 'nothing left under the opponent');
});

test('Don & Leo exile an artifact creature named by both targets once and bring it back', () => {
  const game = newGame('Plains');
  put(game, 0, 'Don & Leo, Problem Solvers');
  const robot = put(game, 0, 'Chrome Dome');
  until(game, x => x.pending?.kind === 'targets', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: [robot.id, robot.id] });
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(named(game, 'Chrome Dome').length, 1);
  assert.equal(game.battlefield.includes(robot), false, 'it is a new object');
});

test('Turtles Forever finds four names from the library and outside the game, and the opponent picks two', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const player = game.players[0];
  const inLibrary = ['Leonardo, Cutting Edge', 'Foot Ninjas', 'Splinter, Hamato Yoshi', 'Leonardo, Cutting Edge'];
  player.library.unshift(...inLibrary.map(name => makeCard(game, 0, name)));
  player.side = ['Karai, Future of the Foot', 'Venus, Torn Between Worlds'];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Turtles Forever').id });
  const picked: string[] = [];
  for (let i = 0; i < 4; i += 1) {
    until(game, x => x.pending?.kind === 'choose' && x.pending.player === 0, 'a card to find');
    const labels: string[] = game.pending.options.map((option: any) => option.label);
    assert.equal(
      labels.some(label => /Foot Ninjas/.test(label)),
      false,
      'not legendary',
    );
    assert.equal(
      labels.some(label => picked.some(name => label.startsWith(name))),
      false,
      'no name twice',
    );
    const option = game.pending.options[0];
    picked.push(option.label.replace(/ \(.*/, ''));
    ok(game, 0, { type: 'choose', ids: [option.id] });
  }
  until(game, x => x.pending?.player === 1, "the opponent's choice");
  const offered = game.pending.options;
  assert.equal(offered.length, 4);
  ok(game, 1, { type: 'choose', ids: [offered[0].id, offered[1].id] });
  settle(game);
  assert.equal(player.hand.length, 7 + 2);
  assert.equal(player.side.length, 0);
  const shuffledIn = player.library.filter((card: any) => /^(Karai|Venus)/.test(card.name));
  assert.equal(shuffledIn.length, 2, 'the two not chosen came from outside the game and are now in the library');
});

test('North Wind Avatar fetches from outside the game only when it was cast', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  lands(game, 0, 'Mountain', 1);
  game.players[0].side = ['Foot Ninjas'];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'North Wind Avatar').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of a card');
  ok(game, 0, { type: 'choose', ids: ['Foot Ninjas'] });
  settle(game);
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Foot Ninjas'),
    true,
  );
  game.players[0].side = ['Foot Ninjas'];
  game.enter(makeCard(game, 0, 'North Wind Avatar'), 0);
  settle(game);
  assert.deepEqual(game.players[0].side, ['Foot Ninjas'], 'put onto the battlefield without being cast');
});

test('Mondo Gecko takes the chosen colour and draws one card for each colour among your permanents', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const gecko = ready(put(game, 0, 'Mondo Gecko'));
  put(game, 0, 'Crustacean Commando');
  const fodder = hand(game, 0, 'Squirrelanoids');
  ok(game, 0, { type: 'activate', permanent: gecko.id, ability: 0 });
  ok(game, 0, { type: 'choose', ids: [fodder.id] });
  assert.equal(game.players[0].graveyard.includes(fodder), true, 'the discard is paid as a cost');
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt === 'Choose a color.', 'the colour choice');
  ok(game, 0, { type: 'choose', ids: ['red'] });
  settle(game);
  assert.deepEqual(game.colorsOf(gecko), ['R']);
  assert.equal(game.kws(gecko).has('hexproof from red'), true);
  const before = game.players[0].hand.length;
  attackWith(game, [gecko]);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[0].hand.length, before + 2, 'a red Gecko and a blue Commando make two colours');
});

// ------------------------------------------------------------------ cards finished on the second retry

// Declares attackers and stops at the first attack trigger that asks for targets.
const attackTrigger = (game: any, attackers: any[]) => {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: attackers.map(attacker => attacker.id) });
  until(game, x => x.pending?.kind === 'targets', 'the attack trigger');
};

test('Agent Bishop and Armaggon take up to that many different creatures', () => {
  const game = newGame('Plains');
  put(game, 0, 'Agent Bishop, Man in Black');
  const [one, two] = [put(game, 0, 'Squirrelanoids'), put(game, 1, 'Squirrelanoids')];
  until(game, x => x.pending?.kind === 'targets', 'the beginning of combat trigger');
  assert.equal(game.pending.data.modes[0].targets[1].distinct, 1);
  rejected(game, 0, { type: 'choose_targets', targets: [one.id, one.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [one.id, two.id] });
  settle(game);
  assert.deepEqual([one.counters['+1/+1'], two.counters['+1/+1']], [1, 1]);
  game.enter(makeCard(game, 0, 'Armaggon, Future Shark'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  rejected(game, 0, { type: 'choose_targets', targets: [one.id, two.id, two.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [two.id, null, null] });
  settle(game);
  assert.deepEqual([game.battlefield.includes(one), game.battlefield.includes(two)], [true, false]);
});

test("April O'Neil and Prehistoric Pet can't be blocked by creatures with too much power", () => {
  const game = newGame('Plains');
  const april = ready(put(game, 0, "April O'Neil, Kunoichi Trainee"));
  const pet = ready(put(game, 0, 'Prehistoric Pet'));
  const [small, big] = [put(game, 1, 'Squirrelanoids'), put(game, 1, 'Foot Ninjas')];
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [april.id, pet.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  assert.deepEqual(game.pending.data.blockOptions[april.id], [small.id]);
  assert.deepEqual(game.pending.data.blockOptions[pet.id], [small.id], 'a 1-power blocker is not greater');
  rejected(game, 1, { type: 'declare_blockers', blocks: [{ blocker: big.id, attacker: april.id }] }, 'illegal_block');
});

test("April O'Neil, Kunoichi Trainee scries 2, and the cards kept on top go back in the order chosen", () => {
  const game = newGame('Plains');
  const { library } = game.players[0];
  const [first, second] = library;
  game.enter(makeCard(game, 0, "April O'Neil, Kunoichi Trainee"), 0);
  until(game, x => x.pending?.kind === 'choose', 'the scry');
  ok(game, 0, { type: 'choose', ids: [] });
  assert.equal(game.pending?.kind, 'choose', 'the two cards left on top are put in order');
  ok(game, 0, { type: 'choose', ids: [second.id, first.id] });
  assert.deepEqual(library.slice(0, 2), [second, first]);
  assert.equal(game.players[0].stats.scried, 1);
});

test('Prehistoric Pet returns a creature only during its controller turn', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const pet = ready(put(game, 0, 'Prehistoric Pet'));
  const bear = put(game, 0, 'Squirrelanoids');
  until(game, x => x.active === 1 && x.prio === 0 && !x.pending, "priority on the opponent's turn");
  rejected(game, 0, { type: 'activate', permanent: pet.id, ability: 0, targets: [bear.id] }, 'timing');
  until(game, x => x.active === 0 && x.step === 'main1', 'the next turn');
  rejected(game, 0, { type: 'activate', permanent: pet.id, ability: 0, targets: [pet.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: pet.id, ability: 0, targets: [bear.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(bear.card), true);
});

test('Lita offers each of her modes once each turn', () => {
  const game = newGame('Plains');
  const lita = put(game, 0, 'Lita, Little Orphan Amphibian');
  const texts: number[] = [];
  for (let i = 0; i < 3; i += 1) {
    game.enter(makeCard(game, 0, 'Squirrelanoids'), 0);
    until(game, x => x.pending?.kind === 'targets' || x.stack.length > 0, 'her trigger');
    if (game.pending) {
      texts.push(game.pending.data.modes.length);
      ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
    } else {
      texts.push(1);
    }
    settle(game);
  }
  assert.deepEqual(texts, [3, 2, 1]);
  game.enter(makeCard(game, 0, 'Squirrelanoids'), 0);
  settle(game);
  assert.equal(lita.counters['+1/+1'], 1);
  assert.equal(named(game, 'Food').length, 1);
});

test('Quintessential Katana attaches to an entering Ninja, which untaps and gains life as it deals combat damage', () => {
  const game = newGame('Plains');
  const katana = put(game, 0, 'Quintessential Katana');
  const dome = game.enter(makeCard(game, 0, 'Chrome Dome'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the choice to attach');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(katana.attached, dome.id);
  assert.equal(game.power(dome), 2);
  ready(dome);
  attackWith(game, [dome]);
  until(game, x => x.step === 'main2' && !x.stack.length, 'the second main phase');
  assert.equal(game.players[1].life, 18);
  assert.equal(game.players[0].life, 22);
  assert.equal(dome.tapped, false, 'the creature untapped itself');
});

test('Uneasy Alliance stops its creature and later exiles it for a Ninja', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const victim = put(game, 1, 'Foot Ninjas');
  const aura = put(game, 0, 'Uneasy Alliance', { attachTo: victim.id });
  assert.equal(game.kws(victim).has("can't attack or block"), true);
  ok(game, 0, { type: 'activate', permanent: aura.id, ability: 0 });
  settle(game);
  assert.equal(game.players[1].exile.includes(victim.card), true);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token && permanent.ctrl === 0).length, 1);
});

test("April O'Neil, Hacktivist draws one card for each card type among the spells you cast", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  game.players[0].hand = [];
  put(game, 0, "April O'Neil, Hacktivist");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chrome Dome').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Everything Pizza').id });
  settle(game);
  const before = game.players[0].hand.length;
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(game.players[0].hand.length, before + 2, 'artifact and creature, with no subtypes counted');
});

test('Retro-Mutation makes a 0/1 Turtle with no abilities that cannot attack', () => {
  const game = newGame('Island');
  const bear = put(game, 1, 'Squirrelanoids');
  put(game, 0, 'Retro-Mutation', { attachTo: bear.id });
  assert.deepEqual([game.power(bear), game.toughness(bear)], [0, 1]);
  assert.deepEqual(game.subtypes(bear), ['Turtle']);
  assert.equal(game.kws(bear).has('deathtouch'), false);
  assert.equal(game.kws(bear).has("can't attack"), true);
  const van = put(game, 1, 'Turtle Van');
  put(game, 0, 'Retro-Mutation', { attachTo: van.id });
  assert.deepEqual(game.subtypes(van), ['Vehicle', 'Turtle'], 'a subtype that is not a creature type stays');
});

test('Casey Jones draws three and discards three at random at the beginning of the next upkeep only', () => {
  const game = newGame('Mountain');
  const player = game.players[0];
  player.hand = [];
  game.enter(makeCard(game, 0, 'Casey Jones, Vigilante'), 0);
  const start = player.hand.length;
  settle(game);
  assert.equal(player.hand.length, start + 3);
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(player.hand.length, start + 3, "nothing happens in the opponent's upkeep");
  until(game, x => x.active === 0 && x.step === 'main1', 'the next turn');
  assert.equal(player.hand.length, start + 1, 'three discarded, one drawn');
  assert.equal(player.graveyard.length, 3);
  until(game, x => x.active === 1, "the opponent's next turn");
  until(game, x => x.active === 0 && x.step === 'main1', 'the turn after');
  assert.equal(player.graveyard.length, 3, 'the delayed trigger happens once');
});

test('Raphael, Ninja Destroyer adds red mana as he is dealt damage, kept until end of turn', () => {
  const game = newGame('Mountain');
  const raph = put(game, 0, 'Raphael, Ninja Destroyer');
  game.damagePerm(raph, 2, new Set(), 1);
  settle(game);
  assert.equal(game.players[0].pool.length, 2);
  until(game, x => x.step === 'main2', 'the second main phase');
  assert.equal(game.players[0].pool.length, 2, 'the mana is not lost as steps end');
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(game.players[0].pool.length, 0);
});

test('Raphael, Ninja Destroyer triggers once for combat damage dealt at the same time, adding the total', () => {
  const game = newGame('Mountain');
  const raph = put(game, 0, 'Raphael, Ninja Destroyer');
  game.combatBatch += 1;
  game.inCombatDamage = true;
  game.damagePerm(raph, 1, new Set(), 1);
  game.damagePerm(raph, 2, new Set(), 1);
  game.inCombatDamage = false;
  assert.equal(game.trigQ.length, 1);
  settle(game);
  assert.equal(game.players[0].pool.length, 3);
});

test('Groundchuck & Dirtbag add {G} each time you tap a land for mana', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  put(game, 0, 'Groundchuck & Dirtbag');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chrome Dome').id });
  assert.deepEqual(game.players[0].pool, [['G'], ['G']]);
});

test('Michelangelo, Mutant BFF limits blockers of creatures with counters and makes Mutagen', () => {
  const game = newGame('Forest');
  game.enter(makeCard(game, 0, 'Michelangelo, Mutant BFF'), 0);
  settle(game);
  assert.equal(named(game, 'Mutagen').length, 1);
  const bear = put(game, 0, 'Squirrelanoids');
  const key = "can't be blocked by more than one creature";
  assert.equal(game.kws(bear).has(key), false);
  game.putCounters(bear, '+1/+1', 1);
  assert.equal(game.kws(bear).has(key), true);
});

test('Mona Lisa adds mana of one colour equal to her power', () => {
  const game = newGame('Forest');
  const mona = ready(put(game, 0, 'Mona Lisa, Science Geek'));
  game.putCounters(mona, '+1/+1', 2);
  ok(game, 0, { type: 'activate', permanent: mona.id, ability: 0, mode: 4 });
  assert.deepEqual(game.players[0].pool, [['G'], ['G'], ['G']]);
});

test('Don & Raph give the next noncreature spell this turn affinity for artifacts', () => {
  const game = newGame('Mountain');
  const duo = ready(put(game, 0, 'Don & Raph, Hard Science'));
  put(game, 0, 'Chrome Dome');
  put(game, 0, 'Chrome Dome');
  lands(game, 0, 'Mountain', 1);
  attackWith(game, [duo]);
  until(game, x => x.step === 'main2' && !x.stack.length, 'the second main phase');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mouser Foundry').id });
  settle(game);
  lands(game, 0, 'Mountain', 1);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Mouser Foundry').id }, 'insufficient_mana');
});

test('Mikey & Leo draw once each turn when you put a counter on your creature', () => {
  const game = newGame('Forest');
  put(game, 0, 'Mikey & Leo, Chaos & Order');
  const bear = put(game, 0, 'Squirrelanoids');
  const before = game.players[0].hand.length;
  game.putCounters(bear, '+1/+1', 1, false, 1);
  assert.equal(game.trigQ.length, 0, 'the opponent put that counter');
  game.putCounters(bear, '+1/+1', 1);
  game.putCounters(bear, '+1/+1', 1);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Mouser Mark III and Technodrome attack only when their conditions hold', () => {
  const game = newGame('Plains');
  const mouser = ready(put(game, 0, 'Mouser Mark III'));
  assert.notEqual(game.attackProblem(mouser, 1), null);
  const drome = ready(put(game, 0, 'Technodrome'));
  assert.equal(game.attackProblem(mouser, 1), null, 'another artifact is there now');
  assert.notEqual(game.attackProblem(drome, 1), null);
  const enemy = put(game, 1, 'Squirrelanoids');
  assert.notEqual(game.blockProblem(drome, enemy), null);
  game.putCounters(drome, '+1/+1', 3);
  assert.equal(game.attackProblem(drome, 1), null);
  assert.equal(game.blockProblem(drome, enemy), null);
});

test('Raph & Leo untap attackers and add a combat phase only in the first combat', () => {
  const game = newGame('Plains');
  const duo = ready(put(game, 0, 'Raph & Leo, Sibling Rivals'));
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  attackTrigger(game, [duo, bear]);
  ok(game, 0, { type: 'choose_targets', targets: [duo.id, bear.id] });
  settle(game);
  assert.deepEqual([duo.tapped, bear.tapped], [false, false]);
  until(game, x => x.pending?.kind === 'attackers', 'the additional combat');
  assert.equal(game.turn, 1);
  ok(game, 0, { type: 'declare_attackers', attackers: [duo.id] });
  until(game, x => x.step === 'main2' || !!x.pending, 'after the second attack');
  assert.equal(game.pending?.kind === 'targets', false, 'not the first combat phase');
});

test('Tokka & Rahzar punish a spell cast for less mana than its mana value', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  put(game, 0, 'Tokka & Rahzar, Terrible Twos');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Chrome Dome').id });
  settle(game);
  assert.equal(game.players[0].life, 20);
  game.castFree(0, hand(game, 0, 'Chrome Dome'));
  settle(game);
  assert.equal(game.players[0].life, 17);
});

test('Tokka & Rahzar do not count creatures tapped for convoke as mana spent', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  put(game, 0, 'Tokka & Rahzar, Terrible Twos');
  put(game, 0, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Winter, Team Player').id });
  settle(game);
  assert.equal(game.players[0].life, 17, 'three mana and two creatures paid for a spell of mana value 5');
});

for (const [crewer, counters] of [
  ['Leonardo, Cutting Edge', 2],
  ["April O'Neil, Hacktivist", 1],
] as const) {
  test(`Turtle Van puts ${counters} counter(s) on ${crewer}, which crewed it`, () => {
    const game = newGame('Plains');
    const van = ready(put(game, 0, 'Turtle Van'));
    const crew = put(game, 0, crewer);
    const index = game.abilities(van).findIndex((ability: any) => /^Crew/.test(ability.text));
    ok(game, 0, { type: 'activate', permanent: van.id, ability: index });
    if (game.pending?.kind === 'choose') {
      ok(game, 0, { type: 'choose', ids: [crew.id] });
    }
    settle(game);
    attackTrigger(game, [van]);
    assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [crew.id]);
    ok(game, 0, { type: 'choose_targets', targets: [crew.id] });
    settle(game);
    assert.equal(crew.counters['+1/+1'], counters);
  });
}

test('Weather Maker removes charge counters for colourless mana or for damage', () => {
  const game = newGame('Plains');
  const maker = put(game, 0, 'Weather Maker');
  maker.counters.charge = 5;
  ok(game, 0, { type: 'activate', permanent: maker.id, ability: 0 });
  assert.deepEqual(game.players[0].pool, [['C'], ['C']]);
  assert.equal(maker.counters.charge, 3);
  maker.tapped = false;
  ok(game, 0, { type: 'activate', permanent: maker.id, ability: 1, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 17);
  maker.tapped = false;
  rejected(game, 0, { type: 'activate', permanent: maker.id, ability: 0 }, 'cannot_pay');
});

test('Dimensional Exile enchants only a basic land its controller controls, and exiles until it leaves', () => {
  const game = newGame('Plains', 'Plains');
  const plains = lands(game, 0, 'Plains', 2)[0];
  const lions = put(game, 1, 'Savannah Lions');
  const def = game.defOf(plains);
  assert.equal(def.basic, true);
  const aura = game.enter(game.newCard('Dimensional Exile', 0), 0, { attachTo: plains.id });
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the trigger');
  assert.equal(game.battlefield.includes(lions), false);
  game.leave(aura, 'graveyard');
  assert.equal(
    game.battlefield.some((x: any) => x.card === lions.card),
    true,
  );
  assert.equal(game.matches(game.defOf(aura).enchant, plains, 0), true);
  const opposing = lands(game, 1, 'Plains', 1)[0];
  assert.equal(game.matches(game.defOf(aura).enchant, opposing, 0), false);
});

test('Ninja Teen at level 3 lets a creature card in your graveyard be cast with sneak {3}{B}', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const teen = put(game, 0, 'Ninja Teen');
  game.turnFace(teen, 'Ninja Teen (level 3)');
  const runner = ready(put(game, 0, 'Squirrelanoids'));
  const buried = bury(game, 0, 'Squirrelanoids');
  assert.equal(game.power(runner), game.defOf(runner).power! + 1, 'level 2 gives creatures +1/+0');
  attackWith(game, [runner]);
  const option = game.legal(0).sneak.find((entry: any) => entry.card === buried.id);
  assert.equal(option.from, 'graveyard');
  const { life } = game.players[1];
  ok(game, 0, { type: 'cast', card: buried.id, sneak: runner.id });
  settle(game);
  assert.equal(game.players[1].life, life - 1, 'the returned creature left the battlefield');
  const entered = named(game, 'Squirrelanoids')[0];
  assert.ok(
    game.combat.attackers.some((attack: any) => attack.id === entered.id),
    'it entered attacking',
  );
});

test("The Last Ronin's Technique's sneaked tokens attack even after a question about a token replacement", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  const host = put(game, 0, 'Squirrelanoids');
  put(game, 0, 'Moonlit Meditation', { attachTo: host.id });
  attackWith(game, [bear]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "The Last Ronin's Technique").id, sneak: bear.id });
  until(game, x => x.pending?.kind === 'choose', 'the question about copies');
  settle(game);
  const made = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(made.length, 3);
  assert.ok(made.every((token: any) => game.combat.attackers.some((attack: any) => attack.id === token.id)));
});

test('Turncoat Kunoichi sneaked in exiles the creature for good even if she has left before her trigger resolves', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  lands(game, 0, 'Swamp', 1);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  const victim = put(game, 1, 'Foot Ninjas');
  attackWith(game, [bear]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Turncoat Kunoichi').id, sneak: bear.id });
  until(game, x => x.pending?.kind === 'targets', 'her trigger');
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  game.leave(named(game, 'Turncoat Kunoichi')[0], 'graveyard');
  settle(game);
  assert.equal(game.players[1].exile.includes(victim.card), true);
});

test("Kitsune's Technique mills, so the milled cards are counted as milled", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const before = game.players[1].library.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Kitsune's Technique").id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].library.length, before - Math.ceil(before / 2));
  assert.equal(game.players[1].stats.milled, Math.ceil(before / 2));
});

test('Triceraton Commander makes as many tokens as its X', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Triceraton Commander').id, x: 2 });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 2);
});

test('High-Flying Ace cannot target a creature with protection from white', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const ace = put(game, 0, 'High-Flying Ace');
  const shielded = put(game, 1, 'Squirrelanoids', { kws: ['protection from white'] });
  const plain = put(game, 1, 'Foot Ninjas');
  rejected(game, 0, { type: 'activate', permanent: ace.id, ability: 0, targets: [shielded.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: ace.id, ability: 0, targets: [plain.id] });
});

// Answers every "may" question with no until the stack is empty.
const decline = (game: any) => {
  const asked = (x: any) => x.pending?.options?.some((option: any) => option.id === 'no');
  for (;;) {
    until(game, x => asked(x) || (!x.stack.length && !x.trigQ.length && !x.pending), 'a question');
    if (!asked(game)) {
      return;
    }
    ok(game, game.pending.player, { type: 'choose', ids: ['no'] });
  }
};

test('South Wind Avatar drains once per life gain and gains life equal to the toughness of another creature that dies', () => {
  const game = newGame('Swamp');
  put(game, 0, 'South Wind Avatar');
  const ninjas = put(game, 0, 'Foot Ninjas');
  game.life(0, 1);
  settle(game);
  assert.equal(game.players[1].life, 19);
  const before = game.players[0].life;
  game.destroy(ninjas);
  settle(game);
  assert.equal(game.players[0].life, before + game.defOf(ninjas).toughness);
  assert.equal(game.players[1].life, 18, 'that life gain drains once more');
});

test('Turtles in Time returns every creature at once, so Super Shredder sees the other one leave', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  put(game, 0, 'Super Shredder');
  put(game, 0, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Turtles in Time').id });
  decline(game);
  assert.equal(game.log.filter((entry: any) => entry.text?.startsWith("Super Shredder's triggered")).length, 1);
});

test('Renet returns the permanents that entered this turn at once', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  put(game, 0, 'The Ooze');
  game.putCounters(put(game, 0, 'Squirrelanoids'), '+1/+1', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Renet, Temporal Apprentice').id });
  settle(game);
  assert.equal(named(game, 'The Ooze').length, 0);
  assert.equal(named(game, 'Mutagen').length, 1);
});

test("Broadcast Takeover does not untap an artifact that can't become untapped", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const cam = put(game, 1, 'Sewer-veillance Cam', { tapped: true });
  grant(game, cam, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Broadcast Takeover').id });
  settle(game);
  assert.equal(cam.ctrl, 0);
  assert.equal(cam.tapped, true);
});

test('Paramecia Coloniex does nothing once its card has left the graveyard and come back', () => {
  const game = newGame('Swamp');
  const worm = put(game, 0, 'Paramecia Coloniex');
  game.leave(worm, 'graveyard');
  game.move(worm.card, 'exile');
  game.move(worm.card, 'graveyard');
  settle(game);
  assert.equal(game.players[0].graveyard.includes(worm.card), true);
});

test('Pain 101 does not return a card that has become a new object in the graveyard', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const bear = put(game, 0, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pain 101').id, targets: [bear.id] });
  settle(game);
  game.destroy(bear);
  game.move(bear.card, 'exile');
  game.move(bear.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Squirrelanoids').length, 0);
  const other = put(game, 0, 'Squirrelanoids');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pain 101').id, targets: [other.id] });
  settle(game);
  game.destroy(other);
  settle(game);
  assert.equal(named(game, 'Squirrelanoids')[0]?.tapped, true, 'an ordinary death returns it tapped');
});

test('Tunnel Rats does not return once its card has left the graveyard and come back', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const rats = bury(game, 0, 'Tunnel Rats');
  ok(game, 0, { type: 'activate', permanent: rats.id, ability: 0 });
  game.move(rats, 'exile');
  game.move(rats, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Tunnel Rats').length, 0);
});

test('Rat King sacrifices its three Rats at once', () => {
  const game = newGame('Swamp');
  const king = put(game, 0, 'Rat King, Verminister');
  put(game, 0, 'Tunnel Rats');
  put(game, 0, 'Tunnel Rats');
  const dead = bury(game, 0, 'Squirrelanoids');
  const emit = game.emit.bind(game);
  let died = 0;
  game.emit = (on: string, ...rest: any[]) => {
    if (on === 'creaturesDied') {
      died += 1;
    }
    return emit(on, ...rest);
  };
  ok(game, 0, { type: 'activate', permanent: king.id, ability: 0, targets: [dead.id] });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: game.pending.options.map((option: any) => option.id) });
  }
  settle(game);
  assert.equal(died, 1);
  assert.equal(named(game, 'Squirrelanoids').length, 1);
});

test("Shredder's Armor's equip ability shows its own line", () => {
  const game = newGame('Swamp');
  const armor = put(game, 0, "Shredder's Armor");
  assert.match(game.defOf(armor).activated[0].text, /^Equip—/);
});

test("Splinter's Technique does not name the card it finds in the log", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  game.players[0].library.unshift(makeCard(game, 0, 'Foot Ninjas'));
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Splinter's Technique").id });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  const ninjas = game.pending.options.find((option: any) => /Foot Ninjas/.test(option.label));
  ok(game, 0, { type: 'choose', ids: [ninjas.id] });
  settle(game);
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Foot Ninjas'),
    true,
  );
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes('Foot Ninjas')),
    false,
  );
});

test("Sewer-veillance Cam does not untap a creature that can't become untapped", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const bear = put(game, 1, 'Squirrelanoids', { tapped: true });
  grant(game, bear, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sewer-veillance Cam').id });
  until(game, x => x.pending?.kind === 'targets', 'its trigger');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  until(game, x => x.pending?.kind === 'choose', 'tap or untap');
  ok(game, 0, { type: 'choose', ids: ['untap'] });
  settle(game);
  assert.equal(bear.tapped, true);
});

test('Mutagen Man creates his X Mutagen tokens in one event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Mutagen Man, Living Ooze').id, x: 2 });
  settle(game);
  assert.equal(named(game, 'Mutagen').length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Improvised Arsenal still makes its copy when it has left before the ability resolves', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const arsenal = put(game, 0, 'Improvised Arsenal');
  const ability = game.abilities(arsenal).findIndex((each: any) => each.text.includes('copy'));
  ok(game, 0, { type: 'activate', permanent: arsenal.id, ability });
  game.leave(arsenal, 'graveyard');
  settle(game);
  const copies = named(game, 'Improvised Arsenal');
  assert.equal(copies.length, 1);
  assert.equal(copies[0].token, true);
});

test('West Wind Avatar sacrifices the land it is given for life', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 7);
  const spare = put(game, 0, 'Forest');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'West Wind Avatar').id });
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 0, 'what to sacrifice');
  ok(game, 0, { type: 'choose', ids: [spare.id] });
  settle(game);
  assert.equal(game.battlefield.includes(spare), false);
  assert.equal(game.players[0].life, 23);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Mutant Chain Reaction cannot target an artifact with protection from green', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const shielded = put(game, 1, 'Mouser Foundry', { kws: ['protection from green'] });
  const plain = put(game, 1, 'Mouser Foundry');
  const card = hand(game, 0, 'Mutant Chain Reaction');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [shielded.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: card.id, targets: [plain.id] });
});

test("Raphael's Technique asks the active player first", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const card = hand(game, 0, "Raphael's Technique");
  until(game, x => x.turn === 2 && x.step === 'main1' && x.prio === 0 && !x.pending, "the opponent's main phase");
  ok(game, 0, { type: 'cast', card: card.id });
  until(game, x => x.pending?.kind === 'choose', 'the first question');
  assert.equal(game.pending.player, 1);
});

test('Bebop & Rocksteady sacrifice a permanent when no card is discarded', () => {
  const game = newGame('Swamp');
  const duo = ready(put(game, 0, 'Bebop & Rocksteady'));
  const spare = put(game, 0, 'Squirrelanoids');
  game.players[0].hand.length = 0;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [duo.id] });
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 0, 'what to sacrifice');
  ok(game, 0, { type: 'choose', ids: [spare.id] });
  settle(game);
  assert.equal(game.battlefield.includes(spare), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Brilliance Unleashed returns a noncreature artifact that is already a creature as it enters', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  lands(game, 0, 'Mountain', 1);
  const squad = put(game, 0, 'EPF Point Squad');
  const ooze = bury(game, 0, 'The Ooze');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Brilliance Unleashed').id, mode: 1, targets: [ooze.id] });
  settle(game);
  const [returned] = named(game, 'The Ooze');
  assert.equal(game.isCreature(returned), true);
  assert.equal(game.power(returned), 3);
  assert.equal(game.kws(returned).has('flying'), true);
  assert.equal(squad.counters['+1/+1'], 1, 'Alliance saw a creature enter');
});

test('Karai sneaked in returns the card to the battlefield even if she has left before her trigger resolves', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Swamp', 2);
  const bear = ready(put(game, 0, 'Squirrelanoids'));
  const dead = bury(game, 0, 'Squirrelanoids');
  attackWith(game, [bear]);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Karai, Future of the Foot').id, sneak: bear.id });
  until(game, x => x.pending?.kind === 'targets', 'her trigger');
  ok(game, 0, { type: 'choose_targets', targets: [dead.id] });
  game.leave(named(game, 'Karai, Future of the Foot')[0], 'graveyard');
  settle(game);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === dead),
    true,
  );
});

test("Chrome Dome's copy is sacrificed at the next end step", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  const dome = put(game, 0, 'Chrome Dome');
  const kitty = put(game, 0, 'Ice Cream Kitty');
  ok(game, 0, { type: 'activate', permanent: dome.id, ability: 0, targets: [kitty.id] });
  settle(game);
  assert.equal(named(game, 'Ice Cream Kitty').length, 2);
  until(game, x => named(x, 'Ice Cream Kitty').length === 1, 'the end step');
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('The Last Ronin destroys all creatures at once', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  lands(game, 0, 'Forest', 1);
  put(game, 0, 'Squirrelanoids');
  put(game, 1, 'Squirrelanoids');
  const emit = game.emit.bind(game);
  let died = 0;
  game.emit = (on: string, ...rest: any[]) => {
    if (on === 'creaturesDied') {
      died += 1;
    }
    return emit(on, ...rest);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'The Last Ronin').id });
  settle(game);
  assert.equal(named(game, 'Squirrelanoids').length, 0);
  assert.equal(died, 1);
});

test('North Wind Avatar does not name the card it takes from outside the game', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  lands(game, 0, 'Mountain', 1);
  game.players[0].side = ['Foot Ninjas'];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'North Wind Avatar').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of a card');
  ok(game, 0, { type: 'choose', ids: ['Foot Ninjas'] });
  settle(game);
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes('Foot Ninjas')),
    false,
  );
});

test('Pizza Face cannot target a creature with protection from black or shroud', () => {
  const game = newGame('Swamp');
  const pizza = put(game, 0, 'Pizza Face, Gastromancer');
  const shielded = put(game, 1, 'Squirrelanoids', { kws: ['protection from black'] });
  const shrouded = put(game, 1, 'Squirrelanoids', { kws: ['shroud'] });
  const plain = put(game, 1, 'Squirrelanoids');
  const [spec] = game.defOf(pizza).triggers.find((trigger: any) => trigger.on === 'endStep').modes[0].targets;
  const picks = game.candidates(spec, 0, pizza.id);
  assert.equal(picks.includes(shielded.id), false);
  assert.equal(picks.includes(shrouded.id), false);
  assert.equal(picks.includes(plain.id), true);
  assert.equal(picks.includes(pizza.id), false);
});

test('Escape Tunnel makes a creature with power 2 or less unblockable this turn', () => {
  const game = newGame('Swamp');
  const tunnel = put(game, 0, 'Escape Tunnel');
  const small = put(game, 0, 'Squirrelanoids');
  const big = Object.assign(put(game, 0, 'Squirrelanoids'), { counters: { '+1/+1': 2 } });
  rejected(game, 0, { type: 'activate', permanent: tunnel.id, ability: 1, targets: [big.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: tunnel.id, ability: 1, targets: [small.id] });
  settle(game);
  assert.equal(game.kws(small).has("can't be blocked"), true);
  assert.equal(game.kws(big).has("can't be blocked"), false);
  assert.equal(named(game, 'Escape Tunnel').length, 0);
});

test('Northampton Farm does not return a card that left exile and was exiled again', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const farm = put(game, 0, 'Northampton Farm');
  const first = put(game, 0, 'Squirrelanoids');
  const second = put(game, 0, 'Squirrelanoids');
  for (const target of [first, second]) {
    ok(game, 0, { type: 'activate', permanent: farm.id, ability: 0, targets: [target.id] });
    settle(game);
    farm.tapped = false;
  }
  game.move(first.card, 'hand');
  game.move(first.card, 'exile');
  ok(game, 0, { type: 'activate', permanent: farm.id, ability: 1 });
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the choice of a card');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [second.card.id],
  );
  ok(game, 0, { type: 'choose', ids: [second.card.id] });
  settle(game);
  assert.equal(named(game, 'Squirrelanoids').length, 1);
  assert.equal(game.players[0].exile.includes(first.card), true);
});

test('Does Machines at level 2 cannot return the same artifact card for both targets', () => {
  const game = newGame('Island');
  const machines = put(game, 0, 'Does Machines');
  const board = bury(game, 0, 'Skateboard');
  const jitte = bury(game, 0, 'Hard-Won Jitte');
  lands(game, 0, 'Island', 2);
  ok(game, 0, { type: 'activate', permanent: machines.id, ability: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the level 2 trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [board.id, board.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [board.id, jitte.id] });
  settle(game);
  assert.deepEqual(
    game.players[0].hand.filter((card: any) => card === board || card === jitte),
    [board, jitte],
  );
});

test('Transdimensional Bovine adds two mana of one chosen colour without using the stack', () => {
  const game = newGame('Plains');
  put(game, 0, 'Transdimensional Bovine');
  assert.ok(game.plan(0, { generic: 0, pips: ['G', 'G'] }), 'one tap makes {G}{G}');
  assert.equal(game.plan(0, { generic: 0, pips: ['G', 'U'] }), null, 'both mana are of one colour');
  game.pay(0, game.plan(0, { generic: 0, pips: ['U'] }));
  assert.deepEqual(game.players[0].pool, [['U']], 'the mana not spent is the same colour');
});

test('Omni-Cheese Pizza adds its mana without using the stack', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const pizza = put(game, 0, 'Omni-Cheese Pizza');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(game.battlefield.includes(pizza), false, 'it was sacrificed for the blue mana');
});

test('Savanti Romero counts the counters it had as it left when it is gone before its trigger resolves', () => {
  const game = newGame('Plains');
  const savanti = put(game, 0, "Savanti Romero, Time's Exile");
  savanti.counters['+1/+1'] = 2;
  until(game, x => x.stack.some((item: any) => item.source === savanti.id), 'the beginning of combat trigger');
  const before = game.players[0].hand.length;
  game.destroy(savanti);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
  assert.equal(game.players[0].life, 18);
});
