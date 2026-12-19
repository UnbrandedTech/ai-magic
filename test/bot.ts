// A random-but-legal player used by the tests: it only reads the same view an MCP client would get.
import { BASIC_LANDS, CARDS } from '../src/cards.ts';

const COLOR_OF: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export function randomDeck(rng: () => number, set?: string): string[] {
  const colors = Object.keys(COLOR_OF)
    .sort(() => rng() - 0.5)
    .slice(0, 2);
  const pool = Object.values(CARDS).filter(
    c => c.supported && !c.types.includes('land') && c.colors.every(x => colors.includes(x)) && (!set || c.set === set),
  );
  const deck: string[] = [];
  while (deck.length < 23) deck.push(pool[Math.floor(rng() * pool.length)].name);
  for (let i = 0; i < 17; i++) deck.push(COLOR_OF[colors[i % 2]]);
  void BASIC_LANDS;
  return deck;
}

const pick = <T>(rng: () => number, a: T[]) => a[Math.floor(rng() * a.length)];
function fill(rng: () => number, modes: any[]) {
  const ok = modes.filter(m => m.targets.every((t: any) => t.optional || t.candidates.length));
  const m = pick(rng, ok);
  return { mode: m.mode, targets: m.targets.map((t: any) => (t.candidates.length ? pick(rng, t.candidates) : null)) };
}
export function narrate(view: any, a: any): string {
  const name = (id: string) =>
    view.battlefield.find((p: any) => p.id === id)?.name ??
    view.players[view.you].hand?.find((c: any) => c.id === id)?.name ??
    view.players[view.you].graveyard.find((c: any) => c.id === id)?.name ??
    id;
  switch (a.type) {
    case 'pass':
      return "I'll pass priority.";
    case 'play_land':
      return `I'll play ${name(a.card)} as my land for the turn.`;
    case 'cast':
      return `I'll cast ${name(a.card)}${a.targets?.some(Boolean) ? `, targeting ${a.targets.filter(Boolean).map(name).join(' and ')}` : ''}.`;
    case 'activate':
      return `I'll activate ${name(a.permanent)}.`;
    case 'cycle':
      return `I'll cycle ${name(a.card)}.`;
    case 'declare_attackers':
      return a.attackers.length
        ? `I'm attacking with ${a.attackers.map(name).join(', ')}.`
        : "I won't attack this turn.";
    case 'declare_blockers':
      return a.blocks.length
        ? `${a.blocks.map((b: any) => `${name(b.blocker)} blocks ${name(b.attacker)}`).join('; ')}.`
        : 'No blocks.';
    default:
      return `I'll answer with ${JSON.stringify(a.ids ?? a.targets ?? [])}.`;
  }
}
export function botAction(view: any, rng: () => number): any {
  const d = view.decision;
  switch (d.answerWith) {
    case 'choose': {
      const n = d.min + Math.floor(rng() * (d.max - d.min + 1));
      const ids = d.options
        .map((o: any) => o.id)
        .filter((id: string) => id !== 'mulligan' || rng() < 0.1)
        .sort(() => rng() - 0.5)
        .slice(0, n);
      return { type: 'choose', ids };
    }
    case 'declare_attackers': {
      const attackers: string[] = d.canAttack.filter(() => rng() < 0.7);
      // Half of the attackers go after a planeswalker when the opponent has one.
      const attackTargets = Object.fromEntries(
        attackers.filter(() => d.planeswalkers?.length && rng() < 0.5).map(id => [id, pick(rng, d.planeswalkers)]),
      );
      return { type: 'declare_attackers', attackers, attackTargets };
    }
    case 'declare_blockers':
      return {
        type: 'declare_blockers',
        blocks: d.canBlock
          .filter(() => rng() < 0.4)
          .map((blocker: string) => ({ blocker, attacker: pick(rng, d.attackers) })),
      };
    case 'choose_targets':
      return { type: 'choose_targets', ...fill(rng, d.modes) };
    case 'assign_damage':
      return { type: 'assign_damage', assignments: [{ to: pick<any>(rng, d.blockers).id, amount: d.damage }] };
  }
  if (d.lands.length) return { type: 'play_land', card: d.lands[0] };
  const cast = (c: any) => {
    const kicked = !!c.kicker && rng() < 0.5 && (!c.sacrificeOptions || c.sacrificeOptions.length > 0);
    return {
      type: 'cast',
      card: c.card,
      ...fill(rng, c.modes),
      ...(c.beamOptions && { beam: pick(rng, c.beamOptions) }),
      ...(c.x && { x: Math.floor(rng() * 4) }),
      ...(kicked && { kicked }),
      ...(c.sacrificeOptions?.length && (kicked || !c.kicker) && { sacrifice: pick(rng, c.sacrificeOptions) }),
    };
  };
  const opts: any[] = [
    ...d.cast.map(cast),
    ...d.beam.map(cast),
    ...d.activate.map((a: any) => ({
      type: 'activate',
      permanent: a.permanent,
      ability: a.ability,
      ...fill(rng, a.modes),
      ...(a.x && { x: Math.floor(rng() * 2) }),
    })),
    ...d.cycle.map((c: any) => ({ type: 'cycle', card: c.card })),
  ];
  return opts.length && rng() < 0.75 ? pick(rng, opts) : { type: 'pass' };
}

// Picks the two deepest colors of a sealed pool and fills up to 40 cards with basic lands.
const LAND: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export function buildDeck(pool: any[]) {
  const colorsOf = (c: any) => [...new Set((c.manaCost.match(/[WUBRG]/g) ?? []) as string[])];
  const tally: Record<string, number> = {};
  for (const c of pool) for (const x of colorsOf(c)) tally[x] = (tally[x] ?? 0) + c.count;
  const two = Object.keys(tally)
    .sort((a, b) => tally[b] - tally[a])
    .slice(0, 2);
  const cards: { name: string; count: number }[] = [];
  let n = 0;
  for (const c of pool)
    if (!c.type.includes('Land') && colorsOf(c).every(x => two.includes(x)) && n < 23) {
      const k = Math.min(c.count, 23 - n);
      cards.push({ name: c.name, count: k });
      n += k;
    }
  cards.push(
    { name: LAND[two[0]], count: Math.ceil((40 - n) / 2) },
    { name: LAND[two[1]], count: Math.floor((40 - n) / 2) },
  );
  return cards;
}
