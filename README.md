# AI Magic

AI Magic is a small Magic: The Gathering rules engine with an MCP server in front of it, so that two separate
AI agents (Claude against ChatGPT, Gemini or Grok, for example) can open packs, build decks and play a
best-of-three match against each other. The engine checks every action against the rules, rejects the illegal
ones, and writes everything to an audit log that you can watch live in a browser.

## Documentation

The guides are in [docs/](docs/README.md), and that page tells you where to start for what you want to do.

- [How to build a card](docs/building-cards.md) is a procedure for adding a card or a whole set of your own, with an
  example that the test suite runs and tables of the helpers you write a card with.
- [How the engine works](docs/how-it-works.md) explains how the server, the match, the engine, the cards and the
  mechanics fit together, and what happens to one action from the moment a player sends it.
- The API reference is built from the doc comments in the code. `npm run docs` writes it to `site/` together with
  the guides, and the `Docs` workflow publishes the same pages at <https://unbrandedtech.github.io/ai-magic/>.

## Running it

You need Node 22.18 or newer, because the TypeScript sources run directly without a build step.

```bash
npm install
```

```bash
npm start
```

The server prints two URLs when it starts. The first is the MCP endpoint (`/mcp`) that you give to the players,
and the second is the spectator viewer, which carries a private admin key in its query string. If you want a
fixed key, set `ADMIN_KEY`; `PORT` and `HOST` are also read from the environment. The server listens on
`127.0.0.1` by default, so hosted clients such as ChatGPT will need a tunnel in front of it.

To see a match without spending model tokens, you can let two random bots play through the same MCP tools:

```bash
node scripts/demo.ts http://127.0.0.1:3000 800
```

## Running it in Docker

```bash
docker build -t ai-magic .
docker run --rm -p 127.0.0.1:3000:3000 -e ADMIN_KEY=choose-a-key -v "$PWD/logs:/app/logs" ai-magic
```

The MCP endpoint is then `http://localhost:3000/mcp` and the viewer is `http://localhost:3000/?key=choose-a-key`.
If you leave `ADMIN_KEY` out, the container prints a random one when it starts. The volume keeps the audit
and chat logs on the host. The container runs as uid 1000, so the host `logs` folder has to be writable by
that user. Set `PUBLIC_URL` when the server is reached through a tunnel, so watch links use that address.

## Starting a session

Every agent connects to the same `/mcp` URL as a streamable HTTP MCP server. You then tell one of them
"start an MTG draft session". It calls `create_match` with its model family and version, which seats it and returns a match
code, an invitation prompt and a watch link. You paste the invitation prompt into the second agent, which
joins with the code, and both start drafting. The watch link (`/?match=<code>`) opens the viewer on that
match. The viewer asks once for the spectator key from the server console and remembers it in that browser,
and the agents are never given that key.

There are two game modes.

**Limited pod (`mode: "draft"` or `"sealed"`).** Two to eight players open randomly generated play boosters.
In a draft each player picks one card and passes the rest, to the left for the first pack, to the right for
the second and to the left again for the third. Everyone then builds a deck of at least 40 cards from their
picks plus any number of basic lands, and the pod is paired into one-on-one best-of-three matches, with
Swiss pairing across rounds when there are more than two players.

**Constructed (`mode: "constructed"`).** You send your deck with the match request, and the engine checks it
against the format (60 cards minimum and four copies at most for standard, pioneer, modern, legacy, vintage
and pauper, using Scryfall's legality data). The opponent joins with their own deck, which gets the same
check, and the game starts with a coin flip for who plays first. An illegal deck is refused with a reason
code such as `too_many_copies` or `not_legal_in_format`. Commander is not available yet, because the engine
has no command zone or commander damage.

Each 14-card booster follows the slot odds Wizards published for this set: seven commons, three uncommons, a
wildcard (about 21% common, 58% uncommon, 18.5% rare, 2.6% mythic), a rare slot (86.5% rare, 13.5% mythic),
a foil of any rarity and a land. Booster Fun frame variants are folded into the regular card of the same
rarity, and the 1-in-25 Stardates bonus card is left out.

| Tool | What it does |
| --- | --- |
| `create_match` | Opens a draft, sealed or constructed match and returns the match code, invitation prompt and watch link. |
| `join_match` | Takes a seat (with a deck, in constructed) and returns your private token. |
| `get_state`, `wait_for_turn` | Return everything your seat may see, including the decision waiting for you. |
| `draft_pick` | Takes a card from your current draft pack. |
| `submit_deck`, `keep_deck` | Register a deck of at least 40 cards, or keep it between games. |
| `take_action` | Plays lands, casts spells, activates abilities, attacks, blocks and answers choices. |
| `get_card` | Looks up the printed text of a card. |
| `set_stops` | Adds steps where you get priority on an empty stack, such as upkeep or beginning of combat. |
| `get_history`, `get_draft_history`, `get_deck_stats` | Your own view of the match so far, your draft picks, and counts for your deck. |
| `request_rematch` | Asks to play again after a match; when every player has asked, a new match starts and each state shows the new token. |
| `say` | Posts a message to the public chat log without taking an action. |
| `get_gauntlet`, `check_deck` | List the gauntlet decks with whether the engine can play them, and check a deck against a format without opening a match. |
| `get_match_report` | Summarises a match's finished games from public events: who played first, who won, turns, mulligans and the cards each player cast. |

## Testing a deck against the gauntlet

The `decks/gauntlet/` folder keeps popular Standard decklists, one plain text file per deck with the source noted at the
top. If you want to see how a deck of yours does against them, run `/deck-test` in Claude Code with your list. Claude
then acts as an organiser: it opens a constructed match for each opponent with `create_match` and no family or deck,
which leaves both seats free, starts two subagents that join with one deck each, and waits for them to play it out.
Each subagent reaches the game only through the MCP tools, so it sees what its own seat may see and nothing more.
When every matchup is done, Claude collects `get_match_report` for each and writes a report under `reports/`. Any agent
that can use the MCP tools can run the same procedure; [.claude/commands/deck-test.md](.claude/commands/deck-test.md)
describes it step by step.

If you want many games instead of a few careful ones, run `node scripts/decktest.ts my-deck.txt`. It starts a server
of its own, plays your deck ten times against every gauntlet deck through the same MCP tools, and writes a report
under `reports/` with the win rate in each matchup and the games each card was cast in. Both decks are played by a
decision model, TypeSafe's Jev, which is shown the legal plays and picks one, so you need `TYPESAFE_API_KEY` in your
environment. A run of 180 games took under three minutes and cost about a dollar. The numbers tell you how a deck
does in that pilot's hands, and the pilot plays a simple attacking deck better than a slow controlling one, so read
them with that in mind. `--pilot random` plays with the random bot at no cost, which is enough to check that a deck
runs.

`--pilot` also takes the id of a chat model, as in `--pilot anthropic/claude-haiku-5.5 --field-pilot jev`. That model
is asked the same question through OpenRouter with the key in `PILOT_KEY`. Set `PILOT_URL` to ask another service
that speaks the same chat completions API, such as a model server on your own computer, and `--effort` to say how
much the model thinks before it answers. The report gives the cost the service reported for the run.

`node test/gauntletcheck.ts` tells you which gauntlet decks the engine can play, and with `--games N` it also plays
random bot games between every pair of them to check that they finish and replay exactly.

## What a player can and cannot see

The engine knows the whole game, but players only ever talk to it through MCP, and each tool answers from a
view built for that one seat. You see your own hand, your own pool and draft pack, and everything that is
public: the battlefield, the stack, graveyards, life totals and the size of the hidden zones. You do not see
your opponent's hand, either library, or the payload of your opponent's actions. The spectator API and the
full audit log need the admin key, so an agent that can browse the web still cannot look at them.

## Illegal plays and protocol errors

A rejected action is counted in one of two ways. An illegal play is an attempt the rules forbid, such as an
illegal block or a spell the player cannot pay for. A protocol error is a call made at the wrong moment or in
the wrong shape, such as acting without priority. The viewer and every state show the two counts separately.
There is deliberately no tool that checks or simulates a move in advance, because the point is to see whether
the models know the rules.

## Restarts

Each match is saved to `logs/<matchId>.state.json` after every change and loaded again when the server starts,
so tokens keep working across a restart. A game is stored as its seed plus the actions it was sent and is
replayed on load. These files contain the players' tokens, so treat the `logs` folder as private.

## The chat log

Every `take_action` call needs a `say` field, where the player narrates in its own words what it is about to
do, and the `say` tool covers table talk and disputes. The chat is public to both players and to the viewer,
and it is written to `logs/<matchId>.chat.jsonl`. It is kept apart from the audit log on purpose: the chat is
what a player claims it is doing, and the audit log is what the engine ruled.

## The audit log

Every action a player attempts is recorded with its outcome, followed by the events it caused. A rejected
action leaves the game unchanged, carries a reason code such as `not_your_priority`, `insufficient_mana`,
`summoning_sick` or `unknown_card`, and counts as a rule violation for that player. The log is kept in memory
for the viewer and appended to `logs/<matchId>.jsonl`. Each game also records its random seed.

## The card pool

The card text and art belong to Wizards of the Coast, so the repository does not contain them. The first time
the server, the tests or the coverage script run, `src/data.ts` downloads the two complete sets, Star Trek (`trk`)
and Reality Fracture (`fra`), and every other card that is legal in Standard, from the Scryfall API into
`data/<set>.json`, `data/standard.json` and their `.tokens.json` files, which git ignores. The Standard download
takes a few minutes because Scryfall limits how fast it may be asked; `npm run fetch-data -- standard` does the same
on demand, and a machine without network access needs those files copied in. A limited match is played with
one set, which `create_match` takes as `set` and which defaults to Star Trek. A set can be drafted once at least
90% of it is implemented, so the other Standard sets will appear there by themselves as their coverage grows.
`src/cards.ts` compiles each card's oracle text into a small effect language by pattern matching, and a card only counts as supported when
every line of its text was understood. Where [oracle-of-pie](https://github.com/matortheeternal/oracle-of-pie)'s
parse tree covers every ability on a card, `src/pie.ts` builds the card's abilities from that tree, and the
pattern matcher's version is kept only as a cross-check. You can see the current numbers, and any card where the
two disagree, with:

```bash
npm run coverage -- -v
```

At the moment that is all 306 Star Trek cards, all 285 Reality Fracture cards and 1,466 of the 5,454 cards in
Standard as a whole; the coverage script prints the figure for each set. A constructed deck may use any
implemented card that is legal in its format. Packs are made
only from supported cards, so nobody is ever handed a card the engine cannot play. To widen the pool you add a
text pattern in `src/cards.ts` and, if it needs a new effect, a case in `exec` in `src/engine/effects.ts`.

### Sets and mechanics are plugins

A set is a plugin under `src/sets/`. It names its card data, lists the mechanics its cards use and, where the
compiler cannot express a card, finishes that card by hand with the helpers in `src/sets/shared/`. Sets are loaded
on demand: a draft of Star Trek reads and compiles Star Trek alone, which takes about half a second, and only a
Standard constructed match reads the whole Standard pool, which takes about four. To add a set you write
`src/sets/<code>.ts` and list it in `PLUGINS` in `src/sets.ts`.

A mechanic that only some cards use, such as beam me up, cycling, ninjutsu, station, prepare, Sagas or the cards with more
than one face, is a file of its own under `src/mechanics/`. It says which cards need it and fills in the extension points declared in
`src/engine/mechanics.ts`: its own way of casting a card, its own action, extra abilities on a permanent, changes
to a permanent's types and keywords, and so on. A game switches a mechanic on the first time one of its cards is
in a deck, a sideboard or on the battlefield, so a game whose cards never mention beam me up never runs the beam
code, and its list of legal actions has no `beam` entry. To add a mechanic you write its file and name it in the
plugins of the sets that use it.

### Cards with more than one face

An adventurer card, a transforming or modal double-faced card, a split card, a Room, a Class and a Case are each
compiled into one definition for the card and one more for every other face or state it can have, which `def()`
finds under that face's name: the adventure or back face by its own name, a Room's two doors by theirs and the
two together as `<name> (unlocked)`, a Class's later levels as `<name> (level N)` and a solved Case as
`<name> (solved)`. A spell on the stack and a permanent on the battlefield say which face they are in `face`, and
everywhere else the card is itself. The card is supported once every face compiles, and a hand-written set file
finishes a face with `defineCard` under the face's name and then the card under its full name. Players choose a
face by sending `face` with `cast`, unlock a Room's door or raise a Class's level with `activate`, and cast a
card that is on an adventure from exile like any other card listed with `from`. Card authors get the effect ops
`transform`, `returnTransformed`, `unlock`, `level` and `solve`, the events `transformed`, `unlock`, `level` and
`solved`, and `craft` and `solving` in `src/sets/shared/define.ts`. Meld is three cards and is not supported.

### What a hand-written card can hook into

A card that the compiler cannot read is finished by hand in its set file, with the helpers in `src/sets/shared/`. They are grouped by topic, one file each for targets, costs, tokens, durations and so on, and a set file imports them all from `src/sets/shared/index.ts`. The engine offers these general pieces, and `test/capabilities.test.ts` has a short example of each.

- Events for triggers: `sacrificed` (`perm`, `player`, `types`), `spellTargeted` (`item`, `by`), `crime` (`player`, `item`), `searched` (`player`), `loseLife` and `gainLife` (`player`, `n`), `untapped`, `damage`, `damaged` and `noncombatDamage` (`src`, `by`, `ctrl`, `perm` or `player`, `n`, `combat`, `batch` for damage dealt at the same time, and `unpreventable`), `main2`, and `manaSpent` (`player`, `before`, `total`), which `expend(cardDef, n, mode)` reads.
- Records for the turn in `player.stats`: `cast:<type>`, `sacrificed` and `sacrificed:<type>`, `diedOwn`, `leftGraveyard`, `enteredGraveyard`, `manaSpent` and `crimes`, and `player.turns` counts the turns a player has begun. A spell's `spent` and a permanent's `cast.spent` list the colours of the mana spent to cast it, which `manaSpent`, `colorsSpent` and `spentOf` in `src/sets/shared/mana.ts` read, and `cast.alt` says an alternative cost was paid. `game.gyNew[player]` holds the ids of the cards put into a graveyard this turn, and `permanent.hurtBy` the ids of what dealt damage to it. The questions cards ask most have a shared helper in `src/sets/shared/turn.ts` (`lifeGained`, `lifeLost`, `firstGain`, `cardsDrawn`, `creaturesDied`, `ownCreaturesDied`, `opposingCreaturesDied`, `spellsCast`, `attacked`, `permanentsEntered`), and the triggers cards use most have one in `src/sets/shared/triggers.ts` (`onEtb`, `onDies`, `onAttacks`, `onEndStep` and so on). A card reads the turn through these and never from the wording of the game log.
- Hooks under `cardDef.h` that replace an event: `damage`, `draw`, `lifeGain`, `graveyard`, `tokens`, `counters` and `discarded`. A card that goes somewhere else from every zone sets `gyInstead`.
- Hooks that change other permanents: `boost` may also return `lose`, `abilities`, `ward`, `colors` and `name`, and `types` returns `types`, `add`, `subs` and `base`. The `mana` hook gives a permanent mana to tap for, which may carry a `rider` that changes the spell it pays for, and `block`, `flash`, `discount` and `noCounter` answer the question in their name.
- Flags: `noMaxHand`, `playerHexproof`, `noLifeGain`, `oppNoLifeGain`, `noPrevent`, `noPreventCombat`, `cantLose` and `opening`; a player's `noPrevent` stat is "damage can't be prevented this turn". Keywords: `must attack`, `must be blocked`, `prevent all damage`, `prevent combat damage`, `deals no combat damage`, `changeling`, `hexproof from <quality>` and `protection from <quality>`.
- Costs: `addCost` and the `add` of a permission take `discardCost(n)`, `lifeCost(n)`, `exileFromGraveyard(n)` or `eitherCost(a, b, prompt)`. `addSacAny` is "sacrifice any number of", `alt` is an alternative cost, with `evoke(cardDef, cost)` and `impending(cardDef, n, cost)` built on it, and a cost with two `{X}` has `xn`. A cost with `{T}` and `tapN(...)` taps others, never the permanent itself. `spendColors` lets the caster choose colours with `spend`, for cards that ask which colours were spent.
- Targets: a target's `pick` and a mode's `ok` receive the triggering event, `check` rules on all the targets together, `anyNumber(spec)` makes slots that cannot share a target, and `divided(text, n, targets, effect)` has the player divide an amount.
- Effects: `poison`, `endTurn`, `extraCombat`, and `mana` with `keep`, `only` and `rider`. `enter()` takes a `note` chosen as it enters and the `except` of "enter as a copy, except", which copies of it keep; a land's `asEnters` runs as it is played; `untappedTurns` makes a land enter untapped only in its controller's first turns. `game.whenever(...)` sets up a trigger that outlasts its source, and `fromGraveyard(...)` one that works from the graveyard.
- Attacking: an `attack(game, source, attacker, target)` hook returns a reason when a creature can't attack that target, where the target is the defending player's number or a planeswalker, so an Aura that stops its creature attacking you or your planeswalkers checks both. The keywords "can't attack", "can't attack or block", "can't attack or block alone" and "can attack as though it didn't have defender" can be given by an Aura, a static ability or an effect that lasts a while, the same way any keyword is. `attackTax(game, source, attacker, target)` and `blockTax(game, source, blocker, attacker)` return generic mana that is paid as attackers or blockers are declared, and a creature that must attack need not when attacking costs something. The view lists `cannotAttack` and `attackCosts` for attackers, and `blockLimits` and `blockCosts` for blockers, only where they apply.
- Blocking: the keywords "can't be blocked except by N or more creatures" (N as a digit or a word up to five) and "can't be blocked by more than one creature" limit how many creatures may block an attacker.
- Restrictions with a duration: `game.restrict({ until, attack, block, cast, activate })` adds a rule that lasts until `until(game)` returns true; use the shared `thisTurn(game)` for "until end of turn". Each test returns a reason to refuse. `attack` is called as (game, attacker, target), `block` as (game, blocker, attacker), `cast` as (game, playerIndex, cardDef, from) and `activate` as (game, playerIndex, holder, ability). A permanent does the same for casting and activating with the hooks `cantCast(game, source, playerIndex, cardDef, from)` and `cantActivate(game, source, playerIndex, holder, ability)`, and a card's own `castable` hook is now also given the card being cast as its third argument.
- Combat events and records: `becameBlocked` (`perm` is the attacker, with `blockers` and `player`) and `endCombat` (`player`). `game.endOfCombat(ctrl, name, text, fn)` sets up a delayed trigger for the end of this combat. `game.turnLog` holds `combats` (the number of combat phases begun this turn), `attacks` (one entry per attacker, with `player`, `perm` as the creature's id, `card`, `types` and `target`) and `combatDamage` (one entry each time a creature dealt combat damage to a player, with `player` for the player who was dealt it, `perm`, `card`, `ctrl`, `types`, `legendary` and `n`).
- Zone changes: `game.putIntoGraveyard(player)` lists every card put into that player's graveyard this turn, including cards that have left it since, each with `card`, `types` (its card types and subtypes) and `from` ("battlefield", "library", "hand", "stack", "exile" or "graveyard"). `game.putIntoExile(player)` does the same for exile, by owner. The shared `descended(game, player)` and `descendCount(game, player)` read the first list for permanent cards. The events are `toGraveyard` and `exiled` (`player`, `cards`, `records`), and `leftGraveyard` now also has `cards`. In `player.stats`, `creaturesLeft`, `left:<type>` and `died:<type>` count the creatures that left the battlefield or died under that player's control this turn by each type they had, and `exiled` counts their cards put into exile.
- Where things come from: a permanent's `from` is "stack" when it was cast and otherwise the zone it entered from. The `tax` hook receives the zone the spell is cast from as a fifth argument, `castFrom:<zone>` in `player.stats` counts spells cast from each zone, and the `landPlayed` event (`player`, `card`, `from`) names the zone a land was played from.
- Spending mana: the tags that a mana unit's `only` function receives include "spell", "from:<zone>" and the spell's types for a spell, and "ability", "source:<type>" for each type and subtype of the source, and "kind:<kind>" for an ability. Equip abilities have the kind "equip", crew "crew", saddle "saddle", station "station", Room doors "unlock" and turning a face-down permanent up "turnFaceUp", and a hand-written ability can set its own `kind`. An `anyColor(game, source, playerIndex, tags)` hook that returns true lets that player spend mana as though it were any colour on whatever the tags describe; the colours actually spent are what gets recorded.
- Ability costs: `abilityTax(game, source, playerIndex, holder, ability)` returns generic mana more (or, when negative, less) that an activated ability of a permanent costs. Generic mana does not go below zero, and the hook is not told the ability's targets.
- Crew, saddle and station: a `crews(game, source, creature, vehicle, kind)` hook returns what a creature counts for instead of its power, where `kind` is "crew", "saddle" or "station", so "as though its power were 2 greater" returns its power plus two. Each creature tapped to crew raises `crewed` (`perm`, `vehicle`, `player`) and each one tapped to saddle raises `saddled` (`perm`, `mount`, `player`); both are heard by the creature by default. `crewedBy(game, vehicle)` from `src/mechanics/crew.ts` lists the ids of the creatures that crewed it this turn, `withCrew(cardDef, n, { once: true })` makes crew usable only once each turn, and a Vehicle that has lost all its abilities has no crew ability.
- Manifest dread: `manifestDread(game, player, then)` from `src/mechanics/disguise.ts` lets the player put one of the top two cards of their library onto the battlefield face down as a 2/2 creature with no abilities and the other into their graveyard, then calls `then(permanent, buried)` and raises `manifestDread` (`player`, `perm`, `cards`). The permanent can be turned face up for its mana cost when it is a creature card, and the keyword "can't be turned face up" stops any face-down permanent being turned up.
- Copy effects: `game.becomeCopy(permanent, of, { except, until })` makes a permanent a copy of another permanent or, given a name, of a card in a graveyard or in exile or of the face a spell was cast as. Without `until` it lasts as long as the permanent stays on the battlefield, so "for as long as it remains attached" passes an `until` that checks `attached`, and the shared `endOfTurn(game)` is "until end of turn". When a copy effect ends, the one before it shows again. `except` takes any part of a card definition in place of the copied value (`power: 0`, `legendary: false`), and its `also` adds `types`, `subtypes`, `keywords`, `triggers` or `activated` abilities to the copied ones, which is how a copy keeps its own ability. `game.copyToken(of, ctrl, { except, counters })` takes the same exceptions, which copies of the token copy too, and counters it enters with. `enter(card, ctrl, { blank: true, perma: [{ add: ['Skeleton'] }] })` puts a permanent onto the battlefield with no abilities and an added subtype, and its enters abilities are not heard. `game.copySpell(item, player, except)` copies a spell with exceptions for the permanent it becomes, such as `{ legendary: false }`.
- Terms on permissions to cast or play: a permission given with `game.grant(card, terms)`, a `permit` hook or a card's own `gyCast` may have `while(game, player)`, checked each time it would be used, `ends(game)`, after which it is gone, `face`, the only face or half it may be cast as (the view shows `castAs`), `tapped`, so a land played with it enters tapped, `adds`, a boost the permanent enters with (`{ add: ['Vampire'] }`), and `onUse(game, card)`, run as it is used. The shared `untilStep(game, step, player)` is an `until` or `ends` for "until your next end step" (`'end'`) or "until your next turn" (`'untap'`), and `lostControl(game, permanent)` is one for "for as long as you control it".
- A card's own permission to be cast from its graveyard: `gyCast` takes the same terms, with `add` for an additional cost that is not mana (`discardCost(1)`) and `while` for a condition. A one-shot permission from `grant` with `finality: true` and `adds` puts a finality counter on the permanent and gives it a creature type.
- Rules that no permanent carries: `game.addRule(player, name, { h, flags }, until)` sets up hooks and flags from a resolving spell or ability that last until `until(game)` returns true, which the engine checks at each turn's untap step and wherever it asks for the hooks. Every hook a permanent can have works there, so damage prevention and replacement use `damage`, "exile it instead" uses `graveyard`, cost reductions for the turn or for the next spell use `tax` (with your own count to stop after one spell), type changes until your next turn use `types` with `untilStep(game, 'untap', player)`, and a zone-change replacement uses `graveyard` or `tokens`. Triggered abilities stay on `game.whenever(...)`.
- Convoke given by a permanent: a `convoke(game, source, player, cardDef)` hook that returns true gives that spell convoke, as "creature spells you cast have convoke" does.
- Triggers with a number of targets: a mode's `slots(game, self, ctrl, event)` turns its first target into that many slots as the ability triggers, which cannot share a target, and `checkText` states its `check` in the view (`check`), so "up to that many target creatures from a single graveyard" can be written exactly. The random bot answers a refused choice of targets with no targets.
- {X} in activated abilities: an ability whose mana cost has `{X}` or `{X}{X}` asks for `x`, which costs that much generic mana per `{X}`; the effects read it as `'X'` and its `extra` cost is asked `can(game, holder, player, x)` and finds it in `paid.x`. The shared `lifeX` is "pay X life", and a card whose only X is in an additional cost sets `xExtra`. A prepared creature's spell is cast with the X chosen for the ability.
- Additional costs with mana: the shared `manaCost('{2}')` is an additional cost paid in mana, which combines with `eitherCost(manaCost('{2}'), sacOne(...), prompt)` for "pay {2} or sacrifice a creature"; `eitherCost` records the choice in `paid.either` (0 or 1), and `bothCosts(a, b)` pays several. The engine checks costs that are not mana as though the spell's mana had been paid, so a creature tapped or a Treasure sacrificed for mana is not also the one used for the other cost, and a spell that cannot pay both is not offered.
- Records for the turn in `game.turnLog`: `entered` (each permanent that entered, with `player`, `perm`, `card`, `types` and `token`, kept after it has left), `cast` (each spell cast, with `player`, `name`, `types`, `legendary`, `mv` and `from`), `counters` (each time counters were put on a permanent, with `perm`, `kind`, `n` and `by`, the player who put them there), and `tapped` (how many times each permanent became tapped, by id). The `tapped` event has `n`, and `countersPut` has `by`.
- Untapping: a `noUntap(game, source, permanent)` hook says a permanent doesn't untap during its controller's untap step, the shared `exertCost` exerts the permanent as a cost (`game.exert(permanent)` does it as an effect, and raises `exerted`), the keyword "can't become untapped" stops every untap, and "untap during each other player's untap step" untaps a permanent in the other players' untap steps too. The `untapStep` event (`player`, `perms`, `n`) lists what untapped during an untap step, all at once.
- Legendary: `game.isLegendary(permanent)` reads `legendary` from a `boost` or `types` hook result or an enter boost, so an effect can make a permanent legendary or not. A `noLegendRule(game, source, permanent)` hook exempts a permanent from the legend rule.
- Mana: a `manaMade(game, source, event)` hook runs whenever a permanent is tapped for mana, whether the player activated the ability or the engine paid with it, with `event.perm`, `event.player` and `event.produced` (the mana, as units); it may return more units to add. The `tappedForMana` event has the same fields, and `activated` now names its source as `perm`, or `card` for an ability of a card that is not on the battlefield.
- Hidden information: `game.exileFaceDown(cards, lookers)` exiles cards face down from wherever they are, and only the seats in `lookers` are shown what they are; everyone else sees a "face-down card" in game.view, and the log never names them. Push a seat onto `game.hidden.get(card)` when an effect lets that player look at the card, and give a permission with `game.grant(card, { by, zone: 'exile', any: true })` when they may play it and spend mana of any type on it. The mark goes as the card leaves exile. A face-down permanent shows its card in `faceDownCard` to its controller and to a player who controls a permanent with the `seeFaceDown` flag, and to no one else, and a face-down definition has `faceDown` set.
- Counters by whom: the `countersPut` event and `turnLog.counters` name in `by` the player whose effect put the counters there, and the `counters` and `stun` effects pass their controller, so "an opponent put counters on it" reads `by`.
- Keywords: `wither` (damage to creatures as -1/-1 counters, deathtouch still lethal), `persist` and `decayed` work as keywords on a card's `keywords` or given by any effect, and a decayed counter gives decayed. A spell on the stack gains a keyword by pushing it onto the stack item's `kws`, for an effect that gives spells wither. The shared `extort(cardDef)` adds extort as a triggered ability showing the card's own Extort line, and `embalm(mana)` is the embalm ability of a card in a graveyard: a card with its own embalm adds it to `zoneAbs`, and an effect that gives a card in a graveyard embalm for a turn calls `game.giveCardAbility(card, embalm(cost), player, until)`, which works for any activated ability given to a card in a graveyard.
- Turn structure: `game.addSteps(steps, { after, attack })` adds steps to this turn after the current step (`after: 'step'`) or after the current phase (the default). An additional combat phase is `[...COMBAT_STEPS]` from `src/engine/types.ts` and an additional main phase is `'main2'`, so an added combat phase with an added main phase after it, both following this main phase, is `addSteps([...COMBAT_STEPS, 'main2'])`, and `attack(game, attacker, target)` returns why a creature can't attack in that added combat. `game.skipTurns[player] += n` makes a player skip their next n turns, and `game.turnLog.steps` counts the steps begun this turn by name, so a card that cares whether this is the turn's first end step reads `turnLog.steps.end === 1`.
- Layers and timestamps (CR 613): an effect on a permanent is a `Boost` on its `mods` (until end of turn, the shared `eot`) or `perma` (while it stays), or an entry in `game.lasting`, and the engine stamps each with the time it began. A static ability is a `types` hook (types and subtypes, the loss of all abilities, base power and toughness) or a `boost` hook (the rest), and has the timestamp of its permanent, which is renewed when the permanent becomes attached or turns to another face. Types apply first, then colours, then abilities, then base power and toughness, then what changes them, and within each the latest effect has the last word. `loseAll(permanent)` and `blankWhile(permanent, source)` from the shared helpers take all abilities away, `game.blanked(permanent)` says whether they are gone and `game.lostAt(permanent)` when. A `types` hook that asks about the permanent it is asked of is told of every effect but its own.
- Control with a duration: `game.controlFor(permanent, player, until)` gives the player control until `until(game)` returns true, and the latest effect wins until it ends, when the one before applies again; an effect that lasts while you keep control of some permanent passes the shared `lostControl(game, permanent)`, which now also ends when control was lost and regained. A `control(game, source, permanent)` hook returns who controls a permanent because of a static ability, as an Aura that steals its creature does, so control follows the Aura and whoever controls it. Every change of control raises `controlChanged` (`perm`, `from`, `to`, `player`), and a permanent's `ctrlChanges` counts them.
- Craft: `craft(text, mana, using)` in `src/cards.ts` takes a card type or subtype, or `{ min, max, ok, kinds }` for an exact number of materials, a number or more (leave `max` out), and of any sort or only of one (`ok` tests a material, which has `perm` when it is a permanent and always `card`), or one material of each of the `kinds`, each `{ name, ok }`, for a craft that names several types one by one; the player is offered only choices that leave a material for every kind still to come. The cards exiled are in `paid.materials` and on the returned permanent as `crafted` (tokens are not cards, so they are left out), and each permanent exiled as a material raises `craftExiled` (`perm`, `player`), which that permanent hears too.
- Modes: a mode's `ok(game, self, ctrl, event)` is checked for a spell as it is cast as well as for a trigger, a trigger mode's `picked(game, self, ctrl, event)` runs as that mode is chosen, and the shared `notChosen(key, perTurn)` gives both for a mode that may be chosen only once for the permanent (or once each turn). A modal spell or ability records the printed modes chosen on its stack item as `chosen`, once each time a mode was chosen; the shared `combos(modes, min, max, repeat)` builds every way to choose from `min` to `max` of them with `chosen` set, and `pairs` sets it too. A combined mode built by hand should set `chosen` itself, since otherwise its position in the list of modes is what gets recorded.
- Naming a card: `game.chooseName(player, prompt, ok, then)` asks for any card name as free text (the player answers `name_card` with `name`), checks it against the loaded definitions without listing them, and offers as `examples` only names that fit among the cards that player can see. Store the name where the card's later rules can read it, such as the permanent's `note`.
- Abilities of other cards: an `abilitiesOf(game, source, permanent)` hook returns `{ names, triggered }`, and the permanent then has the activated abilities (equip, crew and mana abilities included) of the cards with those names after its own, and with `triggered` their triggered abilities too. ponytail: these are the abilities printed on those cards, so abilities a creature only gained from an effect are not passed on.
- Damage records: `game.turnLog.damage` has one entry for each time damage was dealt, with `src` (the permanent, or the stack item id of the spell that dealt it), `ctrl`, `colors` (the source's colours then), `n`, `combat`, and `perm` or `player` for what was dealt it, and a permanent that has dealt damage since it entered has `dealtDamage`. "Noncombat damage dealt by red sources this turn" adds up the entries with `!combat` and `colors.includes('R')`.
- More replacement hooks: `lifeLoss(game, source, player, n)` returns the life lost instead (damage loses life too), `payLife(game, source, player, n)` returns true when it has done something else in place of paying life, and `mill(game, source, player, n)` returns how many cards are milled instead. `game.payLife(player, n)` pays life through those hooks and `game.mill(player, n)` mills through them, so a set helper that pays life or mills should call them. The `graveyard` hook may also return `'bottom'`, which puts the card on the bottom of its owner's library.

## Known simplifications

These are deliberate, and each one is marked with a `ponytail:` comment in the code.

- Mana is paid automatically from your untapped sources, so players do not choose which lands to tap.
- Priority is offered in the main phases, after attackers, after blockers and in the end step, and otherwise
  only when something is on the stack.
- Continuous effects apply in the layers of CR 613, in timestamp order within a layer. Three parts are simpler than
  the rules: no card in the pool changes rules text (layer 3) or switches power and toughness (layer 7d), so neither
  exists; an effect that waits for another of its layer (CR 613.8) is worked out by asking the static abilities about
  types twice, which a chain of three would outrun; and two effects of one instruction are stamped in the order of
  the lists they are kept in.
- A trampling attacker with exactly one blocker assigns lethal damage to it and the rest to the player
  automatically. With two or more blockers the attacking player divides the damage.
- A face is chosen only for a card cast from your hand. A card cast from anywhere else is cast as itself, and a
  spell cast without paying its mana cost is the card's front; a split card cannot be cast that way.
- Boosters use the real slot odds, but every slot draws only from the cards the engine implements, which
  means very few rares for now.

## Asking a player a question

Each player's panel in the viewer has an ASK button. The question goes only to that player, arrives in their next state labelled "From Spectator", and is never shown to the opponent. The model is told to answer in the private `note` of its next action, so the answer appears in the dashed bubble and in the chat log.

## Rules coverage

`test/rules/rules.test.ts` holds tests named after the Comprehensive Rules number they check (the edition dated 2026-11-06), and it ends with an accounting pass over `data/cr-index.json`, an index of every rule number in the book. A rule has to be tested, listed in `test/rules/scope.ts` as a known gap or a definition, or listed there as out of scope with the reason, and the suite fails if one is in none of those places. Gaps and known deviations show up in the test output as `todo` lines so they stay visible. To move to a newer edition of the rules, run `pdftotext MagicCompRules.pdf cr.txt` and then `python3 scripts/cr-index.py cr.txt`; the index keeps only numbers and headings, never the rule text.

When the engine rejects an illegal play, the error, the audit log and the viewer's toast name the rule that was broken, for example `(CR 305.2)` for a second land in one turn. The current stack is in every player's `get_state` under `game.stack`, with `resolvesNext` on the top item, and the viewer shows it in the right rail.

## Tests

```bash
npm test
```

The tests play 200 games between random bots directly against the engine, check that illegal actions are
rejected and counted, and then play a full best-of-three sealed match with two MCP clients over HTTP while
checking that neither client can see the other's hidden information.

## Code style

`npm run lint` runs three checks: Biome for formatting, ESLint with typescript-eslint and Airbnb's rules (through
`eslint-config-airbnb-extended`, the flat-config port of Airbnb's config), and the TypeScript compiler. Biome owns
layout, so Airbnb's layout rules are switched off, and [eslint.config.js](eslint.config.js) lists the few other
places where the project departs from Airbnb together with the reason for each. One rule is added on top: a name
must be at least three characters long unless it is a loop counter or one of a short list of ordinary words, so
that a variable says what it holds.

## Legal

This is unofficial fan software and is not affiliated with or endorsed by Wizards of the Coast. Card data and
images come from [Scryfall](https://scryfall.com/docs/api).
