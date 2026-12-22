// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.

import type { CardDef, Mode, Trigger } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { beam } from '../mechanics/beam.ts';
import { cycling } from '../mechanics/cycling.ts';
import { saga } from '../mechanics/saga.ts';
import { station } from '../mechanics/station.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  battlefield,
  bearerAttacks,
  both,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  effectsOf,
  enterRestBottom,
  eot,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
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
  onStack,
  pairs,
  sacOne,
  scripted,
  search,
  searchRevealed,
  show,
  spell,
  tapN,
  tokenFx,
  trig,
  yours,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // Looks at the top n cards, takes up to one that passes the test, and puts the rest away.
  const dig = (
    game: G,
    playerIndex: number,
    n: number,
    test: (cardDef: CardDef) => boolean,
    options: { to?: 'hand' | 'bfTapped'; rest: 'bottom' | 'graveyard'; must?: boolean },
  ) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    const dest = options.to === 'bfTapped' ? 'put onto the battlefield tapped' : 'put into your hand';
    game.pickCards(
      playerIndex,
      `You see ${names(top)}. Choose ${options.must ? 'a card' : 'up to one card'} to ${dest}; the rest go ${options.rest === 'bottom' ? 'on the bottom of your library in a random order' : 'to your graveyard'}.`,
      top.filter((card: any) => test(def(card.name))),
      options.must ? 1 : 0,
      1,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          if (options.to === 'bfTapped') {
            game.enter(card, playerIndex, { tapped: true });
          } else {
            player.hand.push(card);
          }
          game.event(
            `${player.name} takes ${options.to === 'bfTapped' || options.rest === 'graveyard' ? card.name : 'a card'}.`,
          );
        }
        if (options.rest === 'graveyard') {
          for (const gone of top) {
            game.bury(gone);
          }
        } else {
          game.bottomRandom(playerIndex, top);
        }
      },
    );
  };
  // Exiles a permanent and returns its card to the battlefield at the beginning of the next end step.
  const blink = (game: G, permanent: any, ctx: Ctx) => {
    const { card } = permanent;
    const { token } = permanent;
    game.leave(permanent, 'exile');
    if (!token) {
      game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
        if (game.players[card.owner].exile.includes(card) && game.take(card)) {
          game.enter(card, card.owner);
        }
      });
    }
  };
  const noMaxHand = (game: G, playerIndex: number) => {
    game.players[playerIndex].noMax = game.turn + 1;
  };

  // ------------------------------------------------------------------ spells and modal cards

  defineCard('70,000 Light-Years from Home', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield(cardDef.text.slice(13, 35))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const who = permanent.ctrl;
          game.leave(permanent, 'exile');
          searchRevealed(
            game,
            who,
            'a basic land card',
            x => x.basic && isLand(x),
            card => game.players[who].hand.push(card),
          );
        }),
      ),
    ),
  );
  defineCard('Federation Field Medic', cardDef =>
    trig(cardDef, 'etb', [
      scripted(cardDef.text.slice(52, 129)),
      makeMode(
        cardDef.text.slice(132, 192),
        [],
        fn((game, ctx) => mine(game, ctx.ctrl, hasCounter).length && game.draw(ctx.ctrl, 1)),
      ),
    ]),
  );
  defineCard('Federation Resupply', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.slice(0, 111),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            cardDef.text.slice(24, 62),
            x => ['Aura', 'Equipment', 'Spacecraft'].some(type => x.subtypes.includes(type)),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('The Needs of the Many', cardDef => {
    cardDef.addSac = filterOf('creature');
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { kws: ['hexproof', 'indestructible'] });
          }
          game.players[ctx.ctrl].stats.hexproof = 1;
          game.players[ctx.ctrl].stats.prevent = 1;
          ctx.item.exileAfter = true;
        }),
      ),
    );
  });
  defineCard('Pure Energy', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.slice(0, 64),
        [battlefield('creature'), battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanents = ctx.targets.map((type: string) => game.perm(type)).filter(Boolean);
          if (permanents.length === 1) {
            game.putCounters(permanents[0], '+1/+1', 2);
          } else {
            for (const permanent of permanents) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Shields Up!', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield(cardDef.text.slice(7, 39))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['hexproof', 'indestructible'] });
          if (game.isCreature(permanent)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard("There's Coffee in that Nebula", cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 5, x => x.subtypes.includes('Plains') || (!isLand(x) && isPermanent(x) && x.mv <= 3), {
            rest: 'bottom',
          }),
        ),
      ),
    ),
  );
  defineCard('The Caretaker', cardDef =>
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        [
          'Target opponent exiles cards from the top of their library until they exile a nonland card.',
          cardDef.text.slice(181, 233),
        ].join(' '),
        [OPP],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          const { hit, rest } = game.digUntil(opp, (x: CardDef) => !isLand(x));
          game.players[opp].exile.push(...rest, ...hit);
          game.event(`${game.pname(opp)} exiles ${names([...rest, ...hit])} from the top of their library.`);
          if (hit[0] && def(hit[0].name).supported) {
            game.may(ctx.ctrl, `Cast ${hit[0].name} without paying its mana cost?`, () =>
              game.castFree(ctx.ctrl, hit[0]),
            );
          }
        }),
      ),
      { when: (game, source) => game.players[source.ctrl].stats.dilemmas > 0 },
    ),
  );
  defineCard('Deep Space Scan', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        ...effectsOf(cardDef.text.slice(21, 96)),
        fn((game, ctx) => noMaxHand(game, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Guidance Failure', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) =>
      game.combat?.attackers.some((attacker: any) => attacker.id === targets[0]) ? 1 : 0;
    spell(
      cardDef,
      makeMode(
        cardDef.text.slice(71, 171),
        [battlefield(cardDef.text.slice(78, 100))],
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
              ([id]: string[]) => game.leave(permanent, id),
            );
          }
        }),
      ),
    );
  });
  defineCard('Highly Illogical', cardDef => {
    cardDef.kicker = { mana: parseCost('{1}{U}'), text: '{1}{U}' };
    const manaValueOf = (game: G, id: string | null) =>
      def(game.stack.find((item: any) => item.id === id)?.card?.name)?.mv ?? 0;
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      !choice.kicked && manaValueOf(game, choice.targets[0]) > 2
        ? 'Without its kicker, Highly Illogical can only target a spell with mana value 2 or less.'
        : null;
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[1],
        [onStack('a spell (mana value 2 or less unless kicked)', item => item.kind === 'spell')],
        fn((game, ctx) => {
          if (ctx.kicked || manaValueOf(game, ctx.targets[0]) <= 2) {
            game.exec({ op: 'counter', t: 0 }, ctx);
          }
        }),
      ),
    );
  });
  defineCard('Jett Reno, Problem Solver', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        "Surveil 1. If Jett Reno's power is 4 or greater, instead draw a card.",
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          const power = permanent ? game.power(permanent) : (game.lki(ctx.source)?.power ?? 0);
          game.exec(power >= 4 ? { op: 'draw', n: 1 } : { op: 'surveil', n: 1 }, ctx);
        }),
      ),
    ),
  );
  defineCard('Kobayashi Maru Scenario', cardDef => {
    const once = (mode: Mode, name: string): Mode => ({
      ...mode,
      name,
      ok: (_game, source) => !source?.note?.includes(name),
      effects: [
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            source.note = [...(source.note ?? []), name];
          }
        }),
        ...mode.effects,
      ],
    });
    trig(cardDef, 'upkeep', [
      once(
        makeMode(cardDef.text.slice(79, 179), [battlefield(cardDef.text.slice(103, 158), { optional: true })], {
          op: 'bounce',
          t: 0,
        }),
        'Hail',
      ),
      once(scripted('Draw two cards.'), 'Sensors'),
      once(scripted(cardDef.text.slice(222, 265)), 'Transport'),
      once(
        makeMode(
          'You lose the game.',
          [],
          fn((game, ctx) => game.win(1 - ctx.ctrl, `${game.pname(ctx.ctrl)} abandons ship.`)),
        ),
        'Abandon Ship',
      ),
    ]);
  });
  defineCard('Rules of Acquisition', cardDef =>
    spell(
      cardDef,
      {
        ...makeMode(
          cardDef.text.slice(37, 132),
          [battlefield(cardDef.text.slice(60, 98))],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (!permanent) {
              return;
            }
            game.gainControl(permanent, ctx.ctrl);
            game.draw(1 - ctx.ctrl, 3);
          }),
        ),
        name: 'Follow the 3rd Rule',
      },
      {
        ...makeMode(
          cardDef.text.slice(158, 262),
          [OPP, battlefield(cardDef.text.slice(198, 227))],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[1]);
            if (!permanent || !ctx.targets[0]) {
              return;
            }
            game.gainControl(permanent, 1 - ctx.ctrl);
            game.draw(ctx.ctrl, 3);
          }),
        ),
        name: cardDef.text.slice(135, 155),
      },
    ),
  );
  defineCard("Subcommander T'Pol", cardDef =>
    trig(cardDef, 'etb', [
      makeMode(
        cardDef.text.slice(53, 99),
        [onStack('an activated or triggered ability on the stack', item => item.kind === 'ability')],
        {
          op: 'counter',
          t: 0,
        },
      ),
      makeMode(
        cardDef.text.slice(102, 170),
        [battlefield(cardDef.text.slice(123, 143), { optional: true })],
        { op: 'tap', t: 0 },
        { op: 'stun', t: 0, n: 1 },
      ),
    ]),
  );
  defineCard('Test of Priorities', cardDef =>
    spell(cardDef, scripted(cardDef.text.slice(34, 62), 'Power to Engines'), {
      ...makeMode(
        cardDef.text.slice(89, 224),
        [battlefield(cardDef.text.slice(102, 122))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
      name: cardDef.text.slice(65, 86),
    }),
  );
  defineCard("V'Ger, the Intruder", cardDef => {
    const modes = [
      makeMode(
        cardDef.text.slice(56, 105),
        [OPP],
        fn((game, ctx) =>
          show(game, ctx.ctrl, `${game.pname(1 - ctx.ctrl)}'s hand: ${names(game.players[1 - ctx.ctrl].hand)}.`, () =>
            game.draw(ctx.ctrl, 1),
          ),
        ),
      ),
      makeMode(
        cardDef.text.slice(108, 172),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.lasting.push({
            until: (x: G) => x.active === me,
            boost: (permanent: any) =>
              permanent.ctrl !== me && game.isCreature(permanent) ? { p: -1, t: 0, kws: [] } : undefined,
          });
        }),
      ),
    ];
    trig(cardDef, 'etb', modes);
    trig(cardDef, 'attacks', modes);
  });
  // ponytail: the exiled cards are not hidden from the other player, since the engine has no face-down exile.
  defineCard('Vulcan Mind-Meld', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [OPP],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const opp = 1 - me;
          const exile = (from: number, exiler: number, n: number) => {
            const cards = game.players[from].library.splice(0, n);
            game.players[from].exile.push(...cards);
            for (const card of cards) {
              game.grant(card, { by: exiler, zone: 'exile', any: true });
            }
            game.event(
              `${game.pname(exiler)} exiles ${names(cards)} from the top of ${game.pname(from)}'s library and may play ${cards.length === 1 ? 'it' : 'them'}.`,
            );
          };
          exile(me, opp, 1);
          exile(opp, me, 2);
        }),
      ),
    ),
  );
  defineCard('Wesley Crusher, Starfleet Cadet', cardDef =>
    trig(
      cardDef,
      'etb',
      pairs([
        makeMode(
          cardDef.text.slice(49, 113),
          [
            onStack(
              'a noncreature spell',
              item => item.kind === 'spell' && !def(item.card.name).types.includes('creature'),
            ),
          ],
          { op: 'counter', t: 0, unless: 2 },
        ),
        scripted(cardDef.text.slice(116, 185)),
        makeMode(
          cardDef.text.slice(188, 231),
          [battlefield('creature')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              eot(permanent, { kws: ["can't be blocked"] });
            }
          }),
        ),
        makeMode(
          cardDef.text.slice(234, 289),
          [{ zone: 'player' }],
          { op: 'draw', n: 2, t: 0 },
          { op: 'discard', n: 2, t: 0 },
        ),
      ]),
    ),
  );
  defineCard(
    'Commander Raffi Musiker',
    cardDef =>
      cardDef.triggers.length ||
      trig(cardDef, 'etb', [
        makeMode(
          cardDef.text.slice(46, 108),
          [graveyardTarget('a card in a graveyard', () => true, false, true)],
          { op: 'exileCard', t: 0 },
          { op: 'life', n: 2 },
        ),
        scripted(cardDef.text.slice(111, 140)),
      ]),
  );
  defineCard('The Destruction of Praxis', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        ...effectsOf(cardDef.text.slice(21, 125)),
        fn((game, ctx) => {
          if (game.snw(ctx.ctrl) >= 6) {
            game.run(effectsOf('Create two 2/1 red Klingon Warrior creature tokens with haste.'), ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Eject the Warp Core', cardDef => {
    cardDef.kicker = { sac: filterOf(cardDef.text.slice(20, 40)), text: cardDef.text.slice(51, 84) };
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[1],
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = ctx.kicked ? -6 : -2;
          if (permanent) {
            eot(permanent, { p: n, t: n });
          }
        }),
      ),
    );
  });
  defineCard('Gabriel Lorca, Mirror Menace', cardDef => {
    cardDef.gyTrigs = [
      {
        on: 'dilemma',
        when: (_game, source, event) => event.player === source.ctrl,
        modes: [
          makeMode(
            'You may pay {B}. If you do, return Gabriel Lorca from your graveyard to your hand.',
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              const plan = () => game.plan(ctx.ctrl, parseCost('{B}'));
              if (game.same(ctx.ev.ref) && plan()) {
                game.may(ctx.ctrl, 'Pay {B} to return Gabriel Lorca from your graveyard to your hand?', () => {
                  const paid = plan();
                  if (!paid) {
                    return;
                  }
                  game.pay(ctx.ctrl, paid);
                  game.move(card, 'hand');
                  game.event(`${game.pname(ctx.ctrl)} pays {B} and returns Gabriel Lorca to their hand.`);
                });
              }
            }),
          ),
        ],
      },
    ];
  });
  defineCard('A Good Day to Die', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const me = ctx.ctrl;
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 2 });
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: me,
            name: cardDef.name,
            text: 'Draw a card.',
            fn: () => game.draw(me, 1),
          });
        }),
      ),
    ),
  );
  defineCard('Pattern Buffer Preservation', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 2, () => true, { rest: 'graveyard', must: true })),
      ),
    ),
  );
  defineCard('Resistance Is Futile', cardDef =>
    spell(
      cardDef,
      scripted(cardDef.text.slice(15, 51)),
      makeMode(
        cardDef.text.slice(54, 156),
        [
          graveyardTarget(
            'an artifact creature card with mana value 3 or less in your graveyard',
            x => x.types.includes('artifact') && x.types.includes('creature') && x.mv <= 3,
          ),
        ],
        { op: 'reanimate', t: 0 },
      ),
    ),
  );
  defineCard('Stray from History', cardDef => {
    const targetOf = (optional: boolean) =>
      graveyardTarget(
        'a creature or Spacecraft card in your graveyard',
        x => x.types.includes('creature') || x.subtypes.includes('Spacecraft'),
        true,
        optional,
      );
    spell(
      cardDef,
      {
        ...makeMode(
          cardDef.text.slice(34, 125),
          [targetOf(false), targetOf(true)],
          { op: 'raise', t: 0 },
          { op: 'raise', t: 1 },
        ),
        name: 'Rewrite the Past',
      },
      {
        ...makeMode(
          cardDef.text.slice(150, 237),
          [OPP],
          fn((game, ctx) => {
            const opp = game.players[1 - ctx.ctrl];
            game.event(`${opp.name} reveals their hand: ${names(opp.hand)}.`);
            game.pickCards(
              ctx.ctrl,
              `Choose a nonland card from ${opp.name}'s hand to exile.`,
              opp.hand.filter((card: any) => !isLand(def(card.name))),
              1,
              1,
              (cards: any[]) => {
                for (const card of cards) {
                  game.move(card, 'exile');
                  game.event(`${card.name} is exiled from ${opp.name}'s hand.`);
                }
              },
            );
          }),
        ),
        name: 'Repair the Timeline',
      },
    );
  });
  defineCard('Tell Me What You See', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        ['Target opponent may have you draw a card.', cardDef.text.slice(72, 122)].join(' '),
        [OPP],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.may(
            1 - me,
            `Have ${game.pname(me)} draw a card? If you don't, you lose 4 life and they surveil 1.`,
            () => game.draw(me, 1),
            () => {
              game.life(1 - me, -4);
              game.exec({ op: 'surveil', n: 1 }, ctx);
            },
          );
        }),
      ),
    );
    trig(
      cardDef,
      'dilemma',
      makeMode(
        "You may return Tell Me What You See to its owner's hand.",
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            game.may(
              ctx.ctrl,
              "Return Tell Me What You See to its owner's hand?",
              () => game.here(permanent) && game.leave(permanent, 'hand'),
            );
          }
        }),
      ),
    );
  });
  defineCard('Brazen Bluff', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [
          onStack(
            'a noncreature spell an opponent controls',
            (item, ctrl) =>
              item.kind === 'spell' && item.ctrl !== ctrl && !def(item.card.name).types.includes('creature'),
          ),
        ],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          const me = ctx.ctrl;
          if (!item) {
            return;
          }
          game.may(
            item.ctrl,
            `Exile your spell ${item.name}? If you don't, ${game.pname(me)} may cast a noncreature spell from their hand without paying its mana cost.`,
            () => {
              game.stack = game.stack.filter((stackItem: any) => stackItem !== item);
              if (!item.copy) {
                game.players[item.card.owner].exile.push(item.card);
              }
              game.event(`${item.name} is exiled.`);
            },
            () =>
              game.pickCards(
                me,
                'You may cast a noncreature spell from your hand without paying its mana cost.',
                game.players[me].hand.filter(
                  (card: any) =>
                    !isLand(def(card.name)) && !def(card.name).types.includes('creature') && def(card.name).supported,
                ),
                0,
                1,
                (cards: any[]) => {
                  for (const card of cards) {
                    game.castFree(me, card);
                  }
                },
              ),
          );
        }),
      ),
    ),
  );
  defineCard('Captain James T. Kirk', cardDef => {
    const modes = [
      scripted(cardDef.text.slice(113, 146)),
      scripted(cardDef.text.slice(149, 189)),
      scripted(cardDef.text.slice(192, 242)),
    ];
    const more = [...pairs(modes), both(both(modes[0], modes[1]), modes[2])].map(mode => ({
      ...mode,
      ok: (game: G, _source: any, ctrl: number) => !game.players[ctrl].hand.length,
    }));
    cardDef.triggers = cardDef.triggers.filter(trigger => !['etb', 'attacks'].includes(trigger.on));
    trig(cardDef, 'etb', [...modes, ...more]);
    trig(cardDef, 'attacks', [...modes, ...more]);
  });
  defineCard('Dominion Infiltration', cardDef => {
    const slot = battlefield('creature an opponent controls', { optional: true });
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      choice.targets.filter(Boolean).length === choice.x
        ? null
        : `Dominion Infiltration needs exactly X targets: you chose X = ${choice.x}.`;
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [slot, slot, slot, slot, slot, slot],
        fn((game, ctx) => {
          const made: any[] = [];
          const originals = [...new Set(ctx.targets as string[])].map(type => game.perm(type)).filter(Boolean);
          for (const permanent of originals) {
            game.copyToken(permanent, ctx.ctrl, { kws: ['changeling', 'haste'] }, (token: any) => made.push(token));
          }
          if (originals.length) {
            game.later(ctx.ctrl, cardDef.name, 'Exile the copies.', () => {
              for (const permanent of made) {
                if (game.here(permanent)) {
                  game.leave(permanent, 'exile');
                }
              }
            });
          }
        }),
      ),
    );
  });
  defineCard('Infinite Diversity', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [
          graveyardTarget(
            'an instant or sorcery card in your graveyard',
            x => x.types.includes('instant') || x.types.includes('sorcery'),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const me = ctx.ctrl;
          ctx.item.exileAfter = true;
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          const n = game.fed(me);
          game.event(`${card.name} is exiled and copied ${n} time(s).`);
          game.queue.unshift(
            ...Array.from(
              { length: n },
              (_, i) => () =>
                game.may(me, `Cast copy ${i + 1} of ${n} of ${card.name} without paying its mana cost?`, () =>
                  game.castFree(me, game.newCard(card.name, me), { copy: true }),
                ),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Khaaaaaaaaaaaannn!', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['exile instead'] });
          }
        }),
        { op: 'damage', n: 'XX', t: 0 },
      ),
    ),
  );
  defineCard('Planetary Bombardment', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        fn((game, ctx) => game.exec({ op: 'damage', n: game.players[ctx.ctrl].stats.died ? 4 : 2, t: 0 }, ctx)),
      ),
    ),
  );
  defineCard('Branching Timeline', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const top = game.players[me].library.splice(0, game.snw(me));
          game.event(`${game.pname(me)} reveals ${names(top)}.`);
          const stay = top.filter((card: any) => isPermanent(def(card.name)));
          enterRestBottom(
            game,
            me,
            top,
            stay.map((card: any) => ({ card, ctrl: me, tapped: true })),
          );
        }),
      ),
    ),
  );
  defineCard('Common Goal', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [
          battlefield('creature you control'),
          battlefield(cardDef.text.slice(88, 117)),
          battlefield('creature you control', { optional: true }),
        ],
        fn((game, ctx) => {
          const to = game.perm(ctx.targets[1]);
          if (!to) {
            return;
          }
          for (const fighter of [...new Set([ctx.targets[0], ctx.targets[2]])]
            .map(targetId => game.perm(targetId))
            .filter(Boolean)) {
            game.damagePerm(to, game.power(fighter), game.kws(fighter), fighter.ctrl, fighter);
          }
        }),
      ),
    ),
  );
  defineCard('Dr. Leonard "Bones" McCoy', cardDef => {
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'etb');
    trig(cardDef, 'etb', [
      makeMode(
        cardDef.text.slice(44, 117),
        [
          graveyardTarget(
            'a non-Doctor permanent card in your graveyard',
            x => isPermanent(x) && !x.subtypes.includes('Doctor'),
          ),
        ],
        { op: 'raise', t: 0 },
      ),
      makeMode(
        cardDef.text.slice(120, 311),
        [battlefield('other creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const me = ctx.ctrl;
          if (!permanent || permanent.token) {
            return;
          }
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: me,
            name: cardDef.name,
            text: `Return ${permanent.card.name} to the battlefield with a +1/+1 counter at the beginning of the next end step.`,
            fn: () =>
              game.later(
                me,
                cardDef.name,
                `Return ${permanent.card.name} to the battlefield with a +1/+1 counter on it.`,
                () => {
                  if (
                    game.players[permanent.card.owner].graveyard.includes(permanent.card) &&
                    game.take(permanent.card)
                  ) {
                    game.enter(permanent.card, permanent.card.owner, { counters: { '+1/+1': 1 } });
                  }
                },
              ),
          });
        }),
      ),
    ]);
  });
  defineCard('First Contact', cardDef => {
    hooks(cardDef).onCast = (game, item) => {
      item.first = game.casts[item.ctrl] === 1;
    };
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          millAndTake(game, ctx.ctrl, 4);
          if (ctx.item.first) {
            game.queue.unshift(() => game.life(ctx.ctrl, 2));
          }
        }),
      ),
    );
  });
  defineCard("I'm a Doctor, Not a . . .", cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield(cardDef.text.slice(30, 50))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          game.untap(permanent);
          eot(permanent, { p: 1, t: 1, subs: ['Doctor'] });
        }),
      ),
    ),
  );
  defineCard('Live Long and Prosper', cardDef => {
    cardDef.uncounterable = true;
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[1],
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.life(ctx.ctrl, player.life);
          game.draw(ctx.ctrl, player.hand.length);
          noMaxHand(game, ctx.ctrl);
        }),
      ),
    );
  });
  defineCard('Mirror Universe Intrusion', cardDef => {
    cardDef.kicker = { mana: parseCost('{4}{U}{B}'), text: '{4}{U}{B}' };
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      if (choice.kicked && !choice.targets[1]) {
        return 'When kicked, Mirror Universe Intrusion targets an opponent: send it as the second target.';
      }
      if (!choice.kicked && !choice.targets[0]) {
        return 'Mirror Universe Intrusion needs a target creature an opponent controls.';
      }
      return null;
    };
    spell(
      cardDef,
      makeMode(
        cardDef.text.split('\n')[1],
        [battlefield(cardDef.text.slice(118, 147), { optional: true }), { ...OPP, optional: true }],
        fn((game, ctx) => {
          const from = ctx.kicked ? creatures(game, 1 - ctx.ctrl) : [game.perm(ctx.targets[0])].filter(Boolean);
          for (const permanent of from) {
            game.copyToken(permanent, ctx.ctrl, { kws: ['menace'] });
          }
        }),
      ),
    );
  });
  const OFFICER = tokenFx('Create a 1/1 red Officer creature token.');
  const BORG = tokenFx('Create a 1/1 colorless Borg artifact creature token.');
  // "If this is the second time this ability has resolved this turn."
  const secondTime = (game: G, ctx: Ctx) => {
    const source = game.perm(ctx.source);
    if (!source) {
      return false;
    }
    source.used.resolved = source.used.resolvedTurn === game.turn ? source.used.resolved + 1 : 1;
    source.used.resolvedTurn = game.turn;
    return source.used.resolved === 2;
  };
  const revealUntilLands = (game: G, me: number, n: number, tapped: boolean) => {
    const { hit, rest } = game.digUntil(me, isLand, n);
    game.event(`${game.pname(me)} reveals ${names([...rest, ...hit])}.`);
    game.bottomRandom(me, rest);
    // The list fills once they have entered, which is later when one of them asks something as it enters.
    const found: any[] = [];
    const afterEntering = (land: any) => found.push(land);
    game.enterAll(hit.map((card: any) => ({ card, ctrl: me, tapped, afterEntering })));
    return found;
  };
  const discover = (game: G, ctx: Ctx, n: number) => {
    const me = ctx.ctrl;
    const player = game.players[me];
    const { hit, rest } = game.digUntil(me, (x: CardDef) => !isLand(x) && x.mv <= n);
    game.event(`${player.name} discovers ${n}, exiling ${names([...rest, ...hit])}.`);
    const card = hit[0];
    const finish = () => game.bottomRandom(me, rest);
    if (!card) {
      finish();
      return;
    }
    player.exile.push(card);
    game.may(
      me,
      `Discover: cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
      () => {
        game.castFree(me, card, { otherwise: () => game.move(card, 'hand') });
        finish();
      },
      () => {
        game.move(card, 'hand');
        finish();
      },
    );
  };
  const exileTopPlayable = (game: G, me: number, cards: any[], until: number, extra: any = {}) => {
    game.players[me].exile.push(...cards);
    for (const card of cards) {
      game.grant(card, { by: me, zone: 'exile', until, ...extra });
    }
  };

  // ------------------------------------------------------------------ white

  defineCard('Andromedan Automatons', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        'You may search your library for any number of cards named Andromedan Automatons, reveal them, put them into your hand, then shuffle.',
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            cardDef.text.slice(73, 106),
            x => x.name === cardDef.name,
            card => game.players[ctx.ctrl].hand.push(card),
            99,
          ),
        ),
      ),
    ),
  );
  const artifactCreatureHits = (game: G, source: any, event: any) =>
    event.perm &&
    event.perm.ctrl === source.ctrl &&
    game.here(event.perm) &&
    game.hasType(event.perm, 'artifact') &&
    game.isCreature(event.perm);
  defineCard('Antagonist Incorporator', cardDef =>
    trig(cardDef, 'combatDamage', scripted(['You may pay {1}.', cardDef.text.slice(110, 173)].join(' ')), {
      when: artifactCreatureHits,
    }),
  );
  defineCard('Hive Mind Coprocessor', cardDef =>
    trig(cardDef, 'combatDamage', scripted(['You may pay 1 life.', cardDef.text.slice(113, 136)].join(' ')), {
      when: artifactCreatureHits,
    }),
  );
  defineCard('Brad Boimler, Eager Ensign', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        'Until end of turn, if one or more counters would be put on a permanent you control, that many plus one are put on it instead.',
        [],
        fn((game, ctx) => game.bump(ctx.ctrl, 'extraCounters')),
      ),
    ),
  );
  defineCard('Captain Benjamin Sisko', cardDef => {
    trig(
      cardDef,
      'endStep',
      makeMode(
        "Create a 1/1 red Officer creature token for each dilemma you've faced this turn.",
        [],
        fn((game, ctx) => make(game, ctx, OFFICER, game.players[ctx.ctrl].stats.dilemmas ?? 0)),
      ),
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{2}{W}{U}{B}{R}{G}', tap: true },
      makeMode(
        [
          cardDef.text.slice(141, 182),
          'You may cast spells with mana value up to the number of Officers you control from among them without paying their mana costs.',
        ].join(' '),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const cards = player.library.splice(0, 5);
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)}.`);
          const ask = () => {
            const max = mine(game, me, permanent => game.hasType(permanent, 'Officer')).length;
            const ok = cards.filter(
              (card: any) =>
                player.exile.includes(card) &&
                !isLand(def(card.name)) &&
                def(card.name).supported &&
                def(card.name).mv <= max,
            );
            game.pickCards(
              me,
              'You may cast one of these without paying its mana cost. Choose nothing to stop.',
              ok,
              0,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.queue.unshift(ask);
                game.castFree(me, card);
              },
            );
          };
          ask();
        }),
      ),
    );
  });
  defineCard('Captain Jean-Luc Picard', cardDef => {
    trig(cardDef, 'cast', scripted('Create a 1/1 red Officer creature token.'), {
      when: (game, source, event) =>
        yours(game, source, event) && (event.d.types.includes('creature') || event.d.subtypes.includes('Spacecraft')),
    });
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { extra: tapN(7, 'Officers', (game, x) => game.hasType(x, 'Officer')) },
      makeMode(
        cardDef.text.slice(171, 289),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a Spacecraft card',
            x => x.subtypes.includes('Spacecraft'),
            card => game.enter(card, ctx.ctrl, { counters: { charge: 7 } }),
          ),
        ),
      ),
    );
  });
  // A Mission gets a quest counter, and then asks how many it has, or last had if it has left (CR 608.2h).
  const quest = (game: G, ctx: Ctx): number => {
    const mission = game.perm(ctx.source);
    if (mission) {
      game.putCounters(mission, 'quest', 1);
    }
    return (mission ?? game.lki(ctx.source))?.counters.quest ?? 0;
  };
  defineCard('Conquest Mission', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          make(game, ctx, BORG, quest(game, ctx) >= 6 ? 2 : 1);
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm.ctrl === source.ctrl && !event.perm.token && game.hasType(event.perm, 'artifact'),
      },
    ),
  );
  defineCard('Deanna Troi, Psychic Counsel', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) && game.putCounters(permanent, '+1/+1', 1);
  });
  defineCard('Dr. Beverly Crusher', cardDef => {
    hooks(cardDef).trigX = (_game, source, permanent, on) =>
      on === 'gainLife' && permanent.ctrl === source.ctrl ? 1 : 0;
    if (!cardDef.triggers.some(trigger => trigger.on === 'gainLife')) {
      trig(cardDef, 'gainLife', scripted('Put a +1/+1 counter on ~.'));
    }
  });
  defineCard('Dr. McCoy, Surly Surgeon', cardDef => flag(cardDef, 'shieldCounters'));
  defineCard('Excalbian Gamemaster', cardDef =>
    trig(cardDef, 'creatureDies', scripted('Put a +1/+1 counter on target creature you control.'), {
      when: (_game, source, event) => event.perm === source || event.perm.ctrl === source.ctrl,
    }),
  );
  defineCard('Ghost of Illyria', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n').at(-1)!,
        [battlefield('other nonland permanent you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
    ),
  );
  defineCard("Miles O'Brien, Transporter Ops", cardDef =>
    trig(cardDef, 'eachEnd', scripted('Draw a card.'), {
      when: (game, source) => game.players[source.ctrl].stats.bounced > 0,
    }),
  );
  defineCard('Peace in Our Time', cardDef => {
    trig(
      cardDef,
      'eachCombat',
      makeMode(
        "That player may draw a card. If they do, they can't attack this turn and you put a peace counter on Peace in Our Time.",
        [],
        fn((game, ctx) => {
          const who = game.active;
          game.may(who, "Peace in Our Time: draw a card? If you do, you can't attack this turn.", () => {
            game.draw(who, 1);
            game.players[who].stats.cantAttack = 1;
            const source = game.perm(ctx.source);
            if (source) {
              game.putCounters(source, 'peace', 1);
            }
          });
        }),
      ),
      { when: () => true },
    );
    trig(
      cardDef,
      'upkeep',
      makeMode(
        'You win the game.',
        [],
        fn((game, ctx) => game.win(ctx.ctrl, 'Peace in Our Time has twelve peace counters.')),
      ),
      { when: (game, source, event) => yours(game, source, event) && (source.counters.peace ?? 0) >= 12 },
    );
  });
  defineCard('Rutherford, Upgraded Ensign', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 6, x => x.types.includes('artifact'), { rest: 'bottom' })),
      ),
    );
    trig(cardDef, 'cast', scripted('Put a +1/+1 counter on target creature.'), {
      when: (game, source, event) => yours(game, source, event) && event.d.subtypes.includes('Spacecraft'),
    });
  });
  defineCard('Sulu, Space Swashbuckler', cardDef =>
    trig(cardDef, 'tapped', scripted('Draw a card.'), {
      when: (game, source, event) => event.perm === source && game.players[source.ctrl].stats.gear > 0,
    }),
  );
  defineCard('Troubling Tribbles', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        "Create a token that's a copy of Troubling Tribbles.",
        [],
        fn((game, ctx) => game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl)),
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  defineCard('Anthropological Mission', cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'quest', 1);
          }
          game.draw(ctx.ctrl, 1);
          if ((source?.counters.quest ?? 0) < 3) {
            game.queue.unshift(() => game.discard(ctx.ctrl, 1));
          }
        }),
      ),
    ),
  );
  defineCard('Cloak and Phaser', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => game.snw(playerIndex);
  });
  defineCard('Dominion Saboteur', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickPerms(
        ctrl,
        'You may have Dominion Saboteur enter as a copy of an artifact or creature. Choose nothing to have it enter as itself.',
        game.battlefield.filter((permanent: any) => game.isCreature(permanent) || game.hasType(permanent, 'artifact')),
        0,
        1,
        ([permanent]: any[]) => {
          enter(
            permanent
              ? { as: permanent.as ?? permanent.card.name, counters: { ...permanent.counters }, nonLegend: true }
              : {},
          );
        },
      );
  });
  defineCard('Ensign Pavel Chekov', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const opp = game.players[1 - me];
          const cards = opp.library.splice(0, game.snw(me));
          opp.exile.push(...cards);
          game.event(`${opp.name} exiles ${names(cards)} from the top of their library.`);
          game.pickCards(
            me,
            'Choose a land card exiled this way. You may play it for as long as it remains exiled.',
            cards.filter((card: any) => isLand(def(card.name))),
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.grant(card, { by: me, zone: 'exile' });
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Gwyndala, the Progeny', cardDef => {
    const heirloom = namedToken('Neuroflux Heirloom', {
      types: ['artifact'],
      subtypes: ['Equipment'],
      typeLine: 'Token Artifact — Equipment',
      text: 'Equipped creature gets +1/+1.\nEquip {2}',
      attach: { p: 1, t: 1, kws: [] },
      equip: parseCost('{2}'),
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, heirloom, { attachTo: game.perm(ctx.source)?.id })),
      ),
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{2}' },
      makeMode(
        cardDef.text.slice(170, 268),
        [battlefield(cardDef.text.slice(228, 249))],
        fn((game, ctx) => {
          const of = game.perm(ctx.targets[0]);
          if (!of) {
            return;
          }
          for (const permanent of mine(game, ctx.ctrl, x => x.token && game.hasType(x, 'Equipment') && x !== of)) {
            const was = permanent.as;
            game.become(permanent, of.as ?? of.card.name);
            game.atCleanup.push(() => game.become(permanent, was));
          }
        }),
      ),
    );
  });
  defineCard('H.M.S. Bounty, Unlikely Timeship', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        'You may search your library for a Whale card, reveal it, put it into your hand, then shuffle.',
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a Whale card',
            x => x.subtypes.includes('Whale'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        cardDef.text.split('\n')[1],
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.draw(me, 1);
          if (
            mine(game, me, permanent => game.hasType(permanent, 'Whale')).length &&
            !game.extraBegun[me] &&
            !game.extraTurns.includes(me)
          ) {
            game.extraTurns.push(me);
            game.event(`${game.pname(me)} will take an extra turn after this one.`);
          }
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
  });
  defineCard('Hoshi Sato, Exolinguist', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, game.fed(ctx.ctrl), () => true, { rest: 'bottom', must: true })),
      ),
    ),
  );
  defineCard('Lieutenant Commander Data', cardDef => {
    trig(cardDef, 'cast', scripted('Put a +1/+1 counter on ~.'), {
      when: (_game, _source, event) => !event.d.types.includes('creature'),
    });
    const withCounters = (game: G, playerIndex: number) => creatures(game, playerIndex).filter(hasCounter);
    const total = (game: G, playerIndex: number) =>
      withCounters(game, playerIndex).reduce(
        (n: number, permanent: any) =>
          n + Object.values(permanent.counters).reduce((sum: number, count: any) => sum + count, 0),
        0,
      );
    // The creatures are fixed when payment starts, because a Spacecraft can stop being a creature as its counters go.
    const remove = (
      game: G,
      playerIndex: number,
      left: number,
      next: () => void,
      from = withCounters(game, playerIndex),
    ): void =>
      left === 0
        ? next()
        : game.choose(
            playerIndex,
            `Remove a counter from a creature you control (${left} more to remove).`,
            from.flatMap((permanent: any) =>
              Object.keys(permanent.counters)
                .filter(k => permanent.counters[k] > 0)
                .map(k => ({ id: `${permanent.id}:${k}`, label: `${k} counter from ${game.label(permanent)}` })),
            ),
            1,
            1,
            ([id]: string[]) => {
              const [pid, kind] = id.split(':');
              const permanent = game.perm(pid);
              permanent.counters[kind] -= 1;
              if (permanent.counters[kind] <= 0) {
                delete permanent.counters[kind];
              }
              remove(game, playerIndex, left - 1, next, from);
            },
          );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      {
        mana: '{1}',
        extra: {
          can: (game, _permanent, playerIndex) => total(game, playerIndex) >= 3,
          pay: (game, _permanent, playerIndex, _paid, next) => remove(game, playerIndex, 3, next),
        },
      },
      scripted('Draw a card.'),
    );
  });
  defineCard('Lt. Cmdr. Geordi La Forge', cardDef => {
    hooks(cardDef).counters = (game, source, permanent, kind, n) =>
      kind === 'charge' && permanent.ctrl === source.ctrl && game.hasType(permanent, 'artifact') ? n * 2 : n;
  });
  defineCard('Marooned', cardDef => {
    flag(cardDef, 'freeze');
    trig(
      cardDef,
      'etb',
      makeMode(['You may pay {3}.', cardDef.text.slice(69, 104)].join(' '), [], {
        op: 'ifDo',
        may: true,
        cost: { mana: parseCost('{3}') },
        after: makeMode('Tap enchanted permanent.', [], { op: 'tap', t: 'attached' }),
        text: 'Pay {3} to tap enchanted permanent?',
      }),
    );
  });
  defineCard('Mr. Spock, Science Officer', cardDef => flag(cardDef, 'drawDouble'));
  defineCard('Nyota Uhura, Communications', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Nyota Uhura: choose a number between 0 and 10.',
        Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, label: `${i}` })),
        1,
        1,
        ([n]: string[]) => {
          enter({ note: +n });
          game.event(`${game.pname(ctrl)} chooses ${n} for Nyota Uhura.`);
        },
      );
    trig(cardDef, 'cast', scripted('Draw a card.'), {
      when: (_game, source, event) => event.player !== source.ctrl && event.d.mv === source.note,
    });
  });
  defineCard('Romulan Bird-of-Prey', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent === source && !game.isCreature(permanent) && { kws: ['hexproof'] };
    trig(cardDef, 'castNoncreature', scripted('Put two charge counters on ~.'), {
      when: (game, source, event) => yours(game, source, event) && !game.isCreature(source),
    });
  });
  defineCard('Scotty, Miracle Worker', cardDef => flag(cardDef, 'scotty'));
  defineCard('Seven of Nine, Unassimilated', cardDef => {
    trig(
      cardDef,
      'main1',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          if (game.snw(ctx.ctrl) < 5) {
            game.queue.unshift(() => game.discard(ctx.ctrl, 1));
          }
        }),
      ),
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{6}{U}' },
      makeMode(
        cardDef.text.slice(141, 193),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            (source.perma ??= []).push({ p: 0, t: 0, kws: [], base: [7, 9] });
          }
        }),
      ),
      {
        only: (game, _permanent, playerIndex) =>
          game.snw(playerIndex) >= 7
            ? null
            : 'That ability can be activated only if you control seven or more differently named lands.',
      },
    );
  });
  defineCard('Starfleet Spanner Jockey', cardDef => flag(cardDef, 'attacksAfterNoncreature'));
  defineCard('Suus Mahna Practitioner', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{4}{U}', tap: true, less: 'snw' },
      scripted(cardDef.text.slice(34, 54)),
    ),
  );
  defineCard('Zefram Cochrane, Warp Pioneer', cardDef => {
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const lib = game.players[playerIndex].library;
      const card = lib[0];
      return card &&
        game.active === playerIndex &&
        source.used.permit !== game.turn &&
        def(card.name).types.includes('artifact')
        ? [{ c: card, zone: lib, spellOnly: true, once: source }]
        : [];
    };
    hooks(cardDef).enters = (game, source, permanent) =>
      permanent.ctrl === source.ctrl &&
      game.hasType(permanent, 'Spacecraft') &&
      game.putCounters(permanent, 'charge', 2);
  });

  // ------------------------------------------------------------------ black

  defineCard('Blastoneuron', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n')[0],
        [
          graveyardTarget(
            'a creature card with mana value 3 or less in your graveyard',
            x => x.types.includes('creature') && x.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.copyToken(card.name, ctx.ctrl, {}, (permanent: any) => {
            eot(permanent, { kws: ['haste'] });
            game.later(
              ctx.ctrl,
              cardDef.name,
              `Sacrifice the copy of ${card.name}.`,
              () => game.here(permanent) && game.sacrifice(permanent),
            );
          });
        }),
      ),
    );
    trig(
      cardDef,
      'leftGraveyard',
      makeMode(
        'Each opponent loses 1 life and you gain 1 life.',
        [],
        { op: 'life', n: -1, each: 'opp' },
        { op: 'life', n: 1 },
      ),
    );
  });
  defineCard('Collation Trimatrix', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { extra: tapN(3, 'artifact creatures', (game, x) => game.isCreature(x) && game.hasType(x, 'artifact')) },
      makeMode(cardDef.text.slice(51, 83), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
    ),
  );
  defineCard('Death Is Irrelevant', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        'Assimilate target creature card from a graveyard.',
        [graveyardTarget('a creature card in a graveyard', x => x.types.includes('creature'), false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.assimilate(card, ctx.ctrl);
          }
        }),
      ),
    ),
  );
  defineCard('De-evolve', cardDef => {
    cardDef.attach = { p: -4, t: 0, kws: ["can't block"] };
    // The type change is stamped on the creature when the Aura arrives and lifted when it leaves.
    hooks(cardDef).entering = (game, permanent) => {
      const host = game.perm(permanent.attached);
      const boost = { p: 0, t: 0, kws: [], subs: ['Salamander'] };
      if (!host) {
        return;
      }
      (host.perma ??= []).push(boost);
      (permanent.onLeave ??= []).push(() => {
        host.perma = host.perma.filter((x: any) => x !== boost);
      });
    };
    trig(cardDef, 'eachUpkeep', makeMode('Exile enchanted creature.', [], { op: 'exile', t: 'attached' }), {
      when: (game, source) => game.players[source.ctrl].graveyard.length >= 7,
    });
  });
  defineCard('Georgiou, Terran Emperor', cardDef => {
    flag(cardDef, 'noLifeLoss');
    trig(
      cardDef,
      'endStep',
      makeMode(
        cardDef.text.split('\n')[1],
        [],
        fn((game, ctx) => {
          game.life(ctx.ctrl, -3);
          game.draw(ctx.ctrl, 1);
          if (game.players[ctx.ctrl].life <= 0) {
            make(game, ctx, OFFICER, 10);
          }
        }),
      ),
    );
  });
  defineCard('Grand Nagus Zek', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) => {
      const n = permanent === source ? mine(game, source.ctrl, x => game.defOf(x).name === 'Treasure').length : 0;
      return n > 0 && { p: n, t: n };
    };
  });
  defineCard('Gul Dukat, Colonial Prefect', cardDef =>
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const n = game.players[1 - ctx.ctrl].stats.lifeLost ?? 0;
          if (!n) {
            return;
          }
          game.life(1 - ctx.ctrl, -n);
          game.life(ctx.ctrl, n);
        }),
      ),
      { when: () => true },
    ),
  );
  defineCard('Kai Winn, Faithless Leader', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Kai Winn: choose a nonland card name.',
        Object.values(CARDS)
          .filter(x => !isLand(x))
          .map(x => ({ id: x.name, label: x.name })),
        1,
        1,
        ([n]: string[]) => {
          enter({ note: n });
          game.event(`${game.pname(ctrl)} names ${n} for Kai Winn.`);
        },
      );
    const punish = makeMode(
      'That player loses 3 life.',
      [],
      fn((game, ctx) => game.life(ctx.ev.player, -3)),
    );
    trig(cardDef, 'cast', punish, {
      when: (_game, source, event) => event.player !== source.ctrl && event.d.name === source.note,
    });
    trig(cardDef, 'activated', punish, {
      when: (_game, source, event) => event.player !== source.ctrl && event.name === source.note,
    });
  });
  defineCard('Khan, Vengeful Heart', cardDef => {
    cardDef.castFrom = 'exile';
  });
  defineCard('Overflow Submatrix', cardDef => {
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active === playerIndex && source.used.permit !== game.turn
        ? game.players[playerIndex].graveyard
            .filter(
              (card: any) => def(card.name).types.includes('artifact') && def(card.name).types.includes('creature'),
            )
            .map((card: any) => ({
              c: card,
              zone: game.players[playerIndex].graveyard,
              finality: true,
              spellOnly: true,
              once: source,
            }))
        : [];
  });
  defineCard('Salt Vampire', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [OPP],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const opp = 1 - me;
          lookAtHand(game, me, hand =>
            game.pickCards(
              me,
              'You may choose a nonland card. Its owner exiles it, then draws a card.',
              hand.filter((card: any) => !isLand(def(card.name))),
              0,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.move(card, 'exile');
                game.event(`${game.pname(opp)} exiles ${card.name} from their hand.`);
                game.draw(opp, 1);
              },
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Sela, Tal Shiar Paradox', cardDef =>
    trig(cardDef, 'leftGraveyard', scripted('Create a tapped 2/2 black Romulan creature token.')),
  );
  defineCard('Storied Veteran', cardDef => {
    cardDef.castFrom = 'graveyard';
  });
  defineCard("U.S.S. Reliant, From Hell's Heart", cardDef => {
    const mode = makeMode(
      'Return target creature card with mana value 4 or less from your graveyard to the battlefield with a finality counter on it.',
      [
        graveyardTarget(
          'a creature card with mana value 4 or less in your graveyard',
          x => x.types.includes('creature') && x.mv <= 4,
        ),
      ],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card && game.take(card)) {
          game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'combatDamage', mode, { when: (_game, source, event) => event.perm === source });
  });
  defineCard('Vengeance Mission', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        cardDef.text,
        [OPP],
        fn((game, ctx) => {
          const quests = quest(game, ctx);
          if (ctx.targets[0]) {
            game.life(1 - ctx.ctrl, quests >= 7 ? -2 : -1);
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ red

  defineCard('Academy Instructor', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) => {
      const n = permanent === source ? mine(game, source.ctrl, x => x.token && game.hasType(x, 'Officer')).length : 0;
      return n > 0 && { p: n };
    };
  });
  defineCard('Beckett Mariner, Impetuous Ensign', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, 'promotion', 1);
          if (source.counters.promotion >= 3) {
            delete source.counters.promotion;
            game.exec({ op: 'damage', n: 2, each: 'opp' }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Cantankerous Captain', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        cardDef.text,
        [battlefield(cardDef.text.slice(48, 68))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 1 });
          if (creatures(game, ctx.ctrl).reduce((n: number, x: any) => n + game.power(x), 0) >= 8) {
            eot(permanent, { kws: ['menace'] });
          }
        }),
      ),
    ),
  );
  defineCard('Captain Michael Burnham', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        cardDef.text,
        [],
        { op: 'damage', n: 1, each: 'opp' },
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (secondTime(game, ctx) && source) {
            game.putCounters(source, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('D-7 Battle Cruiser', cardDef =>
    trig(
      cardDef,
      'combat',
      scripted(['Create a 2/1 red Klingon Warrior creature token with haste.', cardDef.text.slice(269, 320)].join(' ')),
      { when: (game, source, event) => yours(game, source, event) && (source.counters.charge ?? 0) >= 3 },
    ),
  );
  defineCard('Erica Ortegas, Plucky Pilot', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.pickCards(
            me,
            'You may put a land card from your hand onto the battlefield.',
            game.players[me].hand.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              game.enter(card, me);
              game.later(me, cardDef.name, "Return a land you control to its owner's hand.", () =>
                game.pickPerms(
                  me,
                  "Choose a land you control to return to its owner's hand.",
                  game.lands(me),
                  1,
                  1,
                  ([permanent]: any[]) => permanent && game.leave(permanent, 'hand'),
                ),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Exploratory Mission', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const quests = quest(game, ctx);
          const { hit, rest } = game.digUntil(me, (x: CardDef) => !isLand(x));
          game.players[me].exile.push(...rest);
          exileTopPlayable(game, me, hit, game.turn);
          game.event(`${game.pname(me)} exiles ${names([...rest, ...hit])} and may play ${names(hit)} this turn.`);
          if (quests >= 5) {
            game.players[me].pool.push(['R'], ['R']);
          }
        }),
      ),
    ),
  );
  defineCard('Lwaxana Troi, Charming Guest', cardDef => {
    flag(cardDef, 'mayStayTapped');
    hooks(cardDef).trigX = (_game, source, permanent) => (source.tapped && source.note === permanent.id ? 1 : 0);
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{2}', tap: true },
      makeMode(
        [
          cardDef.text.slice(75, 118),
          "For as long as Lwaxana Troi remains tapped, that creature's triggered abilities trigger an additional time.",
        ].join(' '),
        [battlefield('other creature you control')],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const [chosenCreature] = ctx.targets;
          if (source && chosenCreature) {
            source.note = chosenCreature;
          }
        }),
      ),
    );
  });
  defineCard('The Naked Time', cardDef => {
    cardDef.saga = Math.max(cardDef.saga ?? 0, 2);
    trig(
      cardDef,
      'chapter',
      makeMode(
        cardDef.text.slice(195, 308),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.turnTrigs.push({
            on: 'creatureEnters',
            test: (event: any) => event.perm.ctrl === me,
            ctrl: me,
            name: cardDef.name,
            text: 'Put a +1/+1 counter on that creature. It gains haste until end of turn.',
            fn: (event: any) => {
              if (!game.here(event.perm)) {
                return;
              }
              game.putCounters(event.perm, '+1/+1', 1);
              eot(event.perm, { kws: ['haste'] });
            },
          });
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Q, Stacking the Deck', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          game.shuffle(player.library);
          const { hit, rest } = game.digUntil(me, (x: CardDef) => !isLand(x));
          player.exile.push(...rest, ...hit);
          game.event(`${player.name} shuffles, then exiles ${names([...rest, ...hit])}.`);
          const card = hit[0];
          if (!card) {
            return;
          }
          game.exileAbs.set(card.id, {
            by: me,
            ref: game.ref(card),
            ab: {
              text: `Exile a card from your hand: Create a copy of ${card.name}. You may cast the copy. Activate only during your turn.`,
              cost: {
                extra: {
                  can: (otherGame: G, _permanent: any, playerIndex: number) =>
                    otherGame.players[playerIndex].hand.length > 0,
                  pay: (otherGame: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
                    otherGame.pickCards(
                      playerIndex,
                      'Exile a card from your hand.',
                      otherGame.players[playerIndex].hand,
                      1,
                      1,
                      ([x]: any[]) => {
                        otherGame.move(x, 'exile');
                        otherGame.event(`${otherGame.pname(playerIndex)} exiles ${x.name} from their hand.`);
                        next();
                      },
                    ),
                },
              },
              only: (otherGame: G, _permanent: any, playerIndex: number) =>
                otherGame.active === playerIndex ? null : 'That ability can be activated only during your turn.',
              modes: [
                makeMode(
                  `Create a copy of ${card.name}. You may cast the copy.`,
                  [],
                  fn((otherGame, permanent) => {
                    const copy = otherGame.newCard(card.name, permanent.ctrl);
                    if (otherGame.plan(permanent.ctrl, def(card.name).cost)) {
                      otherGame.may(permanent.ctrl, `Cast the copy of ${card.name} by paying its cost?`, () =>
                        otherGame.castFree(permanent.ctrl, copy, { copy: true, pay: true }),
                      );
                    }
                  }),
                ),
              ],
            },
          });
        }),
      ),
    ),
  );
  defineCard('Quark, Humble Proprietor', cardDef => flag(cardDef, 'noSacTreasure'));
  defineCard('Ravenous Cosmozoan', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.players[playerIndex].graveyard.filter(
        (card: any) => !isLand(def(card.name)) && !def(card.name).types.includes('creature'),
      ).length;
  });
  defineCard('Red Alert!', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (game.active !== playerIndex && game.combat?.attackers.length ? 2 : 0);
  });
  defineCard('Sarcophagus, Ship of the Dead', cardDef =>
    trig(cardDef, 'creatureDies', scripted('Put a charge counter on ~.'), {
      when: (game, source) => !game.isCreature(source),
    }),
  );
  defineCard('Starfleet Security', cardDef =>
    trig(cardDef, 'dies', scripted('Investigate.'), {
      when: (game, source, event) => event.perm === source && game.active === source.ctrl,
    }),
  );
  defineCard('Targ Wrangler', cardDef =>
    trig(cardDef, 'endStep', scripted('Sacrifice a nonland permanent.'), {
      when: (game, source, event) => yours(game, source, event) && source.used.attacked === game.turn,
    }),
  );
  defineCard('Tasha Yar, Out of Time', cardDef =>
    zoneAb(
      cardDef,
      'graveyard',
      cardDef.text.split('\n').at(-1)!,
      '{2}{R}',
      'exile',
      makeMode(
        ["Create a token that's a copy of Tasha Yar.", cardDef.text.slice(208, 259)].join(' '),
        [],
        fn((game, ctx) => {
          game.copyToken(cardDef.name, ctx.ctrl, {}, (permanent: any) =>
            game.later(
              ctx.ctrl,
              cardDef.name,
              'Sacrifice the copy of Tasha Yar.',
              () => game.here(permanent) && game.sacrifice(permanent),
            ),
          );
        }),
      ),
      true,
    ),
  );
  defineCard('Will Riker, First in the Field', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const lands = revealUntilLands(game, ctx.ctrl, 2, false);
          game.later(
            ctx.ctrl,
            cardDef.name,
            'Sacrifice the lands Will Riker found.',
            () => {
              game.sacrificeAll(lands.filter((each: any) => game.here(each)));
            },
            ctx.ctrl,
          );
        }),
      ),
    ),
  );
  defineCard('Worf, Intelligence Contractor', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [battlefield('creature an opponent controls with mana value 3 or less', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'], add: ['Warrior'] });
        }),
      ),
    ),
  );
  defineCard('The Wrath of Khan', cardDef => {
    cardDef.saga = Math.max(cardDef.saga ?? 0, 1);
    trig(
      cardDef,
      'chapter',
      makeMode(
        [
          'The Wrath of Khan deals 4 damage to target creature an opponent controls.',
          cardDef.text.slice(159, 254),
          'Untap it.',
          cardDef.text.slice(265, 298),
        ].join(' '),
        [battlefield(cardDef.text.slice(128, 157))],
        { op: 'damage', n: 4, t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const me = ctx.ctrl;
          if (!permanent) {
            return;
          }
          let done = false;
          game.turnTrigs.push({
            on: 'eachCombat',
            test: () => !done,
            ctrl: me,
            name: cardDef.name,
            text: `Gain control of ${game.label(permanent)} until end of turn. Untap it. It gains haste.`,
            fn: () => {
              done = true;
              if (!game.here(permanent)) {
                return;
              }
              game.gainControl(permanent, me, true);
              game.untap(permanent);
              eot(permanent, { kws: ['haste'] });
            },
          });
        }),
      ),
      { chapters: [1] },
    );
  });

  // ------------------------------------------------------------------ green

  defineCard('Astute Terraformer', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{6}', less: 'snw' },
      scripted('~ gets +2/+2 until end of turn.'),
      {
        once: true,
      },
    ),
  );
  defineCard('Captain Jonathan Archer', cardDef => {
    const porthos = tokenName('Porthos', 1, 1, ['G'], ['Dog'], false, []);
    TOKENS[porthos].legendary = true;
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'etb');
    trig(
      cardDef,
      'etb',
      makeMode(
        'Create Porthos, a legendary 1/1 green Dog creature token.',
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, porthos)),
      ),
    );
  });
  defineCard('Captain Kathryn Janeway', cardDef => {
    flag(cardDef, 'extraLand');
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        'That creature explores.',
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && game.explore(ctx.ev.perm)),
      ),
    );
  });
  defineCard('Captain Pike, Fullness of Time', cardDef => {
    hooks(cardDef).base = (game, permanent) => [game.snw(permanent.ctrl), game.snw(permanent.ctrl)];
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const lib = game.players[playerIndex].library;
      return lib[0] && isLand(def(lib[0].name)) ? [{ c: lib[0], zone: lib, landOnly: true }] : [];
    };
  });
  defineCard('Dominion Supervisor', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) && hasCounter(permanent) && { kws: ['trample'] };
  });
  defineCard("Dr. Joseph M'Benga", cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent !== source &&
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      hasCounter(permanent) && { kws: ['hexproof'] };
    hooks(cardDef).counters = (game, source, permanent, _kind, n) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) ? n * 2 : n;
  });
  defineCard('Genesis Device', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{3}{G}{G}', tap: true, sac: true },
      makeMode(
        cardDef.text.slice(178, 329),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.pickPerms(
            me,
            'Sacrifice any number of lands you control.',
            game.lands(me).filter((land: any) => game.canSacrifice(land)),
            0,
            99,
            (permanents: any[]) => {
              const n = game.sacrificeAll(permanents).length;
              search(game, me, 'land cards', isLand, card => game.enter(card, me, { tapped: true }), n);
            },
          );
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Holo-Engineer', cardDef =>
    insteadTokens(cardDef, tokenFx('Create a 3/3 colorless Illusion artifact creature token.').token),
  );
  const leftMine: Partial<Trigger> = { when: yours, once: true };
  defineCard('Hologram Stalker', cardDef =>
    trig(cardDef, 'leftGraveyard', scripted('Create a 3/3 colorless Illusion artifact creature token.'), leftMine),
  );
  defineCard('Vash, Freelance Archaeologist', cardDef =>
    trig(cardDef, 'leftGraveyard', scripted('Draw a card.'), leftMine),
  );
  defineCard('Jadzia Dax, Living Legacy', cardDef => {
    trig(
      cardDef,
      'main1',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, '+1/+1', 1);
          }
          // One that has left is asked for the counters it last had (CR 608.2h).
          const counters = (source ?? game.lki(ctx.source))?.counters ?? {};
          const n = Object.values(counters).reduce((total: number, count: any) => total + count, 0);
          game.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => ['G']));
          game.event(`${game.pname(ctx.ctrl)} adds ${n} green mana.`);
        }),
      ),
    );
    zoneAb(cardDef, 'hand', cardDef.text.split('\n')[1], '{2}{G}', 'discard', scripted(cardDef.text.slice(191, 233)));
  });
  defineCard('Jake Sisko, War Correspondent', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        cardDef.text,
        [],
        { op: 'life', n: 1 },
        fn((game, ctx) => secondTime(game, ctx) && game.run(effectsOf('Investigate.'), ctx)),
      ),
    ),
  );
  defineCard('MACO Strike Team', cardDef =>
    trig(cardDef, 'targeted', scripted('Create a tapped 1/1 red Officer creature token.'), {
      when: (game, source, event) =>
        event.perm.ctrl === source.ctrl && event.by !== source.ctrl && game.isCreature(event.perm),
    }),
  );
  defineCard('Rok-Tahk, Budding Scientist', cardDef => {
    flag(cardDef, 'creaturesTapGG');
    const murf = tokenName('Murf', 0, 1, ['G'], ['Ooze', 'Slug'], false, ['indestructible']);
    TOKENS[murf].legendary = true;
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'etb');
    trig(
      cardDef,
      'etb',
      makeMode(
        'Create Murf, a legendary 0/1 green Ooze Slug creature token with indestructible.',
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, murf)),
      ),
    );
  });
  defineCard('Species 8472', cardDef => {
    flag(cardDef, 'unblockableByArtifacts');
    flag(cardDef, 'noArtifactAbilities');
  });
  const newPlanet = (game: G, playerIndex: number) => createNamed(game, playerIndex, 'New Planet', { tapped: true });
  defineCard('Stable Wormhole', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => newPlanet(game, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Support Mission', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const quests = quest(game, ctx);
          if (game.here(ctx.ev.perm)) {
            game.putCounters(ctx.ev.perm, '+1/+1', quests >= 5 ? 2 : 1);
          }
        }),
      ),
    ),
  );
  defineCard('Temporal Conqueror', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [],
        { op: 'mill', n: 3 },
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const lands = player.graveyard.filter((card: any) => isLand(def(card.name)));
          if (!lands.length) {
            game.run(effectsOf('Create a Treasure token.'), ctx);
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'Return a land card from your graveyard to your hand.',
            lands,
            1,
            1,
            ([card]: any[]) => game.move(card, 'hand'),
          );
        }),
      ),
    ),
  );
  defineCard('U.S.S. Discovery, at Black Alert', cardDef => {
    const mode = makeMode(
      'Discover 5.',
      [],
      fn((game, ctx) => discover(game, ctx, 5)),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('U.S.S. Voyager, Lone Wanderer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        fn((game, ctx) => {
          revealUntilLands(game, ctx.ctrl, 2, true);
        }),
      ),
    ),
  );
  defineCard('Warp Speed', cardDef => {
    flag(cardDef, 'landsUntapped');
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{7}{U}{U}', sac: true, less: 'snw' },
      scripted('Draw two cards.'),
    );
  });

  // ------------------------------------------------------------------ multicolour

  defineCard('All Good Things...', cardDef => {
    cardDef.saga = 4;
    trig(
      cardDef,
      'chapter',
      makeMode(
        ['If all cards exiled with All Good Things...', cardDef.text.slice(191, 227)].join(' '),
        [],
        fn((game, ctx) => {
          const held = (game.perm(ctx.source)?.held ?? []).map((card: any) => def(card.name).types);
          if (held.length && held[0].some((type: string) => held.every((types: string[]) => types.includes(type)))) {
            game.life(ctx.ctrl, 10);
          }
        }),
      ),
      { chapters: [4] },
    );
  });
  defineCard('Borg Cube', cardDef => {
    cardDef.station = { at: 12, kws: [] };
    hooks(cardDef).less = (game, playerIndex) =>
      creatures(game, playerIndex).filter((permanent: any) => game.hasType(permanent, 'artifact')).length;
    hooks(cardDef).boost = (game, source, permanent) =>
      (source.counters.charge ?? 0) >= 12 &&
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      game.hasType(permanent, 'artifact') && { kws: ['flying'] };
    const mode = makeMode(
      ['Assimilate a creature card exiled with Borg Cube.', cardDef.text.slice(119, 165)].join(' '),
      [battlefield('creature', { optional: true })],
      fn((game, ctx) => {
        const source = game.perm(ctx.source);
        const me = ctx.ctrl;
        const held = (source?.held ?? []).filter(
          (card: any) => game.players[card.owner].exile.includes(card) && def(card.name).types.includes('creature'),
        );
        if (held.length) {
          game.pickCards(
            me,
            'Choose a creature card exiled with Borg Cube to assimilate.',
            held,
            1,
            1,
            ([card]: any[]) => {
              source.held.splice(source.held.indexOf(card), 1);
              game.assimilate(card, me);
            },
          );
          return;
        }
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        if (source && !permanent.token) {
          (source.held ??= []).push(permanent.card);
        }
        game.leave(permanent, 'exile');
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('The City on the Edge of Forever', cardDef => {
    const plain = tokenName('Human', 0, 1, ['W'], ['Human'], false, []);
    const human = `${plain} guardian`;
    TOKENS[human] = { ...TOKENS[plain], text: cardDef.text.slice(178, 204), flags: ['cantPhaseIn'] };
    cardDef.saga = 3;
    trig(
      cardDef,
      'chapter',
      makeMode(
        cardDef.text.slice(93, 205),
        [],
        fn((game, ctx) => {
          const out = game.battlefield.filter(
            (permanent: any) => game.isCreature(permanent) || game.hasType(permanent, 'artifact'),
          );
          const gone = [
            ...out,
            ...game.battlefield.filter((permanent: any) => out.some((other: any) => other.id === permanent.attached)),
          ];
          game.phased.push(...gone);
          game.drop(...gone);
          if (game.combat) {
            game.combat.attackers = game.combat.attackers.filter((attacker: any) => game.perm(attacker.id));
          }
          game.event(`${names(gone.map((permanent: any) => ({ name: game.label(permanent) })))} phase out.`);
          createNamed(game, ctx.ctrl, human);
        }),
      ),
      { chapters: [1] },
    );
  });
  defineCard('Cleveland Booker, Empath', cardDef => {
    const worm = tokenName('Worm', 2, 2, ['R', 'G'], ['Worm'], false, ["can't block"]);
    trig(
      cardDef,
      'landfall',
      makeMode(
        'Create a 2/2 red and green Worm creature token with "This token can\'t block."',
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, worm)),
      ),
    );
  });
  defineCard('Daniels, Temporal Agent', cardDef =>
    zoneAb(cardDef, 'graveyard', cardDef.text.split('\n').at(-1)!, '{2}', 'bottom', scripted('You gain 2 life.')),
  );
  defineCard('Dathon, His Heart Open', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        cardDef.text.split('\n')[0],
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) => ctx.ev.d.subtypes.includes('Saga') && game.exec({ op: 'damage', n: 2, each: 'opp' }, ctx)),
      ),
      { when: (game, source, event) => yours(game, source, event) && event.d.types.includes('enchantment') },
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{2}' },
      makeMode(
        cardDef.text.slice(120, 211),
        [battlefield(cardDef.text.slice(147, 170))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const kinds = Object.keys(permanent?.counters ?? {}).filter(k => permanent.counters[k] > 0);
          if (kinds.length === 1) {
            game.putCounters(permanent, kinds[0], 1);
          } else if (kinds.length) {
            game.choose(
              ctx.ctrl,
              'Choose a kind of counter.',
              kinds.map(k => ({ id: k, label: k })),
              1,
              1,
              ([k]: string[]) => game.putCounters(permanent, k, 1),
            );
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('The Doctor, EMH', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        { op: 'counters', kind: '+1/+1', n: 1, t: 0 },
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl).filter(hasCounter)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Gowron, Eager for Battle', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { extra: sacOne('another creature', (game, x, permanent) => x !== permanent && game.isCreature(x)) },
      makeMode(
        cardDef.text.slice(91, 201),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { kws: ['trample'] });
          }
          if (!ctx.paid?.subtypes?.includes('Klingon')) {
            return;
          }
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, -1);
        }),
      ),
    ),
  );
  defineCard('Gray and Adira, Forever Joined', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        cardDef.text,
        [battlefield(cardDef.text.slice(126, 146))],
        fn((game, ctx) => {
          const of = game.perm(ctx.targets[0]);
          if (!of) {
            return;
          }
          game.copyToken(of, ctx.ctrl, { nonLegend: true }, (permanent: any) => {
            eot(permanent, { kws: ['haste'] });
            game.later(
              ctx.ctrl,
              cardDef.name,
              'Sacrifice the copy.',
              () => game.here(permanent) && game.sacrifice(permanent),
            );
          });
        }),
      ),
      { when: (game, source, event) => yours(game, source, event) && game.players[source.ctrl].stats.noncreature > 0 },
    ),
  );
  defineCard('Hemmer, Fixing What Is Broken', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      game.active === source.ctrl &&
      permanent.ctrl === source.ctrl &&
      game.hasType(permanent, 'Spacecraft') && { kws: ['hexproof'] };
  });
  defineCard('Hit It!', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n').at(-1)!,
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 5, isLand, { to: 'bfTapped', rest: 'graveyard', must: true })),
      ),
    ),
  );
  defineCard('The Inner Light', cardDef => {
    cardDef.saga = 3;
    trig(
      cardDef,
      'chapter',
      makeMode(
        cardDef.text.slice(181, 285),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const me = ctx.ctrl;
          if (permanent) {
            game.turnTrigs.push({
              on: 'combatDamage',
              test: (event: any) => event.perm === permanent,
              ctrl: me,
              name: cardDef.name,
              text: 'Draw that many cards.',
              fn: (event: any) => game.draw(me, event.n),
            });
          }
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Kira Nerys, Firebrand', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (
        permanent.ctrl !== source.ctrl ||
        !game.isCreature(permanent) ||
        !game.combat?.attackers.some((attacker: any) => game.perm(attacker.id)?.ctrl === source.ctrl)
      ) {
        return;
      }
      permanent.tapped = true;
      game.combat.attackers.push({ id: permanent.id, blockers: [], blocked: game.step !== 'declareAttackers' });
      game.event(`${game.label(permanent)} enters tapped and attacking.`);
    };
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        'It gets +1/+1 until end of turn.',
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && eot(ctx.ev.perm, { p: 1, t: 1 })),
      ),
      { when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl },
    );
  });
  defineCard('Nog, Ambitious Cadet', cardDef => {
    const stage = (source: any) => {
      if (source.note === 'extraLand') {
        return 2;
      }
      return source.note === 'scout' ? 1 : 0;
    };
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { mana: '{1}' },
      makeMode(
        cardDef.text.slice(12, 143),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || !game.hasType(source, 'Rogue')) {
            return;
          }
          (source.perma ??= []).push({ p: 0, t: 0, kws: [], subs: ['Ferengi', 'Scout'], base: [3, 4] });
          source.note = 'scout';
        }),
      ),
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[2],
      { mana: '{3}' },
      makeMode(
        'If Nog is a Scout, he becomes a Ferengi Officer and may play lands from your graveyard and an additional land each turn.',
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || !game.hasType(source, 'Scout')) {
            return;
          }
          (source.perma ??= []).push({ p: 0, t: 0, kws: [], subs: ['Ferengi', 'Officer'] });
          source.note = 'extraLand';
        }),
      ),
    );
    trig(cardDef, 'tapped', scripted('Surveil 2.'), {
      when: (_game, source, event) => event.perm === source && stage(source) >= 1,
    });
    hooks(cardDef).permit = (game, source, playerIndex) =>
      stage(source) === 2
        ? game.players[playerIndex].graveyard
            .filter((card: any) => isLand(def(card.name)))
            .map((card: any) => ({ c: card, zone: game.players[playerIndex].graveyard, landOnly: true }))
        : [];
  });
  defineCard('Phlox, Unorthodox Doctor', cardDef =>
    trig(cardDef, 'combatDamage', scripted('Draw a card.'), {
      when: (game, source, event) =>
        event.perm.ctrl === source.ctrl && game.isCreature(event.perm) && hasCounter(event.perm),
    }),
  );
  defineCard('Sarek, Federation Ambassador', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const n = Math.floor(game.fed(ctx.ctrl) / 5);
          if (n) {
            game.draw(ctx.ctrl, n);
          }
          if (n >= 3) {
            for (const permanent of creatures(game, ctx.ctrl)) {
              game.putCounters(permanent, '+1/+1', 2);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Spock, Always Your Friend', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, x => !isLand(x) && !x.types.includes('creature'), { rest: 'bottom' })),
      ),
    ),
  );
  defineCard('The Traveler', cardDef => {
    hooks(cardDef).base = (game, permanent) => [game.snw(permanent.ctrl), cardDef.toughness ?? 0];
  });
  defineCard('Worf, Honor-Bound Warrior', cardDef => {
    trig(
      cardDef,
      'attack8',
      makeMode(
        "Double Worf's power until end of turn.",
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { p: game.power(source) });
          }
        }),
      ),
    );
    ability(
      cardDef,
      cardDef.text.split('\n')[1],
      { extra: tapN(2, cardDef.text.slice(135, 161), (game, x) => game.isCreature(x) || game.hasType(x, 'artifact')) },
      scripted('Put a +1/+1 counter on ~.'),
      { sorcery: true },
    );
  });
  defineCard('Zero, Incorporeal Sensate', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        cardDef.text.split('\n').at(-1)!,
        [OPP],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const opp = 1 - me;
          lookAtHand(game, me, hand =>
            game.pickCards(
              me,
              [cardDef.text.slice(59, 96), 'Its owner may play it from exile for {2} more.'].join(' '),
              hand.filter((card: any) => !isLand(def(card.name))),
              0,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.move(card, 'exile');
                game.grant(card, { by: opp, zone: 'exile', more: 2 });
                game.event(`${card.name} is exiled from ${game.pname(opp)}'s hand. They may play it for {2} more.`);
              },
            ),
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Combadge', cardDef => {
    bearerAttacks(
      cardDef,
      makeMode(
        "Equipped creature can't be blocked this turn.",
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && eot(ctx.ev.perm, { kws: ["can't be blocked"] })),
      ),
      (game, creature, event) =>
        event.perm === creature &&
        game.battlefield.some(
          (other: any) =>
            game.hasType(other, 'Communicator') &&
            other.attached &&
            other.attached !== creature.id &&
            game.perm(other.attached)?.ctrl === creature.ctrl,
        ),
    );
  });
  defineCard('Crystalline Entity', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        'Destroy all nonartifact creatures.',
        [],
        fn(game => {
          game.destroyAll(game.battlefield.filter((x: any) => game.isCreature(x) && !game.hasType(x, 'artifact')));
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by !== undefined },
    ),
  );
  defineCard('Cybernetic Specialist', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{1}', tap: true },
      makeMode(
        cardDef.text.slice(124, 190),
        [graveyardTarget('a card in your graveyard', () => true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'bottom');
          }
        }),
      ),
    ),
  );
  defineCard('Deep Space 9', cardDef => {
    cardDef.station = { at: 9, kws: [], never: true };
    hooks(cardDef).boost = (game, source, permanent) =>
      (source.counters.charge ?? 0) >= 9 &&
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) && { p: 3, t: 3 };
    const mode = makeMode(
      ['Exile the top four cards of your library.', cardDef.text.slice(104, 165)].join(' '),
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const cards = player.library.splice(0, 4);
        game.event(`${player.name} exiles ${names(cards)}.`);
        // An Aura with nothing to enchant stays exiled.
        player.exile.push(...cards);
        const entering = cards.filter((card: any) => isPermanent(def(card.name)) && game.take(card));
        game.enterAll(entering.map((card: any) => ({ card, ctrl: ctx.ctrl })));
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'upkeep', mode);
  });
  defineCard('Engineered Explosives', cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'charge', permanent.cast?.colors ?? 0);
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      {
        mana: '{2}',
        sac: true,
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            paid.n = permanent.counters.charge ?? 0;
            next();
          },
        },
      },
      makeMode(
        'Destroy each nonland permanent with mana value equal to the number of charge counters that were on Engineered Explosives.',
        [],
        fn((game, ctx) => {
          game.destroyAll(
            game.battlefield.filter((x: any) => !game.hasType(x, 'land') && game.defOf(x).mv === ctx.paid.n),
          );
        }),
      ),
    );
  });
  // ponytail: only the graveyard half is offered. Players now have a sideboard (players[pi].side, by card name),
  // so "from outside the game" can be added here as a second permit zone when someone wants it.
  defineCard('The Holodeck', cardDef => {
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active === playerIndex && source.used.permit !== game.turn
        ? game.players[playerIndex].graveyard
            .filter((card: any) => isPermanent(def(card.name)))
            .map((card: any) => ({ c: card, zone: game.players[playerIndex].graveyard, once: source }))
        : [];
  });
  defineCard('Isolinear Processor', cardDef => cardDef.mana.push({ colors: ['C'], only: 'artifact' }));
  defineCard('Replicator', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{2}', tap: true },
      makeMode(
        cardDef.text.slice(133, 197),
        [
          {
            ...battlefield('permanent you control'),
            pick: (game, ctrl) => mine(game, ctrl, x => x.token).map((x: any) => x.id),
            desc: 'a token you control',
          },
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.copyToken(permanent, ctx.ctrl, { tapped: true });
          }
        }),
      ),
    ),
  );
  defineCard('U.S.S. Enterprise-D, Galaxy-Class', cardDef =>
    trig(
      cardDef,
      'countersPut',
      makeMode(['Exile the top card of your library.', cardDef.text.slice(134, 167)].join(' '), [], {
        op: 'impulse',
        n: 1,
        until: 'turn',
      }),
      { when: (_game, source, event) => event.perm === source && event.kind === 'charge', once: true },
    ),
  );
  defineCard('Starfleet Academy', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{5}', tap: true },
      makeMode(
        cardDef.text.slice(37, 164),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a color.',
            ['W', 'U', 'B', 'R', 'G'].map(code => ({ id: code, label: code })),
            1,
            1,
            ([code]: string[]) => {
              const n = game.fed(ctx.ctrl);
              game.exec({ op: 'mana', out: Array.from({ length: n }, () => [code]) }, ctx);
              game.event(`${game.pname(ctx.ctrl)} adds ${n} ${code} mana.`);
            },
          ),
        ),
      ),
      { mana: true },
    ),
  );
  defineCard('Temporal Anomaly', cardDef =>
    ability(
      cardDef,
      cardDef.text.split('\n').at(-1)!,
      { mana: '{3}{G}', tap: true, sac: true },
      makeMode(
        ['Mill four cards.', cardDef.text.slice(65, 125), 'Create a tapped New Planet token.'].join(' '),
        [],
        fn((game, ctx) => {
          millAndTake(game, ctx.ctrl, 4);
          newPlanet(game, ctx.ctrl);
        }),
      ),
    ),
  );
}

export const trk: SetPlugin = {
  code: 'trk',
  name: 'Star Trek',
  draftable: true,
  mechanics: [beam, cycling, saga, station],
  wording: '6644478dfee4e05c',
  cards: finishCards,
};
