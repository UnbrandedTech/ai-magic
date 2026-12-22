// Bargain: an optional extra cost paid as the spell is cast, by sacrificing an artifact, an enchantment or a token.
// It rides on the engine's kicker, so a cast with "kicked" and "sacrifice" was bargained.
import type { CardDef } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';

const FLAG = 'bargain';
// ponytail: a kicker's sacrifice is described by a Filter, which cannot say "of this type, or a token". While a
// game has a bargain card in it, every permanent that may be sacrificed for bargain carries this marker among its
// keywords and the filter asks for the marker. Give Filter a predicate if another cost needs the same.
const FODDER = 'bargain fodder';

/**
 * Marks a card as having bargain. Its script reads ctx.kicked, and a permanent reads cast.kicked.
 */
export const withBargain = (cardDef: CardDef) => {
  cardDef.kicker = { sac: { kw: FODDER }, text: 'bargain: sacrifice an artifact, an enchantment or a token' };
  cardDef.flags = [...(cardDef.flags ?? []), FLAG];
};

export const bargain: Mechanic = {
  name: 'bargain',
  uses: cardDef => !!cardDef.flags?.includes(FLAG),

  keywords(game, permanent, _cardDef, out) {
    if (permanent.token || game.hasType(permanent, 'artifact') || game.hasType(permanent, 'enchantment')) {
      out.add(FODDER);
    }
  },
};
