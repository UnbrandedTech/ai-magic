// A random-but-legal player used by the tests: it only reads the same view an MCP client would get.
import './allSets.ts';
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
  while (deck.length < 23) {
    deck.push(pool[Math.floor(rng() * pool.length)].name);
  }
  for (let i = 0; i < 17; i += 1) {
    deck.push(COLOR_OF[colors[i % 2]]);
  }
  return deck;
}

const pick = <T>(rng: () => number, items: T[]) => items[Math.floor(rng() * items.length)];
function fill(rng: () => number, modes: any[]) {
  const ok = modes.filter(mode => mode.targets.every((target: any) => target.optional || target.candidates.length));
  const choice = pick(rng, ok);
  const used: { id: string; group?: number }[] = [];
  const targets: (string | null)[] = choice.targets.map((target: any) => {
    // Slots with the same distinct number are one instance of "target", so nothing is picked twice for them.
    const free = target.distinct
      ? target.candidates.filter(
          (id: string) => !used.some(other => other.id === id && other.group === target.distinct),
        )
      : target.candidates;
    const id = free.length ? pick<string>(rng, free) : null;
    if (id) {
      used.push({ id, group: target.distinct });
    }
    return id;
  });
  if (choice.total === undefined) {
    return { mode: choice.mode, targets };
  }
  // A divided effect: one for each target, and whatever is left over for the first of them. Each target needs at
  // least one, so targets past the total are left out.
  let kept = 0;
  for (let i = 0; i < targets.length; i += 1) {
    if (targets[i]) {
      kept += 1;
      if (kept > choice.total) {
        targets[i] = null;
      }
    }
  }
  const chosen = targets.filter(Boolean).length;
  let first = true;
  const divide = targets.map(id => {
    if (!id) {
      return 0;
    }
    const share = first ? choice.total - chosen + 1 : 1;
    first = false;
    return share;
  });
  return { mode: choice.mode, targets, ...(chosen > 1 && { divide }) };
}
// A mode whose slots follow X (slotsFromX) fills only as many of its leading slots as the X sent, and one that
// divides X (divideX) shares out the X itself; the bot keeps X no larger than the slots it has. Other actions are
// left as they are, so the random choices made for every other card do not change.
function followX(modes: any[], action: any) {
  const view = modes.find((mode: any) => mode.mode === action.mode);
  if (!view || (!view.slotsFromX && !view.divideX)) {
    return action;
  }
  let { x = 0 } = action;
  let targets: (string | null)[] = action.targets ?? [];
  if (view.slotsFromX) {
    const slots = view.targets.findIndex((slot: any) => !slot.distinct);
    x = Math.min(x, slots < 0 ? targets.length : slots);
    targets = targets.slice(0, x);
  }
  if (!view.divideX) {
    return { ...action, x, targets };
  }
  let left = x;
  targets = targets.map(id => {
    if (!id || !left) {
      return null;
    }
    left -= 1;
    return id;
  });
  const chosen = targets.filter(Boolean).length;
  const divide = targets.map((id, i) => {
    if (!id) {
      return 0;
    }
    return i === targets.findIndex(Boolean) ? x - chosen + 1 : 1;
  });
  return { ...action, x, targets, ...(chosen > 1 ? { divide } : { divide: undefined }) };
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
  if (action.type === 'declare_blockers') {
    return { type: 'declare_blockers', blocks: [] };
  }
  // Targets that a rule across all of them refused ("from a single graveyard"): none at all, which every slot that
  // may be left empty allows.
  // A spell cast as an effect resolves is stopped instead ("cancel"), which other target decisions ignore.
  if (action.type === 'choose_targets') {
    return { type: 'choose_targets', mode: action.mode, targets: [], cancel: true };
  }
  if (action.type === 'declare_attackers') {
    return { type: 'declare_attackers', attackers: [] };
  }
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
      const attackers: string[] = decision.canAttack.filter(
        (id: string) => rng() < 0.7 || decision.mustAttack?.includes(id),
      );
      // Half of the attackers go after a planeswalker when the opponent has one.
      const attackTargets = Object.fromEntries(
        attackers
          .filter(() => decision.planeswalkers?.length && rng() < 0.5)
          .map(id => [id, pick(rng, decision.planeswalkers)]),
      );
      // The bot pays no attack costs, and a creature that may not attack where it was sent goes after something it
      // may attack instead, or stays home.
      const barred: Record<string, string[]> = decision.cannotAttack ?? {};
      const sent = attackers.filter(id => {
        if (decision.attackCosts?.[id]) {
          return false;
        }
        const banned = barred[id] ?? [];
        const open = (decision.planeswalkers ?? []).filter((walker: string) => !banned.includes(walker));
        if (attackTargets[id] && banned.includes(attackTargets[id])) {
          delete attackTargets[id];
        }
        if (!attackTargets[id] && banned.some(target => target.startsWith('P'))) {
          if (!open.length) {
            return false;
          }
          [attackTargets[id]] = open;
        }
        return true;
      });
      return { type: 'declare_attackers', attackers: sent, attackTargets };
    }
    case 'declare_blockers': {
      const random: { blocker: string; attacker: string }[] = decision.canBlock
        .filter(() => rng() < 0.4)
        .map((blocker: string) => ({ blocker, attacker: pick(rng, decision.attackers) }));
      // With an attacker that must be blocked or a creature that must block, the empty fallback is illegal too, so a
      // random pairing the blocker can't legally make (a flyer, say) is dropped instead of spoiling the whole
      // declaration.
      const bound = decision.mustBlock?.length || Object.keys(decision.mustBlockWith ?? {}).length;
      let blocks = bound
        ? random.filter(block => decision.blockOptions[block.attacker]?.includes(block.blocker))
        : random;
      // A creature that must block if able blocks where it was told to, or the first attacker it can block, first.
      for (const [blocker, told] of Object.entries(decision.mustBlockWith ?? {})) {
        const attacker =
          told === 'any'
            ? decision.attackers.find((id: string) => decision.blockOptions[id]?.includes(blocker))
            : (told as string);
        if (!attacker) {
          continue;
        }
        blocks = [{ blocker, attacker }, ...blocks.filter(block => block.blocker !== blocker)];
      }
      // An attacker that must be blocked gets every creature that is able to block it and is doing nothing else.
      for (const attacker of decision.mustBlock ?? []) {
        for (const blocker of decision.blockOptions[attacker]) {
          if (!blocks.some(block => block.blocker === blocker)) {
            blocks.push({ blocker, attacker });
          }
        }
      }
      // The bot pays no block costs, and leaves alone an attacker it has too few or too many blockers for.
      const kept = blocks.filter(block => !decision.blockCosts?.[block.attacker]?.[block.blocker]);
      const counts = (attacker: string) => kept.filter(block => block.attacker === attacker).length;
      const fits = (block: { blocker: string; attacker: string }) => {
        const limit = decision.blockLimits?.[block.attacker];
        return !limit || (counts(block.attacker) >= (limit.least ?? 0) && counts(block.attacker) <= (limit.most ?? 99));
      };
      return { type: 'declare_blockers', blocks: kept.filter(fits) };
    }
    case 'choose_targets': {
      // A spell cast as an effect resolves lists its choices as a cast option does: the bot takes X = 0, no kicker,
      // and the first permanent it may sacrifice when the spell's additional cost needs one. Without the kicker a
      // slot that only a kicked spell may fill (a gift's target) must stay empty, so the bot leaves every optional
      // slot of such a spell empty.
      const filled = fill(rng, decision.modes);
      const slots = decision.modes.find((mode: any) => mode.mode === filled.mode)?.targets ?? [];
      return followX(decision.modes, {
        type: 'choose_targets',
        ...filled,
        ...(decision.kicker && {
          targets: filled.targets.map((id: string | null, i: number) => (slots[i]?.optional ? null : id)),
        }),
        ...(decision.x && { x: 0 }),
        ...(decision.sacrificeOptions && { sacrifice: decision.sacrificeMany ? [] : decision.sacrificeOptions[0] }),
      });
    }
    case 'assign_damage':
      return {
        type: 'assign_damage',
        assignments: [{ to: pick<any>(rng, decision.blockers).id, amount: decision.damage }],
      };
    case 'name_card':
      return { type: 'name_card', name: pick(rng, decision.examples) };
    default:
      break; // the player has priority, which the rest of this function handles
  }
  if (decision.lands.length) {
    return { type: 'play_land', card: decision.lands[0] };
  }
  const cast = (option: any) => {
    const kicked = !!option.kicker && rng() < 0.5 && (!option.sacrificeOptions || option.sacrificeOptions.length > 0);
    return followX(option.modes, {
      type: 'cast',
      card: option.card,
      ...fill(rng, option.modes),
      ...(option.face && { face: option.face }),
      ...(option.beamOptions && { beam: pick(rng, option.beamOptions) }),
      ...(option.x && { x: Math.floor(rng() * 4) }),
      ...(kicked && { kicked }),
      ...(option.sacrificeOptions?.length &&
        !option.sacrificeMany &&
        (kicked || !option.kicker) && { sacrifice: pick(rng, option.sacrificeOptions) }),
      ...(option.sacrificeMany && { sacrifice: option.sacrificeOptions.filter(() => rng() < 0.3) }),
      ...(option.alt &&
        (option.altOnly || rng() < 0.5) && { alt: option.altOptions ? pick(rng, option.altOptions) : true }),
      ...(option.permit !== undefined && { permit: option.permit }),
      // Casualty and conspire are optional costs that copy the spell: half the time the bot pays them.
      ...(option.casualtyOptions && rng() < 0.5 && { casualty: pick(rng, option.casualtyOptions) }),
      ...(option.conspireOptions && rng() < 0.5 && { conspire: option.conspireOptions.slice(0, 2) }),
      // A card that asks which colours were spent: sometimes ask for two of one colour the bot can make.
      ...(option.spend &&
        rng() < 0.5 && {
          spend: Array(2).fill(pick(rng, Object.keys(view.players[view.you].availableMana.sourcesByColor).concat('C'))),
        }),
    });
  };

  const opts: any[] = [
    ...decision.cast.map(cast),
    ...(decision.beam ?? []).map(cast),
    ...decision.activate.map((action: any) =>
      followX(action.modes, {
        type: 'activate',
        permanent: action.permanent,
        ability: action.ability,
        ...fill(rng, action.modes),
        ...(action.x && { x: Math.floor(rng() * 2) }),
      }),
    ),
    ...(decision.cycle ?? []).map((option: any) => ({ type: 'cycle', card: option.card })),
    ...(decision.foretell ?? []).map((option: any) => ({ type: 'foretell', card: option.card })),
    ...(decision.plot ?? []).map((option: any) => ({ type: 'plot', card: option.card })),
    ...(decision.ninjutsu ?? []).map((option: any) => ({
      type: 'ninjutsu',
      card: option.card,
      attacker: pick(rng, option.attackers),
    })),
  ];
  return opts.length && rng() < 0.75 ? pick(rng, opts) : { type: 'pass' };
}

// Picks the two deepest colors of a sealed pool and fills up to 40 cards with basic lands.
const LAND: Record<string, string> = { W: 'Plains', U: 'Island', B: 'Swamp', R: 'Mountain', G: 'Forest' };
export function buildDeck(pool: any[]) {
  const colorsOf = (card: any) => [...new Set((card.manaCost.match(/[WUBRG]/g) ?? []) as string[])];
  const tally: Record<string, number> = {};
  for (const card of pool) {
    for (const x of colorsOf(card)) {
      tally[x] = (tally[x] ?? 0) + card.count;
    }
  }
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
