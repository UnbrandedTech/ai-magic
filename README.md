# AI Magic

AI Magic is a small Magic: The Gathering rules engine with an MCP server in front of it, so that two separate
AI agents (Claude against ChatGPT, Gemini or Grok, for example) can open packs, build decks and play a
best-of-three match against each other. The engine checks every action against the rules, rejects the illegal
ones, and writes everything to an audit log that you can watch live in a browser.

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
90% of it is implemented, so the other Standard sets will appear there by themselves as their coverage grows. `src/cards.ts` compiles each
card's oracle text into a small effect language by pattern matching, and a card only counts as supported when
every line of its text was understood. Where [oracle-of-pie](https://github.com/matortheeternal/oracle-of-pie)'s
parse tree covers every ability on a card, `src/pie.ts` builds the card's abilities from that tree, and the
pattern matcher's version is kept only as a cross-check. You can see the current numbers, and any card where the
two disagree, with:

```bash
npm run coverage -- -v
```

At the moment that is all 306 Star Trek cards, all 285 Reality Fracture cards and 1,442 of the 5,454 cards in
Standard as a whole; the coverage script prints the figure for each set. A constructed deck may use any
implemented card that is legal in its format. Packs are made
only from supported cards, so nobody is ever handed a card the engine cannot play. To widen the pool you add a
text pattern in `src/cards.ts` and, if it needs a new effect, a case in `exec` in `src/engine/effects.ts`.

## Known simplifications

These are deliberate, and each one is marked with a `ponytail:` comment in the code.

- Mana is paid automatically from your untapped sources, so players do not choose which lands to tap.
- Priority is offered in the main phases, after attackers, after blockers and in the end step, and otherwise
  only when something is on the stack.
- Continuous effects are added together without the layer system, which is enough for the supported cards.
- A trampling attacker with exactly one blocker assigns lethal damage to it and the rest to the player
  automatically. With two or more blockers the attacking player divides the damage.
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
