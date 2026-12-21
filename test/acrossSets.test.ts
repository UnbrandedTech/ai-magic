// Checks of a rule that cards of several sets lean on in the same way: what a source that has left still knows, which
// object a card is after it has moved, things that happen at the same time, and which mana can pay for what. Each is
// driven through real cards, and a check that belongs to one card alone lives with its set in test/sets.
import './allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type CardDef, def, TOKENS } from '../src/cards.ts';
import { CANT_SACRIFICE } from '../src/engine/types.ts';
import { isPlotted, plotCard } from '../src/mechanics/plot.ts';
import { makeMode, namedToken } from '../src/sets/kit.ts';
import {
  chooseIds,
  chooseTargets,
  hand,
  inZone,
  lands,
  makeCard,
  newGame,
  ok,
  onBf,
  put,
  rejected,
  resolveAll,
  step,
  until,
} from './rules/harness.ts';

const BEAR = 'Bear Cub';
const LION = 'Savannah Lions';
const TURTLE = 'Aegis Turtle';
const GOWRON = 'Gowron, Eager for Battle';
const STUCK = { kws: [CANT_SACRIFICE] };
const COLORS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];

const named = (game: any, name: string) => game.battlefield.filter((permanent: any) => permanent.card.name === name);
const tokens = (game: any) => game.battlefield.filter((permanent: any) => permanent.token);
const zoneOf = (game: any, card: any) => game.whereIs(card)?.name ?? 'battlefield';
// Puts a card on top of one of a player's zones.
const place = (game: any, playerIndex: number, zone: string, name: string) => {
  const card = makeCard(game, playerIndex, name);
  game.players[playerIndex][zone].unshift(card);
  return card;
};
// Puts a permanent onto the battlefield the way an effect would, with its enters triggers.
const arrive = (game: any, playerIndex: number, name: string, options: any = {}) => {
  const permanent = game.enter(makeCard(game, playerIndex, name), playerIndex, options);
  game.advance();
  return permanent;
};
const allColors = (game: any, playerIndex: number, n: number) => {
  for (const land of COLORS) lands(game, playerIndex, land, n);
};
const hear = (game: any, on: string) => {
  const heard: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (name: string, event: any, extra: any) => {
    if (name === on) heard.push(event);
    emit(name, event, extra);
  };
  return heard;
};
// The controller of each trigger queued from now on, by the name of what it is a trigger of.
const queued = (game: any) => {
  const seen: [string, number][] = [];
  const queue = game.queueTrigger.bind(game);
  game.queueTrigger = (trigger: any, ...rest: any[]) => {
    seen.push([trigger.name, trigger.ctrl]);
    return queue(trigger, ...rest);
  };
  return seen;
};
// Runs a spell's own effects without casting it.
const run = (game: any, name: string, extra: any = {}) => {
  for (const effect of def(name).modes![0].effects) {
    game.exec(effect, { ctrl: 0, targets: [], kws: new Set(), name, x: 0, ...extra });
  }
  game.advance();
};
const attack = (game: any, attackers: any[]) => {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: attackers.map(attacker => attacker.id) });
};
// Waits until an ability of this permanent is on the stack, and then destroys the permanent if it is to be gone.
const respond = (game: any, source: any, gone: boolean) => {
  until(game, x => x.stack.some((item: any) => item.source === source.id), 'its ability to be on the stack');
  if (gone) game.destroy(source);
};

// ---- Mana ----

const canCast = (name: string, sources: string[], prepare: (game: any) => void = () => {}) => {
  const game = newGame('Plains', 'Plains');
  for (const source of sources) put(game, 0, source);
  prepare(game);
  return { game, cast: game.act(0, { type: 'cast', card: hand(game, 0, name).id }) };
};

test('a filter land is paid for with a land that is not needed for a color', () => {
  for (const guildgates of [
    ['Golgari Guildgate', 'Dimir Guildgate'],
    ['Dimir Guildgate', 'Golgari Guildgate'],
  ]) {
    assert.ok(canCast('Greta, Sweettooth Scourge', [...guildgates, 'Crystal Grotto']).cast.ok);
  }
});

test('a land that asks for life is not used for a color another land could have made', () => {
  const { game, cast } = canCast('Greta, Sweettooth Scourge', [
    'Golgari Guildgate',
    'Dimir Guildgate',
    'Starting Town',
  ]);
  assert.ok(cast.ok);
  assert.equal(game.players[0].life, 20);
});

test('Marvin pays for a filter ability he borrows with something other than himself', () => {
  const borrowing = (...others: string[]) =>
    canCast(TURTLE, ['Marvin, Murderous Mimic', 'Rootrider Faun', ...others], game => {
      named(game, 'Rootrider Faun')[0].tapped = true;
    }).cast.ok;
  assert.equal(borrowing(), false);
  assert.ok(borrowing('Plains'));
});

test('mana that a filter needs is not found in creatures that can only convoke or in mana kept for artifacts', () => {
  const game = newGame('Plains', 'Plains');
  for (let i = 0; i < 4; i += 1) put(game, 0, LION, { sick: true });
  put(game, 0, 'Crystal Grotto');
  const victim = put(game, 1, LION);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Vote Out').id, targets: [victim.id] });
  assert.equal(canCast(LION, ['Steelswarm Operator', 'Crystal Grotto']).cast.ok, false);
});

test("Skyseer's Chariot taxes a mana ability of the permanent it names", () => {
  for (const [name, pays] of [
    ['Elvish Archdruid', false],
    [BEAR, true],
  ] as const) {
    const game = newGame('Plains', 'Plains');
    put(game, 1, "Skyseer's Chariot").note = name;
    put(game, 0, 'Elvish Archdruid');
    assert.equal(!!game.plan(0, { generic: 1, pips: [] }), pays);
  }
});

test('the mana abilities of Loot, Starfleet Academy and the Lotus token do not use the stack', () => {
  for (const name of ['Loot, the Nexus', 'Starfleet Academy']) {
    assert.ok(def(name).mana || def(name).activated?.some(ability => ability.mana), name);
  }
  const game = newGame();
  const loot = put(game, 0, 'Loot, the Nexus');
  ok(game, 0, { type: 'activate', permanent: loot.id, ability: 0 });
  assert.equal(game.stack.length, 0);
  assert.ok(TOKENS.Lotus.mana || TOKENS.Lotus.activated.some(ability => ability.mana));
});

test("a Treasure that can't be sacrificed makes no mana", () => {
  const game = newGame();
  const treasure = put(game, 0, 'Treasure', { token: true, ...STUCK });
  assert.equal(!!game.plan(0, { generic: 1, pips: [] }), false);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, LION).id });
  assert.ok(onBf(game, treasure));
});

// ---- Sacrifices and destruction that happen together ----

test('creatures sacrificed or destroyed by one instruction die together', () => {
  const together = (act: (game: any, mine: any, theirs: any) => void) => {
    const game = newGame();
    const died = hear(game, 'creaturesDied');
    act(game, put(game, 0, GOWRON), put(game, 1, GOWRON));
    for (let i = 0; i < 40 && !died.length; i += 1) step(game);
    assert.equal(died[0]?.perms.length, 2);
  };
  for (const name of ['Social Snub', 'Blasphemous Edict']) together(game => run(game, name));
  together(game => {
    for (const playerIndex of [0, 1]) put(game, playerIndex, BEAR);
    arrive(game, 0, 'Zodiark, Umbral God');
  });
  together(game => {
    for (const playerIndex of [0, 1]) put(game, playerIndex, BEAR);
    game.exec({ op: 'sacrifice', each: 'all', filter: { types: ['creature'] } }, { ctrl: 0, targets: [], name: 'x' });
    game.advance();
    assert.equal(game.pending.player, 0);
  });
  together((game, mine, theirs) => {
    arrive(game, 0, 'Armaggon, Future Shark');
    until(game, x => x.pending?.kind === 'targets', 'Armaggon to ask for targets');
    ok(game, 0, { type: 'choose_targets', targets: [mine.id, theirs.id, null] });
  });
});

test('permanents returned to hand by one instruction leave together', () => {
  const game = newGame('Island');
  const justice = put(game, 0, 'Justice, Vance Astrovik');
  const cub = put(game, 0, BEAR);
  const seen = queued(game);
  game.run(def('Get Out').modes![1].effects, {
    ctrl: 0,
    targets: [justice.id, cub.id],
    name: 'Get Out',
    kws: new Set(),
  });
  game.advance();
  assert.equal(onBf(game, justice) || onBf(game, cub), false);
  assert.deepEqual(seen, [['Justice, Vance Astrovik', 0]]);
});

test('players choose what to sacrifice in turn order, starting with the active player', () => {
  const game = newGame();
  for (const playerIndex of [0, 0, 1, 1]) put(game, playerIndex, BEAR);
  game.active = 1;
  game.exec({ op: 'sacrifice', each: 'all', filter: { types: ['creature'] } }, { ctrl: 0, targets: [], name: 'x' });
  game.advance();
  assert.equal(game.pending.player, 1);
  ok(game, 1, { type: 'choose', ids: [game.pending.options[0].id] });
  assert.equal(named(game, BEAR).length, 4);
});

test('Engineered Explosives leaves an emblem alone', () => {
  const game = newGame();
  const emblem = put(game, 0, Object.keys(TOKENS).find(name => TOKENS[name].types.includes('emblem'))!);
  const bomb = put(game, 0, 'Engineered Explosives');
  bomb.counters.charge = 0;
  lands(game, 0, 'Forest', 2);
  ok(game, 0, { type: 'activate', permanent: bomb.id, ability: 0 });
  resolveAll(game);
  assert.ok(onBf(game, emblem));
});

test("a cost can't be paid with permanents that can't be sacrificed", () => {
  for (const [name, fodder] of [
    ['Immersturm Predator', BEAR],
    ['Diversion Specialist', BEAR],
    ['Akul the Unrepentant', BEAR],
    ['Rune-Brand Juggler', BEAR],
    ['Transmutation Font', 'Clue'],
    ['The Gold Saucer', 'Clue'],
    ['Tom, Bert, and William', BEAR],
  ]) {
    const game = newGame();
    allColors(game, 0, 4);
    const source = put(game, 0, name, STUCK);
    const kept = [1, 2, 3, 4].map(() => put(game, 0, fodder, { token: fodder === 'Clue', ...STUCK }));
    for (const [ability, { text, cost, modes }] of def(name).activated.entries()) {
      if (!/sacrifice/i.test(text.split(':')[0]) || !cost.extra) continue;
      const targets = modes[0].targets.map(() => source.id);
      assert.equal(game.act(0, { type: 'activate', permanent: source.id, ability, targets }).ok, false, text);
    }
    assert.ok(
      kept.every(permanent => onBf(game, permanent)),
      name,
    );
  }
});

test('Genesis Device sacrifices the lands, so they count and one that cannot be sacrificed stays', () => {
  const game = newGame();
  const device = put(game, 0, 'Genesis Device');
  lands(game, 0, 'Forest', 5);
  const given = lands(game, 0, 'Mountain', 2);
  const kept = put(game, 0, 'Island', STUCK);
  ok(game, 0, { type: 'activate', permanent: device.id, ability: def('Genesis Device').activated.length - 1 });
  const before = game.players[0].stats.sacrificed ?? 0;
  until(game, x => x.pending?.kind === 'choose', 'the lands to be chosen');
  assert.ok(!game.pending.options.some((option: any) => option.id === kept.id));
  ok(game, 0, { type: 'choose', ids: given.map(land => land.id) });
  assert.equal(game.players[0].stats.sacrificed, before + 2);
});

test('a finished Saga is sacrificed', () => {
  const game = newGame();
  const saga = put(game, 0, 'Summon: Shiva');
  saga.counters.lore = 9;
  step(game);
  assert.equal(onBf(game, saga), false);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

// ---- Permanents that enter together, and questions asked as they enter ----

test('a creature that enters with others does not count them as already there', () => {
  for (const order of [
    ['Luxknight Breacher', BEAR, BEAR],
    [BEAR, BEAR, 'Luxknight Breacher'],
  ]) {
    const game = newGame();
    game.enterAll(order.map(name => ({ card: makeCard(game, 0, name), ctrl: 0 })));
    assert.deepEqual(named(game, 'Luxknight Breacher')[0].counters, {});
  }
});

test('creatures that one effect puts onto the battlefield see each other enter', () => {
  const HEALER = 'Hinterland Sanctifier';
  const fromGraveyard = newGame();
  for (let i = 0; i < 2; i += 1) place(fromGraveyard, 0, 'graveyard', HEALER);
  run(fromGraveyard, "Fix What's Broken", { x: 1 });
  resolveAll(fromGraveyard);
  assert.equal(fromGraveyard.players[0].life, 22 - (fromGraveyard.players[0].stats.lifeLost ?? 0));

  const fromHand = newGame();
  const healers = [hand(fromHand, 0, HEALER), hand(fromHand, 0, HEALER)];
  arrive(fromHand, 0, 'Ghalta, Stampede Tyrant');
  chooseIds(
    fromHand,
    healers.map(healer => healer.id),
  );
  resolveAll(fromHand);
  assert.equal(fromHand.players[0].life, 22);

  const made = newGame();
  made.createTokens(0, [{ copyOf: HEALER, n: 2 }]);
  resolveAll(made);
  assert.equal(made.players[0].life, 22);
});

test('each of two lands returned together asks for its own color', () => {
  const game = newGame();
  const analyst = put(game, 0, 'Aftermath Analyst');
  lands(game, 0, 'Forest', 6);
  for (let i = 0; i < 2; i += 1) place(game, 0, 'graveyard', 'Uncharted Haven');
  ok(game, 0, { type: 'activate', permanent: analyst.id, ability: 0 });
  for (const pick of [1, 2]) {
    until(game, x => x.pending?.kind === 'choose', 'a color');
    ok(game, 0, { type: 'choose', ids: [game.pending.options[pick].id] });
  }
  resolveAll(game);
  const notes = named(game, 'Uncharted Haven').map((land: any) => land.note);
  assert.equal(notes.length, 2);
  assert.ok(notes[0] && notes[1] && notes[0] !== notes[1]);
});

test('a permanent copied as it enters asks what the copied card asks', () => {
  const game = newGame();
  put(game, 1, 'Superior Spider-Man');
  const cub = place(game, 0, 'graveyard', BEAR);
  game.enter(makeCard(game, 0, 'Omni-Changeling'), 0);
  chooseIds(game, [named(game, 'Superior Spider-Man')[0].id]);
  chooseIds(game, [cub.id]);
  resolveAll(game);
  const [copy] = named(game, 'Omni-Changeling');
  assert.equal(copy.as, BEAR);
  assert.equal(game.nameOf(copy), 'Superior Spider-Man');
  assert.equal(game.power(copy), 4);
});

test('an effect that goes on with a permanent waits for the question it asks as it enters', () => {
  const surprised = newGame();
  const bird = place(surprised, 0, 'graveyard', 'Diamond Mare');
  run(surprised, 'Call a Surprise Witness', { targets: [bird.id] });
  resolveAll(surprised);
  const [witness] = named(surprised, 'Diamond Mare');
  assert.ok(witness.note);
  assert.ok(witness.counters.flying);

  const attacked = newGame();
  const attackers = ['Kinscaer Sentry', BEAR, BEAR, BEAR].map(name => put(attacked, 0, name));
  const mare = hand(attacked, 0, 'Diamond Mare');
  attack(attacked, attackers);
  chooseIds(attacked, [mare.id]);
  until(attacked, x => named(x, 'Diamond Mare').length > 0 && !x.pending, 'the Mare to enter');
  const [entered] = named(attacked, 'Diamond Mare');
  assert.ok(attacked.combat.attackers.some((each: any) => each.id === entered.id));
});

test('an Aura that has nothing to enchant stays where it was, and nobody is told its name', () => {
  const dug = newGame();
  const aura = place(dug, 0, 'library', 'Pacifism');
  run(dug, 'United Battlefront');
  chooseIds(dug, [aura.id]);
  resolveAll(dug);
  assert.equal(zoneOf(dug, aura), 'library');

  const held = newGame();
  const secret = hand(held, 0, 'Pacifism');
  held.enter(secret, 0);
  assert.equal(zoneOf(held, secret), 'hand');
  assert.equal(JSON.stringify(held.view(1)).includes('Pacifism'), false);
});

test('Return to the Light Realms returns an Aura as well', () => {
  const game = newGame();
  put(game, 0, BEAR);
  place(game, 0, 'graveyard', 'Pacifism');
  run(game, 'Return to the Light Realms');
  resolveAll(game);
  assert.equal(named(game, 'Pacifism').length, 1);
});

test('a copy of a token that is not legendary is not legendary either', () => {
  const game = newGame();
  const UHURA = 'Nyota Uhura, Communications';
  game.createTokens(0, [{ copyOf: UHURA, n: 1, nonLegend: true }]);
  resolveAll(game);
  game.createTokens(0, [{ copyOf: named(game, UHURA)[0], n: 1 }]);
  resolveAll(game);
  assert.deepEqual(
    named(game, UHURA).map((token: any) => game.isLegendary(token)),
    [false, false],
  );
});

test('a trigger keeps the X its permanent was cast with after that permanent has left', () => {
  const commander = (gone: boolean) => {
    const game = newGame('Plains');
    allColors(game, 0, 4);
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Triceraton Commander').id, x: 2 });
    until(game, x => x.stack.some((item: any) => item.kind === 'ability'), 'the trigger');
    if (gone) game.destroy(named(game, 'Triceraton Commander')[0]);
    resolveAll(game);
    return tokens(game).length;
  };
  assert.deepEqual([commander(false), commander(true)], [2, 2]);

  const looked = newGame('Island');
  allColors(looked, 0, 4);
  place(looked, 0, 'library', BEAR);
  ok(looked, 0, { type: 'cast', card: hand(looked, 0, 'Fblthp, Knows the Way').id, x: 2 });
  until(looked, x => x.stack.some((item: any) => item.kind === 'ability'), 'the trigger');
  looked.destroy(named(looked, 'Fblthp, Knows the Way')[0]);
  until(looked, x => x.pending?.kind === 'choose' || !x.stack.length, 'the search');
  assert.ok(looked.pending?.options.some((option: any) => option.label.includes('Island')));
});

// ---- What a source that has left still knows (CR 608.2h) ----

test('an Aura or Equipment that has left still acts on what it was attached to', () => {
  for (const name of [
    'Infinite Coursework',
    'Flood the Engine',
    'Stay Hidden, Stay Silent',
    'Frozen in Ice',
    'Starlight Snare',
  ]) {
    const game = newGame('Plains');
    const host = put(game, 1, TURTLE);
    const aura = arrive(game, 0, name, { attachTo: host.id });
    respond(game, aura, true);
    resolveAll(game);
    assert.ok(host.tapped, name);
  }

  const shuffled = newGame('Island');
  allColors(shuffled, 0, 4);
  const host = put(shuffled, 1, TURTLE);
  const quiet = put(shuffled, 0, 'Stay Hidden, Stay Silent', { attachTo: host.id });
  const ability = def('Stay Hidden, Stay Silent').activated.findIndex(each => /nchanted/.test(each.text));
  ok(shuffled, 0, { type: 'activate', permanent: quiet.id, ability });
  respond(shuffled, quiet, true);
  resolveAll(shuffled);
  assert.equal(onBf(shuffled, host), false);

  const charged = newGame('Plains');
  const bearer = put(charged, 0, TURTLE);
  const jitte = put(charged, 0, 'Lost Jitte', { attachTo: bearer.id });
  jitte.counters.charge = 1;
  ok(charged, 0, { type: 'activate', permanent: jitte.id, ability: 0, mode: 2, targets: [] });
  respond(charged, jitte, true);
  resolveAll(charged);
  assert.equal(bearer.counters['+1/+1'], 1);

  const brawl = newGame('Plains');
  const wearer = put(brawl, 0, TURTLE);
  wearer.counters['+1/+1'] = 2;
  const foe = put(brawl, 1, TURTLE);
  const nunchaku = arrive(brawl, 0, 'Novel Nunchaku');
  chooseTargets(brawl, [wearer.id]);
  chooseTargets(brawl, [foe.id]);
  brawl.destroy(nunchaku);
  resolveAll(brawl);
  assert.ok(foe.damage > 0);
});

test('a permanent that has left is asked for the counters and the power it last had', () => {
  const after = (
    name: string,
    counters: Record<string, number>,
    cause: (game: any, source: any) => void,
    read: (game: any) => unknown,
    gone: boolean,
  ) => {
    const game = newGame('Plains');
    const source = put(game, 0, name);
    Object.assign(source.counters, counters);
    cause(game, source);
    respond(game, source, gone);
    const { id } = game.stack.find((item: any) => item.source === source.id);
    const busy = (x: any) =>
      x.stack.some((item: any) => item.id === id) || x.queue.length || x.pending?.kind === 'choose';
    until(game, x => !busy(x), 'it to resolve');
    return read(game);
  };
  const life = (game: any) => game.players[1].life;
  const mana = (game: any) => game.players[0].pool.length;
  const cards = (game: any) => game.players[0].hand.length;
  const quiet = () => {};
  const comes = (name: string) => (game: any) => {
    arrive(game, 0, name);
  };
  const cases: [string, Record<string, number>, (game: any, source: any) => void, (game: any) => unknown][] = [
    ['Gardenize', { charge: 3 }, quiet, mana],
    ['Alien Invasion', { invasion: 3 }, quiet, game => tokens(game).map((token: any) => game.power(token))],
    [
      'Vengeance Mission',
      { quest: 7 },
      game => {
        game.destroy(put(game, 0, TURTLE));
        game.advance();
      },
      life,
    ],
    ['Conquest Mission', { quest: 6 }, comes('Engineered Explosives'), game => tokens(game).length],
    ['Support Mission', { quest: 5 }, comes(TURTLE), game => named(game, TURTLE)[0].counters['+1/+1']],
    ['Exploratory Mission', { quest: 5 }, comes('Plains'), mana],
    [
      'Jett Reno, Problem Solver',
      { '+1/+1': 3 },
      (game, source) => {
        game.tap(source);
        game.advance();
      },
      cards,
    ],
    [
      'Waterbender Ascension',
      { quest: 4 },
      game => {
        const perm = put(game, 0, TURTLE);
        game.emit('combatDamage', { perm, player: 1, n: 1 });
        game.advance();
      },
      cards,
    ],
  ];
  for (const [name, counters, cause, read] of cases) {
    const stayed = after(name, counters, cause, read, false);
    assert.ok(stayed, name);
    assert.deepEqual(after(name, counters, cause, read, true), stayed, name);
  }
  // Jadzia's own counter can no longer be put on her, so she counts the three she last had.
  assert.equal(after('Jadzia Dax, Living Legacy', { '+1/+1': 3 }, quiet, mana, true), 3);
});

test('an Ascension that left with too few quest counters does nothing', () => {
  const game = newGame('Plains');
  const ascension = put(game, 0, 'Airbender Ascension');
  ascension.counters.quest = 4;
  const turtle = put(game, 0, TURTLE);
  until(game, x => x.pending?.kind === 'targets' && x.step === 'end', 'the end step trigger');
  ok(game, 0, { type: 'choose_targets', targets: [turtle.id] });
  ascension.counters.quest = 3;
  game.destroy(ascension);
  until(game, x => !x.stack.length && !x.pending, 'it to resolve');
  assert.ok(onBf(game, turtle));

  const other = newGame('Plains');
  const earth = put(other, 0, 'Earthbender Ascension');
  earth.counters.quest = 3;
  const grown = put(other, 0, TURTLE);
  arrive(other, 0, 'Plains');
  chooseTargets(other, [grown.id]);
  earth.counters.quest = 3;
  other.destroy(earth);
  until(other, x => !x.stack.length && !x.pending, 'it to resolve');
  assert.deepEqual(grown.counters, {});
});

// ---- A card that has moved is another object (CR 400.7) ----

test('a permission or a mark on a card in exile ends when the card leaves exile, even if it comes back', () => {
  const plotted = newGame();
  const robbery = place(plotted, 0, 'exile', 'Highway Robbery');
  plotCard(plotted, robbery);
  assert.ok(isPlotted(plotted, robbery));
  plotted.move(robbery, 'hand');
  plotted.move(robbery, 'exile');
  assert.equal(isPlotted(plotted, robbery), false);

  const stacked = newGame('Island');
  place(stacked, 0, 'library', 'Shock');
  arrive(stacked, 0, 'Q, Stacking the Deck');
  resolveAll(stacked);
  const [id] = stacked.exileAbs.keys();
  const card = stacked.players[0].exile.find((each: any) => each.id === id);
  const offered = () => stacked.cardAbilities(0).some((each: any) => each.c === card);
  assert.ok(offered());
  stacked.move(card, 'hand');
  stacked.move(card, 'exile');
  assert.equal(offered(), false);

  const early = newGame();
  const absent = hand(early, 0, BEAR);
  early.grant(absent, { by: 0, zone: 'exile' });
  early.move(absent, 'exile');
  assert.equal(early.granted(absent), undefined);
});

test('the land Emrakul gives an ability keeps it until Emrakul is cast from exile', () => {
  const setUp = () => {
    const game = newGame('Forest');
    lands(game, 0, 'Forest', 3);
    const land = put(game, 0, 'Island');
    const emrakul = hand(game, 0, 'Emrakul, the Exigent Doom');
    ok(game, 0, { type: 'activate', permanent: emrakul.id, targets: [land.id] });
    return { game, land, emrakul };
  };
  const gives = (game: any, land: any) => game.boosts(land).some((boost: any) => boost.mana);

  const { game, land, emrakul } = setUp();
  resolveAll(game);
  assert.ok(gives(game, land));
  game.move(emrakul, 'hand');
  const { turn } = game;
  until(game, x => x.turn === turn + 1 && x.step === 'main1', 'the next turn');
  assert.ok(gives(game, land));

  const cast = setUp();
  resolveAll(cast.game);
  lands(cast.game, 0, 'Wastes', 15);
  ok(cast.game, 0, { type: 'cast', card: cast.emrakul.id });
  assert.equal(gives(cast.game, cast.land), false);

  const late = setUp();
  late.game.move(late.emrakul, 'hand');
  resolveAll(late.game);
  late.game.move(late.emrakul, 'exile');
  assert.equal(late.game.granted(late.emrakul), undefined);
});

test('a permanent that holds a card in exile does not return it once it has moved on', () => {
  const caught = (name: string, zone: string, pick = false) => {
    const game = newGame('Plains');
    game.players[1].hand.length = 0;
    const card = zone === 'battlefield' ? put(game, 1, 'Dockworker Drone').card : hand(game, 1, 'Dockworker Drone');
    const holder = arrive(game, 0, name);
    if (pick) {
      until(game, x => x.pending?.options?.some((option: any) => option.id === card.id), 'the card to be offered');
      ok(game, 0, { type: 'choose', ids: [card.id] });
    }
    resolveAll(game);
    assert.equal(zoneOf(game, card), 'exile', name);
    return { game, card, holder };
  };
  for (const [name, zone, pick] of [
    ['Pinnacle Starcage', 'battlefield', false],
    ['Deep-Cavern Bat', 'hand', true],
    ['Cloak and Dagger, Entwined', 'hand', true],
  ] as const) {
    const kept = caught(name, zone, pick);
    kept.game.leave(kept.holder, 'graveyard');
    resolveAll(kept.game);
    assert.equal(zoneOf(kept.game, kept.card), zone, name);

    const moved = caught(name, zone, pick);
    moved.game.move(moved.card, 'graveyard');
    moved.game.move(moved.card, 'exile');
    moved.game.leave(moved.holder, 'graveyard');
    resolveAll(moved.game);
    assert.equal(zoneOf(moved.game, moved.card), 'exile', name);
  }

  const game = newGame();
  const source = put(game, 0, BEAR);
  const taken = put(game, 1, TURTLE);
  const ctx = { ctrl: 0, name: 'test', kws: new Set(), source: source.id, targets: [taken.id] };
  game.exec({ op: 'exile', t: 0 }, ctx);
  game.move(taken.card, 'hand');
  game.move(taken.card, 'exile');
  game.exec({ op: 'returnHeld' }, ctx);
  resolveAll(game);
  assert.equal(zoneOf(game, taken.card), 'exile');
});

test('an ability that returns its own card finds nothing once that card has moved', () => {
  for (const name of [
    'Summoned Dromedary',
    'Sandman, Shifting Scoundrel',
    'Garland, Knight of Cornelia // Chaos, the Endless',
    'Uchbenbak, the Great Mistake',
  ]) {
    const game = newGame();
    allColors(game, 0, 6);
    for (let i = 0; i < 9; i += 1) place(game, 0, 'graveyard', 'Forest');
    const card = place(game, 0, 'graveyard', name);
    const targets = name.startsWith('Sandman') ? [game.players[0].graveyard.at(-1).id] : [];
    ok(game, 0, { type: 'activate', permanent: card.id, targets });
    game.move(card, 'exile');
    game.move(card, 'graveyard');
    resolveAll(game);
    assert.equal(zoneOf(game, card), 'graveyard', name);
  }
});

// ---- Targets of copies, reflexive triggers and players ----

test('a copy may keep a target that has become illegal, but may not be given one', () => {
  const slot = { zone: 'bf', filter: { types: ['creature'] } } as any;
  const probe: CardDef = def(
    namedToken('Probe that taps two', {
      types: ['instant'],
      modes: [makeMode('Tap two creatures.', [slot, slot], { op: 'tap', t: 0 }, { op: 'tap', t: 1 })],
    }),
  );
  const copied = () => {
    const game = newGame('Mountain');
    const [first, second, third] = [0, 1, 2].map(() => put(game, 1, LION));
    ok(game, 0, { type: 'cast', card: hand(game, 0, probe.name).id, targets: [first.id, second.id] });
    first.mods.push({ p: 0, t: 0, kws: ['hexproof'] });
    game.copySpell(game.stack.at(-1), 0);
    return { game, first, second, third };
  };
  const kept = copied();
  ok(kept.game, 0, { type: 'choose_targets', targets: [kept.first.id, kept.third.id] });
  const given = copied();
  rejected(given.game, 0, { type: 'choose_targets', targets: [given.third.id, given.first.id] });
});

test('a trigger of a sorcery is a source with the qualities of that sorcery', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const guarded = put(game, 0, LION);
  game.attach(put(game, 0, 'Sword of Wealth and Power'), guarded);
  const plain = put(game, 0, LION);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Prishe's Wanderings").id });
  until(game, x => x.pending?.kind === 'choose', 'the search');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive trigger');
  assert.deepEqual(game.pending.data.modes[0].targets[0].candidates, [plain.id]);
});

test('a player with hexproof is not a legal choice for a target that is picked by hand', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  const splendor = put(game, 0, 'Gleaming Splendor');
  put(game, 1, 'Crystal Barricade');
  rejected(game, 0, { type: 'activate', permanent: splendor.id, ability: 0, targets: ['P0', 'P1'] }, 'illegal_target');
});

// ---- Abilities that belong to the creature and not to its Equipment ----

test('an attack ability that Equipment gives is controlled by the controller of the creature', () => {
  for (const name of ['Sunfire Torch', 'Dire Blunderbuss', "Summoner's Grimoire", "Hunter's Axe", 'Combadge']) {
    const game = newGame();
    const bearer = put(game, 0, BEAR);
    const other = put(game, 0, BEAR);
    put(game, 1, BEAR);
    put(game, 1, name, { attachTo: bearer.id });
    if (name === 'Combadge') put(game, 0, name, { attachTo: other.id });
    const seen = queued(game);
    attack(game, [bearer]);
    assert.ok(seen.length, name);
    assert.ok(
      seen.every(([, ctrl]) => ctrl === 0),
      name,
    );
  }
});

test("Falcon's Wing Harness gives ward once", () => {
  const game = newGame();
  const bearer = put(game, 0, BEAR);
  put(game, 0, "Falcon's Wing Harness", { attachTo: bearer.id });
  lands(game, 1, 'Mountain', 1);
  ok(game, 0, { type: 'pass' });
  ok(game, 1, { type: 'cast', card: hand(game, 1, 'Burst Lightning').id, targets: [bearer.id] });
  assert.equal(game.stack.filter((item: any) => item.kind === 'ability').length, 1);
});

test('a token with prowess grows once for each noncreature spell', () => {
  for (const name of ['Monk 1/1 R prowess', 'Monk 1/1 W prowess', 'Otter 1/1 UR prowess']) {
    const game = newGame('Island');
    lands(game, 0, 'Island', 1);
    game.createTokens(0, [{ name, n: 1 }]);
    const [token] = tokens(game);
    ok(game, 0, { type: 'cast', card: hand(game, 0, 'Opt').id });
    until(game, x => !x.stack.some((item: any) => item.kind === 'ability'), 'prowess to resolve');
    assert.equal(game.power(token), 2, name);
  }
});

test('the controller chooses which of two replacements changes a token that is being made', () => {
  const made = (first: number) => {
    const game = newGame();
    put(game, 0, 'Holo-Engineer');
    put(game, 0, 'Draconic Visitor');
    game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
    if (game.pending) ok(game, 0, { type: 'choose', ids: [game.pending.options[first].id] });
    resolveAll(game);
    return tokens(game).map((token: any) => game.power(token));
  };
  assert.deepEqual(new Set([made(0), made(1)].flat()), new Set([3, 5]));
});

test('a card that untaps lands removes a stun counter instead, and a search that is offered can be declined', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 12);
  const stunned = put(game, 0, 'Forest', { tapped: true });
  stunned.counters.stun = 1;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Finale of Revelation').id, x: 10 });
  chooseIds(game, [stunned.id]);
  assert.ok(stunned.tapped);
  assert.ok(!stunned.counters.stun);

  const alone = newGame('Swamp');
  put(alone, 0, 'Cynical Loner', { tapped: true });
  chooseIds(alone, ['no']);
  resolveAll(alone);
  assert.equal(alone.players[0].graveyard.length, 0);
  assert.equal(inZone(alone, 0, 'graveyard', 'Swamp'), false);
});

test('a land pays for a filter when only convoke, improvise or artifact-only mana could pay the rest of the spell', () => {
  const boards: [string, string[]][] = [
    ['Disruptor of Currents', ['Island', 'Mountain', 'Hidden Grotto', BEAR, BEAR, BEAR]],
    [
      'Ironheart, Clever Champion',
      ['Forest', 'Forest', 'Hidden Grotto', 'Buster Sword', 'Buster Sword', 'Buster Sword'],
    ],
    ['Guidelight Optimizer', ['Forest', 'Isolinear Processor', 'Capital City']],
  ];
  for (const [name, board] of boards) {
    const game = newGame();
    for (const permanent of board) put(game, 0, permanent);
    const spell = hand(game, 0, name);
    const offer = game.legal(0).cast.find((entry: any) => entry.card === spell.id);
    assert.ok(offer, `${name} is offered`);
    const targets = offer.modes?.[0]?.targets.map((spec: any) => spec.candidates[0] ?? null) ?? [];
    ok(game, 0, { type: 'cast', card: spell.id, mode: 0, targets });
    assert.ok(
      board.every(permanent => named(game, permanent).every((x: any) => x.tapped)),
      `${name} takes every source`,
    );
  }
});

test('mana that paid for a filter in a plan that was given up still counts as spent on the spell', () => {
  const game = newGame();
  for (const name of ['Gilded Lotus', 'Hidden Grotto', 'Capital City']) put(game, 0, name);
  put(game, 0, 'Treasure', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Wardens of the Cycle').id });
  assert.equal(game.stack[0].spent.length, 4);
});
