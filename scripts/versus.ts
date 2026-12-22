// Plays every supported card on the same board with two versions of the engine, and lists the cards that play
// differently: what a regression review of a change looks for, found by running both instead of by reading.
// A change that is meant to alter a card is listed as well, so the list is read and not counted. Cards that share a
// first difference are listed together, since one change in the engine usually shows up in many cards.
//
//   node scripts/versus.ts main                     the working tree against a commit, branch or other checkout
//   node scripts/versus.ts 14f89f2 3716161          one commit against another
//   node scripts/versus.ts main --cards "Lumra, Bellow of the Woods|Thor Odinson"   only these, with what led up to it
//   node scripts/versus.ts main --seeds 6           more games for each card (3 by default)
//
// It ends with status 1 when anything differs, which makes it a check for a change that should alter nothing.
// ponytail: each card is played alone on one fixed board by a random bot, so two cards that only go wrong together
// are not found; add boards here when a bug gets past it.
import { execFile, execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const STEPS = 120;
const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
// What each player starts with: creatures to target and to attack with, and an Equipment and an Aura in play.
const BOARD = [
  ['Bear Cub', 'Llanowar Elves', 'Serra Angel', 'Swiftfoot Boots'],
  ['Bear Cub', 'Elvish Archdruid', 'Serra Angel', 'Savannah Lions'],
];
const HAND = ['Shock', 'Opt', 'Bear Cub'];
// What is in each graveyard and, with the last of them on top, in each library. Cards of a kind lie next to each
// other, and one land asks a question as it enters, because effects that move several cards at once have gone wrong
// on both. The lands are deep in the library, where an effect that digs finds them and a draw seldom does.
const PILE = ['Forest', 'Uncharted Haven', 'Shock', 'Opt', 'Bear Cub', 'Serra Angel', 'Pacifism', 'Swiftfoot Boots'];
const hash = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 2147483647, 7);
// Ids are handed out in the order things are made, which a change may shift without changing the game.
const plain = (text: string) => text.replace(/\b[pcst]\d+\b/g, '#');
// A line that says how the game went, as opposed to the wording of the log and of the questions, which is indented.
const told = (line: string) => !line.startsWith('  ') || line.startsWith('  = ');

// One game with the card: it is cast, played or put onto the battlefield, its abilities are used when they can be,
// and half-way through it is destroyed, exiled or copied. Returns what was offered, what was done and what came of it.
function game(kit: any, name: string, seed: number): string[] {
  const { newGame, put, hand, lands, makeCard, botAction, fallbackAction, CARDS } = kit;
  const lines: string[] = [];
  let state = hash(name) + seed * 7919;
  const rng = () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
  try {
    const play = newGame();
    for (const seat of [0, 1]) {
      const player = play.players[seat];
      for (const land of BASICS) lands(play, seat, land, seat ? 1 : 3);
      for (const other of BOARD[seat]) put(play, seat, other);
      player.hand.length = 0;
      for (const other of HAND) hand(play, seat, other);
      for (const other of PILE) player.graveyard.push(makeCard(play, seat, other));
      for (const other of PILE) player.library.unshift(makeCard(play, seat, other));
    }
    const spell = CARDS[name].types.some((type: string) => type === 'instant' || type === 'sorcery');
    // Every other game a permanent is cast as well, which is where its costs and its cast triggers are.
    const held = spell || seed % 2 === 0 ? hand(play, 0, name) : undefined;
    const card = held ?? makeCard(play, 0, name);
    if (!held) play.enter(card, 0, {});
    // The permanent it is now, which it is not yet while it asks something as it enters.
    const body = () => play.battlefield.find((permanent: any) => permanent.card === card);
    const only = (decision: any, keep: any) => ({
      ...decision,
      ...{ lands: [], cast: [], activate: [], cycle: [], foretell: [], plot: [], beam: [], ninjutsu: [] },
      ...keep,
    });
    let seen = play.log.length;
    let used = !held;
    for (let i = 0; i < STEPS && play.winner === null && play.turn < 4; i += 1) {
      const mine = body();
      if (mine && i === STEPS / 2 && !play.pending) {
        lines.push(`the card is ${['destroyed', 'exiled', 'copied and sacrificed'][seed % 3]}`);
        if (seed % 3 === 0) play.destroy(mine);
        if (seed % 3 === 1) play.leave(mine, 'exile');
        if (seed % 3 === 2 && play.createTokens(1, [{ copyOf: mine, n: 1 }])) play.sacrifice(mine);
        play.advance();
      }
      const seat = play.pending ? play.pending.player : play.prio;
      const view = play.view(seat);
      const { decision } = view;
      const slots = (option: any) =>
        (option.modes ?? []).map((mode: any) => mode.targets.map((slot: any) => slot.candidates.length)).join('/');
      if (decision.options) {
        const labels = decision.options.map((option: any) => option.label ?? option.id).sort();
        lines.push(`? P${seat} chooses ${decision.min}-${decision.max} of ${labels.length}`);
        lines.push(`  ${decision.prompt} [${labels.join(' + ')}]`);
      } else if (decision.cast) {
        const about = (option: any) => option.card === card.id || (mine && option.permanent === mine.id);
        const offers = [...decision.cast, ...decision.activate].filter(about);
        lines.push(`? P${seat} may ${offers.map(offer => `${offer.name ?? offer.ability} (${slots(offer)})`).sort()}`);
      } else lines.push(`? P${seat} ${decision.answerWith} ${slots(decision)}`);
      let action = botAction(view, rng);
      const steer = (narrowed: any) => {
        for (let k = 0; k < 12 && action.type === 'pass'; k += 1) {
          action = botAction({ ...view, decision: narrowed }, rng);
        }
      };
      if (!play.pending && seat === 0 && held && !used) {
        const cast = decision.cast?.filter((option: any) => option.card === held.id) ?? [];
        if (decision.lands?.includes(held.id)) action = { type: 'play_land', card: held.id };
        else if (cast.length) steer(only(decision, { cast }));
        used = action.type !== 'pass';
      }
      if (!play.pending && seat === 0 && mine && rng() < 0.8) {
        const activate = decision.activate?.filter((option: any) => option.permanent === mine.id) ?? [];
        if (activate.length) steer(only(decision, { activate }));
      }
      let result = play.act(seat, action);
      if (!result.ok) result = play.act(seat, fallbackAction(action));
      lines.push(`${play.step} P${seat} ${JSON.stringify(action)}${result.ok ? '' : ` REFUSED ${result.error}`}`);
      if (!result.ok) break;
      for (const entry of play.log.slice(seen)) if (entry.text) lines.push(`  ${entry.text}`);
      seen = play.log.length;
      const field = play.battlefield
        .filter((permanent: any) => !BASICS.includes(permanent.card.name))
        .map((permanent: any) => {
          const stats = play.isCreature(permanent) ? ` ${play.power(permanent)}/${play.toughness(permanent)}` : '';
          const counters = JSON.stringify(permanent.counters);
          return `${play.nameOf(permanent)}:${permanent.ctrl}${permanent.tapped ? 'T' : ''}${stats} ${counters} ${[...play.kws(permanent)].sort()}`;
        });
      const zones = play.players.map((player: any) =>
        [player.life, ...[player.hand, player.library, player.graveyard, player.exile].map(zone => zone.length)].join(
          '/',
        ),
      );
      lines.push(`  = ${zones.join(' ')} | ${field.sort().join(' ; ')}`);
    }
  } catch (error: any) {
    lines.push(`CRASH ${error.stack.split('\n').slice(0, 3).join(' | ')}`);
  }
  return lines.map(plain);
}

// A worker: the games of one share of the cards with the engine found at `root`, written to `out`.
async function worker([root, out, share, shares, seeds, cards]: string[]) {
  await import(`${root}/test/allSets.ts`);
  const kit = {
    ...(await import(`${root}/test/rules/harness.ts`)),
    ...(await import(`${root}/test/bot.ts`)),
    ...(await import(`${root}/src/cards.ts`)),
  };
  const supported = Object.values(kit.CARDS).filter((cardDef: any) => cardDef.supported);
  const names = [...new Set(supported.map((cardDef: any) => cardDef.name as string))];
  const traces: Record<string, string[]> = {};
  for (const name of cards ? cards.split('|').filter(each => kit.CARDS[each]) : names) {
    if (hash(name) % +shares !== +share) continue;
    for (let seed = 1; seed <= +seeds; seed += 1) {
      traces[`${name} #${seed}`] = game(kit, name, seed).map(line => line.replaceAll(root, ''));
    }
  }
  writeFileSync(out, JSON.stringify(traces));
}

// The directory holding a version: one that exists is used as it is, and anything else is a commit, unpacked once
// with the card data and the dependencies of this checkout.
function versionAt(ref: string) {
  if (existsSync(ref)) return resolve(ref);
  const sha = execFileSync('git', ['rev-parse', '--short', `${ref}^{commit}`])
    .toString()
    .trim();
  const dir = join(tmpdir(), 'ai-magic-versus', sha);
  if (!existsSync(dir)) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    execSync(`git archive ${sha} | tar -x -C ${dir}`);
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
    for (const file of readdirSync('data')) {
      if (!existsSync(join(dir, 'data', file))) symlinkSync(resolve('data', file), join(dir, 'data', file));
    }
  }
  return dir;
}

async function main(args: string[]) {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const refs = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (!refs.length) throw new Error('Name the commit, branch or checkout to compare with.');
  const roots = [versionAt(refs[0]), versionAt(refs[1] ?? '.')];
  const cards = option('--cards');
  const seeds = option('--seeds') ?? '3';
  const shares = cards ? 1 : Math.max(1, Math.floor(availableParallelism() / 3));
  const work = join(tmpdir(), 'ai-magic-versus', `run-${process.pid}`);
  mkdirSync(work, { recursive: true });
  const file = (side: number, share: number) => join(work, `${side}-${share}.json`);
  const runs = roots.flatMap((root, side) =>
    Array.from({ length: shares }, (_, share) =>
      promisify(execFile)(
        process.execPath,
        [process.argv[1], '--worker', root, file(side, share), `${share}`, `${shares}`, seeds, cards ?? ''],
        { maxBuffer: 2 ** 26 },
      ),
    ),
  );
  await Promise.all(runs);

  // The games that differ, with those whose first difference is the same kept together under that difference.
  interface Group {
    keys: string[];
    lines: string[];
    play: boolean;
  }
  const groups = new Map<string, Group>();
  const over = 'the game is over';
  // Where two traces first differ among the lines that `keep` picks: the two lines, and where each is in its trace.
  const differ = (traces: string[][], keep: (line: string) => boolean) => {
    const picks = traces.map(lines => lines.flatMap((line, i) => (keep(line) ? [i] : [])));
    const [old, cur] = traces.map((lines, side) => picks[side].map(i => lines[i]));
    const first = old.findIndex((line, i) => line !== cur[i]);
    const spot = first < 0 && cur.length > old.length ? old.length : first;
    if (spot < 0) return undefined;
    return {
      lines: [old[spot] ?? over, cur[spot] ?? over],
      from: picks.map((each, side) => each[spot] ?? traces[side].length),
    };
  };
  let games = 0;
  for (let share = 0; share < shares; share += 1) {
    const [before, after] = [0, 1].map(side => JSON.parse(readFileSync(file(side, share), 'utf8')));
    for (const key of Object.keys(before).filter(each => after[each])) {
      games += 1;
      const traces: string[][] = [before[key], after[key]];
      // A game that only the later version stops is listed for that, whatever else differs before it.
      const [fine, halt] = traces.map(lines => lines.findIndex(line => /^CRASH | REFUSED /.test(line)));
      const stop = halt >= 0 && fine < 0 && { lines: ['the game goes on', after[key][halt]], from: [halt, halt] };
      // Otherwise how the game went is compared first, and the wording only between two games that went the same.
      const play = stop || differ(traces, told);
      const found = play || differ(traces, () => true);
      if (!found) continue;
      const name = key.slice(0, key.lastIndexOf(' #'));
      let lines: string[] = found.lines.map((line: string) => line.replaceAll(name, '~'));
      // Of two lines that describe the board, only what is in one and not in the other.
      if (lines.every(line => line.startsWith('  = '))) {
        const parts = lines.map(line => line.slice(4).split(/ [|;] /));
        const apart = parts.map((mine, side) => mine.filter(part => !parts[1 - side].includes(part)).join(' ; '));
        if (apart.some(Boolean)) lines = apart; // two boards that differ only in how many of a thing there are
      }
      const sign = lines.join('\n').replace(/\d+/g, 'N');
      const group: Group = groups.get(sign) ?? { keys: [], lines, play: !!play };
      groups.set(sign, group);
      group.keys.push(key);
      if (cards) {
        const [was, now] = found.from;
        console.log(
          `\n${key}, up to the first difference:\n${before[key].slice(Math.max(0, was - 12), was).join('\n')}`,
        );
        console.log(`before: ${before[key].slice(was, was + 6).join('\n        ') || over}`);
        console.log(`after:  ${after[key].slice(now, now + 6).join('\n        ') || over}`);
      }
    }
  }
  rmSync(work, { recursive: true });
  // What stopped a game comes first, then the differences that the most cards share.
  const stopped = (group: Group) => (/CRASH|REFUSED/.test(group.lines[1]) ? 1 : 0);
  const sorted = [...groups.values()].sort(
    (first, second) => stopped(second) - stopped(first) || second.keys.length - first.keys.length,
  );
  const count = (list: Group[]) => list.reduce((sum, group) => sum + group.keys.length, 0);
  for (const play of [true, false]) {
    const list = sorted.filter(group => group.play === play);
    if (cards || !list.length) continue;
    console.log(`\n=== ${count(list)} games ${play ? 'go differently' : 'go the same way and only read differently'}`);
    for (const group of list) {
      const names = [...new Set(group.keys.map(key => key.slice(0, key.lastIndexOf(' #'))))];
      console.log(`\n${names.length} cards: ${names.slice(0, 8).join(' | ')}${names.length > 8 ? ' | ...' : ''}`);
      console.log(`  before: ${group.lines[0].slice(0, 300)}\n  after:  ${group.lines[1].slice(0, 300)}`);
    }
  }
  console.log(`\n${games} games were played with each version, and ${count(sorted)} of them differ.`);
  process.exitCode = sorted.length ? 1 : 0;
}

const [flag, ...args] = process.argv.slice(2);
await (flag === '--worker' ? worker(args) : main(flag ? [flag, ...args] : []));
