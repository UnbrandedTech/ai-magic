---
title: How to build a card
---

# How to build a card

This guide tells you how to add a card of your own to the engine.
It gives you the procedure first and the reference tables after it.

The wording of this guide follows ASD-STE100, Simplified Technical English.
The sentences are short, each word has one meaning, and each instruction tells you to do one thing.

The cards in this guide are examples that we made for the guide.
[test/guide.test.ts](../test/guide.test.ts) contains all the example code, and the test suite runs it.
If the engine changes, that test fails before this guide becomes incorrect.

## 1. Terms

| Term | Meaning |
| --- | --- |
| Card data | The name, cost, type line, and rules text of a card. It has the same fields as Scryfall card data. |
| Compiler | The code in `src/cards.ts` that reads card data and makes a card definition. |
| Card definition | The object that the engine plays. Its type is `CardDef`. |
| Supported | A card is supported when the engine can do all the lines of its rules text. |
| Set file | A file in `src/sets/`. It finishes the cards that the compiler could not read fully. |
| Mode | One thing that a spell or an ability can do: its text, its targets, and its effects. |
| Effect | One step of a mode, for example "draw a card". |
| Hook | A function on a card definition that the engine calls at a specified time. |
| Shared helper | A function in `src/sets/shared/`. All set files import these functions from `src/sets/shared/index.ts`. |
| Permanent | An object on the battlefield. A card in a different zone is a card, not a permanent. |
| Player index | The number of a player: `0` or `1`. |

## 2. How the engine makes a card

1. The engine reads the card data of a set from `data/<set code>.json`.
2. The compiler reads each line of the rules text of each card.
3. If the compiler knows all the lines, it marks the card as supported.
4. If the compiler does not know a line, it records that line in `unsupported`.
5. The set file runs. It finishes each card that is not supported.

A player gets only supported cards in a booster.
Thus an incomplete card cannot go into a game by accident.

## 3. Procedure: add a card

### Step 1. Write the card data

Write one object for each card.
Use the field names in this table.

| Field | Necessary | Content |
| --- | --- | --- |
| `name` | Yes | The name of the card. No two cards can have the same name. |
| `layout` | Yes | `'normal'` for a card with one face. |
| `type_line` | Yes | The type line, for example `'Creature — Insect'`. Use the long dash between types and subtypes. |
| `oracle_text` | Yes | The rules text. Put `\n` between lines. |
| `mana_cost` | For a spell | The cost in symbols, for example `'{1}{W}'`. |
| `cmc` | For a spell | The mana value as a number. |
| `colors` | For a colored card | A list of letters from `W`, `U`, `B`, `R`, `G`. |
| `power`, `toughness` | For a creature | Each is a string, for example `'2'`. |
| `rarity` | For a booster | `'common'`, `'uncommon'`, `'rare'`, or `'mythic'`. |
| `legalities` | For constructed play | For example `{ standard: 'legal' }`. |

This is the data for two of the example cards.

```ts
const CARDS = [
  {
    layout: 'normal',
    rarity: 'common',
    name: 'Lantern Moth',
    mana_cost: '{1}{W}',
    cmc: 2,
    colors: ['W'],
    type_line: 'Creature — Insect',
    power: '2',
    toughness: '2',
    oracle_text: 'Flying\nWhen this creature enters, you gain 2 life.',
  },
  {
    layout: 'normal',
    rarity: 'common',
    name: 'Tally Keeper',
    mana_cost: '{2}{B}',
    cmc: 3,
    colors: ['B'],
    type_line: 'Creature — Human Cleric',
    power: '2',
    toughness: '2',
    oracle_text: 'When this creature enters, draw a card for each creature that died this turn.',
  },
];
```

Write the rules text with the words that printed cards use.
The compiler knows many of those sentences, and it can then do more of the work for you.

To give the data to the compiler in a test, call `addCards`.
The first argument is a set code of three letters that no other set uses.

```ts
import { addCards } from '../src/cards.ts';

addCards('gde', { cards: CARDS, tokens: {} });
```

Section 6 tells you how to put the data in a set of its own.

### Step 2. Find what the compiler read

Get the card definition with `def`.
Read its `supported` field and its `unsupported` field.

```ts
import { def } from '../src/cards.ts';

def('Lantern Moth').supported; // true
def('Tally Keeper').supported; // false
def('Tally Keeper').unsupported; // 'When ~ enters, draw a card for each creature that died this turn.'
```

Lantern Moth is complete, because the compiler knows its two lines.
Tally Keeper is not complete, and `unsupported` gives you the line that the compiler did not know.
When the compiler does not know more than one line, `unsupported` gives all of them with ` | ` between them.

In `unsupported`, the symbol `~` is the card.
The compiler puts `~` where the text has the name of the card or words such as "this creature".

### Step 3. Finish the card

Call `defineCard` with the name of the card and a function.
The function gets the card definition, and it adds the parts that are not there.
After the function, `defineCard` marks the card as supported.

```ts
import { creaturesDied, defineCard, fn, makeMode, onEtb, row } from '../src/sets/shared/index.ts';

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
```

Each part of this example has one function.

- `onEtb` adds a triggered ability for "when this permanent enters".
- `makeMode` makes the mode from its text, its targets, and its effects.
- `row(cardDef, 'enters')` gets the line of the rules text that contains the word "enters".
- `[]` is the list of targets. This ability has no targets.
- `fn` makes an effect from a function. The function gets the game and the context of the ability.
- `creaturesDied(game)` gives the number of creatures that died this turn.

Add only the lines that `unsupported` gave you.
The compiler made the other lines, and the card definition contains them.

### Step 4. Do a test of the card

Write a test that plays the card.
The functions in `test/rules/harness.ts` make a game and put cards in it.

```ts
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
```

| Function | What it does |
| --- | --- |
| `newGame(land0, land1)` | Makes a game for two players in the first main phase of turn 1. Each library contains only that basic land. |
| `put(game, playerIndex, name)` | Puts a permanent on the battlefield. Its "enters" abilities do not trigger. |
| `lands(game, playerIndex, name, n)` | Puts `n` lands on the battlefield. |
| `hand(game, playerIndex, name)` | Puts a card in the hand of a player and gives you the card. |
| `ok(game, playerIndex, action)` | Sends an action and fails the test if the engine refuses it. |
| `rejected(game, playerIndex, action)` | Sends an action and fails the test if the engine accepts it. |
| `until(game, done, what)` | Passes priority and gives the smallest answers until `done(game)` is true. |
| `chooseTargets(game, targets)` | Goes to the next question about targets and gives these targets. |
| `chooseIds(game, ids)` | Goes to the next question with options and chooses these options. |

The example uses a local function, `settle`.
It continues until the stack is empty and no question is open.

```ts
const settle = (game: any) => until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
```

### Step 5. Run the checks

1. Run the test file of your card.

   ```bash
   node --test test/guide.test.ts
   ```

2. Run all the tests. This takes approximately one minute.

   ```bash
   npm test
   ```

3. Run the format, lint, and type checks.

   ```bash
   npm run lint
   ```

Do not run `npm test` two times at the same moment, because the tests use the same log folder.

## 4. The parts of a card definition

### 4.1 Text of a line

A mode shows its text to the players.
Get that text from the card data, and do not write it again in the set file.
For printed cards this is a rule: their text does not go into this repository.

| Helper | Result |
| --- | --- |
| `clean(cardDef)` | All the rules text as the compiler reads it: no reminder text, and `~` for the card. |
| `row(cardDef, words)` | The first line that contains `words`. `words` can also be a regular expression. |
| `rest(line)` | The part of a line after its condition or its cost. This is the text after the first `, ` or `: `. |
| `bullets(cardDef)` | The lines that start with a bullet, without the bullets. |

If no line contains the words, `row` stops with the error `<card name>: no line with <words>`.
The words are those of the text after the compiler put `~` in it.
Thus you look for `'~ deals'` and not for `'Ember Volley deals'`.

### 4.2 Modes

| Helper | Use |
| --- | --- |
| `makeMode(text, targets, ...effects)` | Makes a mode from its three parts. |
| `scripted(text)` | Asks the compiler to make a mode from a sentence. It stops with an error if the compiler cannot. |
| `effectsOf(text)` | Does the same as `scripted` and gives only the effects. |
| `spell(cardDef, ...modes)` | Sets the modes of an instant or a sorcery. |
| `whole(cardDef, targets, ...effects)` | Makes one mode from all the text of an instant or a sorcery. |

`scripted` saves work when the compiler knows the effect but not the condition before it.
The example card Dawn Lancer has such a line.
The compiler does not know the condition, but it knows "target creature gets +2/+2 until end of turn".

```ts
defineCard('Dawn Lancer', cardDef => {
  const line = row(cardDef, 'attacks');
  onAttacks(
    cardDef,
    { ...scripted(line.slice(line.indexOf('target'))), text: line },
    { when: (game, self, event) => event.perm === self && lifeGained(game, self.ctrl) > 0 },
  );
});
```

To see what the compiler makes from a sentence, print the result of `scripted`.

```ts
scripted('Destroy target creature.');
// targets: [{ zone: 'bf', filter: { types: ['creature'] }, optional: false }]
// effects: [{ op: 'destroy', t: 0 }]
```

### 4.3 Targets

Each entry in the list of targets is one target that the player chooses.
The shared helpers in `src/sets/shared/targets.ts` make these entries.

| Helper | Target |
| --- | --- |
| `battlefield('creature you control')` | A permanent. The words are those of a printed card: types, "you control", "an opponent controls", "other", "nonland". |
| `OPP` | An opponent. |
| `graveyardTarget(...)` | A card in a graveyard that passes a test. |
| `pickOf(...)` | A permanent that passes a test that the words cannot say. |
| `onStack(description, test)` | A spell or an ability on the stack. |
| `anyNumber(spec, max)` | "Any number of target ...": `max` targets that are not necessary and that must be different. |

Set `optional: true` for "up to one target".
Do this with the second argument of `battlefield`: `battlefield('creature', { optional: true })`.

An effect points to a target with `t`.
`t: 0` is the first target in the list, and `t: 1` is the second target.

### 4.4 Effects from the effect list

An effect is an object with an `op` field.
The engine does the effects of a mode in sequence when the spell or the ability resolves.

| Effect | What it does |
| --- | --- |
| `{ op: 'draw', n: 1 }` | The controller draws one card. |
| `{ op: 'life', n: 2 }` | The controller gains 2 life. A negative number makes the controller lose life. |
| `{ op: 'life', n: -3, each: 'opp' }` | Each opponent loses 3 life. |
| `{ op: 'damage', n: 3, t: 0 }` | The source deals 3 damage to the first target. |
| `{ op: 'destroy', t: 0 }` | Destroys the first target. |
| `{ op: 'exile', t: 0 }` | Exiles the first target. |
| `{ op: 'pump', t: 0, p: 2, tt: 2, kws: [] }` | The first target gets +2/+2 and the keywords in `kws` until end of turn. |
| `{ op: 'counters', kind: '+1/+1', n: 1, t: 0 }` | Puts one +1/+1 counter on the first target. |
| `{ op: 'token', n: 1, token: 'Soldier 1/1 W' }` | Makes one token of that definition. |
| `{ op: 'scry', n: 2 }` | The controller scries 2. The shared helper `scryFx(2)` makes this effect. |

`t` can also be `'self'` for the permanent that has the ability, or `'attached'` for the permanent that it is attached to.

The engine has more effects than this table shows.
`exec` in `src/engine/effects.ts` contains all of them.
The fastest procedure to find the fields of an effect is to print `scripted` of a sentence that uses it.

### 4.5 Effects that you write as a function

When no effect in the list does what the card says, write the effect with `fn`.
The function gets two arguments: the game and the context.

The context tells you about the spell or the ability that resolves.

| Field | Content |
| --- | --- |
| `ctx.ctrl` | The player index of the controller. |
| `ctx.source` | The id of the permanent that has the ability. Get the permanent with `game.perm(ctx.source)`. |
| `ctx.targets` | The ids of the targets, in the sequence of the list. A target that the player did not choose is `null`. |
| `ctx.x` | The value of X, if the cost has X. |
| `ctx.ev` | The event that triggered the ability. |
| `ctx.paid` | What the player paid for a cost that is not mana. |
| `ctx.kicked` | `true` if the player paid the kicker. |

A target that is a permanent has the id of the permanent.
A target that is a player is `'P0'` or `'P1'`.
`game.perm(id)` gives `undefined` when the permanent is not on the battlefield, thus always do a check of the result.

These are the engine functions that effects use most frequently.

| Function | What it does |
| --- | --- |
| `game.perm(id)` | Gives the permanent with that id, or `undefined`. |
| `game.draw(playerIndex, n)` | The player draws `n` cards. |
| `game.life(playerIndex, amount)` | The player gains life, or loses life if `amount` is negative. |
| `game.damagePerm(permanent, n, kws, ctrl, source)` | Deals damage to a permanent. The shared helper `hit(game, source, target, n)` is shorter. |
| `game.putCounters(permanent, kind, n)` | Puts counters on a permanent. |
| `game.destroy(permanent)` | Destroys a permanent. |
| `game.sacrifice(permanent)` | The controller sacrifices a permanent. |
| `game.leave(permanent, destination)` | Moves a permanent to `'hand'`, `'graveyard'`, `'exile'`, `'top'`, or `'bottom'`. |
| `game.move(card, destination)` | Moves a card that is not on the battlefield. |
| `game.enter(card, ctrl, options)` | Puts a card onto the battlefield. |
| `game.tap(permanent)`, `game.untap(permanent)` | Taps or untaps a permanent. |
| `game.mill(playerIndex, n)` | The player mills `n` cards. The function gives the cards. |
| `game.scry(playerIndex, n, then)` | The player scries `n`. The engine calls `then` after the answer. |
| `game.createTokens(ctrl, specs)` | Makes tokens. The shared helper `createNamed(game, playerIndex, name)` makes one token of a named definition. |
| `game.choose(playerIndex, prompt, options, min, max, callback)` | Asks the player to choose from options. Each option has an `id` and a `label`. |
| `game.pickCards(playerIndex, prompt, cards, min, max, callback)` | Asks the player to choose from cards. |
| `game.event(text)` | Writes a line to the game log, which the two players can read. |
| `game.isCreature(permanent)`, `game.hasType(permanent, type)` | Tell you what a permanent is now, with all effects applied. |
| `game.power(permanent)`, `game.toughness(permanent)`, `game.kws(permanent)` | Give the power, the toughness, and the keywords of a permanent now. |

A question to a player does not stop the function.
The engine calls the callback after the player answers.
Thus put the steps that follow a question into its callback.

```ts
fn((game, ctx) =>
  game.pickCards(ctx.ctrl, 'Choose a card to put on the bottom of your library.', game.players[ctx.ctrl].hand, 1, 1, ([card]) => {
    if (card) {
      game.move(card, 'bottom');
      game.draw(ctx.ctrl, 1);
    }
  }),
);
```

### 4.6 Triggered abilities

`src/sets/shared/triggers.ts` has one helper for each event that cards use frequently.
Each helper gets the card definition, one mode or a list of modes, and an optional object with `when` and `once`.

| Helper | The ability triggers |
| --- | --- |
| `onEtb` | When this permanent enters. |
| `onDies` | When this creature dies. |
| `onAttacks` | Each time this creature attacks. |
| `onAttackAny` | Each time you attack. It triggers one time for each combat. |
| `onCombatDamage` | When combat damage is dealt to you. Give a `when` for "this creature deals combat damage to a player". |
| `onCast` | Each time you cast a spell. The event has the spell as `item` and its card definition as `d`. |
| `onUpkeep` | At the beginning of your upkeep. |
| `onEndStep` | At the beginning of your end step. |
| `onCreatureEnters` | Each time a creature enters under your control. This creature is included. |
| `onCreatureDies` | Each time a creature dies. Its controller can be any player. |
| `onOtherCreatureDies` | Each time a different creature dies. |
| `onEnters` | Each time a permanent enters. Always give a `when`. |
| `onLeaves` | Each time a permanent leaves the battlefield. Always give a `when`. |

For an event that has no helper, call `trig(cardDef, 'event name', mode)`.
`README.md` lists the event names and the fields of each event.

`when` is a function that gets the game, the permanent with the ability, and the event.
It replaces the usual test of the helper.
Thus a `when` on `onAttacks` must do the test `event.perm === self` itself.

Set `once: true` for an ability that triggers only one time each turn.

### 4.7 Activated abilities

Call `ability(cardDef, text, cost, mode)`.

```ts
defineCard('Forge Acolyte', cardDef => {
  const line = row(cardDef, 'Sacrifice');
  ability(
    cardDef,
    line,
    { extra: sacOne('a creature', (game, permanent) => game.isCreature(permanent)) },
    makeMode(rest(line), [battlefield('creature')], { op: 'counters', kind: '+1/+1', n: 1, t: 0 }),
  );
});
```

The cost is an object with these fields.

| Field | Cost |
| --- | --- |
| `mana: '{2}{U}'` | Mana. |
| `tap: true` | Tap this permanent. |
| `sac: true` | Sacrifice this permanent. |
| `extra` | A cost from `src/sets/shared/costs.ts`. |

| Cost helper | Cost |
| --- | --- |
| `sacOne(what, test)` | Sacrifice one permanent that passes the test. The engine asks the player which permanent. |
| `tapN(n, what, test)` | Tap `n` untapped permanents that pass the test. |
| `lifeCost(n)` | Pay `n` life. |
| `discardCost(n)` | Discard `n` cards. |
| `exileFromGraveyard(n, test)` | Exile `n` cards from your graveyard. |
| `removeCounters(kind, n)` | Remove `n` counters from this permanent. |
| `bothCosts(...costs)` | Pay all these costs. |
| `eitherCost(first, second, prompt)` | Pay one of two costs. |

### 4.8 Static abilities

`boost` adds a static ability that changes other permanents.
The engine calls your function for each permanent on the battlefield.
The function gives the change for that permanent, or `false` for no change.

```ts
defineCard('Banner of the Vale', cardDef =>
  boost(
    cardDef,
    (game, source, permanent) =>
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      lifeGained(game, source.ctrl) > 0 && { p: 1, t: 1, kws: [] },
  ),
);
```

`source` is the permanent that has the static ability.
`p` and `t` are the changes to power and toughness, and `kws` is a list of keywords that the permanent gets.

For an effect that continues until end of turn, call `eot(permanent, change)` in an `fn` effect.

### 4.9 Hooks

`hooks(cardDef)` gives you the hook table of the card.
Set a field of that table to a function, and the engine calls the function at the applicable time.

```ts
defineCard('Grave Ledger', cardDef => {
  hooks(cardDef).less = game => creaturesDied(game);
});
```

The `less` hook gives the quantity of generic mana that the spell costs less.
Thus Grave Ledger costs {1} less for each creature that died this turn.

| Hook | The function gives or does |
| --- | --- |
| `less` | The quantity of generic mana that this spell costs less. |
| `tax` | The quantity of generic mana that a spell of a player costs more while this permanent is on the battlefield. |
| `entering` | Something as this permanent enters, for example "enters with two counters". |
| `enters` | Something as a different permanent enters. |
| `asEnters` | A question to the player before this permanent enters. The shared helper `noteAsEnters` writes this hook for you. |
| `base` | The power and toughness of a creature whose text calculates them. |
| `types` | A change to the types, the subtypes, or the base power and toughness of a different permanent. |
| `damage` | A change to damage: a different quantity, or a different permanent or player that gets it. |
| `lifeGain` | The quantity of life that a player gains as an alternative. `0` is none. |
| `block`, `attack` | The reason why a block or an attack is not permitted, or nothing if it is permitted. |
| `draw` | The number of cards that a player draws as an alternative. |
| `flash` | `true` if a player can cast a spell as though it had flash. |
| `noUntap` | `true` if a permanent does not untap in the untap step of its controller. |

The `Hooks` interface in `src/cards.ts` contains all the hooks, each with a comment.

### 4.10 Questions about the turn

The engine records what occurs in each turn.
The helpers in `src/sets/shared/turn.ts` read those records.
Do not count events in the set file, and do not read the text of the game log.

| Helper | Result |
| --- | --- |
| `lifeGained(game, playerIndex)` | The life that the player gained this turn. |
| `lifeLost(game, playerIndex)` | The life that the player lost this turn. |
| `firstGain(game, playerIndex)` | `true` during the first gain of life of the player this turn. |
| `cardsDrawn(game, playerIndex)` | The number of cards that the player drew this turn. |
| `creaturesDied(game)` | The number of creatures that died this turn. |
| `ownCreaturesDied(game, playerIndex)` | The number of those creatures that the player controlled. |
| `opposingCreaturesDied(game, playerIndex)` | The number of those creatures that the opponents controlled. |
| `spellsCast(game, playerIndex, test)` | The number of spells that the player cast this turn. With a test, it counts only the cards that pass it. |
| `attacked(game, playerIndex)` | `true` if the player attacked with a creature this turn. |
| `permanentsEntered(game, playerIndex, type)` | The number of permanents of a type that entered under the control of the player this turn. |

`game.turnLog` contains the full records: each spell, each attack, each permanent that entered, and each instance of damage.
`README.md` describes the fields of each record.

## 5. What to do when a function stops with an error

| Error | Cause | What to do |
| --- | --- | --- |
| `hand-written card: no card named X` | `defineCard` ran before the card data was added, or the name is different. | Make sure that `addCards` runs first and that the two names are the same. |
| `X: no line with Y` | `row` did not find the words in the text of the card. | Print `clean(cardDef)` and use words from that text. |
| `hand-written card: cannot script "..."` | The compiler does not know the sentence that you gave to `scripted`. | Use `makeMode` with an effect from the effect list or with `fn`. |
| The engine refuses the action in your test | The player cannot pay the cost, or a target is not legal. | Read `result.error` from `game.act(playerIndex, action)`. |

## 6. Procedure: make a set of your own

A set is one data file, one token file, and one set file.
The example below uses the set code `gde`.

1. Write the card data to `data/gde.json` as a list of card objects.
   Add `set_name` to each card, and add `legalities` if the cards must be legal in constructed play.

2. Write `{}` to `data/gde.tokens.json`.
   If one of the two files is missing, the engine tries to download the set from Scryfall.

3. Write the set file `src/sets/gde.ts`.
   It exports a `SetPlugin` with the same name as the set code.

   ```ts
   import type { SetPlugin } from '../sets.ts';
   import { creaturesDied, defineCard, fn, makeMode, onEtb, row } from './shared/index.ts';

   function finishCards() {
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
   }

   export const gde: SetPlugin = { code: 'gde', name: 'Guide Example', mechanics: [], cards: finishCards };
   ```

4. Add `'gde'` to the `LATER` list in `src/sets.ts`.

5. Add these two lines to `.gitignore`, below the line `data/*.json`.
   Git ignores the files in `data/`, because the files of printed sets are downloads.

   ```text
   !data/gde.json
   !data/gde.tokens.json
   ```

6. Run the checks of step 5 in section 3.

| Field of `SetPlugin` | Content |
| --- | --- |
| `code` | The set code. The data file has this name. |
| `name` | The name of the set. |
| `mechanics` | The mechanics from `src/mechanics/` that the cards of the set use. |
| `cards` | The function that finishes the cards. |
| `draftable` | `true` if players can open boosters of the set. |
| `requires` | The set codes that the engine must load before this set. |

## 7. Rules for card text

- Do not write the rules text of a printed card in a set file. Get it with `row`, `rest`, `clean`, or `bullets`.
- Do not put the card data of a printed set in git. The engine downloads that data when it is necessary.
- You can put the card data of your own cards in git, because the text is yours.
