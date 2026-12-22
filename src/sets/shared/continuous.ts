/**
 * Continuous effects on a permanent (CR 611): what it gets until end of turn, losing all abilities, and the Auras
 * that make the enchanted creature something else.
 *
 * @module
 */
import type { Boost, CardDef } from '../../cards.ts';
import type { G } from './define.ts';
import { boost, hooks } from './define.ts';

/**
 * Until end of turn: any part of a Boost, colours and card types included ("becomes a blue and black creature").
 */
export const eot = (permanent: any, change: Partial<Boost>) => permanent.mods.push({ p: 0, t: 0, kws: [], ...change });

/**
 * The permanent loses all abilities for as long as it stays on the battlefield (use eot(permanent, { blank: true })
 * for "until end of turn"). Each loss is an effect of its own with its own timestamp (CR 613.7), so an ability the
 * permanent is given later stays and one it was given earlier goes. Returns the effect, for a loss that ends sooner.
 */
export const loseAll = (permanent: any) => {
  const loss = { p: 0, t: 0, kws: [], blank: true };
  permanent.perma = [...(permanent.perma ?? []), loss];
  return loss;
};

/**
 * The permanent loses all abilities for as long as `source` stays on the battlefield. The loss is part of the
 * source's static ability, so it has the source's timestamp, and what that ability gives the permanent stays.
 */
export const blankWhile = (permanent: any, source: any) => {
  const loss: Partial<Boost> = loseAll(permanent);
  loss.ts = source.ts;
  (source.onLeave ??= []).push(() => {
    permanent.perma = permanent.perma?.filter((each: any) => each !== loss);
  });
};

const COLOR_WORDS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };

/**
 * What a "loses all abilities and is a ... with base power and toughness N/N" line makes the permanent, read from
 * the line: its colours when it names any, its subtype, whether it is a creature and nothing else, its base power
 * and toughness, its name, and the mana a quoted "{T}: Add {C}" gives it.
 */
export const becomesLine = (line: string) => {
  const what = line.match(/\b(?:is|becomes) an? (.+?) with base power and toughness (\d+)\/(\d+)/)!;
  const words = what[1].replace(/,/g, '').split(' ');
  const colors = words.filter(word => COLOR_WORDS[word]).map(word => COLOR_WORDS[word]);
  const mana = line.match(/"\{T\}: Add \{([WUBRGC])\}/)?.[1];
  return {
    colors: colors.length || words.includes('colorless') ? colors : undefined,
    sub: words.find(word => /^[A-Z]/.test(word))!,
    creature: words.includes('creature'),
    base: [+what[2], +what[3]] as [number, number],
    name: line.match(/ named ([^.(]+?)\.?(?: \(|$)/)?.[1],
    mana: mana ? [{ colors: [mana] }] : undefined,
  };
};

/**
 * An Aura whose enchanted creature loses all abilities and is what `line` says for as long as the Aura is on it.
 * `keep` is what of its subtypes it keeps when the line takes away only its creature types.
 * ponytail: as with blankWhile, the loss follows the Aura's first host; no card in the pool moves an Aura yet.
 */
export const blankAura = (cardDef: CardDef, line: string, keep?: (game: G, permanent: any) => string[]) => {
  const change = becomesLine(line);
  hooks(cardDef).entering = (game, source) => {
    const host = game.perm(source.attached);
    if (host) {
      blankWhile(host, source);
    }
  };
  hooks(cardDef).types = (game, source, permanent) =>
    permanent.id === source.attached && {
      ...(change.creature ? { types: ['creature'] } : {}),
      subs: [...(keep?.(game, permanent) ?? []), change.sub],
      base: change.base,
    };
  if (change.colors || change.name) {
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && {
          ...(change.colors ? { colors: change.colors } : {}),
          ...(change.name ? { name: change.name } : {}),
        },
    );
  }
  if (change.mana) {
    hooks(cardDef).mana = (_game, source, permanent) => permanent.id === source.attached && change.mana;
  }
};

/**
 * What `apply` gives each permanent lasts until that player's next turn.
 */
export const untilMyNextTurn = (game: G, me: number, apply: (permanent: any) => any) => {
  const from = game.turn;
  game.lasting.push({ until: (x: G) => x.active === me && x.turn > from, boost: apply });
};
