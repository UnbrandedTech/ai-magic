// Checks for the rules Reality Fracture added: planeswalkers, Empower Jace, prepared spells, flashback, emblems,
// convoke and a few hand-written cards, each driven through the engine the way a player would.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../src/cards.ts';
import { firstGain, isSpellCard, lifeGained, spellsCast } from '../src/sets/shared/index.ts';
import { hand, lands, newGame, ok, put, rejected, until } from './rules/harness.ts';

const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, start: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.startsWith(start));
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');

test('Reality Fracture is loaded next to Star Trek and all of it is implemented', () => {
  const fra = Object.values(CARDS).filter(cardDef => cardDef.set === 'fra');
  assert.equal(fra.length > 250, true);
  assert.deepEqual(
    fra.filter(cardDef => !cardDef.supported).map(cardDef => cardDef.name),
    [],
  );
});

test('a planeswalker enters with its loyalty and gives one loyalty ability a turn', () => {
  const game = newGame('Island');
  const jace = put(game, 0, 'The Theorist, Jace Beleren');
  assert.equal(jace.counters.loyalty, 3);
  ok(game, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(game, jace, '+1') });
  assert.equal(jace.counters.loyalty, 4, 'the loyalty cost is paid on activation');
  settle(game);
  assert.equal(
    named(game, 'Illusion').length +
      game.battlefield.filter((permanent: any) => permanent.token && game.isCreature(permanent)).length >
      0,
    true,
  );
  rejected(game, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(game, jace, '+1') }, 'loyalty');
  rejected(game, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(game, jace, '−6') }, 'loyalty');
});

test('damage removes loyalty and a planeswalker with none is put into the graveyard', () => {
  const game = newGame();
  const jace = put(game, 1, 'The Theorist, Jace Beleren');
  game.damagePerm(jace, 2, new Set(), 0);
  assert.equal(jace.counters.loyalty, 1);
  game.damagePerm(jace, 5, new Set(), 0);
  until(game, x => !x.battlefield.includes(jace), 'the state-based action to remove it');
});

test('a creature can attack a planeswalker, and its damage goes there instead of to the player', () => {
  const game = newGame();
  const bear = put(game, 0, 'Sphinx of False Conclusions');
  const jace = put(game, 1, 'The Theorist, Jace Beleren');
  until(game, x => x.pending?.kind === 'attackers', 'the attack declaration');
  ok(game, 0, { type: 'declare_attackers', attackers: [bear.id], attackTargets: { [bear.id]: jace.id } });
  until(game, x => x.step === 'main2', 'combat to finish');
  assert.equal(game.players[1].life, 20);
  assert.equal(game.battlefield.includes(jace), false, 'four damage removes all three loyalty');
});

test('Empower Jace makes the Jace token once and then adds to it', () => {
  const game = newGame();
  game.empower(0, 2);
  game.empower(0, 3);
  const jaces = named(game, 'Jace');
  assert.equal(jaces.length, 1);
  assert.equal(jaces[0].counters.loyalty, 5);
  assert.equal(game.hasType(jaces[0], 'planeswalker'), true);
});

test('a prepared creature casts a copy of its spell once and becomes unprepared', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const permanent = put(game, 0, 'Bloodline Recollector // Ancestral Craving');
  assert.equal(
    game.abilities(permanent).some((action: any) => /Ancestral Craving/.test(action.text)),
    false,
  );
  permanent.prepared = true;
  const i = game.abilities(permanent).findIndex((action: any) => /Ancestral Craving/.test(action.text));
  const before = game.players[1].hand.length;
  ok(game, 0, { type: 'activate', permanent: permanent.id, ability: i, targets: ['P1'] });
  assert.equal(permanent.prepared, false);
  settle(game);
  assert.equal(game.players[1].hand.length, before + 3);
  assert.equal(game.players[1].life, 17);
});

test("the turn's records count a prepared spell as a spell of its type, and each gain of life", () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 1);
  const permanent = put(game, 0, 'Bloodline Recollector // Ancestral Craving');
  permanent.prepared = true;
  const i = game.abilities(permanent).findIndex((action: any) => /Ancestral Craving/.test(action.text));
  assert.equal(spellsCast(game, 0, isSpellCard), 0);
  ok(game, 0, { type: 'activate', permanent: permanent.id, ability: i, targets: ['P1'] });
  assert.equal(spellsCast(game, 0), 1);
  assert.equal(spellsCast(game, 0, isSpellCard), 1, 'an instant or sorcery, as cards that ask for one see it');
  game.life(0, 2);
  assert.equal(firstGain(game, 0), true);
  game.life(0, 1);
  assert.equal(firstGain(game, 0), false);
  assert.equal(lifeGained(game, 0), 3);
});

test('flashback casts a card from the graveyard and exiles it afterwards', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const bear = put(game, 0, 'Sphinx of False Conclusions');
  const card = game.newCard('Predictive Preparations', 0);
  game.players[0].graveyard.push(card);
  ok(game, 0, { type: 'cast', card: card.id, targets: [bear.id, null] });
  settle(game);
  assert.equal(bear.counters['+1/+1'], 1);
  assert.equal(game.players[0].exile.includes(card), true);
  assert.equal(game.players[0].graveyard.includes(card), false);
});

test('an emblem keeps working and nothing can remove it', () => {
  const game = newGame();
  const ajani = put(game, 0, 'Ajani Resolute');
  const bear = put(game, 0, 'Sphinx of False Conclusions');
  ajani.counters.loyalty = 10;
  ok(game, 0, { type: 'activate', permanent: ajani.id, ability: abilityAt(game, ajani, '−10') });
  settle(game);
  assert.equal(game.power(bear), 6);
  const emblem = game.battlefield.find((permanent: any) => game.hasType(permanent, 'emblem'));
  assert.equal(game.matches({ types: ['permanent'] }, emblem, 1), false, 'an emblem is not a permanent');
});

test('convoke lets creatures pay for a spell', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  const card = hand(game, 0, 'Winter, Team Player');
  rejected(game, 0, { type: 'cast', card: card.id }, 'insufficient_mana');
  const helpers = [
    put(game, 0, 'Sphinx of False Conclusions'),
    put(game, 0, 'Sphinx of False Conclusions', { token: true }),
  ];
  ok(game, 0, { type: 'cast', card: card.id });
  assert.equal(
    helpers.every(permanent => permanent.tapped),
    true,
  );
});

test('Memory Trap holds a permanent until it leaves', () => {
  const game = newGame('Plains');
  const theirs = put(game, 1, 'Sphinx of False Conclusions');
  lands(game, 0, 'Plains', 5);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Memory Trap').id });
  until(game, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  until(game, x => !x.battlefield.includes(theirs), 'the creature to be exiled');
  game.destroy(named(game, 'Memory Trap')[0]);
  assert.equal(
    game.battlefield.some((permanent: any) => permanent.card === theirs.card),
    true,
  );
});

test('a creature that loses all abilities has no keywords until the Aura leaves', () => {
  const game = newGame('Island');
  const sphinx = put(game, 1, 'Sphinx of False Conclusions');
  assert.equal(game.kws(sphinx).has('flying'), true);
  const aura = put(game, 0, 'Infinite Coursework', { attachTo: sphinx.id });
  assert.equal(game.kws(sphinx).has('flying'), false);
  game.destroy(aura);
  assert.equal(game.kws(sphinx).has('flying'), true);
});

test('Tomik lets only one creature attack each of your planeswalkers', () => {
  const game = newGame();
  const action = put(game, 0, 'Sphinx of False Conclusions');
  const second = put(game, 0, 'Sphinx of False Conclusions', { token: true });
  put(game, 1, 'Tomik, Orzhov Lawmage');
  const jace = put(game, 1, 'The Theorist, Jace Beleren');
  until(game, x => x.pending?.kind === 'attackers', 'the attack declaration');
  rejected(game, 0, {
    type: 'declare_attackers',
    attackers: [action.id, second.id],
    attackTargets: { [action.id]: jace.id, [second.id]: jace.id },
  });
  ok(game, 0, {
    type: 'declare_attackers',
    attackers: [action.id, second.id],
    attackTargets: { [action.id]: jace.id },
  });
});

test('a limited match can be played with Reality Fracture boosters, and an unknown set is refused', async () => {
  const { Match } = await import('../src/match.ts');
  const match = new Match({ mode: 'sealed', set: 'fra' });
  for (let i = 0; i < 200; i += 1) {
    const defs = match.pack().map((n: string) => CARDS[n]);
    assert.equal(defs.length, 14);
    assert.equal(
      defs.every((cardDef: any) => cardDef.supported && (cardDef.set === 'fra' || cardDef.basic)),
      true,
    );
    assert.equal(defs[13].types.includes('land'), true);
  }
  assert.throws(
    () => new Match({ mode: 'sealed', set: 'zzz' }),
    (error: any) => error.code === 'unknown_set',
  );
});
