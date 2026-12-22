/**
 * Mechanics that only some cards use (beam me up, cycling, station, ...) live outside the engine classes, one file
 * each under src/mechanics/, and a set plugin lists the ones its cards use. A mechanic says which cards need it and fills in the extension points below. A game
 * switches a mechanic on the first time one of its cards is in a deck, a sideboard or on the battlefield, so a
 * game whose cards never mention a mechanic never runs a line of it.
 *
 * @module
 */
import type { Activated, CardDef, Cost, Effect, Mode } from '../cards.ts';
import type { Card, Ctx, Extra, Perm, Permit, StackItem } from './types.ts';

// ponytail: the game is typed loosely here, as it is for hand-written cards, because a mechanic reaches into the
// engine's protected helpers. Give the engine a public interface for extensions if this list of mechanics grows.
type Game = any;

/**
 * Another way to cast a card than from the hand or with a permission, claimed by an action field such as "beam".
 */
export interface CastRoute {
  card: Card;
  face?: string; // the face or half the card is cast as: the spell is that definition and not the card's own
  zone: Card[]; // where the card is cast from
  cost: Cost; // paid instead of the printed mana cost
  exclude: string[]; // permanents that cannot also pay mana for the spell
  exileAfter: boolean;
  note: string; // added to the log line after the card's name
  check(): void; // throws a RuleError when this card cannot take the route
  pay(): void; // the route's extra cost, paid after the mana
  /**
   * The permission that lets the card be cast from where it is, when it is not in its owner's hand: its once-a-turn
   * use and its `onUse` count as the card is cast this way (see Actions.castableCards).
   */
  permit?: Permit;
}

/**
 * What a mechanic changes about activating one ability.
 */
export interface Activation {
  exclude?: string[]; // permanents that cannot also pay mana for the ability
  /**
   * Runs once the costs are paid. Returns what goes on the stack in place of the chosen mode, or null when the
   * mechanic has put something on the stack itself.
   */
  paid(): { mode: Mode; targets: (string | null)[] } | null;
}

export interface Mechanic {
  name: string;
  uses(cardDef: CardDef): boolean;
  legalKey?: string; // the list this mechanic adds to a player's legal actions
  legal?(game: Game, playerIndex: number, out: Record<string, any[]>): void;
  route?(game: Game, playerIndex: number, action: any): CastRoute | undefined;
  /**
   * An additional cost of the spell for the mode chosen (its position among the card's modes), however it is cast.
   */
  extraCost?(game: Game, cardDef: CardDef, mode: number): Cost | undefined;
  /**
   * Optional costs that are not mana a cast action chose with this mechanic's own field (casualty, conspire),
   * paid with the spell's other additional costs; each records in `paid` that it was paid. An empty list when the
   * action chose none.
   */
  castCosts?(game: Game, playerIndex: number, cardDef: CardDef, action: any): Extra[];
  /**
   * A spell has just been cast and is on the stack, with what was paid for it in `item.paid`.
   */
  cast?(game: Game, item: StackItem): void;
  actions?: Record<string, (game: Game, playerIndex: number, action: any) => void>;
  abilities?(game: Game, permanent: Perm, cardDef: CardDef, out: Activated[]): void;
  /**
   * False hides an ability from the legal actions; the mechanic may also narrow the option's target candidates.
   */
  abilityOption?(game: Game, activated: Activated, modes: any[]): boolean;
  activating?(
    game: Game,
    playerIndex: number,
    permanent: Perm,
    ability: Activated,
    mode: Mode,
    targets: (string | null)[],
    x?: number, // the X chosen for an ability with {X} in its cost
  ): Activation | undefined;
  isCreature?(game: Game, permanent: Perm, cardDef: CardDef): boolean;
  /**
   * `lost` is the timestamp at which the permanent last lost all abilities (-1 when it has not), for a mechanic
   * that knows when it gave a keyword and leaves out one that is older.
   */
  keywords?(game: Game, permanent: Perm, cardDef: CardDef, out: Set<string>, lost: number): void;
  entering?(game: Game, permanent: Perm, cardDef: CardDef): void; // as the permanent enters, before its triggers
  entered?(game: Game, permanent: Perm, cardDef: CardDef): void; // after its enters triggers are queued
  step?(game: Game, step: string, playerIndex: number): void; // as a step begins, before its triggers
  sba?(game: Game, permanent: Perm, cardDef: CardDef): boolean; // true when the permanent left the battlefield
  /**
   * As an instant or sorcery spell finishes resolving. True when the mechanic has put its card somewhere itself.
   */
  resolved?(game: Game, item: StackItem): boolean;
  ops?: Record<string, (game: Game, effect: Effect, ctx: Ctx, permanent?: Perm) => void>;
}

/**
 * Every mechanic the loaded sets brought with them.
 */
export const MECHANICS: Mechanic[] = [];
export function register(...mechanics: Mechanic[]) {
  for (const mechanic of mechanics) {
    if (!MECHANICS.includes(mechanic)) {
      MECHANICS.push(mechanic);
    }
  }
  // Kept in name order, so the order never depends on which set happened to be loaded first.
  MECHANICS.sort((first, second) => first.name.localeCompare(second.name));
}

const NEEDED = new WeakMap<CardDef, { known: number; list: Mechanic[] }>();
/**
 * The mechanics one card needs; worked out once per card for the mechanics registered so far.
 */
export function mechanicsOf(cardDef: CardDef): Mechanic[] {
  let needed = NEEDED.get(cardDef);
  if (!needed || needed.known !== MECHANICS.length) {
    needed = { known: MECHANICS.length, list: MECHANICS.filter(mechanic => mechanic.uses(cardDef)) };
    NEEDED.set(cardDef, needed);
  }
  return needed.list;
}
