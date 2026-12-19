import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CARDS } from '../src/cards.ts';
import type { RuleError } from '../src/engine.ts';
import { checkDeck, Match, VERSION } from '../src/match.ts';
import { botAction, buildDeck } from './bot.ts';

let seed = 9;
const rng = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const code = (fn: () => unknown) => {
  try {
    fn();
    return 'ok';
  } catch (e) {
    return (e as RuleError).code;
  }
};

test('play boosters have 14 cards in the official slot layout', () => {
  const m = new Match({ mode: 'sealed' });
  let mythicInRareSlot = 0;
  for (let i = 0; i < 3000; i++) {
    const p = m.pack(),
      r = p.map(n => CARDS[n]);
    assert.equal(p.length, 14);
    assert.ok(r.slice(0, 7).every(c => c.rarity === 'common' && !c.types.includes('land')));
    assert.ok(r.slice(7, 10).every(c => c.rarity === 'uncommon'));
    assert.ok(['rare', 'mythic'].includes(r[11].rarity));
    assert.ok(r[13].types.includes('land'));
    assert.equal(new Set(p.slice(0, 10)).size, 10);
    if (r[11].rarity === 'mythic') mythicInRareSlot++;
  }
  assert.ok(Math.abs(mythicInRareSlot / 3000 - 0.135) < 0.03, `mythic rate ${mythicInRareSlot / 3000}`);
});

test('a four-player draft passes left, right, left and then plays paired matches', () => {
  const m = new Match({ mode: 'draft', players: 4, rounds: 2 });
  for (const n of ['A', 'B', 'C', 'D']) m.join(n);
  assert.equal(m.phase, 'draft');
  for (const round of [1, 2, 3]) {
    const before = m.draft!.packs.map(p => [...p]);
    for (let s = 0; s < 4; s++) assert.ok(m.pick(s, m.draft!.packs[s][0]).ok);
    const to = round % 2 ? 1 : 3; // seat 0's pack goes left to seat 1, or right to seat 3
    assert.deepEqual(m.draft!.packs[to], before[0].slice(1));
    assert.equal(m.pick(0, 'Cold-Blooded Survival').ok, false);
    while (m.draft?.round === round) for (let s = 0; s < 4; s++) m.pick(s, m.draft!.packs[s][0]);
    assert.equal(m.draftHistory(0).picks.filter(p => p.pack === round).length, 14);
  }
  assert.equal(m.phase, 'deckbuilding');
  assert.ok(m.seats.every(s => s.pool.length === 42));
  assert.equal(m.violations(0), 3);
  for (let i = 0; i < 200000 && m.phase !== 'finished'; i++) {
    for (let s = 0; s < 4; s++) {
      const v = m.view(s);
      if (v.whatToDo.startsWith('Build')) assert.ok(m.submitDeck(s, buildDeck(v.pool!)).ok);
      else if (v.whatToDo.startsWith('Between games')) m.submitDeck(s, null);
      else if (v.whatToDo.startsWith('It is your move')) {
        const a = botAction(v.game, rng);
        if (!m.act(s, a).ok)
          m.act(
            s,
            a.type === 'declare_blockers'
              ? { type: 'declare_blockers', blocks: [] }
              : a.type === 'declare_attackers'
                ? { type: 'declare_attackers', attackers: [] }
                : { type: 'pass' },
          );
      }
    }
  }
  assert.equal(m.phase, 'finished');
  assert.equal(m.tables.length, 4);
  assert.equal(
    m.seats.reduce((s, x) => s + x.matchWins, 0),
    4,
  );
});

test('constructed checks the deck for the format and starts on a coin flip when the second player joins', () => {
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
  const uncommon = Object.values(CARDS).find(c => c.supported && c.rarity === 'uncommon')!.name;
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

  const m = new Match({ mode: 'constructed', format: 'standard' });
  m.join('A', sixty);
  assert.equal(m.phase, 'waiting');
  assert.equal(
    code(() => m.join('B', [{ name: 'Forest', count: 10 }])),
    'deck_too_small',
  );
  assert.equal(m.seats.length, 1);
  m.join('B', sixty);
  assert.equal(m.phase, 'playing');
  assert.ok(m.log.some(e => /wins the coin flip/.test(e.text ?? '')));
  assert.ok(m.view(0).game && m.view(1).game);

  // The opponent's narration shows up once in sinceLastCall, a private note never reaches the opponent, and the
  // match comes back identical from disk.
  m.say(0, 'Good luck.');
  m.say(0, 'I am holding removal.', true);
  assert.deepEqual(m.view(1).sinceLastCall.chat, [{ from: 'A', text: 'Good luck.' }]);
  assert.equal(m.view(1).sinceLastCall.chat.length, 0);
  assert.ok(
    !JSON.stringify(m.view(1)).includes('holding removal') && !JSON.stringify(m.history(1)).includes('holding removal'),
  );
  assert.ok(JSON.stringify(m.history(0)).includes('holding removal'));
  assert.ok(
    m.view(0).yourNotes.some((n: string) => n.includes('holding removal')),
    'a player gets their own notes back',
  );
  assert.equal(m.view(0).serverVersion, VERSION);
  assert.equal(m.deckStats(0).cards, 60);
  m.act(1 - m.tables[0].first, { type: 'play_land', card: 'Forest' }); // out of turn or not, it is recorded either way
  const back = Match.loadAll().find(x => x.id === m.id)!;
  assert.deepEqual(JSON.parse(JSON.stringify(back.spectate())), JSON.parse(JSON.stringify(m.spectate())));
  assert.equal(back.seats[1].token, m.seats[1].token);

  // Rematch: refused mid-match, then created once both players have asked.
  assert.equal(m.requestRematch(0).ok, false);
  m.act(0, { type: 'concede' });
  m.submitDeck(0, null);
  m.submitDeck(1, null);
  m.act(0, { type: 'concede' });
  assert.equal(m.phase, 'finished');
  m.requestRematch(1);
  assert.equal(m.next, null);
  assert.equal(m.needsInput(1), false);
  m.requestRematch(0);
  assert.equal(m.next!.phase, 'playing');
  assert.equal(m.view(1).rematch!.token, m.next!.seats[1].token);
  assert.notEqual(m.view(0).rematch!.token, m.view(1).rematch!.token);
});

test('a spectator question reaches only the player it was put to, labelled "From Spectator"', () => {
  const deck = [
    { name: 'Moopsy', count: 4 },
    { name: 'Forest', count: 56 },
  ];
  const m = new Match({ mode: 'constructed' });
  m.join('A', deck);
  m.join('B', deck);
  m.view(0);
  m.view(1);
  m.ask(1, 'Why did you keep that hand?');
  const asked = m.view(1).sinceLastCall.chat;
  assert.equal(asked.length, 1);
  assert.equal(asked[0].from, 'From Spectator');
  assert.equal(asked[0].text, 'Why did you keep that hand?');
  assert.match((asked[0] as { replyWith: string }).replyWith, /note/);
  assert.equal(m.view(1, true, 'full').chat.at(-1)?.from, 'From Spectator');
  assert.equal(m.history(1, 0).chat.at(-1)?.from, 'From Spectator');
  for (const seen of [m.view(0).sinceLastCall.chat, m.view(0, true, 'full').chat, m.history(0, 0).chat])
    assert.ok(!JSON.stringify(seen).includes('keep that hand'), 'the opponent never sees the question');
  assert.throws(() => m.ask(5, 'hello'), /no seat/);
});

test('players register by model family and version, and a shared family is told apart', () => {
  const m = new Match({ mode: 'sealed' });
  m.join('Claude', undefined, 'Fable 5.2');
  m.join('Claude', undefined, 'Opus 5.5');
  assert.deepEqual(
    m.view(0).players.map((p: any) => [p.name, p.version]),
    [
      ['Claude', 'Fable 5.2'],
      ['Claude 2', 'Opus 5.5'],
    ],
  );
  assert.equal(m.spectate().players[1].version, 'Opus 5.5');
});
