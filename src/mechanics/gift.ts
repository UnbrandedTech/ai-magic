// Gift: as the spell is cast its controller may promise the opponent a gift. A promised gift is handed over before
// the spell's other effects, or when the permanent enters. The promise rides on the engine's kicker with nothing
// more to pay, so a cast with "kicked" promised the gift.
import { type CardDef, type Effect, tokenName } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

export type Gift = 'card' | 'Food' | 'Treasure' | 'tapped Fish';
const PREFIX = 'gift:';
const giftOf = (cardDef: CardDef) =>
  cardDef.flags?.find(flag => flag.startsWith(PREFIX))?.slice(PREFIX.length) as Gift | undefined;

/**
 * The opponent of `giver` receives the gift, and abilities that watch for a gift being given hear about it.
 */
export const giveGift = (game: any, giver: number, what: Gift) => {
  const opponent = 1 - giver;
  game.event(`${game.pname(giver)} gives ${game.pname(opponent)} a gift: a ${what}.`);
  if (what === 'card') {
    game.draw(opponent, 1);
  } else {
    const name = what === 'tapped Fish' ? tokenName('Fish', 1, 1, ['U'], ['Fish'], false, []) : what;
    game.createTokens(opponent, [{ name, n: 1, tapped: what === 'tapped Fish' }]);
  }
  game.emit('gift', { player: giver });
};

/**
 * Marks a card as having gift. A spell's own script must start with giftFx; a permanent is handled below.
 */
export const withGift = (cardDef: CardDef, what: Gift) => {
  cardDef.kicker = { text: `nothing more, and promise your opponent a gift (a ${what})` };
  cardDef.flags = [...(cardDef.flags ?? []), PREFIX + what];
};
/**
 * The first effect of a spell with gift: hands over the gift if it was promised.
 */
export const giftFx = (what: Gift): Effect => ({
  op: 'fn',
  fn: (game: any, ctx: any) => {
    if (ctx.kicked) {
      giveGift(game, ctx.ctrl, what);
    }
  },
});

export const gift: Mechanic = {
  name: 'gift',
  uses: cardDef => !!giftOf(cardDef),

  entered(game, permanent, cardDef) {
    const what = giftOf(cardDef);
    if (!what || !permanent.cast?.kicked) {
      return;
    }
    const { ctrl } = permanent;
    game.stackFnLater(
      ctrl,
      cardDef.name,
      `The gift was promised: your opponent gets a ${what}.`,
      () => giveGift(game, ctrl, what),
      permanent.id,
    );
  },
};
