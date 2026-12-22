// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { def, parseCost } from '../cards.ts';
import { faces } from '../mechanics/faces.ts';
import { GRANTED, grantedAbilities } from '../mechanics/grantedAbilities.ts';
import { station } from '../mechanics/station.ts';
import { voidActive } from '../mechanics/void.ts';
import { givesWarp, isWarpedInExile, warp, wasWarped, withWarp } from '../mechanics/warp.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  boost,
  both,
  type Ctx,
  copiesInstead,
  createNamed,
  creatures,
  defineCard,
  eot,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  makeMode,
  manaSpent,
  mine,
  moreTokens,
  namedToken,
  names,
  OPP,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  spellMv,
  tapN,
  tokenFx,
  topOfLibrary,
  trig,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|Spacecraft|Planet)\b/gi,
        '~',
      );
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
  const isType = (game: G, permanent: any, ...types: string[]) => types.some(type => game.hasType(permanent, type));
  // Finishes a card, and gives it warp when its text has a warp cost.
  const card = (name: string, apply: (cardDef: CardDef) => void = () => {}) => {
    defineCard(name, apply);
    const cost = clean(def(name)).match(/^Warp (\{.+\})$/m)?.[1];
    if (cost) {
      withWarp(def(name), cost);
    }
  };
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  // The targets a resolving effect still has, each one once even if it was chosen for two slots.
  const chosen = (game: G, ctx: Ctx) =>
    [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  // Runs the effects only if the test still holds as the ability resolves (an intervening "if").
  const guarded = (test: (game: G, ctrl: number, ctx: Ctx) => boolean, ...effects: Effect[]) =>
    fn((game, ctx) => {
      if (test(game, ctx.ctrl, ctx)) {
        game.run(effects, ctx);
      }
    });
  // "At the beginning of your end step, if <test>, ...".
  const endStepIf = (
    cardDef: CardDef,
    test: (game: G, ctrl: number) => boolean,
    targets: TargetSpec[],
    ...effects: Effect[]
  ) =>
    when(
      cardDef,
      'endStep',
      makeMode(row(cardDef, 'beginning of your end step'), targets, guarded(test, ...effects)),
      (game, self, event) => event.player === self.ctrl && test(game, self.ctrl),
    );
  const twoTapped = (game: G, ctrl: number) =>
    creatures(game, ctrl).filter((permanent: any) => permanent.tapped).length >= 2;
  const spellsCast = (game: G, ctrl: number) => game.players[ctrl].stats.spells ?? 0;
  // "Whenever you cast your second spell each turn, ...".
  const secondSpell = (cardDef: CardDef, modes: Mode | Mode[]) =>
    trig(cardDef, 'cast', modes, {
      when: (game, self, event) => event.player === self.ctrl && spellsCast(game, self.ctrl) === 2,
    });
  const charge = (permanent: any) => permanent.counters.charge ?? 0;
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
  // Puts a card onto the battlefield from wherever it is, if it is anywhere (an Aura asks what it enchants and
  // stays where it is with nothing to enchant; see Zones.enterAll). `then` sees the permanent once it has entered.
  const putOnto = (
    game: G,
    ctrl: number,
    entering: any,
    options: any = {},
    then: (permanent: any) => void = () => {},
  ) => {
    if (game.whereIs(entering)) {
      game.enter(entering, ctrl, { ...options, afterEntering: then });
    }
  };
  // Looks at the top n cards, takes up to `max` that pass the test, and puts the rest on the bottom at random.
  const dig = (
    game: G,
    playerIndex: number,
    n: number,
    test: (cardDef: CardDef) => boolean,
    done: (taken: any[]) => void = () => {},
    min = 0,
    max = 1,
  ) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) {
      done([]);
      return;
    }
    game.pickCards(
      playerIndex,
      `You see ${names(top)}. Choose ${min ? `${max}` : `up to ${max}`} to put into your hand; the rest go on the bottom of your library in a random order.`,
      top.filter((seen: any) => test(def(seen.name))),
      min,
      max,
      (cards: any[]) => {
        for (const taken of cards) {
          top.splice(top.indexOf(taken), 1);
          player.hand.push(taken);
        }
        if (cards.length) {
          game.event(`${player.name} puts ${cards.length} card(s) into their hand.`);
        }
        game.bottomRandom(playerIndex, top);
        done(cards);
      },
    );
  };
  const mill = (game: G, playerIndex: number, n: number) => {
    const player = game.players[playerIndex];
    const milled = player.library.splice(0, n);
    for (const gone of milled) {
      game.bury(gone);
    }
    game.bump(playerIndex, 'milled', milled.length);
    game.event(`${player.name} mills ${names(milled)}.`);
    return milled;
  };
  const loyal = (cardDef: CardDef, start: RegExp, n: number, targets: TargetSpec[], ...effects: Effect[]) => {
    const line = row(cardDef, start);
    ability(cardDef, line, { loyalty: n }, makeMode(after(line), targets, ...effects));
  };

  // The Lander token, with its wording taken from a card that explains it.
  const landerText = def('Emergency Eject').text.match(/"([^"]+)"/)![1];
  const LANDER = namedToken('Lander', {
    types: ['artifact'],
    subtypes: ['Lander'],
    typeLine: 'Token Artifact — Lander',
    text: landerText,
  });
  ability(
    def(LANDER),
    landerText,
    { mana: '{2}', tap: true, sac: true },
    makeMode(after(landerText), [], { op: 'search', what: 'basic' }),
  );
  const lander: Effect = { op: 'token', n: 1, token: LANDER, tapped: false, theirs: false };
  const soldier = tokenFx('create a 1/1 white Human Soldier creature token.');
  const robot = tokenFx('create a 2/2 colorless Robot artifact creature token.');

  // ------------------------------------------------------------------ colorless and white

  card('Anticausal Vestige', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          const most = game.lands(ctx.ctrl).length;
          game.pickCards(
            ctx.ctrl,
            `You may put a permanent card with mana value ${most} or less from your hand onto the battlefield tapped.`,
            game.players[ctx.ctrl].hand.filter((held: any) => isPermanent(def(held.name)) && def(held.name).mv <= most),
            0,
            1,
            ([picked]: any[]) => {
              if (picked) {
                putOnto(game, ctx.ctrl, picked, { tapped: true });
              }
            },
          );
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  card('Tezzeret, Cruel Captain', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'enters'), [], { op: 'counters', kind: 'loyalty', n: 1, t: 'self' }),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    );
    loyal(
      cardDef,
      /^0: /,
      0,
      [pickOf('an artifact or creature', (game, permanent) => isType(game, permanent, 'artifact', 'creature'))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.untap(permanent);
        if (game.hasType(permanent, 'artifact') && game.isCreature(permanent)) {
          game.putCounters(permanent, '+1/+1', 1);
        }
      }),
    );
    loyal(
      cardDef,
      /^−3: /,
      -3,
      [],
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'an artifact card with mana value 1 or less',
          found => found.types.includes('artifact') && found.mv <= 1,
          found => game.players[ctx.ctrl].hand.push(found),
        ),
      ),
    );
    const emblemText = row(cardDef, 'emblem').split('"')[1];
    const emblem = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: emblemText,
      triggers: [
        {
          on: 'combat',
          modes: [
            makeMode(
              emblemText,
              [battlefield('artifact you control')],
              fn((game, ctx) => {
                const permanent = game.perm(ctx.targets[0]);
                if (!permanent) {
                  return;
                }
                game.putCounters(permanent, '+1/+1', 3);
                if (!game.isCreature(permanent)) {
                  permanent.perma = [
                    ...(permanent.perma ?? []),
                    { p: 0, t: 0, kws: [], base: [0, 0], add: ['creature', 'Robot'] },
                  ];
                }
              }),
            ),
          ],
        },
      ],
    });
    loyal(
      cardDef,
      /^−7: /,
      -7,
      [],
      fn((game, ctx) => createNamed(game, ctx.ctrl, emblem)),
    );
  });
  card('All-Fates Stalker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [{ zone: 'bf', filter: { types: ['creature'], not: ['Assassin'] }, optional: true }],
        { op: 'exileUntil', t: 0 },
      ),
    ),
  );
  card('Auxiliary Boosters', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        // The token is attached once it exists, which may be after a question about replacing its creation.
        fn((game, ctx) =>
          game.createTokens(ctx.ctrl, [{ name: robot.token, n: 1 }], ([made]: any[]) => {
            const source = game.perm(ctx.source);
            if (source && made && game.here(made)) {
              game.attach(source, made, true);
            }
          }),
        ),
      ),
    ),
  );
  card('Beyond the Quiet', cardDef =>
    whole(
      cardDef,
      [],
      fn(game =>
        game.leaveAll(
          game.battlefield
            .filter((each: any) => game.isCreature(each) || sub(game, each, 'Spacecraft'))
            .map((perm: any) => ({ perm, to: 'exile' })),
        ),
      ),
    ),
  );
  card('Brightspear Zealot', cardDef =>
    boost(cardDef, (game, source, permanent) => permanent === source && spellsCast(game, source.ctrl) >= 2 && { p: 2 }),
  );
  card('Cosmogrand Zenith', cardDef => {
    const [, first, second] = clean(cardDef)
      .split('\n')
      .map(line => line.replace(/^• /, ''));
    secondSpell(cardDef, [scripted(first), scripted(second)]);
  });
  card('Dawnstrike Vanguard', cardDef =>
    endStepIf(
      cardDef,
      twoTapped,
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          if (permanent.id !== ctx.source) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }
      }),
    ),
  );
  card('Dockworker Drone', cardDef =>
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
    ),
  );
  card('Dual-Sun Technique', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      { op: 'pump', t: 0, p: 0, tt: 0, kws: ['double strike'] },
      fn((game, ctx) => {
        if (game.perm(ctx.targets[0])?.counters['+1/+1'] > 0) {
          game.draw(ctx.ctrl, 1);
        }
      }),
    ),
  );
  card('Emergency Eject', cardDef =>
    whole(
      cardDef,
      [battlefield('nonland permanent')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const { ctrl } = permanent;
        game.destroy(permanent);
        createNamed(game, ctrl, LANDER);
      }),
    ),
  );
  card('Flight-Deck Coordinator', cardDef => endStepIf(cardDef, twoTapped, [], { op: 'life', n: 2 }));
  card('Focus Fire', cardDef =>
    whole(
      cardDef,
      [{ zone: 'bf', filter: { types: ['creature'], attacking: true, blocking: true } }],
      fn((game, ctx) => {
        const n = mine(game, ctx.ctrl, permanent => game.isCreature(permanent) || sub(game, permanent, 'Spacecraft'));
        game.exec({ op: 'damage', t: 0, n: 2 + n.length }, ctx);
      }),
    ),
  );
  card('Haliya, Guided by Light', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'enters'), [], { op: 'life', n: 1 }),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && (event.perm === self || isType(game, event.perm, 'creature', 'artifact')),
    );
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        guarded((game, ctrl) => (game.players[ctrl].stats.lifeGained ?? 0) >= 3, { op: 'draw', n: 1 }),
      ),
    );
  });
  card('Honored Knight-Captain', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{4}{W}{W}', sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'an Equipment card',
            found => found.subtypes.includes('Equipment'),
            found => game.enter(found, ctx.ctrl),
          ),
        ),
      ),
    );
  });
  card('Knight Luminary');
  card('Lumen-Class Frigate', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        charge(source) >= 2 &&
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: 1, t: 1 },
    ),
  );
  card('Luxknight Breacher', cardDef => {
    hooks(cardDef).entering = (game, permanent) =>
      game.putCounters(
        permanent,
        '+1/+1',
        mine(game, permanent.ctrl, other => other !== permanent && isType(game, other, 'creature', 'artifact')).length,
      );
  });
  card('Pinnacle Starcage', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return; // it is already gone, so nothing is exiled
          }
          const small = game.battlefield.filter(
            (permanent: any) => isType(game, permanent, 'artifact', 'creature') && game.defOf(permanent).mv <= 2,
          );
          // They are exiled together (CR 610.3), and come back together.
          game.leaveAll(small.map((perm: any) => ({ perm, to: 'exile' })));
          const cards = small.filter((permanent: any) => !permanent.token).map((permanent: any) => permanent.card);
          for (const each of cards) {
            game.hold(source, each);
          }
          (source.onLeave ??= []).push(() => {
            const back = cards.filter((each: any) => game.stillHeld(source, each) && game.take(each));
            game.enterAll(back.map((each: any) => ({ card: each, ctrl: each.owner })));
          });
        }),
      ),
    );
    const line = row(cardDef, 'Put each card');
    ability(
      cardDef,
      line,
      { mana: '{6}{W}{W}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          let n = 0;
          for (const held of source?.held?.splice(0) ?? []) {
            if (game.stillHeld(source, held)) {
              game.move(held, 'graveyard');
              n += 1;
            }
          }
          if (n) {
            game.exec({ ...robot, n }, ctx);
          }
          if (source) {
            game.sacrifice(source);
          }
        }),
      ),
    );
  });
  card('Pulsar Squadron Ace', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            5,
            seen => seen.subtypes.includes('Spacecraft'),
            taken => {
              const source = game.perm(ctx.source);
              if (!taken.length && source) {
                game.putCounters(source, '+1/+1', 1);
              }
            },
          ),
        ),
      ),
    ),
  );
  card('Radiant Strike', cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          'an artifact or a tapped creature',
          (game, permanent) => game.hasType(permanent, 'artifact') || (game.isCreature(permanent) && permanent.tapped),
        ),
      ],
      { op: 'destroy', t: 0 },
      { op: 'life', n: 3 },
    ),
  );
  card('Rayblade Trooper', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(row(cardDef, 'dies'), [], soldier),
      (_game, self, event) => event.perm.ctrl === self.ctrl && !event.perm.token && event.perm.counters['+1/+1'] > 0,
    ),
  );
  card('Scout for Survivors', cardDef => {
    const body = graveyardTarget(
      'a creature card in your graveyard',
      found => found.types.includes('creature'),
      true,
      true,
    );
    whole(cardDef, [body, body, body], { op: 'reanimate', ts: [0, 1, 2], counter: true });
    hooks(cardDef).check = (game, _playerIndex, choice) => {
      const ids = choice.targets.filter(Boolean);
      if (new Set(ids).size !== ids.length) {
        return 'Each target must be a different card.';
      }
      const total = ids.reduce((sum, id) => sum + def(game.gyCard(id).name).mv, 0);
      return total > 3 ? 'The total mana value of the targets must be 3 or less.' : null;
    };
  });
  card('The Seriema', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a legendary creature card',
            found => found.legendary && found.types.includes('creature'),
            found => game.players[ctx.ctrl].hand.push(found),
          ),
        ),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        charge(source) >= 7 &&
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        permanent.tapped &&
        game.isCreature(permanent) &&
        game.defOf(permanent).legendary && { kws: ['indestructible'] },
    );
  });
  card("Squire's Lightblade", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control')],
        { op: 'attach', t: 0 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['first strike'] },
      ),
    ),
  );
  card('Starfield Shepherd', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a basic Plains card or a creature card with mana value 1 or less',
            found =>
              (found.basic && found.subtypes.includes('Plains')) || (found.types.includes('creature') && found.mv <= 1),
            found => game.players[ctx.ctrl].hand.push(found),
          ),
        ),
      ),
    ),
  );
  card('Starport Security', cardDef => {
    // The cheaper price is a second copy of the ability that can be activated only while its condition holds.
    const line = row(cardDef, 'Tap another');
    const countered = (game: G, ctrl: number) =>
      creatures(game, ctrl).some((permanent: any) => permanent.counters['+1/+1'] > 0);
    const mode = makeMode(after(line), [{ zone: 'bf', filter: { types: ['creature'], other: true } }], {
      op: 'tap',
      t: 0,
    });
    ability(cardDef, line, { mana: '{3}{W}', tap: true }, mode, {
      only: (game, _permanent, ctrl) => (countered(game, ctrl) ? 'This ability costs {2} less right now.' : null),
    });
    ability(cardDef, line, { mana: '{1}{W}', tap: true }, mode, {
      only: (game, _permanent, ctrl) =>
        countered(game, ctrl) ? null : 'You control no creature with a +1/+1 counter on it.',
    });
  });
  card('Sunstar Chaplain', cardDef => {
    endStepIf(cardDef, twoTapped, [battlefield('creature you control')], { op: 'counters', n: 1, t: 0 });
    const line = row(cardDef, 'Remove');
    const holders = (game: G, ctrl: number) =>
      creatures(game, ctrl).filter((permanent: any) => permanent.counters['+1/+1'] > 0);
    ability(
      cardDef,
      line,
      {
        mana: '{2}',
        extra: {
          can: (game, _permanent, ctrl) => holders(game, ctrl).length > 0,
          pay: (game, _permanent, ctrl, _paid, next) =>
            game.pickPerms(
              ctrl,
              'Choose a creature you control to remove a +1/+1 counter from.',
              holders(game, ctrl),
              1,
              1,
              ([permanent]: any[]) => {
                permanent.counters['+1/+1'] -= 1;
                next();
              },
            ),
        },
      },
      scripted(after(line)),
    );
  });
  card('Sunstar Expansionist', cardDef => {
    const behind = (game: G, ctrl: number) => game.lands(1 - ctrl).length > game.lands(ctrl).length;
    when(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'enters, if'), [], guarded(behind, lander)),
      (game, self, event) => event.perm === self && behind(game, self.ctrl),
    );
  });
  card('Sunstar Lightsmith', cardDef => secondSpell(cardDef, scripted(rest(row(cardDef)))));
  card('Weftblade Enhancer', cardDef => {
    const any: TargetSpec = { zone: 'bf', filter: { types: ['creature'] }, optional: true, group: 'two' };
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [any, any],
        fn((game, ctx) => {
          for (const permanent of chosen(game, ctx)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  card('Zealous Display', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          eot(permanent, { p: 2 });
          if (game.active !== ctx.ctrl) {
            game.untap(permanent);
          }
        }
      }),
    ),
  );
  // ------------------------------------------------------------------ blue

  card('Annul', cardDef =>
    whole(cardDef, [{ zone: 'stack', filter: { types: ['artifact', 'enchantment'] } }], { op: 'counter', t: 0 }),
  );
  card('Atomic Microsizer', cardDef =>
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        row(cardDef, 'attacks'),
        [{ zone: 'bf', filter: { types: ['creature'] }, optional: true }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"], base: [1, 1] });
          }
        }),
      ),
    ),
  );
  card('Cerebral Download', cardDef => whole(cardDef, [], { op: 'surveil', n: 'artifacts' }, { op: 'draw', n: 3 }));
  card('Cloudsculpt Technician', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        mine(game, source.ctrl, other => game.hasType(other, 'artifact')).length > 0 && { p: 1 },
    ),
  );
  card('Codecracker Hound', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.slice(0, 2);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose the one to put into your hand; the other goes to your graveyard.`,
            top,
            1,
            1,
            ([kept]: any[]) => {
              for (const seen of top) {
                game.move(seen, seen === kept ? 'hand' : 'graveyard');
              }
            },
          );
        }),
      ),
    ),
  );
  card('Consult the Star Charts', cardDef => {
    const [kicker, ...body] = clean(cardDef).split('\n');
    const price = kicker.replace(/^Kicker /, '');
    cardDef.kicker = { mana: parseCost(price), text: price };
    spell(
      cardDef,
      makeMode(
        body.join(' '),
        [],
        fn((game, ctx) => {
          const take = ctx.kicked ? 2 : 1;
          dig(game, ctx.ctrl, game.lands(ctx.ctrl).length, () => true, undefined, take, take);
        }),
      ),
    );
  });
  card('Cryogen Relic', cardDef => {
    const draws = makeMode(row(cardDef, 'enters or leaves'), [], { op: 'draw', n: 1 });
    trig(cardDef, 'etb', draws);
    when(cardDef, 'leaves', draws, (_game, self, event) => event.perm === self);
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{1}{U}', sac: true },
      makeMode(after(line), [{ zone: 'bf', filter: { types: ['creature'], tapped: true }, optional: true }], {
        op: 'counters',
        kind: 'stun',
        n: 1,
        t: 0,
      }),
    );
  });
  card('Cryoshatter', cardDef => {
    // "It" is the creature the Aura enchanted as the event happened, destroyed even if the Aura has left since.
    const mode = makeMode(
      row(cardDef, 'becomes tapped'),
      [],
      fn((game, ctx) => {
        if (game.here(ctx.ev.perm)) {
          game.destroy(ctx.ev.perm);
        }
      }),
    );
    const host: NonNullable<Trigger['when']> = (_game, self, event) => event.perm.id === self.attached;
    when(cardDef, 'tapped', mode, host);
    when(cardDef, 'damaged', mode, host);
  });
  card('Divert Disaster', cardDef =>
    whole(
      cardDef,
      [{ zone: 'stack' }],
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (!item) {
          return;
        }
        const two = { generic: 2, pips: [] };
        const counter = () => game.exec({ op: 'counter', t: 0 }, ctx);
        if (!game.plan(item.ctrl, two)) {
          counter();
          return;
        }
        game.choose(
          item.ctrl,
          `${ctx.name} will counter ${item.name} unless you pay {2}.`,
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
            game.pay(item.ctrl, game.plan(item.ctrl, two));
            game.event(`${game.pname(item.ctrl)} pays {2}.`);
            createNamed(game, ctx.ctrl, LANDER);
          },
        );
      }),
    ),
  );
  card('Emissary Escort', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && {
          p: Math.max(
            0,
            ...mine(game, source.ctrl, other => other !== source && game.hasType(other, 'artifact')).map(
              (other: any) => game.defOf(other).mv,
            ),
          ),
        },
    ),
  );
  card('Gigastorm Titan', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (spellsCast(game, playerIndex) >= 1 ? 3 : 0);
  });
  card('Illvoi Infiltrator', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && spellsCast(game, source.ctrl) >= 2 && { kws: ["can't be blocked"] },
    ),
  );
  card('Illvoi Light Jammer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control')],
        { op: 'attach', t: 0 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['hexproof'] },
      ),
    ),
  );
  card('Illvoi Operative', cardDef => secondSpell(cardDef, scripted(rest(row(cardDef)))));
  card('Lost in Space', cardDef =>
    whole(
      cardDef,
      [pickOf('an artifact or creature', (game, permanent) => isType(game, permanent, 'artifact', 'creature'))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.choose(
          permanent.card.owner,
          `Put ${game.label(permanent)} on the top or on the bottom of your library.`,
          [
            { id: 'top', label: 'Top' },
            { id: 'bottom', label: 'Bottom' },
          ],
          1,
          1,
          ([id]: string[]) => game.leave(permanent, id),
        );
      }),
      { op: 'surveil', n: 1 },
    ),
  );
  card('Mechan Assembler', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'enters'), [], robot),
      (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
      true,
    ),
  );
  // Its enters ability compiles from its text.
  card('Mechanozoa');
  card('Mental Modulation', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (game.active === playerIndex ? 1 : 0);
  });
  card('Mouth of the Storm', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          // The creatures affected are fixed as the ability resolves; it wears off as its controller's next turn begins.
          const ids = new Set(creatures(game, 1 - ctx.ctrl).map((permanent: any) => permanent.id));
          const from = game.turn;
          game.lasting.push({
            until: () => game.turn > from && game.active === ctx.ctrl,
            boost: (permanent: any) => (ids.has(permanent.id) ? { p: -3, t: 0, kws: [] } : undefined),
          });
        }),
      ),
    ),
  );
  card('Scour for Scrap', cardDef => {
    const [, first, second] = clean(cardDef)
      .split('\n')
      .map(line => line.replace(/^• /, ''));
    const fetch = makeMode(
      first,
      [],
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'an artifact card',
          found => found.types.includes('artifact'),
          found => game.players[ctx.ctrl].hand.push(found),
        ),
      ),
    );
    const regrow = makeMode(
      second,
      [graveyardTarget('an artifact card in your graveyard', found => found.types.includes('artifact'))],
      { op: 'raise', t: 0 },
    );
    spell(cardDef, fetch, regrow, both(fetch, regrow));
  });
  card('Sinister Cryologist');
  card('Specimen Freighter', cardDef => {
    const body: TargetSpec = {
      zone: 'bf',
      filter: { types: ['creature'], not: ['Spacecraft'] },
      optional: true,
      group: 'two',
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [body, body],
        fn((game, ctx) => {
          game.leaveAll(chosen(game, ctx).map((perm: any) => ({ perm, to: 'hand' })));
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => mill(game, 1 - ctx.ctrl, 4)),
      ),
    );
  });
  card('Starbreach Whale');
  card('Starfield Vocalist', cardDef => {
    hooks(cardDef).trigX = (_game, source, permanent, on) =>
      permanent.ctrl === source.ctrl &&
      ['etb', 'etbUntapped', 'creatureEnters', 'enters', 'landfall', 'enteredTogether'].includes(on)
        ? 1
        : 0;
  });
  card('Starwinder', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, `Draw ${ctx.ev.n} card(s)?`, () => game.draw(ctx.ctrl, ctx.ev.n))),
      ),
      (_game, self, event) => event.perm?.ctrl === self.ctrl,
    ),
  );
  card('Synthesizer Labship', cardDef =>
    when(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat').replace(/^\d+\+ \| /, ''),
        [{ zone: 'bf', filter: { types: ['artifact'], ctrl: 'you', other: true }, optional: true }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { base: [2, 2], add: ['creature'], kws: ['flying'] });
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && charge(self) >= 2,
    ),
  );
  card('Tractor Beam', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], { op: 'tap', t: 'attached' }));
    flag(cardDef, 'freeze');
    // Control of the enchanted permanent follows the Aura for as long as it stays attached.
    hooks(cardDef).entering = (game, aura) => {
      const host = game.perm(aura.attached);
      if (!host) {
        return;
      }
      const was = host.ctrl;
      game.gainControl(host, aura.ctrl);
      (aura.onLeave ??= []).push(() => {
        if (game.here(host)) {
          game.gainControl(host, was);
        }
      });
    };
  });
  card('Uthros Psionicist', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && spellsCast(game, playerIndex) === 1 ? -2 : 0;
  });
  // ------------------------------------------------------------------ black

  // "Void — At the beginning of your end step, if <void>, ...".
  const voidEnd = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    endStepIf(cardDef, game => voidActive(game), targets, ...effects);
  // True when the same ability of this permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);
  // A permanent enters tapped and attacking while there is a combat to join. Its controller chooses whether it
  // attacks the defending player or a planeswalker that player controls (CR 508.4).
  const joinAttack = (game: G, permanent: any) => {
    permanent.tapped = true;
    if (!game.combat || !game.isCreature(permanent)) {
      return;
    }
    const opp = 1 - permanent.ctrl;
    const join = (target?: string) => {
      game.combat.attackers.push({
        id: permanent.id,
        blockers: [],
        blocked: game.step !== 'declareAttackers',
        ...(target && { target }),
      });
      game.event(`${game.label(permanent)} enters tapped and attacking.`);
    };
    const walkers = mine(game, opp, (other: any) => game.hasType(other, 'planeswalker'));
    if (!walkers.length) {
      join();
      return;
    }
    game.choose(
      permanent.ctrl,
      `Which is ${game.label(permanent)} attacking?`,
      [
        { id: `P${opp}`, label: game.pname(opp) },
        ...walkers.map((other: any) => ({ id: other.id, label: game.label(other) })),
      ],
      1,
      1,
      ([id]: string[]) => join(id === `P${opp}` ? undefined : id),
    );
  };
  const cardIn = (game: G, zone: 'exile' | 'graveyard', id?: string | null) =>
    game.players.flatMap((player: any) => player[zone]).find((held: any) => held.id === id);
  const distinct = (cardDef: CardDef) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const ids = choice.targets.filter(Boolean);
      return new Set(ids).size === ids.length ? null : 'Each target must be different.';
    };
  };

  card('Alpharael, Stonechosen', cardDef => {
    cardDef.wardAlt = {
      text: row(cardDef, 'Ward')
        .replace(/^Ward—/, '')
        .replace(/\.$/, ''),
      pay: (game, payer, counter) => {
        const { hand } = game.players[payer];
        if (!hand.length) {
          counter();
        } else {
          game.may(
            payer,
            'Pay the ward cost by discarding a card at random?',
            () => game.discardCards(payer, [hand[Math.floor(game.rng() * hand.length)]]),
            counter,
          );
        }
      },
    };
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        guarded(
          game => voidActive(game),
          fn((game, ctx) => game.life(1 - ctx.ctrl, -Math.ceil(game.players[1 - ctx.ctrl].life / 2))),
        ),
      ),
      (game, self, event) => event.perm === self && voidActive(game),
    );
  });
  card("Archenemy's Charm", cardDef => {
    const [, first, second, third] = clean(cardDef)
      .split('\n')
      .map(line => line.replace(/^• /, ''));
    const body = (optional: boolean) =>
      graveyardTarget(
        'a creature or planeswalker card in your graveyard',
        found => found.types.includes('creature') || found.types.includes('planeswalker'),
        true,
        optional,
      );
    spell(
      cardDef,
      makeMode(
        first,
        [
          pickOf('a creature or planeswalker', (game, permanent) =>
            isType(game, permanent, 'creature', 'planeswalker'),
          ),
        ],
        { op: 'exile', t: 0 },
      ),
      makeMode(second, [body(false), body(true)], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }),
      makeMode(
        third,
        [battlefield('creature you control')],
        { op: 'counters', n: 2, t: 0 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['lifelink'] },
      ),
    );
    distinct(cardDef);
  });
  card('Beamsaw Prospector', cardDef => trig(cardDef, 'dies', makeMode(row(cardDef, 'dies'), [], lander)));
  card('Blade of the Swarm', cardDef => {
    const [, first, second] = clean(cardDef)
      .split('\n')
      .map(line => line.replace(/^• /, ''));
    trig(cardDef, 'etb', [
      scripted(first),
      makeMode(
        second,
        [
          {
            zone: 'gy',
            desc: 'an exiled card with warp',
            pick: game =>
              game.players
                .flatMap((player: any) => player.exile)
                .filter((held: any) => def(held.name).flags?.includes('warp'))
                .map((held: any) => held.id),
          },
        ],
        fn((game, ctx) => {
          const exiled = cardIn(game, 'exile', ctx.targets[0]);
          if (!exiled) {
            return;
          }
          game.grants.delete(exiled.id);
          game.move(exiled, 'bottom');
          game.event(`${exiled.name} is put on the bottom of its owner's library.`);
        }),
      ),
    ]);
  });
  card('Chorale of the Void', cardDef => {
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        row(cardDef, 'attacks'),
        [
          {
            zone: 'gy',
            desc: "a creature card in the defending player's graveyard",
            pick: (game, ctrl) =>
              game.players[1 - ctrl].graveyard
                .filter((held: any) => def(held.name).types.includes('creature'))
                .map((held: any) => held.id),
          },
        ],
        fn((game, ctx) => {
          const body = game.gyCard(ctx.targets[0]);
          if (body && game.take(body)) {
            game.enter(body, ctx.ctrl, { tapped: true, afterEntering: (entered: any) => joinAttack(game, entered) });
          }
        }),
      ),
    );
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source && !voidActive(game)) {
            game.sacrifice(source);
          }
        }),
      ),
    );
  });
  card('Dark Endurance', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) =>
      game.combat?.attackers.some((attack: any) => attack.blockers.includes(targets[0])) ? 1 : 0;
  });
  card('Decode Transmissions', cardDef =>
    whole(
      cardDef,
      [],
      { op: 'draw', n: 2 },
      fn((game, ctx) => game.life(voidActive(game) ? 1 - ctx.ctrl : ctx.ctrl, -2)),
    ),
  );
  card('Depressurize', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      { op: 'pump', t: 0, p: -3, tt: 0, kws: [] },
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent && game.power(permanent) <= 0) {
          game.destroy(permanent);
        }
      }),
    ),
  );
  card('Elegy Acolyte', cardDef => {
    when(
      cardDef,
      'combatDamage',
      makeMode(row(cardDef, 'combat damage'), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
      (game, self, event) => event.perm?.ctrl === self.ctrl && !waiting(game, self, 'combatDamage'),
    );
    voidEnd(cardDef, [], robot);
  });
  card('Embrace Oblivion', cardDef => {
    cardDef.addSac = { types: ['artifact', 'creature'] };
  });
  card('Entropic Battlecruiser', cardDef => {
    when(
      cardDef,
      'discarded',
      makeMode(
        row(cardDef, 'discards a card, they').replace(/^\d+\+ \| /, ''),
        [],
        fn((game, ctx) => game.life(ctx.ev.player, -3)),
      ),
      (_game, self, event) => event.player !== self.ctrl && charge(self) >= 1,
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          if (game.players[opp].hand.length) {
            game.discard(opp, 1);
          } else {
            game.life(opp, -3);
          }
        }),
      ),
    );
  });
  card("Faller's Faithful", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [{ zone: 'bf', filter: { types: ['creature'], other: true }, optional: true }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          // The turn's damage record, since marked damage can be removed early or dealt as -1/-1 counters (wither).
          const unhurt = !game.turnLog.damage.some((hit: any) => hit.perm === permanent.id);
          const { ctrl } = permanent;
          game.destroy(permanent);
          if (unhurt) {
            game.draw(ctrl, 2);
          }
        }),
      ),
    ),
  );
  card('Fell Gravship', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 3);
          game.pickCards(
            ctx.ctrl,
            'Return a creature or Spacecraft card from your graveyard to your hand.',
            game.players[ctx.ctrl].graveyard.filter(
              (held: any) =>
                def(held.name).types.includes('creature') || def(held.name).subtypes.includes('Spacecraft'),
            ),
            1,
            1,
            ([back]: any[]) => {
              if (back) {
                game.move(back, 'hand');
              }
            },
          );
        }),
      ),
    ),
  );
  card('Gravblade Heavy', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        mine(game, source.ctrl, other => game.hasType(other, 'artifact')).length > 0 && { p: 1, kws: ['deathtouch'] },
    ),
  );
  card('Hylderblade', cardDef => voidEnd(cardDef, [battlefield('creature you control')], { op: 'attach', t: 0 }));
  card('Hymn of the Faller', cardDef => {
    const [mode] = cardDef.modes!;
    mode.text = clean(cardDef).replaceAll('\n', ' ');
    mode.effects.push(guarded(game => voidActive(game), { op: 'draw', n: 1 }));
  });
  card('Insatiable Skittermaw', cardDef => voidEnd(cardDef, [], { op: 'counters', n: 1, t: 'self' }));
  card('Monoist Circuit-Feeder', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, other => game.hasType(other, 'artifact')).length;
          const [friend, foe] = ctx.targets.map((id: string | null) => game.perm(id));
          if (friend) {
            eot(friend, { p: n });
          }
          if (foe) {
            eot(foe, { t: -n });
          }
        }),
      ),
    ),
  );
  card('Perigee Beckoner', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you', other: true } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 2 });
          // ponytail: the ability it gains is a trigger kept for the turn, watching this one permanent. It is not
          // lost if the creature loses its abilities; give Perm a list of granted triggers for that.
          const { card: body } = permanent;
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: permanent.ctrl,
            name: game.defOf(permanent).name,
            text: row(cardDef, 'enters').split('"')[1],
            // Only the card that died, if it is still that object in the graveyard (CR 400.7).
            fn: (event: any) => {
              if (game.same(event.ref) && event.ref.zone === 'graveyard' && game.take(body)) {
                game.enter(body, body.owner, { tapped: true });
              }
            },
          });
        }),
      ),
    ),
  );
  card('Requiem Monolith', cardDef => {
    const line = row(cardDef);
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.turnTrigs.push({
            on: 'damaged',
            test: (event: any) => event.perm === permanent,
            ctrl: permanent.ctrl,
            name: game.defOf(permanent).name,
            text: line.split('"')[1],
            fn: (event: any) => {
              game.draw(permanent.ctrl, event.n);
              game.life(permanent.ctrl, -event.n);
            },
          });
          game.may(permanent.ctrl, `Have ${ctx.name} deal 1 damage to ${game.label(permanent)}?`, () =>
            game.damagePerm(permanent, 1, ctx.kws, ctx.ctrl, game.dealer(ctx)),
          );
        }),
      ),
      { sorcery: true },
    );
  });
  card('Scrounge for Eternity', cardDef => {
    cardDef.addSac = { types: ['artifact', 'creature'] };
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n').slice(1).join(' '),
        [
          graveyardTarget(
            'a creature or Spacecraft card with mana value 5 or less in your graveyard',
            found => (found.types.includes('creature') || found.subtypes.includes('Spacecraft')) && found.mv <= 5,
          ),
        ],
        { op: 'reanimate', t: 0 },
        lander,
      ),
    );
  });
  card('Sothera, the Supervoid', cardDef => {
    // The cards each Sothera has exiled, kept apart from the permanent so they are still known once it is gone.
    const taken = new WeakMap<object, Map<string, any[]>>();
    const takenBy = (game: G, id: string) => {
      if (!taken.has(game)) {
        taken.set(game, new Map());
      }
      const all = taken.get(game)!;
      if (!all.has(id)) {
        all.set(id, []);
      }
      return all.get(id)!;
    };
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          game.pickPerms(
            opp,
            'Choose a creature you control to exile.',
            creatures(game, opp),
            1,
            1,
            ([gone]: any[]) => {
              if (!gone) {
                return;
              }
              game.leave(gone, 'exile');
              // The card as the object it became in exile, so one that left exile and came back is not "exiled with
              // it" any more (CR 400.7).
              const ref = !gone.token && ctx.source ? game.ref(gone.card) : undefined;
              if (ref?.zone === 'exile') {
                takenBy(game, ctx.source).push(ref);
              }
            },
          );
        }),
      ),
      (_game, self, event) => event.perm.ctrl === self.ctrl,
    );
    const empty = (game: G) => [0, 1].some(i => !creatures(game, i).length);
    endStepIf(
      cardDef,
      empty,
      [],
      fn((game, ctx) => {
        const source = game.perm(ctx.source);
        if (source) {
          game.sacrifice(source);
        }
        const held = takenBy(game, ctx.source ?? '')
          .filter((ref: any) => game.same(ref) && def(ref.card.name).types.includes('creature'))
          .map((ref: any) => ref.card);
        game.pickCards(
          ctx.ctrl,
          'Put a creature card exiled with it onto the battlefield under your control with two additional +1/+1 counters.',
          held,
          1,
          1,
          ([body]: any[]) => {
            if (body && game.take(body)) {
              game.enter(body, ctx.ctrl, { counters: { '+1/+1': 2 } });
            }
          },
        );
      }),
    );
  });
  card('Susurian Voidborn', cardDef =>
    when(
      cardDef,
      'leaves',
      scripted(rest(row(cardDef, 'dies'))),
      (game, self, event) =>
        event.to === 'graveyard' &&
        event.perm.ctrl === self.ctrl &&
        (event.perm === self || isType(game, event.perm, 'creature', 'artifact')),
    ),
  );
  card('Temporal Intervention', cardDef => {
    hooks(cardDef).less = game => (voidActive(game) ? 2 : 0);
  });
  card('Tragic Trajectory', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = voidActive(game) ? -10 : -2;
        if (permanent) {
          eot(permanent, { p: n, t: n });
        }
      }),
    ),
  );
  card('Voidforged Titan', cardDef => voidEnd(cardDef, [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }));
  card('Vote Out', cardDef => flag(cardDef, 'convoke'));
  card('Zero Point Ballad', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const x = ctx.x ?? 0;
        const doomed = game.battlefield.filter(
          (permanent: any) => game.isCreature(permanent) && game.toughness(permanent) <= x,
        );
        game.destroyAll(doomed);
        game.life(ctx.ctrl, -x);
        if (x < 6) {
          return;
        }
        const dead = doomed
          .filter(
            (permanent: any) =>
              !permanent.token && game.players[permanent.card.owner].graveyard.includes(permanent.card),
          )
          .map((permanent: any) => permanent.card)
          .filter((body: any) => def(body.name).types.includes('creature'));
        game.pickCards(
          ctx.ctrl,
          'Return a creature card put into a graveyard this way to the battlefield under your control.',
          dead,
          1,
          1,
          ([body]: any[]) => {
            if (body && game.take(body)) {
              game.enter(body, ctx.ctrl);
            }
          },
        );
      }),
    ),
  );
  // ------------------------------------------------------------------ red

  // A permanent, or what it was as it last existed if it has left the battlefield (CR 608.2h), and its power then.
  const seen = (game: G, id: string | null | undefined) => game.perm(id) ?? game.lki(id);
  const powerOf = (game: G, source: any) => (source.lki ? source.power : game.power(source));
  // Damage to "any target": a player, or a permanent that is still there, from a permanent or its last known self.
  const strike = (game: G, id: string | null | undefined, n: number, source: any) => {
    const player = id?.match(/^P([01])$/);
    const kws = source.lki ? source.kws : game.kws(source);
    if (player) {
      game.damagePlayer(+player[1], n, kws, source.ctrl, source);
    } else if (game.perm(id)) {
      game.damagePerm(game.perm(id), n, kws, source.ctrl, source);
    }
  };
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));

  card('Cut Propulsion', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const kws = game.kws(permanent);
        game.damagePerm(permanent, game.power(permanent) * (kws.has('flying') ? 2 : 1), kws, permanent.ctrl, permanent);
      }),
    ),
  );
  card('Drill Too Deep', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        first,
        [
          pickOf(
            'a Spacecraft or Planet you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && sub(game, permanent, 'Spacecraft', 'Planet'),
          ),
        ],
        { op: 'counters', kind: 'charge', n: 5, t: 0 },
      ),
      scripted(second),
    );
  });
  card('Frontline War-Rager', cardDef => endStepIf(cardDef, twoTapped, [], { op: 'counters', n: 1, t: 'self' }));
  card('Full Bore', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: 3, t: 2, kws: wasWarped(permanent) ? ['trample', 'haste'] : [] });
        }
      }),
    ),
  );
  card('Invasive Maneuvers', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const fleet = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Spacecraft')).length > 0;
        game.exec({ op: 'damage', t: 0, n: fleet ? 5 : 3 }, ctx);
      }),
    ),
  );
  card('Kav Landseeker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          createNamed(game, ctx.ctrl, LANDER, {
            // The sacrifice waits for the end step of its controller's next turn, so it is set up once this turn is over.
            afterEntering: (token: any) =>
              game.atCleanup.push(() =>
                game.later(
                  ctx.ctrl,
                  ctx.name,
                  'Sacrifice the Lander token it created.',
                  () => {
                    if (game.here(token) && token.ctrl === ctx.ctrl) {
                      game.sacrifice(token);
                    }
                  },
                  ctx.ctrl,
                ),
              ),
          });
        }),
      ),
    ),
  );
  card('Kavaron Skywarden', cardDef => voidEnd(cardDef, [], { op: 'counters', n: 1, t: 'self' }));
  card('Lithobraking', cardDef =>
    whole(
      cardDef,
      [],
      lander,
      fn((game, ctx) =>
        game.pickPerms(
          ctx.ctrl,
          'You may sacrifice an artifact.',
          mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'artifact') && game.canSacrifice(permanent)),
          0,
          1,
          ([gone]: any[]) => {
            if (!gone || !game.sacrifice(gone)) {
              return;
            }
            reflex(
              game,
              ctx,
              makeMode(
                clean(cardDef).slice(clean(cardDef).indexOf('When you do')),
                [],
                fn((sameGame, later) => {
                  for (const permanent of sameGame.battlefield.filter((each: any) => sameGame.isCreature(each))) {
                    sameGame.damagePerm(permanent, 2, later.kws, later.ctrl, sameGame.dealer(later));
                  }
                }),
              ),
            );
          },
        ),
      ),
    ),
  );
  card('Memorial Team Leader', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: 1 },
    ),
  );
  card('Memorial Vault', cardDef => {
    const line = row(cardDef);
    const others = (game: G, permanent: any, ctrl: number) =>
      mine(game, ctrl, other => other !== permanent && game.hasType(other, 'artifact') && game.canSacrifice(other));
    ability(
      cardDef,
      line,
      {
        tap: true,
        extra: {
          can: (game, permanent, ctrl) => others(game, permanent, ctrl).length > 0,
          pay: (game, permanent, ctrl, paid, next) =>
            game.pickPerms(
              ctrl,
              'Choose another artifact to sacrifice.',
              others(game, permanent, ctrl),
              1,
              1,
              ([gone]: any[]) => {
                Object.assign(paid, { mv: game.defOf(gone).mv });
                game.leave(gone, 'graveyard');
                next();
              },
            ),
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.exec({ op: 'impulse', n: 1 + (ctx.paid?.mv ?? 0), until: 'turn' }, ctx)),
      ),
    );
  });
  card('Nova Hellkite');
  card('Orbital Plunge', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const lethal = Math.max(0, game.toughness(permanent) - permanent.damage);
        const before = permanent.damage;
        game.damagePerm(permanent, 6, ctx.kws, ctx.ctrl, game.dealer(ctx));
        if (permanent.damage - before > lethal) {
          createNamed(game, ctx.ctrl, LANDER);
        }
      }),
    ),
  );
  card('Oreplate Pangolin', cardDef =>
    when(
      cardDef,
      'enters',
      { ...scripted(rest(row(cardDef))), text: row(cardDef) },
      (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    ),
  );
  card('Pain for All', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          {
            zone: 'any',
            desc: 'any target other than the enchanted creature',
            pick: (game, ctrl, source) =>
              game.candidates({ zone: 'any' }, ctrl, source).filter((id: string) => id !== game.perm(source)?.attached),
          },
        ],
        fn((game, ctx) => {
          // The creature the Aura enchanted as it last existed, even if the Aura or the creature has left since.
          const host = seen(game, seen(game, ctx.source)?.attached);
          if (host) {
            strike(game, ctx.targets[0], powerOf(game, host), host);
          }
        }),
      ),
    );
    when(
      cardDef,
      'damaged',
      makeMode(
        row(cardDef, 'is dealt damage'),
        [],
        fn((game, ctx) => {
          // The creature is the source of the damage, even if it has since left the battlefield.
          const host = seen(game, ctx.ev.perm.id) ?? ctx.ev.perm;
          strike(game, `P${1 - ctx.ctrl}`, ctx.ev.n, host);
        }),
      ),
      (_game, self, event) => event.perm.id === self.attached,
    );
  });
  card('Plasma Bolt', cardDef =>
    whole(
      cardDef,
      [{ zone: 'any' }],
      fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: voidActive(game) ? 3 : 2 }, ctx)),
    ),
  );
  card('Red Tiger Mechan');
  card('Roving Actuator', cardDef =>
    when(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          graveyardTarget(
            'an instant or sorcery card with mana value 2 or less in your graveyard',
            found => (found.types.includes('instant') || found.types.includes('sorcery')) && found.mv <= 2,
            true,
            true,
          ),
        ],
        guarded(
          game => voidActive(game),
          fn((game, ctx) => {
            const found = game.gyCard(ctx.targets[0]);
            if (!found) {
              return;
            }
            game.exec({ op: 'exileCard', t: 0 }, ctx);
            game.may(ctx.ctrl, `Cast a copy of ${found.name} without paying its mana cost?`, () =>
              game.castFree(ctx.ctrl, game.newCard(found.name, ctx.ctrl), { copy: true }),
            );
          }),
        ),
      ),
      (game, self, event) => event.perm === self && voidActive(game),
    ),
  );
  card('Ruinous Rampage', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      scripted(first),
      makeMode(
        second,
        [],
        fn(game =>
          game.leaveAll(
            game.battlefield
              .filter((each: any) => game.hasType(each, 'artifact') && game.defOf(each).mv <= 3)
              .map((perm: any) => ({ perm, to: 'exile' })),
          ),
        ),
      ),
    );
  });
  card('Rust Harvester', cardDef => {
    const line = row(cardDef, 'Exile an artifact card');
    const scrap = (game: G, ctrl: number) =>
      game.players[ctrl].graveyard.filter((held: any) => def(held.name).types.includes('artifact'));
    ability(
      cardDef,
      line,
      {
        mana: '{2}',
        tap: true,
        extra: {
          can: (game, _permanent, ctrl) => scrap(game, ctrl).length > 0,
          pay: (game, _permanent, ctrl, _paid, next) =>
            game.pickCards(
              ctrl,
              'Choose an artifact card in your graveyard to exile.',
              scrap(game, ctrl),
              1,
              1,
              ([gone]: any[]) => {
                game.move(gone, 'exile');
                next();
              },
            ),
        },
      },
      makeMode(
        after(line),
        [{ zone: 'any' }],
        { op: 'counters', n: 1, t: 'self' },
        fn((game, ctx) => {
          const source = seen(game, ctx.source);
          if (source) {
            strike(game, ctx.targets[0], powerOf(game, source), source);
          }
        }),
      ),
    );
  });
  card('Systems Override', cardDef =>
    whole(
      cardDef,
      [pickOf('an artifact or creature', (game, permanent) => isType(game, permanent, 'artifact', 'creature'))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.gainControl(permanent, ctx.ctrl, true);
        game.untap(permanent);
        eot(permanent, { kws: ['haste'] });
        if (!sub(game, permanent, 'Spacecraft')) {
          return;
        }
        game.putCounters(permanent, 'charge', 10);
        game.later(ctx.ctrl, ctx.name, `Remove ten charge counters from ${game.label(permanent)}.`, () => {
          if (game.here(permanent)) {
            permanent.counters.charge = Math.max(0, charge(permanent) - 10);
          }
        });
      }),
    ),
  );
  card('Terminal Velocity', cardDef => {
    const [, leaving, , ending] = clean(cardDef).split('"');
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        game.pickCards(
          ctx.ctrl,
          'You may put an artifact or creature card from your hand onto the battlefield.',
          game.players[ctx.ctrl].hand.filter(
            (held: any) => def(held.name).types.includes('artifact') || def(held.name).types.includes('creature'),
          ),
          0,
          1,
          ([picked]: any[]) => {
            if (!picked) {
              return;
            }
            putOnto(game, ctx.ctrl, picked, {}, permanent => {
              // ponytail: the three abilities it gains are kept as the engine's own hooks on this one permanent.
              // They do not go away if it later loses its abilities; give Perm a list of granted triggers for that.
              const { name } = game.defOf(permanent);
              permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: ['haste'] }];
              (permanent.onLeave ??= []).push(() => {
                const kws = game.kws(permanent);
                const n = game.defOf(permanent).mv;
                game.stackFnLater(permanent.ctrl, name, leaving, () => {
                  for (const other of game.battlefield.filter((each: any) => game.isCreature(each))) {
                    game.damagePerm(other, n, kws, permanent.ctrl, game.lki(permanent.id));
                  }
                });
              });
              game.later(
                permanent.ctrl,
                name,
                ending,
                () => {
                  if (game.here(permanent)) {
                    game.sacrifice(permanent);
                  }
                },
                permanent.ctrl,
              );
            });
          },
        ),
      ),
    );
  });
  card('Terrapact Intimidator', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => {
          const opp = ctx.targets[0]?.match(/^P([01])$/);
          if (!opp) {
            return;
          }
          game.may(
            +opp[1],
            `Have ${game.pname(ctx.ctrl)} create two Lander tokens? Otherwise ${ctx.name} gets two +1/+1 counters.`,
            () => game.exec({ ...lander, n: 2 }, ctx),
            () => {
              const source = game.perm(ctx.source);
              if (source) {
                game.putCounters(source, '+1/+1', 2);
              }
            },
          );
        }),
      ),
    ),
  );
  card('Territorial Bruntar', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'Landfall'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const exiled: any[] = [];
          while (player.library.length) {
            const [top] = player.library.splice(0, 1);
            player.exile.push(top);
            exiled.push(top);
            if (!def(top.name).types.includes('land')) {
              game.grant(top, { by: ctx.ctrl, zone: 'exile', until: game.turn, spellOnly: true });
              break;
            }
          }
          game.event(`${player.name} exiles ${names(exiled)} from the top of their library.`);
        }),
      ),
    ),
  );
  card('Vaultguard Trooper', cardDef =>
    endStepIf(
      cardDef,
      twoTapped,
      [],
      fn((game, ctx) =>
        game.may(ctx.ctrl, 'Discard your hand? If you do, draw two cards.', () => {
          game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
          game.draw(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  card('Warmaker Gunship', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) =>
          game.exec(
            { op: 'damage', t: 0, n: mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'artifact')).length },
            ctx,
          ),
        ),
      ),
    ),
  );
  card('Weapons Manufacturing', cardDef => {
    const text = row(cardDef).split('"')[1];
    const munitions = namedToken('Munitions', {
      types: ['artifact'],
      typeLine: 'Token Artifact',
      text,
      triggers: [
        {
          on: 'leaves',
          when: (_game, self, event) => event.perm === self,
          modes: [makeMode(text, [{ zone: 'any' }], { op: 'damage', t: 0, n: 2 })],
        },
      ],
    });
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, munitions)),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && !event.perm.token && game.hasType(event.perm, 'artifact'),
    );
  });
  card('Weftstalker Ardent', cardDef =>
    when(
      cardDef,
      'enters',
      scripted(rest(row(cardDef, 'enters'))),
      (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && isType(game, event.perm, 'creature', 'artifact'),
    ),
  );
  // ------------------------------------------------------------------ green

  // How many lands entered the battlefield under this player's control this turn, including any that have left
  // since. The game keeps no such count, so this reads the turn's log, where the engine records every arrival.
  const landsEntered = (game: G, ctrl: number) => {
    const arrival = /^(.+) \(p\d+\) enters the battlefield under (.+)'s control\.$/;
    let n = 0;
    for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn; i -= 1) {
      const found = game.log[i].kind === 'event' && game.log[i].text.match(arrival);
      if (found && found[2] === game.pname(ctrl) && def(found[1])?.types.includes('land')) {
        n += 1;
      }
    }
    return n;
  };
  const landfall = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    trig(cardDef, 'landfall', makeMode(row(cardDef, 'Landfall'), targets, ...effects));

  card('Bioengineered Future', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters, create'), [], lander));
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl === source.ctrl && game.isCreature(permanent)) {
        game.putCounters(permanent, '+1/+1', landsEntered(game, source.ctrl));
      }
    };
  });
  card('Biosynthic Burst', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      { op: 'counters', n: 1, t: 0 },
      { op: 'pump', t: 0, p: 0, tt: 0, kws: ['reach', 'trample', 'indestructible'] },
      { op: 'untap', t: 0 },
    ),
  );
  card('Broodguard Elite', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves'),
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
      (_game, self, event) => event.perm === self,
    ),
  );
  card('Diplomatic Relations', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      { op: 'pump', t: 0, p: 1, tt: 0, kws: ['vigilance'] },
      fn((game, ctx) => {
        const [friend, foe] = ctx.targets.map((id: string | null) => game.perm(id));
        if (friend && foe) {
          game.damagePerm(foe, game.power(friend), game.kws(friend), friend.ctrl, friend);
        }
      }),
    ),
  );
  card('Drix Fatemaker', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        permanent.counters['+1/+1'] > 0 && { kws: ['trample'] },
    ),
  );
  card('Edge Rover', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn(game => {
          for (const i of [0, 1]) {
            createNamed(game, i, LANDER);
          }
        }),
      ),
    ),
  );
  card('Eusocial Engineering');
  card('Fungal Colossus', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      new Set(game.lands(playerIndex).map((land: any) => game.defOf(land).name)).size;
  });
  card('Galactic Wayfarer', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], lander)));
  card('Germinating Wurm');
  card('Glacier Godmaw', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters, create'), [], lander));
    landfall(cardDef, [], { op: 'pump', team: true, p: 1, tt: 1, kws: ['vigilance', 'haste'] });
  });
  card('Harmonious Grovestrider', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = game.lands(permanent.ctrl).length;
      return [n, n];
    };
  });
  card('Icetill Explorer', cardDef => {
    flag(cardDef, 'extraLand');
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      return graveyard
        .filter((held: any) => def(held.name).types.includes('land'))
        .map((held: any) => ({ c: held, zone: graveyard, landOnly: true }));
    };
  });
  card('Larval Scoutlander', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a land or Lander. If you do, search your library for up to two basic land cards.',
            mine(
              game,
              ctx.ctrl,
              permanent =>
                (game.hasType(permanent, 'land') || sub(game, permanent, 'Lander')) && game.canSacrifice(permanent),
            ),
            0,
            1,
            ([gone]: any[]) => {
              if (!gone || !game.sacrifice(gone)) {
                return;
              }
              search(
                game,
                ctx.ctrl,
                'basic land cards',
                found => found.basic && found.types.includes('land'),
                found => game.enter(found, ctx.ctrl, { tapped: true }),
                2,
              );
            },
          ),
        ),
      ),
    ),
  );
  card('Lashwhip Predator', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (creatures(game, 1 - playerIndex).length >= 3 ? 2 : 0);
  });
  card('Loading Zone', cardDef => {
    hooks(cardDef).counters = (game, source, permanent, _kind, n) =>
      permanent.ctrl === source.ctrl && (game.isCreature(permanent) || sub(game, permanent, 'Spacecraft', 'Planet'))
        ? n * 2
        : n;
  });
  card('Meltstrider Eulogist', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(row(cardDef, 'dies'), [], { op: 'draw', n: 1 }),
      (_game, self, event) => event.perm.ctrl === self.ctrl && event.perm.counters['+1/+1'] > 0,
    ),
  );
  card("Meltstrider's Gear", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'enters'), [battlefield('creature you control')], { op: 'attach', t: 0 }),
    ),
  );
  card('Mightform Harmonizer', cardDef =>
    landfall(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: game.power(permanent) });
        }
      }),
    ),
  );
  card('Pull Through the Weft', cardDef => {
    const spare = graveyardTarget(
      'a nonland permanent card in your graveyard',
      found => isPermanent(found) && !found.types.includes('land'),
      true,
      true,
    );
    const land = graveyardTarget('a land card in your graveyard', found => found.types.includes('land'), true, true);
    whole(
      cardDef,
      [spare, spare, land, land],
      { op: 'raise', t: 0 },
      { op: 'raise', t: 1 },
      { op: 'reanimate', ts: [2, 3], tapped: true },
    );
    distinct(cardDef);
  });
  card("Sami's Curiosity", cardDef => whole(cardDef, [], { op: 'life', n: 2 }, lander));
  card('Seedship Agrarian', cardDef => trig(cardDef, 'tapped', makeMode(row(cardDef, 'becomes tapped'), [], lander)));
  card('Seedship Impact', cardDef =>
    whole(
      cardDef,
      [pickOf('an artifact or enchantment', (game, permanent) => isType(game, permanent, 'artifact', 'enchantment'))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const small = game.defOf(permanent).mv <= 2;
        game.destroy(permanent);
        if (small) {
          createNamed(game, ctx.ctrl, LANDER);
        }
      }),
    ),
  );
  card('Skystinger', cardDef =>
    when(
      cardDef,
      'blocks',
      makeMode(row(cardDef, 'blocks'), [], { op: 'pump', t: 'self', p: 5, tt: 0, kws: [] }),
      (game, self, event) =>
        event.perm === self &&
        game.combat.attackers.some(
          (attack: any) => attack.blockers.includes(self.id) && game.kws(game.perm(attack.id)).has('flying'),
        ),
    ),
  );
  card('Sledge-Class Seedship', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a creature card from your hand onto the battlefield.',
            game.players[ctx.ctrl].hand.filter((held: any) => def(held.name).types.includes('creature')),
            0,
            1,
            ([picked]: any[]) => {
              if (picked) {
                putOnto(game, ctx.ctrl, picked);
              }
            },
          ),
        ),
      ),
    ),
  );
  // ------------------------------------------------------------------ multicolor, artifacts and lands

  const multicolored = (game: G, ctrl: number) =>
    mine(game, ctrl, permanent => game.defOf(permanent).colors.length > 1).length;
  const playerOf = (id?: string | null) => (id?.match(/^P([01])$/) ? +id[1] : undefined);
  // A Planet stations but never becomes a creature; its last ability works once it has this many charge counters.
  const planet = (cardDef: CardDef, needed: number) => {
    cardDef.station = { at: needed, kws: [], never: true };
    const line = row(cardDef, `${needed}+ | `).replace(/^\d+\+ \| /, '');
    return {
      line,
      only: (_game: G, permanent: any) =>
        charge(permanent) >= needed ? null : `This ability needs ${needed} or more charge counters on the Planet.`,
    };
  };

  card('Alpharael, Dreaming Acolyte', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        { op: 'draw', n: 2 },
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Discard an artifact card, or choose nothing and discard two cards.',
            game.players[ctx.ctrl].hand.filter((held: any) => def(held.name).types.includes('artifact')),
            0,
            1,
            ([gone]: any[]) => {
              if (gone) {
                game.discardCards(ctx.ctrl, [gone]);
              } else {
                game.discard(ctx.ctrl, 2);
              }
            },
          ),
        ),
      ),
    ),
  );
  // The compiler reads its {8} ability.
  card('Biomechan Engineer', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], lander)));
  card('Cosmogoyf', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = game.players[permanent.ctrl].exile.filter((held: any) => held.owner === permanent.ctrl).length;
      return [n, n + 1];
    };
  });
  card('Genemorph Imago', cardDef =>
    landfall(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = game.lands(ctx.ctrl).length >= 6 ? 6 : 3;
        if (permanent) {
          eot(permanent, { base: [n, n] });
        }
      }),
    ),
  );
  card('Haliya, Ascendant Cadet', cardDef => {
    const grow = makeMode(row(cardDef, 'enters or attacks'), [battlefield('creature you control')], {
      op: 'counters',
      n: 1,
      t: 0,
    });
    trig(cardDef, 'etb', grow);
    trig(cardDef, 'attacks', grow);
    when(
      cardDef,
      'combatDamage',
      makeMode(row(cardDef, 'combat damage'), [], { op: 'draw', n: 1 }),
      (game, self, event) =>
        event.perm?.ctrl === self.ctrl && event.perm.counters['+1/+1'] > 0 && !waiting(game, self, 'combatDamage'),
    );
  });
  card('Infinite Guideline Station', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const n = multicolored(game, ctx.ctrl);
          if (n) {
            game.exec({ ...robot, n, tapped: true }, ctx);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, multicolored(game, ctx.ctrl))),
      ),
    );
  });
  card('Interceptor Mechan', cardDef => voidEnd(cardDef, [], { op: 'counters', n: 1, t: 'self' }));
  card("Mm'menon, Uthros Exile", cardDef =>
    when(
      cardDef,
      'enters',
      { ...scripted(rest(row(cardDef, 'enters'))), text: row(cardDef, 'enters') },
      (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    ),
  );
  card('Mutinous Massacre', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        game.choose(
          ctx.ctrl,
          'Choose odd or even.',
          [
            { id: 'odd', label: 'Odd' },
            { id: 'even', label: 'Even' },
          ],
          1,
          1,
          ([quality]: string[]) => {
            game.event(`${game.pname(ctx.ctrl)} chooses ${quality}.`);
            const all = () => game.battlefield.filter((permanent: any) => game.isCreature(permanent));
            game.destroyAll(
              all().filter((permanent: any) => (game.defOf(permanent).mv % 2 === 1) === (quality === 'odd')),
            );
            for (const permanent of all()) {
              game.gainControl(permanent, ctx.ctrl, true);
              game.untap(permanent);
              eot(permanent, { kws: ['haste'] });
            }
          },
        ),
      ),
    ),
  );
  card("Sami, Ship's Engineer", cardDef => endStepIf(cardDef, twoTapped, [], { ...robot, tapped: true }));
  card('Sami, Wildcat Captain', cardDef => {
    // Affinity for artifacts: each of its controller's spells costs {1} less for each artifact they control.
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl
        ? -mine(game, playerIndex, permanent => game.hasType(permanent, 'artifact')).length
        : 0;
  });
  card('Singularity Rupture', cardDef => {
    const who: TargetSpec = { zone: 'player', optional: true };
    whole(
      cardDef,
      [who, who],
      fn((game, ctx) => {
        game.destroyAll(game.battlefield.filter((each: any) => game.isCreature(each)));
        for (const id of new Set(ctx.targets.filter(Boolean))) {
          const i = playerOf(id as string)!;
          mill(game, i, Math.floor(game.players[i].library.length / 2));
        }
      }),
    );
    distinct(cardDef);
  });
  card('Space-Time Anomaly', cardDef =>
    whole(
      cardDef,
      [{ zone: 'player' }],
      fn((game, ctx) => {
        const i = playerOf(ctx.targets[0]);
        if (i !== undefined) {
          mill(game, i, Math.max(0, game.players[ctx.ctrl].life));
        }
      }),
    ),
  );
  card('Syr Vondam, Sunstar Exemplar', cardDef => {
    const gone = (event: any) => event.to === 'graveyard' || event.to === 'exile';
    when(
      cardDef,
      'leaves',
      {
        ...scripted(rest(row(cardDef, 'another creature')).replace(' and you gain', '. You gain')),
        text: row(cardDef, 'another creature'),
      },
      (game, self, event) =>
        gone(event) && event.perm !== self && event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    );
    when(
      cardDef,
      'leaves',
      { ...scripted(rest(row(cardDef, 'power is 4'))), text: row(cardDef, 'power is 4') },
      // Its power as it last existed, with the anthems of permanents that left with it (CR 603.10a).
      (game, self, event) => gone(event) && event.perm === self && (event.lki?.power ?? game.power(self)) >= 4,
    );
  });
  card('Syr Vondam, the Lucent', cardDef => {
    const rally = makeMode(
      row(cardDef, 'enters or attacks'),
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          if (permanent.id !== ctx.source) {
            eot(permanent, { p: 1, kws: ['deathtouch'] });
          }
        }
      }),
    );
    trig(cardDef, 'etb', rally);
    trig(cardDef, 'attacks', rally);
  });
  card('Tannuk, Memorial Ensign', cardDef =>
    landfall(
      cardDef,
      [],
      { op: 'damage', each: 'opp', n: 1 },
      fn((game, ctx) => {
        const key = `resolved:${ctx.source}`;
        game.bump(ctx.ctrl, key);
        if (game.players[ctx.ctrl].stats[key] === 2) {
          game.draw(ctx.ctrl, 1);
        }
      }),
    ),
  );
  card('Bygone Colossus');
  card('Chrome Companion', cardDef => {
    const line = row(cardDef, '{2}, {T}');
    ability(
      cardDef,
      line,
      { mana: '{2}', tap: true },
      makeMode(
        after(line),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const found = game.gyCard(ctx.targets[0]);
          if (!found) {
            return;
          }
          game.move(found, 'bottom');
          game.event(`${found.name} is put on the bottom of its owner's library.`);
        }),
      ),
    );
  });
  card('Dauntless Scrapbot', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const opp = game.players[1 - ctx.ctrl];
          opp.exile.push(...opp.graveyard.splice(0));
          game.event(`${opp.name}'s graveyard is exiled.`);
        }),
        lander,
      ),
    ),
  );
  card('Dawnsire, Sunstar Dreadnought', cardDef =>
    when(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever you attack').replace(/^\d+\+ \| /, ''),
        [
          pickOf(
            'a creature or planeswalker',
            (game, permanent) => isType(game, permanent, 'creature', 'planeswalker'),
            true,
          ),
        ],
        { op: 'damage', t: 0, n: 100 },
      ),
      (_game, self, event) => event.player === self.ctrl && charge(self) >= 10,
    ),
  );
  card('Extinguisher Battleship', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          pickOf(
            'a noncreature permanent',
            (game, permanent) => game.hasType(permanent, 'permanent') && !game.isCreature(permanent),
          ),
        ],
        { op: 'destroy', t: 0 },
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
            game.damagePerm(permanent, 4, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  card('Nutrient Block', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(row(cardDef, 'graveyard from the battlefield'), [], { op: 'draw', n: 1 }),
      (_game, self, event) => event.perm === self && event.to === 'graveyard',
    ),
  );
  card('Survey Mechan', cardDef => {
    // The price falls by one for each differently named land, so there is one copy of the ability for each price
    // and only the copy for the current price can be activated.
    const line = row(cardDef, '{10}');
    const named = (game: G, ctrl: number) =>
      Math.min(10, new Set(game.lands(ctrl).map((land: any) => game.defOf(land).name)).size);
    const mode = makeMode(
      after(line),
      [{ zone: 'any' }, { zone: 'player' }],
      { op: 'damage', t: 0, n: 3 },
      {
        op: 'draw',
        t: 1,
        n: 3,
      },
      { op: 'life', t: 1, n: 3 },
    );
    for (let less = 0; less <= 10; less += 1) {
      ability(cardDef, line, { mana: `{${10 - less}}`, sac: true }, mode, {
        only: (game, _permanent, ctrl) =>
          named(game, ctrl) === less ? null : `This ability costs {${10 - named(game, ctrl)}} right now.`,
      });
    }
  });
  card('Thrumming Hivepool', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Sliver')).length;
  });
  card('Command Bridge', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'sacrifice it unless'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.pickPerms(
            ctx.ctrl,
            `Tap an untapped permanent you control, or choose nothing and sacrifice ${ctx.name}.`,
            mine(game, ctx.ctrl, permanent => !permanent.tapped && game.hasType(permanent, 'permanent')),
            0,
            1,
            ([tapped]: any[]) => {
              if (tapped) {
                game.tap(tapped);
              } else {
                game.sacrifice(source);
              }
            },
          );
        }),
      ),
    ),
  );
  card('Kavaron, Memorial World', cardDef => {
    const { line, only } = planet(cardDef, 12);
    ability(
      cardDef,
      line,
      {
        mana: '{1}{R}',
        tap: true,
        extra: sacOne('a land', (game, permanent) => game.hasType(permanent, 'land')),
      },
      makeMode(after(line), [], robot, { op: 'pump', team: true, p: 1, tt: 0, kws: ['haste'] }),
      { only },
    );
  });
  card('Secluded Starforge', cardDef => {
    const line = row(cardDef, 'Tap X untapped artifacts');
    const idle = (game: G, ctrl: number) =>
      mine(game, ctrl, permanent => !permanent.tapped && game.hasType(permanent, 'artifact'));
    ability(
      cardDef,
      line,
      {
        mana: '{2}',
        tap: true,
        extra: {
          can: () => true,
          pay: (game, _permanent, ctrl, paid, next) => {
            const ready = idle(game, ctrl);
            game.choose(
              ctrl,
              'Choose any number of untapped artifacts you control to tap: X is how many you tap.',
              ready.map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
              0,
              ready.length,
              (ids: string[]) => {
                for (const id of ids) {
                  game.tap(game.perm(id));
                }
                Object.assign(paid, { x: ids.length });
                next();
              },
            );
          },
        },
      },
      makeMode(
        after(line),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: ctx.paid?.x ?? 0 });
          }
        }),
      ),
      { sorcery: true },
    );
    // The compiler reads its {5} ability.
  });
  card('Susur Secundi, Void Altar', cardDef => {
    const { line, only } = planet(cardDef, 12);
    const fodder = (game: G, ctrl: number) => creatures(game, ctrl).filter((each: any) => game.canSacrifice(each));
    ability(
      cardDef,
      line,
      {
        mana: '{1}{B}',
        tap: true,
        extra: {
          can: (game, _permanent, ctrl) => game.players[ctrl].life >= 2 && fodder(game, ctrl).length > 0,
          pay: (game, _permanent, ctrl, paid, next) => {
            game.life(ctrl, -2);
            game.pickPerms(ctrl, 'Choose a creature to sacrifice.', fodder(game, ctrl), 1, 1, ([gone]: any[]) => {
              if (gone) {
                Object.assign(paid, { power: game.power(gone) });
                game.leave(gone, 'graveyard');
              }
              next();
            });
          },
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, Math.max(0, ctx.paid?.power ?? 0))),
      ),
      { only, sorcery: true },
    );
  });
  card('Quantum Riddler', cardDef => {
    hooks(cardDef).draw = (game, source, playerIndex, n) =>
      playerIndex === source.ctrl && n >= 1 && game.players[playerIndex].hand.length <= 1 ? n + 1 : n;
  });
  card('Gene Pollinator', cardDef => {
    const line = row(cardDef, '{T}');
    ability(cardDef, line, { tap: true, extra: tapN(1, 'permanent', () => true) }, scripted(after(line)), {
      mana: true,
    });
  });
  card('Biotech Specialist', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], lander));
    // The sacrificed permanent is judged as it last existed on the battlefield.
    const sacrificed = cardDef.triggers.find(trigger => trigger.on === 'sacrificed')!;
    sacrificed.when = (_game, self, event) => event.player === self.ctrl && event.types.includes('artifact');
  });
  card('Frenzied Baloth', cardDef => {
    hooks(cardDef).noCounter = (game, source, item) =>
      item.ctrl === source.ctrl && !!item.card && game.spellDef(item).types.includes('creature');
    flag(cardDef, 'noPreventCombat');
  });

  // ------------------------------------------------------------------ cards finished on a later pass

  // The Drone token three cards make, with its wording taken from one of them.
  const droneText = def('Station Monitor').text.match(/"([^"]+)"/)![1];
  const DRONE = namedToken('Drone', {
    types: ['artifact', 'creature'],
    subtypes: ['Drone'],
    typeLine: 'Token Artifact Creature — Drone',
    power: 1,
    toughness: 1,
    keywords: ['flying'],
    text: droneText,
    h: {
      block: (game, source, attacker, blocker) =>
        blocker === source && !game.kws(attacker).has('flying')
          ? `${game.label(source)} can block only creatures with flying.`
          : null,
    },
  });
  const drone: Effect = { op: 'token', n: 1, token: DRONE, tapped: false, theirs: false };
  const artifactsOf = (game: G, ctrl: number) => mine(game, ctrl, permanent => game.hasType(permanent, 'artifact'));
  // A mana ability that adds as many mana of one colour as `count` says when it resolves.
  const manaFor = (color: string, count: (game: G, ctx: Ctx) => number) =>
    fn((game, ctx) => game.exec({ op: 'mana', out: Array.from({ length: count(game, ctx) }, () => [color]) }, ctx));
  // "The amount of mana spent to cast" a permanent, which leaves out the creatures tapped for convoke, since they are
  // tapped rather than mana being spent (CR 702.51a). A spell's `spent` counts them, so the card notes as it is cast
  // how many there were. While a spell has convoke, the engine offers every creature that helps pay for it only as a
  // convoke creature and never for its mana abilities, so they are the creatures among the permanents that paid.
  const convoked = new WeakMap<object, number>();
  const spentToCast = (cardDef: CardDef) => {
    hooks(cardDef).onCast = (game, item) => {
      const spellDef = game.spellDef(item);
      const convoke =
        spellDef.flags?.includes('convoke') ||
        [...game.holders('h:convoke')].some((source: any) =>
          game.defOf(source).h?.convoke?.(game, source, item.ctrl, spellDef),
        );
      const creaturesPaid = (item.manaFrom ?? []).filter((id: string) => {
        const permanent = game.perm(id);
        return permanent && game.isCreature(permanent);
      }).length;
      convoked.set(item.card, convoke ? creaturesPaid : 0);
    };
    return (permanent: any) =>
      permanent?.cast ? Math.max(0, manaSpent(permanent.cast.spent) - (convoked.get(permanent.card) ?? 0)) : 0;
  };
  // A line as printed, for a line that quotes the Drone token's ability: clean() would turn the token's reference to
  // itself into the name of the card that makes it.
  const printed = (cardDef: CardDef, has: string) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .split('\n')
      .find(line => line.includes(has))!;

  card('Astelli Reclaimer', cardDef => {
    // X is the mana spent to cast this creature, which is none when it was not cast.
    const spent = spentToCast(cardDef);
    const most = (game: G, source?: string, event?: any) => spent(event?.perm ?? game.perm(source));
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          {
            zone: 'gy',
            desc: 'a noncreature, nonland permanent card with mana value X or less in your graveyard',
            pick: (game, ctrl, source, event) =>
              game.players[ctrl].graveyard
                .filter((held: any) => {
                  const heldDef = def(held.name);
                  return (
                    isPermanent(heldDef) &&
                    !heldDef.types.includes('creature') &&
                    !isLand(heldDef) &&
                    heldDef.mv <= most(game, source, event)
                  );
                })
                .map((held: any) => held.id),
          },
        ],
        fn((game, ctx) => {
          const returned = cardIn(game, 'graveyard', ctx.targets[0]);
          if (returned) {
            putOnto(game, ctx.ctrl, returned);
          }
        }),
      ),
    );
  });
  card('Lightstall Inquisitor', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          const { hand } = game.players[opp];
          if (!hand.length) {
            return;
          }
          game.pickCards(opp, 'Choose a card from your hand to exile.', hand, 1, 1, ([exiled]: any[]) => {
            if (!exiled) {
              return;
            }
            game.move(exiled, 'exile');
            game.event(`${game.pname(opp)} exiles ${exiled.name} from their hand.`);
            game.grant(exiled, { by: opp, zone: 'exile', more: 1, tapped: true });
          });
        }),
      ),
    ),
  );
  card('Desculpting Blast', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const attacking = !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id);
          game.leave(permanent, 'hand');
          if (attacking) {
            game.exec(drone, ctx);
          }
        }),
      ),
    ),
  );
  card('Mechan Shieldmate', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        game.turnLog.entered.some((entry: any) => entry.player === source.ctrl && entry.types.includes('artifact')) && {
          kws: ["can attack as though it didn't have defender"],
        },
    ),
  );
  card("Mm'menon, the Right Hand", cardDef => {
    topOfLibrary(cardDef, top => top.types.includes('artifact'), { spellOnly: true });
    const notFromHand = (tags: string[]) =>
      tags.includes('spell') && !tags.includes('hand') && !tags.includes('from:hand');
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.hasType(permanent, 'artifact') && [{ colors: ['U'], only: notFromHand }];
  });
  card('Timeline Culler');
  withWarp(def('Timeline Culler'), '{B}');
  // Its warp cost is mana and 2 life, and it may be cast for that cost from the graveyard too.
  def('Timeline Culler (warp)').addCost = lifeCost(2);
  def('Timeline Culler').gyCast = { face: 'Timeline Culler (warp)' };
  card('Xu-Ifit, Osteoharmonist', cardDef => {
    const line = row(cardDef, '{T}');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [graveyardTarget('a creature card in your graveyard', held => held.types.includes('creature'))],
        fn((game, ctx) => {
          const returned = cardIn(game, 'graveyard', ctx.targets[0]);
          if (returned && game.take(returned)) {
            game.enter(returned, ctx.ctrl, { blank: true, perma: [{ add: ['Skeleton'] }] });
          }
        }),
      ),
      { sorcery: true },
    );
  });
  card('Devastating Onslaught', cardDef => {
    const later = clean(cardDef).match(/Sacrifice them[^.]*\./)![0];
    whole(
      cardDef,
      [battlefield('artifact or creature you control')],
      fn((game, ctx) => {
        const original = game.perm(ctx.targets[0]);
        if (!original) {
          return;
        }
        game.createTokens(ctx.ctrl, [{ copyOf: original, n: ctx.x ?? 0 }], (made: any[]) => {
          for (const token of made) {
            eot(token, { kws: ['haste'] });
          }
          if (!made.length) {
            return;
          }
          // Its controller sacrifices only the tokens still under their control.
          game.later(ctx.ctrl, cardDef.name, later, () => {
            for (const token of made) {
              if (game.here(token) && token.ctrl === ctx.ctrl) {
                game.sacrifice(token);
              }
            }
          });
        });
      }),
    );
  });
  card('Kavaron Harrier', cardDef => {
    const line = row(cardDef, 'attacks');
    const sacrifice = line.match(/Sacrifice that token[^.]*\./)![0];
    trig(
      cardDef,
      'attacks',
      makeMode(line, [], {
        op: 'ifDo',
        may: true,
        cost: { mana: parseCost('{2}') },
        after: makeMode(
          rest(line),
          [],
          { ...robot, tapped: true },
          fn((game, ctx) => {
            for (const token of ctx.made ?? []) {
              joinAttack(game, token);
              game.endOfCombat(ctx.ctrl, cardDef.name, sacrifice, () => {
                if (game.here(token) && token.ctrl === ctx.ctrl) {
                  game.sacrifice(token);
                }
              });
            }
          }),
        ),
        reflex: false,
        text: line,
      }),
    );
  });
  card('Possibility Technician', cardDef => {
    const kavu = (game: G, playerIndex: number) => mine(game, playerIndex, permanent => sub(game, permanent, 'Kavu'));
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const [top] = game.players[ctx.ctrl].library;
          if (!top) {
            return;
          }
          game.move(top, 'exile');
          game.event(`${game.pname(ctx.ctrl)} exiles ${top.name} from the top of their library.`);
          game.grant(top, {
            by: ctx.ctrl,
            zone: 'exile',
            while: (now: G, player: number) => kavu(now, player).length > 0,
          });
        }),
      ),
      (game, self, event) => event.perm === self || (event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Kavu')),
    );
  });
  card("Meltstrider's Resolve", cardDef => {
    cardDef.enchant = filterOf('creature you control');
    cardDef.attach = { p: 0, t: 2, kws: ["can't be blocked by more than one creature"] };
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          // An Aura that has left by now still says which creature it enchanted as it last existed (CR 608.2h).
          const enchanted = game.perm((game.perm(ctx.source) ?? ctx.ev?.perm)?.attached);
          const other = game.perm(ctx.targets[0]);
          if (!enchanted || !other) {
            return;
          }
          const [ownPower, otherPower] = [game.power(enchanted), game.power(other)];
          const [ownKeywords, otherKeywords] = [game.kws(enchanted), game.kws(other)];
          game.damagePerm(other, ownPower, ownKeywords, enchanted.ctrl, enchanted);
          game.damagePerm(enchanted, otherPower, otherKeywords, other.ctrl, other);
        }),
      ),
    );
  });
  // The turn each Terrasymbiosis last drew, by the permanent's id, so that a trigger resolving after it has left still
  // knows whether it has drawn this turn.
  const drewOn = new WeakMap<object, Map<string, number>>();
  card('Terrasymbiosis', cardDef =>
    when(
      cardDef,
      'countersPut',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          if (!drewOn.has(game)) {
            drewOn.set(game, new Map());
          }
          const drew = drewOn.get(game)!;
          if (drew.get(ctx.source) === game.turn) {
            return;
          }
          game.may(ctx.ctrl, `Draw ${ctx.ev.n} card(s)?`, () => {
            drew.set(ctx.source, game.turn);
            game.draw(ctx.ctrl, ctx.ev.n);
          });
        }),
      ),
      (game, self, event) =>
        event.by === self.ctrl &&
        event.kind === '+1/+1' &&
        event.n > 0 &&
        event.perm.ctrl === self.ctrl &&
        game.isCreature(event.perm),
    ),
  );
  card('Dyadrine, Synthesis Amalgam', cardDef => {
    const spentOn = spentToCast(cardDef);
    hooks(cardDef).entering = (game, permanent) => {
      const spent = spentOn(permanent);
      if (spent) {
        game.putCounters(permanent, '+1/+1', spent);
      }
    };
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever you attack'),
        [],
        fn((game, ctx) => {
          const ready = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.counters['+1/+1'] > 0);
          if (ready.length < 2) {
            return;
          }
          game.may(ctx.ctrl, 'Remove a +1/+1 counter from each of two creatures you control?', () =>
            game.pickPerms(ctx.ctrl, 'Choose two creatures you control.', ready, 2, 2, (picked: any[]) => {
              for (const permanent of picked) {
                permanent.counters['+1/+1'] -= 1;
              }
              game.draw(ctx.ctrl, 1);
              game.exec(robot, ctx);
            }),
          );
        }),
      ),
    );
  });
  card('Pinnacle Emissary', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(printed(cardDef, 'Whenever you cast'), [], drone),
      (_game, self, event) => event.player === self.ctrl && event.d.types.includes('artifact'),
    ),
  );
  card('Station Monitor', cardDef => secondSpell(cardDef, makeMode(printed(cardDef, 'Whenever'), [], drone)));
  card('Ragost, Deft Gastronaut', cardDef => {
    const given = row(cardDef, 'Foods').match(/"([^"]+)"/)![1];
    const food: Activated = {
      cost: { mana: parseCost('{2}'), tap: true, sac: true },
      modes: [makeMode(after(given), [], { op: 'life', n: 3 })],
      text: given,
    };
    const yourArtifact = (game: G, source: any, permanent: any) =>
      permanent.ctrl === source.ctrl && game.hasType(permanent, 'artifact');
    hooks(cardDef).types = (game, source, permanent) => yourArtifact(game, source, permanent) && { add: ['Food'] };
    boost(cardDef, (game, source, permanent) => yourArtifact(game, source, permanent) && { abilities: [food] });
    const gained = (game: G, ctrl: number) => (game.players[ctrl].stats.lifeGained ?? 0) > 0;
    when(
      cardDef,
      'endStep',
      makeMode(row(cardDef, 'end step'), [], guarded(gained, { op: 'untap', t: 'self' })),
      (game, self) => gained(game, self.ctrl),
    );
  });
  card('The Endstone', cardDef => {
    const line = row(cardDef, 'play a land');
    for (const on of ['landPlayed', 'cast']) {
      trig(cardDef, on, makeMode(line, [], { op: 'draw', n: 1 }));
    }
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          // Every player starts with 20 life, and half of that rounded up is 10 (CR 119.5).
          const player = game.players[ctx.ctrl];
          game.life(ctx.ctrl, Math.ceil(20 / 2) - player.life);
        }),
      ),
    );
  });
  card('The Eternity Elevator', cardDef => {
    cardDef.station = { at: 20, kws: [], never: true };
    const line = row(cardDef, '20+ | ').replace(/^\d+\+ \| /, '');
    ability(
      cardDef,
      line,
      { tap: true },
      ['W', 'U', 'B', 'R', 'G'].map(color => ({
        ...makeMode(
          after(line),
          [],
          manaFor(color, (game, ctx) => charge(game.perm(ctx.source) ?? { counters: {} })),
        ),
        name: `{${color}}`,
      })),
      {
        mana: true,
        only: (_game, permanent) =>
          charge(permanent) >= 20 ? null : 'This ability needs 20 or more charge counters on the Spacecraft.',
      },
    );
  });
  card('Thaumaton Torpedo', cardDef => {
    const line = row(cardDef, '{6}');
    const destroy = scripted(after(line).split('. ')[0].concat('.'));
    ability(cardDef, line, { mana: '{6}', tap: true, sac: true }, { ...destroy, text: after(line) });
    hooks(cardDef).abilityTax = (game, source, playerIndex, holder, activated) =>
      holder === source &&
      activated.text === line &&
      game.turnLog.attacks.some((attack: any) => attack.player === playerIndex && attack.types.includes('Spacecraft'))
        ? -3
        : 0;
  });
  card('Virulent Silencer', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => game.poison(ctx.ev.player, 2)),
      ),
      (game, self, event) =>
        typeof event.player === 'number' &&
        !!event.perm &&
        !event.perm.token &&
        event.perm.ctrl === self.ctrl &&
        game.hasType(event.perm, 'artifact') &&
        game.isCreature(event.perm),
    ),
  );
  card('Adagia, Windswept Bastion', cardDef => {
    const { line, only } = planet(cardDef, 12);
    ability(
      cardDef,
      line,
      { mana: '{3}{W}', tap: true },
      makeMode(
        after(line),
        [battlefield('artifact or enchantment you control')],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          game.copyToken(original, ctx.ctrl, { except: { legendary: true } });
        }),
      ),
      { only, sorcery: true },
    );
  });
  for (const [name, color, count] of [
    ['Evendo, Waking Haven', 'G', (game: G, ctx: Ctx) => creatures(game, ctx.ctrl).length],
    ['Uthros, Titanic Godcore', 'U', (game: G, ctx: Ctx) => artifactsOf(game, ctx.ctrl).length],
  ] as const) {
    card(name, cardDef => {
      const { line, only } = planet(cardDef, 12);
      ability(cardDef, line, { mana: `{${color}}`, tap: true }, makeMode(after(line), [], manaFor(color, count)), {
        only,
        mana: true,
      });
    });
  }

  // Compiled cards the compiler read wrongly, corrected here.
  // ------------------------------------------------------------------ mana for artifacts, and what paid for a spell

  card('Steelswarm Operator', cardDef => {
    cardDef.mana.push(
      { colors: ['U'], only: tags => tags.includes('spell') && tags.includes('artifact') },
      { colors: ['U'], amount: () => 2, only: tags => tags.includes('ability') && tags.includes('source:artifact') },
    );
  });
  card('Unravel', cardDef =>
    whole(
      cardDef,
      [{ zone: 'stack', filter: {} }],
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (!item) {
          return;
        }
        // The amount spent and the mana value are read before the spell leaves the stack.
        const short = item.kind === 'spell' && manaSpent(item.spent) < spellMv(item, game.spellDef(item));
        game.exec({ op: 'counter', t: 0 }, ctx);
        if (short) {
          game.draw(ctx.ctrl, 1);
        }
      }),
    ),
  );
  defineCard('Famished Worldsire', cardDef => {
    // Devour land 3: any number of its controller's lands are sacrificed as it enters, and it enters with three
    // +1/+1 counters for each.
    hooks(cardDef).asEnters = (game, ctrl, enter) => {
      const lands = game.lands(ctrl).filter((land: any) => game.canSacrifice(land));
      game.pickPerms(ctrl, 'Sacrifice any number of lands to devour.', lands, 0, lands.length, (eaten: any[]) => {
        const n = eaten.filter((land: any) => game.sacrifice(land)).length;
        enter(n ? { counters: { '+1/+1': 3 * n } } : {});
      });
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When ~ enters')),
        [],
        fn((game, ctx) => {
          // Its power as it last existed, if it has left (CR 608.2h).
          const self = game.perm(ctx.source);
          const power = self ? game.power(self) : (game.lki(ctx.source)?.power ?? 0);
          const { library } = game.players[ctx.ctrl];
          const top = library.slice(0, Math.max(0, power));
          const lands = top.filter((each: any) => def(each.name).types.includes('land'));
          game.pickCards(
            ctx.ctrl,
            'Put any number of land cards onto the battlefield tapped.',
            lands,
            0,
            lands.length,
            (cards: any[]) => {
              game.enterAll(
                cards
                  .filter((each: any) => game.take(each))
                  .map((each: any) => ({ card: each, ctrl: ctx.ctrl, tapped: true })),
              );
              game.shuffle(library);
              game.event(`${game.pname(ctx.ctrl)} shuffles their library.`);
            },
          );
        }),
      ),
    );
  });
  card('Weftwalking', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rest(row(cardDef, 'enters'))),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          player.library.push(...player.hand.splice(0), ...player.graveyard.splice(0));
          game.shuffle(player.library);
          game.event(`${player.name} shuffles their hand and graveyard into their library.`);
          game.draw(ctx.ctrl, 7);
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by !== undefined },
    );
    // Every player's first spell of their own turn may be cast without paying its mana cost, from hand or wherever
    // another permission lets them cast it; the ordinary cast stays listed beside the free one.
    // ponytail: a first spell an effect casts as it resolves (castFree) is not offered for free.
    hooks(cardDef).permitAll = (game, _source, playerIndex, others) => {
      if (game.active !== playerIndex || game.turnLog.cast.some((cast: any) => cast.player === playerIndex)) {
        return [];
      }
      const { hand } = game.players[playerIndex];
      return [
        ...hand
          .filter((held: any) => !isLand(def(held.name)))
          .map((held: any) => ({ c: held, zone: hand, free: true, spellOnly: true })),
        ...others
          .filter((held: any) => !held.landOnly && !held.free && !isLand(def(held.face ?? held.c.name)))
          .map((held: any) => ({ ...held, cost: undefined, free: true, spellOnly: true })),
      ];
    };
  });
  card('Exalted Sunborn', cardDef => moreTokens(cardDef, 2));
  // The first token event each turn may make copies of the enchanted permanent instead.
  card('Moonlit Meditation', cardDef => copiesInstead(cardDef, (game, source) => game.perm(source.attached)));

  // ------------------------------------------------------------------ warp given, and warped cards in exile

  defineCard('Tannuk, Steadfast Second', cardDef => {
    givesWarp(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && game.isCreature(permanent) && { kws: ['haste'] },
    );
    const [, cost] = row(cardDef, 'have warp').match(/have warp ((?:\{[^}]+\})+)/)!;
    hooks(cardDef).warp = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl &&
      (spellDef.types.includes('artifact') || (spellDef.types.includes('creature') && spellDef.colors.includes('R')))
        ? cost
        : undefined;
  });
  defineCard('Close Encounter', cardDef => {
    // The additional cost is a choice, remembered as what was chosen: a creature you control, or a warped creature
    // card you own in exile.
    const choices = (game: G, playerIndex: number) => [
      ...game.battlefield
        .filter((permanent: any) => permanent.ctrl === playerIndex && game.isCreature(permanent))
        .map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
      ...game.players[playerIndex].exile
        .filter((other: any) => def(other.name).types.includes('creature') && isWarpedInExile(game, other))
        .map((other: any) => ({ id: other.id, label: `${other.name} (warped, in exile)` })),
    ];
    cardDef.addCost = {
      can: (game, _holder, playerIndex) => choices(game, playerIndex).length > 0,
      pay: (game, _holder, playerIndex, paid, next) =>
        game.choose(
          playerIndex,
          rest(row(cardDef, 'additional cost')),
          choices(game, playerIndex),
          1,
          1,
          ([id]: string[]) => {
            const exiled = game.players[playerIndex].exile.find((other: any) => other.id === id);
            const permanent = game.perm(id);
            Object.assign(paid, { chosen: id, power: exiled ? (def(exiled.name).power ?? 0) : game.power(permanent) });
            next();
          },
        ),
    };
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'deals damage'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          const picked = game.perm(ctx.paid?.chosen);
          // A chosen creature that has left counts its power as it last existed; a chosen card, its power in exile.
          const power = picked ? game.power(picked) : (game.lki(ctx.paid?.chosen)?.power ?? ctx.paid?.power ?? 0);
          if (target && power > 0) {
            game.damagePerm(target, power, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ toughness for damage

  card('Tapestry Warden', cardDef => {
    // The engine's `toughnessDamage` flag is the first ability: its controller's creatures with toughness greater
    // than power assign combat damage equal to their toughness.
    flag(cardDef, 'toughnessDamage');
    hooks(cardDef).crews = (game, source, creature, _vehicle, kind) =>
      kind === 'station' && creature.ctrl === source.ctrl && game.toughness(creature) > game.power(creature)
        ? game.toughness(creature)
        : undefined;
  });

  // ------------------------------------------------------------------ control of another player

  card('The Dominion Bracelet', cardDef => {
    const line = row(cardDef, 'Equipped creature');
    const inner = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'));
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { p: 1, t: 1 });
    // ponytail: with two Bracelets on one creature either ability exiles the first, which costs the same.
    const worn = (game: G, permanent: any) =>
      game.battlefield.find((other: any) => other.attached === permanent.id && game.defOf(other).name === cardDef.name);
    GRANTED.set(cardDef.name, [
      {
        cost: {
          mana: parseCost('{15}'),
          less: 'selfPower',
          extra: {
            can: (game, permanent) => !!worn(game, permanent),
            pay: (game, permanent, _playerIndex, _paid, next) => {
              const bracelet = worn(game, permanent);
              if (bracelet) {
                game.leave(bracelet, 'exile');
              }
              next();
            },
          },
        },
        sorcery: true,
        text: inner,
        modes: [
          makeMode(
            after(inner),
            [OPP],
            fn((game, ctx) => {
              const them = playerOf(ctx.targets[0]);
              if (them !== undefined) {
                game.controlPlayer(ctx.ctrl, them);
              }
            }),
          ),
        ],
      },
    ]);
  });
}

export const eoe: SetPlugin = {
  code: 'eoe',
  name: 'Edge of Eternities',
  requires: ['standard'],
  data: false,
  mechanics: [faces, grantedAbilities, station, warp],
  cards: finishCards,
};
