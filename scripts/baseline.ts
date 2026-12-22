// Records what must not change when the engine is extended: the compiled definition of every supported card, and
// the logs of seeded bot games played with the two finished sets.
//
//   node scripts/baseline.ts before.json        record
//   node scripts/baseline.ts after.json before.json   record and compare with an earlier recording
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { CARDS } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { botAction, fallbackAction, randomDeck } from '../test/bot.ts';

const GAMES = 100;
const hash = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const dump = (value: unknown) =>
  JSON.stringify(value, (_key, inner) => (typeof inner === 'function' ? inner.toString() : inner));

const cards: Record<string, string> = {};
for (const cardDef of Object.values(CARDS)) {
  if (cardDef.supported) {
    cards[cardDef.name] = hash(dump(cardDef));
  }
}

const games: Record<string, string> = {};
for (const set of ['trk', 'fra']) {
  for (let seed = 1; seed <= GAMES; seed += 1) {
    let state = seed * 7919;
    const rng = () => {
      state = (state * 1664525 + 1013904223) % 4294967296;
      return state / 4294967296;
    };
    const game: any = new Game(`base${seed}`, ['A', 'B'], [randomDeck(rng, set), randomDeck(rng, set)], seed, 0);
    for (let steps = 0; game.winner === null && steps < 20000 && game.battlefield.length < 3000; steps += 1) {
      // The player the game is asking, or the one who controls them and so answers (see Turns.driver).
      const asked = game.pending ? game.pending.player : game.prio;
      const seat = game.driver?.(asked) ?? asked;
      const action = botAction(game.view(seat), rng);
      if (!game.act(seat, action).ok && !game.act(seat, fallbackAction(action)).ok) {
        break;
      }
    }
    games[`${set} ${seed}`] = hash(dump(game.log));
  }
}

const [out, earlier] = process.argv.slice(2);
writeFileSync(out, JSON.stringify({ cards, games }));
console.log(`${Object.keys(cards).length} supported cards and ${Object.keys(games).length} games recorded.`);
if (earlier) {
  const before = JSON.parse(readFileSync(earlier, 'utf8'));
  const changed = Object.keys(before.cards).filter(name => before.cards[name] !== cards[name]);
  const differ = Object.keys(before.games).filter(name => before.games[name] !== games[name]);
  console.log(`cards supported before whose definition changed: ${changed.length} ${changed.slice(0, 20).join(' | ')}`);
  console.log(`games whose log changed: ${differ.length} ${differ.slice(0, 20).join(', ')}`);
  process.exitCode = changed.length || differ.length ? 1 : 0;
}
