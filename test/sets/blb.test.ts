import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, tokenName } from '../../src/cards.ts';
import { namedToken } from '../../src/sets/shared/index.ts';
import {
  castPaid,
  chooseIds,
  chooseTargets,
  combat,
  grant,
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

// Checks for Bloomburrow's hand-written cards, each driven through the engine the way a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string, n: number) => {
  for (let i = 0; i < n; i += 1) {
    game.players[playerIndex].graveyard.push(makeCard(game, playerIndex, name));
  }
};
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));

test('most of Bloomburrow is implemented', () => {
  const cards = Object.values(CARDS).filter(cardDef => cardDef.supported && cardDef.kicker?.text.includes('offspring'));
  assert.equal(cards.length >= 15, true, 'the offspring creatures are all written');
});

test('offspring makes a 1/1 token copy only when its cost was paid', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Iridescent Vinelasher').id, kicked: true });
  settle(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Iridescent Vinelasher').id });
  settle(game);
  const lashers = named(game, 'Iridescent Vinelasher');
  assert.equal(lashers.length, 3);
  const [copy] = lashers.filter((permanent: any) => permanent.token);
  assert.deepEqual([game.power(copy), game.toughness(copy)], [1, 1]);
  assert.equal(lashers.filter((permanent: any) => permanent.token).length, 1);
});

test('a promised gift goes to the opponent and changes the spell', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const gerbils = put(game, 0, 'Jolly Gerbils');
  const first = put(game, 1, 'Intrepid Rabbit');
  const second = put(game, 1, 'Intrepid Rabbit');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Nocturnal Hunger').id, targets: [first.id], kicked: true });
  settle(game);
  assert.equal(named(game, 'Food').filter((permanent: any) => permanent.ctrl === 1).length, 1);
  assert.equal(game.players[0].life, 20, 'no life is lost when the gift was promised');
  assert.equal(game.players[0].hand.length, before + 1, `${game.label(gerbils)} draws for the gift`);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Nocturnal Hunger').id, targets: [second.id] });
  settle(game);
  assert.equal(game.players[0].life, 18);
  assert.equal(named(game, 'Intrepid Rabbit').length, 0);
});

test('a gift decides how many targets Dewdrop Cure may take', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  bury(game, 0, 'Burrowguard Mentor', 3);
  const ids = game.players[0].graveyard.slice(-3).map((card: any) => card.id);
  const cure = hand(game, 0, 'Dewdrop Cure');
  rejected(game, 0, { type: 'cast', card: cure.id, targets: ids }, 'illegal_target');
  rejected(game, 0, { type: 'cast', card: cure.id, targets: [ids[0], ids[0]] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: cure.id, targets: ids, kicked: true });
  settle(game);
  assert.equal(named(game, 'Burrowguard Mentor').length, 3);
  assert.equal(game.players[1].hand.length, 8, 'the opponent drew the gift');
});

test('valiant triggers only the first time each turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const mentor = put(game, 0, 'Seedglaive Mentor');
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Overprotect').id, targets: [mentor.id] });
    settle(game);
  }
  assert.equal(mentor.counters['+1/+1'], 1);
  assert.equal(game.power(mentor), 3 + 1 + 6);
});

test('foraging exiles three cards from the graveyard and pays for Treetop Sentries', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  bury(game, 0, 'Forest', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Treetop Sentries').id });
  const before = game.players[0].hand.length;
  settle(game);
  assert.equal(game.players[0].graveyard.length, 0);
  assert.equal(game.players[0].exile.length, 3);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Feed the Cycle needs a forage or the extra mana', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const target = put(game, 1, 'Intrepid Rabbit');
  const card = hand(game, 0, 'Feed the Cycle');
  rejected(game, 0, { type: 'cast', card: card.id, targets: [target.id] }, 'illegal_target');
  bury(game, 0, 'Swamp', 3);
  ok(game, 0, { type: 'cast', card: card.id, targets: [target.id] });
  settle(game);
  assert.equal(game.players[0].exile.length, 3);
  assert.equal(named(game, 'Intrepid Rabbit').length, 0);
});

test('a season offers every combination worth up to five pawprints', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const season = hand(game, 0, 'Season of the Burrow');
  const { modes } = CARDS['Season of the Burrow'];
  assert.equal(modes!.length, 15);
  ok(game, 0, { type: 'cast', card: season.id, mode: modes!.findIndex(mode => mode.name === '5 x {P}') });
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token && permanent.ctrl === 0).length, 5);
  const mixed = modes!.find(mode => mode.name === '2 x {P}, 1 x {P}{P}{P}')!;
  assert.equal(mixed.targets.length, 1);
});

test('threshold turns on with seven cards in the graveyard', () => {
  const game = newGame('Island');
  const hermit = put(game, 0, 'Nightwhorl Hermit');
  const assailant = put(game, 0, 'Mind Drill Assailant');
  assert.deepEqual([game.power(hermit), game.power(assailant)], [1, 2]);
  bury(game, 0, 'Island', 7);
  assert.deepEqual([game.power(hermit), game.power(assailant)], [2, 5]);
  assert.equal(game.kws(hermit).has("can't be blocked"), true);
});

test('Thought Shucker can be activated once and only with threshold', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const shucker = put(game, 0, 'Thought Shucker');
  const index = abilityAt(game, shucker, 'Activate only');
  rejected(game, 0, { type: 'activate', permanent: shucker.id, ability: index });
  bury(game, 0, 'Island', 7);
  ok(game, 0, { type: 'activate', permanent: shucker.id, ability: index });
  settle(game);
  assert.equal(shucker.counters['+1/+1'], 1);
  rejected(game, 0, { type: 'activate', permanent: shucker.id, ability: index });
});

test('Keen-Eyed Curator grows once four card types are exiled with it', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const curator = put(game, 0, 'Keen-Eyed Curator');
  for (const name of ['Forest', 'Intrepid Rabbit', 'Overprotect', 'Wear Down']) {
    bury(game, 1, name, 1);
    ok(game, 0, { type: 'activate', permanent: curator.id, ability: 0, targets: [game.players[1].graveyard[0].id] });
    settle(game);
  }
  assert.equal(game.power(curator), 7);
  assert.equal(game.kws(curator).has('trample'), true);
});

test('Lumra and Burrowguard Mentor count lands and creatures', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const lumra = put(game, 0, 'Lumra, Bellow of the Woods');
  const mentor = put(game, 0, 'Burrowguard Mentor');
  assert.deepEqual([game.power(lumra), game.toughness(lumra)], [5, 5]);
  assert.deepEqual([game.power(mentor), game.toughness(mentor)], [2, 2]);
});

test('Stocking the Pantry gets one supply counter for a batch of +1/+1 counters and spends it to draw', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const pantry = put(game, 0, 'Stocking the Pantry');
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  const mentor = put(game, 0, 'Burrowguard Mentor');
  game.putCounters(rabbit, '+1/+1', 1);
  game.putCounters(mentor, '+1/+1', 2);
  settle(game);
  assert.equal(pantry.counters.supply, 1);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: pantry.id, ability: abilityAt(game, pantry, 'supply') });
  settle(game);
  assert.equal(pantry.counters.supply, 0);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Three Tree City adds mana for creatures of the chosen type', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  put(game, 0, 'Intrepid Rabbit');
  put(game, 0, 'Burrowguard Mentor');
  put(game, 0, 'Seedglaive Mentor');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Three Tree City').id });
  ok(game, 0, { type: 'choose', ids: ['Rabbit'] });
  const [city] = named(game, 'Three Tree City');
  assert.equal(city.note, 'Rabbit');
  ok(game, 0, { type: 'activate', permanent: city.id, ability: abilityAt(game, city, 'Choose a color') });
  until(game, x => x.pending?.kind === 'choose', 'the choice of color');
  ok(game, 0, { type: 'choose', ids: ['R'] });
  assert.deepEqual(game.players[0].pool, [['R'], ['R']]);
});

test('Uncharted Haven enters tapped and makes the chosen color', () => {
  const game = newGame('Forest');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Uncharted Haven').id });
  ok(game, 0, { type: 'choose', ids: ['U'] });
  const [haven] = named(game, 'Uncharted Haven');
  assert.equal(haven.tapped, true);
  haven.tapped = false;
  put(game, 0, 'Forest');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thought Shucker').id });
  assert.equal(haven.tapped, true, 'the Haven paid the blue mana');
});

test('a Village makes colored mana for creature spells only', () => {
  const game = newGame('Forest');
  put(game, 0, 'Oakhollow Village');
  put(game, 0, 'Oakhollow Village');
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Overprotect').id, targets: [] });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bushy Bodyguard').id });
});

test('Coiling Rebirth copies a nonlegendary creature as a 1/1 when the gift was promised', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  bury(game, 0, 'Burrowguard Mentor', 1);
  const target = game.players[0].graveyard[0].id;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Coiling Rebirth').id, targets: [target], kicked: true });
  settle(game);
  const mentors = named(game, 'Burrowguard Mentor');
  assert.equal(mentors.length, 2);
  assert.equal(game.toughness(mentors.find((permanent: any) => permanent.token)), 1);
});

test('Dire Downdraft costs less against a tapped creature and its owner chooses top or bottom', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const rabbit = put(game, 1, 'Intrepid Rabbit', { tapped: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Dire Downdraft').id, targets: [rabbit.id] });
  until(game, x => x.pending?.kind === 'choose', 'the choice of top or bottom');
  assert.equal(game.pending.player, 1);
  ok(game, 1, { type: 'choose', ids: ['bottom'] });
  assert.equal(game.players[1].library.at(-1).name, 'Intrepid Rabbit');
});

test('Star Charter reads a power that the card itself defines', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Star Charter');
  game.players[0].library.unshift(
    makeCard(game, 0, 'Lumra, Bellow of the Woods'),
    makeCard(game, 0, 'Intrepid Rabbit'),
  );
  game.life(0, 1);
  until(game, x => x.pending?.kind === 'choose', 'the look at the top four cards');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.label),
    ['Intrepid Rabbit'],
    'four lands make the other creature a 4/4, too big to take',
  );
});

test('Wishing Well targets a card whose mana value matches its coin counters when the counter is put on', () => {
  const game = newGame('Island');
  const well = put(game, 0, 'Wishing Well');
  bury(game, 0, 'Otterball Antics', 1);
  bury(game, 0, 'Dire Downdraft', 1);
  const [antics, downdraft] = game.players[0].graveyard.slice(-2);
  well.counters.coin = 1;
  ok(game, 0, { type: 'activate', permanent: well.id, ability: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the choice of a card to cast');
  rejected(game, 0, { type: 'choose_targets', targets: [downdraft.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [antics.id] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to cast the card');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  settle(game);
  assert.equal(well.counters.coin, 2);
  assert.equal(named(game, 'Otter').length, 1);
  assert.equal(
    game.players[0].exile.some((card: any) => card.name === 'Otterball Antics'),
    true,
  );
});

test('Three Tree City offers creature types only', () => {
  const game = newGame('Forest');
  ok(game, 0, { type: 'play_land', card: hand(game, 0, 'Three Tree City').id });
  const offered = game.pending.options.map((option: any) => option.id);
  assert.equal(offered.includes('Rabbit'), true);
  assert.deepEqual(
    offered.filter((type: string) => ['//', 'Food', 'Forest', 'Legendary'].includes(type)),
    [],
  );
});

// A Class at the level a test needs, without paying for the levels below it.
const classAt = (game: any, playerIndex: number, name: string, level: number) => {
  const talent = put(game, playerIndex, name);
  if (level > 1) {
    game.turnFace(talent, `${name} (level ${level})`);
  }
  return talent;
};
const tokenOf = (game: any, playerIndex: number, name: string) =>
  game.enter(makeCard(game, playerIndex, name), playerIndex, { token: true });
const candidates = (game: any, slot = 0) => game.pending.data.modes[0].targets[slot].candidates;

test("Builder's Talent triggers once for permanents that enter together, and again for what its last level returns", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const talent = classAt(game, 0, "Builder's Talent", 2);
  const mentor = put(game, 0, 'Burrowguard Mentor');
  bury(game, 0, 'Three Tree Rootweaver', 1);
  bury(game, 0, 'Short Bow', 1);
  tokenOf(game, 0, 'Food');
  tokenOf(game, 0, 'Food');
  tokenOf(game, 0, 'Three Tree Rootweaver');
  until(game, x => x.pending?.kind === 'targets', 'the choice of a creature');
  ok(game, 0, { type: 'choose_targets', targets: [mentor.id] });
  settle(game);
  assert.equal(mentor.counters['+1/+1'], 1, 'two Foods at once are one trigger, and a creature is none');
  ok(game, 0, { type: 'activate', permanent: talent.id, ability: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the choice of a card to return');
  assert.deepEqual(candidates(game), [game.players[0].graveyard.at(-1).id], 'a creature card is not a legal target');
  ok(game, 0, { type: 'choose_targets', targets: candidates(game) });
  until(game, x => x.pending?.kind === 'targets', 'the trigger for the returned artifact');
  ok(game, 0, { type: 'choose_targets', targets: [mentor.id] });
  settle(game);
  assert.equal(named(game, 'Short Bow').length, 1);
  assert.equal(mentor.counters['+1/+1'], 2);
});

test("Caretaker's Talent draws once a turn, copies a token and makes creature tokens bigger", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const talent = classAt(game, 0, "Caretaker's Talent", 1);
  const before = game.players[0].hand.length;
  const rabbit = tokenOf(game, 0, 'Three Tree Rootweaver');
  settle(game);
  tokenOf(game, 0, 'Food');
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'the second token of the turn draws nothing');
  const card = put(game, 0, 'Three Tree Rootweaver');
  ok(game, 0, { type: 'activate', permanent: talent.id, ability: 0 });
  until(game, x => x.pending?.kind === 'targets', 'the choice of a token to copy');
  assert.equal(candidates(game).includes(card.id), false, 'a card is not a token');
  ok(game, 0, { type: 'choose_targets', targets: [rabbit.id] });
  settle(game);
  assert.equal(named(game, 'Three Tree Rootweaver').filter((permanent: any) => permanent.token).length, 2);
  const [power, cardPower] = [game.power(rabbit), game.power(card)];
  ok(game, 0, { type: 'activate', permanent: talent.id, ability: 0 });
  settle(game);
  assert.equal(game.defOf(talent).level, 3);
  assert.deepEqual([game.power(rabbit), game.power(card)], [power + 2, cardPower]);
});

test("Gossip's Talent targets only a small attacker, and blinks a creature that connects", () => {
  const game = newGame('Island');
  classAt(game, 0, "Gossip's Talent", 3);
  const small = put(game, 0, 'Three Tree Rootweaver');
  const large = put(game, 0, 'Galewind Moose');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [small.id, large.id] });
  until(game, x => x.pending?.kind === 'targets', 'the choice of an attacker');
  assert.deepEqual(candidates(game), [small.id]);
  ok(game, 0, { type: 'choose_targets', targets: [small.id] });
  until(game, x => x.pending?.kind === 'choose' && x.players[1].life < 20, 'the offer to exile a creature');
  assert.equal(game.kws(small).has("can't be blocked"), true);
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === 'no'), 'the offer for the other creature');
  ok(game, 0, { type: 'choose', ids: ['no'] });
  settle(game);
  const stayed = [small, large].filter(permanent => game.battlefield.includes(permanent));
  assert.equal(stayed.length, 1, 'the exiled creature came back as a new permanent');
  assert.equal(named(game, 'Three Tree Rootweaver').length + named(game, 'Galewind Moose').length, 2);
  assert.equal(game.players[0].exile.length, 0);
});

test("Bandit's Talent lets the opponent choose what to discard, and punishes a small hand", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const opponent = game.players[1];
  opponent.hand = [makeCard(game, 1, 'Forest'), makeCard(game, 1, 'Forest'), makeCard(game, 1, 'Galewind Moose')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Bandit's Talent").id });
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 1, "the opponent's choice");
  assert.deepEqual(
    game.pending.options.map((option: any) => option.label),
    ['Galewind Moose'],
  );
  ok(game, 1, { type: 'choose', ids: [] });
  until(game, x => x.pending?.kind === 'choose' && x.pending.min === 2, 'the two discards');
  ok(game, 1, { type: 'choose', ids: opponent.hand.slice(0, 2).map((card: any) => card.id) });
  settle(game);
  assert.equal(opponent.hand.length, 1);
  const [talent] = named(game, "Bandit's Talent");
  game.turnFace(talent, "Bandit's Talent (level 3)");
  game.players[0].hand.length = 0;
  until(game, x => x.active === 1 && x.step === 'main1', "the opponent's main phase");
  assert.equal(opponent.life, 18, 'one card in hand at the upkeep costs 2 life');
  assert.equal(opponent.hand.length, 2);
  until(game, x => x.active === 0 && x.step === 'main1', 'the main phase after the draw step');
  assert.equal(game.players[0].hand.length, 1, 'an opponent with two cards in hand gives no extra card');
  until(game, x => x.active === 1 && x.step === 'main1', "the opponent's next main phase");
  assert.equal(opponent.life, 18, 'two cards in hand at the upkeep cost nothing');
  opponent.hand.length = 1;
  until(game, x => x.active === 0 && x.step === 'main1', 'the next main phase after the draw step');
  assert.equal(game.players[0].hand.length, 3, 'the draw for the turn and one more');
});

test("Blacksmith's Talent makes a Sword, moves it at combat and gives double strike in its controller's turn", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  const boar = put(game, 0, 'Three Tree Rootweaver');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Blacksmith's Talent").id });
  settle(game);
  const [sword] = named(game, 'Sword');
  const [talent] = named(game, "Blacksmith's Talent");
  assert.equal(game.hasType(sword, 'Equipment'), true);
  game.turnFace(talent, "Blacksmith's Talent (level 3)");
  assert.equal(game.kws(boar).has('double strike'), false, 'nothing is attached to it yet');
  until(game, x => x.pending?.kind === 'targets', 'the choice of an Equipment and a creature');
  assert.equal(game.pending.data.modes[0].targets[1].optional, true);
  ok(game, 0, { type: 'choose_targets', targets: [sword.id, boar.id] });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  assert.equal(sword.attached, boar.id);
  assert.deepEqual([game.power(boar), game.toughness(boar)], [2, 4]);
  assert.equal(game.kws(boar).has('double strike') && game.kws(boar).has('haste'), true);
  ok(game, 0, { type: 'declare_attackers', attackers: [] });
  until(game, x => x.active === 1 && x.step === 'main1', "the opponent's turn");
  assert.equal(game.kws(boar).has('double strike'), false);
});

test("Hunter's Talent draws at the end step only with a creature of power 4 or greater", () => {
  const game = newGame('Forest');
  classAt(game, 0, "Hunter's Talent", 3);
  put(game, 0, 'Three Tree Rootweaver');
  game.players[0].hand.length = 0;
  until(game, x => x.active === 1, "the opponent's turn");
  assert.equal(game.players[0].hand.length, 0);
  put(game, 0, 'Galewind Moose');
  until(game, x => x.active === 0, 'the next turn');
  until(game, x => x.active === 1, "the opponent's turn again");
  assert.equal(game.players[0].hand.length, 2, 'the draw for the turn and the one for the Moose');
});

test('scry lets the player order the cards that stay on top', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 0, 'Intrepid Rabbit');
  const [first, second] = game.players[0].library;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Rabbit Response').id });
  until(game, x => x.pending?.kind === 'choose', 'the choice of cards to put on the bottom');
  ok(game, 0, { type: 'choose', ids: [] });
  ok(game, 0, { type: 'choose', ids: [second.id, first.id] });
  assert.deepEqual(game.players[0].library.slice(0, 2), [second, first]);
});

test('Waterspout Warden counts a creature that entered this turn and has already left', () => {
  const game = newGame('Island');
  const warden = put(game, 0, 'Waterspout Warden');
  combat(game, [warden]);
  assert.equal(warden.used.attacked, game.turn);
  assert.equal(game.kws(warden).has('flying'), false, 'it entered this turn itself, which is not another creature');
  until(game, x => x.active === 0 && x.step === 'main1' && x.turn > 1, 'the next turn of the same player');
  game.leave(put(game, 0, 'Intrepid Rabbit'), 'graveyard');
  combat(game, [warden]);
  assert.equal(game.kws(warden).has('flying'), true);
});

test('Salvation Swan returns the creature with a flying counter, and the counter is what makes it fly', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Salvation Swan').id });
  until(game, x => x.pending?.kind === 'targets', 'the choice of a creature to exile');
  ok(game, 0, { type: 'choose_targets', targets: [rabbit.id] });
  until(game, x => x.step === 'cleanup' || x.turn > 1, 'the end step to pass');
  const [back] = named(game, 'Intrepid Rabbit');
  assert.equal(back.counters.flying, 1);
  assert.equal(game.kws(back).has('flying'), true);
  back.counters.flying = 0;
  assert.equal(game.kws(back).has('flying'), false);
});

test('a promised gift makes the second target of Mind Spiral a required one', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 5);
  const spiral = hand(game, 0, 'Mind Spiral');
  rejected(game, 0, { type: 'cast', card: spiral.id, targets: ['P0'], kicked: true }, 'illegal_target');
  const rabbit = put(game, 1, 'Intrepid Rabbit');
  rejected(game, 0, { type: 'cast', card: spiral.id, targets: ['P0', rabbit.id] }, 'illegal_target');
  ok(game, 0, { type: 'cast', card: spiral.id, targets: ['P0', rabbit.id], kicked: true });
  settle(game);
  assert.deepEqual([rabbit.tapped, rabbit.counters.stun], [true, 1]);
});

test('Splash Portal draws for the creature types of the permanent that came back', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Splash Portal').id, targets: [put(game, 0, 'Intrepid Rabbit').id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before, 'a Rabbit draws nothing');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Splash Portal').id, targets: [put(game, 0, 'Thought Shucker').id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'a Rat draws a card');
});

test('a spell cast without paying its cost keeps the limits its gift would have lifted', () => {
  const game = newGame('Island');
  const relic = put(game, 1, 'Wishing Well');
  const bear = put(game, 1, 'Bear Cub');
  game.castFree(0, hand(game, 0, 'Into the Flood Maw'));
  rejected(game, 0, { type: 'choose_targets', targets: [relic.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', targets: [bear.id] });
  settle(game);
  assert.equal(game.battlefield.includes(relic), true, 'without the gift it returns only a creature');
  assert.equal(game.battlefield.includes(bear), false);
});

test('Sunspine Lynx hits each player for their nonbasic lands, and stops life gain and prevention', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  put(game, 0, 'Hidden Grotto');
  lands(game, 1, 'Fountainport', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sunspine Lynx').id });
  settle(game);
  assert.deepEqual(
    game.players.map((player: any) => player.life),
    [19, 18],
  );
  game.life(0, 3);
  assert.equal(game.players[0].life, 19, 'no player can gain life');
  game.players[1].stats.prevent = 1;
  game.damagePlayer(1, 2, new Set(), 0);
  assert.equal(game.players[1].life, 16, 'damage cannot be prevented');
});

test("Pawpatch Recruit answers an opponent's targeting with a counter on another creature", () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 1);
  lands(game, 1, 'Mountain', 1);
  const recruit = put(game, 0, 'Pawpatch Recruit');
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Might of the Meek').id, targets: [recruit.id] });
  settle(game);
  assert.equal(game.trigQ.length + game.stack.length, 0, 'its own controller targeting it does not trigger it');
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Shock').id, targets: [recruit.id] });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for its target');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [rabbit.id]);
  ok(game, 0, { type: 'choose_targets', targets: [rabbit.id] });
  settle(game);
  assert.equal(rabbit.counters['+1/+1'], 1);
  assert.equal(game.battlefield.includes(recruit), false);
});

test('Carrot Cake makes a Rabbit as it enters and again when it is sacrificed', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Carrot Cake').id });
  settle(game);
  const rabbits = () => game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Rabbit'));
  assert.equal(rabbits().length, 1);
  const [cake] = named(game, 'Carrot Cake');
  ok(game, 0, { type: 'activate', permanent: cake.id, ability: abilityAt(game, cake, 'gain 3') });
  settle(game);
  assert.equal(rabbits().length, 2);
  assert.equal(game.players[0].life, 23);
});

test('Moonstone Harbinger triggers once a turn, and only on its controller turn', () => {
  const game = newGame('Swamp');
  const harbinger = put(game, 0, 'Moonstone Harbinger');
  game.life(1, 2);
  game.life(0, -1, true);
  settle(game);
  game.life(0, 1);
  settle(game);
  assert.equal(game.power(harbinger), 2, 'paying life counts as losing it, and the second change does nothing');
  const other = newGame('Swamp');
  const bat = put(other, 1, 'Moonstone Harbinger');
  other.life(1, -1);
  settle(other);
  assert.equal(other.power(bat), 1, 'not during an opponent turn');
});

test('Bonecache Overseer needs three cards gone from the graveyard or a Food sacrificed', () => {
  const game = newGame('Swamp');
  const overseer = put(game, 0, 'Bonecache Overseer');
  const index = abilityAt(game, overseer, 'Draw');
  rejected(game, 0, { type: 'activate', permanent: overseer.id, ability: index });
  const food = put(game, 0, 'Food', { token: true });
  game.sacrifice(food);
  ok(game, 0, { type: 'activate', permanent: overseer.id, ability: index });
  settle(game);
  assert.equal(game.players[0].life, 19);
});

test("Hoarder's Overflow draws one card for each stash counter it had", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 6);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Hoarder's Overflow").id });
  settle(game);
  const [hoard] = named(game, "Hoarder's Overflow");
  assert.equal(hoard.counters.stash, 1);
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
    settle(game);
  }
  assert.equal(hoard.counters.stash, 2, 'the fourth mana spent this turn expends 4');
  const kept = hand(game, 0, 'Shock');
  ok(game, 0, { type: 'activate', permanent: hoard.id, ability: abilityAt(game, hoard, 'Discard') });
  settle(game);
  assert.equal(game.players[0].hand.includes(kept), false, 'the hand is discarded');
  assert.equal(game.players[0].hand.length, 2);
});

test('Jackdaw Savior returns only another creature card with lesser mana value', () => {
  const game = newGame('Plains', 'Mountain');
  const savior = put(game, 0, 'Jackdaw Savior');
  bury(game, 0, 'Burrowguard Mentor', 1);
  bury(game, 0, 'Moonstone Harbinger', 1);
  const [small, big] = game.players[0].graveyard.slice(-2);
  game.destroy(savior);
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for its target');
  const offered = game.pending.data.modes[0].targets[0].candidates;
  assert.equal(offered.includes(savior.card.id), false, 'not itself');
  assert.equal(offered.includes(small.id), true);
  assert.equal(offered.includes(big.id), false, 'not one of equal mana value');
});

test('Azure Beastbinder blanks its target and makes it 2/2 until its controller next turn', () => {
  const game = newGame('Island', 'Swamp');
  const binder = put(game, 0, 'Azure Beastbinder');
  const bat = put(game, 1, 'Moonstone Harbinger');
  combat(game, [binder]);
  assert.deepEqual([game.power(bat), game.toughness(bat), game.kws(bat).has('flying')], [2, 2, false]);
  until(game, x => x.turn === 2 && x.step === 'main1', 'the opponent turn');
  assert.equal(game.toughness(bat), 2, 'still 2/2 during the opponent turn');
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  assert.deepEqual([game.power(bat), game.toughness(bat), game.kws(bat).has('flying')], [1, 3, true]);
  const blocker = put(game, 1, 'Brightblade Stoat');
  assert.ok(game.defOf(binder).h.block(game, binder, binder, blocker), 'power 2 cannot block it');
});

test('Eluge floods a land into an Island and discounts the first instant each turn', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const forest = put(game, 0, 'Forest');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Eluge, the Shoreless Sea').id });
  until(game, x => x.pending?.kind === 'targets', 'the flood target');
  ok(game, 0, { type: 'choose_targets', targets: [forest.id] });
  settle(game);
  const [eluge] = named(game, 'Eluge, the Shoreless Sea');
  assert.equal(game.subtypes(forest).includes('Island'), true);
  assert.equal(game.power(eluge), 5);
  for (const land of game.battlefield.filter((x: any) => x.ctrl === 0 && x !== forest)) {
    land.tapped = true;
  }
  forest.tapped = true;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shore Up').id, targets: [eluge.id] });
  settle(game);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Shore Up').id, targets: [eluge.id] }, 'insufficient_mana');
});

test('Sugar Coat turns a creature into a Food artifact with no other abilities', () => {
  const game = newGame('Island', 'Swamp');
  lands(game, 0, 'Island', 3);
  const bat = put(game, 1, 'Moonstone Harbinger');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sugar Coat').id, targets: [bat.id] });
  settle(game);
  assert.equal(game.isCreature(bat), false);
  assert.equal(game.hasType(bat, 'artifact'), true);
  assert.deepEqual(game.subtypes(bat), ['Food']);
  assert.deepEqual(game.colorsOf(bat), []);
  assert.equal(game.kws(bat).has('flying'), false);
  assert.equal(abilityAt(game, bat, 'gain 3') >= 0, true);
});

test('Maha sets the base toughness of opposing creatures to 1', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Maha, Its Feathers Night');
  const bat = put(game, 1, 'Moonstone Harbinger');
  const mine = put(game, 0, 'Moonstone Harbinger');
  game.putCounters(bat, '+1/+1', 1);
  assert.deepEqual([game.power(bat), game.toughness(bat)], [2, 2]);
  assert.equal(game.toughness(mine), 3);
});

test('Maha keeps the base power that an earlier effect set and sets only the toughness', () => {
  const anthem = namedToken('Test base six', {
    types: ['enchantment'],
    h: {
      types: (game: any, source: any, permanent: any) =>
        permanent.ctrl === source.ctrl && game.isCreature(permanent) && { base: [6, 6] },
    },
  });
  const game = newGame('Swamp');
  put(game, 1, anthem);
  const bat = put(game, 1, 'Moonstone Harbinger');
  put(game, 0, 'Maha, Its Feathers Night');
  assert.deepEqual([game.power(bat), game.toughness(bat)], [6, 1]);
  const later = newGame('Swamp');
  put(later, 0, 'Maha, Its Feathers Night');
  const other = put(later, 1, 'Moonstone Harbinger');
  put(later, 1, anthem);
  assert.deepEqual([later.power(other), later.toughness(other)], [6, 6], 'the later effect sets both');
});

test('Rottenmouth Viper costs less for each permanent sacrificed and threatens once per blight counter', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const fodder = [put(game, 0, 'Food', { token: true }), put(game, 0, 'Food', { token: true })];
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Rottenmouth Viper').id,
    sacrifice: fodder.map((permanent: any) => permanent.id),
  });
  settle(game);
  const [viper] = named(game, 'Rottenmouth Viper');
  assert.equal(viper.counters.blight, 1);
  assert.equal(game.players[1].life, 16, 'one blight counter is one threat of 4 life');
});

test('Festival of Embers lets instants be cast from the graveyard for 1 life and exiles what would be put there', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, 'Festival of Embers');
  bury(game, 0, 'Shock', 1);
  const [shock] = game.players[0].graveyard.slice(-1);
  ok(game, 0, { type: 'cast', card: shock.id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[0].life, 19);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.players[0].exile.includes(shock), true, 'the spell is exiled instead of going to the graveyard');
});

test('Ygra makes other creatures Foods and grows when a Food dies', () => {
  const game = newGame('Swamp');
  const ygra = put(game, 0, 'Ygra, Eater of All');
  const bat = put(game, 1, 'Moonstone Harbinger');
  assert.equal(game.subtypes(bat).includes('Food'), true);
  assert.equal(game.hasType(bat, 'artifact'), true);
  assert.equal(abilityAt(game, bat, 'gain 3') >= 0, true);
  game.destroy(bat);
  settle(game);
  assert.equal(ygra.counters['+1/+1'], 2);
});

test('Osteomancer Adept lets a creature be cast from the graveyard by foraging, with a finality counter', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const adept = put(game, 0, 'Osteomancer Adept');
  bury(game, 0, 'Plains', 3);
  bury(game, 0, 'Brightblade Stoat', 1);
  const [stoat] = game.players[0].graveyard.slice(-1);
  ok(game, 0, { type: 'activate', permanent: adept.id, ability: abilityAt(game, adept, 'Until end of turn') });
  settle(game);
  ok(game, 0, { type: 'cast', card: stoat.id });
  settle(game);
  const [cast] = named(game, 'Brightblade Stoat');
  assert.equal(cast.counters.finality, 1);
  assert.equal(game.players[0].exile.length, 3);
});

test("Ral's emblem gives instants storm, counting the spells cast before them", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  const ral = put(game, 0, 'Ral, Crackling Wit');
  ral.counters.loyalty = 10;
  ok(game, 0, { type: 'activate', permanent: ral.id, ability: abilityAt(game, ral, 'emblem') });
  settle(game);
  for (let i = 0; i < 2; i += 1) {
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
    settle(game);
  }
  const copies = game.log.filter((entry: any) => /copies Shock/.test(entry.text ?? ''));
  assert.equal(copies.length, 1, 'the first Shock has no storm copies and the second has one');
});

test('Alania copies only the first instant its controller casts each turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 2);
  put(game, 0, 'Alania, Divergent Storm');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  until(game, x => x.pending?.kind === 'choose', 'the offer to copy');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].hand.length, 8, 'the opponent drew a card');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].life, 14, 'two Shocks and one copy');
});

test('Helga makes mana equal to her power that only big creature spells can use', () => {
  const game = newGame('Forest');
  const helga = put(game, 0, 'Helga, Skittish Seer');
  game.putCounters(helga, '+1/+1', 2);
  ok(game, 0, { type: 'activate', permanent: helga.id, ability: abilityAt(game, helga, 'Add X') });
  until(game, x => x.pending?.kind === 'choose', 'the color');
  ok(game, 0, { type: 'choose', ids: ['G'] });
  const { pool } = game.players[0];
  assert.equal(pool.length, 3);
  const { only } = game.poolRules.get(pool[0]);
  assert.equal(only(['spell', 'creature', 'mv4']), true);
  assert.equal(only(['spell', 'creature', 'mv2', 'x']), true);
  assert.equal(only(['spell', 'creature', 'mv3']), false);
  assert.equal(only(['spell', 'sorcery', 'mv5']), false);
});

test('Muerra adds red or green mana for each Raccoon, as its controller splits it', () => {
  const game = newGame('Forest');
  put(game, 0, 'Muerra, Trash Tactician');
  put(game, 0, 'Brazen Collector');
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the first main phase of the next turn');
  ok(game, 0, { type: 'choose', ids: ['1'] });
  assert.deepEqual([...game.players[0].pool].sort(), [['G'], ['R']]);
});

test('For the Common Good copies a token X times and protects the tokens', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const food = put(game, 0, 'Food', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'For the Common Good').id, targets: [food.id], x: 2 });
  settle(game);
  const foods = named(game, 'Food');
  assert.equal(foods.length, 3);
  assert.equal(game.players[0].life, 23);
  assert.equal(game.kws(foods[2]).has('indestructible'), true);
});

test('Season of the Bold burns on each spell until the end of its caster next turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const season = hand(game, 0, 'Season of the Bold');
  const mode = CARDS['Season of the Bold'].modes!.findIndex(entry => entry.name === '1 x {P}{P}{P}');
  ok(game, 0, { type: 'cast', card: season.id, mode });
  settle(game);
  const [trigger] = game.turnTrigs;
  assert.equal(trigger.test({ player: 0 }), true);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn');
  assert.equal(trigger.test({ player: 0 }), true, 'it lasts through the next turn');
  until(game, x => x.turn === 4 && x.step === 'main1', 'the turn after');
  assert.equal(trigger.test({ player: 0 }), false);
});

test("Artist's Talent triggers once for each noncreature spell", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  put(game, 0, "Artist's Talent");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Shock').id, targets: ['P1'] });
  until(game, x => !x.trigQ.length && x.stack.length > 1, 'the trigger on the stack');
  assert.equal(game.stack.filter((item: any) => item.name.startsWith("Artist's Talent")).length, 1);
});

test('Muerra gains 3 life once when its controller expends 4', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Muerra, Trash Tactician');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Starforged Sword').id });
  settle(game);
  assert.equal(game.players[0].life, 23);
});

test('Azure Beastbinder cannot target what has protection from blue', () => {
  const game = newGame('Island', 'Swamp');
  const binder = put(game, 0, 'Azure Beastbinder');
  const bat = put(game, 1, 'Moonstone Harbinger', { kws: ['protection from blue'] });
  const [spec] = game.defOf(binder).triggers.find((trigger: any) => trigger.on === 'attacks').modes[0].targets;
  assert.deepEqual(game.candidates(spec, 0, binder.id), []);
  bat.testKws = [];
  assert.deepEqual(game.candidates(spec, 0, binder.id), [bat.id]);
});

test('Vren exiles creatures of its opponents that would die and makes a Rat for each at the end step', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Vren, the Relentless');
  const theirs = put(game, 1, 'Llanowar Elves');
  const mine = put(game, 0, 'Llanowar Elves');
  game.destroy(theirs);
  game.destroy(mine);
  assert.equal(game.whereIs(theirs.card).name, 'exile');
  assert.equal(game.whereIs(mine.card).name, 'graveyard');
  until(game, x => x.step === 'end' && !x.stack.length && !x.trigQ.length && !x.pending, 'the end step');
  const rats = game.battlefield.filter((permanent: any) => permanent.token && game.hasType(permanent, 'Rat'));
  assert.equal(rats.length, 1);
});

test('Mockingbird copies only a creature whose mana value is no more than the mana spent to cast it', () => {
  const game = newGame('Island');
  const small = put(game, 1, 'Llanowar Elves');
  put(game, 1, 'Vren, the Relentless');
  lands(game, 0, 'Island', 2);
  const bird = hand(game, 0, 'Mockingbird');
  ok(game, 0, { type: 'cast', card: bird.id, x: 1 });
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the copy question');
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [small.id],
  );
  ok(game, 0, { type: 'choose', ids: [small.id] });
  settle(game);
  const copy = game.battlefield.find((permanent: any) => permanent.card === bird);
  assert.equal(game.defOf(copy).name, 'Llanowar Elves');
  assert.ok(game.hasType(copy, 'Bird') && game.kws(copy).has('flying'));
  // CR 707.9b: a clone that enters as a copy of the Mockingbird copy keeps its exceptions.
  game.enter(makeCard(game, 0, 'Naga Fleshcrafter'), 0);
  until(game, x => x.pending?.kind === 'choose', 'the clone question');
  ok(game, 0, { type: 'choose', ids: [copy.id] });
  settle(game);
  const clone = named(game, 'Llanowar Elves').find((permanent: any) => permanent.ctrl === 0 && permanent !== copy);
  assert.ok(clone && game.hasType(clone, 'Bird') && game.kws(clone).has('flying'));
});

test('Long River Lurker makes a creature unblockable and lets it blink after combat damage', () => {
  const game = newGame('Island');
  const bear = put(game, 0, 'Bear Cub');
  game.enter(makeCard(game, 0, 'Long River Lurker'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the Lurker to enter');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bear.id] });
  resolveAll(game);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id] });
  until(game, x => x.pending?.prompt?.startsWith('Exile'), 'the offer to blink');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  resolveAll(game);
  assert.equal(game.players[1].life, 18);
  assert.equal(game.battlefield.includes(bear), false);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === bear.card),
    true,
  );
});

test("Innkeeper's Talent gives ward to permanents with counters and doubles counters its controller puts", () => {
  const game = newGame('Forest');
  put(game, 0, "Innkeeper's Talent (level 3)");
  const bear = put(game, 0, 'Bear Cub');
  assert.deepEqual(game.ward(bear), []);
  game.putCounters(bear, '+1/+1', 1, false, 0);
  assert.equal(bear.counters['+1/+1'], 2);
  assert.deepEqual(game.ward(bear), [{ n: 1 }]);
  game.poison(1, 1, 0);
  game.poison(0, 1, 1);
  assert.deepEqual([game.players[0].poison, game.players[1].poison], [1, 2]);
});

test('Beza makes its two Fish in one event', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  put(game, 1, 'Intrepid Rabbit');
  put(game, 1, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Beza, the Bounding Spring').id });
  settle(game);
  const fish = game.battlefield.filter(
    (permanent: any) => permanent.token && game.subtypes(permanent).includes('Fish'),
  );
  assert.equal(fish.length, 2);
  assert.equal(game.players[0].stats.tokenEvents, 1);
});

test('Starfall Invocation destroys every creature at once and returns one of yours with the gift', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  put(game, 0, 'Harvestrite Host');
  put(game, 1, 'Intrepid Rabbit');
  const died: number[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra?: any) => {
    if (on === 'creaturesDied') {
      died.push(event.perms.length);
    }
    return emit(on, event, extra);
  };
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Starfall Invocation').id, kicked: true });
  until(game, x => x.pending?.kind === 'choose' && x.pending.player === 0, 'the choice of a card to return');
  assert.deepEqual(died, [3]);
  ok(game, 0, { type: 'choose', ids: [rabbit.card.id] });
  settle(game);
  assert.deepEqual(
    game.battlefield.filter((permanent: any) => game.isCreature(permanent)).map((permanent: any) => permanent.card),
    [rabbit.card],
  );
});

test('Season of the Burrow returns a permanent whose indestructible comes from its counter', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  bury(game, 0, 'Intrepid Rabbit', 1);
  const [card] = game.players[0].graveyard.slice(-1);
  const { modes } = CARDS['Season of the Burrow'];
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Season of the Burrow').id,
    mode: modes!.findIndex(mode => mode.name === '1 x {P}{P}{P}'),
    targets: [card.id],
  });
  settle(game);
  const [back] = named(game, 'Intrepid Rabbit');
  assert.equal(back.counters.indestructible, 1);
  assert.equal(game.kws(back).has('indestructible'), true);
  back.counters.indestructible = 0;
  assert.equal(game.kws(back).has('indestructible'), false, 'without the counter it is not indestructible');
});

test('Eddymurk Crab cannot tap the same creature for both of its targets', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 7);
  const first = put(game, 1, 'Intrepid Rabbit');
  const second = put(game, 1, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Eddymurk Crab').id });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger targets');
  const [mode] = game.pending.data.modes;
  rejected(game, 0, { type: 'choose_targets', mode: mode.mode, targets: [first.id, first.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: mode.mode, targets: [first.id, second.id] });
  settle(game);
  assert.deepEqual([first.tapped, second.tapped], [true, true]);
});

test('Kitnap taps and stuns the creature it enchanted even after Kitnap has left', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 4);
  const host = put(game, 1, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Kitnap').id, targets: [host.id] });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the enters trigger');
  const [kitnap] = named(game, 'Kitnap');
  assert.equal(host.ctrl, 0, 'the Aura takes the creature');
  game.leave(kitnap, 'graveyard');
  assert.equal(host.ctrl, 1, 'and gives it back once it is gone');
  settle(game);
  assert.equal(host.tapped, true);
  assert.equal(host.counters.stun, 3);
});

test('Coiling Rebirth copies a creature that makes a choice as it enters', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 5);
  // A Fish token has mana value 0, so Mockingbird has something to copy and asks as it enters.
  game.createTokens(1, [{ name: tokenName('Fish', 1, 1, ['U'], ['Fish'], false, []), n: 1 }]);
  bury(game, 0, 'Mockingbird', 1);
  const [bird] = game.players[0].graveyard.slice(-1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Coiling Rebirth').id, targets: [bird.id], kicked: true });
  settle(game);
  const birds = named(game, 'Mockingbird');
  assert.equal(birds.length, 2);
  const copy = birds.find((permanent: any) => permanent.token);
  assert.deepEqual([game.power(copy), game.toughness(copy)], [1, 1]);
});

test('Season of Weaving returns every nonland, nontoken permanent at once', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 6);
  put(game, 0, 'Dour Port-Mage');
  put(game, 0, 'Intrepid Rabbit');
  put(game, 0, 'Intrepid Rabbit');
  const { modes } = CARDS['Season of Weaving'];
  const mode = modes!.findIndex(entry => entry.name === '1 x {P}{P}{P}');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Season of Weaving').id, mode });
  const before = game.players[0].hand.length;
  settle(game);
  assert.equal(game.battlefield.filter((permanent: any) => !game.hasType(permanent, 'land')).length, 0);
  assert.equal(game.players[0].hand.length, before + 3 + 1, 'Dour Port-Mage sees the others leave with it');
});

test('Downwind Ambusher destroys only a creature that was dealt damage this turn, not one that keeps old damage', () => {
  const game = newGame('Swamp');
  const ambusher = put(game, 0, 'Downwind Ambusher');
  const kept = put(game, 1, "Wick's Patrol");
  const hit = put(game, 1, "Wick's Patrol");
  kept.damage = 1; // as if damage stayed on it from an earlier turn
  game.damagePerm(hit, 1, new Set(), 0, CARDS['Downwind Ambusher']);
  const [, destroy] = game.defOf(ambusher).triggers.find((trigger: any) => trigger.on === 'etb').modes;
  assert.deepEqual(game.candidates(destroy.targets[0], 0, ambusher.id), [hit.id]);
});

test('an ability with a comma in its cost shows only its effect', () => {
  const game = newGame('Swamp');
  for (const name of ['Sinister Monolith', 'Wick, the Whorled Mind']) {
    const permanent = put(game, 0, name);
    for (const action of game.defOf(permanent).activated) {
      assert.equal(/Sacrifice|Pay 2 life/.test(action.modes[0].text), false, `${name}: ${action.modes[0].text}`);
    }
  }
});

test('Dragonhawk lets its cards be played only until the end step begins, then burns for each one left', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const top = makeCard(game, 0, 'Blooming Blast');
  game.players[0].library.unshift(top);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Dragonhawk, Fate's Tempest").id });
  settle(game);
  assert.equal(game.whereIs(top).name, 'exile');
  const playable = () => game.permits(0).some((permit: any) => permit.c === top);
  assert.equal(playable(), true);
  until(game, x => x.step === 'end' && (x.stack.length > 0 || x.trigQ.length > 0), 'the Dragonhawk trigger');
  assert.equal(playable(), false, 'the permission is over once the end step has begun');
  settle(game);
  assert.equal(game.players[1].life, 18);
});

test("Reptilian Recruiter untaps the creature it takes the way the engine untaps, so can't-untap still holds", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const victim = put(game, 1, 'Pawpatch Recruit', { tapped: true });
  grant(game, victim, "can't become untapped");
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Reptilian Recruiter').id });
  chooseTargets(game, [victim.id]);
  settle(game);
  assert.equal(victim.ctrl, 0);
  assert.equal(victim.tapped, true);
});

test('Sunspine Lynx deals its enters damage as the creature it last was, even after it has left', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 4);
  put(game, 1, 'Fountainport');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sunspine Lynx').id });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the enters trigger');
  const [lynx] = named(game, 'Sunspine Lynx');
  game.leave(lynx, 'graveyard');
  const hits: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra?: any) => {
    if (on === 'damage') {
      hits.push(event);
    }
    return emit(on, event, extra);
  };
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].srcId, lynx.id);
  assert.equal(game.byCreature(hits[0]), true, 'a creature dealt it');
});

test('Cache Grab mills through the engine, so the milling is counted', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cache Grab').id });
  settle(game);
  assert.equal(game.players[0].stats.milled, 4);
  assert.equal(game.players[0].graveyard.filter((card: any) => card.name === 'Forest').length, 4);
});

// Records how many permanents each event puts into a graveyard together.
const batches = (game: any) => {
  const sizes: number[] = [];
  const leaveAll = game.leaveAll.bind(game);
  game.leaveAll = (moves: any[], ...rest: any[]) => {
    sizes.push(moves.filter((move: any) => move.to === 'graveyard').length);
    return leaveAll(moves, ...rest);
  };
  return sizes;
};

test('Season of Gathering destroys every permanent of the chosen type at once', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 6);
  put(game, 1, 'Sinister Monolith');
  put(game, 1, 'Sinister Monolith');
  const sizes = batches(game);
  const mode = CARDS['Season of Gathering'].modes!.findIndex(entry => entry.name === '1 x {P}{P}');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Season of Gathering').id, mode });
  chooseIds(game, ['artifact']);
  settle(game);
  assert.equal(named(game, 'Sinister Monolith').length, 0);
  assert.deepEqual(sizes, [2]);
});

test('Wear Down with the gift destroys its two targets at the same time', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const [first, second] = [put(game, 1, 'Sinister Monolith'), put(game, 1, 'Sinister Monolith')];
  const sizes = batches(game);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Wear Down').id, targets: [first.id, second.id], kicked: true });
  settle(game);
  assert.equal(named(game, 'Sinister Monolith').length, 0);
  assert.deepEqual(sizes, [2]);
});

test('Stocking the Pantry counts only the +1/+1 counters its controller puts', () => {
  const game = newGame('Forest');
  const pantry = put(game, 0, 'Stocking the Pantry');
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  game.putCounters(rabbit, '+1/+1', 1, false, 1);
  settle(game);
  assert.equal(pantry.counters.supply ?? 0, 0, 'the opponent put that counter');
});

test('an ability whose cost has a comma shows only its effect', () => {
  const game = newGame('Forest');
  const names = ['Thornvault Forager', 'Stocking the Pantry', 'Lunar Convocation', 'Fountainport'];
  names.push('Lilypad Village', 'Lupinflower Village', 'Oakhollow Village', 'Three Tree City');
  for (const name of names) {
    const permanent = put(game, 0, name);
    for (const action of game.defOf(permanent).activated) {
      assert.equal(action.modes[0].text.includes(':'), false, `${name}: ${action.modes[0].text}`);
    }
  }
});

test('Thornvault Forager and Baylen make mana without using the stack', () => {
  const game = newGame('Forest');
  const forager = put(game, 0, 'Thornvault Forager');
  tokenOf(game, 0, 'Food');
  ok(game, 0, { type: 'activate', permanent: forager.id, ability: abilityAt(game, forager, 'Forage') });
  assert.equal(game.stack.length, 0);
  assert.equal(game.players[0].pool.length, 2);
  const baylen = put(game, 0, 'Baylen, the Haymaker');
  tokenOf(game, 0, 'Food');
  tokenOf(game, 0, 'Food');
  ok(game, 0, { type: 'activate', permanent: baylen.id, ability: abilityAt(game, baylen, 'Add one mana') });
  assert.equal(game.stack.length, 0);
  assert.equal(game.players[0].pool.length, 3);
});

test('Hugs exiles X cards even when Hugs has left before its trigger resolves', () => {
  const game = newGame('Mountain', 'Forest');
  lands(game, 0, 'Mountain', 2);
  lands(game, 0, 'Forest', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hugs, Grisly Guardian').id, x: 2 });
  until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the enters trigger');
  const [hugs] = named(game, 'Hugs, Grisly Guardian');
  game.leave(hugs, 'graveyard');
  settle(game);
  assert.equal(game.players[0].exile.length, 2);
});

test('Tidecaller Mentor asks for threshold again as its trigger resolves', () => {
  const game = newGame('Island', 'Swamp');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Swamp', 2);
  const victim = put(game, 1, 'Intrepid Rabbit');
  bury(game, 0, 'Island', 7);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tidecaller Mentor').id });
  chooseTargets(game, [victim.id]);
  game.players[0].graveyard.length = 6;
  settle(game);
  assert.equal(game.battlefield.includes(victim), true);
});

test('Charmed Sleep taps its creature even when the Aura has left before its trigger resolves', () => {
  const game = newGame('Island');
  const victim = put(game, 1, 'Intrepid Rabbit');
  const sleep = game.enter(makeCard(game, 0, 'Charmed Sleep'), 0, { attachTo: victim.id, asked: true });
  game.leave(sleep, 'graveyard');
  settle(game);
  assert.equal(victim.tapped, true);
});

test('Lilypad Village counts a Rat that entered and left before the land arrived', () => {
  const game = newGame('Island');
  const island = put(game, 0, 'Island');
  const early = put(game, 0, 'Lilypad Village');
  rejected(game, 0, { type: 'activate', permanent: early.id, ability: abilityAt(game, early, 'Surveil') });
  game.leave(early, 'graveyard');
  const ratToken = tokenOf(game, 0, tokenName('Rat', 1, 1, ['B'], ['Rat'], false, []));
  game.leave(ratToken, 'graveyard');
  const rat = put(game, 0, 'Lilypad Village');
  ok(game, 0, { type: 'activate', permanent: rat.id, ability: abilityAt(game, rat, 'Surveil') });
  assert.equal(island.tapped, true);
});

test("Three Tree City's mana ability adds one color without using the stack", () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const city = put(game, 0, 'Three Tree City');
  city.note = 'Rabbit';
  put(game, 0, 'Intrepid Rabbit');
  put(game, 0, 'Intrepid Rabbit');
  put(game, 0, 'Intrepid Rabbit');
  game.players[0].pool.length = 0;
  ok(game, 0, { type: 'activate', permanent: city.id, ability: abilityAt(game, city, 'Choose a color') });
  assert.equal(game.stack.length, 0);
  chooseIds(game, ['U']);
  assert.deepEqual(
    game.players[0].pool.map((unit: string[]) => unit[0]),
    ['U', 'U', 'U'],
  );
});

test('Byrke cannot put both of its counters on one creature', () => {
  const game = newGame('Forest');
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  game.enter(makeCard(game, 0, 'Byrke, Long Ear of the Law'), 0, { asked: true });
  until(game, x => x.pending?.kind === 'targets', 'the enters trigger');
  rejected(game, 0, { type: 'choose_targets', mode: 0, targets: [rabbit.id, rabbit.id] }, 'illegal_target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [rabbit.id, null] });
  settle(game);
  assert.equal(rabbit.counters['+1/+1'], 1);
});

test('Thieving Otter draws for noncombat damage to an opponent but not to its controller', () => {
  const game = newGame('Island');
  const otter = put(game, 0, 'Thieving Otter');
  const before = game.players[0].hand.length;
  game.damagePlayer(0, 1, game.kws(otter), 0, otter);
  settle(game);
  assert.equal(game.players[0].hand.length, before);
  game.damagePlayer(1, 1, game.kws(otter), 0, otter);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Bria gives the other creatures you control a prowess that works', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const bria = put(game, 0, 'Bria, Riptide Rogue');
  const rabbit = put(game, 0, 'Intrepid Rabbit');
  const theirs = put(game, 1, 'Intrepid Rabbit');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fountainport Bell').id });
  until(game, x => x.pending?.kind === 'targets', 'the unblockable trigger');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [bria.id] });
  settle(game);
  assert.equal(game.power(bria), 4, 'Bria has one prowess');
  assert.equal(game.power(rabbit), game.defOf(rabbit).power + 1);
  assert.equal(game.power(theirs), game.defOf(theirs).power);
});

test('Zoraline returns an Aura onto a creature, with a finality counter', () => {
  const game = newGame('Plains', 'Forest');
  lands(game, 0, 'Plains', 1);
  lands(game, 0, 'Swamp', 1);
  const victim = put(game, 1, 'Intrepid Rabbit');
  bury(game, 0, 'Charmed Sleep', 1);
  const card = game.players[0].graveyard.at(-1);
  game.enter(makeCard(game, 0, 'Zoraline, Cosmos Caller'), 0, { asked: true });
  until(game, x => x.pending?.kind === 'choose', 'the offer to pay');
  ok(game, 0, { type: 'choose', ids: ['yes'] });
  chooseTargets(game, [card.id]);
  until(game, x => x.pending?.kind === 'choose' || !x.stack.length, 'the choice of a creature');
  if (game.pending?.kind === 'choose') {
    ok(game, 0, { type: 'choose', ids: [victim.id] });
  }
  settle(game);
  const [sleep] = named(game, 'Charmed Sleep');
  assert.equal(sleep?.attached, victim.id);
  assert.equal(sleep.counters.finality, 1);
  assert.equal(game.players[0].life, 18);
});

test("Mabel's Mettle cannot give both bonuses to one creature", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const stoat = put(game, 0, 'Brightblade Stoat');
  const card = hand(game, 0, "Mabel's Mettle");
  rejected(game, 0, { type: 'cast', card: card.id, targets: [stoat.id, stoat.id] });
  ok(game, 0, { type: 'cast', card: card.id, targets: [stoat.id, null] });
  settle(game);
  assert.equal(game.power(stoat), 4);
});

test('Brambleguard Captain uses its last known power if it has left', () => {
  const game = newGame('Mountain');
  const captain = put(game, 0, 'Brambleguard Captain');
  const stoat = put(game, 0, 'Brightblade Stoat');
  chooseTargets(game, [stoat.id]);
  game.destroy(captain);
  settle(game);
  assert.equal(game.power(stoat), 4);
});

test('Hidden Grotto makes coloured mana without using the stack', () => {
  const game = newGame('Forest');
  const grotto = put(game, 0, 'Hidden Grotto');
  lands(game, 0, 'Forest', 1);
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(grotto.tapped, true, 'the Forest paid {1} and the Grotto made the blue mana');
});

test('Bonebind Orator returns another creature card, never itself', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 4);
  const orator = makeCard(game, 0, 'Bonebind Orator');
  game.players[0].graveyard.push(orator);
  const offered = () => game.view(0).decision.activate.find((entry: any) => entry.permanent === orator.id);
  assert.equal(offered(), undefined, 'with no other creature card the ability has no target');
  const stoat = makeCard(game, 0, 'Brightblade Stoat');
  game.players[0].graveyard.push(stoat);
  assert.deepEqual(offered().modes[0].targets[0].candidates, [stoat.id]);
  assert.equal(offered().modes[0].targets[0].needs, 'another creature card in your graveyard');
  rejected(game, 0, { type: 'activate', permanent: orator.id, targets: [orator.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: orator.id, targets: [stoat.id] });
  settle(game);
  assert.ok(game.players[0].hand.includes(stoat));
});
