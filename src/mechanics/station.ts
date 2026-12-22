// Station: tap another creature you control to put charge counters equal to its power on the Spacecraft. With
// enough charge counters the Spacecraft gains keywords and, unless the card says otherwise, becomes a creature.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { err, type Perm } from '../engine/types.ts';
import { crewValue } from './crew.ts';

const charged = (permanent: Perm, cardDef: CardDef) =>
  !!cardDef.station && cardDef.station.at > 0 && (permanent.counters.charge ?? 0) >= cardDef.station.at;

export const station: Mechanic = {
  name: 'station',
  uses: cardDef => !!cardDef.station,

  isCreature: (_game, permanent, cardDef) => charged(permanent, cardDef) && !cardDef.station!.never,

  keywords(_game, permanent, cardDef, out) {
    if (charged(permanent, cardDef)) {
      for (const keyword of cardDef.station!.kws) {
        out.add(keyword);
      }
    }
  },

  abilities(_game, _permanent, cardDef, out) {
    if (!cardDef.station?.at) {
      return;
    }
    out.push({
      cost: {},
      sorcery: true,
      kind: 'station',
      text: `Station: tap another untapped creature you control to put charge counters equal to its power on this Spacecraft (creature at ${cardDef.station.at}+).`,
      modes: [
        {
          text: 'Station',
          targets: [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you', other: true } }],
          effects: [],
        },
      ],
    });
  },

  // Only an untapped creature can be tapped for station.
  abilityOption(game, activated, modes) {
    if (activated.modes[0].text !== 'Station') {
      return true;
    }
    const [slot] = modes[0].targets;
    slot.candidates = slot.candidates.filter((id: string) => !game.perm(id).tapped);
    return slot.candidates.length > 0;
  },

  activating(game, _playerIndex, permanent, ability, _mode, targets) {
    if (ability.modes[0].text !== 'Station') {
      return undefined;
    }
    const crew: Perm = game.perm(targets[0]);
    if (crew.tapped) {
      throw err('already_tapped', `${game.label(crew)} is already tapped and cannot station.`);
    }
    return {
      exclude: [crew.id],
      paid() {
        game.tap(crew);
        // Its power, unless a `crews` hook says it stations for some other amount.
        const power = crewValue(game, crew, permanent, 'station');
        return {
          mode: {
            text: `Put ${power} charge counter(s) on ${game.defOf(permanent).name}.`,
            targets: [],
            effects: [{ op: 'counters', kind: 'charge', n: Math.max(0, power), t: 'self' }],
          },
          targets: [],
        };
      },
    };
  },
};
