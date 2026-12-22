// For abilities that ask how many creature spells of one creature type a player has cast this turn ("your first
// Human creature spell each turn"). The engine's `cast:<type>` record counts every spell of that type, which takes
// in a kindred spell with changeling, so this mechanic keeps `castCreature:<type>` beside it. It counts through a
// listener of the game's own that it sets up the first time a player casts a spell, a permanent enters or a main
// phase begins.
// ponytail: a spell cast before the first main phase of the game, before any permanent has entered and through
// another mechanic's way of casting (which keeps this one's route from being asked), is not counted. Set the
// listener up as the game starts if the engine ever gives mechanics a hook for that.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'creatureSpellTypes';
export const withCreatureSpellTypes = (cardDef: CardDef) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * How many creature spells with this creature type the player has cast this turn.
 */
export const creatureSpellsCast = (game: any, playerIndex: number, type: string) =>
  game.players[playerIndex].stats[`castCreature:${type}`] ?? 0;

const listen = (game: any) => {
  if (game.creatureSpellTypes) {
    return;
  }
  game.creatureSpellTypes = true;
  // A turn trigger whose test only counts and never answers, so it lasts the whole game and is never put on the stack.
  game.turnTrigs.push({
    on: 'cast',
    ctrl: 0,
    name: 'creature spell types',
    text: '',
    until: Number.POSITIVE_INFINITY,
    test: (event: any) => {
      if (event.d.types.includes('creature')) {
        for (const type of new Set<string>(event.d.subtypes)) {
          game.bump(event.player, `castCreature:${type}`);
        }
      }
      return false;
    },
  });
};

export const creatureSpellTypes: Mechanic = {
  name: 'creature spell types',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),
  route(game) {
    listen(game);
    return undefined;
  },
  step: listen,
  entering: listen,
};
