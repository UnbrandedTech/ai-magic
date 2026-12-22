// Amass, a keyword action (CR 701.47): the player puts N +1/+1 counters on an Army they control, which becomes
// the named creature type as well. A player with no Army first creates a 0/0 black Army creature token of that type.
import { type Effect, tokenName } from '../cards.ts';

/**
 * `then` is handed the Army that was amassed.
 */
export const amassNow = (
  game: any,
  playerIndex: number,
  n: number,
  type = 'Goblin',
  then: (army: any) => void = () => {},
) => {
  const armies = () =>
    game.battlefield.filter(
      (permanent: any) => permanent.ctrl === playerIndex && game.subtypes(permanent).includes('Army'),
    );
  if (!armies().length) {
    const name = tokenName(`${type} Army`, 0, 0, ['B'], [type, 'Army'], false, []);
    game.createTokens(playerIndex, [{ name, n: 1 }]);
  }
  game.pickPerms(playerIndex, `Amass ${type}s ${n}: choose an Army you control.`, armies(), 1, 1, ([army]: any[]) => {
    if (!army) {
      return;
    }
    if (n > 0) {
      game.putCounters(army, '+1/+1', n);
    }
    if (!game.subtypes(army).includes(type)) {
      army.perma = [...(army.perma ?? []), { p: 0, t: 0, kws: [], add: [type] }];
    }
    game.event(`${game.pname(playerIndex)} amasses ${type}s ${n}.`);
    then(army);
  });
};

/**
 * The effect of an ability whose controller amasses a fixed number.
 */
export const amassFx = (n: number, type = 'Goblin'): Effect => ({
  op: 'fn',
  fn: (game: any, ctx: any) => amassNow(game, ctx.ctrl, n, type),
});
