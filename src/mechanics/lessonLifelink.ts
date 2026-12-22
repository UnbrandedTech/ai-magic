import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

/**
 * The flag "lessonLifelink" on a permanent: Lesson spells its controller controls have lifelink. A spell's own
 * keywords are read as it resolves, so each Lesson spell on the stack carries lifelink while the flag's controller
 * controls it, and loses what this mechanic gave it once that stops being so. The mark is kept on the stack item, so
 * it survives a saved game.
 */
export const lessonLifelink: Mechanic = {
  name: 'lessonLifelink',
  uses: cardDef => !!cardDef.flags?.includes('lessonLifelink'),
  sba(game: any) {
    for (const item of game.stack) {
      if (item.kind !== 'spell') {
        continue;
      }
      const wanted = def(item.name).subtypes.includes('Lesson') && !!game.has(item.ctrl, 'lessonLifelink');
      if (wanted === !!item.lessonLifelink) {
        continue;
      }
      const kws = [...(item.kws ?? [])];
      if (wanted) {
        kws.push('lifelink');
      } else {
        kws.splice(kws.indexOf('lifelink'), 1);
      }
      item.kws = kws;
      item.lessonLifelink = wanted;
    }
    return false;
  },
};
