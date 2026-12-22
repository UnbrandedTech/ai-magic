// Plays every supported card with two versions of the engine, in the same games and with the same short supplies of
// mana, and lists the cards that play differently: what a regression review of a change looks for, found by running
// both instead of by reading.
// A change that is meant to alter a card is listed as well, so the list is read and not counted. Cards that differ
// in the same way are listed together, since one change in the engine usually shows up in many cards, and a game is
// read on past a difference for as long as both versions make the same moves, so one change does not hide another.
//
//   node scripts/versus.ts main                     the working tree against a commit, branch or other checkout
//   node scripts/versus.ts 14f89f2 3716161          one commit against another
//   node scripts/versus.ts main --cards "Lumra, Bellow of the Woods|Thor Odinson"   only these, with what led up to it
//   node scripts/versus.ts main --seeds 8           more games for each card (4 by default)
//
// It ends with status 1 when anything differs, which makes it a check for a change that should alter nothing.
// ponytail: each card is played alone by a random bot, on a board that is full for three games in four and has
// nothing but lands for the fourth, so two cards that only go wrong together are not found. When a bug gets past it,
// give the boards below what that bug needed.
import { execFile, execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const STEPS = 120;
const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
// What each player starts with on the full board: creatures to target and to attack with, and an Equipment. The
// Mare asks for a color each time it enters, which an effect that brings a creature back has to wait for.
const BOARD = [
  ['Bear Cub', 'Llanowar Elves', 'Serra Angel', 'Diamond Mare', 'Swiftfoot Boots'],
  ['Bear Cub', 'Elvish Archdruid', 'Serra Angel', 'Savannah Lions'],
];
// A land, a creature and an Aura that each ask something as they enter are in every hand, for the effects that put
// cards from a hand onto the battlefield. The bot plays a land whenever it can, so there are three.
const HAND = [
  ...['Shock', 'Opt', 'Bear Cub', 'Crossroads Village', 'Forest', 'Crossroads Village'],
  ...['Diamond Mare', 'Pacifism'],
];
// What is in each graveyard and, with the last of them on top, in each library. Cards of a kind lie next to each
// other, and a land and a creature ask a question as they enter, because effects that move several cards at once
// have gone wrong on both. The lands are deep in the library, where an effect that digs finds them and a draw
// seldom does.
const PILE = [
  ...['Forest', 'Crossroads Village', 'Shock', 'Opt', 'Bear Cub', 'Diamond Mare', 'Serra Angel'],
  ...['Pacifism', 'Swiftfoot Boots'],
];
// What becomes of the card in a game, by the game's number. It happens half-way through, except that a card loses
// its abilities at the start, and that a card with a triggered ability is destroyed with the first of them on the
// stack.
const FATES = ['copied and sacrificed', 'destroyed', 'exiled', 'left without its abilities'];
// What a spell is paid for with when mana is short, besides lands that make one color.
const KITS: Record<string, string[]> = {
  'a filter land and creatures': ['Hidden Grotto', 'Bear Cub', 'Bear Cub', 'Bear Cub'],
  'a filter land and artifacts': ['Hidden Grotto', 'Buster Sword', 'Buster Sword', 'Buster Sword'],
  'a filter land and mana for artifacts': ['Isolinear Processor', 'Capital City'],
  'two filter lands, a Lotus and a Treasure': ['Gilded Lotus', 'Hidden Grotto', 'Capital City', 'Treasure'],
};
const LAND: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
const hash = (text: string) => [...text].reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 2147483647, 7);
// Ids are handed out in the order things are made, which a change may shift without changing the game.
const plain = (text: string) => text.replace(/\b[pcst]\d+\b/g, '#');
// A line that says how the game went, as opposed to the wording of the log and of the questions, which is indented.
const told = (line: string) => !line.startsWith('  ') || line.startsWith('  = ');

// The same numbers each time for the same seed, so that two versions are given the same game to play.
const dice = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
};
// What the bot does when it is offered nothing but `keep`, which it may still pass on.
const steer = (botAction: any, view: any, keep: any, rng: () => number) => {
  const none = { lands: [], cast: [], activate: [], cycle: [], foretell: [], plot: [], beam: [], ninjutsu: [] };
  for (let k = 0; k < 12; k += 1) {
    const tried = botAction({ ...view, decision: { ...view.decision, ...none, ...keep } }, rng);
    if (tried.type !== 'pass') {
      return tried;
    }
  }
  return undefined;
};

// What paying for the card comes to when mana is short. With each kit, with lands for none or for all but one of
// its colored mana, and with more and more lands that make no color: whether it can be cast, and what is tapped
// for it. This is where a filter land, convoke, improvise and mana with a restriction meet.
function pays(kit: any, name: string): string[] {
  const { newGame, put, hand, botAction, fallbackAction, CARDS } = kit;
  const { cost, types } = CARDS[name];
  if (types.includes('land')) {
    return [];
  }
  const rng = dice(hash(name));
  const colors: string[] = cost.pips.flatMap((pip: string[]) => LAND[pip[0]] ?? []);
  const lines: string[] = [];
  for (const [label, extras] of Object.entries(KITS)) {
    for (const own of new Set([0, Math.max(0, colors.length - 1)])) {
      for (let more = 0; more <= Math.min(cost.generic, 3) + 1; more += 1) {
        let went = 'cannot be cast';
        try {
          const play = newGame();
          for (const each of [...extras, ...colors.slice(0, own), ...Array(more).fill('Wastes')]) {
            put(play, 0, each, { token: each === 'Treasure' });
          }
          put(play, 1, 'Bear Cub');
          const spell = hand(play, 0, name);
          const view = play.view(0);
          const cast = view.decision.cast.filter((each: any) => each.card === spell.id);
          const action = cast.length && steer(botAction, view, { cast }, rng);
          if (action) {
            let result = play.act(0, action);
            if (!result.ok) {
              result = play.act(0, fallbackAction(action));
            }
            const tapped = play.battlefield.filter((permanent: any) => permanent.ctrl === 0 && permanent.tapped);
            went = result.ok
              ? `taps ${tapped.map((permanent: any) => permanent.card.name).sort()} for ${play.stack.at(-1)?.spent?.length} mana`
              : `is offered and REFUSED ${result.error}`;
          }
        } catch (error: any) {
          went = `CRASH ${error.stack.split('\n').slice(0, 3).join(' | ')}`;
        }
        lines.push(`paid for with ${label}, ${own} lands of its colors and ${more} Wastes: ${went}`);
      }
    }
  }
  return lines.map(plain);
}

// One game with the card: it is cast, played or put onto the battlefield, its abilities are used when they can be,
// and it meets the fate of that game. Returns what was offered, what was done and what came of it.
function game(kit: any, name: string, seed: number): string[] {
  const { newGame, put, hand, lands, makeCard, botAction, fallbackAction, CARDS } = kit;
  const lines: string[] = [];
  const rng = dice(hash(name) + seed * 7919);
  const fate = FATES[seed % 4];
  // Every fourth game has no permanents but lands to begin with, so an Aura may find nothing to enchant and an
  // effect nothing to choose.
  const bare = seed % 4 === 0;
  try {
    const play = newGame();
    for (const seat of [0, 1]) {
      const player = play.players[seat];
      for (const land of BASICS) {
        lands(play, seat, land, seat ? 1 : 3);
      }
      for (const other of bare ? [] : BOARD[seat]) {
        put(play, seat, other);
      }
      player.hand.length = 0;
      for (const other of HAND) {
        hand(play, seat, other);
      }
      for (const other of PILE) {
        player.graveyard.push(makeCard(play, seat, other));
      }
      for (const other of PILE) {
        player.library.unshift(makeCard(play, seat, other));
      }
    }
    const spell = CARDS[name].types.some((type: string) => type === 'instant' || type === 'sorcery');
    // Every other game a permanent is cast as well, which is where its costs and its cast triggers are.
    const held = spell || seed % 2 === 0 ? hand(play, 0, name) : undefined;
    const card = held ?? makeCard(play, 0, name);
    // Equipment that is put there is on a creature from the start, which is where what it gives a creature shows.
    const bearer = CARDS[name].subtypes.includes('Equipment')
      ? play.battlefield.find((permanent: any) => permanent.ctrl === 0 && play.isCreature(permanent))
      : undefined;
    if (!held) {
      play.enter(card, 0, { attachTo: bearer?.id });
    }
    // A card with another face on its back shows that face in one game, which is the only way its back is played.
    const front = play.battlefield.find((permanent: any) => permanent.card === card);
    if (front && seed % 4 === 1 && CARDS[name].back) {
      play.transform(front);
      lines.push(`the card is turned to ${play.nameOf(front)}`);
    }
    // The permanent it is now, which it is not yet while it asks something as it enters.
    const body = () => play.battlefield.find((permanent: any) => permanent.card === card);
    let seen = play.log.length;
    let used = !held;
    let met = false;
    const activated = new Set<string>();
    for (let i = 0; i < STEPS && play.winner === null && play.turn < 4; i += 1) {
      const mine = body();
      // What its triggered ability on top of the stack comes from: the card, or the creature that its Equipment is
      // on. An ability that no action put there is a triggered one, which every version of the engine can tell.
      const top = play.stack.at(-1);
      const struck =
        fate === 'destroyed' &&
        mine &&
        top?.kind === 'ability' &&
        !activated.has(top.id) &&
        [mine.id, mine.attached].includes(top.source)
          ? play.battlefield.find((permanent: any) => permanent.id === top.source)
          : undefined;
      // A card loses its abilities at once, so that the whole game shows what it still does without them.
      const due = fate === 'left without its abilities' ? 0 : STEPS / 2;
      if (mine && !met && !play.pending && (struck || i >= due)) {
        met = true;
        lines.push(
          struck ? `${play.nameOf(struck)} is destroyed with that ability on the stack` : `the card is ${fate}`,
        );
        if (fate === 'destroyed') {
          play.destroy(struck ?? mine);
        }
        if (fate === 'exiled') {
          play.leave(mine, 'exile');
        }
        if (fate === 'copied and sacrificed' && play.createTokens(1, [{ copyOf: mine, n: 1 }])) {
          play.sacrifice(mine);
        }
        // An engine from before the layer system reads the flag, and one from after it reads the effect.
        if (fate === 'left without its abilities') {
          mine.blank = true;
          mine.perma = [...(mine.perma ?? []), { p: 0, t: 0, kws: [], blank: true }];
        }
        play.advance();
      }
      // The player the game is asking, or the one who controls them and so answers (see Turns.driver).
      const asked = play.pending ? play.pending.player : play.prio;
      const seat = play.driver?.(asked) ?? asked;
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
      } else {
        lines.push(`? P${seat} ${decision.answerWith} ${slots(decision)}`);
      }
      let action = botAction(view, rng);
      // In half of the games the bot takes as many as it may of what it is offered, because what goes wrong with
      // several cards at once does not go wrong with the one or two that a random choice mostly takes.
      if (seed % 4 < 2 && decision.max > decision.min) {
        action = { type: 'choose', ids: decision.options.slice(0, decision.max).map((option: any) => option.id) };
      }
      // The card is cast or played as soon as it can be, whatever else the bot would rather do.
      if (!play.pending && seat === 0 && held && !used) {
        const cast = decision.cast?.filter((option: any) => option.card === held.id) ?? [];
        if (decision.lands?.includes(held.id)) {
          action = { type: 'play_land', card: held.id };
        } else if (cast.length) {
          action = steer(botAction, view, { cast }, rng) ?? action;
        }
        used = action.card === held.id;
        // An X of nothing would show nothing.
        if (action.card === held.id && action.x !== undefined) {
          action.x = 1 + (seed % 3);
        }
      }
      if (!play.pending && seat === 0 && mine && rng() < 0.8) {
        const activate = decision.activate?.filter((option: any) => option.permanent === mine.id) ?? [];
        if (activate.length && action.type === 'pass') {
          action = steer(botAction, view, { activate }, rng) ?? action;
        }
      }
      const depth = play.stack.length;
      let result = play.act(seat, action);
      if (!result.ok) {
        result = play.act(seat, fallbackAction(action));
      }
      if (action.type === 'activate' && play.stack.length > depth) {
        activated.add(play.stack.at(-1).id);
      }
      lines.push(`${play.step} P${seat} ${JSON.stringify(action)}${result.ok ? '' : ` REFUSED ${result.error}`}`);
      if (!result.ok) {
        break;
      }
      for (const entry of play.log.slice(seen)) {
        if (entry.text) {
          lines.push(`  ${entry.text}`);
        }
      }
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
    if (hash(name) % +shares !== +share) {
      continue;
    }
    for (let seed = 1; seed <= +seeds; seed += 1) {
      traces[`${name} #${seed}`] = game(kit, name, seed);
    }
    traces[`${name} #pay`] = pays(kit, name);
    for (const key of Object.keys(traces)) {
      traces[key] = traces[key].map(line => line.replaceAll(root, ''));
    }
  }
  writeFileSync(out, JSON.stringify(traces));
}

// The directory holding a version: one that exists is used as it is, and anything else is a commit, unpacked once
// with the card data and the dependencies of this checkout.
function versionAt(ref: string) {
  if (existsSync(ref)) {
    return resolve(ref);
  }
  const sha = execFileSync('git', ['rev-parse', '--short', `${ref}^{commit}`])
    .toString()
    .trim();
  const dir = join(tmpdir(), 'ai-magic-versus', sha);
  if (!existsSync(dir)) {
    mkdirSync(join(dir, 'data'), { recursive: true });
    execSync(`git archive ${sha} | tar -x -C ${dir}`);
    symlinkSync(resolve('node_modules'), join(dir, 'node_modules'));
    for (const file of readdirSync('data')) {
      if (!existsSync(join(dir, 'data', file))) {
        symlinkSync(resolve('data', file), join(dir, 'data', file));
      }
    }
  }
  return dir;
}

async function main(args: string[]) {
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const refs = args.filter((arg, i) => !arg.startsWith('--') && !args[i - 1]?.startsWith('--'));
  if (!refs.length) {
    throw new Error('Name the commit, branch or checkout to compare with.');
  }
  const roots = [versionAt(refs[0]), versionAt(refs[1] ?? '.')];
  const cards = option('--cards');
  const seeds = option('--seeds') ?? '4';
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

  // The games that differ, with those that differ in the same way kept together under that difference.
  interface Group {
    keys: Set<string>;
    lines: string[];
    play: boolean;
  }
  interface Found {
    lines: string[];
    from: number[];
    passes?: boolean; // the boards were the same again later
  }
  const groups = new Map<string, Group>();
  const over = 'the game is over';
  const board = (line?: string) => !!line?.startsWith('  = ');
  // Where two traces differ among the lines that `keep` picks: the two lines, and where each is in its trace. Two
  // games whose boards differ for a while and are the same again have gone the same way, so they are read on, and
  // what differs later is found as well. Once a question or an action differs they have parted, and the reading ends.
  const differ = (traces: string[][], keep: (line: string) => boolean) => {
    const picks = traces.map(lines => lines.flatMap((line, i) => (keep(line) ? [i] : [])));
    const [old, cur] = traces.map((lines, side) => picks[side].map(i => lines[i]));
    const found: Found[] = [];
    let apart = false;
    for (let spot = 0; spot < Math.max(old.length, cur.length) && (apart || found.length < 3); spot += 1) {
      const boards = board(old[spot]) && board(cur[spot]);
      if (old[spot] === cur[spot]) {
        if (boards && apart) {
          found.at(-1)!.passes = true;
        }
        if (boards) {
          apart = false;
        }
        continue;
      }
      if (!apart) {
        found.push({
          lines: [old[spot] ?? over, cur[spot] ?? over],
          from: picks.map((each, side) => each[spot] ?? traces[side].length),
        });
      }
      if (!boards) {
        break;
      }
      apart = true;
    }
    return found;
  };
  let games = 0;
  let added = 0;
  const differing = new Set<string>();
  // Every game in which the later version crashes or refuses a play, which a version that did the same would hide.
  const halts: string[] = [];
  for (let share = 0; share < shares; share += 1) {
    const [before, after] = [0, 1].map(side => JSON.parse(readFileSync(file(side, share), 'utf8')));
    for (const [key, lines] of Object.entries<string[]>(after)) {
      const halt = lines.find(line => /CRASH | REFUSED /.test(line));
      if (halt) {
        halts.push(`${key}: ${halt.slice(0, 200)}`);
      }
    }
    // A card that only the later version supports has nothing to be compared with, so its games are listed only
    // when one of them stops.
    for (const key of Object.keys(after).filter(each => !before[each])) {
      added += 1;
      const halt = after[key].find((line: string) => /CRASH | REFUSED /.test(line));
      if (!halt) {
        continue;
      }
      differing.add(key);
      const lines = ['the card was not supported', halt.replaceAll(key.slice(0, key.lastIndexOf(' #')), '~')];
      const sign = lines.join('\n').replace(/\d+/g, 'N');
      groups.set(sign, groups.get(sign) ?? { keys: new Set(), lines, play: true });
      groups.get(sign)!.keys.add(key);
    }
    for (const key of Object.keys(before).filter(each => after[each])) {
      games += 1;
      const traces: string[][] = [before[key], after[key]];
      // A game that only the later version stops is listed for that, whatever else differs before it.
      const [fine, halt] = traces.map(lines => lines.findIndex(line => /CRASH | REFUSED /.test(line)));
      const stop: Found[] =
        halt >= 0 && fine < 0 ? [{ lines: ['the game goes on', after[key][halt]], from: [halt, halt] }] : [];
      // How the game went is compared first, and the wording only between two games that went the same.
      const play = [...stop, ...differ(traces, told).filter(each => each.lines[1] !== stop[0]?.lines[1])];
      const found = play.length ? play : differ(traces, () => true);
      if (found.length) {
        differing.add(key);
      }
      const name = key.slice(0, key.lastIndexOf(' #'));
      for (const each of found) {
        let lines: string[] = each.lines.map((line: string) => line.replaceAll(name, '~'));
        // Of two lines that describe the board, only what is in one and not in the other.
        if (lines.every(board)) {
          const parts = lines.map(line => line.slice(4).split(/ [|;] /));
          lines = parts.map((mine, side) => {
            const theirs = [...parts[1 - side]];
            return mine.filter(part => !theirs.includes(part) || !theirs.splice(theirs.indexOf(part), 1)).join(' ; ');
          });
          lines[1] += each.passes ? ' (the boards are the same again later)' : ' (and they stay different)';
        }
        const sign = lines.join('\n').replace(/\d+/g, 'N');
        const group: Group = groups.get(sign) ?? { keys: new Set(), lines, play: !!play.length };
        groups.set(sign, group);
        group.keys.add(key);
        if (cards) {
          const [was, now] = each.from;
          console.log(`\n${key}, up to a difference:\n${before[key].slice(Math.max(0, was - 12), was).join('\n')}`);
          console.log(`before: ${before[key].slice(was, was + 6).join('\n        ') || over}`);
          console.log(`after:  ${after[key].slice(now, now + 6).join('\n        ') || over}`);
        }
      }
    }
  }
  rmSync(work, { recursive: true });
  // What stopped a game comes first, then the differences that the most cards share.
  const stopped = (group: Group) => (/CRASH|REFUSED/.test(group.lines[1]) ? 1 : 0);
  const sorted = [...groups.values()].sort(
    (first, second) => stopped(second) - stopped(first) || second.keys.size - first.keys.size,
  );
  const count = (list: Group[]) => new Set(list.flatMap(group => [...group.keys])).size;
  for (const play of [true, false]) {
    const list = sorted.filter(group => group.play === play);
    if (!list.length) {
      continue;
    }
    console.log(`\n=== ${count(list)} games ${play ? 'go differently' : 'go the same way and only read differently'}`);
    for (const group of list) {
      const names = [...new Set([...group.keys].map(key => key.slice(0, key.lastIndexOf(' #'))))];
      console.log(`\n${names.length} cards: ${names.slice(0, 8).join(' | ')}${names.length > 8 ? ' | ...' : ''}`);
      console.log(`  before: ${group.lines[0].slice(0, 300)}\n  after:  ${group.lines[1].slice(0, 300)}`);
    }
  }
  console.log(`\n${games} games were played with each version, and ${differing.size} of them differ.`);
  if (added) {
    console.log(`${added} more were played of cards that only the later version supports.`);
  }
  console.log(`The later version crashes or refuses a play in ${halts.length} of its games.`);
  for (const halt of halts.slice(0, 40)) {
    console.log(`  ${halt}`);
  }
  process.exitCode = sorted.length ? 1 : 0;
}

const [flag, ...args] = process.argv.slice(2);
await (flag === '--worker' ? worker(args) : main(flag ? [flag, ...args] : []));
