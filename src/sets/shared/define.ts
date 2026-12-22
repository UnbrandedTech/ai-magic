/**
 * Defining a hand-written card: its modes, its triggered and activated abilities, its hooks and its flags. A set's
 * own file under src/sets/ finishes the cards whose text the pattern matcher in cards.ts cannot express, using the
 * same effect DSL where a line can be scripted and a closure over the game where it cannot.
 *
 * @module
 */
import type { Activated, CardDef, Effect, Mode, TargetSpec, Trigger } from '../../cards.ts';
import { def, parseCost, script } from '../../cards.ts';
import { clean } from './text.ts';

// For cards with more than one face: a Case's "to solve" ability and a craft ability, built from a test or a type.
export { craft, solving } from '../../cards.ts';

/**
 * The game, as a set file sees it. It is typed loosely because a hand-written card may reach any part of the engine;
 * the methods are those of the classes under src/engine/.
 */
export type G = any;

/**
 * The context of a spell or ability as it resolves: who controls it (`ctrl`), the permanent it comes from (`source`),
 * its targets, its X and the event that triggered it (`ev`). `Ctx` in src/engine/types.ts lists every field.
 */
export type Ctx = any;

/**
 * Makes a mode from a sentence of rules text, the way the compiler reads a line of a card. Throws when the compiler
 * cannot read the sentence.
 *
 * @param text the sentence, with "~" where the card names itself
 * @param name a name for the mode, when the card names its modes
 * @example
 * scripted('Destroy target creature.') // one target on the battlefield, and the effect { op: 'destroy', t: 0 }
 */
export const scripted = (text: string, name?: string): Mode => {
  const mode = script(text, name);
  if (!mode) {
    throw new Error(`hand-written card: cannot script "${text}"`);
  }
  return mode;
};

/**
 * The effects the compiler makes from a sentence of rules text, without the mode around them.
 */
export const effectsOf = (text: string) => scripted(text).effects;

/**
 * An effect written as a function, for what no effect of the engine's own list does. The engine calls it with the game
 * and the context as the spell or ability resolves.
 *
 * @example
 * fn((game, ctx) => game.draw(ctx.ctrl, 2))
 */
export const fn = (apply: (game: G, ctx: Ctx) => void): Effect => ({ op: 'fn', fn: apply });

/**
 * Makes a mode: one thing a spell or an ability does.
 *
 * @param text what the players are shown, taken from the card with row() and never written out
 * @param targets one entry for each target; an effect refers to them by position, so `t: 0` is the first
 * @param effects carried out in order as the spell or ability resolves
 */
export const makeMode = (text: string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({
  text,
  targets,
  effects,
});

/**
 * Finishes a card: runs the fix, then marks the card as implemented.
 */
export const defineCard = (name: string, apply: (cardDef: CardDef) => void) => {
  // A face of a card (a back face, an adventure, a door, a level, a solved Case) is finished under its own name,
  // and then the card under its full name.
  const cardDef = def(name);
  if (!cardDef) {
    throw new Error(`hand-written card: no card named ${name}`);
  }
  apply(cardDef);
  cardDef.supported = true;
  delete cardDef.unsupported;
};

/**
 * Adds a triggered ability to the card. The events cards use most have a named helper in triggers.ts (onEtb, onDies,
 * onAttacks and so on), which calls this.
 *
 * @param on the name of the event
 * @param modes what the ability does; with several, its controller chooses one as it triggers
 * @param extra `when` replaces the usual test of whether the event concerns this permanent (hearsByDefault in
 *   zones.ts), and `once` lets the ability trigger only once each turn
 */
export const trig = (cardDef: CardDef, on: string, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
  cardDef.triggers.push({ on, modes: [modes].flat(), ...extra });

/**
 * The card's table of engine hooks, made the first time it is asked for. Set a field to a function and the engine
 * calls it at the time that hook stands for; `Hooks` in src/cards.ts lists every hook and what it is given.
 *
 * @example
 * // "This spell costs {1} less to cast if you control an Otter."
 * hooks(cardDef).less = (game, playerIndex) =>
 *   mine(game, playerIndex, permanent => sub(game, permanent, 'Otter')).length ? 1 : 0;
 */
export const hooks = (cardDef: CardDef) => {
  cardDef.h ??= {};
  return cardDef.h;
};

/**
 * Marks the card with a flag that the engine or a mechanic looks for by name, such as 'noUntap'.
 */
export const flag = (cardDef: CardDef, flagName: string) => {
  cardDef.flags ??= [];
  cardDef.flags.push(flagName);
};

/**
 * Sets the modes of an instant or a sorcery: what the spell does as it resolves. With several modes the player
 * chooses one as they cast it.
 */
export const spell = (cardDef: CardDef, ...modes: Mode[]) => {
  cardDef.modes = modes;
};

/**
 * Adds an activated ability to the card.
 *
 * @param text the whole line, which the players are shown
 * @param cost `mana` as a string such as '{1}{G}', `tap` and `sac` for the permanent itself, and `extra` for any other
 *   cost (see costs.ts)
 * @param mode what the ability does; with several modes the player chooses one as they activate it
 * @param overrides any other field of Activated, such as `sorcery` for "activate only as a sorcery"
 */
export const ability = (
  cardDef: CardDef,
  text: string,
  cost: Omit<Activated['cost'], 'mana'> & { mana?: any },
  mode: Mode | Mode[],
  overrides: Partial<Activated> = {},
) =>
  cardDef.activated.push({
    cost: { ...cost, mana: typeof cost.mana === 'string' ? parseCost(cost.mana) : cost.mana },
    text,
    modes: [mode].flat(),
    ...overrides,
  });

/**
 * A choice made as the permanent enters, kept in its note: asked however it comes to enter, before it is on the
 * battlefield, and asked of a permanent entering as a copy of this card too (see Zones.settle). `note` makes what is
 * kept from the option chosen, which is its id without one.
 */
export const noteAsEnters = (
  cardDef: CardDef,
  prompt: string,
  options: () => (string | { id: string; label: string })[],
  note: (picked: string) => any = picked => picked,
) => {
  hooks(cardDef).asEnters = (game, ctrl, enter) =>
    game.choose(
      ctrl,
      prompt,
      options().map(option => (typeof option === 'string' ? { id: option, label: option } : option)),
      1,
      1,
      ([picked]: string[]) => enter({ note: note(picked) }),
    );
};

/**
 * Adds an ability the card has while it is in a hand or a graveyard, in the shape cycling has: the player pays `mana`
 * and the card is discarded, exiled or put on the bottom of its owner's library, as `card` says.
 *
 * @param sorcery true when it may be activated only when a sorcery could be cast
 */
export const zoneAb = (
  cardDef: CardDef,
  zone: 'hand' | 'graveyard',
  text: string,
  mana: string,
  card: 'discard' | 'exile' | 'bottom',
  mode: Mode,
  sorcery = false,
) => {
  cardDef.zoneAbs ??= [];
  cardDef.zoneAbs.push({
    zone,
    ab: { cost: { mana: parseCost(mana), card }, text, modes: [mode], sorcery },
  });
};

/**
 * A trigger's `when` for an event that is about the permanent's controller.
 */
export const yours = (_game: G, source: any, event: any) => event.player === source.ctrl;

/**
 * Adds a static ability: what this card gives the permanents on the battlefield while it is there. `apply` is asked
 * about every permanent and returns the change for it (any part of a Boost: `p`, `t`, `kws` and so on) or nothing.
 * A card that already has one keeps it, and the earlier one is asked whenever the new one gives nothing.
 *
 * @example
 * // "Other creatures you control get +1/+1."
 * boost(cardDef, (game, source, permanent) =>
 *   permanent !== source && permanent.ctrl === source.ctrl && game.isCreature(permanent) && { p: 1, t: 1, kws: [] });
 */
export const boost = (cardDef: CardDef, apply: (game: G, source: any, permanent: any) => any) => {
  const prev = cardDef.h?.boost;
  hooks(cardDef).boost = (game, source, permanent) => apply(game, source, permanent) || prev?.(game, source, permanent);
};

/**
 * The part of a line after its first ": ", which for an activated ability is what the ability does.
 */
export const after = (row: string) => row.slice(row.indexOf(': ') + 2);

/**
 * Makes the whole text of an instant or a sorcery one mode, with these targets and effects.
 */
export const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
  spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));

/**
 * Adds a triggered ability with a test of its own, which replaces the usual test of whether the event concerns this
 * permanent. With `once` the ability triggers only once each turn.
 */
export const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
  trig(cardDef, on, mode, { when: test, once });

/**
 * A trigger's `when` for a permanent entering under your control that passes the test.
 */
export const youEnter =
  (test: (game: G, self: any, entering: any) => boolean): NonNullable<Trigger['when']> =>
  (game, self, event) =>
    event.perm.ctrl === self.ctrl && test(game, self, event.perm);

/**
 * A trigger's `when` for an event about the permanent itself.
 */
export const itself = (_game: G, self: any, event: any) => event.perm === self;

/**
 * Whether a trigger of this permanent for that event is waiting to be put on the stack.
 */
export const waiting = (game: G, self: any, on: string) =>
  game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);

/**
 * Finishes a Class card at each of its levels, which are cards of their own to the compiler.
 */
export const classCard = (name: string, apply: (cardDef: CardDef, level: number) => void) => {
  for (const level of [2, 3, 1]) {
    defineCard(level === 1 ? name : `${name} (level ${level})`, cardDef => apply(cardDef, level));
  }
};

/**
 * A trigger's `when` for the Class becoming that level.
 */
export const reaches =
  (level: number): NonNullable<Trigger['when']> =>
  (_game, self, event) =>
    event.perm === self && event.n === level;

/**
 * The spell half of a card with a prepared spell.
 */
export const prepSpell = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
  cardDef.prep!.modes = [makeMode(cardDef.prep!.text, targets, ...effects)];
};
