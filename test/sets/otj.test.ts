import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def } from '../../src/cards.ts';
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

// Checks for the hand-written cards of Outlaws of Thunder Junction, each driven through the engine the way a
// player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const myNextTurn = (game: any) => {
  const { turn } = game;
  until(game, x => x.turn === turn + 2 && x.step === 'main1' && !x.pending && !x.stack.length, 'my next turn');
};
const saddleUp = (game: any, mount: any, ...riders: any[]) => {
  ok(game, 0, { type: 'activate', permanent: mount.id, ability: abilityAt(game, mount, 'Saddle') });
  for (const rider of riders) {
    ok(game, 0, { type: 'choose', ids: [rider.id] });
  }
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: [] });
  }
  settle(game);
};

test('a plotted card waits in exile and is cast for free on a later turn', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const card = hand(game, 0, 'Stagecoach Security');
  assert.deepEqual(
    game.legal(0).plot.map((option: any) => option.card),
    [card.id],
  );
  ok(game, 0, { type: 'plot', card: card.id });
  assert.equal(game.players[0].exile.includes(card), true);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 4, 'the plot cost was paid');
  rejected(game, 0, { type: 'cast', card: card.id }, 'timing');
  myNextTurn(game);
  for (const land of game.battlefield) {
    land.tapped = true;
  }
  assert.equal(
    game.legal(0).cast.some((option: any) => option.card === card.id),
    true,
  );
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  const [security] = named(game, 'Stagecoach Security');
  assert.equal(game.power(security), 5, 'its enters ability pumped it');
});

test('a plotted card cannot be plotted without the mana, or outside the main phase', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const card = hand(game, 0, 'Stagecoach Security');
  rejected(game, 0, { type: 'plot', card: card.id }, 'insufficient_mana');
  assert.equal(game.legal(0).plot.length, 0);
});

test('a Mount triggers on attacking only while saddled', () => {
  const game = newGame('Plains');
  const bighorn = put(game, 0, 'Bridled Bighorn');
  const keeper = put(game, 0, 'Sterling Keykeeper');
  const small = put(game, 0, 'Nurturing Pixie');
  settle(game);
  saddleUp(game, bighorn, small, keeper);
  assert.equal(keeper.tapped && small.tapped, true, 'both riders were needed for total power 2');
  combat(game, [bighorn]);
  settle(game);
  assert.equal(named(game, 'Sheep').length, 1);
  myNextTurn(game);
  combat(game, [bighorn]);
  settle(game);
  assert.equal(named(game, 'Sheep').length, 1, 'it is no longer saddled on a later turn');
});

test('saddle needs enough total power', () => {
  const game = newGame('Plains');
  const bighorn = put(game, 0, 'Bridled Bighorn');
  put(game, 0, 'Nurturing Pixie');
  settle(game);
  rejected(game, 0, { type: 'activate', permanent: bighorn.id, ability: abilityAt(game, bighorn, 'Saddle') });
});

test('a spree spell costs its base cost plus the cost of every mode chosen', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const relic = put(game, 1, 'Thunder Lasso');
  const aura = put(game, 1, 'Lassoed by the Law');
  settle(game);
  const raid = hand(game, 0, 'Requisition Raid');
  const option = game.legal(0).cast.find((entry: any) => entry.card === raid.id);
  assert.deepEqual(
    option.modes.map((mode: any) => mode.mode),
    [0, 1, 3],
    'with two lands only the single modes can be paid for',
  );
  rejected(game, 0, { type: 'cast', card: raid.id, mode: 2, targets: [relic.id, aura.id] }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: raid.id, mode: 0, targets: [relic.id] });
  settle(game);
  assert.equal(named(game, 'Thunder Lasso').length, 0);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped).length, 2);
  lands(game, 0, 'Plains', 3);
  const second = hand(game, 0, 'Requisition Raid');
  const mine = put(game, 0, 'Sterling Keykeeper');
  ok(game, 0, { type: 'cast', card: second.id, mode: 5, targets: [aura.id, 'P0'] });
  settle(game);
  assert.equal(named(game, 'Lassoed by the Law').length, 0);
  assert.equal(mine.counters['+1/+1'], 1);
});

test('Getaway Glamer destroys only a creature nothing out-powers', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const small = put(game, 1, 'Sterling Keykeeper');
  const big = put(game, 1, 'Bridled Bighorn');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Getaway Glamer').id, mode: 1, targets: [small.id] });
  settle(game);
  assert.equal(game.battlefield.includes(small), true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Getaway Glamer').id, mode: 1, targets: [big.id] });
  settle(game);
  assert.equal(game.battlefield.includes(big), false);
});

test('Steer Clear looks for a Mount as it is cast', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const mount = put(game, 0, 'Bridled Bighorn', { sick: false });
  const blocker = put(game, 1, 'Bounding Felidar');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [mount.id] });
  until(game, x => x.pending?.kind === 'blockers', 'declare blockers');
  ok(game, 1, { type: 'declare_blockers', blocks: [{ blocker: blocker.id, attacker: mount.id }] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Steer Clear').id, targets: [blocker.id] });
  until(game, x => !x.stack.length, 'the spell to resolve');
  assert.equal(blocker.damage, 4);
});

test('Shepherd of the Clouds returns the card to the battlefield only beside a Mount', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 10);
  const first = makeCard(game, 0, 'Sterling Keykeeper');
  const second = makeCard(game, 0, 'Nurturing Pixie');
  game.players[0].graveyard.push(first, second);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shepherd of the Clouds').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: [second.id] });
  settle(game);
  assert.equal(game.players[0].hand.includes(second), true);
  put(game, 0, 'Trained Arynx');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shepherd of the Clouds').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: [first.id] });
  settle(game);
  assert.equal(named(game, 'Sterling Keykeeper').length, 1);
});

test('Thunder Salvo counts the other spells cast this turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  const target = put(game, 1, 'Bounding Felidar');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thunder Salvo').id, targets: [target.id] });
  settle(game);
  assert.equal(target.damage, 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thunder Salvo').id, targets: [target.id] });
  settle(game);
  assert.equal(target.damage, 5, 'the second one deals 3');
});

test('Caught in the Crossfire tells outlaws from the rest', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const outlaw = put(game, 1, 'Sterling Keykeeper');
  const sheep = put(game, 1, 'Bridled Bighorn');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Caught in the Crossfire').id, mode: 0 });
  settle(game);
  assert.equal(game.battlefield.includes(outlaw), false);
  assert.equal(sheep.damage, 0);
});

test('Hell to Pay turns excess damage into tapped Treasures', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const target = put(game, 1, 'Sterling Keykeeper');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hell to Pay').id, x: 5, targets: [target.id] });
  settle(game);
  const made = named(game, 'Treasure');
  assert.equal(made.length, 3);
  assert.equal(
    made.every((permanent: any) => permanent.tapped),
    true,
  );
});

test('Longhorn Sharpshooter shoots when it becomes plotted', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  ok(game, 0, { type: 'plot', card: hand(game, 0, 'Longhorn Sharpshooter').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18, 'it deals 2 damage');
});

test('Unscrupulous Contractor chooses its target only after the sacrifice', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const fodder = put(game, 0, 'Nezumi Linkbreaker');
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unscrupulous Contractor').id });
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice choice');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.kind === 'choose', 'the creature to sacrifice');
  ok(game, 0, { type: 'choose', ids: [fodder.id] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.players[1].life === 18, 'the opponent to lose 2 life');
  assert.equal(game.players[1].hand.length, 9);
  assert.equal(
    game.stack.some((item: any) => item.name.startsWith('Unscrupulous Contractor')),
    false,
    'its enters ability triggers once',
  );
});

test('Hell to Pay counts the excess damage actually dealt, after replacement effects', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  put(game, 0, 'Tomik, Izzet Sparkmage');
  const target = put(game, 1, 'Sterling Keykeeper');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hell to Pay').id, x: 5, targets: [target.id] });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 4, 'Tomik made it 6 damage to a 2/2');
});

test('Pitiless Carnage draws only for the permanents actually sacrificed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const kept = put(game, 0, 'Sterling Keykeeper', { kws: ["can't be sacrificed"] });
  const gone = put(game, 0, 'Nezumi Linkbreaker');
  const carnage = hand(game, 0, 'Pitiless Carnage');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: carnage.id });
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice choice');
  ok(game, 0, { type: 'choose', ids: [kept.id, gone.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before, 'one card cast, one card drawn');
});

test('Highway Robbery does not offer to sacrifice a land that could not be sacrificed', () => {
  const game = newGame('Mountain');
  for (let i = 0; i < 2; i += 1) {
    put(game, 0, 'Mountain', { kws: ["can't be sacrificed"] });
  }
  const robbery = hand(game, 0, 'Highway Robbery');
  game.players[0].hand = [robbery];
  game.fullControl = true;
  ok(game, 0, { type: 'cast', card: robbery.id });
  until(game, x => x.pending?.kind === 'choose', 'the choice');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    ['no'],
  );
});

test('Rooftop Assassin can destroy a creature dealt wither damage, which marks none', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const target = put(game, 1, 'Sterling Keykeeper');
  game.damagePerm(target, 1, new Set(['wither']), 0, undefined);
  assert.equal(target.damage, 0);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rooftop Assassin').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: [target.id] });
  settle(game);
  assert.equal(game.battlefield.includes(target), false);
});

test('two targets of one phrase must differ', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  lands(game, 0, 'Mountain', 5);
  const mine = put(game, 0, 'Sterling Keykeeper');
  const theirs = put(game, 1, 'Bridled Bighorn');
  const grift = hand(game, 0, 'Shifting Grift');
  rejected(game, 0, { type: 'cast', card: grift.id, mode: 0, targets: [mine.id, mine.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: grift.id, mode: 0, targets: [mine.id, theirs.id] });
  settle(game);
  assert.deepEqual([mine.ctrl, theirs.ctrl], [1, 0]);
  const shot = hand(game, 0, 'Trick Shot');
  const token = put(game, 1, 'Mercenary', { token: true });
  rejected(game, 0, { type: 'cast', card: shot.id, targets: [token.id, token.id] }, 'illegal_target');
});

test('Lively Dirge returns at most two creature cards with total mana value 4', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const cards = ['Bridled Bighorn', 'Sterling Keykeeper', 'Armored Armadillo', 'Nezumi Linkbreaker'].map(name =>
    makeCard(game, 0, name),
  );
  game.players[0].graveyard.push(...cards);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lively Dirge').id, mode: 1 });
  until(game, x => x.pending?.kind === 'choose', 'the first choice');
  ok(game, 0, { type: 'choose', ids: [cards[1].id] });
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id).sort(),
    [cards[2].id, cards[3].id].sort(),
    'only cards that fit the mana value left are offered',
  );
  ok(game, 0, { type: 'choose', ids: [cards[2].id] });
  settle(game);
  assert.equal(named(game, 'Sterling Keykeeper').length + named(game, 'Armored Armadillo').length, 2);
});

test('Stubborn Burrowfiend grows the first time it is saddled each turn', () => {
  const game = newGame('Forest');
  const fiend = put(game, 0, 'Stubborn Burrowfiend');
  const rider = put(game, 0, 'Sterling Keykeeper');
  const other = put(game, 0, 'Trained Arynx');
  settle(game);
  game.players[0].library.unshift(makeCard(game, 0, 'Nurturing Pixie'), makeCard(game, 0, 'Nurturing Pixie'));
  saddleUp(game, fiend, rider);
  assert.equal(game.power(fiend), 4, 'two creature cards were milled');
  saddleUp(game, fiend, other);
  assert.equal(game.power(fiend), 4, 'the second saddling this turn does nothing more');
});

test('Giant Beaver can only target a creature that saddled it', () => {
  const game = newGame('Forest');
  const beaver = put(game, 0, 'Giant Beaver', { sick: false });
  const rider = put(game, 0, 'Bridled Bighorn');
  put(game, 0, 'Trained Arynx');
  settle(game);
  saddleUp(game, beaver, rider);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [beaver.id] });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [rider.id]);
  ok(game, 0, { type: 'choose_targets', targets: [rider.id] });
  until(game, () => rider.counters['+1/+1'] === 1, 'the counter');
});

test('Calamity copies a creature that saddled it, twice, tapped and attacking', () => {
  const game = newGame('Mountain');
  const calamity = put(game, 0, 'Calamity, Galloping Inferno', { sick: false });
  const rider = put(game, 0, 'Sterling Keykeeper');
  settle(game);
  saddleUp(game, calamity, rider);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [calamity.id] });
  until(game, x => named(x, 'Sterling Keykeeper').length === 3, 'two token copies');
  const copies = named(game, 'Sterling Keykeeper').filter((permanent: any) => permanent.token);
  assert.equal(
    copies.every((permanent: any) => permanent.tapped),
    true,
  );
  assert.equal(game.combat.attackers.length, 3);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(named(game, 'Sterling Keykeeper').length, 1, 'the tokens were sacrificed at the end step');
});

test('Calamity still copies its riders when it has left the battlefield before its trigger resolves', () => {
  const game = newGame('Mountain');
  const calamity = put(game, 0, 'Calamity, Galloping Inferno', { sick: false });
  put(game, 0, 'Sterling Keykeeper');
  settle(game);
  saddleUp(game, calamity, named(game, 'Sterling Keykeeper')[0]);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [calamity.id] });
  until(game, x => x.stack.some((item: any) => item.name.startsWith('Calamity')), 'the attack trigger');
  game.leave(calamity, 'graveyard');
  until(game, x => named(x, 'Sterling Keykeeper').length === 3, 'two token copies');
});

test('Mystical Tether needs {2} more outside its controller’s main phase', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const target = put(game, 1, 'Sterling Keykeeper');
  const tether = hand(game, 0, 'Mystical Tether');
  until(game, x => x.active === 1 && x.prio === 0 && !x.pending && !x.stack.length, "the opponent's turn");
  rejected(game, 0, { type: 'cast', card: tether.id });
  ok(game, 0, { type: 'cast', card: tether.id, kicked: true });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', targets: [target.id] });
  settle(game);
  assert.equal(game.battlefield.includes(target), false);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.tapped && permanent.ctrl === 0).length, 5);
});

test('the fast lands enter tapped beside three or more other lands', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const enter = () => game.enter(makeCard(game, 0, 'Blooming Marsh'), 0);
  assert.equal(enter().tapped, false);
  assert.equal(enter().tapped, true);
});

test('Hollow Marauder costs less for each creature card in the graveyard', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const marauder = hand(game, 0, 'Hollow Marauder');
  rejected(game, 0, { type: 'cast', card: marauder.id }, 'insufficient_mana');
  for (let i = 0; i < 3; i += 1) {
    game.players[0].graveyard.push(makeCard(game, 0, 'Nezumi Linkbreaker'));
  }
  ok(game, 0, { type: 'cast', card: marauder.id });
});

test('Baron Bertram Graywater makes one Vampire a turn however many tokens arrive', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Baron Bertram Graywater');
  settle(game);
  game.enter(makeCard(game, 0, 'Mercenary'), 0, { token: true });
  game.enter(makeCard(game, 0, 'Mercenary'), 0, { token: true });
  settle(game);
  const vampires = game.battlefield.filter((each: any) => each.token && game.subtypes(each).includes('Vampire'));
  assert.equal(vampires.length, 1);
});

test('Magda makes one tapped Treasure for the first crime each turn, and three Treasures make a Dragon', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const magda = put(game, 0, 'Magda, the Hoardmaster');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  const treasures = () => named(game, 'Treasure');
  assert.equal(treasures().length, 1, 'only once each turn');
  assert.equal(treasures()[0].tapped, true);
  const dragon = abilityAt(game, magda, 'Sacrifice three');
  rejected(game, 0, { type: 'activate', permanent: magda.id, ability: dragon }, 'cannot_pay');
  game.enter(makeCard(game, 0, 'Treasure'), 0, { token: true });
  game.enter(makeCard(game, 0, 'Treasure'), 0, { token: true });
  ok(game, 0, { type: 'activate', permanent: magda.id, ability: dragon });
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: treasures().map((each: any) => each.id) });
  }
  settle(game);
  assert.equal(treasures().length, 0);
  const made = game.battlefield.filter((each: any) => game.subtypes(each).includes('Dragon'));
  assert.equal(made.length, 1);
  assert.equal(game.power(made[0]), 4);
  assert.equal(game.kws(made[0]).has('haste'), true);
});

// ------------------------------------------------------------------ The Big Score and Breaking News, continued

const exec = (game: any, playerIndex: number, effect: any) =>
  game.exec(effect, { ctrl: playerIndex, targets: [], name: 'Test', kws: new Set() });
const choosePending = (game: any, has: string) =>
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt.includes(has), `the choice "${has}"`);

test('Lilah exiles a multicolored spell cast from hand as it resolves, and it becomes plotted', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Lilah, Undefeated Slickshot');
  const sequence = hand(game, 0, 'Slick Sequence');
  ok(game, 0, { type: 'cast', card: sequence.id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 18, 'it deals 2 damage');
  assert.equal(game.players[0].exile.includes(sequence), true);
  assert.equal(sequence.plotted, game.turn, 'it became plotted');
  myNextTurn(game);
  assert.equal(
    game.legal(0).cast.some((option: any) => option.card === sequence.id && option.plotted),
    true,
  );
});

test('Kambal copies each token of one batch once a turn, and drains once for its own batch', () => {
  const game = newGame('Plains');
  put(game, 0, 'Kambal, Profiteering Mayor');
  exec(game, 1, { op: 'token', token: 'Treasure', n: 2 });
  settle(game);
  const mine = () => named(game, 'Treasure').filter((each: any) => each.ctrl === 0);
  assert.equal(mine().length, 2);
  assert.equal(
    mine().every((each: any) => each.tapped),
    true,
  );
  assert.equal(game.players[0].life, 21, 'one drain for the two copies entering together');
  assert.equal(game.players[1].life, 19);
  exec(game, 1, { op: 'token', token: 'Treasure', n: 1 });
  settle(game);
  assert.equal(mine().length, 2, 'the copying ability triggers only once each turn');
});

test('Lost Jitte gets one charge counter per damage step and spends it on a mode', () => {
  const game = newGame('Plains');
  const elk = put(game, 0, 'Elk 3/3 G', { token: true });
  const jitte = put(game, 0, 'Lost Jitte', { attachTo: elk.id });
  const first = put(game, 1, 'Gnome 1/1 artifact', { token: true });
  const second = put(game, 1, 'Gnome 1/1 artifact', { token: true });
  combat(
    game,
    [elk],
    [
      [first, elk],
      [second, elk],
    ],
  );
  settle(game);
  assert.equal(jitte.counters.charge, 1);
  ok(game, 0, { type: 'activate', permanent: jitte.id, ability: abilityAt(game, jitte, 'Remove'), mode: 2 });
  settle(game);
  assert.equal(jitte.counters.charge, 0);
  assert.equal(elk.counters['+1/+1'], 1);
  rejected(game, 0, { type: 'activate', permanent: jitte.id, ability: abilityAt(game, jitte, 'Remove'), mode: 2 });
});

test("Greed's Gambit sacrifices as many creatures as it can when it leaves", () => {
  const game = newGame('Swamp');
  const gambit = put(game, 0, "Greed's Gambit");
  const creatures = [put(game, 0, 'Elk 3/3 G', { token: true }), put(game, 0, 'Sterling Keykeeper')];
  const held = game.players[0].hand.length;
  game.destroy(gambit);
  settle(game);
  assert.equal(
    creatures.some((each: any) => game.battlefield.includes(each)),
    false,
  );
  assert.equal(game.players[0].hand.length, held - 3);
  assert.equal(game.players[0].life, 14);
});

test('Ancient Cornucopia gains life for the colours of only one spell a turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Mountain', 2);
  const cornucopia = put(game, 0, 'Ancient Cornucopia');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[0].life, 22);
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  game.destroy(cornucopia);
  settle(game);
  assert.equal(game.players[0].life, 22, 'a trigger left behind by the artifact shares its once-a-turn limit');
});

test('Omenpath Journey exiles lands with different names and returns one at random at the end step', () => {
  const game = newGame('Forest');
  const island = makeCard(game, 0, 'Island');
  game.players[0].library.push(island);
  game.enter(makeCard(game, 0, 'Omenpath Journey'), 0);
  choosePending(game, 'different names');
  assert.deepEqual(game.pending.options.map((option: any) => option.label).sort(), ['Forest', 'Island']);
  ok(game, 0, { type: 'choose', ids: [game.pending.options.find((option: any) => option.label === 'Forest').id] });
  assert.deepEqual(
    game.pending.options.map((option: any) => option.label),
    ['Island'],
  );
  ok(game, 0, { type: 'choose', ids: [island.id] });
  settle(game);
  assert.equal(game.players[0].exile.length, 2);
  until(game, x => x.step === 'cleanup' || x.turn > 1, 'the end of the turn');
  assert.equal(game.players[0].exile.length, 1);
  assert.equal(game.lands(0).filter((each: any) => each.tapped).length, 1);
});

test('Loot exiles one card for each card type among its controller’s other nonland permanents', () => {
  const game = newGame('Forest');
  put(game, 0, 'Loot, the Key to Everything');
  put(game, 0, 'Gnome 1/1 artifact', { token: true });
  put(game, 0, 'Lassoed by the Law');
  lands(game, 0, 'Forest', 2);
  myNextTurn(game);
  assert.equal(game.players[0].exile.length, 3, 'artifact, creature and enchantment');
  for (const card of game.players[0].exile) {
    assert.equal(game.grants.get(card.id).until, game.turn);
  }
});

test('Nexus of Becoming makes a 3/3 Golem artifact copy of a creature card exiled from hand', () => {
  const game = newGame('Plains');
  put(game, 0, 'Nexus of Becoming');
  const keeper = hand(game, 0, 'Sterling Keykeeper');
  choosePending(game, 'exile');
  ok(game, 0, { type: 'choose', ids: [keeper.id] });
  settle(game);
  const [token] = named(game, 'Sterling Keykeeper');
  assert.equal(token.token, true);
  assert.equal(game.hasType(token, 'artifact'), true);
  assert.equal(game.power(token), 3);
  assert.deepEqual(
    ['Human', 'Golem'].map(kind => game.subtypes(token).includes(kind)),
    [true, true],
  );
  assert.equal(game.players[0].exile.includes(keeper), true);
});

test('Vraska returns an opponent’s creature as a tapped Treasure for {1}', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  put(game, 0, 'Vraska, the Silencer');
  const keeper = put(game, 1, 'Sterling Keykeeper');
  game.destroy(keeper);
  settle(game);
  const [returned] = named(game, 'Sterling Keykeeper');
  assert.equal(returned.ctrl, 0);
  assert.equal(returned.tapped, true);
  assert.equal(game.isCreature(returned), false);
  assert.equal(game.hasType(returned, 'Treasure'), true);
  assert.equal(game.subtypes(returned).includes('Human'), false);
  assert.equal(abilityAt(game, returned, 'Add one mana') >= 0, true);
});

test('Jace Reawakened cannot be cast during its caster’s first three turns', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const jace = hand(game, 0, 'Jace Reawakened');
  rejected(game, 0, { type: 'cast', card: jace.id });
  game.players[0].turns = 4;
  ok(game, 0, { type: 'cast', card: jace.id });
  settle(game);
  assert.equal(named(game, 'Jace Reawakened').length, 1);
});

test('Breeches deals damage equal to the mana value of the second spell when the flip is lost', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Breeches, the Blastmaker');
  const treasure = put(game, 0, 'Treasure', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  settle(game);
  game.rng = () => 0.9;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  choosePending(game, 'sacrifice');
  ok(game, 0, { type: 'choose', ids: [treasure.id] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 20 - 2 - 2 - 2);
});

test('Kellan puts a land from hand onto the battlefield when no permanent spell is cast', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Kellan, the Kid');
  const sequence = makeCard(game, 0, 'Slick Sequence');
  game.players[0].graveyard.push(sequence);
  game.grant(sequence, { by: 0, zone: 'graveyard', spellOnly: true });
  hand(game, 0, 'Bridled Bighorn');
  const before = game.lands(0).length;
  ok(game, 0, { type: 'cast', card: sequence.id, targets: ['P1'] });
  choosePending(game, 'land card');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(game.lands(0).length, before + 1);
});

test('Oko becomes a copy of a creature with hexproof until end of turn', () => {
  const game = newGame('Forest');
  const oko = put(game, 0, 'Oko, the Ringleader');
  oko.counters.loyalty = 3;
  const elk = put(game, 0, 'Bridled Bighorn');
  until(game, x => x.pending?.kind === 'targets', 'the combat trigger');
  ok(game, 0, { type: 'choose_targets', targets: [elk.id] });
  settle(game);
  assert.equal(game.defOf(oko).name, 'Bridled Bighorn');
  assert.equal(game.kws(oko).has('hexproof'), true);
  assert.equal(game.kws(elk).has('hexproof'), false);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.defOf(oko).name, 'Oko, the Ringleader');
  assert.equal(game.kws(oko).has('hexproof'), false);
});

test('Sword of Wealth and Power makes a Treasure and copies the next instant this turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  const elk = put(game, 0, 'Elk 3/3 G', { token: true });
  put(game, 0, 'Sword of Wealth and Power', { attachTo: elk.id });
  combat(game, [elk]);
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1);
  assert.equal(game.players[1].life, 15);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'targets', "the copy's targets");
  assert.equal(game.pending.data.modes[0].targets[0].candidates.includes(elk.id), false, 'protection from instants');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 11, 'the spell and its copy');
});

test('Simulacrum Synthesizer makes a Construct only for an artifact of mana value 3 or more', () => {
  const game = newGame('Plains');
  put(game, 0, 'Simulacrum Synthesizer');
  game.enter(makeCard(game, 0, 'Treasure'), 0, { token: true });
  settle(game);
  game.enter(makeCard(game, 0, 'Thunder Lasso'), 0);
  settle(game);
  const constructs = named(game, 'Construct');
  assert.equal(constructs.length, 1);
  assert.equal(game.power(constructs[0]), 4, 'Synthesizer, Treasure, Lasso and itself');
});

test('Bonny Pall makes Beau, as large as its lands, and puts a land from the graveyard onto the battlefield', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const bonny = game.enter(makeCard(game, 0, 'Bonny Pall, Clearcutter'), 0);
  settle(game);
  const [beau] = named(game, 'Beau');
  assert.equal(game.power(beau), 3);
  bonny.sick = false;
  const pool = makeCard(game, 0, 'Breeding Pool');
  game.players[0].graveyard.push(pool);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bonny.id] });
  choosePending(game, 'land card');
  ok(game, 0, { type: 'choose', ids: [pool.id] });
  choosePending(game, 'pay 2 life');
  ok(game, 0, { type: 'choose', ids: ['pay'] });
  assert.equal(game.power(beau), 4);
  assert.equal(game.players[0].life, 18, 'the shock land asked its question as it entered');
  assert.equal(game.lands(0).find((each: any) => each.card === pool).tapped, false);
});

test('Fomori Vault looks at one card for each artifact its controller controls', () => {
  const game = newGame('Plains');
  const vault = put(game, 0, 'Fomori Vault');
  lands(game, 0, 'Plains', 3);
  put(game, 0, 'Thunder Lasso');
  put(game, 0, 'Treasure', { token: true });
  hand(game, 0, 'Island');
  ok(game, 0, { type: 'activate', permanent: vault.id, ability: abilityAt(game, vault, 'Discard') });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  }
  choosePending(game, 'You see');
  assert.equal(game.pending.options.length, 2);
});

test('Laughing Jasper Flint exiles one card for each outlaw, castable with mana of any type', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Laughing Jasper Flint');
  const stolen = put(game, 1, 'Nurturing Pixie');
  game.gainControl(stolen, 0);
  assert.equal(game.subtypes(stolen).includes('Mercenary'), true, 'a creature it controls but does not own');
  myNextTurn(game);
  const exiled = game.players[1].exile;
  assert.equal(exiled.length, 2, 'Laughing Jasper Flint itself and the Mercenary Pixie');
  for (const card of exiled) {
    assert.equal(game.grants.get(card.id).any, true);
  }
});

test('committing a crime triggers once-each-turn abilities only once and switches on crime statics', () => {
  const game = newGame('Swamp', 'Island');
  lands(game, 0, 'Swamp', 9);
  const hustler = put(game, 0, 'Blood Hustler');
  put(game, 0, 'Deepmuck Desperado');
  const vigilante = put(game, 0, 'Omenport Vigilante');
  const miner = makeCard(game, 0, 'Forsaken Miner');
  game.players[0].graveyard.push(miner);
  for (let i = 0; i < 10; i += 1) {
    game.players[1].library.push(makeCard(game, 1, 'Island'));
  }
  settle(game);
  assert.equal(game.kws(vigilante).has('double strike'), false);
  const drain = abilityAt(game, hustler, 'Target opponent');
  const library = game.players[1].library.length;
  ok(game, 0, { type: 'activate', permanent: hustler.id, ability: drain, targets: ['P1'] });
  // The Miner asks to pay {B} as its trigger resolves, and the bot answers yes.
  settle(game);
  assert.equal(hustler.counters['+1/+1'], 1);
  assert.equal(game.players[1].library.length, library - 3, 'the Desperado milled three');
  assert.equal(game.kws(vigilante).has('double strike'), true);
  assert.equal(named(game, 'Forsaken Miner').length, 1, 'the Miner came back from the graveyard');
  ok(game, 0, { type: 'activate', permanent: hustler.id, ability: drain, targets: ['P1'] });
  settle(game);
  assert.equal(hustler.counters['+1/+1'], 1, 'the second crime this turn does not trigger it again');
  assert.equal(game.players[1].library.length, library - 3);
});

test('end step abilities check whether a spell was cast from hand, and High Noon allows one spell a turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  const wingsmith = put(game, 0, 'Inventive Wingsmith');
  put(game, 0, 'High Noon');
  for (let i = 0; i < 10; i += 1) {
    game.players[0].library.push(makeCard(game, 0, 'Island'));
  }
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  settle(game);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(wingsmith.counters.flying ?? 0, 0, 'a spell was cast from hand');
  myNextTurn(game);
  until(game, x => x.turn === 4, 'the turn after');
  assert.equal(wingsmith.counters.flying, 1);
  assert.equal(game.kws(wingsmith).has('flying'), true);
});

test('Geralf counts the other Zombies that entered under your control this turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 9);
  put(game, 0, 'Geralf, the Fleshwright');
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  settle(game);
  const zombies = named(game, 'Zombie Rogue');
  assert.equal(zombies.length, 1, 'only the second spell made a Zombie');
  assert.equal(zombies[0].counters['+1/+1'] ?? 0, 0);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  settle(game);
  const [, second] = named(game, 'Zombie Rogue');
  assert.equal(second.counters['+1/+1'], 1, 'one other Zombie entered under your control this turn');
});

test('Archangel of Tithes taxes attackers while untapped', () => {
  const game = newGame('Plains', 'Plains');
  const [land] = lands(game, 0, 'Plains', 1);
  const bear = put(game, 0, 'Blood Hustler');
  put(game, 1, 'Archangel of Tithes');
  settle(game);
  combat(game, [bear]);
  assert.equal(land.tapped, true, 'attacking cost {1}');
  assert.equal(game.players[1].life, 19);
});

test('Obeka adds an upkeep step for each damage it deals', () => {
  const game = newGame('Swamp', 'Swamp');
  const obeka = put(game, 0, 'Obeka, Splitter of Seconds');
  settle(game);
  combat(game, [obeka]);
  until(game, x => x.step === 'end' || x.turn > 1, 'the end step');
  assert.equal(game.turnLog.steps.upkeep, 3, 'its own upkeep and two more');
});

test("Taii Wakeen's ability adds X to noncombat damage from your sources this turn", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const taii = put(game, 0, 'Taii Wakeen, Perfect Shot');
  settle(game);
  ok(game, 0, { type: 'activate', permanent: taii.id, ability: abilityAt(game, taii, 'plus X'), x: 2 });
  settle(game);
  game.damagePlayer(1, 1, new Set(), 0);
  assert.equal(game.players[1].life, 17);
  game.damagePlayer(0, 1, new Set(), 1);
  assert.equal(game.players[0].life, 19, "an opponent's source is unchanged");
});

test('Freestrider Commando gets its counters only when no mana was spent to cast it', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Freestrider Commando').id });
  settle(game);
  const [cast] = named(game, 'Freestrider Commando');
  assert.equal(cast.counters['+1/+1'] ?? 0, 0);
  const put2 = put(game, 0, 'Freestrider Commando');
  assert.equal(put2.counters['+1/+1'], 2, 'it was not cast');
});

test('Esoteric Duplicator copies a sacrificed artifact at the next end step, and Rakdos exiles by mana value', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 4);
  const duplicator = put(game, 0, 'Esoteric Duplicator');
  const rakdos = put(game, 0, 'Rakdos, the Muscle');
  const victim = put(game, 0, 'Blood Hustler');
  for (let i = 0; i < 5; i += 1) {
    game.players[1].library.unshift(makeCard(game, 1, 'Swamp'));
  }
  settle(game);
  ok(game, 0, { type: 'activate', permanent: rakdos.id, ability: abilityAt(game, rakdos, 'Sacrifice another') });
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [victim.id] });
  }
  settle(game);
  assert.equal(game.kws(rakdos).has('indestructible') && rakdos.tapped, true);
  assert.equal(game.players[1].exile.length + game.players[0].exile.length, 2, 'Blood Hustler has mana value 2');
  ok(game, 0, { type: 'activate', permanent: duplicator.id, ability: abilityAt(game, duplicator, 'Draw') });
  settle(game);
  assert.equal(named(game, 'Esoteric Duplicator').length, 0);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(named(game, 'Esoteric Duplicator').length, 1, 'a token copy was made at the end step');
  assert.equal(named(game, 'Esoteric Duplicator')[0].token, true);
});

test('Riku offers up to as many modes as were chosen for the spell, counting spree modes', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  put(game, 0, 'Riku of Many Paths');
  const bear = put(game, 1, 'Blood Hustler');
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seize the Secrets').id });
  assert.equal(game.trigQ.length + (game.pending ? 1 : 0), 0, 'a spell that is not modal does not trigger it');
  settle(game);
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Metamorphic Blast').id,
    mode: 2,
    targets: [bear.id, 'P0'],
  });
  until(game, x => !!x.pending, 'the Riku trigger');
  assert.equal(game.pending.data.modes.length, 7, 'no modes, one mode or two of the three');
});

test('Territory Forge exiles one target only when it was cast, and has the exiled card’s activated abilities', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 5);
  const haul = put(game, 1, "Bandit's Haul");
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Territory Forge').id });
  until(game, x => x.pending?.kind === 'targets', 'the Forge trigger');
  const [mode] = game.pending.data.modes;
  ok(game, 0, { type: 'choose_targets', mode: mode.mode, targets: [haul.id] });
  settle(game);
  assert.equal(game.players[1].exile.length + game.players[0].exile.length, 1, 'one enters ability, one exile');
  const [forge] = named(game, 'Territory Forge');
  assert.notEqual(abilityAt(game, forge, 'Remove two loot counters'), -1);
  game.enter(makeCard(game, 0, 'Territory Forge'), 0);
  assert.equal(game.trigQ.length, 0, 'a Forge that was not cast does not trigger');
});

test('Metamorphic Blast makes a white 0/1 Rabbit that keeps its subtypes that are not creature types', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const cookie = put(game, 0, 'Tough Cookie');
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Metamorphic Blast').id, mode: 0, targets: [cookie.id] });
  settle(game);
  assert.deepEqual(game.subtypes(cookie), ['Food', 'Rabbit']);
  assert.deepEqual([game.power(cookie), game.toughness(cookie), ...game.colorsOf(cookie)], [0, 1, 'W']);
});

test("Collector's Cage plays the hidden card even once the Cage has left the battlefield", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const cage = game.enter(makeCard(game, 0, "Collector's Cage"), 0);
  settle(game);
  const hidden = game.players[0].exile.find((card: any) => game.hidden.has(card));
  assert.ok(hidden, 'hideaway exiled a card face down');
  put(game, 0, 'Omenport Vigilante');
  put(game, 0, 'Blood Hustler');
  const angel = put(game, 0, 'Archangel of Tithes');
  const index = abilityAt(game, cage, 'different powers');
  ok(game, 0, { type: 'activate', permanent: cage.id, ability: index, targets: [angel.id] });
  game.leave(cage, 'graveyard');
  settle(game);
  assert.equal(angel.counters['+1/+1'], 1);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === hidden),
    true,
    'powers 2, 1 and 4 let the land be played',
  );
});

// ------------------------------------------------------------------ mana abilities and who may activate abilities

test('Grand Abolisher stops opponents casting spells and activating abilities of artifacts, creatures and enchantments during your turn', () => {
  const game = newGame('Plains');
  put(game, 0, 'Grand Abolisher');
  const elves = put(game, 1, 'Llanowar Elves');
  const island = put(game, 1, 'Island');
  const instant = makeCard(game, 1, 'Shock');
  const spell = { mana: false, cost: { tap: true }, text: '', modes: [] };
  assert.ok(game.castBan(1, def(instant.name), instant), 'no spells during your turn');
  assert.ok(game.activateBan(1, elves, spell), 'a creature ability is stopped, mana abilities included');
  assert.equal(game.activateBan(1, island, spell), null, 'a land ability is not');
  assert.equal(game.castBan(0, def(instant.name), instant), null, 'its controller is not stopped');
  assert.deepEqual(
    game.plan(1, { generic: 2, pips: [] }, 0, [], 'hand spell instant'),
    null,
    'automatic payment cannot tap the Elves either',
  );
  until(game, x => x.turn === 2 && x.step === 'main1', 'the opponent turn');
  assert.equal(game.castBan(1, def(instant.name), instant), null);
  assert.equal(game.activateBan(1, elves, spell), null);
});

test('Tarnation Vista adds its chosen color, or for {1} one mana of each color among your monocolored permanents', () => {
  const game = newGame('Plains');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Tarnation Vista').id });
  ok(game, 0, { type: 'choose', ids: ['G'] });
  const [vista] = named(game, 'Tarnation Vista');
  assert.equal(vista.note, 'G');
  assert.ok(vista.tapped, 'it enters tapped');
  vista.tapped = false;
  put(game, 0, 'Dust Animus');
  put(game, 0, 'Forsaken Miner');
  put(game, 0, 'Ankle Biter');
  const plains = put(game, 0, 'Plains');
  assert.ok(
    game.plan(0, { generic: 0, pips: ['W', 'B', 'G'] }, 0, [], 'hand spell instant'),
    'the {1} comes from the Plains',
  );
  ok(game, 0, { type: 'activate', permanent: vista.id, ability: abilityAt(game, vista, 'For each color') });
  assert.ok(plains.tapped);
  assert.deepEqual(game.players[0].pool.map((unit: any) => unit.join('')).sort(), ['B', 'G', 'W']);
});

test('Selvala adds one color of mana for each different power and makes a Mercenary for each creature spell', () => {
  const game = newGame('Forest');
  const selvala = put(game, 0, 'Selvala, Eager Trailblazer');
  put(game, 0, 'Ankle Biter');
  put(game, 0, 'Aloe Alchemist');
  put(game, 0, 'Bristlepack Sentry');
  const plan = game.plan(0, { generic: 0, pips: ['G', 'G', 'G'] }, 0, [], 'hand spell creature');
  assert.ok(plan, 'powers 4, 1 and 3 make three mana');
  assert.equal(game.plan(0, { generic: 0, pips: ['G', 'W'] }, 0, [], 'hand spell creature'), null, 'all of one color');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bristlepack Sentry').id });
  assert.ok(selvala.tapped);
  assert.equal(game.players[0].pool.length, 1, 'the third mana is left in the pool');
  settle(game);
  assert.equal(named(game, 'Mercenary').length, 1);
});

test('Prairie Dog grows at your end step if you cast nothing from hand, and its ability adds one more to each +1/+1 counter placement this turn', () => {
  const game = newGame('Plains');
  const dog = put(game, 0, 'Prairie Dog');
  lands(game, 0, 'Plains', 5);
  ok(game, 0, { type: 'activate', permanent: dog.id, ability: abilityAt(game, dog, 'Until end of turn') });
  settle(game);
  until(game, x => x.step === 'cleanup', 'the end step');
  assert.equal(dog.counters['+1/+1'], 2, 'one counter, plus one');
  game.putCounters(dog, '+1/+1', 1, false, 1);
  assert.equal(dog.counters['+1/+1'], 3, "an opponent's counter gets no extra one");
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dust Animus').id });
  settle(game);
  until(game, x => x.step === 'cleanup', 'the end step');
  assert.equal(dog.counters['+1/+1'], 3, 'a spell from hand stops it');
});

test('Rest in Peace exiles every graveyard as it enters, and cards and tokens bound for one after that', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const old = makeCard(game, 1, 'Plains');
  game.players[1].graveyard.push(old);
  const rest = hand(game, 0, 'Rest in Peace');
  ok(game, 0, { type: 'cast', card: rest.id });
  settle(game);
  assert.equal(game.whereIs(old).name, 'exile');
  const creature = put(game, 1, 'Plains');
  game.destroy(creature);
  assert.equal(game.whereIs(creature.card).name, 'exile');
  game.mill(1, 2);
  assert.equal(game.players[1].graveyard.length, 0);
  assert.equal(game.players[1].exile.length, 4);
});

test("Terror of the Peaks makes opponents' spells that target it cost 3 life, and hits with what enters", () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 2);
  const terror = put(game, 1, 'Terror of the Peaks');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lightning Strike').id, targets: [terror.id] });
  assert.equal(game.players[0].life, 17);
  settle(game);
  game.enter(makeCard(game, 1, 'Bear Cub'), 1);
  until(game, x => x.pending?.kind === 'targets', 'the damage trigger');
  ok(game, 1, { type: 'choose_targets', mode: 0, targets: ['P0'] });
  settle(game);
  assert.equal(game.players[0].life, 15);
});

test('Aven Interrupter exiles a spell and plots it, and makes spells opponents cast from exile cost more', async () => {
  const { isPlotted } = await import('../../src/mechanics/plot.ts');
  const game = newGame('Plains', 'Mountain');
  lands(game, 0, 'Plains', 3);
  lands(game, 1, 'Mountain', 2);
  const strike = hand(game, 1, 'Lightning Strike');
  until(game, x => x.turn === 2 && x.step === 'main1', "the opponent's turn");
  ok(game, 1, { type: 'cast', card: strike.id, targets: ['P0'] });
  ok(game, 1, { type: 'pass' });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Aven Interrupter').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [game.stack.find((item: any) => item.card === strike).id] });
  settle(game);
  assert.equal(game.players[0].life, 20);
  assert.equal(game.players[1].exile.includes(strike), true);
  assert.equal(isPlotted(game, strike), true);
  // Its owner may cast it on a later turn without paying its mana cost, but for {2} more.
  until(game, x => x.turn === 4 && x.step === 'main1', "the opponent's next turn");
  const [first] = game.lands(1);
  first.tapped = true;
  rejected(game, 1, { type: 'cast', card: strike.id, targets: ['P0'] }, 'insufficient_mana');
  first.tapped = false;
  ok(game, 1, { type: 'cast', card: strike.id, targets: ['P0'] });
  assert.equal(game.lands(1).filter((land: any) => land.tapped).length, 2);
});

test('Return the Favor copies a spell or changes its target, as its controller pays for', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 4);
  lands(game, 1, 'Mountain', 1);
  const mine = put(game, 0, 'Bear Cub');
  const theirs = put(game, 1, 'Bear Cub');
  game.prio = 1;
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [mine.id] });
  const shock = game.stack.at(-1);
  ok(game, 1, { type: 'pass' });
  const favor = hand(game, 0, 'Return the Favor');
  const option = game.view(0).decision.cast.find((entry: any) => entry.card === favor.id);
  assert.equal(option.modes.length, 3, 'either mode or both');
  ok(game, 0, { type: 'cast', card: favor.id, mode: 0, targets: [shock.id] });
  until(game, x => x.pending?.kind === 'targets', 'targets for the copy');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  resolveAll(game);
  assert.equal(game.battlefield.includes(theirs), false, 'the copy');
  assert.equal(game.battlefield.includes(mine), false, 'the original');
});

test('Ertha Jo copies an ability its controller activates that targets a player or creature', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Ertha Jo, Frontier Mentor');
  const duo = put(game, 0, 'Kindlespark Duo');
  ok(game, 0, { type: 'activate', permanent: duo.id, ability: 0, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'targets', 'targets for the copy');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  resolveAll(game);
  assert.equal(game.players[1].life, 18);
});

test('Worldwalker Helm adds a Map to an event that makes artifact tokens, and its ability copies an artifact token', () => {
  const game = newGame('Island', 'Island');
  const helm = put(game, 0, 'Worldwalker Helm');
  game.createTokens(0, [{ name: 'Treasure', n: 2 }]);
  assert.equal(named(game, 'Treasure').length, 2);
  assert.equal(named(game, 'Map').length, 1);
  const bear = put(game, 0, 'Savannah Lions');
  game.copyToken(bear, 0);
  assert.equal(named(game, 'Map').length, 1, 'a creature token brings no Map');
  lands(game, 0, 'Island', 2);
  const [treasure] = named(game, 'Treasure');
  ok(game, 0, { type: 'activate', permanent: helm.id, ability: 0, targets: [treasure.id] });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 3);
  assert.equal(named(game, 'Map').length, 2, 'the copy is an artifact token too');
});

test('Transmutation Font makes the token chosen, and sacrifices three artifact tokens with different names', () => {
  const game = newGame('Island', 'Island');
  const font = put(game, 0, 'Transmutation Font');
  ok(game, 0, { type: 'activate', permanent: font.id, ability: 0 });
  settle(game);
  assert.equal(game.pending, null);
  assert.equal(named(game, 'Blood').length, 1, 'the bot answer picks the first choice');
  for (const name of ['Treasure', 'Treasure', 'Clue']) {
    game.createTokens(0, [{ name, n: 1 }]);
  }
  lands(game, 0, 'Island', 3);
  font.tapped = false;
  game.players[0].library.unshift(game.newCard('Worldwalker Helm', 0));
  ok(game, 0, { type: 'activate', permanent: font.id, ability: 1 });
  // Three names among four tokens: one of the Treasures stays.
  until(game, x => !x.stack.length && !x.trigQ.length && x.pending?.prompt.startsWith('Search'), 'the search');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1);
  assert.equal(named(game, 'Clue').length + named(game, 'Blood').length, 0);
  assert.equal(named(game, 'Worldwalker Helm').length, 1);
});

test('Quick Draw gives first strike to one creature and takes it from the creatures the opponent controls', () => {
  const game = newGame('Mountain', 'Mountain');
  const lions = put(game, 0, 'Savannah Lions');
  const theirs = put(game, 1, 'Savannah Lions');
  theirs.mods.push({ p: 0, t: 0, kws: ['first strike', 'double strike'] });
  lands(game, 0, 'Mountain', 1);
  hand(game, 0, 'Quick Draw');
  const card = game.players[0].hand.find((x: any) => x.name === 'Quick Draw');
  ok(game, 0, { type: 'cast', card: card.id, targets: [lions.id, 'P1'] });
  settle(game);
  assert.equal(game.kws(lions).has('first strike'), true);
  assert.equal(game.power(lions), 3);
  assert.equal(game.kws(theirs).has('first strike'), false);
  assert.equal(game.kws(theirs).has('double strike'), false);
});

test('Memory Vessel exiles seven cards of each library to be played, and nobody plays cards from hand until its controller’s next turn', () => {
  const game = newGame();
  const vessel = put(game, 0, 'Memory Vessel');
  const fromHand = hand(game, 0, 'Forest');
  until(game, x => x.step === 'main1' && x.prio === 0, 'the main phase');
  ok(game, 0, { type: 'activate', permanent: vessel.id, ability: 0 });
  settle(game);
  assert.equal(game.players[0].exile.length, 8, 'seven cards and the Vessel');
  assert.equal(game.players[1].exile.length, 7);
  rejected(game, 0, { type: 'play_land', card: fromHand.id });
  const exiled = game.players[0].exile.find((card: any) => card.name === 'Forest');
  ok(game, 0, { type: 'play_land', card: exiled.id });
  until(game, x => x.turn === 3 && x.step === 'main1' && x.prio === 0, 'its controller’s next turn');
  ok(game, 0, { type: 'play_land', card: fromHand.id });
});

test('Fblthp lets you plot the nonland card on top of your library for its mana cost', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  put(game, 0, 'Fblthp, Lost on the Range');
  const { library } = game.players[0];
  library.unshift(makeCard(game, 0, 'Island'));
  assert.equal(
    game.legal(0).plot.some((entry: any) => entry.from === 'library'),
    false,
    'a land on top cannot be plotted',
  );
  const top = makeCard(game, 0, 'Fblthp, Lost on the Range');
  library.unshift(top);
  const entry = game.legal(0).plot.find((option: any) => option.card === top.id);
  assert.equal(entry.cost, '{1}{U}{U}');
  ok(game, 0, { type: 'plot', card: top.id });
  assert.ok(game.players[0].exile.includes(top));
  myNextTurn(game);
  const cast = game.legal(0).cast.find((option: any) => option.card === top.id);
  assert.equal(cast?.plotted, true, 'on a later turn it can be cast from exile for free');
});

test('Satoru draws when creatures enter without mana spent on them, and Torpor Orb stops it', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Satoru, the Infiltrator');
  const hand0 = () => game.players[0].hand.length;
  let before = hand0();
  // Two creatures put onto the battlefield in one instruction: one trigger.
  game.queue.push(() => {
    game.enter(makeCard(game, 0, 'Bear Cub'), 0);
    game.enter(makeCard(game, 0, 'Bear Cub'), 0);
  });
  game.advance();
  settle(game);
  assert.equal(hand0(), before + 1);
  // Cast with mana spent: no card.
  lands(game, 0, 'Forest', 2);
  before = hand0();
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bear Cub').id });
  settle(game);
  assert.equal(hand0(), before, 'the card cast, and none drawn');
  // Torpor Orb: creatures entering cause no triggers at all.
  put(game, 1, 'Torpor Orb');
  before = hand0();
  game.queue.push(() => game.enter(makeCard(game, 0, 'Bear Cub'), 0));
  game.advance();
  settle(game);
  assert.equal(hand0(), before);
});

test('Assimilation Aegis makes the creature it is attached to a copy of the creature it exiled, while attached', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const victim = put(game, 1, 'Icewrought Sentry');
  const [first, second] = [put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub')];
  game.queue.push(() => game.enter(makeCard(game, 0, 'Assimilation Aegis'), 0));
  until(game, x => x.pending?.kind === 'targets', 'the exile target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [victim.id] });
  settle(game);
  const [aegis] = named(game, 'Assimilation Aegis');
  const equip = abilityAt(game, aegis, 'Equip');
  ok(game, 0, { type: 'activate', permanent: aegis.id, ability: equip, targets: [first.id] });
  settle(game);
  assert.equal(game.defOf(first).name, 'Icewrought Sentry');
  ok(game, 0, { type: 'activate', permanent: aegis.id, ability: equip, targets: [second.id] });
  settle(game);
  assert.equal(game.defOf(first).name, 'Bear Cub', 'no longer attached, no longer a copy');
  assert.equal(game.defOf(second).name, 'Icewrought Sentry');
});

test('Eriette takes a permanent an Aura of hers becomes attached to, if its mana value is no greater', () => {
  const game = newGame('Plains');
  put(game, 0, 'Eriette, the Beguiler');
  const small = put(game, 1, 'Bear Cub');
  const big = put(game, 1, 'Icewrought Sentry');
  game.queue.push(() => {
    game.enter(makeCard(game, 0, 'Spiral into Solitude'), 0, { attachTo: small.id });
    game.enter(makeCard(game, 0, 'Spiral into Solitude'), 0, { attachTo: big.id });
  });
  game.advance();
  settle(game);
  assert.equal(small.ctrl, 0);
  assert.equal(big.ctrl, 1, 'mana value 3 is more than the Aura’s 2');
  game.leave(
    named(game, 'Spiral into Solitude').find((aura: any) => aura.attached === small.id),
    'graveyard',
  );
  game.advance();
  assert.equal(small.ctrl, 1, 'back once the Aura is gone');
});

test('Molten Duplication copies a creature that asks a question as it enters', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const bandit = put(game, 0, 'Visage Bandit');
  const spell = hand(game, 0, 'Molten Duplication');
  ok(game, 0, { type: 'cast', card: spell.id, targets: [bandit.id] });
  // The token copy asks whether to enter as a copy of another creature; `settle` declines, so it is a Bandit.
  settle(game);
  const token = named(game, 'Visage Bandit').find((permanent: any) => permanent.token);
  assert.ok(token, 'the token copy entered');
  assert.equal(game.hasType(token, 'artifact'), true);
  assert.equal(game.kws(token).has('haste'), true);
});

test('Pest Control destroys its permanents at the same time, so an Equipment sees its creature die with it', () => {
  const game = newGame('Plains', 'Plains');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  // The Equipment is first on the battlefield: destroyed one at a time, it would be gone before its creature died.
  const pipe = put(game, 1, 'Lead Pipe');
  const pixie = put(game, 1, 'Nurturing Pixie');
  game.attach(pipe, pixie, true);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Pest Control').id });
  settle(game);
  assert.equal(named(game, 'Lead Pipe').length + named(game, 'Nurturing Pixie').length, 0);
  assert.equal(game.players[0].life, 19, "Lead Pipe's trigger made its controller's opponent lose 1 life");
});

test('Bristlebud Farmer makes two Food as it enters and sacrifices one as it attacks', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bristlebud Farmer').id });
  settle(game);
  const foods = named(game, 'Food');
  assert.equal(foods.length, 2);
  const [farmer] = named(game, 'Bristlebud Farmer');
  farmer.sick = false;
  const cow = makeCard(game, 0, 'Holy Cow');
  game.players[0].library.unshift(cow, makeCard(game, 0, 'Steer Clear'));
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [farmer.id] });
  until(game, x => x.pending?.player === 0 && /Food/.test(x.pending.prompt ?? ''), 'the Food question');
  ok(game, 0, { type: 'choose', ids: [foods[0].id] });
  assert.equal(game.players[0].stats.sacrificed, 1, 'it counts as a sacrifice');
  assert.equal(named(game, 'Food').length, 1);
  until(game, x => x.pending?.player === 0 && /permanent card/.test(x.pending.prompt ?? ''), 'the milled cards');
  ok(game, 0, { type: 'choose', ids: [cow.id] });
  assert.equal(game.players[0].hand.includes(cow), true);
});

test('Dust Animus has lifelink only while its lifelink counter is on it', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 7);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dust Animus').id });
  settle(game);
  const [animus] = named(game, 'Dust Animus');
  assert.deepEqual(animus.counters, { '+1/+1': 2, lifelink: 1 });
  assert.equal(game.kws(animus).has('lifelink'), true);
  delete animus.counters.lifelink;
  assert.equal(game.kws(animus).has('lifelink'), false);
});

test('Caustic Bronco drains the opponent when it was saddled, even once it has left the battlefield', () => {
  const game = newGame('Swamp');
  const bronco = put(game, 0, 'Caustic Bronco');
  const rider = put(game, 0, 'Vengeful Townsfolk');
  settle(game);
  saddleUp(game, bronco, rider);
  game.players[0].library.unshift(makeCard(game, 0, 'Holy Cow'));
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bronco.id] });
  until(game, x => x.stack.length > 0, 'the attack trigger');
  game.leave(bronco, 'graveyard');
  settle(game);
  assert.equal(game.players[1].life, 17, 'the opponent loses the mana value of the revealed card');
  assert.equal(game.players[0].life, 20);
});

test("Archmage's Newt grants flashback {0} when it was saddled, even once it has left the battlefield", () => {
  const game = newGame('Island');
  const newt = put(game, 0, "Archmage's Newt");
  const rider = put(game, 0, 'Vengeful Townsfolk');
  const instant = makeCard(game, 0, 'Take the Fall');
  game.players[0].graveyard.push(instant);
  settle(game);
  saddleUp(game, newt, rider);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [newt.id] });
  until(game, x => x.stack.length > 0 || x.pending?.kind === 'targets', 'the combat damage trigger');
  if (game.pending?.kind === 'targets') {
    ok(game, 0, { type: 'choose_targets', mode: 0, targets: [instant.id] });
  }
  game.leave(newt, 'graveyard');
  settle(game);
  const grant = game.grants.get(instant.id);
  assert.deepEqual([grant?.cost.generic, grant?.cost.pips.length], [0, 0]);
});

test('Visage Bandit copies with its added types, and Fleeting Reflection copies those too until end of turn', () => {
  const game = newGame('Island');
  put(game, 0, 'Wanted Griffin');
  const bandit = game.enter(makeCard(game, 0, 'Visage Bandit'), 0);
  assert.equal(bandit, undefined, 'it asks what to copy first');
  const griffin = named(game, 'Wanted Griffin')[0];
  ok(game, 0, { type: 'choose', ids: [griffin.id] });
  settle(game);
  const copy = named(game, 'Wanted Griffin').find((permanent: any) => permanent !== griffin);
  assert.ok(game.subtypes(copy).includes('Rogue'));
  const keeper = put(game, 0, 'Sterling Keykeeper', { tapped: true });
  lands(game, 0, 'Island', 2);
  const spell = hand(game, 0, 'Fleeting Reflection');
  ok(game, 0, { type: 'cast', card: spell.id, targets: [keeper.id, copy.id] });
  settle(game);
  assert.equal(keeper.tapped, false);
  assert.equal(game.defOf(keeper).name, 'Wanted Griffin');
  assert.ok(game.subtypes(keeper).includes('Shapeshifter'), 'the exception of the copy is copied too');
  assert.ok(game.kws(keeper).has('hexproof'));
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.defOf(keeper).name, 'Sterling Keykeeper');
});

test('Stop Cold blanks its permanent until the last Stop Cold on it leaves', () => {
  const game = newGame('Island');
  const griffin = put(game, 0, 'Wanted Griffin');
  const first = put(game, 1, 'Stop Cold', { attachTo: griffin.id });
  const second = put(game, 1, 'Stop Cold', { attachTo: griffin.id });
  assert.equal(game.kws(griffin).has('flying'), false);
  game.leave(first, 'graveyard');
  assert.equal(game.kws(griffin).has('flying'), false, 'the other Stop Cold still holds it');
  game.leave(second, 'graveyard');
  assert.equal(game.kws(griffin).has('flying'), true);
});

test('Outlaw Stitcher puts its counters on the token once a token replacement question is answered', () => {
  const game = newGame('Island');
  const keeper = put(game, 0, 'Sterling Keykeeper');
  put(game, 0, 'Moonlit Meditation', { attachTo: keeper.id });
  game.players[0].stats.spells = 2;
  game.enter(makeCard(game, 0, 'Outlaw Stitcher'), 0, { asked: true });
  until(game, x => x.pending?.kind === 'choose', 'the token replacement question');
  const decline = game.pending.options.find((option: any) => /no/i.test(option.id + option.label));
  ok(game, 0, { type: 'choose', ids: [decline.id] });
  settle(game);
  const [token] = game.battlefield.filter((permanent: any) => permanent.token);
  assert.equal(token.counters['+1/+1'], 2, 'two counters for the one spell after the first');
});

test('Binding Negotiation offers only face-up exiled cards', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  game.players[1].hand.length = 0;
  const hidden = makeCard(game, 1, 'Holy Cow');
  const shown = makeCard(game, 1, 'Wanted Griffin');
  game.players[1].exile.push(hidden, shown);
  game.hidden.set(hidden, [1]);
  const spell = hand(game, 0, 'Binding Negotiation');
  ok(game, 0, { type: 'cast', card: spell.id, targets: ['P1'] });
  until(game, x => x.pending?.prompt?.includes('face-up'), 'the exile question');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [shown.id],
  );
});

test('Fblthp plots a card with plot of its own from the top for the cheaper cost', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  put(game, 0, 'Fblthp, Lost on the Range');
  const top = makeCard(game, 0, "Djinn of Fool's Fall");
  game.players[0].library.unshift(top);
  const entry = game.legal(0).plot.find((option: any) => option.card === top.id);
  assert.equal(entry.cost, '{3}{U}');
});

test('Terror of the Peaks deals the power a creature last had when that creature has left', () => {
  const game = newGame('Mountain', 'Mountain');
  put(game, 0, 'Terror of the Peaks');
  game.players[0].hand.length = 0;
  for (let i = 0; i < 3; i += 1) {
    hand(game, 0, 'Mountain');
  }
  const stinger = game.enter(makeCard(game, 0, 'Stingerback Terror'), 0, { asked: true });
  const power = game.power(stinger);
  assert.equal(power, 4, 'the three cards in hand shrink it');
  until(game, x => x.pending?.kind === 'targets', 'the damage trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  game.leave(stinger, 'graveyard');
  settle(game);
  assert.equal(game.players[1].life, 20 - power);
});

test('Rambling Possum still returns its riders when it has left before its trigger resolves', () => {
  const game = newGame('Forest');
  const possum = put(game, 0, 'Rambling Possum');
  const rider = put(game, 0, 'Bear Cub');
  saddleUp(game, possum, rider);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [possum.id] });
  until(game, x => x.stack.length > 0, 'the attack trigger');
  game.leave(possum, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the return question');
  ok(game, 0, { type: 'choose', ids: [rider.id] });
  assert.equal(game.players[0].hand.includes(rider.card), true);
});

// How many times a card's triggered abilities have gone on the stack so far.
const triggered = (game: any, name: string) =>
  game.log.filter((entry: any) => entry.kind === 'event' && entry.text.startsWith(`${name}'s triggered ability goes`))
    .length;

test('Annie Joins Up deals its 5 damage once when it enters', () => {
  const game = newGame('Mountain');
  for (const name of ['Mountain', 'Forest', 'Plains', 'Plains']) {
    put(game, 0, name);
  }
  put(game, 1, 'Bounding Felidar');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Annie Joins Up').id });
  settle(game);
  assert.equal(triggered(game, 'Annie Joins Up'), 1);
});

test('Annie Flash returns a card once when it is cast', () => {
  const game = newGame('Mountain');
  for (const name of ['Mountain', 'Forest', 'Plains', 'Plains', 'Plains', 'Plains']) {
    put(game, 0, name);
  }
  for (let i = 0; i < 2; i += 1) {
    game.players[0].graveyard.push(makeCard(game, 0, 'Stubborn Burrowfiend'));
  }
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Annie Flash, the Veteran').id });
  settle(game);
  assert.equal(triggered(game, 'Annie Flash, the Veteran'), 1);
  assert.equal(named(game, 'Stubborn Burrowfiend').length, 1);
});

test('Baron Bertram Graywater and Jolene each have one sacrifice ability', () => {
  const game = newGame('Swamp');
  for (const name of ['Baron Bertram Graywater', 'Jolene, Plundering Pugilist']) {
    const permanent = put(game, 0, name);
    const sacs = game.abilities(permanent).filter((action: any) => action.text.includes('Sacrifice'));
    assert.equal(sacs.length, 1, name);
  }
});

test('The Gitrog still lets its rider be sacrificed when it has left before its trigger resolves', () => {
  const game = newGame('Forest', 'Forest');
  const gitrog = put(game, 0, 'The Gitrog, Ravenous Ride');
  const rider = put(game, 0, 'Bear Cub');
  saddleUp(game, gitrog, rider);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [gitrog.id] });
  until(game, x => x.stack.length > 0, 'the combat damage trigger');
  assert.equal(game.players[1].life, 14);
  game.leave(gitrog, 'graveyard');
  until(game, x => x.pending?.kind === 'choose', 'the sacrifice question');
  ok(game, 0, { type: 'choose', ids: [rider.id] });
  assert.equal(game.players[0].graveyard.includes(rider.card), true);
});

test('Seraphic Steed makes a white Angel, whatever colour another set gave a 3/3 flying Angel', () => {
  const game = newGame('Plains');
  const steed = put(game, 0, 'Seraphic Steed');
  saddleUp(game, steed, put(game, 0, 'Bear Cub'), put(game, 0, 'Bear Cub'));
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [steed.id] });
  until(game, () => named(game, 'Angel').length > 0, 'the Angel');
  assert.deepEqual(game.defOf(named(game, 'Angel')[0]).colors, ['W']);
});

test('a copy of Slick Sequence draws when only the original was cast', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Slick Sequence').id, targets: ['P1'] });
  const held = game.players[0].hand.length;
  game.copySpell(game.stack.at(-1), 0);
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 16, 'both deal 2 damage');
  assert.equal(game.players[0].hand.length, held + 1, 'the copy draws, the original does not');
});

test('Vraska Joins Up gives deathtouch only through the counter', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  lands(game, 0, 'Forest', 1);
  const cub = put(game, 0, 'Bear Cub');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Vraska Joins Up').id });
  settle(game);
  assert.equal(game.kws(cub).has('deathtouch'), true);
  cub.counters.deathtouch = 0;
  assert.equal(game.kws(cub).has('deathtouch'), false, 'a removed counter takes deathtouch with it');
});

test('Boom Box destroys its targets at the same time', () => {
  const game = newGame('Plains', 'Forest');
  lands(game, 0, 'Plains', 6);
  const box = put(game, 0, 'Boom Box');
  const targets = [put(game, 1, 'Boom Box'), put(game, 1, 'Bear Cub'), put(game, 1, 'Forest')];
  const events: number[] = [];
  const destroyAll = game.destroyAll.bind(game);
  game.destroyAll = (permanents: any[]) => {
    events.push(permanents.length);
    destroyAll(permanents);
  };
  ok(game, 0, {
    type: 'activate',
    permanent: box.id,
    ability: abilityAt(game, box, 'Destroy'),
    targets: targets.map(target => target.id),
  });
  settle(game);
  assert.deepEqual(events, [3], 'one event destroys all three');
  assert.equal(game.players[1].graveyard.length, 3);
});

test('Arid Archway taps for two colourless mana as a mana ability', () => {
  const game = newGame('Plains');
  put(game, 0, 'Arid Archway');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Boom Box').id });
});

test('Mirage Mesa has its colour chosen before it enters', () => {
  const game = newGame('Plains');
  const mesa = game.enter(makeCard(game, 0, 'Mirage Mesa'), 0);
  assert.equal(mesa, undefined, 'it waits for the choice');
  assert.equal(named(game, 'Mirage Mesa').length, 0);
  ok(game, 0, { type: 'choose', ids: ['U'] });
  const [entered] = named(game, 'Mirage Mesa');
  assert.equal(entered.note, 'U');
  assert.equal(entered.tapped, true);
});

// Records how many permanents each event of this kind carried.
const spyOn = (game: any, on: string) => {
  const sizes: number[] = [];
  const emit = game.emit.bind(game);
  game.emit = (name: string, event: any, extra?: any) => {
    if (name === on) {
      sizes.push(event.perms.length);
    }
    return emit(name, event, extra);
  };
  return sizes;
};

test("Legion Extruder's Golem is an artifact creature", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const extruder = put(game, 0, 'Legion Extruder');
  const pan = put(game, 0, 'Gold Pan');
  ok(game, 0, { type: 'activate', permanent: extruder.id, ability: abilityAt(game, extruder, 'Golem') });
  if (game.pending) {
    ok(game, 0, { type: 'choose', ids: [pan.id] });
  }
  settle(game);
  const [golem] = game.battlefield.filter((permanent: any) => permanent.token);
  assert.deepEqual([game.defOf(golem).types, game.subtypes(golem)], [['artifact', 'creature'], ['Golem']]);
});

test('Lavaspur Boots gives the equipped creature ward {1}', () => {
  const game = newGame('Mountain');
  const biter = put(game, 0, 'Ankle Biter');
  put(game, 0, 'Lavaspur Boots', { attachTo: biter.id });
  assert.deepEqual(game.ward(biter), [{ n: 1 }]);
});

test("Conduit Pylons' filter ability is a mana ability", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const pylons = put(game, 0, 'Conduit Pylons');
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(pylons.tapped, true);
});

test('Final Showdown destroys every creature at once', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  put(game, 0, 'Ankle Biter');
  put(game, 1, 'Ankle Biter');
  const deaths = spyOn(game, 'creaturesDied');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Final Showdown').id, mode: 3 });
  settle(game);
  assert.deepEqual(deaths, [2]);
});

test('Rush of Dread has its creatures sacrificed at once', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const theirs = ['Ankle Biter', 'Ankle Biter', 'Ankle Biter', 'Ankle Biter'].map(name => put(game, 1, name));
  const deaths = spyOn(game, 'creaturesDied');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rush of Dread').id, mode: 0, targets: ['P1'] });
  until(game, x => x.pending?.player === 1 && x.pending.kind === 'choose', 'the sacrifice');
  ok(game, 1, { type: 'choose', ids: [theirs[0].id, theirs[1].id] });
  settle(game);
  assert.deepEqual(deaths, [2]);
});

test('Rustler Rampage untaps through the engine, so "can\'t become untapped" holds', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const stuck = put(game, 0, 'Ankle Biter', { tapped: true, kws: ["can't become untapped"] });
  const free = put(game, 0, 'Outlaw Medic', { tapped: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rustler Rampage').id, mode: 0, targets: ['P0'] });
  settle(game);
  assert.deepEqual([stuck.tapped, free.tapped], [true, false]);
});

test('Lively Dirge returns its two creature cards together', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const cards = ['Ankle Biter', 'Outlaw Medic'].map(name => makeCard(game, 0, name));
  game.players[0].graveyard.push(...cards);
  const batches = spyOn(game, 'enteredTogether');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Lively Dirge').id, mode: 1 });
  until(game, x => x.pending?.kind === 'choose', 'the first choice');
  ok(game, 0, { type: 'choose', ids: [cards[0].id] });
  ok(game, 0, { type: 'choose', ids: [cards[1].id] });
  settle(game);
  assert.deepEqual(batches, [2]);
});

test('Insatiable Avarice does not name the card it puts on top of the library', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const wanted = makeCard(game, 0, 'Ankle Biter');
  game.players[0].library.push(wanted);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Insatiable Avarice').id, mode: 0 });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: [wanted.id] });
  settle(game);
  assert.equal(game.players[0].library[0], wanted);
  assert.equal(
    game.log.some((entry: any) => entry.text?.includes('Ankle Biter')),
    false,
  );
});

test('Kaervek costs no life when the cast of the copy is stopped', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Kaervek, the Punisher');
  put(game, 1, 'Savannah Lions');
  const stab = makeCard(game, 0, 'Stab');
  game.players[0].graveyard.push(stab);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'targets', 'the crime');
  ok(game, 0, { type: 'choose_targets', targets: [stab.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to cast the copy');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  ok(game, 0, { type: 'choose_targets', cancel: true });
  settle(game);
  assert.equal(game.players[0].life, 20);
});
