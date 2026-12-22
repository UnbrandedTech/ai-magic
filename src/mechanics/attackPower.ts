// "Whenever you attack with creatures with total power N or greater for the first time each turn" counts attacks
// made before the card was on the battlefield too, so this mechanic notes the total power of every attack this turn
// as it is declared, in the turn's log as `attackPower`, whether or not a card that asks is there yet.
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'attackPower';
export const attackPowerCard = (cardDef: { flags?: string[] }) => {
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};
/**
 * The total power of each attack declared this turn, in order. While the attack is being announced its own total is
 * already the last one, so an ability that triggers on it can read it here.
 */
export const attackTotals = (game: any): number[] => game.turnLog.attackPower ?? [];

// Sets up the listener for this turn, once. It only listens: it notes each attack's total and never triggers, and the
// engine tells these listeners before any permanent hears the attack.
const listen = (game: any) => {
  if (game.turnTrigs.some((trigger: any) => trigger.name === FLAG)) {
    return;
  }
  game.turnTrigs.push({
    on: 'attackAny',
    ctrl: game.active,
    name: FLAG,
    text: '',
    test: () => {
      const total = (game.combat?.attackers ?? []).reduce(
        (sum: number, entry: any) => sum + game.power(game.perm(entry.id)),
        0,
      );
      game.turnLog.attackPower = [...attackTotals(game), total];
      return false;
    },
  });
};

export const attackPower: Mechanic = {
  name: FLAG,
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  // Every combat of a turn comes after its first main phase, so the listener is set up there for the turn. A game
  // that switches the mechanic on later, when a card from outside the decks enters, starts listening then.
  step(game, step) {
    if (step === 'main1') {
      listen(game);
    }
  },
  entering(game) {
    listen(game);
  },
};
