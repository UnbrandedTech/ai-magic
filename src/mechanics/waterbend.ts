// Waterbend {N}: a cost of N generic mana which the player may also pay by tapping untapped artifacts and creatures
// they control, each one paying for {1}. Each payment raises a "waterbend" event for cards that watch for it.
//
// An ability's waterbend cost is paid as the ability is activated, and the player is asked what to tap. A spell's
// additional waterbend cost is part of casting it: the cast action may carry "waterbend", a list of the ids of the
// permanents to tap, and without that list permanents are tapped only when the player's mana is not enough.
import type { Activated, CardDef, Cost } from '../cards.ts';
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { err, type Perm } from '../engine/types.ts';

type Game = any;
type Extra = NonNullable<Activated['cost']['extra']>;

const generic = (n: number): Cost => ({ generic: n, pips: [] });

/**
 * The untapped artifacts and creatures a player could tap to help. Those with no mana ability of their own come
 * first, since tapping one of them gives up nothing else.
 */
export const helpers = (game: Game, playerIndex: number, exclude: string[] = []): Perm[] =>
  game.battlefield
    .filter(
      (permanent: Perm) =>
        permanent.ctrl === playerIndex &&
        !permanent.tapped &&
        !exclude.includes(permanent.id) &&
        (game.isCreature(permanent) || game.hasType(permanent, 'artifact')),
    )
    .sort((first: Perm, second: Perm) => game.defOf(first).mana.length - game.defOf(second).mana.length);

// The most generic mana, up to `cap`, the player can produce without the listed permanents.
const manaWithout = (game: Game, playerIndex: number, cap: number, exclude: string[]) => {
  for (let n = cap; n > 0; n -= 1) {
    if (game.plan(playerIndex, generic(n), 0, exclude)) {
      return n;
    }
  }
  return 0;
};

/**
 * The most a player could pay towards a waterbend cost right now.
 */
export const waterbendMost = (game: Game, playerIndex: number, cap: number, exclude: string[] = []) => {
  const list = helpers(game, playerIndex, exclude);
  const ids = [...exclude, ...list.map(permanent => permanent.id)];
  return Math.min(cap, list.length + manaWithout(game, playerIndex, cap, ids));
};
export const canWaterbend = (game: Game, playerIndex: number, n: number, exclude: string[] = []) =>
  waterbendMost(game, playerIndex, n, exclude) >= n;

/**
 * Pays waterbend {n}: asks which artifacts and creatures to tap, and pays the rest with mana. Whatever the player
 * answers can be paid, because the fewest they may choose is what their other mana sources cannot cover.
 */
export const payWaterbend = (game: Game, playerIndex: number, n: number, exclude: string[], next: () => void) => {
  const done = () => {
    game.bump(playerIndex, 'waterbent');
    game.emit('waterbend', { player: playerIndex, n });
    next();
  };
  if (n <= 0) {
    done();
    return;
  }
  const list = helpers(game, playerIndex, exclude);
  const ids = [...exclude, ...list.map(permanent => permanent.id)];
  const least = Math.max(0, n - manaWithout(game, playerIndex, n, ids));
  const most = Math.min(n, list.length);
  const settle = (chosen: Perm[]) => {
    for (const permanent of chosen) {
      game.tap(permanent);
    }
    const rest = n - chosen.length;
    if (rest > 0) {
      game.pay(playerIndex, game.plan(playerIndex, generic(rest), 0, exclude));
    }
    game.event(
      `${game.pname(playerIndex)} waterbends {${n}}${chosen.length ? `, tapping ${chosen.map(permanent => game.label(permanent)).join(', ')}` : ''}.`,
    );
    done();
  };
  if (!most) {
    settle([]);
    return;
  }
  game.choose(
    playerIndex,
    `Waterbend {${n}}: choose artifacts and creatures to tap. Each pays for {1}; the rest is paid with mana.`,
    list.map(permanent => ({ id: permanent.id, label: game.label(permanent) })),
    Math.min(least, most),
    most,
    (chosen: string[]) => settle(chosen.map(id => game.perm(id))),
  );
};

/**
 * The cost of an activated ability with "Waterbend {N}". `tap` says the ability also has {T} in its cost, so the
 * source cannot be one of the permanents tapped to help.
 */
export const waterbendCost = (n: number, tap = false): Extra => ({
  can: (game, permanent, playerIndex) => canWaterbend(game, playerIndex, n, tap && permanent.id ? [permanent.id] : []),
  pay: (game, _permanent, playerIndex, _paid, next) => payWaterbend(game, playerIndex, n, [], next),
});

/**
 * "Waterbend {X}" on an ability: the player chooses X, from `min` up to what they can pay, and `paid.x` holds it.
 */
export const waterbendX = (min = 0): Extra => ({
  can: (game, _permanent, playerIndex) => canWaterbend(game, playerIndex, min),
  pay: (game, _permanent, playerIndex, paid, next) => {
    const most = waterbendMost(game, playerIndex, 99);
    game.choose(
      playerIndex,
      'Waterbend {X}: choose the value of X.',
      Array.from({ length: most - min + 1 }, (_, i) => ({ id: String(min + i), label: `X = ${min + i}` })),
      1,
      1,
      ([id]: string[]) => {
        Object.assign(paid, { x: Number(id) });
        payWaterbend(game, playerIndex, Number(id), [], next);
      },
    );
  },
});

// ------------------------------------------------------------------ spells with a waterbend cost

const SPELLS = new Map<string, { n: number | 'X'; optional: boolean }>();

/**
 * Gives a spell "As an additional cost to cast this spell, [you may] waterbend {N}". The engine's own casting code
 * charges it as mana: a fixed cost as more generic mana, {X} as an X in the cost, and an optional one as a kicker,
 * so `ctx.kicked` says whether it was paid. The mechanic below adds the tapping of artifacts and creatures.
 */
export const spellWaterbend = (cardDef: CardDef, n: number | 'X', optional = false) => {
  SPELLS.set(cardDef.name, { n, optional });
  if (n === 'X') {
    Object.assign(cardDef, { cost: { ...cardDef.cost, x: true } });
  } else if (optional) {
    Object.assign(cardDef, { kicker: { mana: generic(n), text: `waterbend {${n}}` } });
  }
  cardDef.h ??= {};
  const { less, onCast } = cardDef.h;
  if (n !== 'X' && !optional) {
    cardDef.h.less = (game, playerIndex, targets, kicked) => (less?.(game, playerIndex, targets, kicked) ?? 0) - n;
  }
  cardDef.h.onCast = (game, item) => {
    onCast?.(game, item);
    const paid = n === 'X' ? item.x > 0 : !optional || item.kicked;
    if (paid) {
      game.bump(item.ctrl, 'waterbent');
      game.emit('waterbend', { player: item.ctrl });
    }
  };
};

// What the card costs before its waterbend cost, on the terms the player holds it on.
const baseCost = (cardDef: CardDef, held: any): Cost => {
  if (held?.free) {
    return generic(0);
  }
  const cost: Cost = held?.cost ?? cardDef.cost;
  return { generic: cost.generic + (held?.more ?? 0), pips: cost.pips };
};

export const waterbend: Mechanic = {
  name: 'waterbend',
  uses: cardDef => /\bwaterbend/i.test(cardDef.text),

  // Claims the casting of a spell with a waterbend cost when permanents are tapped to help pay it.
  // ponytail: a card cast this way from outside the hand keeps its permission's cost and its exile afterwards, but
  // not a finality counter or "mana of any type"; no card in Standard combines those with a waterbend cost.
  route(game, playerIndex, action) {
    let held: any;
    try {
      held = game.holding(playerIndex, action.card);
    } catch {
      return undefined; // the ordinary casting code reports the missing card
    }
    const cardDef = def(held.c.name);
    const info = SPELLS.get(cardDef.name);
    if (!info) {
      return undefined;
    }
    let need = info.optional && !action.kicked ? 0 : info.n;
    if (need === 'X') {
      need = Number.isInteger(action.x) && action.x > 0 ? (action.x as number) : 0;
    }
    const base = baseCost(cardDef, held);
    const tags = cardDef.types.join(' ');
    let chosen: Perm[] = [];
    if (Array.isArray(action.waterbend)) {
      chosen = action.waterbend.map((id: string) => game.perm(id));
    } else if (need > 0) {
      // No list was sent: tap permanents only if mana alone falls short, and then as few as will do.
      let cost: Cost;
      try {
        ({ cost } = game.price(playerIndex, cardDef, base, action, undefined, []));
      } catch {
        return undefined;
      }
      if (game.plan(playerIndex, cost, 0, [], tags)) {
        return undefined;
      }
      const list = helpers(game, playerIndex);
      for (let k = 1; k <= Math.min(need, list.length); k += 1) {
        const ids = list.slice(0, k).map(permanent => permanent.id);
        if (game.plan(playerIndex, { ...cost, generic: cost.generic - k }, 0, ids, tags)) {
          chosen = list.slice(0, k);
          break;
        }
      }
    }
    if (!chosen.length) {
      return undefined;
    }
    const limit = need;
    return {
      card: held.c,
      zone: held.zone,
      cost: { generic: base.generic - chosen.length, pips: base.pips },
      exclude: chosen.filter(Boolean).map(permanent => permanent.id),
      exileAfter: !!held.exile,
      note: ` (tapping ${chosen.length} to waterbend)`,
      check() {
        if (chosen.length > limit || new Set(chosen).size !== chosen.length) {
          throw err('bad_action', `"waterbend" lists up to ${limit} different permanents for this spell.`);
        }
        for (const permanent of chosen) {
          if (
            !permanent ||
            permanent.ctrl !== playerIndex ||
            permanent.tapped ||
            !(game.isCreature(permanent) || game.hasType(permanent, 'artifact'))
          ) {
            throw err('bad_action', '"waterbend" must list untapped artifacts and creatures you control.');
          }
        }
      },
      pay() {
        for (const permanent of chosen) {
          game.tap(permanent);
        }
      },
    };
  },

  // A spell with a fixed waterbend cost may be castable only because of what can be tapped for it.
  legal(game, playerIndex, out) {
    const permits: any[] = game.permits(playerIndex);
    for (const card of [...game.players[playerIndex].hand, ...permits.map(held => held.c)]) {
      const cardDef = def(card.name);
      const info = SPELLS.get(cardDef.name);
      if (!info) {
        continue;
      }
      const list = helpers(game, playerIndex);
      let option = out.cast.find(entry => entry.card === card.id);
      if (!option && typeof info.n === 'number' && !info.optional && list.length) {
        const base = baseCost(
          cardDef,
          permits.find(held => held.c === card),
        );
        option = game.castOption(playerIndex, card, {
          generic: base.generic - Math.min(info.n, list.length),
          pips: base.pips,
        });
        if (option) {
          out.cast.push(option);
        }
      }
      if (option) {
        option.waterbend =
          'optional: send "waterbend" with the ids of untapped artifacts and creatures to tap; each pays {1} of the waterbend cost';
        option.waterbendOptions = list.map(permanent => permanent.id);
      }
    }
  },
};
