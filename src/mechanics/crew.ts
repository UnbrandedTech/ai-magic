// Crew: tap any number of other untapped creatures you control with total power N or more, and the Vehicle becomes
// an artifact creature until end of turn (CR 702.122). Tapping a creature for crew is not a {T} cost, so a creature
// that came under its controller's control this turn can do it.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';

const CREW = new Map<string, { n: number; once?: boolean }>();

/**
 * Marks a Vehicle as having crew N. With `once`, the crew ability can be activated only once each turn.
 */
export const withCrew = (cardDef: CardDef, n: number, options: { once?: boolean } = {}) => {
  CREW.set(cardDef.name, { n, ...options });
};

/**
 * What a creature counts for as it crews, saddles or stations (`kind`) a permanent: its power, unless a `crews`
 * hook says otherwise ("as though its power were 2 greater", "using its toughness rather than its power").
 * ponytail: the first hook with an answer wins; two such effects on one creature would apply in timestamp order.
 */
export const crewValue = (game: any, creature: Perm, vehicle: Perm, kind: 'crew' | 'saddle' | 'station') => {
  for (const source of game.holders('h:crews')) {
    const value = game.defOf(source).h?.crews?.(game, source, creature, vehicle, kind);
    if (value !== undefined) {
      return value;
    }
  }
  return game.power(creature);
};

/**
 * Which creatures crewed which Vehicle this turn, by permanent id, including creatures that have left since.
 */
export const crewedThisTurn = (game: any): Record<string, string[]> => {
  if (game.crewing?.turn !== game.turn) {
    game.crewing = { turn: game.turn, by: {} };
  }
  return game.crewing.by;
};
export const crewedBy = (game: any, vehicle: Perm): string[] => crewedThisTurn(game)[vehicle.id] ?? [];

const crewers = (game: any, vehicle: Perm): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) =>
      permanent !== vehicle && permanent.ctrl === vehicle.ctrl && !permanent.tapped && game.isCreature(permanent),
  );

export const crew: Mechanic = {
  name: 'crew',
  uses: cardDef => CREW.has(cardDef.name),

  abilities(game, permanent, cardDef, out) {
    const printed = CREW.get(cardDef.name);
    // A Vehicle that has lost all its abilities has no crew ability either.
    if (printed === undefined || game.blanked(permanent)) {
      return;
    }
    const need = printed.n;
    out.push({
      cost: {
        extra: {
          can: (inner, vehicle) =>
            crewers(inner, vehicle).reduce((total, other) => total + crewValue(inner, other, vehicle, 'crew'), 0) >=
            need,
          // One creature at a time, until the tapped creatures have enough power between them. Each one tapped is
          // announced with the `crewed` event, which names the creature (`perm`), the Vehicle and its controller.
          pay(inner, vehicle, playerIndex, _paid, next) {
            const more = (total: number) => {
              if (total >= need) {
                next();
                return;
              }
              inner.pickPerms(
                playerIndex,
                `Crew ${need}: choose a creature to tap (total power so far ${total}).`,
                crewers(inner, vehicle),
                1,
                1,
                ([other]: Perm[]) => {
                  if (!other) {
                    next();
                    return;
                  }
                  const value = crewValue(inner, other, vehicle, 'crew');
                  inner.tap(other);
                  const log = crewedThisTurn(inner);
                  log[vehicle.id] = [...(log[vehicle.id] ?? []), other.id];
                  inner.emit('crewed', { perm: other, vehicle, player: playerIndex });
                  more(total + value);
                },
              );
            };
            more(0);
          },
        },
      },
      text: `Crew ${need}`,
      kind: 'crew',
      ...(printed.once && { once: true }),
      modes: [
        {
          text: `Crew ${need}: this Vehicle becomes an artifact creature until end of turn.`,
          targets: [],
          effects: [
            {
              op: 'fn',
              fn: (inner: any, ctx: any) => {
                inner.perm(ctx.source)?.mods.push({ p: 0, t: 0, kws: [], add: ['creature'] });
              },
            },
          ],
        },
      ],
    });
  },
};
