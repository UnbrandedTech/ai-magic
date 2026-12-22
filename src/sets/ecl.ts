// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.

import type { CardDef, Mode, Trigger } from '../cards.ts';
import { BASIC_LANDS, CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { NO_COUNTERS, TOUGHNESS_DAMAGE } from '../engine/types.ts';
import { conspire } from '../mechanics/conspire.ts';
import { creaturesEntered, othersEntered } from '../mechanics/creaturesEntered.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { blight, blightable, MINUS, minus } from '../mechanics/minus.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  blankWhile,
  boost,
  type Ctx,
  copiesInstead,
  copyFx,
  createNamed,
  creatures,
  defineCard,
  eot,
  evoke,
  exileUntilEnd,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hit,
  hooks,
  isLand,
  isPermanent,
  loseAll,
  lostControl,
  makeMode,
  millAndTake,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  onStack,
  pairs,
  scripted,
  search,
  searchRevealed,
  spell,
  spentOf,
  tapN,
  trig,
  untilStep,
} from './shared/index.ts';

// Counts the Merfolk each player attacked with this turn. An attacker is counted at the first check of state-based
// actions after it was declared, which comes before any player could act, so one that dies later still counts.
const merfolkAttacks: Mechanic = {
  name: 'Merfolk attacked with this turn',
  uses: cardDef => cardDef.name === 'Deepway Navigator',
  sba(game, permanent) {
    if (
      permanent.used.attacked === game.turn &&
      permanent.used.merfolk !== game.turn &&
      game.subtypes(permanent).includes('Merfolk')
    ) {
      permanent.used.merfolk = game.turn;
      game.bump(permanent.ctrl, 'merfolkAttacked');
    }
    return false;
  },
};

// "Until your next end step" for a permission to play a card. The engine ends a permission with a turn, so this
// notes on the permission which of its player's turns it ends in, counted by the turns that player has begun, and
// removes it once that turn's end step has begun or the turn is over.
const isOver = (game: G, grant: any) => {
  const begun = game.players[grant.by].turns ?? 0;
  return (
    begun > grant.endsIn ||
    (begun === grant.endsIn && (game.active !== grant.by || ['end', 'cleanup'].includes(game.step)))
  );
};
const expire = (game: G) => {
  for (const [id, grant] of game.grants) {
    if (grant.endsIn !== undefined && isOver(game, grant)) {
      game.grants.delete(id);
    }
  }
};
// The turn of a player's in which their next end step comes: the one under way, unless its end step has begun.
const nextEndTurn = (game: G, playerIndex: number) =>
  (game.players[playerIndex].turns ?? 0) +
  (game.active === playerIndex && !['end', 'cleanup'].includes(game.step) ? 0 : 1);
// Goliath Daydreamer: an instant or sorcery its trigger marked is exiled with a dream counter as it resolves.
const dreams: Mechanic = {
  name: 'dream counters',
  uses: cardDef => cardDef.name === 'Goliath Daydreamer',
  resolved(game, item) {
    if (!(item as any).dream || !item.card) {
      return false;
    }
    const { card } = item;
    game.players[card.owner].exile.push(card);
    card.counters = { ...card.counters, dream: 1 };
    game.event(`${card.name} is exiled with a dream counter on it.`);
    return true;
  },
};
const nextEndStep: Mechanic = {
  name: 'until your next end step',
  uses: cardDef => cardDef.name === 'Shadow Urchin',
  sba(game) {
    expire(game);
    return false;
  },
  // Every cast passes through here before the permissions are read.
  route(game) {
    expire(game);
    return undefined;
  },
};

// The creature type chosen as a permanent entered, which its abilities still know after it has left.
const CHOSEN = new WeakMap<object, Record<string, string>>();
const noteType = (game: G, permanent: any, type: string) => {
  const chosen = CHOSEN.get(game) ?? {};
  CHOSEN.set(game, chosen);
  chosen[permanent.id] = type;
  Object.assign(permanent, { note: type });
};
const notedType = (game: G, id?: string): string | undefined => game.perm(id)?.note ?? CHOSEN.get(game)?.[id ?? ''];

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|card)\b/gi, '~');
  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const row = (cardDef: CardDef, has: string | RegExp = '') => {
    const found = clean(cardDef)
      .split('\n')
      .find(line => (typeof has === 'string' ? line.includes(has) : has.test(line)));
    if (found === undefined) {
      throw new Error(`${cardDef.name}: no line with ${has}`);
    }
    return found;
  };
  // What a line says after its trigger condition or its cost.
  const rest = (line: string) => line.slice(line.search(/, |: /) + 2);
  const unsorcery = (line: string) => line.replace(/ Activate only as a sorcery\.$/, '');
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  // The subtypes a creature card can have that are not creature types, the same ones the compiler in cards.ts
  // leaves out of a changeling's types.
  const NOT_CREATURE_TYPES = new Set([
    ...BASIC_LANDS,
    ...['Equipment', 'Vehicle', 'Food', 'Treasure', 'Clue', 'Blood', 'Saga', 'Spacecraft', 'Aura'],
  ]);
  // Every creature type a loaded creature card or creature token has, plus the ones this set names.
  const TYPES = [
    ...new Set([
      ...[...Object.values(CARDS), ...Object.values(TOKENS)]
        .filter(isCreatureCard)
        .flatMap(cardDef => cardDef.subtypes)
        .filter(type => !NOT_CREATURE_TYPES.has(type)),
      ...['Coward', 'Elemental', 'Elf', 'Faerie', 'Giant', 'Goblin', 'Kithkin', 'Merfolk', 'Noggle', 'Treefolk'],
    ]),
  ].sort();
  // Changeling: the card is every creature type, in every zone, and keeps them when it loses its abilities.
  const changeling = (cardDef: CardDef) => {
    cardDef.subtypes = [...new Set([...cardDef.subtypes, ...TYPES])];
  };
  const convoke = (cardDef: CardDef) => flag(cardDef, 'convoke');
  const SHAPESHIFTER = namedToken('Shapeshifter 1/1 changeling', {
    name: 'Shapeshifter',
    types: ['creature'],
    subtypes: TYPES,
    power: 1,
    toughness: 1,
    typeLine: 'Token Creature — Shapeshifter',
    text: 'Changeling',
  });
  const kithkin = () => tokenName('Kithkin', 1, 1, ['G', 'W'], ['Kithkin'], false, []);
  const faerie = () => tokenName('Faerie', 1, 1, ['U', 'B'], ['Faerie'], false, ['flying']);
  const goblin = () => tokenName('Goblin', 1, 1, ['B', 'R'], ['Goblin'], false, []);
  const merfolk = () => tokenName('Merfolk', 1, 1, ['W', 'U'], ['Merfolk'], false, []);
  const chooseType = (game: G, ctrl: number, then: (type: string) => void) =>
    game.choose(
      ctrl,
      'Choose a creature type.',
      TYPES.map(type => ({ id: type, label: type })),
      1,
      1,
      ([type]: string[]) => then(type),
    );
  // Vivid: the number of colours among the permanents a player controls.
  const vivid = (game: G, playerIndex: number) =>
    new Set(mine(game, playerIndex).flatMap((permanent: any) => game.colorsOf(permanent))).size;
  const typed = (game: G, playerIndex: number, type: string) =>
    mine(game, playerIndex, permanent => sub(game, permanent, type));
  // The power and toughness of a card that is not on the battlefield, where an ability may define them.
  const cardPT = (game: G, card: any): [number, number] => {
    const cardDef = def(card.name);
    const stand = { card, ctrl: card.owner, counters: {}, mods: [], used: {}, id: '' };
    return cardDef.h?.base?.(game, stand) ?? [cardDef.power ?? 0, cardDef.toughness ?? 0];
  };
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  // A second ability that triggers from the first one's resolution and takes its own targets then.
  const reflex = (game: G, ctx: Ctx, mode: Mode) => {
    // It is an ability of the same permanent, so whatever makes that permanent's abilities trigger again counts.
    const source = game.perm(ctx.source);
    let times = 1;
    if (source) {
      for (const holder of game.holders('h:trigX')) {
        times += game.defOf(holder).h?.trigX?.(game, holder, source, 'fn') ?? 0;
      }
    }
    for (let i = 0; i < times; i += 1) {
      game.trigQ.push({
        id: game.newId('t'),
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        kws: ctx.kws,
        trig: { on: 'fn', modes: [mode] },
      });
    }
  };
  // A spell or ability with several targets never takes the same one twice.
  const distinct = (cardDef: CardDef) => {
    const prev = hooks(cardDef).check;
    hooks(cardDef).check = (game, playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      if (new Set(chosen).size !== chosen.length) {
        return 'Each target must be different.';
      }
      return prev?.(game, playerIndex, choice) ?? null;
    };
  };
  const addCheck = (cardDef: CardDef, test: NonNullable<NonNullable<CardDef['h']>['check']>) => {
    const prev = hooks(cardDef).check;
    hooks(cardDef).check = (game, playerIndex, choice) =>
      prev?.(game, playerIndex, choice) ?? test(game, playerIndex, choice);
  };
  // The targets of a resolving ability that are permanents, each once.
  const targetPerms = (game: G, ctx: Ctx) =>
    [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  // Puts a card onto the battlefield from wherever it is, if it is anywhere (an Aura asks what it enchants and
  // stays where it is with nothing to enchant; see Zones.enterAll). `then` sees the permanent once it has entered.
  const putOnto = (game: G, card: any, me: number, extra: any = {}, then: (permanent: any) => void = () => {}) => {
    if (game.whereIs(card)) {
      game.enter(card, me, { ...extra, afterEntering: then });
    }
  };

  // ---- -1/-1 counters

  // "This creature enters with N -1/-1 counters on it."
  const entersWith = (cardDef: CardDef, count: number) => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, MINUS, count);
  };
  const counterTotal = (permanent: any) =>
    Object.values(permanent.counters).reduce((total: number, count: any) => total + count, 0);
  // Removes counters from a permanent one at a time; its controller picks the kind when it has several.
  const dropCounters = (game: G, permanent: any, playerIndex: number, count: number, next: () => void) => {
    const kinds = Object.keys(permanent.counters).filter(kind => permanent.counters[kind] > 0);
    if (!count || !kinds.length) {
      next();
      return;
    }
    game.choose(
      playerIndex,
      `Remove a counter from ${game.label(permanent)}.`,
      kinds.map(kind => ({ id: kind, label: kind })),
      1,
      1,
      ([kind]: string[]) => {
        permanent.counters[kind] -= 1;
        dropCounters(game, permanent, playerIndex, count - 1, next);
      },
    );
  };
  // Cost: remove N counters of any kind from this permanent.
  const counterCost = (count: number) => ({
    can: (_game: G, permanent: any) => counterTotal(permanent) >= count,
    pay: (game: G, permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      dropCounters(game, permanent, playerIndex, count, next),
  });
  // An activated ability of the form "{cost}, Remove N counters from this creature: effect."
  const counterAbility = (cardDef: CardDef, has: string | RegExp, count: number, mode?: Mode) => {
    const line = row(cardDef, has);
    ability(
      cardDef,
      line,
      { mana: line.match(/^(\{[^}]+\})+/)?.[0], extra: counterCost(count) },
      mode ?? scripted(unsorcery(after(line))),
      { sorcery: /only as a sorcery/.test(line) },
    );
  };
  const removeMinus = (permanent: any) => {
    if (permanent?.counters[MINUS] > 0) {
      permanent.counters[MINUS] -= 1;
    }
  };
  const removeMinusFx = fn((game, ctx) => removeMinus(game.perm(ctx.source)));
  // Cost: blight N. The engine checks `can` again without anything that was sacrificed for the mana.
  const blightCost = (count: number) => ({
    can: (game: G, _permanent: any, playerIndex: number) => blightable(game, playerIndex).length > 0,
    pay: (game: G, _permanent: any, playerIndex: number, paid: any, next: () => void) =>
      blight(game, playerIndex, count, permanent => {
        paid.blighted = permanent;
        next();
      }),
  });
  // "As an additional cost to cast this spell, you may blight N": the choice rides on the kicker.
  const mayBlight = (cardDef: CardDef, count: number) => {
    cardDef.kicker = { text: `blight ${count}` };
    addCheck(cardDef, (game, playerIndex, choice) =>
      choice.kicked && !blightable(game, playerIndex).length ? 'You control no creature to blight.' : null,
    );
    hooks(cardDef).onCast = (game, item) => {
      if (item.kicked) {
        blight(game, item.ctrl, count);
      }
    };
  };
  // "As an additional cost to cast this spell, blight N or pay {cost}": the mana rides on the kicker.
  const blightOr = (cardDef: CardDef, count: number, mana: string) => {
    cardDef.kicker = { mana: parseCost(mana), text: `${mana}, in place of blighting` };
    addCheck(cardDef, (game, playerIndex, choice) =>
      choice.kicked || blightable(game, playerIndex).length ? null : `You must blight ${count} or pay ${mana}.`,
    );
    hooks(cardDef).onCast = (game, item) => {
      if (!item.kicked) {
        blight(game, item.ctrl, count);
      }
    };
  };
  // "You may blight N. If you do, ..." as the whole of a triggered ability.
  const blightThen = (
    count: number,
    then: (game: G, ctx: Ctx, permanent: any) => void,
    otherwise?: (game: G, ctx: Ctx) => void,
  ) =>
    fn((game, ctx) => {
      if (!creatures(game, ctx.ctrl).length) {
        otherwise?.(game, ctx);
        return;
      }
      game.may(
        ctx.ctrl,
        `${ctx.name}: blight ${count}?`,
        () => blight(game, ctx.ctrl, count, permanent => then(game, ctx, permanent)),
        () => otherwise?.(game, ctx),
      );
    });

  // ---- behold

  // What a player could behold: a permanent of the type they control, or a card of the type in their hand.
  const beholdable = (game: G, playerIndex: number, type: string, not?: any) => [
    ...typed(game, playerIndex, type).map((permanent: any) => ({ permanent, label: game.label(permanent) })),
    ...game.players[playerIndex].hand
      .filter((card: any) => card !== not && def(card.name).subtypes.includes(type))
      .map((card: any) => ({ card, label: `${card.name} (in hand)` })),
  ];
  // The card being cast is still in the hand when the cast is checked, and it cannot behold itself.
  const canBehold = (game: G, playerIndex: number, type: string, cardDef: CardDef, need = 1) => {
    const options = beholdable(game, playerIndex, type);
    const self = options.findIndex(option => option.card?.name === cardDef.name);
    return options.length - (self >= 0 ? 1 : 0) >= need;
  };
  const behold = (game: G, playerIndex: number, type: string, then: (chosen: any) => void) => {
    const options = beholdable(game, playerIndex, type);
    game.choose(
      playerIndex,
      `Behold ${/^[AEIOU]/.test(type) ? 'an' : 'a'} ${type}: choose one you control or reveal one from your hand.`,
      options.map((option, i) => ({ id: `${i}`, label: option.label })),
      1,
      1,
      ([id]: string[]) => {
        const chosen = options[+id];
        if (!chosen) {
          return;
        }
        game.event(`${game.pname(playerIndex)} beholds ${chosen.label}.`);
        then(chosen);
      },
    );
  };
  // "As an additional cost to cast this spell, behold a T or pay {cost}": the mana rides on the kicker.
  const beholdOr = (cardDef: CardDef, type: string, mana: string) => {
    cardDef.kicker = { mana: parseCost(mana), text: `${mana}, in place of beholding` };
    addCheck(cardDef, (game, playerIndex, choice) =>
      choice.kicked || canBehold(game, playerIndex, type, cardDef) ? null : `You must behold a ${type} or pay ${mana}.`,
    );
    hooks(cardDef).onCast = (game, item) => {
      if (!item.kicked) {
        behold(game, item.ctrl, type, () => {});
      }
    };
  };
  // The cycle of champions: behold a T and exile it as the spell is cast, and return the exiled card to its
  // owner's hand when the champion leaves the battlefield. The exiled card travels on the champion's own card
  // until it enters, and is then held by the permanent.
  const champion = (cardDef: CardDef, type: string) => {
    hooks(cardDef).castable = (game, playerIndex) =>
      canBehold(game, playerIndex, type, cardDef) ? null : `${cardDef.name} needs a ${type} to behold and exile.`;
    hooks(cardDef).onCast = (game, item) => {
      delete item.card.beheld;
      behold(game, item.ctrl, type, chosen => {
        const card = chosen.card ?? (!chosen.permanent.token && chosen.permanent.card);
        if (chosen.card) {
          game.move(chosen.card, 'exile');
        } else {
          game.leave(chosen.permanent, 'exile');
        }
        // CR 400.7: kept as the object it became in exile, so a card that left exile and came back is not returned.
        const ref = card && game.ref(card);
        if (ref?.zone === 'exile') {
          item.card.beheld = ref;
        }
      });
    };
    hooks(cardDef).entering = (_game, permanent) => {
      if (permanent.cast && permanent.card.beheld) {
        permanent.beheld = permanent.card.beheld;
        permanent.held = [permanent.beheld.card];
      }
      delete permanent.card.beheld;
    };
    when(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves the battlefield'),
        [],
        fn((game, ctx) => {
          const { beheld } = ctx.ev.perm;
          ctx.ev.perm.held?.splice(0);
          if (game.same(beheld)) {
            game.move(beheld.card, 'hand');
          }
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  };

  // ------------------------------------------------------------------ colorless and white

  defineCard('Changeling Wayfinder', changeling);
  defineCard('Rooftop Percher', cardDef => {
    changeling(cardDef);
    // CR 115.3: the two targets are different cards.
    const card = { ...graveyardTarget('a card in a graveyard', () => true, false, true), group: 'cards' };
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [card, card],
        { op: 'exileCard', t: 0 },
        { op: 'exileCard', t: 1 },
        {
          op: 'life',
          n: 3,
        },
      ),
    );
  });
  defineCard('Springleaf Drum', cardDef => {
    const line = row(cardDef, '{T}');
    ability(
      cardDef,
      line,
      { tap: true, extra: tapN(1, 'creature', (game, permanent) => game.isCreature(permanent)) },
      scripted(after(line)),
      { mana: true },
    );
  });
  defineCard('Adept Watershaper', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        permanent.tapped &&
        game.isCreature(permanent) && { kws: ['indestructible'] },
    ),
  );
  defineCard('Ajani, Outland Chaperone', cardDef => {
    const line = row(cardDef, 'Look at the top');
    ability(
      cardDef,
      line,
      { loyalty: -8 },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.slice(0, Math.max(0, player.life));
          const fits = top.filter((card: any) => {
            const seen = def(card.name);
            return isPermanent(seen) && !seen.types.includes('land') && seen.mv <= 3;
          });
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose any number of these to put onto the battlefield.`,
            fits,
            0,
            fits.length,
            (cards: any[]) => {
              game.enterAll(cards.map(card => ({ card, ctrl: ctx.ctrl })));
              game.queue.unshift(() => game.shuffle(player.library));
            },
          );
        }),
      ),
    );
  });
  defineCard('Appeal to Eirdu', cardDef => {
    convoke(cardDef);
    const creature = battlefield('creature');
    const pump = (slot: number) => ({ op: 'pump', t: slot, p: 2, tt: 1, kws: [] });
    spell(cardDef, makeMode(row(cardDef, 'target'), [creature, { ...creature, optional: true }], pump(0), pump(1)));
    distinct(cardDef);
  });
  defineCard("Brigid, Doun's Mind", cardDef => {
    const line = row(cardDef, 'Add X');
    const colors = ['G', 'W'];
    const others = (game: G, self: any) =>
      creatures(game, self.ctrl).filter((permanent: any) => permanent !== self).length;
    cardDef.mana.push({ colors, oneColor: true, amount: others });
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const count = self ? others(game, self) : 0;
          game.choose(
            ctx.ctrl,
            `Choose the color of the ${count} mana you add.`,
            colors.map(code => ({ id: code, label: code })),
            1,
            1,
            ([code]: string[]) => game.exec({ op: 'mana', out: Array.from({ length: count }, () => [code]) }, ctx),
          );
        }),
      ),
      // CR 605.1a: it is a mana ability, which does not use the stack.
      { mana: true },
    );
  });
  defineCard("Brigid, Clachan's Heart // Brigid, Doun's Mind", () => {});
  defineCard('Burdened Stoneback', cardDef => {
    entersWith(cardDef, 2);
    counterAbility(cardDef, 'Remove a counter', 1);
  });
  defineCard('Champion of the Clachan', cardDef => {
    champion(cardDef, 'Kithkin');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Kithkin') && { p: 1, t: 1 },
    );
  });
  defineCard('Crib Swap', cardDef => {
    changeling(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'exile');
          createNamed(game, permanent.ctrl, SHAPESHIFTER);
        }),
      ),
    );
  });
  defineCard('Curious Colossus', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          for (const permanent of creatures(game, +ctx.targets[0][1])) {
            const change = { p: 0, t: 0, kws: [], blank: true, add: ['Coward'], base: [1, 1] };
            permanent.perma = [...(permanent.perma ?? []), change];
          }
        }),
      ),
    ),
  );
  defineCard('Encumbered Reejerey', cardDef => {
    entersWith(cardDef, 3);
    when(
      cardDef,
      'tapped',
      makeMode(rest(row(cardDef, 'becomes tapped')), [], removeMinusFx),
      (_game, self, event) => event.perm === self && self.counters[MINUS] > 0,
    );
  });
  defineCard("Evershrike's Gift", cardDef => {
    const line = row(cardDef, 'Blight 2');
    const blight2 = blightCost(2);
    cardDef.zoneAbs = [
      {
        zone: 'graveyard',
        ab: {
          cost: {
            mana: parseCost('{1}{W}'),
            extra: blight2,
          },
          text: line,
          sorcery: true,
          modes: [
            makeMode(
              unsorcery(after(line)),
              [],
              fn((game, ctx) => {
                if (game.same(ctx.paid.ref)) {
                  game.move(ctx.paid.card, 'hand');
                }
              }),
            ),
          ],
        },
      },
    ];
  });
  defineCard('Flock Impostor', changeling);
  defineCard('Gallant Fowlknight', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 1, kws: sub(game, permanent, 'Kithkin') ? ['first strike'] : [] });
          }
        }),
      ),
    ),
  );
  defineCard('Kinbinding', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      const count = game.players[source.ctrl].stats.creaturesEntered ?? 0;
      return permanent.ctrl === source.ctrl && game.isCreature(permanent) && { p: count, t: count };
    }),
  );
  defineCard('Kinsbaile Aspirant', cardDef => beholdOr(cardDef, 'Kithkin', '{2}'));
  defineCard('Kinscaer Sentry', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          if (!game.combat) {
            return;
          }
          const attacking = game.combat.attackers.filter((attack: any) => game.perm(attack.id)?.ctrl === ctx.ctrl);
          game.pickCards(
            ctx.ctrl,
            `You may put a creature card with mana value ${attacking.length} or less onto the battlefield tapped and attacking.`,
            game.players[ctx.ctrl].hand.filter((card: any) => {
              const seen = def(card.name);
              return isCreatureCard(seen) && seen.mv <= attacking.length;
            }),
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              const afterEntering = (permanent: any) => {
                if (!game.combat) {
                  return;
                }
                game.combat.attackers.push({
                  id: permanent.id,
                  blockers: [],
                  blocked: game.step !== 'declareAttackers',
                });
                game.event(`${game.label(permanent)} enters tapped and attacking.`);
              };
              game.enter(card, ctx.ctrl, { tapped: true, afterEntering });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Kithkeeper', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          // One event for all X of them.
          const n = vivid(game, ctx.ctrl);
          if (n) {
            game.createTokens(ctx.ctrl, [{ name: kithkin(), n }]);
          }
        }),
      ),
    );
    const line = row(cardDef, 'Tap three');
    ability(
      cardDef,
      line,
      { extra: tapN(3, 'creatures', (game, permanent) => game.isCreature(permanent)) },
      scripted(after(line)),
    );
  });
  defineCard('Meanders Guide', cardDef => {
    const [first, second] = rest(row(cardDef)).split('When you do, ');
    trig(
      cardDef,
      'attacks',
      makeMode(
        `${first}When you do, ${second}`,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may tap another untapped Merfolk you control.',
            typed(game, ctx.ctrl, 'Merfolk').filter(
              (permanent: any) => !permanent.tapped && permanent.id !== ctx.source,
            ),
            0,
            1,
            ([permanent]: any[]) => {
              if (!permanent) {
                return;
              }
              game.tap(permanent);
              reflex(
                game,
                ctx,
                makeMode(
                  second,
                  [
                    graveyardTarget(
                      'a creature card with mana value 3 or less in your graveyard',
                      seen => isCreatureCard(seen) && seen.mv <= 3,
                    ),
                  ],
                  { op: 'reanimate', t: 0 },
                ),
              );
            },
          ),
        ),
      ),
    );
  });
  defineCard('Moonlit Lamenter', cardDef => {
    entersWith(cardDef, 1);
    counterAbility(cardDef, 'Remove a counter', 1);
  });
  defineCard('Personify', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            const { card, token } = permanent;
            game.leave(permanent, 'exile');
            if (!token && game.players[card.owner].exile.includes(card) && game.take(card)) {
              game.enter(card, card.owner);
            }
          }
          createNamed(game, ctx.ctrl, SHAPESHIFTER);
        }),
      ),
    ),
  );
  defineCard('Protective Response', convoke);
  defineCard('Pyrrhic Strike', cardDef => {
    mayBlight(cardDef, 2);
    const [first, second] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => scripted(line.slice(2)));
    // With the additional cost paid both are chosen, which is the mode with two targets.
    spell(cardDef, first, second, {
      text: `${first.text} ${second.text}`,
      targets: [...first.targets, ...second.targets],
      effects: [...first.effects, { ...second.effects[0], t: 1 }],
    });
    addCheck(cardDef, (_game, _playerIndex, choice) => {
      if (choice.kicked === (choice.targets.length === 2)) {
        return null;
      }
      return choice.kicked ? 'With the additional cost paid, choose both.' : 'Choose one, or blight 2 and choose both.';
    });
  });
  defineCard('Reluctant Dounguard', cardDef => {
    entersWith(cardDef, 2);
    when(
      cardDef,
      'creatureEnters',
      makeMode(rest(row(cardDef, 'Whenever')), [], removeMinusFx),
      (_game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && self.counters[MINUS] > 0,
    );
  });
  defineCard('Rhys, the Evermore', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature you control', { filter: { types: ['creature'], ctrl: 'you', other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['persist'] });
          }
        }),
      ),
    );
    const line = row(cardDef, 'Remove any number');
    ability(
      cardDef,
      line,
      { mana: '{W}', tap: true },
      makeMode(
        unsorcery(after(line)),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const each = Object.keys(permanent.counters).flatMap(kind =>
            Array.from({ length: permanent.counters[kind] }, (_, i) => ({ id: `${kind}#${i}`, label: kind })),
          );
          game.choose(
            ctx.ctrl,
            `Choose the counters to remove from ${game.label(permanent)}.`,
            each,
            0,
            each.length,
            (ids: string[]) => {
              for (const id of ids) {
                permanent.counters[id.split('#')[0]] -= 1;
              }
            },
          );
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Slumbering Walker', cardDef => {
    entersWith(cardDef, 2);
    const [first, second] = rest(row(cardDef, 'end step')).split('When you do, ');
    trig(
      cardDef,
      'endStep',
      makeMode(
        `${first}When you do, ${second}`,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || !counterTotal(source)) {
            return;
          }
          game.may(ctx.ctrl, `Remove a counter from ${game.label(source)}?`, () =>
            dropCounters(game, source, ctx.ctrl, 1, () =>
              reflex(
                game,
                ctx,
                makeMode(
                  second,
                  [
                    {
                      zone: 'gy',
                      desc: 'a creature card with power 2 or less in your graveyard',
                      pick: (state: G, ctrl: number) =>
                        state.players[ctrl].graveyard
                          .filter((card: any) => isCreatureCard(def(card.name)) && cardPT(state, card)[0] <= 2)
                          .map((card: any) => card.id),
                    },
                  ],
                  { op: 'reanimate', t: 0 },
                ),
              ),
            ),
          );
        }),
      ),
    );
  });
  defineCard('Sun-Dappled Celebrant', convoke);
  defineCard('Thoughtweft Imbuer', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const count = typed(game, ctx.ctrl, 'Kithkin').length;
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { p: count, t: count });
          }
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.combat?.attackers.length === 1,
    ),
  );
  defineCard('Wanderbrine Trapper', cardDef => {
    const line = row(cardDef);
    // The creatures that could be tapped for the cost: not this one, and not one the {1} is being paid with.
    const helpers = (game: G, self: any, playerIndex: number) => {
      const plan = game.plan(playerIndex, parseCost('{1}'), 0, [self.id]) ?? [];
      return mine(
        game,
        playerIndex,
        permanent =>
          permanent !== self &&
          !permanent.tapped &&
          game.isCreature(permanent) &&
          !plan.some((unit: any) => unit.perm === permanent),
      );
    };
    ability(
      cardDef,
      line,
      {
        mana: '{1}',
        tap: true,
        extra: {
          can: (game, self, playerIndex) => helpers(game, self, playerIndex).length > 0,
          pay: (game, self, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose another untapped creature you control to tap.',
              mine(
                game,
                playerIndex,
                permanent => permanent !== self && !permanent.tapped && game.isCreature(permanent),
              ),
              1,
              1,
              ([permanent]: any[]) => {
                if (permanent) {
                  game.tap(permanent);
                }
                next();
              },
            ),
        },
      },
      scripted(after(line)),
    );
  });
  defineCard('Winnowing', cardDef => {
    convoke(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'For each player'),
        [],
        fn((game, ctx) => {
          const kept: any[] = [];
          const shares = (first: any, second: any) =>
            game.subtypes(first).some((type: string) => TYPES.includes(type) && game.subtypes(second).includes(type));
          const choose = (playerIndex: number) => () =>
            game.pickPerms(
              ctx.ctrl,
              `Choose a creature ${game.pname(playerIndex)} controls.`,
              creatures(game, playerIndex),
              1,
              1,
              ([permanent]: any[]) => kept.push(permanent),
            );
          game.queue.unshift(choose(ctx.ctrl), choose(1 - ctx.ctrl), () => {
            // Both players' creatures are sacrificed at once.
            game.sacrificeAll(
              kept
                .filter(Boolean)
                .flatMap((chosen: any) =>
                  creatures(game, chosen.ctrl).filter(
                    (permanent: any) => permanent !== chosen && !shares(permanent, chosen),
                  ),
                ),
            );
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ blue

  defineCard('Champions of the Shoal', cardDef => {
    champion(cardDef, 'Merfolk');
    const mode = makeMode(rest(row(cardDef, 'becomes tapped')), [battlefield('creature', { optional: true })], {
      op: 'stun',
      t: 0,
      n: 1,
    });
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'tapped', mode);
  });
  defineCard('Disruptor of Currents', convoke);
  defineCard('Glamer Gifter', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature', { optional: true, filter: { types: ['creature'], other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { base: [4, 4], add: TYPES });
          }
        }),
      ),
    ),
  );
  defineCard('Glen Elendra Guardian', cardDef => {
    entersWith(cardDef, 1);
    const line = row(cardDef, 'Remove a counter');
    counterAbility(
      cardDef,
      'Remove a counter',
      1,
      makeMode(
        after(line),
        [{ zone: 'stack', filter: { not: ['creature'] } }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          game.exec({ op: 'counter', t: 0 }, ctx);
          game.draw(item.ctrl, 1);
        }),
      ),
    );
  });
  defineCard("Glen Elendra's Answer", cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Counter all'),
        [],
        fn((game, ctx) => {
          let countered = 0;
          for (const item of game.stack.filter((entry: any) => entry.ctrl !== ctx.ctrl)) {
            game.exec({ op: 'counter', id: item.id }, ctx);
            if (!game.stack.includes(item)) {
              countered += 1;
            }
          }
          // One event for all of them.
          game.createTokens(ctx.ctrl, [{ name: faerie(), n: countered }]);
        }),
      ),
    ),
  );
  defineCard('Gravelgill Scoundrel', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may tap another untapped creature you control.',
            creatures(game, ctx.ctrl).filter((permanent: any) => !permanent.tapped && permanent.id !== ctx.source),
            0,
            1,
            ([permanent]: any[]) => {
              const source = game.perm(ctx.source);
              if (!permanent) {
                return;
              }
              game.tap(permanent);
              if (source) {
                eot(source, { kws: ["can't be blocked"] });
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Harmonized Crescendo', cardDef => {
    convoke(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Choose a creature type'),
        [],
        fn((game, ctx) => chooseType(game, ctx.ctrl, type => game.draw(ctx.ctrl, typed(game, ctx.ctrl, type).length))),
      ),
    );
  });
  const bigSpell = (cardDef: CardDef, mode: Mode) =>
    when(
      cardDef,
      'cast',
      mode,
      (_game, self, event) => event.player === self.ctrl && event.d.mv + (event.item.x ?? 0) >= 4,
    );
  defineCard('Kulrath Mystic', cardDef => bigSpell(cardDef, scripted(rest(row(cardDef, 'Whenever')))));
  defineCard('Loch Mare', cardDef => {
    entersWith(cardDef, 3);
    counterAbility(cardDef, 'Remove a counter', 1);
    counterAbility(
      cardDef,
      'Remove two counters',
      2,
      makeMode(after(row(cardDef, 'Remove two counters')), [battlefield('creature')], { op: 'stun', t: 0, n: 1 }),
    );
  });
  defineCard('Lofty Dreams', convoke);
  defineCard('Mirrorform', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'bf', filter: { types: ['permanent'], not: ['Aura'] } }],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          // A copy effect (CR 707.2), so a copied permanent's own exceptions come too and a copy effect that ends
          // later does not undo this one.
          for (const permanent of mine(game, ctx.ctrl, other => !game.hasType(other, 'land') && other !== original)) {
            game.becomeCopy(permanent, original);
            permanent.attached = undefined;
          }
        }),
      ),
    ),
  );
  defineCard('Omni-Changeling', cardDef => {
    changeling(cardDef);
    convoke(cardDef);
    hooks(cardDef).asEnters = (game, ctrl, enter) => {
      const all = game.battlefield.filter((permanent: any) => game.isCreature(permanent));
      game.pickPerms(
        ctrl,
        `${cardDef.name}: you may have it enter as a copy of a creature.`,
        all,
        0,
        1,
        ([copied]: any[]) => {
          if (!copied) {
            enter();
            return;
          }
          // "Except it has changeling" is part of what it copies (CR 707.9b), there as it enters.
          enter({ copyOf: copied, except: { add: TYPES } });
        },
      );
    };
  });
  defineCard('Rime Chill', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => vivid(game, playerIndex);
    const creature = battlefield('creature', { optional: true });
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n').slice(1).join(' '),
        [creature, creature],
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            game.tap(permanent);
            game.putCounters(permanent, 'stun', 1, false, ctx.ctrl);
          }
          game.draw(ctx.ctrl, 1);
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Rimefire Torque', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) => chooseType(game, ctrl, type => enter({ note: type }));
    when(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', t: 'self', n: 1, kind: 'charge' }),
      (game, self, event) => event.perm.ctrl === self.ctrl && !!self.note && sub(game, event.perm, self.note),
    );
    const line = row(cardDef, 'Remove three');
    ability(
      cardDef,
      line,
      {
        tap: true,
        extra: {
          can: (_game, permanent) => (permanent.counters.charge ?? 0) >= 3,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            permanent.counters.charge -= 3;
            next();
          },
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          let armed = true;
          game.turnTrigs.push({
            on: 'cast',
            test: (event: any) => {
              const matched =
                armed &&
                event.player === ctx.ctrl &&
                event.d.types.some((type: string) => /instant|sorcery/.test(type));
              if (matched) {
                armed = false;
              }
              return matched;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: after(line).split(', ')[1],
            fn: (event: any) => {
              if (game.stack.includes(event.item)) {
                game.copySpell(event.item, ctx.ctrl);
              }
            },
          });
        }),
      ),
    );
  });
  defineCard('Run Away Together', cardDef =>
    spell(
      cardDef,
      makeMode(clean(cardDef), [battlefield('creature you control'), battlefield('creature an opponent controls')], {
        op: 'bounce',
        ts: [0, 1],
      }),
    ),
  );
  defineCard('Shinestriker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, vivid(game, ctx.ctrl))),
      ),
    ),
  );
  defineCard('Silvergill Mentor', cardDef => beholdOr(cardDef, 'Merfolk', '{2}'));
  defineCard('Spell Snare', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          onStack(
            'a spell with mana value 2',
            item => item.kind === 'spell' && def(item.face ?? item.card.name).mv + (item.x ?? 0) === 2,
          ),
        ],
        { op: 'counter', t: 0 },
      ),
    ),
  );
  defineCard('Sunderflock', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      Math.max(0, ...typed(game, playerIndex, 'Elemental').map((permanent: any) => game.defOf(permanent).mv));
    when(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn(game =>
          game.leaveAll(
            game.battlefield
              .filter((other: any) => game.isCreature(other) && !sub(game, other, 'Elemental'))
              .map((perm: any) => ({ perm, to: 'hand' })),
          ),
        ),
      ),
      (_game, self, event) => event.perm === self && self.cast?.by !== undefined,
    );
  });
  // The owner of a permanent or spell chooses where in their library it goes.
  const tuck = (game: G, owner: number, what: string, options: [string, string][], then: (where: string) => void) =>
    game.choose(
      owner,
      `Where does ${what} go?`,
      options.map(([id, label]) => ({ id, label })),
      1,
      1,
      ([where]: string[]) => then(where),
    );
  defineCard('Swat Away', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.active !== playerIndex && game.combat?.attackers.some((attack: any) => !attack.target) ? 2 : 0;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'owner'),
        [
          {
            zone: 'bf',
            desc: 'a spell or a creature',
            // The engine's own rules for each kind, so protection and "hexproof from" count too.
            pick: (game: G, ctrl: number, source?: string, _ev?: any, aim?: any) => [
              ...game.candidates({ zone: 'stack' }, ctrl, source, aim),
              ...game.candidates(battlefield('creature'), ctrl, source, aim),
            ],
          },
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          const places: [string, string][] = [
            ['top', 'On top of the library'],
            ['bottom', 'On the bottom of the library'],
          ];
          if (permanent) {
            tuck(game, permanent.card.owner, game.label(permanent), places, where => game.leave(permanent, where));
          } else if (item) {
            tuck(game, item.card.owner, item.name, places, where => {
              game.stack = game.stack.filter((entry: any) => entry !== item);
              if (item.copy) {
                return;
              }
              const { library } = game.players[item.card.owner];
              if (where === 'top') {
                library.unshift(item.card);
              } else {
                library.push(item.card);
              }
              game.event(`${item.name} is put on the ${where} of its owner's library.`);
            });
          }
        }),
      ),
    );
  });
  defineCard('Tanufel Rimespeaker', cardDef => bigSpell(cardDef, scripted(rest(row(cardDef)))));
  defineCard('Temporal Cleansing', cardDef => {
    convoke(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'owner'),
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { owner } = permanent.card;
          tuck(
            game,
            owner,
            game.label(permanent),
            [
              ['second', 'Second from the top of the library'],
              ['bottom', 'On the bottom of the library'],
            ],
            where => {
              const { library } = game.players[owner];
              const { card, token } = permanent;
              game.leave(permanent, where === 'bottom' ? 'bottom' : 'top');
              if (where === 'bottom' || token || library[0] !== card) {
                return;
              }
              library.shift();
              library.splice(Math.min(1, library.length), 0, card);
            },
          );
        }),
      ),
    );
  });
  defineCard('Thirst for Identity', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        { op: 'draw', n: 3 },
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            'Discard a creature card, or choose nothing and discard two cards.',
            hand.filter((card: any) => isCreatureCard(def(card.name))),
            0,
            1,
            (cards: any[]) => {
              if (cards.length) {
                game.discardCards(ctx.ctrl, cards);
              } else {
                game.discard(ctx.ctrl, 2);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Unexpected Assistance', convoke);
  const offTurn: NonNullable<Trigger['when']> = (game, self, event) =>
    event.player === self.ctrl && game.active !== self.ctrl;
  defineCard('Unwelcome Sprite', cardDef => when(cardDef, 'cast', scripted(rest(row(cardDef, 'Whenever'))), offTurn));
  defineCard('Wanderwine Farewell', cardDef => {
    convoke(cardDef);
    const permanent = battlefield('nonland permanent');
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Return'),
        [permanent, { ...permanent, optional: true }],
        fn((game, ctx) => {
          const targets = targetPerms(game, ctx);
          // They return together, and only those that reached a hand count (a token goes there before it ceases
          // to exist).
          game.leaveAll(targets.map((perm: any) => ({ perm, to: 'hand' })));
          const n = targets.filter(
            (target: any) => target.token || game.players[target.card.owner].hand.includes(target.card),
          ).length;
          if (typed(game, ctx.ctrl, 'Merfolk').length) {
            game.createTokens(ctx.ctrl, [{ name: merfolk(), n }]);
          }
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Wild Unraveling', cardDef => blightOr(cardDef, 2, '{1}'));

  // ------------------------------------------------------------------ black

  defineCard('Bitterbloom Bearer', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        { op: 'life', n: -1 },
        fn((game, ctx) => createNamed(game, ctx.ctrl, faerie())),
      ),
    ),
  );
  defineCard('Blight Rot', cardDef =>
    spell(cardDef, makeMode(clean(cardDef), [battlefield('creature')], { op: 'counters', t: 0, n: 4, kind: MINUS })),
  );
  defineCard('Blighted Blackthorn', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      blightThen(2, (game, ctx) => {
        game.draw(ctx.ctrl, 1);
        game.life(ctx.ctrl, -1);
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Bloodline Bidding', cardDef => {
    convoke(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Choose a creature type'),
        [],
        fn((game, ctx) =>
          chooseType(game, ctx.ctrl, type => {
            const cards = game.players[ctx.ctrl].graveyard.filter((card: any) => {
              const seen = def(card.name);
              return isCreatureCard(seen) && seen.subtypes.includes(type);
            });
            game.enterAll(cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })));
          }),
        ),
      ),
    );
  });
  const drain = (game: G, playerIndex: number, count: number) => {
    game.life(1 - playerIndex, -count);
    game.life(playerIndex, count);
  };
  defineCard('Boggart Mischief', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        blightThen(1, (game, ctx) => game.createTokens(ctx.ctrl, [{ name: goblin(), n: 2 }])),
      ),
    );
    when(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => drain(game, ctx.ctrl, 1)),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Goblin'),
    );
  });
  defineCard('Boggart Prankster', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef)),
        [
          {
            zone: 'bf',
            desc: 'an attacking Goblin you control',
            filter: { types: ['Goblin'], ctrl: 'you', attacking: true },
          },
        ],
        { op: 'pump', t: 0, p: 1, tt: 0, kws: [] },
      ),
    ),
  );
  defineCard("Bogslither's Embrace", cardDef => blightOr(cardDef, 1, '{3}'));
  defineCard('Champion of the Weird', cardDef => {
    champion(cardDef, 'Goblin');
    const line = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, _permanent, playerIndex) =>
            game.players[playerIndex].life >= 1 && blightable(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -1);
            blight(game, playerIndex, 2, next);
          },
        },
      },
      makeMode(
        unsorcery(after(line)),
        [OPP],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            blight(game, +ctx.targets[0][1], 2);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  const elfInGraveyard = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.some((card: any) => def(card.name).subtypes.includes('Elf'));
  defineCard('Creakwood Safewright', cardDef => {
    entersWith(cardDef, 3);
    when(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          if (elfInGraveyard(game, ctx.ctrl)) {
            removeMinus(game.perm(ctx.source));
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && self.counters[MINUS] > 0 && elfInGraveyard(game, self.ctrl),
    );
  });
  defineCard('Darkness Descends', cardDef =>
    spell(
      cardDef,
      makeMode(clean(cardDef), [], { op: 'counters', filter: { types: ['creature'] }, n: 2, kind: MINUS }),
    ),
  );
  defineCard('Dawnhand Eulogist', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        { op: 'mill', n: 3 },
        fn((game, ctx) => {
          if (elfInGraveyard(game, ctx.ctrl)) {
            drain(game, ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );
  defineCard('Dose of Dawnglow', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [graveyardTarget('a creature card in your graveyard', isCreatureCard)],
        { op: 'reanimate', t: 0 },
        fn((game, ctx) => {
          if (game.active !== ctx.ctrl || !['main1', 'main2'].includes(game.step)) {
            blight(game, ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );
  defineCard('Dream Seizer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        blightThen(1, (game, ctx) => game.discard(1 - ctx.ctrl, 1)),
      ),
    ),
  );
  defineCard('Gloom Ripper', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [battlefield('creature you control'), battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const count =
            typed(game, ctx.ctrl, 'Elf').length +
            game.players[ctx.ctrl].graveyard.filter((card: any) => def(card.name).subtypes.includes('Elf')).length;
          const [own, theirs] = ctx.targets.map((id: string | null) => game.perm(id));
          if (own) {
            eot(own, { p: count });
          }
          if (theirs) {
            eot(theirs, { t: -count });
          }
        }),
      ),
    ),
  );
  defineCard('Gnarlbark Elm', cardDef => {
    entersWith(cardDef, 2);
    counterAbility(cardDef, 'Remove two counters', 2);
  });
  defineCard('Graveshifter', cardDef => {
    changeling(cardDef);
    // "You may return target card": choosing no target is the same as choosing not to.
    const card = graveyardTarget('a creature card in your graveyard', isCreatureCard, true, true);
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [card], { op: 'raise', t: 0 }));
  });
  defineCard('Grub, Notorious Auntie', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        blightThen(1, (game, ctx, blighted) => {
          game.copyToken(blighted, ctx.ctrl, { tapped: true }, (token: any) => {
            if (game.combat) {
              game.combat.attackers.push({ id: token.id, blockers: [], blocked: game.step !== 'declareAttackers' });
              game.event(`${game.label(token)} enters tapped and attacking.`);
            }
            game.later(ctx.ctrl, game.defOf(token).name, 'Sacrifice this token.', () => {
              if (game.here(token)) {
                game.sacrifice(token);
              }
            });
          });
        }),
      ),
    ),
  );
  defineCard('Grub, Storied Matriarch // Grub, Notorious Auntie', () => {});
  defineCard('Gutsplitter Gang', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(
        rest(row(cardDef)),
        [],
        blightThen(
          2,
          () => {},
          (game, ctx) => game.life(ctx.ctrl, -3),
        ),
      ),
    ),
  );
  defineCard('Heirloom Auntie', cardDef => {
    entersWith(cardDef, 2);
    when(
      cardDef,
      'otherCreatureDies',
      makeMode(rest(row(cardDef, 'dies')), [], { op: 'surveil', n: 1 }, removeMinusFx),
      (_game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl,
    );
  });
  defineCard('Iron-Shield Elf', cardDef => {
    const line = row(cardDef, 'Discard a card');
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].hand.length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(playerIndex, 'Discard a card.', game.players[playerIndex].hand, 1, 1, (cards: any[]) => {
              game.discardCards(playerIndex, cards);
              next();
            }),
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          eot(source, { kws: ['indestructible'] });
          game.tap(source);
        }),
      ),
    );
  });
  defineCard('Mudbutton Cursetosser', cardDef => {
    beholdOr(cardDef, 'Goblin', '{2}');
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [
          {
            zone: 'bf',
            desc: 'a creature an opponent controls with power 2 or less',
            pick: (game: G, ctrl: number) =>
              game.battlefield
                .filter(
                  (permanent: any) =>
                    permanent.ctrl !== ctrl && game.isCreature(permanent) && game.power(permanent) <= 2,
                )
                .map((permanent: any) => permanent.id),
          },
        ],
        { op: 'destroy', t: 0 },
      ),
    );
  });
  defineCard('Nameless Inversion', cardDef => {
    changeling(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, {
            p: 3,
            t: -3,
            subs: game.subtypes(permanent).filter((type: string) => !TYPES.includes(type)),
          });
        }),
      ),
    );
  });
  defineCard('Nightmare Sower', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(rest(row(cardDef, 'Whenever')), [battlefield('creature', { optional: true })], {
        op: 'counters',
        t: 0,
        n: 1,
        kind: MINUS,
      }),
      offTurn,
    ),
  );
  defineCard('Perfect Intimidation', cardDef => {
    const [first, second] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const exileTwo = (slot: number) =>
      fn((game, ctx) => {
        const target = ctx.targets[slot];
        if (!target) {
          return;
        }
        const who = +target[1];
        game.pickCards(who, 'Exile two cards from your hand.', game.players[who].hand, 2, 2, (cards: any[]) => {
          for (const card of cards) {
            game.move(card, 'exile');
          }
          game.event(`${game.pname(who)} exiles ${cards.length} card(s) from their hand.`);
        });
      });
    const clear = (slot: number) =>
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[slot]);
        if (permanent) {
          permanent.counters = {};
        }
      });
    spell(
      cardDef,
      makeMode(first, [OPP], exileTwo(0)),
      makeMode(second, [battlefield('creature')], clear(0)),
      makeMode(`${first} ${second}`, [OPP, battlefield('creature')], exileTwo(0), clear(1)),
    );
  });
  defineCard('Requiting Hex', cardDef => {
    mayBlight(cardDef, 1);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Destroy'),
        [battlefield('creature with mana value 2 or less')],
        { op: 'destroy', t: 0 },
        fn((game, ctx) => {
          if (ctx.kicked) {
            game.life(ctx.ctrl, 2);
          }
        }),
      ),
    );
  });
  defineCard('Retched Wretch', cardDef =>
    when(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const { card, token } = ctx.ev.perm;
          if (token || !game.players[card.owner].graveyard.includes(card) || !game.take(card)) {
            return;
          }
          loseAll(game.enter(card, card.owner));
        }),
      ),
      (_game, self, event) => event.perm === self && self.counters[MINUS] > 0,
    ),
  );
  defineCard("Scarblade's Malice", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['deathtouch', 'lifelink'] });
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: clean(cardDef).split('this turn, ')[1],
            fn: () => createNamed(game, ctx.ctrl, tokenName('Elf', 2, 2, ['B', 'G'], ['Elf'], false, [])),
          });
        }),
      ),
    ),
  );
  defineCard('Shimmercreep', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => drain(game, ctx.ctrl, vivid(game, ctx.ctrl))),
      ),
    ),
  );
  defineCard('Unbury', cardDef => {
    const [first, second] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const card = graveyardTarget('a creature card in your graveyard', isCreatureCard);
    spell(
      cardDef,
      makeMode(first, [card], { op: 'raise', t: 0 }),
      makeMode(second, [card, card], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }),
    );
    addCheck(cardDef, (game, _playerIndex, choice) => {
      if (choice.targets.length < 2) {
        return null;
      }
      const [one, two] = choice.targets.map((id: string | null) => game.gyCard(id));
      if (!one || !two || one === two) {
        return 'Choose two different creature cards.';
      }
      const shared = def(one.name).subtypes.some(type => TYPES.includes(type) && def(two.name).subtypes.includes(type));
      return shared ? null : 'The two cards must share a creature type.';
    });
  });

  // ------------------------------------------------------------------ red

  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
  // A creature deals damage equal to its power to another permanent.
  const bite = (game: G, biter: any, bitten: any) => {
    if (biter && bitten) {
      hit(game, biter, bitten, game.power(biter));
    }
  };
  defineCard('Boldwyr Aggressor', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        sub(game, permanent, 'Giant') && { kws: ['double strike'] },
    ),
  );
  defineCard('Boneclub Berserker', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && {
          p: 2 * typed(game, source.ctrl, 'Goblin').filter((other: any) => other !== source).length,
        },
    ),
  );
  defineCard('Boulder Dash', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'any' }, { zone: 'any' }],
        { op: 'damage', t: 0, n: 2 },
        { op: 'damage', t: 1, n: 1 },
      ),
    );
    distinct(cardDef);
  });
  defineCard('Brambleback Brute', cardDef => {
    entersWith(cardDef, 2);
    counterAbility(
      cardDef,
      'Remove a counter',
      1,
      makeMode(
        unsorcery(after(row(cardDef, 'Remove a counter'))),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't block"] });
          }
        }),
      ),
    );
  });
  defineCard('Burning Curiosity', cardDef => {
    mayBlight(cardDef, 1);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile'),
        [],
        fn((game, ctx) => game.exec({ op: 'impulse', n: ctx.kicked ? 3 : 2 }, ctx)),
      ),
    );
  });
  defineCard('Champion of the Path', cardDef => {
    champion(cardDef, 'Elemental');
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          // As it last existed if it has left the battlefield (CR 608.2h).
          const here = game.perm(ctx.ev.perm.id);
          const last = here ? undefined : game.lki(ctx.ev.perm.id);
          const source = here ?? last;
          if (!source) {
            return;
          }
          const power = here ? game.power(here) : last!.power;
          game.damagePlayer(1 - ctx.ctrl, power, here ? game.kws(here) : last!.kws, ctx.ctrl, source);
        }),
      ),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Elemental'),
    );
  });
  defineCard('Cinder Strike', cardDef => {
    mayBlight(cardDef, 1);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'deals 2 damage'),
        [battlefield('creature')],
        fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: ctx.kicked ? 4 : 2 }, ctx)),
      ),
    );
  });
  defineCard('End-Blaze Epiphany', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: clean(cardDef).split('this turn, ')[1],
            fn: () => {
              const player = game.players[ctx.ctrl];
              const power = game.lki(permanent.id)?.power ?? game.power(permanent);
              const cards = player.library.splice(0, Math.max(0, power));
              player.exile.push(...cards);
              game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
              game.pickCards(
                ctx.ctrl,
                'Choose a card you may play until the end of your next turn.',
                cards,
                1,
                1,
                ([card]: any[]) => {
                  if (!card) {
                    return;
                  }
                  game.grant(card, {
                    by: ctx.ctrl,
                    zone: 'exile',
                    until: game.turn + (game.active === ctx.ctrl ? 2 : 1),
                  });
                },
              );
            },
          });
        }),
        { op: 'damage', t: 0, n: 'X' },
      ),
    ),
  );
  // The compiler reads its token as the red Goblin of other sets.
  defineCard('Elder Auntie', cardDef => {
    cardDef.triggers = [];
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], { op: 'token', n: 1, token: goblin() }));
  });
  defineCard('Enraged Flamecaster', cardDef =>
    bigSpell(cardDef, makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'damage', each: 'opp', n: 2 })),
  );
  defineCard('Explosive Prodigy', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.damagePerm(permanent, vivid(game, ctx.ctrl), ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Feed the Flames', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['exile instead'] });
          }
        }),
        { op: 'damage', n: 5, t: 0 },
      ),
    ),
  );
  defineCard('Giantfall', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        first,
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => bite(game, game.perm(ctx.targets[0]), game.perm(ctx.targets[1]))),
      ),
      scripted(second),
    );
  });
  defineCard('Goatnap', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'], p: sub(game, permanent, 'Goat') ? 3 : 0 });
        }),
      ),
    ),
  );
  defineCard('Gristle Glutton', cardDef => {
    const line = row(cardDef, 'Blight 1');
    ability(
      cardDef,
      line,
      { tap: true, extra: blightCost(1) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          game.pickCards(ctx.ctrl, 'Discard a card.', game.players[ctx.ctrl].hand, 1, 1, (cards: any[]) => {
            if (!cards.length) {
              return;
            }
            game.discardCards(ctx.ctrl, cards);
            game.draw(ctx.ctrl, 1);
          }),
        ),
      ),
    );
  });
  defineCard('Meek Attack', cardDef => {
    const line = row(cardDef);
    ability(
      cardDef,
      line,
      { mana: '{1}{R}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a creature card with total power and toughness 5 or less onto the battlefield.',
            game.players[ctx.ctrl].hand.filter((card: any) => {
              const [power, toughness] = cardPT(game, card);
              return isCreatureCard(def(card.name)) && power + toughness <= 5;
            }),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              putOnto(game, card, ctx.ctrl, {}, permanent => {
                permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: ['haste'] }];
                game.later(ctx.ctrl, cardDef.name, `Sacrifice ${card.name}.`, () => {
                  if (game.here(permanent)) {
                    game.sacrifice(permanent);
                  }
                });
              });
            },
          ),
        ),
      ),
    );
  });
  defineCard('Scuzzback Scrounger', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(
        rest(row(cardDef)),
        [],
        blightThen(1, (game, ctx) => createNamed(game, ctx.ctrl, 'Treasure')),
      ),
    ),
  );
  defineCard('Sizzling Changeling', changeling);
  defineCard('Soul Immolation', cardDef => {
    // X is chosen as the spell is cast, when its additional cost is paid: no more than the greatest toughness
    // among the caster's creatures, and all of it goes on one creature.
    hooks(cardDef).onCast = (game, item) => {
      const most = Math.max(0, ...creatures(game, item.ctrl).map((permanent: any) => game.toughness(permanent)));
      game.choose(
        item.ctrl,
        `${cardDef.name}: choose X, the number of -1/-1 counters you blight.`,
        Array.from({ length: most + 1 }, (_, i) => ({ id: `${i}`, label: `X = ${i}` })),
        1,
        1,
        ([chosen]: string[]) => {
          item.x = +chosen;
          if (item.x) {
            blight(game, item.ctrl, item.x);
          }
        },
      );
    };
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'deals X damage'),
        [],
        fn((game, ctx) => {
          const amount = ctx.x ?? 0;
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            game.damagePerm(permanent, amount, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
          game.damagePlayer(1 - ctx.ctrl, amount, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    );
  });
  defineCard('Soulbright Seeker', cardDef => {
    beholdOr(cardDef, 'Elemental', '{2}');
    const line = row(cardDef, 'gains trample');
    ability(
      cardDef,
      line,
      { mana: '{R}' },
      makeMode(
        after(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['trample'] });
          }
          // Counted for this permanent and this turn, whether or not it is still on the battlefield.
          game.seekerResolved ??= {};
          const key = `${ctx.source}:${game.turn}`;
          game.seekerResolved[key] = (game.seekerResolved[key] ?? 0) + 1;
          if (game.seekerResolved[key] === 3) {
            game.players[ctx.ctrl].pool.push(['R'], ['R'], ['R'], ['R']);
          }
        }),
      ),
    );
  });
  defineCard('Sourbread Auntie', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [],
        blightThen(2, (game, ctx) => game.createTokens(ctx.ctrl, [{ name: goblin(), n: 2 }])),
      ),
    ),
  );
  defineCard('Squawkroaster', cardDef => {
    hooks(cardDef).base = (game, permanent) => [vivid(game, permanent.ctrl), cardDef.toughness ?? 0];
  });
  defineCard('Sting-Slinger', cardDef => {
    const line = row(cardDef);
    ability(
      cardDef,
      line,
      { mana: '{1}{R}', tap: true, extra: blightCost(1) },
      makeMode(after(line), [], { op: 'damage', each: 'opp', n: 2 }),
    );
  });
  defineCard('Warren Torchmaster', cardDef => {
    const [first, second] = rest(row(cardDef)).split('When you do, ');
    trig(
      cardDef,
      'combat',
      makeMode(
        `${first}When you do, ${second}`,
        [],
        blightThen(1, (game, ctx) =>
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [battlefield('creature')],
              fn((state, inner) => {
                const permanent = state.perm(inner.targets[0]);
                if (permanent) {
                  eot(permanent, { kws: ['haste'] });
                }
              }),
            ),
          ),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ green

  defineCard('Assert Perfection', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), battlefield('creature an opponent controls', { optional: true })],
        { op: 'pump', t: 0, p: 1, tt: 0, kws: [] },
        fn((game, ctx) => bite(game, game.perm(ctx.targets[0]), game.perm(ctx.targets[1]))),
      ),
    ),
  );
  defineCard('Bloom Tender', cardDef => {
    const line = row(cardDef);
    const colorsOf = (game: G, playerIndex: number): string[] =>
      'WUBRG'
        .split('')
        .filter(color => mine(game, playerIndex).some((permanent: any) => game.colorsOf(permanent).includes(color)));
    // The same ability as one tap of units, for automatic payment.
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent === source && colorsOf(game, source.ctrl).map(color => ({ colors: [color] }));
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const colors = colorsOf(game, ctx.ctrl);
          game.exec({ op: 'mana', out: colors.map(color => [color]) }, ctx);
          game.event(`${game.pname(ctx.ctrl)} adds ${colors.map(color => `{${color}}`).join('') || 'no mana'}.`);
        }),
      ),
      // CR 605.1a: it is a mana ability, which does not use the stack.
      { mana: true },
    );
  });
  // "Whenever another creature you control enters while this creature has a -1/-1 counter on it, remove one."
  const shedsOnEntry = (cardDef: CardDef) =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(rest(row(cardDef, 'Whenever')), [], removeMinusFx),
      (_game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && self.counters[MINUS] > 0,
    );
  defineCard('Bristlebane Battler', cardDef => {
    entersWith(cardDef, 5);
    shedsOnEntry(cardDef);
  });
  defineCard('Bristlebane Outrider', cardDef =>
    boost(cardDef, (game, source, permanent) => permanent === source && othersEntered(game, source) > 0 && { p: 2 }),
  );
  defineCard('Champions of the Perfect', cardDef => champion(cardDef, 'Elf'));
  defineCard('Chomping Changeling', changeling);
  defineCard('Dundoolin Weaver', cardDef =>
    when(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [graveyardTarget('a permanent card in your graveyard', isPermanent)],
        fn((game, ctx) => {
          if (creatures(game, ctx.ctrl).length >= 3) {
            game.exec({ op: 'raise', t: 0 }, ctx);
          }
        }),
      ),
      (game, self, event) => event.perm === self && creatures(game, self.ctrl).length >= 3,
    ),
  );
  defineCard('Luminollusk', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, vivid(game, ctx.ctrl))),
      ),
    ),
  );
  defineCard('Lys Alana Dignitary', cardDef => {
    beholdOr(cardDef, 'Elf', '{2}');
    const line = row(cardDef, 'Add');
    // The same ability as one tap of two green units, for automatic payment.
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent === source && elfInGraveyard(game, source.ctrl) && [{ colors: ['G'] }, { colors: ['G'] }];
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(after(line).split('. ')[0], [], { op: 'mana', out: [['G'], ['G']] }),
      {
        only: (game, _permanent, playerIndex) =>
          elfInGraveyard(game, playerIndex) ? null : 'There is no Elf card in your graveyard.',
        // CR 605.1a: it is a mana ability, which does not use the stack.
        mana: true,
      },
    );
  });
  defineCard('Midnight Tilling', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => millAndTake(game, ctx.ctrl, 4)),
      ),
    ),
  );
  defineCard('Mistmeadow Council', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (typed(game, playerIndex, 'Kithkin').length ? 1 : 0);
  });
  defineCard('Moon-Vigil Adherents', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return false;
      }
      const count =
        creatures(game, source.ctrl).length +
        game.players[source.ctrl].graveyard.filter((card: any) => isCreatureCard(def(card.name))).length;
      return { p: count, t: count };
    }),
  );
  const elf = () => tokenName('Elf', 2, 2, ['B', 'G'], ['Elf'], false, []);
  defineCard("Morcant's Eyes", cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{4}{G}{G}', sac: true },
      makeMode(
        unsorcery(after(line)),
        [],
        fn((game, ctx) => {
          const count = game.players[ctx.ctrl].graveyard.filter((card: any) =>
            def(card.name).subtypes.includes('Elf'),
          ).length;
          // One event for all X tokens.
          if (count) {
            game.createTokens(ctx.ctrl, [{ name: elf(), n: count }]);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Pummeler for Hire', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          game.life(
            ctx.ctrl,
            Math.max(0, ...typed(game, ctx.ctrl, 'Giant').map((permanent: any) => game.power(permanent))),
          ),
        ),
      ),
    ),
  );
  defineCard('Sapling Nursery', cardDef => {
    // Affinity for Forests: a generic mana less for each Forest its caster controls.
    hooks(cardDef).less = (game, playerIndex) => typed(game, playerIndex, 'Forest').length;
    const line = row(cardDef, 'Exile ~');
    ability(
      cardDef,
      line,
      {
        mana: line.slice(0, line.indexOf(',')),
        extra: {
          can: () => true,
          pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
            game.leave(permanent, 'exile');
            next();
          },
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, x => sub(game, x, 'Treefolk', 'Forest'))) {
            eot(permanent, { kws: ['indestructible'] });
          }
        }),
      ),
    );
  });
  defineCard('Tend the Sprigs', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        { op: 'search', what: 'basic' },
        fn((game, ctx) => {
          const count = mine(
            game,
            ctx.ctrl,
            permanent => game.hasType(permanent, 'land') || sub(game, permanent, 'Treefolk'),
          ).length;
          if (count >= 7) {
            createNamed(game, ctx.ctrl, tokenName('Treefolk', 3, 4, ['G'], ['Treefolk'], false, ['reach']));
          }
        }),
      ),
    ),
  );
  defineCard('Thoughtweft Charge', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        { op: 'pump', t: 0, p: 3, tt: 3, kws: [] },
        fn((game, ctx) => {
          if (game.players[ctx.ctrl].stats.creaturesEntered) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  const millThree = (cardDef: CardDef) => {
    const line = row(cardDef, 'mill three');
    return line.slice(line.indexOf('mill three'));
  };
  defineCard('Trystan, Penitent Culler', cardDef => {
    trig(
      cardDef,
      'transformed',
      makeMode(
        millThree(cardDef),
        [],
        { op: 'mill', n: 3 },
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may exile an Elf card from your graveyard.',
            game.players[ctx.ctrl].graveyard.filter((card: any) => def(card.name).subtypes.includes('Elf')),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.life(1 - ctx.ctrl, -2);
            },
          ),
        ),
      ),
    );
  });
  defineCard('Trystan, Callous Cultivator // Trystan, Penitent Culler', cardDef => {
    const mode = makeMode(
      millThree(cardDef),
      [],
      { op: 'mill', n: 3 },
      fn((game, ctx) => {
        if (elfInGraveyard(game, ctx.ctrl)) {
          game.life(ctx.ctrl, 2);
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'transformed', mode);
  });
  defineCard('Wildvine Pummeler', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => vivid(game, playerIndex);
  });

  // ------------------------------------------------------------------ multicolored

  defineCard('Boggart Cursecrafter', cardDef =>
    when(
      cardDef,
      'otherCreatureDies',
      makeMode(rest(row(cardDef, 'dies')), [], { op: 'damage', each: 'opp', n: 1 }),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Goblin'),
    ),
  );
  defineCard('Chaos Spewer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const cost = parseCost('{2}');
          if (!game.plan(ctx.ctrl, cost)) {
            blight(game, ctx.ctrl, 2);
            return;
          }
          game.may(
            ctx.ctrl,
            `${cardDef.name}: pay {2}? Otherwise you blight 2.`,
            () => game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost)),
            () => blight(game, ctx.ctrl, 2),
          );
        }),
      ),
    ),
  );
  defineCard('Chitinous Graspling', changeling);
  defineCard('Deceit', cardDef => {
    // Each ability asks how the mana spent to cast it was coloured, so the caster may choose with "spend".
    cardDef.spendColors = true;
    for (const color of ['U', 'B']) {
      const line = row(cardDef, `{${color}}{${color}} was spent`);
      const effect = line.slice(line.indexOf('cast it, ') + 'cast it, '.length);
      trig(
        cardDef,
        'etb',
        { ...scripted(effect[0].toUpperCase() + effect.slice(1)), text: rest(line) },
        { when: (_game, self, event) => event.perm === self && spentOf(self.cast?.spent, color) >= 2 },
      );
    }
    evoke(cardDef, row(cardDef, /^Evoke /).slice('Evoke '.length));
  });
  defineCard('Deepchannel Duelist', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Merfolk') && { p: 1, t: 1 },
    ),
  );
  // The Eclipsed cycle: look at the top four cards and take one of the three kinds the card names.
  for (const name of ['Eclipsed Boggart', 'Eclipsed Elf', 'Eclipsed Flamekin', 'Eclipsed Kithkin', 'Eclipsed Merrow']) {
    defineCard(name, cardDef => {
      const kinds = row(cardDef)
        .match(/reveal an? (\w+), (\w+), or (\w+) card/)!
        .slice(1);
      trig(
        cardDef,
        'etb',
        makeMode(
          rest(row(cardDef)),
          [],
          fn((game, ctx) => {
            const player = game.players[ctx.ctrl];
            const top = player.library.splice(0, 4);
            game.pickCards(
              ctx.ctrl,
              `You see ${names(top)}. You may take one ${kinds.join(', ')} card; the rest go on the bottom in a random order.`,
              top.filter((card: any) => kinds.some(type => def(card.name).subtypes.includes(type))),
              0,
              1,
              (cards: any[]) => {
                for (const card of cards) {
                  top.splice(top.indexOf(card), 1);
                  game.event(`${player.name} reveals and takes ${card.name}.`);
                  player.hand.push(card);
                }
                game.bottomRandom(ctx.ctrl, top);
              },
            );
          }),
        ),
      );
    });
  }

  // ------------------------------------------------------------------ the second sweep, in collector order

  // "Until your next turn": over once a turn of this player's begins after the one it started in.
  const untilYourNextTurn = (game: G, playerIndex: number) => {
    const start = game.turn;
    return (now: G) => now.turn > start && now.active === playerIndex;
  };
  // Two creatures fight: each deals damage equal to its power to the other.
  const fight = (game: G, first: any, second: any) => {
    const [firstPower, secondPower] = [game.power(first), game.power(second)];
    const [firstKeywords, secondKeywords] = [game.kws(first), game.kws(second)];
    game.damagePerm(second, firstPower, firstKeywords, first.ctrl, first);
    game.damagePerm(first, secondPower, secondKeywords, second.ctrl, second);
  };

  // The Commands: choose two of the four modes, each read from its line of the card.
  const command = (cardDef: CardDef, modes: Mode[]) => spell(cardDef, ...pairs(modes));
  const copyOf = (line: string, type: string) =>
    makeMode(
      line,
      [battlefield(`${type} you control`)],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          game.copyToken(permanent, ctx.ctrl);
        }
      }),
    );
  // An effect carried out as though the target player controlled it, or on one permanent as its target.
  const asPlayer = (ctx: Ctx, playerId: string) => Object.assign(Object.create(ctx), { ctrl: +playerId[1] });
  const onPerm = (ctx: Ctx, permanent: any) => Object.assign(Object.create(ctx), { targets: [permanent.id] });
  // The target player of a mode's first slot, or -1, which controls nothing, when that target became illegal.
  const playerOf = (ctx: Ctx) => (ctx.targets[0] ? +ctx.targets[0][1] : -1);
  // The Incarnations: one enters ability for each colour whose two mana were spent, and evoke.
  const incarnation = (cardDef: CardDef, own: Record<string, Mode> = {}) => {
    cardDef.spendColors = true;
    for (const color of 'WUBRG') {
      if (!cardDef.text.includes(`{${color}}{${color}} was spent`)) {
        continue;
      }
      const line = row(cardDef, `{${color}}{${color}} was spent`);
      const effect = line.slice(line.indexOf('cast it, ') + 'cast it, '.length);
      trig(
        cardDef,
        'etb',
        { ...(own[color] ?? scripted(effect[0].toUpperCase() + effect.slice(1))), text: rest(line) },
        { when: (_game, self, event) => event.perm === self && spentOf(self.cast?.spent, color) >= 2 },
      );
    }
    evoke(cardDef, row(cardDef, /^Evoke /).slice('Evoke '.length));
  };

  const COLOR_NAMES: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
  // Proliferate: any number of permanents and players with counters each get another counter of each kind.
  const proliferate = (game: G, playerIndex: number) => {
    const permanents = game.battlefield.filter(hasCounter);
    const players = [0, 1].filter(i => (game.players[i].poison ?? 0) > 0);
    const options = [
      ...permanents.map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
      ...players.map(i => ({ id: `P${i}`, label: `${game.pname(i)} (poison)` })),
    ];
    if (!options.length) {
      return;
    }
    game.choose(
      playerIndex,
      'Proliferate: choose any number of permanents and players to give another counter of each kind they have.',
      options,
      0,
      options.length,
      (ids: string[]) => {
        for (const id of ids) {
          if (/^P[01]$/.test(id)) {
            game.poison(+id[1], 1);
            continue;
          }
          const permanent = game.perm(id);
          for (const [kind, n] of Object.entries(permanent?.counters ?? {})) {
            if ((n as number) > 0) {
              game.putCounters(permanent, kind, 1);
            }
          }
        }
      },
    );
  };

  defineCard('Oko, Shadowmoor Scion', cardDef => {
    const milling = row(cardDef, '−1:');
    ability(
      cardDef,
      milling,
      { loyalty: -1 },
      makeMode(
        after(milling),
        [],
        fn((game, ctx) => millAndTake(game, ctx.ctrl, 3)),
      ),
    );
    // The loyalty abilities are listed in the order they are printed.
    cardDef.activated.unshift(cardDef.activated.pop()!);
    const line = row(cardDef, '−6:');
    const emblemText = line.split('"')[1];
    const emblem = namedToken(`${cardDef.name} Emblem`, {
      types: ['emblem'],
      typeLine: 'Emblem — Oko',
      text: emblemText,
      h: {
        boost: (game, source, permanent) =>
          permanent.ctrl === source.ctrl &&
          game.isCreature(permanent) &&
          sub(game, permanent, source.note) && { p: 3, t: 3, kws: ['vigilance', 'hexproof'] },
      },
    });
    ability(
      cardDef,
      line,
      { loyalty: -6 },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          chooseType(game, ctx.ctrl, type => {
            createNamed(game, ctx.ctrl, emblem, {
              afterEntering: (made: any) => {
                made.note = type;
              },
            });
            game.event(`${game.pname(ctx.ctrl)} gets an emblem for ${type}.`);
          }),
        ),
      ),
    );
  });
  defineCard('Oko, Lorwyn Liege // Oko, Shadowmoor Scion', cardDef => {
    const gains = row(cardDef, '+2:');
    ability(
      cardDef,
      gains,
      { loyalty: 2 },
      makeMode(
        after(gains),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], add: TYPES }];
          }
        }),
      ),
    );
    const weakens = row(cardDef, '+1:');
    ability(
      cardDef,
      weakens,
      { loyalty: 1 },
      makeMode(
        after(weakens),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const until = untilYourNextTurn(game, ctx.ctrl);
          game.lasting.push({
            until,
            boost: (other: any) => (other === permanent ? { p: -2, t: 0, kws: [] } : undefined),
          });
        }),
      ),
    );
  });
  defineCard('Aurora Awakener', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const want = vivid(game, ctx.ctrl);
          let found = 0;
          let count = 0;
          while (count < player.library.length && found < want) {
            if (isPermanent(def(player.library[count].name))) {
              found += 1;
            }
            count += 1;
          }
          const revealed = player.library.slice(0, count);
          game.event(`${player.name} reveals ${names(revealed)}.`);
          const fits = revealed.filter((card: any) => isPermanent(def(card.name)));
          game.pickCards(
            ctx.ctrl,
            'Choose any number of the revealed permanent cards to put onto the battlefield.',
            fits,
            0,
            fits.length,
            // They enter together, so an Aura among them can't enchant one that enters with it (see enterAll()).
            (cards: any[]) => {
              game.enterAll(cards.map(card => ({ card, ctrl: ctx.ctrl })));
              game.queue.unshift(() =>
                game.bottomRandom(
                  ctx.ctrl,
                  revealed.filter((card: any) => player.library.includes(card)).map((card: any) => game.take(card)),
                ),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Celestial Reunion', cardDef => {
    // What a player could behold for the cost: creatures of the type they control and creature cards in hand.
    const creaturesOf = (game: G, playerIndex: number, type: string) =>
      beholdable(game, playerIndex, type).filter(option =>
        option.card ? isCreatureCard(def(option.card.name)) : game.isCreature(option.permanent),
      );
    const able = (game: G, playerIndex: number) =>
      TYPES.filter(type => creaturesOf(game, playerIndex, type).length >= 2);
    cardDef.kicker = { text: 'choose a creature type and behold two creatures of that type' };
    addCheck(cardDef, (game, playerIndex, choice) =>
      choice.kicked && !able(game, playerIndex).length ? 'You cannot behold two creatures of one type.' : null,
    );
    hooks(cardDef).onCast = (game, item) => {
      if (!item.kicked) {
        return;
      }
      game.choose(
        item.ctrl,
        'Choose a creature type to behold two creatures of.',
        able(game, item.ctrl).map(type => ({ id: type, label: type })),
        1,
        1,
        ([type]: string[]) => {
          const options = creaturesOf(game, item.ctrl, type);
          game.choose(
            item.ctrl,
            `Behold two ${type} creatures: choose them from those you control and your hand.`,
            options.map((option, i) => ({ id: `${i}`, label: option.label })),
            2,
            2,
            (ids: string[]) => {
              Object.assign(item, { reunion: type });
              game.event(
                `${game.pname(item.ctrl)} chooses ${type} and beholds ${ids.map(id => options[+id].label).join(' and ')}.`,
              );
            },
          );
        },
      );
    };
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n')[1],
        [],
        fn((game, ctx) => {
          const type = ctx.item?.reunion;
          searchRevealed(
            game,
            ctx.ctrl,
            `a creature card with mana value ${ctx.x ?? 0} or less`,
            seen => isCreatureCard(seen) && seen.mv <= (ctx.x ?? 0),
            card => {
              game.players[ctx.ctrl].hand.push(card);
              if (type && def(card.name).subtypes.includes(type)) {
                putOnto(game, card, ctx.ctrl);
              }
            },
          );
        }),
      ),
    );
  });
  defineCard('Formidable Speaker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Choose a card to discard and search for a creature card, or none.',
            game.players[ctx.ctrl].hand,
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.discardCards(ctx.ctrl, [card]);
              searchRevealed(game, ctx.ctrl, 'a creature card', isCreatureCard, found =>
                game.players[ctx.ctrl].hand.push(found),
              );
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Mutable Explorer', cardDef => {
    changeling(cardDef);
    const [, tapText, becomes] = cardDef.text.match(/It's a land with "([^"]+)" and "([^"]+)"/)!;
    const vault = namedToken('Mutavault', {
      types: ['land'],
      typeLine: 'Token Land',
      text: `${tapText}\n${becomes}`,
      mana: [{ colors: ['C'] }],
      activated: [
        {
          cost: { mana: parseCost('{1}') },
          text: becomes,
          modes: [
            makeMode(
              after(becomes),
              [],
              fn((game, ctx) => {
                const permanent = game.perm(ctx.source);
                if (permanent) {
                  eot(permanent, { base: [2, 2], add: ['creature', ...TYPES] });
                }
              }),
            ),
          ],
        },
      ],
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, vault, { tapped: true })),
      ),
    );
  });
  defineCard('Pitiless Fists', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          // The Aura that has already left still knows what it enchanted.
          const host = game.perm((game.perm(ctx.source) ?? ctx.ev?.perm)?.attached);
          const other = game.perm(ctx.targets[0]);
          if (host && other) {
            fight(game, host, other);
          }
        }),
      ),
    ),
  );
  defineCard('Prismabasher', cardDef => {
    // "Up to X targets": five slots, of which only the first X, counted as the ability is put on the stack, can
    // be filled. The count is kept with the triggering event, so it does not change before the ability resolves.
    const SLOTS = new WeakMap<object, number>();
    const yours = battlefield('creature you control');
    const slots = anyNumber(yours, 5).map((spec, i) => ({
      ...spec,
      pick: (game: G, ctrl: number, source?: string, event?: any) => {
        const key = event ?? {};
        if (!SLOTS.has(key)) {
          SLOTS.set(key, vivid(game, ctrl));
        }
        return i < SLOTS.get(key)! ? game.candidates(yours, ctrl, source) : [];
      },
    }));
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        slots,
        fn((game, ctx) => {
          const count = vivid(game, ctx.ctrl);
          for (const permanent of targetPerms(game, ctx)) {
            eot(permanent, { p: count, t: count });
          }
        }),
      ),
    );
  });
  defineCard('Prismatic Undercurrents', cardDef => {
    flag(cardDef, 'extraLand');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'basic land cards',
            seen => seen.basic && isLand(seen),
            card => game.players[ctx.ctrl].hand.push(card),
            vivid(game, ctx.ctrl),
          ),
        ),
      ),
    );
  });
  defineCard('Selfless Safewright', cardDef => {
    convoke(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          chooseType(game, ctx.ctrl, type => {
            for (const permanent of mine(game, ctx.ctrl, other => other.id !== ctx.source && sub(game, other, type))) {
              eot(permanent, { kws: ['hexproof', 'indestructible'] });
            }
          }),
        ),
      ),
    );
  });
  defineCard('Spry and Mighty', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose two creatures you control.',
            creatures(game, ctx.ctrl),
            2,
            2,
            (chosen: any[]) => {
              // Without two creatures to choose, the spell does nothing.
              if (chosen.length < 2) {
                return;
              }
              const count = Math.abs(game.power(chosen[0]) - game.power(chosen[1]));
              game.draw(ctx.ctrl, count);
              for (const permanent of chosen) {
                eot(permanent, { p: count, t: count, kws: ['trample'] });
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Abigale, Eloquent First-Year', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature', { optional: true, filter: { types: ['creature'], other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          loseAll(permanent);
          for (const kind of ['flying', 'first strike', 'lifelink']) {
            game.putCounters(permanent, kind, 1);
          }
        }),
      ),
    ),
  );
  defineCard("Ashling's Command", cardDef => {
    const [copy, draws, burns, treasure] = bullets(cardDef);
    command(cardDef, [
      copyOf(copy, 'Elemental'),
      scripted(draws),
      makeMode(
        burns,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          for (const permanent of creatures(game, playerOf(ctx))) {
            game.exec({ op: 'damage', t: 0, n: 2 }, onPerm(ctx, permanent));
          }
        }),
      ),
      makeMode(
        treasure,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            game.exec({ op: 'token', n: 2, token: 'Treasure' }, asPlayer(ctx, ctx.targets[0]));
          }
        }),
      ),
    ]);
  });
  defineCard('Bre of Clan Stoutarm', cardDef =>
    when(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const gained = player.stats.lifeGained ?? 0;
          if (!gained) {
            return;
          }
          const { hit: found, rest: others } = game.digUntil(ctx.ctrl, (seen: CardDef) => !isLand(seen));
          player.exile.push(...others, ...found);
          game.event(`${player.name} exiles ${names([...others, ...found])}.`);
          const [card] = found;
          if (!card) {
            return;
          }
          const toHand = () => {
            if (player.exile.includes(card)) {
              game.move(card, 'hand');
            }
          };
          if (def(card.name).mv > gained) {
            toHand();
            return;
          }
          game.may(
            ctx.ctrl,
            `Cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
            () => game.castFree(ctx.ctrl, card, { otherwise: toHand }),
            toHand,
          );
        }),
      ),
      (game, self, event) => event.player === self.ctrl && (game.players[self.ctrl].stats.lifeGained ?? 0) > 0,
    ),
  );
  defineCard("Brigid's Command", cardDef => {
    const [copy, kithkinToken, pump, fights] = bullets(cardDef);
    command(cardDef, [
      copyOf(copy, 'Kithkin'),
      makeMode(
        kithkinToken,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            game.exec({ op: 'token', n: 1, token: kithkin() }, asPlayer(ctx, ctx.targets[0]));
          }
        }),
      ),
      scripted(pump),
      // The compiled fight names its second creature by a number that is not shifted when it is the second mode.
      makeMode(
        fights,
        scripted(fights).targets,
        fn((game, ctx) => {
          const [yours, theirs] = ctx.targets.map((id: string | null) => game.perm(id));
          if (yours && theirs) {
            fight(game, yours, theirs);
          }
        }),
      ),
    ]);
  });
  defineCard('Deepway Navigator', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (const permanent of typed(game, ctx.ctrl, 'Merfolk')) {
            if (permanent.id !== ctx.source) {
              game.untap(permanent);
            }
          }
        }),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        (game.players[source.ctrl].stats.merfolkAttacked ?? 0) >= 3 &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Merfolk') && { p: 1, t: 0 },
    );
  });
  defineCard('Doran, Besieged by Time', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) => {
      if (playerIndex !== source.ctrl || !isCreatureCard(spellDef)) {
        return 0;
      }
      const [power, toughness] = cardPT(game, { name: spellDef.name, owner: playerIndex });
      return toughness > power ? -1 : 0;
    };
    for (const on of ['attacks', 'blocks']) {
      when(
        cardDef,
        on,
        makeMode(
          rest(row(cardDef, 'Whenever')),
          [],
          fn((game, ctx) => {
            const permanent = ctx.ev.perm;
            if (!game.here(permanent)) {
              return;
            }
            const count = Math.abs(game.power(permanent) - game.toughness(permanent));
            eot(permanent, { p: count, t: count });
          }),
        ),
        (game, self, event) => event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
      );
    }
  });
  defineCard('Dream Harvest', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[1 - ctx.ctrl];
          const exiled: any[] = [];
          let total = 0;
          while (total < 5 && player.library.length) {
            const card = player.library.shift();
            player.exile.push(card);
            exiled.push(card);
            total += def(card.name).mv;
          }
          game.event(`${player.name} exiles ${names(exiled)} from the top of their library.`);
          for (const card of exiled) {
            game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, free: true, spellOnly: true });
          }
        }),
      ),
    ),
  );
  defineCard('Emptiness', cardDef => incarnation(cardDef));
  defineCard('Flaring Cinder', cardDef => {
    const line = row(cardDef, 'enters');
    const effect = line.slice(line.indexOf('you may discard'));
    const mode = { ...scripted(effect[0].toUpperCase() + effect.slice(1)), text: line };
    trig(cardDef, 'etb', mode);
    bigSpell(cardDef, mode);
  });
  defineCard('Glister Bairn', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'combat')),
        [battlefield('creature you control', { filter: { types: ['creature'], ctrl: 'you', other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const count = vivid(game, ctx.ctrl);
          if (permanent) {
            eot(permanent, { p: count, t: count });
          }
        }),
      ),
    ),
  );
  defineCard("Grub's Command", cardDef => {
    const [copy, team, destroy, mills] = bullets(cardDef);
    command(cardDef, [
      copyOf(copy, 'Goblin'),
      makeMode(
        team,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          for (const permanent of creatures(game, playerOf(ctx))) {
            eot(permanent, { p: 1, t: 1, kws: ['haste'] });
          }
        }),
      ),
      scripted(destroy),
      makeMode(
        mills,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const playerIndex = +ctx.targets[0][1];
          const player = game.players[playerIndex];
          const milled = player.library.splice(0, 5);
          for (const card of milled) {
            game.bury(card);
          }
          game.bump(playerIndex, 'milled', milled.length);
          game.event(`${player.name} mills ${names(milled)}.`);
          for (const card of milled) {
            if (player.graveyard.includes(card) && def(card.name).subtypes.includes('Goblin')) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
    ]);
  });
  defineCard('High Perfect Morcant', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => blight(game, 1 - ctx.ctrl, 1)),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && (event.perm === self || sub(game, event.perm, 'Elf')),
    );
    const line = row(cardDef, 'Proliferate');
    ability(
      cardDef,
      line,
      { extra: tapN(3, 'Elves', (game, permanent) => sub(game, permanent, 'Elf')) },
      makeMode(
        unsorcery(after(line)),
        [],
        fn((game, ctx) => proliferate(game, ctx.ctrl)),
      ),
      { sorcery: true },
    );
  });
  defineCard('Hovel Hurler', cardDef => {
    entersWith(cardDef, 2);
    counterAbility(cardDef, 'Remove a counter', 1);
  });
  defineCard('Lluwen, Imperfect Naturalist', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const milled = player.library.splice(0, 4);
          for (const card of milled) {
            game.bury(card);
          }
          game.bump(ctx.ctrl, 'milled', milled.length);
          game.event(`${player.name} mills ${names(milled)}.`);
          game.pickCards(
            ctx.ctrl,
            'Choose a milled creature or land card to put on top of your library, or none.',
            milled.filter(
              (card: any) =>
                player.graveyard.includes(card) && (isCreatureCard(def(card.name)) || isLand(def(card.name))),
            ),
            0,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'top');
              }
            },
          );
        }),
      ),
    );
    const line = row(cardDef, 'Discard a land card');
    const landsInHand = (game: G, playerIndex: number) =>
      game.players[playerIndex].hand.filter((card: any) => isLand(def(card.name)));
    ability(
      cardDef,
      line,
      {
        mana: line.match(/^(\{[^}]+\})+/)![0],
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => landsInHand(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(
              playerIndex,
              'Discard a land card.',
              landsInHand(game, playerIndex),
              1,
              1,
              (cards: any[]) => {
                game.discardCards(playerIndex, cards, playerIndex);
                next();
              },
            ),
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const count = game.players[ctx.ctrl].graveyard.filter((card: any) => isLand(def(card.name))).length;
          game.exec({ op: 'token', n: count, token: tokenName('Worm', 1, 1, ['B', 'G'], ['Worm'], false, []) }, ctx);
        }),
      ),
    );
  });
  defineCard('Maralen, Fae Ascendant', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const player = game.players[+ctx.targets[0][1]];
          const cards = player.library.splice(0, 2);
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          const kept = source.exiledWith?.turn === game.turn ? source.exiledWith.cards : [];
          source.exiledWith = { turn: game.turn, cards: [...kept, ...cards] };
        }),
      ),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && (event.perm === self || sub(game, event.perm, 'Elf', 'Faerie')),
    );
    // Once each turn: the permission names this permanent, which the engine marks as used when a card is cast.
    hooks(cardDef).permit = (game, source, playerIndex) => {
      if (playerIndex !== source.ctrl || source.used.permit === game.turn || source.exiledWith?.turn !== game.turn) {
        return [];
      }
      const most = mine(game, playerIndex, permanent => sub(game, permanent, 'Elf', 'Faerie')).length;
      return source.exiledWith.cards
        .filter((card: any) => {
          const seen = def(card.name);
          return game.players[card.owner].exile.includes(card) && !isLand(seen) && seen.mv <= most;
        })
        .map((card: any) => ({
          c: card,
          zone: game.players[card.owner].exile,
          free: true,
          spellOnly: true,
          once: source,
        }));
    };
  });
  defineCard('Merrow Skyswimmer', convoke);
  defineCard("Morcant's Loyalist", cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Elf') && { p: 1, t: 1 },
    );
    // "Another target Elf card": the compiled target would also take the Loyalist's own card, which died.
    const dies = cardDef.triggers.find(trigger => trigger.on === 'dies')!;
    const [returns] = dies.modes;
    dies.modes = [
      {
        ...returns,
        targets: [
          {
            ...returns.targets[0],
            pick: (game: G, ctrl: number, _source?: string, event?: any) =>
              game.players[ctrl].graveyard
                .filter((card: any) => card !== event?.perm?.card && def(card.name).subtypes.includes('Elf'))
                .map((card: any) => card.id),
          },
        ],
      },
    ];
  });
  defineCard('Reaping Willow', cardDef => {
    entersWith(cardDef, 2);
    counterAbility(cardDef, 'Remove two counters', 2);
  });
  defineCard('Sanar, Innovative First-Year', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(
        rest(row(cardDef, 'first main phase')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const colors = 'WUBRG'
            .split('')
            .filter(color => mine(game, ctx.ctrl).some((permanent: any) => game.colorsOf(permanent).includes(color)));
          let found = 0;
          let count = 0;
          while (count < player.library.length && found < colors.length) {
            if (!isLand(def(player.library[count].name))) {
              found += 1;
            }
            count += 1;
          }
          const revealed = player.library.slice(0, count);
          game.event(`${player.name} reveals ${names(revealed)}.`);
          const chosen: any[] = [];
          const ask = (i: number) => {
            if (i >= colors.length) {
              for (const card of chosen) {
                game.move(card, 'exile');
                game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, spellOnly: true });
              }
              game.shuffle(player.library);
              return;
            }
            game.pickCards(
              ctx.ctrl,
              `Choose a revealed ${COLOR_NAMES[colors[i]]} card to exile, or none.`,
              revealed.filter((card: any) => !chosen.includes(card) && def(card.name).colors.includes(colors[i])),
              0,
              1,
              (cards: any[]) => {
                chosen.push(...cards);
                ask(i + 1);
              },
            );
          };
          ask(0);
        }),
      ),
    ),
  );
  defineCard('Shadow Urchin', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => blight(game, ctx.ctrl, 1)),
      ),
    );
    when(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const cards = player.library.splice(0, counterTotal(ctx.ev.perm));
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          const endsIn = nextEndTurn(game, ctx.ctrl);
          for (const card of cards) {
            game.grant(card, { by: ctx.ctrl, zone: 'exile', endsIn });
          }
        }),
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl && counterTotal(event.perm) > 0,
    );
  });
  defineCard("Sygg's Command", cardDef => {
    const [copy, lifelink, draws, taps] = bullets(cardDef);
    command(cardDef, [
      copyOf(copy, 'Merfolk'),
      makeMode(
        lifelink,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          for (const permanent of creatures(game, playerOf(ctx))) {
            eot(permanent, { kws: ['lifelink'] });
          }
        }),
      ),
      scripted(draws),
      scripted(taps),
    ]);
  });
  defineCard('Tam, Mindful First-Year', cardDef => {
    // Asking for the colours of a permanent asks this hook again, so it answers nothing while it is asking.
    let asking = false;
    boost(cardDef, (game, source, permanent) => {
      if (asking || permanent === source || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      asking = true;
      try {
        return { kws: game.colorsOf(permanent).map((color: string) => `hexproof from ${COLOR_NAMES[color]}`) };
      } finally {
        asking = false;
      }
    });
    const line = row(cardDef, '{T}:');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { colors: ['W', 'U', 'B', 'R', 'G'] });
          }
        }),
      ),
    );
  });
  defineCard('Thoughtweft Lieutenant', cardDef =>
    when(
      cardDef,
      'enters',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) => event.perm.ctrl === self.ctrl && (event.perm === self || sub(game, event.perm, 'Kithkin')),
    ),
  );
  defineCard("Trystan's Command", cardDef => {
    const [copy, returns, destroy, team] = bullets(cardDef);
    const card = { ...graveyardTarget('a permanent card in your graveyard', isPermanent), group: 'returned' };
    command(cardDef, [
      copyOf(copy, 'Elf'),
      makeMode(
        returns,
        [card, { ...card, optional: true }],
        fn((game, ctx) => {
          // Its own two slots: as the first mode it also sees the second mode's targets.
          for (const id of ctx.targets.slice(0, 2)) {
            const found = game.players[ctx.ctrl].graveyard.find((entry: any) => entry.id === id);
            if (found) {
              game.move(found, 'hand');
            }
          }
        }),
      ),
      scripted(destroy),
      makeMode(
        team,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          for (const permanent of creatures(game, playerOf(ctx))) {
            eot(permanent, { p: 3, t: 3 });
            game.untap(permanent);
          }
        }),
      ),
    ]);
  });
  defineCard('Twinflame Travelers', cardDef => {
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Elemental') ? 1 : 0;
  });
  defineCard('Vibrance', cardDef => {
    const line = row(cardDef, '{G}{G} was spent');
    incarnation(cardDef, {
      G: makeMode(
        rest(line),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a land card',
            isLand,
            card => game.players[ctx.ctrl].hand.push(card),
            1,
            () => game.life(ctx.ctrl, 2),
          ),
        ),
      ),
    });
  });
  defineCard('Voracious Tome-Skimmer', cardDef =>
    when(cardDef, 'cast', scripted(rest(row(cardDef, 'Whenever'))), offTurn),
  );
  defineCard('Wary Farmer', cardDef =>
    when(
      cardDef,
      'endStep',
      makeMode(rest(row(cardDef, 'end step')), [], { op: 'surveil', n: 1 }),
      (game, self, event) => event.player === self.ctrl && othersEntered(game, self) > 0,
    ),
  );
  defineCard('Wistfulness', cardDef => incarnation(cardDef));
  // A type chosen as the permanent enters, from every creature type or from the types its card lists.
  const choosesType = (cardDef: CardDef) => {
    const listed = row(cardDef, /^As ~ enters, choose /)
      .match(/choose (.+)\.$/)![1]
      .split(/, or |, /);
    const options = listed[0] === 'a creature type' ? TYPES : listed;
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Choose a creature type.',
        options.map(type => ({ id: type, label: type })),
        1,
        1,
        ([type]: string[]) => enter({ note: type, afterEntering: (permanent: any) => noteType(game, permanent, type) }),
      );
  };
  defineCard('Chronicle of Victory', cardDef => {
    choosesType(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        !!source.note &&
        sub(game, permanent, source.note) && { p: 2, t: 2, kws: ['first strike', 'trample'] },
    );
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever'))),
      (_game, self, event) => event.player === self.ctrl && !!self.note && event.d.subtypes.includes(self.note),
    );
  });
  defineCard('Dawn-Blessed Pennant', cardDef => {
    choosesType(cardDef);
    when(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'life', n: 1 }),
      (game, self, event) => event.perm.ctrl === self.ctrl && !!self.note && sub(game, event.perm, self.note),
    );
    const line = row(cardDef, 'Sacrifice ~');
    ability(
      cardDef,
      line,
      { mana: '{2}', tap: true, sac: true },
      makeMode(
        after(line),
        [
          {
            zone: 'gy',
            desc: 'a card of the chosen type in your graveyard',
            // The type is still known once the Pennant has been sacrificed to pay for this.
            pick: (game: G, ctrl: number, source?: string) => {
              const type = notedType(game, source);
              return game.players[ctrl].graveyard
                .filter((card: any) => !!type && def(card.name).subtypes.includes(type))
                .map((card: any) => card.id);
            },
          },
        ],
        fn((game, ctx) => {
          const card = game.players[ctx.ctrl].graveyard.find((entry: any) => entry.id === ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      ),
    );
  });
  defineCard('Firdoch Core', cardDef => {
    changeling(cardDef);
    const line = row(cardDef, '{4}:');
    ability(
      cardDef,
      line,
      { mana: '{4}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            eot(permanent, { base: [4, 4], add: ['creature'] });
          }
        }),
      ),
    );
  });
  defineCard('Foraging Wickermaw', cardDef => {
    const line = row(cardDef, '{1}:');
    ability(
      cardDef,
      line,
      { mana: '{1}' },
      makeMode(
        after(line).replace(/ Activate only once each turn\.$/, ''),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose the color of the mana.',
            'WUBRG'.split('').map(color => ({ id: color, label: COLOR_NAMES[color] })),
            1,
            1,
            ([color]: string[]) => {
              game.players[ctx.ctrl].pool.push([color]);
              const permanent = game.perm(ctx.source);
              if (permanent) {
                eot(permanent, { colors: [color] });
              }
            },
          ),
        ),
      ),
      { mana: true, once: true },
    );
  });
  defineCard('Gathering Stone', cardDef => {
    choosesType(cardDef);
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && source.note && spellDef.subtypes.includes(source.note) ? -1 : 0;
    const mode = makeMode(
      rest(row(cardDef, 'look at the top')),
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const [top] = player.library;
        const type = notedType(game, ctx.source);
        if (!top) {
          return;
        }
        const options = [
          ...(type && def(top.name).subtypes.includes(type) ? [{ id: 'hand', label: 'Hand (reveal it)' }] : []),
          { id: 'graveyard', label: 'Graveyard' },
          { id: 'top', label: 'Keep it on top' },
        ];
        game.choose(ctx.ctrl, `The top card of your library is ${top.name}.`, options, 1, 1, ([id]: string[]) => {
          if (player.library[0] !== top || id === 'top') {
            return;
          }
          if (id === 'hand') {
            game.event(`${player.name} reveals ${top.name} and puts it into their hand.`);
          }
          game.move(top, id);
        });
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'upkeep', mode);
  });
  defineCard("Puca's Eye", cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a color.',
            'WUBRG'.split('').map(color => ({ id: color, label: COLOR_NAMES[color] })),
            1,
            1,
            ([color]: string[]) => {
              const permanent = game.perm(ctx.source);
              if (permanent) {
                permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], colors: [color] }];
              }
            },
          ),
        ),
      ),
    );
    const line = row(cardDef, 'Draw a card. Activate');
    ability(
      cardDef,
      line,
      { mana: '{3}', tap: true },
      makeMode(after(line).replace(/ Activate only if .*$/, ''), [], { op: 'draw', n: 1 }),
      {
        only: (game, _permanent, playerIndex) =>
          vivid(game, playerIndex) >= 5 ? null : 'There are not five colors among your permanents.',
      },
    );
  });
  defineCard('Stalactite Dagger', cardDef => {
    cardDef.attach = { p: 1, t: 1, kws: [] };
    hooks(cardDef).types = (_game, source, permanent) => permanent.id === source.attached && { add: TYPES };
  });

  // ------------------------------------------------------------------ second pass

  // Combat damage that a creature deals to a player or to a planeswalker, from the `damage` event.
  const combatToPlayerOrWalker = (game: G, event: any) =>
    event.combat &&
    event.src &&
    game.isCreature(event.src) &&
    (event.player !== undefined || (event.perm && game.hasType(event.perm, 'planeswalker')));
  // The text inside the quotation marks of a line, which is an ability the card gives.
  const quotedOf = (text: string) => text.slice(text.indexOf('"') + 1, text.lastIndexOf('"'));
  const PROTECTION_FROM_COLORS = Object.values(COLOR_NAMES).map(color => `protection from ${color}`);

  defineCard('Spiral into Solitude', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { kws: ["can't attack or block"] },
    );
    const line = row(cardDef, 'Blight 1');
    // Blight 1 and sacrificing the Aura are both paid here, so that what it enchanted is known once it is gone.
    const cost = {
      can: (game: G, _permanent: any, playerIndex: number) => blightable(game, playerIndex).length > 0,
      pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
        blight(game, playerIndex, 1, () => {
          paid.host = permanent.attached;
          game.sacrifice(permanent);
          next();
        }),
    };
    ability(
      cardDef,
      line,
      { mana: '{1}{W}', extra: cost },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const host = game.perm(ctx.paid?.host);
          if (host) {
            game.leave(host, 'exile');
          }
        }),
      ),
    );
  });
  defineCard('Flitterwing Nuisance', cardDef => {
    entersWith(cardDef, 1);
    const line = row(cardDef, 'Remove a counter');
    counterAbility(
      cardDef,
      'Remove a counter',
      1,
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          game.whenever(ctx.ctrl, cardDef.name, 'damage', [makeMode(after(line), [], { op: 'draw', n: 1 })], {
            test: (event: any) => event.ctrl === ctx.ctrl && combatToPlayerOrWalker(game, event),
          }),
        ),
      ),
    );
  });
  defineCard('Illusion Spinners', cardDef => {
    hooks(cardDef).flash = (game, source, playerIndex, spellDef) =>
      !source && spellDef.name === cardDef.name && typed(game, playerIndex, 'Faerie').length > 0;
    boost(cardDef, (_game, source, permanent) => permanent === source && !permanent.tapped && { kws: ['hexproof'] });
  });
  defineCard('Noggle the Mind', cardDef => {
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { colors: [] });
    // Its creature types become Noggle alone, and a subtype that is not a creature type stays.
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.id === source.attached && {
        subs: ['Noggle', ...game.defOf(permanent).subtypes.filter((type: string) => NOT_CREATURE_TYPES.has(type))],
        base: [1, 1],
      };
    // The loss of abilities starts as the Aura enters, before anything it would trigger is heard.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (host) {
        blankWhile(host, source);
      }
    };
  });
  // "Target creature gains '...' until end of turn" for a combat damage trigger: the ability belongs to the
  // creature, so it is controlled by whoever controls the creature. It is gone once an effect that began after it
  // was gained makes the creature lose all its abilities (CR 613.7), while a loss that was already there leaves it.
  const drawOnCombatDamage = (game: G, permanent: any, text: string) => {
    game.whenever(permanent.ctrl, game.defOf(permanent).name, 'damage', [makeMode(text, [], { op: 'draw', n: 1 })]);
    const granted = game.turnTrigs.at(-1);
    const since = game.stamp();
    const lost = () => game.lostAt(permanent) > since;
    granted.test = (event: any) => {
      if (event.src !== permanent || lost() || !combatToPlayerOrWalker(game, event)) {
        return false;
      }
      granted.ctrl = permanent.ctrl;
      return true;
    };
  };
  defineCard('Sygg, Wanderbrine Shield', cardDef => {
    cardDef.keywords.push("can't be blocked");
    trig(
      cardDef,
      'transformed',
      makeMode(
        rest(row(cardDef, 'transforms into')),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                boost: (_inner: G, _source: any, other: any) => other === permanent && { kws: PROTECTION_FROM_COLORS },
              },
            },
            untilStep(game, 'untap', ctx.ctrl),
          );
        }),
      ),
    );
  });
  defineCard('Sygg, Wanderwine Wisdom // Sygg, Wanderbrine Shield', cardDef => {
    cardDef.keywords.push("can't be blocked");
    const line = row(cardDef, 'enters or transforms');
    // The trigger condition names the front face, whose name has a comma in it.
    const mode = makeMode(
      line.slice(line.indexOf(', target') + 2),
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          drawOnCombatDamage(game, permanent, quotedOf(line));
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'transformed', mode);
  });
  defineCard('Barbed Bloodletter', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature you control')],
        { op: 'attach', t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['wither'] });
          }
        }),
      ),
    ),
  );
  defineCard('Moonshadow', cardDef => {
    entersWith(cardDef, 6);
    when(
      cardDef,
      'toGraveyard',
      makeMode(rest(row(cardDef, 'Whenever')), [], removeMinusFx),
      (_game, self, event) =>
        event.player === self.ctrl &&
        self.counters[MINUS] > 0 &&
        event.cards.some((card: any) => isPermanent(def(card.name))),
    );
  });
  defineCard('Mornsong Aria', cardDef => {
    flag(cardDef, 'noLifeGain');
    hooks(cardDef).draw = () => 0;
    when(
      cardDef,
      'drawStep',
      makeMode(
        rest(row(cardDef, 'draw step')),
        [],
        fn((game, ctx) => {
          const { player } = ctx.ev;
          game.life(player, -3);
          search(
            game,
            player,
            'a card',
            () => true,
            card => game.players[player].hand.push(card),
          );
        }),
      ),
      () => true,
    );
  });
  defineCard('Taster of Wares', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [OPP],
        fn((game, ctx) => {
          const opp = playerOf(ctx);
          if (opp < 0) {
            return;
          }
          const { hand } = game.players[opp];
          const count = Math.min(typed(game, ctx.ctrl, 'Goblin').length, hand.length);
          if (!count) {
            return;
          }
          game.pickCards(opp, `Reveal ${count} card(s) from your hand.`, hand, count, count, (shown: any[]) => {
            game.event(`${game.pname(opp)} reveals ${names(shown)}.`);
            game.pickCards(ctx.ctrl, 'Choose one of the revealed cards to exile.', shown, 1, 1, ([card]: any[]) => {
              if (!card || !hand.includes(card)) {
                return;
              }
              game.move(card, 'exile');
              const spellDef = def(card.name);
              if (!spellDef.types.includes('instant') && !spellDef.types.includes('sorcery')) {
                return;
              }
              const taster = game.perm(ctx.source);
              game.grant(card, {
                by: ctx.ctrl,
                zone: 'exile',
                any: true,
                spellOnly: true,
                ends: taster && taster.ctrl === ctx.ctrl ? lostControl(game, taster) : () => true,
              });
            });
          });
        }),
      ),
    ),
  );
  defineCard('Collective Inferno', cardDef => {
    convoke(cardDef);
    choosesType(cardDef);
    hooks(cardDef).damage = (game, source, event) => {
      const type = notedType(game, source.id);
      if (!type || event.ctrl !== source.ctrl) {
        return event.n;
      }
      const typedSource = event.src ? sub(game, event.src, type) : !!event.by?.subtypes.includes(type);
      return typedSource ? event.n * 2 : event.n;
    };
  });
  // Cost: behold N of a type, each a different permanent you control or card in your hand.
  const beholdCost = (count: number, type: string) => ({
    can: (game: G, _holder: any, playerIndex: number) => beholdable(game, playerIndex, type).length >= count,
    pay: (game: G, _holder: any, playerIndex: number, _paid: any, next: () => void) => {
      const options = beholdable(game, playerIndex, type);
      game.choose(
        playerIndex,
        `Behold ${count} ${type}s: choose ones you control or reveal ones from your hand.`,
        options.map((option, i) => ({ id: `${i}`, label: option.label })),
        count,
        count,
        (ids: string[]) => {
          game.event(`${game.pname(playerIndex)} beholds ${ids.map(id => options[+id].label).join(', ')}.`);
          next();
        },
      );
    },
  });
  defineCard('Kindle the Inner Flame', cardDef => {
    const line = row(cardDef, 'Create a token');
    spell(
      cardDef,
      makeMode(
        line,
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const sacrifice = makeMode(quotedOf(cardDef.text.split('\n')[0]), [], { op: 'sacSelf' });
          game.copyToken(permanent, ctx.ctrl, {
            except: {
              also: { keywords: ['haste'], triggers: [{ on: 'endStep', when: () => true, modes: [sacrifice] }] },
            },
          });
        }),
      ),
    );
    // Flashback with an additional cost: the card's own permission to be cast from its graveyard for {1}{R}, exiled
    // as it leaves the stack, beholding three Elementals as well.
    const flashback = row(cardDef, /^Flashback/);
    cardDef.gyCast = {
      cost: parseCost(flashback.match(/\{[^,]+/)![0]),
      exile: true,
      add: beholdCost(3, 'Elemental'),
    };
  });
  defineCard('Lavaleaper', cardDef => {
    boost(cardDef, (game, _source, permanent) => game.isCreature(permanent) && { kws: ['haste'] });
    // A basic land makes one kind of mana, so the extra mana is that kind; one that made several kinds gives a
    // mana that may be spent as any of them, which is the same as choosing.
    hooks(cardDef).manaMade = (game, _source, event) => {
      const land = game.defOf(event.perm);
      if (!land.basic || !isLand(land) || !event.produced.length) {
        return undefined;
      }
      return [[...new Set(event.produced.flat() as string[])]];
    };
  });
  defineCard('Spinerock Tyrant', cardDef => {
    cardDef.keywords.push('wither');
    const line = row(cardDef, 'single target');
    when(
      cardDef,
      'cast',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          if (!game.stack.includes(item)) {
            return;
          }
          game.may(ctx.ctrl, `${ctx.name}: copy ${item.name}?`, () => {
            item.kws = [...(item.kws ?? []), 'wither'];
            const copy = game.copySpell(item, ctx.ctrl);
            if (copy) {
              copy.kws = [...item.kws];
            }
          });
        }),
      ),
      (game, self, event) =>
        event.player === self.ctrl &&
        ['instant', 'sorcery'].some(type => game.spellDef(event.item).types.includes(type)) &&
        new Set(event.item.targets.filter(Boolean)).size === 1,
    );
  });
  defineCard('Safewright Cavalry', cardDef => cardDef.keywords.push("can't be blocked by more than one creature"));
  defineCard('Shimmerwilds Growth', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Choose a color.',
        'WUBRG'.split('').map(color => ({ id: color, label: COLOR_NAMES[color] })),
        1,
        1,
        ([color]: string[]) => enter({ note: color }),
      );
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && source.note && { colors: [source.note] },
    );
    hooks(cardDef).manaMade = (_game, source, event) =>
      event.perm.id === source.attached && source.note ? [[source.note]] : undefined;
  });
  defineCard('Catharsis', cardDef =>
    incarnation(cardDef, {
      R: makeMode(
        '',
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 1, t: 1, kws: ['haste'] });
          }
        }),
      ),
    }),
  );
  // ------------------------------------------------------------------ mana for spells and abilities of a type

  // "Spend this mana only to cast a spell of that type or activate an ability of a source of that type".
  const ofType = (type: string) => (tags: string[]) =>
    (tags.includes('spell') && tags.includes(type)) || tags.includes(`source:${type}`);
  defineCard('Flamebraider', cardDef => {
    const only = ofType('Elemental');
    cardDef.mana.push({ colors: ['W', 'U', 'B', 'R', 'G'], amount: () => 2, only });
    const line = row(cardDef, 'Add two');
    const pick = (game: G, ctrl: number, then: (color: string) => void) =>
      game.choose(
        ctrl,
        'Choose a color.',
        'WUBRG'.split('').map(color => ({ id: color, label: COLOR_NAMES[color] })),
        1,
        1,
        ([color]: string[]) => then(color),
      );
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) =>
          pick(game, ctx.ctrl, first =>
            pick(game, ctx.ctrl, second => game.exec({ op: 'mana', out: [[first], [second]], only }, ctx)),
          ),
        ),
      ),
      { mana: true },
    );
  });
  defineCard('Eclipsed Realms', cardDef => {
    const types = row(cardDef, 'As ~ enters, choose')
      .replace(/^As ~ enters, choose /, '')
      .replace(/\.$/, '')
      .split(/, (?:or )?/);
    noteAsEnters(cardDef, 'Choose a creature type.', () => types);
    // Its second mana ability, which it may tap for in place of {C}.
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent === source &&
      source.note !== undefined && [{ colors: ['W', 'U', 'B', 'R', 'G'], only: ofType(source.note) }];
  });
  defineCard('Lasting Tarfire', cardDef =>
    trig(cardDef, 'endStep', makeMode(rest(row(cardDef, 'end step')), [], { op: 'damage', each: 'opp', n: 2 }), {
      when: (game, self) => game.turnLog.counters.some((put: any) => put.by === self.ctrl && put.creature),
    }),
  );
  defineCard('Dawnhand Dissident', cardDef => {
    const surveilRow = row(cardDef, 'Blight 1');
    ability(
      cardDef,
      surveilRow,
      { tap: true, extra: blightCost(1) },
      makeMode(after(surveilRow), [], { op: 'surveil', n: 1 }),
    );
    const exileRow = row(cardDef, 'Blight 2');
    ability(
      cardDef,
      exileRow,
      { tap: true, extra: blightCost(2) },
      makeMode(
        after(exileRow),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const self = game.perm(ctx.source);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          // Each card is kept as the object it became in exile (CardRef), so one that leaves exile and comes back
          // is no longer one exiled with this creature.
          const ref = game.ref(card);
          if (self && ref) {
            (self.exiledWith ??= []).push(ref);
          }
        }),
      ),
    );
    const countersOn = (game: G, playerIndex: number) =>
      game.battlefield
        .filter((permanent: any) => permanent.ctrl === playerIndex && game.isCreature(permanent))
        .reduce(
          (n: number, permanent: any) =>
            n + Object.values(permanent.counters as Record<string, number>).reduce((sum, each) => sum + each, 0),
          0,
        );
    // "Removing three counters from among creatures you control": one counter at a time, from a creature the player
    // chooses each time, along with the kind of counter.
    const removeThree = {
      can: (game: G, _permanent: any, playerIndex: number) => countersOn(game, playerIndex) >= 3,
      pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) => {
        const step = (left: number) => {
          if (left === 0) {
            next();
            return;
          }
          const options = game.battlefield
            .filter((permanent: any) => permanent.ctrl === playerIndex && game.isCreature(permanent))
            .flatMap((permanent: any) =>
              Object.entries(permanent.counters as Record<string, number>)
                .filter(([, n]) => n > 0)
                .map(([kind]) => ({
                  id: `${permanent.id}|${kind}`,
                  label: `a ${kind} counter from ${game.label(permanent)}`,
                })),
            );
          game.choose(
            playerIndex,
            `Remove a counter from a creature you control (${left} left to remove).`,
            options,
            1,
            1,
            ([choice]: string[]) => {
              const [id, kind] = choice.split('|');
              const permanent = game.perm(id)!;
              permanent.counters[kind] -= 1;
              game.event(`${game.pname(playerIndex)} removes a ${kind} counter from ${game.label(permanent)}.`);
              step(left - 1);
            },
          );
        };
        step(3);
      },
    };
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active !== playerIndex || source.ctrl !== playerIndex
        ? []
        : (source.exiledWith ?? [])
            .filter(
              (ref: any) =>
                ref.card.owner === playerIndex && game.same(ref) && def(ref.card.name).types.includes('creature'),
            )
            .map((ref: any) => ({
              c: ref.card,
              zone: game.players[playerIndex].exile,
              spellOnly: true,
              add: removeThree,
            }));
  });
  defineCard('Goliath Daydreamer', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'dream counter')),
        [],
        fn((game, ctx) => {
          // The replacement applies as the spell resolves; a spell that is countered still goes to the graveyard.
          if (game.stack.includes(ctx.ev.item)) {
            ctx.ev.item.dream = true;
          }
        }),
      ),
      {
        when: (_game, self, event) =>
          event.player === self.ctrl &&
          event.item.from === 'hand' &&
          (event.d.types.includes('instant') || event.d.types.includes('sorcery')),
      },
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const cards = game.players[ctx.ctrl].exile.filter(
            (card: any) => card.owner === ctx.ctrl && card.counters?.dream > 0 && game.canCastNow(ctx.ctrl, card),
          );
          game.pickCards(
            ctx.ctrl,
            'You may cast one of these without paying its mana cost.',
            cards,
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.castFree(ctx.ctrl, card);
              }
            },
          );
        }),
      ),
    );
  });
  // The back face adds two mana of one color, for spells with mana value 4 or greater only, as it transforms into
  // it and at the beginning of its controller's first main phase.
  defineCard('Ashling, Rimebound', back => {
    const line = row(back, 'add two mana');
    const least = +line.match(/mana value (\d+) or greater/)![1];
    const only = (tags: string[]) =>
      tags.includes('spell') && tags.some(tag => /^mv\d+$/.test(tag) && +tag.slice(2) >= least);
    const mode = makeMode(
      line.slice(line.indexOf(' phase, ') + 8),
      [],
      fn((game, ctx) =>
        game.choose(
          ctx.ctrl,
          'Choose a color.',
          ['W', 'U', 'B', 'R', 'G'].map(color => ({ id: color, label: color })),
          1,
          1,
          ([color]: string[]) => game.exec({ op: 'mana', out: [[color], [color]], only }, ctx),
        ),
      ),
    );
    trig(back, 'transformed', mode);
    trig(back, 'main1', mode);
  });
  defineCard('Ashling, Rekindled // Ashling, Rimebound', () => {});
  defineCard("Morningtide's Light", cardDef => {
    const back = row(cardDef, 'At the beginning');
    spell(cardDef, {
      ...makeMode(
        clean(cardDef).replaceAll('\n', ' '),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          exileUntilEnd(game, ctx, targetPerms(game, ctx), back.slice(back.indexOf('At the beginning')), true);
          // Damage to its controller is prevented until their next turn begins.
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                damage: (_game: G, source: any, dealt: any) =>
                  dealt.player === source.ctrl && !dealt.unpreventable ? 0 : dealt.n,
              },
            },
            untilStep(game, 'untap', ctx.ctrl),
          );
          if (ctx.item) {
            ctx.item.exileAfter = true;
          }
        }),
      ),
      slots: 'candidates',
    });
  });
  defineCard('Kirol, Attentive First-Year', cardDef => {
    const line = row(cardDef, 'Copy target');
    const n = +line.match(/^Tap (\w+) untapped/)![1].replace('two', '2');
    ability(
      cardDef,
      line,
      { extra: tapN(n, 'untapped creatures you control', (game, permanent) => game.isCreature(permanent)) },
      makeMode(
        rest(line).replace(/ Activate only once each turn\.$/, ''),
        [
          onStack(
            'triggered ability you control',
            (item, ctrl) => item.abilityKind === 'triggered' && item.ctrl === ctrl,
          ),
        ],
        copyFx(),
      ),
      { once: true },
    );
  });
  defineCard('Hexing Squelcher', cardDef => {
    hooks(cardDef).noCounter = (_game, source, item) => item.kind === 'spell' && item.ctrl === source.ctrl;
    // The ward its other creatures have is the one printed on it.
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { wardAlt: cardDef.wardAlt },
    );
  });
  // Each ability makes it a new creature type with a new base power and toughness for good; the last one also gives
  // it protection from each opponent of whoever controls it.
  defineCard('Figure of Fable', cardDef => {
    const avatars = new WeakSet<object>();
    const steps: [string, string | undefined][] = [
      ['Scout', undefined],
      ['Soldier', 'Scout'],
      ['Avatar', 'Soldier'],
    ];
    for (const [kind, from] of steps) {
      const line = row(cardDef, `becomes a Kithkin ${kind}`);
      const [, mana] = line.match(/^((?:\{[^}]+\})+):/)!;
      const [, power, toughness] = line.match(/power and toughness (\d+)\/(\d+)/)!;
      ability(
        cardDef,
        line,
        { mana },
        makeMode(
          rest(line),
          [],
          fn((game, ctx) => {
            const self = game.perm(ctx.source);
            if (!self || (from && !game.subtypes(self).includes(from))) {
              return;
            }
            self.perma = [
              ...(self.perma ?? []),
              { p: 0, t: 0, kws: [], subs: ['Kithkin', kind], base: [+power, +toughness] },
            ];
            if (kind === 'Avatar') {
              avatars.add(self);
            }
            game.event(
              `${game.label(self)} becomes a Kithkin ${kind} with base power and toughness ${power}/${toughness}.`,
            );
          }),
        ),
      );
    }
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent === source && avatars.has(source) && { kws: [`protection from player:P${1 - source.ctrl}`] },
    );
  });
  // While equipping a creature, the first token event each turn may make copies of that creature instead.
  defineCard('Mirrormind Crown', cardDef =>
    copiesInstead(cardDef, (game, source) => {
      const host = game.perm(source.attached);
      return host && game.isCreature(host) ? host : undefined;
    }),
  );

  defineCard('Raiding Schemes', cardDef => {
    hooks(cardDef).conspire = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && !spellDef.types.includes('creature');
  });

  // ------------------------------------------------------------------ toughness for damage

  defineCard('Bark of Doran', cardDef =>
    // The engine uses the toughness only while it is greater than the power, as the card says.
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { kws: [TOUGHNESS_DAMAGE] }),
  );

  // ------------------------------------------------------------------ counters

  defineCard('Blossombind', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When')),
        [],
        fn((game, ctx) => {
          // CR 608.2h: the creature it was last attached to, if it has already left.
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.tap(host);
          }
        }),
      ),
    );
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { kws: ["can't become untapped", NO_COUNTERS] },
    );
  });

  // ------------------------------------------------------------------ entering together, persist for others

  defineCard('Twilight Diviner', cardDef => {
    const line = row(cardDef, 'one or more other creatures');
    // The others of its controller's creatures among those that entered together that came or were cast from a graveyard.
    // ponytail: the intervening "if they entered or were cast from a graveyard" is read as "if one of them did", and
    // the copy is of one of those.
    const risen = (game: G, self: any, perms: any[]) =>
      perms.filter(
        (permanent: any) =>
          permanent !== self &&
          permanent.ctrl === self.ctrl &&
          game.isCreature(permanent) &&
          (permanent.from === 'graveyard' || permanent.cast?.from === 'graveyard'),
      );
    when(
      cardDef,
      'enteredTogether',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source) ?? { id: ctx.source, ctrl: ctx.ctrl };
          // One that has left since is copied as it last existed (CR 608.2h).
          game.pickPerms(
            ctx.ctrl,
            'Choose the creature to copy.',
            risen(game, self, ctx.ev.perms),
            1,
            1,
            ([chosen]: any[]) => {
              if (chosen) {
                game.copyToken(chosen, ctx.ctrl);
              }
            },
          );
        }),
      ),
      (game, self, event) => risen(game, self, event.perms).length > 0,
      true,
    );
  });
  defineCard('Isilu, Carrier of Twilight', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        !permanent.token &&
        game.isCreature(permanent) && { kws: ['persist'] },
    );
  });
  defineCard('Eirdu, Carrier of Dawn // Isilu, Carrier of Twilight', cardDef => {
    hooks(cardDef).convoke = (_game, source, playerIndex, cast) =>
      playerIndex === source.ctrl && cast.types.includes('creature');
  });
}

export const ecl: SetPlugin = {
  code: 'ecl',
  name: 'Lorwyn Eclipsed',
  requires: ['standard'],
  data: false,
  mechanics: [conspire, creaturesEntered, dreams, keywordCounters, merfolkAttacks, minus, nextEndStep],
  cards: finishCards,
};
