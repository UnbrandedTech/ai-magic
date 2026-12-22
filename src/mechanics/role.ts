// Roles: Aura tokens with the subtype Role, each a fixed set of abilities for the creature it enchants. A creature
// keeps only the newest Role each player has put on it (CR 704.5y); the older ones go to the graveyard.
import { blank, type CardDef, type Mode, TOKENS } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'role';
export type RoleName = 'Cursed' | 'Monster' | 'Royal' | 'Sorcerer' | 'Virtuous' | 'Wicked' | 'Young Hero';

const hostOf = (game: any, aura: any) => game.perm(aura.attached);
// An ability the Role gives its creature triggers for the creature's controller, with the creature as its source.
const hostTrigger = (game: any, host: any, mode: Mode) =>
  game.trigQ.push({
    id: game.newId('t'),
    ctrl: host.ctrl,
    source: host.id,
    name: game.defOf(host).name,
    kws: game.kws(host),
    trig: { on: 'fn', modes: [mode] },
  });
const fnMode = (text: string, apply: (game: any, ctx: any) => void): Mode => ({
  text,
  targets: [],
  effects: [{ op: 'fn', fn: apply }],
});

// Scry 1, for the Sorcerer Role: the top card stays or goes to the bottom.
function roleScry(game: any, playerIndex: number) {
  const player = game.players[playerIndex];
  const [top] = player.library;
  game.bump(playerIndex, 'scried');
  game.emit('scry', { player: playerIndex });
  if (!top) {
    return;
  }
  game.choose(
    playerIndex,
    `Scry 1: you look at ${top.name}.`,
    [
      { id: 'top', label: 'Leave it on top' },
      { id: 'bottom', label: 'Put it on the bottom' },
    ],
    1,
    1,
    ([id]: string[]) => {
      if (id === 'bottom') {
        game.move(top, 'bottom');
      }
    },
    true,
  );
}

const define = (name: RoleName, text: string, overrides: Partial<CardDef>) => {
  TOKENS[`${name} Role`] = {
    ...blank(`${name} Role`),
    token: true,
    typeLine: 'Token Enchantment — Aura Role',
    types: ['enchantment'],
    subtypes: ['Aura', 'Role'],
    enchant: { types: ['creature'] },
    text,
    flags: [FLAG],
    ...overrides,
  };
};

define('Cursed', 'Enchant creature. The creature has base power and toughness 1/1.', {
  h: {
    // ponytail: the base 1/1 is written onto the creature when the Role arrives and taken off when it leaves,
    // because a static ability cannot set base power and toughness. A Role never moves to another creature.
    entering(game, aura) {
      const host = hostOf(game, aura);
      if (!host) {
        return;
      }
      const base = { p: 0, t: 0, kws: [], base: [1, 1] as [number, number] };
      host.perma = [...(host.perma ?? []), base];
      aura.onLeave = [
        ...(aura.onLeave ?? []),
        () => {
          host.perma = (host.perma ?? []).filter((boost: any) => boost !== base);
        },
      ];
    },
  },
});
define('Monster', 'Enchant creature. The creature gets +1/+1 and has trample.', {
  attach: { p: 1, t: 1, kws: ['trample'] },
});
define('Royal', 'Enchant creature. The creature gets +1/+1 and has ward {1}.', {
  attach: { p: 1, t: 1, kws: [] },
  triggers: [
    {
      on: 'targeted',
      modes: [],
      // Ward {1} for the creature: the engine reads ward from a card's own definition, so the Role answers the
      // event itself and puts the ward trigger on the stack above whatever targeted its creature.
      when(game, aura, event) {
        const host = hostOf(game, aura);
        if (!host || event.perm !== host || event.by === host.ctrl) {
          return false;
        }
        const item = game.stack.findLast((entry: any) => entry.ctrl === event.by && entry.targets.includes(host.id));
        if (!item) {
          return false;
        }
        const text = `Counter ${item.name} unless its controller pays {1}.`;
        game.stack.push({
          id: game.newId('s'),
          ctrl: host.ctrl,
          name: `${game.defOf(host).name} ward trigger`,
          kind: 'ability',
          mode: { text, targets: [], effects: [{ op: 'counter', id: item.id, unless: 1 }] },
          targets: [],
          source: host.id,
          text,
        });
        game.event(`${game.label(host)}'s ward triggers: ${text}`);
        return false;
      },
    },
  ],
});
define('Sorcerer', 'Enchant creature. The creature gets +1/+1 and scries 1 for its controller whenever it attacks.', {
  attach: { p: 1, t: 1, kws: [] },
  triggers: [
    {
      on: 'attacks',
      modes: [],
      when(game, aura, event) {
        const host = hostOf(game, aura);
        if (host && event.perm === host) {
          hostTrigger(
            game,
            host,
            fnMode('Scry 1.', (_game, ctx) => roleScry(game, ctx.ctrl)),
          );
        }
        return false;
      },
    },
  ],
});
define('Virtuous', 'Enchant creature. The creature gets +1/+1 for each enchantment you control.', {
  h: {
    boost(game, aura, permanent) {
      if (aura.attached !== permanent.id) {
        return undefined;
      }
      const n = game.battlefield.filter(
        (other: any) => other.ctrl === aura.ctrl && game.hasType(other, 'enchantment'),
      ).length;
      return { p: n, t: n };
    },
  },
});
define(
  'Wicked',
  'Enchant creature. The creature gets +1/+1. When this Role goes to a graveyard from the battlefield, each opponent loses 1 life.',
  {
    attach: { p: 1, t: 1, kws: [] },
    triggers: [
      {
        on: 'leaves',
        modes: [fnMode('Each opponent loses 1 life.', (game, ctx) => game.life(1 - ctx.ctrl, -1))],
        when: (_game, aura, event) => event.perm === aura && event.to === 'graveyard',
      },
    ],
  },
);
define(
  'Young Hero',
  'Enchant creature. Whenever the creature attacks, if its toughness is 3 or less, it gets a +1/+1 counter.',
  {
    triggers: [
      {
        on: 'attacks',
        modes: [],
        when(game, aura, event) {
          const host = hostOf(game, aura);
          if (host && event.perm === host && game.toughness(host) <= 3) {
            hostTrigger(
              game,
              host,
              fnMode('If its toughness is 3 or less, put a +1/+1 counter on it.', () => {
                if (game.here(host) && game.toughness(host) <= 3) {
                  game.putCounters(host, '+1/+1', 1);
                }
              }),
            );
          }
          return false;
        },
      },
    ],
  },
);

export const isRole = (game: any, permanent: any) => !!game.defOf(permanent).flags?.includes(FLAG);
/**
 * Creates a Role token attached to the creature. Returns the token, or nothing when the creature has gone or while a
 * player answers a question about token replacements first (see createNamed in src/sets/shared/tokens.ts).
 */
export const createRole = (game: any, playerIndex: number, name: RoleName, host: any) => {
  if (!host || !game.here(host) || !game.isCreature(host)) {
    return undefined;
  }
  return game.createTokens(playerIndex, [{ name: `${name} Role`, n: 1, opts: { attachTo: host.id } }])[0];
};

export const role: Mechanic = {
  name: 'role',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // The older of two Roles the same player controls on one creature is put into its owner's graveyard.
  sba(game, permanent, cardDef) {
    if (!cardDef.flags?.includes(FLAG) || !permanent.attached) {
      return false;
    }
    const field: any[] = game.battlefield;
    const newer = field
      .slice(field.indexOf(permanent) + 1)
      .some(other => other.attached === permanent.attached && other.ctrl === permanent.ctrl && isRole(game, other));
    if (newer) {
      game.leave(permanent, 'graveyard');
    }
    return newer;
  },
};
