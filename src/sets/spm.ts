// The hand-written cards of this set and the plugin that describes it. See kit.ts for the shared pieces.
import type { Activated, CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { BASIC_LANDS, blank, def, parseCost, quotedDef, TOKENS } from '../cards.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { GRANTED, grantedAbilities } from '../mechanics/grantedAbilities.ts';
import { mayhem, mayhemPaid, withMayhem } from '../mechanics/mayhem.ts';
import { suspect, suspectIt } from '../mechanics/suspect.ts';
import { givesWebSlinging, webSlinging, webSlung, withWebSlinging } from '../mechanics/webSlinging.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  becomesLine,
  blankWhile,
  boost,
  both,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  drawUpTo,
  effectsOf,
  endOfTurn,
  eot,
  exileUntilEnd,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lookAtHand,
  lostControl,
  make,
  makeMode,
  maxHandSize,
  mine,
  names,
  OPP,
  onStack,
  scripted,
  search,
  show,
  spell,
  tapN,
  targetPerms,
  thisTurn,
  trig,
  untilStep,
  xSlots,
  zoneAb,
} from './kit.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|Vehicle|Saga|token|permanent|spell)\b/gi,
        '~',
      );
  // One line of a card's text by its position, so the wording comes from the downloaded data.
  const lineOf = (cardDef: CardDef, index: number) => {
    const found = clean(cardDef).split('\n')[index];
    if (found === undefined) throw new Error(`${cardDef.name}: no line ${index}`);
    return found;
  };
  // The first run of mana symbols in a line: an ability's mana cost, or a keyword's cost.
  const manaIn = (line: string) => {
    const found = line.match(/(?:\{[^}T]+\})+/);
    if (!found) throw new Error(`no mana cost in "${line}"`);
    return found[0];
  };
  // The effect that makes the token a line describes.
  const tokenOf = (line: string) => {
    const found = line.match(/create (?:an?|two|three) .*? creature tokens?(?: with (?:reach|flying))?/i);
    if (!found) throw new Error(`no token in "${line}"`);
    return effectsOf(`C${found[0].slice(1)}.`)[0];
  };
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  // A hand-written list of permanents to target, with the usual protection of an opponent's hexproof permanents.
  const pickOf = (desc: string, test: (game: G, permanent: any, ctrl: number) => boolean, optional = false) =>
    ({
      zone: 'bf',
      desc,
      optional,
      pick: (game: G, ctrl: number) =>
        game.battlefield
          .filter(
            (permanent: any) =>
              test(game, permanent, ctrl) && (permanent.ctrl === ctrl || !game.kws(permanent).has('hexproof')),
          )
          .map((permanent: any) => permanent.id),
    }) as TargetSpec;
  // CR 700.9: a creature is modified if it has a counter on it, is equipped, or is enchanted by an Aura its
  // controller controls.
  const modified = (game: G, permanent: any) =>
    game.isCreature(permanent) &&
    (hasCounter(permanent) ||
      game.battlefield.some(
        (other: any) =>
          other.attached === permanent.id &&
          (sub(game, other, 'Equipment') || (sub(game, other, 'Aura') && other.ctrl === permanent.ctrl)),
      ));
  const playerOf = (target: string | null | undefined) => (target ? +target[1] : undefined);
  // CR 701.50: the creature's controller draws a card, then discards a card, and a nonland discard puts a +1/+1
  // counter on the creature.
  const connive = (game: G, permanent: any) => {
    if (!permanent) return;
    const who: number = permanent.ctrl;
    game.draw(who, 1);
    game.pickCards(who, 'Connive: discard a card.', game.players[who].hand, 1, 1, ([card]: any[]) => {
      if (!card) return;
      game.discardCards(who, [card]);
      if (!isLand(def(card.name)) && game.here(permanent)) game.putCounters(permanent, '+1/+1', 1);
    });
  };
  // Looks at the top n cards, takes up to `max` that pass the test, and puts the rest on the bottom at random.
  const dig = (
    game: G,
    playerIndex: number,
    n: number,
    max: number,
    test: (cardDef: CardDef) => boolean,
    take: (card: any) => void,
  ) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) return;
    const fits = top.filter((card: any) => test(def(card.name)));
    const finish = (cards: any[]) => {
      for (const card of cards) {
        top.splice(top.indexOf(card), 1);
        game.event(`${player.name} reveals and takes ${card.name}.`);
        take(card);
      }
      game.bottomRandom(playerIndex, top);
    };
    if (!fits.length) {
      show(game, playerIndex, `You look at ${names(top)}. They go on the bottom of your library.`, () => finish([]));
      return;
    }
    game.pickCards(
      playerIndex,
      `You look at ${names(top)}. Choose up to ${max} to take; the rest go on the bottom of your library in a random order.`,
      fits,
      0,
      max,
      finish,
    );
  };
  // A second ability that triggers from the first one's resolution and takes its own targets then.
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        kws: ctx.kws,
        trig: { on: 'fn', modes: [mode] },
      },
      game.perm(ctx.source),
    );
  // The mana value of a spell on the stack, which counts the X that was chosen for it.
  const spellMv = (event: any): number =>
    event.d.mv + (event.item.x ?? 0) * (event.d.manaCost.match(/\{X\}/g)?.length ?? 0);
  const bigSpell = (_game: G, self: any, event: any) => event.player === self.ctrl && spellMv(event) >= 4;
  const webSlinger = (cardDef: CardDef) => withWebSlinging(cardDef, manaIn(lineOf(cardDef, 0)));
  const mayhemCard = (cardDef: CardDef) =>
    withMayhem(
      cardDef,
      manaIn(
        clean(cardDef)
          .split('\n')
          .find(line => /^Mayhem/.test(line))!,
      ),
    );
  // Subtypes that are not creature types, which a creature keeps when an effect sets its creature types.
  const NOT_CREATURE_TYPES = ['Equipment', 'Vehicle', 'Food', 'Treasure', 'Clue', 'Aura', 'Saga', 'Infinity', 'Stone'];
  const typesAs = (game: G, permanent: any, type: string) => [
    ...game.subtypes(permanent).filter((name: string) => NOT_CREATURE_TYPES.includes(name)),
    type,
  ];
  // The power of a creature card that is not on the battlefield, which an ability of the card may define.
  const cardPower = (game: G, card: any): number => {
    const cardDef = def(card.name);
    const stand = { card, ctrl: card.owner, counters: {}, mods: [] };
    if (cardDef.cda === 'artifactCreatures') {
      return creatures(game, card.owner).filter((creature: any) => game.hasType(creature, 'artifact')).length;
    }
    return cardDef.h?.base?.(game, stand)[0] ?? cardDef.power ?? 0;
  };
  const combatHit =
    (test: (game: G, self: any, dealer: any) => boolean) =>
    (game: G, self: any, event: any): boolean =>
      !!event.perm && test(game, self, event.perm);
  const leavesSelf = (_game: G, self: any, event: any) => event.perm === self;
  // A cost paid by returning a tapped creature you control to its owner's hand.
  const returnTapped: NonNullable<Activated['cost']['extra']> = {
    can: (game, _permanent, playerIndex) =>
      mine(game, playerIndex, other => other.tapped && game.isCreature(other)).length > 0,
    pay: (game, _permanent, playerIndex, _paid, next) =>
      game.pickPerms(
        playerIndex,
        "Choose a tapped creature you control to return to its owner's hand.",
        mine(game, playerIndex, other => other.tapped && game.isCreature(other)),
        1,
        1,
        ([creature]: any[]) => {
          // Nothing left to return means the mana payment took it: the cost is unpaid and nothing happens.
          if (!creature) return;
          game.leave(creature, 'hand');
          next();
        },
      ),
  };

  // ------------------------------------------------------------------ white

  defineCard('Arachne, Psionic Weaver', cardDef => {
    webSlinger(cardDef);
    // Every card type but creature may be named, whether or not a spell can have it.
    const TYPES = ['artifact', 'battle', 'enchantment', 'instant', 'kindred', 'land', 'planeswalker', 'sorcery'];
    const choose = (game: G, ctrl: number, then: (type: string) => void) =>
      lookAtHand(game, ctrl, () =>
        game.choose(
          ctrl,
          'Choose a card type other than creature. Spells of that type cost {1} more to cast.',
          TYPES.map(type => ({ id: type, label: type })),
          1,
          1,
          ([type]: string[]) => then(type),
        ),
      );
    // CR 614.12: asked however she comes to enter, and the answer is in place before anything sees her enter.
    hooks(cardDef).asEnters = (game, ctrl, enter) => choose(game, ctrl, type => enter({ note: type }));
    hooks(cardDef).tax = (_game, source, _playerIndex, spellDef) => (spellDef.types.includes(source.note) ? 1 : 0);
  });
  defineCard('Friendly Neighborhood', cardDef => {
    const text = lineOf(cardDef, 2).match(/"(.+)"/)![1];
    GRANTED.set(cardDef.name, [
      {
        cost: { mana: parseCost(manaIn(text)), tap: true },
        sorcery: true,
        text,
        modes: [
          makeMode(
            text,
            [battlefield('creature')],
            fn((game, ctx) => {
              const creature = game.perm(ctx.targets[0]);
              const n = creatures(game, ctx.ctrl).length;
              if (creature) eot(creature, { p: n, t: n });
            }),
          ),
        ],
      },
    ]);
  });
  defineCard('Amazing Spider-Man', cardDef =>
    givesWebSlinging(cardDef, manaIn(lineOf(cardDef, 1)), spellDef => spellDef.legendary && spellDef.colors.length > 0),
  );
  defineCard('Peter Parker // Amazing Spider-Man', () => {});
  defineCard('Rent Is Due', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const fail = () => {
            if (source && game.here(source)) game.sacrifice(source);
          };
          const able = mine(
            game,
            ctx.ctrl,
            permanent => !permanent.tapped && (game.isCreature(permanent) || sub(game, permanent, 'Treasure')),
          );
          if (able.length < 2) {
            fail();
            return;
          }
          game.may(
            ctx.ctrl,
            `${ctx.name}: tap two untapped creatures and/or Treasures you control to draw a card? Otherwise it is sacrificed.`,
            () =>
              game.pickPerms(ctx.ctrl, 'Choose two permanents to tap.', able, 2, 2, (permanents: any[]) => {
                for (const permanent of permanents) game.tap(permanent);
                game.draw(ctx.ctrl, 1);
              }),
            fail,
          );
        }),
      ),
    ),
  );
  defineCard('Silver Sable, Mercenary Leader', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [
          pickOf(
            'a modified creature you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && modified(game, permanent),
          ),
        ],
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['lifelink'] },
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  defineCard('Amazing Acrobatics', cardDef => {
    const counter = scripted(lineOf(cardDef, 1).slice(2));
    const tap = makeMode(
      lineOf(cardDef, 2).slice(2),
      [battlefield('creature'), battlefield('creature', { optional: true })],
      { op: 'tap', t: 0 },
      { op: 'tap', t: 1 },
    );
    spell(cardDef, counter, tap, both(counter, tap));
    // The two creatures are different ones, whichever mode they were chosen for.
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      return new Set(chosen).size === chosen.length ? null : 'The same creature cannot be chosen twice.';
    };
  });
  defineCard('Impostor Syndrome', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => game.copyToken(ctx.ev.perm, ctx.ctrl, { nonLegend: true })),
      ),
      {
        when: combatHit((game, self, dealer) => dealer.ctrl === self.ctrl && !dealer.token && game.isCreature(dealer)),
      },
    ),
  );
  defineCard('Lady Octopus, Inspired Inventor', cardDef => {
    trig(cardDef, 'draw', makeMode(lineOf(cardDef, 0), [], { op: 'counters', t: 'self', kind: 'ingenuity', n: 1 }), {
      when: (game, self, event) => event.player === self.ctrl && game.players[self.ctrl].stats.drawn <= 2,
    });
    ability(
      cardDef,
      lineOf(cardDef, 1),
      {
        tap: true,
        // Nothing more is paid; this remembers her, so the counters are read from her even if she has left.
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            paid.self = permanent;
            next();
          },
        },
      },
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const most = ctx.paid.self.counters.ingenuity ?? 0;
          game.pickCards(
            ctx.ctrl,
            `You may cast an artifact spell with mana value ${most} or less from your hand without paying its mana cost.`,
            game.players[ctx.ctrl].hand.filter((card: any) => {
              const cardDefOf = def(card.name);
              return cardDefOf.types.includes('artifact') && cardDefOf.mv <= most;
            }),
            0,
            1,
            ([card]: any[]) => {
              if (card) game.castFree(ctx.ctrl, card);
            },
          );
        }),
      ),
    );
  });
  defineCard('Madame Web, Clairvoyant', cardDef => {
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { library } = game.players[playerIndex];
      const [card] = library;
      const top = card && def(card.name);
      return top && !isLand(top) && (top.subtypes.includes('Spider') || !top.types.includes('creature'))
        ? [{ c: card, zone: library, spellOnly: true }]
        : [];
    };
    trig(
      cardDef,
      'attackAny',
      makeMode(
        lineOf(cardDef, 2),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, `${ctx.name}: mill a card?`, () => game.exec({ op: 'mill', n: 1 }, ctx))),
      ),
    );
  });
  defineCard('Mysterio, Master of Illusion', cardDef => {
    const token = tokenOf(lineOf(cardDef, 0));
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, permanent => !permanent.token && sub(game, permanent, 'Villain')).length;
          make(game, ctx, token, n);
          const source = game.perm(ctx.source);
          const made = ctx.made ?? [];
          // The tokens are exiled as he leaves; if he has left already, nothing will exile them.
          if (!source) return;
          (source.onLeave ??= []).push(() => {
            for (const illusion of made) if (game.here(illusion)) game.leave(illusion, 'exile');
          });
        }),
      ),
    );
  });
  defineCard('Secret Identity', cardDef => {
    const become = (index: number, type: string, base: [number, number], kws: string[]) => {
      const [name, text] = lineOf(cardDef, index).slice(2).split(' — ');
      return {
        ...makeMode(
          text,
          [battlefield('creature you control')],
          fn((game, ctx) => {
            const creature = game.perm(ctx.targets[0]);
            if (creature) eot(creature, { subs: typesAs(game, creature, type), base, kws });
          }),
        ),
        name,
      };
    };
    spell(cardDef, become(1, 'Citizen', [1, 1], ['hexproof']), become(2, 'Hero', [3, 4], ['flying', 'vigilance']));
  });
  defineCard('Spider-Man No More', cardDef => {
    // The Aura's static effect starts as it enters.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (!host) return;
      const change = { p: 0, t: 0, kws: ['defender'], subs: typesAs(game, host, 'Citizen'), base: [1, 1] };
      blankWhile(host, source);
      host.perma = [...(host.perma ?? []), change];
      (source.onLeave ??= []).push(() => {
        host.perma = host.perma.filter((entry: any) => entry !== change);
      });
    };
  });
  defineCard('Spider-Sense', cardDef => {
    webSlinger(cardDef);
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 1),
        [
          onStack('an instant spell, a sorcery spell or a triggered ability', (item: any) =>
            item.kind === 'spell'
              ? /instant|sorcery/.test(def(item.face ?? item.card.name).types.join())
              : !/ ability$/.test(item.name),
          ),
        ],
        { op: 'counter', t: 0 },
      ),
    );
  });

  // ------------------------------------------------------------------ black

  defineCard('Agent Venom', cardDef =>
    trig(cardDef, 'otherCreatureDies', makeMode(lineOf(cardDef, 2), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }), {
      when: (_game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && !event.perm.token,
    }),
  );
  defineCard('Behold the Sinister Six!', cardDef => {
    const slot = () =>
      graveyardTarget('a creature card in your graveyard', other => other.types.includes('creature'), true, true);
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 0),
        [slot(), slot(), slot(), slot(), slot(), slot()],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const card = game.gyCard(id);
            if (card && game.take(card)) game.enter(card, ctx.ctrl);
          }
        }),
      ),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      const different = new Set(chosen.map(id => game.gyCard(id)?.name)).size === chosen.length;
      return different ? null : 'The creature cards must have different names.';
    };
  });
  defineCard('Black Cat, Cunning Thief', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [OPP],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) return;
          const owner = game.players[who];
          const top = owner.library.splice(0, 9);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose two to exile; you may play them for as long as they stay exiled.`,
            top,
            2,
            2,
            (cards: any[]) => {
              for (const card of cards) {
                top.splice(top.indexOf(card), 1);
                owner.exile.push(card);
                // Face down: only the player who may play them sees what they are.
                game.hidden.set(card, [ctx.ctrl]);
                game.grant(card, { by: ctx.ctrl, zone: 'exile', any: true });
              }
              game.event(`${game.pname(ctx.ctrl)} exiles ${cards.length} card(s) from ${owner.name}'s library.`);
              game.bottomRandom(who, top);
            },
          );
        }),
      ),
    ),
  );
  defineCard('The Death of Gwen Stacy', cardDef => {
    cardDef.saga = 3;
    const chapter = (index: number) => lineOf(cardDef, index).split(' — ')[1];
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(2),
        [],
        fn(game => {
          const order = [game.active, 1 - game.active];
          const chosen: any[] = [];
          const finish = () => {
            order.forEach((who, i) => {
              if (chosen[i]) game.discardCards(who, [chosen[i]]);
            });
            order.forEach((who, i) => {
              if (!chosen[i]) game.life(who, -3);
            });
          };
          const ask = (i: number) => {
            if (i === order.length) {
              finish();
              return;
            }
            game.pickCards(
              order[i],
              'You may discard a card. If you do not, you lose 3 life.',
              game.players[order[i]].hand,
              0,
              1,
              ([card]: any[]) => {
                chosen[i] = card;
                game.queue.unshift(() => ask(i + 1));
              },
            );
          };
          ask(0);
        }),
      ),
      { chapters: [2] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(3),
        [
          { zone: 'player', optional: true, group: 'players' },
          { zone: 'player', optional: true, group: 'players' },
        ],
        fn((game, ctx) => {
          for (const who of new Set(ctx.targets.map(playerOf))) {
            if (who === undefined) continue;
            const player = game.players[who as number];
            player.exile.push(...player.graveyard.splice(0));
            game.event(`${player.name}'s graveyard is exiled.`);
          }
        }),
      ),
      { chapters: [3] },
    );
  });
  defineCard('Venom, Lethal Protector', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const others = creatures(game, ctx.ctrl).filter(
            (creature: any) => creature.id !== ctx.source && game.canSacrifice(creature),
          );
          if (!others.length) return;
          game.may(ctx.ctrl, `${ctx.name}: sacrifice another creature?`, () =>
            game.pickPerms(ctx.ctrl, 'Choose a creature to sacrifice.', others, 1, 1, ([creature]: any[]) => {
              const most = game.defOf(creature).mv;
              if (!game.sacrifice(creature)) return;
              game.draw(ctx.ctrl, most);
              game.pickCards(
                ctx.ctrl,
                `You may put a permanent card with mana value ${most} or less from your hand onto the battlefield.`,
                game.players[ctx.ctrl].hand.filter((card: any) => {
                  const cardDefOf = def(card.name);
                  return isPermanent(cardDefOf) && cardDefOf.mv <= most;
                }),
                0,
                1,
                ([card]: any[]) => {
                  if (card && game.take(card)) game.enter(card, ctx.ctrl);
                },
              );
            }),
          );
        }),
      ),
    ),
  );
  defineCard('Eddie Brock // Venom, Lethal Protector', () => {});
  defineCard('Morlun, Devourer of Spiders', cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, '+1/+1', permanent.cast?.x ?? 0);
    // X is read from the permanent the trigger came from, which remembers how it was cast.
    cardDef.triggers = [];
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 2),
        [OPP],
        fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: ctx.ev.perm.cast?.x ?? 0 }, ctx)),
      ),
    );
  });
  defineCard('Parker Luck', cardDef => {
    // With two players the two targets are the two players, each if it can be targeted.
    const seat = (index: number): TargetSpec => ({
      zone: 'player',
      desc: `player P${index}`,
      pick: (game, ctrl) => game.candidates({ zone: 'player' }, ctrl).filter((id: string) => id === `P${index}`),
    });
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineOf(cardDef, 0),
        [seat(0), seat(1)],
        fn((game, ctx) => {
          const seats = ctx.targets.map(playerOf).filter((who: any) => who !== undefined) as number[];
          const shown = seats.map(who => game.players[who].library[0]);
          seats.forEach((who, i) => {
            if (shown[i]) game.event(`${game.pname(who)} reveals ${shown[i].name}.`);
          });
          seats.forEach((who, i) => {
            const other = shown[seats.length - 1 - i];
            if (seats.length === 2 && other) game.life(who, -def(other.name).mv);
          });
          seats.forEach((_who, i) => {
            if (shown[i]) game.move(shown[i], 'hand');
          });
        }),
      ),
    );
  });
  defineCard('Prison Break', mayhemCard);
  defineCard("Sandman's Quicksand", cardDef => {
    mayhemCard(cardDef);
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          for (const creature of game.battlefield) {
            if (game.isCreature(creature) && !(mayhemPaid(ctx) && creature.ctrl === ctx.ctrl)) {
              eot(creature, { p: -2, t: -2 });
            }
          }
        }),
      ),
    );
  });
  defineCard('Scorpion, Seething Striker', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineOf(cardDef, 1),
        [battlefield('creature you control')],
        fn((game, ctx) => connive(game, game.perm(ctx.targets[0]))),
      ),
      { when: (game, self, event) => event.player === self.ctrl && !!game.players[self.ctrl].stats.died },
    ),
  );
  defineCard('The Soul Stone', cardDef => {
    ability(
      cardDef,
      lineOf(cardDef, 2),
      {
        mana: manaIn(lineOf(cardDef, 2)),
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => creatures(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose a creature you control to exile.',
              creatures(game, playerIndex),
              1,
              1,
              ([creature]: any[]) => {
                if (!creature) return;
                game.leave(creature, 'exile');
                next();
              },
            ),
        },
      },
      makeMode(
        lineOf(cardDef, 2),
        [],
        fn((game, ctx) => {
          const stone = game.perm(ctx.source);
          if (stone) stone.note = 'harnessed';
        }),
      ),
    );
    trig(
      cardDef,
      'upkeep',
      makeMode(
        lineOf(cardDef, 3),
        [graveyardTarget('a creature card in your graveyard', other => other.types.includes('creature'))],
        { op: 'reanimate', t: 0 },
      ),
      { when: (_game, self, event) => event.player === self.ctrl && self.note === 'harnessed' },
    );
  });
  defineCard('Spider-Man Noir', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const attacker = ctx.ev.perm;
          if (game.here(attacker)) game.putCounters(attacker, '+1/+1', 1);
          const n = Object.values(attacker.counters as Record<string, number>).reduce((sum, count) => sum + count, 0);
          game.exec({ op: 'surveil', n }, ctx);
        }),
      ),
      {
        when: (game, self, event) => event.perm.ctrl === self.ctrl && game.combat?.attackers.length === 1,
      },
    ),
  );
  defineCard("Venom's Hunger", cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Villain')).length ? 2 : 0;
  });
  defineCard('Villainous Wrath', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 0),
        [OPP],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who !== undefined) game.life(who, -creatures(game, who).length);
          // CR 701.8: all of them are destroyed at once, so each sees the others die.
          game.destroyAll(game.battlefield.filter((creature: any) => game.isCreature(creature)));
        }),
      ),
    ),
  );
  // ------------------------------------------------------------------ red

  defineCard('Angry Rabble', cardDef =>
    trig(cardDef, 'cast', makeMode(lineOf(cardDef, 1), [], { op: 'damage', each: 'opp', n: 1 }), { when: bigSpell }),
  );
  defineCard("Electro's Bolt", mayhemCard);
  defineCard('J. Jonah Jameson', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => suspectIt(game, game.perm(ctx.targets[0]))),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Treasure')),
      ),
      { when: (game, self, event) => event.perm.ctrl === self.ctrl && game.kws(event.perm).has('menace') },
    );
  });
  defineCard('Molten Man, Inferno Incarnate', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) return false;
      const n = mine(game, source.ctrl, land => sub(game, land, 'Mountain')).length;
      return { p: n, t: n };
    });
    trig(cardDef, 'leaves', makeMode(lineOf(cardDef, 2), [], { op: 'sacrifice', filter: { types: ['land'] } }), {
      when: leavesSelf,
    });
  });
  defineCard('Raging Goblinoids', mayhemCard);
  defineCard('Shocker, Unshakable', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [battlefield('creature')],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) return;
          const controller = creature.ctrl;
          game.damagePerm(creature, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
          game.damagePlayer(controller, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    ),
  );
  defineCard('Spider-Islanders', mayhemCard);

  // ------------------------------------------------------------------ green

  defineCard('Damage Control Crew', cardDef => {
    const named = (index: number, targets: TargetSpec[], effect: Effect): Mode => {
      const [name, text] = lineOf(cardDef, index).slice(2).split(' — ');
      return { ...makeMode(text, targets, effect), name };
    };
    trig(cardDef, 'etb', [
      named(1, [graveyardTarget('a card with mana value 4 or greater in your graveyard', other => other.mv >= 4)], {
        op: 'raise',
        t: 0,
      }),
      named(
        2,
        [battlefield('artifact or enchantment')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) game.leave(permanent, 'exile');
        }),
      ),
    ]);
  });
  defineCard('Grow Extra Arms', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const creature = game.perm(targets[0]);
      return creature && sub(game, creature, 'Spider') ? 1 : 0;
    };
  });
  defineCard('Guy in the Chair', cardDef =>
    ability(
      cardDef,
      lineOf(cardDef, 1),
      { mana: manaIn(lineOf(cardDef, 1)), tap: true },
      makeMode(lineOf(cardDef, 1), [pickOf('a Spider', (game, permanent) => sub(game, permanent, 'Spider'))], {
        op: 'counters',
        t: 0,
        n: 1,
      }),
      { sorcery: true },
    ),
  );
  defineCard('Kapow!', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 0),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        { op: 'counters', t: 0, n: 1 },
        { op: 'fight', t: 0, t2: 1 },
      ),
    ),
  );
  defineCard("Kraven's Last Hunt", cardDef => {
    const text = lineOf(cardDef, 1).split(' — ')[1];
    trig(
      cardDef,
      'chapter',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const before = game.players[ctx.ctrl].library.length;
          game.exec({ op: 'mill', n: 5 }, ctx);
          if (game.players[ctx.ctrl].library.length === before) return;
          reflex(
            game,
            ctx,
            makeMode(
              text.slice(text.indexOf('When')),
              [battlefield('creature')],
              fn((inner, innerCtx) => {
                const creature = inner.perm(innerCtx.targets[0]);
                const powers = inner.players[innerCtx.ctrl].graveyard
                  .filter((card: any) => def(card.name).types.includes('creature'))
                  .map((card: any) => cardPower(inner, card));
                if (creature) {
                  inner.damagePerm(
                    creature,
                    Math.max(0, ...powers),
                    innerCtx.kws,
                    innerCtx.ctrl,
                    inner.dealer(innerCtx),
                  );
                }
              }),
            ),
          );
        }),
      ),
      { chapters: [1] },
    );
  });
  defineCard('Pictures of Spider-Man', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            5,
            2,
            other => other.types.includes('creature'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('Radioactive Spider', cardDef =>
    ability(
      cardDef,
      lineOf(cardDef, 1),
      { mana: manaIn(lineOf(cardDef, 1)), sac: true },
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a Spider Hero card',
            other => other.subtypes.includes('Spider') && other.subtypes.includes('Hero'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Sandman, Shifting Scoundrel', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = game.lands(permanent.ctrl).length;
      return [n, n];
    };
    (cardDef.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(manaIn(lineOf(cardDef, 2))) },
        text: lineOf(cardDef, 2),
        modes: [
          makeMode(
            lineOf(cardDef, 2),
            [graveyardTarget('a land card in your graveyard', isLand)],
            fn((game, ctx) => {
              for (const card of [ctx.paid.card, game.gyCard(ctx.targets[0])]) {
                if (card && game.whereIs(card)?.name === 'graveyard' && game.take(card)) {
                  game.enter(card, ctx.ctrl, { tapped: true });
                }
              }
            }),
          ),
        ],
      },
    });
  });
  defineCard('Spider-Ham, Peter Porker', cardDef => {
    // The creature types are read from the card: each is named in the plural.
    const ODD: Record<string, string> = { Mice: 'Mouse', Wolves: 'Wolf' };
    const types = lineOf(cardDef, 1)
      .match(/Other (.+) you control/)![1]
      .split(/, (?:and )?/)
      .map(plural => ODD[plural] ?? plural.replace(/s$/, ''));
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, ...types) && { p: 1, t: 1 },
    );
  });
  defineCard('Spider-Man, Brooklyn Visionary', webSlinger);
  defineCard('Spiders-Man, Heroic Horde', cardDef => {
    webSlinger(cardDef);
    const token = tokenOf(lineOf(cardDef, 1));
    trig(cardDef, 'etb', makeMode(lineOf(cardDef, 1), [], { op: 'life', n: 3 }, { ...token, n: 2 }), {
      when: (_game, self, event) => event.perm === self && !!webSlung(self),
    });
  });
  defineCard('Strength of Will', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineOf(cardDef, 0),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) return;
          eot(creature, { kws: ['indestructible'] });
          const text = lineOf(cardDef, 0).match(/"(.+)"/)![1];
          game.turnTrigs.push({
            on: 'damaged',
            test: (event: any) => event.perm === creature,
            ctrl: creature.ctrl,
            name: game.defOf(creature).name,
            text,
            fn: (event: any) => {
              if (game.here(creature)) game.putCounters(creature, '+1/+1', event.n);
            },
          });
        }),
      ),
    ),
  );
  defineCard('Web of Life and Destiny', cardDef => {
    flag(cardDef, 'convoke');
    trig(
      cardDef,
      'combat',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            5,
            1,
            other => other.types.includes('creature'),
            card => game.enter(card, ctx.ctrl),
          ),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ multicolored

  defineCard('Araña, Heart of the Spider', cardDef => {
    trig(
      cardDef,
      'attackAny',
      makeMode(lineOf(cardDef, 0), [battlefield('attacking creature')], { op: 'counters', t: 0, n: 1 }),
    );
    trig(cardDef, 'combatDamage', makeMode(lineOf(cardDef, 1), [], { op: 'impulse', n: 1, until: 'turn' }), {
      when: combatHit((game, self, dealer) => dealer.ctrl === self.ctrl && modified(game, dealer)),
    });
  });
  defineCard('Biorganic Carapace', cardDef => {
    cardDef.attach = { p: 2, t: 2, kws: [] };
    trig(cardDef, 'etb', makeMode(lineOf(cardDef, 0), [battlefield('creature you control')], { op: 'attach', t: 0 }));
    // The creature's own ability, kept on the Equipment that gives it: the two share a controller.
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        lineOf(cardDef, 1).match(/"(.+)"/)![1],
        [],
        fn((game, ctx) =>
          game.draw(ctx.ctrl, creatures(game, ctx.ctrl).filter((creature: any) => modified(game, creature)).length),
        ),
      ),
      { when: combatHit((_game, self, dealer) => self.attached === dealer.id) },
    );
  });
  defineCard('Cheering Crowd', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const crowd = game.perm(ctx.source);
          const who: number = ctx.ev.player;
          if (!crowd) return;
          game.may(who, `${ctx.name}: put a +1/+1 counter on it and add {C} for each counter on it?`, () => {
            game.putCounters(crowd, '+1/+1', 1, false, who);
            const n = Object.values(crowd.counters as Record<string, number>).reduce((sum, count) => sum + count, 0);
            game.players[who].pool.push(...Array.from({ length: n }, () => ['C']));
          });
        }),
      ),
      { when: () => true },
    ),
  );
  defineCard('Cosmic Spider-Man', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          for (const spider of mine(game, ctx.ctrl, other => other.id !== ctx.source && sub(game, other, 'Spider'))) {
            eot(spider, { kws: ['flying', 'first strike', 'trample', 'lifelink', 'haste'] });
          }
        }),
      ),
    ),
  );
  defineCard('Green Goblin, Revenant', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.pickCards(ctx.ctrl, 'Discard a card.', player.hand, 1, 1, (cards: any[]) => {
            game.discardCards(ctx.ctrl, cards);
            game.draw(ctx.ctrl, player.stats.discarded ?? 0);
          });
        }),
      ),
    ),
  );
  defineCard('Kraven, Proud Predator', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      Math.max(0, ...mine(game, permanent.ctrl).map((other: any) => game.defOf(other).mv)),
      cardDef.toughness ?? 0,
    ];
  });
  defineCard('Kraven the Hunter', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(lineOf(cardDef, 1), [], { op: 'draw', n: 1 }, { op: 'counters', t: 'self', n: 1 }),
      {
        // CR 603.10a: it looks back, so the creature is compared as it last existed with the creatures its controller
        // had just before it died, those dying at the same time included.
        when: (game, self, event) => {
          const who = event.lki.ctrl;
          if (who === self.ctrl) return false;
          const field: any[] = game.leaving.length ? game.fieldBefore : game.battlefield;
          return field.every((other: any) => {
            const last = game.leaving.includes(other) ? game.lki(other.id) : undefined;
            if ((last?.ctrl ?? other.ctrl) !== who || !(last ? last.creature : game.isCreature(other))) return true;
            return (last ? last.power : game.power(other)) <= event.lki.power;
          });
        },
      },
    ),
  );
  defineCard('Mary Jane Watson', cardDef =>
    trig(cardDef, 'enters', makeMode(lineOf(cardDef, 0), [], { op: 'draw', n: 1 }), {
      once: true,
      when: (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Spider'),
    }),
  );
  defineCard('Mister Negative', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [OPP],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) return;
          game.may(ctx.ctrl, `${ctx.name}: exchange life totals with ${game.pname(who)}?`, () => {
            const [yours, theirs] = [game.players[ctx.ctrl].life, game.players[who].life];
            game.life(ctx.ctrl, theirs - yours);
            game.life(who, yours - theirs);
            // The life actually lost, which a replacement may have changed.
            const lost = yours - game.players[ctx.ctrl].life;
            if (lost > 0) game.draw(ctx.ctrl, lost);
          });
        }),
      ),
    ),
  );
  defineCard('Morbius the Living Vampire', cardDef =>
    zoneAb(
      cardDef,
      'graveyard',
      lineOf(cardDef, 1),
      manaIn(lineOf(cardDef, 1)),
      'exile',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(ctx.ctrl, `You look at ${names(top)}. Put one into your hand.`, top, 1, 1, ([card]: any[]) => {
            if (!card) return;
            top.splice(top.indexOf(card), 1);
            player.hand.push(card);
            game.pickCards(
              ctx.ctrl,
              'Choose the card that goes on the very bottom of your library; the other goes just above it.',
              top,
              1,
              1,
              ([last]: any[]) =>
                player.library.push(...top.filter((other: any) => other !== last), ...(last ? [last] : [])),
            );
          });
        }),
      ),
    ),
  );
  defineCard('Scarlet Spider, Ben Reilly', cardDef => {
    webSlinger(cardDef);
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, '+1/+1', webSlung(permanent)?.mv ?? 0);
  });
  defineCard('Scarlet Spider, Kaine', cardDef => {
    mayhemCard(cardDef);
    // Written by hand so the discard is one mayhem can see.
    cardDef.triggers = [];
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may discard a card. If you do, put a +1/+1 counter on Scarlet Spider.',
            game.players[ctx.ctrl].hand,
            0,
            1,
            (cards: any[]) => {
              if (!cards.length) return;
              game.discardCards(ctx.ctrl, cards);
              game.exec({ op: 'counters', t: 'self', n: 1 }, ctx);
            },
          ),
        ),
      ),
    );
  });
  defineCard('Shriek, Treblemaker', cardDef => {
    const text = lineOf(cardDef, 0);
    // Written by hand so the discard is one mayhem can see, and in place of what the compiler made of the line.
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'main1');
    trig(
      cardDef,
      'main1',
      makeMode(
        text,
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            text.slice(text.indexOf(', ') + 2),
            game.players[ctx.ctrl].hand,
            0,
            1,
            (cards: any[]) => {
              if (!cards.length) return;
              game.discardCards(ctx.ctrl, cards);
              reflex(
                game,
                ctx,
                makeMode(text.slice(text.indexOf('When you do')), [battlefield('creature')], {
                  op: 'pump',
                  t: 0,
                  p: 0,
                  tt: 0,
                  kws: ["can't block"],
                }),
              );
            },
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.perm.ctrl, 1, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
      { when: (_game, self, event) => event.perm.ctrl !== self.ctrl },
    );
  });
  defineCard('Silk, Web Weaver', cardDef => {
    webSlinger(cardDef);
    ability(
      cardDef,
      lineOf(cardDef, 2),
      { mana: manaIn(lineOf(cardDef, 2)) },
      makeMode(lineOf(cardDef, 2), [], { op: 'pump', team: true, p: 2, tt: 2, kws: ['vigilance'] }),
    );
  });
  defineCard('Skyward Spider', cardDef =>
    boost(cardDef, (game, source, permanent) => permanent === source && modified(game, source) && { kws: ['flying'] }),
  );
  defineCard('SP//dr, Piloted by Peni', cardDef =>
    trig(cardDef, 'combatDamage', makeMode(lineOf(cardDef, 2), [], { op: 'draw', n: 1 }), {
      when: combatHit((game, self, dealer) => dealer.ctrl === self.ctrl && modified(game, dealer)),
    }),
  );
  defineCard('Spider Manifestation', cardDef =>
    trig(cardDef, 'cast', makeMode(lineOf(cardDef, 2), [], { op: 'untap', t: 'self' }), { when: bigSpell }),
  );
  defineCard('Spider-Girl, Legacy Hero', cardDef =>
    trig(cardDef, 'leaves', makeMode(lineOf(cardDef, 1), [], tokenOf(lineOf(cardDef, 1))), { when: leavesSelf }),
  );
  defineCard('Spider-Man India', cardDef => {
    webSlinger(cardDef);
    trig(
      cardDef,
      'cast',
      makeMode(
        lineOf(cardDef, 1),
        [battlefield('creature you control')],
        { op: 'counters', t: 0, n: 1 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['flying'] },
      ),
      { when: (_game, self, event) => event.player === self.ctrl && event.d.types.includes('creature') },
    );
  });
  defineCard('Spider-Woman, Stunning Savior', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl && (game.isCreature(permanent) || game.hasType(permanent, 'artifact'))) {
        permanent.tapped = true;
      }
    };
  });
  defineCard('The Spot, Living Portal', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [
          { ...battlefield('nonland permanent'), optional: true },
          graveyardTarget(
            'a nonland permanent card in a graveyard',
            other => isPermanent(other) && !isLand(other),
            false,
            true,
          ),
        ],
        fn((game, ctx) => {
          // The exiled cards are remembered on the permanent the trigger came from, wherever it is by now, each as
          // the object it became in exile (CR 400.7), so one that has left exile since is not returned.
          const origin = ctx.ev.perm;
          origin.held ??= [];
          const held: any[] = origin.held;
          const keep = (card: any) => {
            const ref = game.ref(card);
            if (ref?.zone === 'exile') held.push(ref);
          };
          const permanent = game.perm(ctx.targets[0]);
          const card = game.gyCard(ctx.targets[1]);
          if (permanent) {
            game.leave(permanent, 'exile');
            if (!permanent.token) keep(permanent.card);
          }
          if (card) {
            game.move(card, 'exile');
            keep(card);
            game.event(`${card.name} is exiled from the graveyard.`);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          // He is the card the dies event saw go to the graveyard, so nothing happens once it has moved on.
          const { card, held } = ctx.ev.perm;
          if (!game.same(ctx.ev.ref)) return;
          game.move(card, 'bottom');
          game.event(`${card.name} is put on the bottom of its owner's library.`);
          for (const ref of held ?? []) if (game.same(ref)) game.move(ref.card, 'hand');
        }),
      ),
    );
  });
  defineCard('Sun-Spider, Nimble Webber', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'an Aura or Equipment card',
            other => other.subtypes.includes('Aura') || other.subtypes.includes('Equipment'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('Ultimate Green Goblin', mayhemCard);
  defineCard('Vulture, Scheming Scavenger', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          for (const villain of mine(
            game,
            ctx.ctrl,
            other => other.id !== ctx.source && game.isCreature(other) && sub(game, other, 'Villain'),
          )) {
            eot(villain, { kws: ['flying'] });
          }
        }),
      ),
    ),
  );
  defineCard('Web-Warriors', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(lineOf(cardDef, 0), [], { op: 'counters', filter: filterOf('other creature you control'), n: 1 }),
    ),
  );
  defineCard('Wraith, Vicious Vigilante', cardDef => {
    cardDef.keywords.push("can't be blocked");
  });
  // ponytail: the copy is offered as the spell resolves, as for every "enter as a copy" card, so put onto the
  // battlefield by an effect he enters as himself, and an as-enters choice of the copied card is not asked.
  defineCard('Superior Spider-Man', cardDef => {
    const text = lineOf(cardDef, 0);
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickCards(
        ctrl,
        `${cardDef.name}: choose a creature card in a graveyard for him to enter as a copy of, or nothing.`,
        game.players.flatMap((player: any) =>
          player.graveyard.filter((card: any) => def(card.name).types.includes('creature')),
        ),
        0,
        1,
        ([card]: any[]) => {
          if (!card) {
            enter();
            return;
          }
          // The exceptions are part of the copy (CR 707.9b): his name, a set 4/4 and his creature types added.
          const permanent = enter({
            as: card.name,
            except: { name: cardDef.name, base: [cardDef.power, cardDef.toughness], add: cardDef.subtypes },
          });
          // A copy of a card that is not legendary is not either, so the legend rule leaves him and his namesake be.
          if (!def(card.name).legendary) permanent.nonLegend = true;
          // "That card" is the object it is in the graveyard now (CR 400.7).
          const ref = game.ref(card);
          reflex(
            game,
            { ctrl, source: permanent.id, name: cardDef.name, kws: new Set() },
            makeMode(
              text.slice(text.indexOf('When you do')),
              [],
              fn(inner => {
                if (inner.same(ref)) inner.move(card, 'exile');
              }),
            ),
          );
        },
      );
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Bagel and Schmear', cardDef => {
    ability(
      cardDef,
      lineOf(cardDef, 0),
      { mana: manaIn(lineOf(cardDef, 0)), tap: true, sac: true },
      makeMode(
        lineOf(cardDef, 0),
        [battlefield('creature', { optional: true })],
        { op: 'counters', t: 0, n: 1 },
        { op: 'draw', n: 1 },
      ),
      { sorcery: true },
    );
    ability(
      cardDef,
      lineOf(cardDef, 1),
      { mana: manaIn(lineOf(cardDef, 1)), tap: true, sac: true },
      makeMode(lineOf(cardDef, 1), [], { op: 'life', n: 3 }, { op: 'draw', n: 1 }),
    );
  });
  defineCard("Doc Ock's Tentacles", cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const gear = game.perm(ctx.source);
          const creature = ctx.ev.perm;
          if (!gear || !game.here(creature)) return;
          game.may(ctx.ctrl, `Attach ${game.label(gear)} to ${game.label(creature)}?`, () => {
            if (!game.here(gear) || !game.here(creature)) return;
            game.attach(gear, creature, true);
            game.event(`${game.label(gear)} is attached to ${game.label(creature)}.`);
          });
        }),
      ),
      { when: (game, self, event) => event.perm.ctrl === self.ctrl && game.defOf(event.perm).mv >= 5 },
    ),
  );
  defineCard('Iron Spider, Stark Upgrade', cardDef => {
    ability(
      cardDef,
      lineOf(cardDef, 1),
      { tap: true },
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const each = mine(
            game,
            ctx.ctrl,
            other => (game.hasType(other, 'artifact') && game.isCreature(other)) || sub(game, other, 'Vehicle'),
          );
          for (const permanent of each) game.putCounters(permanent, '+1/+1', 1);
        }),
      ),
    );
    const countered = (game: G, playerIndex: number) =>
      mine(game, playerIndex, other => game.hasType(other, 'artifact') && other.counters['+1/+1'] > 0);
    ability(
      cardDef,
      lineOf(cardDef, 2),
      {
        mana: manaIn(lineOf(cardDef, 2)),
        extra: {
          can: (game, _permanent, playerIndex) =>
            countered(game, playerIndex).reduce((sum: number, other: any) => sum + other.counters['+1/+1'], 0) >= 2,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            const remove = (left: number) => {
              if (!left) {
                next();
                return;
              }
              game.pickPerms(
                playerIndex,
                'Choose an artifact you control to remove a +1/+1 counter from.',
                countered(game, playerIndex),
                1,
                1,
                ([artifact]: any[]) => {
                  if (!artifact) return;
                  artifact.counters['+1/+1'] -= 1;
                  remove(left - 1);
                },
              );
            };
            remove(2);
          },
        },
      },
      makeMode(lineOf(cardDef, 2), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Living Brain, Mechanical Marvel', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        lineOf(cardDef, 0),
        [
          pickOf(
            'a non-Equipment artifact you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.hasType(permanent, 'artifact') && !sub(game, permanent, 'Equipment'),
          ),
        ],
        fn((game, ctx) => {
          const artifact = game.perm(ctx.targets[0]);
          if (!artifact) return;
          eot(artifact, { add: ['creature'], base: [3, 3] });
          game.untap(artifact);
        }),
      ),
    ),
  );
  defineCard('Mechanical Mobster', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [graveyardTarget('a card in a graveyard', () => true, false, true), battlefield('creature you control')],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'exile');
            game.event(`${card.name} is exiled from the graveyard.`);
          }
          connive(game, game.perm(ctx.targets[1]));
        }),
      ),
    ),
  );
  defineCard('Passenger Ferry', cardDef => {
    withCrew(cardDef, 2);
    const text = lineOf(cardDef, 0);
    trig(
      cardDef,
      'attacks',
      makeMode(text, [], {
        op: 'ifDo',
        may: true,
        reflex: true,
        text,
        cost: { mana: parseCost(manaIn(text)) },
        after: makeMode(text.slice(text.indexOf('When you do')), [battlefield('another attacking creature')], {
          op: 'pump',
          t: 0,
          p: 0,
          tt: 0,
          kws: ["can't be blocked"],
        }),
      }),
    );
  });
  defineCard('Spider-Bot', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          // The card goes on top once the library has been shuffled.
          let found: any;
          search(
            game,
            ctx.ctrl,
            'a basic land card',
            other => other.basic && isLand(other),
            card => {
              found = card;
            },
            1,
            () => found && game.players[ctx.ctrl].library.unshift(found),
          );
        }),
      ),
    ),
  );
  defineCard('Subway Train', cardDef => {
    withCrew(cardDef, 2);
    const text = lineOf(cardDef, 0);
    trig(
      cardDef,
      'etb',
      makeMode(text, [], {
        op: 'ifDo',
        may: true,
        text,
        cost: { mana: parseCost(manaIn(text)) },
        after: makeMode(text, [], { op: 'search', what: 'basic', to: 'hand' }),
      }),
    );
  });
  defineCard('Daily Bugle Building', cardDef =>
    ability(
      cardDef,
      lineOf(cardDef, 2),
      { mana: manaIn(lineOf(cardDef, 2)), tap: true },
      makeMode(
        lineOf(cardDef, 2),
        [
          // isLegendary, so a copy made "except it isn't legendary" cannot be targeted.
          {
            zone: 'bf',
            desc: 'a legendary creature',
            filter: { types: ['creature'], legendary: true },
            optional: false,
          },
        ],
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['menace'] },
      ),
      { sorcery: true },
    ),
  );
  defineCard('Multiversal Passage', cardDef => {
    const life = +lineOf(cardDef, 0).match(/pay (\d+) life/)![1];
    // The chosen basic land type is kept as the colour its mana ability adds.
    const colorOf: Record<string, string> = Object.fromEntries(BASIC_LANDS.map((type, i) => [type, 'WUBRG'[i]]));
    const typeOf = (color: string) => BASIC_LANDS.find(type => colorOf[type] === color);
    const ask = (game: G, ctrl: number, then: (color: string, tapped: boolean) => void) =>
      game.choose(
        ctrl,
        `${cardDef.name}: choose a basic land type.`,
        BASIC_LANDS.map(type => ({ id: type, label: type })),
        1,
        1,
        ([type]: string[]) => {
          game.event(`${game.pname(ctrl)} chooses ${type}.`);
          if (game.players[ctrl].life < life) {
            then(colorOf[type], true);
            return;
          }
          game.choose(
            ctrl,
            `${cardDef.name}: pay ${life} life to have it enter untapped? Otherwise it enters tapped.`,
            [
              { id: 'pay', label: `Pay ${life} life` },
              { id: 'tapped', label: 'It enters tapped' },
            ],
            1,
            1,
            ([id]: string[]) => {
              if (id === 'pay') game.life(ctrl, -life);
              then(colorOf[type], id !== 'pay');
            },
          );
        },
      );
    hooks(cardDef).asEnters = (game, ctrl, enter) => ask(game, ctrl, (color, tapped) => enter({ note: color, tapped }));
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent === source && source.note ? { add: [typeOf(source.note)!] } : undefined;
    // ponytail: the mana comes from the chosen type, and an effect that replaces its land types does not take it away.
    cardDef.mana.push({ colors: ['chosen'] });
  });
  defineCard('Urban Retreat', cardDef => {
    cardDef.mana.push({ colors: ['G', 'W', 'U'] });
    (cardDef.zoneAbs ??= []).push({
      zone: 'hand',
      ab: {
        cost: {
          mana: parseCost(manaIn(lineOf(cardDef, 2))),
          // CR 400.7: the card it puts onto the battlefield is the one that was in the hand when it was activated.
          extra: {
            ...returnTapped,
            pay: (game, self, playerIndex, paid, next) => {
              paid.ref = game.ref(self.card);
              returnTapped.pay(game, self, playerIndex, paid, next);
            },
          },
        },
        sorcery: true,
        text: lineOf(cardDef, 2),
        modes: [
          makeMode(
            lineOf(cardDef, 2),
            [],
            fn((game, ctx) => {
              const { ref } = ctx.paid;
              if (game.same(ref) && game.take(ref.card)) game.enter(ref.card, ctx.ctrl);
            }),
          ),
        ],
      },
    });
  });

  // ------------------------------------------------------------------ cards finished on a second pass

  // The top card of a player's library goes to exile, and they may play it while `ends` is false.
  const exileTopToPlay = (game: G, playerIndex: number, ends: (inner: G) => boolean) => {
    const [card] = game.players[playerIndex].library;
    if (!card) return;
    game.move(card, 'exile');
    game.grant(card, { by: playerIndex, zone: 'exile', ends });
    game.event(`${game.pname(playerIndex)} exiles ${card.name} from the top of their library.`);
  };
  defineCard('Anti-Venom, Horrifying Healer', cardDef => {
    // CR 615.12: damage that can't be prevented is still dealt, and the counters are still put on him.
    hooks(cardDef).damage = (game, source, dealt) => {
      if (dealt.perm !== source || dealt.n <= 0) return dealt.n;
      game.putCounters(source, '+1/+1', dealt.n);
      return dealt.unpreventable ? dealt.n : 0;
    };
  });
  defineCard('Origin of Spider-Man', cardDef => {
    const chapter = (index: number) => lineOf(cardDef, index).split(' — ')[1];
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(2),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) return;
          game.putCounters(creature, '+1/+1', 1, false, ctx.ctrl);
          creature.perma = [
            ...(creature.perma ?? []),
            { p: 0, t: 0, kws: [], add: ['Spider', 'Hero'], legendary: true },
          ];
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Hydro-Man, Fluid Felon', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && game.isCreature(self)) eot(self, { p: 1, t: 1 });
        }),
      ),
      {
        when: (game, self, event) =>
          event.player === self.ctrl && event.d.colors.includes('U') && game.isCreature(self),
      },
    );
    const land = lineOf(cardDef, 1);
    trig(
      cardDef,
      'endStep',
      makeMode(
        land,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) return;
          game.untap(self);
          // CR 205.1a: becoming a land replaces his card types, and the creature types go with them.
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                types: (_inner: G, _source: any, permanent: any) => permanent === self && { types: ['land'], subs: [] },
                mana: (_inner: G, _source: any, permanent: any) => permanent === self && [{ colors: ['U'] }],
              },
            },
            untilStep(game, 'untap', ctx.ctrl),
          );
          game.event(`${game.label(self)} becomes a land until ${game.pname(ctx.ctrl)}'s next turn.`);
        }),
      ),
    );
  });
  defineCard('Gwenom, Remorseless', cardDef => {
    const line = lineOf(cardDef, 1);
    trig(
      cardDef,
      'attacks',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          // CR 118.9 and 107.3b: paying life equal to its mana value is an alternative cost without {X}, so X is 0,
          // and a spell with {X} cast this way is refused any other X.
          const permit = (inner: G, _source: any, playerIndex: number) => {
            const { library } = inner.players[playerIndex];
            const top = library[0];
            if (!top) return [];
            const topDef = def(top.name);
            if (isLand(topDef)) return [{ c: top, zone: library, landOnly: true }];
            const life = lifeCost(topDef.mv);
            const add = {
              ...life,
              can: (state: G, held: any, seat: number, x?: number) =>
                !(topDef.cost.x && x) && life.can(state, held, seat, x),
            };
            return [{ c: top, zone: library, spellOnly: true, free: true, add }];
          };
          game.addRule(me, cardDef.name, { h: { permit }, flags: ['lookTop'] }, endOfTurn(game));
        }),
      ),
    );
  });
  defineCard('Gwen Stacy // Ghost-Spider', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          exileTopToPlay(game, ctx.ctrl, self ? lostControl(game, self) : () => true);
        }),
      ),
    ),
  );
  defineCard('Ghost-Spider', cardDef => {
    const grow = makeMode(lineOf(cardDef, 1), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' });
    trig(cardDef, 'landPlayed', grow, {
      when: (_game, self, event) => event.player === self.ctrl && event.from === 'exile',
    });
    trig(cardDef, 'cast', grow, {
      when: (_game, self, event) => event.player === self.ctrl && event.item.from === 'exile',
    });
    const line = lineOf(cardDef, 2);
    const total = (permanent: any) => Object.values(permanent.counters).reduce((n: number, k: any) => n + k, 0);
    // Two counters of any kinds; the player picks the kind one counter at a time when there is a choice.
    const removeTwo: NonNullable<Activated['cost']['extra']> = {
      can: (_game, permanent) => total(permanent) >= 2,
      pay: (game, permanent, playerIndex, _paid, next) => {
        const take = (left: number) => {
          if (!left) {
            next();
            return;
          }
          const kinds = Object.keys(permanent.counters).filter(kind => permanent.counters[kind] > 0);
          const remove = (kind: string) => {
            permanent.counters[kind] -= 1;
            game.event(`A ${kind} counter is removed from ${game.label(permanent)}.`);
            take(left - 1);
          };
          if (kinds.length === 1) {
            remove(kinds[0]);
            return;
          }
          game.choose(
            playerIndex,
            `Choose the kind of counter to remove from ${game.label(permanent)} (${left} to remove).`,
            kinds.map(kind => ({ id: kind, label: `${kind} (${permanent.counters[kind]})` })),
            1,
            1,
            ([kind]: string[]) => remove(kind),
          );
        };
        take(2);
      },
    };
    ability(
      cardDef,
      line,
      { extra: removeTwo },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => exileTopToPlay(game, ctx.ctrl, thisTurn(game))),
      ),
    );
  });
  defineCard('Maximum Carnage', cardDef => {
    const chapter = (index: number) => lineOf(cardDef, index).split(' — ')[1];
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(1),
        [],
        fn((game, ctx) => {
          const you = ctx.ctrl;
          // CR 508.1d: with two players, "a player other than you" is your opponent, so your creatures must attack
          // that player rather than a planeswalker whenever they could do so without a cost; the opponent's
          // creatures have no such player to attack.
          const attack = (inner: G, _source: any, attacker: any, target: any) =>
            attacker.ctrl === you &&
            typeof target !== 'number' &&
            !inner.attackProblem(attacker, 1 - you) &&
            !inner.attackTax(attacker, 1 - you)
              ? `${inner.label(attacker)} attacks a player other than ${inner.pname(you)} if able.`
              : null;
          const boostAll = (inner: G, _source: any, permanent: any) =>
            inner.isCreature(permanent) && { p: 0, t: 0, kws: ['must attack'] };
          game.addRule(you, cardDef.name, { h: { attack, boost: boostAll } }, untilStep(game, 'untap', you));
        }),
      ),
      { chapters: [1] },
    );
  });
  defineCard('Shadow of the Goblin', cardDef => {
    trig(
      cardDef,
      'main1',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.pickCards(
            me,
            'Discard a card. If you do, draw a card.',
            game.players[me].hand,
            1,
            1,
            ([card]: any[]) => {
              if (!card) return;
              game.discardCards(me, [card]);
              game.draw(me, 1);
            },
          );
        }),
      ),
    );
    const sting = makeMode(lineOf(cardDef, 1), [], ...effectsOf('~ deals 1 damage to each opponent.'));
    trig(cardDef, 'landPlayed', sting, {
      when: (_game, self, event) => event.player === self.ctrl && event.from !== 'hand',
    });
    trig(cardDef, 'cast', sting, {
      when: (_game, self, event) => event.player === self.ctrl && event.item.from !== 'hand',
    });
  });
  defineCard('Spider-Verse', cardDef => {
    hooks(cardDef).noLegendRule = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && sub(game, permanent, 'Spider');
    trig(
      cardDef,
      'cast',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          // "Do this only once each turn": the ability still triggers, but copies nothing after the first copy. The
          // record is kept with the turn's stats under this Spider-Verse's id, so the ability still works once its
          // source has left the battlefield. A spell that has left the stack meanwhile is still copied, as it last
          // existed.
          const key = `spiderVerse:${ctx.source}`;
          if (game.players[ctx.ctrl].stats[key]) return;
          game.may(ctx.ctrl, `Copy ${item.name}?`, () => {
            game.bump(ctx.ctrl, key);
            game.copySpell(item, ctx.ctrl, isPermanent(game.spellDef(item)) ? { kws: ['haste'] } : undefined);
          });
        }),
      ),
      { when: (_game, self, event) => event.player === self.ctrl && event.item.from !== 'hand' },
    );
  });
  defineCard('Miles Morales // Ultimate Spider-Man', cardDef => {
    const slot = battlefield('creature', { optional: true, group: 'miles' });
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 0),
        [slot, slot],
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            const creature = game.perm(id);
            if (creature) game.putCounters(creature, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Ultimate Spider-Man', cardDef => {
    const camouflage = lineOf(cardDef, 1);
    ability(
      cardDef,
      camouflage,
      { mana: manaIn(camouflage) },
      makeMode(
        after(camouflage),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) return;
          game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
          eot(self, { kws: ['hexproof'], colors: [] });
        }),
      ),
    );
    trig(
      cardDef,
      'attackAny',
      makeMode(
        lineOf(cardDef, 2),
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl)) {
            if (!sub(game, creature, 'Spider') && !game.isLegendary(creature)) continue;
            for (const [kind, n] of Object.entries<number>(creature.counters)) {
              if (n > 0) game.putCounters(creature, kind, n, false, ctx.ctrl);
            }
          }
        }),
      ),
    );
  });
  defineCard('Jackal, Genius Geneticist', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => {
          // A spell that has left the stack meanwhile is still copied, as it last existed.
          game.copySpell(ctx.ev.item, ctx.ctrl, { legendary: false });
          const self = game.perm(ctx.source);
          if (self) game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
        }),
      ),
      {
        when: (game, self, event) =>
          event.player === self.ctrl && event.d.types.includes('creature') && spellMv(event) === game.power(self),
      },
    ),
  );
  defineCard('Interdimensional Web Watch', cardDef => {
    // One tap adds both mana, each of any colour, and both may be spent only on spells cast from exile.
    const unit = {
      colors: ['W', 'U', 'B', 'R', 'G'],
      only: (tags: string[]) => tags.includes('spell') && tags.includes('from:exile'),
    };
    hooks(cardDef).mana = (_game, source, permanent) => permanent === source && [unit, unit];
  });
  defineCard("Peter Parker's Camera", cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'film', 3);
    const line = lineOf(cardDef, 1);
    const removeFilm: NonNullable<Activated['cost']['extra']> = {
      can: (_game, permanent) => (permanent.counters.film ?? 0) > 0,
      pay: (game, permanent, _playerIndex, _paid, next) => {
        permanent.counters.film -= 1;
        game.event(`A film counter is removed from ${game.label(permanent)}.`);
        next();
      },
    };
    ability(
      cardDef,
      line,
      { mana: manaIn(line), tap: true, extra: removeFilm },
      makeMode(
        after(line),
        [
          onStack(
            'an activated or triggered ability you control',
            (item, ctrl) => item.kind === 'ability' && item.ctrl === ctrl,
          ),
        ],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) return;
          // CR 707.10: the copy has the original's choices, and its controller may choose new targets for it.
          const copy = { ...item, id: game.newId('s'), ctrl: ctx.ctrl, hold: false };
          game.stack.push(copy);
          game.event(`${game.pname(ctx.ctrl)} copies ${item.name}.`);
          if (!item.mode.targets.length) return;
          const [view] = game.modeViews([item.mode], ctx.ctrl, item.source);
          if (view.targets.some((slot: any) => !slot.optional && !slot.candidates.length)) return;
          game.pending = {
            player: ctx.ctrl,
            kind: 'targets',
            prompt: `You copied ${item.name}. Choose the copy's targets; send the original's (${item.targets.join(', ')}) to keep them.`,
            data: { modes: [view] },
            answer: (answer: any) => {
              copy.targets = game.checkTargets(item.mode, answer.targets, ctx.ctrl, item.source, { ev: item.ev });
              game.wardTriggers(copy);
            },
          };
        }),
      ),
    );
  });
  defineCard('Spider-Slayer, Hatred Honed', cardDef => {
    trig(
      cardDef,
      'damage',
      makeMode(
        lineOf(cardDef, 0),
        [],
        fn((game, ctx) => {
          const { perm } = ctx.ev;
          if (game.here(perm)) game.destroy(perm);
        }),
      ),
      { when: (game, self, event) => event.src === self && !!event.perm && sub(game, event.perm, 'Spider') },
    );
    const line = lineOf(cardDef, 1);
    const robots = { ...effectsOf(after(line).replace('two tapped', 'two'))[0], tapped: true };
    zoneAb(cardDef, 'graveyard', line, manaIn(line), 'exile', makeMode(after(line), [], robots));
  });
  defineCard('Spider-Suit', cardDef => {
    cardDef.attach = { p: 2, t: 2, kws: [] };
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent.id === source.attached && { add: ['Spider', 'Hero'] };
  });
  defineCard('Oscorp Industries', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, -2)),
      ),
      {
        when: (_game, self, event) => event.perm === self && self.from === 'graveyard',
      },
    );
    cardDef.mana.push({ colors: ['U', 'B', 'R'] });
    withMayhem(cardDef);
  });
  defineCard('Professional Wrestler', cardDef => {
    cardDef.keywords.push("can't be blocked by more than one creature");
  });
  defineCard('Supportive Parents', cardDef => {
    const line = lineOf(cardDef, 0);
    ability(
      cardDef,
      line,
      { extra: tapN(2, 'creatures', (game, creature) => game.isCreature(creature)) },
      makeMode(after(line), [], { op: 'mana', out: [['W', 'U', 'B', 'R', 'G']] }),
      { mana: true },
    );
  });
  defineCard('Wall Crawl', cardDef => {
    const line = lineOf(cardDef, 0);
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        tokenOf(line),
        fn((game, ctx) =>
          game.life(ctx.ctrl, mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Spider')).length),
        ),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Spider') && { p: 1, t: 1, kws: [] },
    );
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker.ctrl === source.ctrl && sub(game, attacker, 'Spider') && game.kws(blocker).has('defender')
        ? `${game.label(attacker)} can't be blocked by creatures with defender.`
        : null;
  });
  defineCard('Electro, Assaulting Battery', cardDef => {
    // The engine keeps a player's red mana as steps and phases end while they control a permanent with this flag.
    flag(cardDef, 'keepRedMana');
    const line = clean(cardDef)
      .split('\n')
      .find(text => text.includes('leaves the battlefield'))!;
    const then = line.slice(line.indexOf('When you do, ') + 'When you do, '.length);
    trig(
      cardDef,
      'leaves',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          let most = 0;
          while (game.plan(ctx.ctrl, { generic: most + 1, pips: [] })) most += 1;
          if (!most) return;
          const options = Array.from({ length: most + 1 }, (_, n) => ({ id: String(n), label: `Pay {${n}}` }));
          options[0].label = 'Pay nothing';
          game.choose(ctx.ctrl, 'You may pay {X}. Choose X.', options, 1, 1, ([id]: string[]) => {
            const x = +id;
            if (!x) return;
            game.pay(ctx.ctrl, game.plan(ctx.ctrl, { generic: x, pips: [] }));
            game.event(`${game.pname(ctx.ctrl)} pays {${x}}.`);
            // "When you do": a reflexive trigger, whose target is chosen as it is put on the stack. The damage comes
            // from Electro as it last existed on the battlefield.
            game.trigQ.push({
              id: game.newId('t'),
              ctrl: ctx.ctrl,
              source: ctx.source ?? '',
              name: cardDef.name,
              kws: ctx.kws,
              trig: {
                on: 'reflex',
                modes: [
                  makeMode(
                    `${then} (X is ${x}.)`,
                    [{ zone: 'player' }],
                    fn((inner, inCtx) =>
                      inner.damagePlayer(Number(String(inCtx.targets[0]).slice(1)), x, inCtx.kws, inCtx.ctrl, cardDef),
                    ),
                  ),
                ],
              },
              ev: ctx.ev,
            });
          });
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
  });
  defineCard('Norman Osborn // Green Goblin', cardDef => {
    cardDef.keywords.push("can't be blocked");
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        lineOf(cardDef, 1),
        [],
        // CR 701.50c: he connives even if he has left, as he last existed.
        fn((game, ctx) => connive(game, game.perm(ctx.source) ?? game.lki(ctx.source))),
      ),
      { when: combatHit((_game, self, dealer) => dealer === self) },
    );
  });
  defineCard('Green Goblin', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, _spellDef, from) =>
      playerIndex === source.ctrl && from === 'graveyard' ? -2 : 0;
    // Goblin Formula: mayhem for its mana cost is a permission to cast the card from the graveyard, paying its mana
    // cost, while it is the card that was discarded this turn.
    hooks(cardDef).permit = (game, _source, playerIndex) =>
      game.turnLog.discarded
        .filter(
          (ref: any) =>
            ref.card.owner === playerIndex && ref.zone === 'graveyard' && !isLand(def(ref.card.name)) && game.same(ref),
        )
        .map((ref: any) => ({ c: ref.card, zone: game.players[playerIndex].graveyard, spellOnly: true }));
  });
  defineCard('Spider-Man 2099', cardDef => {
    hooks(cardDef).castable = (game, playerIndex) =>
      game.active === playerIndex && (game.players[playerIndex].turns ?? 0) <= 3
        ? `${cardDef.name} can't be cast during your first three turns.`
        : null;
    const elsewhere = (from?: string) => !!from && from !== 'hand';
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineOf(cardDef, 2).slice(lineOf(cardDef, 2).indexOf('hand, ') + 6),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          // His power as he last existed, if he has left (CR 608.2h).
          const power = game.perm(ctx.source) ? game.power(game.perm(ctx.source)) : game.lki(ctx.source)?.power;
          if (power !== undefined) game.exec({ op: 'damage', t: 0, n: power }, ctx);
        }),
      ),
      {
        when: (game, self, event) =>
          event.player === self.ctrl &&
          (game.turnLog.lands.some((land: any) => land.player === self.ctrl && elsewhere(land.from)) ||
            game.turnLog.cast.some((entry: any) => entry.player === self.ctrl && elsewhere(entry.from))),
      },
    );
  });
  defineCard('Rhino, Barreling Brute', cardDef => {
    const line = clean(cardDef)
      .split('\n')
      .find(each => each.includes('attacks'))!;
    const least = +line.match(/mana value (\d+) or greater/)![1];
    trig(cardDef, 'attacks', makeMode(line.slice(line.indexOf(', ') + 2), [], { op: 'draw', n: 1 }), {
      when: (game, self, event) =>
        event.perm === self && game.turnLog.cast.some((cast: any) => cast.player === self.ctrl && cast.mv >= least),
    });
  });
  defineCard('Hide on the Ceiling', cardDef => {
    const line = clean(cardDef).replaceAll('\n', ' ');
    spell(cardDef, {
      ...makeMode(
        line,
        [battlefield('artifact or creature')],
        fn((game, ctx) => exileUntilEnd(game, ctx, targetPerms(game, ctx), line.slice(line.indexOf('Return')))),
      ),
      ...xSlots,
    });
  });
  defineCard("Lizard, Connors's Curse", cardDef => {
    // The raw line, since the compiler's reading puts "~" for the creature type that is also the card's short name.
    const line = cardDef.text.split('\n').find(text => text.includes('loses all abilities'))!;
    const change = becomesLine(line);
    trig(
      cardDef,
      'etb',
      makeMode(
        lineOf(cardDef, 1).split(' — ')[1],
        [battlefield('other creature', { optional: true })],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) return;
          creature.perma = [
            ...(creature.perma ?? []),
            {
              p: 0,
              t: 0,
              kws: [],
              blank: true,
              types: ['creature'],
              subs: [change.sub],
              base: change.base,
              ...(change.colors ? { colors: change.colors } : {}),
            },
          ];
        }),
      ),
    );
  });
  defineCard('Carnage, Crimson Chaos', cardDef => {
    const line = lineOf(cardDef, 1);
    const [first, second] = [...cardDef.text.matchAll(/"([^"]+)"/g)].map(found => found[1]);
    // The two abilities it gives, as one card the returned creature has: the first the compiler reads, and the
    // second, whose "sacrifice it" it does not, is put together here from its trigger.
    const key = `${quotedDef(first)} ${JSON.stringify(second)}`;
    TOKENS[key] ??= {
      ...blank(key),
      keywords: def(quotedDef(first)!).keywords,
      triggers: [
        {
          on: 'combatDamage',
          when: (_game, permanent, event) => event.perm === permanent,
          modes: [makeMode(second, [], { op: 'sacSelf' })],
        },
      ],
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [
          graveyardTarget(
            'a creature card with mana value 3 or less in your graveyard',
            other => other.types.includes('creature') && other.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) return;
          // Given once it has entered, which waits for an "as this enters" question (riot, a clone's choice).
          game.enter(card, ctx.ctrl, {
            afterEntering: (permanent: any) => {
              permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], gains: [key] }];
            },
          });
        }),
      ),
    );
    mayhemCard(cardDef);
  });
  defineCard('Symbiote Spider-Man', cardDef => {
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        lineOf(cardDef, 0).slice(lineOf(cardDef, 0).indexOf(', ') + 2),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const seen = player.library.slice(0, ctx.ev.n);
          game.pickCards(
            ctx.ctrl,
            `Choose the card to put into your hand; the rest go to your graveyard.`,
            seen,
            1,
            1,
            ([card]: any[]) => {
              for (const other of seen) game.move(other, other === card ? 'hand' : 'graveyard');
            },
          );
        }),
      ),
      { when: (_game, self, event) => event.perm === self },
    );
    const line = lineOf(cardDef, 1);
    zoneAb(
      cardDef,
      'graveyard',
      line,
      manaIn(line),
      'exile',
      makeMode(
        line.slice(line.indexOf(': ') + 2).replace(/ Activate only.*$/, ''),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
          // Its other abilities are those of its definition: the one in the graveyard is kept apart from them.
          permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], gains: [cardDef.name] }];
        }),
      ),
      true,
    );
  });

  defineCard('Spider-Punk', cardDef => {
    flag(cardDef, 'riot');
    flag(cardDef, 'noPrevent');
    hooks(cardDef).riot = (_game, source, spellDef, ctrl) =>
      ctrl === source.ctrl && spellDef.subtypes.includes('Spider');
    hooks(cardDef).noCounter = () => true;
  });

  // ------------------------------------------------------------------ hand size

  defineCard('Doctor Octopus, Master Planner', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Villain') && { p: 2, t: 2 },
    );
    maxHandSize(cardDef, 8);
    const line = lineOf(cardDef, 2);
    drawUpTo(cardDef, 8, line.slice(line.indexOf(', ') + 2));
  });

  // ------------------------------------------------------------------ damage that names its source

  defineCard('With Great Power . . .', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent.id !== source.attached) return false;
      const n = game.battlefield.filter(
        (other: any) => other.attached === permanent.id && sub(game, other, 'Aura', 'Equipment'),
      ).length;
      return { p: 2 * n, t: 2 * n };
    });
    hooks(cardDef).damage = (game, source, hit) => {
      const host = game.perm(source.attached);
      return hit.player === source.ctrl && host ? { redirect: host } : undefined;
    };
  });
  defineCard('Spinneret and Spiderling', cardDef => {
    const [attack, damage] = [lineOf(cardDef, 0), lineOf(cardDef, 1)].map(line => line.slice(line.indexOf(', ') + 2));
    trig(cardDef, 'attackAny', makeMode(attack, [], { op: 'counters', n: 1, t: 'self' }), {
      when: (game, self, event) =>
        event.player === self.ctrl &&
        game.combat.attackers.filter((each: any) => {
          const attacker = game.perm(each.id);
          return attacker && sub(game, attacker, 'Spider');
        }).length >= 2,
    });
    // "damageDealt" sums what one source dealt at one time, to any number of permanents and players.
    trig(cardDef, 'damageDealt', makeMode(damage, [], { op: 'impulse', n: 1, until: 'next' }), {
      when: (_game, self, event) => event.srcId === self.id && event.n >= 4,
    });
  });
}

export const spm: SetPlugin = {
  code: 'spm',
  name: "Marvel's Spider-Man",
  requires: ['standard'],
  data: false,
  mechanics: [crew, grantedAbilities, mayhem, suspect, webSlinging],
  cards: finishCards,
};
