// Helpers for the rules tests. Each test builds a small board by hand, then drives the engine through its public
// act() entry point, so what is being tested is the engine's ruling and not a particular card's script.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Game } from '../../src/engine.ts';

// Every test names the Comprehensive Rules numbers it exercises; the coverage test reads this registry.
export const covered = new Map<string, string[]>();
export function rule(numbers: string | string[], title: string, fn: () => void | Promise<void>) {
  const list = [numbers].flat();
  for (const n of list) covered.set(n, [...(covered.get(n) ?? []), title]);
  test(`CR ${list.join(', ')}: ${title}`, fn);
}

// A two-player game on turn 1, first main phase, with player 0 to act. Decks are all one basic land so that
// nothing random matters; cards a test needs are placed directly with put() and hand().
export function game(land0 = 'Forest', land1 = 'Forest') {
  const g: any = new Game('rules', ['A', 'B'], [Array(40).fill(land0), Array(40).fill(land1)], 1, 0);
  g.fullControl = true; // no automatic passing or choosing either
  g.hasActions = () => true; // no automatic passing: the tests pass priority themselves, so nothing resolves behind their back
  while (g.pending) g.act(g.pending.player, { type: 'choose', ids: ['keep'] });
  assert.equal(g.step, 'main1');
  return g;
}
export const card = (g: any, pi: number, name: string) => ({ id: g.newId('c'), name, owner: pi });
// Puts a permanent straight onto the battlefield, untapped and able to attack, without its enters triggers.
export function put(
  g: any,
  pi: number,
  name: string,
  o: { sick?: boolean; tapped?: boolean; token?: boolean; kws?: string[]; attachTo?: string } = {},
) {
  const p = g.enter(card(g, pi, name), pi, { token: o.token, attachTo: o.attachTo });
  g.trigQ.length = 0;
  p.sick = !!o.sick;
  p.tapped = !!o.tapped;
  if (o.kws) grant(g, p, ...o.kws);
  return p;
}
export const lands = (g: any, pi: number, name: string, n: number) => Array.from({ length: n }, () => put(g, pi, name));
export const hand = (g: any, pi: number, name: string) => {
  const c = card(g, pi, name);
  g.players[pi].hand.push(c);
  return c;
};
// Gives a permanent keywords for the whole game, by wrapping the engine's keyword lookup for this one game.
export function grant(g: any, p: any, ...kws: string[]) {
  (p.testKws ??= []).push(...kws);
  if (g.kwsPatched) return;
  const original = g.kws.bind(g);
  g.kws = (x: any) => {
    const k = original(x);
    for (const w of x.testKws ?? []) k.add(w);
    return k;
  };
  g.kwsPatched = true;
}
export const ok = (g: any, pi: number, a: any) => {
  const r = g.act(pi, a);
  assert.ok(r.ok, `${JSON.stringify(a)} was rejected: ${r.code} ${r.error}`);
};
export const rejected = (g: any, pi: number, a: any, code?: string, cr?: string) => {
  const r = g.act(pi, a);
  assert.equal(r.ok, false, `${JSON.stringify(a)} should have been rejected`);
  if (code) assert.equal(r.code, code, r.error);
  if (cr) assert.equal(r.rule, cr, r.error);
  return r;
};
// Whoever has to act does the least possible: passes priority, attacks or blocks with nothing, picks the minimum.
export function step(g: any) {
  const p = g.pending;
  if (!p) return ok(g, g.prio, { type: 'pass' });
  if (p.kind === 'attackers') return ok(g, p.player, { type: 'declare_attackers', attackers: [] });
  if (p.kind === 'blockers') return ok(g, p.player, { type: 'declare_blockers', blocks: [] });
  if (p.kind === 'damage')
    return ok(g, p.player, {
      type: 'assign_damage',
      assignments: [{ to: p.data.blockers[0].id, amount: p.data.damage }],
    });
  return ok(g, p.player, { type: 'choose', ids: (p.options ?? []).slice(0, p.min ?? 0).map((o: any) => o.id) });
}
export function until(g: any, done: (g: any) => boolean, what = 'the expected state') {
  for (let i = 0; i < 200; i++) {
    if (done(g)) return;
    if (g.winner !== null) break;
    step(g);
  }
  assert.fail(`never reached ${what} (turn ${g.turn}, ${g.step})`);
}
// Player 0 attacks with the given permanents and player 1 blocks as listed; runs through combat damage.
export function combat(g: any, attackers: any[], blocks: [any, any][] = []) {
  until(g, x => x.pending?.kind === 'attackers', 'declare attackers');
  ok(g, 0, { type: 'declare_attackers', attackers: attackers.map(p => p.id) });
  until(g, x => x.pending?.kind === 'blockers' || x.step === 'main2', 'declare blockers');
  if (g.pending?.kind === 'blockers')
    ok(g, 1, {
      type: 'declare_blockers',
      blocks: blocks.map(([blocker, attacker]) => ({ blocker: blocker.id, attacker: attacker.id })),
    });
  until(g, x => x.step === 'main2' || x.winner !== null, 'the second main phase');
}
export const onBf = (g: any, p: any) => g.bf.includes(p);
export const inZone = (g: any, pi: number, zone: string, name: string) =>
  g.players[pi][zone].some((c: any) => c.name === name);
