// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Hooks, Mode, TargetSpec, Trigger } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { creaturesEntered, othersEntered } from '../mechanics/creaturesEntered.ts';
import { type Gift, gift, giftFx, withGift } from '../mechanics/gift.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { offspring, withOffspring } from '../mechanics/offspring.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  blankWhile,
  boost,
  both,
  type Ctx,
  creatures,
  defineCard,
  discardCost,
  endOfTurn,
  eot,
  expend,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hit,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lookAtHand,
  makeMode,
  manaSpent,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  onStack,
  pickOf,
  scripted,
  searchRevealed,
  spell,
  tapN,
  topOfLibrary,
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
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const controls = (game: G, playerIndex: number, ...types: string[]) =>
    mine(game, playerIndex, permanent => sub(game, permanent, ...types)).length > 0;
  const flightless = (optional = false) =>
    pickOf(
      'a creature you control without flying',
      (game, permanent, ctrl) =>
        permanent.ctrl === ctrl && game.isCreature(permanent) && !game.kws(permanent).has('flying'),
      optional,
    );
  const fish = () => tokenName('Fish', 1, 1, ['U'], ['Fish'], false, []);
  const token = (game: G, playerIndex: number, name: string, extra: any = {}) =>
    game.createTokens(playerIndex, [{ name, n: 1, opts: extra }])[0];
  // Scry: the player looks at the top cards and chooses which go to the bottom; the others stay on top. Two or
  // more cards going to the same place are put there in an order the player chooses.
  const scry = (game: G, playerIndex: number, n: number) => {
    const player = game.players[playerIndex];
    const top = player.library.slice(0, n);
    game.bump(playerIndex, 'scried');
    game.emit('scry', { player: playerIndex });
    const ordered = (cards: any[], prompt: string, then: (list: any[]) => void) => {
      if (cards.length < 2) {
        then(cards);
      } else {
        game.choose(
          playerIndex,
          prompt,
          cards.map((card: any) => ({ id: card.id, label: card.name })),
          cards.length,
          cards.length,
          (ids: string[]) => then(ids.map(id => cards.find((card: any) => card.id === id))),
          true,
        );
      }
    };
    game.pickCards(
      playerIndex,
      `Scry ${n}: you see ${names(top)}. Choose the cards to put on the bottom of your library.`,
      top,
      0,
      top.length,
      (down: any[]) =>
        ordered(down, 'Scry: list the cards going to the bottom in order; the last you list ends up lowest.', low => {
          for (const card of low) {
            game.move(card, 'bottom');
          }
          ordered(
            top.filter((card: any) => !down.includes(card)),
            'Scry: list the cards staying on top in order; the first you list is the top card.',
            high => {
              for (const card of [...high].reverse()) {
                game.move(card, 'top');
              }
            },
          );
        }),
    );
  };
  // Looks at the top n cards, takes up to one that passes the test, and puts the rest on the bottom at random.
  const dig = (
    game: G,
    playerIndex: number,
    n: number,
    test: (cardDef: CardDef) => boolean,
    take: (card: any) => void = card => game.players[playerIndex].hand.push(card),
  ) => {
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
          take(card);
        }
        game.bottomRandom(playerIndex, top);
      },
    );
  };
  // Exiles a permanent and returns its card at the beginning of the next end step, changed by `extra`.
  const blink = (game: G, permanent: any, ctx: Ctx, extra: (returned: any) => void = () => {}, counters?: any) => {
    const { card, token: wasToken } = permanent;
    game.leave(permanent, 'exile');
    if (wasToken) {
      return;
    }
    game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
      if (game.players[card.owner].exile.includes(card) && game.take(card)) {
        game.enter(card, card.owner, { counters, afterEntering: extra });
      }
    });
  };
  // Valiant: triggers the first time each turn the creature becomes the target of something its controller controls.
  const valiant = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'targeted', mode, {
      once: true,
      when: (_game, self, event) => event.perm === self && event.by === self.ctrl,
    });
  // True when the same ability of this permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);
  const giftSpell = (cardDef: CardDef, what: Gift, targets: TargetSpec[], ...effects: Effect[]) => {
    withGift(cardDef, what);
    spell(cardDef, makeMode(clean(cardDef).split('\n').slice(1).join(' '), targets, giftFx(what), ...effects));
  };
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  const youEnter =
    (test: (game: G, self: any, entering: any) => boolean): NonNullable<Trigger['when']> =>
    (game, self, event) =>
      event.perm.ctrl === self.ctrl && test(game, self, event.perm);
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

  // ------------------------------------------------------------------ white

  defineCard('Beza, the Bounding Spring', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          const [me, opp] = [game.players[ctx.ctrl], game.players[1 - ctx.ctrl]];
          if (game.lands(1 - ctx.ctrl).length > game.lands(ctx.ctrl).length) {
            token(game, ctx.ctrl, 'Treasure');
          }
          if (opp.life > me.life) {
            game.life(ctx.ctrl, 4);
          }
          if (creatures(game, 1 - ctx.ctrl).length > creatures(game, ctx.ctrl).length) {
            game.createTokens(ctx.ctrl, [{ name: fish(), n: 2 }]);
          }
          if (opp.hand.length > me.hand.length) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Crumb and Get It', cardDef =>
    giftSpell(
      cardDef,
      'Food',
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: 2, t: 2, kws: ctx.kicked ? ['indestructible'] : [] });
        }
      }),
    ),
  );
  defineCard("Dawn's Truce", cardDef =>
    giftSpell(
      cardDef,
      'card',
      [],
      fn((game, ctx) => {
        game.players[ctx.ctrl].stats.hexproof = 1;
        for (const permanent of mine(game, ctx.ctrl)) {
          eot(permanent, { kws: ctx.kicked ? ['hexproof', 'indestructible'] : ['hexproof'] });
        }
      }),
    ),
  );
  defineCard('Dewdrop Cure', cardDef => {
    const small = graveyardTarget(
      'a creature card with mana value 2 or less in your graveyard',
      x => x.types.includes('creature') && x.mv <= 2,
      true,
      true,
    );
    // A cast from inside another effect skips the check below, so the limit of two is kept here as well.
    giftSpell(
      cardDef,
      'card',
      [small, small, small],
      fn((game, ctx) => {
        const chosen = [...new Set(ctx.targets.filter(Boolean))].slice(0, ctx.kicked ? 3 : 2);
        game.exec({ op: 'reanimate', ts: chosen.map(id => ctx.targets.indexOf(id)) }, ctx);
      }),
    );
    // Two cards without the gift and three with it, and never the same card twice.
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      if (new Set(chosen).size !== chosen.length) {
        return 'Each target must be a different card.';
      }
      return chosen.length > 2 && !choice.kicked ? 'Without the gift this returns up to two cards.' : null;
    };
  });
  defineCard('Driftgloom Coyote', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const self = game.perm(ctx.source);
          if (!permanent || !self) {
            return;
          }
          const small = game.power(permanent) <= 2;
          game.exec({ op: 'exileUntil', t: 0 }, ctx);
          if (small) {
            game.putCounters(self, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Essence Channeler', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && game.players[source.ctrl].stats.lifeLost && { kws: ['flying', 'vigilance'] },
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters)) {
            game.putCounters(permanent, kind, n);
          }
        }),
      ),
    );
  });
  defineCard('Flowerfoot Swordmaster', cardDef => {
    withOffspring(cardDef, '{2}');
    valiant(
      cardDef,
      makeMode(
        row(cardDef, 'Valiant'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl).filter((mouse: any) => sub(game, mouse, 'Mouse'))) {
            eot(permanent, { p: 1 });
          }
        }),
      ),
    );
  });
  defineCard('Harvestrite Host', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: 1 });
          }
          game.bump(ctx.ctrl, `host:${ctx.source}`);
          if (game.players[ctx.ctrl].stats[`host:${ctx.source}`] === 2) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      youEnter((game, self, entering) => entering === self || sub(game, entering, 'Rabbit')),
    ),
  );
  defineCard('Intrepid Rabbit', cardDef => withOffspring(cardDef, '{1}'));
  defineCard('Jolly Gerbils', cardDef => trig(cardDef, 'gift', scripted(rest(row(cardDef)))));
  defineCard('Mouse Trapper', cardDef => valiant(cardDef, scripted(rest(row(cardDef, 'Valiant')))));
  defineCard('Nettle Guard', cardDef =>
    valiant(cardDef, scripted(rest(row(cardDef, 'Valiant')).replace(/^it /, '~ '))),
  );
  defineCard('Parting Gust', cardDef =>
    giftSpell(
      cardDef,
      'tapped Fish',
      [battlefield('nontoken creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        if (ctx.kicked) {
          game.leave(permanent, 'exile');
        } else {
          blink(game, permanent, ctx, undefined, { '+1/+1': 1 });
        }
      }),
    ),
  );
  defineCard('Pileated Provisioner', cardDef =>
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [flightless()], { op: 'counters', n: 1, t: 0 })),
  );
  defineCard('Rabbit Response', cardDef =>
    whole(
      cardDef,
      [],
      { op: 'pump', team: true, p: 2, tt: 1, kws: [] },
      fn((game, ctx) => controls(game, ctx.ctrl, 'Rabbit') && scry(game, ctx.ctrl, 2)),
    ),
  );
  defineCard('Repel Calamity', cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          'a creature with power or toughness 4 or greater',
          (game, permanent) =>
            game.isCreature(permanent) && (game.power(permanent) >= 4 || game.toughness(permanent) >= 4),
        ),
      ],
      { op: 'destroy', t: 0 },
    ),
  );
  defineCard('Salvation Swan', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [flightless(true)],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          // The keywordCounters mechanic gives a permanent with a flying counter flying.
          if (permanent) {
            blink(game, permanent, ctx, undefined, { flying: 1 });
          }
        }),
      ),
      youEnter((game, self, entering) => entering === self || sub(game, entering, 'Bird')),
    ),
  );
  defineCard('Seasoned Warrenguard', cardDef =>
    when(
      cardDef,
      'attacks',
      scripted(rest(row(cardDef))),
      (game, self, event) => event.perm === self && mine(game, self.ctrl, permanent => permanent.token).length > 0,
    ),
  );
  defineCard('Sonar Strike', cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          'an attacking, blocking or tapped creature',
          (game, permanent, ctrl) =>
            game.isCreature(permanent) &&
            (permanent.tapped || game.matches({ attacking: true, blocking: true }, permanent, ctrl)),
        ),
      ],
      { op: 'damage', n: 4, t: 0 },
      fn((game, ctx) => controls(game, ctx.ctrl, 'Bat') && game.life(ctx.ctrl, 3)),
    ),
  );
  defineCard('Star Charter', cardDef => {
    const changed = (game: G, playerIndex: number) => {
      const { stats } = game.players[playerIndex];
      return !!(stats.lifeGained || stats.lifeLost);
    };
    // A card's power away from the battlefield; an ability that defines it counts in the library too.
    const powerOf = (game: G, playerIndex: number, found: CardDef) => {
      const stub = {
        ctrl: playerIndex,
        card: { name: found.name, owner: playerIndex },
        counters: {},
        used: {},
        mods: [],
      };
      try {
        if (found.h?.base) {
          return found.h.base(game, stub)[0];
        }
      } catch {
        // That card's rule needs a real permanent; its printed power is the best answer left.
      }
      if (found.cda === 'artifactCreatures') {
        return mine(game, playerIndex, other => game.isCreature(other) && game.hasType(other, 'artifact')).length;
      }
      return found.power ?? 0;
    };
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn(
          (game, ctx) =>
            changed(game, ctx.ctrl) &&
            dig(game, ctx.ctrl, 4, x => x.types.includes('creature') && powerOf(game, ctx.ctrl, x) <= 3),
        ),
      ),
      (game, self, event) => event.player === self.ctrl && changed(game, self.ctrl),
    );
  });
  defineCard('Starfall Invocation', cardDef =>
    giftSpell(
      cardDef,
      'card',
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const all = game.battlefield.filter((x: any) => game.isCreature(x));
        game.destroyAll(all);
        // Only a creature card comes back: a land that some effect had made a creature does not qualify.
        const dead = all
          .filter(
            (permanent: any) =>
              !permanent.token &&
              me.graveyard.includes(permanent.card) &&
              def(permanent.card.name).types.includes('creature'),
          )
          .map((permanent: any) => permanent.card);
        if (!ctx.kicked) {
          return;
        }
        game.pickCards(
          ctx.ctrl,
          'Return one of these creature cards to the battlefield.',
          dead,
          1,
          1,
          (cards: any[]) => {
            game.enterAll(cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })));
          },
        );
      }),
    ),
  );
  defineCard('Valley Questcaller', cardDef => {
    const kin = ['Rabbit', 'Bat', 'Bird', 'Mouse'];
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
      (game, self, event) =>
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        sub(game, event.perm, ...kin) &&
        !waiting(game, self, 'enters'),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, ...kin) && { p: 1, t: 1 },
    );
  });
  defineCard('Warren Warleader', cardDef => {
    withOffspring(cardDef, '{2}');
    const rabbit = tokenName('Rabbit', 1, 1, ['W'], ['Rabbit'], false, []);
    const [first, second] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(1).trim());
    trig(cardDef, 'attackAny', [
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, rabbit, {
            tapped: true,
            afterEntering: (made: any) => game.combat?.attackers.push({ id: made.id, blockers: [], blocked: false }),
          });
        }),
      ),
      makeMode(
        second,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (game.matches({ attacking: true }, permanent, ctx.ctrl)) {
              eot(permanent, { p: 1, t: 1 });
            }
          }
        }),
      ),
    ]);
  });
  defineCard('Whiskervale Forerunner', cardDef =>
    valiant(
      cardDef,
      makeMode(
        row(cardDef, 'Valiant'),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            5,
            x => x.types.includes('creature') && x.mv <= 3,
            card => {
              const toHand = () => game.players[ctx.ctrl].hand.push(card);
              if (game.active !== ctx.ctrl) {
                toHand();
              } else {
                game.may(
                  ctx.ctrl,
                  `Put ${card.name} onto the battlefield? Otherwise it goes to your hand.`,
                  () => game.enter(card, ctx.ctrl),
                  toHand,
                );
              }
            },
          ),
        ),
      ),
    ),
  );
  // ------------------------------------------------------------------ blue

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
  // Casts a card without paying for it; the spell is exiled when it leaves the stack.
  const castThenExile = (game: G, playerIndex: number, card: any) =>
    game.castFree(playerIndex, card, { exileAfter: true });
  const spellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const threshold = (game: G, playerIndex: number) => game.players[playerIndex].graveyard.length >= 7;
  const otter = () => tokenName('Otter', 1, 1, ['U', 'R'], ['Otter'], false, ['prowess']);

  defineCard('Calamitous Tide', cardDef => {
    const creature = battlefield('creature', { optional: true });
    whole(cardDef, [creature, creature], { op: 'bounce', ts: [0, 1] }, { op: 'draw', n: 2 }, { op: 'discard', n: 1 });
    distinct(cardDef);
  });
  defineCard('Daring Waverider', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          graveyardTarget(
            'an instant or sorcery card with mana value 4 or less in your graveyard',
            x => spellCard(x) && x.mv <= 4,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () =>
            castThenExile(game, ctx.ctrl, card),
          );
        }),
      ),
    ),
  );
  defineCard('Dazzling Denial', cardDef =>
    whole(
      cardDef,
      [{ zone: 'stack' }],
      fn((game, ctx) => game.exec({ op: 'counter', t: 0, unless: controls(game, ctx.ctrl, 'Bird') ? 4 : 2 }, ctx)),
    ),
  );
  defineCard('Dire Downdraft', cardDef => {
    hooks(cardDef).less = (game, playerIndex, targets) => {
      const permanent = game.perm(targets[0]);
      return permanent && (permanent.tapped || game.matches({ attacking: true }, permanent, playerIndex)) ? 1 : 0;
    };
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
          game.choose(
            permanent.card.owner,
            `Put ${game.label(permanent)} on the top or the bottom of your library.`,
            [
              { id: 'top', label: 'Top' },
              { id: 'bottom', label: 'Bottom' },
            ],
            1,
            1,
            ([id]: string[]) => game.here(permanent) && game.leave(permanent, id),
          );
        }),
      ),
    );
  });
  defineCard('Dour Port-Mage', cardDef =>
    when(
      cardDef,
      'leaves',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        game.isCreature(event.perm) &&
        event.to !== 'graveyard' &&
        !waiting(game, self, 'leaves'),
    ),
  );
  defineCard('Eddymurk Crab', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.players[playerIndex].graveyard.filter((card: any) => spellCard(def(card.name))).length;
    hooks(cardDef).entering = (game, permanent) => {
      if (game.active !== permanent.ctrl) {
        permanent.tapped = true;
      }
    };
    // "Up to two target creatures" are two different creatures.
    const creature = battlefield('creature', { optional: true, group: 'tap' });
    trig(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'When ~ enters'), [creature, creature], { op: 'tap', t: 0 }, { op: 'tap', t: 1 }),
    );
  });
  defineCard('Finch Formation', cardDef => withOffspring(cardDef, '{3}'));
  defineCard('Into the Flood Maw', cardDef => {
    // A cast from inside another effect skips the check below, so the narrower target is enforced here as well.
    giftSpell(
      cardDef,
      'tapped Fish',
      [battlefield('nonland permanent an opponent controls')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent && (ctx.kicked || game.isCreature(permanent))) {
          game.leave(permanent, 'hand');
        }
      }),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) => {
      const permanent = game.perm(choice.targets[0]);
      return !choice.kicked && permanent && !game.isCreature(permanent)
        ? 'Without the gift this can only target a creature.'
        : null;
    };
  });
  defineCard('Kitnap', cardDef => {
    withGift(cardDef, 'card');
    // The Aura's controller controls the creature for as long as the Aura stays on it.
    hooks(cardDef).entering = (game, aura) => {
      const host = game.perm(aura.attached);
      if (!host) {
        return;
      }
      const was = host.ctrl;
      game.gainControl(host, aura.ctrl);
      aura.onLeave = [
        ...(aura.onLeave ?? []),
        () => {
          if (game.here(host) && host.ctrl === aura.ctrl) {
            game.gainControl(host, was);
          }
        },
      ];
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When ~ enters'),
        [],
        fn((game, ctx) => {
          // CR 608.2h: once the Aura has left, "enchanted creature" is the one it was last attached to.
          const aura = game.perm(ctx.source);
          const host = game.perm(aura ? aura.attached : game.lki(ctx.source)?.attached);
          if (!host) {
            return;
          }
          game.tap(host);
          if (!ctx.ev.perm.cast?.kicked) {
            game.putCounters(host, 'stun', 3);
          }
        }),
      ),
    );
  });
  defineCard('Kitsa, Otterball Elite', cardDef => {
    const text = row(cardDef, 'Copy target');
    ability(
      cardDef,
      text,
      { mana: '{2}', tap: true },
      makeMode(
        text.slice(text.indexOf(': ') + 2),
        [
          onStack(
            'an instant or sorcery spell you control',
            (item, ctrl) => item.kind === 'spell' && item.ctrl === ctrl && spellCard(def(item.card.name)),
          ),
        ],
        { op: 'copySpell', t: 0 },
      ),
      { only: (game, permanent) => (game.power(permanent) >= 3 ? null : 'Its power must be 3 or greater.') },
    );
  });
  defineCard('Knightfisher', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      scripted(rest(row(cardDef, 'Whenever'))),
      youEnter((game, self, entering) => entering !== self && !entering.token && sub(game, entering, 'Bird')),
    ),
  );
  defineCard("Long River's Pull", cardDef => {
    const creatureSpell = (game: G, id: string | null) => {
      const item = game.stack.find((entry: any) => entry.id === id);
      return !!item && game.spellDef(item).types.includes('creature');
    };
    // A cast from inside another effect skips the check below, so the narrower target is enforced here as well.
    giftSpell(
      cardDef,
      'card',
      [{ zone: 'stack' }],
      fn((game, ctx) => {
        if (ctx.kicked || creatureSpell(game, ctx.targets[0])) {
          game.exec({ op: 'counter', t: 0 }, ctx);
        }
      }),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      !choice.kicked && choice.targets[0] && !creatureSpell(game, choice.targets[0])
        ? 'Without the gift this can only target a creature spell.'
        : null;
  });
  defineCard('Mind Spiral', cardDef => {
    const theirs = battlefield('creature an opponent controls', { optional: true });
    giftSpell(
      cardDef,
      'tapped Fish',
      [{ zone: 'player' }, theirs],
      { op: 'draw', n: 3, t: 0 },
      // A cast from inside another effect skips the check below, so the gift is asked about here as well.
      fn((game, ctx) => ctx.kicked && game.exec({ op: 'stun', n: 1, t: 1 }, ctx)),
    );
    // The creature is a target only when the gift was promised, and then it is a required one.
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      if (!choice.kicked) {
        return choice.targets[1] ? 'Only a promised gift lets this target a creature.' : null;
      }
      return choice.targets[1] ? null : 'With the gift promised this needs a creature to target as well.';
    };
  });
  defineCard('Mindwhisker', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl !== source.ctrl && game.isCreature(permanent) && threshold(game, source.ctrl) && { p: -1 },
    ),
  );
  defineCard('Nightwhorl Hermit', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && threshold(game, source.ctrl) && { p: 1, kws: ["can't be blocked"] },
    ),
  );
  defineCard('Otterball Antics', cardDef => {
    const made = otter();
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Create'),
        [],
        fn((game, ctx) => {
          // A copy that was put on the stack was never cast, so it was not cast from anywhere.
          const counter = !ctx.item?.uncast && ctx.item?.from !== 'hand';
          token(game, ctx.ctrl, made, {
            afterEntering: (permanent: any) => counter && game.putCounters(permanent, '+1/+1', 1),
          });
        }),
      ),
    );
  });
  defineCard('Pearl of Wisdom', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (controls(game, playerIndex, 'Otter') ? 1 : 0);
  });
  defineCard('Portent of Calamity', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const top = me.library.splice(0, ctx.x ?? 0);
        const exiled: any[] = [];
        const types = [
          'artifact',
          'battle',
          'creature',
          'enchantment',
          'instant',
          'kindred',
          'land',
          'planeswalker',
          'sorcery',
        ];
        game.event(`${me.name} reveals ${names(top)}.`);
        const toHand = (skip?: any) => {
          for (const card of exiled) {
            if (card !== skip && me.exile.includes(card)) {
              game.move(card, 'hand');
            }
          }
        };
        const finish = () => {
          for (const gone of top) {
            game.bury(gone);
          }
          me.exile.push(...exiled);
          game.event(`${me.name} exiles ${names(exiled)}.`);
          if (exiled.length < 4) {
            toHand();
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'You may cast one of the exiled cards without paying its mana cost. The rest go to your hand.',
            exiled.filter(card => !def(card.name).types.includes('land')),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.castFree(ctx.ctrl, card, { otherwise: () => toHand() });
              }
              toHand(card);
            },
          );
        };
        const ask = (index: number) => {
          if (index === types.length) {
            finish();
            return;
          }
          game.pickCards(
            ctx.ctrl,
            `You may exile one ${types[index]} card from among the revealed cards.`,
            top.filter((card: any) => def(card.name).types.includes(types[index])),
            0,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                exiled.push(...top.splice(top.indexOf(card), 1));
              }
              ask(index + 1);
            },
          );
        };
        ask(0);
      }),
    ),
  );
  defineCard('Shoreline Looter', cardDef => {
    cardDef.keywords.push("can't be blocked");
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          if (!threshold(game, ctx.ctrl)) {
            game.discard(ctx.ctrl, 1);
          }
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  });
  defineCard('Skyskipper Duo', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('other creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Splash Lasher', cardDef => withOffspring(cardDef, '{1}{U}'));
  defineCard('Splash Portal', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const { card, token: wasToken } = permanent;
        game.leave(permanent, 'exile');
        if (wasToken || !game.take(card)) {
          return;
        }
        // Its creature types are read from the permanent that came back, which is a new object.
        game.enter(card, card.owner, {
          afterEntering: (entered: any) => {
            if (sub(game, entered, 'Bird', 'Frog', 'Otter', 'Rat')) {
              game.draw(ctx.ctrl, 1);
            }
          },
        });
      }),
    ),
  );
  defineCard('Thought Shucker', cardDef => {
    const text = row(cardDef, 'Activate only');
    ability(
      cardDef,
      text,
      {
        mana: '{1}{U}',
        // Only once, ever: the permanent remembers that the ability has been activated.
        extra: {
          can: (_game, permanent) => !permanent.used.shucked,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            permanent.used.shucked = game.turn;
            next();
          },
        },
      },
      makeMode(rest(text), [], { op: 'counters', n: 1, t: 'self' }, { op: 'draw', n: 1 }),
      {
        only: (game, permanent) =>
          threshold(game, permanent.ctrl) ? null : 'You need seven or more cards in your graveyard.',
      },
    );
  });
  defineCard('Thundertrap Trainer', cardDef => {
    withOffspring(cardDef, '{4}');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, x => !x.types.includes('creature') && !x.types.includes('land'))),
      ),
    );
  });
  // The creaturesEntered mechanic counts the creatures that entered under each player's control this turn.
  defineCard('Waterspout Warden', cardDef =>
    when(
      cardDef,
      'attacks',
      scripted(row(cardDef).replace(/^.*?turn, /, '')),
      (game, self, event) => event.perm === self && othersEntered(game, self) > 0,
    ),
  );
  defineCard('Wishing Well', cardDef => {
    const text = row(cardDef, 'coin counter');
    const [first, second] = rest(text).split(/(?<=\.) (?=When you do)/);
    // The second ability triggers when the counter is put on, and takes its target then.
    const wish = makeMode(
      second,
      [
        {
          zone: 'gy',
          desc: 'an instant or sorcery card in your graveyard whose mana value is the number of coin counters',
          pick: (game: G, ctrl: number, source?: string) => {
            const coins = game.perm(source)?.counters.coin ?? 0;
            return game.players[ctrl].graveyard
              .filter((card: any) => spellCard(def(card.name)) && def(card.name).mv === coins)
              .map((card: any) => card.id);
          },
        },
      ],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card) {
          return;
        }
        game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () =>
          castThenExile(game, ctx.ctrl, card),
        );
      }),
    );
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const well = game.perm(ctx.source);
          if (!well) {
            return;
          }
          game.putCounters(well, 'coin', 1);
          reflex(game, ctx, wish);
        }),
      ),
      { sorcery: true },
    );
  });
  // ------------------------------------------------------------------ black

  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(1).trim());
  // A target that is chosen only when the gift was promised, and is a required target then.
  const giftOnly = (cardDef: CardDef, index: number) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      if (!choice.kicked) {
        return choice.targets[index] ? 'Only a promised gift lets this take that target.' : null;
      }
      return choice.targets[index] ? null : 'With the gift promised this needs its other target as well.';
    };
  };
  const lostLife = (game: G, playerIndex: number) => !!game.players[playerIndex].stats.lifeLost;
  const lifeChanged = (game: G, playerIndex: number) =>
    lostLife(game, playerIndex) || !!game.players[playerIndex].stats.lifeGained;
  const drain = (game: G, me: number, n: number) => {
    game.life(1 - me, -n);
    game.life(me, n);
  };
  // Forage: exile three cards from your graveyard or sacrifice a Food.
  const foods = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => sub(game, permanent, 'Food') && game.canSacrifice(permanent));
  const canForage = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.length >= 3 || foods(game, playerIndex).length > 0;
  const forage = (game: G, playerIndex: number, then: () => void) => {
    const { graveyard } = game.players[playerIndex];
    const exileThree = () =>
      game.pickCards(playerIndex, 'Forage: exile three cards from your graveyard.', graveyard, 3, 3, (cards: any[]) => {
        for (const card of cards) {
          game.move(card, 'exile');
        }
        game.event(`${game.pname(playerIndex)} forages by exiling ${names(cards)}.`);
        game.emit('forage', { player: playerIndex });
        then();
      });
    const eat = () =>
      game.pickPerms(playerIndex, 'Forage: sacrifice a Food.', foods(game, playerIndex), 1, 1, ([food]: any[]) => {
        game.sacrifice(food);
        game.emit('forage', { player: playerIndex });
        then();
      });
    if (graveyard.length < 3) {
      eat();
    } else if (!foods(game, playerIndex).length) {
      exileThree();
    } else {
      game.choose(
        playerIndex,
        'Forage: exile three cards from your graveyard or sacrifice a Food.',
        [
          { id: 'exile', label: 'Exile three cards from your graveyard' },
          { id: 'food', label: 'Sacrifice a Food' },
        ],
        1,
        1,
        ([id]: string[]) => (id === 'exile' ? exileThree() : eat()),
      );
    }
  };
  // A nonland permanent; an emblem is kept on the battlefield list but is not a permanent.
  const nonland = (game: G, permanent: any) => game.hasType(permanent, 'permanent') && !game.hasType(permanent, 'land');
  // The player loses life unless they choose to sacrifice a nonland permanent or to discard a card.
  const loseUnless = (game: G, victim: number, n: number) => {
    const nonlands = mine(game, victim, permanent => nonland(game, permanent) && game.canSacrifice(permanent));
    const options = [{ id: 'life', label: `Lose ${n} life` }];
    if (nonlands.length) {
      options.push({ id: 'sacrifice', label: 'Sacrifice a nonland permanent' });
    }
    if (game.players[victim].hand.length) {
      options.push({ id: 'discard', label: 'Discard a card' });
    }
    game.choose(
      victim,
      `Lose ${n} life, or sacrifice a nonland permanent, or discard a card.`,
      options,
      1,
      1,
      ([id]: string[]) => {
        if (id === 'life') {
          game.life(victim, -n);
        } else if (id === 'discard') {
          game.discard(victim, 1);
        } else {
          game.pickPerms(victim, 'Choose a nonland permanent to sacrifice.', nonlands, 1, 1, ([permanent]: any[]) =>
            game.sacrifice(permanent),
          );
        }
      },
    );
  };
  const creatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  const oneOne = (permanent: any) => {
    permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], base: [1, 1] }];
  };

  defineCard('Agate-Blade Assassin', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => drain(game, ctx.ctrl, 1)),
      ),
    ),
  );
  defineCard('Coiling Rebirth', cardDef =>
    giftSpell(
      cardDef,
      'card',
      [graveyardTarget('a creature card in your graveyard', creatureCard)],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card || !game.take(card)) {
          return;
        }
        // A creature with an "as this enters" choice is not on the battlefield until that choice is made.
        game.enter(card, ctx.ctrl, {
          afterEntering: (permanent: any) => {
            if (ctx.kicked && !game.defOf(permanent).legendary) {
              game.copyToken(permanent, ctx.ctrl, {}, oneOne);
            }
          },
        });
      }),
    ),
  );
  defineCard('Consumed by Greed', cardDef => {
    giftSpell(
      cardDef,
      'card',
      [OPP, graveyardTarget('a creature card in your graveyard', creatureCard, true, true)],
      fn((game, ctx) => {
        const victim = 1 - ctx.ctrl;
        if (!ctx.targets[0]) {
          return;
        }
        const theirs = creatures(game, victim);
        const most = Math.max(...theirs.map((permanent: any) => game.power(permanent)));
        game.pickPerms(
          victim,
          'Sacrifice a creature with the greatest power among creatures you control.',
          theirs.filter((permanent: any) => game.power(permanent) === most && game.canSacrifice(permanent)),
          1,
          1,
          ([permanent]: any[]) => permanent && game.sacrifice(permanent),
        );
      }),
      // A cast from inside another effect skips the check, so the gift is asked about here as well.
      fn((game, ctx) => ctx.kicked && game.exec({ op: 'raise', t: 1 }, ctx)),
    );
    giftOnly(cardDef, 1);
  });
  defineCard("Cruelclaw's Heist", cardDef =>
    giftSpell(
      cardDef,
      'card',
      [OPP],
      fn((game, ctx) => {
        if (!ctx.targets[0]) {
          return;
        }
        lookAtHand(game, ctx.ctrl, hand =>
          game.pickCards(
            ctx.ctrl,
            'Choose a nonland card to exile.',
            hand.filter(card => !def(card.name).types.includes('land')),
            1,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.event(`${card.name} is exiled.`);
              if (ctx.kicked) {
                game.grant(card, { by: ctx.ctrl, zone: 'exile', any: true, spellOnly: true });
              }
            },
          ),
        );
      }),
    ),
  );
  defineCard('Daggerfang Duo', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Mill two cards?', () => game.exec({ op: 'mill', n: 2 }, ctx))),
      ),
    ),
  );
  defineCard('Darkstar Augur', cardDef => {
    withOffspring(cardDef, '{B}');
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const card = me.library.shift();
          if (!card) {
            return;
          }
          me.hand.push(card);
          game.event(`${me.name} reveals ${card.name} and puts it into their hand.`);
          game.life(ctx.ctrl, -def(card.name).mv);
        }),
      ),
    );
  });
  defineCard('Downwind Ambusher', cardDef => {
    const [first, second] = bullets(cardDef);
    trig(cardDef, 'etb', [
      scripted(first),
      makeMode(
        second,
        [
          pickOf(
            'a creature an opponent controls that was dealt damage this turn',
            // Marked damage is not the same: regeneration removes it, and some creatures keep it from turn to turn.
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl &&
              game.isCreature(permanent) &&
              game.turnLog.damage.some((record: any) => record.perm === permanent.id),
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    ]);
  });
  defineCard('Early Winter', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      scripted(first),
      makeMode(
        second,
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const victim = 1 - ctx.ctrl;
          game.pickPerms(
            victim,
            'Exile an enchantment you control.',
            mine(game, victim, permanent => game.hasType(permanent, 'enchantment')),
            1,
            1,
            ([permanent]: any[]) => permanent && game.leave(permanent, 'exile'),
          );
        }),
      ),
    );
  });
  defineCard('Feed the Cycle', cardDef => {
    // The extra cost is foraging, or {B} in its place; the {B} rides on the kicker.
    cardDef.kicker = { mana: parseCost('{B}'), text: '{B}, in place of foraging' };
    hooks(cardDef).check = (game, playerIndex, choice) =>
      choice.kicked || canForage(game, playerIndex) ? null : 'You must forage or pay {B} to cast this.';
    hooks(cardDef).onCast = (game, item) => {
      if (item.kicked) {
        return;
      }
      const able = canForage(game, item.ctrl);
      // A cast from inside another effect never asked which of the two costs to pay, so it is asked here.
      const plan = () => (item.kicked === undefined ? game.plan(item.ctrl, parseCost('{B}')) : null);
      const payMana = () => {
        game.pay(item.ctrl, plan());
        game.event(`${game.pname(item.ctrl)} pays {B}.`);
      };
      if (able && plan()) {
        game.choose(
          item.ctrl,
          `${cardDef.name}: forage, or pay {B}?`,
          [
            { id: 'forage', label: 'Forage' },
            { id: 'mana', label: 'Pay {B}' },
          ],
          1,
          1,
          ([id]: string[]) => (id === 'forage' ? forage(game, item.ctrl, () => {}) : payMana()),
        );
      } else if (able) {
        forage(game, item.ctrl, () => {});
      } else if (plan()) {
        payMana();
      }
    };
  });
  defineCard("Hazel's Nocturne", cardDef => {
    const card = graveyardTarget('a creature card in your graveyard', creatureCard, true, true);
    whole(
      cardDef,
      [card, card],
      { op: 'raise', t: 0 },
      { op: 'raise', t: 1 },
      fn((game, ctx) => drain(game, ctx.ctrl, 2)),
    );
    distinct(cardDef);
  });
  defineCard('Huskburster Swarm', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => {
      const me = game.players[playerIndex];
      const exiled = game.players
        .flatMap((player: any) => player.exile)
        .filter((card: any) => card.owner === playerIndex);
      return [...me.graveyard, ...exiled].filter((card: any) => creatureCard(def(card.name))).length;
    };
  });
  defineCard('Iridescent Vinelasher', cardDef => withOffspring(cardDef, '{2}'));
  defineCard('Nocturnal Hunger', cardDef =>
    giftSpell(
      cardDef,
      'Food',
      [battlefield('creature')],
      { op: 'destroy', t: 0 },
      fn((game, ctx) => !ctx.kicked && game.life(ctx.ctrl, -2)),
    ),
  );
  defineCard('Persistent Marshstalker', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && {
          p: mine(game, source.ctrl, other => other !== source && sub(game, other, 'Rat')).length,
        },
    );
    const text = row(cardDef, 'Whenever you attack');
    const cost = parseCost('{2}{B}');
    cardDef.gyTrigs = [
      {
        on: 'attackAny',
        when: (game, self, event) =>
          event.player === self.ctrl &&
          threshold(game, self.ctrl) &&
          !!game.combat?.attackers.some((attack: any) => sub(game, game.perm(attack.id), 'Rat')),
        modes: [
          makeMode(
            text,
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              if (!threshold(game, ctx.ctrl) || !game.same(ctx.ev.ref) || !game.plan(ctx.ctrl, cost)) {
                return;
              }
              game.may(ctx.ctrl, `Pay {2}{B} to return ${card.name} to the battlefield tapped and attacking?`, () => {
                game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost));
                if (!game.take(card)) {
                  return;
                }
                const afterEntering = (permanent: any) => {
                  game.combat?.attackers.push({ id: permanent.id, blockers: [], blocked: false });
                };
                game.enter(card, ctx.ctrl, { tapped: true, afterEntering });
              });
            }),
          ),
        ],
      },
    ];
  });
  defineCard('Psychic Whorl', cardDef =>
    whole(
      cardDef,
      [OPP],
      { op: 'discard', n: 2, t: 0 },
      fn((game, ctx) => controls(game, ctx.ctrl, 'Rat') && game.exec({ op: 'surveil', n: 2 }, ctx)),
    ),
  );
  defineCard('Ruthless Negotiation', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target opponent'),
        [OPP],
        fn((game, ctx) => {
          const victim = 1 - ctx.ctrl;
          const done = () => ctx.item?.from === 'graveyard' && game.draw(ctx.ctrl, 1);
          if (!ctx.targets[0]) {
            return;
          }
          game.pickCards(victim, 'Exile a card from your hand.', game.players[victim].hand, 1, 1, (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'exile');
            }
            if (cards.length) {
              game.event(`${game.pname(victim)} exiles a card from their hand.`);
            }
            done();
          });
        }),
      ),
    ),
  );
  defineCard('Scales of Shale', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Lizard')).length;
  });
  defineCard('Sinister Monolith', cardDef => {
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      {
        tap: true,
        sac: true,
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= 2,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -2);
            next();
          },
        },
      },
      makeMode(after(text), [], { op: 'draw', n: 2 }),
      { sorcery: true },
    );
  });
  defineCard('Stargaze', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const count = ctx.x ?? 0;
        const top = me.library.splice(0, 2 * count);
        game.pickCards(
          ctx.ctrl,
          `You see ${names(top)}. Choose ${count} to put into your hand; the rest go to your graveyard.`,
          top,
          count,
          count,
          (cards: any[]) => {
            me.hand.push(...cards);
            for (const gone of top.filter((card: any) => !cards.includes(card))) {
              game.bury(gone);
            }
            game.life(ctx.ctrl, -count);
          },
        );
      }),
    ),
  );
  defineCard('Starlit Soothsayer', cardDef =>
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => lifeChanged(game, ctx.ctrl) && game.exec({ op: 'surveil', n: 1 }, ctx)),
      ),
      (game, self, event) => event.player === self.ctrl && lifeChanged(game, self.ctrl),
    ),
  );
  defineCard('Starscape Cleric', cardDef => withOffspring(cardDef, '{2}{B}'));
  defineCard('Thornplate Intimidator', cardDef => {
    withOffspring(cardDef, '{3}');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => ctx.targets[0] && loseUnless(game, 1 - ctx.ctrl, 3)),
      ),
    );
  });
  defineCard('Thought-Stalker Warlock', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => {
          const victim = 1 - ctx.ctrl;
          if (!ctx.targets[0]) {
            return;
          }
          if (!lostLife(game, victim)) {
            game.discard(victim, 1);
            return;
          }
          lookAtHand(game, ctx.ctrl, hand =>
            game.pickCards(
              ctx.ctrl,
              'Choose a nonland card for them to discard.',
              hand.filter(card => !def(card.name).types.includes('land')),
              1,
              1,
              (cards: any[]) => game.discardCards(victim, cards),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Valley Rotcaller', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) =>
          drain(
            game,
            ctx.ctrl,
            mine(
              game,
              ctx.ctrl,
              permanent => permanent.id !== ctx.source && sub(game, permanent, 'Squirrel', 'Bat', 'Lizard', 'Rat'),
            ).length,
          ),
        ),
      ),
    ),
  );
  defineCard('Wick, the Whorled Mind', cardDef => {
    const snail = tokenName('Snail', 1, 1, ['B'], ['Snail'], false, []);
    const snails = (game: G, playerIndex: number) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Snail'));
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const found = snails(game, ctx.ctrl);
          if (!found.length) {
            token(game, ctx.ctrl, snail);
          } else {
            game.pickPerms(ctx.ctrl, 'Put a +1/+1 counter on a Snail you control.', found, 1, 1, ([permanent]: any[]) =>
              game.putCounters(permanent, '+1/+1', 1),
            );
          }
        }),
      ),
      youEnter((game, self, entering) => entering === self || sub(game, entering, 'Rat')),
    );
    const text = row(cardDef, 'Sacrifice a Snail');
    ability(
      cardDef,
      text,
      {
        mana: '{U}{B}{R}',
        extra: {
          can: (game, _permanent, playerIndex) => snails(game, playerIndex).some((x: any) => game.canSacrifice(x)),
          pay: (game, _permanent, playerIndex, paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose a Snail to sacrifice.',
              snails(game, playerIndex).filter((x: any) => game.canSacrifice(x)),
              1,
              1,
              ([found]: any[]) => {
                paid.power = game.power(found);
                game.sacrifice(found);
                next();
              },
            ),
        },
      },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          const power = Math.max(0, ctx.paid?.power ?? 0);
          game.damagePlayer(1 - ctx.ctrl, power, ctx.kws, ctx.ctrl, game.dealer(ctx));
          game.draw(ctx.ctrl, power);
        }),
      ),
    );
  });
  defineCard("Wick's Patrol", cardDef => {
    const [first, second] = row(cardDef, 'enters').split(/(?<=\.) (?=When you do)/);
    trig(
      cardDef,
      'etb',
      makeMode(
        first,
        [],
        { op: 'mill', n: 3 },
        fn((game, ctx) =>
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [battlefield('creature an opponent controls')],
              fn((later, inner) => {
                const permanent = later.perm(inner.targets[0]);
                const most = Math.max(0, ...later.players[inner.ctrl].graveyard.map((card: any) => def(card.name).mv));
                if (permanent) {
                  eot(permanent, { p: -most, t: -most });
                }
              }),
            ),
          ),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ red

  defineCard('Agate Assault', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        first,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['exile instead'] });
          game.damagePerm(permanent, 4, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
      scripted(second),
    );
  });
  defineCard('Blooming Blast', cardDef =>
    giftSpell(
      cardDef,
      'Treasure',
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const controller = permanent.ctrl;
        game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        if (ctx.kicked) {
          game.damagePlayer(controller, 3, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    ),
  );
  defineCard('Conduct Electricity', cardDef =>
    whole(
      cardDef,
      [
        battlefield('creature'),
        pickOf('a creature token', (game, permanent) => permanent.token && game.isCreature(permanent), true),
      ],
      { op: 'damage', n: 6, t: 0 },
      { op: 'damage', n: 2, t: 1 },
    ),
  );
  defineCard('Coruscation Mage', cardDef => withOffspring(cardDef, '{2}'));
  defineCard("Dragonhawk, Fate's Tempest", cardDef => {
    const mode = makeMode(
      row(cardDef, 'enters or attacks'),
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const count = creatures(game, ctx.ctrl).filter((permanent: any) => game.power(permanent) >= 4).length;
        const cards = me.library.splice(0, count);
        if (!cards.length) {
          return;
        }
        me.exile.push(...cards);
        // "Until your next end step": the permission is over as that end step begins, before the damage trigger
        // resolves, so the cards can't be played in response to it.
        const next = (me.turns ?? 0) + (game.active === ctx.ctrl && !['end', 'cleanup'].includes(game.step) ? 0 : 1);
        const ends = (inner: G) => {
          const turns = inner.players[ctx.ctrl].turns ?? 0;
          return (
            turns > next || (turns === next && (inner.active !== ctx.ctrl || ['end', 'cleanup'].includes(inner.step)))
          );
        };
        for (const card of cards) {
          game.grant(card, { by: ctx.ctrl, zone: 'exile', ends });
        }
        // A card that was played and came back to exile is a new object, not one of "those cards" (CR 400.7).
        const refs = cards.map((card: any) => game.ref(card));
        game.event(`${me.name} exiles ${names(cards)} and may play them until their next end step.`);
        game.later(
          ctx.ctrl,
          ctx.name,
          'It deals 2 damage to each opponent for each of the exiled cards that was not played.',
          () => {
            const left = refs.filter((ref: any) => game.same(ref)).map((ref: any) => ref.card);
            for (const card of left) {
              game.grants.delete(card.id);
            }
            game.damagePlayer(1 - ctx.ctrl, 2 * left.length, ctx.kws, ctx.ctrl, game.dealer(ctx));
          },
          ctx.ctrl,
        );
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Emberheart Challenger', cardDef =>
    valiant(cardDef, makeMode(row(cardDef, 'Valiant'), [], { op: 'impulse', n: 1, until: 'turn' })),
  );
  defineCard('Flamecache Gecko', cardDef =>
    when(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          if (lostLife(game, 1 - ctx.ctrl)) {
            game.players[ctx.ctrl].pool.push(['B'], ['R']);
          }
        }),
      ),
      (game, self, event) => event.perm === self && lostLife(game, 1 - self.ctrl),
    ),
  );
  defineCard('Frilled Sparkshooter', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (lostLife(game, 1 - permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
  });
  defineCard('Harnesser of Storms', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Exile the top card of your library? You may play it this turn.', () =>
            game.exec({ op: 'impulse', n: 1, until: 'turn' }, ctx),
          ),
        ),
      ),
      (_game, self, event) =>
        event.player === self.ctrl && (!creatureCard(event.d) || event.d.subtypes.includes('Otter')),
      true,
    ),
  );
  defineCard('Hearthborn Battler', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, _self, event) => game.players[event.player].stats.spells === 2,
    ),
  );
  defineCard('Hired Claw', cardDef => {
    when(
      cardDef,
      'attackAny',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.player === self.ctrl &&
        !!game.combat?.attackers.some((attack: any) => sub(game, game.perm(attack.id), 'Lizard')),
    );
    const text = row(cardDef, 'Activate only');
    ability(cardDef, text, { mana: '{1}{R}' }, makeMode(rest(text), [], { op: 'counters', n: 1, t: 'self' }), {
      once: true,
      only: (game, permanent) => (lostLife(game, 1 - permanent.ctrl) ? null : 'No opponent has lost life this turn.'),
    });
  });
  defineCard('Manifold Mouse', cardDef => {
    withOffspring(cardDef, '{2}');
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [battlefield('Mouse you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Choose what ${game.label(permanent)} gains until end of turn.`,
            [
              { id: 'double strike', label: 'Double strike' },
              { id: 'trample', label: 'Trample' },
            ],
            1,
            1,
            (kws: string[]) => eot(permanent, { kws }),
          );
        }),
      ),
    );
  });
  defineCard('Might of the Meek', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: controls(game, ctx.ctrl, 'Mouse') ? 1 : 0, kws: ['trample'] });
        }
      }),
      { op: 'draw', n: 1 },
    ),
  );
  defineCard('Rabid Gnaw', cardDef =>
    whole(
      cardDef,
      [
        battlefield('creature you control'),
        pickOf(
          "a creature you don't control",
          (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
        ),
      ],
      fn((game, ctx) => {
        const [biter, bitten] = ctx.targets.map((id: string) => game.perm(id));
        if (!biter) {
          return;
        }
        eot(biter, { p: 1 });
        if (bitten) {
          hit(game, biter, bitten, game.power(biter));
        }
      }),
    ),
  );
  defineCard('Reptilian Recruiter', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const lizard =
            mine(game, ctx.ctrl, other => other.id !== ctx.source && sub(game, other, 'Lizard')).length > 0;
          if (game.power(permanent) > 2 && !lizard) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'] });
        }),
      ),
    ),
  );
  defineCard('Steampath Charger', cardDef => withOffspring(cardDef, '{2}'));
  defineCard('Stormsplitter', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl, {}, (made: any) =>
            game.later(ctx.ctrl, ctx.name, 'Exile the token copy.', () => game.here(made) && game.leave(made, 'exile')),
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && spellCard(event.d),
    ),
  );
  defineCard('Sunspine Lynx', cardDef => {
    // The compiler already reads the rule about gaining life as the flag noLifeGain.
    flag(cardDef, 'noPrevent');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const nonbasic = (playerIndex: number) =>
            mine(game, playerIndex, land => game.hasType(land, 'land') && !game.defOf(land).basic).length;
          for (const [i, n] of [nonbasic(0), nonbasic(1)].entries()) {
            game.damagePlayer(i, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
  });
  defineCard('Take Out the Trash', cardDef =>
    whole(
      cardDef,
      [battlefield('creature or planeswalker')],
      { op: 'damage', n: 3, t: 0 },
      fn((game, ctx) => controls(game, ctx.ctrl, 'Raccoon') && game.exec({ op: 'rummage' }, ctx)),
    ),
  );
  // ------------------------------------------------------------------ seasons

  // Up to five pawprints' worth of modes, any mode more than once. Every affordable combination is offered as one
  // mode of the spell, with the cheaper modes carried out first, as they are printed.
  const season = (cardDef: CardDef, modes: [Mode, Mode, Mode]) => {
    const combos: Mode[] = [];
    for (let threes = 0; threes <= 1; threes += 1) {
      for (let twos = 0; twos <= 2; twos += 1) {
        for (let ones = 0; ones <= 5; ones += 1) {
          const counts = [ones, twos, threes];
          const worth = ones + 2 * twos + 3 * threes;
          if (worth >= 1 && worth <= 5) {
            const picked = counts.flatMap((count, index) => Array.from({ length: count }, () => modes[index]));
            const label = counts
              .map((count, index) => (count ? `${count} x ${'{P}'.repeat(index + 1)}` : ''))
              .filter(Boolean)
              .join(', ');
            combos.push({
              ...picked.reduce(both),
              name: label,
              text: counts
                .map((count, index) => (count ? `${count} x (${modes[index].text})` : ''))
                .filter(Boolean)
                .join(' '),
            });
          }
        }
      }
    }
    spell(cardDef, ...combos);
  };
  const pawprints = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('{P}'))
      .map(line => line.slice(line.indexOf('— ') + 2));

  defineCard('Season of the Burrow', cardDef => {
    const [first, second, third] = pawprints(cardDef);
    season(cardDef, [
      scripted(first),
      makeMode(
        second,
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const controller = permanent.ctrl;
          game.leave(permanent, 'exile');
          game.draw(controller, 1);
        }),
      ),
      makeMode(
        third,
        [
          graveyardTarget(
            'a permanent card with mana value 3 or less in your graveyard',
            x => isPermanent(x) && x.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          // The keywordCounters mechanic gives a permanent with an indestructible counter indestructible.
          if (card && game.take(card)) {
            game.enter(card, ctx.ctrl, { counters: { indestructible: 1 } });
          }
        }),
      ),
    ]);
  });
  defineCard('Season of Weaving', cardDef => {
    const [first, second, third] = pawprints(cardDef);
    season(cardDef, [
      scripted(first),
      makeMode(
        second,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose an artifact or creature you control to copy.',
            mine(game, ctx.ctrl, permanent => game.isCreature(permanent) || game.hasType(permanent, 'artifact')),
            1,
            1,
            ([permanent]: any[]) => permanent && game.copyToken(permanent, ctx.ctrl),
          ),
        ),
      ),
      makeMode(
        third,
        [],
        // They all return at once.
        fn(game =>
          game.leaveAll(
            game.battlefield
              .filter((x: any) => !x.token && !game.hasType(x, 'land') && !game.hasType(x, 'emblem'))
              .map((perm: any) => ({ perm, to: 'hand' })),
          ),
        ),
      ),
    ]);
  });
  defineCard('Season of Gathering', cardDef => {
    const [first, second, third] = pawprints(cardDef);
    season(cardDef, [
      makeMode(
        first,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Put a +1/+1 counter on a creature you control.',
            creatures(game, ctx.ctrl),
            1,
            1,
            ([permanent]: any[]) => {
              if (!permanent) {
                return;
              }
              game.putCounters(permanent, '+1/+1', 1);
              eot(permanent, { kws: ['vigilance', 'trample'] });
            },
          ),
        ),
      ),
      makeMode(
        second,
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a type. Every permanent of that type is destroyed.',
            [
              { id: 'artifact', label: 'Artifact' },
              { id: 'enchantment', label: 'Enchantment' },
            ],
            1,
            1,
            ([type]: string[]) => game.destroyAll(game.battlefield.filter((x: any) => game.hasType(x, type))),
          ),
        ),
      ),
      makeMode(third, [], { op: 'draw', n: 'greatestPower' }),
    ]);
  });

  // ------------------------------------------------------------------ green

  const mayForage = (game: G, playerIndex: number, then: () => void) => {
    if (canForage(game, playerIndex)) {
      game.may(playerIndex, 'Forage?', () => forage(game, playerIndex, then));
    }
  };
  const permanentCard = (optional = false) =>
    graveyardTarget('a permanent card in your graveyard', isPermanent, true, optional);
  // One target, or two when the gift was promised.
  const twoWithGift = (cardDef: CardDef) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const [first, second] = choice.targets;
      if (!choice.kicked) {
        return second ? 'Only a promised gift lets this take a second target.' : null;
      }
      if (!second) {
        return 'With the gift promised this needs two targets.';
      }
      return first === second ? 'The two targets must be different.' : null;
    };
  };

  defineCard('Bushy Bodyguard', cardDef => {
    withOffspring(cardDef, '{2}');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          mayForage(game, ctx.ctrl, () => {
            const self = game.perm(ctx.source);
            if (self) {
              game.putCounters(self, '+1/+1', 2);
            }
          }),
        ),
      ),
    );
  });
  defineCard('Cache Grab', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const milled = game.mill(ctx.ctrl, 4);
        game.event(`${me.name} mills ${names(milled)}.`);
        game.pickCards(
          ctx.ctrl,
          'You may put a permanent card from among the milled cards into your hand.',
          milled.filter((card: any) => me.graveyard.includes(card) && isPermanent(def(card.name))),
          0,
          1,
          ([card]: any[]) => {
            if (card) {
              game.move(card, 'hand');
            }
            if (controls(game, ctx.ctrl, 'Squirrel') || (card && def(card.name).subtypes.includes('Squirrel'))) {
              token(game, ctx.ctrl, 'Food');
            }
          },
        );
      }),
    ),
  );
  defineCard('Clifftop Lookout', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const found = game.digUntil(ctx.ctrl, (x: CardDef) => x.types.includes('land'));
          game.event(`${game.pname(ctx.ctrl)} reveals ${names([...found.rest, ...found.hit])}.`);
          game.enterAll(found.hit.map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })));
          game.bottomRandom(ctx.ctrl, found.rest);
        }),
      ),
    ),
  );
  defineCard('Curious Forager', cardDef => {
    const [first, second] = row(cardDef, 'enters').split(/(?<=\.) (?=When you do)/);
    trig(
      cardDef,
      'etb',
      makeMode(
        first,
        [],
        fn((game, ctx) =>
          mayForage(game, ctx.ctrl, () =>
            reflex(game, ctx, makeMode(second, [permanentCard()], { op: 'raise', t: 0 })),
          ),
        ),
      ),
    );
  });
  defineCard('Druid of the Spade', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && mine(game, source.ctrl, other => other.token).length > 0 && { p: 2, kws: ['trample'] },
    ),
  );
  defineCard('Fecund Greenshell', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.lands(source.ctrl).length >= 10 && { p: 2, t: 2 },
    );
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const card = me.library[0];
          if (!card) {
            return;
          }
          const toHand = () => game.move(card, 'hand');
          if (!def(card.name).types.includes('land')) {
            toHand();
          } else {
            game.may(
              ctx.ctrl,
              `The top card is ${card.name}. Put it onto the battlefield tapped? Otherwise it goes to your hand.`,
              () => game.take(card) && game.enter(card, ctx.ctrl, { tapped: true }),
              toHand,
            );
          }
        }),
      ),
      youEnter((game, self, entering) => entering === self || game.toughness(entering) > game.power(entering)),
    );
  });
  defineCard('Hazardroot Herbalist', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: 1, kws: permanent.token ? ['deathtouch'] : [] });
          }
        }),
      ),
    ),
  );
  defineCard('Hivespine Wolverine', cardDef => {
    const [first, second, third] = bullets(cardDef);
    trig(cardDef, 'etb', [
      scripted(first),
      makeMode(
        second,
        [pickOf('a creature token', (game, permanent) => permanent.token && game.isCreature(permanent))],
        { op: 'fight', t: 'self', t2: 0 },
      ),
      scripted(third),
    ]);
  });
  defineCard('Honored Dreyleader', cardDef => {
    const kin = (game: G, permanent: any) => sub(game, permanent, 'Squirrel', 'Food');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When ~ enters'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', mine(game, ctx.ctrl, other => other !== self && kin(game, other)).length);
          }
        }),
      ),
    );
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'Whenever another'), [], { op: 'counters', n: 1, t: 'self' }),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && kin(game, event.perm),
    );
  });
  defineCard('Keen-Eyed Curator', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return false;
      }
      const exiled = game.players.flatMap((player: any) => player.exile);
      const types = (source.held ?? [])
        .filter((card: any) => exiled.includes(card))
        .flatMap((card: any) => def(card.name).types);
      return new Set(types).size >= 4 && { p: 4, t: 4, kws: ['trample'] };
    });
    // The compiled ability exiles the card; this version also remembers it as exiled with the creature.
    cardDef.activated[0].modes[0].effects = [
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        const self = game.perm(ctx.source);
        if (!card) {
          return;
        }
        game.move(card, 'exile');
        game.event(`${card.name} is exiled from the graveyard.`);
        if (self) {
          self.held = [...(self.held ?? []), card];
        }
      }),
    ];
  });
  defineCard('Longstalk Brawl', cardDef =>
    giftSpell(
      cardDef,
      'tapped Fish',
      [
        battlefield('creature you control'),
        pickOf(
          "a creature you don't control",
          (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
        ),
      ],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent && ctx.kicked) {
          game.putCounters(permanent, '+1/+1', 1);
        }
      }),
      { op: 'fight', t: 0, t2: 1 },
    ),
  );
  defineCard('Lumra, Bellow of the Woods', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const count = game.lands(permanent.ctrl).length;
      return [count, count];
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        { op: 'mill', n: 4 },
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const lands = me.graveyard.filter((x: any) => def(x.name).types.includes('land'));
          game.enterAll(lands.map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })));
        }),
      ),
    );
  });
  defineCard('Mistbreath Elder', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const others = creatures(game, ctx.ctrl).filter((other: any) => other !== self);
          if (others.length) {
            game.pickPerms(
              ctx.ctrl,
              "Return another creature you control to its owner's hand.",
              others,
              1,
              1,
              ([other]: any[]) => {
                game.leave(other, 'hand');
                if (self && game.here(self)) {
                  game.putCounters(self, '+1/+1', 1);
                }
              },
            );
          } else if (self) {
            game.may(
              ctx.ctrl,
              `Return ${game.label(self)} to its owner's hand?`,
              () => game.here(self) && game.leave(self, 'hand'),
            );
          }
        }),
      ),
    ),
  );
  defineCard('Overprotect', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: 3, t: 3, kws: ['trample', 'hexproof', 'indestructible'] });
        }
      }),
    ),
  );
  defineCard('Pawpatch Recruit', cardDef => {
    withOffspring(cardDef, '{2}');
    // The creature that became the target is the event's, so the trigger's target leaves it out.
    const yoursBut = filterOf('creature you control');
    when(
      cardDef,
      'targeted',
      makeMode(
        row(cardDef, 'Whenever'),
        [
          {
            zone: 'bf',
            desc: 'a creature you control other than the one that became the target',
            pick: (game, ctrl, source, event) =>
              game
                .candidates({ zone: 'bf', filter: yoursBut }, ctrl, source)
                .filter((id: string) => id !== event?.perm?.id),
          },
        ],
        { op: 'counters', n: 1, t: 0 },
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && event.by !== self.ctrl && game.isCreature(event.perm),
    );
  });
  defineCard('Peerless Recycling', cardDef => {
    giftSpell(cardDef, 'card', [permanentCard(), permanentCard(true)], { op: 'raise', t: 0 }, { op: 'raise', t: 1 });
    twoWithGift(cardDef);
  });
  defineCard('Polliwallop', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Frog')).length;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target creature'),
        [
          battlefield('creature you control'),
          pickOf(
            "a creature you don't control",
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const [biter, bitten] = ctx.targets.map((id: string) => game.perm(id));
          if (biter && bitten) {
            hit(game, biter, bitten, 2 * game.power(biter));
          }
        }),
      ),
    );
  });
  defineCard('Rust-Shield Rampager', cardDef => withOffspring(cardDef, '{2}'));
  defineCard('Scrapshooter', cardDef => {
    withGift(cardDef, 'card');
    when(
      cardDef,
      'etb',
      scripted(row(cardDef, 'When ~ enters').replace(/^.*promised, /, '')),
      (_game, self, event) => event.perm === self && !!self.cast?.kicked,
    );
  });
  defineCard('Stocking the Pantry', cardDef => {
    when(
      cardDef,
      'countersPut',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, 'supply', 1);
          }
        }),
      ),
      (game, self, event) =>
        event.kind === '+1/+1' &&
        event.n > 0 &&
        event.by === self.ctrl &&
        event.perm.ctrl === self.ctrl &&
        game.isCreature(event.perm) &&
        !waiting(game, self, 'countersPut'),
    );
    const text = row(cardDef, 'Remove a supply counter');
    ability(
      cardDef,
      text,
      {
        mana: '{2}',
        extra: {
          can: (_game, permanent) => (permanent.counters.supply ?? 0) > 0,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            permanent.counters.supply -= 1;
            next();
          },
        },
      },
      makeMode(after(text), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Tender Wildguide', cardDef => withOffspring(cardDef, '{2}'));
  defineCard('Thornvault Forager', cardDef => {
    const any = ['W', 'U', 'B', 'R', 'G'];
    const text = row(cardDef, 'Forage');
    ability(
      cardDef,
      text,
      {
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => canForage(game, playerIndex),
          pay: (game, _permanent, playerIndex, _paid, next) => forage(game, playerIndex, next),
        },
      },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => game.exec({ op: 'mana', out: [[...any], [...any]] }, ctx)),
      ),
      { mana: true },
    );
    const find = row(cardDef, 'Search your library');
    ability(
      cardDef,
      find,
      { mana: '{3}{G}', tap: true },
      makeMode(
        after(find),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a Squirrel card',
            x => x.subtypes.includes('Squirrel'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
  });
  defineCard('Three Tree Scribe', cardDef =>
    when(
      cardDef,
      'leaves',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && event.to !== 'graveyard',
    ),
  );
  defineCard('Treeguard Duo', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const count = creatures(game, ctx.ctrl).length;
          if (permanent) {
            eot(permanent, { p: count, t: count, kws: ['vigilance'] });
          }
        }),
      ),
    ),
  );
  defineCard('Treetop Sentries', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => mayForage(game, ctx.ctrl, () => game.draw(ctx.ctrl, 1))),
      ),
    ),
  );
  defineCard('Valley Mightcaller', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'counters', n: 1, t: 'self' }),
      youEnter(
        (game, self, entering) => entering !== self && sub(game, entering, 'Frog', 'Rabbit', 'Raccoon', 'Squirrel'),
      ),
    ),
  );
  defineCard('Wear Down', cardDef => {
    giftSpell(
      cardDef,
      'card',
      [battlefield('artifact or enchantment'), battlefield('artifact or enchantment', { optional: true })],
      // The two are destroyed at the same time.
      fn((game, ctx) => game.destroyAll(ctx.targets.map((id: string) => game.perm(id)).filter(Boolean))),
    );
    twoWithGift(cardDef);
  });
  // ------------------------------------------------------------------ the rest: red, gold, artifacts and lands

  const selfCounter = (cardDef: CardDef, has: string | RegExp) =>
    makeMode(row(cardDef, has), [], { op: 'counters', n: 1, t: 'self' });
  const entersBigger = (cardDef: CardDef) => {
    hooks(cardDef).entering = (game, permanent) => {
      if (lostLife(game, 1 - permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
  };
  const notMine = () =>
    pickOf(
      "a creature you don't control",
      (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
    );
  const tapHost = (cardDef: CardDef) =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When ~ enters'),
        [],
        fn((game, ctx) => {
          // The Aura's creature, as it last was if the Aura has left (CR 608.2h).
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.tap(host);
          }
        }),
      ),
    );
  const creatureMana = (cardDef: CardDef, color: string) => cardDef.mana.push({ colors: [color], only: 'creature' });
  const tokens = (n: number) => ({ extra: tapN(n, 'tokens', (_game, permanent) => permanent.token) });

  defineCard('Valley Rally', cardDef => {
    giftSpell(
      cardDef,
      'Food',
      [battlefield('creature you control', { optional: true })],
      { op: 'pump', team: true, p: 2, tt: 0, kws: [] },
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent && ctx.kicked) {
          eot(permanent, { kws: ['first strike'] });
        }
      }),
    );
    giftOnly(cardDef, 0);
  });
  defineCard('Whiskerquill Scribe', cardDef =>
    valiant(cardDef, makeMode(row(cardDef, 'Valiant'), [], { op: 'rummage' })),
  );
  defineCard('Wildfire Howl', cardDef => {
    giftSpell(
      cardDef,
      'card',
      [{ zone: 'any', optional: true }],
      fn((game, ctx) => {
        if (ctx.kicked) {
          game.exec({ op: 'damage', n: 1, t: 0 }, ctx);
        }
        for (const permanent of game.battlefield.filter((x: any) => game.isCreature(x))) {
          game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    );
    giftOnly(cardDef, 0);
  });
  defineCard('Baylen, the Haymaker', cardDef => {
    const [mana, draw, grow] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('Tap '));
    ability(
      cardDef,
      mana,
      tokens(2),
      makeMode(
        rest(mana),
        [],
        fn((game, ctx) => game.exec({ op: 'mana', out: [['W', 'U', 'B', 'R', 'G']] }, ctx)),
      ),
      { mana: true },
    );
    ability(cardDef, draw, tokens(3), makeMode(rest(draw), [], { op: 'draw', n: 1 }));
    ability(
      cardDef,
      grow,
      tokens(4),
      makeMode(
        rest(grow),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 3);
          eot(self, { kws: ['trample'] });
        }),
      ),
    );
  });
  defineCard('Burrowguard Mentor', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const count = creatures(game, permanent.ctrl).length;
      return [count, count];
    };
  });
  defineCard('Cindering Cutthroat', entersBigger);
  defineCard('Corpseberry Cultivator', cardDef => {
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [],
        fn((game, ctx) => mayForage(game, ctx.ctrl, () => {})),
      ),
    );
    trig(cardDef, 'forage', selfCounter(cardDef, 'Whenever you forage'));
  });
  defineCard('Dreamdew Entrancer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          game.putCounters(permanent, 'stun', 3);
          if (permanent.ctrl === ctx.ctrl) {
            game.draw(ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );
  defineCard('Finneas, Ace Archer', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const team = creatures(game, ctx.ctrl);
          for (const permanent of team) {
            if (permanent.id !== ctx.source && (permanent.token || sub(game, permanent, 'Rabbit'))) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
          if (team.reduce((total: number, permanent: any) => total + game.power(permanent), 0) >= 10) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Gev, Scaled Scorch', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl === source.ctrl && game.isCreature(permanent) && lostLife(game, 1 - source.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever'))),
      (_game, self, event) => event.player === self.ctrl && event.d.subtypes.includes('Lizard'),
    );
  });
  defineCard('Hugs, Grisly Guardian', cardDef => {
    flag(cardDef, 'extraLand');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        // X is the one Hugs was cast with, even when Hugs has left before this resolves.
        fn((game, ctx) => game.exec({ op: 'impulse', n: ctx.ev?.perm?.cast?.x ?? 0, until: 'next' }, ctx)),
      ),
    );
  });
  defineCard('Kastral, the Windcrested', cardDef => {
    const [first, second, third] = bullets(cardDef);
    const birds = (game: G, playerIndex: number) => mine(game, playerIndex, permanent => sub(game, permanent, 'Bird'));
    trig(
      cardDef,
      'combatDamage',
      [
        makeMode(
          first,
          [],
          fn((game, ctx) => {
            const me = game.players[ctx.ctrl];
            const isBird = (card: any) => creatureCard(def(card.name)) && def(card.name).subtypes.includes('Bird');
            game.pickCards(
              ctx.ctrl,
              'You may put a Bird creature card from your hand or graveyard onto the battlefield.',
              [...me.hand, ...me.graveyard].filter(isBird),
              0,
              1,
              ([card]: any[]) => card && game.take(card) && game.enter(card, ctx.ctrl, { counters: { finality: 1 } }),
            );
          }),
        ),
        makeMode(
          second,
          [],
          fn((game, ctx) => {
            for (const permanent of birds(game, ctx.ctrl)) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }),
        ),
        scripted(third),
      ],
      {
        when: (game, self, event) =>
          event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Bird') && !waiting(game, self, 'combatDamage'),
      },
    );
  });
  defineCard('Lilysplash Mentor', cardDef => {
    const text = row(cardDef, 'Activate only');
    ability(
      cardDef,
      text,
      { mana: '{1}{G}{U}' },
      makeMode(
        rest(text),
        [battlefield('other creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token: wasToken } = permanent;
          game.leave(permanent, 'exile');
          if (!wasToken && game.take(card)) {
            game.enter(card, card.owner, { counters: { '+1/+1': 1 } });
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Lunar Convocation', cardDef => {
    const gained = (game: G, playerIndex: number) => !!game.players[playerIndex].stats.lifeGained;
    const both2 = (game: G, playerIndex: number) => gained(game, playerIndex) && lostLife(game, playerIndex);
    const bat = tokenName('Bat', 1, 1, ['B'], ['Bat'], false, ['flying']);
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'if you gained life'),
        [],
        fn((game, ctx) => gained(game, ctx.ctrl) && game.life(1 - ctx.ctrl, -1)),
      ),
      (game, self, event) => event.player === self.ctrl && gained(game, self.ctrl),
    );
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'gained and lost'),
        [],
        fn((game, ctx) => both2(game, ctx.ctrl) && token(game, ctx.ctrl, bat)),
      ),
      (game, self, event) => event.player === self.ctrl && both2(game, self.ctrl),
    );
    const text = row(cardDef, 'Pay 2 life');
    ability(
      cardDef,
      text,
      {
        mana: '{1}{B}',
        extra: lifeCost(2),
      },
      makeMode(after(text), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Mabel, Heir to Cragflame', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Mouse') && { p: 1, t: 1 },
    );
    const sword = namedToken('Cragflame', {
      types: ['artifact'],
      subtypes: ['Equipment'],
      legendary: true,
      typeLine: 'Legendary Token Artifact — Equipment',
      attach: { p: 1, t: 1, kws: ['vigilance', 'trample', 'haste'] },
      equip: parseCost('{2}'),
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, sword)),
      ),
    );
  });
  defineCard('Mind Drill Assailant', cardDef =>
    boost(cardDef, (game, source, permanent) => permanent === source && threshold(game, source.ctrl) && { p: 3 }),
  );
  defineCard('Plumecreed Mentor', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(row(cardDef, 'Whenever'), [flightless()], { op: 'counters', n: 1, t: 0 }),
      youEnter((game, self, entering) => entering === self || game.kws(entering).has('flying')),
    ),
  );
  defineCard('Seedglaive Mentor', cardDef => valiant(cardDef, selfCounter(cardDef, 'Valiant')));
  defineCard('Seedpod Squire', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(row(cardDef, 'attacks'), [flightless()], { op: 'pump', t: 0, p: 1, tt: 1, kws: [] }),
    ),
  );
  defineCard('Starseer Mentor', cardDef =>
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [OPP],
        fn((game, ctx) => ctx.targets[0] && lifeChanged(game, ctx.ctrl) && loseUnless(game, 1 - ctx.ctrl, 3)),
      ),
      (game, self, event) => event.player === self.ctrl && lifeChanged(game, self.ctrl),
    ),
  );
  defineCard('Tidecaller Mentor', cardDef => {
    const bounce = scripted(row(cardDef, 'enters').replace(/^.*graveyard, /, ''));
    when(
      cardDef,
      'etb',
      // The threshold condition is asked again as the ability resolves (CR 603.4).
      { ...bounce, effects: [fn((game, ctx) => threshold(game, ctx.ctrl) && game.run(bounce.effects, ctx))] },
      (game, self, event) => event.perm === self && threshold(game, self.ctrl),
    );
  });
  defineCard('Veteran Guardmouse', cardDef =>
    valiant(
      cardDef,
      makeMode(
        row(cardDef, 'Valiant'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 1, kws: ['first strike'] });
          }
          scry(game, ctx.ctrl, 1);
        }),
      ),
    ),
  );
  defineCard('Zoraline, Cosmos Caller', cardDef => {
    when(
      cardDef,
      'attacks',
      scripted(rest(row(cardDef, 'Whenever a Bat'))),
      (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Bat'),
    );
    const [first, second] = row(cardDef, 'enters or attacks').split(/(?<=\.) (?=When you do)/);
    const cost = parseCost('{W}{B}');
    const back = makeMode(
      second,
      [
        graveyardTarget(
          'a nonland permanent card with mana value 3 or less in your graveyard',
          x => isPermanent(x) && !x.types.includes('land') && x.mv <= 3,
        ),
      ],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card) {
          game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
        }
      }),
    );
    const mode = makeMode(
      first,
      [],
      fn((game, ctx) => {
        if (game.players[ctx.ctrl].life < 2 || !game.plan(ctx.ctrl, cost)) {
          return;
        }
        game.may(ctx.ctrl, 'Pay {W}{B} and 2 life?', () => {
          game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost));
          game.life(ctx.ctrl, -2);
          reflex(game, ctx, back);
        });
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Bria, Riptide Rogue', cardDef => {
    // The prowess the other creatures have is an ability of each of them (the keyword alone does nothing).
    const prowess = namedToken('"Prowess"', {
      triggers: [{ on: 'castNoncreature', modes: [scripted('~ gets +1/+1 until end of turn.')] }],
    });
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent !== source && permanent.ctrl === source.ctrl && game.isCreature(permanent)
        ? { names: [prowess], triggered: true }
        : undefined;
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
  defineCard('Byrke, Long Ear of the Law', cardDef => {
    const creature = battlefield('creature', { optional: true, group: 'two' });
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [creature, creature],
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            const permanent = game.perm(id);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    );
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn(
          (game, ctx) =>
            game.here(ctx.ev.perm) && game.putCounters(ctx.ev.perm, '+1/+1', ctx.ev.perm.counters['+1/+1'] ?? 0),
        ),
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl && (event.perm.counters['+1/+1'] ?? 0) > 0,
    );
  });
  defineCard('Serra Redeemer', cardDef =>
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && game.putCounters(ctx.ev.perm, '+1/+1', 2)),
      ),
      youEnter((game, self, entering) => entering !== self && game.power(entering) <= 2),
    ),
  );
  defineCard('Charmed Sleep', cardDef => {
    tapHost(cardDef);
    flag(cardDef, 'freeze');
  });
  defineCard('Colossification', tapHost);
  defineCard('Thieving Otter', cardDef =>
    when(
      cardDef,
      'damage',
      scripted(rest(row(cardDef))),
      (_game, self, event) => event.src === self && !event.perm && event.player !== self.ctrl,
    ),
  );
  defineCard('Rabid Bite', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control'), notMine()],
      fn((game, ctx) => {
        const [biter, bitten] = ctx.targets.map((id: string) => game.perm(id));
        if (biter && bitten) {
          hit(game, biter, bitten, game.power(biter));
        }
      }),
    ),
  );
  defineCard('Sword of Vengeance', cardDef => {
    cardDef.attach = { p: 2, t: 0, kws: ['first strike', 'vigilance', 'trample', 'haste'] };
  });
  defineCard('Fountainport Bell', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const found: any[] = [];
          searchRevealed(
            game,
            ctx.ctrl,
            'a basic land card',
            x => x.basic && x.types.includes('land'),
            card => found.push(card),
            1,
            () => game.players[ctx.ctrl].library.unshift(...found),
          );
        }),
      ),
    ),
  );
  defineCard('Tangle Tumbler', cardDef => {
    const text = row(cardDef, 'tokens');
    ability(
      cardDef,
      text,
      tokens(2),
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { add: ['creature'] });
          }
        }),
      ),
    );
  });
  defineCard('Fountainport', cardDef => {
    const draw = row(cardDef, 'Sacrifice a token');
    ability(
      cardDef,
      draw,
      {
        mana: '{2}',
        tap: true,
        // A token that would have to be sacrificed for the mana cannot also be the token sacrificed here.
        extra: {
          can: (game, land, playerIndex) => {
            const plan = game.plan(playerIndex, parseCost('{2}'), 0, [land.id]);
            return (
              !!plan &&
              mine(game, playerIndex, other => other.token && game.canSacrifice(other)).some(
                (other: any) => !plan.some((unit: any) => unit.perm === other && unit.sac),
              )
            );
          },
          pay: (game, _land, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose a token to sacrifice.',
              mine(game, playerIndex, other => other.token && game.canSacrifice(other)),
              1,
              1,
              ([chosen]: any[]) => {
                if (chosen) {
                  game.sacrifice(chosen);
                }
                next();
              },
            ),
        },
      },
      makeMode(after(draw), [], { op: 'draw', n: 1 }),
    );
    const make = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      make,
      {
        mana: '{3}',
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= 1,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -1);
            next();
          },
        },
      },
      makeMode(
        after(make),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, fish())),
      ),
    );
  });
  defineCard('Lilypad Village', cardDef => {
    creatureMana(cardDef, 'U');
    const text = row(cardDef, 'Surveil');
    const kin = ['Bird', 'Frog', 'Otter', 'Rat'];
    ability(
      cardDef,
      text,
      { mana: '{U}', tap: true },
      makeMode(after(text).replace(/ Activate only.*/, ''), [], { op: 'surveil', n: 2 }),
      {
        // The turn's record of what entered, so one that has left again since still counts.
        only: (game, permanent) =>
          game.turnLog.entered.some(
            (record: any) => record.player === permanent.ctrl && kin.some(type => record.types.includes(type)),
          )
            ? null
            : 'None of those creatures entered under your control this turn.',
      },
    );
  });
  defineCard('Lupinflower Village', cardDef => {
    creatureMana(cardDef, 'W');
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      { mana: '{1}{W}', tap: true, sac: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 6, x => ['Bat', 'Bird', 'Mouse', 'Rabbit'].some(type => x.subtypes.includes(type))),
        ),
      ),
    );
  });
  defineCard('Mudflat Village', cardDef => creatureMana(cardDef, 'B'));
  defineCard('Rockface Village', cardDef => creatureMana(cardDef, 'R'));
  defineCard('Oakhollow Village', cardDef => {
    creatureMana(cardDef, 'G');
    const text = row(cardDef, 'counter');
    ability(
      cardDef,
      text,
      { mana: '{G}', tap: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(
            game,
            ctx.ctrl,
            other => other.used.entered === game.turn && sub(game, other, 'Frog', 'Rabbit', 'Raccoon', 'Squirrel'),
          )) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  const COLORS = [
    { id: 'W', label: 'White' },
    { id: 'U', label: 'Blue' },
    { id: 'B', label: 'Black' },
    { id: 'R', label: 'Red' },
    { id: 'G', label: 'Green' },
  ];
  defineCard('Uncharted Haven', cardDef => {
    noteAsEnters(cardDef, `Choose a color for ${cardDef.name}.`, () => COLORS);
    cardDef.entersTapped = true;
    cardDef.mana.push({ colors: ['chosen'] });
  });
  defineCard('Three Tree City', cardDef => {
    noteAsEnters(cardDef, `Choose a creature type for ${cardDef.name}.`, () => {
      // Every creature type among the loaded cards. Two-faced cards carry both faces' type lines and are passed
      // over, and so are the artifact, enchantment and land types an artifact creature or the like may also have.
      const other = 'Aura Blood Clue Equipment Food Forest Island Map Mountain Plains Saga Swamp Treasure Vehicle';
      const types = new Set<string>();
      for (const found of [...Object.values(CARDS), ...Object.values(TOKENS)]) {
        if (creatureCard(found) && !found.subtypes.includes('//')) {
          for (const type of found.subtypes) {
            types.add(type);
          }
        }
      }
      for (const type of other.split(' ')) {
        types.delete(type);
      }
      return [...types].sort();
    });
    const text = row(cardDef, 'Choose a color');
    ability(
      cardDef,
      text,
      { mana: '{2}', tap: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          const type = (game.perm(ctx.source) ?? game.lki(ctx.source))?.note;
          const count = creatures(game, ctx.ctrl).filter((permanent: any) => sub(game, permanent, type)).length;
          game.choose(ctx.ctrl, `Choose a color: you add ${count} mana of it.`, COLORS, 1, 1, ([color]: string[]) =>
            game.exec({ op: 'mana', out: Array.from({ length: count }, () => [color]) }, ctx),
          );
        }),
      ),
      { mana: true },
    );
  });

  // ------------------------------------------------------------------ Classes

  // A Class is three definitions, one for each level, and a level has every ability of the levels below it. The
  // abilities are added in the card's own order at every level, so a trigger keeps its place when the level changes.
  const classCard = (name: string, apply: (cardDef: CardDef, level: number) => void) => {
    for (const level of [2, 3, 1]) {
      defineCard(level === 1 ? name : `${name} (level ${level})`, cardDef => apply(cardDef, level));
    }
  };
  const reaches =
    (level: number): NonNullable<Trigger['when']> =>
    (_game, self, event) =>
      event.perm === self && event.n === level;
  const attackingCreature = filterOf('attacking creature');

  classCard("Builder's Talent", (cardDef, level) => {
    if (level < 2) {
      return;
    }
    // Permanents that enter together are heard one at a time, so one that arrives while this ability is still
    // waiting to go on the stack belongs to the same "one or more".
    const second = row(cardDef, 'one or more');
    when(
      cardDef,
      'enters',
      scripted(second.slice(second.indexOf(', put ') + 2)),
      youEnter(
        (game, self, entering) =>
          !game.isCreature(entering) && !game.hasType(entering, 'land') && !waiting(game, self, 'enters'),
      ),
    );
    if (level < 3) {
      return;
    }
    trig(
      cardDef,
      'level',
      makeMode(
        rest(row(cardDef, 'becomes level 3')),
        [
          graveyardTarget(
            'a noncreature, nonland permanent card in your graveyard',
            found => isPermanent(found) && !creatureCard(found) && !found.types.includes('land'),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.enter(card, ctx.ctrl);
          }
        }),
      ),
      { when: reaches(3) },
    );
  });
  classCard("Caretaker's Talent", (cardDef, level) => {
    when(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef, 'one or more')), [], { op: 'draw', n: 1 }),
      youEnter((game, self, entering) => entering.token && !waiting(game, self, 'enters')),
      true,
    );
    if (level < 2) {
      return;
    }
    trig(
      cardDef,
      'level',
      makeMode(
        rest(row(cardDef, 'becomes level 2')),
        [pickOf('a token you control', (_game, permanent, ctrl) => permanent.token && permanent.ctrl === ctrl)],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          // ponytail: what an effect lastingly changed about a token is taken to be part of what it is a copy of,
          // which holds for the tokens of this set (a 1/1 offspring copy, a copy that is not legendary). The engine
          // needs to tell copiable values apart before a token that an effect changed afterwards is copied exactly.
          game.copyToken(original, ctx.ctrl, { nonLegend: original.nonLegend }, (copy: any) => {
            if (original.perma) {
              copy.perma = [...original.perma];
            }
          });
        }),
      ),
      { when: reaches(2) },
    );
    if (level < 3) {
      return;
    }
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token && permanent.ctrl === source.ctrl && game.isCreature(permanent) && { p: 2, t: 2 },
    );
  });
  classCard("Gossip's Talent", (cardDef, level) => {
    if (level < 2) {
      return;
    }
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'Whenever you attack')),
        [
          pickOf(
            'an attacking creature with power 3 or less',
            (game, permanent, ctrl) => game.matches(attackingCreature, permanent, ctrl) && game.power(permanent) <= 3,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
    if (level < 3) {
      return;
    }
    when(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'deals combat damage')),
        [],
        fn((game, ctx) => {
          const permanent = ctx.ev.perm;
          if (!game.here(permanent)) {
            return;
          }
          game.may(ctx.ctrl, `Exile ${game.label(permanent)}, then return it to the battlefield?`, () => {
            const { card, token: wasToken } = permanent;
            if (!game.here(permanent)) {
              return;
            }
            game.leave(permanent, 'exile');
            if (!wasToken && game.players[card.owner].exile.includes(card) && game.take(card)) {
              game.enter(card, card.owner);
            }
          });
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    );
  });
  classCard("Bandit's Talent", (cardDef, level) => {
    const few = (game: G, playerIndex: number) => game.players[playerIndex].hand.length <= 1;
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const victim = 1 - ctx.ctrl;
          game.pickCards(
            victim,
            'Discard a nonland card, or choose nothing and discard two cards.',
            game.players[victim].hand.filter((card: any) => !def(card.name).types.includes('land')),
            0,
            1,
            (cards: any[]) => {
              if (cards.length) {
                game.discardCards(victim, cards);
              } else {
                game.discard(victim, 2);
              }
            },
          );
        }),
      ),
    );
    if (level < 2) {
      return;
    }
    when(
      cardDef,
      'eachUpkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => few(game, ctx.ev.player) && game.life(ctx.ev.player, -2)),
      ),
      (game, self, event) => event.player !== self.ctrl && few(game, event.player),
    );
    if (level < 3) {
      return;
    }
    trig(
      cardDef,
      'drawStep',
      makeMode(
        rest(row(cardDef, 'draw step')),
        [],
        fn((game, ctx) => few(game, 1 - ctx.ctrl) && game.draw(ctx.ctrl, 1)),
      ),
    );
  });
  classCard("Blacksmith's Talent", (cardDef, level) => {
    const sword = namedToken('Sword', {
      types: ['artifact'],
      subtypes: ['Equipment'],
      typeLine: 'Token Artifact — Equipment',
      attach: { p: 1, t: 1, kws: [] },
      equip: parseCost('{2}'),
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, sword)),
      ),
    );
    if (level < 2) {
      return;
    }
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'beginning of combat')),
        [battlefield('Equipment you control'), battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const [gear, wearer] = ctx.targets.map((id: string | null) => game.perm(id));
          if (!gear || !wearer || gear === wearer) {
            return;
          }
          game.attach(gear, wearer, true);
          game.event(`${game.label(gear)} is attached to ${game.label(wearer)}.`);
        }),
      ),
    );
    if (level < 3) {
      return;
    }
    // An Equipment is known here by its printed type, because asking the game for its types would ask this very
    // ability what it changes.
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        game.battlefield.some(
          (gear: any) => gear.attached === permanent.id && game.defOf(gear).subtypes.includes('Equipment'),
        ) && { kws: ['double strike', 'haste'] },
    );
  });
  classCard("Hunter's Talent", (cardDef, level) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature you control'), notMine()],
        fn((game, ctx) => {
          const [biter, bitten] = ctx.targets.map((id: string) => game.perm(id));
          if (biter && bitten) {
            hit(game, biter, bitten, game.power(biter));
          }
        }),
      ),
    );
    if (level < 2) {
      return;
    }
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'Whenever you attack'))));
    if (level < 3) {
      return;
    }
    const strong = (game: G, playerIndex: number) =>
      creatures(game, playerIndex).some((permanent: any) => game.power(permanent) >= 4);
    when(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => strong(game, ctx.ctrl) && game.draw(ctx.ctrl, 1)),
      ),
      (game, self, event) => event.player === self.ctrl && strong(game, self.ctrl),
    );
  });

  // ------------------------------------------------------------------ cards finished once the engine grew

  // "When this enters and when you sacrifice it": one ability that triggers on either event.
  const entersAndSacrificed = (cardDef: CardDef, mode: Mode) => {
    trig(cardDef, 'etb', mode);
    when(cardDef, 'sacrificed', mode, (_game, self, event) => event.perm === self && event.player === self.ctrl);
  };
  // "Whenever you gain or lose life during your turn".
  const yourLifeOnYourTurn: NonNullable<Trigger['when']> = (game, self, event) =>
    event.player === self.ctrl && game.active === self.ctrl;
  const lifeChange = (cardDef: CardDef, mode: Mode, test = yourLifeOnYourTurn) => {
    for (const on of ['gainLife', 'loseLife']) {
      when(cardDef, on, mode, test);
    }
  };
  // "Bats you control": every permanent of those subtypes, a noncreature one with a creature type included.
  const team = (game: G, playerIndex: number, ...types: string[]) =>
    mine(game, playerIndex, permanent => sub(game, permanent, ...types));
  const discardHand = (game: G, playerIndex: number) =>
    game.discardCards(playerIndex, [...game.players[playerIndex].hand], playerIndex);

  defineCard('Carrot Cake', cardDef =>
    entersAndSacrificed(
      cardDef,
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, tokenName('Rabbit', 1, 1, ['W'], ['Rabbit'], false, []));
          scry(game, ctx.ctrl, 1);
        }),
      ),
    ),
  );
  defineCard('Heaped Harvest', cardDef => entersAndSacrificed(cardDef, scripted(rest(row(cardDef, 'enters')))));
  defineCard('Jackdaw Savior', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'Whenever'),
        [
          {
            zone: 'gy',
            desc: 'another creature card with lesser mana value in your graveyard',
            pick: (game, ctrl, _source, event) => {
              const dead = event?.perm;
              if (!dead) {
                return [];
              }
              const most = game.defOf(dead).mv;
              return game.players[ctrl].graveyard
                .filter(
                  (card: any) => card.id !== dead.card.id && creatureCard(def(card.name)) && def(card.name).mv < most,
                )
                .map((card: any) => card.id);
            },
          },
        ],
        { op: 'reanimate', t: 0 },
      ),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && (event.perm === self || game.kws(event.perm).has('flying')),
    ),
  );
  defineCard('Wax-Wane Witness', cardDef => lifeChange(cardDef, scripted(rest(row(cardDef, 'Whenever')))));
  defineCard('Moonstone Harbinger', cardDef =>
    lifeChange(
      cardDef,
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          for (const bat of team(game, ctx.ctrl, 'Bat')) {
            eot(bat, { p: 1, kws: ['deathtouch'] });
          }
        }),
      ),
      // One ability on two events, so its once each turn is kept on the permanent by hand.
      (game, self, event) => {
        if (!yourLifeOnYourTurn(game, self, event) || self.used.harbinger === game.turn) {
          return false;
        }
        self.used.harbinger = game.turn;
        return true;
      },
    ),
  );
  defineCard('Valley Floodcaller', cardDef => {
    hooks(cardDef).flash = (_game, source, playerIndex, spellDef) =>
      !!source && playerIndex === source.ctrl && !spellDef.types.includes('creature');
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          for (const permanent of team(game, ctx.ctrl, 'Bird', 'Frog', 'Otter', 'Rat')) {
            eot(permanent, { p: 1, t: 1 });
            game.untap(permanent);
          }
        }),
      ),
    );
  });
  defineCard('Bonecache Overseer', cardDef => {
    const text = row(cardDef, '{T}');
    ability(cardDef, text, { tap: true, extra: lifeCost(1) }, makeMode(after(text), [], { op: 'draw', n: 1 }), {
      only: (game, _permanent, playerIndex) => {
        const { stats } = game.players[playerIndex];
        return (stats.leftGraveyard ?? 0) >= 3 || stats['sacrificed:Food']
          ? null
          : 'Fewer than three cards have left your graveyard this turn and you have not sacrificed a Food.';
      },
    });
  });
  defineCard('Season of Loss', cardDef => {
    const [first, second, third] = pawprints(cardDef);
    season(cardDef, [
      scripted(first),
      makeMode(
        second,
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, game.players[ctx.ctrl].stats.diedOwn ?? 0)),
      ),
      makeMode(
        third,
        [],
        fn((game, ctx) =>
          game.life(
            1 - ctx.ctrl,
            -game.players[ctx.ctrl].graveyard.filter((card: any) => creatureCard(def(card.name))).length,
          ),
        ),
      ),
    ]);
  });
  defineCard('Brazen Collector', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'mana', out: [['R']], keep: true }),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Byway Barterer', cardDef =>
    expend(
      cardDef,
      4,
      makeMode(
        rest(row(cardDef, 'expend')),
        [],
        // Discarding a hand with no cards in it still counts as having done it.
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Discard your hand and draw two cards?', () => {
            discardHand(game, ctx.ctrl);
            game.draw(ctx.ctrl, 2);
          }),
        ),
      ),
    ),
  );
  defineCard("Hoarder's Overflow", cardDef => {
    const stash = makeMode(
      rest(row(cardDef, 'enters')),
      [],
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        if (self) {
          game.putCounters(self, 'stash', 1, false, ctx.ctrl);
        }
      }),
    );
    trig(cardDef, 'etb', stash);
    expend(cardDef, 4, stash);
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      {
        mana: '{1}{R}',
        // The sacrifice is paid by hand so that the number of stash counters it had is kept for the effect.
        extra: {
          can: () => true,
          pay: (game, permanent, _playerIndex, paid, next) => {
            paid.stash = permanent.counters.stash ?? 0;
            game.sacrifice(permanent);
            next();
          },
        },
      },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          discardHand(game, ctx.ctrl);
          game.draw(ctx.ctrl, ctx.paid?.stash ?? 0);
        }),
      ),
    );
  });
  defineCard("Sazacap's Brew", cardDef => {
    cardDef.addCost = discardCost(1);
    giftSpell(
      cardDef,
      'tapped Fish',
      [{ zone: 'player' }, battlefield('creature you control', { optional: true })],
      { op: 'draw', n: 2, t: 0 },
      // A cast from inside another effect skips the check below, so the gift is asked about here as well.
      fn((game, ctx) => {
        const permanent = ctx.kicked && game.perm(ctx.targets[1]);
        if (permanent) {
          eot(permanent, { p: 2 });
        }
      }),
    );
    giftOnly(cardDef, 1);
  });
  defineCard('Valley Flamecaller', cardDef => {
    hooks(cardDef).damage = (game, source, dealt) =>
      dealt.n > 0 && dealt.src?.ctrl === source.ctrl && sub(game, dealt.src, 'Lizard', 'Mouse', 'Otter', 'Raccoon')
        ? dealt.n + 1
        : dealt.n;
  });
  defineCard('Brambleguard Veteran', cardDef =>
    expend(
      cardDef,
      4,
      makeMode(
        rest(row(cardDef, 'expend')),
        [],
        fn((game, ctx) => {
          for (const raccoon of team(game, ctx.ctrl, 'Raccoon')) {
            eot(raccoon, { p: 1, t: 1, kws: ['vigilance'] });
          }
        }),
      ),
    ),
  );
  defineCard('Camellia, the Seedmiser', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Squirrel') && { kws: ['menace'] },
    );
    // "One or more" at once: a second Food sacrificed together with the first adds no second trigger.
    when(
      cardDef,
      'sacrificed',
      scripted(rest(row(cardDef, 'Foods'))),
      (game, self, event) =>
        event.player === self.ctrl && event.types.includes('Food') && !waiting(game, self, 'sacrificed'),
    );
    const text = row(cardDef, 'Forage');
    ability(
      cardDef,
      text,
      {
        mana: '{2}',
        extra: {
          can: (game, _permanent, playerIndex) => canForage(game, playerIndex),
          pay: (game, _permanent, playerIndex, _paid, next) => forage(game, playerIndex, next),
        },
      },
      scripted(after(text)),
    );
  });
  defineCard('Barkform Harvester', cardDef => {
    const text = row(cardDef, '{2}:');
    ability(
      cardDef,
      text,
      { mana: '{2}' },
      makeMode(
        after(text),
        [graveyardTarget('a card in your graveyard', () => true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'bottom');
          game.event(`${card.name} is put on the bottom of its owner's library.`);
        }),
      ),
    );
  });
  defineCard('Starforged Sword', cardDef => {
    withGift(cardDef, 'tapped Fish');
    when(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When ~ enters'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const [gear, wearer] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (!gear || !wearer) {
            return;
          }
          game.attach(gear, wearer, true);
          game.event(`${game.label(gear)} is attached to ${game.label(wearer)}.`);
        }),
      ),
      (_game, self, event) => event.perm === self && !!self.cast?.kicked,
    );
    boost(cardDef, (_game, source, permanent) => source.attached === permanent.id && { p: 3, t: 3, lose: ['flying'] });
  });
  classCard("Scavenger's Talent", (cardDef, level) => {
    when(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'die')),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, 'Food')),
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl,
      true,
    );
    if (level < 2) {
      return;
    }
    when(
      cardDef,
      'sacrificed',
      makeMode(
        rest(row(cardDef, 'sacrifice a permanent')),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const victim = ctx.targets[0] ? +ctx.targets[0].slice(1) : undefined;
          if (victim === undefined) {
            return;
          }
          const milled = game.mill(victim, 2);
          game.event(`${game.pname(victim)} mills ${names(milled)}.`);
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );
    if (level < 3) {
      return;
    }
    when(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          const others = mine(game, ctx.ctrl, x => x.id !== ctx.source && nonland(game, x) && game.canSacrifice(x));
          if (others.length < 3) {
            return;
          }
          game.may(ctx.ctrl, 'Sacrifice three other nonland permanents?', () =>
            game.pickPerms(
              ctx.ctrl,
              'Choose three other nonland permanents to sacrifice.',
              others,
              3,
              3,
              (chosen: any[]) => {
                game.sacrificeAll(chosen);
                game.pickCards(
                  ctx.ctrl,
                  'Choose a creature card in your graveyard to return to the battlefield with a finality counter.',
                  game.players[ctx.ctrl].graveyard.filter((card: any) => creatureCard(def(card.name))),
                  1,
                  1,
                  ([card]: any[]) =>
                    card && game.take(card) && game.enter(card, ctx.ctrl, { counters: { finality: 1 } }),
                );
              },
            ),
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );
  });
  // The first level's "you may discard a card. If you do, draw a card" is compiled already, at every level.
  classCard("Artist's Talent", (cardDef, level) => {
    if (level < 2) {
      return;
    }
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && !spellDef.types.includes('creature') ? -1 : 0;
    if (level < 3) {
      return;
    }
    hooks(cardDef).damage = (_game, source, dealt) =>
      dealt.n > 0 &&
      !dealt.combat &&
      dealt.ctrl === source.ctrl &&
      (dealt.player === 1 - source.ctrl || (dealt.perm && dealt.perm.ctrl !== source.ctrl))
        ? dealt.n + 2
        : dealt.n;
  });

  // The permanent loses all abilities until `over(game)` is true, as a rule with the timestamp of when it was made.
  const blankFor = (game: G, permanent: any, ctrl: number, name: string, over: (inner: G) => boolean) =>
    game.addRule(
      ctrl,
      name,
      { h: { types: (_game: G, _source: any, each: any) => each === permanent && { blank: true } } },
      over,
    );
  // A lasting rule made of hooks, from a resolving spell or ability (see game.addRule).
  const lasting = (game: G, ctrl: number, name: string, parts: { h: Hooks }, until: (inner: G) => boolean) =>
    game.addRule(ctrl, name, parts, until);
  // CR 205.3g: the artifact subtypes, which an artifact keeps when it becomes another kind of artifact.
  const ARTIFACT_TYPES = new Set(
    'Attraction Blood Bobblehead Clue Contraption Equipment Food Fortification Gold Incubator Infinity Junk Lander Map Mutagen Powerstone Spacecraft Stone Terminus Treasure Vehicle'.split(
      ' ',
    ),
  );
  const [foodAbility] = def('Food').activated;
  // A ward cost that is not mana: the player who targeted may pay it with one of `options`, or let the spell or
  // ability be countered.
  const wardBy = (
    cardDef: CardDef,
    options: (game: G, playerIndex: number) => any[],
    prompt: string,
    pay: (game: G, playerIndex: number, chosen: any) => void,
  ) => {
    cardDef.wardAlt = {
      text: row(cardDef, 'Ward—')
        .replace(/^Ward—/, '')
        .replace(/\.$/, ''),
      pay: (game, playerIndex, counter) => {
        const able = options(game, playerIndex);
        if (!able.length) {
          counter();
          return;
        }
        const pick = able[0].card ? game.pickPerms.bind(game) : game.pickCards.bind(game);
        pick(playerIndex, prompt, able, 0, 1, ([chosen]: any[]) =>
          chosen ? pay(game, playerIndex, chosen) : counter(),
        );
      },
    };
  };

  defineCard('Azure Beastbinder', cardDef => {
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) >= 2
        ? `${cardDef.name} can't be blocked by power 2 or greater.`
        : null;
    when(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [battlefield('artifact, creature, or planeswalker an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const over = untilStep(game, 'untap', ctx.ctrl);
          blankFor(game, target, ctx.ctrl, ctx.name, over);
          if (!game.isCreature(target)) {
            return;
          }
          lasting(
            game,
            ctx.ctrl,
            ctx.name,
            { h: { types: (_game, _source, permanent) => permanent === target && { base: [2, 2] } } },
            over,
          );
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  });
  defineCard('Eluge, the Shoreless Sea', cardDef => {
    const islands = (game: G, playerIndex: number) =>
      mine(game, playerIndex, permanent => game.subtypes(permanent).includes('Island')).length;
    hooks(cardDef).base = (game, permanent) => {
      const n = islands(game, permanent.ctrl);
      return [n, n];
    };
    const flood = makeMode(
      rest(row(cardDef, 'Whenever')),
      [battlefield('land')],
      fn((game, ctx) => {
        const land = game.perm(ctx.targets[0]);
        if (!land) {
          return;
        }
        game.putCounters(land, 'flood', 1, false, ctx.ctrl);
        if (land.flooded) {
          return;
        }
        // One lasting rule for the land, for as long as it stays on the battlefield; it applies while a flood
        // counter is on it. A land printed as an Island already has the Island's mana ability.
        land.flooded = true;
        const flooded = (permanent: any) => permanent === land && (land.counters.flood ?? 0) > 0;
        lasting(
          game,
          ctx.ctrl,
          ctx.name,
          {
            h: {
              types: (_game, _source, permanent) => flooded(permanent) && { add: ['Island'] },
              mana: (inner, _source, permanent) =>
                flooded(permanent) && !inner.defOf(permanent).subtypes.includes('Island') && [{ colors: ['U'] }],
            },
          },
          (inner: G) => !inner.here(land),
        );
      }),
    );
    trig(cardDef, 'etb', flood);
    trig(cardDef, 'attacks', flood);
    const spellKind = (types: string[]) => types.includes('instant') || types.includes('sorcery');
    hooks(cardDef).discount = (game, source, playerIndex, spellDef) => {
      if (playerIndex !== source.ctrl || !spellKind(spellDef.types)) {
        return [];
      }
      if (game.turnLog.cast.some((cast: any) => cast.player === playerIndex && spellKind(cast.types))) {
        return [];
      }
      return mine(game, playerIndex, x => game.hasType(x, 'land') && (x.counters.flood ?? 0) > 0).map(() => 'U');
    };
  });
  defineCard('Sugar Coat', cardDef => {
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.id === source.attached && {
        types: ['artifact'],
        subs: [
          'Food',
          ...game.subtypes(permanent).filter((type: string) => ARTIFACT_TYPES.has(type) && type !== 'Food'),
        ],
      };
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { colors: [], abilities: [foodAbility] },
    );
    hooks(cardDef).entering = (game, permanent) => {
      const host = game.perm(permanent.attached);
      if (host) {
        blankWhile(host, permanent);
      }
    };
  });
  defineCard('Maha, Its Feathers Night', cardDef => {
    // Only the toughness is set: the base power is what the other effects make it, or else the creature's own (a
    // hook that asks about the permanent it is asked of is told of every effect but its own).
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.ctrl !== source.ctrl && game.isCreature(permanent) && { base: [game.basePT(permanent)[0], 1] };
    wardBy(
      cardDef,
      (game, playerIndex) => game.players[playerIndex].hand,
      'Discard a card to pay for ward, or choose nothing and let it be countered.',
      (game, playerIndex, card) => game.discardCards(playerIndex, [card], playerIndex),
    );
  });
  defineCard('Osteomancer Adept', cardDef => {
    // Foraging while the creature card itself is being cast from the graveyard: that card is not one of the three.
    const forageCost = {
      can: (game: G, held: any, playerIndex: number) =>
        foods(game, playerIndex).length > 0 ||
        game.players[playerIndex].graveyard.filter((card: any) => card !== (held?.card ?? held?.c)).length >= 3,
      pay: (game: G, _held: any, playerIndex: number, _paid: any, next: () => void) => forage(game, playerIndex, next),
    };
    const text = row(cardDef, '{T}:');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) =>
          lasting(
            game,
            ctx.ctrl,
            ctx.name,
            {
              h: {
                permit: (inner, source, playerIndex) => {
                  if (playerIndex !== source.ctrl) {
                    return [];
                  }
                  const { graveyard } = inner.players[playerIndex];
                  return graveyard
                    .filter((card: any) => creatureCard(def(card.name)))
                    .map((card: any) => ({
                      c: card,
                      zone: graveyard,
                      spellOnly: true,
                      add: forageCost,
                      finality: true,
                    }));
                },
              },
            },
            endOfTurn(game),
          ),
        ),
      ),
    );
  });
  defineCard('Rottenmouth Viper', cardDef => {
    cardDef.addSacAny = filterOf('nonland permanent');
    hooks(cardDef).less = (_game, _playerIndex, _targets, _kicked, sacrificed = 0) => sacrificed;
    const blight = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      fn((game, ctx) => {
        // The permanent as it last existed counts its blight counters if it has left the battlefield.
        const self = ctx.ev?.perm;
        if (!self) {
          return;
        }
        if (game.here(self)) {
          game.putCounters(self, 'blight', 1, false, ctx.ctrl);
        }
        const n = self.counters.blight ?? 0;
        game.queue.unshift(...Array.from({ length: n }, () => () => loseUnless(game, 1 - ctx.ctrl, 4)));
      }),
    );
    trig(cardDef, 'etb', blight);
    trig(cardDef, 'attacks', blight);
  });
  defineCard('Festival of Embers', cardDef => {
    hooks(cardDef).permit = (game, source, playerIndex) => {
      if (playerIndex !== source.ctrl || game.active !== playerIndex) {
        return [];
      }
      const { graveyard } = game.players[playerIndex];
      return graveyard
        .filter((card: any) => ['instant', 'sorcery'].some(type => def(card.name).types.includes(type)))
        .map((card: any) => ({ c: card, zone: graveyard, spellOnly: true, add: lifeCost(1) }));
    };
    hooks(cardDef).graveyard = (_game, source, card) => (card.owner === source.ctrl ? 'exile' : undefined);
  });
  defineCard('Heirloom Epic', cardDef => {
    const text = row(cardDef, '{4}');
    ability(cardDef, text, { mana: '{4}', tap: true, convoke: true }, makeMode(after(text), [], { op: 'draw', n: 1 }), {
      sorcery: true,
    });
  });
  defineCard("Glarb, Calamity's Augur", cardDef => topOfLibrary(cardDef, top => isLand(top) || top.mv >= 4));
  defineCard('Ygra, Eater of All', cardDef => {
    const other = (game: G, source: any, permanent: any) => permanent !== source && game.isCreature(permanent);
    // "In addition to their other types": added, so that what another effect made its types stays as it was.
    hooks(cardDef).types = (game, source, permanent) => other(game, source, permanent) && { add: ['artifact', 'Food'] };
    boost(cardDef, (game, source, permanent) => other(game, source, permanent) && { abilities: [foodAbility] });
    wardBy(
      cardDef,
      (game, playerIndex) => foods(game, playerIndex),
      'Sacrifice a Food to pay for ward, or choose nothing and let it be countered.',
      (game, _playerIndex, food) => game.sacrifice(food),
    );
    when(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 2, false, ctx.ctrl);
          }
        }),
      ),
      (game, self, event) => event.perm !== self && event.to === 'graveyard' && sub(game, event.perm, 'Food'),
    );
  });

  // "Until the end of your next turn": over once that player's next turn has ended (or reached its cleanup step).
  const endOfNextTurn = (game: G, playerIndex: number) => {
    const next = (game.players[playerIndex].turns ?? 0) + 1;
    return (inner: G) => {
      const turns = inner.players[playerIndex].turns ?? 0;
      return turns > next || (turns === next && (inner.active !== playerIndex || inner.step === 'cleanup'));
    };
  };
  // Exiles the top n cards of a library; their owner may play them until `ends` is true.
  const exileToPlay = (game: G, playerIndex: number, n: number, ends: (inner: G) => boolean) => {
    const cards = game.players[playerIndex].library.slice(0, n);
    for (const card of cards) {
      game.move(card, 'exile');
      game.grant(card, { by: playerIndex, zone: 'exile', ends });
    }
    game.event(`${game.pname(playerIndex)} exiles ${names(cards)} from the top of their library.`);
  };
  // A spell's mana value on the stack, where X is the number chosen for it.
  const stackMv = (event: any) => event.d.mv + (event.d.cost.x ? (event.item?.x ?? 0) * (event.d.cost.xn ?? 1) : 0);
  // Copies a spell n times, one after another, so each copy can be given new targets.
  const copyTimes = (game: G, item: any, playerIndex: number, n: number) => {
    if (n <= 0) {
      return;
    }
    game.copySpell(item, playerIndex);
    game.queue.unshift(() => copyTimes(game, item, playerIndex, n - 1));
  };

  defineCard('Season of the Bold', cardDef => {
    const [first, second, third] = pawprints(cardDef);
    const burn = makeMode(
      third.replace(/^.*?, whenever/, 'Whenever'),
      [battlefield('creature', { optional: true })],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          game.damagePerm(permanent, 2, new Set(), ctx.ctrl, cardDef);
        }
      }),
    );
    season(cardDef, [
      makeMode(
        first,
        [],
        fn((game, ctx) => token(game, ctx.ctrl, 'Treasure', { tapped: true })),
      ),
      makeMode(
        second,
        [],
        fn((game, ctx) => exileToPlay(game, ctx.ctrl, 2, endOfNextTurn(game, ctx.ctrl))),
      ),
      makeMode(
        third,
        [],
        fn((game, ctx) => {
          const over = endOfNextTurn(game, ctx.ctrl);
          // `over` is what ends it; the turn number is only there because whenever() asks for one.
          game.whenever(ctx.ctrl, cardDef.name, 'cast', [burn], {
            until: Number.MAX_SAFE_INTEGER,
            test: (event: any) => event.player === ctx.ctrl && !over(game),
          });
        }),
      ),
    ]);
  });
  defineCard('For the Common Good', cardDef =>
    whole(
      cardDef,
      [battlefield('permanent token you control')],
      fn((game, ctx) => {
        const model = game.perm(ctx.targets[0]);
        if (!model) {
          return;
        }
        for (let i = 0; i < (ctx.x ?? 0); i += 1) {
          game.copyToken(model, ctx.ctrl);
        }
        const yourTokens = () =>
          mine(game, ctx.ctrl, permanent => permanent.token && game.hasType(permanent, 'permanent'));
        const guarded = yourTokens();
        lasting(
          game,
          ctx.ctrl,
          ctx.name,
          { h: { boost: (_game, _source, permanent) => guarded.includes(permanent) && { kws: ['indestructible'] } } },
          untilStep(game, 'untap', ctx.ctrl),
        );
        game.life(ctx.ctrl, yourTokens().length);
      }),
    ),
  );
  defineCard('Alania, Divergent Storm', cardDef => {
    // Whether the spell just cast is its caster's first instant, first sorcery or first Otter other than Alania this
    // turn. Being first does not change later, so the check made as it triggers holds as it resolves.
    const first = (game: G, playerIndex: number) => {
      const cast = game.turnLog.cast.filter((entry: any) => entry.player === playerIndex);
      const latest = cast.at(-1);
      const firstOf = (test: (entry: any) => boolean) => !!latest && test(latest) && cast.filter(test).length === 1;
      return (
        firstOf(entry => entry.types.includes('instant')) ||
        firstOf(entry => entry.types.includes('sorcery')) ||
        firstOf(entry => entry.types.includes('Otter') && entry.name !== cardDef.name)
      );
    };
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const { item } = ctx.ev;
          game.may(ctx.ctrl, 'Have the opponent draw a card to copy the spell?', () => {
            game.draw(+ctx.targets[0].slice(1), 1);
            if (game.stack.includes(item)) {
              game.copySpell(item, ctx.ctrl);
            }
          });
        }),
      ),
      (game, self, event) => event.player === self.ctrl && first(game, self.ctrl),
    );
  });
  defineCard('Clement, the Worrywort', cardDef => {
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [
          {
            zone: 'bf',
            optional: true,
            desc: 'a creature you control with lesser mana value',
            pick: (game, ctrl, _source, event) => {
              const entering = event?.perm;
              if (!entering) {
                return [];
              }
              const most = game.defOf(entering).mv;
              return creatures(game, ctrl)
                .filter((permanent: any) => game.defOf(permanent).mv < most)
                .map((permanent: any) => permanent.id);
            },
          },
        ],
        { op: 'bounce', t: 0 },
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl,
    );
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && sub(game, permanent, 'Frog') && [{ colors: ['G', 'U'], only: 'creature' }];
  });
  defineCard('Fireglass Mentor', cardDef =>
    when(
      cardDef,
      'main2',
      makeMode(
        rest(row(cardDef, 'second main phase')),
        [],
        fn((game, ctx) => {
          if (!game.players[1 - ctx.ctrl].stats.lifeLost) {
            return;
          }
          const top = game.players[ctx.ctrl].library.slice(0, 2);
          for (const card of top) {
            game.move(card, 'exile');
          }
          game.event(`${game.pname(ctx.ctrl)} exiles ${names(top)} from the top of their library.`);
          game.pickCards(
            ctx.ctrl,
            'Choose one of them: you may play it until end of turn.',
            top,
            1,
            1,
            ([card]: any[]) => card && game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn }),
          );
        }),
      ),
      (game, self, event) =>
        event.player === self.ctrl && game.turnLog.steps.main2 === 1 && !!game.players[1 - self.ctrl].stats.lifeLost,
    ),
  );
  defineCard('Helga, Skittish Seer', cardDef => {
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, 1);
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && event.d.types.includes('creature') && stackMv(event) >= 4,
    );
    const big = (tags: string[]) =>
      tags.includes('spell') &&
      tags.includes('creature') &&
      (tags.includes('x') || tags.some(tag => /^mv\d+$/.test(tag) && +tag.slice(2) >= 4));
    const text = row(cardDef, '{T}:');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        after(text),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const n = self ? game.power(self) : 0;
          if (n <= 0) {
            return;
          }
          game.choose(ctx.ctrl, `Choose a color: you add ${n} mana of it.`, COLORS, 1, 1, ([color]: string[]) =>
            game.exec({ op: 'mana', out: Array.from({ length: n }, () => [color]), only: big }, ctx),
          );
        }),
      ),
      { mana: true },
    );
  });
  defineCard('Muerra, Trash Tactician', cardDef => {
    when(
      cardDef,
      'main1',
      makeMode(
        rest(row(cardDef, 'first main phase')),
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Raccoon')).length;
          if (!n) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `You add ${n} mana, each {R} or {G}. How many of them are {R}?`,
            Array.from({ length: n + 1 }, (_, red) => ({ id: `${red}`, label: `${red} red, ${n - red} green` })),
            1,
            1,
            ([red]: string[]) =>
              game.exec({ op: 'mana', out: Array.from({ length: n }, (_, i) => [i < +red ? 'R' : 'G']) }, ctx),
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );
    // The two expend abilities are compiled already.
  });
  defineCard('Ral, Crackling Wit', cardDef => {
    const line = row(cardDef, '−10:');
    const isSpell = (types: string[]) => types.includes('instant') || types.includes('sorcery');
    const emblem = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      typeLine: 'Emblem — Ral',
      text: line.split('"')[1],
      triggers: [
        {
          on: 'cast',
          // CR 702.40: storm counts the spells cast before this one this turn, as it triggers.
          when: (game, self, event) => {
            if (event.player !== self.ctrl || !isSpell(event.d.types)) {
              return false;
            }
            event.storm = game.turnLog.cast.length - 1;
            return true;
          },
          modes: [
            makeMode(
              'Storm',
              [],
              fn((game, ctx) => copyTimes(game, ctx.ev.item, ctx.ctrl, ctx.ev.storm)),
            ),
          ],
        },
      ],
    });
    ability(
      cardDef,
      line,
      { loyalty: -10 },
      makeMode(
        after(line),
        [],
        { op: 'draw', n: 3 },
        fn((game, ctx) => {
          token(game, ctx.ctrl, emblem);
          game.event(`${game.pname(ctx.ctrl)} gets an emblem.`);
        }),
      ),
    );
  });
  defineCard('Vren, the Relentless', cardDef => {
    hooks(cardDef).graveyard = (game, source, _card, permanent, burial) =>
      permanent && burial?.from === 'battlefield' && burial.ctrl !== source.ctrl && game.isCreature(permanent)
        ? 'exile'
        : undefined;
    const rat = namedToken('Rat 1/1 growing with Rats', {
      types: ['creature'],
      subtypes: ['Rat'],
      colors: ['B'],
      power: 1,
      toughness: 1,
      typeLine: 'Token Creature — Rat',
      text: cardDef.text.match(/"([^"]+)"/)![1],
    });
    boost(TOKENS[rat], (game, source, permanent) => {
      if (permanent !== source) {
        return undefined;
      }
      const n = game.battlefield.filter(
        (other: any) => other !== source && other.ctrl === source.ctrl && game.hasType(other, 'Rat'),
      ).length;
      return n > 0 && { p: n, t: n };
    });
    // Creatures exiled from the battlefield under an opponent's control this turn, tokens included. Asking for a
    // player's exile records first brings the turn's records up to date.
    const exiledThere = (game: G, ctrl: number) => {
      game.putIntoExile(ctrl);
      return game.turnLog.exiled.filter(
        (record: any) => record.from === 'battlefield' && record.creature && record.ctrl !== ctrl,
      ).length;
    };
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          game.createTokens(ctx.ctrl, [{ name: rat, n: exiledThere(game, ctx.ctrl) }]);
        }),
      ),
      { when: () => true },
    );
  });
  defineCard('Mockingbird', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter, info) => {
      const spent = manaSpent(info.spent);
      game.pickPerms(
        ctrl,
        `You may have ${cardDef.name} enter as a copy of a creature with mana value ${spent} or less. Choose nothing to have it enter as itself.`,
        game.battlefield.filter(
          (permanent: any) => game.isCreature(permanent) && (game.defOf(permanent).mv ?? 0) <= spent,
        ),
        0,
        1,
        ([copied]: any[]) => enter(copied ? { copyOf: copied, except: { add: ['Bird'], kws: ['flying'] } } : {}),
      );
    };
  });
  defineCard('The Infamous Cruelclaw', cardDef => {
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage to a player')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const { hit: found, rest: others } = game.digUntil(ctx.ctrl, (top: CardDef) => !isLand(top));
          player.exile.push(...others, ...found);
          game.event(`${player.name} exiles ${names([...others, ...found])}.`);
          const [card] = found;
          // Cast by discarding a card rather than paying its mana cost: a free cast with discarding added to its costs.
          const terms = { add: discardCost(1) };
          if (!card || !game.canCastNow(ctx.ctrl, card, terms)) {
            return;
          }
          game.may(ctx.ctrl, `Cast ${card.name} by discarding a card?`, () => game.castFree(ctx.ctrl, card, terms));
        }),
      ),
      { when: (_game, self, event) => event.perm === self },
    );
  });
  defineCard('Long River Lurker', cardDef => {
    const n = +row(cardDef, 'have ward').match(/ward \{(\d+)\}/)![1];
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Frog') && { ward: n },
    );
    const line = row(cardDef, 'enters');
    const later = line.slice(line.indexOf('Whenever that creature'));
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ["can't be blocked"] });
          // Combat damage is dealt all at once in a damage step, so it triggers once for each step it deals some.
          let batch: number | undefined;
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'damage',
            [
              makeMode(
                later,
                [],
                fn(inner => {
                  if (!inner.here(permanent)) {
                    return;
                  }
                  inner.may(ctx.ctrl, `Exile ${inner.label(permanent)} and return it to the battlefield?`, () => {
                    const { card, token: wasToken } = permanent;
                    inner.leave(permanent, 'exile');
                    if (!wasToken && inner.players[card.owner].exile.includes(card) && inner.take(card)) {
                      inner.enter(card, card.owner);
                    }
                  });
                }),
              ),
            ],
            {
              test: (event: any) => {
                if (event.src !== permanent || !event.combat || event.batch === batch) {
                  return false;
                }
                batch = event.batch;
                return true;
              },
            },
          );
        }),
      ),
    );
  });
  classCard("Innkeeper's Talent", (cardDef, level) => {
    if (level < 2) {
      return;
    }
    const n = +row(cardDef, 'have ward').match(/ward \{(\d+)\}/)![1];
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        Object.values(permanent.counters).some(count => (count as number) > 0) && { ward: n },
    );
    if (level < 3) {
      return;
    }
    hooks(cardDef).counters = (_game, source, _permanent, _kind, count, _cost, byPlayer) =>
      count > 0 && byPlayer === source.ctrl ? count * 2 : count;
    hooks(cardDef).playerCounters = (_game, source, _playerIndex, _kind, count, byPlayer) =>
      count > 0 && byPlayer === source.ctrl ? count * 2 : count;
  });

  // ------------------------------------------------------------------ compiled cards the review corrected

  // "Up to one other target creature" is a different creature from the first target.
  defineCard("Mabel's Mettle", distinct);
}

export const blb: SetPlugin = {
  code: 'blb',
  name: 'Bloomburrow',
  requires: ['standard'],
  data: false,
  mechanics: [creaturesEntered, gift, keywordCounters, offspring],
  cards: finishCards,
};
