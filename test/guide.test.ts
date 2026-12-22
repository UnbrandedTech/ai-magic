// The worked example of docs/building-cards.md, kept as a test so the guide cannot go out of date. The cards are
// invented for the guide: their names and their text belong to this project.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addCards, def } from '../src/cards.ts';
import {
  ability,
  battlefield,
  boost,
  creaturesDied,
  defineCard,
  fn,
  hooks,
  lifeGained,
  makeMode,
  onAttacks,
  onEtb,
  rest,
  row,
  sacOne,
  scripted,
  scryFx,
} from '../src/sets/shared/index.ts';
import { chooseIds, chooseTargets, hand, lands, newGame, ok, put, until } from './rules/harness.ts';

// ------------------------------------------------------------------ step 1: the card data

const creature = { layout: 'normal', rarity: 'common', power: '2', toughness: '2' };
const CARDS = [
  {
    ...creature,
    name: 'Lantern Moth',
    mana_cost: '{1}{W}',
    cmc: 2,
    colors: ['W'],
    type_line: 'Creature — Insect',
    oracle_text: 'Flying\nWhen this creature enters, you gain 2 life.',
  },
  {
    ...creature,
    name: 'Tally Keeper',
    mana_cost: '{2}{B}',
    cmc: 3,
    colors: ['B'],
    type_line: 'Creature — Human Cleric',
    oracle_text: 'When this creature enters, draw a card for each creature that died this turn.',
  },
  {
    layout: 'normal',
    rarity: 'uncommon',
    name: 'Grave Ledger',
    mana_cost: '{3}{B}',
    cmc: 4,
    colors: ['B'],
    type_line: 'Sorcery',
    oracle_text:
      'This spell costs {1} less to cast for each creature that died this turn.\nEach opponent loses 3 life.',
  },
  {
    ...creature,
    name: 'Forge Acolyte',
    mana_cost: '{1}{G}',
    cmc: 2,
    colors: ['G'],
    type_line: 'Creature — Elf Druid',
    oracle_text: 'Sacrifice a creature: Put a +1/+1 counter on target creature.',
  },
  {
    layout: 'normal',
    rarity: 'rare',
    name: 'Banner of the Vale',
    mana_cost: '{2}{W}',
    cmc: 3,
    colors: ['W'],
    type_line: 'Enchantment',
    oracle_text: 'Creatures you control get +1/+1 as long as you gained life this turn.',
  },
  {
    ...creature,
    name: 'Tide Reader',
    mana_cost: '{1}{U}',
    cmc: 2,
    colors: ['U'],
    type_line: 'Creature — Merfolk Wizard',
    oracle_text: 'Whenever this creature attacks, scry 2.',
  },
  {
    ...creature,
    name: 'Dawn Lancer',
    mana_cost: '{2}{W}',
    cmc: 3,
    colors: ['W'],
    type_line: 'Creature — Human Knight',
    oracle_text:
      'Whenever this creature attacks, if you gained life this turn, target creature gets +2/+2 until end of turn.',
  },
];
addCards('gde', { cards: CARDS, tokens: {} });

// ------------------------------------------------------------------ step 2: what the compiler read

// What the compiler could not read of each card, taken before any card is finished by hand.
const NOT_READ = Object.fromEntries(CARDS.map(raw => [raw.name, def(raw.name).unsupported]));

test('the compiler reads a card whose lines it knows, and names the line it does not know', () => {
  assert.equal(NOT_READ['Lantern Moth'], undefined);
  assert.equal(NOT_READ['Tally Keeper'], 'When ~ enters, draw a card for each creature that died this turn.');
  assert.equal(NOT_READ['Grave Ledger'], '~ costs {1} less to cast for each creature that died this turn.');
});

// ------------------------------------------------------------------ step 3: the cards finished by hand

// A triggered ability with an effect written as a function.
defineCard('Tally Keeper', cardDef =>
  onEtb(
    cardDef,
    makeMode(
      row(cardDef, 'enters'),
      [],
      fn((game, ctx) => game.draw(ctx.ctrl, creaturesDied(game))),
    ),
  ),
);

// A hook: the spell costs less. The compiler read the second line, so only the first line needs code.
defineCard('Grave Ledger', cardDef => {
  hooks(cardDef).less = game => creaturesDied(game);
});

// An activated ability with a cost that is not mana, a target, and an effect from the effect list.
defineCard('Forge Acolyte', cardDef => {
  const line = row(cardDef, 'Sacrifice');
  ability(
    cardDef,
    line,
    { extra: sacOne('a creature', (game, permanent) => game.isCreature(permanent)) },
    makeMode(rest(line), [battlefield('creature')], { op: 'counters', kind: '+1/+1', n: 1, t: 0 }),
  );
});

// A static ability.
defineCard('Banner of the Vale', cardDef =>
  boost(
    cardDef,
    (game, source, permanent) =>
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      lifeGained(game, source.ctrl) > 0 && { p: 1, t: 1, kws: [] },
  ),
);

// A triggered ability with an effect from a shared helper.
defineCard('Tide Reader', cardDef => onAttacks(cardDef, makeMode(row(cardDef, 'attacks'), [], scryFx(2))));

// A triggered ability with a condition. The compiler makes the targets and the effects from the last part of the line.
defineCard('Dawn Lancer', cardDef => {
  const line = row(cardDef, 'attacks');
  onAttacks(
    cardDef,
    { ...scripted(line.slice(line.indexOf('target'))), text: line },
    { when: (game, self, event) => event.perm === self && lifeGained(game, self.ctrl) > 0 },
  );
});

// ------------------------------------------------------------------ step 4: play each card

// Player 0 declares one attacker. The test then answers what the attack triggers.
const attack = (game: any, attacker: any) => {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [attacker.id] });
};
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');

test('every card of the guide is supported after its definition', () => {
  assert.deepEqual(
    CARDS.filter(raw => !def(raw.name).supported).map(raw => raw.name),
    [],
  );
});

test('Tally Keeper draws a card for each creature that died this turn', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  game.destroy(put(game, 1, 'Lantern Moth'));
  game.destroy(put(game, 1, 'Lantern Moth'));
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Tally Keeper').id });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2);
});

test('Grave Ledger costs {1} less for each creature that died this turn', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const ledger = hand(game, 0, 'Grave Ledger');
  assert.equal(game.act(0, { type: 'cast', card: ledger.id }).ok, false, 'two lands do not pay {3}{B}');
  game.destroy(put(game, 1, 'Lantern Moth'));
  game.destroy(put(game, 1, 'Lantern Moth'));
  ok(game, 0, { type: 'cast', card: ledger.id });
  settle(game);
  assert.equal(game.players[1].life, 17);
});

test('Forge Acolyte sacrifices a creature to put a counter on a target', () => {
  const game = newGame();
  const acolyte = put(game, 0, 'Forge Acolyte');
  const moth = put(game, 0, 'Lantern Moth');
  ok(game, 0, { type: 'activate', permanent: acolyte.id, ability: 0, targets: [acolyte.id] });
  chooseIds(game, [moth.id]); // the cost asks which creature
  settle(game);
  assert.equal(game.battlefield.includes(moth), false);
  assert.equal(acolyte.counters['+1/+1'], 1);
});

test('Banner of the Vale gives +1/+1 only in a turn in which you gained life', () => {
  const game = newGame();
  put(game, 0, 'Banner of the Vale');
  const moth = put(game, 0, 'Lantern Moth');
  assert.equal(game.power(moth), 2);
  game.life(0, 1);
  assert.equal(game.power(moth), 3);
  assert.equal(game.toughness(moth), 3);
});

test('Tide Reader scries when it attacks', () => {
  const game = newGame('Island');
  const reader = put(game, 0, 'Tide Reader');
  attack(game, reader);
  until(game, x => /^Scry 2/.test(x.pending?.prompt ?? ''), 'the scry question');
  assert.equal(game.pending.player, 0);
});

test('Dawn Lancer gives +2/+2 only when its controller gained life this turn', () => {
  const game = newGame('Plains');
  const lancer = put(game, 0, 'Dawn Lancer');
  game.life(0, 1);
  attack(game, lancer);
  chooseTargets(game, [lancer.id]);
  until(game, x => !x.stack.length && !x.trigQ.length, 'the ability to resolve');
  assert.equal(game.power(lancer), 4);
});
