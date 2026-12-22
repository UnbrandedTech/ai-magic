---
description: Test a Standard deck against the gauntlet by having two subagents play it out through the ai-magic MCP server
argument-hint: <decklist file or pasted list> [opponents: all | comma-separated gauntlet ids] [best of: 1-5]
---

You are running a deck test. The user's arguments are: $ARGUMENTS

The first argument is the deck to test: a path to a decklist file, or a decklist pasted inline, one "<count> <card name>" line per card. The optional second argument picks the opponents from the gauntlet, either `all` (the default) or a comma-separated list of gauntlet deck ids. The optional third argument is how many games each matchup is played as, best of 1 to 5, and the default is 3.

You are the organiser, not a player. Every game is played by two subagents that you start, one per deck, and they reach the game only through the `ai-magic` MCP tools. Each subagent sees only what its own seat may see, so a deck is tested by a player that does not know its opponent's hand or library.

## 1. Check the decks

1. Read the user's deck into a list of `{name, count}` entries.
2. Call the `get_gauntlet` MCP tool. It returns every gauntlet deck with its id, name, list and whether the engine can play it, and for a deck it cannot play, the cards it is missing.
3. Keep only the requested opponents that are playable, and tell the user in one line about any you dropped and why.
4. Call `check_deck` with the user's deck. If it is refused, show the user the reason (for example a card the engine does not implement yet, or too many copies) and stop.

## 2. Play each matchup

For each opponent, one after another:

1. Call `create_match` with `mode: "constructed"`, `format: "standard"`, `bestOf` set to the chosen number, and no `family`, `version` or `deck`, so that the match is opened with both seats free. Keep the `matchCode`.
2. Start two subagents in the same message with the Agent tool, both running in the background, with the brief below. One gets the user's deck and is called the tested deck; the other gets the gauntlet deck. Each subagent's brief must contain the match code, its own deck list in full, and its family and version, which are `Claude` and your own model version.
3. Wait for both to finish. Do not play for them and do not tell either one anything about the other's deck or hand.
4. Call `get_match_report` with the match code and keep the result.

The brief for each player subagent, with the parts in angle brackets filled in:

> You are playing a game of Magic: The Gathering, Standard constructed, through the `ai-magic` MCP tools. Use only those tools: do not read files, run commands or search the web, because the game is a test of how the deck plays when its player knows only what a player at the table would know. Call `join_match` with matchId `<code>`, family `Claude`, version `<version>` and this deck: `<deck as JSON>`. Then follow the howToPlay text in the reply, and play every game of the match as well as you can, trying to win. Do not stop to ask anyone anything. When the match is over, return a short report of a few sentences: how each game went, which of your cards did the most work, which ones were dead or awkward, and anything about the engine that looked wrong to you.

## 3. Report

When every matchup is done, write the report to `reports/deck-test-<date>-<short deck name>.md` and send the file to the user. It contains:

- the deck that was tested, in full;
- a table with one row per opponent: games won and lost, the match result, and the average number of turns;
- the overall game win rate, with the number of games it is based on, since a handful of games says little;
- per card, from the match reports, how often the tested deck cast it and the game win rate in games where it was cast;
- each player subagent's own notes, quoted under its matchup;
- anything a subagent reported as an engine problem, listed separately so it can be checked.

Keep the prose short and factual. Do not draw conclusions the numbers cannot carry.
