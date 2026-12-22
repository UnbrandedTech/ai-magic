// Checks for cards with more than one face or state: adventurer cards, transforming and modal double-faced
// cards, split cards and Rooms, Classes and Cases. Each is driven through the engine the way a player would.
import './allSets.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CARDS, def, script, TOKENS } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { creatures, defineCard, fn, makeMode, solving, trig } from '../src/sets/shared/index.ts';
import { botAction, fallbackAction } from './bot.ts';
import { hand, inZone, lands, makeCard, newGame, ok, put, rejected, until } from './rules/harness.ts';

const FAMILIAR = 'Frolicking Familiar // Blow Off Steam';
const MONICA = 'Monica Rambeau // Photon, Living Light';
const PHOTON = 'Photon, Living Light';
const BRICKS = 'Clay-Fired Bricks // Cosmium Kiln';
const FUSS = 'Fuss // Bother';
const ROOM = 'Glassworks // Shattered Yard';
const TALENT = "Builder's Talent";
const FALCON = 'Case of the Filched Falcon';

const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const abilityAt = (game: any, permanent: any, start: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.startsWith(start));
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
const castsOf = (game: any, card: any) => game.view(0).decision.cast.filter((option: any) => option.card === card.id);
// Records every event of one kind that the game emits from now on.
const hear = (game: any, on: string) => {
  const heard: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (name: string, event: any, extra: any) => {
    if (name === on) {
      heard.push(event);
    }
    emit(name, event, extra);
  };
  return heard;
};

// A hand-written card with two faces is finished one face at a time, and then the card itself. The wording comes
// from the card data, as it does in the set files.
defineCard(PHOTON, cardDef =>
  trig(
    cardDef,
    'castNoncreature',
    makeMode(
      cardDef.text.split('\n')[1],
      [],
      fn((game, ctx) => {
        for (const other of creatures(game, ctx.ctrl)) {
          if (other.id !== ctx.source) {
            game.putCounters(other, '+1/+1', 1);
          }
        }
      }),
    ),
  ),
);
defineCard(MONICA, () => {});

test('no layout is unsupported, and every card fails for an ordinary reason or works', () => {
  const raw: any[] = JSON.parse(readFileSync(new URL('../data/standard.json', import.meta.url), 'utf8'));
  // The back of a meld pair is kept with the tokens.
  const waiting = raw.filter(card => /^layout/.test((CARDS[card.name] ?? TOKENS[card.name]).unsupported ?? ''));
  assert.deepEqual(waiting, []);
  for (const layout of ['adventure', 'transform', 'split', 'meld']) {
    assert.equal(
      raw.some(card => card.layout === layout && CARDS[card.name].supported),
      true,
      layout,
    );
  }
});

test('an adventurer card is cast as either half, and a resolved Adventure waits in exile to be cast as the card', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Mountain', 1);
  const card = hand(game, 0, FAMILIAR);
  assert.deepEqual(CARDS[FAMILIAR].types, ['creature'], 'outside the stack it is only the creature');
  assert.deepEqual(
    castsOf(game, card).map((option: any) => option.face),
    [undefined, 'Blow Off Steam'],
  );
  ok(game, 0, { type: 'cast', card: card.id, face: 'Blow Off Steam', targets: ['P1'] });
  const [spell] = game.stack;
  assert.equal(spell.name, 'Blow Off Steam');
  assert.deepEqual(game.candidates({ zone: 'stack', filter: { types: ['creature'] } }, 1), []);
  assert.deepEqual(game.candidates({ zone: 'stack', filter: { types: ['instant'] } }, 1), [spell.id]);
  settle(game);
  assert.equal(game.players[1].life, 19);
  assert.equal(
    game.view(1).players[0].exile.some((entry: any) => entry.id === card.id),
    true,
    'public',
  );
  assert.deepEqual(
    castsOf(game, card).map((option: any) => [option.from, option.face]),
    [['exile', undefined]],
  );
  rejected(game, 0, { type: 'cast', card: card.id, face: 'Blow Off Steam', targets: ['P1'] }, 'card_not_in_hand');
  ok(game, 0, { type: 'cast', card: card.id });
  settle(game);
  const [familiar] = named(game, FAMILIAR);
  assert.equal(game.isCreature(familiar), true);
  assert.equal(familiar.cast.from, 'exile');
});

test('an Adventure that loses its target goes to the graveyard and cannot be cast from there', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const card = hand(game, 0, FAMILIAR);
  const target = put(game, 1, FAMILIAR);
  ok(game, 0, { type: 'cast', card: card.id, face: 'Blow Off Steam', targets: [target.id] });
  game.leave(target, 'hand');
  settle(game);
  assert.equal(game.players[0].graveyard.includes(card), true);
  assert.equal(game.grants.has(card.id), false);
  rejected(game, 0, { type: 'cast', card: card.id }, 'card_not_in_hand');
});

test('"transform" is an effect scripted text compiles to, and an ability turns the permanent to its other face', () => {
  assert.deepEqual(script('Transform ~.')!.effects, [{ op: 'transform', t: 'self' }]);
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  lands(game, 0, 'Mountain', 2);
  const heard = hear(game, 'transformed');
  const monica = put(game, 0, MONICA);
  monica.damage = 1;
  ok(game, 0, { type: 'activate', permanent: monica.id, ability: 0 });
  settle(game);
  assert.equal(monica.face, PHOTON);
  assert.equal(game.defOf(monica).name, PHOTON);
  assert.equal(game.kws(monica).has('hexproof'), true);
  assert.equal(monica.damage, 1, 'it is the same permanent');
  assert.equal(game.view(1).battlefield.find((entry: any) => entry.id === monica.id).face, PHOTON);
  game.transform(monica);
  assert.equal(game.defOf(monica).name, MONICA);
  assert.deepEqual(
    heard.map(event => event.perm),
    [monica, monica],
  );
  game.transform(monica);
  game.leave(monica, 'hand');
  const back = game.players[0].hand.at(-1);
  assert.equal(def(back.name), CARDS[MONICA], 'it leaves the battlefield front face up');
});

test('craft exiles the permanent and a material and returns the card transformed, with the mana value of its front', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 7);
  const bricks = put(game, 0, BRICKS);
  const treasure = put(game, 0, 'Treasure', { token: true });
  ok(game, 0, { type: 'activate', permanent: bricks.id, ability: abilityAt(game, bricks, 'Craft') });
  ok(game, 0, { type: 'choose', ids: [treasure.id] });
  assert.equal(inZone(game, 0, 'exile', BRICKS), true, 'exiled as a cost');
  settle(game);
  const [kiln] = named(game, 'Cosmium Kiln');
  assert.equal(kiln.card, bricks.card);
  assert.equal(game.defOf(kiln).mv, CARDS[BRICKS].mv);
  assert.equal(game.battlefield.includes(treasure), false);
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token).length, 2, 'its enters trigger');
  // Any effect can put a card onto the battlefield transformed.
  const other = game.enter(makeCard(game, 0, BRICKS), 0, { face: CARDS[BRICKS].back });
  assert.equal(game.defOf(other).name, 'Cosmium Kiln');
});

test('a modal double-faced card is cast as either face and is that face on the stack and the battlefield', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  lands(game, 0, 'Mountain', 2);
  const card = hand(game, 0, MONICA);
  assert.deepEqual(
    castsOf(game, card).map((option: any) => [option.face, option.cost]),
    [
      [undefined, '{2}{W}'],
      [PHOTON, '{2}{R}{W}{W}'],
    ],
  );
  rejected(game, 0, { type: 'cast', card: card.id, face: 'Blow Off Steam' }, 'bad_action');
  ok(game, 0, { type: 'cast', card: card.id, face: PHOTON });
  assert.equal(game.stack[0].name, PHOTON);
  settle(game);
  const [photon] = named(game, PHOTON);
  assert.equal(photon.card, card);
  assert.equal(game.power(photon), def(PHOTON).power);
  game.leave(photon, 'graveyard');
  assert.equal(inZone(game, 0, 'graveyard', MONICA), true);
});

test('a split card is cast as one half and has both halves everywhere else', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const card = hand(game, 0, FUSS);
  assert.equal(CARDS[FUSS].mv, def('Fuss').mv + def('Bother').mv);
  assert.deepEqual(
    castsOf(game, card).map((option: any) => option.face),
    ['Fuss'],
    'only the half that can be paid for',
  );
  rejected(game, 0, { type: 'cast', card: card.id }, 'timing');
  ok(game, 0, { type: 'cast', card: card.id, face: 'Fuss' });
  settle(game);
  assert.equal(inZone(game, 0, 'graveyard', FUSS), true);
});

test('a Room enters with the door that was cast unlocked, and the other door is unlocked at sorcery speed', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 8);
  const heard = hear(game, 'unlock');
  const victim = put(game, 1, FAMILIAR);
  const card = hand(game, 0, ROOM);
  ok(game, 0, { type: 'cast', card: card.id, face: 'Glassworks' });
  until(game, x => x.pending?.kind === 'targets', 'the trigger of the unlocked door');
  ok(game, 0, { type: 'choose_targets', targets: [victim.id] });
  settle(game);
  assert.equal(game.battlefield.includes(victim), false);
  const [room] = game.battlefield.filter((permanent: any) => permanent.card === card);
  assert.equal(room.face, 'Glassworks');
  assert.deepEqual(
    game.abilities(room).map((ability: any) => ability.text),
    [`Unlock Shattered Yard ${def('Shattered Yard').manaCost}`],
  );
  ok(game, 0, { type: 'activate', permanent: room.id, ability: 0 });
  assert.equal(game.stack.length, 0, 'unlocking does not use the stack');
  assert.equal(game.defOf(room).name, ROOM);
  assert.equal(game.abilities(room).length, 0);
  assert.deepEqual(
    heard.map(event => [event.perm, event.door, event.full]),
    [
      [room, 0, false],
      [room, 1, true],
    ],
  );
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.players[1].life, 19, 'the second door works once it is unlocked');
});

test("a Room that was not cast has both doors locked, and a door cannot be unlocked in an opponent's turn", () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 8);
  const room = put(game, 0, ROOM);
  assert.equal(game.defOf(room).triggers.length, 0);
  assert.equal(game.abilities(room).length, 2);
  until(game, x => x.active === 1 && x.prio === 0 && !x.pending, "priority in the opponent's turn");
  rejected(game, 0, { type: 'activate', permanent: room.id, ability: 1 }, 'timing');
  assert.equal(game.players[1].life, 20, 'a locked door does nothing');
});

test('a Class gains its levels in order at sorcery speed, and each level is announced', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 6);
  const heard = hear(game, 'level');
  const talent = put(game, 0, TALENT);
  assert.equal(game.defOf(talent).level, 1);
  ok(game, 0, {
    type: 'activate',
    permanent: talent.id,
    ability: abilityAt(game, talent, def(TALENT).activated[0].text),
  });
  settle(game);
  assert.equal(talent.face, `${TALENT} (level 2)`);
  assert.equal(game.defOf(talent).name, TALENT);
  assert.equal(game.abilities(talent).length, 1, 'the ability that gains level 3 has replaced the one for level 2');
  ok(game, 0, { type: 'activate', permanent: talent.id, ability: 0 });
  settle(game);
  assert.equal(game.defOf(talent).level, 3);
  assert.equal(game.abilities(talent).length, 0);
  assert.deepEqual(
    heard.map(event => event.n),
    [2, 3],
  );
});

test("a Case is solved at its controller's end step once its condition holds", () => {
  // The compiler cannot read this condition, so the card says it by hand, as a set file would.
  const artifacts = (game: any, permanent: any) =>
    game.battlefield.filter((other: any) => other.ctrl === permanent.ctrl && game.hasType(other, 'artifact')).length >=
    3;
  CARDS[FALCON].triggers.push(solving(CARDS[FALCON].text.split('\n')[1], artifacts));
  const game = newGame();
  const heard = hear(game, 'solved');
  const falcon = put(game, 0, FALCON);
  for (let i = 0; i < 2; i += 1) {
    put(game, 0, 'Treasure', { token: true });
  }
  until(game, x => x.turn === 2, 'the second turn');
  assert.equal(falcon.face, undefined, 'two artifacts are not enough');
  put(game, 0, 'Treasure', { token: true });
  until(game, x => x.turn === 4, 'the fourth turn');
  assert.equal(falcon.face, CARDS[FALCON].solved);
  assert.equal(heard.length, 1);
});

test('random games with the new layouts do not crash, and replay exactly from their seed and actions', () => {
  const pool = Object.values(CARDS).filter(cardDef => cardDef.supported && (cardDef.faces || cardDef.back));
  const seen = { adventure: 0, exile: 0, unlocks: 0, transforms: 0 };
  for (let seed = 1; seed <= 40; seed += 1) {
    let state = seed * 7919;
    const rng = () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
    const deck = () => {
      const colors = [...'WUBRG'].sort(() => rng() - 0.5).slice(0, 2);
      const fits = pool.filter(cardDef => cardDef.colors.every(color => colors.includes(color)));
      const basics: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
      return Array.from({ length: 40 }, (_unused, i) =>
        i < 22 ? fits[Math.floor(rng() * fits.length)].name : basics[colors[i % 2]],
      );
    };
    const game: any = new Game(`layouts${seed}`, ['A', 'B'], [deck(), deck()], seed, 0);
    for (let steps = 0; game.winner === null && steps < 20000; steps += 1) {
      const seat = game.pending ? game.pending.player : game.prio;
      const action = botAction(game.view(seat), rng);
      if (!game.act(seat, action).ok) {
        assert.equal(game.act(seat, fallbackAction(action)).ok, true, `seed ${seed}`);
      }
    }
    assert.notEqual(game.winner, null, `seed ${seed} finishes`);
    assert.equal(
      JSON.stringify(Game.restore(game.snapshot()).view(null)),
      JSON.stringify(game.view(null)),
      `seed ${seed} replays`,
    );
    for (const entry of game.log) {
      if (/is exiled on an adventure/.test(entry.text ?? '')) {
        seen.adventure += 1;
      }
      if (entry.kind === 'action' && entry.ok && entry.action.type === 'cast' && !entry.action.face) {
        if (game.log.some((earlier: any) => earlier.seq < entry.seq && earlier.action?.card === entry.action.card)) {
          seen.exile += 1;
        }
      }
      if (/ unlocks /.test(entry.text ?? '')) {
        seen.unlocks += 1;
      }
      if (/ transforms into /.test(entry.text ?? '')) {
        seen.transforms += 1;
      }
    }
  }
  for (const [what, count] of Object.entries(seen)) {
    assert.equal(count > 0, true, `${what} happened in some game`);
  }
});
