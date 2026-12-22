// Spree: as the spell is cast its controller chooses one or more of its modes and pays the additional cost printed
// beside each one chosen. Every legal combination is one mode of the spell, and casting it goes through a route
// of this mechanic so that the extra costs are added to whatever the spell would otherwise cost.
import { type CardDef, type Cost, def, type Mode, parseCost } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { costText, RuleError } from '../engine/types.ts';

const FLAG = 'spree';
const EXTRA = new WeakMap<Mode, Cost>();
const CHOSEN = new WeakMap<Mode, number[]>();

const add = (first: Cost, second: Cost): Cost => ({
  generic: first.generic + second.generic,
  pips: [...first.pips, ...second.pips],
});
// One mode made of several chosen together; the targets of later modes follow those of earlier ones.
const join = (parts: Mode[]): Mode => {
  const targets = parts.flatMap(part => part.targets);
  let shift = 0;
  const effects = parts.flatMap(part => {
    const base = shift;
    shift += part.targets.length;
    return part.effects.map(effect => {
      if (typeof effect.t === 'number') {
        return { ...effect, t: effect.t + base };
      }
      if (effect.op !== 'fn' || !base) {
        return effect;
      }
      return {
        op: 'fn',
        fn: (game: any, ctx: any) =>
          effect.fn(game, Object.assign(Object.create(ctx), { targets: ctx.targets.slice(base) })),
      };
    });
  });
  return { text: parts.map(part => part.text).join(' '), targets, effects };
};

/**
 * Gives a card its spree modes, in printed order. The spell's modes become every non-empty combination of them.
 * `distinct` marks a mode whose targets are one phrase such as "two target creatures", so its slots share a group
 * and the same object cannot fill two of them.
 */
export const withSpree = (cardDef: CardDef, parts: { cost: string; mode: Mode; distinct?: boolean }[]) => {
  const modes: Mode[] = [];
  const grouped = parts.map(({ mode, distinct }, i) =>
    distinct ? mode.targets.map(spec => ({ ...spec, group: `spree${i}` })) : mode.targets,
  );
  for (let mask = 1; mask < 2 ** parts.length; mask += 1) {
    const picked = parts.map((_, i) => i).filter(i => mask & (2 ** i)); // eslint-disable-line no-bitwise
    const mode = join(
      picked.map(i => ({ ...parts[i].mode, targets: grouped[i], text: `+ ${parts[i].cost} — ${parts[i].mode.text}` })),
    );
    EXTRA.set(
      mode,
      picked.reduce((sum, i) => add(sum, parseCost(parts[i].cost)), { generic: 0, pips: [] } as Cost),
    );
    CHOSEN.set(mode, picked);
    modes.push(mode);
  }
  Object.assign(cardDef, { modes, flags: [...(cardDef.flags ?? []), FLAG] });
};
/**
 * Which of the card's printed modes a spell on the stack was cast with, as their positions on the card.
 */
export const chosenModes = (mode: Mode): number[] => CHOSEN.get(mode) ?? [];

// What the spell costs through the permission it is being cast with, before the spree costs.
const baseCost = (cardDef: CardDef, held: any): Cost => {
  if (held.free) {
    return { generic: 0, pips: [] };
  }
  const cost: Cost = held.cost ?? cardDef.cost;
  return { generic: cost.generic + (held.more ?? 0), pips: cost.pips };
};
const holding = (game: any, playerIndex: number, id: any) => {
  try {
    return game.holding(playerIndex, id);
  } catch (error) {
    if (!(error instanceof RuleError)) {
      throw error;
    }
    return undefined;
  }
};

export const spree: Mechanic = {
  name: 'spree',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  route(game, playerIndex, action) {
    const held = holding(game, playerIndex, action.card);
    const cardDef = held && def(held.c.name);
    if (!cardDef?.flags?.includes(FLAG)) {
      return undefined;
    }
    const mode = cardDef.modes![cardDef.modes!.length === 1 ? 0 : action.mode];
    if (!mode) {
      return undefined; // the cast itself reports the missing mode
    }
    return {
      card: held.c,
      zone: held.zone,
      cost: add(baseCost(cardDef, held), EXTRA.get(mode)!),
      exclude: [],
      exileAfter: !!held.exile,
      note: '',
      check() {},
      pay() {
        if (held.once) {
          held.once.used.permit = game.turn;
        }
      },
    };
  },

  // The engine lists a spree card at its printed cost with every combination; keep the combinations the player
  // can pay for and has targets for, and show what each one costs.
  legal(game, playerIndex, out) {
    out.cast = out.cast.flatMap((option: any) => {
      const cardDef = def(option.name);
      if (!cardDef?.flags?.includes(FLAG) || option.plotted) {
        return [option];
      }
      const held = holding(game, playerIndex, option.card);
      if (!held) {
        return [];
      }
      const base = baseCost(cardDef, held);
      const modes = option.modes
        .filter((view: any) => view.targets.every((slot: any) => slot.optional || slot.candidates.length))
        .map((view: any) => ({
          view,
          // The price adds what permanents in play make the spell cost more or less.
          cost: game.price(
            playerIndex,
            { ...cardDef, cost: { ...cardDef.cost, x: false }, addSac: undefined },
            add(base, EXTRA.get(cardDef.modes![view.mode])!),
            {},
            undefined,
            [],
          ).cost,
        }))
        .filter(({ cost }: { cost: Cost }) => game.plan(playerIndex, cost))
        .map(({ view, cost }: { view: any; cost: Cost }) => ({ ...view, cost: costText(cost) }));
      return modes.length ? [{ ...option, cost: `${costText(base)} plus the cost of each mode chosen`, modes }] : [];
    });
  },
};
