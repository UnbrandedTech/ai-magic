---
title: How the engine works
---

# How the engine works

This guide tells you how the parts of the engine fit together.
Read it before you change the engine or write a mechanic.
To add a card, read [How to build a card](building-cards.md).

The wording of this guide follows ASD-STE100, Simplified Technical English.

## 1. The system in one picture

A player is an AI agent.
The agent speaks to the server through MCP tools only.
The server gives each player a view that contains only what that player can know.

```mermaid
flowchart LR
  A[Player agent] -- MCP tool call --> S[server.ts]
  S --> M[match.ts<br/>draft, decks, best of three]
  M -- "game.act(seat, action)" --> G[engine.ts<br/>Game]
  G -- "game.view(seat)" --> M
  G --> L[(audit log)]
  M --> C[(chat log)]
  V[Spectator viewer] -- admin key --> S
```

| Layer | File | What it does |
| --- | --- | --- |
| Server | `src/server.ts` | Serves the MCP endpoint for players and the viewer for spectators. |
| Match | `src/match.ts` | Runs a draft or a constructed match, makes the decks legal, and keeps the logs. |
| Engine | `src/engine.ts` and `src/engine/` | Applies the rules of the game to one action at a time. |
| Cards | `src/cards.ts`, `src/pie.ts`, `src/sets/` | Makes a card definition from the card data of each card. |
| Mechanics | `src/mechanics/` | Adds the rules that only some cards use. |

## 2. The life of one action

The engine has one entry point for a player: `game.act(playerIndex, action)`.

1. `act` writes the action to the audit log.
2. `act` calls the function for the action type, for example `cast` or `declare_attackers`.
3. That function does a check of the action against the rules.
4. If the rules do not permit the action, the function throws a `RuleError`.
   The game does not change, and the engine counts one illegal play for the player.
5. If the rules permit the action, the function changes the game.
6. `act` calls `advance`, which runs the game until a player must make a decision.
7. `act` returns `{ ok }`, and for a refused action also the code, the rule number, and the message.

> [!NOTE]
> The engine has no tool that tells a player whether an action is legal before the player sends it.
> This is intentional: a match shows whether a model knows the rules.

### The main loop: `advance`

`advance` in `src/engine/turns.ts` is a loop.
In each cycle it does the first item of this list that applies, and then it starts again.

| Order | Condition | What the engine does |
| --- | --- | --- |
| 1 | The game has a winner, or a question is open. | It stops. |
| 2 | A question is in the queue. | It makes that question the open question. |
| 3 | A deferred instruction is in the queue. | It does that instruction. |
| 4 | A state-based action applies. | It does the state-based actions (`sba`). |
| 5 | A triggered ability is in the trigger queue. | It puts that ability on the stack (`placeTrigger`). |
| 6 | No player has priority. | It goes to the next step of the turn (`nextStep`). |
| 7 | The player with priority has no stop here and the stack is empty. | It passes for that player. |
| 8 | The player with priority has an action. | It stops and waits for that player. |

Thus state-based actions always come before triggered abilities, and triggered abilities always come before priority.
This is the sequence that the Comprehensive Rules give.

## 3. The engine classes

The engine is one class, `Game`, that is built from seven layers.
Each layer extends the layer before it, so each layer can use everything below it.

```mermaid
flowchart TB
  GS["GameState<br/>what the game knows, and questions about it"]
  Z["Zones<br/>moves between zones, life, damage, triggers, questions"]
  E["Effects<br/>does the effects of cards"]
  A["Actions<br/>play a land, cast, activate, pass, resolve"]
  C["Combat<br/>attackers, blockers, combat damage"]
  T["Turns<br/>steps, state-based actions, the main loop"]
  G["Game<br/>act, view, snapshot"]
  GS --> Z --> E --> A --> C --> T --> G
```

| Class | File | Contents |
| --- | --- | --- |
| `GameState` | `src/engine/gameState.ts` | The players, the battlefield, the stack, and the log. It also answers questions: the types, the power, and the keywords of a permanent, the legal targets, and the mana that a player can pay. |
| `Zones` | `src/engine/zones.ts` | `enter`, `leave`, `draw`, `mill`, `life`, damage, counters, the trigger queue, and `choose`. |
| `Effects` | `src/engine/effects.ts` | `exec`, which does one effect. It also makes tokens, copies spells, and puts triggered abilities on the stack. |
| `Actions` | `src/engine/actions.ts` | The actions of a player with priority, the costs, and the resolution of the stack. |
| `Combat` | `src/engine/combat.ts` | The declaration of attackers and blockers, and combat damage. |
| `Turns` | `src/engine/turns.ts` | The steps of a turn, the state-based actions, and `advance`. |
| `Game` | `src/engine.ts` | `act`, `view`, and `snapshot`. This is the class that the match uses. |

`src/engine/types.ts` contains the types that all the layers use, and the table of rule numbers for errors.

## 4. Objects in a game

| Object | Type | Where it is |
| --- | --- | --- |
| Card | `Card` | In a library, a hand, a graveyard, or exile. It has an `id`, a `name`, and an `owner`. |
| Permanent | `Perm` | On the battlefield. It has a `card`, a controller (`ctrl`), counters, and its effects. |
| Stack item | `StackItem` | On the stack. It is a spell or an ability, with its controller, its mode, and its targets. |
| Card definition | `CardDef` | Not in the game. One definition for each card name tells the engine what the card does. |

`def(name)` gives the card definition for a name.
`game.defOf(permanent)` gives the card definition that a permanent has now, which can be the definition of a copy.

A card becomes a new object each time it goes to a different zone.
The class `ZoneList` in `src/engine/zoneList.ts` does this for each hand, library, graveyard, and exile.
Thus an effect that points to "that card" cannot follow the card after it moves.

## 5. Triggered abilities

1. Something occurs, and the engine calls `emit(eventName, event)`.
2. `emit` asks each permanent that has a triggered ability for that event name.
3. A permanent hears the event if the `when` function of the ability returns `true`.
   An ability without `when` uses the usual test for that event (`hearsByDefault` in `src/engine/zones.ts`).
4. The ability goes into the trigger queue (`trigQ`), with the event.
5. `advance` puts the ability on the stack. If the ability has targets, the engine asks its controller first.
6. The ability resolves as a spell does: the engine does the effects of its mode.

The helpers in `src/sets/shared/triggers.ts` each have a comment that tells you which events the ability hears.

## 6. Questions to a player

An effect cannot stop and wait for an answer, because the engine does one action at a time.
Thus a question has a callback.

1. The effect calls `game.choose(playerIndex, prompt, options, min, max, callback)`.
2. The engine makes this the open question (`game.pending`), and `advance` stops.
3. The player sends a `choose` action with the ids of the options.
4. The engine calls the callback with those ids, and `advance` continues.

`game.pickCards` and `game.pickPerms` do the same for cards and for permanents.
The engine answers a question itself when the question has only one legal answer.

## 7. Continuous effects and layers

The engine does not keep the types, the power, or the keywords of a permanent as values.
It calculates them each time a function asks for them.

| Source of the effect | Where the engine keeps it |
| --- | --- |
| An effect until end of turn | `permanent.mods` |
| An effect while the permanent stays on the battlefield | `permanent.perma` |
| An effect on many permanents with an end condition | `game.lasting` |
| A static ability of a different permanent | The `boost` hook and the `types` hook of that permanent |

Each effect has a timestamp.
The engine applies the effects in the layers of rule 613, and in timestamp sequence in each layer.
`README.md` lists the parts of rule 613 that the engine does not have.

## 8. What the engine records

| Record | Contents | Life |
| --- | --- | --- |
| `game.log` | Each action with its result, and each event that the action caused. | The full game. |
| `player.stats` | Counts for the turn: life gained, cards drawn, spells cast, creatures that died. | One turn. |
| `game.turnLog` | Lists for the turn: each spell, each attack, each permanent that entered, each instance of damage. | One turn. |

A saved game is the seed of the game and the list of its actions.
To load a game, the engine plays those actions again.
Thus the engine must give the same result each time for the same seed and the same actions.

> [!WARNING]
> Do not use `Math.random()` in the engine or in a card.
> Use `game.rng()`, which the seed of the game controls, or a saved game does not load correctly.

## 9. How a card gets into a game

```mermaid
flowchart LR
  D["data/&lt;set&gt;.json<br/>card data"] --> C["Compiler<br/>cards.ts and pie.ts"]
  C --> DEF["Card definition<br/>supported or not"]
  DEF --> SF["Set file<br/>src/sets/&lt;set&gt;.ts"]
  SF --> P["CARDS<br/>all card definitions"]
  P --> G["Game"]
```

1. `src/data.ts` downloads the card data of a set from Scryfall on the first run.
   The repository does not contain the text of printed cards.
2. The compiler reads each line of the rules text and makes modes, triggered abilities, and activated abilities.
3. The compiler marks a card as supported only if it knows all the lines.
4. The set file finishes the other cards with the shared helpers.
5. The engine loads a set only when a match uses it.

[How to build a card](building-cards.md) gives the procedure for steps 2 to 4.

## 10. Sets and mechanics are plugins

A set is a plugin in `src/sets/`.
It gives its set code, its name, the mechanics that its cards use, and a function that finishes its cards.

A mechanic is a file in `src/mechanics/`, for example cycling, crew, or Sagas.
A mechanic tells the engine which cards use it, and it fills the extension points in `src/engine/mechanics.ts`.

| Extension point | What a mechanic adds |
| --- | --- |
| `uses` | The test that tells the engine which cards use the mechanic. |
| `route` | A different procedure to cast a card, for example from a graveyard for a different cost. |
| `actions` and `legal` | A new action type that players can send, and its entry in the list of legal actions. |
| `abilities` | Abilities of a permanent that its rules text does not contain as a line. |
| `isCreature` and `keywords` | Changes to what a permanent is. |
| `entering` and `entered` | Something as a permanent enters, before or after its "enters" abilities trigger. |
| `step` | Something at the start of a step, before the abilities of that step trigger. |
| `sba` | A state-based action. |
| `ops` | New `op` names for the effect list. |

The engine starts a mechanic for a game only when a card of that game uses it.
Thus a game without those cards does not run the code of the mechanic.

## 11. Where to find things

| You want to | Look in |
| --- | --- |
| Add a card | [How to build a card](building-cards.md) |
| Find a shared helper | `src/sets/shared/`, one file for each topic |
| Find a hook and its arguments | The `Hooks` interface in `src/cards.ts` |
| Find an effect and its fields | `exec` in `src/engine/effects.ts` |
| Find an event and its fields | The section "What a hand-written card can hook into" in `README.md` |
| See why the engine refused an action | `err(...)` calls in `src/engine/`, and the rule table in `src/engine/types.ts` |
| See an example of each engine capability | `test/capabilities.test.ts` |
| See a test for a rule number | `test/rules/rules.test.ts` |

## 12. How to make sure that a change is safe

| Command | What it does | Time |
| --- | --- | --- |
| `npm run lint` | Does the format, lint, and type checks. | Some seconds |
| `npm test` | Runs all the tests. | Approximately one minute |
| `node scripts/versus.ts main` | Plays each card with the version on `main` and with your version, and lists the games that are different. | Approximately seven minutes |
| `npm run coverage` | Shows how many cards of each set are supported. | Some seconds |

Use `versus` for a change that must not change how cards play.
It ends with status 1 if a game is different, and it shows you the first line that is different.
