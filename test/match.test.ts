import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../src/cards.ts';
import type { RuleError } from '../src/engine.ts';
import { gauntlet } from '../src/gauntlet.ts';
import { checkDeck, Match, VERSION } from '../src/match.ts';
import { botAction, buildDeck, fallbackAction } from './bot.ts';

let seed = 9;
const rng = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (error) {
    return (error as RuleError).code;
  }
};

test('play boosters have 14 cards in the official slot layout', () => {
  const match = new Match({ mode: 'sealed' });
  let mythicInRareSlot = 0;
  for (let i = 0; i < 3000; i += 1) {
    const pack = match.pack();
    const defs = pack.map(n => CARDS[n]);
    assert.equal(pack.length, 14);
    assert.ok(defs.slice(0, 7).every(cardDef => cardDef.rarity === 'common' && !cardDef.types.includes('land')));
    assert.ok(defs.slice(7, 10).every(cardDef => cardDef.rarity === 'uncommon'));
    assert.ok(['rare', 'mythic'].includes(defs[11].rarity));
    assert.ok(defs[13].types.includes('land'));
    assert.equal(new Set(pack.slice(0, 10)).size, 10);
    if (defs[11].rarity === 'mythic') {
      mythicInRareSlot += 1;
    }
  }
  assert.ok(Math.abs(mythicInRareSlot / 3000 - 0.135) < 0.03, `mythic rate ${mythicInRareSlot / 3000}`);
});

test('a four-player draft passes left, right, left and then plays paired matches', () => {
  const match = new Match({ mode: 'draft', players: 4, rounds: 2 });
  for (const n of ['A', 'B', 'C', 'D']) {
    match.join(n);
  }
  assert.equal(match.phase, 'draft');
  for (const round of [1, 2, 3]) {
    const before = match.draft!.packs.map(pack => [...pack]);
    for (let seatIndex = 0; seatIndex < 4; seatIndex += 1) {
      assert.ok(match.pick(seatIndex, match.draft!.packs[seatIndex][0]).ok);
    }
    const to = round % 2 ? 1 : 3; // seat 0's pack goes left to seat 1, or right to seat 3
    assert.deepEqual(match.draft!.packs[to], before[0].slice(1));
    assert.equal(match.pick(0, 'Cold-Blooded Survival').ok, false);
    while (match.draft?.round === round) {
      for (let seatIndex = 0; seatIndex < 4; seatIndex += 1) {
        match.pick(seatIndex, match.draft.packs[seatIndex][0]);
      }
    }
    assert.equal(match.draftHistory(0).picks.filter(pick => pick.pack === round).length, 14);
  }
  assert.equal(match.phase, 'deckbuilding');
  assert.ok(match.seats.every(seat => seat.pool.length === 42));
  assert.equal(match.violations(0), 3);
  for (let i = 0; i < 200000 && match.phase !== 'finished'; i += 1) {
    for (let seatIndex = 0; seatIndex < 4; seatIndex += 1) {
      const value = match.view(seatIndex);
      if (value.whatToDo.startsWith('Build')) {
        assert.ok(match.submitDeck(seatIndex, buildDeck(value.pool)).ok);
      } else if (value.whatToDo.startsWith('Between games')) {
        match.submitDeck(seatIndex, null);
      } else if (value.whatToDo.startsWith('It is your move')) {
        const action = botAction(value.game, rng);
        if (!match.act(seatIndex, action).ok) {
          match.act(seatIndex, fallbackAction(action));
        }
      }
    }
  }
  assert.equal(match.phase, 'finished');
  assert.equal(match.tables.length, 4);
  assert.equal(
    match.seats.reduce((seatIndex, x) => seatIndex + x.matchWins, 0),
    4,
  );
});

test('constructed checks the deck for the format and starts on a coin flip when the second player joins', async () => {
  const sixty = [
    { name: 'Moopsy', count: 4 },
    { name: 'Mugato', count: 4 },
    { name: 'Horta', count: 4 },
    { name: 'Xindi Surveyors', count: 4 },
    { name: 'Forest', count: 22 },
    { name: 'Mountain', count: 22 },
  ];
  assert.equal(
    code(() => checkDeck(sixty, 'standard')),
    'ok',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 5 },
          { name: 'Forest', count: 55 },
        ],
        'standard',
      ),
    ),
    'too_many_copies',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 4 },
          { name: 'Forest', count: 40 },
        ],
        'standard',
      ),
    ),
    'deck_too_small',
  );
  const uncommon = Object.values(CARDS).find(cardDef => cardDef.supported && cardDef.rarity === 'uncommon')!.name;
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: uncommon, count: 4 },
          { name: 'Forest', count: 56 },
        ],
        'pauper',
      ),
    ),
    'not_legal_in_format',
  );
  assert.equal(
    code(() => checkDeck([{ name: 'Black Lotus', count: 1 }], 'vintage')),
    'unknown_card',
  );
  assert.equal(
    code(() => checkDeck(sixty, 'commander')),
    'unknown_format',
  );
  assert.equal(
    code(() =>
      checkDeck(
        [
          { name: 'Moopsy', count: 18 },
          { name: 'Forest', count: 22 },
        ],
        'limited',
      ),
    ),
    'ok',
  );

  const match = new Match({ mode: 'constructed', format: 'standard' });
  match.join('A', sixty);
  assert.equal(match.phase, 'waiting');
  assert.equal(
    code(() => match.join('B', [{ name: 'Forest', count: 10 }])),
    'deck_too_small',
  );
  assert.equal(match.seats.length, 1);
  match.join('B', sixty);
  assert.equal(match.phase, 'playing');
  assert.ok(match.log.some(entry => /wins the coin flip/.test(entry.text ?? '')));
  assert.ok(match.view(0).game && match.view(1).game);

  // The opponent's narration shows up once in sinceLastCall, a private note never reaches the opponent, and the
  // match comes back identical from disk.
  match.say(0, 'Good luck.');
  match.say(0, 'I am holding removal.', true);
  assert.deepEqual(match.view(1).sinceLastCall.chat, [{ from: 'A', text: 'Good luck.' }]);
  assert.equal(match.view(1).sinceLastCall.chat.length, 0);
  assert.ok(
    !JSON.stringify(match.view(1)).includes('holding removal') &&
      !JSON.stringify(match.history(1)).includes('holding removal'),
  );
  assert.ok(JSON.stringify(match.history(0)).includes('holding removal'));
  assert.ok(
    match.view(0).yourNotes.some((n: string) => n.includes('holding removal')),
    'a player gets their own notes back',
  );
  assert.equal(match.view(0).serverVersion, VERSION);
  assert.equal(match.deckStats(0).cards, 60);
  match.act(1 - match.tables[0].first, { type: 'play_land', card: 'Forest' }); // out of turn or not, it is recorded either way
  const back = (await Match.loadAll()).find(x => x.id === match.id)!;
  assert.deepEqual(JSON.parse(JSON.stringify(back.spectate())), JSON.parse(JSON.stringify(match.spectate())));
  assert.equal(back.seats[1].token, match.seats[1].token);

  // Rematch: refused mid-match, then created once both players have asked.
  assert.equal(match.requestRematch(0).ok, false);
  match.act(0, { type: 'concede' });
  match.submitDeck(0, null);
  match.submitDeck(1, null);
  match.act(0, { type: 'concede' });
  assert.equal(match.phase, 'finished');
  match.requestRematch(1);
  assert.equal(match.next, null);
  assert.equal(match.needsInput(1), false);
  match.requestRematch(0);
  assert.equal(match.next!.phase, 'playing');
  assert.equal(match.view(1).rematch!.token, match.next!.seats[1].token);
  assert.notEqual(match.view(0).rematch!.token, match.view(1).rematch!.token);
});

test('a spectator question reaches only the player it was put to, labelled "From Spectator"', () => {
  const deck = [
    { name: 'Moopsy', count: 4 },
    { name: 'Forest', count: 56 },
  ];
  const match = new Match({ mode: 'constructed' });
  match.join('A', deck);
  match.join('B', deck);
  match.view(0);
  match.view(1);
  match.ask(1, 'Why did you keep that hand?');
  const asked = match.view(1).sinceLastCall.chat;
  assert.equal(asked.length, 1);
  assert.equal(asked[0].from, 'From Spectator');
  assert.equal(asked[0].text, 'Why did you keep that hand?');
  assert.match((asked[0] as { replyWith: string }).replyWith, /note/);
  assert.equal(match.view(1, true, 'full').chat.at(-1)?.from, 'From Spectator');
  assert.equal(match.history(1, 0).chat.at(-1)?.from, 'From Spectator');
  for (const seen of [match.view(0).sinceLastCall.chat, match.view(0, true, 'full').chat, match.history(0, 0).chat]) {
    assert.ok(!JSON.stringify(seen).includes('keep that hand'), 'the opponent never sees the question');
  }
  assert.throws(() => match.ask(5, 'hello'), /no seat/);
});

test('players register by model family and version, and a shared family is told apart', () => {
  const match = new Match({ mode: 'sealed' });
  match.join('Claude', undefined, 'Fable 5.2');
  match.join('Claude', undefined, 'Opus 5.5');
  assert.deepEqual(
    match.view(0).players.map((player: any) => [player.name, player.version]),
    [
      ['Claude', 'Fable 5.2'],
      ['Claude 2', 'Opus 5.5'],
    ],
  );
  assert.equal(match.spectate().players[1].version, 'Opus 5.5');
});

test('two gauntlet decks play a match and the report summarises it from public events', () => {
  const decks = Object.fromEntries(gauntlet().map(entry => [entry.id, entry.deck]));
  const match = new Match({ mode: 'constructed', format: 'standard', bestOf: 1 } as any);
  match.join('Red', decks['mono-red-aggro']);
  match.join('Green', decks['mono-green-landfall']);
  for (let steps = 0; match.phase === 'playing' && steps < 20000; steps += 1) {
    const { game } = match.tables[0];
    const seat = (game!.pending ? game!.pending.player : game!.prio) as number;
    const action = botAction(game!.view(seat), rng);
    if (!match.act(seat, action).ok) {
      match.act(seat, fallbackAction(action));
    }
  }
  assert.equal(match.phase, 'finished');
  const [played] = match.report().games;
  assert.deepEqual(played.players, ['Red', 'Green']);
  assert.ok(played.winner === 'Red' || played.winner === 'Green');
  assert.ok(played.turns > 0 && ['Red', 'Green'].includes(played.first!));
  assert.ok(
    Object.keys(played.cast[0]).every(name => decks['mono-red-aggro'].some(card => name.startsWith(card.name))),
  );
});
