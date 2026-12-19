// Checks for the Standard card pool and for boards with hundreds of permanents.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS, coverage, DRAFTABLE, SET_NAMES, SETS } from '../src/cards.ts';
import { checkDeck } from '../src/match.ts';
import { makeCard, newGame, step } from './rules/harness.ts';

test('the Standard pool is loaded, and only sets that are nearly complete can be drafted', () => {
  const standard = Object.values(CARDS).filter(cardDef => cardDef.legal?.standard === 'legal' && !cardDef.basic);
  assert.equal(standard.length > 5000, true);
  assert.equal(Object.keys(SET_NAMES).length > 15, true);
  for (const text of Object.keys(SETS)) assert.equal(coverage(text).ok / coverage(text).of >= DRAFTABLE, true, text);
  assert.equal('fdn' in SETS, false, 'Foundations is loaded but not complete enough to draft');
});

test('a constructed Standard deck may use any implemented Standard card and no other', () => {
  const lands = { name: 'Forest', count: 24 };
  const ok = Object.values(CARDS)
    .filter(cardDef => cardDef.supported && cardDef.set === 'fdn' && cardDef.colors.join() === 'G' && !cardDef.basic)
    .slice(0, 9)
    .map(cardDef => ({ name: cardDef.name, count: 4 }));
  assert.equal(checkDeck([lands, ...ok], 'standard').length, 60);
  const missing = Object.values(CARDS).find(cardDef => !cardDef.supported && cardDef.set === 'fdn')!;
  assert.throws(() => checkDeck([lands, ...ok, { name: missing.name, count: 1 }], 'standard'), /does not implement/);
});

test('an upkeep with 300 token copies triggering at once stays fast', () => {
  const game = newGame();
  for (let i = 0; i < 300; i += 1) game.enter(makeCard(game, 0, 'Troubling Tribbles'), 0, { token: true });
  game.trigQ.length = 0;
  const started = Date.now();
  for (let i = 0; i < 5000 && !(game.turn === 3 && game.step === 'main1'); i += 1) step(game);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.card.name === 'Troubling Tribbles').length, 600);
  // Before permanents that change others were collected once per pass, this took several seconds.
  assert.equal(Date.now() - started < 2500, true, `took ${Date.now() - started} ms`);
});
