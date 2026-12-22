// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Boost, CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { FACE_DOWN, hiddenDef, isFaceDown, manifestDread, turnUp } from '../mechanics/disguise.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { unlock } from '../mechanics/room.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  blankWhile,
  boost,
  type Ctx,
  combos,
  createNamed,
  creatures,
  defineCard,
  discardCost,
  effectsOf,
  eot,
  exileFromGraveyard,
  exileUntilEnd,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hit,
  hooks,
  impending,
  isLand,
  isPermanent,
  lifeCost,
  makeMode,
  mine,
  namedToken,
  names,
  notChosen,
  noteAsEnters,
  onStack,
  pickOf,
  retargetFx,
  sacOne,
  scripted,
  search,
  searchRevealed,
  singleTarget,
  spell,
  targetPerms,
  thisTurn,
  trig,
  untilStep,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell)\b/gi, '~');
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
  const sub = (game: G, permanent: any, type: string) => game.subtypes(permanent).includes(type);
  // The permanents an ability targets, each once however many of its targets name it.
  const targeted = (game: G, ctx: Ctx): any[] =>
    [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  // A spell whose targets must all be different.
  const distinct = (cardDef: CardDef) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      return new Set(chosen).size === chosen.length ? null : 'Each target must be different.';
    };
  };
  const cantBeBlocked = (target: number | 'self' = 0): Effect => ({
    op: 'pump',
    t: target,
    p: 0,
    tt: 0,
    kws: ["can't be blocked"],
  });
  const mill = (game: G, playerIndex: number, n: number): any[] => {
    // Through the engine, so that the `mill` and `graveyard` hooks (Leyline of the Void) apply.
    const milled = game.mill(playerIndex, n);
    game.event(`${game.players[playerIndex].name} mills ${names(milled)}.`);
    return milled;
  };
  // Delirium counts the card types among the cards in a graveyard.
  const cardTypes = (game: G, playerIndex: number) =>
    new Set(game.players[playerIndex].graveyard.flatMap((card: any) => def(card.name).types)).size;
  const delirium = (game: G, playerIndex: number) => cardTypes(game, playerIndex) >= 4;
  // The power of a card that is not on the battlefield, which an ability of the card may define.
  const cardPower = (game: G, card: any) => {
    const cardDef = def(card.name);
    const stand = { card, ctrl: card.owner, counters: {}, mods: [], used: {} };
    return cardDef.h?.base || cardDef.cda ? game.basePT(stand)[0] : (cardDef.power ?? 0);
  };
  const small = (game: G, permanent: any) => game.isCreature(permanent) && game.power(permanent) <= 2;

  // Eerie: one ability that triggers when an enchantment enters under your control and when you unlock the last
  // locked door of a Room.
  const eerie = (cardDef: CardDef, mode?: Mode) => {
    const line = row(cardDef, 'Eerie');
    const built = { ...(mode ?? scripted(line.slice(line.indexOf('Room, ') + 6))), text: line };
    trig(cardDef, 'enters', built, {
      when: (game, permanent, event) => event.perm.ctrl === permanent.ctrl && game.hasType(event.perm, 'enchantment'),
    });
    trig(cardDef, 'unlock', built, {
      when: (_game, permanent, event) => event.full && event.player === permanent.ctrl,
    });
  };
  // "Whenever you attack": once for each declaration of attackers, however many creatures attack.
  const onAttack = (cardDef: CardDef, has = 'you attack') =>
    trig(cardDef, 'attackAny', { ...scripted(rest(row(cardDef, has))), text: row(cardDef, has) });

  // A Room is finished door by door. Each door's fix is told which door it is and is run on the door alone and on
  // the Room with both doors unlocked; the text comes from the door's own definition.
  type DoorFix = (cardDef: CardDef, door: number, half: CardDef) => void;
  const done: DoorFix = () => {};
  const room = (name: string, left: DoorFix, right: DoorFix) => {
    const doors = name.split(' // ');
    const fixes = [left, right];
    for (const [i, door] of doors.entries()) {
      defineCard(door, cardDef => fixes[i](cardDef, i, cardDef));
    }
    defineCard(`${name} (unlocked)`, cardDef => {
      for (const [i, fix] of fixes.entries()) {
        fix(cardDef, i, def(doors[i]));
      }
    });
    defineCard(name, () => {});
  };
  const onUnlock = (cardDef: CardDef, door: number, mode: Mode) =>
    trig(cardDef, 'unlock', mode, {
      when: (_game, permanent, event) => event.perm === permanent && event.door === door,
    });
  // The names a Room on the battlefield has: those of its unlocked doors.
  const doorNames = (permanent: any): string[] => {
    const { doors } = def(permanent.card.name);
    if (!doors || !permanent.face) {
      return [];
    }
    return permanent.face === doors[2] ? doors.slice(0, 2) : [permanent.face];
  };
  const lockedDoors = (permanent: any): number[] => {
    const { doors } = def(permanent.card.name);
    if (!doors || permanent.as) {
      return [];
    }
    return [0, 1].filter(door => !doorNames(permanent).includes(doors[door]));
  };
  const openDoors = (game: G, playerIndex: number): string[] =>
    mine(game, playerIndex).flatMap((permanent: any) => doorNames(permanent));

  // An additional cost that is not a sacrifice.
  // ponytail: it is paid right after the spell goes on the stack, before anyone can respond, as the shared costs are.
  const extraCost = (
    cardDef: CardDef,
    can: (game: G, playerIndex: number) => boolean,
    pay: (game: G, item: any) => void,
  ) => {
    hooks(cardDef).castable = (game, playerIndex) =>
      can(game, playerIndex) ? null : `You cannot pay the additional cost of ${cardDef.name}.`;
    hooks(cardDef).onCast = pay;
  };

  // The Enduring creatures come back as enchantments that are not creatures. That state is a face of the card.
  const enduring = (name: string) =>
    defineCard(name, cardDef => {
      const face = `${name} (enchantment)`;
      trig(
        cardDef,
        'dies',
        makeMode(
          row(cardDef, 'if it was a creature'),
          [],
          fn((game, ctx) => {
            const { card, token } = ctx.ev.perm;
            // Not a card that has left the graveyard since, even if it is back there (CR 400.7).
            if (token || !game.same(ctx.ev.ref) || !game.take(card)) {
              return;
            }
            game.enter(card, card.owner, { face });
          }),
        ),
      );
      TOKENS[face] = {
        ...cardDef,
        types: ['enchantment'],
        subtypes: [],
        typeLine: 'Enchantment',
        power: undefined,
        toughness: undefined,
      };
    });
  // "Whenever one or more ...": false while this permanent already has the same ability waiting to go on the stack,
  // which is the case for things that happened at the same time.
  const batch = (game: G, permanent: any, text: string) =>
    !game.trigQ.some((queued: any) => queued.source === permanent.id && queued.trig.modes[0]?.text === text);
  // A reflexive trigger ("when you do"): it goes on the stack, and takes its targets, only now.
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ trigger$/, ''),
        kws: ctx.kws,
        trig: { on: 'reflex', modes: [mode] },
        ev: ctx.ev,
      },
      game.perm(ctx.source),
    );
  // Adds to what a spell the compiler half understood does, and shows the whole text for it.
  const also = (cardDef: CardDef, ...effects: Effect[]) => {
    const [mode] = cardDef.modes!;
    cardDef.modes = [{ ...mode, text: clean(cardDef).replace(/\n/g, ' '), effects: [...mode.effects, ...effects] }];
  };
  const IMPULSE: Effect = { op: 'impulse', n: 1, until: 'next' };
  // Cost: sacrifice another permanent that passes the test.
  // ponytail: the mana is paid first, so one candidate must be a permanent that mana cannot be paid with by
  // sacrificing it; then something is always left to sacrifice.
  const sacAnother = (what: string, test: (game: G, x: any) => boolean) => {
    const list = (game: G, permanent: any, playerIndex: number) =>
      mine(game, playerIndex, x => x !== permanent && test(game, x) && game.canSacrifice(x));
    return {
      can: (game: G, permanent: any, playerIndex: number) =>
        list(game, permanent, playerIndex).some((x: any) => !game.defOf(x).mana.some((mana: any) => mana.sac)),
      pay: (game: G, permanent: any, playerIndex: number, _paid: any, next: () => void) =>
        game.pickPerms(playerIndex, `Sacrifice ${what}.`, list(game, permanent, playerIndex), 1, 1, ([x]: any[]) => {
          game.leave(x, 'graveyard');
          next();
        }),
    };
  };
  const fodder = (game: G, x: any) => game.isCreature(x) || game.hasType(x, 'enchantment');
  // "When enchanted creature is dealt damage, destroy it."
  const fragile = (cardDef: CardDef) =>
    trig(
      cardDef,
      'damaged',
      makeMode(
        row(cardDef, 'is dealt damage'),
        [],
        // "It" is the creature that was dealt damage, even if the Aura has left since (CR 603.10, 608.2h).
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            game.destroy(ctx.ev.perm);
          }
        }),
      ),
      { when: (_game, permanent, event) => event.perm.id === permanent.attached },
    );
  // An ability of a card in a graveyard that puts the card onto the battlefield with a finality counter.
  const rises = (name: string) =>
    defineCard(name, cardDef => {
      const text = row(cardDef, 'finality');
      (cardDef.zoneAbs ??= []).push({
        zone: 'graveyard',
        ab: {
          cost: { mana: parseCost(text.match(/(\{[^}]+\})+/)![0]) },
          text,
          sorcery: true,
          only: (game, _permanent, playerIndex) =>
            delirium(game, playerIndex) ? null : 'There are fewer than four card types among cards in your graveyard.',
          modes: [
            makeMode(
              rest(text),
              [],
              fn((game, ctx) => {
                const { card } = ctx.paid;
                if (game.same(ctx.paid.ref) && game.take(card)) {
                  game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
                }
              }),
            ),
          ],
        },
      });
    });
  // Looks at the top n cards, takes up to one that passes the test, and puts the rest on the bottom at random.
  const dig = (game: G, playerIndex: number, n: number, test: (card: any) => boolean) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      playerIndex,
      `You see ${names(top)}. Choose up to one card to take; the rest go on the bottom of your library in a random order.`,
      top.filter(test),
      0,
      1,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          game.event(`${player.name} reveals and takes ${card.name}.`);
          player.hand.push(card);
        }
        game.bottomRandom(playerIndex, top);
      },
    );
  };

  // ------------------------------------------------------------------ white

  defineCard('Cult Healer', cardDef => eerie(cardDef));
  room(
    "Dollmaker's Shop // Porcelain Gallery",
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'attackAny',
        { ...scripted(rest(row(half, 'attack a player'))), text: row(half, 'attack a player') },
        {
          when: (game, permanent, event) =>
            event.player === permanent.ctrl &&
            game.combat.attackers.some((attack: any) => !attack.target && !sub(game, game.perm(attack.id), 'Toy')),
        },
      ),
    cardDef =>
      // ponytail: the engine has no layers, so this sets the base as a difference from whatever the base is now.
      boost(cardDef, (game, source, permanent) => {
        if (permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
          return false;
        }
        const count = creatures(game, source.ctrl).length;
        const [power, toughness] = game.basePT(permanent);
        return { p: count - power, t: count - toughness };
      }),
  );
  defineCard('Enduring Innocence', cardDef =>
    trig(cardDef, 'creatureEnters', scripted('Draw a card.'), {
      once: true,
      when: (game, permanent, event) =>
        event.perm !== permanent && event.perm.ctrl === permanent.ctrl && small(game, event.perm),
    }),
  );
  enduring('Enduring Innocence');
  defineCard('Ethereal Armor', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      if (source.attached !== permanent.id) {
        return false;
      }
      const count = mine(game, source.ctrl, x => game.hasType(x, 'enchantment')).length;
      return { p: count, t: count, kws: ['first strike'] };
    }),
  );
  defineCard('Fear of Abduction', cardDef => {
    // The creature exiled for the cost is exiled with the permanent the spell becomes.
    extraCost(
      cardDef,
      (game, playerIndex) => creatures(game, playerIndex).length > 0,
      (game, item) =>
        game.pickPerms(item.ctrl, row(cardDef, 'additional cost'), creatures(game, item.ctrl), 1, 1, ([x]: any[]) => {
          if (!x) {
            return;
          }
          if (!x.token) {
            (game.abducted ??= {})[item.card.id] = x.card;
          }
          game.leave(x, 'exile');
        }),
    );
    hooks(cardDef).entering = (game, permanent) => {
      const card = game.abducted?.[permanent.card.id];
      if (card && permanent.cast) {
        (permanent.held ??= []).push(card);
      }
      if (game.abducted) {
        delete game.abducted[permanent.card.id];
      }
    };
    trig(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves the battlefield'),
        [],
        fn((game, ctx) => {
          for (const card of ctx.ev.perm.held ?? []) {
            if (game.whereIs(card)?.name === 'exile') {
              game.move(card, 'hand');
            }
          }
        }),
      ),
      { when: (_game, permanent, event) => event.perm === permanent },
    );
  });
  defineCard('Fear of Immobility', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target) {
            return;
          }
          game.tap(target);
          if (target.ctrl !== ctx.ctrl) {
            game.putCounters(target, 'stun', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Ghostly Dancers', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const cards = game.players[ctx.ctrl].graveyard.filter((card: any) =>
            def(card.name).types.includes('enchantment'),
          );
          const locked = mine(game, ctx.ctrl).flatMap((permanent: any) =>
            lockedDoors(permanent).map(door => ({ permanent, door })),
          );
          const options = [
            ...cards.map((card: any) => ({ id: card.id, label: `Return ${card.name} to your hand` })),
            ...locked.map(({ permanent, door }: any) => ({
              id: `${permanent.id}:${door}`,
              label: `Unlock ${def(permanent.card.name).doors![door]} (${permanent.id})`,
            })),
          ];
          if (!options.length) {
            return;
          }
          game.choose(ctx.ctrl, `${cardDef.name}: choose one.`, options, 1, 1, ([id]: string[]) => {
            const card = cards.find((entry: any) => entry.id === id);
            if (card) {
              game.move(card, 'hand');
            } else {
              unlock(game, game.perm(id.split(':')[0]), +id.split(':')[1]);
            }
          });
        }),
      ),
    );
    eerie(cardDef);
  });
  room('Grand Entryway // Elegant Rotunda', done, (cardDef, door, half) =>
    onUnlock(
      cardDef,
      door,
      makeMode(
        row(half, 'unlock'),
        [
          { ...battlefield('creature', { optional: true }), group: 'two' },
          { ...battlefield('creature', { optional: true }), group: 'two' },
        ],
        fn((game, ctx) => {
          for (const target of targeted(game, ctx)) {
            game.putCounters(target, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Jump Scare', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (target) {
            eot(target, { p: 2, t: 2, kws: ['flying'], add: ['Horror', 'enchantment'] });
          }
        }),
      ),
    ),
  );
  defineCard('Lionheart Glimmer', cardDef => onAttack(cardDef));
  defineCard('Living Phone', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 5, card => def(card.name).types.includes('creature') && cardPower(game, card) <= 2),
        ),
      ),
    ),
  );
  defineCard('Optimistic Scavenger', cardDef => eerie(cardDef));
  defineCard('Orphans of the Wheat', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Tap any number of untapped creatures you control.',
            creatures(game, ctx.ctrl).filter((x: any) => !x.tapped),
            0,
            99,
            (tapped: any[]) => {
              for (const x of tapped) {
                game.tap(x);
              }
              const source = game.perm(ctx.source);
              if (source && tapped.length) {
                eot(source, { p: tapped.length, t: tapped.length });
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Patched Plaything', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (permanent.cast?.from === 'hand') {
        game.putCounters(permanent, '-1/-1', 2);
      }
    };
  });
  defineCard('Seized from Slumber', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
  });
  defineCard("Shardmage's Rescue", cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        source.attached === permanent.id && source.used.entered === game.turn && { kws: ['hexproof'] },
    ),
  );
  defineCard('Split Up', cardDef =>
    spell(
      cardDef,
      ...[true, false].map((tapped, i) =>
        makeMode(
          clean(cardDef).split('\n')[i + 1].slice(2),
          [],
          fn(game => game.destroyAll(game.battlefield.filter((x: any) => game.isCreature(x) && x.tapped === tapped))),
        ),
      ),
    ),
  );
  defineCard('Splitskin Doll', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          if (!creatures(game, ctx.ctrl).some((x: any) => x.id !== ctx.source && small(game, x))) {
            game.discard(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  room('Surgical Suite // Hospital Room', done, (cardDef, _door, half) =>
    trig(cardDef, 'attackAny', { ...scripted(rest(row(half, 'you attack'))), text: row(half, 'you attack') }),
  );
  defineCard('The Wandering Rescuer', cardDef => {
    flag(cardDef, 'convoke');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        permanent.tapped &&
        game.isCreature(permanent) && { kws: ['hexproof'] },
    );
  });

  // ------------------------------------------------------------------ blue

  room('Bottomless Pool // Locker Room', done, (cardDef, _door, half) =>
    trig(
      cardDef,
      'combatDamage',
      { ...scripted('Draw a card.'), text: row(half, 'combat damage') },
      {
        when: (game, permanent, event) =>
          event.perm.ctrl === permanent.ctrl && batch(game, permanent, row(half, 'combat damage')),
      },
    ),
  );
  room(
    'Central Elevator // Promising Stairs',
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [],
          fn((game, ctx) => {
            const have = openDoors(game, ctx.ctrl);
            searchRevealed(
              game,
              ctx.ctrl,
              'a Room card with a name no Room you control has',
              found => !!found.doors && !found.doors.slice(0, 2).some(name => have.includes(name)),
              card => game.players[ctx.ctrl].hand.push(card),
            );
          }),
        ),
      ),
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'upkeep',
        makeMode(
          row(half, 'upkeep'),
          [],
          ...effectsOf('Surveil 1.'),
          fn((game, ctx) => {
            if (new Set(openDoors(game, ctx.ctrl)).size >= 8) {
              game.win(ctx.ctrl, `${half.name}:`);
            }
          }),
        ),
      ),
  );
  defineCard('Clammy Prowler', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(rest(row(cardDef, 'attacks')), [battlefield('other attacking creature')], cantBeBlocked()),
    ),
  );
  defineCard("Don't Make a Sound", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [onStack('a spell', item => item.kind === 'spell')],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          const price = { generic: 2, pips: [] };
          const counter = () => game.exec({ op: 'counter', t: 0 }, ctx);
          if (!game.plan(item.ctrl, price)) {
            counter();
            return;
          }
          game.choose(
            item.ctrl,
            `${cardDef.name} will counter ${item.name} unless you pay {2}.`,
            [
              { id: 'pay', label: 'Pay {2}' },
              { id: 'decline', label: 'Let it be countered' },
            ],
            1,
            1,
            ([id]: string[]) => {
              if (id !== 'pay') {
                counter();
                return;
              }
              game.pay(item.ctrl, game.plan(item.ctrl, price));
              game.event(`${game.pname(item.ctrl)} pays {2}.`);
              game.exec(effectsOf('Surveil 2.')[0], ctx);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Enduring Curiosity', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      { ...scripted('Draw a card.'), text: row(cardDef, 'combat damage') },
      {
        when: (_game, permanent, event) => event.perm.ctrl === permanent.ctrl,
      },
    ),
  );
  enduring('Enduring Curiosity');
  defineCard('Enter the Enigma', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replace('\n', ' '),
        [battlefield('creature')],
        cantBeBlocked(),
        ...effectsOf('Draw a card.'),
      ),
    ),
  );
  defineCard('Entity Tracker', cardDef => eerie(cardDef));
  defineCard('Erratic Apparition', cardDef => eerie(cardDef));
  defineCard('Fear of Failed Tests', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.ev.n)),
      ),
      { when: (_game, permanent, event) => event.perm === permanent },
    ),
  );
  defineCard('Fear of Isolation', cardDef =>
    extraCost(
      cardDef,
      (game, playerIndex) => mine(game, playerIndex).length > 0,
      (game, item) =>
        game.pickPerms(item.ctrl, row(cardDef, 'additional cost'), mine(game, item.ctrl), 1, 1, ([x]: any[]) => {
          if (x) {
            game.leave(x, 'hand');
          }
        }),
    ),
  );
  defineCard('Floodpits Drowner', cardDef => {
    const text = row(cardDef, 'Shuffle');
    ability(
      cardDef,
      text,
      { mana: '{1}{U}', tap: true },
      makeMode(
        text.slice(text.indexOf(': ') + 2),
        [pickOf('a creature with a stun counter on it', (game, x) => game.isCreature(x) && x.counters.stun > 0)],
        fn((game, ctx) => {
          for (const x of [game.perm(ctx.source), ...targeted(game, ctx)]) {
            if (!x) {
              continue;
            }
            game.leave(x, 'bottom');
            game.shuffle(game.players[x.card.owner].library);
          }
        }),
      ),
    );
  });
  defineCard('Get Out', cardDef => {
    const [, counter, back] = clean(cardDef).split('\n');
    const owned = (optional: boolean) =>
      pickOf(
        'a creature or enchantment you own',
        (game, x, ctrl) => x.card.owner === ctrl && (game.isCreature(x) || game.hasType(x, 'enchantment')),
        optional,
      );
    spell(
      cardDef,
      makeMode(
        counter.slice(2),
        [
          onStack(
            'a creature or enchantment spell',
            (item: any) =>
              item.kind === 'spell' &&
              def(item.face ?? item.card.name).types.some(type => /^(creature|enchantment)$/.test(type)),
          ),
        ],
        { op: 'counter', t: 0 },
      ),
      makeMode(back.slice(2), [owned(false), owned(true)], { op: 'bounce', ts: [0, 1] }),
    );
    distinct(cardDef);
  });
  defineCard('Ghostly Keybearer', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [pickOf('a Room you control', (game, x, ctrl) => x.ctrl === ctrl && sub(game, x, 'Room'), true)],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          const locked = target ? lockedDoors(target) : [];
          if (!locked.length) {
            return;
          }
          game.choose(
            ctx.ctrl,
            'Choose a locked door to unlock.',
            locked.map(door => ({ id: `${door}`, label: def(target.card.name).doors![door] })),
            1,
            1,
            ([door]: string[]) => unlock(game, target, +door),
          );
        }),
      ),
      { when: (_game, permanent, event) => event.perm === permanent },
    ),
  );
  room(
    'Mirror Room // Fractured Realm',
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [battlefield('creature you control')],
          fn((game, ctx) => {
            const [target] = targeted(game, ctx);
            if (!target) {
              return;
            }
            game.copyToken(target, ctx.ctrl, {}, (token: any) => {
              token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: [], add: ['Reflection'] }];
            });
          }),
        ),
      ),
    cardDef => {
      hooks(cardDef).trigX = (_game, source, permanent) => (permanent.ctrl === source.ctrl ? 1 : 0);
    },
  );
  defineCard('Scrabbling Skullcrab', cardDef =>
    eerie(
      cardDef,
      makeMode(
        '',
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            mill(game, +ctx.targets[0][1], 2);
          }
        }),
      ),
    ),
  );
  defineCard('Unwilling Vessel', cardDef => {
    eerie(
      cardDef,
      makeMode(
        '',
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'possession', 1);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const size = Object.values(ctx.ev.perm.counters as Record<string, number>).reduce((sum, n) => sum + n, 0);
          createNamed(game, ctx.ctrl, tokenName('Spirit', size, size, ['U'], ['Spirit'], false, ['flying']));
        }),
      ),
    );
  });
  defineCard('Vanish from Sight', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target) {
            return;
          }
          game.choose(
            target.card.owner,
            `Put ${game.label(target)} on the top or the bottom of your library.`,
            [
              { id: 'top', label: 'On top' },
              { id: 'bottom', label: 'On the bottom' },
            ],
            1,
            1,
            ([where]: string[]) => game.leave(target, where),
            true,
          );
        }),
        ...effectsOf('Surveil 1.'),
      ),
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard('Balemurk Leech', cardDef => eerie(cardDef));
  defineCard('Cackling Slasher', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (game.players[permanent.ctrl].stats.died) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
  });
  defineCard('Come Back Wrong', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target) {
            return;
          }
          const { card, token } = target;
          game.destroy(target);
          if (token || game.whereIs(card)?.name !== 'graveyard' || !def(card.name).types.includes('creature')) {
            return;
          }
          game.take(card);
          // Through afterEntering, since enter() returns nothing while an "as this enters" question is open.
          game.enter(card, ctx.ctrl, {
            afterEntering: (back: any) =>
              game.later(
                ctx.ctrl,
                cardDef.name,
                `Sacrifice ${card.name}.`,
                () => {
                  if (game.here(back) && back.ctrl === ctx.ctrl) {
                    game.sacrifice(back);
                  }
                },
                ctx.ctrl,
              ),
          });
        }),
      ),
    ),
  );
  defineCard('Commune with Evil', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 4);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose the card to put into your hand; the rest go to your graveyard.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                player.hand.push(card);
              }
              for (const gone of top.filter((other: any) => other !== card)) {
                game.bury(gone);
              }
            },
          );
        }),
        ...effectsOf('You gain 3 life.'),
      ),
    ),
  );
  defineCard('Cracked Skull', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const who = +ctx.targets[0][1];
          const { hand } = game.players[who];
          game.pickCards(
            ctx.ctrl,
            `${game.pname(who)}'s hand: ${names(hand)}. You may choose a nonland card for them to discard.`,
            hand.filter((card: any) => !isLand(def(card.name))),
            0,
            1,
            (cards: any[]) => game.discardCards(who, cards),
          );
        }),
      ),
    );
    fragile(cardDef);
  });
  defineCard('Dashing Bloodsucker', cardDef => eerie(cardDef));
  room(
    'Defiled Crypt // Cadaver Lab',
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'leftGraveyard',
        makeMode(
          row(half, 'leave your graveyard'),
          [],
          fn((game, ctx) =>
            createNamed(game, ctx.ctrl, tokenName('Horror', 2, 2, ['B'], ['Horror'], 'enchantment', [])),
          ),
        ),
        { once: true },
      ),
    done,
  );
  defineCard('Demonic Counsel', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replace('\n', ' '),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          if (!delirium(game, ctx.ctrl)) {
            searchRevealed(
              game,
              ctx.ctrl,
              'a Demon card',
              found => found.subtypes.includes('Demon'),
              card => player.hand.push(card),
            );
            return;
          }
          // With delirium it is any card, and not revealed.
          search(
            game,
            ctx.ctrl,
            'a card',
            () => true,
            card => player.hand.push(card),
          );
        }),
      ),
    ),
  );
  room("Derelict Attic // Widow's Walk", done, (cardDef, _door, half) =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(half, 'attacks alone'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { p: 1, kws: ['deathtouch'] });
          }
        }),
      ),
      {
        when: (game, permanent, event) => event.perm.ctrl === permanent.ctrl && game.combat?.attackers.length === 1,
      },
    ),
  );
  defineCard('Enduring Tenacity', cardDef => {
    // The event does not say how much life was gained, so each of these keeps count of what it has seen this turn.
    const total = (game: G, permanent: any) => game.players[permanent.ctrl].stats.lifeGained ?? 0;
    hooks(cardDef).entering = (game, permanent) => {
      permanent.gain = { turn: game.turn, n: total(game, permanent) };
    };
    trig(
      cardDef,
      'gainLife',
      makeMode(
        row(cardDef, 'gain life'),
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            game.life(+ctx.targets[0][1], -(ctx.ev.gained?.[ctx.source!] ?? 0));
          }
        }),
      ),
      {
        when: (game, permanent, event) => {
          if (event.player !== permanent.ctrl) {
            return false;
          }
          const seen = permanent.gain?.turn === game.turn ? permanent.gain.n : 0;
          permanent.gain = { turn: game.turn, n: total(game, permanent) };
          (event.gained ??= {})[permanent.id] = permanent.gain.n - seen;
          return permanent.gain.n > seen;
        },
      },
    );
  });
  enduring('Enduring Tenacity');
  defineCard('Fanatic of the Harrowing', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx: any) => {
          ctx.had = game.players[ctx.ctrl].hand.length > 0;
        }),
        { op: 'discard', n: 1, each: 'all' },
        fn((game, ctx: any) => {
          if (ctx.had) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Fear of the Dark', cardDef => {
    const safe = (game: G, permanent: any) =>
      !creatures(game, 1 - permanent.ctrl).some((x: any) => sub(game, x, 'Glimmer'));
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source && safe(game, source)) {
            eot(source, { kws: ['menace', 'deathtouch'] });
          }
        }),
      ),
      { when: (game, permanent, event) => event.perm === permanent && safe(game, permanent) },
    );
  });
  defineCard('Final Vengeance', cardDef => {
    cardDef.addSac = filterOf('creature or enchantment');
  });
  room('Funeral Room // Awakening Hall', done, (cardDef, door, half) =>
    onUnlock(
      cardDef,
      door,
      makeMode(
        row(half, 'unlock'),
        [],
        fn((game, ctx) => {
          const { graveyard } = game.players[ctx.ctrl];
          const dead = graveyard.filter((entry: any) => def(entry.name).types.includes('creature'));
          game.enterAll(dead.map((card: any) => ({ card, ctrl: ctx.ctrl })));
        }),
      ),
    ),
  );
  defineCard('Meathook Massacre II', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          // The permanent that entered keeps the X it was cast with after it has left.
          const count = ctx.ev?.perm?.cast?.x ?? 0;
          // Each player chooses in turn order (CR 101.4), then the creatures are sacrificed together.
          const chosen: any[] = [];
          const ask = (order: number[]) => {
            if (!order.length) {
              game.sacrificeAll(chosen.filter((each: any) => game.here(each)));
              return;
            }
            const [who, ...others] = order;
            game.pickPerms(
              who,
              `Sacrifice ${count} creature(s).`,
              creatures(game, who).filter((x: any) => game.canSacrifice(x)),
              count,
              count,
              (picked: any[]) => {
                chosen.push(...picked);
                ask(others);
              },
            );
          };
          ask([game.active, 1 - game.active]);
        }),
      ),
    );
    // "That card": the object the creature became in the graveyard, not one it is again after leaving (CR 400.7).
    const dead = (game: G, ctx: Ctx) => !ctx.ev.perm.token && ctx.ev.ref?.zone === 'graveyard' && game.same(ctx.ev.ref);
    const back = (game: G, ctx: Ctx) => {
      const { card } = ctx.ev.perm;
      if (dead(game, ctx) && game.take(card)) {
        game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
      }
    };
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'a creature you control dies'),
        [],
        fn((game, ctx) => {
          if (!dead(game, ctx) || game.players[ctx.ctrl].life < 3) {
            return;
          }
          game.may(ctx.ctrl, `Pay 3 life to return ${ctx.ev.perm.card.name} with a finality counter?`, () => {
            game.life(ctx.ctrl, -3);
            back(game, ctx);
          });
        }),
      ),
      { when: (_game, permanent, event) => event.perm.ctrl === permanent.ctrl },
    );
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'an opponent controls dies'),
        [],
        fn((game, ctx) => {
          if (!dead(game, ctx)) {
            return;
          }
          const opp = 1 - ctx.ctrl;
          if (game.players[opp].life < 3) {
            back(game, ctx);
          } else {
            game.may(
              opp,
              `Pay 3 life? Otherwise ${ctx.ev.perm.card.name} returns under ${game.pname(ctx.ctrl)}'s control.`,
              () => game.life(opp, -3),
              () => back(game, ctx),
            );
          }
        }),
      ),
      { when: (_game, permanent, event) => event.perm.ctrl !== permanent.ctrl },
    );
  });
  defineCard('Miasma Demon', cardDef => {
    const [first, second] = rest(row(cardDef, 'enters')).split('. When you do, ');
    trig(
      cardDef,
      'etb',
      makeMode(
        `${first}.`,
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          game.pickCards(ctx.ctrl, 'You may discard any number of cards.', hand, 0, hand.length, (cards: any[]) => {
            if (!cards.length) {
              return;
            }
            game.discardCards(ctx.ctrl, cards);
            reflex(
              game,
              ctx,
              makeMode(
                `${second} (${cards.length})`,
                // One word "target": each creature at most once (CR 115.3).
                cards.map(() => ({ ...battlefield('creature', { optional: true }), group: 'miasma' })),
                fn((later, inner) => {
                  for (const target of targeted(later, inner)) {
                    eot(target, { p: -2, t: -2 });
                  }
                }),
              ),
            );
          });
        }),
      ),
    );
  });
  defineCard('Osseous Sticktwister', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          if (!delirium(game, ctx.ctrl)) {
            return;
          }
          const opp = 1 - ctx.ctrl;
          // It deals the damage as it last existed if it has left the battlefield (CR 608.2h).
          const burn = () => {
            const source = game.perm(ctx.source);
            const gone = game.lki(ctx.source);
            if (source) {
              game.damagePlayer(opp, game.power(source), game.kws(source), ctx.ctrl, source);
            } else if (gone) {
              game.damagePlayer(opp, gone.power, gone.kws, ctx.ctrl, gone);
            }
          };
          const lost = mine(game, opp, x => !game.hasType(x, 'land') && game.canSacrifice(x));
          const { hand } = game.players[opp];
          const options = [
            ...(lost.length ? [{ id: 'sacrifice', label: 'Sacrifice a nonland permanent' }] : []),
            ...(hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            { id: 'neither', label: `Neither: ${cardDef.name} deals damage to you` },
          ];
          game.choose(opp, `${cardDef.name}: choose one.`, options, 1, 1, ([id]: string[]) => {
            if (id === 'sacrifice') {
              game.pickPerms(opp, 'Sacrifice a nonland permanent.', lost, 1, 1, ([x]: any[]) => game.sacrifice(x));
            } else if (id === 'discard') {
              game.discard(opp, 1);
            } else {
              burn();
            }
          });
        }),
      ),
      { when: (game, permanent, event) => event.player === permanent.ctrl && delirium(game, permanent.ctrl) },
    ),
  );
  defineCard('Overlord of the Balemurk', cardDef => {
    const line = row(cardDef, 'Whenever');
    const mode = makeMode(
      line,
      [],
      ...effectsOf('Mill four cards.'),
      fn((game, ctx) =>
        game.pickCards(
          ctx.ctrl,
          'You may put a creature card that is not an Avatar, or a planeswalker card, from your graveyard into your hand.',
          game.players[ctx.ctrl].graveyard.filter((card: any) => {
            const { types, subtypes } = def(card.name);
            return (types.includes('creature') && !subtypes.includes('Avatar')) || types.includes('planeswalker');
          }),
          0,
          1,
          (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'hand');
            }
          },
        ),
      ),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    const [, n, cost] = row(cardDef, 'Impending').match(/Impending (\d+)\D*(\{.*\})/)!;
    impending(cardDef, +n, cost);
  });
  rises('Resurrected Cultist');
  defineCard('Sporogenic Infection', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const who = +ctx.targets[0][1];
          // What the Aura enchanted as it last existed, if it has left the battlefield since (CR 608.2h).
          const held = (game.perm(ctx.source) ?? game.lki(ctx.source))?.attached;
          game.pickPerms(
            who,
            'Sacrifice a creature.',
            creatures(game, who).filter((x: any) => x.id !== held && game.canSacrifice(x)),
            1,
            1,
            ([x]: any[]) => {
              if (x) {
                game.sacrifice(x);
              }
            },
          );
        }),
      ),
    );
    fragile(cardDef);
  });
  room(
    'Unholy Annex // Ritual Chamber',
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'endStep',
        makeMode(
          row(half, 'end step'),
          [],
          fn((game, ctx) => {
            game.draw(ctx.ctrl, 1);
            if (mine(game, ctx.ctrl, x => sub(game, x, 'Demon')).length) {
              game.life(1 - ctx.ctrl, -2);
              game.life(ctx.ctrl, 2);
            } else {
              game.life(ctx.ctrl, -2);
            }
          }),
        ),
      ),
    done,
  );
  defineCard('Unstoppable Slasher', cardDef => {
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => game.life(ctx.ev.player, -Math.ceil(game.players[ctx.ev.player].life / 2))),
      ),
      { when: (_game, permanent, event) => event.perm === permanent },
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const { card, token } = ctx.ev.perm;
          // Not a card that has left the graveyard since, even if it is back there (CR 400.7).
          if (token || !game.same(ctx.ev.ref) || !game.take(card)) {
            return;
          }
          game.enter(card, card.owner, { tapped: true, counters: { stun: 2 } });
        }),
      ),
      { when: (_game, permanent, event) => event.perm === permanent && !hasCounter(permanent) },
    );
  });
  defineCard('Vile Mutilator', cardDef => {
    cardDef.addSac = filterOf('creature or enchantment');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        { op: 'sacrifice', each: 'opp', filter: filterOf('nontoken enchantment') },
        { op: 'sacrifice', each: 'opp', filter: filterOf('nontoken creature') },
      ),
    );
  });

  // ------------------------------------------------------------------ red

  defineCard("Betrayer's Bargain", cardDef => {
    // ponytail: "sacrifice a creature or enchantment or pay {2}" reuses kicker, as Silence the Echo does: the spell
    // costs {2} more, and sending "kicked" with "sacrifice" takes the {2} back off.
    cardDef.cost = { ...cardDef.cost, generic: cardDef.cost.generic + 2 };
    cardDef.kicker = {
      sac: filterOf('creature or enchantment'),
      text: `${row(cardDef, 'additional cost')} Send "kicked" to sacrifice.`,
    };
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 2 : 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'damage'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target) {
            return;
          }
          eot(target, { kws: ['exile instead'] });
          game.damagePerm(target, 5, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    );
  });
  defineCard('Chainsaw', cardDef => {
    const text = row(cardDef, 'rev counter on');
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'rev', 1);
          }
        }),
      ),
      { when: (game, permanent) => batch(game, permanent, text) },
    );
    boost(cardDef, (_game, source, permanent) => source.attached === permanent.id && { p: source.counters.rev ?? 0 });
  });
  defineCard('Clockwork Percussionist', cardDef =>
    trig(cardDef, 'dies', makeMode(rest(row(cardDef, 'dies')), [], IMPULSE)),
  );
  defineCard('Cursed Recording', cardDef => {
    const spellCard = (found: CardDef) => found.types.includes('instant') || found.types.includes('sorcery');
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'time counter'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, 'time', 1);
          if ((source.counters.time ?? 0) < 7) {
            return;
          }
          delete source.counters.time;
          game.damagePlayer(ctx.ctrl, 20, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
      { when: (_game, permanent, event) => event.player === permanent.ctrl && spellCard(event.d) },
    );
    const text = row(cardDef, '{T}:');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          let waiting = true;
          game.turnTrigs.push({
            on: 'cast',
            test: (event: any) => {
              const yes = waiting && event.player === ctx.ctrl && spellCard(event.d);
              if (yes) {
                waiting = false;
              }
              return yes;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: rest(text),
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
  defineCard('Diversion Specialist', cardDef => {
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      { mana: '{1}', extra: sacAnother('another creature or enchantment', fodder) },
      makeMode(rest(text), [], { op: 'impulse', n: 1, until: 'turn' }),
    );
  });
  defineCard('Enduring Courage', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { p: 2, kws: ['haste'] });
          }
        }),
      ),
      { when: (_game, permanent, event) => event.perm !== permanent && event.perm.ctrl === permanent.ctrl },
    ),
  );
  enduring('Enduring Courage');
  defineCard('Grab the Prize', cardDef => {
    extraCost(
      cardDef,
      (game, playerIndex) => {
        const { hand } = game.players[playerIndex];
        return hand.length - (hand.some((card: any) => card.name === cardDef.name) ? 1 : 0) > 0;
      },
      (game, item) =>
        game.pickCards(
          item.ctrl,
          row(cardDef, 'additional cost'),
          game.players[item.ctrl].hand,
          1,
          1,
          (cards: any[]) => {
            item.paid = { land: cards.some(card => isLand(def(card.name))) };
            game.discardCards(item.ctrl, cards);
          },
        ),
    );
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Draw'),
        [],
        ...effectsOf('Draw two cards.'),
        fn((game, ctx) => {
          if (ctx.paid && !ctx.paid.land) {
            game.damagePlayer(1 - ctx.ctrl, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
  });
  defineCard('Hand That Feeds', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { p: 2, kws: ['menace'] });
          }
        }),
      ),
      { when: (game, permanent, event) => event.perm === permanent && delirium(game, permanent.ctrl) },
    ),
  );
  defineCard('Impossible Inferno', cardDef =>
    also(
      cardDef,
      fn((game, ctx) => {
        if (delirium(game, ctx.ctrl)) {
          game.exec(IMPULSE, ctx);
        }
      }),
    ),
  );
  defineCard('Infernal Phantom', cardDef => {
    eerie(cardDef);
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [{ zone: 'any' }],
        // Its power as it last existed on the battlefield (CR 608.2h), with what left beside it still counted.
        fn((game, ctx) => game.exec({ op: 'damage', n: Math.max(0, ctx.ev.lki?.power ?? 0), t: 0 }, ctx)),
      ),
    );
  });
  defineCard('Irreverent Gremlin', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const { hand } = game.players[ctx.ctrl];
          // ponytail: the once-each-turn record lives on the Gremlin, so triggers left waiting after it has gone are
          // not limited; keep it elsewhere if that ever matters.
          if (source?.used.rummaged === game.turn) {
            return;
          }
          game.pickCards(ctx.ctrl, 'You may discard a card. If you do, draw a card.', hand, 0, 1, (cards: any[]) => {
            if (!cards.length) {
              return;
            }
            if (source) {
              source.used.rummaged = game.turn;
            }
            game.discardCards(ctx.ctrl, cards);
            game.draw(ctx.ctrl, 1);
          });
        }),
      ),
      {
        when: (game, permanent, event) =>
          event.perm !== permanent && event.perm.ctrl === permanent.ctrl && small(game, event.perm),
      },
    ),
  );
  defineCard('Most Valuable Slayer', cardDef => onAttack(cardDef));
  defineCard('Norin, Swift Survivalist', cardDef => {
    // One ability for each creature that became blocked. They are queued when the first blocker is announced, by
    // which time every block is known.
    const text = row(cardDef, 'becomes blocked');
    trig(cardDef, 'blocks', makeMode(text, []), {
      when: (game, permanent) => {
        if (permanent.used.blocks === game.combat) {
          return false;
        }
        permanent.used.blocks = game.combat;
        for (const attack of game.combat.attackers.filter((entry: any) => entry.blocked)) {
          const blocked = game.perm(attack.id);
          if (blocked?.ctrl !== permanent.ctrl) {
            continue;
          }
          game.stackFnLater(
            permanent.ctrl,
            cardDef.name,
            text,
            () => {
              if (!game.here(blocked)) {
                return;
              }
              game.may(permanent.ctrl, `Exile ${game.label(blocked)}? You may play it this turn.`, () => {
                const { card, token } = blocked;
                game.leave(blocked, 'exile');
                if (!token) {
                  game.grant(card, { by: permanent.ctrl, zone: 'exile', until: game.turn });
                }
              });
            },
            permanent.id,
          );
        }
        return false;
      },
    });
  });
  room(
    "Painter's Studio // Defaced Gallery",
    (cardDef, door, half) => onUnlock(cardDef, door, makeMode(row(half, 'unlock'), [], { ...IMPULSE, n: 2 })),
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'attackAny',
        makeMode(
          row(half, 'you attack'),
          [],
          fn((game, ctx) => {
            for (const attack of game.combat?.attackers ?? []) {
              const attacker = game.perm(attack.id);
              if (attacker?.ctrl === ctx.ctrl) {
                eot(attacker, { p: 1 });
              }
            }
          }),
        ),
      ),
  );
  defineCard('Pyroclasm', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          for (const x of game.battlefield.filter((other: any) => game.isCreature(other))) {
            game.damagePerm(x, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Ragged Playmate', cardDef => {
    const text = row(cardDef, '{T}');
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(after(text), [pickOf('a creature with power 2 or less', small)], cantBeBlocked()),
    );
  });
  defineCard('Rampaging Soulrager', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && openDoors(game, source.ctrl).length >= 2 && { p: 3 },
    ),
  );
  defineCard('Razorkin Hordecaller', cardDef => onAttack(cardDef));
  defineCard('Razorkin Needlehead', cardDef => {
    cardDef.yourTurnKws = ['first strike'];
    trig(
      cardDef,
      'draw',
      makeMode(
        row(cardDef, 'draws a card'),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.player, 1, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
      { when: (_game, permanent, event) => event.player !== permanent.ctrl },
    );
  });
  defineCard('Trial of Agony', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature an opponent controls'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const both = targeted(game, ctx);
          if (!both.length) {
            return;
          }
          game.pickPerms(
            1 - ctx.ctrl,
            `${cardDef.name}: choose the creature that is dealt 5 damage. The other can't block this turn.`,
            both,
            1,
            1,
            ([burnt]: any[]) => {
              for (const x of both) {
                if (x !== burnt) {
                  eot(x, { kws: ["can't block"] });
                }
              }
              game.damagePerm(burnt, 5, ctx.kws, ctx.ctrl, game.dealer(ctx));
            },
          );
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Vengeful Possession', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target) {
            return;
          }
          game.gainControl(target, ctx.ctrl, true);
          game.untap(target);
          eot(target, { kws: ['haste'] });
        }),
        { op: 'rummage' },
      ),
    ),
  );
  defineCard('Vicious Clown', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      { ...scripted('~ gets +2/+0 until end of turn.'), text: row(cardDef, 'enters') },
      {
        when: (game, permanent, event) =>
          event.perm !== permanent && event.perm.ctrl === permanent.ctrl && small(game, event.perm),
      },
    ),
  );
  defineCard('Violent Urge', cardDef =>
    also(
      cardDef,
      fn((game, ctx) => {
        const [target] = targeted(game, ctx);
        if (target && delirium(game, ctx.ctrl)) {
          eot(target, { kws: ['double strike'] });
        }
      }),
    ),
  );
  defineCard('Waltz of Rage', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const [source] = targeted(game, ctx);
          if (source) {
            const power = game.power(source);
            for (const x of game.battlefield.filter((other: any) => other !== source && game.isCreature(other))) {
              game.damagePerm(x, power, game.kws(source), ctx.ctrl, source);
            }
          }
          game.turnTrigs.push({
            on: 'creatureDies',
            test: (event: any) => event.perm.ctrl === ctx.ctrl,
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: clean(cardDef).slice(clean(cardDef).indexOf('. ') + 2),
            fn: () => game.exec(IMPULSE, ctx),
          });
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  // A mana ability a permanent gives to itself or to others for as long as it stays on the battlefield.
  const grantsMana = (cardDef: CardDef, colors: string[], test: (game: G, source: any, permanent: any) => boolean) => {
    const prev = cardDef.h?.entering;
    hooks(cardDef).entering = (game, source) => {
      prev?.(game, source);
      game.lasting.push({
        until: (now: G) => !now.here(source),
        boost: (permanent: any) =>
          game.defOf(source).h?.entering && test(game, source, permanent)
            ? { p: 0, t: 0, kws: [], mana: [colors] }
            : undefined,
      });
    };
  };
  const ANY = ['W', 'U', 'B', 'R', 'G'];
  const entersOrAttacks = (cardDef: CardDef, mode: Mode, when?: (game: G, permanent: any) => boolean) => {
    for (const on of ['etb', 'attacks']) {
      trig(cardDef, on, mode, {
        when: (game, permanent, event) => event.perm === permanent && (!when || when(game, permanent)),
      });
    }
  };
  // "Lock or unlock a door of target Room you control."
  const turnKey = (text: string) =>
    makeMode(
      text,
      [pickOf('a Room you control', (_game, x, ctrl) => x.ctrl === ctrl && !!def(x.card.name).doors && !x.as)],
      fn((game, ctx) => {
        const [target] = targeted(game, ctx);
        if (!target) {
          return;
        }
        const { doors } = def(target.card.name);
        const locked = lockedDoors(target);
        game.choose(
          ctx.ctrl,
          'Choose a door to lock or unlock.',
          [0, 1].map(door => ({
            id: `${door}`,
            label: `${locked.includes(door) ? 'Unlock' : 'Lock'} ${doors![door]}`,
          })),
          1,
          1,
          ([id]: string[]) => {
            const door = +id;
            if (locked.includes(door)) {
              unlock(game, target, door);
              return;
            }
            game.turnFace(target, locked.includes(1 - door) ? undefined : doors![1 - door]);
            game.event(`${game.pname(ctx.ctrl)} locks ${doors![door]}.`);
          },
        );
      }),
    );

  defineCard('Altanak, the Thrice-Called', cardDef =>
    trig(
      cardDef,
      'targeted',
      { ...scripted('Draw a card.'), text: row(cardDef, 'becomes the target') },
      {
        when: (_game, permanent, event) => event.perm === permanent && event.by !== permanent.ctrl,
      },
    ),
  );
  defineCard('Anthropede', cardDef => {
    const [first, second] = rest(row(cardDef, 'enters')).split('. When you do, ');
    trig(
      cardDef,
      'etb',
      makeMode(
        `${first}.`,
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          const price = { generic: 2, pips: [] };
          const then = () =>
            reflex(
              game,
              ctx,
              makeMode(second, [pickOf('a Room', (_now, x) => !!def(x.card.name).doors && !x.as)], {
                op: 'destroy',
                t: 0,
              }),
            );
          const options = [
            ...(hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            ...(game.plan(ctx.ctrl, price) ? [{ id: 'pay', label: 'Pay {2}' }] : []),
            { id: 'neither', label: 'Neither' },
          ];
          game.choose(ctx.ctrl, `${cardDef.name}: ${first}.`, options, 1, 1, ([id]: string[]) => {
            if (id === 'pay') {
              game.pay(ctx.ctrl, game.plan(ctx.ctrl, price));
              then();
            } else if (id === 'discard') {
              game.pickCards(ctx.ctrl, 'Discard a card.', hand, 1, 1, (cards: any[]) => {
                game.discardCards(ctx.ctrl, cards);
                then();
              });
            }
          });
        }),
      ),
    );
  });
  rises('Balustrade Wurm');
  defineCard('Cathartic Parting', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          battlefield('artifact or enchantment an opponent controls'),
          ...[0, 1, 2, 3].map(() => graveyardTarget('a card in your graveyard', () => true, true, true)),
        ],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            game.leave(target, 'bottom');
            game.shuffle(game.players[target.card.owner].library);
          }
          const cards = [...new Set(ctx.targets.slice(1))].map(id => game.gyCard(id)).filter(Boolean);
          if (!cards.length) {
            return;
          }
          game.may(ctx.ctrl, `Shuffle ${names(cards)} into your library?`, () => {
            for (const card of cards) {
              game.move(card, 'bottom');
            }
            game.shuffle(game.players[ctx.ctrl].library);
          });
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Coordinated Clobbering', cardDef => {
    const untapped = (optional: boolean) =>
      pickOf(
        'an untapped creature you control',
        (game, x, ctrl) => x.ctrl === ctrl && game.isCreature(x) && !x.tapped,
        optional,
      );
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [untapped(false), untapped(true), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const hitters = [...new Set(ctx.targets.slice(0, 2))].map(id => game.perm(id)).filter(Boolean);
          for (const x of hitters) {
            game.tap(x);
          }
          const target = game.perm(ctx.targets[2]);
          for (const x of hitters) {
            if (target) {
              hit(game, x, target, game.power(x));
            }
          }
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Enduring Vitality', cardDef =>
    grantsMana(cardDef, ANY, (game, source, permanent) => permanent.ctrl === source.ctrl && game.isCreature(permanent)),
  );
  enduring('Enduring Vitality');
  defineCard('Fear of Exposure', cardDef => {
    const able = (game: G, playerIndex: number) =>
      mine(game, playerIndex, x => !x.tapped && (game.isCreature(x) || game.hasType(x, 'land')));
    // ponytail: the mana is paid first, so the spell can be cast only when two of them can be left out of paying
    // for its printed cost; a cost that something else raised could still leave fewer than two.
    extraCost(
      cardDef,
      (game, playerIndex) => {
        const spare = able(game, playerIndex).sort(
          (first: any, second: any) => game.defOf(first).mana.length - game.defOf(second).mana.length,
        );
        return (
          spare.length >= 2 &&
          !!game.plan(
            playerIndex,
            cardDef.cost,
            0,
            spare.slice(0, 2).map((x: any) => x.id),
          )
        );
      },
      (game, item) =>
        game.pickPerms(item.ctrl, row(cardDef, 'additional cost'), able(game, item.ctrl), 2, 2, (chosen: any[]) => {
          for (const x of chosen) {
            game.tap(x);
          }
        }),
    );
  });
  {
    const name = 'Greenhouse // Rickety Gazebo';
    const lit = (game: G, source: any, permanent: any) =>
      doorNames(source).includes('Greenhouse') && permanent.ctrl === source.ctrl && game.hasType(permanent, 'land');
    room(
      name,
      cardDef => grantsMana(cardDef, ANY, lit),
      (cardDef, door, half) =>
        onUnlock(
          cardDef,
          door,
          makeMode(
            row(half, 'unlock'),
            [],
            fn((game, ctx) => {
              const milled = mill(game, ctx.ctrl, 4);
              game.pickCards(
                ctx.ctrl,
                'Return up to two permanent cards from among the milled cards to your hand.',
                milled.filter(card => isPermanent(def(card.name)) && game.whereIs(card)?.name === 'graveyard'),
                0,
                2,
                (cards: any[]) => {
                  for (const card of cards) {
                    game.move(card, 'hand');
                  }
                },
              );
            }),
          ),
        ),
    );
    // A Room that enters with both doors locked, or with only the other door unlocked, may gain this door later.
    for (const state of [name, 'Rickety Gazebo']) {
      grantsMana(def(state), ANY, lit);
    }
  }
  defineCard('Insidious Fungus', cardDef => {
    const [head, first, second, third] = clean(cardDef).split('\n');
    ability(cardDef, `${head} ${first} ${second} ${third}`, { mana: '{2}', sac: true }, [
      scripted(first.slice(2)),
      scripted(second.slice(2)),
      makeMode(
        third.slice(2),
        [],
        ...effectsOf('Draw a card.'),
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from your hand onto the battlefield tapped.',
            hand.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            (cards: any[]) => {
              game.enterAll(
                cards
                  .filter((card: any) => game.take(card))
                  .map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })),
              );
            },
          );
        }),
      ),
    ]);
  });
  defineCard('Monstrous Emergence', cardDef => {
    const shown = (game: G, playerIndex: number) =>
      game.players[playerIndex].hand.filter((card: any) => def(card.name).types.includes('creature'));
    extraCost(
      cardDef,
      (game, playerIndex) => creatures(game, playerIndex).length + shown(game, playerIndex).length > 0,
      (game, item) =>
        game.choose(
          item.ctrl,
          row(cardDef, 'additional cost'),
          [
            ...creatures(game, item.ctrl).map((x: any) => ({ id: x.id, label: game.label(x) })),
            ...shown(game, item.ctrl).map((card: any) => ({
              id: card.id,
              label: `Reveal ${card.name} from your hand`,
            })),
          ],
          1,
          1,
          ([id]: string[]) => {
            const card = shown(game, item.ctrl).find((entry: any) => entry.id === id);
            if (card) {
              game.event(`${game.pname(item.ctrl)} reveals ${card.name}.`);
            }
            item.paid = { creature: game.perm(id), card };
          },
        ),
    );
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'damage'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const [target] = targeted(game, ctx);
          if (!target || !ctx.paid) {
            return;
          }
          // A chosen creature that has left counts with its power as it last existed (CR 608.2h).
          const { card, creature } = ctx.paid;
          let power = card ? cardPower(game, card) : (game.lki(creature?.id)?.power ?? 0);
          if (!card && game.here(creature)) {
            power = game.power(creature);
          }
          game.damagePerm(target, power, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    );
  });
  defineCard('Omnivorous Flytrap', cardDef =>
    entersOrAttacks(
      cardDef,
      {
        ...makeMode(
          row(cardDef, 'enters or attacks'),
          [
            { ...battlefield('creature'), group: 'two' },
            { ...battlefield('creature', { optional: true }), group: 'two' },
          ],
          fn((game, ctx) => {
            if (!delirium(game, ctx.ctrl)) {
              return;
            }
            // The counters were divided as the targets were chosen (CR 601.2d); an illegal target's share is lost.
            const chosen = ctx.targets.flatMap((id: string | null, i: number) => {
              const x = game.perm(id);
              return x ? [{ x, n: ctx.divide?.[i] ?? 0 }] : [];
            });
            for (const { x, n } of chosen) {
              game.putCounters(x, '+1/+1', n);
            }
            if (cardTypes(game, ctx.ctrl) < 6) {
              return;
            }
            for (const { x } of chosen) {
              game.putCounters(x, '+1/+1', x.counters['+1/+1'] ?? 0);
            }
          }),
        ),
        divide: 2,
      },
      (game, permanent) => delirium(game, permanent.ctrl),
    ),
  );
  defineCard('Say Its Name', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n')[0],
        [],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 3);
          game.pickCards(
            ctx.ctrl,
            'You may return a creature or land card from your graveyard to your hand.',
            game.players[ctx.ctrl].graveyard.filter((card: any) =>
              def(card.name).types.some(type => type === 'creature' || type === 'land'),
            ),
            0,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      ),
    );
    const text = row(cardDef, 'Exile this card');
    const wanted = text.match(/named ([A-Z][^.]*?) and put/)![1];
    const others = (game: G, playerIndex: number, card: any) =>
      game.players[playerIndex].graveyard.filter((entry: any) => entry !== card && entry.name === cardDef.name);
    (cardDef.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: {
          card: 'exile',
          extra: {
            can: (game, source, playerIndex) => others(game, playerIndex, source.card).length >= 2,
            pay: (game, source, playerIndex, _paid, next) => {
              for (const card of others(game, playerIndex, source.card).slice(0, 2)) {
                game.move(card, 'exile');
              }
              next();
            },
          },
        },
        text,
        sorcery: true,
        modes: [
          makeMode(
            rest(text),
            [],
            fn((game, ctx) => {
              const player = game.players[ctx.ctrl];
              const zones: [string, any[]][] = [
                ['graveyard', player.graveyard],
                ['hand', player.hand],
                ['library', player.library],
              ];
              const found = zones.flatMap(([zone, cards]) =>
                cards.filter(card => card.name === wanted).map(card => ({ zone, card })),
              );
              game.choose(
                ctx.ctrl,
                `Search for ${wanted}.`,
                found.map(({ zone, card }) => ({ id: card.id, label: `${card.name} (in your ${zone})` })),
                0,
                1,
                ([id]: string[]) => {
                  const pick = found.find(entry => entry.card.id === id);
                  // The library was searched, since its cards were offered, so it is shuffled whatever was taken.
                  const taken = pick && game.take(pick.card) ? pick.card : undefined;
                  game.shuffle(player.library);
                  if (taken) {
                    game.enter(taken, ctx.ctrl);
                  }
                },
                true,
              );
            }),
          ),
        ],
      },
    });
  });
  for (const [name, power, toughness, keyword] of [
    ['Spineseeker Centipede', 1, 2, 'vigilance'],
    ['Wildfire Wickerfolk', 1, 1, 'trample'],
  ] as const) {
    defineCard(name, cardDef =>
      boost(
        cardDef,
        (game, source, permanent) =>
          permanent === source && delirium(game, source.ctrl) && { p: power, t: toughness, kws: [keyword] },
      ),
    );
  }
  defineCard('Tyvar, the Pummeler', cardDef => {
    const text = row(cardDef, 'Tap another');
    const others = (game: G, permanent: any, playerIndex: number) =>
      creatures(game, playerIndex).filter((x: any) => x !== permanent && !x.tapped);
    ability(
      cardDef,
      text,
      {
        extra: {
          can: (game, permanent, playerIndex) => others(game, permanent, playerIndex).length > 0,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Tap another untapped creature you control.',
              others(game, permanent, playerIndex),
              1,
              1,
              ([x]: any[]) => {
                game.tap(x);
                next();
              },
            ),
        },
      },
      makeMode(
        rest(text),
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
  defineCard('Wickerfolk Thresher', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [card] = player.library;
          if (!card || !delirium(game, ctx.ctrl)) {
            return;
          }
          const keep = () => game.move(card, 'hand');
          if (!isLand(def(card.name))) {
            game.choose(
              ctx.ctrl,
              `You look at ${card.name} and put it into your hand.`,
              [{ id: 'ok', label: 'Continue' }],
              1,
              1,
              keep,
              true,
            );
            return;
          }
          game.may(
            ctx.ctrl,
            `You look at ${card.name}. Put it onto the battlefield? Otherwise it goes to your hand.`,
            () => {
              if (game.take(card)) {
                game.enter(card, ctx.ctrl);
              }
            },
            keep,
          );
        }),
      ),
      { when: (game, permanent, event) => event.perm === permanent && delirium(game, permanent.ctrl) },
    ),
  );

  // ------------------------------------------------------------------ more than one colour

  defineCard('Arabella, Abandoned Doll', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const count = creatures(game, ctx.ctrl).filter((x: any) => small(game, x)).length;
          game.damagePlayer(1 - ctx.ctrl, count, ctx.kws, ctx.ctrl, game.dealer(ctx));
          game.life(ctx.ctrl, count);
        }),
      ),
    ),
  );
  defineCard('Baseball Bat', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('creature you control')], { op: 'attach', t: 0 }),
    ),
  );
  defineCard('Beastie Beatdown', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replace(/\n/g, ' '),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const [own, theirs] = ctx.targets.map((id: string | null) => game.perm(id));
          if (own && delirium(game, ctx.ctrl)) {
            game.putCounters(own, '+1/+1', 2);
          }
          if (own && theirs) {
            hit(game, own, theirs, game.power(own));
          }
        }),
      ),
    ),
  );
  defineCard('Broodspinner', cardDef => {
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      { mana: '{4}{B}{G}', tap: true, sac: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          const insect = tokenName('Insect', 1, 1, ['B', 'G'], ['Insect'], false, ['flying']);
          // One event, so a replacement of token creation sees every token at once.
          game.createTokens(ctx.ctrl, [{ name: insect, n: cardTypes(game, ctx.ctrl) }]);
        }),
      ),
    );
  });
  defineCard('Drag to the Roots', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (delirium(game, playerIndex) ? 2 : 0);
  });
  defineCard('Fear of Infinity', cardDef => {
    const text = row(cardDef, 'Eerie');
    const mode = makeMode(
      text,
      [],
      fn((game, ctx) => {
        const { card } = ctx.ev;
        if (!game.same(ctx.ev.ref)) {
          return;
        }
        game.may(ctx.ctrl, `Return ${card.name} from your graveyard to your hand?`, () => game.move(card, 'hand'));
      }),
    );
    cardDef.gyTrigs = [
      {
        on: 'enters',
        modes: [mode],
        when: (game, held: any, event) => event.perm.ctrl === held.ctrl && game.hasType(event.perm, 'enchantment'),
      },
      { on: 'unlock', modes: [mode], when: (_game, held: any, event) => event.full && event.player === held.ctrl },
    ];
  });
  defineCard('Gremlin Tamer', cardDef => eerie(cardDef));
  defineCard('Kaito, Bane of Nightmares', cardDef => {
    cardDef.ninjutsu = parseCost(row(cardDef, 'Ninjutsu').split(' ')[1]);
    // During its controller's turn, while it has a loyalty counter, it is also a Ninja creature with hexproof.
    const [, power, toughness] = row(cardDef, 'During your turn').match(/(\d+)\/(\d+)/)!;
    const awake = (game: G, permanent: any) => game.active === permanent.ctrl && (permanent.counters.loyalty ?? 0) > 0;
    hooks(cardDef).types = (game, source, permanent) =>
      permanent === source &&
      awake(game, permanent) && { add: ['creature', 'Ninja'], base: [+power, +toughness] as [number, number] };
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && awake(game, permanent) && { kws: ['hexproof'] },
    );
    // The loyalty abilities in printed order: the compiler read the last one.
    const last = cardDef.activated.splice(0);
    const plus = row(cardDef, /^\+1: /);
    const emblem = namedToken(`${cardDef.name} emblem`, { types: ['emblem'], text: plus.split('"')[1] });
    boost(
      TOKENS[emblem],
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.isCreature(permanent) && sub(game, permanent, 'Ninja') && { p: 1, t: 1 },
    );
    ability(
      cardDef,
      plus,
      { loyalty: 1 },
      makeMode(
        rest(plus),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, emblem)),
      ),
    );
    const zero = row(cardDef, /^0: /);
    ability(
      cardDef,
      zero,
      { loyalty: 0 },
      makeMode(
        rest(zero),
        [],
        ...effectsOf('Surveil 2.'),
        fn((game, ctx) => {
          const hurt = [1 - ctx.ctrl].filter(opp => game.players[opp].stats.lifeLost).length;
          if (hurt) {
            game.draw(ctx.ctrl, hurt);
          }
        }),
      ),
    );
    cardDef.activated.push(...last);
  });
  defineCard('Marina Vendrell', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 7);
          game.event(`${player.name} reveals ${names(top)}.`);
          const kept = top.filter((card: any) => def(card.name).types.includes('enchantment'));
          player.hand.push(...kept);
          game.bottomRandom(
            ctx.ctrl,
            top.filter((card: any) => !kept.includes(card)),
          );
        }),
      ),
    );
    const text = row(cardDef, '{T}:');
    ability(cardDef, text, { tap: true }, turnKey(rest(text).replace(/ Activate only.*$/, '')), { sorcery: true });
  });
  defineCard('Midnight Mayhem', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        ...effectsOf('Create three 1/1 red Gremlin creature tokens.'),
        fn((game, ctx) => {
          for (const x of mine(game, ctx.ctrl, other => sub(game, other, 'Gremlin'))) {
            eot(x, { kws: ['menace', 'lifelink', 'haste'] });
          }
        }),
      ),
    ),
  );
  defineCard('Nashi, Searcher in the Dark', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const milled = mill(game, ctx.ctrl, ctx.ev.n);
          game.pickCards(
            ctx.ctrl,
            'Put any number of legendary and/or enchantment cards from among the milled cards into your hand.',
            milled.filter(
              card =>
                game.whereIs(card)?.name === 'graveyard' &&
                (def(card.name).legendary || def(card.name).types.includes('enchantment')),
            ),
            0,
            milled.length,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
              }
              const source = game.perm(ctx.source);
              if (!cards.length && source) {
                game.putCounters(source, '+1/+1', 1);
              }
            },
          );
        }),
      ),
      { when: (_game, permanent, event) => event.perm === permanent },
    ),
  );
  defineCard('Peer Past the Veil', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
          game.draw(ctx.ctrl, cardTypes(game, ctx.ctrl));
        }),
      ),
    ),
  );
  room(
    'Restricted Office // Lecture Hall',
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [],
          // All at once, so each creature's power as it last existed counts the others still beside it.
          fn(game =>
            game.destroyAll(game.battlefield.filter((other: any) => game.isCreature(other) && game.power(other) >= 3)),
          ),
        ),
      ),
    cardDef =>
      boost(
        cardDef,
        (_game, source, permanent) => permanent !== source && permanent.ctrl === source.ctrl && { kws: ['hexproof'] },
      ),
  );
  defineCard('Rite of the Moth', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n')[0],
        [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card && game.take(card)) {
            game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
          }
        }),
      ),
    ),
  );
  defineCard('Shroudstomper', cardDef =>
    entersOrAttacks(cardDef, {
      ...scripted(rest(row(cardDef, 'enters or attacks'))),
      text: row(cardDef, 'enters or attacks'),
    }),
  );
  defineCard('Skullsnap Nuisance', cardDef => eerie(cardDef));
  defineCard('The Swarmweaver', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        (sub(game, permanent, 'Insect') || sub(game, permanent, 'Spider')) &&
        delirium(game, source.ctrl) && { p: 1, t: 1, kws: ['deathtouch'] },
    ),
  );
  defineCard("Victor, Valgavoth's Seneschal", cardDef =>
    eerie(
      cardDef,
      makeMode(
        '',
        [],
        fn((game, ctx) => {
          // How many times this ability of this permanent has resolved this turn.
          game.victor ??= {};
          game.victor[ctx.source!] ??= { turn: 0, n: 0 };
          const seen = game.victor[ctx.source!];
          if (seen.turn !== game.turn) {
            Object.assign(seen, { turn: game.turn, n: 0 });
          }
          seen.n += 1;
          if (seen.n === 1) {
            game.exec(effectsOf('Surveil 2.')[0], ctx);
          } else if (seen.n === 2) {
            game.discard(1 - ctx.ctrl, 1);
          } else if (seen.n === 3) {
            game.pickCards(
              ctx.ctrl,
              'Put a creature card from a graveyard onto the battlefield under your control.',
              game.players.flatMap((player: any) =>
                player.graveyard.filter((card: any) => def(card.name).types.includes('creature')),
              ),
              1,
              1,
              ([card]: any[]) => {
                if (card && game.take(card)) {
                  game.enter(card, ctx.ctrl);
                }
              },
            );
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Attack-in-the-Box', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.may(ctx.ctrl, `Have ${game.label(source)} get +4/+0 and sacrifice it at the next end step?`, () => {
            eot(source, { p: 4 });
            game.later(ctx.ctrl, cardDef.name, `Sacrifice ${cardDef.name}.`, () => {
              if (game.here(source)) {
                game.sacrifice(source);
              }
            });
          });
        }),
      ),
    ),
  );
  defineCard('Ghost Vacuum', cardDef => {
    // The compiled first ability forgets what it exiled, so it is written again here.
    const first = row(cardDef, 'Exile target card');
    cardDef.activated = cardDef.activated.filter(entry => entry.text !== first);
    ability(
      cardDef,
      first,
      { tap: true },
      makeMode(
        rest(first),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const source = game.perm(ctx.source);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          // Kept as the object it is in exile, so a card that leaves exile and comes back is not counted (CR 400.7).
          const ref = game.ref(card);
          if (source && ref) {
            (source.held ??= []).push(ref);
          }
        }),
      ),
    );
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      {
        mana: '{6}',
        tap: true,
        extra: {
          can: (game, permanent) => game.canSacrifice(permanent),
          pay: (game, permanent, _playerIndex, paid, next) => {
            paid.held = permanent.held ?? [];
            game.leave(permanent, 'graveyard');
            next();
          },
        },
      },
      makeMode(
        after(text).replace(/ Activate only.*$/, ''),
        [],
        fn((game, ctx) => {
          // The flying counter gives flying through the keywordCounters mechanic, which this card's text switches on.
          game.enable(cardDef);
          const back = (ctx.paid?.held ?? []).filter(
            (ref: any) => def(ref.card.name).types.includes('creature') && game.same(ref) && game.take(ref.card),
          );
          game.enterAll(
            back.map(({ card }: any) => ({
              card,
              ctrl: ctx.ctrl,
              counters: { flying: 1 },
              perma: [{ add: ['Spirit'], base: [1, 1] }],
            })),
          );
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Keys to the House', cardDef => {
    const text = row(cardDef, 'door');
    ability(
      cardDef,
      text,
      { mana: '{3}', tap: true, sac: true },
      turnKey(after(text).replace(/ Activate only.*$/, '')),
      {
        sorcery: true,
      },
    );
  });
  defineCard('Malevolent Chandelier', cardDef => {
    const text = row(cardDef, '{2}:');
    ability(
      cardDef,
      text,
      { mana: '{2}' },
      makeMode(
        rest(text).replace(/ Activate only.*$/, ''),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'bottom');
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Saw', cardDef =>
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a permanent. If you do, draw a card.',
            mine(game, ctx.ctrl, x => x !== ctx.ev.perm && x.id !== ctx.source && game.canSacrifice(x)),
            0,
            1,
            ([x]: any[]) => {
              if (x && game.sacrifice(x)) {
                game.draw(ctx.ctrl, 1);
              }
            },
          ),
        ),
      ),
    ),
  );
  for (const name of [
    'Abandoned Campground',
    'Bleeding Woods',
    'Etched Cornfield',
    'Lakeside Shack',
    'Murky Sewer',
    'Neglected Manor',
    'Peculiar Lighthouse',
    'Raucous Carnival',
    'Razortrap Gorge',
    'Strangled Cemetery',
  ]) {
    defineCard(name, cardDef => {
      hooks(cardDef).entering = (game, permanent) => {
        if (!game.players.some((player: any) => player.life <= 13) && !game.has(permanent.ctrl, 'landsUntapped')) {
          permanent.tapped = true;
        }
      };
    });
  }
  for (const name of ['Blazemire Verge', 'Floodfarm Verge', 'Gloomlake Verge', 'Hushwood Verge', 'Thornspire Verge']) {
    defineCard(name, cardDef => {
      const [, color, first, second] = row(cardDef, 'Activate only').match(/Add \{(\w)\}.* an? (\w+) or an? (\w+)\./)!;
      grantsMana(
        cardDef,
        [color],
        (game, source, permanent) =>
          permanent === source && mine(game, source.ctrl, x => sub(game, x, first) || sub(game, x, second)).length > 0,
      );
    });
  }
  defineCard("Valgavoth's Lair", cardDef => {
    cardDef.entersTapped = true;
    cardDef.mana.push({ colors: ['chosen'] });
    noteAsEnters(cardDef, 'Choose a color.', () => ANY);
  });

  // ------------------------------------------------------------------ survival

  // Survival: "At the beginning of your second main phase, if this creature is tapped, ...". The condition is checked
  // again as the ability resolves, on the creature as it last existed if it has left the battlefield by then.
  const lastSeen = new WeakMap<G, Map<string, any>>();
  const survivor = (game: G, ctx: Ctx) => game.perm(ctx.source) ?? lastSeen.get(game)?.get(ctx.source);
  // What a Survival line does once its condition holds, as its own sentence.
  const survives = (cardDef: CardDef) => {
    const line = row(cardDef, 'Survival');
    const effect = line.slice(line.indexOf('tapped, ') + 8);
    return effect[0].toUpperCase() + effect.slice(1);
  };
  const survival = (cardDef: CardDef, targets: TargetSpec[], effects: Effect[], once = false) =>
    trig(
      cardDef,
      'main2',
      makeMode(
        row(cardDef, 'Survival'),
        targets,
        fn((game, ctx) => {
          if (survivor(game, ctx)?.tapped) {
            game.run(effects, ctx);
          }
        }),
      ),
      {
        when: (game, self, event) => {
          const { main1 = 0, main2 = 0 } = game.turnLog.steps;
          if (event.player !== self.ctrl || main1 + main2 !== 2 || !self.tapped) {
            return false;
          }
          // "This ability triggers only once": once for this object, even if it then does nothing as it resolves.
          if (once && self.used.survival) {
            return false;
          }
          if (once) {
            self.used.survival = 1;
          }
          if (!lastSeen.has(game)) {
            lastSeen.set(game, new Map());
          }
          lastSeen.get(game)!.set(self.id, self);
          return true;
        },
      },
    );
  const survivalScript = (cardDef: CardDef, once = false) => {
    const mode = scripted(survives(cardDef));
    survival(cardDef, mode.targets, mode.effects, once);
  };
  // A keyword counter gives its keyword through the keywordCounters mechanic, which a card switches on only when
  // its text names such a counter outright ("a flying counter"); this switches it on for the cards that list them.
  // Acrobatic Cheerleader's text names a flying counter, so its definition stands for any card that names one.
  const keywordCountersOn = (game: G) => game.enable(def('Acrobatic Cheerleader'));

  defineCard('Acrobatic Cheerleader', cardDef =>
    survival(cardDef, [], [{ op: 'counters', t: 'self', kind: 'flying', n: 1 }], true),
  );
  defineCard('Glimmer Seeker', cardDef =>
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          if (mine(game, ctx.ctrl, x => game.isCreature(x) && sub(game, x, 'Glimmer')).length) {
            game.draw(ctx.ctrl, 1);
          } else {
            game.run(effectsOf('Create a 1/1 white Glimmer enchantment creature token.'), ctx);
          }
        }),
      ],
    ),
  );
  defineCard('Reluctant Role Model', cardDef => {
    const kinds = ['flying', 'lifelink', '+1/+1'];
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.choose(
            ctx.ctrl,
            'Choose the counter to put on it.',
            kinds.map(kind => ({ id: kind, label: `a ${kind} counter` })),
            1,
            1,
            ([kind]: string[]) => {
              keywordCountersOn(game);
              game.putCounters(self, kind, 1, false, ctx.ctrl);
            },
          );
        }),
      ],
    );
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          keywordCountersOn(game);
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters as Record<string, number>)) {
            if (n > 0) {
              game.putCounters(target, kind, n, false, ctx.ctrl);
            }
          }
        }),
      ),
      { when: (_game, self, event) => event.perm.ctrl === self.ctrl && hasCounter(event.perm) },
    );
  });
  defineCard('Savior of the Small', cardDef => survivalScript(cardDef));
  defineCard('Veteran Survivor', cardDef => {
    const mode = scripted(survives(cardDef));
    survival(cardDef, mode.targets, [
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card) {
          return;
        }
        game.run(mode.effects, ctx);
        const self = game.perm(ctx.source);
        if (self) {
          (self.held ??= []).push(card);
        }
      }),
    ]);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        (source.held ?? []).filter((card: any) => game.players[card.owner].exile.includes(card)).length >= 3 && {
          p: 3,
          t: 3,
          kws: ['hexproof'],
        },
    );
  });
  defineCard('Cynical Loner', cardDef =>
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Search your library for a card and put it into your graveyard?', () =>
            searchRevealed(
              game,
              ctx.ctrl,
              'a card to put into your graveyard',
              () => true,
              card => game.bury(card),
            ),
          ),
        ),
      ],
    ),
  );
  defineCard('Cautious Survivor', cardDef => survivalScript(cardDef));
  defineCard('Shrewd Storyteller', cardDef => survivalScript(cardDef));
  defineCard('House Cartographer', cardDef =>
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const { library } = game.players[ctx.ctrl];
          const where = library.findIndex((card: any) => isLand(def(card.name)));
          const revealed = library.splice(0, where < 0 ? library.length : where + 1);
          game.event(`${game.pname(ctx.ctrl)} reveals ${names(revealed)}.`);
          const land = where < 0 ? undefined : revealed.pop();
          if (land) {
            game.players[ctx.ctrl].hand.push(land);
          }
          game.bottomRandom(ctx.ctrl, revealed);
        }),
      ],
    ),
  );
  // What an Aura put onto the battlefield without being cast could enchant (CR 303.4f); it is not targeted.
  const hostsFor = (game: G, card: any, playerIndex: number) =>
    game.battlefield.filter((permanent: any) => game.matches(def(card.name).enchant, permanent, playerIndex));
  defineCard('Kona, Rescue Beastie', cardDef =>
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a permanent card from your hand onto the battlefield.',
            // An Aura with nothing it could enchant would stay in the hand, so it is not offered.
            game.players[ctx.ctrl].hand.filter(
              (card: any) =>
                isPermanent(def(card.name)) && (!def(card.name).enchant || hostsFor(game, card, ctx.ctrl).length),
            ),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              if (!def(card.name).enchant) {
                if (game.take(card)) {
                  game.enter(card, ctx.ctrl);
                }
                return;
              }
              game.pickPerms(
                ctx.ctrl,
                `Choose what ${card.name} enters attached to.`,
                hostsFor(game, card, ctx.ctrl),
                1,
                1,
                ([host]: any[]) => {
                  if (host && game.take(card)) {
                    game.enter(card, ctx.ctrl, { attachTo: host.id });
                  }
                },
              );
            },
          ),
        ),
      ],
    ),
  );
  defineCard('Rip, Spawn Hunter', cardDef =>
    survival(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const { library } = game.players[ctx.ctrl];
          const revealed = library.splice(0, Math.max(0, game.power(survivor(game, ctx))));
          game.event(`${game.pname(ctx.ctrl)} reveals ${names(revealed)}.`);
          const fits = (card: any) => {
            const { types, subtypes } = def(card.name);
            return types.includes('creature') || subtypes.includes('Vehicle');
          };
          const taken: any[] = [];
          // The cards are taken one at a time, so that no two of them have the same power.
          const next = () => {
            const powers = taken.map(card => cardPower(game, card));
            const open = revealed.filter((card: any) => fits(card) && !powers.includes(cardPower(game, card)));
            game.pickCards(
              ctx.ctrl,
              'You may put a creature or Vehicle card with a power none of the cards you took has into your hand.',
              open,
              0,
              1,
              ([card]: any[]) => {
                if (card) {
                  taken.push(card);
                  revealed.splice(revealed.indexOf(card), 1);
                  game.players[ctx.ctrl].hand.push(card);
                  next();
                  return;
                }
                game.bottomRandom(ctx.ctrl, revealed);
              },
            );
          };
          next();
        }),
      ],
    ),
  );
  defineCard('Rootwise Survivor', cardDef =>
    survival(
      cardDef,
      [battlefield('land you control', { optional: true })],
      [
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!land) {
            return;
          }
          game.putCounters(land, '+1/+1', 3, false, ctx.ctrl);
          land.perma = [...(land.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature', 'Elemental'], base: [0, 0] }];
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            { h: { boost: (_game: G, _source: any, permanent: any) => permanent === land && { kws: ['haste'] } } },
            untilStep(game, 'untap', ctx.ctrl),
          );
        }),
      ],
    ),
  );

  // ------------------------------------------------------------------ manifest dread

  const dread = fn((game, ctx) => manifestDread(game, ctx.ctrl));
  // Manifest dread, then do something with the face-down creature.
  const dreadThen = (then: (game: G, ctx: Ctx, permanent: any) => void) =>
    fn((game, ctx) =>
      manifestDread(game, ctx.ctrl, permanent => {
        if (permanent && game.here(permanent)) {
          then(game, ctx, permanent);
        }
      }),
    );
  const onDread = (cardDef: CardDef, on: string, has = 'manifest dread', extra: Parameters<typeof trig>[3] = {}) =>
    trig(cardDef, on, makeMode(row(cardDef, has), [], dread), extra);
  // "When this Equipment enters, manifest dread, then attach this Equipment to that creature."
  const dreadEquipment = (cardDef: CardDef) =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'manifest dread'),
        [],
        dreadThen((game, ctx, permanent) => {
          const equipment = game.perm(ctx.source);
          if (!equipment) {
            return;
          }
          game.attach(equipment, permanent, true);
          game.event(`${game.label(equipment)} is attached to ${game.label(permanent)}.`);
        }),
      ),
    );
  // Who is turning a permanent face up when that is not its controller, for "whenever you turn a permanent face up".
  let turningUp: number | undefined;

  defineCard('Unsettling Twins', cardDef => onDread(cardDef, 'etb'));
  defineCard('Defiant Survivor', cardDef => survival(cardDef, [], [dread]));
  defineCard('Unwanted Remake', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const { ctrl } = target;
          game.destroy(target);
          manifestDread(game, ctrl);
        }),
      ),
    ),
  );
  defineCard('Abhorrent Oculus', cardDef => {
    cardDef.addCost = exileFromGraveyard(6);
    onDread(cardDef, 'upkeep', 'manifest dread', { when: (_game, self, event) => event.player !== self.ctrl });
  });
  for (const name of ['Cursed Windbreaker', "Killer's Mask", 'Conductive Machete']) {
    defineCard(name, dreadEquipment);
  }
  defineCard('Dissection Tools', cardDef => {
    dreadEquipment(cardDef);
    const line = row(cardDef, 'Equip—');
    ability(
      cardDef,
      line,
      { extra: sacOne('a creature', (game, x) => game.isCreature(x)) },
      makeMode('Attach to target creature you control.', [battlefield('creature you control')], { op: 'attach', t: 0 }),
      { sorcery: true, kind: 'equip' },
    );
  });
  defineCard('Fear of Impostors', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'counter'),
        scripted('Counter target spell.').targets,
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          game.exec({ op: 'counter', t: 0 }, ctx);
          manifestDread(game, item.ctrl);
        }),
      ),
    ),
  );
  defineCard('Paranormal Analyst', cardDef =>
    trig(
      cardDef,
      'manifestDread',
      makeMode(
        row(cardDef, 'manifest dread'),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Put a card you put into your graveyard this way into your hand.',
            ctx.ev.cards.filter((card: any) => game.players[card.owner].graveyard.includes(card)),
            1,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Stay Hidden, Stay Silent', cardDef => {
    const host = (game: G, ctx: Ctx) => game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'tap enchanted'),
        [],
        fn((game, ctx) => {
          const enchanted = host(game, ctx);
          if (enchanted) {
            game.tap(enchanted);
          }
        }),
      ),
    );
    hooks(cardDef).noUntap = (_game, source, permanent) => permanent.id === source.attached;
    const line = row(cardDef, 'Shuffle');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const enchanted = host(game, ctx);
          if (enchanted) {
            const { owner } = enchanted.card;
            game.leave(enchanted, 'top');
            game.shuffle(game.players[owner].library);
          }
          manifestDread(game, ctx.ctrl);
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Twist Reality', cardDef =>
    spell(cardDef, scripted('Counter target spell.'), makeMode(row(cardDef, '• Manifest').slice(2), [], dread)),
  );
  defineCard('Unable to Scream', cardDef => {
    hooks(cardDef).entering = (game, source) => {
      const enchanted = game.perm(source.attached);
      if (enchanted) {
        blankWhile(enchanted, source);
      }
    };
    // What the creature is goes through the `types` hook, which the engine reads for types and base power and
    // toughness; the `boost` hook only adds to them.
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent.id === source.attached && { add: ['artifact', 'creature', 'Toy'], base: [0, 2] as [number, number] };
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && isFaceDown(permanent) && { kws: ["can't be turned face up"] },
    );
  });
  room('Underwater Tunnel // Slimy Aquarium', done, (cardDef, door, half) =>
    onUnlock(
      cardDef,
      door,
      makeMode(
        row(half, 'unlock'),
        [],
        dreadThen((game, ctx, permanent) => game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Unnerving Grasp', cardDef => {
    const bounce = scripted("Return up to one target nonland permanent to its owner's hand.");
    spell(cardDef, makeMode(clean(cardDef), bounce.targets, ...bounce.effects, dread));
  });
  defineCard('Innocuous Rat', cardDef => onDread(cardDef, 'dies'));
  defineCard('Bashful Beastie', cardDef => onDread(cardDef, 'dies'));
  room(
    'Ticket Booth // Tunnel of Hate',
    (cardDef, door, half) => onUnlock(cardDef, door, makeMode(row(half, 'unlock'), [], dread)),
    (cardDef, _door, half) => {
      const line = row(half, 'you attack');
      trig(cardDef, 'attackAny', { ...scripted(rest(line)), text: line });
    },
  );
  defineCard('Turn Inside Out', cardDef => {
    const pump = scripted('Target creature gets +3/+0 until end of turn.');
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        pump.targets,
        ...pump.effects,
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const line = row(cardDef, 'When it dies');
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'dies',
            [makeMode(line.slice(line.indexOf('When it dies')), [], dread)],
            {
              test: (event: any) => event.perm === target,
            },
          );
        }),
      ),
    );
  });
  defineCard('Break Down the Door', cardDef =>
    spell(
      cardDef,
      scripted('Exile target artifact.'),
      scripted('Exile target enchantment.'),
      makeMode(row(cardDef, '• Manifest').slice(2), [], dread),
    ),
  );
  defineCard('Cryptid Inspector', cardDef => {
    const mode = makeMode(row(cardDef, 'face up'), [], { op: 'counters', t: 'self', kind: '+1/+1', n: 1 });
    trig(cardDef, 'enters', mode, {
      when: (_game, self, event) => event.perm.ctrl === self.ctrl && isFaceDown(event.perm),
    });
    trig(cardDef, 'turnedUp', mode, { when: (_game, self, event) => event.perm.ctrl === self.ctrl });
  });
  defineCard('Hauntwoods Shrieker', cardDef => {
    onDread(cardDef, 'attacks');
    const line = row(cardDef, 'Reveal');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        line,
        [pickOf('face-down permanent', (_game, x) => isFaceDown(x))],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target || !isFaceDown(target)) {
            return;
          }
          const real = hiddenDef(target);
          game.event(`${game.pname(ctx.ctrl)} reveals ${game.label(target)}: it is ${real.name}.`);
          if (!real.types.includes('creature')) {
            return;
          }
          game.may(ctx.ctrl, `Turn ${real.name} face up?`, () => {
            turningUp = ctx.ctrl;
            try {
              turnUp(game, target);
            } finally {
              turningUp = undefined;
            }
          });
        }),
      ),
    );
  });
  defineCard('Manifest Dread', cardDef => spell(cardDef, makeMode(clean(cardDef), [], dread)));
  room('Moldering Gym // Weight Room', done, (cardDef, door, half) =>
    onUnlock(
      cardDef,
      door,
      makeMode(
        row(half, 'unlock'),
        [],
        dreadThen((game, ctx, permanent) => game.putCounters(permanent, '+1/+1', 3, false, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Threats Around Every Corner', cardDef => {
    onDread(cardDef, 'etb');
    trig(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'face-down'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a basic land card',
            found => found.basic && isLand(found),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
          ),
        ),
      ),
      { when: (_game, self, event) => event.perm.ctrl === self.ctrl && isFaceDown(event.perm) },
    );
  });
  defineCard('Under the Skin', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replaceAll('\n', ' '),
        [],
        fn((game, ctx) =>
          manifestDread(game, ctx.ctrl, () =>
            game.pickCards(
              ctx.ctrl,
              'You may return a permanent card from your graveyard to your hand.',
              game.players[ctx.ctrl].graveyard.filter((card: any) => isPermanent(def(card.name))),
              0,
              1,
              (cards: any[]) => {
                for (const card of cards) {
                  game.move(card, 'hand');
                }
              },
            ),
          ),
        ),
      ),
    ),
  );
  defineCard("Valgavoth's Onslaught", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const n = ctx.x ?? 0;
          const made: any[] = [];
          const again = (left: number) => {
            if (left <= 0) {
              for (const permanent of made) {
                if (game.here(permanent)) {
                  game.putCounters(permanent, '+1/+1', n, false, ctx.ctrl);
                }
              }
              return;
            }
            manifestDread(game, ctx.ctrl, permanent => {
              if (permanent) {
                made.push(permanent);
              }
              again(left - 1);
            });
          };
          again(n);
        }),
      ),
    ),
  );
  defineCard('Disturbing Mirth', cardDef =>
    onDread(cardDef, 'sacrificed', 'When you sacrifice', { when: (_game, self, event) => event.perm === self }),
  );
  defineCard('Growing Dread', cardDef => {
    onDread(cardDef, 'etb');
    trig(
      cardDef,
      'turnedUp',
      makeMode(
        row(cardDef, 'face up'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            game.putCounters(ctx.ev.perm, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
      { when: (_game, self, event) => (turningUp ?? event.player) === self.ctrl },
    );
  });
  defineCard('Found Footage', cardDef => flag(cardDef, 'seeFaceDown'));

  // ------------------------------------------------------------------ the other Overlords

  const overlord = (name: string, effect?: string) =>
    defineCard(name, cardDef => {
      const line = row(cardDef, 'Whenever');
      const mode = { ...scripted(effect ?? rest(line)), text: line };
      trig(cardDef, 'etb', mode);
      trig(cardDef, 'attacks', mode);
      const [, n, cost] = row(cardDef, 'Impending').match(/Impending (\d+)\D*(\{.*\})/)!;
      impending(cardDef, +n, cost);
    });
  // An Overlord whose effect is the rest of its own "Whenever" line. One that is also another set's card may have been
  // finished already by that set (see misc.ts), and is left as it is then.
  const overlordOf = (name: string) => !def(name).supported && overlord(name);
  overlord('Overlord of the Floodpits', 'Draw two cards, then discard a card.');
  overlord('Overlord of the Boilerbilges', '~ deals 4 damage to any target.');
  namedToken('Everywhere', {
    typeLine: 'Land — Plains Island Swamp Mountain Forest',
    types: ['land'],
    subtypes: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'],
    mana: ANY.map(color => ({ colors: [color] })),
  });
  defineCard('Overlord of the Hauntwoods', cardDef => {
    const mode = makeMode(
      row(cardDef, 'Whenever'),
      [],
      // Through the token effect, so that effects that change how many tokens are made apply.
      { op: 'token', n: 1, tapped: true, token: 'Everywhere' },
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    const [, n, cost] = row(cardDef, 'Impending').match(/Impending (\d+)\D*(\{.*\})/)!;
    impending(cardDef, +n, cost);
  });
  // ------------------------------------------------------------------ retried on the second pass

  // "This permanent becomes a 0/0 <type> creature in addition to its other types" for as long as it stays.
  const becomes = (permanent: any, extra: Partial<Boost>) => {
    permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], ...extra }];
  };
  const startingLife = 20; // every format the engine plays starts at 20 life

  defineCard('Possessed Goat', cardDef => {
    const line = row(cardDef, 'Discard');
    ability(
      cardDef,
      line,
      { mana: '{3}', extra: discardCost(1) },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 3, false, ctx.ctrl);
          becomes(self, { colors: [...new Set([...game.colorsOf(self), 'B'])], add: ['Demon'] });
        }),
      ),
      {
        // "Activate only once": ever, for this object. The engine marks each ability by its number as it is
        // activated, and this is the Goat's first.
        only: (_game, permanent) => ('a0' in permanent.used ? 'That ability can be activated only once.' : null),
      },
    );
  });
  defineCard('Unidentified Hovership', cardDef => {
    withCrew(cardDef, 1);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'exile'),
        [pickOf('creature with toughness 5 or less', (game, x) => game.isCreature(x) && game.toughness(x) <= 5, true)],
        { op: 'exile', t: 0 },
      ),
    );
    // Each player who owns a card exiled with it manifests dread, one after another.
    trig(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves'),
        [],
        fn((game, ctx) => {
          const owners: number[] = [...new Set<number>((ctx.ev.perm.held ?? []).map((card: any) => card.owner))];
          const next = (i: number) => {
            if (i < owners.length) {
              manifestDread(game, owners[i], () => next(i + 1));
            }
          };
          next(0);
        }),
      ),
      { when: (_game, self, event) => event.perm === self },
    );
  });
  defineCard('Fear of Falling', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [pickOf('creature defending player controls', (game, x, ctrl) => game.isCreature(x) && x.ctrl !== ctrl)],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                boost: (_game: G, _source: any, permanent: any) => permanent === target && { p: -2, lose: ['flying'] },
              },
            },
            untilStep(game, 'untap', ctx.ctrl),
          );
        }),
      ),
    ),
  );
  defineCard("Marina Vendrell's Grimoire", cardDef => {
    flag(cardDef, 'noMaxHand');
    flag(cardDef, 'noLifeLoss');
    trig(
      cardDef,
      'gainLife',
      makeMode(
        row(cardDef, 'gain life'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.ev.n)),
      ),
    );
    trig(
      cardDef,
      'loseLife',
      makeMode(
        row(cardDef, 'lose life'),
        [],
        fn((game, ctx) => game.exec({ op: 'discard', n: ctx.ev.n }, ctx)),
        fn((game, ctx) => {
          if (!game.players[ctx.ctrl].hand.length) {
            game.win(1 - ctx.ctrl, `${game.pname(ctx.ctrl)} has no cards in hand.`);
          }
        }),
      ),
    );
  });
  // "Another target creature you control": the creature whose ability it is is not offered.
  const anotherOfYours = (): TargetSpec => ({
    zone: 'bf',
    desc: 'another creature you control',
    pick: (game: G, ctrl: number, source?: string) =>
      creatures(game, ctrl)
        .filter((x: any) => x.id !== source)
        .map((x: any) => x.id),
  });
  defineCard('Silent Hallcreeper', cardDef => {
    cardDef.keywords.push("can't be blocked");
    const lines = clean(cardDef).split('\n');
    const head = lines.find(line => line.startsWith('Whenever'))!;
    const bullets = lines.filter(line => line.startsWith('• ')).map(line => line.slice(2));
    const copy = makeMode(
      bullets[2],
      [anotherOfYours()],
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        const target = game.perm(ctx.targets[0]);
        if (self && target && target !== self) {
          game.becomeCopy(self, target);
        }
      }),
    );
    const grow = makeMode(bullets[0], [], { op: 'counters', t: 'self', kind: '+1/+1', n: 2 });
    const modes = [grow, scripted(bullets[1]), copy].map((mode, i) => ({
      ...mode,
      text: `${head} ${bullets[i]}`,
      ...notChosen(`hallcreeper${i}`),
    }));
    trig(cardDef, 'combatDamage', modes, {
      when: (_game, self, event) => event.perm === self && event.player !== undefined,
    });
  });
  defineCard('Stalked Researcher', cardDef =>
    eerie(
      cardDef,
      makeMode(
        '',
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { kws: ["can attack as though it didn't have defender"] });
          }
        }),
      ),
    ),
  );
  defineCard("Let's Play a Game", cardDef => {
    const bullets = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const modes = [
      makeMode(
        bullets[0],
        [],
        fn((game, ctx) => {
          for (const x of creatures(game, 1 - ctx.ctrl)) {
            eot(x, { p: -1, t: -1 });
          }
        }),
      ),
      makeMode(bullets[1], [], { op: 'discard', n: 2, each: 'opp' }),
      makeMode(bullets[2], [], { op: 'life', n: -3, each: 'opp' }, { op: 'life', n: 3 }),
    ];
    spell(
      cardDef,
      ...combos(modes, 1, 3).map(mode =>
        mode.chosen!.length > 1 ? { ...mode, ok: (game: G, _self: any, ctrl: number) => delirium(game, ctrl) } : mode,
      ),
    );
  });
  defineCard('Popular Egotist', cardDef => {
    const line = row(cardDef, 'Sacrifice another');
    ability(
      cardDef,
      line,
      {
        mana: '{1}{B}',
        extra: sacOne(
          'another creature or enchantment',
          (game, x, permanent) => x !== permanent && (game.isCreature(x) || game.hasType(x, 'enchantment')),
        ),
      },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          eot(self, { kws: ['indestructible'] });
          game.tap(self);
        }),
      ),
    );
  });
  defineCard('Sawblade Skinripper', cardDef => {
    const sacrificed = (game: G, playerIndex: number) => game.players[playerIndex].stats.sacrificed ?? 0;
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          const n = sacrificed(game, ctx.ctrl);
          if (n > 0) {
            game.exec({ op: 'damage', t: 0, n }, ctx);
          }
        }),
      ),
      { when: (game, self, event) => event.player === self.ctrl && sacrificed(game, self.ctrl) > 0 },
    );
  });
  defineCard('Fear of Burning Alive', cardDef =>
    trig(
      cardDef,
      'noncombatDamage',
      makeMode(
        row(cardDef, 'Delirium'),
        [
          {
            zone: 'bf',
            desc: 'creature that player controls',
            pick: (game: G, _ctrl: number, _source?: string, event?: any) =>
              game.battlefield.filter((x: any) => game.isCreature(x) && x.ctrl === event?.player).map((x: any) => x.id),
          },
        ],
        // It deals the damage even if it has left the battlefield by then, as it last existed.
        fn((game, ctx) => {
          if (delirium(game, ctx.ctrl)) {
            game.exec({ op: 'damage', t: 0, n: ctx.ev.n }, ctx);
          }
        }),
      ),
      {
        when: (game, self, event) =>
          event.ctrl === self.ctrl &&
          event.player !== undefined &&
          event.player !== self.ctrl &&
          delirium(game, self.ctrl),
      },
    ),
  );
  defineCard('Fear of Missing Out', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Delirium'),
        [battlefield('creature')],
        fn((game, ctx) => {
          if (!delirium(game, ctx.ctrl)) {
            return;
          }
          const target = game.perm(ctx.targets[0]);
          if (target) {
            game.untap(target);
          }
          game.addSteps([...COMBAT_STEPS]);
        }),
      ),
      {
        when: (game, self, event) =>
          event.perm === self &&
          game.turnLog.attacks.filter((entry: any) => entry.perm === self.id).length === 1 &&
          delirium(game, self.ctrl),
      },
    ),
  );
  defineCard('Creeping Peeper', cardDef =>
    cardDef.mana.push({
      colors: ['U'],
      only: (tags: string[]) =>
        (tags.includes('spell') && tags.includes('enchantment')) ||
        tags.includes('kind:unlock') ||
        tags.includes('kind:turnFaceUp'),
    }),
  );
  defineCard('Twitching Doll', cardDef => {
    cardDef.mana.push({ colors: ANY });
    hooks(cardDef).manaMade = (game, source, event) => {
      if (event.perm === source) {
        game.putCounters(source, 'nest', 1, false, source.ctrl);
      }
      return undefined;
    };
    const line = row(cardDef, 'Sacrifice');
    const spider = scripted('Create a 2/2 green Spider creature token with reach.').effects[0];
    ability(
      cardDef,
      line,
      {
        tap: true,
        // The sacrifice, done here so that the counters on it as it last existed are remembered.
        extra: {
          can: () => true,
          pay: (game: G, permanent: any, _playerIndex: number, paid: any, next: () => void) => {
            paid.counters = Object.values(permanent.counters as Record<string, number>).reduce((sum, n) => sum + n, 0);
            game.sacrifice(permanent);
            next();
          },
        },
      },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          if (ctx.paid?.counters) {
            game.exec({ ...spider, n: ctx.paid.counters }, ctx);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Haunted Screen', cardDef => {
    const life = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      life,
      { tap: true, extra: lifeCost(1) },
      makeMode(life, [], { op: 'mana', out: [['G', 'U', 'R']] }),
      { mana: true },
    );
    const grow = row(cardDef, 'seven');
    // "Activate only once": ever for this object, not once each turn, so it reads the mark the engine leaves under
    // the ability's number.
    const mark = `a${cardDef.activated.length}`;
    ability(
      cardDef,
      grow,
      { mana: '{7}' },
      makeMode(
        grow,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 7, false, ctx.ctrl);
          becomes(self, { add: ['creature', 'Spirit'], base: [0, 0] });
        }),
      ),
      { only: (_game, permanent) => (mark in permanent.used ? 'That ability can be activated only once.' : null) },
    );
  });
  defineCard('The Jolly Balloon Man', cardDef => {
    const line = row(cardDef, 'Balloon');
    ability(
      cardDef,
      line,
      { mana: '{1}', tap: true },
      makeMode(
        line,
        [battlefield('another creature you control')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target || target.id === ctx.source) {
            return;
          }
          const copied = def(target.face ?? target.as ?? target.card.name);
          game.copyToken(
            target,
            ctx.ctrl,
            {
              except: {
                // "It's a 1/1" overrides power and toughness that an ability of the copied card defines.
                power: 1,
                toughness: 1,
                cda: undefined,
                ...(copied.h?.base && { h: { ...copied.h, base: undefined } }),
                colors: [...new Set([...copied.colors, 'R'])],
                also: { types: ['creature'], subtypes: ['Balloon'], keywords: ['flying', 'haste'] },
              },
            },
            (token: any) =>
              game.later(ctx.ctrl, cardDef.name, 'Sacrifice the Balloon token.', () => {
                if (game.here(token)) {
                  game.sacrifice(token);
                }
              }),
          );
        }),
      ),
      { sorcery: true },
    );
  });
  // ------------------------------------------------------------------ Leylines, and some Rooms and Glimmers

  const leyline = (name: string, finish: (cardDef: CardDef) => void) =>
    defineCard(name, cardDef => {
      flag(cardDef, 'opening');
      finish(cardDef);
    });
  leyline('Leyline of Hope', cardDef => {
    hooks(cardDef).lifeGain = (_game, source, playerIndex, n) => (playerIndex === source.ctrl ? n + 1 : n);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.players[source.ctrl].life >= startingLife + 7 && { p: 2, t: 2 },
    );
  });
  leyline('Leyline of Transformation', cardDef => {
    // The creature types among the loaded creature cards and tokens, without the artifact, enchantment and land
    // types some of them also have, which are not creature types (CR 205.3m).
    const other = new Set(
      'Aura Blood Clue Equipment Food Map Room Saga Treasure Vehicle Plains Island Swamp Mountain Forest'.split(' '),
    );
    const types = () =>
      [
        ...new Set(
          [...Object.values(CARDS), ...Object.values(TOKENS)]
            .filter(each => each.types.includes('creature') && !each.subtypes.includes('//'))
            .flatMap(each => each.subtypes)
            .filter(type => /^[A-Z]/.test(type) && !other.has(type)),
        ),
      ].sort();
    noteAsEnters(cardDef, 'Choose a creature type.', types);
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && !!source.note && game.isCreature(permanent) && { add: [source.note] };
    hooks(cardDef).cardSubs = (_game, source, held, owner) =>
      owner === source.ctrl && !!source.note && held.types.includes('creature') && [source.note];
  });
  leyline('Leyline of the Void', cardDef => {
    // A token is not a card, so it still dies.
    hooks(cardDef).graveyard = (_game, source, card, permanent) =>
      card.owner !== source.ctrl && !permanent?.token ? 'exile' : undefined;
  });
  leyline('Leyline of Resonance', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            game.copySpell(ctx.ev.item, ctx.ctrl);
          }
        }),
      ),
      {
        when: (game, self, event) => {
          const { item, player } = event;
          if (player !== self.ctrl || !item?.card) {
            return false;
          }
          const { types } = game.spellDef(item);
          if (!types.includes('instant') && !types.includes('sorcery')) {
            return false;
          }
          const chosen = new Set(item.targets.filter(Boolean));
          const [only] = [...chosen];
          const target = chosen.size === 1 ? game.perm(only) : undefined;
          return !!target && target.ctrl === self.ctrl && game.isCreature(target);
        },
      },
    ),
  );
  room(
    'Dazzling Theater // Prop Room',
    cardDef => {
      hooks(cardDef).convoke = (_game, source, playerIndex, spellDef) =>
        playerIndex === source.ctrl && spellDef.types.includes('creature');
    },
    cardDef =>
      boost(
        cardDef,
        (game, source, permanent) =>
          permanent.ctrl === source.ctrl &&
          game.isCreature(permanent) && { kws: ["untap during each other player's untap step"] },
      ),
  );
  defineCard('Inquisitive Glimmer', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.types.includes('enchantment') ? -1 : 0;
    hooks(cardDef).abilityTax = (_game, source, playerIndex, _holder, activated) =>
      playerIndex === source.ctrl && activated.kind === 'unlock' ? -1 : 0;
  });
  room(
    'Smoky Lounge // Misty Salon',
    (cardDef, _door, half) =>
      trig(
        cardDef,
        'main1',
        makeMode(row(half, 'first main phase'), [], {
          op: 'mana',
          out: [['R'], ['R']],
          only: (tags: string[]) => (tags.includes('spell') && tags.includes('Room')) || tags.includes('kind:unlock'),
        }),
      ),
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [],
          fn((game, ctx) => {
            const size = openDoors(game, ctx.ctrl).length;
            // Through the token effect, so that effects that change how many tokens are made apply.
            const token = tokenName('Spirit', size, size, ['U'], ['Spirit'], false, ['flying']);
            game.exec({ op: 'token', n: 1, token }, ctx);
          }),
        ),
      ),
  );
  // ------------------------------------------------------------------ more cards finished on the second pass

  defineCard("Duskmourn's Domination", cardDef => {
    hooks(cardDef).control = (_game, source, permanent) => (permanent.id === source.attached ? source.ctrl : undefined);
    hooks(cardDef).entering = (game, source) => {
      const enchanted = game.perm(source.attached);
      if (enchanted) {
        blankWhile(enchanted, source);
      }
    };
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { p: -3 });
  });
  defineCard('Doomsday Excruciator', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'if it was cast'),
        [],
        fn(game => {
          for (const player of game.players) {
            game.exileFaceDown(player.library.slice(0, Math.max(0, player.library.length - 6)), []);
          }
        }),
      ),
      // A copy of the spell that was put on the stack without being cast enters with no caster.
      { when: (_game, self, event) => event.perm === self && self.cast?.by !== undefined },
    ),
  );
  defineCard('Hedge Shredder', cardDef => {
    withCrew(cardDef, 1);
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Mill two cards?', () => mill(game, ctx.ctrl, 2))),
      ),
    );
    const landsMilled = (event: any) =>
      event.records
        .filter((record: any) => record.from === 'library' && isLand(def(record.card.name)))
        .map((record: any) => record.card);
    trig(
      cardDef,
      'toGraveyard',
      makeMode(
        row(cardDef, 'land cards'),
        [],
        fn((game, ctx) => {
          const back = landsMilled(ctx.ev).filter(
            (card: any) => game.players[card.owner].graveyard.includes(card) && game.take(card),
          );
          game.enterAll(back.map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })));
        }),
      ),
      { when: (_game, self, event) => event.player === self.ctrl && landsMilled(event).length > 0 },
    );
  });
  defineCard('Patchwork Beastie', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && !delirium(game, source.ctrl) && { kws: ["can't attack or block"] },
    );
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Mill a card?', () => mill(game, ctx.ctrl, 1))),
      ),
    );
  });
  room(
    'Walk-In Closet // Forgotten Cellar',
    cardDef => {
      hooks(cardDef).permit = (game, source, playerIndex) => {
        if (playerIndex !== source.ctrl) {
          return [];
        }
        const { graveyard } = game.players[playerIndex];
        return graveyard
          .filter((card: any) => isLand(def(card.name)))
          .map((card: any) => ({ c: card, zone: graveyard, landOnly: true }));
      };
    },
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [],
          fn((game, ctx) =>
            game.addRule(
              ctx.ctrl,
              half.name,
              {
                h: {
                  permit: (inner: G, source: any, playerIndex: number) => {
                    if (playerIndex !== source.ctrl) {
                      return [];
                    }
                    const { graveyard } = inner.players[playerIndex];
                    return graveyard
                      .filter((card: any) => !isLand(def(card.name)))
                      .map((card: any) => ({ c: card, zone: graveyard, spellOnly: true }));
                  },
                  // A token is not a card, so it still dies.
                  graveyard: (_inner: G, source: any, card: any, permanent: any) =>
                    card.owner === source.ctrl && !permanent?.token ? 'exile' : undefined,
                },
              },
              thisTurn(game),
            ),
          ),
        ),
      ),
  );
  room(
    'Roaring Furnace // Steaming Sauna',
    (cardDef, door, half) =>
      onUnlock(
        cardDef,
        door,
        makeMode(
          row(half, 'unlock'),
          [battlefield('creature an opponent controls')],
          fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: game.players[ctx.ctrl].hand.length }, ctx)),
        ),
      ),
    done,
  );
  defineCard('Undead Sprinter', cardDef => {
    // Creatures that died this turn: every death counts for both players, and Zombies under their controller.
    const nonZombieDied = (game: G) =>
      (game.players[0].stats.died ?? 0) -
      game.players.reduce((sum: number, player: any) => sum + (player.stats['died:Zombie'] ?? 0), 0);
    // "If you do" is a cast with this card's own permission, not one another effect gave: 1 as the permission is
    // used, 2 once that cast is made, and anything else for any other cast of the card.
    const sprinted = new WeakMap<object, number>();
    cardDef.gyCast = { while: game => nonZombieDied(game) > 0, onUse: (_game, card) => sprinted.set(card, 1) };
    hooks(cardDef).onCast = (_game, item) => sprinted.set(item.card, sprinted.get(item.card) === 1 ? 2 : 0);
    hooks(cardDef).entering = (game, permanent) => {
      if (sprinted.get(permanent.card) === 2 && permanent.cast?.by !== undefined) {
        game.putCounters(permanent, '+1/+1', 1, false, permanent.ctrl);
      }
      sprinted.delete(permanent.card);
    };
  });
  defineCard('Overgrown Zealot', cardDef => {
    const line = row(cardDef, 'two mana');
    ability(
      cardDef,
      line,
      { tap: true },
      ANY.map(color => ({
        ...makeMode(line, [], {
          op: 'mana',
          out: [[color], [color]],
          only: (tags: string[]) => tags.includes('kind:turnFaceUp'),
        }),
        name: `{${color}}{${color}}`,
      })),
      { mana: true },
    );
  });
  defineCard('Valgavoth, Terror Eater', cardDef => {
    // The cards exiled with it, each as the object it became in exile, so one that has left exile is forgotten.
    hooks(cardDef).graveyard = (game, source, card, permanent, burial) => {
      if (card.owner === source.ctrl || burial?.ctrl === source.ctrl || permanent?.token) {
        return undefined;
      }
      burial?.after?.push(gone => {
        const ref = game.ref(gone);
        if (ref?.zone === 'exile') {
          (source.devoured ??= []).push(ref);
        }
      });
      return 'exile';
    };
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active !== playerIndex
        ? []
        : (source.devoured ?? [])
            .filter((ref: any) => game.same(ref))
            .map((ref: any) => {
              const zone = game.players[ref.card.owner].exile;
              const found = def(ref.card.name);
              return isLand(found)
                ? { c: ref.card, zone, landOnly: true }
                : { c: ref.card, zone, spellOnly: true, free: true, add: lifeCost(found.mv) };
            });
  });
  defineCard('Oblivious Bookworm', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Draw a card?', () => {
            game.draw(ctx.ctrl, 1);
            const hidden =
              game.turnLog.entered.some((entry: any) => entry.player === ctx.ctrl && entry.face === FACE_DOWN) ||
              game.turnLog.turnedUp.some((entry: any) => entry.player === ctx.ctrl);
            if (!hidden) {
              game.exec({ op: 'discard', n: 1 }, ctx);
            }
          }),
        ),
      ),
      { when: (_game, self, event) => event.player === self.ctrl },
    ),
  );
  defineCard('The Tale of Tamiyo', cardDef => {
    const [early, last] = clean(cardDef)
      .split('\n')
      .filter(line => line.includes(' — '))
      .map(line => line.slice(line.indexOf(' — ') + 3));
    trig(
      cardDef,
      'chapter',
      makeMode(
        early,
        [],
        fn((game, ctx) => {
          // Two milled cards that share a card type draw a card and mill again, until they do not.
          for (;;) {
            const milled = mill(game, ctx.ctrl, 2);
            if (milled.length < 2) {
              return;
            }
            const [first, second] = milled.map((card: any) => def(card.name).types);
            if (!first.some((type: string) => second.includes(type))) {
              return;
            }
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      { chapters: [1, 2, 3] },
    );
    const fits = (found: CardDef) =>
      found.types.includes('instant') ||
      found.types.includes('sorcery') ||
      (found.types.includes('planeswalker') && found.subtypes.includes('Tamiyo'));
    trig(
      cardDef,
      'chapter',
      {
        ...makeMode(
          last,
          [graveyardTarget('instant, sorcery, or Tamiyo planeswalker card in your graveyard', fits, true, true)],
          fn((game, ctx) => {
            const cards = ctx.targets.map((id: string | null) => game.gyCard(id)).filter(Boolean);
            for (const card of cards) {
              game.move(card, 'exile');
            }
            // Each copy is cast paying its costs.
            if (cards.length) {
              game.castAmong(ctx.ctrl, cards, { copy: true, pay: true });
            }
          }),
        ),
        // "Any number": a slot for every card that could be chosen.
        slots: 'candidates',
      },
      { chapters: [4] },
    );
  });
  defineCard('Untimely Malfunction', cardDef => {
    const [artifact, redirect, blockers] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(1).trim());
    cardDef.modes = [
      makeMode(artifact, [battlefield('artifact')], { op: 'destroy', t: 0 }),
      makeMode(redirect, [singleTarget()], retargetFx()),
      makeMode(
        blockers,
        [
          { ...battlefield('creature'), group: 'two' },
          { ...battlefield('creature', { optional: true }), group: 'two' },
        ],
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            eot(permanent, { kws: ["can't block"] });
          }
        }),
      ),
    ];
  });
  defineCard('Nowhere to Run', cardDef => {
    const theirs = (game: G, source: any, permanent: any) =>
      permanent.ctrl !== source.ctrl && game.isCreature(permanent);
    hooks(cardDef).ignoreHexproof = (game, source, _chooser, permanent) => theirs(game, source, permanent);
    hooks(cardDef).noWard = theirs;
  });
  // Niko's Shards, read from its reminder text, and its ability that turns them into copies of an exiled creature.
  defineCard('Niko, Light of Hope', cardDef => {
    const shardText = cardDef.text.match(/"([^"]+)"/)![1];
    namedToken('Shard', {
      types: ['enchantment'],
      subtypes: ['Shard'],
      typeLine: 'Token Enchantment — Shard',
      text: shardText,
      activated: [
        {
          cost: { mana: parseCost(shardText.slice(0, shardText.indexOf(','))), sac: true },
          text: shardText,
          modes: [makeMode(after(shardText), [], { op: 'scry', n: 1 }, { op: 'draw', n: 1 })],
        },
      ],
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'Shard tokens')),
        [],
        fn((game, ctx) => game.createTokens(ctx.ctrl, [{ name: 'Shard', n: 2 }])),
      ),
    );
    const line = row(cardDef, 'Exile target');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        after(line),
        [battlefield('nonlegendary creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          exileUntilEnd(game, ctx, [permanent], `Return ${permanent.card.name} to the battlefield.`);
          const until = untilStep(game, 'end');
          for (const shard of mine(game, ctx.ctrl, (other: any) => game.subtypes(other).includes('Shard'))) {
            game.becomeCopy(shard, permanent, { until });
          }
        }),
      ),
    );
  });
  defineCard('Marvin, Murderous Mimic', cardDef => {
    // By the name each one's definition is kept under, which for a token is not its name.
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent === source
        ? {
            names: [
              ...new Set<string>(
                mine(
                  game,
                  source.ctrl,
                  (other: any) => game.isCreature(other) && game.nameOf(other) !== game.nameOf(source),
                ).map((other: any) => other.face ?? other.as ?? other.card.name),
              ),
            ],
          }
        : undefined;
  });

  // ------------------------------------------------------------------ alternative costs from any zone

  // "You may pay <cost> rather than pay the mana cost": the cost, read from the card's own line.
  const ratherThan = (line: string) => {
    const [, cost] = line.match(/pay ((?:\{[^}]+\})+) rather than/)!;
    return { cost: parseCost(cost), text: cost };
  };
  overlordOf('Overlord of the Mistmoors');
  leyline('Leyline of Mutation', cardDef => {
    const alt = ratherThan(row(cardDef, 'rather than'));
    hooks(cardDef).altCost = () => [alt];
  });
  room(
    'Charred Foyer // Warped Space',
    (cardDef, _door, half) =>
      trig(cardDef, 'upkeep', makeMode(row(half, 'upkeep'), [], { op: 'impulse', n: 1, until: 'turn' })),
    (cardDef, _door, half) => {
      const alt = ratherThan(row(half, 'rather than'));
      // Once each turn, for a spell cast from exile under whatever permission allows it.
      hooks(cardDef).altCost = (game, source, _playerIndex, _spellDef, from) =>
        from === 'exile' && source.used.altCost !== game.turn
          ? [
              {
                ...alt,
                onUse: (inner: G) => {
                  source.used.altCost = inner.turn;
                },
              },
            ]
          : [];
    },
  );

  // ------------------------------------------------------------------ hand size

  defineCard('Winter, Misanthropic Guide', cardDef => {
    // "Each opponent's maximum hand size is equal to seven minus the number of those card types."
    hooks(cardDef).handSize = (game, source, playerIndex) =>
      playerIndex !== source.ctrl && delirium(game, source.ctrl) ? -cardTypes(game, source.ctrl) : 0;
  });

  // ------------------------------------------------------------------ blocking requirements and enchant player

  defineCard('Toby, Beastie Befriender', cardDef => {
    const beast = tokenName('Beast', 4, 4, ['W'], ['Beast'], false, ["can't attack or block alone"]);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, beast)),
      ),
    );
    const tokens = (game: G, playerIndex: number) =>
      mine(game, playerIndex, permanent => permanent.token && game.isCreature(permanent)).length;
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        tokens(game, source.ctrl) >= 4 && { kws: ['flying'] },
    );
  });
  defineCard('Grievous Wound', cardDef => {
    cardDef.enchantPlayer = 'any';
    hooks(cardDef).lifeGain = (game, source, playerIndex, n) => (game.enchantedPlayer(source) === playerIndex ? 0 : n);
    trig(
      cardDef,
      'damage',
      makeMode(
        rest(row(cardDef, 'is dealt damage')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const victim = self ? game.enchantedPlayer(self) : ctx.ev?.player;
          if (victim === undefined) {
            return;
          }
          game.life(victim, -Math.ceil(game.players[victim].life / 2));
        }),
      ),
      {
        // Damage dealt at one time, from any number of sources, is one event for it (CR 120.3).
        when: (game, self, event) => {
          if (event.player === undefined || event.player !== game.enchantedPlayer(self)) {
            return false;
          }
          if (self.woundBatch === event.damageBatch) {
            return false;
          }
          self.woundBatch = event.damageBatch;
          return true;
        },
      },
    );
  });

  defineCard('The Mindskinner', cardDef => {
    cardDef.keywords.push("can't be blocked");
    // The damage is prevented (CR 615), so nothing is milled when damage cannot be prevented.
    hooks(cardDef).damage = (game, source, event) => {
      const theirs = event.player !== undefined && event.player !== source.ctrl;
      if (event.ctrl !== source.ctrl || !theirs || event.unpreventable || event.n <= 0) {
        return event.n;
      }
      mill(game, event.player, event.n);
      return 0;
    };
  });
  defineCard('The Rollercrusher Ride', cardDef => {
    // ponytail: replacement effects apply in battlefield order (see Zones.hit), not in the order the affected player
    // would choose (CR 616.1).
    hooks(cardDef).damage = (game, source, event) =>
      event.ctrl === source.ctrl && !event.combat && delirium(game, source.ctrl) ? event.n * 2 : event.n;
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          // The permanent that entered keeps the X it was cast with after it has left.
          const x = ctx.ev?.perm?.cast?.x ?? 0;
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            const target = game.perm(id);
            if (target) {
              game.damagePerm(target, x, self ? game.kws(self) : new Set(), ctx.ctrl, game.dealer(ctx));
            }
          }
        }),
      ),
      // "Up to X target creatures": as many slots as the X it was cast with.
      slots: (_game: G, _self: any, _ctrl: number, event: any) => event?.perm?.cast?.x ?? 0,
    });
  });
}

export const dsk: SetPlugin = {
  code: 'dsk',
  name: 'Duskmourn: House of Horror',
  requires: ['standard'],
  data: false,
  mechanics: [crew, keywordCounters],
  cards: finishCards,
};
