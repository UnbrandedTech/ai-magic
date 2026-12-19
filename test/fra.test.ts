// Checks for the rules Reality Fracture added: planeswalkers, Empower Jace, prepared spells, flashback, emblems,
// convoke and a few hand-written cards, each driven through the engine the way a player would.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../src/cards.ts';
import { game, hand, lands, ok, put, rejected, until } from './rules/harness.ts';

const named = (g: any, name: string) => g.bf.filter((p: any) => g.d(p).name === name);
const abilityAt = (g: any, p: any, start: string) => g.abilities(p).findIndex((a: any) => a.text.startsWith(start));
const settle = (g: any) => until(g, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');

test('Reality Fracture is loaded next to Star Trek and nearly all of it is implemented', () => {
  const fra = Object.values(CARDS).filter(c => c.set === 'fra');
  assert.equal(fra.length > 250, true);
  assert.deepEqual(
    fra.filter(c => !c.supported).map(c => c.name),
    ['Emrakul, the Exigent Doom', 'Extrapolate the Impossible', 'Uldaros Theorix'],
  );
});

test('a planeswalker enters with its loyalty and gives one loyalty ability a turn', () => {
  const g = game('Island');
  const jace = put(g, 0, 'The Theorist, Jace Beleren');
  assert.equal(jace.counters.loyalty, 3);
  ok(g, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(g, jace, '+1') });
  assert.equal(jace.counters.loyalty, 4, 'the loyalty cost is paid on activation');
  settle(g);
  assert.equal(named(g, 'Illusion').length + g.bf.filter((p: any) => p.token && g.isCreature(p)).length > 0, true);
  rejected(g, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(g, jace, '+1') }, 'loyalty');
  rejected(g, 0, { type: 'activate', permanent: jace.id, ability: abilityAt(g, jace, '−6') }, 'loyalty');
});

test('damage removes loyalty and a planeswalker with none is put into the graveyard', () => {
  const g = game();
  const jace = put(g, 1, 'The Theorist, Jace Beleren');
  g.damagePerm(jace, 2, new Set(), 0);
  assert.equal(jace.counters.loyalty, 1);
  g.damagePerm(jace, 5, new Set(), 0);
  until(g, x => !x.bf.includes(jace), 'the state-based action to remove it');
});

test('a creature can attack a planeswalker, and its damage goes there instead of to the player', () => {
  const g = game();
  const bear = put(g, 0, 'Sphinx of False Conclusions');
  const jace = put(g, 1, 'The Theorist, Jace Beleren');
  until(g, x => x.pending?.kind === 'attackers', 'the attack declaration');
  ok(g, 0, { type: 'declare_attackers', attackers: [bear.id], attackTargets: { [bear.id]: jace.id } });
  until(g, x => x.step === 'main2', 'combat to finish');
  assert.equal(g.players[1].life, 20);
  assert.equal(g.bf.includes(jace), false, 'four damage removes all three loyalty');
});

test('Empower Jace makes the Jace token once and then adds to it', () => {
  const g = game();
  g.empower(0, 2);
  g.empower(0, 3);
  const jaces = named(g, 'Jace');
  assert.equal(jaces.length, 1);
  assert.equal(jaces[0].counters.loyalty, 5);
  assert.equal(g.hasType(jaces[0], 'planeswalker'), true);
});

test('a prepared creature casts a copy of its spell once and becomes unprepared', () => {
  const g = game('Swamp');
  lands(g, 0, 'Swamp', 1);
  const p = put(g, 0, 'Bloodline Recollector // Ancestral Craving');
  assert.equal(
    g.abilities(p).some((a: any) => /Ancestral Craving/.test(a.text)),
    false,
  );
  p.prepared = true;
  const i = g.abilities(p).findIndex((a: any) => /Ancestral Craving/.test(a.text));
  const before = g.players[1].hand.length;
  ok(g, 0, { type: 'activate', permanent: p.id, ability: i, targets: ['P1'] });
  assert.equal(p.prepared, false);
  settle(g);
  assert.equal(g.players[1].hand.length, before + 3);
  assert.equal(g.players[1].life, 17);
});

test('flashback casts a card from the graveyard and exiles it afterwards', () => {
  const g = game('Plains');
  lands(g, 0, 'Plains', 4);
  const bear = put(g, 0, 'Sphinx of False Conclusions');
  const c = { id: g.newId('c'), name: 'Predictive Preparations', owner: 0 };
  g.players[0].graveyard.push(c);
  ok(g, 0, { type: 'cast', card: c.id, targets: [bear.id, null] });
  settle(g);
  assert.equal(bear.counters['+1/+1'], 1);
  assert.equal(g.players[0].exile.includes(c), true);
  assert.equal(g.players[0].graveyard.includes(c), false);
});

test('an emblem keeps working and nothing can remove it', () => {
  const g = game();
  const ajani = put(g, 0, 'Ajani Resolute');
  const bear = put(g, 0, 'Sphinx of False Conclusions');
  ajani.counters.loyalty = 10;
  ok(g, 0, { type: 'activate', permanent: ajani.id, ability: abilityAt(g, ajani, '−10') });
  settle(g);
  assert.equal(g.power(bear), 6);
  const emblem = g.bf.find((p: any) => g.hasType(p, 'emblem'));
  assert.equal(g.matches({ types: ['permanent'] }, emblem, 1), false, 'an emblem is not a permanent');
});

test('convoke lets creatures pay for a spell', () => {
  const g = game('Mountain');
  lands(g, 0, 'Mountain', 3);
  const c = hand(g, 0, 'Winter, Team Player');
  rejected(g, 0, { type: 'cast', card: c.id }, 'insufficient_mana');
  const helpers = [put(g, 0, 'Sphinx of False Conclusions'), put(g, 0, 'Sphinx of False Conclusions', { token: true })];
  ok(g, 0, { type: 'cast', card: c.id });
  assert.equal(
    helpers.every(p => p.tapped),
    true,
  );
});

test('Memory Trap holds a permanent until it leaves', () => {
  const g = game('Plains');
  const theirs = put(g, 1, 'Sphinx of False Conclusions');
  lands(g, 0, 'Plains', 5);
  ok(g, 0, { type: 'cast', card: hand(g, 0, 'Memory Trap').id });
  until(g, x => x.pending?.kind === 'targets', 'the trigger to ask for a target');
  ok(g, 0, { type: 'choose_targets', mode: 0, targets: [theirs.id] });
  until(g, x => !x.bf.includes(theirs), 'the creature to be exiled');
  g.destroy(named(g, 'Memory Trap')[0]);
  assert.equal(
    g.bf.some((p: any) => p.card === theirs.card),
    true,
  );
});

test('a creature that loses all abilities has no keywords until the Aura leaves', () => {
  const g = game('Island');
  const sphinx = put(g, 1, 'Sphinx of False Conclusions');
  assert.equal(g.kws(sphinx).has('flying'), true);
  const aura = put(g, 0, 'Infinite Coursework', { attachTo: sphinx.id });
  assert.equal(g.kws(sphinx).has('flying'), false);
  g.destroy(aura);
  assert.equal(g.kws(sphinx).has('flying'), true);
});

test('Tomik lets only one creature attack each of your planeswalkers', () => {
  const g = game();
  const a = put(g, 0, 'Sphinx of False Conclusions');
  const b = put(g, 0, 'Sphinx of False Conclusions', { token: true });
  put(g, 1, 'Tomik, Orzhov Lawmage');
  const jace = put(g, 1, 'The Theorist, Jace Beleren');
  until(g, x => x.pending?.kind === 'attackers', 'the attack declaration');
  rejected(g, 0, {
    type: 'declare_attackers',
    attackers: [a.id, b.id],
    attackTargets: { [a.id]: jace.id, [b.id]: jace.id },
  });
  ok(g, 0, { type: 'declare_attackers', attackers: [a.id, b.id], attackTargets: { [a.id]: jace.id } });
});

test('a limited match can be played with Reality Fracture boosters, and an unknown set is refused', async () => {
  const { Match } = await import('../src/match.ts');
  const m = new Match({ mode: 'sealed', set: 'fra' });
  for (let i = 0; i < 200; i++) {
    const p = m.pack().map((n: string) => CARDS[n]);
    assert.equal(p.length, 14);
    assert.equal(
      p.every((c: any) => c.supported && (c.set === 'fra' || c.basic)),
      true,
    );
    assert.equal(p[13].types.includes('land'), true);
  }
  assert.throws(
    () => new Match({ mode: 'sealed', set: 'zzz' }),
    (e: any) => e.code === 'unknown_set',
  );
});
