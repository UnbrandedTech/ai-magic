// Every card that is legal in Standard, whatever set it is from. It has no hand-written cards of its own yet; the
// two complete sets are part of Standard and bring theirs.
import { beam } from '../mechanics/beam.ts';
import { cases } from '../mechanics/case.ts';
import { classes } from '../mechanics/class.ts';
import { cycling } from '../mechanics/cycling.ts';
import { disguise } from '../mechanics/disguise.ts';
import { faces } from '../mechanics/faces.ts';
import { ninjutsu } from '../mechanics/ninjutsu.ts';
import { prepare } from '../mechanics/prepare.ts';
import { room } from '../mechanics/room.ts';
import { saga } from '../mechanics/saga.ts';
import { station } from '../mechanics/station.ts';
import type { SetPlugin } from '../sets.ts';

export const standard: SetPlugin = {
  code: 'standard',
  name: 'Standard',
  requires: ['fra', 'trk'],
  mechanics: [beam, cases, classes, cycling, disguise, faces, ninjutsu, prepare, room, saga, station],
};
