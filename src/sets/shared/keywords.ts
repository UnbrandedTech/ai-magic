/**
 * Keyword abilities and ability words that the compiler does not read from a card, for the cards that have them.
 *
 * @module
 */
import type { Activated, CardDef, Mode } from '../../cards.ts';
import { expends, parseCost } from '../../cards.ts';
import { fn, hooks, makeMode, trig } from './define.ts';

/**
 * "Whenever you expend N": triggers when the mana its controller has spent this turn reaches N.
 */
export const expend = (cardDef: CardDef, n: number, mode: Mode | Mode[]) =>
  cardDef.triggers.push(expends(n, [mode].flat()));

/**
 * CR 702.74: evoke. The card may be cast from hand for `cost` instead of its mana cost, and when it enters, if that
 * cost was paid, its controller sacrifices it. The sacrifice is an ordinary trigger, ordered with its others.
 */
export const evoke = (cardDef: CardDef, cost: string) => {
  cardDef.alt = { cost: parseCost(cost), text: `${cost} (evoke)` };
  cardDef.triggers.push({
    on: 'etb',
    when: (_game, permanent, event) => event.perm === permanent && !!permanent.cast?.alt,
    modes: [
      makeMode(
        'Evoke: sacrifice it.',
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            game.sacrifice(permanent);
          }
        }),
      ),
    ],
  });
};

/**
 * CR 702.101: extort, as a triggered ability of the card. It shows the card's own Extort line, found by its first
 * word, so a card that grants extort passes the text it wants shown instead.
 */
export const extort = (
  cardDef: CardDef,
  text = cardDef.text.split('\n').find(line => line.startsWith('Extort')) ?? '',
) =>
  trig(
    cardDef,
    'cast',
    makeMode(text, [], {
      op: 'ifDo',
      may: true,
      text,
      cost: { mana: parseCost('{W/B}') },
      after: makeMode(
        text,
        [],
        fn((game, ctx) => {
          // The opponent loses 1 life, and the life gained is what they actually lost.
          const opponent = game.players[1 - ctx.ctrl];
          const before = opponent.life;
          game.life(1 - ctx.ctrl, -1);
          if (before > opponent.life) {
            game.life(ctx.ctrl, before - opponent.life);
          }
        }),
      ),
    }),
  );

/**
 * CR 702.128: embalm with this mana cost, an ability of a card in a graveyard. A card with its own embalm adds it
 * with cardDef.zoneAbs.push({ zone: 'graveyard', ab: embalm(...) }), and an effect that gives embalm to a card for a
 * while passes it to game.giveCardAbility. The token is a copy of the card, white, a Zombie as well, and with no mana cost.
 */
export const embalm = (mana: string, text = `Embalm ${mana}`): Activated => ({
  cost: { mana: parseCost(mana), card: 'exile' },
  text,
  sorcery: true,
  modes: [
    makeMode(
      text,
      [],
      fn((game, ctx) => {
        const card = ctx.paid?.card;
        if (!card) {
          return;
        }
        game.copyToken(card.name, ctx.ctrl, {
          except: { colors: ['W'], manaCost: '', cost: parseCost(''), mv: 0, also: { subtypes: ['Zombie'] } },
        });
      }),
    ),
  ],
});

/**
 * CR 702.176: impending N. The card may be cast for `cost` instead of its mana cost, from any zone a permission that
 * does not set the cost lets it be cast from; then it enters with N time counters, is not a creature while it has
 * one, and loses one at the beginning of its controller's end step. Call it after any hand-written `entering` or
 * `types` hook of the card, which it keeps and adds to.
 * ponytail: while it is not a creature it has no subtypes, which assumes its subtypes are all creature types, as
 * every impending card's are.
 */
export const impending = (cardDef: CardDef, n: number, cost: string) => {
  cardDef.alt = { cost: parseCost(cost), text: `${cost} (impending ${n})` };
  const waiting = (permanent: any) => !!permanent.cast?.alt && (permanent.counters.time ?? 0) > 0;
  const entering = cardDef.h?.entering;
  hooks(cardDef).entering = (game, permanent) => {
    if (permanent.cast?.alt) {
      game.putCounters(permanent, 'time', n);
    }
    entering?.(game, permanent);
  };
  const types = cardDef.h?.types;
  hooks(cardDef).types = (game, source, permanent) =>
    (permanent === source &&
      waiting(permanent) && { types: cardDef.types.filter(type => type !== 'creature'), subs: [] }) ||
    types?.(game, source, permanent);
  cardDef.triggers.push({
    on: 'endStep',
    when: (_game, permanent, event) => event.player === permanent.ctrl && waiting(permanent),
    modes: [
      makeMode(
        'Impending: remove a time counter from it.',
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (!permanent || !waiting(permanent)) {
            return;
          }
          permanent.counters.time -= 1;
          game.event(`${game.label(permanent)} has ${permanent.counters.time} time counter(s).`);
        }),
      ),
    ],
  });
};
