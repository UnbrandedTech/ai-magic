// Saddle N: tap any number of other untapped creatures you control with total power N or more, at sorcery speed.
// The Mount becomes saddled until end of turn, and it remembers which creatures saddled it this turn. Tapping a
// creature for saddle is not a {T} cost, so a creature that arrived this turn can do it.
import type { Activated, CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Perm } from '../engine/types.ts';
import { crewValue } from './crew.ts';

const SADDLE = new WeakMap<CardDef, Activated>();

const riders = (game: any, mount: Perm): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) =>
      permanent !== mount && permanent.ctrl === mount.ctrl && !permanent.tapped && game.isCreature(permanent),
  );
// The total the creatures count for as they saddle the Mount: their power, unless a `crews` hook says otherwise.
const total = (game: any, permanents: Perm[], mount: Perm) =>
  permanents.reduce((sum, permanent) => sum + crewValue(game, permanent, mount, 'saddle'), 0);
const state = (game: any, mount: Perm): { turn: number; by: string[] } | undefined => {
  const { saddle: saddled } = mount as any;
  return saddled?.turn === game.turn ? saddled : undefined;
};

export const isSaddled = (game: any, mount: Perm) => !!state(game, mount);
/**
 * The creatures that saddled this Mount this turn and are still on the battlefield.
 */
export const saddlers = (game: any, mount: Perm): Perm[] =>
  (state(game, mount)?.by ?? []).map(id => game.perm(id)).filter(Boolean);

/**
 * Marks a card as a Mount with saddle N. `first` runs when it becomes saddled for the first time in a turn.
 */
export const withSaddle = (cardDef: CardDef, n: number, first?: (game: any, mount: Perm) => void) => {
  SADDLE.set(cardDef, {
    cost: {
      extra: {
        can: (game, mount) => total(game, riders(game, mount), mount) >= n,
        // One creature at a time: until the total power is enough a creature must be chosen, and after that the
        // player may add more or stop.
        pay(game, mount, playerIndex, paid, next) {
          const picked: Perm[] = [];
          // Each creature tapped is announced with the `saddled` event, naming it (`perm`), the Mount and the player.
          const done = () => {
            for (const permanent of picked) {
              game.tap(permanent);
            }
            for (const permanent of picked) {
              game.emit('saddled', { perm: permanent, mount, player: playerIndex });
            }
            Object.assign(paid, { saddlers: picked.map(permanent => permanent.id) });
            next();
          };
          const step = () => {
            const enough = total(game, picked, mount) >= n;
            const left = riders(game, mount).filter(permanent => !picked.includes(permanent));
            if (enough && !left.length) {
              done();
              return;
            }
            game.choose(
              playerIndex,
              `Saddle ${n}: choose a creature to tap (total power so far ${total(game, picked, mount)}).${enough ? ' Choose none to stop.' : ''}`,
              left.map(permanent => ({ id: permanent.id, label: game.label(permanent) })),
              enough ? 0 : 1,
              1,
              ([id]: string[]) => {
                if (!id) {
                  done();
                  return;
                }
                picked.push(game.perm(id));
                step();
              },
            );
          };
          step();
        },
      },
    },
    sorcery: true,
    kind: 'saddle',
    text: `Saddle ${n}`,
    modes: [
      {
        text: 'This Mount becomes saddled until end of turn.',
        targets: [],
        effects: [
          {
            op: 'fn',
            fn: (game: any, ctx: any) => {
              const mount: Perm | undefined = game.perm(ctx.source);
              if (!mount) {
                return;
              }
              const before = state(game, mount);
              Object.assign(mount, {
                saddle: { turn: game.turn, by: [...(before?.by ?? []), ...(ctx.paid?.saddlers ?? [])] },
              });
              game.event(`${game.label(mount)} becomes saddled until end of turn.`);
              if (!before) {
                first?.(game, mount);
              }
            },
          },
        ],
      },
    ],
  });
};

export const saddle: Mechanic = {
  name: 'saddle',
  uses: cardDef => SADDLE.has(cardDef),

  abilities(_game, _permanent, cardDef, out) {
    const ability = SADDLE.get(cardDef);
    if (ability) {
      out.push(ability);
    }
  },
};
