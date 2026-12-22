/**
 * Abilities that an Equipment gives the creature it is attached to.
 *
 * @module
 */
import type { CardDef, Mode, Trigger } from '../../cards.ts';
import type { Ctx, G } from './define.ts';
import { namedToken } from './tokens.ts';

/**
 * 'Equipped creature has "Whenever this creature attacks, ..."': the ability is the creature's own (see Boost.gains), so
 * the creature's controller controls it, `ctx.source` is the creature, and `when` is asked about the creature.
 */
export const bearerAttacks = (cardDef: CardDef, mode: Mode, when?: Trigger['when']) => {
  const name = namedToken(`"${cardDef.name}"`, { text: mode.text, triggers: [{ on: 'attacks', modes: [mode], when }] });
  cardDef.attach = { p: 0, t: 0, kws: [], ...cardDef.attach, gains: [name] };
};

/**
 * The Equipment of that name on the creature whose ability this is, for an ability that names the Equipment.
 * Once the creature has left, it is the one that was attached to it as it left.
 * ponytail: one that has been moved to another creature in the meantime is not found; remember which Equipment gave
 * the ability if something can ever attach it at instant speed.
 */
export const gearOf = (game: G, ctx: Ctx, cardDef: CardDef) => {
  const last = game.lki(ctx.source)?.attachments;
  return game.battlefield.find(
    (x: any) => (last ? last.includes(x.id) : x.attached === ctx.source) && game.nameOf(x) === cardDef.name,
  );
};
