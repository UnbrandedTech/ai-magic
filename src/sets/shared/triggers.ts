/**
 * Standard triggered abilities, one helper for each event the engine raises often. Each takes the card and then what
 * `trig` takes after the event: the mode or modes, and any other part of the trigger (`when`, `once`). Without a
 * `when` the engine's own test says which events the ability answers (hearsByDefault in zones.ts), and the comment on
 * each helper says what that is. An event with no helper here is still `trig(cardDef, 'event', ...)`.
 *
 * @module
 */
import type { CardDef, Mode, Trigger } from '../../cards.ts';
import { trig } from './define.ts';

const on =
  (event: string) =>
  (cardDef: CardDef, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
    trig(cardDef, event, modes, extra);

/**
 * "When this permanent enters."
 */
export const onEtb = on('etb');
/**
 * A permanent enters. It is always given a `when`, which is asked about every permanent that enters, as `event.perm`.
 */
export const onEnters = on('enters');
/**
 * "Whenever a creature you control enters", this one included.
 */
export const onCreatureEnters = on('creatureEnters');
/**
 * A permanent leaves the battlefield. It is always given a `when`, which is asked about every permanent that leaves,
 * as `event.perm`, with the zone it went to as `event.to`.
 */
export const onLeaves = on('leaves');
/**
 * "When this creature dies."
 */
export const onDies = on('dies');
/**
 * "Whenever a creature dies", this one included, whoever controlled it.
 */
export const onCreatureDies = on('creatureDies');
/**
 * "Whenever another creature dies", whoever controlled it.
 */
export const onOtherCreatureDies = on('otherCreatureDies');
/**
 * "Whenever this creature attacks."
 */
export const onAttacks = on('attacks');
/**
 * "Whenever you attack": once for each combat in which you declare an attacker.
 */
export const onAttackAny = on('attackAny');
/**
 * Combat damage is dealt to a player: with no `when`, to you. "Whenever this creature deals combat damage to a
 * player" gives a `when` that asks whether `event.perm` is this creature.
 */
export const onCombatDamage = on('combatDamage');
/**
 * "Whenever you cast a spell." The event has the spell as `item` and its definition as `d`.
 */
export const onCast = on('cast');
/**
 * "At the beginning of your upkeep."
 */
export const onUpkeep = on('upkeep');
/**
 * "At the beginning of your end step."
 */
export const onEndStep = on('endStep');
