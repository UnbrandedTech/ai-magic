// Helpers for the rules tests. Each test builds a small board by hand, then drives the engine through its public
// act() entry point, so what is being tested is the engine's ruling and not a particular card's script.

import '../allSets.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Game } from '../../src/engine.ts';

// Every test names the Comprehensive Rules numbers it exercises; the coverage test reads this registry.
export const covered = new Map<string, string[]>();
export function rule(numbers: string | string[], title: string, fn: () => void | Promise<void>) {
  const list = [numbers].flat();
  for (const n of list) {
    covered.set(n, [...(covered.get(n) ?? []), title]);
  }
  test(`CR ${list.join(', ')}: ${title}`, fn);
}

// A two-player game on turn 1, first main phase, with player 0 to act. Decks are all one basic land so that
// nothing random matters; cards a test needs are placed directly with put() and hand().
export function newGame(land0 = 'Forest', land1 = 'Forest') {
  const game: any = new Game('rules', ['A', 'B'], [Array(40).fill(land0), Array(40).fill(land1)], 1, 0);
  game.fullControl = true; // no automatic passing or choosing either
  game.hasActions = () => true; // no automatic passing: the tests pass priority themselves, so nothing resolves behind their back
  while (game.pending) {
    game.act(game.pending.player, { type: 'choose', ids: ['keep'] });
  }
  assert.equal(game.step, 'main1');
  return game;
}
export const makeCard = (game: any, playerIndex: number, name: string) => game.newCard(name, playerIndex);
// Gives a permanent keywords for the whole game, by wrapping the engine's keyword lookup for this one game.
export function grant(game: any, permanent: any, ...kws: string[]) {
  (permanent.testKws ??= []).push(...kws);
  if (game.kwsPatched) {
    return;
  }
  const original = game.kws.bind(game);
  game.kws = (x: any) => {
    const k = original(x);
    for (const keyword of x.testKws ?? []) {
      k.add(keyword);
    }
    return k;
  };
  game.kwsPatched = true;
}
// Puts a permanent straight onto the battlefield, untapped and able to attack, without its enters triggers.
export function put(
  game: any,
  playerIndex: number,
  name: string,
  options: { sick?: boolean; tapped?: boolean; token?: boolean; kws?: string[]; attachTo?: string } = {},
) {
  // A test puts the permanent there as it is, and sets any choice it makes as it enters itself.
  const permanent = game.enter(makeCard(game, playerIndex, name), playerIndex, {
    token: options.token,
    attachTo: options.attachTo,
    asked: true,
  });
  game.trigQ.length = 0;
  game.enteredNow.length = 0; // nor the batch it entered in (see Zones.flushBatches)
  permanent.sick = !!options.sick;
  permanent.tapped = !!options.tapped;
  if (options.kws) {
    grant(game, permanent, ...options.kws);
  }
  return permanent;
}
export const lands = (game: any, playerIndex: number, name: string, n: number) =>
  Array.from({ length: n }, () => put(game, playerIndex, name));
export const hand = (game: any, playerIndex: number, name: string) => {
  const created = makeCard(game, playerIndex, name);
  game.players[playerIndex].hand.push(created);
  return created;
};
export const ok = (game: any, playerIndex: number, action: any) => {
  const result = game.act(playerIndex, action);
  assert.ok(result.ok, `${JSON.stringify(action)} was rejected: ${result.code} ${result.error}`);
};
// Casts a card from hand, paid for automatically, and checks that the spell is all that went on the stack: the mana
// abilities that paid for it resolved as they were activated (CR 605.3b).
export const castPaid = (game: any, playerIndex: number, name: string) => {
  ok(game, playerIndex, { type: 'cast', card: hand(game, playerIndex, name).id });
  assert.deepEqual(
    game.stack.map((item: any) => item.kind),
    ['spell'],
  );
};
export const rejected = (game: any, playerIndex: number, action: any, code?: string, ruleId?: string) => {
  const result = game.act(playerIndex, action);
  assert.equal(result.ok, false, `${JSON.stringify(action)} should have been rejected`);
  if (code) {
    assert.equal(result.code, code, result.error);
  }
  if (ruleId) {
    assert.equal(result.rule, ruleId, result.error);
  }
  return result;
};
// Whoever has to act does the least possible: passes priority, attacks or blocks with nothing, picks the minimum.
// A player who is controlled by another has their decisions made by that player (see Turns.driver).
export function step(game: any) {
  const { pending } = game;
  if (!pending) {
    return ok(game, game.driver(game.prio), { type: 'pass' });
  }
  const seat = game.driver(pending.player);
  if (pending.kind === 'attackers') {
    return ok(game, seat, { type: 'declare_attackers', attackers: [] });
  }
  if (pending.kind === 'blockers') {
    return ok(game, seat, { type: 'declare_blockers', blocks: [] });
  }
  if (pending.kind === 'damage') {
    return ok(game, seat, {
      type: 'assign_damage',
      assignments: [{ to: pending.data.blockers[0].id, amount: pending.data.damage }],
    });
  }
  // A trigger that wants targets gets its first mode and the first candidate for each target.
  if (pending.kind === 'targets') {
    const [mode] = pending.data.modes;
    return ok(game, seat, {
      type: 'choose_targets',
      mode: mode.mode,
      targets: mode.targets.map((spec: any) => spec.candidates[0] ?? null),
    });
  }
  return ok(game, seat, {
    type: 'choose',
    ids: (pending.options ?? []).slice(0, pending.min ?? 0).map((other: any) => other.id),
  });
}
export function until(game: any, done: (game: any) => boolean, what = 'the expected state') {
  for (let i = 0; i < 200; i += 1) {
    if (done(game)) {
      return;
    }
    if (game.winner !== null) {
      break;
    }
    step(game);
  }
  assert.fail(`never reached ${what} (turn ${game.turn}, ${game.step})`);
}
// Player 0 attacks with the given permanents and player 1 blocks as listed; runs through combat damage.
export function combat(game: any, attackers: any[], blocks: [any, any][] = []) {
  until(game, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(game, 0, { type: 'declare_attackers', attackers: attackers.map(attack => attack.id) });
  until(game, x => x.pending?.kind === 'blockers' || x.step === 'main2', 'declare blockers');
  if (game.pending?.kind === 'blockers') {
    ok(game, 1, {
      type: 'declare_blockers',
      blocks: blocks.map(([blocker, attacker]) => ({ blocker: blocker.id, attacker: attacker.id })),
    });
  }
  until(game, x => x.step === 'main2' || x.winner !== null, 'the second main phase');
}
export const onBf = (game: any, permanent: any) => game.battlefield.includes(permanent);
export const inZone = (game: any, playerIndex: number, zone: string, name: string) =>
  game.players[playerIndex][zone].some((card: any) => card.name === name);
// Lets every player pass, and answers every question with the least, until nothing is left to resolve.
export const resolveAll = (game: any) =>
  until(game, x => !x.stack.length && !x.trigQ.length && !x.pending, 'the stack to empty');
// Waits for the next targets question and answers it.
export function chooseTargets(game: any, targets: (string | null)[], mode = 0) {
  until(game, x => x.pending?.kind === 'targets', 'a targets question');
  ok(game, game.pending.player, { type: 'choose_targets', mode, targets });
}
// Waits for the next question of this kind (a choice by default) and answers it with these ids.
export function chooseIds(game: any, ids: string[], kind = 'choose') {
  until(game, x => x.pending?.kind === kind, `a ${kind} question`);
  ok(game, game.pending.player, { type: 'choose', ids });
}
