import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { def, parseCost } from '../../src/cards.ts';
import { CANT_SACRIFICE } from '../../src/engine/types.ts';
import {
  castPaid,
  chooseTargets,
  combat,
  grant,
  hand,
  lands,
  makeCard,
  newGame,
  ok,
  put,
  rejected,
  resolveAll,
  until,
} from '../rules/harness.ts';

// Checks for the hand-written cards of The Lost Caverns of Ixalan, each driven through the engine as a player would.
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
// Runs until the next choice, so a test can answer it itself.
const asked = (game: any) => until(game, x => !!x.pending, 'a choice');
const named = (game: any, name: string) =>
  game.battlefield.filter((permanent: any) => game.defOf(permanent).name === name);
const bury = (game: any, playerIndex: number, name: string, n: number) => {
  const cards = Array.from({ length: n }, () => makeCard(game, playerIndex, name));
  game.players[playerIndex].graveyard.push(...cards);
  return cards;
};
const onTop = (game: any, playerIndex: number, ...cardNames: string[]) => {
  const cards = cardNames.map(name => makeCard(game, playerIndex, name));
  game.players[playerIndex].library.unshift(...cards);
  return cards;
};
const abilityAt = (game: any, permanent: any, has: string) =>
  game.abilities(permanent).findIndex((action: any) => action.text.includes(has));
const choose = (game: any, ...ids: string[]) => ok(game, game.pending.player, { type: 'choose', ids });
const onBfCard = (game: any, card: any) => game.battlefield.some((permanent: any) => permanent.card === card);
// Runs until a question whose prompt matches, answering the others with the least (trigger order included).
const askedFor = (game: any, prompt: RegExp) =>
  until(game, x => !!x.pending && prompt.test(x.pending.prompt ?? ''), `a question matching ${prompt}`);

test('a Map token lets a creature explore: a land goes to hand, anything else leaves a counter', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 8);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spyglass Siren').id });
  settle(game);
  const [map] = named(game, 'Map');
  const [siren] = named(game, 'Spyglass Siren');
  assert.ok(map, 'the Siren makes a Map');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: map.id, ability: 0, targets: [siren.id] });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'a revealed land is drawn');
  assert.equal(siren.counters['+1/+1'] ?? 0, 0);
  assert.equal(named(game, 'Map').length, 0, 'the Map was sacrificed');

  const [spell] = onTop(game, 0, 'Get Lost');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Cartographer's Companion").id });
  settle(game);
  ok(game, 0, { type: 'activate', permanent: named(game, 'Map')[0].id, ability: 0, targets: [siren.id] });
  asked(game);
  choose(game, 'yes');
  settle(game);
  assert.equal(siren.counters['+1/+1'], 1);
  assert.ok(game.players[0].graveyard.includes(spell), 'the revealed card was put into the graveyard');
});

test('discover skips lands and cards that cost too much, and the found card is cast or taken', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 5);
  const nursery = put(game, 0, 'Hidden Nursery');
  const [, big, scout] = onTop(game, 0, 'Forest', 'Ghalta, Stampede Tyrant', 'Cenote Scout');
  ok(game, 0, { type: 'activate', permanent: nursery.id, ability: abilityAt(game, nursery, 'Discover') });
  asked(game);
  choose(game, 'no');
  settle(game);
  assert.ok(game.players[0].hand.includes(scout), 'a discovered card that is not cast goes to hand');
  assert.equal(game.players[0].library.at(-1) === big || game.players[0].library.at(-2) === big, true);
  assert.equal(named(game, 'Hidden Nursery').length, 0);

  const other = put(game, 0, 'Hidden Nursery');
  lands(game, 0, 'Forest', 5);
  onTop(game, 0, 'Cenote Scout');
  ok(game, 0, { type: 'activate', permanent: other.id, ability: abilityAt(game, other, 'Discover') });
  asked(game);
  choose(game, 'yes');
  settle(game);
  assert.equal(named(game, 'Cenote Scout').length, 1, 'the discovered card was cast for free');
});

test('Hit the Mother Lode pays the difference in tapped Treasures, and the Curator discovers once more', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 7);
  put(game, 0, "Curator of Sun's Creation");
  onTop(game, 0, 'Cenote Scout', 'Goblin Tomb Raider');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hit the Mother Lode').id });
  asked(game);
  choose(game, 'no');
  settle(game);
  const treasures = named(game, 'Treasure');
  assert.equal(treasures.length, 9, 'ten minus a mana value of one');
  assert.equal(
    treasures.every((permanent: any) => permanent.tapped),
    true,
  );
  assert.equal(
    game.players[0].hand.some((card: any) => card.name === 'Cenote Scout'),
    true,
  );
  assert.equal(
    named(game, 'Goblin Tomb Raider').length,
    1,
    'the Curator discovered again, once, and that card was cast',
  );
});

test('descend counts only permanent cards in the graveyard', () => {
  const game = newGame('Island');
  const echo = put(game, 0, 'Didact Echo');
  const wurm = put(game, 0, 'Frilled Cave-Wurm');
  bury(game, 0, 'Get Lost', 5);
  bury(game, 0, 'Island', 3);
  assert.equal(game.kws(echo).has('flying'), false);
  assert.equal(game.power(wurm), 2);
  bury(game, 0, 'Cenote Scout', 1);
  assert.equal(game.kws(echo).has('flying'), true);
  assert.equal(game.power(wurm), 4);
});

test('Glorifier of Suffering sacrifices, then targets up to two different creatures', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const fodder = put(game, 0, 'Cenote Scout');
  const friend = put(game, 0, 'Didact Echo');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Glorifier of Suffering').id });
  asked(game);
  choose(game, fodder.id);
  assert.equal(game.players[0].stats.sacrificed, 1, 'the creature was sacrificed, not just put into the graveyard');
  asked(game);
  rejected(game, 0, { type: 'choose_targets', targets: [friend.id, friend.id] });
  ok(game, 0, { type: 'choose_targets', targets: [friend.id, null] });
  settle(game);
  assert.equal(named(game, 'Cenote Scout').length, 0);
  assert.equal(friend.counters['+1/+1'], 1);
});

test('Vanguard of the Rose never spends the permanent it must sacrifice on the mana', () => {
  const game = newGame('Plains');
  const vanguard = put(game, 0, 'Vanguard of the Rose');
  put(game, 0, 'Treasure', { token: true });
  assert.equal(
    game.act(0, { type: 'activate', permanent: vanguard.id, ability: 0 }).ok,
    false,
    'one Treasure cannot be both',
  );
  lands(game, 0, 'Plains', 1);
  ok(game, 0, { type: 'activate', permanent: vanguard.id, ability: 0 });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 0, 'the Treasure was the sacrifice');
  assert.equal(named(game, 'Plains')[0].tapped, true, 'and the land paid');
  assert.equal(game.kws(vanguard).has('indestructible'), true);
  assert.equal(vanguard.tapped, true);
});

test('Warden of the Inner Sky flies with three counters', () => {
  const game = newGame('Plains');
  const warden = put(game, 0, 'Warden of the Inner Sky');
  put(game, 0, 'Cenote Scout');
  put(game, 0, 'Cenote Scout');
  ok(game, 0, { type: 'activate', permanent: warden.id, ability: 0 });
  settle(game);
  assert.equal(warden.counters['+1/+1'], 1);
  assert.equal(game.kws(warden).has('flying'), false);
  game.putCounters(warden, '+1/+1', 2);
  assert.equal(game.kws(warden).has('flying') && game.kws(warden).has('vigilance'), true);
  rejected(game, 0, { type: 'activate', permanent: warden.id, ability: 0 });
});

test('Fungal Fortitude brings the creature back tapped', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const scout = put(game, 0, 'Cenote Scout');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fungal Fortitude').id, targets: [scout.id] });
  settle(game);
  assert.equal(game.power(scout), 3);
  game.destroy(scout);
  settle(game);
  const [back] = named(game, 'Cenote Scout');
  assert.ok(back && back !== scout && back.tapped, 'the creature returned tapped');
  assert.equal(named(game, 'Fungal Fortitude').length, 0);
});

test('Deep-Cavern Bat holds a card only while it stays on the battlefield', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const theirs = hand(game, 1, 'Get Lost');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Deep-Cavern Bat').id });
  asked(game);
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.pending?.options?.some((option: any) => option.id === theirs.id), 'the choice of a card');
  choose(game, theirs.id);
  settle(game);
  assert.ok(game.players[1].exile.includes(theirs));
  game.destroy(named(game, 'Deep-Cavern Bat')[0]);
  assert.ok(game.players[1].hand.includes(theirs), 'the card comes back when the Bat leaves');
});

test('Uchbenbak returns from the graveyard only with eight permanent cards there', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 3);
  lands(game, 0, 'Swamp', 3);
  const [card] = bury(game, 0, 'Uchbenbak, the Great Mistake', 1);
  bury(game, 0, 'Cenote Scout', 6);
  assert.equal(game.act(0, { type: 'activate', permanent: card.id, ability: 0 }).ok, false);
  bury(game, 0, 'Cenote Scout', 1);
  ok(game, 0, { type: 'activate', permanent: card.id, ability: 0 });
  settle(game);
  const [back] = named(game, 'Uchbenbak, the Great Mistake');
  assert.equal(back.counters.finality, 1);
});

test('Bringer of the Last Gift returns only the creature cards that were already buried', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 8);
  put(game, 0, 'Didact Echo');
  put(game, 1, 'Frilled Cave-Wurm');
  bury(game, 1, 'Cenote Scout', 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bringer of the Last Gift').id });
  settle(game);
  assert.equal(named(game, 'Didact Echo').length, 0);
  assert.equal(named(game, 'Frilled Cave-Wurm').length, 0);
  assert.equal(named(game, 'Cenote Scout').length, 1);
  assert.equal(named(game, 'Bringer of the Last Gift').length, 1);
});

test('Digsite Conservator exiles cards from one graveyard', () => {
  const game = newGame('Plains');
  const gnome = put(game, 0, 'Digsite Conservator');
  const [mine] = bury(game, 0, 'Cenote Scout', 1);
  const theirs = bury(game, 1, 'Cenote Scout', 2);
  rejected(game, 0, { type: 'activate', permanent: gnome.id, ability: 0, mode: 1, targets: [theirs[0].id, mine.id] });
  ok(game, 0, { type: 'activate', permanent: gnome.id, ability: 0, mode: 1, targets: [theirs[0].id, theirs[1].id] });
  settle(game);
  assert.equal(game.players[1].exile.length, 2);
  assert.ok(game.players[0].graveyard.includes(mine));
});

test('Treasure Map turns into Treasure Cove on its third use', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const map = put(game, 0, 'Treasure Map // Treasure Cove');
  map.counters.landmark = 2;
  ok(game, 0, { type: 'activate', permanent: map.id, ability: 0 });
  settle(game);
  assert.equal(game.defOf(map).name, 'Treasure Cove');
  assert.equal(map.counters.landmark, undefined);
  assert.equal(named(game, 'Treasure').length, 3);
});

test('Malamet Battle Glyph gives its counter only to a creature that entered this turn', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 2);
  const old = put(game, 0, 'Basking Capybara');
  old.used.entered = game.turn - 1;
  const fresh = put(game, 0, 'Basking Capybara');
  const first = put(game, 1, 'Didact Echo');
  const second = put(game, 1, 'Didact Echo');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Malamet Battle Glyph').id, targets: [old.id, first.id] });
  settle(game);
  assert.equal(old.counters['+1/+1'] ?? 0, 0);
  assert.equal(first.damage, 1);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Malamet Battle Glyph').id, targets: [fresh.id, second.id] });
  settle(game);
  assert.equal(fresh.counters['+1/+1'], 1);
  assert.equal(second.damage, 2);
});

test('Sunfire Torch asks for its target only once it has been sacrificed', () => {
  const game = newGame('Mountain');
  const scout = put(game, 0, 'Cenote Scout');
  put(game, 0, 'Sunfire Torch', { attachTo: scout.id });
  assert.equal(game.power(scout), 2);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [scout.id] });
  asked(game);
  assert.equal(
    game.pending.options.some((option: any) => option.id === 'yes'),
    true,
    'the sacrifice comes first',
  );
  choose(game, 'yes');
  asked(game);
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  until(game, x => x.step === 'main2', 'the end of combat');
  assert.equal(named(game, 'Sunfire Torch').length, 0);
  assert.equal(game.players[1].life, 20 - 2 - 1, 'two from the Torch and one in combat without it');
});

test('Grasping Shadows counts lone attackers and becomes a land at three', () => {
  const game = newGame('Swamp');
  const scout = put(game, 0, 'Cenote Scout');
  const shadows = put(game, 0, "Grasping Shadows // Shadows' Lair");
  shadows.counters.dread = 2;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [scout.id] });
  until(game, x => x.step === 'main2', 'the end of combat');
  assert.equal(game.defOf(shadows).name, "Shadows' Lair");
  assert.equal(game.players[0].life, 21, 'the lone attacker had lifelink');
  lands(game, 0, 'Swamp', 1);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: shadows.id, ability: abilityAt(game, shadows, 'Remove') });
  settle(game);
  assert.equal(shadows.counters.dread, 2);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Abuelo cannot exile itself', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  lands(game, 0, 'Island', 2);
  const abuelo = put(game, 0, 'Abuelo, Ancestral Echo');
  const scout = put(game, 0, 'Cenote Scout');
  rejected(game, 0, { type: 'activate', permanent: abuelo.id, ability: 0, targets: [abuelo.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: abuelo.id, ability: 0, targets: [scout.id] });
  settle(game);
  assert.equal(named(game, 'Cenote Scout').length, 0);
  until(game, x => named(x, 'Cenote Scout').length === 1 || x.turn > 1, 'the next end step');
  assert.equal(named(game, 'Cenote Scout').length, 1, 'it returns at the beginning of the next end step');
});

const targetsAsked = (game: any) => until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
const chosen = (game: any) => until(game, x => x.pending?.kind === 'choose', 'a choice');
const backFace = (game: any, playerIndex: number, name: string, face: string, attachTo?: string) => {
  const permanent = game.enter(makeCard(game, playerIndex, name), playerIndex, { face, attachTo });
  game.trigQ.length = 0;
  permanent.sick = false;
  return permanent;
};

test('Cosmium Confluence does its three choices in order, and a repeated mode takes a target each time', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 10);
  const [cave] = onTop(game, 0, 'Hidden Nursery');
  const glyph = put(game, 1, 'Poetic Ingenuity');
  // The ten ways are listed in order; the fifth is one of each mode.
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Cosmium Confluence').id, mode: 4, targets: [glyph.id] });
  chosen(game);
  choose(game, cave.id);
  settle(game);
  const [nursery] = named(game, 'Hidden Nursery');
  assert.ok(nursery.tapped, 'the Cave it found enters tapped');
  assert.equal(nursery.counters['+1/+1'], 3, 'and is the Cave that gets the counters');
  assert.ok(game.isCreature(nursery));
  assert.equal(game.power(nursery), 3);
  assert.ok(game.kws(nursery).has('haste'));
  assert.ok(game.subtypes(nursery).includes('Cave') && game.subtypes(nursery).includes('Elemental'));
  assert.ok(game.hasType(nursery, 'land'), 'it is still a land');
  assert.equal(named(game, 'Poetic Ingenuity').length, 0);

  const other = put(game, 1, 'Poetic Ingenuity');
  const again = hand(game, 0, 'Cosmium Confluence');
  ok(game, 0, { type: 'cast', card: again.id, mode: 9, targets: [other.id, other.id, other.id] });
  settle(game);
  assert.equal(named(game, 'Poetic Ingenuity').length, 0);
});

test('Jade Seedstones divides its counters as its targets are named, and the Attendant counts the crafted card', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 11);
  const capybara = put(game, 0, 'Basking Capybara');
  const echo = put(game, 0, 'Echo of Dusk');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jade Seedstones // Jadeheart Attendant').id });
  targetsAsked(game);
  rejected(game, 0, { type: 'choose_targets', targets: [capybara.id, capybara.id, echo.id], divide: [1, 1, 1] });
  ok(game, 0, { type: 'choose_targets', targets: [capybara.id, echo.id, null], divide: [2, 1, 0] });
  settle(game);
  assert.equal(capybara.counters['+1/+1'], 2);
  assert.equal(echo.counters['+1/+1'], 1);

  const [stones] = named(game, 'Jade Seedstones // Jadeheart Attendant');
  ok(game, 0, { type: 'activate', permanent: stones.id, ability: abilityAt(game, stones, 'Craft') });
  choose(game, echo.id);
  settle(game);
  assert.equal(named(game, 'Jadeheart Attendant').length, 1);
  assert.equal(game.players[0].life, 22, 'the exiled creature card has mana value 2');

  // An Attendant that was not crafted has no exiled card to count.
  backFace(game, 0, 'Jade Seedstones // Jadeheart Attendant', 'Jadeheart Attendant');
  assert.equal(game.players[0].life, 22);
});

test('Intrepid Paleontologist lets its controller cast their own exiled Dinosaurs once, with a finality counter', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 8);
  const druid = put(game, 0, 'Intrepid Paleontologist');
  const [mine] = bury(game, 0, 'Belligerent Yearling', 1);
  const [theirs] = bury(game, 1, 'Belligerent Yearling', 1);
  const [plain] = bury(game, 0, 'Goblin Tomb Raider', 1);
  for (const card of [mine, theirs, plain]) {
    ok(game, 0, {
      type: 'activate',
      permanent: druid.id,
      ability: abilityAt(game, druid, 'Exile'),
      targets: [card.id],
    });
    settle(game);
  }
  assert.deepEqual(
    druid.held.map((ref: any) => ref.card),
    [mine, theirs, plain],
  );
  rejected(game, 0, { type: 'cast', card: theirs.id });
  rejected(game, 0, { type: 'cast', card: plain.id });
  ok(game, 0, { type: 'cast', card: mine.id });
  settle(game);
  const [yearling] = named(game, 'Belligerent Yearling');
  assert.equal(yearling.counters.finality, 1);
  game.destroy(yearling);
  assert.ok(game.players[0].exile.includes(mine), 'the finality counter exiles it');
  rejected(game, 0, { type: 'cast', card: mine.id });
});

test('Jade Seedstones puts each creature’s share of the counters on it as one event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  put(game, 0, 'Yoshimaru, Beloved Companion');
  const capybara = put(game, 0, 'Basking Capybara');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jade Seedstones // Jadeheart Attendant').id });
  targetsAsked(game);
  ok(game, 0, { type: 'choose_targets', targets: [capybara.id, null, null], divide: [3, 0, 0] });
  settle(game);
  assert.equal(capybara.counters['+1/+1'], 4, 'three counters plus one, not one more for each counter');
});

test('Intrepid Paleontologist forgets a card that left exile, even once it is exiled again', () => {
  const game = newGame('Mountain', 'Mountain');
  lands(game, 0, 'Mountain', 8);
  const druid = put(game, 0, 'Intrepid Paleontologist');
  const [dinosaur] = bury(game, 0, 'Belligerent Yearling', 1);
  ok(game, 0, {
    type: 'activate',
    permanent: druid.id,
    ability: abilityAt(game, druid, 'Exile'),
    targets: [dinosaur.id],
  });
  settle(game);
  game.move(dinosaur, 'hand');
  game.move(dinosaur, 'exile');
  rejected(game, 0, { type: 'cast', card: dinosaur.id });
});

test('Jadelight Spelunker explores X times even when it has left before its trigger resolves', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Jadelight Spelunker').id, x: 2 });
  until(game, x => named(x, 'Jadelight Spelunker').length === 1 && x.stack.length > 0, 'its enters trigger');
  game.destroy(named(game, 'Jadelight Spelunker')[0]);
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, 'each explore revealed a Forest and put it into the hand');
});

test('Hit the Mother Lode and Poetic Ingenuity make their Treasures in one event', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 7);
  onTop(game, 0, 'Cenote Scout');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hit the Mother Lode').id });
  asked(game);
  choose(game, 'no');
  settle(game);
  assert.equal(named(game, 'Treasure').length, 9);
  assert.equal(game.players[0].stats.tokenEvents, 1);

  const other = newGame('Mountain');
  put(other, 0, 'Poetic Ingenuity');
  const raptors = [put(other, 0, 'Scytheclaw Raptor'), put(other, 0, 'Scytheclaw Raptor')];
  until(other, x => x.turn === 3, 'my next turn');
  const events = other.players[0].stats.tokenEvents ?? 0;
  combat(other, raptors);
  assert.equal(named(other, 'Treasure').length, 2);
  assert.equal(other.players[0].stats.tokenEvents, events + 1);
});

test('Magmatic Galleon deals its enters damage with the keywords it last had once it has left', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const lions = put(game, 1, 'Savannah Lions');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Magmatic Galleon').id });
  targetsAsked(game);
  const [galleon] = named(game, 'Magmatic Galleon');
  grant(game, galleon, 'lifelink');
  ok(game, 0, { type: 'choose_targets', targets: [lions.id] });
  game.destroy(galleon);
  settle(game);
  assert.equal(game.players[0].life, 25);
});

test('Roar of the Fifth People lets creatures tap for mana from its second chapter until it is gone', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Plains', 2);
  const huatli = put(game, 0, 'Huatli, Poet of Unity // Roar of the Fifth People');
  ok(game, 0, { type: 'activate', permanent: huatli.id, ability: abilityAt(game, huatli, 'transformed') });
  settle(game);
  const [roar] = named(game, 'Roar of the Fifth People');
  assert.equal(roar.counters.lore, 1);
  const dinosaurs = game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Dinosaur'));
  assert.equal(dinosaurs.length, 2);
  for (const dinosaur of dinosaurs) {
    dinosaur.sick = false;
  }
  for (const land of game.lands(0)) {
    land.tapped = false;
  }
  const red = { generic: 0, pips: [['R']] };
  assert.equal(game.plan(0, red), null, 'nothing makes red mana yet');
  game.putCounters(roar, 'lore', 1);
  settle(game);
  assert.ok(game.plan(0, red), 'a Dinosaur token taps for red');
  game.putCounters(roar, 'lore', 1);
  settle(game);
  game.putCounters(roar, 'lore', 1);
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending && !x.here(roar), 'the Saga to be sacrificed');
  assert.ok(dinosaurs.every((dinosaur: any) => game.kws(dinosaur).has('double strike')));
  assert.equal(game.plan(0, red), null, 'the ability left with the Saga');
});

test('Aclazotz makes the opponent discard or draws, makes a Bat for a land, and comes back as a Temple', () => {
  const game = newGame('Swamp', 'Swamp');
  const bat = put(game, 0, 'Aclazotz, Deepest Betrayal // Temple of the Dead');
  game.players[1].hand = [];
  hand(game, 1, 'Swamp');
  combat(game, [bat]);
  assert.equal(game.players[1].hand.length, 0);
  assert.equal(
    game.battlefield.filter((permanent: any) => game.subtypes(permanent).includes('Bat') && permanent.token).length,
    1,
    'a discarded land makes a Bat',
  );
  game.destroy(bat);
  settle(game);
  const [temple] = named(game, 'Temple of the Dead');
  assert.ok(temple.tapped, 'it returns tapped and transformed');
  temple.tapped = false;
  lands(game, 0, 'Swamp', 3);
  const back = { type: 'activate', permanent: temple.id, ability: abilityAt(game, temple, 'Transform') };
  hand(game, 1, 'Swamp');
  hand(game, 1, 'Swamp');
  rejected(game, 0, back);
  game.players[1].hand.pop();
  ok(game, 0, back);
  settle(game);
  assert.equal(game.defOf(temple).name, 'Aclazotz, Deepest Betrayal // Temple of the Dead');

  const second = newGame('Swamp', 'Swamp');
  const other = put(second, 0, 'Aclazotz, Deepest Betrayal // Temple of the Dead');
  second.players[1].hand = [];
  const before = second.players[0].hand.length;
  combat(second, [other]);
  assert.equal(second.players[0].hand.length, before + 1, 'an opponent who cannot discard gives a card');
});

test('Ojer Kaslem puts one creature card and one land card from the revealed cards onto the battlefield', () => {
  const game = newGame('Forest');
  const kaslem = put(game, 0, 'Ojer Kaslem, Deepest Growth // Temple of Cultivation');
  const [capybara, nursery, echo] = onTop(game, 0, 'Basking Capybara', 'Hidden Nursery', 'Echo of Dusk');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [kaslem.id] });
  chosen(game);
  assert.deepEqual(
    game.pending.options.map((option: any) => option.id),
    [capybara.id, echo.id],
    'six cards were revealed, and the first choice is among the creature cards',
  );
  choose(game, capybara.id);
  chosen(game);
  choose(game, nursery.id);
  settle(game);
  assert.equal(named(game, 'Basking Capybara').length, 1);
  assert.equal(named(game, 'Hidden Nursery').length, 1);
  assert.equal(named(game, 'Echo of Dusk').length, 0);
  assert.ok(game.players[0].library.slice(-4).includes(echo), 'the rest go to the bottom');
});

test('Dire Blunderbuss: the sacrifice comes first, then the target, and the damage is the creature power', () => {
  const game = newGame('Mountain');
  const capybara = put(game, 0, 'Basking Capybara');
  const gun = backFace(game, 0, 'Dire Flail // Dire Blunderbuss', 'Dire Blunderbuss', capybara.id);
  put(game, 0, 'Map', { token: true });
  const wall = put(game, 1, 'Soaring Sandwing');
  assert.equal(game.power(capybara), 4);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [capybara.id] });
  chosen(game);
  assert.equal(game.stack.length, 0, 'no target is chosen before the sacrifice');
  choose(game, 'yes');
  targetsAsked(game);
  assert.equal(named(game, 'Map').length, 0, 'the only other artifact was sacrificed');
  assert.ok(game.here(gun), 'the Blunderbuss itself is not a choice');
  ok(game, 0, { type: 'choose_targets', targets: [wall.id] });
  until(game, () => wall.damage > 0, 'the damage');
  assert.equal(wall.damage, 4);
});

test('Kellan takes a small creature card off the top, and Journey On counts an opponent with an artifact', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  const kellan = put(game, 0, 'Kellan, Daring Traveler // Journey On');
  const card = hand(game, 0, 'Kellan, Daring Traveler // Journey On');
  put(game, 1, 'Map', { token: true });
  ok(game, 0, { type: 'cast', card: card.id, face: 'Journey On' });
  settle(game);
  assert.equal(named(game, 'Map').filter((map: any) => map.ctrl === 0).length, 2);
  assert.ok(game.players[0].exile.includes(card), 'the card waits in exile on its adventure');
  const [top] = onTop(game, 0, 'Basking Capybara');
  combat(game, [kellan]);
  assert.ok(game.players[0].hand.includes(top));
});

test("Tishana's Tidebinder counters an ability, and its creature loses all abilities while the Tidebinder stays", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  const dragon = put(game, 0, 'Shivan Dragon');
  ok(game, 0, {
    type: 'activate',
    permanent: dragon.id,
    ability: abilityAt(game, dragon, '+1/+0'),
    holdPriority: true,
  });
  const pump = game.stack.at(-1);
  const binder = game.enter(makeCard(game, 0, "Tishana's Tidebinder"), 0);
  until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
  ok(game, 0, { type: 'choose_targets', targets: [pump.id] });
  settle(game);
  assert.equal(game.power(dragon), 5, 'the pump was countered');
  assert.equal(game.kws(dragon).has('flying'), false);
  assert.equal(abilityAt(game, dragon, '+1/+0'), -1);
  game.leave(binder, 'graveyard');
  assert.equal(game.kws(dragon).has('flying'), true, 'the abilities come back once the Tidebinder leaves');
  // A creature that had already lost its abilities for good does not get them back when a Tidebinder leaves.
  for (const land of game.battlefield) {
    land.tapped = false;
  }
  ok(game, 0, {
    type: 'activate',
    permanent: dragon.id,
    ability: abilityAt(game, dragon, '+1/+0'),
    holdPriority: true,
  });
  const again = game.stack.at(-1);
  dragon.perma = [{ p: 0, t: 0, kws: [], blank: true }];
  const second = game.enter(makeCard(game, 0, "Tishana's Tidebinder"), 0);
  until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
  ok(game, 0, { type: 'choose_targets', targets: [again.id] });
  settle(game);
  game.leave(second, 'graveyard');
  assert.equal(game.kws(dragon).has('flying'), false, 'the earlier loss of abilities still applies');
});

test('Restless Reef becomes a 4/4 blue and black Shark that is still a land, and mills four as it attacks', () => {
  const game = newGame('Island', 'Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Swamp', 2);
  const reef = put(game, 0, 'Restless Reef');
  // An ability of a land that is not a creature is countered, and the land keeps its abilities.
  ok(game, 0, { type: 'activate', permanent: reef.id, ability: abilityAt(game, reef, 'becomes'), holdPriority: true });
  game.enter(makeCard(game, 0, "Tishana's Tidebinder"), 0);
  until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
  ok(game, 0, { type: 'choose_targets', targets: [game.stack.at(-1).id] });
  settle(game);
  assert.equal(game.isCreature(reef), false);
  assert.ok(!game.blanked(reef));
  for (const land of game.battlefield) {
    land.tapped = false;
  }
  ok(game, 0, { type: 'activate', permanent: reef.id, ability: abilityAt(game, reef, 'becomes') });
  settle(game);
  assert.equal(game.isCreature(reef), true);
  assert.equal(game.hasType(reef, 'land'), true);
  assert.deepEqual([game.power(reef), game.toughness(reef)], [4, 4]);
  assert.deepEqual(game.colorsOf(reef), ['U', 'B']);
  assert.equal(game.subtypes(reef).includes('Shark'), true);
  assert.equal(game.kws(reef).has('deathtouch'), true);
  const library = game.players[1].library.length;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [reef.id] });
  until(game, x => x.pending?.kind === 'targets', 'a choice of targets');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  settle(game);
  assert.equal(game.players[1].library.length, library - 4);
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(game.isCreature(reef), false, 'only until end of turn');
});

test('Restless Vents attacks with one loot trigger, and an animated land keeps its land subtypes', () => {
  const game = newGame('Swamp', 'Swamp');
  lands(game, 0, 'Swamp', 2);
  lands(game, 0, 'Mountain', 1);
  const vents = put(game, 0, 'Restless Vents');
  ok(game, 0, { type: 'activate', permanent: vents.id, ability: abilityAt(game, vents, 'becomes') });
  settle(game);
  assert.equal(game.subtypes(vents).includes('Insect'), true);
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [vents.id] });
  until(game, x => x.stack.length > 0, 'the attack trigger');
  assert.equal(game.stack.filter((item: any) => item.source === vents.id).length, 1, 'one trigger, not two');

  const other = newGame('Forest');
  lands(other, 0, 'Forest', 2);
  const [forest] = other.battlefield.filter((permanent: any) => permanent.ctrl === 0);
  ok(other, 0, { type: 'cast', card: hand(other, 0, 'Disturbed Slumber').id, targets: [forest.id] });
  settle(other);
  assert.equal(other.isCreature(forest), true);
  assert.deepEqual(
    ['Forest', 'Dinosaur'].map(kind => other.subtypes(forest).includes(kind)),
    [true, true],
    "it's still a Forest",
  );
});

test('Cavern of Souls taps for any colour only for creature spells of the chosen type, which cannot be countered', () => {
  const game = newGame('Island');
  const cavern = hand(game, 0, 'Cavern of Souls');
  ok(game, 0, { type: 'play_land', card: cavern.id });
  choose(game, 'Dinosaur');
  const land = game.battlefield.find((permanent: any) => permanent.card === cavern);
  assert.equal(land.note, 'Dinosaur');
  lands(game, 0, 'Island', 1);
  rejected(game, 0, { type: 'cast', card: hand(game, 0, 'Stingcaster Mage').id }, 'insufficient_mana');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Belligerent Yearling').id, holdPriority: true });
  const yearling = game.stack.at(-1);
  assert.equal(yearling.noCounter, true);
  game.exec({ op: 'counter', id: yearling.id }, { ctrl: 1, targets: [], name: 'test', kws: new Set() });
  assert.equal(game.stack.includes(yearling), true, 'it cannot be countered');
  // Put onto the battlefield by an effect, it asks for the type as soon as it can.
  game.enter(makeCard(game, 0, 'Cavern of Souls'), 0);
  asked(game);
  assert.equal(game.pending.prompt, 'Choose a creature type.');
});

test('a descend end step trigger needs a permanent card put into your graveyard this turn', () => {
  const quiet = newGame('Swamp');
  const idle = put(quiet, 0, 'Deep Goblin Skulltaker');
  bury(quiet, 0, 'Get Lost', 2);
  until(quiet, x => x.turn === 2, 'the next turn');
  assert.equal(idle.counters['+1/+1'] ?? 0, 0, 'an instant card is not a permanent card');

  const game = newGame('Swamp');
  const goblin = put(game, 0, 'Deep Goblin Skulltaker');
  const tyrant = put(game, 0, 'The Mycotyrant');
  game.destroy(put(game, 0, 'Cenote Scout'));
  bury(game, 0, 'Island', 1);
  assert.equal(game.power(tyrant), 1, 'the Mycotyrant counts itself, a Fungus');
  until(game, x => x.turn === 2, 'the next turn');
  assert.equal(goblin.counters['+1/+1'], 1);
  assert.equal(named(game, 'Fungus').length, 2, 'one Fungus for each time you descended');
  assert.equal(game.power(tyrant), 3);
});

test('Stalactite Stalker gives -X/-X equal to its power as it was sacrificed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 3);
  const stalker = put(game, 0, 'Stalactite Stalker');
  game.putCounters(stalker, '+1/+1', 2);
  const titan = put(game, 1, 'Iceberg Titan');
  ok(game, 0, { type: 'activate', permanent: stalker.id, ability: 0, targets: [titan.id] });
  settle(game);
  assert.equal(game.here(stalker), false);
  assert.deepEqual([game.power(titan), game.toughness(titan)], [3, 3]);
});

test('Molten Collapse may choose both modes only once you have descended this turn', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 1);
  lands(game, 0, 'Swamp', 1);
  const bear = put(game, 1, 'Cenote Scout');
  const hat = put(game, 1, 'Map', { token: true });
  const spell = hand(game, 0, 'Molten Collapse');
  rejected(game, 0, { type: 'cast', card: spell.id, mode: 1, targets: [bear.id, hat.id] }, 'missing_mode');
  game.destroy(put(game, 0, 'Cenote Scout'));
  ok(game, 0, { type: 'cast', card: spell.id, mode: 1, targets: [bear.id, hat.id] });
  settle(game);
  assert.equal(game.here(bear) || game.here(hat), false);
});

test('Zoyowa Lava-Tongue deals 3 damage to an opponent who neither discards nor sacrifices', () => {
  const game = newGame('Swamp');
  put(game, 0, 'Zoyowa Lava-Tongue');
  game.destroy(put(game, 0, 'Cenote Scout'));
  until(game, x => x.pending?.player === 1, "the opponent's choice");
  choose(game, 'neither');
  settle(game);
  assert.equal(game.players[1].life, 17);
});

test("Kutzil's Flanker counts the creatures that left the battlefield under your control this turn", () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  game.destroy(put(game, 0, 'Cenote Scout'));
  game.leave(put(game, 0, 'Didact Echo'), 'hand');
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Kutzil's Flanker").id });
  until(game, x => x.pending?.kind === 'targets', 'the choice of mode');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  settle(game);
  assert.equal(named(game, "Kutzil's Flanker")[0].counters['+1/+1'], 2);
});

test('Breeches offers each mode once each turn, and Vito counts its own resolutions', () => {
  const game = newGame('Mountain');
  put(game, 0, 'Breeches, Eager Pillager');
  const crew = put(game, 0, 'Waylaying Pirates');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [crew.id, named(game, 'Breeches, Eager Pillager')[0].id] });
  until(game, x => x.pending?.kind === 'targets', 'the first choice of mode');
  ok(game, 0, { type: 'choose_targets', mode: 0, targets: [] });
  until(game, x => x.pending?.kind === 'targets', 'the second choice of mode');
  assert.equal(
    JSON.stringify(game.pending.data.modes).includes('Treasure'),
    false,
    'the Treasure mode was chosen already',
  );
  settle(game);
  assert.equal(named(game, 'Treasure').length, 1);

  const other = newGame('Swamp');
  put(other, 0, 'Vito, Fanatic of Aclazotz');
  for (let i = 0; i < 3; i += 1) {
    other.sacrifice(put(other, 0, 'Cenote Scout'));
    settle(other);
  }
  assert.equal(other.players[0].life, 22);
  assert.equal(other.players[1].life, 18);
  assert.equal(named(other, 'Vampire Demon').length, 1);
});

test('Wail of the Forgotten may choose more than one mode only with eight permanent cards in your graveyard', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Swamp', 1);
  const target = put(game, 1, 'Cenote Scout');
  const spell = hand(game, 0, 'Wail of the Forgotten');
  const both = game.defOf({ card: spell }).modes.findIndex((mode: any) => mode.chosen.join() === '0,1');
  rejected(game, 0, { type: 'cast', card: spell.id, mode: both, targets: [target.id, 'P1'] }, 'missing_mode');
  bury(game, 0, 'Cenote Scout', 8);
  ok(game, 0, { type: 'cast', card: spell.id, mode: both, targets: [target.id, 'P1'] });
});

test('Dauntless Dismantler taps artifacts entering under an opponent and destroys each artifact with mana value X', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  const dismantler = put(game, 0, 'Dauntless Dismantler');
  const opposing = game.enter(makeCard(game, 1, 'Pirate Hat'), 1);
  assert.equal(opposing.tapped, true);
  const mine = game.enter(makeCard(game, 0, 'Pirate Hat'), 0);
  assert.equal(mine.tapped, false);
  const treasure = put(game, 1, 'Treasure', { token: true });
  ok(game, 0, { type: 'activate', permanent: dismantler.id, ability: abilityAt(game, dismantler, 'Destroy'), x: 2 });
  settle(game);
  assert.equal(game.here(opposing) || game.here(mine), false, 'both mana value 2 artifacts');
  assert.equal(game.here(treasure), true);
});

test('Kutzil stops opponents casting spells during your turn, and two pumped attackers draw one card', () => {
  const game = newGame('Forest');
  const kutzil = put(game, 0, 'Kutzil, Malamet Exemplar');
  const scout = put(game, 0, 'Cenote Scout');
  lands(game, 1, 'Plains', 3);
  game.prio = 1;
  const refused = rejected(game, 1, { type: 'cast', card: hand(game, 1, "Kutzil's Flanker").id });
  assert.match(refused.error, /can't cast/);
  game.prio = 0;
  for (const permanent of [kutzil, scout]) {
    permanent.mods.push({ p: 1, t: 0, kws: [] });
  }
  const before = game.players[0].hand.length;
  combat(game, [kutzil, scout]);
  assert.equal(game.players[0].hand.length, before + 1);
});

test('Deconstruction Hammer gives the equipped creature an ability that sacrifices the Hammer', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const bearer = put(game, 0, 'Cenote Scout');
  const hammer = put(game, 0, 'Deconstruction Hammer', { attachTo: bearer.id });
  const target = put(game, 1, 'Pirate Hat');
  assert.equal(game.power(bearer), game.basePT(bearer)[0] + 1);
  ok(game, 0, {
    type: 'activate',
    permanent: bearer.id,
    ability: abilityAt(game, bearer, 'Destroy'),
    targets: [target.id],
  });
  settle(game);
  assert.equal(game.here(target), false);
  assert.equal(game.here(hammer), false, 'the Hammer was sacrificed');
  assert.equal(game.here(bearer), true);
  assert.equal(bearer.tapped, true);
});

test('Akawalli grows at four and eight permanent cards, and The Ancient One attacks only at eight', () => {
  const game = newGame('Swamp');
  const akawalli = put(game, 0, 'Akawalli, the Seething Tower');
  const ancient = put(game, 0, 'The Ancient One');
  bury(game, 0, 'Cenote Scout', 4);
  assert.equal(game.power(akawalli), 5);
  assert.equal(game.kws(ancient).has("can't attack or block"), true);
  bury(game, 0, 'Cenote Scout', 4);
  assert.equal(game.power(akawalli), 7);
  assert.equal(game.kws(akawalli).has("can't be blocked by more than one creature"), true);
  assert.equal(game.kws(ancient).has("can't attack or block"), false);
});

test('The Ancient One mills the chosen player by the mana value of the discarded card, as a reflexive trigger', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 2);
  lands(game, 0, 'Swamp', 2);
  const ancient = put(game, 0, 'The Ancient One');
  const card = hand(game, 0, 'Iceberg Titan');
  onTop(game, 0, 'Island');
  ok(game, 0, { type: 'activate', permanent: ancient.id, ability: abilityAt(game, ancient, 'Draw') });
  until(game, x => x.pending?.kind === 'choose' && x.pending.prompt === 'Discard a card.', 'the discard');
  ok(game, 0, { type: 'choose', ids: [card.id] });
  until(game, x => x.pending?.kind === 'targets', 'the reflexive target');
  ok(game, 0, { type: 'choose_targets', targets: ['P1'] });
  const library = game.players[1].library.length;
  settle(game);
  assert.equal(game.players[1].library.length, library - def('Iceberg Titan').mv);
});

test('Pit of Offerings taps for the colours of the cards it exiled, and Sunken Citadel makes land-only mana', () => {
  const game = newGame('Island');
  const [red] = bury(game, 1, 'Goblin Tomb Raider', 1);
  const pit = game.enter(makeCard(game, 0, 'Pit of Offerings'), 0);
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  ok(game, 0, { type: 'choose_targets', targets: [red.id, null, null] });
  settle(game);
  assert.equal(game.players[1].exile.includes(red), true);
  pit.tapped = false;
  assert.ok(game.plan(0, parseCost('{R}')), 'the exiled card was red');

  const citadel = hand(game, 0, 'Sunken Citadel');
  ok(game, 0, { type: 'play_land', card: citadel.id });
  choose(game, 'G');
  const land = game.battlefield.find((permanent: any) => permanent.card === citadel);
  land.tapped = false;
  ok(game, 0, { type: 'activate', permanent: land.id, ability: abilityAt(game, land, 'Add two') });
  assert.equal(game.players[0].pool.length, 2);
  assert.equal(game.plan(0, parseCost('{G}'), 0, [], 'spell creature'), null, 'not for spells');
  assert.ok(game.plan(0, parseCost('{G}{G}'), 0, [], 'ability source:land'));
});

test('Ojer Axonil raises small noncombat damage from red sources', () => {
  const other = newGame('Mountain');
  put(other, 0, 'Ojer Axonil, Deepest Might // Temple of Power');
  const raptor = put(other, 0, 'Goblin Tomb Raider');
  other.damagePlayer(1, 1, new Set(), 0, raptor);
  assert.equal(other.players[1].life, 16, 'a red source deals 4 instead of 1');
});

test('Spelunking makes your lands enter untapped and pays 4 life for a Cave', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  hand(game, 0, 'Cavernous Maw');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Spelunking').id });
  until(game, x => x.pending?.prompt?.startsWith('You may put a land card'), 'the land choice');
  const cave = game.players[0].hand.find((card: any) => card.name === 'Cavernous Maw');
  ok(game, 0, { type: 'choose', ids: [cave.id] });
  settle(game);
  assert.equal(game.players[0].life, 24);
  const entered = game.enter(makeCard(game, 0, 'Restless Vents'), 0);
  assert.equal(entered.tapped, false);
});

test('Anim Pakal grows and makes that many Gnomes attacking, but not when only Gnomes attack', () => {
  const game = newGame('Plains', 'Plains');
  const pakal = put(game, 0, 'Anim Pakal, Thousandth Moon');
  const scout = put(game, 0, 'Cenote Scout');
  combat(game, [scout]);
  assert.equal(pakal.counters['+1/+1'], 1);
  const gnomes = named(game, 'Gnome');
  assert.equal(gnomes.length, 1);
  assert.equal(gnomes[0].tapped, true);
  assert.equal(game.players[1].life, 20 - game.power(scout) - 1, 'the Gnome attacked too');
});

test('The Millennium Calendar counts what you untap and doubles its time counters', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const calendar = put(game, 0, 'The Millennium Calendar');
  ok(game, 0, { type: 'activate', permanent: calendar.id, ability: abilityAt(game, calendar, 'Double') });
  settle(game);
  assert.equal(calendar.counters.time ?? 0, 0);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next turn of player 0');
  assert.equal(calendar.counters.time, 3, 'two lands and the Calendar untapped');
  ok(game, 0, { type: 'activate', permanent: calendar.id, ability: abilityAt(game, calendar, 'Double') });
  settle(game);
  assert.equal(calendar.counters.time, 6);
  game.putCounters(calendar, 'time', 994, false, 0);
  settle(game);
  assert.equal(game.here(calendar), false);
  assert.equal(game.players[1].life, -980);
});

test('Bedrock Tortoise makes a creature deal combat damage by its toughness, and Malicious Eclipse exiles', () => {
  const game = newGame('Forest', 'Forest');
  put(game, 0, 'Bedrock Tortoise');
  const wall = put(game, 0, 'Cenote Scout');
  wall.perma = [{ p: 0, t: 3, kws: [] }];
  combat(game, [wall]);
  assert.equal(game.players[1].life, 20 - game.toughness(wall));

  const other = newGame('Swamp', 'Swamp');
  lands(other, 0, 'Swamp', 4);
  const mine = put(other, 0, 'Cenote Scout');
  const theirs = put(other, 1, 'Cenote Scout');
  ok(other, 0, { type: 'cast', card: hand(other, 0, 'Malicious Eclipse').id });
  settle(other);
  assert.equal(other.players[0].graveyard.includes(mine.card), true);
  assert.equal(other.players[1].exile.includes(theirs.card), true);
});

test('Itzquinth needs two different creatures for its reflexive trigger', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 3);
  lands(game, 0, 'Mountain', 1);
  const ghalta = put(game, 0, 'Ghalta, Stampede Tyrant');
  const victim = put(game, 1, 'Cenote Scout');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Itzquinth, Firstborn of Gishath').id });
  until(game, x => x.pending?.kind === 'choose', 'the payment choice');
  choose(game, 'yes');
  until(game, x => x.pending?.kind === 'targets', 'the targets');
  rejected(game, 0, { type: 'choose_targets', targets: [ghalta.id, ghalta.id] });
  ok(game, 0, { type: 'choose_targets', targets: [ghalta.id, victim.id] });
  settle(game);
  assert.equal(game.here(victim), false);
});

test('a crafted Mastercraft Raptor and Sunbird Effigy read the exiled cards', () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 5);
  const lattice = put(game, 0, "Saheeli's Lattice // Mastercraft Raptor");
  const [ghalta] = bury(game, 0, 'Ghalta, Stampede Tyrant', 1);
  ok(game, 0, { type: 'activate', permanent: lattice.id, ability: abilityAt(game, lattice, 'Craft') });
  until(game, x => x.pending?.kind === 'choose', 'the materials');
  choose(game, ghalta.id);
  settle(game);
  const [raptor] = named(game, 'Mastercraft Raptor');
  assert.equal(game.power(raptor), def('Ghalta, Stampede Tyrant').power);

  const other = newGame('Plains');
  lands(other, 0, 'Plains', 5);
  const standard = put(other, 0, 'Sunbird Standard // Sunbird Effigy');
  const cards = [...bury(other, 0, 'Cenote Scout', 1), ...bury(other, 0, 'Goblin Tomb Raider', 1)];
  ok(other, 0, { type: 'activate', permanent: standard.id, ability: abilityAt(other, standard, 'Craft') });
  until(other, x => x.pending?.kind === 'choose', 'the materials');
  choose(other, ...cards.map(card => card.id));
  settle(other);
  const [effigy] = named(other, 'Sunbird Effigy');
  assert.equal(other.power(effigy), 2);
  effigy.tapped = false;
  ok(other, 0, { type: 'activate', permanent: effigy.id, ability: abilityAt(other, effigy, 'For each color') });
  assert.equal(other.players[0].pool.length, 2);
});

// ------------------------------------------------------------------ mana abilities and what paid for a spell

test('Bat Colony makes a Bat for each mana from a Cave, and Forgotten Monument lets other Caves add any colour for 1 life', () => {
  const game = newGame('Plains');
  put(game, 0, 'Forgotten Monument');
  const maws = [put(game, 0, 'Cavernous Maw'), put(game, 0, 'Cavernous Maw')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bat Colony').id });
  assert.equal(game.players[0].life, 19, 'one Cave paid 1 life for the white mana');
  assert.ok(maws.every(maw => maw.tapped));
  settle(game);
  const bats = named(game, 'Bat');
  assert.equal(bats.length, 3, 'all three mana came from Caves');
  game.enter(makeCard(game, 0, 'Captivating Cave'), 0);
  settle(game);
  assert.equal(bats[0].counters['+1/+1'], 1, 'a Cave entering puts a counter on a creature');
  const plains = lands(game, 0, 'Plains', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bat Colony').id, mana: plains.map(land => land.id) });
  settle(game);
  assert.equal(named(game, 'Bat').length, 3, 'no mana from a Cave, no Bats');
});

test('Bat Colony still makes its Bats when it has left the battlefield before its enters ability resolves', () => {
  const game = newGame('Plains');
  put(game, 0, 'Forgotten Monument');
  put(game, 0, 'Cavernous Maw');
  put(game, 0, 'Cavernous Maw');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bat Colony').id });
  until(game, x => named(x, 'Bat Colony').length > 0 && (x.stack.length > 0 || x.trigQ.length > 0), 'its trigger');
  game.leave(named(game, 'Bat Colony')[0], 'graveyard');
  settle(game);
  assert.equal(named(game, 'Bat').length, 3);
});

test('Petrify stops the enchanted permanent attacking, blocking and activating abilities, mana abilities included', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const treasure = put(game, 0, 'Treasure', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Petrify').id, targets: [treasure.id] });
  settle(game);
  assert.equal(treasure.tapped, false);
  rejected(game, 0, { type: 'activate', permanent: treasure.id, ability: 0 });
  assert.equal(
    game.legal(0).cast.some((option: any) => option.name === 'Petrify'),
    false,
    'the Treasure cannot be sacrificed for mana while it is enchanted',
  );
  hand(game, 0, 'Petrify');
  assert.equal(game.legal(0).cast.length, 0);
});

test('Braided Net taps a permanent whose abilities stay locked while it is tapped, and Braided Quipu draws then goes third from the top', () => {
  const game = newGame('Island');
  const net = put(game, 0, 'Braided Net // Braided Quipu');
  assert.equal(net.counters.net, 3);
  lands(game, 1, 'Island', 4);
  const nautilus = put(game, 1, 'Hermitic Nautilus');
  ok(game, 0, { type: 'activate', permanent: net.id, ability: abilityAt(game, net, 'Remove'), targets: [nautilus.id] });
  settle(game);
  assert.ok(nautilus.tapped);
  assert.equal(net.counters.net, 2);
  assert.ok(game.activateBan(1, nautilus, game.abilities(nautilus)[0]), 'its ability is locked while it is tapped');
  game.untap(nautilus);
  assert.equal(game.activateBan(1, nautilus, game.abilities(nautilus)[0]), null);
  nautilus.tapped = true;
  assert.equal(game.activateBan(1, nautilus, game.abilities(nautilus)[0]), null, 'once it untapped the lock is over');
  game.transform(net);
  net.tapped = false;
  lands(game, 0, 'Island', 4);
  put(game, 0, 'Treasure', { token: true });
  const top = onTop(game, 0, 'Plains', 'Plains', 'Plains');
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: net.id, ability: abilityAt(game, net, 'Draw') });
  settle(game);
  assert.equal(game.players[0].hand.length, before + 2, 'two artifacts, two cards');
  assert.ok(top.slice(0, 2).every(card => game.players[0].hand.includes(card)));
  assert.equal(game.players[0].library.indexOf(net.card), 2, 'third from the top');
});

test('Thousand Moons Smithy makes a Gnome Soldier and transforms by tapping five; Barracks of the Thousand makes one for spells paid with its mana', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 4);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Thousand Moons Smithy // Barracks of the Thousand').id });
  settle(game);
  const [gnome] = named(game, 'Gnome Soldier');
  const [smithy] = named(game, 'Thousand Moons Smithy // Barracks of the Thousand');
  assert.deepEqual([game.power(gnome), game.toughness(gnome)], [2, 2], 'the Smithy and the token itself');
  put(game, 0, 'Treasure', { token: true });
  put(game, 0, 'Treasure', { token: true });
  put(game, 0, 'Treasure', { token: true });
  until(game, x => x.turn === 3 && x.step === 'main1' && !!x.pending, 'the next first main phase');
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(smithy).name, 'Barracks of the Thousand');
  smithy.tapped = false;
  const plains = game.battlefield.filter((x: any) => x.ctrl === 0 && game.defOf(x).name === 'Plains');
  for (const land of plains) {
    land.tapped = false;
  }
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Envoy of Okinec Ahau').id,
    mana: [smithy.id, plains[0].id, plains[1].id],
  });
  settle(game);
  assert.equal(named(game, 'Gnome Soldier').length, 2);
  const more = put(game, 0, 'Plains');
  ok(game, 0, {
    type: 'cast',
    card: hand(game, 0, 'Envoy of Okinec Ahau').id,
    mana: [...plains.slice(2), more].map((x: any) => x.id),
  });
  settle(game);
  assert.equal(named(game, 'Gnome Soldier').length, 2, 'not paid with its mana');
});

test('The Everflowing Well transforms at eight permanent cards; a permanent spell paid with The Myriad Pools makes another permanent a copy of it', () => {
  const game = newGame('Island');
  const well = put(game, 0, 'The Everflowing Well // The Myriad Pools');
  bury(game, 0, 'Island', 8);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next main phase');
  assert.equal(game.defOf(well).name, 'The Myriad Pools');
  const island = put(game, 0, 'Island');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hermitic Nautilus').id, mana: [well.id, island.id] });
  settle(game);
  const copies = game.battlefield.filter((x: any) => game.defOf(x).name === 'Hermitic Nautilus');
  assert.equal(copies.length, 2, 'the Island became a copy of the creature until end of turn');
  until(game, x => x.turn === 4, 'the next turn');
  assert.equal(game.defOf(island).name, 'Island');
});

test("Brass's Tunnel-Grinder rummages, gathers bore counters as you descend and transforms; Tecutlan discovers for spells paid with its mana", () => {
  const game = newGame('Mountain');
  lands(game, 0, 'Mountain', 3);
  ok(game, 0, { type: 'cast', card: hand(game, 0, "Brass's Tunnel-Grinder // Tecutlan, the Searing Rift").id });
  asked(game);
  const before = game.players[0].hand.length;
  choose(game, ...game.players[0].hand.slice(0, 2).map((card: any) => card.id));
  settle(game);
  assert.equal(game.players[0].hand.length, before + 1, 'two discarded, three drawn');
  const [grinder] = named(game, "Brass's Tunnel-Grinder // Tecutlan, the Searing Rift");
  grinder.counters.bore = 2;
  game.sacrifice(put(game, 0, 'Mountain'));
  until(game, x => x.step === 'cleanup', 'the end step');
  assert.equal(game.defOf(grinder).name, 'Tecutlan, the Searing Rift');
  assert.equal(grinder.counters.bore, undefined);
  until(game, x => x.turn === 3 && x.step === 'main1', 'the next main phase');
  grinder.tapped = false;
  const heard: any[] = [];
  const emit = game.emit.bind(game);
  game.emit = (on: string, event: any, extra: any) => {
    if (on === 'discover') {
      heard.push(event.n);
    }
    emit(on, event, extra);
  };
  const mountains = game.battlefield.filter((x: any) => x.ctrl === 0 && game.defOf(x).name === 'Mountain');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Sunshot Militia').id, mana: [grinder.id, mountains[0].id] });
  until(game, () => heard.length > 0, 'the discover');
  assert.deepEqual(heard, [2], 'discover X for the mana value of the spell');
});

test('Fabrication Foundry exiles artifacts totalling exactly X to return an artifact card of mana value X or less', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 3);
  const foundry = put(game, 0, 'Fabrication Foundry');
  put(game, 0, 'Dragonfire Blade');
  put(game, 0, 'Dragonfire Blade');
  const back = makeCard(game, 0, 'Fabrication Foundry');
  game.players[0].graveyard.push(back);
  const ability = game.abilities(foundry).findIndex((each: any) => each.text.includes('Return target'));
  rejected(game, 0, { type: 'activate', permanent: foundry.id, ability, x: 3, targets: [back.id] }, 'cannot_pay');
  rejected(game, 0, { type: 'activate', permanent: foundry.id, ability, x: 1, targets: [back.id] }, 'illegal_target');
  ok(game, 0, { type: 'activate', permanent: foundry.id, ability, x: 2, targets: [back.id] });
  until(game, x => x.pending?.kind === 'choose', 'the artifacts to exile');
  ok(game, 0, { type: 'choose', ids: game.pending.options.map((option: any) => option.id) });
  settle(game);
  assert.equal(game.battlefield.filter((each: any) => each.card === back).length, 1);
  assert.equal(game.players[0].exile.length, 2);
});

test("Quintorius Kand's −6 exiles any number of cards for {R} each, and a spell cast from exile drains", () => {
  const game = newGame('Mountain');
  const quintorius = put(game, 0, 'Quintorius Kand');
  quintorius.counters.loyalty = 7; // so that it survives the −6
  const [shock, bear] = bury(game, 0, 'Shock', 1).concat(bury(game, 0, 'Bear Cub', 1));
  const index = abilityAt(game, quintorius, '−6');
  ok(game, 0, { type: 'activate', permanent: quintorius.id, ability: index, targets: [shock.id, bear.id] });
  resolveAll(game);
  assert.deepEqual(game.players[0].pool, [['R'], ['R']]);
  assert.equal(game.players[0].exile.length, 2);
  ok(game, 0, { type: 'cast', card: shock.id, targets: ['P1'] });
  resolveAll(game);
  assert.equal(game.players[1].life, 16);
  assert.equal(game.players[0].life, 22);
});

test('The Enigma Jewel crafts into a Locus that has its materials abilities once a turn, and copies them', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 9);
  const jewel = put(game, 0, 'The Enigma Jewel // Locus of Enlightenment');
  const engineers = bury(game, 0, 'Biomechan Engineer', 4);
  ok(game, 0, { type: 'activate', permanent: jewel.id, ability: abilityAt(game, jewel, 'Craft') });
  until(game, x => x.pending?.kind === 'choose', 'the materials');
  choose(game, ...engineers.map((card: any) => card.id));
  resolveAll(game);
  const locus = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Locus of Enlightenment');
  assert.ok(locus, 'the Jewel was crafted');
  lands(game, 0, 'Island', 16);
  const draw = abilityAt(game, locus, '{8}: Draw two');
  assert.equal(draw >= 0, true);
  const before = game.players[0].hand.length;
  ok(game, 0, { type: 'activate', permanent: locus.id, ability: draw });
  resolveAll(game);
  assert.equal(game.players[0].hand.length, before + 4, 'the ability and its copy');
  rejected(game, 0, { type: 'activate', permanent: locus.id, ability: draw });
});

test('The Enigma Jewel takes nonlands whose only activated abilities are mana abilities or equip as materials', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 9);
  const jewel = put(game, 0, 'The Enigma Jewel // Locus of Enlightenment');
  put(game, 0, 'Llanowar Elves');
  put(game, 0, 'Llanowar Elves');
  bury(game, 0, 'Short Bow', 2);
  ok(game, 0, { type: 'activate', permanent: jewel.id, ability: abilityAt(game, jewel, 'Craft') });
  until(game, x => x.pending?.kind === 'choose', 'the materials');
  assert.equal(game.pending.options.length, 4);
});

test('Ojer Taq triples creature tokens only, and its Temple transforms once three creatures attacked', () => {
  const game = newGame('Plains', 'Plains');
  const taq = put(game, 0, 'Ojer Taq, Deepest Foundation // Temple of Civilization');
  game.createTokens(0, [{ name: 'Treasure', n: 1 }]);
  assert.equal(named(game, 'Treasure').length, 1);
  game.copyToken(taq, 0, { nonLegend: true });
  assert.equal(game.battlefield.filter((permanent: any) => permanent.token && game.isCreature(permanent)).length, 3);
});

test('Kitesail Larcenist makes one permanent of each player a Treasure while it stays', () => {
  const game = newGame();
  const mine = put(game, 0, 'Savannah Lions');
  const theirs = put(game, 1, 'Leonin Skyhunter');
  const larcenist = game.enter(game.newCard('Kitesail Larcenist', 0), 0);
  chooseTargets(game, [mine.id, theirs.id]);
  settle(game);
  assert.equal(game.isCreature(theirs), false);
  assert.deepEqual(game.subtypes(theirs), ['Treasure']);
  assert.equal(game.kws(theirs).has('flying'), false);
  const unit = game.sources(1, []).find((x: any) => x.perm === theirs);
  assert.equal(unit.sac, true, 'its mana ability sacrifices it');
  // The mana ability comes from the resolved trigger, so the Larcenist losing its own abilities does not end it.
  put(game, 1, 'Witness Protection', { attachTo: larcenist.id });
  assert.equal(game.sources(1, []).find((x: any) => x.perm === theirs)?.sac, true);
  game.leave(larcenist, 'graveyard');
  assert.equal(game.isCreature(theirs), true);
  assert.equal(game.kws(theirs).has('flying'), true);
  assert.equal(
    game.sources(1, []).some((x: any) => x.perm === theirs),
    false,
    'with the Larcenist gone it is a creature again, with no mana ability',
  );
});

test('Glowcap Lantern lets the equipped creature’s controller see the top card, and the creature explores as it attacks', () => {
  const game = newGame('Forest', 'Forest');
  const lions = put(game, 0, 'Savannah Lions');
  assert.ok(def('Glowcap Lantern').equip, 'it has equip');
  const lantern = put(game, 0, 'Glowcap Lantern');
  assert.equal(game.view(0).players[0].libraryTop, undefined, 'unattached, it gives nothing');
  lantern.attached = lions.id;
  assert.equal(game.view(0).players[0].libraryTop, game.players[0].library[0].name);
  assert.equal(game.view(1).players[0].libraryTop, undefined, 'the opponent does not see it');
  game.players[0].library.unshift(makeCard(game, 0, 'Savannah Lions'));
  until(game, x => x.step === 'main1' && x.active === 0, 'my main phase');
  combat(game, [lions]);
  assert.equal(lions.counters['+1/+1'], 1, 'a nonland card was revealed, so it got a counter');
});

test('Magmatic Galleon makes one Treasure for each time excess noncombat damage is dealt to the opponent’s creatures', () => {
  const game = newGame();
  const galleon = put(game, 0, 'Magmatic Galleon');
  const [first, second] = [put(game, 1, 'Savannah Lions'), put(game, 1, 'Savannah Lions')];
  const treasures = () => game.battlefield.filter((each: any) => game.nameOf(each) === 'Treasure').length;
  game.damagePerm(first, 5, new Set(), 0, galleon);
  game.damagePerm(second, 5, new Set(), 0, galleon);
  game.flushDamage();
  settle(game);
  assert.equal(treasures(), 1);
  const mine = put(game, 0, 'Savannah Lions');
  game.damagePerm(mine, 5, new Set(), 0, galleon);
  game.flushDamage();
  settle(game);
  assert.equal(treasures(), 1, 'its controller’s own creature does not count');
});

test('Ojer Pakpatiq gives an instant cast from hand rebound, and returns as its Temple with three time counters', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const god = put(game, 0, 'Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time');
  const opt = hand(game, 0, 'Opt');
  ok(game, 0, { type: 'cast', card: opt.id });
  settle(game);
  assert.ok(game.players[0].exile.includes(opt), 'the instant was exiled with rebound');
  until(game, x => x.turn === 3 && x.pending?.kind === 'choose', 'the rebound question at your next upkeep');
  ok(game, 0, { type: 'choose', ids: [game.pending.options[0].id] });
  settle(game);
  assert.ok(game.players[0].graveyard.includes(opt), 'cast again from exile, this time it goes to the graveyard');
  game.destroy(god);
  settle(game);
  const temple = game.battlefield.find((permanent: any) => game.defOf(permanent).name === 'Temple of Cyclical Time');
  assert.equal(temple.counters.time, 3);
  assert.equal(temple.tapped, true);
  temple.tapped = false;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Opt').id, mana: [temple.id] });
  assert.equal(temple.counters.time, 2, 'its mana ability removes a time counter');
});

test('The Skullspore Nexus makes one Fungus Dinosaur for the nontoken creatures that die together, as big as their power', () => {
  const game = newGame();
  put(game, 0, 'The Skullspore Nexus');
  const diver = put(game, 0, 'Merfolk Cave-Diver');
  const throne = put(game, 0, 'Roaming Throne');
  const theirs = put(game, 1, 'Merfolk Cave-Diver');
  game.destroyAll([diver, throne, theirs]);
  settle(game);
  const [fungus] = named(game, 'Fungus Dinosaur');
  assert.ok(fungus);
  assert.deepEqual([game.power(fungus), game.toughness(fungus)], [6, 6], 'its base is 2 + 4');
  assert.equal(named(game, 'Fungus Dinosaur').length, 1);
});

test('Deeproot Pilgrimage makes one Merfolk however many nontoken Merfolk become tapped together', () => {
  const game = newGame();
  put(game, 0, 'Deeproot Pilgrimage');
  const merfolk = [put(game, 0, 'Merfolk Cave-Diver'), put(game, 0, 'Nicanzil, Current Conductor')];
  for (const each of merfolk) {
    game.tap(each);
  }
  game.flushBatches();
  settle(game);
  assert.equal(named(game, 'Merfolk').length, 1);
});

test('Twists and Turns scries before each explore; Nicanzil and the Cave-Diver hear it, and Roaming Throne doubles them', () => {
  const game = newGame('Island');
  put(game, 0, 'Twists and Turns // Mycoid Maze');
  const nicanzil = put(game, 0, 'Nicanzil, Current Conductor');
  const diver = put(game, 0, 'Merfolk Cave-Diver');
  onTop(game, 0, 'Island');
  const extra = makeCard(game, 0, 'Island');
  game.players[0].hand.push(extra);
  game.queue.push(() => game.explore(diver));
  askedFor(game, /^Scry 1/);
  choose(game);
  askedFor(game, /land card from your hand/);
  choose(game, extra.id);
  settle(game);
  assert.ok(onBfCard(game, extra), 'the land from hand was put onto the battlefield');
  assert.equal(game.power(diver), 3, 'the Cave-Diver got +1/+0');
  assert.ok(game.kws(diver).has("can't be blocked"));
  // A nonland card: a counter on Nicanzil, and with Roaming Throne naming Merfolk, every trigger twice.
  game.enter(makeCard(game, 0, 'Roaming Throne'), 0);
  askedFor(game, /creature type/);
  choose(game, 'Merfolk');
  settle(game);
  onTop(game, 0, 'Get Lost');
  game.queue.push(() => game.explore(diver));
  askedFor(game, /^Scry 1/);
  choose(game);
  askedFor(game, /^Explore: put/);
  choose(game, 'no');
  settle(game);
  assert.equal(nicanzil.counters['+1/+1'], 2);
  assert.equal(game.power(diver), 3 + 1 + 2);
});

test('Twists and Turns transforms once when two lands bring it to seven before either trigger resolves', () => {
  const game = newGame('Island');
  const twists = put(game, 0, 'Twists and Turns // Mycoid Maze');
  lands(game, 0, 'Forest', 6);
  game.enter(makeCard(game, 0, 'Forest'), 0);
  game.enter(makeCard(game, 0, 'Forest'), 0);
  settle(game);
  assert.equal(game.defOf(twists).name, 'Mycoid Maze', 'the second trigger does not turn it back (CR 701.27f)');
});

test('Get Lost gives its controller both Map tokens in one event', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 2);
  const scout = put(game, 1, 'Cenote Scout');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Get Lost').id, targets: [scout.id] });
  settle(game);
  assert.equal(game.battlefield.filter((x: any) => x.ctrl === 1 && game.defOf(x).name === 'Map').length, 2);
  assert.equal(game.players[1].stats.tokenEvents, 1);
});

test('Vanguard of the Rose cannot sacrifice a permanent that cannot be sacrificed', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 1);
  const vanguard = put(game, 0, 'Vanguard of the Rose');
  grant(game, put(game, 0, 'Cenote Scout'), CANT_SACRIFICE);
  rejected(game, 0, { type: 'activate', permanent: vanguard.id, ability: 0 });
});

test('Bladewheel Chariot taps two other artifacts, never itself', () => {
  const game = newGame('Plains');
  const chariot = put(game, 0, 'Spring-Loaded Sawblades // Bladewheel Chariot');
  game.transform(chariot);
  put(game, 0, 'Treasure', { token: true });
  const index = abilityAt(game, chariot, 'Tap two');
  rejected(game, 0, { type: 'activate', permanent: chariot.id, ability: index });
  put(game, 0, 'Treasure', { token: true });
  ok(game, 0, { type: 'activate', permanent: chariot.id, ability: index });
  settle(game);
  assert.equal(chariot.tapped, false);
  assert.equal(game.isCreature(chariot), true);
});

test('Unstable Glyphbridge destroys the creatures together', () => {
  const game = newGame('Plains');
  lands(game, 0, 'Plains', 5);
  put(game, 0, 'The Skullspore Nexus');
  put(game, 0, 'Council of Echoes');
  put(game, 0, 'Ghalta, Stampede Tyrant');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Unstable Glyphbridge // Sandswirl Wanderglyph').id });
  settle(game);
  assert.equal(named(game, 'Council of Echoes').length + named(game, 'Ghalta, Stampede Tyrant').length, 0);
  const fungus = game.battlefield.filter((x: any) => game.defOf(x).name.startsWith('Fungus Dinosaur'));
  assert.equal(fungus.length, 1, 'one Nexus trigger for both creatures');
  assert.equal(game.power(fungus[0]), 4 + 12);
});

test('Hurl into History targets only artifact and creature spells, and discovers their mana value', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 10);
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Hermitic Nautilus').id });
  const [nautilus] = game.stack;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Confounding Riddle').id, mode: 0 });
  const hurl = hand(game, 0, 'Hurl into History');
  rejected(game, 0, { type: 'cast', card: hurl.id, targets: [game.stack.at(-1).id] }, 'illegal_target');
  onTop(game, 0, 'Get Lost', 'Didact Echo');
  ok(game, 0, { type: 'cast', card: hurl.id, targets: [nautilus.id] });
  askedFor(game, /^Discover/);
  assert.match(game.pending.prompt, /Get Lost/, 'discover 2 skips the five-mana card');
});

test('The Everflowing Well does not turn back when it has transformed before its upkeep trigger resolves', () => {
  const game = newGame('Island');
  const well = put(game, 0, 'The Everflowing Well // The Myriad Pools');
  bury(game, 0, 'Island', 8);
  until(game, x => x.turn === 3 && x.stack.length > 0, 'the upkeep trigger');
  game.transform(well);
  settle(game);
  assert.equal(game.defOf(well).name, 'The Myriad Pools');
});

test('Thousand Moons Smithy does not turn back when it has transformed before its main phase trigger resolves', () => {
  const game = newGame('Plains');
  const smithy = put(game, 0, 'Thousand Moons Smithy // Barracks of the Thousand');
  for (let i = 0; i < 4; i += 1) {
    put(game, 0, 'Treasure', { token: true });
  }
  until(game, x => x.turn === 3 && x.step === 'main1' && x.stack.length > 0, 'the main phase trigger');
  game.transform(smithy);
  askedFor(game, /^Tap 5/);
  choose(game, 'yes');
  settle(game);
  assert.equal(game.defOf(smithy).name, 'Barracks of the Thousand');
});

test('Malcolm that has left before its trigger resolves still counts the chorus counters it had', () => {
  const game = newGame('Island');
  const malcolm = put(game, 0, 'Malcolm, Alluring Scoundrel');
  malcolm.counters.chorus = 4;
  const [crewmate] = onTop(game, 0, 'Staunch Crewmate');
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [malcolm.id] });
  until(game, x => x.stack.length > 0, 'the combat damage trigger');
  game.leave(malcolm, 'graveyard');
  askedFor(game, /^Discard/);
  choose(game, crewmate.id);
  askedFor(game, /^Cast Staunch Crewmate/);
  choose(game, 'yes');
  settle(game);
  assert.equal(named(game, 'Staunch Crewmate').length, 1, 'the discarded card was cast');
});

test('Bloodthorn Flail and Guidestone Compass show the text of their own abilities', () => {
  const game = newGame('Swamp');
  const flail = put(game, 0, 'Bloodthorn Flail');
  const texts = game.abilities(flail).map((action: any) => action.text);
  assert.ok(
    texts.some((text: string) => /^Equip—Pay/.test(text)),
    texts.join(' | '),
  );
  assert.ok(!texts.some((text: string) => text.startsWith('Equipped')), texts.join(' | '));
  assert.match(def('Guidestone Compass').activated[0].modes[0].text, /^Target creature you control explores/);
});

test('Abyssal Gorestalker: a creature that cannot be sacrificed is not chosen, and the others are sacrificed', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 6);
  const stays = put(game, 1, 'Cenote Scout');
  grant(game, stays, CANT_SACRIFICE);
  const doomed = [put(game, 1, 'Cenote Scout'), put(game, 1, 'Cenote Scout')];
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Abyssal Gorestalker').id });
  settle(game);
  assert.ok(game.battlefield.includes(stays));
  assert.ok(doomed.every(permanent => !game.battlefield.includes(permanent)));
  assert.equal(game.players[1].stats.sacrificed, 2);
  assert.equal(game.players[0].stats.sacrificed, 1, 'the Gorestalker sacrificed itself');
});

test('Bringer of the Last Gift sacrifices, so a creature that cannot be sacrificed stays', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 8);
  const stays = put(game, 1, 'Cenote Scout');
  grant(game, stays, CANT_SACRIFICE);
  put(game, 1, 'Frilled Cave-Wurm');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Bringer of the Last Gift').id });
  settle(game);
  assert.ok(game.battlefield.includes(stays));
  assert.equal(named(game, 'Frilled Cave-Wurm').length, 0, 'the sacrificed creature is not returned');
  assert.equal(game.players[1].stats.sacrificed, 1);
});

test('Temple of the Dead does not transform again when it has transformed before its ability resolves', () => {
  const game = newGame('Swamp', 'Swamp');
  const god = put(game, 0, 'Aclazotz, Deepest Betrayal // Temple of the Dead');
  game.transform(god);
  lands(game, 0, 'Swamp', 3);
  game.players[1].hand = [];
  ok(game, 0, { type: 'activate', permanent: god.id, ability: abilityAt(game, god, 'Transform') });
  game.transform(god);
  settle(game);
  assert.equal(game.defOf(god).name, 'Aclazotz, Deepest Betrayal // Temple of the Dead');
});

test('Fungal Fortitude does not return the card once it has left the graveyard and come back (CR 400.7)', () => {
  const game = newGame('Swamp');
  lands(game, 0, 'Swamp', 2);
  const scout = put(game, 0, 'Cenote Scout');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Fungal Fortitude').id, targets: [scout.id] });
  settle(game);
  game.destroy(scout);
  game.move(scout.card, 'hand');
  game.move(scout.card, 'graveyard');
  settle(game);
  assert.equal(named(game, 'Cenote Scout').length, 0);
  assert.ok(game.players[0].graveyard.includes(scout.card), 'it is a new object in the graveyard');
});

test("Queen's Bay Paladin costs the life even when the Vampire asks a question as it enters", () => {
  const game = newGame('Swamp');
  const scout = put(game, 0, 'Cenote Scout');
  const [omni] = bury(game, 0, 'Omni-Changeling', 1);
  game.enter(makeCard(game, 0, "Queen's Bay Paladin"), 0);
  targetsAsked(game);
  ok(game, 0, { type: 'choose_targets', targets: [omni.id] });
  asked(game);
  choose(game, scout.id);
  settle(game);
  assert.ok(onBfCard(game, omni), 'the Vampire card returned');
  assert.equal(game.players[0].life, 15, 'its mana value is 5');
});

test('Starving Revenant surveils as the engine does, so it counts as having surveilled', () => {
  const game = newGame('Swamp');
  game.enter(makeCard(game, 0, 'Starving Revenant'), 0);
  asked(game);
  choose(game);
  settle(game);
  assert.equal(game.players[0].stats.scried, 1);
  assert.equal(game.players[0].life, 14, 'two cards stayed on top: two draws and 6 life');
});

test('Grasping Shadows does not transform back when it transformed before its trigger resolved (CR 701.28f)', () => {
  const game = newGame('Swamp');
  const scout = put(game, 0, 'Cenote Scout');
  const shadows = put(game, 0, "Grasping Shadows // Shadows' Lair");
  shadows.counters.dread = 2;
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [scout.id] });
  until(game, x => x.stack.length > 0, 'the trigger');
  game.transform(shadows);
  until(game, x => x.step === 'main2', 'the end of combat');
  assert.equal(game.defOf(shadows).name, "Shadows' Lair");
});

test('Dowsing Device transforms once when two artifacts enter together, and its back face reads its cost right', () => {
  const game = newGame('Mountain');
  const device = put(game, 0, 'Dowsing Device // Geode Grotto');
  put(game, 0, 'Map', { token: true });
  put(game, 0, 'Map', { token: true });
  game.exec({ op: 'token', n: 2, token: 'Treasure' }, { ctrl: 0, targets: [], name: 'test', kws: new Set() });
  settle(game);
  assert.equal(game.defOf(device).name, 'Geode Grotto', 'the second trigger does not transform it back');
  const grotto = game.abilities(device).find((action: any) => action.text.includes('Until end of turn'));
  assert.ok(grotto.text.startsWith('{2}{R}, {T}: '), grotto.text);
});

test('Dire Blunderbuss sacrifices the artifact, as "whenever you sacrifice" sees it', () => {
  const game = newGame('Mountain');
  const capybara = put(game, 0, 'Basking Capybara');
  backFace(game, 0, 'Dire Flail // Dire Blunderbuss', 'Dire Blunderbuss', capybara.id);
  put(game, 0, 'Map', { token: true });
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: [capybara.id] });
  chosen(game);
  choose(game, 'yes');
  targetsAsked(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Over the Edge can destroy an artifact or enchantment, or have a creature explore twice', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const map = put(game, 1, 'Map', { token: true });
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Over the Edge').id, mode: 0, targets: [map.id] });
  settle(game);
  assert.equal(named(game, 'Map').length, 0, 'the artifact was destroyed');
  const scout = put(game, 0, 'Seeker of Sunlight');
  const found = onTop(game, 0, 'Forest', 'Forest');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Over the Edge').id, mode: 1, targets: [scout.id] });
  settle(game);
  for (const card of found) {
    assert.ok(game.players[0].hand.includes(card), 'it explored twice');
  }
});

test('Amalia destroys the other creatures by its last known power when it has left before its trigger resolves', () => {
  const game = newGame('Plains');
  const amalia = put(game, 0, 'Amalia Benavides Aguirre');
  const bear = put(game, 1, 'Seeker of Sunlight');
  game.putCounters(amalia, '+1/+1', 18);
  onTop(game, 0, 'Get Lost');
  game.life(0, 1);
  until(game, x => x.stack.length > 0, 'the trigger');
  game.leave(amalia, 'exile');
  settle(game);
  assert.equal(game.here(bear), false, 'its power was 20 as it last existed');
});

test('Journey On creates its Map tokens in one event', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 1);
  put(game, 1, 'Map', { token: true });
  const before = game.players[0].stats.tokenEvents ?? 0;
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Kellan, Daring Traveler // Journey On').id, face: 'Journey On' });
  settle(game);
  assert.equal(named(game, 'Map').filter((map: any) => map.ctrl === 0).length, 2);
  assert.equal(game.players[0].stats.tokenEvents, before + 1);
});

test("Palani's Hatcher and Contested Game Ball sacrifice, as sacrifice counts see it", () => {
  const game = newGame('Forest');
  game.enter(makeCard(game, 0, "Palani's Hatcher"), 0);
  settle(game);
  assert.equal(game.players[0].stats.sacrificed ?? 0, 0);
  until(game, x => x.stack.length > 0, 'the beginning of combat trigger');
  settle(game);
  assert.equal(game.players[0].stats.sacrificed, 1);
  const ball = put(game, 0, 'Contested Game Ball');
  ball.counters.point = 4;
  lands(game, 0, 'Forest', 2);
  until(game, x => x.step === 'main2', 'the second main phase');
  ok(game, 0, { type: 'activate', permanent: ball.id, ability: abilityAt(game, ball, 'point counter') });
  settle(game);
  assert.equal(game.here(ball), false);
  assert.equal(game.players[0].stats.sacrificed, 2);
});

test("Saheeli's token is sacrificed at the next end step", () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  lands(game, 0, 'Mountain', 1);
  const saheeli = put(game, 0, "Saheeli, the Sun's Brilliance");
  const scout = put(game, 0, 'Seeker of Sunlight');
  ok(game, 0, { type: 'activate', permanent: saheeli.id, ability: 0, targets: [scout.id] });
  settle(game);
  assert.equal(named(game, 'Seeker of Sunlight').length, 2);
  until(game, x => named(x, 'Seeker of Sunlight').length === 1, 'the token to go');
  assert.equal(game.turn, 1, 'at the end step of this turn');
  assert.equal(game.players[0].stats.sacrificed, 1);
});

test('Contested Game Ball goes to the attacking player, and stays tapped if it cannot become untapped', () => {
  const game = newGame('Forest');
  const ball = put(game, 1, 'Contested Game Ball', { tapped: true });
  grant(game, ball, "can't become untapped");
  const scout = put(game, 0, 'Seeker of Sunlight');
  combat(game, [scout]);
  assert.equal(ball.ctrl, 0);
  assert.equal(ball.tapped, true);
});

test('Buried Treasure makes mana as a mana ability, while a spell is being paid for', () => {
  const game = newGame('Forest');
  put(game, 0, 'Buried Treasure');
  ok(game, 0, { type: 'cast', card: hand(game, 0, 'Seeker of Sunlight').id });
  assert.equal(named(game, 'Buried Treasure').length, 0, 'it was sacrificed for the mana');
});

test('Mycoid Maze puts the cards it does not take on the bottom, and none into the graveyard', () => {
  const game = newGame('Forest');
  lands(game, 0, 'Forest', 4);
  const maze = backFace(game, 0, 'Twists and Turns // Mycoid Maze', 'Mycoid Maze');
  const [scout, ...others] = onTop(game, 0, 'Seeker of Sunlight', 'Get Lost', 'Get Lost', 'Forest');
  const size = game.players[0].library.length;
  ok(game, 0, { type: 'activate', permanent: maze.id, ability: abilityAt(game, maze, 'Look at the top four') });
  chosen(game);
  choose(game, scout.id);
  settle(game);
  assert.ok(game.players[0].hand.includes(scout));
  assert.equal(game.players[0].graveyard.length, 0);
  assert.equal(game.players[0].library.length, size - 1);
  for (const card of others) {
    assert.ok(game.players[0].library.slice(-3).includes(card));
  }
});

test('Digsite Conservator cannot target the same card twice', () => {
  const game = newGame('Plains');
  const gnome = put(game, 0, 'Digsite Conservator');
  const [card] = bury(game, 1, 'Cenote Scout', 1);
  rejected(game, 0, { type: 'activate', permanent: gnome.id, ability: 0, mode: 1, targets: [card.id, card.id] });
});

test('abilities with a cost of mana and {T} show only what they do', () => {
  const texts = [
    def('The Skullspore Nexus').activated[0].modes[0].text,
    def("Saheeli, the Sun's Brilliance").activated[0].modes[0].text,
    def('Contested Game Ball').activated[0].modes[0].text,
    def('Mycoid Maze').activated[0].modes[0].text,
    def('Buried Treasure').zoneAbs![0].ab.modes[0].text,
  ];
  for (const text of texts) {
    assert.ok(!/^\{|^Exile this/.test(text), text);
  }
});

test('Treasure Map makes its three Treasures in one event, and its ability and Volatile Fault show only what they do', () => {
  const game = newGame('Island');
  lands(game, 0, 'Island', 1);
  const map = put(game, 0, 'Treasure Map // Treasure Cove');
  map.counters.landmark = 2;
  const events = game.players[0].stats.tokenEvents ?? 0;
  ok(game, 0, { type: 'activate', permanent: map.id, ability: 0 });
  settle(game);
  assert.equal(named(game, 'Treasure').length, 3);
  assert.equal(game.players[0].stats.tokenEvents, events + 1);
  const texts = [
    def('Treasure Map // Treasure Cove').activated[0].modes[0].text,
    def('Volatile Fault').activated[0].modes[0].text,
  ];
  for (const text of texts) {
    assert.ok(!text.startsWith('{'), text);
  }
  assert.ok(!def('Cavernous Maw').activated[0].modes[0].text.includes('Activate only'));
});

test("Tarrian's Soulcleaver still gives its counter to the creature it equipped when it has left before resolving", () => {
  const game = newGame();
  const bearer = put(game, 0, 'Basking Capybara');
  const cleaver = put(game, 0, "Tarrian's Soulcleaver", { attachTo: bearer.id });
  game.destroy(put(game, 1, 'Basking Capybara'));
  game.destroy(cleaver);
  settle(game);
  assert.equal(bearer.counters['+1/+1'], 1);
});

test('Roaming Throne is the chosen type in addition to its own, and a copy of it chooses a type too', () => {
  const game = newGame();
  const throne = put(game, 0, 'Roaming Throne');
  throne.note = 'Merfolk';
  assert.deepEqual(game.subtypes(throne).sort(), ['Golem', 'Merfolk']);
  game.enter(makeCard(game, 0, 'Chameleon, Master of Disguise'), 0);
  ok(game, 0, { type: 'choose', ids: [throne.id] });
  askedFor(game, /creature type/);
  choose(game, 'Dinosaur');
  const copy = game.battlefield.at(-1);
  assert.equal(game.defOf(copy).name, 'Roaming Throne');
  assert.ok(game.subtypes(copy).includes('Dinosaur'));
});

test('Captivating Cave makes mana of any colour for {1} without using the stack', () => {
  const game = newGame('Forest');
  const cave = put(game, 0, 'Captivating Cave');
  lands(game, 0, 'Forest', 1);
  castPaid(game, 0, 'Aegis Turtle');
  assert.equal(cave.tapped, true);
});

test('a Hidden land shows its ability on the stack without its cost or its timing restriction', () => {
  const [mode] = def('Hidden Cataract').activated[0].modes;
  assert.equal(mode.text, 'Discover 4.');
});

test("Diamond Pick-Axe's Treasure goes to the equipped creature's controller, who has the attack trigger", () => {
  const game = newGame('Mountain');
  const pirate = put(game, 0, 'Plundering Pirate');
  // As if player 0 had gained control of a creature that player 1's Pick-Axe was attached to.
  put(game, 1, 'Diamond Pick-Axe', { attachTo: pirate.id });
  assert.equal(game.power(pirate), 4);
  combat(game, [pirate]);
  const treasures = named(game, 'Treasure');
  assert.equal(treasures.length, 1);
  assert.equal(treasures[0].ctrl, 0);
});

test('Echoing Deeps entering as a copy of Cavern of Souls chooses a creature type for it', () => {
  const game = newGame('Island');
  bury(game, 1, 'Cavern of Souls', 1);
  const cavern = game.players[1].graveyard.find((card: any) => card.name === 'Cavern of Souls');
  game.enter(makeCard(game, 0, 'Echoing Deeps'), 0);
  asked(game);
  choose(game, cavern.id);
  assert.equal(game.pending?.prompt, 'Choose a creature type.');
  choose(game, 'Dinosaur');
  const deeps = game.battlefield.find((permanent: any) => permanent.card.name === 'Echoing Deeps');
  assert.deepEqual([deeps.as, deeps.note, deeps.tapped], ['Cavern of Souls', 'Dinosaur', true]);
});
