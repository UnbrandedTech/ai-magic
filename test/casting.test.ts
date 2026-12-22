// Checks for the three systems the last Reality Fracture cards sit on: permission to cast a card from somewhere
// other than a hand, the record of how a spell was cast, and copies. Each is driven the way a player would.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Game } from '../src/engine.ts';
import { hand, lands, makeCard, newGame, ok, put, rejected, until } from './rules/harness.ts';

const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const toGrave = (game: any, playerIndex: number, name: string) => {
  const spellCard = makeCard(game, playerIndex, name);
  game.players[playerIndex].graveyard.push(spellCard);
  return spellCard;
};

test('a permission to cast from exile lasts while the card stays there and is used up by casting it', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const spellCard = makeCard(game, 0, 'Unsummon');
  const bear = put(game, 1, 'Sphinx of False Conclusions');
  game.players[0].exile.push(spellCard);
  rejected(game, 0, { type: 'cast', card: spellCard.id, targets: [bear.id] }, 'card_not_in_hand');
  game.grant(spellCard, { by: 0, zone: 'exile' });
  assert.equal(game.legal(0).cast.find((x: any) => x.card === spellCard.id)?.from, 'exile');
  ok(game, 0, { type: 'cast', card: spellCard.id, targets: [bear.id] });
  assert.equal(game.stack.at(-1).from, 'exile', 'the spell remembers the zone it was cast from');
  assert.equal(game.grants.has(spellCard.id), false);
});

test('a permission with an end turn is gone once that turn is over', () => {
  const game = newGame('Island');
  const spellCard = makeCard(game, 0, 'Unsummon');
  game.players[0].exile.push(spellCard);
  game.grant(spellCard, { by: 0, zone: 'exile', until: game.turn });
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.grants.has(spellCard.id), false);
});

test('a permanent knows who cast it and from where, and one put onto the battlefield knows it was not cast', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  const spellCard = hand(game, 0, 'Crystalline Entity');
  const victim = put(game, 1, 'Sphinx of False Conclusions');
  ok(game, 0, { type: 'cast', card: spellCard.id });
  settle(game);
  const [entity] = named(game, 'Crystalline Entity');
  assert.deepEqual([entity.cast.by, entity.cast.from], [0, 'hand']);
  assert.equal(game.battlefield.includes(victim), false, 'the "if you cast it" trigger went off');
  const other = put(game, 1, 'Sphinx of False Conclusions');
  game.enter(makeCard(game, 0, 'Crystalline Entity'), 0);
  settle(game);
  assert.equal(game.battlefield.includes(other), true, 'an Entity that was not cast does nothing');
});

test('a copy of a spell is not cast, may take new targets, and resolves as well as the original', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const action = put(game, 1, 'Sphinx of False Conclusions');
  const second = put(game, 1, 'Sphinx of False Conclusions');
  const card = hand(game, 0, 'Unsummon');
  ok(game, 0, { type: 'cast', card: card.id, targets: [action.id] });
  const casts = game.casts[0];
  game.copySpell(game.stack.at(-1), 0);
  assert.equal(game.casts[0], casts, 'copying is not casting');
  assert.equal(game.pending.kind, 'targets');
  ok(game, 0, { type: 'choose_targets', targets: [second.id] });
  assert.deepEqual([game.stack.at(-1).copy, game.stack.at(-1).uncast, game.stack.at(-1).from], [true, true, undefined]);
  settle(game);
  assert.equal(
    game.battlefield.includes(action) || game.battlefield.includes(second),
    false,
    'both the spell and its copy resolved',
  );
  assert.equal(game.players[0].graveyard.filter((x: any) => x.name === 'Unsummon').length, 1, 'the copy left no card');
});

test('Combadge copies itself through its cast trigger and the copy becomes a token', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  const card = hand(game, 0, 'Combadge');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  const badges = named(game, 'Combadge');
  assert.deepEqual(badges.map((permanent: any) => permanent.token).sort(), [false, true]);
  assert.equal(badges.find((permanent: any) => permanent.token).cast.by, undefined, 'the token copy was never cast');
});

test('Emrakul: exiled from hand, it gives a land two colourless mana until it is cast from exile', () => {
  const game = newGame('Forest');
  const forests = lands(game, 0, 'Forest', 10);
  const card = hand(game, 0, 'Emrakul, the Exigent Doom');
  ok(game, 0, { type: 'activate', permanent: card.id, targets: [forests[0].id] });
  assert.equal(game.players[0].exile.includes(card), true, 'exiling the card is part of the cost');
  settle(game);
  for (const permanent of forests) {
    permanent.tapped = false;
  }
  assert.equal(
    game.sources(0, []).filter((event: any) => event.perm === forests[0]).length,
    3,
    'one green unit or two colourless',
  );
  assert.ok(game.plan(0, { generic: 11, pips: [] }), 'ten lands now pay for eleven');
  assert.equal(game.plan(0, { generic: 12, pips: [] }), null, 'but the land is tapped for one ability, not both');
  ok(game, 0, { type: 'cast', card: card.id });
  assert.equal(
    game.stack.some((item: any) => item.name === 'Emrakul, the Exigent Doom' && item.from === 'exile'),
    true,
  );
  assert.equal(
    game.sources(0, []).filter((event: any) => event.perm === forests[0]).length <= 1,
    true,
    'the ability has ended',
  );
  until(game, x => x.stack.length === 1 && !x.pending && !x.trigQ.length, 'the cast trigger to resolve');
  assert.equal(
    forests.every((permanent: any) => !permanent.tapped),
    true,
    'the cast trigger untapped every land',
  );
  settle(game);
  assert.equal(named(game, 'Emrakul, the Exigent Doom').length, 1);
});

test("Emrakul's ward counters a spell unless its controller sacrifices three permanents", () => {
  const game = newGame('Island');
  const emrakul = put(game, 1, 'Emrakul, the Exigent Doom');
  const islands = lands(game, 0, 'Island', 4);
  const card = hand(game, 0, 'Unsummon');
  ok(game, 0, { type: 'cast', card: card.id, targets: [emrakul.id] });
  until(game, x => x.pending?.kind === 'choose' && /ward/i.test(x.pending.prompt), 'the ward payment');
  ok(game, 0, { type: 'choose', ids: islands.slice(1).map((permanent: any) => permanent.id) });
  settle(game);
  assert.equal(game.battlefield.includes(emrakul), false, 'the ward was paid, so the spell resolved');
  assert.equal(game.battlefield.filter((permanent: any) => permanent.ctrl === 0).length, 1);
});

test('Extrapolate the Impossible fetches one of two sideboard cards, chosen by the opponent', () => {
  const land = Array(40).fill('Swamp');
  const game: any = new Game('side', ['A', 'B'], [land, land], 1, 0, [['Unsummon', 'Combadge', 'Unsummon'], []]);
  game.fullControl = true;
  game.hasActions = () => true;
  while (game.pending) {
    game.act(game.pending.player, { type: 'choose', ids: ['keep'] });
  }
  assert.deepEqual(game.view(0).players[0].sideboard, ['Combadge', 'Unsummon', 'Unsummon']);
  assert.equal(game.view(1).players[0].sideboard, undefined, 'a sideboard is hidden from the opponent');
  lands(game, 0, 'Swamp', 2);
  const card = hand(game, 0, 'Extrapolate the Impossible');
  ok(game, 0, { type: 'cast', card: card.id });
  until(game, x => x.pending?.player === 0 && x.pending.options?.length === 2, 'the reveal');
  ok(game, 0, { type: 'choose', ids: ['Unsummon', 'Combadge'] });
  assert.equal(game.pending.player, 1);
  ok(game, 1, { type: 'choose', ids: ['Combadge'] });
  assert.equal(
    game.players[0].hand.some((x: any) => x.name === 'Combadge'),
    true,
  );
  assert.deepEqual(game.players[0].side, ['Unsummon', 'Unsummon']);
});

test('Uldaros Theorix casts copies of exiled cards for free within a total mana value of six', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Swamp', 3);
  const badge = toGrave(game, 0, 'Combadge'); // artifact, mana value 3
  const entity = toGrave(game, 0, 'Crystalline Entity'); // also an artifact: only one target of each type
  const bounce = toGrave(game, 0, 'Unsummon'); // instant, mana value 1
  const victim = put(game, 1, 'Sphinx of False Conclusions');
  const card = hand(game, 0, 'Uldaros Theorix');
  ok(game, 0, { type: 'cast', card: card.id });
  until(game, x => x.pending?.kind === 'targets', "the trigger's targets");
  const slot = (type: string) =>
    game.pending.data.modes[0].targets.findIndex((target: any) => target.needs.startsWith(`${type} card`));
  assert.deepEqual(
    game.pending.data.modes[0].targets[slot('artifact')].candidates.sort(),
    [badge.id, entity.id].sort(),
  );
  const targets = Array(8).fill(null);
  targets[slot('artifact')] = badge.id;
  targets[slot('instant')] = bounce.id;
  ok(game, 0, { type: 'choose_targets', targets });
  until(game, x => x.pending?.kind === 'choose' && /without paying/.test(x.pending.prompt), 'the free casts');
  assert.equal(game.players[0].exile.includes(badge) && game.players[0].exile.includes(bounce), true);
  assert.match(game.pending.prompt, /left: 6/);
  ok(game, 0, { type: 'choose', ids: [badge.id] });
  until(game, x => x.pending?.kind === 'choose' && /without paying/.test(x.pending.prompt), 'the second offer');
  assert.match(game.pending.prompt, /left: 3/);
  ok(game, 0, { type: 'choose', ids: [bounce.id] });
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  settle(game);
  assert.equal(game.battlefield.includes(victim), false, 'the copy of Unsummon resolved');
  assert.equal(
    named(game, 'Combadge').filter((permanent: any) => permanent.token).length >= 1,
    true,
    'the permanent copy became a token',
  );
  assert.equal(game.players[0].exile.includes(badge), true, 'the cards themselves stay exiled');
});
