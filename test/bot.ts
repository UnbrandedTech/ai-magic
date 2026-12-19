// A random-but-legal player used by the tests: it only reads the same view an MCP client would get.
import { CARDS } from '../src/cards.ts';

const COLOR_OF: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export function randomDeck(rng: () => number, set?: string): string[] {
  const colors = Object.keys(COLOR_OF)
    .sort(() => rng() - 0.5)
    .slice(0, 2);
  const pool = Object.values(CARDS).filter(
    card =>
      card.supported &&
      !card.types.includes('land') &&
      card.colors.every(x => colors.includes(x)) &&
      (!set || card.set === set),
  );
  const deck: string[] = [];
  while (deck.length < 23) deck.push(pool[Math.floor(rng() * pool.length)].name);
  for (let i = 0; i < 17; i += 1) deck.push(COLOR_OF[colors[i % 2]]);
  return deck;
}

const pick = <T>(rng: () => number, items: T[]) => items[Math.floor(rng() * items.length)];
function fill(rng: () => number, modes: any[]) {
  const ok = modes.filter(mode => mode.targets.every((target: any) => target.optional || target.candidates.length));
  const choice = pick(rng, ok);
  return {
    mode: choice.mode,
    targets: choice.targets.map((target: any) => (target.candidates.length ? pick(rng, target.candidates) : null)),
  };
}
export function narrate(view: any, action: any): string {
  const name = (id: string) =>
    view.battlefield.find((permanent: any) => permanent.id === id)?.name ??
    view.players[view.you].hand?.find((card: any) => card.id === id)?.name ??
    view.players[view.you].graveyard.find((card: any) => card.id === id)?.name ??
    id;
  switch (action.type) {
    case 'pass':
      return "I'll pass priority.";
    case 'play_land':
      return `I'll play ${name(action.card)} as my land for the turn.`;
    case 'cast':
      return `I'll cast ${name(action.card)}${action.targets?.some(Boolean) ? `, targeting ${action.targets.filter(Boolean).map(name).join(' and ')}` : ''}.`;
    case 'activate':
      return `I'll activate ${name(action.permanent)}.`;
    case 'cycle':
      return `I'll cycle ${name(action.card)}.`;
    case 'declare_attackers':
      return action.attackers.length
        ? `I'm attacking with ${action.attackers.map(name).join(', ')}.`
        : "I won't attack this turn.";
    case 'declare_blockers':
      return action.blocks.length
        ? `${action.blocks.map((block: any) => `${name(block.blocker)} blocks ${name(block.attacker)}`).join('; ')}.`
        : 'No blocks.';
    default:
      return `I'll answer with ${JSON.stringify(action.ids ?? action.targets ?? [])}.`;
  }
}
// What a bot sends after the engine rejected its random action: the same declaration with nothing in it, or a pass.
export function fallbackAction(action: any): any {
  if (action.type === 'declare_blockers') return { type: 'declare_blockers', blocks: [] };
  if (action.type === 'declare_attackers') return { type: 'declare_attackers', attackers: [] };
  return { type: 'pass' };
}
export function botAction(view: any, rng: () => number): any {
  const { decision } = view;
  switch (decision.answerWith) {
    case 'choose': {
      const n = decision.min + Math.floor(rng() * (decision.max - decision.min + 1));
      const ids = decision.options
        .map((other: any) => other.id)
        .filter((id: string) => id !== 'mulligan' || rng() < 0.1)
        .sort(() => rng() - 0.5)
        .slice(0, n);
      return { type: 'choose', ids };
    }
    case 'declare_attackers': {
      const attackers: string[] = decision.canAttack.filter(() => rng() < 0.7);
      // Half of the attackers go after a planeswalker when the opponent has one.
      const attackTargets = Object.fromEntries(
        attackers
          .filter(() => decision.planeswalkers?.length && rng() < 0.5)
          .map(id => [id, pick(rng, decision.planeswalkers)]),
      );
      return { type: 'declare_attackers', attackers, attackTargets };
    }
    case 'declare_blockers':
      return {
        type: 'declare_blockers',
        blocks: decision.canBlock
          .filter(() => rng() < 0.4)
          .map((blocker: string) => ({ blocker, attacker: pick(rng, decision.attackers) })),
      };
    case 'choose_targets':
      return { type: 'choose_targets', ...fill(rng, decision.modes) };
    case 'assign_damage':
      return {
        type: 'assign_damage',
        assignments: [{ to: pick<any>(rng, decision.blockers).id, amount: decision.damage }],
      };
    default:
      break; // the player has priority, which the rest of this function handles
  }
  if (decision.lands.length) return { type: 'play_land', card: decision.lands[0] };
  const cast = (option: any) => {
    const kicked = !!option.kicker && rng() < 0.5 && (!option.sacrificeOptions || option.sacrificeOptions.length > 0);
    return {
      type: 'cast',
      card: option.card,
      ...fill(rng, option.modes),
      ...(option.beamOptions && { beam: pick(rng, option.beamOptions) }),
      ...(option.x && { x: Math.floor(rng() * 4) }),
      ...(kicked && { kicked }),
      ...(option.sacrificeOptions?.length &&
        (kicked || !option.kicker) && { sacrifice: pick(rng, option.sacrificeOptions) }),
    };
  };
  const opts: any[] = [
    ...decision.cast.map(cast),
    ...decision.beam.map(cast),
    ...decision.activate.map((action: any) => ({
      type: 'activate',
      permanent: action.permanent,
      ability: action.ability,
      ...fill(rng, action.modes),
      ...(action.x && { x: Math.floor(rng() * 2) }),
    })),
    ...decision.cycle.map((option: any) => ({ type: 'cycle', card: option.card })),
  ];
  return opts.length && rng() < 0.75 ? pick(rng, opts) : { type: 'pass' };
}

// Picks the two deepest colors of a sealed pool and fills up to 40 cards with basic lands.
const LAND: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export function buildDeck(pool: any[]) {
  const colorsOf = (card: any) => [...new Set((card.manaCost.match(/[WUBRG]/g) ?? []) as string[])];
  const tally: Record<string, number> = {};
  for (const card of pool) for (const x of colorsOf(card)) tally[x] = (tally[x] ?? 0) + card.count;
  const two = Object.keys(tally)
    .sort((first, second) => tally[second] - tally[first])
    .slice(0, 2);
  const cards: { name: string; count: number }[] = [];
  let n = 0;
  for (const card of pool) {
    if (!card.type.includes('Land') && colorsOf(card).every(x => two.includes(x)) && n < 23) {
      const k = Math.min(card.count, 23 - n);
      cards.push({ name: card.name, count: k });
      n += k;
    }
  }
  cards.push(
    { name: LAND[two[0]], count: Math.ceil((40 - n) / 2) },
    { name: LAND[two[1]], count: Math.floor((40 - n) / 2) },
  );
  return cards;
}
