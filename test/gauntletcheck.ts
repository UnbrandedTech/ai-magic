// `node test/gauntletcheck.ts` reports which gauntlet decks the engine can play, and plays random bot games between
// every pair of playable decks to show that they finish and replay exactly.
//
//   node test/gauntletcheck.ts             which cards of each deck are not implemented yet
//   node test/gauntletcheck.ts --games 4   also that many bot games per pairing
import { CARDS } from '../src/cards.ts';
import { Game } from '../src/engine.ts';
import { gauntlet } from '../src/gauntlet.ts';
import { checkDeck, fullName } from '../src/match.ts';
import { useSets } from '../src/sets.ts';

await useSets();
const { botAction, fallbackAction } = await import('./bot.ts');
const games = Number(process.argv[process.argv.indexOf('--games') + 1]) || 0;

const playable: { id: string; cards: string[] }[] = [];
for (const entry of gauntlet()) {
  const missing = entry.deck.filter(card => !CARDS[fullName(card.name)]?.supported);
  if (missing.length) {
    console.log(
      `${entry.id}: not playable yet, missing ${missing.map(card => `${card.count} ${card.name}`).join(', ')}`,
    );
    continue;
  }
  playable.push({ id: entry.id, cards: checkDeck(entry.deck, 'standard') });
  console.log(`${entry.id}: playable`);
}

const result = {
  games: 0,
  crashed: 0,
  stuck: 0,
  diverged: 0,
  wins: {} as Record<string, number>,
  errors: [] as string[],
};
for (const first of playable) {
  for (const second of playable) {
    if (first.id >= second.id) {
      continue;
    }
    for (let seed = 1; seed <= games; seed += 1) {
      let state = seed * 7919 + first.id.length * 31 + second.id.length;
      const rng = () => {
        state = (state * 1664525 + 1013904223) % 4294967296;
        return state / 4294967296;
      };
      let last: any;
      try {
        const game: any = new Game(
          `${first.id}-${second.id}-${seed}`,
          [first.id, second.id],
          [first.cards, second.cards],
          seed,
        );
        let steps = 0;
        for (; game.winner === null && steps < 20000; steps += 1) {
          // The player the game is asking, or the one who controls them and so answers (see Turns.driver).
          const asked = game.pending ? game.pending.player : game.prio;
          const seat = game.driver?.(asked) ?? asked;
          last = botAction(game.view(seat), rng);
          if (!game.act(seat, last).ok && !game.act(seat, fallbackAction(last)).ok) {
            result.stuck += 1;
            result.errors.push(`${game.id}: stuck after ${JSON.stringify(last)}, waiting on ${game.pending?.prompt}`);
            break;
          }
        }
        if (game.winner === null && steps >= 20000) {
          result.stuck += 1;
        }
        if (game.winner !== null && game.winner >= 0) {
          const winner = [first.id, second.id][game.winner];
          result.wins[winner] = (result.wins[winner] ?? 0) + 1;
        }
        const same = JSON.stringify(Game.restore(game.snapshot()).view(null)) === JSON.stringify(game.view(null));
        if (game.winner !== null && !same) {
          result.diverged += 1;
          result.errors.push(`${game.id}: the replay differs from the game`);
        }
      } catch (error: any) {
        result.crashed += 1;
        result.errors.push(
          `${first.id}-${second.id}-${seed}: ${error.stack.split('\n').slice(0, 8).join(' | ')} last=${JSON.stringify(last)}`,
        );
      }
      result.games += 1;
    }
  }
}
if (games) {
  console.log(JSON.stringify({ ...result, errors: result.errors.slice(0, 10) }, null, 1));
}
