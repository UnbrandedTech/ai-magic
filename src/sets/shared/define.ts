// Defining a hand-written card: its modes, its triggered and activated abilities, its hooks and its flags. A set's
// own file under src/sets/ finishes the cards whose text the pattern matcher in cards.ts cannot express, using the
// same effect DSL where a line can be scripted and a closure over the game where it cannot.

import type { Activated, CardDef, Effect, Mode, TargetSpec, Trigger } from '../../cards.ts';
import { def, parseCost, script } from '../../cards.ts';
import { clean } from './text.ts';

// For cards with more than one face: a Case's "to solve" ability and a craft ability, built from a test or a type.
export { craft, solving } from '../../cards.ts';

export type G = any;

export type Ctx = any;

export const scripted = (text: string, name?: string): Mode => {
  const mode = script(text, name);
  if (!mode) {
    throw new Error(`hand-written card: cannot script "${text}"`);
  }
  return mode;
};

export const effectsOf = (text: string) => scripted(text).effects;

export const fn = (apply: (game: G, ctx: Ctx) => void): Effect => ({ op: 'fn', fn: apply });

export const makeMode = (text: string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({
  text,
  targets,
  effects,
});

// Finishes a card: runs the fix, then marks the card as implemented.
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

export const trig = (cardDef: CardDef, on: string, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
  cardDef.triggers.push({ on, modes: [modes].flat(), ...extra });

export const hooks = (cardDef: CardDef) => {
  cardDef.h ??= {};
  return cardDef.h;
};

export const flag = (cardDef: CardDef, flagName: string) => {
  cardDef.flags ??= [];
  cardDef.flags.push(flagName);
};

export const spell = (cardDef: CardDef, ...modes: Mode[]) => {
  cardDef.modes = modes;
};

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

// A choice made as the permanent enters, kept in its note: asked however it comes to enter, before it is on the
// battlefield, and asked of a permanent entering as a copy of this card too (see Zones.settle). `note` makes what is
// kept from the option chosen, which is its id without one.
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

export const yours = (_game: G, source: any, event: any) => event.player === source.ctrl;

export const boost = (cardDef: CardDef, apply: (game: G, source: any, permanent: any) => any) => {
  const prev = cardDef.h?.boost;
  hooks(cardDef).boost = (game, source, permanent) => apply(game, source, permanent) || prev?.(game, source, permanent);
};

export const after = (row: string) => row.slice(row.indexOf(': ') + 2);

export const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
  spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));

export const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
  trig(cardDef, on, mode, { when: test, once });

// A trigger's `when` for a permanent entering under your control that passes the test.
export const youEnter =
  (test: (game: G, self: any, entering: any) => boolean): NonNullable<Trigger['when']> =>
  (game, self, event) =>
    event.perm.ctrl === self.ctrl && test(game, self, event.perm);

// A trigger's `when` for an event about the permanent itself.
export const itself = (_game: G, self: any, event: any) => event.perm === self;

// Whether a trigger of this permanent for that event is waiting to be put on the stack.
export const waiting = (game: G, self: any, on: string) =>
  game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);

// Finishes a Class card at each of its levels, which are cards of their own to the compiler.
export const classCard = (name: string, apply: (cardDef: CardDef, level: number) => void) => {
  for (const level of [2, 3, 1]) {
    defineCard(level === 1 ? name : `${name} (level ${level})`, cardDef => apply(cardDef, level));
  }
};

// A trigger's `when` for the Class becoming that level.
export const reaches =
  (level: number): NonNullable<Trigger['when']> =>
  (_game, self, event) =>
    event.perm === self && event.n === level;

// The spell half of a card with a prepared spell.
export const prepSpell = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
  cardDef.prep!.modes = [makeMode(cardDef.prep!.text, targets, ...effects)];
};
