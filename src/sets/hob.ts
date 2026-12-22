// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { amassFx, amassNow } from '../mechanics/amass.ts';
import { attackPower, attackPowerCard, attackTotals } from '../mechanics/attackPower.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { freeEquip, withFreeEquip } from '../mechanics/freeEquip.ts';
import { gift, giftFx, withGift } from '../mechanics/gift.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { recruit, recruitCard, recruitFx, recruitNow } from '../mechanics/recruit.ts';
import { enduring, storied, storiedCard } from '../mechanics/storied.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  blankWhile,
  boost,
  both,
  createNamed,
  creatures,
  defineCard,
  divided,
  effectsOf,
  eitherCost,
  eot,
  exileUntilEnd,
  flag,
  fn,
  type G,
  hit,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  makeMode,
  manaCost,
  manaSpent,
  mine,
  moreTokens,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  onStack,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  targetPerms,
  thisTurn,
  tokenFx,
  trig,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: its front face only, no reminder text, and "~" where the card
  // names itself.
  const clean = (cardDef: CardDef) => {
    const own = cardDef.name.split(' // ')[0];
    return cardDef.text
      .split('\n// ')[0]
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(own, '~')
      .replaceAll(own.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|Vehicle|token|permanent|spell)\b/gi, '~');
  };
  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const row = (cardDef: CardDef, has: string | RegExp = '') => {
    const found = clean(cardDef)
      .split('\n')
      .find(line => line && (typeof has === 'string' ? line.includes(has) : has.test(line)));
    if (found === undefined) {
      throw new Error(`${cardDef.name}: no line with ${has}`);
    }
    return found;
  };
  // What a line says after its trigger condition.
  const rest = (line: string) => line.slice(line.indexOf(', ') + 2);
  // What a Saga's chapter says.
  const chapter = (cardDef: CardDef, roman: string) =>
    row(cardDef, new RegExp(`^(?:[IVX]+, )*${roman}(?:, [IVX]+)* — `)).replace(/^.*? — /, '');
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  // The event is about a permanent its controller also controls.
  const youEnter =
    (test: (game: G, self: any, entering: any) => boolean): NonNullable<Trigger['when']> =>
    (game, self, event) =>
      event.perm.ctrl === self.ctrl && test(game, self, event.perm);
  const yours: NonNullable<Trigger['when']> = (_game, self, event) => event.player === self.ctrl;
  const theirs: NonNullable<Trigger['when']> = (_game, self, event) => event.player !== self.ctrl;
  // A spell whose targets must all be different.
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
  // An ability that is put on the stack now and takes its own targets, for reflexive and delayed triggers.
  const reflex = (game: G, ctx: { ctrl: number; source?: string; name: string; kws?: Set<string> }, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        kws: ctx.kws ?? new Set(),
        trig: { on: 'fn', modes: [mode] },
      },
      game.perm(ctx.source),
    );
  const basicLand = (cardDef: CardDef) => cardDef.basic && isLand(cardDef);
  const dwarf = () => tokenName('Dwarf', 2, 2, ['R'], ['Dwarf'], false, []);
  // An ability that recruits.
  const recruits = (cardDef: CardDef, on: string, text: string, extra: Partial<Trigger> = {}) => {
    recruitCard(cardDef);
    trig(cardDef, on, makeMode(text, [], recruitFx), extra);
  };
  // Every creature type among the loaded cards. Two-faced cards carry both faces' type lines and are passed over,
  // and so are the artifact, enchantment and land types an artifact creature or the like may also have.
  const creatureTypes = () => {
    const other = 'Aura Blood Clue Equipment Food Forest Island Map Mountain Plains Saga Swamp Treasure Vehicle';
    const types = new Set<string>();
    for (const found of [...Object.values(CARDS), ...Object.values(TOKENS)]) {
      if (found.types.includes('creature') && !found.subtypes.includes('//')) {
        for (const type of found.subtypes) {
          types.add(type);
        }
      }
    }
    for (const type of other.split(' ')) {
      types.delete(type);
    }
    return [...types].sort();
  };
  // CR 701.22: scry. The player sends cards to the bottom, then orders what stays on top and what went down.
  const scry = (game: G, me: number, n: number) => {
    const player = game.players[me];
    const top = player.library.slice(0, n);
    const options = (cards: any[]) => cards.map(card => ({ id: card.id, label: card.name }));
    const finish = () => {
      game.bump(me, 'scried');
      game.emit('scry', { player: me });
    };
    if (!top.length) {
      finish();
      return;
    }
    const order = (cards: any[], where: string, then: (ordered: any[]) => void) =>
      cards.length < 2
        ? then(cards)
        : game.choose(
            me,
            `List these cards in the order they go on the ${where} of your library, the first one uppermost.`,
            options(cards),
            cards.length,
            cards.length,
            (ids: string[]) => then(ids.map(id => cards.find(card => card.id === id))),
          );
    game.choose(
      me,
      `Scry ${n}: you look at ${names(top)}. Choose the cards to put on the bottom of your library; the rest stay on top.`,
      options(top),
      0,
      top.length,
      (ids: string[]) => {
        player.library.splice(0, top.length);
        order(
          top.filter((card: any) => !ids.includes(card.id)),
          'top',
          kept =>
            order(
              top.filter((card: any) => ids.includes(card.id)),
              'bottom',
              sunk => {
                player.library.unshift(...kept);
                player.library.push(...sunk);
                game.event(`${player.name} scries ${n} and puts ${sunk.length} card(s) on the bottom.`);
                finish();
              },
            ),
        );
      },
      true,
    );
  };
  const secondDraw =
    (who: NonNullable<Trigger['when']>): NonNullable<Trigger['when']> =>
    (game, self, event) =>
      who(game, self, event) && game.players[event.player].stats.drawn === 2;

  // Exiles a permanent and returns its card at the beginning of the next end step under its owner's control.
  const blink = (game: G, permanent: any, ctx: { ctrl: number; name: string }) => {
    const { card, token: wasToken } = permanent;
    game.leave(permanent, 'exile');
    if (wasToken) {
      return;
    }
    game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
      if (game.players[card.owner].exile.includes(card) && game.take(card)) {
        game.enter(card, card.owner);
      }
    });
  };
  // Puts the top n cards of a player's library into their graveyard and hands them back.
  const mill = (game: G, who: number, n: number): any[] => {
    const player = game.players[who];
    const cards = player.library.splice(0, n);
    for (const gone of cards) {
      game.bury(gone);
    }
    game.bump(who, 'milled', cards.length);
    game.event(`${player.name} mills ${names(cards)}.`);
    return cards;
  };
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  // True when the same ability of this permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);

  // The Equipment token two of the Dwarves make; its text is the quoted part of the card that makes it.
  const axe = () =>
    TOKENS.Axe
      ? 'Axe'
      : namedToken('Axe', {
          types: ['artifact'],
          subtypes: ['Equipment'],
          typeLine: 'Token Artifact — Equipment',
          text: clean(def('Iron Hills Blacksmith')).split('"')[1],
          attach: { p: 1, t: 0, kws: [] },
          equip: parseCost('{2}'),
        });
  const equipped = (game: G, permanent: any) =>
    game.battlefield.some((gear: any) => gear.attached === permanent.id && sub(game, gear, 'Equipment'));

  // Plain effects in the DSL, written out so that no card wording is needed to make them.
  const drawOne: Effect = { op: 'draw', n: 1 };
  const gain = (n: number): Effect => ({ op: 'life', n });
  const drain = (n: number): Effect => ({ op: 'life', n: -n, each: 'opp' });
  const pumpSelf = (n: number): Effect => ({ op: 'pump', t: 'self', p: n, tt: n, kws: [] });
  const anySpell: TargetSpec[] = [{ zone: 'stack', filter: {} }];

  // ------------------------------------------------------------------ colourless

  defineCard('Long-Bodied Grey Dog', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Treasure', { tapped: true })),
      ),
    ),
  );
  defineCard('Old Thrush', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        gain(2),
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Search your library for a basic land card to put on top of it?', () => {
            let found: any;
            searchRevealed(
              game,
              ctx.ctrl,
              'a basic land card',
              basicLand,
              card => {
                found = card;
              },
              1,
              () => {
                if (found) {
                  game.players[ctx.ctrl].library.unshift(found);
                }
              },
            );
          }),
        ),
      ),
    ),
  );
  defineCard('Troop of Ponies', cardDef =>
    ability(
      cardDef,
      row(cardDef),
      { mana: '{2}', tap: true, sac: true },
      makeMode(
        after(row(cardDef)),
        [],
        fn((game, ctx) => {
          const found: any[] = [];
          // With one card found it is the one that goes onto the battlefield.
          const place = (land?: any) => {
            if (!land) {
              return;
            }
            game.enter(land, ctx.ctrl, { tapped: true });
            for (const other of found) {
              if (other !== land) {
                game.players[ctx.ctrl].hand.push(other);
              }
            }
          };
          searchRevealed(
            game,
            ctx.ctrl,
            'basic land cards',
            basicLand,
            card => found.push(card),
            2,
            () => {
              if (found.length < 2) {
                place(found[0]);
              } else {
                game.pickCards(
                  ctx.ctrl,
                  'Choose the land to put onto the battlefield tapped. The other goes to your hand.',
                  found,
                  1,
                  1,
                  ([land]: any[]) => place(land),
                );
              }
            },
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ white

  defineCard('Belladonna Took', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          // Counted for the permanent whoever controls it, so the count is kept in one place.
          const key = `took:${ctx.source}`;
          game.bump(0, key);
          const times = game.players[0].stats[key];
          if (times === 1) {
            game.life(ctx.ctrl, 1);
          } else if (times === 2) {
            game.draw(ctx.ctrl, 1);
          } else if (times === 3) {
            for (const each of creatures(game, ctx.ctrl)) {
              game.putCounters(each, '+1/+1', 1);
            }
          }
        }),
      ),
      youEnter((_game, _self, entering) => entering.token),
    ),
  );
  defineCard('Celebrate the Mountain-king', cardDef => recruits(cardDef, 'etb', rest(row(cardDef, 'recruit'))));
  defineCard('Dwarven Shortsword', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          createNamed(game, ctx.ctrl, dwarf(), {
            afterEntering: (made: any) => {
              const self = game.perm(ctx.source);
              if (!self) {
                return;
              }
              game.attach(self, made, true);
              game.event(`${game.label(self)} is attached to ${game.label(made)}.`);
            },
          });
        }),
      ),
    ),
  );
  defineCard('Eagle of the Great Shelf', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          const n = creatures(game, ctx.ctrl).filter((each: any) => each !== self).length;
          eot(self, { p: n, t: n });
        }),
      ),
    ),
  );
  defineCard('Esgaroth Garrison', cardDef => {
    hooks(cardDef).base = (game, permanent) => [creatures(game, permanent.ctrl).length, cardDef.toughness ?? 0];
    recruits(cardDef, 'etb', rest(row(cardDef, 'enters')));
  });
  defineCard('Fíli the Pathfinder', cardDef => {
    storiedCard(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.isCreature(permanent) && enduring(game, source.ctrl) && { p: 1, t: 1 },
    );
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, dwarf())),
      ),
      youEnter((game, self, entering) => entering === self || (!entering.token && sub(game, entering, 'Dwarf'))),
    );
  });
  defineCard('Gleaming Splendor', cardDef => {
    when(
      cardDef,
      'draw',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Treasure')),
      ),
      secondDraw(theirs),
    );
    // With two players in the game, the two target players are both of them.
    const player = (i: number): TargetSpec => ({
      zone: 'player',
      desc: `player P${i}`,
      pick: (game, ctrl) => (i === ctrl || !game.players[i].stats.hexproof ? [`P${i}`] : []),
    });
    ability(
      cardDef,
      row(cardDef, ': '),
      { mana: '{2}{W}' },
      makeMode(
        after(row(cardDef, ': ')),
        [player(0), player(1)],
        fn((game, ctx) => {
          for (const target of ctx.targets) {
            if (target) {
              game.draw(+target[1], 1);
            }
          }
        }),
      ),
    );
  });
  defineCard('Iron Hills Blacksmith', cardDef => {
    const made = axe();
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, made)),
      ),
    );
  });
  defineCard('Kíli the Resourceful', cardDef => {
    storiedCard(cardDef);
    withFreeEquip(cardDef, (game, permanent) => enduring(game, permanent.ctrl));
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')).replace(/ This ability triggers only once each turn\.$/, ''),
        [],
        drawOne,
      ),
      youEnter((game, self, entering) => entering !== self && sub(game, entering, 'Dwarf', 'Equipment')),
      true,
    );
  });
  defineCard('Lake-town Lookout', cardDef => recruits(cardDef, 'dies', rest(row(cardDef, 'dies'))));
  defineCard('Lake-town Toymaker', cardDef => {
    const enough = (game: G, ctrl: number) => game.players[ctrl].stats.drawn >= 2;
    when(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef)),
        [battlefield('another creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && enough(game, ctx.ctrl)) {
            eot(permanent, { p: 3, kws: ['first strike'] });
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enough(game, self.ctrl),
    );
  });
  defineCard('Magnificent End', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
    spell(cardDef, scripted(row(cardDef, 'damage')));
  });
  defineCard('Moment of Glory', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'counter'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.putCounters(permanent, '+1/+1', 1);
          }
          if (ctx.item?.from !== 'graveyard') {
            return;
          }
          for (const each of creatures(game, ctx.ctrl)) {
            if (each !== permanent) {
              game.putCounters(each, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard("The Mountain-king's Return", cardDef =>
    recruits(cardDef, 'chapter', chapter(cardDef, 'I'), { chapters: [1] }),
  );
  defineCard('Ori, Keeper of Songs', cardDef => {
    storiedCard(cardDef);
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && enduring(game, source.ctrl) && { p: 1, kws: ['vigilance'] },
    );
  });
  defineCard('The Queen of Dale', cardDef =>
    recruits(cardDef, 'castNoncreature', rest(row(cardDef)), {
      when: (game, self, event) => event.player !== self.ctrl && game.players[event.player].stats.noncreature === 1,
    }),
  );
  defineCard('Roads Go Ever, Ever On', cardDef => {
    cardDef.saga = 4;
    cardDef.triggers = [];
    const plains = (found: CardDef) => found.basic && found.subtypes.includes('Plains');
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'I'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          searchRevealed(
            game,
            ctx.ctrl,
            'basic Plains cards',
            plains,
            card => {
              game.players[card.owner].exile.push(card);
              if (self) {
                (self.held ??= []).push(card);
              }
            },
            2,
            () => game.life(ctx.ctrl, 2),
          );
        }),
      ),
      { chapters: [1] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'II'),
        [],
        fn((game, ctx) => {
          const held = (game.perm(ctx.source)?.held ?? []).filter((card: any) =>
            game.players[card.owner].exile.includes(card),
          );
          game.pickCards(
            ctx.ctrl,
            'Choose a card exiled with this Saga to put into its owner’s hand.',
            held,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      ),
      { chapters: [2, 3] },
    );
    const text = chapter(cardDef, 'IV');
    const pump = makeMode(
      rest(text),
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = mine(game, ctx.ctrl, each => sub(game, each, 'Plains')).length;
        if (permanent) {
          eot(permanent, { p: n, t: n });
        }
      }),
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        text,
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'attackAny',
            // The delayed ability has a target, so it is queued here as an ability of its own, and the engine's
            // targetless version of a this-turn trigger is never used.
            test: (event: any) => {
              if (event.player === ctx.ctrl) {
                reflex(game, { ctrl: ctx.ctrl, name: cardDef.name }, pump);
              }
              return false;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: pump.text,
            fn: () => {},
          }),
        ),
      ),
      { chapters: [4] },
    );
  });
  defineCard('Settle the Wreckage', cardDef =>
    whole(
      cardDef,
      [{ zone: 'player' }],
      fn((game, ctx) => {
        const target = ctx.targets[0];
        if (!target) {
          return;
        }
        const who = +target[1];
        const attacking = mine(game, who, each => game.combat?.attackers.some((attack: any) => attack.id === each.id));
        game.leaveAll(attacking.map((perm: any) => ({ perm, to: 'exile' })));
        if (!attacking.length) {
          return;
        }
        game.may(
          who,
          `Search your library for up to ${attacking.length} basic land card(s) to put onto the battlefield tapped?`,
          () =>
            search(
              game,
              who,
              'basic land cards',
              basicLand,
              card => game.enter(card, who, { tapped: true }),
              attacking.length,
            ),
        );
      }),
    ),
  );
  defineCard('Stone by Sunlight', cardDef => {
    const [destroy, stone] = bullets(cardDef);
    spell(
      cardDef,
      scripted(destroy),
      makeMode(
        stone,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { add: ['artifact'], kws: ['indestructible'] });
          }
        }),
      ),
    );
  });
  defineCard('An Unexpected Party // At the Door', cardDef => {
    noteAsEnters(cardDef, `Choose a creature type for ${cardDef.name.split(' // ')[0]}.`, creatureTypes);
    boost(
      cardDef,
      (game, source, permanent) =>
        !!source.note &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, source.note) && { p: 2, t: 2 },
    );
  });
  defineCard('Gaze in Wonder', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature'), battlefield('creature', { optional: true })],
        { op: 'tap', t: 0 },
        { op: 'tap', t: 1 },
      ),
    );
    distinct(cardDef);
  });
  defineCard('Velvetwing Butterflies // Gaze in Wonder', () => {});
  defineCard('Vow to Erebor', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.untap(permanent);
        eot(permanent, { p: 2, t: 2 });
        if (!sub(game, permanent, 'Dwarf')) {
          return;
        }
        game.pickPerms(
          ctx.ctrl,
          `You may attach an Equipment you control to ${game.label(permanent)}.`,
          mine(game, ctx.ctrl, each => sub(game, each, 'Equipment')),
          0,
          1,
          ([gear]: any[]) => {
            if (!gear) {
              return;
            }
            game.attach(gear, permanent, true);
            game.event(`${game.label(gear)} is attached to ${game.label(permanent)}.`);
          },
        );
      }),
    ),
  );

  // ------------------------------------------------------------------ blue

  const typesOf = (game: G, permanent: any) =>
    ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'].filter(type =>
      game.hasType(permanent, type),
    );
  defineCard("Burglar's Plot", cardDef => {
    const nonland = battlefield('nonland permanent');
    const share = (game: G, ids: (string | null)[]) => {
      const [first, second] = ids.map(id => game.perm(id));
      return (
        first && second && first !== second && typesOf(game, first).some(type => typesOf(game, second).includes(type))
      );
    };
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [nonland, nonland],
        fn((game, ctx) => {
          // Both must still be legal targets, or nothing is exchanged.
          if (!share(game, ctx.targets)) {
            return;
          }
          const [first, second] = ctx.targets.map((id: string) => game.perm(id));
          const [was, other] = [first.ctrl, second.ctrl];
          game.gainControl(first, other);
          game.gainControl(second, was);
        }),
      ),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      share(game, choice.targets) ? null : 'The two targets must be different permanents that share a card type.';
  });
  defineCard("Bilbo, Luckwearer // Burglar's Plot", cardDef =>
    boost(cardDef, (_game, source, permanent) => permanent === source && { kws: ["can't be blocked"] }),
  );
  defineCard('Take a Glance', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
    ),
  );
  defineCard('Bilbo Baggins, Burglar // Take a Glance', () => {});
  defineCard("Elvenking's Harper", cardDef =>
    ability(
      cardDef,
      row(cardDef),
      { mana: '{4}{U}' },
      makeMode(
        after(row(cardDef)),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    ),
  );
  defineCard("Enchanted River's Grasp", cardDef => {
    flag(cardDef, 'freeze');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          // CR 608.2h: an Aura that has left still tells what it enchanted.
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (!host) {
            return;
          }
          game.tap(host);
          host.counters = {};
        }),
      ),
    );
    // The Aura's static effect starts as it enters, before its trigger resolves.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (!host) {
        return;
      }
      blankWhile(host, source);
    };
  });
  defineCard('Fateful Discovery', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef)), [], drawOne),
      youEnter((game, _self, entering) => game.hasType(entering, 'artifact')),
    );
  });
  defineCard('Gandalf, Wandering Wizard', cardDef =>
    ability(
      cardDef,
      row(cardDef, ': '),
      {
        mana: '{6}',
        // Who owns him is noted as the ability is activated, in case he has left by the time it resolves.
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            Object.assign(paid, { owner: permanent.card.owner });
            next();
          },
        },
      },
      makeMode(
        after(row(cardDef, ': ')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const owner = ctx.paid?.owner ?? ctx.ctrl;
          if (self) {
            game.leave(self, 'bottom');
            game.shuffle(game.players[owner].library);
          }
          game.draw(owner, 3);
        }),
      ),
    ),
  );
  defineCard('Great Gilded Boat', cardDef => {
    withCrew(cardDef, 2);
    recruits(cardDef, 'attackAny', rest(row(cardDef, 'Whenever')));
  });
  defineCard('Lakeshore Apothecary', cardDef =>
    when(
      cardDef,
      'draw',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }),
      secondDraw(yours),
    ),
  );
  defineCard('Gone Fishing', cardDef => {
    const own = pickOf(
      'a creature or land you control',
      (game, permanent, ctrl) =>
        permanent.ctrl === ctrl && (game.isCreature(permanent) || game.hasType(permanent, 'land')),
    );
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [own, own],
        fn((game, ctx) => {
          const chosen = ctx.targets.map((id: string) => game.perm(id)).filter(Boolean);
          const cards = chosen.filter((each: any) => !each.token).map((each: any) => each.card);
          game.leaveAll(chosen.map((perm: any) => ({ perm, to: 'exile' })));
          game.enterAll(
            cards
              .filter((card: any) => game.players[card.owner].exile.includes(card) && game.take(card))
              .map((card: any) => ({ card, ctrl: card.owner })),
          );
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Lake-town Mariners // Gone Fishing', () => {});
  defineCard('Long Lake Nuisance', cardDef => recruits(cardDef, 'etb', rest(row(cardDef, 'enters'))));
  defineCard('The Lord of the Eagles', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      Math.max(
        0,
        creatures(game, playerIndex)
          .filter((each: any) => game.kws(each).has('flying'))
          .reduce((total: number, each: any) => total + game.power(each), 0),
      );
  });
  const fullYards = (game: G) => game.players.filter((player: any) => player.graveyard.length >= 7).length;
  defineCard("Master's Councillors", cardDef => {
    boost(cardDef, (game, source, permanent) => permanent === source && { p: 2 * fullYards(game) });
    when(
      cardDef,
      'draw',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            mill(game, +ctx.targets[0][1], 3);
          }
        }),
      ),
      secondDraw(yours),
    );
  });
  defineCard('Mirkwood Meditator', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.may(ctx.ctrl, `Have ${game.label(self)}'s base power and toughness become 4/2 until end of turn?`, () =>
            eot(self, { base: [4, 2] }),
          );
        }),
      ),
    ),
  );
  defineCard('Speak Secrets', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const cards = mill(game, ctx.ctrl, 4).filter((card: any) => isSpellCard(def(card.name)));
          game.pickCards(
            ctx.ctrl,
            'Choose an instant or sorcery card from among the milled cards to put into your hand.',
            cards,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Most Decrepit Old Bird // Speak Secrets', () => {});
  defineCard('Plunder the Trollshaws', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Draw'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.item?.from === 'graveyard' ? 2 : 1)),
      ),
    ),
  );
  defineCard('Riddles in the Dark', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 4);
        if (!top.length) {
          return;
        }
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. Choose the cards of the face-down pile; the others make the face-up pile.`,
          top,
          0,
          top.length,
          (down: any[]) => {
            const shown = top.filter((card: any) => !down.includes(card));
            game.event(
              `${player.name} makes a face-up pile of ${names(shown)} and a face-down pile of ${down.length}.`,
            );
            game.choose(
              1 - ctx.ctrl,
              `Face-up pile: ${names(shown)}. Face-down pile: ${down.length} card(s). Choose the pile ${player.name} puts into their hand; the other goes to their graveyard.`,
              [
                { id: 'up', label: 'The face-up pile' },
                { id: 'down', label: 'The face-down pile' },
              ],
              1,
              1,
              ([id]: string[]) => {
                player.hand.push(...(id === 'up' ? shown : down));
                for (const gone of id === 'up' ? down : shown) {
                  game.bury(gone);
                }
                game.event(`${player.name} takes the face-${id} pile.`);
              },
            );
          },
        );
      }),
    ),
  );
  const ownCreatureOrLand = (optional = false) =>
    pickOf(
      'a creature or land you control',
      (game, permanent, ctrl) =>
        permanent.ctrl === ctrl && (game.isCreature(permanent) || game.hasType(permanent, 'land')),
      optional,
    );
  defineCard('Roll-Roll-Roll-Roll', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'I'),
        [ownCreatureOrLand(true)],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
      { chapters: [1, 2, 3, 4] },
    ),
  );
  // The mana value of a spell on the stack, which counts what was chosen for X.
  const spellValue = (item: any) => def(item.face ?? item.card?.name ?? item.name).mv + (item.x ?? 0);
  defineCard('Sound the Trumpets', cardDef =>
    whole(
      cardDef,
      anySpell,
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (!item) {
          return;
        }
        const small = spellValue(item) <= 2;
        game.exec({ op: 'counter', t: 0 }, ctx);
        if (small) {
          recruitNow(game, ctx.ctrl);
        }
      }),
    ),
  );
  defineCard("Thranduil's Decree", cardDef =>
    whole(
      cardDef,
      anySpell,
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (!item) {
          return;
        }
        const lasting = isPermanent(def(item.face ?? item.card?.name ?? item.name));
        game.exec({ op: 'counter', t: 0 }, ctx);
        const { card } = item;
        if (game.stack.includes(item) || !lasting || !card || item.copy) {
          return;
        }
        const owner = game.players[card.owner];
        if (!owner.graveyard.includes(card) && !owner.exile.includes(card)) {
          return;
        }
        game.move(card, 'exile');
        game.grant(card, { by: ctx.ctrl, zone: 'exile', free: true });
        game.event(`${card.name} is exiled, and ${game.pname(ctx.ctrl)} may cast it without paying its mana cost.`);
      }),
    ),
  );
  defineCard('Uneasy Partings', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const permanent = game.perm(targets[0]);
      const attacking = permanent && game.combat?.attackers.some((attack: any) => attack.id === permanent.id);
      return attacking && !permanent.token ? 1 : 0;
    };
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'owner'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.choose(
            permanent.card.owner,
            `Put ${game.label(permanent)} on the top or the bottom of your library.`,
            [
              { id: 'top', label: 'On top' },
              { id: 'bottom', label: 'On the bottom' },
            ],
            1,
            1,
            ([id]: string[]) => {
              if (game.here(permanent)) {
                game.leave(permanent, id);
              }
            },
          );
        }),
      ),
    );
  });
  defineCard("Wizard's Staff", cardDef => {
    // Prowess is given to the equipped creature as an ability the Staff carries for it, and the Staff's second
    // ability makes that one trigger twice like the creature's own.
    // ponytail: the prowess ability is controlled by the Staff's controller, who is the creature's controller
    // unless the two have been separated by a control change.
    when(
      cardDef,
      'castNoncreature',
      makeMode(
        'Prowess: the equipped creature gets +1/+1 until end of turn.',
        [],
        fn((game, ctx) => {
          // The prowess is the creature's, so it still resolves if the Staff has left (CR 608.2h).
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            eot(host, { p: 1, t: 1 });
          }
        }),
      ),
      (game, self, event) => game.perm(self.attached)?.ctrl === event.player,
    );
    hooks(cardDef).trigX = (_game, source, permanent) =>
      source.attached && (permanent.id === source.attached || permanent === source) ? 1 : 0;
    ability(
      cardDef,
      row(cardDef, 'Equip Wizard'),
      { mana: '{1}' },
      makeMode(
        'Attach to target Wizard you control.',
        [
          pickOf(
            'a Wizard creature you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && sub(game, permanent, 'Wizard'),
          ),
        ],
        { op: 'attach', t: 0 },
      ),
      { sorcery: true },
    );
  });

  // ------------------------------------------------------------------ black

  defineCard("Azog, Moria's Ruin", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('another creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const [who, power] = [permanent.ctrl, game.power(permanent)];
          game.destroy(permanent);
          amassNow(game, who, Math.max(0, power));
          if (who === ctx.ctrl) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Crude Bent Blade', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const who = +ctx.targets[0][1];
          const options = creatures(game, who).filter((each: any) => game.canSacrifice(each));
          game.pickPerms(who, 'Choose a creature to sacrifice.', options, 1, 1, ([chosen]: any[]) => {
            if (chosen) {
              game.sacrifice(chosen);
            }
          });
        }),
      ),
    ),
  );
  defineCard('Desolation Prowler', cardDef =>
    ability(
      cardDef,
      row(cardDef),
      {
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= 2,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -2);
            next();
          },
        },
      },
      makeMode(after(row(cardDef)).replace(/ Activate only.*$/, ''), [], pumpSelf(2)),
      { once: true },
    ),
  );
  defineCard('Down, Down to Goblin-town', cardDef =>
    trig(cardDef, 'chapter', makeMode(chapter(cardDef, 'II'), [], amassFx(1)), { chapters: [2] }),
  );
  defineCard('Dreaded Bat-Cloud', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (game.players[playerIndex].stats.died ? 3 : 0);
  });
  defineCard('Gathering of Darkness', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replaceAll('\n', ' '),
        scripted(row(cardDef, 'Return')).targets,
        ...effectsOf(row(cardDef, 'Return')),
        amassFx(3),
      ),
    ),
  );
  defineCard('Gnashing of Teeth', cardDef => {
    const [shrink, plague] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        shrink,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: -5, t: -5, kws: ['exile instead'] });
          }
        }),
      ),
      makeMode(
        plague,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          for (const each of creatures(game, +ctx.targets[0][1])) {
            eot(each, { p: -1, t: -1 });
          }
        }),
      ),
    );
  });
  defineCard('Gollum, Riddle Master', cardDef => {
    noteAsEnters(
      cardDef,
      `Choose odd or even for ${cardDef.name}.`,
      () => [
        { id: 'odd', label: 'Odd' },
        { id: 'even', label: 'Even' },
      ],
      parity => ({ parity, chosen: [] }),
    );
    const [grow, leech, learn] = bullets(cardDef);
    const effects: Effect[][] = [[{ op: 'counters', n: 1, t: 'self', kind: '+1/+1' }], [drain(2), gain(2)], [drawOne]];
    // A mode is spent once an ability with it has resolved, and while one with it is waiting on the stack.
    const modes: Mode[] = [grow, leech, learn].map((text, i) => {
      const mode: Mode = makeMode(
        text,
        [],
        fn((game, ctx) => game.perm(ctx.source)?.note?.chosen.push(i)),
        ...effects[i],
      );
      mode.ok = (game, self) =>
        !self?.note?.chosen.includes(i) &&
        !game.stack.some((item: any) => self && item.source === self.id && item.mode === mode);
      return mode;
    });
    trig(cardDef, 'cast', modes, {
      when: (_game, self, event) =>
        event.player !== self.ctrl &&
        !!self.note &&
        (spellValue(event.item) % 2 === 1 ? 'odd' : 'even') === self.note.parity,
    });
  });
  defineCard('Meager Meal', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature', { optional: true }), { zone: 'player' }],
        { op: 'counters', n: 1, t: 0, kind: '+1/+1' },
        fn((game, ctx) => {
          if (ctx.targets[1]) {
            game.life(+ctx.targets[1][1], 2);
          }
        }),
      ),
    ),
  );
  defineCard('Gollum, Silent Slinker // Meager Meal', () => {});
  // Cost: sacrifice a permanent you control that passes the test, for an ability that also costs mana. It can be
  // paid only when something is left to sacrifice once the mana is.
  const sacWith = (what: string, mana: string, test: (game: G, permanent: any) => boolean) => ({
    can: (game: G, _holder: any, playerIndex: number) =>
      mine(game, playerIndex, each => test(game, each) && game.canSacrifice(each)).some(
        (each: any) => !!game.plan(playerIndex, parseCost(mana), 0, [each.id]),
      ),
    pay: (game: G, _holder: any, playerIndex: number, _paid: any, next: () => void) => {
      const options = mine(game, playerIndex, each => test(game, each) && game.canSacrifice(each));
      // ponytail: the mana is paid first and automatically; if it used up the only thing that could be
      // sacrificed while another way to pay existed, the ability goes ahead with nothing sacrificed.
      if (!options.length) {
        next();
      } else {
        game.pickPerms(playerIndex, `Choose ${what} to sacrifice.`, options, 1, 1, ([chosen]: any[]) => {
          game.sacrifice(chosen);
          next();
        });
      }
    },
  });
  defineCard('Gollum the Abandoned', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [
          {
            zone: 'gy',
            optional: true,
            desc: "a card in an opponent's graveyard",
            pick: (game, ctrl) => game.players[1 - ctrl].graveyard.map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'exile');
          }
        }),
        drain(2),
      ),
    );
    const text = row(cardDef, 'Sacrifice');
    cardDef.zoneAbs = [
      ...(cardDef.zoneAbs ?? []),
      {
        zone: 'graveyard',
        ab: {
          cost: {
            mana: parseCost('{2}'),
            extra: sacWith(
              'an artifact or creature',
              '{2}',
              (game, each) => game.isCreature(each) || game.hasType(each, 'artifact'),
            ),
          },
          text,
          sorcery: true,
          modes: [
            makeMode(
              after(text).replace(/ Activate only.*$/, ''),
              [],
              fn((game, ctx) => {
                if (game.same(ctx.paid?.ref)) {
                  game.move(ctx.paid.card, 'hand');
                }
              }),
            ),
          ],
        },
      },
    ];
  });
  defineCard('Great Fierce Bee', cardDef =>
    when(
      cardDef,
      'otherCreatureDies',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
      (game, self, event) => event.perm !== self && !waiting(game, self, 'otherCreatureDies'),
    ),
  );
  defineCard('Clap! Snap!', cardDef => spell(cardDef, makeMode(clean(cardDef), [], amassFx(2))));
  defineCard('Great Ugly-Looking Goblin // Clap! Snap!', () => {});
  const ferocious = (cardDef: CardDef, ...effects: Effect[]) =>
    when(
      cardDef,
      'attacks',
      makeMode(rest(row(cardDef, 'Whenever')), [], ...effects),
      (game, self, event) =>
        event.perm === self && creatures(game, self.ctrl).some((each: any) => game.power(each) >= 4),
    );
  defineCard('Nighthowl Pursuer', cardDef => ferocious(cardDef, pumpSelf(2)));
  defineCard('Rage into the Valley', cardDef =>
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), [], ...effectsOf(row(cardDef, 'draw')), amassFx(2))),
  );
  defineCard('Ravening Warg', cardDef => ferocious(cardDef, gain(2)));
  defineCard('Rhovanion Rampager', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice another creature.',
            creatures(game, ctx.ctrl).filter((each: any) => each !== self && game.canSacrifice(each)),
            0,
            1,
            ([chosen]: any[]) => {
              if (!chosen) {
                return;
              }
              const power = game.power(chosen);
              if (!game.sacrifice(chosen)) {
                return;
              }
              if (self && game.here(self) && power > 0) {
                game.putCounters(self, '+1/+1', power);
              }
            },
          );
        }),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => amassNow(game, ctx.ctrl, Math.max(0, game.power(ctx.ev.perm)))),
      ),
    );
  });

  // ------------------------------------------------------------------ red

  const dwarfEnters = youEnter((game, self, entering) => entering === self || sub(game, entering, 'Dwarf'));
  defineCard('Balin, Loremaster', cardDef => {
    storiedCard(cardDef);
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const finish = (n: number) => {
            game.draw(ctx.ctrl, n);
            if (n && enduring(game, ctx.ctrl)) {
              game.damagePlayer(1 - ctx.ctrl, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
            }
          };
          game.may(ctx.ctrl, 'Discard your hand?', () => {
            const n = player.hand.length;
            game.discardCards(ctx.ctrl, [...player.hand]);
            finish(n);
          });
        }),
      ),
      dwarfEnters,
    );
  });
  defineCard('Bothersome Noisemaker', cardDef =>
    trig(cardDef, 'castNoncreature', makeMode(rest(row(cardDef)), [], amassFx(1))),
  );
  defineCard('Dáin Ironfoot', cardDef => {
    const [make, attach] = row(cardDef, 'enters').split(/(?<=\.) (?=When you do)/);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(make),
        [],
        fn((game, ctx) => {
          createNamed(game, ctx.ctrl, axe(), {
            afterEntering: (made: any) =>
              reflex(
                game,
                ctx,
                makeMode(
                  rest(attach),
                  [battlefield('creature you control')],
                  fn((_game, inner) => {
                    const host = game.perm(inner.targets[0]);
                    if (!host || !game.here(made)) {
                      return;
                    }
                    game.attach(made, host, true);
                    game.event(`${game.label(made)} is attached to ${game.label(host)}.`);
                  }),
                ),
              ),
          });
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn(game => {
          for (const attack of game.combat?.attackers ?? []) {
            const each = game.perm(attack.id);
            if (each && equipped(game, each)) {
              eot(each, { kws: ['double strike'] });
            }
          }
        }),
      ),
    );
  });
  defineCard('Getaway Barrel', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 13);
          game.event(`${player.name} reveals ${names(top)}.`);
          const [found] = game.shuffle(top.filter((card: any) => def(card.name).types.includes('creature')));
          if (found) {
            game.enter(found, ctx.ctrl);
          }
          game.bottomRandom(
            ctx.ctrl,
            top.filter((card: any) => card !== found),
          );
        }),
      ),
      (_game, self, event) => event.perm === self && event.to === 'graveyard',
    ),
  );
  defineCard('Easy Pickings', cardDef =>
    spell(cardDef, makeMode(clean(cardDef), [], { op: 'damageAll', n: 1, opp: true })),
  );
  defineCard('Glóin the Mighty // Easy Pickings', () => {});
  defineCard('Goblin-town Flunkies', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], amassFx(1))),
  );
  defineCard('Iron Hills Stalwart', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('Equipment you control'), battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const [gear, host] = ctx.targets.map((id: string | null) => game.perm(id));
          if (!gear || !host || gear === host) {
            return;
          }
          game.attach(gear, host, true);
          game.event(`${game.label(gear)} is attached to ${game.label(host)}.`);
        }),
      ),
    ),
  );
  defineCard("Last Light of Durin's Day", cardDef => {
    const dragon = (found: CardDef) => found.subtypes.includes('Dragon');
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, 'quest', 1);
          if ((self.counters.quest ?? 0) < 6 || !game.here(self) || !game.sacrifice(self)) {
            return;
          }
          const player = game.players[ctx.ctrl];
          const land = (card: any) => game.enter(card, ctx.ctrl);
          game.pickCards(
            ctx.ctrl,
            'Choose a Dragon card from your hand to put onto the battlefield, or none to search your library instead.',
            player.hand.filter((card: any) => dragon(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.take(card);
                land(card);
              } else {
                game.may(ctx.ctrl, 'Search your library for a Dragon card?', () =>
                  search(game, ctx.ctrl, 'a Dragon card', dragon, land),
                );
              }
            },
          );
        }),
      ),
      youEnter((game, _self, entering) => sub(game, entering, 'Mountain')),
    );
  });
  defineCard('The Misty Mountains Cold', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'I'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Treasure')),
        // A second effect, so the count waits for any question about the Treasure being created.
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const hoard = mine(game, ctx.ctrl, each => sub(game, each, 'Treasure')).length;
          if (hoard < 4 || !self || !game.sacrifice(self)) {
            return;
          }
          createNamed(game, ctx.ctrl, tokenName('Dragon', 6, 6, ['R'], ['Dragon'], false, ['flying']));
        }),
      ),
      { chapters: [1, 2, 3, 4] },
    ),
  );
  defineCard('Misty Mountains Raider', cardDef =>
    trig(cardDef, 'attackAny', makeMode(rest(row(cardDef)), [], amassFx(2))),
  );
  defineCard('Óin the Brave', cardDef => {
    storiedCard(cardDef);
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && enduring(game, source.ctrl) && { p: 1, kws: ['haste'] },
    );
  });
  defineCard('Pinecone Strike', cardDef => {
    const [burn, smash] = bullets(cardDef);
    const first = makeMode(
      burn,
      [battlefield('creature')],
      { op: 'damage', n: 3, t: 0 },
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { kws: ['exile instead'] });
        }
      }),
    );
    const second = makeMode(
      smash,
      [pickOf('an artifact token', (game, permanent) => permanent.token && game.hasType(permanent, 'artifact'))],
      { op: 'destroy', t: 0 },
    );
    spell(cardDef, first, second, both(first, second));
  });
  defineCard('Smaug the Magnificent', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, each => sub(game, each, 'Treasure')).length;
          if (n) {
            game.exec({ op: 'damage', n, t: 0 }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Snowslope Hunter', cardDef =>
    ability(
      cardDef,
      row(cardDef),
      {
        extra: sacOne(
          'another creature or artifact',
          (game, each, self) => each !== self && (game.isCreature(each) || game.hasType(each, 'artifact')),
        ),
      },
      makeMode(after(row(cardDef)).replace(/ Activate only.*$/, ''), [], { op: 'impulse', n: 1 }),
      {
        once: true,
        only: (game, _permanent, playerIndex) =>
          game.active === playerIndex ? null : 'That ability can be activated only during your turn.',
      },
    ),
  );
  defineCard('Stone-Giant of High Pass', cardDef => {
    const boulder = namedToken('Stone Boulder', {
      types: ['artifact', 'creature'],
      subtypes: ['Wall'],
      typeLine: 'Token Artifact Creature — Wall',
      power: 3,
      toughness: 1,
      keywords: ['defender'],
      text: 'defender',
    });
    const mode = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      fn((game, ctx) => createNamed(game, ctx.ctrl, boulder)),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Tidings of War', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Amass'),
        [],
        fn((game, ctx) => amassNow(game, ctx.ctrl, ctx.item?.from === 'graveyard' ? 3 : 1)),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  // Looks at the top n cards, takes up to one that passes the test, and puts the rest on the bottom at random.
  const dig = (game: G, playerIndex: number, n: number, test: (cardDef: CardDef) => boolean) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      playerIndex,
      `You see ${names(top)}. Choose up to one card to take; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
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
  const landCount = (game: G, playerIndex: number) => game.lands(playerIndex).length;
  defineCard('Till and Tend', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => game.bump(ctx.ctrl, 'extraLand')),
      ),
    ),
  );
  defineCard('Beorn, Reluctant Host // Till and Tend', () => {});
  defineCard('Beorn the Fierce', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Bear') && { p: 2, t: 2 },
    );
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'At the beginning')),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.putCounters(permanent, 'trample', 1);
            if (!sub(game, permanent, 'Bear')) {
              permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], add: ['Bear'] }];
            }
          }
          if (mine(game, ctx.ctrl, each => sub(game, each, 'Bear')).length >= 3) {
            game.draw(ctx.ctrl, 2);
          }
        }),
      ),
    );
  });
  defineCard("Beorn's Hospitality", cardDef => {
    // The power and toughness it is given count only once it is a creature, which only this ability makes it.
    hooks(cardDef).base = (game, permanent) => [landCount(game, permanent.ctrl), landCount(game, permanent.ctrl)];
    ability(
      cardDef,
      row(cardDef, ': '),
      { mana: '{5}{G}{G}' },
      makeMode(
        after(row(cardDef, ': ')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          // Made a creature for good once, even if another effect has it a creature for now.
          if (self && !self.perma?.some((mod: any) => mod.add?.includes('creature'))) {
            self.perma = [...(self.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature', 'Bear'] }];
          }
        }),
      ),
    );
  });
  defineCard('Boughside Wanderers', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters, look')),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, isPermanent)),
      ),
    ),
  );
  defineCard('Cantankerous Keepers', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => mine(game, playerIndex, each => sub(game, each, 'Elf')).length;
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (const card of mill(game, ctx.ctrl, 4)) {
            // Only the cards that are in the graveyard, not those a replacement sent elsewhere.
            const there = game.players[card.owner].graveyard.includes(card);
            if (there && def(card.name).subtypes.includes('Elf')) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
    );
  });
  defineCard('Dancing from Dark to Dawn', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'cast')),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = spellValue(ctx.ev.item);
          if (permanent && n > 0) {
            game.putCounters(permanent, '+1/+1', n);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && event.d.types.includes('creature'),
    ),
  );
  defineCard('Down in the Valley', cardDef => {
    const gained = chapter(cardDef, 'II');
    trig(
      cardDef,
      'chapter',
      makeMode(
        gained,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            self.note = 'landfall';
          }
        }),
      ),
      { chapters: [2] },
    );
    when(
      cardDef,
      'landfall',
      makeMode(
        rest(gained.split('"')[1]),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, tokenName('Elf', 1, 1, ['G'], ['Elf'], false, []))),
      ),
      (_game, self, event) => self.note === 'landfall' && event.perm.ctrl === self.ctrl,
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'III'),
        [],
        fn((game, ctx) => {
          for (const each of mine(game, ctx.ctrl, elf => sub(game, elf, 'Elf'))) {
            eot(each, { p: 1, kws: ['vigilance'] });
          }
        }),
      ),
      { chapters: [3, 4] },
    );
  });
  defineCard("Galion, Elvenking's Butler", cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [battlefield('another creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const self = game.perm(ctx.source) ?? ctx.ev.perm;
          if (permanent) {
            eot(permanent, { base: [game.power(self), game.toughness(self)] });
          }
        }),
      ),
    ),
  );
  defineCard('Little Bear', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('another creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.untap(permanent);
          if (sub(game, permanent, 'Bear')) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Mirkwood Pathmaker', cardDef => {
    hooks(cardDef).base = (game, permanent) => [landCount(game, permanent.ctrl), landCount(game, permanent.ctrl)];
  });
  const fierce = (game: G, ctrl: number) => creatures(game, ctrl).some((each: any) => game.power(each) >= 4);
  defineCard('Nasty Little Rabbit', cardDef =>
    when(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef)),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && fierce(game, ctx.ctrl)) {
            game.putCounters(self, '+1/+1', 1);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && fierce(game, self.ctrl),
    ),
  );
  defineCard('The Notary Hobbits', cardDef => {
    when(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enter')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source) ?? ctx.ev.perm;
          if (self.token) {
            return;
          }
          game.createTokens(ctx.ctrl, [{ copyOf: self, n: 2, nonLegend: true }]);
        }),
      ),
      (_game, self, event) => event.perm === self && !self.token,
    );
    // Its mana ability makes one colourless mana for each Halfling, so it is offered to the engine's payer as that
    // many units from this one permanent for as long as the permanent is there with its abilities.
    hooks(cardDef).entering = (game, permanent) =>
      game.lasting.push({
        until: (now: G) => !now.here(permanent),
        boost: (other: any) =>
          other === permanent && game.defOf(permanent).h
            ? {
                p: 0,
                t: 0,
                kws: [],
                mana: mine(game, permanent.ctrl, each => sub(game, each, 'Halfling')).map(() => ['C']),
              }
            : undefined,
      });
  });
  defineCard('Old Fat Spider', cardDef =>
    when(
      cardDef,
      'targeted',
      makeMode(rest(row(cardDef, 'becomes the target')), [], drawOne),
      (_game, self, event) => event.perm === self && event.by !== self.ctrl,
    ),
  );
  defineCard('Part in Friendship', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef)).replace(/ This ability triggers only once each turn\.$/, ''),
        [],
        fn((game, ctx) => {
          const { hit: found, rest: others } = game.digUntil(ctx.ctrl, (each: CardDef) =>
            each.types.includes('creature'),
          );
          game.event(`${game.pname(ctx.ctrl)} reveals ${names([...others, ...found])}.`);
          for (const card of found) {
            if (def(card.name).mv <= landCount(game, ctx.ctrl)) {
              game.enter(card, ctx.ctrl);
            } else {
              game.players[ctx.ctrl].hand.push(card);
            }
          }
          game.bottomRandom(ctx.ctrl, others);
        }),
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl && !event.perm.token,
      true,
    ),
  );
  defineCard('Quarrel', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      fn((game, ctx) => {
        const [mineOne, theirOne] = ctx.targets.map((id: string | null) => game.perm(id));
        if (mineOne && theirOne) {
          hit(game, mineOne, theirOne, game.power(mineOne));
        }
      }),
    ),
  );
  defineCard('Through the Forest Gate', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.slice(0, 20);
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. Choose any number of land cards to put onto the battlefield tapped.`,
          top.filter((card: any) => isLand(def(card.name))),
          0,
          top.length,
          (cards: any[]) => {
            game.enterAll(
              cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })),
            );
            game.shuffle(player.library);
            game.life(ctx.ctrl, 8);
          },
        );
      }),
    ),
  );
  defineCard('Troll Negotiations', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      fn((game, ctx) => {
        const [mineOne, theirOne] = ctx.targets.map((id: string | null) => game.perm(id));
        if (!mineOne) {
          return;
        }
        game.putCounters(mineOne, '+1/+1', 2);
        if (!theirOne) {
          return;
        }
        const [power, back] = [game.power(mineOne), game.power(theirOne)];
        const [kws, backKws] = [game.kws(mineOne), game.kws(theirOne)];
        game.damagePerm(theirOne, power, kws, mineOne.ctrl, mineOne);
        game.damagePerm(mineOne, back, backKws, theirOne.ctrl, theirOne);
      }),
    ),
  );
  defineCard('Wargling', cardDef =>
    ferocious(
      cardDef,
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        if (self) {
          eot(self, { p: 1 });
        }
        for (const each of creatures(game, ctx.ctrl)) {
          eot(each, { kws: ['trample'] });
        }
      }),
    ),
  );
  defineCard('Wilderland Scrounger', cardDef =>
    ferocious(
      cardDef,
      fn((game, ctx) => {
        for (const each of creatures(game, ctx.ctrl)) {
          game.putCounters(each, '+1/+1', 1);
        }
      }),
    ),
  );
  defineCard('Wood Elves', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a Forest card',
            found => found.subtypes.includes('Forest'),
            card => game.enter(card, ctx.ctrl),
          ),
        ),
      ),
    ),
  );

  // ------------------------------------------------------------------ more than one colour

  // Cost: pay life.
  const payLife = (n: number) => ({
    can: (game: G, _holder: any, playerIndex: number) => game.players[playerIndex].life >= n,
    pay: (game: G, _holder: any, playerIndex: number, _paid: any, next: () => void) => {
      game.payLife(playerIndex, n);
      next();
    },
  });
  const attachTo = (game: G, gear: any, host: any) => {
    Object.assign(gear, { attached: host.id });
    game.event(`${game.label(gear)} is attached to ${game.label(host)}.`);
  };
  // Hone counters: each one on an Equipment gives the equipped creature +1/+0. The rule belongs to the counter and
  // not to the card that made it, so it is switched on for the rest of the game the first time one is made.
  const hone = (game: G, gear: any, n: number) => {
    if (n > 0) {
      game.putCounters(gear, 'hone', n);
    }
    if (game.honing) {
      return;
    }
    Object.assign(game, { honing: true });
    game.lasting.push({
      until: () => false,
      boost: (permanent: any) => {
        const total = game.battlefield
          .filter((each: any) => each.attached === permanent.id && each.counters.hone && sub(game, each, 'Equipment'))
          .reduce((sum: number, each: any) => sum + each.counters.hone, 0);
        return total ? { p: total, t: 0, kws: [] } : undefined;
      },
    });
  };
  const another = (game: G, source: any, type: string) =>
    mine(game, source.ctrl, each => each !== source && sub(game, each, type)).length > 0;

  defineCard('Bard the Bowman', cardDef =>
    when(
      cardDef,
      'draw',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          eot(permanent, { kws: ['lifelink'] });
        }),
      ),
      secondDraw(yours),
    ),
  );
  defineCard("Bard's Company", cardDef => {
    // It may be cast at any time a spell with flash could be, and the card itself refuses when the condition fails.
    cardDef.keywords.push('flash');
    hooks(cardDef).castable = (game, playerIndex) =>
      game.sorceryTime(playerIndex) || mine(game, playerIndex, each => sub(game, each, 'Human')).length
        ? null
        : `${cardDef.name} can be cast at this time only if you control a Human.`;
    const text = rest(row(cardDef, 'Whenever'));
    recruits(cardDef, 'etb', text);
    recruits(cardDef, 'attacks', text);
  });
  defineCard('Bifur, Melodic Rider', cardDef => {
    storiedCard(cardDef);
    const mode = makeMode(rest(row(cardDef, 'Whenever')), [battlefield('creature')], {
      op: 'counters',
      n: 1,
      t: 0,
      kind: '+1/+1',
    });
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && sub(game, permanent, 'Dwarf') && enduring(game, source.ctrl) ? 1 : 0;
  });
  defineCard('Bolg of the North', cardDef => {
    const [offer, strike] = row(cardDef, 'enters').split(/(?<=\.) (?=When you do)/);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(offer),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice another creature.',
            creatures(game, ctx.ctrl).filter((each: any) => each !== self && game.canSacrifice(each)),
            0,
            1,
            ([chosen]: any[]) => {
              if (!chosen) {
                return;
              }
              const power = Math.max(0, game.power(chosen));
              if (!game.sacrifice(chosen)) {
                return;
              }
              reflex(
                game,
                ctx,
                makeMode(
                  rest(strike),
                  [battlefield('another creature')],
                  fn((_game, inner) => {
                    const permanent = game.perm(inner.targets[0]);
                    if (!permanent || !power) {
                      return;
                    }
                    const lethal = inner.kws.has('deathtouch')
                      ? 1
                      : Math.max(0, game.toughness(permanent) - permanent.damage);
                    const before = permanent.damage;
                    game.damagePerm(permanent, power, inner.kws, inner.ctrl, game.dealer(inner));
                    const dealt = permanent.damage - before;
                    if (dealt > lethal) {
                      amassNow(game, inner.ctrl, dealt - lethal);
                    }
                  }),
                ),
              );
            },
          );
        }),
      ),
    );
  });
  defineCard("Bolg's Company", cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && another(game, source, 'Goblin') && { kws: ['haste'] },
    ),
  );
  defineCard('The Chief Warg', cardDef =>
    when(
      cardDef,
      'attackAny',
      makeMode(rest(row(cardDef, 'Whenever')), [], drawOne, { op: 'life', n: -1 }),
      (game, self, event) => event.player === self.ctrl && fierce(game, self.ctrl),
    ),
  );
  defineCard("Dáin's Company", cardDef => {
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && another(game, source, 'Dwarf') && { kws: ['lifelink'] },
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 4, found => found.subtypes.includes('Dwarf') || found.subtypes.includes('Equipment')),
        ),
      ),
    );
  });
  defineCard('Dwalin, Weaponmaster', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      fn((game, ctx) => {
        for (const gear of mine(game, ctx.ctrl, each => sub(game, each, 'Equipment'))) {
          hone(game, gear, 1);
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard("Eagle's Rescue", cardDef => {
    const text = row(cardDef, ': ');
    cardDef.zoneAbs = [
      ...(cardDef.zoneAbs ?? []),
      {
        zone: 'graveyard',
        ab: {
          cost: { mana: parseCost(text.split(':')[0]) },
          text,
          sorcery: true,
          modes: [
            makeMode(
              after(text).replace(/ Activate only.*$/, ''),
              [
                pickOf(
                  'a creature you control with power 1 or less',
                  (game, permanent, ctrl) =>
                    permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) <= 1,
                ),
              ],
              fn((game, ctx) => {
                const card = ctx.paid?.card;
                const host = game.perm(ctx.targets[0]);
                if (!host || !game.same(ctx.paid?.ref)) {
                  return;
                }
                game.take(card);
                game.enter(card, ctx.ctrl, { attachTo: host.id });
              }),
            ),
          ],
        },
      },
    ];
  });
  defineCard('Fearsome Goblin Pair', cardDef =>
    trig(cardDef, 'dies', makeMode(rest(row(cardDef, 'dies')), [], amassFx(4))),
  );
  defineCard('Goblin Plate Mail', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          amassNow(game, ctx.ctrl, 1, 'Goblin', army => {
            const self = game.perm(ctx.source);
            if (self && game.here(army)) {
              attachTo(game, self, army);
            }
          }),
        ),
      ),
    ),
  );
  defineCard('Mirkwood Nurturer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('another permanent you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'hand');
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Patient Instructor', cardDef => recruits(cardDef, 'etb', rest(row(cardDef, 'enters'))));
  defineCard('Silvan Reveler', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters, draw')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.draw(ctx.ctrl, 1);
          game.pickCards(ctx.ctrl, 'Discard a card.', player.hand, 1, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.discardCards(ctx.ctrl, [card]);
            if (isLand(def(card.name)) && player.graveyard.includes(card) && game.take(card)) {
              game.enter(card, ctx.ctrl, { tapped: true });
            }
          });
        }),
      ),
    );
    const text = row(cardDef, 'Landfall');
    const price = parseCost(text.match(/pay ((?:\{[^}]+\})+)/)![1]);
    cardDef.gyTrigs = [
      ...(cardDef.gyTrigs ?? []),
      {
        on: 'landfall',
        when: (_game, self, event) => event.perm.ctrl === self.ctrl,
        modes: [
          makeMode(
            rest(text),
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              const inYard = () => game.same(ctx.ev.ref);
              if (!inYard() || !game.plan(ctx.ctrl, price)) {
                return;
              }
              game.may(ctx.ctrl, `Pay to return ${card.name} from your graveyard to your hand?`, () => {
                const plan = game.plan(ctx.ctrl, price);
                if (!plan || !inYard()) {
                  return;
                }
                game.pay(ctx.ctrl, plan);
                game.move(card, 'hand');
                game.event(`${card.name} returns to its owner's hand.`);
              });
            }),
          ),
        ],
      },
    ];
  });
  defineCard('Silvan Rally', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Choose up to two land cards from among the milled cards to put into your hand.',
            // Only the cards that are in the graveyard, not those a replacement sent elsewhere.
            mill(game, ctx.ctrl, 4).filter(
              (card: any) => game.players[card.owner].graveyard.includes(card) && isLand(def(card.name)),
            ),
            0,
            2,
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
  defineCard('Thranduil, Sindarin Liege // Silvan Rally', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Elf') && { p: 1, t: 1 },
    ),
  );
  defineCard("Thranduil's Company", cardDef => {
    // The engine gives one more land a turn for each permanent whose note reads "extraLand". This permanent's note
    // is worked out each time it is read, so the extra land is there exactly while its condition holds.
    hooks(cardDef).entering = (game, permanent) =>
      Object.defineProperty(permanent, 'note', {
        enumerable: true,
        configurable: true,
        get: () => (game.defOf(permanent).h && another(game, permanent, 'Elf') ? 'extraLand' : undefined),
        set: () => {},
      });
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Seek the Heart', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a legendary creature card',
            found => found.legendary && found.types.includes('creature'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('The Arkenstone // Seek the Heart', () => {});
  defineCard('The Black Arrow', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const before = permanent?.damage ?? 0;
          game.exec({ op: 'damage', n: 1, t: 0 }, ctx);
          if (permanent && game.here(permanent) && permanent.damage > before && sub(game, permanent, 'Dragon')) {
            game.destroy(permanent);
          }
        }),
      ),
    ),
  );
  defineCard("Giant's Boulder", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
    ),
  );
  defineCard('Gleam of Death', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          for (const card of mill(game, ctx.ctrl, 6)) {
            const there = game.players[card.owner].graveyard.includes(card);
            if (there && isSpellCard(def(card.name))) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
    ),
  );
  defineCard('Glamdring, Foe-hammer // Gleam of Death', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex, casting) => {
      const host = game.perm(source.attached);
      return host && playerIndex === source.ctrl && isSpellCard(casting) ? -Math.max(0, game.power(host)) : 0;
    };
  });
  defineCard('Key to the Side-Door', cardDef => {
    const [sneak, trade] = clean(cardDef).split('\n');
    ability(
      cardDef,
      sneak,
      { mana: '{2}', tap: true },
      makeMode(
        after(sneak),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
    // Cards in hand that are legendary and share a name with a legendary permanent their holder controls.
    const spare = (game: G, playerIndex: number) =>
      game.players[playerIndex].hand.filter(
        (card: any) =>
          def(card.name).legendary &&
          mine(
            game,
            playerIndex,
            each => game.defOf(each).legendary && !each.nonLegend && game.defOf(each).name === def(card.name).name,
          ).length > 0,
      );
    ability(
      cardDef,
      trade,
      {
        mana: '{1}',
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => spare(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(
              playerIndex,
              'Choose the card to discard.',
              spare(game, playerIndex),
              1,
              1,
              (cards: any[]) => {
                game.discardCards(playerIndex, cards);
                next();
              },
            ),
        },
      },
      makeMode(after(trade), [], { op: 'draw', n: 2 }),
    );
  });
  defineCard('Allure of Power', cardDef => {
    cardDef.addSac = { types: ['creature'] };
  });
  defineCard('My Precious // Allure of Power', cardDef => {
    cardDef.attach = { p: 0, t: 0, kws: ['hexproof', "can't be blocked"] };
    ability(
      cardDef,
      row(cardDef, 'Equip—'),
      { mana: '{2}', extra: payLife(2) },
      makeMode('Attach to target creature you control.', [battlefield('creature you control')], { op: 'attach', t: 0 }),
      { sorcery: true },
    );
  });
  defineCard('Orcrist, Goblin-cleaver', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a creature type.',
            creatureTypes().map(type => ({ id: type, label: type })),
            1,
            1,
            ([type]: string[]) => {
              const n = creatures(game, ctx.ctrl).filter((each: any) => sub(game, each, type)).length;
              if (n) {
                game.createTokens(ctx.ctrl, [{ name: 'Treasure', n }]);
              }
            },
          ),
        ),
      ),
      (_game, self, event) => !!self.attached && event.perm.id === self.attached,
    ),
  );
  defineCard("Sting, Bilbo's Sword", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [OPP, battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          if (ctx.targets[0]) {
            hone(game, self, creatures(game, +ctx.targets[0][1]).length);
          }
          const host = game.perm(ctx.targets[1]);
          if (host) {
            attachTo(game, self, host);
          }
        }),
      ),
    ),
  );
  defineCard('Elven Passage', cardDef =>
    ability(
      cardDef,
      row(cardDef),
      { tap: true, sac: true, extra: payLife(1) },
      makeMode(
        after(row(cardDef)),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          let land: any;
          const elf = () =>
            mine(game, ctx.ctrl, each => sub(game, each, 'Elf')).length > 0 ||
            player.hand.some((card: any) => def(card.name).subtypes.includes('Elf'));
          search(
            game,
            ctx.ctrl,
            'a basic land card',
            basicLand,
            card => {
              game.enter(card, ctx.ctrl, {
                tapped: true,
                afterEntering: (entered: any) => {
                  land = entered;
                },
              });
            },
            1,
            () => {
              if (!elf()) {
                return;
              }
              game.may(
                ctx.ctrl,
                'Behold an Elf (choose an Elf you control or reveal an Elf card from your hand)?',
                () => {
                  game.event(`${player.name} beholds an Elf.`);
                  if (land && game.here(land)) {
                    game.untap(land);
                  }
                },
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('The Lonely Mountain', cardDef => {
    cardDef.tappedUnless = 'Equipment';
    // The ability costs {1} less for each Equipment. It is written once for each number of Equipment that
    // changes the cost, and only the one that matches what its controller has can be activated.
    const text = row(cardDef, 'Create');
    const gear = (game: G, playerIndex: number) => mine(game, playerIndex, each => sub(game, each, 'Equipment')).length;
    for (let less = 0; less <= 4; less += 1) {
      ability(
        cardDef,
        text,
        { mana: `{${4 - less}}{R}`, tap: true },
        makeMode(
          after(text).split('. ')[0].concat('.'),
          [],
          fn((game, ctx) => createNamed(game, ctx.ctrl, dwarf())),
        ),
        {
          sorcery: true,
          only: (game, _permanent, playerIndex) =>
            Math.min(4, gear(game, playerIndex)) === less ? null : 'This is the ability at another cost.',
        },
      );
    }
  });
  defineCard('The Sackville-Bagginses', cardDef => {
    trig(cardDef, 'sacrificed', scripted(rest(row(cardDef, 'sacrifice a token'))), {
      when: (_game, self, event) => event.player === self.ctrl && event.perm.token,
    });
  });

  // ------------------------------------------------------------------ finished on a later pass

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  // How many times a triggered ability of this permanent triggers once, as the engine counts it with trigX hooks,
  // for a card that queues its own instances of an ability.
  const trigTimes = (game: G, self: any, on: string) => {
    let times = 1;
    for (const source of game.holders('h:trigX')) {
      times += game.defOf(source).h?.trigX?.(game, source, self, on) ?? 0;
    }
    return times;
  };
  // "Until the end of your next turn": over once that player's next turn has reached its cleanup step.
  const endOfNextTurn = (game: G, playerIndex: number) => {
    const next = (game.players[playerIndex].turns ?? 0) + 1;
    return (inner: G) => {
      const turns = inner.players[playerIndex].turns ?? 0;
      return turns > next || (turns === next && (inner.active !== playerIndex || inner.step === 'cleanup'));
    };
  };

  defineCard("Bilbo's Gambit", cardDef => {
    withGift(cardDef, 'Treasure');
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n').slice(1).join(' '),
        [onStack('a spell', (item: any) => item.kind === 'spell')],
        giftFx('Treasure'),
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (item) {
            game.stack = game.stack.filter((entry: any) => entry !== item);
            if (item.card && !item.copy) {
              game.players[item.card.owner].hand.push(item.card);
            }
            game.event(`${item.name} returns to its owner's hand.`);
          }
          if (ctx.kicked) {
            game.restrict({
              until: thisTurn(game),
              cast: () => `Players can't cast spells this turn (${cardDef.name}).`,
            });
          }
        }),
      ),
    );
  });
  defineCard('Dáin, Lord of the Iron Hills', cardDef => {
    storiedCard(cardDef);
    hooks(cardDef).attackTax = (game, source, _attacker, target) =>
      target === source.ctrl && enduring(game, source.ctrl) ? 1 : 0;
  });
  defineCard('Along the Crooked Way', cardDef => {
    // Once for each creature card that left: the event lists them together, so the others are queued here, each as
    // many times as the engine's trigX hooks make the one it queues itself.
    const leaves: Trigger = {
      on: 'leftGraveyard',
      modes: [makeMode(rest(row(cardDef, 'leaves your graveyard')), [], amassFx(1))],
      when: (game, self, event) => {
        if (event.player !== self.ctrl) {
          return false;
        }
        const n = event.cards.filter((card: any) => def(card.name).types.includes('creature')).length;
        const extra = n > 1 ? (n - 1) * trigTimes(game, self, 'leftGraveyard') : 0;
        for (let i = 0; i < extra; i += 1) {
          game.trigQ.push({
            id: game.newId('t'),
            ctrl: self.ctrl,
            source: self.id,
            name: cardDef.name,
            trig: leaves,
            kws: game.kws(self),
            ev: event,
          });
        }
        return n > 0;
      },
    };
    cardDef.triggers.push(leaves);
    const line = row(cardDef, 'menace');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, each => sub(game, each, 'Goblin', 'Orc'))) {
            eot(permanent, { kws: ['menace'] });
          }
        }),
      ),
    );
  });
  defineCard('Head of the Hunt', cardDef => {
    const line = row(cardDef, 'exile it instead');
    const wolf = makeMode(line.slice(line.indexOf('When you do')), [], tokenFx(line.replace(/^.*When you do, c/, 'C')));
    hooks(cardDef).graveyard = (game, source, _card, permanent) => {
      if (!permanent || permanent.ctrl === source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      reflex(game, { ctrl: source.ctrl, source: source.id, name: cardDef.name }, wolf);
      return 'exile';
    };
  });
  defineCard('Inside Information', cardDef =>
    whole(
      cardDef,
      [OPP],
      fn((game, ctx) => {
        const opp = +ctx.targets[0][1];
        const cards = game.players[opp].library.slice(0, ctx.x ?? 0);
        for (const card of cards) {
          game.move(card, 'exile');
          const cast = def(card.name);
          game.grant(card, {
            by: ctx.ctrl,
            zone: 'exile',
            until: game.turn,
            // Life in place of the mana cost is an alternative cost without {X}, so X is 0 (CR 107.3b), and any
            // additional cost such as kicker is still paid in mana.
            ...(!isLand(cast) && {
              cost: { generic: 0, pips: [] },
              add: {
                can: (inner: G, held: any, playerIndex: number, x?: number) =>
                  !x && lifeCost(cast.mv).can(inner, held, playerIndex),
                pay: lifeCost(cast.mv).pay,
              },
            }),
          });
        }
        game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)}.`);
      }),
    ),
  );
  defineCard('The Master of Lake-town', cardDef => {
    trig(
      cardDef,
      'loseLife',
      makeMode(
        rest(row(cardDef, 'loses life')),
        [],
        fn((game, ctx) => game.mill(ctx.ev.player, ctx.ev.n)),
      ),
      { when: () => true },
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const n = game.players.filter((player: any) => player.graveyard.length >= 7).length;
          if (n) {
            game.draw(ctx.ctrl, n);
          }
        }),
      ),
    );
  });
  defineCard('Stir Up Trouble', cardDef => {
    cardDef.addCost = eitherCost(
      sacOne(
        'an artifact or creature',
        (game, permanent) => game.hasType(permanent, 'artifact') || game.isCreature(permanent),
      ),
      manaCost(row(cardDef, 'additional cost').match(/\{.*\}/)![0]),
      'Pay the additional cost by sacrificing an artifact or creature (yes) or by paying the mana (no)?',
    );
  });
  defineCard('Supper for Spiders', cardDef => {
    const quoted = cardDef.text.match(/"([^"]+)"/)![1];
    const food: Activated = {
      cost: { mana: parseCost(quoted.slice(0, quoted.indexOf(','))), tap: true, sac: true },
      text: quoted,
      modes: [scripted(after(quoted))],
    };
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const opp = 1 - ctx.ctrl;
        // The last time each card was put into that graveyard this turn, for the cards still there.
        const last = new Map<any, any>();
        for (const record of game.putIntoGraveyard(opp)) {
          last.set(record.card, record);
        }
        const cards = [...last.values()]
          .filter(
            record =>
              record.from === 'battlefield' &&
              game.players[opp].graveyard.includes(record.card) &&
              def(record.card.name).types.includes('creature'),
          )
          .map(record => record.card);
        const perma = [{ types: ['artifact'], subs: ['Food'], abilities: [food] }];
        game.enterAll(cards.filter(card => game.take(card)).map(card => ({ card, ctrl: ctx.ctrl, perma })));
      }),
    );
  });
  defineCard('Bombur, Gentle Dreamer', cardDef => {
    storiedCard(cardDef);
    hooks(cardDef).noUntap = (game, source, permanent) => permanent === source && !enduring(game, source.ctrl);
  });
  defineCard('Desert Were-Worm', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return undefined;
      }
      return { p: 2 * mine(game, source.ctrl, each => game.hasType(each, 'Mountain')).length };
    });
    attackPowerCard(cardDef);
    const attackers = (game: G) =>
      (game.combat?.attackers ?? []).map((entry: any) => game.perm(entry.id)).filter(Boolean);
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'total power')),
        [],
        fn(game => {
          for (const permanent of attackers(game)) {
            game.untap(permanent);
          }
          game.addSteps([...COMBAT_STEPS]);
        }),
      ),
      {
        // The attack being declared is the last total, and it must be the turn's first of 12 or more.
        when: (game, self, event) =>
          event.player === self.ctrl &&
          (attackTotals(game).at(-1) ?? 0) >= 12 &&
          attackTotals(game).filter(total => total >= 12).length === 1,
      },
    );
  });
  defineCard('Desolation of Smaug', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        for (const permanent of game.battlefield.filter(
          (each: any) => game.isCreature(each) && !game.hasType(each, 'Dragon'),
        )) {
          game.damagePerm(permanent, 3, ctx.kws, ctx.ctrl, cardDef);
        }
      }),
      {
        op: 'mana',
        out: [WUBRG, WUBRG, WUBRG, WUBRG].map(unit => [...unit]),
        only: (tags: string[]) => tags.includes('spell') && tags.includes('Dragon'),
      },
    ),
  );
  defineCard('Flameshape', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const cards = game.players[ctx.ctrl].library.slice(0, 2);
          if (!cards.length) {
            return;
          }
          game.exileFaceDown(cards, [ctx.ctrl]);
          const wizard = (inner: G, playerIndex: number) =>
            mine(inner, playerIndex, each => inner.hasType(each, 'Wizard')).length > 0;
          for (const card of cards) {
            game.grant(card, { by: ctx.ctrl, zone: 'exile', while: wizard });
          }
        }),
      ),
    ),
  );
  defineCard("Gandalf, Goblins' Bane // Flameshape", cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(rest(row(cardDef)), [], pumpSelf(1), { op: 'damage', n: 1, each: 'opp' }),
    ),
  );
  defineCard('Gandalf, Spark Starter', cardDef => {
    const slots = anyNumber({ zone: 'any' }, 3, 'spark');
    slots[0] = { ...slots[0], optional: false };
    trig(cardDef, 'etb', divided(rest(row(cardDef, 'enters')), 3, slots, { op: 'damage' }));
  });
  defineCard('Thorin, Mountain-king', cardDef => {
    const line = rest(row(cardDef, 'enters'));
    const cut = line.indexOf(' When ');
    const equipment = pickOf(
      'an Equipment you control',
      (game, permanent, ctrl) => permanent.ctrl === ctrl && sub(game, permanent, 'Equipment'),
    );
    const host = battlefield('creature you control');
    // The last target is the creature and the ones before it are the Equipment.
    const attach = fn((game, ctx) => {
      const creature = game.perm(ctx.targets.at(-1));
      if (!creature || creature.ctrl !== ctx.ctrl || !game.isCreature(creature)) {
        return;
      }
      let attached = 0;
      for (const id of ctx.targets.slice(0, -1)) {
        const gear = game.perm(id);
        if (!gear || gear.ctrl !== ctx.ctrl || gear.attached === creature.id) {
          continue;
        }
        attachTo(game, gear, creature);
        attached += 1;
      }
      if (!attached) {
        return;
      }
      reflex(
        game,
        { ctrl: ctx.ctrl, source: ctx.source, name: cardDef.name },
        makeMode(
          line.slice(cut + 1),
          [battlefield('creature', { optional: true })],
          fn((inner, reflexive) => {
            const victim = inner.perm(reflexive.targets[0]);
            if (!victim) {
              return;
            }
            inner.damagePerm(victim, inner.power(creature), inner.kws(creature), creature.ctrl, creature);
          }),
        ),
      );
    });
    // "Any number of target Equipment" is one slot for each Equipment its controller has as the ability is put on
    // the stack, which is when the targets are chosen. So each time it triggers it is queued with a mode of its own,
    // whose slots are counted then, and it triggers as many times as the engine's trigX hooks say.
    const fresh = (): Mode => {
      const mode = makeMode(line.slice(0, cut), [host], attach);
      mode.ok = (game, _self, ctrl) => {
        const count = mine(game, ctrl, each => sub(game, each, 'Equipment')).length;
        mode.targets = [...anyNumber(equipment, count, 'gear'), host];
        return true;
      };
      return mode;
    };
    trig(cardDef, 'etb', makeMode(line.slice(0, cut), [host], attach), {
      when: (game, self, event) => {
        if (event.perm !== self) {
          return false;
        }
        const times = trigTimes(game, self, 'etb');
        for (let k = 0; k < times; k += 1) {
          game.trigQ.push({
            id: game.newId('t'),
            ctrl: self.ctrl,
            source: self.id,
            name: game.defOf(self).name,
            trig: { on: 'etb', modes: [fresh()] },
            kws: game.kws(self),
            ev: event,
          });
        }
        return false;
      },
    });
  });
  defineCard('Radagast of Rhosgobel', cardDef => {
    const first = (game: G, source: any, playerIndex: number, cast: CardDef) =>
      playerIndex === source.ctrl &&
      cast.types.includes('creature') &&
      !game.players[playerIndex].stats['cast:creature'];
    hooks(cardDef).tax = (game, source, playerIndex, cast) => (first(game, source, playerIndex, cast) ? -2 : 0);
    hooks(cardDef).flash = (game, source, playerIndex, cast) => !!source && first(game, source, playerIndex, cast);
  });
  defineCard('Woodland Weavemaster', cardDef => {
    trig(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Elf you control enters')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 1, t: 1 });
          }
        }),
      ),
      { when: youEnter((game, self, entering) => entering !== self && game.hasType(entering, 'Elf')) },
    );
    // One mode for each colour. ponytail: the automatic payment does not use this ability, so its controller
    // activates it first and spends the mana from their pool.
    const line = row(cardDef, '{T}: Add');
    ability(
      cardDef,
      line,
      { tap: true },
      WUBRG.map(color => ({
        ...makeMode(
          after(line),
          [],
          fn((game, ctx) => {
            const self = game.perm(ctx.source);
            const n = self ? game.power(self) : 0;
            if (n <= 0) {
              return;
            }
            game.exec(
              {
                op: 'mana',
                out: Array.from({ length: n }, () => [color]),
                only: (tags: string[]) => (tags.includes('spell') ? tags.includes('Elf') : tags.includes('source:Elf')),
              },
              ctx,
            );
          }),
        ),
        name: color,
      })),
      { mana: true },
    );
  });
  defineCard("Chief Warg's Company", cardDef => {
    hooks(cardDef).attack = (game, source, attacker) =>
      attacker === source && mine(game, source.ctrl, each => each !== source && game.hasType(each, 'Wolf')).length < 2
        ? `${cardDef.name} can't attack unless you control two or more other Wolves.`
        : null;
  });
  defineCard('Duskwatch Hunter', cardDef => {
    hooks(cardDef).block = (_game, source, attacker, blocker) =>
      attacker === source && blocker.token ? `${cardDef.name} can't be blocked by tokens.` : null;
  });
  defineCard('The Great Goblin', cardDef => {
    const kin = (game: G, permanent: any) => sub(game, permanent, 'Goblin', 'Orc', 'Army');
    // The trigger conditions list "Goblin, Orc, or Army", so each effect starts after "you control, ".
    const effect = (has: string) => {
      const line = row(cardDef, has);
      return line.slice(line.indexOf('you control, ') + 'you control, '.length);
    };
    trig(cardDef, 'countersPut', makeMode(effect('counters'), [OPP], { op: 'damage', t: 0, n: 2 }), {
      // One trigger for each permanent, however many kinds of counter the effect put on it.
      when: (game, self, event) =>
        event.by === self.ctrl &&
        event.n > 0 &&
        event.perm.ctrl === self.ctrl &&
        kin(game, event.perm) &&
        !game.trigQ.some(
          (queued: any) =>
            queued.source === self.id && queued.trig.on === 'countersPut' && queued.ev?.perm === event.perm,
        ),
    });
    trig(
      cardDef,
      'otherCreatureDies',
      makeMode(
        effect('dies'),
        [],
        fn((game, ctx) => {
          const [card] = game.players[ctx.ctrl].library;
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.grant(card, { by: ctx.ctrl, zone: 'exile', ends: endOfNextTurn(game, ctx.ctrl) });
          game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} from the top of their library.`);
        }),
      ),
      { when: (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && kin(game, event.perm) },
    );
  });
  defineCard('Thranduil, the Elvenking', cardDef => {
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent === source
        ? {
            names: game.players[source.ctrl].graveyard
              .filter((card: any) => def(card.name).subtypes.includes('Elf'))
              .map((card: any) => card.name),
          }
        : undefined;
    trig(cardDef, 'enters', scripted(rest(row(cardDef, 'enters'))), {
      when: (game, self, event) =>
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        game.isLegendary(event.perm) &&
        game.hasType(event.perm, 'Elf'),
    });
  });
  defineCard('Tom, Bert, and William', cardDef => {
    const line = row(cardDef, 'Sacrifice another creature');
    const others = (game: G, permanent: any, playerIndex: number) =>
      mine(game, playerIndex, each => each !== permanent && game.isCreature(each) && game.canSacrifice(each));
    ability(
      cardDef,
      line,
      {
        mana: line.slice(0, line.indexOf(',')),
        extra: {
          can: (game: G, permanent: any, playerIndex: number) => others(game, permanent, playerIndex).length > 0,
          pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
            game.pickPerms(
              playerIndex,
              'Choose another creature to sacrifice.',
              others(game, permanent, playerIndex),
              1,
              1,
              ([victim]: any[]) => {
                if (victim) {
                  paid.power = game.power(victim);
                  game.sacrifice(victim);
                }
                next();
              },
            ),
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, Math.max(0, ctx.paid?.power ?? 0));
          game.discard(ctx.ctrl, 1);
        }),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'die,')),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (!game.players[card.owner].graveyard.includes(card) || !game.take(card)) {
            return;
          }
          game.enter(card, card.owner, { perma: [{ types: ['artifact'], subs: [] }] });
        }),
      ),
    );
  });
  // ------------------------------------------------------------------ what paid for a spell

  defineCard('Smaug, Wicked Worm', cardDef => {
    const enters = row(cardDef, 'enters');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(enters),
        [],
        fn((game, ctx) => {
          const n = game.battlefield.filter((x: any) => x.ctrl !== ctx.ctrl && game.hasType(x, 'artifact')).length;
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n, opts: { tapped: true } }]);
        }),
      ),
    );
    // An intervening "if": what paid for the spell does not change, so it is checked once as it triggers.
    const line = row(cardDef, 'Whenever you cast a spell');
    trig(cardDef, 'cast', makeMode(line, [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }), {
      when: (_game, source, event) =>
        event.player === source.ctrl &&
        (event.item?.manaSources ?? []).some((made: any) => made.types.includes('Treasure')),
    });
  });
  defineCard('Uncover the Moon-Letters', cardDef => {
    const line = row(cardDef, 'Whenever you cast a noncreature spell');
    trig(
      cardDef,
      'cast',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const x = manaSpent(ctx.ev.item?.spent);
          // ponytail: with no mana spent there is nothing to draw, so the discard is not offered either.
          if (!x) {
            return;
          }
          game.may(ctx.ctrl, `Draw ${x} card(s), then discard two cards?`, () => {
            game.draw(ctx.ctrl, x);
            game.exec({ op: 'discard', n: 2 }, ctx);
          });
        }),
      ),
      {
        when: (_game, source, event) =>
          event.player === source.ctrl && !!event.d && !event.d.types.includes('creature'),
      },
    );
  });
  defineCard('Bilbo, Thief in the Night', cardDef => {
    const less = +row(cardDef, 'less to cast').match(/cost \{(\d+)\} less/)![1];
    hooks(cardDef).tax = (_game, source, playerIndex, _spellDef, from) =>
      playerIndex === source.ctrl && from !== 'hand' ? -less : 0;
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const kinds = ['artifact', 'instant', 'sorcery'];
          const instantOrSorcery = (card: any) =>
            def(card.name).types.some(type => type === 'instant' || type === 'sorcery');
          const terms = (card: any) => ({ pay: true, exileAfter: instantOrSorcery(card) });
          const cards = game.players[ctx.ctrl].graveyard.filter(
            (card: any) =>
              def(card.name).types.some(type => kinds.includes(type)) && game.canCastNow(ctx.ctrl, card, terms(card)),
          );
          game.pickCards(ctx.ctrl, 'You may cast one of these from your graveyard.', cards, 0, 1, ([card]: any[]) => {
            if (card) {
              game.castFree(ctx.ctrl, card, terms(card));
            }
          });
        }),
      ),
      { when: (_game, self, event) => event.perm === self },
    );
  });
  // Equip abilities its controller activates that target it cost less.
  defineCard('Dwarven Mauler', cardDef => {
    const less = +row(cardDef, 'less to activate').match(/cost \{(\d+)\} less/)![1];
    hooks(cardDef).abilityTax = (_game, source, playerIndex, _holder, activated, info) =>
      activated.kind === 'equip' && playerIndex === source.ctrl && info.targets[0] === source.id ? -less : 0;
  });
  // "Choose target creature you own, or if it was kicked any number of them": one slot for each creature it could
  // choose, and unkicked exactly one. The Birds come at the next upkeep, whoever's it is.
  defineCard('The Eagles Are Coming!', cardDef => {
    const kicker = row(cardDef, 'Kicker ').replace('Kicker ', '');
    cardDef.kicker = { mana: parseCost(kicker), text: kicker };
    const line = row(cardDef, 'Choose target');
    const birds = line.match(/create (a .+? token with flying)/)![1];
    const bird = tokenFx(`Create ${birds}.`);
    const owned: TargetSpec = {
      zone: 'bf',
      desc: 'a creature you own',
      optional: true,
      pick: (game, ctrl, source, _event, aim) =>
        game
          .candidates({ zone: 'bf', filter: { types: ['creature'] } }, ctrl, source, aim)
          .filter((id: string) => game.perm(id).card.owner === ctrl),
    };
    spell(cardDef, {
      ...makeMode(
        line,
        [owned],
        fn((game, ctx) => {
          let n = 0;
          for (const permanent of targetPerms(game, ctx)) {
            const { card, token } = permanent;
            game.leave(permanent, 'hand');
            // A token is returned to the hand too, and only then ceases to exist (CR 704.5d), so it counts.
            if (token ? !game.here(permanent) : game.players[ctx.ctrl].hand.includes(card)) {
              n += 1;
            }
          }
          if (!n) {
            return;
          }
          let fired = false;
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'upkeep',
            [
              makeMode(
                `Create ${n} of: ${birds}.`,
                [],
                fn((inner, later) => inner.exec({ ...bird, n }, later)),
              ),
            ],
            {
              until: game.turn + 1,
              test: () => {
                if (fired) {
                  return false;
                }
                fired = true;
                return true;
              },
            },
          );
        }),
      ),
      slots: 'candidates',
    });
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      !choice.kicked && choice.targets.filter(Boolean).length !== 1
        ? 'Unless it is kicked, it takes exactly one target creature you own.'
        : null;
  });
  // Ward {1} for the artifacts and creatures of a player with an enduring story; each is a ward of its own.
  defineCard('Thorin Oakenshield', cardDef => {
    storiedCard(cardDef);
    const n = +row(cardDef, 'have ward').match(/ward \{(\d+)\}/)![1];
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        (game.isCreature(permanent) || game.hasType(permanent, 'artifact')) &&
        enduring(game, source.ctrl) && { ward: n },
    );
  });
  defineCard('Dwarven Mattock', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'attach it to')), [battlefield('Dwarf you control')], { op: 'attach', t: 0 }),
    );
  });
  // Every card drawn is two, except the first one drawn in each of its controller's draw steps; tokens are doubled.
  defineCard('Bard, King of Dale', cardDef => {
    hooks(cardDef).draw = (game, source, playerIndex, n) => {
      if (playerIndex !== source.ctrl || n <= 0) {
        return n;
      }
      const first = game.step === 'draw' && game.active === playerIndex && !game.players[playerIndex].stats.drawnInDraw;
      return first ? 1 + 2 * (n - 1) : 2 * n;
    };
    moreTokens(cardDef, 2);
  });

  // ------------------------------------------------------------------ damage that names its source

  defineCard("Old Fat Spider Can't See Me", cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'I'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const [saga, creature] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (!saga || !creature) {
            return;
          }
          game.lasting.push({
            until: (inner: G) => !inner.here(saga),
            boost: (permanent: any) => (permanent === creature ? { p: 0, t: 0, kws: ['hexproof'] } : undefined),
          });
        }),
      ),
      { chapters: [1] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'II'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const [saga, creature] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (!saga || !creature) {
            return;
          }
          // The damage hook knows the creature by id, so damage from its abilities after it has left is prevented too.
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                damage: (_inner: G, _source: any, event: any) =>
                  event.srcId === creature.id && !event.unpreventable ? 0 : event.n,
              },
            },
            (inner: G) => !inner.here(saga),
          );
        }),
      ),
      { chapters: [2] },
    );
  });

  defineCard('Elrond, Moon-Reader', cardDef => {
    const line = row(cardDef, 'Whenever you activate');
    when(
      cardDef,
      'activated',
      { ...scripted(`D${rest(line).slice(1, rest(line).indexOf('.') + 1)}`), text: rest(line) },
      (game, self, event) =>
        event.player === self.ctrl &&
        !!event.perm &&
        (game.here(event.perm) ? game.isCreature(event.perm) : !!game.lki(event.perm.id)?.creature),
      true,
    );
    const flicker = row(cardDef, 'Exile up to two');
    const text = flicker.slice(flicker.indexOf(': ') + 2);
    ability(
      cardDef,
      flicker,
      { mana: flicker.slice(0, flicker.indexOf(':')) },
      makeMode(
        text,
        anyNumber(battlefield('other nonland permanent you control'), 2),
        fn((game, ctx) => exileUntilEnd(game, ctx, targetPerms(game, ctx), text)),
      ),
    );
  });
}

export const hob: SetPlugin = {
  code: 'hob',
  name: 'The Hobbit',
  requires: ['standard'],
  data: false,
  mechanics: [attackPower, crew, freeEquip, gift, keywordCounters, recruit, storied],
  cards: finishCards,
};
