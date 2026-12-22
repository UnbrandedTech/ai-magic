// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.

import type { Activated, CardDef, Effect, TargetSpec } from '../cards.ts';
import { def, parseCost, TOKENS } from '../cards.ts';
import { cycling } from '../mechanics/cycling.ts';
import { minus } from '../mechanics/minus.ts';
import { prepare } from '../mechanics/prepare.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  bearerAttacks,
  blankWhile,
  boost,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  effectsOf,
  eot,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hit,
  hooks,
  insteadTokens,
  isLand,
  isPermanent,
  lookAtHand,
  make,
  makeMode,
  millAndTake,
  mine,
  namedToken,
  names,
  OPP,
  oneColorMana,
  onStack,
  pairs,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  tapN,
  tokenFx,
  trig,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // ================================================================== Reality Fracture

  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const lineWith = (cardDef: CardDef, has: string) => cardDef.text.split('\n').find(line => line.includes(has)) ?? has;
  const playerOf = (ref?: string | null) => (ref?.match(/^P[01]$/) ? +ref[1] : undefined);
  const self = (cardDef: CardDef, apply: (game: G, source: any) => any) =>
    boost(cardDef, (game, source, permanent) => permanent === source && apply(game, source));
  const sub = (game: G, permanent: any, type: string) => game.subtypes(permanent).includes(type);
  const walkers = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => game.hasType(permanent, 'planeswalker'));
  const died = (game: G) => game.players[0].stats.died ?? 0;
  const scried = (game: G, playerIndex: number) => {
    game.bump(playerIndex, 'scried');
    game.emit('scry', { player: playerIndex });
  };
  // Asks each player in turn order, starting with `first`.
  const eachPlayer = (
    first: number,
    apply: (playerIndex: number, next: () => void) => void,
    done: () => void = () => {},
  ) => apply(first, () => apply(1 - first, done));
  const prepSpell = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
    cardDef.prep!.modes = [makeMode(cardDef.prep!.text, targets, ...effects)];
  };
  const greatest = (numbers: number[]) => Math.max(0, ...numbers);

  // ------------------------------------------------------------------ white

  defineCard('Enlightened Confidant', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineWith(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const card = me.library[0];
          scried(game, ctx.ctrl);
          if (!card) {
            return;
          }
          game.may(ctx.ctrl, `Surveil 1: you see ${card.name}. Put it into your graveyard?`, () => {
            if (me.library[0] !== card) {
              return;
            }
            game.bury(me.library.shift());
            game.bump(ctx.ctrl, 'milled');
            if (def(card.name).mv <= (me.stats.lifeGained ?? 0)) {
              game.move(card, 'hand');
            }
          });
        }),
      ),
      { when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].stats.lifeGained > 0 },
    ),
  );
  defineCard('Flickering Hound', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        lineWith(cardDef, 'Whenever'),
        [battlefield('other creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card } = permanent;
          const { token } = permanent;
          game.leave(permanent, 'exile');
          if (!token && game.take(card)) {
            game.enter(card, card.owner);
          }
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl && event.d.types.includes('creature') },
    ),
  );
  defineCard('Graft Surgeon', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        lineWith(cardDef, 'dies'),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            for (const [k, n] of Object.entries(ctx.ev.perm.counters)) {
              if (n) {
                game.putCounters(permanent, k, n);
              }
            }
          }
        }),
      ),
    ),
  );
  defineCard('Guiding Hydra', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        lineWith(cardDef, 'beginning of combat'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source?.counters['+1/+1'] > 0) {
            game.may(
              ctx.ctrl,
              `Remove a +1/+1 counter from ${cardDef.name} to put one on each other creature you control?`,
              () => {
                if (!(source.counters['+1/+1'] > 0)) {
                  return;
                }
                source.counters['+1/+1'] -= 1;
                for (const permanent of creatures(game, ctx.ctrl)) {
                  if (permanent !== source) {
                    game.putCounters(permanent, '+1/+1', 1);
                  }
                }
              },
            );
          }
        }),
      ),
    ),
  );
  defineCard('Kindred Judgment', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const all = game.battlefield.filter((permanent: any) => game.isCreature(permanent));
          const types = [...new Set(all.flatMap((permanent: any) => game.subtypes(permanent)))].sort() as string[];
          game.choose(
            ctx.ctrl,
            'Choose a creature type. Creatures of that type survive.',
            [...types.map(type => ({ id: type, label: type })), { id: '-', label: 'A type no creature has' }],
            1,
            1,
            ([type]: string[]) => {
              game.event(`${game.pname(ctx.ctrl)} chooses ${type === '-' ? 'a type no creature has' : type}.`);
              game.destroyAll(all.filter((permanent: any) => !sub(game, permanent, type)));
            },
          );
        }),
      ),
    ),
  );
  defineCard('Loyal Tutor', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          let found: any;
          searchRevealed(
            game,
            ctx.ctrl,
            'a planeswalker card',
            x => x.types.includes('planeswalker'),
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
  defineCard('Predictive Preparations', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineWith(cardDef, 'Put a'),
        [battlefield('creature'), battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          for (const targetId of new Set(ctx.targets)) {
            if (game.perm(targetId)) {
              game.putCounters(game.perm(targetId), '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Prophesied End', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const attacking = game.combat?.attackers.some((attacker: any) => attacker.id === permanent.id);
          game.destroy(permanent);
          if (!attacking) {
            game.draw(permanent.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Return to the Light Realms', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const back = game.players[ctx.ctrl].graveyard.filter((card: any) => {
            const x = def(card.name);
            return isPermanent(x) && !isLand(x);
          });
          game.enterAll(back.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })));
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  const jaceSeen = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => sub(game, permanent, 'Jace')).length > 0 ||
    game.players[playerIndex].hand.some((card: any) => def(card.name).subtypes?.includes('Jace'));
  // ponytail: "behold a Jace or pay {1}" is settled for the player: a Jace they control or hold is beheld without a
  // prompt, otherwise the spell costs {1} more. Ask instead if hiding a Jace in hand ever matters.
  defineCard('Countersculpt', cardDef => {
    cardDef.cost = { ...cardDef.cost, generic: cardDef.cost.generic + 1 };
    hooks(cardDef).less = (game, playerIndex) => (jaceSeen(game, playerIndex) ? 1 : 0);
  });
  defineCard('Cruel Calculations', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const targetPlayer = playerOf(ctx.targets[0]);
          if (targetPlayer !== undefined) {
            game.draw(ctx.ctrl, game.players[targetPlayer].stats.milled ?? 0);
          }
        }),
      ),
    ),
  );
  defineCard('Icy Reception', cardDef => {
    const counter = scripted('Counter target spell unless its controller pays {3}.');
    counter.text = lineWith(cardDef, 'Counter');
    counter.targets = [
      onStack('creature or legendary spell', item => {
        const x = item.card && def(item.card.name);
        return !!x && (x.types.includes('creature') || x.legendary);
      }),
    ];
    spell(cardDef, counter, scripted('Target creature gets -5/-0 until end of turn.'));
  });
  defineCard("Jace's Machinations", cardDef =>
    cardDef.modes![0].effects.unshift(
      fn((game, ctx) => {
        game.players[ctx.ctrl].stats.jaceAnyTime = 1;
      }),
    ),
  );
  defineCard('Plan for All Outcomes', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [battlefield('other nonland permanent', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.choose(
              permanent.card.owner,
              `Put ${game.label(permanent)} on the top or the bottom of your library.`,
              [
                { id: 'top', label: 'Top' },
                { id: 'bottom', label: 'Bottom' },
              ],
              1,
              1,
              ([to]: any[]) => game.here(permanent) && game.leave(permanent, to),
            );
          }
        }),
      ),
    );
    trig(cardDef, 'castNoncreature', scripted('Empower Jace 1.'), {
      when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].stats.noncreature === 1,
    });
  });
  defineCard('Seasoned Cryomancer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const { hand } = game.players[me];
          game.draw(me, 2);
          const n = Math.min(2, hand.length);
          game.pickCards(me, `Discard ${n} card(s).`, hand, n, n, (cards: any[]) => {
            game.discardCards(me, cards, me, true);
            game.event(`${game.pname(me)} discards ${names(cards)}.`);
            const k = cards.filter(card => !isLand(def(card.name))).length;
            // ponytail: the creatures are chosen as this resolves; the printed card targets them with a second trigger.
            if (k) {
              game.pickPerms(
                me,
                `Tap up to ${k} creature(s) and put a stun counter on each.`,
                game.battlefield.filter(
                  (permanent: any) =>
                    game.isCreature(permanent) &&
                    game.candidates(battlefield('creature'), me, ctx.source).includes(permanent.id),
                ),
                0,
                k,
                (permanents: any[]) => {
                  for (const permanent of permanents) {
                    game.tap(permanent);
                    game.putCounters(permanent, 'stun', 1);
                  }
                },
              );
            }
          });
        }),
      ),
    ),
  );
  defineCard('Sphinx of False Conclusions', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        lineWith(cardDef, 'dies'),
        [],
        fn((game, ctx) => game.copyToken(cardDef.name, ctx.ctrl)),
      ),
      { when: (_game, source, event) => event.perm === source && !source.token },
    ),
  );
  defineCard("Sphinx's Approach", cardDef => {
    flag(cardDef, 'anyNumber');
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const mine4 = () => game.players[me].graveyard.filter((card: any) => card.name === cardDef.name).slice(0, 4);
          game.draw(me, 2);
          if (ctx.item.card && !ctx.item.copy && mine4().length === 4) {
            game.may(
              me,
              `Exile ${cardDef.name} and four cards named ${cardDef.name} from your graveyard to search for a Sphinx?`,
              () => {
                const four = mine4();
                if (four.length < 4) {
                  return;
                }
                for (const card of four) {
                  game.move(card, 'exile');
                }
                ctx.item.exileAfter = true;
                search(
                  game,
                  me,
                  'a Sphinx creature card',
                  x => x.types.includes('creature') && !!x.subtypes?.includes('Sphinx'),
                  card => game.enter(card, me),
                );
              },
            );
          }
        }),
      ),
    );
  });
  defineCard('Surveillance Phantasm', cardDef => flag(cardDef, 'attacksAfterScry'));
  defineCard('The Theorist, Jace Beleren', cardDef =>
    trig(cardDef, 'drawStep', scripted('Draw a card.'), {
      when: (_game, source, event) => event.player !== source.ctrl,
    }),
  );
  defineCard("Theorist's Proxy", cardDef =>
    ability(
      cardDef,
      lineWith(cardDef, 'Sacrifice'),
      { mana: '{U}', sac: true },
      makeMode(
        lineWith(cardDef, 'Sacrifice').split(': ')[1],
        [],
        fn((game, ctx) => {
          game.players[ctx.ctrl].stats.nextNoCounter = 1;
        }),
      ),
    ),
  );
  defineCard('Variable Chaser // Arc of Fortune', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) =>
        eachPlayer(ctx.ctrl, (playerIndex, next) =>
          game.may(
            playerIndex,
            'Discard your hand and draw seven cards?',
            () => {
              const me = game.players[playerIndex];
              game.discardCards(playerIndex, [...me.hand], ctx.ctrl, true);
              game.event(`${me.name} discards their hand.`);
              game.draw(playerIndex, 7);
              next();
            },
            next,
          ),
        ),
      ),
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard('Bloodline Recollector // Ancestral Craving', cardDef =>
    trig(cardDef, 'eachEnd', makeMode(lineWith(cardDef, 'end step'), [], { op: 'prepare', t: 'self' }), {
      when: game => died(game) >= 3,
    }),
  );
  defineCard('Break Under Pressure', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [OPP],
        fn((game, ctx) => {
          const targetPlayer = playerOf(ctx.targets[0]);
          if (targetPlayer === undefined) {
            return;
          }
          const permanents = mine(
            game,
            targetPlayer,
            permanent => game.isCreature(permanent) || game.hasType(permanent, 'planeswalker'),
          );
          const top = greatest(permanents.map((permanent: any) => game.defOf(permanent).mv));
          game.pickPerms(
            targetPlayer,
            'Sacrifice a creature or planeswalker with the greatest mana value.',
            permanents.filter((permanent: any) => game.defOf(permanent).mv === top && game.canSacrifice(permanent)),
            1,
            1,
            ([permanent]: any[]) => permanent && game.sacrifice(permanent),
          );
          game.life(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  defineCard('Dark Matter Manipulator', cardDef =>
    self(cardDef, (game, source) => ({
      p: 2 * Math.floor(game.players[source.ctrl].graveyard.length / 7),
      t: 0,
      kws: [],
    })),
  );
  defineCard('Darklight Phoenix', cardDef => {
    cardDef.gyTrigs = [
      {
        on: 'combat',
        when: (game, source, event) => event.player === source.ctrl && died(game) >= 2,
        modes: [
          makeMode(
            lineWith(cardDef, 'beginning of combat'),
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              if (game.same(ctx.ev.ref) && game.take(card)) {
                game.enter(card, card.owner);
              }
            }),
          ),
        ],
      },
    ];
  });
  defineCard('Overwrite the Multiverse', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const all = game.battlefield.filter((permanent: any) => game.isCreature(permanent));
          for (const permanent of all) {
            game.leave(permanent, 'exile');
          }
          game.empower(ctx.ctrl, all.length);
        }),
      ),
    ),
  );
  defineCard('Rise of the Deathbringer', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineWith(cardDef, 'Draw cards').replace('• ', ''),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const n = Math.min(
            greatest(creatures(game, ctx.ctrl).map((permanent: any) => game.power(permanent))),
            me.library.length,
          );
          game.draw(ctx.ctrl, n);
          game.life(ctx.ctrl, -n);
        }),
      ),
      makeMode(
        lineWith(cardDef, 'All creatures').replace('• ', ''),
        [],
        fn(game => {
          for (const permanent of game.battlefield) {
            if (game.isCreature(permanent)) {
              eot(permanent, { p: -3, t: -3 });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Sanctum Lurker', cardDef => flag(cardDef, 'pwStay'));
  defineCard('Silence the Echo', cardDef => {
    // ponytail: "sacrifice a creature or planeswalker or pay {3}" reuses kicker: the spell costs {3} more, and
    // sending "kicked" with "sacrifice" takes the {3} back off.
    cardDef.cost = { ...cardDef.cost, generic: cardDef.cost.generic + 3 };
    cardDef.kicker = {
      sac: filterOf('creature or planeswalker'),
      text: `${lineWith(cardDef, 'additional cost')} Send "kicked" to sacrifice.`,
    };
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 3 : 0);
  });

  // ------------------------------------------------------------------ red

  const CADET = tokenFx('Create a 2/2 colorless Wizard Soldier creature token named Cadet.');
  const burn = (game: G, ctx: Ctx, playerIndex: number, n: number) =>
    game.damagePlayer(playerIndex, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
  const chooseKw = (game: G, playerIndex: number, permanent: any, kws: string[]) =>
    game.choose(
      playerIndex,
      `Choose what ${game.label(permanent)} gains until end of turn.`,
      kws.map(k => ({ id: k, label: k })),
      1,
      1,
      ([k]: string[]) => eot(permanent, { kws: [k] }),
    );
  // An ability of this card while it is in its owner's graveyard that puts it onto the battlefield.
  const rise = (
    cardDef: CardDef,
    mana: string,
    other: any,
    only?: Activated['only'],
    extra?: Activated['cost']['extra'],
  ) => {
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(mana), extra },
        text: lineWith(cardDef, 'from your graveyard to the battlefield'),
        only,
        modes: [
          makeMode(
            lineWith(cardDef, 'from your graveyard to the battlefield').split(': ')[1],
            [],
            fn((game, ctx) => {
              const { card } = ctx.paid;
              if (game.same(ctx.paid.ref) && game.take(card)) {
                game.enter(card, card.owner, other);
              }
            }),
          ),
        ],
      },
    });
  };

  defineCard('Command the Stage', cardDef => {
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          const before = mine(game, ctx.ctrl, permanent => permanent.token && sub(game, permanent, 'Wizard'));
          make(game, ctx, CADET);
          for (const permanent of before) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    );
    cardDef.gyTrigs = [
      {
        on: 'eachUpkeep',
        when: (game, source) => !!game.players[1 - source.ctrl].last?.noncombat,
        modes: [
          makeMode(
            lineWith(cardDef, 'each upkeep'),
            [],
            fn((game, ctx) => game.same(ctx.ev.ref) && game.move(ctx.ev.card, 'hand')),
          ),
        ],
      },
    ];
  });
  defineCard('Craterclaw Colossus', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'artifact')).length;
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: n, kws: ['trample'] });
          }
        }),
      ),
    ),
  );
  defineCard('Curse-Marred Demon', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          search(
            game,
            ctx.ctrl,
            'a card',
            () => true,
            card => me.hand.push(card),
            1,
            () => {
              const card = me.hand[Math.floor(game.rng() * me.hand.length)];
              if (!card) {
                return;
              }
              game.discardCards(ctx.ctrl, [card], ctx.ctrl, true);
              game.event(`${me.name} discards ${card.name} at random.`);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Draconic Visitor', cardDef =>
    insteadTokens(cardDef, tokenFx('Create a 5/5 red Dragon creature token with flying.').token, (game, spec) =>
      game.tokenTypes(spec).includes('artifact'),
    ),
  );
  defineCard('Eardrum Rattler', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { mana: '{1}', tap: true },
      makeMode(
        cardDef.text.split(': ')[1],
        [
          {
            ...battlefield('another creature you control'),
            desc: 'another creature you control with power 2 or less',
            pick: (game, ctrl, src) =>
              game
                .candidates(battlefield('another creature you control'), ctrl, src)
                .filter((id: string) => game.power(game.perm(id)) <= 2),
          },
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    ),
  );
  defineCard('Essence Burn', cardDef => {
    const mode = scripted('~ deals 5 damage to target creature or planeswalker.');
    mode.text = cardDef.text.replaceAll(cardDef.name, '~');
    mode.targets[0] = {
      ...mode.targets[0],
      desc: 'black or green creature or planeswalker',
      pick: (game, ctrl, src) =>
        game
          .candidates(battlefield('creature or planeswalker'), ctrl, src)
          .filter((id: string) => game.defOf(game.perm(id)).colors.some((color: string) => 'BG'.includes(color))),
    };
    mode.effects.unshift(
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { kws: ['exile instead'] });
        }
      }),
    );
    spell(cardDef, mode);
  });
  defineCard('Face Yourself', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const targetPlayer = playerOf(ctx.targets[0]);
          const me = ctx.ctrl;
          if (targetPlayer === undefined) {
            return;
          }
          for (const permanent of creatures(game, targetPlayer)) {
            game.copyToken(permanent, me, { kws: ['haste'] }, (tok: any) => {
              const check = () => {
                if (!game.here(tok)) {
                  return;
                }
                if (walkers(game, tok.ctrl).length) {
                  game.later(me, cardDef.name, 'Sacrifice the token if you control no planeswalker.', check);
                } else {
                  game.sacrifice(tok);
                }
              };
              game.later(me, cardDef.name, 'Sacrifice the token if you control no planeswalker.', check);
            });
          }
        }),
      ),
    ),
  );
  defineCard('Fulminous Forte', cardDef =>
    spell(
      cardDef,
      makeMode(
        lineWith(cardDef, 'each creature').replace('• ', ''),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(
            game,
            1 - ctx.ctrl,
            x => game.isCreature(x) || game.hasType(x, 'planeswalker'),
          )) {
            game.damagePerm(permanent, 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
      scripted('~ deals 5 damage to target creature or planeswalker.'),
    ),
  );
  defineCard('Identity Echo', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { mana: '{3}{R}' },
      makeMode(
        cardDef.text.split(': ')[1],
        [battlefield('creature or planeswalker you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const me = ctx.ctrl;
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'exile');
          const { hit: found, rest } = game.digUntil(me, (x: CardDef) =>
            x.types.some(type => type === 'creature' || type === 'planeswalker'),
          );
          game.event(`${game.pname(me)} reveals ${names([...rest, ...found])}.`);
          game.enterAll(found.map((card: any) => ({ card, ctrl: me })));
          game.bottomRandom(me, rest);
        }),
      ),
      { sorcery: true },
    ),
  );
  // ponytail: a Mountain simply offers a second red mana for the rest of the turn.
  defineCard('Pyre Rhymer // Molten Tide', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => {
        game.players[ctx.ctrl].stats.mountainsAddR = 1;
      }),
    ),
  );
  defineCard('Stingcaster Mage', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [
          graveyardTarget('instant or sorcery card in your graveyard', x =>
            x.types.some(type => type === 'instant' || type === 'sorcery'),
          ),
        ],
        fn((game, ctx) => {
          // Flashback for its own mana cost, this turn only.
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.grant(card, { by: ctx.ctrl, zone: 'graveyard', until: game.turn, exile: true, spellOnly: true });
          }
        }),
      ),
    ),
  );
  defineCard('Violent Echoes', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.split(' (')[0],
        [battlefield('creature or planeswalker')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const room = game.isCreature(permanent)
            ? Math.max(0, game.toughness(permanent) - permanent.damage)
            : (permanent.counters.loyalty ?? 0);
          game.damagePerm(permanent, 6, ctx.kws, ctx.ctrl, game.dealer(ctx));
          if (room < 6) {
            game.empower(ctx.ctrl, 6 - room);
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  const legendary = (x: CardDef) => !!x.legendary;
  defineCard('Budding Insurgent', cardDef =>
    ability(
      cardDef,
      lineWith(cardDef, 'Sacrifice'),
      { sac: true },
      makeMode(
        lineWith(cardDef, 'Sacrifice').split(': ')[1],
        [battlefield('artifact or enchantment')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const bonus = legendary(game.defOf(permanent)) && game.hasType(permanent, 'enchantment');
          game.destroy(permanent);
          if (bonus) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Carnivorous Cultivator // Enroot', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => searchRevealed(game, ctx.ctrl, 'a land card', isLand, card => game.bury(card))),
    ),
  );
  const THEIRS = 'creature or planeswalker an opponent controls';
  defineCard('Compel Brutality', cardDef =>
    spell(
      cardDef,
      ...[
        ['creature you control', (game: G, permanent: any) => game.power(permanent)] as const,
        ['planeswalker you control', (_game: G, permanent: any) => permanent.counters.loyalty ?? 0] as const,
      ].map(([who, amount], i) =>
        makeMode(
          cardDef.text.split('\n')[i + 1].replace('• ', ''),
          [battlefield(who), battlefield(THEIRS)],
          fn((game, ctx) => {
            const first = game.perm(ctx.targets[0]);
            const second = game.perm(ctx.targets[1]);
            if (first && second) {
              hit(game, first, second, amount(game, first));
            }
          }),
        ),
      ),
    ),
  );
  defineCard('Flourishing Grapple', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [
          {
            ...battlefield(THEIRS),
            desc: 'red or white creature or planeswalker an opponent controls',
            pick: (game, ctrl, src) =>
              game
                .candidates(battlefield(THEIRS), ctrl, src)
                .filter((id: string) => game.defOf(game.perm(id)).colors.some((color: string) => 'RW'.includes(color))),
          },
          battlefield('creature you control'),
        ],
        fn((game, ctx) => {
          const second = game.perm(ctx.targets[0]);
          const first = game.perm(ctx.targets[1]);
          if (second) {
            eot(second, { blank: true });
          }
          if (first && second) {
            hit(game, first, second, game.power(first));
          }
        }),
      ),
    ),
  );
  defineCard('Infinite Coursework', cardDef => {
    flag(cardDef, 'freeze');
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (!host) {
            return;
          }
          game.tap(host);
          host.prepared = false;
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
  defineCard('Gardenize', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(
        lineWith(cardDef, 'first main phase'),
        [],
        fn((game, ctx) => {
          const n = (game.perm(ctx.source) ?? game.lki(ctx.source))?.counters.charge ?? 0;
          game.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => ['G']));
          if (n) {
            game.event(`${game.pname(ctx.ctrl)} adds ${n} G mana.`);
          }
        }),
      ),
    ),
  );
  defineCard('Heartwood Crafter // Soul Tether', cardDef => cardDef.mana.push({ colors: ['C'], only: 'notHand' }));
  defineCard('Hexhaven Invigorator', cardDef =>
    trig(
      cardDef,
      'damaged',
      makeMode(
        lineWith(cardDef, 'dealt damage'),
        [],
        fn((game, ctx) =>
          search(game, ctx.ctrl, 'land cards', isLand, card => game.enter(card, ctx.ctrl, { tapped: true }), ctx.ev.n),
        ),
      ),
      { when: (_game, source, event) => event.perm === source },
    ),
  );
  defineCard('Hungering Puppetbeast', cardDef =>
    ability(
      cardDef,
      lineWith(cardDef, 'Sacrifice another'),
      {
        mana: '{1}',
        extra: sacOne('another artifact', (game, x, permanent) => x !== permanent && game.hasType(x, 'artifact')),
      },
      makeMode(
        lineWith(cardDef, 'Sacrifice another').split(': ')[1],
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, '+1/+1', 1);
          chooseKw(game, ctx.ctrl, source, ['trample', 'hexproof', 'haste']);
        }),
      ),
    ),
  );
  defineCard("Hunter's Axe", cardDef => {
    cardDef.attach = { p: 2, t: 0, kws: [] };
    bearerAttacks(
      cardDef,
      makeMode(
        lineWith(cardDef, 'Equipped creature').split('"')[1],
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && chooseKw(game, ctx.ctrl, ctx.ev.perm, ['trample', 'deathtouch'])),
      ),
    );
  });
  defineCard('Omnipresence', cardDef => {
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const n = creatures(game, playerIndex).length;
      const { hand } = game.players[playerIndex];
      return hand
        .filter((card: any) => !isLand(def(card.name)) && def(card.name).mv <= n)
        .map((card: any) => ({ c: card, zone: hand, free: true, spellOnly: true }));
    };
  });
  defineCard('Puppet Crafting', cardDef => {
    // ponytail: "non-Aura enchantment" is read as any enchantment.
    cardDef.enchant = filterOf('artifact or enchantment');
    boost(
      cardDef,
      (_game, source, permanent) =>
        source.attached === permanent.id && {
          p: 0,
          t: 0,
          kws: [],
          add: ['creature'],
          subs: ['Construct'],
          base: [5, 5],
        },
    );
  });
  defineCard('Something Worth Saving', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.split(' (')[0],
        [],
        fn((game, ctx) => {
          millAndTake(game, ctx.ctrl, 4);
          game.life(ctx.ctrl, 1);
        }),
      ),
    ),
  );
  defineCard('Tarmogoyf', cardDef => {
    hooks(cardDef).base = game => {
      const n = new Set(game.players.flatMap((x: any) => x.graveyard.flatMap((card: any) => def(card.name).types)))
        .size;
      return [n, n + 1];
    };
  });
  const TENTACLE = namedToken('Forest Tentacle', {
    types: ['land', 'creature'],
    subtypes: ['Forest', 'Tentacle'],
    colors: ['G'],
    power: 3,
    toughness: 3,
    mana: [{ colors: ['G'] }],
  });
  defineCard('Verdant Kraken', cardDef =>
    trig(
      cardDef,
      'eachUpkeep',
      makeMode(
        lineWith(cardDef, 'upkeep').split(' (')[0],
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, TENTACLE)),
      ),
      {
        when: () => true,
      },
    ),
  );

  // ------------------------------------------------------------------ two colours

  defineCard('Avatar of Burgeoning Echoes', cardDef => {
    const text = lineWith(cardDef, 'Planeswalkers you control').split('"')[1];
    (cardDef.pwGrant ??= []).push({
      cost: { loyalty: -10 },
      text,
      modes: [
        makeMode(
          text.split(': ')[1],
          [battlefield('creature')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', game.lands(ctx.ctrl).length);
            }
          }),
        ),
      ],
    });
  });
  defineCard('Clash of Elements', cardDef =>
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
          const { owner } = permanent.card;
          game.may(
            owner,
            `Put ${game.label(permanent)} on top of your library and take 2 damage? Otherwise it goes on the bottom.`,
            () => {
              game.leave(permanent, 'top');
              burn(game, ctx, owner, 2);
            },
            () => game.leave(permanent, 'bottom'),
          );
        }),
      ),
    ),
  );
  defineCard('Craftwork Crusher', cardDef =>
    trig(
      cardDef,
      'etb',
      pairs([
        scripted('~ deals 4 damage to target creature or planeswalker.'),
        makeMode(CADET.text ?? 'Create a Cadet token.', [], CADET),
        scripted('Draw a card.'),
      ]),
    ),
  );
  defineCard('Desperate Futurescribe', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        lineWith(cardDef, 'beginning of combat'),
        [battlefield('another creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          if (game.players[ctx.ctrl].stats.scried) {
            game.putCounters(permanent, '+1/+1', 1);
          } else {
            eot(permanent, { p: 1, t: 1 });
          }
        }),
      ),
    ),
  );
  const isWalker = (x: CardDef) => x.types.includes('planeswalker');
  defineCard('Entrust the Spark', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a planeswalker.',
            walkers(game, ctx.ctrl),
            0,
            1,
            ([permanent]: any[]) => {
              if (!permanent || !game.sacrifice(permanent)) {
                return;
              }
              search(game, ctx.ctrl, 'a planeswalker card', isWalker, card => game.enter(card, ctx.ctrl));
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Fatehold Charm', cardDef =>
    spell(
      cardDef,
      scripted('Draw a card. Empower Jace 2.'),
      makeMode(
        lineWith(cardDef, 'Return target').replace('• ', ''),
        [
          {
            zone: 'any',
            desc: 'spell or creature',
            pick: (game, ctrl, src) => [
              ...game.stack.filter((x: any) => x.kind === 'spell').map((x: any) => x.id),
              ...game.candidates(battlefield('creature'), ctrl, src),
            ],
          },
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const i = game.stack.findIndex((x: any) => x.id === ctx.targets[0]);
          if (permanent) {
            game.leave(permanent, 'hand');
            return;
          }
          if (i < 0) {
            return;
          }
          const [lastTarget] = game.stack.splice(i, 1);
          game.event(`${lastTarget.name} returns to its owner's hand.`);
          if (lastTarget.card && !lastTarget.copy) {
            game.players[lastTarget.card.owner].hand.push(lastTarget.card);
          }
        }),
      ),
      scripted('Creatures you control get +1/+2 until end of turn.'),
    ),
  );
  defineCard('Ferocity of the Hunt', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        lineWith(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const permanent = ctx.ev.perm;
          const { card } = permanent;
          if (!permanent.token && game.players[card.owner].graveyard.includes(card) && game.take(card)) {
            game.enter(card, card.owner, { tapped: true });
          }
        }),
      ),
      { when: (_game, source, event) => source.attached === event.perm.id },
    ),
  );
  defineCard('Grim Repriser', cardDef =>
    rise(cardDef, '{B}{R}', { counters: { finality: 1 } }, (game, _permanent, playerIndex) =>
      game.players[1 - playerIndex].stats.noncombat ? null : 'No opponent has been dealt noncombat damage this turn.',
    ),
  );
  defineCard('Ingris Stingerquill', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineWith(cardDef, 'attacks'),
        [],
        fn((game, ctx) => game.damagePlayer(1 - ctx.ctrl, 1, game.kws(ctx.ev.perm), ctx.ctrl, ctx.ev.perm)),
      ),
      { when: (_game, source, event) => event.perm.ctrl === source.ctrl },
    ),
  );
  // ------------------------------------------------------------------ shared pieces for the rest of the set

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  const line = (cardDef: CardDef, start: string) =>
    cardDef.text.split('\n').find(row => row.startsWith(start)) ?? start;
  // A loyalty ability, found by how its line starts ("+1:", "−3:", "0:").
  const loyal = (cardDef: CardDef, start: string, n: number | 'X', targets: TargetSpec[], ...effects: Effect[]) =>
    ability(cardDef, line(cardDef, start), { loyalty: n }, makeMode(after(line(cardDef, start)), targets, ...effects));
  const grant = (cardDef: CardDef, n: number, targets: TargetSpec[], ...effects: Effect[]) => {
    const text = lineWith(cardDef, 'Planeswalkers you control have').split('"')[1];
    (cardDef.pwGrant ??= []).push({ cost: { loyalty: n }, text, modes: [makeMode(after(text), targets, ...effects)] });
  };
  // ponytail: an emblem is a token of type "emblem" that nothing can target, destroy or move.
  const emblem = (cardDef: CardDef, overrides: Partial<CardDef>) => {
    const name = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: lineWith(cardDef, 'emblem').split('"')[1],
      ...overrides,
    });
    return fn((game, ctx) => createNamed(game, ctx.ctrl, name));
  };
  const alone = (game: G, source: any, event: any) =>
    event.perm.ctrl === source.ctrl && game.combat?.attackers.length === 1 && !game.combat.attackers[0].target;
  const chooseColor = (game: G, playerIndex: number, then: (color: string) => void) =>
    game.choose(
      playerIndex,
      'Choose a color.',
      WUBRG.map(code => ({ id: code, label: code })),
      1,
      1,
      ([code]: string[]) => then(code),
    );
  const addMana = (game: G, playerIndex: number, code: string, n: number) => {
    game.players[playerIndex].pool.push(...Array.from({ length: n }, () => [code]));
    if (n) {
      game.event(`${game.pname(playerIndex)} adds ${n} ${code} mana.`);
    }
  };
  const untilMyNextTurn = (game: G, me: number, apply: (permanent: any) => any) => {
    const from = game.turn;
    game.lasting.push({ until: (x: G) => x.active === me && x.turn > from, boost: apply });
  };
  const targetsOf = (item: any) => (item.targets ?? []).filter(Boolean) as string[];
  const teyo = (cardDef: CardDef, keyword: string) =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters').split(' (')[0],
        [battlefield('permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: [keyword] });
          if (game.isCreature(permanent)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
          if (game.hasType(permanent, 'planeswalker')) {
            game.putCounters(permanent, 'loyalty', 1);
          }
        }),
      ),
    );
  const THEIR_CREATURE = battlefield('creature an opponent controls', { optional: true });

  // ------------------------------------------------------------------ more two-colour cards

  const LOTUS = namedToken('Lotus', { types: ['artifact'] });
  ability(
    TOKENS[LOTUS],
    '{T}, Sacrifice this token: Add three mana of any one color.',
    { tap: true, sac: true },
    makeMode(
      'Add three mana of any one color.',
      [],
      fn((game, ctx) => chooseColor(game, ctx.ctrl, color => addMana(game, ctx.ctrl, color, 3))),
    ),
    { mana: true },
  );
  defineCard('Kwia Vigorbloom', cardDef =>
    trig(
      cardDef,
      'gainLife',
      makeMode(
        lineWith(cardDef, 'gain life'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, LOTUS)),
      ),
      { once: true },
    ),
  );
  defineCard('Mind Meanderer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(lineWith(cardDef, 'enters').split(' (')[0], [THEIR_CREATURE], { op: 'fight', t: 'self', t2: 0 }),
    ),
  );
  defineCard('Null Summoner', cardDef => {
    cardDef.triggers = []; // the exiled card has to be remembered for the second ability, so the compiled trigger is replaced
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          lookAtHand(game, ctx.ctrl, hand =>
            game.pickCards(
              ctx.ctrl,
              'Choose a nonland card to exile.',
              hand.filter((card: any) => !isLand(def(card.name))),
              1,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.move(card, 'exile');
                game.event(`${game.pname(ctx.ctrl)} exiles ${card.name}.`);
                if (source) {
                  source.note = card;
                }
              },
            ),
          );
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by !== undefined },
    );
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const card = source.note;
      const zone = card && game.players[card.owner].exile;
      return card && zone.includes(card) && game.players[playerIndex].graveyard.length >= 7
        ? [{ c: card, zone, any: true, spellOnly: true }]
        : [];
    };
  });
  defineCard('Paradox Shaper // Omit Variables', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{2}:'),
      { mana: '{2}' },
      makeMode(
        after(line(cardDef, '{2}:')),
        [graveyardTarget('card in your graveyard', () => true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'bottom');
          }
        }),
      ),
    ),
  );
  defineCard('Primal Witchstalker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters').split(' (')[0],
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const milled = me.library.splice(0, 4);
          for (const gone of milled) {
            game.bury(gone);
          }
          game.bump(ctx.ctrl, 'milled', milled.length);
          game.event(`${me.name} mills ${names(milled)}.`);
          // ponytail: the land is chosen as this resolves; the printed card targets it with a second trigger.
          game.pickCards(
            ctx.ctrl,
            'Return a land card from your graveyard to the battlefield tapped.',
            me.graveyard.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => card && game.take(card) && game.enter(card, ctx.ctrl, { tapped: true }),
          );
        }),
      ),
    ),
  );
  defineCard('Proctor of Potential', cardDef =>
    rise(cardDef, '{W}{U}', { counters: { finality: 1 } }, (game, _permanent, playerIndex) =>
      game.players[playerIndex].stats.scried ? null : 'You have not scried or surveilled this turn.',
    ),
  );
  defineCard('Recursive Recruitment', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          const before = new Set(game.battlefield);
          make(game, ctx, CADET, 2);
          const n = ctx.item.flashback ? Math.floor(game.players[ctx.ctrl].graveyard.length / 3) : 0;
          for (const permanent of game.battlefield) {
            if (!before.has(permanent) && n) {
              game.putCounters(permanent, '+1/+1', n);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Solarium Sentry', cardDef =>
    trig(cardDef, 'cast', scripted('You gain 2 life.'), {
      when: (_game, source, event) => event.player !== source.ctrl && event.d.mv <= 2,
    }),
  );
  defineCard('Stinging Vitriol', cardDef => {
    const mode = scripted('~ deals 2 damage to target opponent.');
    mode.text = cardDef.text;
    mode.effects.push({ op: 'handPick', t: 0, permanent: false, exile: false });
    spell(cardDef, mode);
  });
  defineCard('Tenured Tethermage', cardDef =>
    ability(
      cardDef,
      line(cardDef, 'Tap two'),
      { extra: tapN(2, 'artifacts', (game, x) => game.hasType(x, 'artifact')) },
      scripted('Put two +1/+1 counters on ~.'),
    ),
  );
  defineCard('Twinned Vision', cardDef => {
    // ponytail: the discard in the flashback cost happens as the spell resolves, so it can be cast with an empty hand.
    cardDef.flashback = parseCost('{1}{U/R}{U/R}');
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const { hand } = game.players[me];
          if (!ctx.item.flashback) {
            game.draw(me, 1);
            return;
          }
          game.pickCards(
            me,
            'Discard a card for the flashback cost.',
            hand,
            Math.min(1, hand.length),
            1,
            (cards: any[]) => {
              game.discardCards(me, cards);
              game.draw(me, 2);
            },
          );
        }),
      ),
    );
  });
  defineCard('Twisted Fates', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('nonland permanent'), { zone: 'player' }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const targetPlayer = playerOf(ctx.targets[1]);
          if (permanent) {
            game.destroy(permanent);
          }
          if (targetPlayer !== undefined) {
            for (const creature of creatures(game, targetPlayer)) {
              game.putCounters(creature, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Vigorbloom Charm', cardDef => {
    const [first, second, code] = cardDef.text
      .split('\n')
      .slice(1)
      .map(row => row.replace('• ', '').split(' (')[0]);
    spell(
      cardDef,
      makeMode(
        first,
        [battlefield('permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['hexproof', 'indestructible'] });
          }
        }),
      ),
      makeMode(
        second,
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, 3);
        }),
      ),
      makeMode(
        code,
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        { op: 'counters', kind: '+1/+1', n: 1, t: 0 },
        { op: 'fight', t: 0, t2: 1 },
      ),
    );
  });
  defineCard('Vindictive Triumph', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature or planeswalker')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card } = permanent;
          const back = !permanent.token && game.defOf(permanent).mv <= 3;
          game.leave(permanent, 'exile');
          if (!back || !game.take(card)) {
            return;
          }
          game.enter(card, ctx.ctrl, {
            tapped: true,
            afterEntering: (other: any) =>
              game.later(
                ctx.ctrl,
                cardDef.name,
                `Exile ${card.name}.`,
                () => game.here(other) && game.leave(other, 'exile'),
              ),
          });
        }),
      ),
    ),
  );
  // ponytail: the equip cost is always {3}; the discount for +1/+1 counters on the creature is not applied.
  defineCard("Warrior's Blades", cardDef => {
    cardDef.equip = parseCost('{3}');
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Codie, Ravenous Codex', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        lineWith(cardDef, 'prepared spell'),
        [],
        fn((game, ctx) => game.copySpell(ctx.ev.item, ctx.ctrl)),
      ),
      {
        when: (_game, source, event) => event.player === source.ctrl && !!event.item.prepared,
      },
    );
    ability(
      cardDef,
      line(cardDef, '{W}'),
      { mana: '{W}{U}{B}{R}{G}', tap: true },
      makeMode(
        after(line(cardDef, '{W}')).split(' (')[0],
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (game.defOf(permanent).prep) {
              permanent.prepared = true;
            }
          }
        }),
      ),
    );
  });
  defineCard('The Echoverse Fulcrum', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{5}'),
      {
        mana: '{5}',
        tap: true,
        extra: {
          can: () => true,
          pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
            game.leave(permanent, 'exile');
            next();
          },
        },
      },
      makeMode(
        'Destroy all creatures.',
        [],
        fn(game => {
          game.destroyAll(game.battlefield.filter((x: any) => game.isCreature(x)));
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Eye of Jace', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        lineWith(cardDef, 'upkeep').split(' (')[0],
        [],
        { op: 'surveil', n: 1 },
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || game.players[ctx.ctrl].graveyard.length < 7 || !game.sacrifice(source)) {
            return;
          }
          burn(game, ctx, 1 - ctx.ctrl, 2);
          game.life(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  defineCard('Living Library', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { mana: '{6}', sac: true },
      makeMode(
        after(cardDef.text),
        [battlefield(THEIRS)],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'top');
          game.shuffle(game.players[permanent.card.owner].library);
        }),
      ),
    ),
  );
  defineCard('Hall of Echoes', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{5}'),
      { mana: '{5}' },
      makeMode(
        after(line(cardDef, '{5}')),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          game.players[ctx.ctrl].stats.noLegendRule = 1;
          if (!source || !permanent) {
            return;
          }
          const was = source.as;
          game.become(source, game.defOf(permanent).name);
          game.atCleanup.push(() => game.become(source, was));
        }),
      ),
    ),
  );
  defineCard('Hexhaven Dueling Arena', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{2}'),
      { mana: '{2}', tap: true },
      makeMode(
        after(line(cardDef, '{2}')).split(' (')[0],
        [
          {
            ...battlefield('creature'),
            desc: 'creature that attacked this turn',
            pick: (game, ctrl, src) =>
              game
                .candidates(battlefield('creature'), ctrl, src)
                .filter((id: string) => game.perm(id).used.attacked === game.turn),
          },
        ],
        { op: 'prepare', t: 0 },
      ),
      { sorcery: true },
    ),
  );
  defineCard('Roiling Canopy', cardDef =>
    trig(cardDef, 'landfall', scripted('Target creature you control gets +3/+3 until end of turn.'), {
      when: (game, source, event) =>
        event.perm.ctrl === source.ctrl &&
        sub(game, event.perm, 'Forest') &&
        mine(game, source.ctrl, permanent => permanent !== event.perm && sub(game, permanent, 'Forest')).length >= 5,
    }),
  );
  defineCard('Room of Refuge', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      chooseColor(game, ctrl, color => {
        enter({ tapped: true, note: color });
        game.event(`${game.pname(ctrl)} chooses ${color}.`);
      });
    cardDef.mana.push({ colors: ['chosen'] });
  });
  // ponytail: a Jace you control or hold is beheld without a prompt.
  defineCard("Theorist's Sanctum", cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) => enter({ tapped: !jaceSeen(game, ctrl) });
  });
  defineCard('Karn, Argent Defender', cardDef => flag(cardDef, 'noEtbTriggers'));
  defineCard('Traxos, Scourge Eternal', cardDef => flag(cardDef, 'noUntap'));

  // ------------------------------------------------------------------ legends: white

  const PRIDEMATE = namedToken("Ajani's Pridemate", {
    types: ['creature'],
    subtypes: ['Cat', 'Soldier'],
    colors: ['W'],
    power: 2,
    toughness: 2,
    triggers: [{ on: 'gainLife', modes: [scripted('Put a +1/+1 counter on ~.')] }],
  });
  defineCard('Ajani Resolute', cardDef => {
    loyal(
      cardDef,
      '−4',
      -4,
      [],
      fn((game, ctx) => createNamed(game, ctx.ctrl, PRIDEMATE)),
    );
    loyal(cardDef, '−10', -10, [], emblem(cardDef, { anthems: [{ p: 2, t: 2, kws: [] }] }));
  });
  defineCard('Danitha, Sword of Hope', cardDef =>
    trig(cardDef, 'cast', scripted('Draw a card.'), {
      once: true,
      when: (game, source, event) =>
        event.player === source.ctrl &&
        (!!event.d.subtypes?.includes('Equipment') ||
          targetsOf(event.item).some(
            type => game.perm(type)?.ctrl === source.ctrl && game.isCreature(game.perm(type)),
          )),
    }),
  );
  defineCard('Ghalta the Immovable', cardDef => {
    flag(cardDef, 'noDefender');
    flag(cardDef, 'toughnessDamage');
  });
  defineCard("Gideon's Memorial", cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: 1, t: 0, kws: ['vigilance'] },
    );
    cardDef.mana.push({ colors: WUBRG, only: 'planeswalker' });
  });
  defineCard('Rescue Girl, First Responder', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{T}'),
      { tap: true },
      makeMode(after(line(cardDef, '{T}')), [battlefield('another permanent you control')], { op: 'bounce', t: 0 }),
      {
        only: (game, _permanent, playerIndex) =>
          game.active === playerIndex ? null : 'That ability can be activated only during your turn.',
      },
    ),
  );
  defineCard('Teyo, Lightshield Expert', cardDef => teyo(cardDef, 'hexproof'));
  defineCard('Tomik, Orzhov Lawmage', cardDef => flag(cardDef, 'oneAttackerPerWalker'));
  defineCard('Yoshimaru, Beloved Companion', cardDef => {
    hooks(cardDef).counters = (game, source, permanent, kind, n) =>
      kind === '+1/+1' && permanent.ctrl === source.ctrl && game.isCreature(permanent) ? n + 1 : n;
  });
  defineCard('Yuriko, Blade of the Mighty', cardDef => {
    flag(cardDef, 'noSpellsInCombat');
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineWith(cardDef, 'alone'),
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && eot(ctx.ev.perm, { kws: ['double strike'] })),
      ),
      { when: alone },
    );
  });

  // ------------------------------------------------------------------ legends: blue

  defineCard('Chandra, Chill of Compliance', cardDef => {
    loyal(
      cardDef,
      '+1: Surveil',
      1,
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const card = me.library[0];
        scried(game, ctx.ctrl);
        if (!card) {
          return;
        }
        game.may(ctx.ctrl, `Surveil 1: you see ${card.name}. Put it into your graveyard?`, () => {
          if (me.library[0] !== card) {
            return;
          }
          game.bury(me.library.shift());
          game.bump(ctx.ctrl, 'milled');
          const x = def(card.name);
          if (!isLand(x) && !x.types.includes('creature')) {
            game.move(card, 'hand');
          }
        });
      }),
    );
    // ponytail: this blue mana can be spent on anything; the "noncreature spell only" limit is not tracked in the pool.
    loyal(
      cardDef,
      '+1: Add',
      1,
      [],
      fn((game, ctx) => addMana(game, ctx.ctrl, 'U', 1)),
    );
    loyal(
      cardDef,
      '−X',
      'X',
      [battlefield('artifact or creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.tap(permanent);
        game.putCounters(permanent, 'stun', ctx.x ?? 0);
      }),
    );
    loyal(cardDef, '−6', -6, [], emblem(cardDef, { triggers: [{ on: 'cast', modes: [scripted('Draw a card.')] }] }));
  });
  defineCard('Fblthp, Impossibly Lost', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        cardDef.text.split(' (')[0],
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const source = game.perm(ctx.source);
          const empty = me.library.length <= 2;
          game.draw(ctx.ctrl, Math.min(2, me.library.length));
          if (empty) {
            game.win(ctx.ctrl, `${cardDef.name}: ${me.name}'s library has no cards in it.`);
            return;
          }
          if (!source) {
            return;
          }
          game.leave(source, 'top');
          game.shuffle(game.players[source.card.owner].library);
        }),
      ),
      {
        when: (game, source, event) => {
          // "One or more": once for each combat damage step.
          const key = `${game.turn}:${game.fsStage}`;
          if (event.player === source.ctrl || game.active !== source.ctrl || source.used.fblthp === key) {
            return false;
          }
          source.used.fblthp = key;
          return true;
        },
      },
    ),
  );
  defineCard('Hapatra, the Desert Frost', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters').split(' (')[0],
        [THEIR_CREATURE],
        { op: 'tap', t: 0 },
        { op: 'stun', n: 1, t: 0 },
      ),
    ),
  );
  defineCard('Jace, Reality Sculptor', cardDef => {
    // ponytail: the -5/-0 lasts while the creature is attacking rather than until the end of that turn.
    loyal(
      cardDef,
      '−3',
      -3,
      [],
      fn((game, ctx) =>
        untilMyNextTurn(game, ctx.ctrl, permanent =>
          permanent.ctrl !== ctx.ctrl && game.combat?.attackers.some((attacker: any) => attacker.id === permanent.id)
            ? { p: -5, t: 0, kws: [] }
            : undefined,
        ),
      ),
    );
    const abilityLine = line(cardDef, '0:');
    ability(
      cardDef,
      abilityLine,
      { loyalty: 0 },
      makeMode(
        after(abilityLine),
        [],
        fn((game, ctx) => {
          const opp = game.players[1 - ctx.ctrl];
          opp.exile.push(...opp.library.splice(0, Math.max(0, opp.library.length - 1)));
          game.event(`${opp.name}'s library is exiled except for its bottom card.`);
        }),
      ),
      {
        only: (game, _permanent, playerIndex) =>
          mine(game, playerIndex, permanent => sub(game, permanent, 'Jace')).reduce(
            (n: number, permanent: any) => n + (permanent.counters.loyalty ?? 0),
            0,
          ) >= 25
            ? null
            : 'That ability needs twenty-five or more loyalty counters among Jaces you control.',
      },
    );
  });
  defineCard('Lyra, Tolarian Archangel', cardDef => {
    trig(cardDef, 'eachEnd', scripted('Create a 3/3 blue Angel creature token with flying.'), {
      when: (game, source) => game.players[source.ctrl].stats.drawn >= 3,
    });
    ability(
      cardDef,
      line(cardDef, '{3}'),
      { mana: '{3}{U}{U}' },
      makeMode(
        after(line(cardDef, '{3}')),
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'combatDamage',
            test: (event: any) => !!event.perm && event.perm.id === ctx.source,
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: 'Draw two cards.',
            fn: () => game.draw(ctx.ctrl, 2),
          }),
        ),
      ),
    );
  });
  defineCard('Ruric Thar, Biomagus', cardDef =>
    trig(cardDef, 'targeted', scripted('Draw a card.'), {
      when: (_game, source, event) => event.perm === source && event.by !== source.ctrl,
    }),
  );
  defineCard('Samut, Tyrant of Naktamun', cardDef => flag(cardDef, 'splitSecond'));
  defineCard('Tetsuko Umezawa, Fugitive', cardDef => {
    let busy = false; // power and toughness are read through the same static effects this one is part of
    boost(cardDef, (game, source, permanent) => {
      if (busy || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      busy = true;
      const small = game.power(permanent) <= 1 || game.toughness(permanent) <= 1;
      busy = false;
      return small && { p: 0, t: 0, kws: ["can't be blocked"] };
    });
  });
  defineCard('Way of the Cryomancer', cardDef =>
    grant(
      cardDef,
      -3,
      [],
      fn((game, ctx) => {
        let done = false;
        game.turnTrigs.push({
          on: 'cast',
          test: (event: any) => {
            if (done || event.player !== ctx.ctrl || !/instant|sorcery/.test(event.d.types.join())) {
              return false;
            }
            done = true;
            return true;
          },
          ctrl: ctx.ctrl,
          name: cardDef.name,
          text: 'Copy that spell. You may choose new targets for the copy.',
          fn: (event: any) => game.copySpell(event.item, ctx.ctrl),
        });
      }),
    ),
  );
  defineCard('Way of the Mind Sculptor', cardDef =>
    trig(cardDef, 'loyalty', scripted('Draw a card.'), {
      when: (_game, source, event) => event.player === source.ctrl && event.removed >= 2,
    }),
  );

  // ------------------------------------------------------------------ legends: black

  defineCard('Danitha, Spear of Agony', cardDef =>
    trig(cardDef, 'cast', scripted('Put a +1/+1 counter on ~.'), {
      when: (game, source, event) =>
        event.player === source.ctrl &&
        targetsOf(event.item).some(
          type =>
            type === `P${1 - source.ctrl}` ||
            (game.perm(type)?.ctrl === 1 - source.ctrl && game.isCreature(game.perm(type))),
        ),
    }),
  );
  defineCard('Gallia, Tragic Host', cardDef => {
    const others = (game: G, playerIndex: number, card: any) =>
      game.players[playerIndex].graveyard.filter((x: any) => x !== card && def(x.name).types.includes('creature'));
    rise(cardDef, '{4}{B}', { tapped: true, counters: { '+1/+1': 1 } }, undefined, {
      can: (game, permanent, playerIndex) => others(game, playerIndex, permanent.card).length > 0,
      pay: (game, permanent, playerIndex, _paid, next) =>
        game.pickCards(
          playerIndex,
          'Exile another creature card from your graveyard.',
          others(game, playerIndex, permanent.card),
          1,
          1,
          ([card]: any[]) => {
            game.move(card, 'exile');
            next();
          },
        ),
    });
  });
  const BEAST = tokenFx('Create a 4/4 green Beast creature token with trample.');
  defineCard('Garruk, Veiled Butcher', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl !== source.ctrl && game.isCreature(permanent) && { p: 0, t: 0, kws: ['exile instead'] },
    );
    loyal(
      cardDef,
      '+2',
      2,
      [battlefield('creature', { optional: true })],
      fn((game, ctx) => {
        const id = ctx.targets[0];
        if (id) {
          untilMyNextTurn(game, ctx.ctrl, permanent => (permanent.id === id ? { p: -4, t: -1, kws: [] } : undefined));
        }
      }),
    );
    loyal(
      cardDef,
      '−2',
      -2,
      [],
      fn((game, ctx) => {
        // Each player chooses, and then the creatures are sacrificed at the same time.
        const chosen: any[] = [];
        eachPlayer(
          ctx.ctrl,
          (playerIndex, next) => {
            const cards = creatures(game, playerIndex).filter((x: any) => game.canSacrifice(x));
            if (!cards.length) {
              next();
              return;
            }
            game.pickPerms(playerIndex, 'Sacrifice a creature.', cards, 1, 1, ([permanent]: any[]) => {
              chosen.push(permanent);
              next();
            });
          },
          () => {
            const gone = game.sacrificeAll(chosen);
            if (gone.some((permanent: any) => permanent.ctrl === ctx.ctrl)) {
              make(game, ctx, BEAST);
            }
          },
        );
      }),
    );
    loyal(
      cardDef,
      '−3',
      -3,
      [],
      fn((game, ctx) => {
        const opp = 1 - ctx.ctrl;
        const { hand } = game.players[opp];
        const n = Math.min(2, hand.length);
        game.pickCards(opp, `Discard ${n} card(s).`, hand, n, n, (cards: any[]) => {
          game.discardCards(opp, cards);
          if (cards.filter(card => !isLand(def(card.name))).length < 2) {
            game.draw(ctx.ctrl, 1);
          }
        });
      }),
    );
  });
  defineCard('Gideon the Oathless', cardDef => {
    const ping = (text: string) =>
      makeMode(
        text,
        [],
        fn((game, ctx) => burn(game, ctx, 1 - ctx.ctrl, 1)),
      );
    trig(cardDef, 'creatureEnters', ping(lineWith(cardDef, 'creature an opponent controls enters')), {
      when: (_game, source, event) => event.perm.ctrl !== source.ctrl,
    });
    trig(cardDef, 'loyalty', ping(lineWith(cardDef, 'activates a loyalty ability')), {
      when: (_game, source, event) => event.player !== source.ctrl,
    });
  });
  defineCard('Liliana the Repentant', cardDef => {
    const abilityLine = line(cardDef, 'Exhaust');
    ability(
      cardDef,
      abilityLine,
      {
        mana: '{5}{B}',
        extra: {
          can: (_game: G, permanent: any) => !permanent.used.exhausted,
          pay: (_game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
            permanent.used.exhausted = true;
            next();
          },
        },
      },
      makeMode(
        after(abilityLine).split(' (')[0],
        [
          graveyardTarget('creature or planeswalker card in your graveyard', x =>
            x.types.some(type => type === 'creature' || type === 'planeswalker'),
          ),
        ],
        { op: 'reanimate', t: 0 },
        ...effectsOf('Put a +1/+1 counter on ~.'),
      ),
      { sorcery: true },
    );
  });
  defineCard('Loot, the Anomaly', cardDef => {
    flag(cardDef, 'absPower');
    ability(
      cardDef,
      line(cardDef, 'Threshold'),
      {
        extra: sacOne(
          'another creature or planeswalker',
          (game, x, permanent) => x !== permanent && (game.isCreature(x) || game.hasType(x, 'planeswalker')),
        ),
      },
      scripted('~ gets -2/-0 until end of turn.'),
      {
        only: (game, _permanent, playerIndex) =>
          game.players[playerIndex].graveyard.length >= 7
            ? null
            : 'That ability needs seven or more cards in your graveyard.',
      },
    );
  });
  defineCard('Mabel, Bitter Recluse', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [battlefield('another creature or planeswalker')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const opts = Object.entries(permanent.counters).flatMap(([k, n]) =>
            Array.from({ length: Math.min(3, n as number) }, (_, i) => ({ id: `${k}#${i}`, label: `a ${k} counter` })),
          );
          if (opts.length) {
            game.choose(
              ctx.ctrl,
              `Remove up to three counters from ${game.label(permanent)}.`,
              opts,
              0,
              3,
              (ids: string[]) => {
                for (const id of ids) {
                  permanent.counters[id.split('#')[0]] -= 1;
                }
              },
            );
          }
        }),
      ),
    ),
  );
  defineCard('Proft, Sinister Mastermind', cardDef => {
    hooks(cardDef).castable = (game, playerIndex) =>
      game.players[playerIndex].graveyard.length >= 7
        ? null
        : `${cardDef.name} can be cast only with seven or more cards in your graveyard.`;
  });
  defineCard('Teyo, Diamondblade Mage', cardDef => teyo(cardDef, 'deathtouch'));
  defineCard('Winter, Tormented Loner', cardDef =>
    self(cardDef, (game, source) => ({
      p: game.players[source.ctrl].graveyard.filter((card: any) =>
        def(card.name).types.some(type => type === 'creature' || type === 'planeswalker'),
      ).length,
      t: 0,
      kws: [],
    })),
  );

  // ------------------------------------------------------------------ legends: red

  defineCard('Ajani Unrelenting', cardDef => {
    loyal(
      cardDef,
      '+1',
      1,
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          eot(permanent, { p: 1, kws: ['haste'] });
        }
      }),
    );
    loyal(
      cardDef,
      '−2',
      -2,
      [],
      fn((game, ctx) => {
        game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
        game.draw(ctx.ctrl, creatures(game, ctx.ctrl).length);
      }),
    );
    loyal(
      cardDef,
      '−3',
      -3,
      [],
      fn((game, ctx) => {
        for (const permanent of game.battlefield.filter(
          (x: any) => game.isCreature(x) && !(x.token && x.ctrl === ctx.ctrl),
        )) {
          game.damagePerm(permanent, 4, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    );
  });
  defineCard('Arni, Renowned Champion', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { p: game.here(ctx.ev.perm) ? game.power(ctx.ev.perm) : 0 });
          }
        }),
      ),
      { when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl },
    ),
  );
  defineCard('Chandra, Torch of Defiance', cardDef => {
    loyal(
      cardDef,
      '+1: Exile',
      1,
      [],
      fn((game, ctx) => {
        const me = game.players[ctx.ctrl];
        const card = me.library.shift();
        const miss = () => burn(game, ctx, 1 - ctx.ctrl, 2);
        if (!card) {
          miss();
          return;
        }
        me.exile.push(card);
        game.event(`${me.name} exiles ${card.name}.`);
        game.may(
          ctx.ctrl,
          `Cast ${card.name}? If you don't, ${cardDef.name} deals 2 damage to each opponent.`,
          () => game.castFree(ctx.ctrl, card, { pay: true, otherwise: miss }),
          miss,
        );
      }),
    );
    loyal(
      cardDef,
      '−7',
      -7,
      [],
      emblem(cardDef, { triggers: [{ on: 'cast', modes: [scripted('~ deals 5 damage to any target.')] }] }),
    );
  });
  defineCard('Jiang Yanggu, Alone', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        lineWith(cardDef, 'alone'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const { hand } = game.players[me];
          game.pickCards(me, 'Discard a card.', hand, Math.min(1, hand.length), 1, (cards: any[]) => {
            game.discardCards(me, cards);
            game.draw(me, 1);
            const n = game.players[me].stats.discarded ?? 0;
            if (n && game.here(ctx.ev.perm)) {
              game.putCounters(ctx.ev.perm, '+1/+1', n);
            }
          });
        }),
      ),
      { when: alone },
    ),
  );
  defineCard('Koth, the Geomancer', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        lineWith(cardDef, 'Landfall'),
        [],
        fn((game, ctx) => {
          burn(game, ctx, 1 - ctx.ctrl, 1);
          if (sub(game, ctx.ev.perm, 'Mountain')) {
            addMana(game, ctx.ctrl, 'R', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Tetsuko Umezawa, Pursuer', cardDef =>
    trig(
      cardDef,
      'blocks',
      makeMode(
        lineWith(cardDef, 'blocks'),
        [],
        fn((game, ctx) => burn(game, ctx, 1 - ctx.ctrl, 1)),
      ),
      {
        when: (game, source, event) =>
          event.perm.ctrl !== source.ctrl && (game.power(event.perm) <= 1 || game.toughness(event.perm) <= 1),
      },
    ),
  );
  defineCard('Tomik, Izzet Sparkmage', cardDef => flag(cardDef, 'noncombatPlus1'));
  defineCard('Way of the Warlord', cardDef =>
    grant(
      cardDef,
      -4,
      [battlefield('creature or planeswalker', { optional: true }), { zone: 'player' }],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const targetPlayer = playerOf(ctx.targets[1]);
        if (permanent) {
          game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
        if (targetPlayer !== undefined) {
          burn(game, ctx, targetPlayer, 2);
        }
      }),
    ),
  );
  defineCard('Winter, Team Player', cardDef => flag(cardDef, 'convoke'));

  // ------------------------------------------------------------------ legends: green

  const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
  defineCard('Edgar, Moonlit Sovereign', cardDef =>
    trig(cardDef, 'endStep', scripted('Put two +1/+1 counters on ~.'), {
      when: (game, source, event) => event.player === source.ctrl && !game.players[source.ctrl].stats.spells,
    }),
  );
  defineCard('Fblthp, Knows the Way', cardDef => {
    // ponytail: only his power is set by domain; his toughness stays the printed 2.
    self(cardDef, (game, source) => ({
      p: BASICS.filter(type => game.lands(source.ctrl).some((land: any) => sub(game, land, type))).length,
      t: 0,
      kws: [],
    }));
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          const x = ctx.x ?? 0;
          const found = me.library.filter((card: any) => def(card.name).types.includes('land') && def(card.name).basic);
          const byName = [...new Map(found.map((card: any) => [card.name, card])).values()];
          game.pickCards(
            ctx.ctrl,
            `Search your library for up to ${x} basic land cards with different names.`,
            byName,
            0,
            x,
            (cards: any[]) => {
              for (const card of cards) {
                if (game.take(card)) {
                  me.hand.push(card);
                }
              }
              game.event(`${me.name} searches their library and takes ${names(cards)}.`);
              game.shuffle(me.library);
            },
          );
        }),
      ),
    );
  });
  defineCard('Garruk, Curse Breaker', cardDef => {
    trig(cardDef, 'creatureEnters', scripted('Draw a card.'), {
      when: (game, source, event) => event.perm.ctrl === source.ctrl && game.power(event.perm) >= 4,
    });
    loyal(
      cardDef,
      '+2',
      2,
      [battlefield('land', { optional: true }), battlefield('land', { optional: true })],
      { op: 'untap', t: 0 },
      { op: 'untap', t: 1 },
    );
    // With two players, your creatures attack an opponent only on your own turn, so this lasts for the rest of this turn.
    loyal(
      cardDef,
      '−4',
      -4,
      [],
      fn((game, ctx) =>
        game.turnTrigs.push({
          on: 'attackAny',
          test: (event: any) => event.player === ctx.ctrl,
          ctrl: ctx.ctrl,
          name: cardDef.name,
          text: 'Those creatures get +2/+2 and gain trample until end of turn.',
          fn: () => {
            for (const attacker of game.combat?.attackers ?? []) {
              if (!attacker.target && game.perm(attacker.id)) {
                eot(game.perm(attacker.id), { p: 2, t: 2, kws: ['trample'] });
              }
            }
          },
        }),
      ),
    );
  });
  const MOWU = namedToken('Mowu', {
    types: ['creature'],
    subtypes: ['Dog'],
    colors: ['G'],
    legendary: true,
    power: 3,
    toughness: 3,
  });
  defineCard('Jiang Yanggu, Never Alone', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, MOWU)),
      ),
    );
    trig(
      cardDef,
      'endStep',
      makeMode(
        lineWith(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, x => x.token)) {
            game.untap(permanent);
          }
        }),
      ),
    );
  });
  // ponytail: this is an ordinary activated ability, so it uses the stack; the printed one is a mana ability.
  defineCard('Loot, the Nexus', cardDef =>
    oneColorMana(
      cardDef,
      cardDef.text,
      (game, permanent) => new Set(creatures(game, permanent.ctrl).map((x: any) => game.power(x))).size,
    ),
  );
  defineCard('Pia, Aether Ascetic', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const me = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            'You may discard a card to search for an enchantment card.',
            me.hand,
            0,
            1,
            (cards: any[]) => {
              if (!cards.length) {
                return;
              }
              game.discardCards(ctx.ctrl, cards);
              searchRevealed(
                game,
                ctx.ctrl,
                'an enchantment card',
                x => x.types.includes('enchantment'),
                card => me.hand.push(card),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Ruric Thar, Magecrusher', cardDef =>
    self(cardDef, (_game, source) => !source.used.dealt && { p: 0, t: 0, kws: ['hexproof'] }),
  );
  defineCard('Titanbones, Towering Heart', cardDef => {
    cardDef.gyTrigs = [
      {
        on: 'discarded',
        when: (_game, source, event) => event.card === source.card,
        modes: [scripted('You gain 3 life.')],
      },
    ];
  });
  defineCard('Way of the Paradox', cardDef =>
    trig(
      cardDef,
      'loyalty',
      makeMode(
        lineWith(cardDef, 'loyalty ability'),
        [],
        fn((game, ctx) => {
          game.life(ctx.ctrl, 1);
          game.bump(ctx.ctrl, 'extraLand');
        }),
      ),
    ),
  );
  defineCard('Yoshimaru, Scrappy Stray', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters').split(' (')[0],
        [battlefield('another creature you control'), THEIR_CREATURE],
        {
          op: 'fight',
          t: 0,
          t2: 1,
        },
      ),
    ),
  );

  // ------------------------------------------------------------------ legends: several colours

  defineCard('Hapatra, the Desert Fang', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [THEIR_CREATURE],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const x = greatest(game.players[ctx.ctrl].graveyard.map((card: any) => def(card.name).mv));
          if (permanent && x) {
            game.putCounters(permanent, '-1/-1', x);
          }
        }),
      ),
    ),
  );
  defineCard('Karn, Gilded Guardian', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const colors = mine(
            game,
            ctx.ctrl,
            permanent => permanent.id !== ctx.source && game.hasType(permanent, 'artifact'),
          ).flatMap((permanent: any) => game.defOf(permanent).colors);
          game.draw(ctx.ctrl, new Set(colors).size);
        }),
      ),
    ),
  );
  defineCard('Kiora of Salt and Sand', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        lineWith(cardDef, 'Whenever you attack'),
        [battlefield('attacking creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.untap(permanent);
          eot(permanent, { kws: ["can't be blocked"] });
        }),
      ),
      { when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].stats.loyalty > 0 },
    ),
  );
  defineCard('Tam, the Possibility', cardDef =>
    ability(
      cardDef,
      line(cardDef, '{W}'),
      { mana: '{W}{U}{B}{R}{G}', tap: true },
      makeMode(
        after(line(cardDef, '{W}')).split(' (')[0],
        [],
        fn((game, ctx) => {
          const x = new Set(walkers(game, ctx.ctrl).flatMap((permanent: any) => game.subtypes(permanent))).size;
          // Each proliferate is its own choice of permanents that already have counters.
          const once = (left: number) => {
            const permanents = game.battlefield.filter(hasCounter);
            if (left <= 0 || !permanents.length) {
              return;
            }
            game.pickPerms(
              ctx.ctrl,
              `Proliferate (${left} left): choose permanents to give another counter of each kind they have.`,
              permanents,
              0,
              permanents.length,
              (cards: any[]) => {
                for (const permanent of cards) {
                  for (const [k, n] of Object.entries(permanent.counters)) {
                    if ((n as number) > 0) {
                      game.putCounters(permanent, k, 1);
                    }
                  }
                }
                once(left - 1);
              },
            );
          };
          once(x);
        }),
      ),
    ),
  );
  const SCULPTURE = namedToken('Sculpture Treasure', {
    types: ['artifact', 'creature'],
    subtypes: ['Sculpture', 'Treasure'],
    power: 1,
    toughness: 1,
    mana: [{ colors: WUBRG, sac: true }],
  });
  defineCard('Vraska, Soul of Stone', cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        lineWith(cardDef, 'noncreature spell'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, SCULPTURE)),
      ),
    ),
  );
  defineCard('Vraska, the Cutting Glare', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters').split(' (')[0],
        [battlefield('permanent an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.destroy(permanent);
          createNamed(game, permanent.ctrl, 'Treasure');
        }),
      ),
      { when: (game, source, event) => event.perm === source && game.lands(source.ctrl).length >= 6 },
    ),
  );

  // ------------------------------------------------------------------ cards built on cast permissions and copies

  defineCard('Emrakul, the Exigent Doom', cardDef => {
    const text = line(cardDef, '{3}, Exile');
    zoneAb(
      cardDef,
      'hand',
      text,
      '{3}',
      'exile',
      makeMode(
        text,
        [battlefield('land')],
        fn((game, ctx) => {
          const { card } = ctx.paid;
          const land = game.perm(ctx.targets[0]);
          // The land's ability ends as the card is cast from exile, so it stays for good if the card, as the object it
          // is there now, never is.
          let cast = false;
          const onUse = () => {
            cast = true;
          };
          if (game.same(ctx.paid.ref)) {
            game.grant(card, { by: ctx.ctrl, zone: 'exile', spellOnly: true, onUse });
          }
          game.lasting.push({
            until: () => cast,
            boost: (permanent: any) => (permanent === land ? { p: 0, t: 0, kws: [], mana: [['C'], ['C']] } : undefined),
          });
        }),
      ),
    );
  });
  defineCard('Extrapolate the Impossible', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const side: string[] = game.players[me].side;
          const opt = (n: string) => ({ id: n, label: n });
          const differ = [...new Set(side)];
          if (differ.length < 2) {
            game.event(`${game.pname(me)} owns fewer than two differently named cards outside the game.`);
            return;
          }
          game.choose(
            me,
            'You may reveal exactly two cards with different names from your sideboard. Choose two of them, or none.',
            differ.map(opt),
            0,
            2,
            (ids: string[]) => {
              if (ids.length !== 2) {
                return;
              }
              game.event(`${game.pname(me)} reveals ${ids.join(' and ')} from outside the game.`);
              game.choose(
                1 - me,
                `Choose which of these ${game.pname(me)} puts into their hand.`,
                ids.map(opt),
                1,
                1,
                ([n]: string[]) => {
                  side.splice(side.indexOf(n), 1);
                  game.players[me].hand.push(game.newCard(n, me));
                  game.event(`${game.pname(1 - me)} chooses ${n}, which ${game.pname(me)} puts into their hand.`);
                },
                true,
              );
            },
            true,
          );
        }),
      ),
    ),
  );
  defineCard('Uldaros Theorix', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        lineWith(cardDef, 'enters'),
        // "Up to one target nonland card of each card type": one optional target for each type a card can have.
        ['artifact', 'battle', 'creature', 'enchantment', 'instant', 'kindred', 'planeswalker', 'sorcery'].map(type =>
          graveyardTarget(`${type} card in your graveyard`, x => x.types.includes(type) && !isLand(x), true, true),
        ),
        fn((game, ctx) => {
          const cards = [...new Set(ctx.targets.filter(Boolean))].map(id => game.gyCard(id)).filter(Boolean);
          if (!cards.length) {
            return;
          }
          for (const card of cards) {
            game.move(card, 'exile');
          }
          game.event(`${names(cards)} ${cards.length > 1 ? 'are' : 'is'} exiled from the graveyard and copied.`);
          game.castAmong(ctx.ctrl, cards, { total: 6, copy: true });
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by !== undefined },
    ),
  );
}

export const fra: SetPlugin = {
  code: 'fra',
  name: 'Reality Fracture',
  draftable: true,
  mechanics: [cycling, minus, prepare],
  cards: finishCards,
};
