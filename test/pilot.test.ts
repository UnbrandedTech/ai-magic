import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ask, jevPrice, slim } from '../scripts/pilot.ts';

const view = {
  gameId: 'g1',
  you: 1,
  turn: 3,
  step: 'main1',
  activePlayer: 1,
  waitingOn: 1,
  winner: null,
  combat: null,
  stack: [],
  decision: { answerWith: 'cast', prompt: 'You have priority.', cast: [{ card: 'c9', name: 'Shock' }], lands: [] },
  players: [
    {
      seat: 0,
      name: 'Field',
      life: 20,
      handCount: 0,
      graveyard: [{ id: 'c1', name: 'Opt' }],
      exile: [],
      violations: 0,
    },
    { seat: 1, name: 'Tested', life: 0, handCount: 1, graveyard: [], exile: [], hand: [{ id: 'c9', name: 'Shock' }] },
  ],
  battlefield: [
    { id: 'p1', name: 'Bear', controller: 0, type: 'Creature', tapped: false, isCreature: true, power: 0, damage: 0 },
    { id: 'p2', name: 'Map', controller: 1, type: 'Token Artifact', tapped: true, isCreature: false, counters: {} },
  ],
};
const cards = {
  Shock: { type: 'Instant', text: 'Shock deals 2 damage to any target.' },
  Bear: { type: 'Creature', text: '' },
  Opt: { type: 'Instant', text: 'Scry 1. Draw a card.' },
  Divination: { type: 'Sorcery', text: 'Draw two cards.' },
};

test('a slim question keeps what the choice turns on and drops the rest', () => {
  const state: any = slim(view, cards, ['Pass.', 'Cast Shock.']);
  // The text of a card in hand or on the battlefield is kept. A card in a graveyard, or seen earlier, is a name.
  assert.deepEqual(Object.keys(state.cards), ['Shock', 'Bear']);
  assert.deepEqual(state.players[0], { seat: 0, life: 20, handCount: 0, graveyard: ['Opt'] });
  // A zero that says something stays: the seat, a life total, a power.
  assert.deepEqual(state.players[1], { seat: 1, life: 0, handCount: 1, hand: ['Shock'] });
  assert.deepEqual(state.battlefield, [
    { id: 'p1', name: 'Bear', controller: 0, power: 0 },
    { id: 'p2', name: 'Map', controller: 1, type: 'Token Artifact', tapped: true },
  ]);
  // The decision and the rest of the view are passed on as they are.
  assert.deepEqual(state.decision, view.decision);
  assert.equal(state.gameId, 'g1');
});

test('a chat model is asked for a letter, and its reply gives the play and the cost', async context => {
  let sent: any;
  context.mock.method(globalThis, 'fetch', async (url: string, init: any) => {
    sent = { url, key: init.headers.Authorization, body: JSON.parse(init.body) };
    return Response.json({
      choices: [{ message: { content: '{"choice":"B"}' } }],
      usage: { prompt_tokens: 900, cost: 0.0012 },
    });
  });
  process.env.PILOT_KEY = 'test-key';
  delete process.env.PILOT_URL;
  const answer = await ask('some/model', { turn: 1 }, ['Pass.', 'Cast Shock.'], 'low');
  assert.deepEqual(answer, { picked: 1, tokens: 900, cost: 0.0012 });
  assert.equal(sent.url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(sent.key, 'Bearer test-key');
  assert.equal(sent.body.model, 'some/model');
  assert.deepEqual(sent.body.reasoning, { effort: 'low' });
  // A model that does not think refuses the setting, so it is sent only when it is asked for.
  await ask('some/model', { turn: 1 }, ['Pass.', 'Cast Shock.']);
  assert.equal('reasoning' in sent.body, false);
  assert.deepEqual(sent.body.response_format.json_schema.schema.properties.choice.enum, ['A', 'B']);
  assert.match(sent.body.messages[1].content, /"B":"Cast Shock\."/);
});

test("Jev's rate doubles when 2027 starts", () => {
  assert.equal(jevPrice(Date.UTC(2026, 11, 31, 23, 59)), 0.021);
  assert.equal(jevPrice(Date.UTC(2027, 0, 1)), 0.042);
});
