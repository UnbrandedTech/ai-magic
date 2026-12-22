// Cards with two faces or halves. An adventurer card, a modal double-faced card or a split card is cast from hand
// as one of the faces its definition lists, by sending "face" with the cast; the spell, and the permanent it
// becomes, is then that face. A resolved Adventure waits in exile, from where the card may be cast. A transforming
// permanent turns to its other face and back.
import { def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import type { Card, CardRef, Perm } from '../engine/types.ts';

export const faces: Mechanic = {
  name: 'faces',
  uses: cardDef => !!(cardDef.faces || cardDef.back),

  // ponytail: a face is chosen only for a card cast from hand. A card cast from anywhere else is cast as itself,
  // which is what an adventurer card in exile needs, or as the face its permission names (Terms.face). No Standard
  // card has a land on its second face, so "play_land" takes no face either.
  // A face the card's definition does not list is left for another mechanic to claim (a warp face a permanent
  // gives); the engine refuses the cast when none does.
  route(game, playerIndex, action) {
    if (action.face === undefined) {
      return undefined;
    }
    const card: Card | undefined = game.players[playerIndex].hand.find(
      (entry: Card) => entry.id === action.card || entry.name === action.card,
    );
    if (!card || !def(card.name).faces?.includes(action.face)) {
      return undefined;
    }
    return {
      card,
      face: action.face,
      zone: game.players[playerIndex].hand,
      cost: def(action.face).cost,
      exclude: [],
      exileAfter: false,
      note: ` as ${action.face}`,
      check() {},
      pay() {},
    };
  },

  legal(game, playerIndex, out) {
    for (const card of game.players[playerIndex].hand as Card[]) {
      for (const face of def(card.name).faces ?? []) {
        const option = game.castOption(playerIndex, card, def(face).cost, face);
        if (option) {
          out.cast.push(option);
        }
      }
    }
  },

  // CR 715.3d: a resolved Adventure is exiled, and for as long as it stays there its controller may play the card.
  resolved(game, item) {
    if (!game.spellDef(item).subtypes.includes('Adventure') || item.exileAfter) {
      return false;
    }
    const card = item.card!;
    game.players[card.owner].exile.push(card);
    game.grant(card, { by: item.ctrl, zone: 'exile' });
    game.event(`${card.name} is exiled on an adventure. ${game.pname(item.ctrl)} may play it from exile.`);
    return true;
  },

  ops: {
    transform(game, _effect, _ctx, permanent) {
      if (permanent) {
        game.transform(permanent);
      }
    },
    // "Return it to the battlefield transformed": the source if it is still on the battlefield, which is exiled
    // first, or else the card that was exiled to pay for this, whose graveyard ability this is or that died to trigger
    // it, while it is still the object it was then (CR 400.7).
    returnTransformed(game, effect, ctx) {
      const source = game.perm(ctx.source);
      const ref: CardRef | undefined = ctx.paid?.ref ?? ctx.ev?.ref;
      if (!source && !game.same(ref)) {
        return;
      }
      const card: Card = source?.card ?? ref!.card;
      if (source) {
        game.leave(source, 'exile');
      }
      const { back } = def(card.name);
      if (!back || !['exile', 'graveyard'].includes(game.whereIs(card)?.name)) {
        return;
      }
      game.take(card);
      game.enter(card, effect.yours ? ctx.ctrl : card.owner, {
        face: back,
        tapped: effect.tapped,
        ...(effect.counters && { counters: effect.counters }),
        // The cards exiled to craft it (CR 702.167), which "the exiled cards used to craft it" means.
        afterEntering: (made: Perm) => {
          if (ctx.paid?.materials) {
            made.crafted = ctx.paid.materials;
          }
        },
      });
    },
  },
};
