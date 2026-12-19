// Hand-written rules for the cards whose text the pattern matcher in cards.ts cannot express.
// Each entry finishes a card the compiler left incomplete: it adds what the failed lines say, using the same effect
// DSL where a line can be scripted and a closure over the game (`g`) where it cannot.
import type { Activated, CardDef, Effect, Filter, Mode, TargetSpec, Trigger } from './cards.ts';

type G = any;
type Ctx = any;

export function customize(CARDS: Record<string, CardDef>, api: any) {
  const { script, parseCost, parseFilter, tokenName, blank, TOKENS } = api;
  const def = (name: string): CardDef => CARDS[name] ?? TOKENS[name];
  const scripted = (text: string, name?: string): Mode => {
    const mode = script(text, name);
    if (!mode) throw new Error(`custom.ts: cannot script "${text}"`);
    return mode;
  };
  const effectsOf = (text: string) => scripted(text).effects;
  const fn = (apply: (game: G, ctx: Ctx) => void): Effect => ({ op: 'fn', fn: apply });
  const makeMode = (text: string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({ text, targets, effects });
  const filterOf = (text: string): Filter => {
    const filter = parseFilter(text);
    if (!filter) throw new Error(`custom.ts: bad filter "${text}"`);
    return filter;
  };
  const battlefield = (text: string, overrides: Partial<TargetSpec> = {}): TargetSpec => ({
    zone: 'bf',
    filter: filterOf(text),
    ...overrides,
  });
  const OPP: TargetSpec = { zone: 'opp' };
  // A target chosen from cards in graveyards that pass a test.
  const graveyardTarget = (
    desc: string,
    test: (cardDef: CardDef) => boolean,
    yours = true,
    optional = false,
  ): TargetSpec => ({
    zone: 'gy',
    optional,
    desc,
    pick: (game, ctrl) =>
      game.players.flatMap((player: any, i: number) =>
        yours && i !== ctrl
          ? []
          : player.graveyard.filter((card: any) => test(def(card.name))).map((card: any) => card.id),
      ),
  });
  const onStack = (desc: string, test: (item: any, ctrl: number) => boolean): TargetSpec => ({
    zone: 'stack',
    desc,
    pick: (game, ctrl) => game.stack.filter((item: any) => test(item, ctrl)).map((item: any) => item.id),
  });
  const isPermanent = (cardDef: CardDef) => !cardDef.types.includes('instant') && !cardDef.types.includes('sorcery');
  const isLand = (cardDef: CardDef) => cardDef.types.includes('land');
  const mine = (game: G, playerIndex: number, test: (permanent: any) => boolean = () => true) =>
    game.battlefield.filter((permanent: any) => permanent.ctrl === playerIndex && test(permanent));
  const creatures = (game: G, playerIndex: number) => mine(game, playerIndex, permanent => game.isCreature(permanent));
  const hasCounter = (permanent: any) => Object.values(permanent.counters).some(n => (n as number) > 0);
  const eot = (
    permanent: any,
    boost: { p?: number; t?: number; kws?: string[]; subs?: string[]; add?: string[]; base?: [number, number] },
  ) => permanent.mods.push({ p: 0, t: 0, kws: [], ...boost });
  // Shows a player something only they should see, then carries on.
  const show = (game: G, playerIndex: number, text: string, then: () => void = () => {}) =>
    game.choose(playerIndex, text, [{ id: 'ok', label: 'Continue' }], 1, 1, then, true);
  const names = (cards: any[]) => cards.map(card => card.name).join(', ') || 'nothing';

  // Finishes a card: runs the fix, then marks the card as implemented.
  const defineCard = (name: string, apply: (cardDef: CardDef) => void) => {
    const cardDef = CARDS[name];
    if (!cardDef) throw new Error(`custom.ts: no card named ${name}`);
    apply(cardDef);
    cardDef.supported = true;
    delete cardDef.unsupported;
  };
  const trig = (cardDef: CardDef, on: string, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
    cardDef.triggers.push({ on, modes: [modes].flat(), ...extra });
  const hooks = (cardDef: CardDef) => {
    cardDef.h ??= {};
    return cardDef.h;
  };
  const flag = (cardDef: CardDef, flagName: string) => {
    cardDef.flags ??= [];
    cardDef.flags.push(flagName);
  };
  const spell = (cardDef: CardDef, ...modes: Mode[]) => {
    cardDef.modes = modes;
  };
  // Two modes chosen together become one mode; the second mode's target numbers shift past the first's.
  const both = (mode: Mode, second: Mode): Mode => ({
    name: [mode.name, second.name].filter(Boolean).join(' + ') || undefined,
    text: `${mode.text} ${second.text}`,
    targets: [...mode.targets, ...second.targets],
    effects: [
      ...mode.effects,
      ...second.effects.map(effect => {
        if (typeof effect.t === 'number') return { ...effect, t: effect.t + mode.targets.length };
        if (effect.op !== 'fn') return effect;
        return fn((game, ctx) =>
          effect.fn(game, Object.assign(Object.create(ctx), { targets: ctx.targets.slice(mode.targets.length) })),
        );
      }),
    ],
  });
  const pairs = (modes: Mode[]) => modes.flatMap((mode, i) => modes.slice(i + 1).map(second => both(mode, second)));

  // Searches a library for up to `max` cards passing the test, then shuffles.
  const search = (
    game: G,
    playerIndex: number,
    what: string,
    test: (cardDef: CardDef) => boolean,
    callback: (card: any) => void,
    max = 1,
    after?: () => void,
  ) => {
    const player = game.players[playerIndex];
    const found = player.library.filter((card: any) => test(def(card.name)));
    const opts = max === 1 ? [...new Map(found.map((card: any) => [card.name, card])).values()] : found;
    game.pickCards(
      playerIndex,
      `Search your library for ${what}: choose up to ${max}, or nothing.`,
      opts,
      0,
      max,
      (cards: any[]) => {
        for (const card of cards) {
          game.take(card);
          game.event(`${player.name} searches their library and finds ${card.name}.`);
          callback(card);
        }
        game.shuffle(player.library);
        after?.();
      },
    );
  };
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
    if (!top.length) return;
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
          if (options.to === 'bfTapped') game.enter(card, playerIndex, { tapped: true });
          else player.hand.push(card);
          game.event(
            `${player.name} takes ${options.to === 'bfTapped' || options.rest === 'graveyard' ? card.name : 'a card'}.`,
          );
        }
        if (options.rest === 'graveyard') player.graveyard.push(...top);
        else game.bottomRandom(playerIndex, top);
      },
    );
  };
  // Mills n cards, then lets the player take a permanent card from among them.
  const millAndTake = (game: G, playerIndex: number, n: number) => {
    const player = game.players[playerIndex];
    const cards = player.library.splice(0, n);
    player.graveyard.push(...cards);
    game.event(`${player.name} mills ${names(cards)}.`);
    game.pickCards(
      playerIndex,
      'You may put a permanent card from among the milled cards into your hand.',
      cards.filter((card: any) => isPermanent(def(card.name))),
      0,
      1,
      (list: any[]) => {
        for (const card of list) game.move(card, 'hand');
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
        if (game.players[card.owner].exile.includes(card) && game.take(card)) game.enter(card, card.owner);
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
          if (!permanent) return;
          const who = permanent.ctrl;
          game.leave(permanent, 'exile');
          search(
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
          search(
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
          for (const permanent of creatures(game, ctx.ctrl)) eot(permanent, { kws: ['hexproof', 'indestructible'] });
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
          if (permanents.length === 1) game.putCounters(permanents[0], '+1/+1', 2);
          else for (const permanent of permanents) game.putCounters(permanent, '+1/+1', 1);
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
          if (!permanent) return;
          eot(permanent, { kws: ['hexproof', 'indestructible'] });
          if (game.isCreature(permanent)) game.putCounters(permanent, '+1/+1', 1);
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
      game.combat?.attackers.some((ability: any) => ability.id === targets[0]) ? 1 : 0;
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
          if (ctx.kicked || manaValueOf(game, ctx.targets[0]) <= 2) game.exec({ op: 'counter', t: 0 }, ctx);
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
          game.exec(permanent && game.power(permanent) >= 4 ? { op: 'draw', n: 1 } : { op: 'surveil', n: 1 }, ctx);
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
          if (source) source.note = [...(source.note ?? []), name];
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
            if (!permanent) return;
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
            if (!permanent || !ctx.targets[0]) return;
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
          if (permanent) blink(game, permanent, ctx);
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
            for (const card of cards) game.grant(card, { by: exiler, zone: 'exile', any: true });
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
            if (permanent) eot(permanent, { kws: ["can't be blocked"] });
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
          if (permanent) eot(permanent, { p: n, t: n });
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
              if (game.players[ctx.ctrl].graveyard.includes(card) && plan()) {
                game.may(ctx.ctrl, 'Pay {B} to return Gabriel Lorca from your graveyard to your hand?', () => {
                  const paid = plan();
                  if (!paid) return;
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
          if (!permanent) return;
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
          if (!item) return;
          game.may(
            item.ctrl,
            `Exile your spell ${item.name}? If you don't, ${game.pname(me)} may cast a noncreature spell from their hand without paying its mana cost.`,
            () => {
              game.stack = game.stack.filter((stackItem: any) => stackItem !== item);
              if (!item.copy) game.players[item.card.owner].exile.push(item.card);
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
                  for (const card of cards) game.castFree(me, card);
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
          const made = [...new Set(ctx.targets as string[])]
            .map(type => game.perm(type))
            .filter(Boolean)
            .map(permanent => game.copyToken(permanent, ctx.ctrl, { kws: ['changeling', 'haste'] }));
          if (made.length) {
            game.later(ctx.ctrl, cardDef.name, 'Exile the copies.', () => {
              for (const permanent of made) if (game.here(permanent)) game.leave(permanent, 'exile');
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
          if (!card) return;
          game.move(card, 'exile');
          const n = game.fed(me);
          game.event(`${card.name} is exiled and copied ${n} time(s).`);
          game.queue.unshift(
            ...Array.from(
              { length: n },
              (_, i) => () =>
                game.may(me, `Cast copy ${i + 1} of ${n} of ${card.name} without paying its mana cost?`, () =>
                  game.castFree(me, { id: game.newId('c'), name: card.name, owner: me }, { copy: true }),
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
          if (permanent) eot(permanent, { kws: ['exile instead'] });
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
          game.bottomRandom(
            me,
            top.filter((card: any) => !stay.includes(card)),
          );
          for (const card of stay) game.enter(card, me, { tapped: true });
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
          if (!to) return;
          for (const ability of [...new Set([ctx.targets[0], ctx.targets[2]])]
            .map(targetId => game.perm(targetId))
            .filter(Boolean)) {
            game.damagePerm(to, game.power(ability), game.kws(ability), ability.ctrl);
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
          if (!permanent || permanent.token) return;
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
          if (ctx.item.first) game.queue.unshift(() => game.life(ctx.ctrl, 2));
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
          if (!permanent) return;
          game.putCounters(permanent, '+1/+1', 1);
          permanent.tapped = false;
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
          for (const permanent of from) game.copyToken(permanent, ctx.ctrl, { kws: ['menace'] });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ shared pieces for permanents

  const tokenFx = (text: string) => effectsOf(text)[0];
  const OFFICER = tokenFx('Create a 1/1 red Officer creature token.');
  const BORG = tokenFx('Create a 1/1 colorless Borg artifact creature token.');
  const make = (game: G, ctx: Ctx, token: Effect, n = 1, extra: any = {}) => game.exec({ ...token, n, ...extra }, ctx);
  const namedToken = (name: string, overrides: Partial<CardDef>) => {
    TOKENS[name] = { ...blank(name), token: true, ...overrides };
    return name;
  };
  const createNamed = (game: G, playerIndex: number, name: string, extra: any = {}) =>
    game.enter({ id: game.newId('c'), name, owner: playerIndex }, playerIndex, { token: true, ...extra });
  const ability = (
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
  const zoneAb = (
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
  // Cost: tap n untapped permanents you control that pass the test.
  const tapN = (n: number, what: string, test: (game: G, x: any) => boolean) => ({
    can: (game: G, _permanent: any, playerIndex: number) =>
      mine(game, playerIndex, x => !x.tapped && test(game, x)).length >= n,
    pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      game.pickPerms(
        playerIndex,
        `Choose ${n} untapped ${what} you control to tap.`,
        mine(game, playerIndex, x => !x.tapped && test(game, x)),
        n,
        n,
        (permanents: any[]) => {
          for (const x of permanents) game.tap(x);
          next();
        },
      ),
  });
  // Cost: sacrifice one permanent you control that passes the test. What was sacrificed is remembered in `paid`.
  const sacOne = (what: string, test: (game: G, x: any, permanent: any) => boolean) => ({
    can: (game: G, permanent: any, playerIndex: number) =>
      mine(game, playerIndex, x => test(game, x, permanent)).length > 0,
    pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
      game.pickPerms(
        playerIndex,
        `Choose ${what} to sacrifice.`,
        mine(game, playerIndex, x => test(game, x, permanent)),
        1,
        1,
        ([x]: any[]) => {
          paid.subtypes = game.subtypes(x);
          game.leave(x, 'graveyard');
          next();
        },
      ),
  });
  const yours = (_game: G, source: any, event: any) => event.player === source.ctrl;
  const lookAtHand = (game: G, me: number, then: (hand: any[]) => void) => {
    const opp = game.players[1 - me];
    show(game, me, `${opp.name}'s hand: ${names(opp.hand)}.`, () => then(opp.hand));
  };
  // "If this is the second time this ability has resolved this turn."
  const secondTime = (game: G, ctx: Ctx) => {
    const source = game.perm(ctx.source);
    if (!source) return false;
    source.used.resolved = source.used.resolvedTurn === game.turn ? source.used.resolved + 1 : 1;
    source.used.resolvedTurn = game.turn;
    return source.used.resolved === 2;
  };
  const revealUntilLands = (game: G, me: number, n: number, tapped: boolean) => {
    const { hit, rest } = game.digUntil(me, isLand, n);
    game.event(`${game.pname(me)} reveals ${names([...rest, ...hit])}.`);
    game.bottomRandom(me, rest);
    return hit.map((card: any) => game.enter(card, me, { tapped }));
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
        if (!game.castFree(me, card)) game.move(card, 'hand');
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
    for (const card of cards) game.grant(card, { by: me, zone: 'exile', until, ...extra });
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
          search(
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
                if (!card) return;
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
  defineCard('Conquest Mission', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) game.putCounters(source, 'quest', 1);
          make(game, ctx, BORG, (source?.counters.quest ?? 0) >= 6 ? 2 : 1);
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
          if (permanent) blink(game, permanent, ctx);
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
            if (source) game.putCounters(source, 'peace', 1);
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
          if (source) game.putCounters(source, 'quest', 1);
          game.draw(ctx.ctrl, 1);
          if ((source?.counters.quest ?? 0) < 3) game.queue.unshift(() => game.discard(ctx.ctrl, 1));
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
          const me = enter(
            permanent ? { as: permanent.as ?? permanent.card.name, counters: { ...permanent.counters } } : {},
          );
          if (permanent) me.nonLegend = true;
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
              if (card) game.grant(card, { by: me, zone: 'exile' });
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
          if (!of) return;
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
          search(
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
              if (permanent.counters[kind] <= 0) delete permanent.counters[kind];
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
          enter().note = +n;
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
          if (game.snw(ctx.ctrl) < 5) game.queue.unshift(() => game.discard(ctx.ctrl, 1));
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
          if (source) (source.perma ??= []).push({ p: 0, t: 0, kws: [], base: [7, 9] });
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
          if (!card) return;
          game.move(card, 'exile');
          const permanent = game.copyToken(card.name, ctx.ctrl);
          eot(permanent, { kws: ['haste'] });
          game.later(
            ctx.ctrl,
            cardDef.name,
            `Sacrifice the copy of ${card.name}.`,
            () => game.here(permanent) && game.leave(permanent, 'graveyard'),
          );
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
          if (card) game.assimilate(card, ctx.ctrl);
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
      if (!host) return;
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
          if (game.players[ctx.ctrl].life <= 0) make(game, ctx, OFFICER, 10);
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
          if (!n) return;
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
          enter().note = n;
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
                if (!card) return;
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
        if (card && game.take(card)) game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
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
          const source = game.perm(ctx.source);
          if (source) game.putCounters(source, 'quest', 1);
          if (ctx.targets[0]) game.life(1 - ctx.ctrl, (source?.counters.quest ?? 0) >= 7 ? -2 : -1);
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
          if (!source) return;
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
          if (!permanent) return;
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
          if (secondTime(game, ctx) && source) game.putCounters(source, '+1/+1', 1);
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
              if (!card || !game.take(card)) return;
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
          const source = game.perm(ctx.source);
          if (source) game.putCounters(source, 'quest', 1);
          const { hit, rest } = game.digUntil(me, (x: CardDef) => !isLand(x));
          game.players[me].exile.push(...rest);
          exileTopPlayable(game, me, hit, game.turn);
          game.event(`${game.pname(me)} exiles ${names([...rest, ...hit])} and may play ${names(hit)} this turn.`);
          if ((source?.counters.quest ?? 0) >= 5) game.players[me].pool.push(['R'], ['R']);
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
          if (source && chosenCreature) source.note = chosenCreature;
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
              if (!game.here(event.perm)) return;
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
          if (!card) return;
          game.exileAbs.set(card.id, {
            by: me,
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
                    const copy = { id: otherGame.newId('c'), name: card.name, owner: permanent.ctrl };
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
          const permanent = game.copyToken(cardDef.name, ctx.ctrl);
          game.later(
            ctx.ctrl,
            cardDef.name,
            'Sacrifice the copy of Tasha Yar.',
            () => game.here(permanent) && game.leave(permanent, 'graveyard'),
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
              for (const permanent of lands) if (game.here(permanent)) game.leave(permanent, 'graveyard');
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
          if (!permanent) return;
          game.gainControl(permanent, ctx.ctrl, true);
          permanent.tapped = false;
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
          if (!permanent) return;
          let done = false;
          game.turnTrigs.push({
            on: 'eachCombat',
            test: () => !done,
            ctrl: me,
            name: cardDef.name,
            text: `Gain control of ${game.label(permanent)} until end of turn. Untap it. It gains haste.`,
            fn: () => {
              done = true;
              if (!game.here(permanent)) return;
              game.gainControl(permanent, me, true);
              permanent.tapped = false;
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
            game.lands(me),
            0,
            99,
            (permanents: any[]) => {
              for (const permanent of permanents) game.leave(permanent, 'graveyard');
              search(game, me, 'land cards', isLand, card => game.enter(card, me, { tapped: true }), permanents.length);
            },
          );
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Holo-Engineer', cardDef => flag(cardDef, 'tokensIllusion'));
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
          if (!source) return;
          game.putCounters(source, '+1/+1', 1);
          const n = Object.values(source.counters).reduce((total: number, count: any) => total + count, 0);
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
          const source = game.perm(ctx.source);
          if (source) game.putCounters(source, 'quest', 1);
          if (game.here(ctx.ev.perm)) {
            game.putCounters(ctx.ev.perm, '+1/+1', (source?.counters.quest ?? 0) >= 5 ? 2 : 1);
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
        if (!permanent) return;
        if (source && !permanent.token) (source.held ??= []).push(permanent.card);
        game.leave(permanent, 'exile');
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('The City on the Edge of Forever', cardDef => {
    const human = `${tokenName('Human', 0, 1, ['W'], ['Human'], false, [])} guardian`;
    TOKENS[human] = { ...TOKENS['Human 0/1'], text: cardDef.text.slice(178, 204), flags: ['cantPhaseIn'] };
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
          if (kinds.length === 1) game.putCounters(permanent, kinds[0], 1);
          else if (kinds.length) {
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
          for (const permanent of creatures(game, ctx.ctrl).filter(hasCounter)) game.putCounters(permanent, '+1/+1', 1);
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
          if (source) eot(source, { kws: ['trample'] });
          if (!ctx.paid?.subtypes?.includes('Klingon')) return;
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
          if (!of) return;
          const permanent = game.copyToken(of, ctx.ctrl, { nonLegend: true });
          eot(permanent, { kws: ['haste'] });
          game.later(
            ctx.ctrl,
            cardDef.name,
            'Sacrifice the copy.',
            () => game.here(permanent) && game.leave(permanent, 'graveyard'),
          );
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
      if (source.note === 'extraLand') return 2;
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
          if (!source || !game.hasType(source, 'Rogue')) return;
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
          if (!source || !game.hasType(source, 'Scout')) return;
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
          if (n) game.draw(ctx.ctrl, n);
          if (n >= 3) for (const permanent of creatures(game, ctx.ctrl)) game.putCounters(permanent, '+1/+1', 2);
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
          if (source) eot(source, { p: game.power(source) });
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
                if (!card) return;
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
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        "Equipped creature can't be blocked this turn.",
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && eot(ctx.ev.perm, { kws: ["can't be blocked"] })),
      ),
      {
        when: (game, source, event) =>
          source.attached === event.perm.id &&
          game.battlefield.some(
            (other: any) =>
              other !== source &&
              game.hasType(other, 'Communicator') &&
              other.attached &&
              other.attached !== event.perm.id &&
              game.perm(other.attached)?.ctrl === source.ctrl,
          ),
      },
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
          for (const permanent of game.battlefield.filter(
            (x: any) => game.isCreature(x) && !game.hasType(x, 'artifact'),
          )) {
            game.destroy(permanent);
          }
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
          if (card) game.move(card, 'bottom');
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
        for (const card of cards) {
          if (isPermanent(def(card.name))) game.enter(card, ctx.ctrl);
          else player.exile.push(card);
        }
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
          for (const permanent of game.battlefield.filter(
            (x: any) => !game.hasType(x, 'land') && game.defOf(x).mv === ctx.paid.n,
          )) {
            game.destroy(permanent);
          }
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
          if (permanent) game.copyToken(permanent, ctx.ctrl, { tapped: true });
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
              game.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => [code]));
              game.event(`${game.pname(ctx.ctrl)} adds ${n} ${code} mana.`);
            },
          ),
        ),
      ),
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
  // ================================================================== Reality Fracture

  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const lineWith = (cardDef: CardDef, has: string) => cardDef.text.split('\n').find(line => line.includes(has)) ?? has;
  const playerOf = (ref?: string | null) => (ref?.match(/^P[01]$/) ? +ref[1] : undefined);
  const boost = (cardDef: CardDef, apply: (game: G, source: any, permanent: any) => any) => {
    const prev = cardDef.h?.boost;
    hooks(cardDef).boost = (game, source, permanent) =>
      apply(game, source, permanent) || prev?.(game, source, permanent);
  };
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
          if (!card) return;
          game.may(ctx.ctrl, `Surveil 1: you see ${card.name}. Put it into your graveyard?`, () => {
            if (me.library[0] !== card) return;
            me.graveyard.push(me.library.shift());
            game.bump(ctx.ctrl, 'milled');
            if (def(card.name).mv <= (me.stats.lifeGained ?? 0)) game.move(card, 'hand');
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
          if (!permanent) return;
          const { card } = permanent;
          const { token } = permanent;
          game.leave(permanent, 'exile');
          if (!token && game.take(card)) game.enter(card, card.owner);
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
            for (const [k, n] of Object.entries(ctx.ev.perm.counters)) if (n) game.putCounters(permanent, k, n);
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
                if (!(source.counters['+1/+1'] > 0)) return;
                source.counters['+1/+1'] -= 1;
                for (const permanent of creatures(game, ctx.ctrl)) {
                  if (permanent !== source) game.putCounters(permanent, '+1/+1', 1);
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
              for (const permanent of all) if (!sub(game, permanent, type)) game.destroy(permanent);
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
          search(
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
            if (game.perm(targetId)) game.putCounters(game.perm(targetId), '+1/+1', 1);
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
          if (!permanent) return;
          const attacking = game.combat?.attackers.some((attacker: any) => attacker.id === permanent.id);
          game.destroy(permanent);
          if (!attacking) game.draw(permanent.ctrl, 1);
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
          // ponytail: Auras stay in the graveyard, because returning one needs a choice of what it enchants.
          const back = game.players[ctx.ctrl].graveyard.filter((card: any) => {
            const x = def(card.name);
            return isPermanent(x) && !isLand(x) && !x.enchant;
          });
          for (const card of back) if (game.take(card)) game.enter(card, ctx.ctrl);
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
          if (targetPlayer !== undefined) game.draw(ctx.ctrl, game.players[targetPlayer].stats.milled ?? 0);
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
            for (const card of cards) game.move(card, 'graveyard');
            game.event(`${game.pname(me)} discards ${names(cards)}.`);
            game.bump(me, 'discarded', cards.length);
            if (cards.length) game.emit('discard', { player: me, n: cards.length });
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
                if (four.length < 4) return;
                for (const card of four) game.move(card, 'exile');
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
              const n = me.hand.length;
              me.graveyard.push(...me.hand.splice(0));
              game.event(`${me.name} discards their hand.`);
              if (n) {
                game.bump(playerIndex, 'discarded', n);
                game.emit('discard', { player: playerIndex, n });
              }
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
          if (targetPlayer === undefined) return;
          const permanents = mine(
            game,
            targetPlayer,
            permanent => game.isCreature(permanent) || game.hasType(permanent, 'planeswalker'),
          );
          const top = greatest(permanents.map((permanent: any) => game.defOf(permanent).mv));
          game.pickPerms(
            targetPlayer,
            'Sacrifice a creature or planeswalker with the greatest mana value.',
            permanents.filter((permanent: any) => game.defOf(permanent).mv === top),
            1,
            1,
            ([permanent]: any[]) => permanent && game.leave(permanent, 'graveyard'),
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
              if (game.players[card.owner].graveyard.includes(card) && game.take(card)) game.enter(card, card.owner);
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
          for (const permanent of all) game.leave(permanent, 'exile');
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
          for (const permanent of game.battlefield) if (game.isCreature(permanent)) eot(permanent, { p: -3, t: -3 });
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
  const hit = (game: G, src: any, to: any, n: number) => game.damagePerm(to, n, game.kws(src), src.ctrl);
  const burn = (game: G, ctx: Ctx, playerIndex: number, n: number) =>
    game.damagePlayer(playerIndex, n, ctx.kws, ctx.ctrl);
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
              if (game.players[card.owner].graveyard.includes(card) && game.take(card)) {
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
          for (const permanent of before) game.putCounters(permanent, '+1/+1', 1);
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
            fn((game, ctx) => game.move(ctx.ev.card, 'hand')),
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
          for (const permanent of creatures(game, ctx.ctrl)) eot(permanent, { p: n, kws: ['trample'] });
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
              if (!card) return;
              game.move(card, 'graveyard');
              game.event(`${me.name} discards ${card.name} at random.`);
              game.bump(ctx.ctrl, 'discarded');
              game.emit('discard', { player: ctx.ctrl, n: 1 });
            },
          );
        }),
      ),
    ),
  );
  tokenFx('Create a 5/5 red Dragon creature token with flying.');
  defineCard('Draconic Visitor', cardDef => flag(cardDef, 'artifactTokensDragons'));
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
          if (permanent) eot(permanent, { kws: ["can't be blocked"] });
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
        if (permanent) eot(permanent, { kws: ['exile instead'] });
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
          if (targetPlayer === undefined) return;
          for (const permanent of creatures(game, targetPlayer)) {
            const tok = game.copyToken(permanent, me, { kws: ['haste'] });
            const check = () => {
              if (!game.here(tok)) return;
              if (walkers(game, tok.ctrl).length) {
                game.later(me, cardDef.name, 'Sacrifice the token if you control no planeswalker.', check);
              } else game.leave(tok, 'graveyard');
            };
            game.later(me, cardDef.name, 'Sacrifice the token if you control no planeswalker.', check);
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
            game.damagePerm(permanent, 1, ctx.kws, ctx.ctrl);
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
          if (!permanent) return;
          game.leave(permanent, 'exile');
          const { hit: found, rest } = game.digUntil(me, (x: CardDef) =>
            x.types.some(type => type === 'creature' || type === 'planeswalker'),
          );
          game.event(`${game.pname(me)} reveals ${names([...rest, ...found])}.`);
          for (const card of found) game.enter(card, me);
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
          if (!permanent) return;
          const room = game.isCreature(permanent)
            ? Math.max(0, game.toughness(permanent) - permanent.damage)
            : (permanent.counters.loyalty ?? 0);
          game.damagePerm(permanent, 6, ctx.kws, ctx.ctrl);
          if (room < 6) game.empower(ctx.ctrl, 6 - room);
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
          if (!permanent) return;
          const bonus = legendary(game.defOf(permanent)) && game.hasType(permanent, 'enchantment');
          game.destroy(permanent);
          if (bonus) game.draw(ctx.ctrl, 1);
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Carnivorous Cultivator // Enroot', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) =>
        search(game, ctx.ctrl, 'a land card', isLand, card => game.players[ctx.ctrl].graveyard.push(card)),
      ),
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
            if (first && second) hit(game, first, second, amount(game, first));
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
          if (second) second.blank = game.turn;
          if (first && second) hit(game, first, second, game.power(first));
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
          const source = game.perm(ctx.source);
          const host = game.perm(source?.attached);
          if (!host) return;
          game.tap(host);
          host.prepared = false;
        }),
      ),
    );
    // The Aura's static effect starts as it enters, before its trigger resolves.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (!host) return;
      host.blank = true;
      (source.onLeave ??= []).push(() => delete host.blank);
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
          const n = game.perm(ctx.source)?.counters.charge ?? 0;
          game.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => ['G']));
          if (n) game.event(`${game.pname(ctx.ctrl)} adds ${n} G mana.`);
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
          if (!source) return;
          game.putCounters(source, '+1/+1', 1);
          chooseKw(game, ctx.ctrl, source, ['trample', 'hexproof', 'haste']);
        }),
      ),
    ),
  );
  defineCard("Hunter's Axe", cardDef => {
    cardDef.attach = { p: 2, t: 0, kws: [] };
    trig(
      cardDef,
      'equippedAttacks',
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
            if (permanent) game.putCounters(permanent, '+1/+1', game.lands(ctx.ctrl).length);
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
          if (!permanent) return;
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
          if (!permanent) return;
          if (game.players[ctx.ctrl].stats.scried) game.putCounters(permanent, '+1/+1', 1);
          else eot(permanent, { p: 1, t: 1 });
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
              if (!permanent) return;
              game.leave(permanent, 'graveyard');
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
          if (i < 0) return;
          const [lastTarget] = game.stack.splice(i, 1);
          game.event(`${lastTarget.name} returns to its owner's hand.`);
          if (lastTarget.card && !lastTarget.copy) game.players[lastTarget.card.owner].hand.push(lastTarget.card);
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
        fn((game, ctx) => game.damagePlayer(1 - ctx.ctrl, 1, game.kws(ctx.ev.perm), ctx.ctrl)),
      ),
      { when: (_game, source, event) => event.perm.ctrl === source.ctrl },
    ),
  );
  // ------------------------------------------------------------------ shared pieces for the rest of the set

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  const line = (cardDef: CardDef, start: string) =>
    cardDef.text.split('\n').find(row => row.startsWith(start)) ?? start;
  const after = (row: string) => row.slice(row.indexOf(': ') + 2);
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
    if (n) game.event(`${game.pname(playerIndex)} adds ${n} ${code} mana.`);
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
          if (!permanent) return;
          eot(permanent, { kws: [keyword] });
          if (game.isCreature(permanent)) game.putCounters(permanent, '+1/+1', 1);
          if (game.hasType(permanent, 'planeswalker')) game.putCounters(permanent, 'loyalty', 1);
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
                if (!card) return;
                game.move(card, 'exile');
                game.event(`${game.pname(ctx.ctrl)} exiles ${card.name}.`);
                if (source) source.note = card;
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
          if (card) game.move(card, 'bottom');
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
          me.graveyard.push(...milled);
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
            if (!before.has(permanent) && n) game.putCounters(permanent, '+1/+1', n);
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
          if (permanent) game.destroy(permanent);
          if (targetPlayer !== undefined) {
            for (const creature of creatures(game, targetPlayer)) game.putCounters(creature, '+1/+1', 1);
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
          if (permanent) eot(permanent, { kws: ['hexproof', 'indestructible'] });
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
          if (!permanent) return;
          const { card } = permanent;
          const back = !permanent.token && game.defOf(permanent).mv <= 3;
          game.leave(permanent, 'exile');
          if (!back || !game.take(card)) return;
          const other = game.enter(card, ctx.ctrl, { tapped: true });
          game.later(
            ctx.ctrl,
            cardDef.name,
            `Exile ${card.name}.`,
            () => game.here(other) && game.leave(other, 'exile'),
          );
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
          for (const permanent of creatures(game, ctx.ctrl)) if (game.defOf(permanent).prep) permanent.prepared = true;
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
          for (const permanent of game.battlefield.filter((x: any) => game.isCreature(x))) game.destroy(permanent);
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
          if (!source || game.players[ctx.ctrl].graveyard.length < 7) return;
          game.leave(source, 'graveyard');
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
          if (!permanent) return;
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
          if (!source || !permanent) return;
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
        enter({ tapped: true }).note = color;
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
        if (!card) return;
        game.may(ctx.ctrl, `Surveil 1: you see ${card.name}. Put it into your graveyard?`, () => {
          if (me.library[0] !== card) return;
          me.graveyard.push(me.library.shift());
          game.bump(ctx.ctrl, 'milled');
          const x = def(card.name);
          if (!isLand(x) && !x.types.includes('creature')) game.move(card, 'hand');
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
        if (!permanent) return;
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
          if (!source) return;
          game.leave(source, 'top');
          game.shuffle(game.players[source.card.owner].library);
        }),
      ),
      {
        when: (game, source, event) => {
          // "One or more": once for each combat damage step.
          const key = `${game.turn}:${game.fsStage}`;
          if (event.player === source.ctrl || game.active !== source.ctrl || source.used.fblthp === key) return false;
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
      if (busy || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) return undefined;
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
            if (done || event.player !== ctx.ctrl || !/instant|sorcery/.test(event.d.types.join())) return false;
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
        let did = false;
        eachPlayer(
          ctx.ctrl,
          (playerIndex, next) => {
            const cards = creatures(game, playerIndex);
            if (!cards.length) {
              next();
              return;
            }
            game.pickPerms(playerIndex, 'Sacrifice a creature.', cards, 1, 1, ([permanent]: any[]) => {
              game.leave(permanent, 'graveyard');
              did ||= playerIndex === ctx.ctrl;
              next();
            });
          },
          () => did && make(game, ctx, BEAST),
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
          if (cards.filter(card => !isLand(def(card.name))).length < 2) game.draw(ctx.ctrl, 1);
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
          if (!permanent) return;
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
                for (const id of ids) permanent.counters[id.split('#')[0]] -= 1;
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
        for (const permanent of creatures(game, ctx.ctrl)) eot(permanent, { p: 1, kws: ['haste'] });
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
          game.damagePerm(permanent, 4, ctx.kws, ctx.ctrl);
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
          if (source) eot(source, { p: game.here(ctx.ev.perm) ? game.power(ctx.ev.perm) : 0 });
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
          () => game.castFree(ctx.ctrl, card, { pay: true }) || miss(),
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
            if (n && game.here(ctx.ev.perm)) game.putCounters(ctx.ev.perm, '+1/+1', n);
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
          if (sub(game, ctx.ev.perm, 'Mountain')) addMana(game, ctx.ctrl, 'R', 1);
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
        if (permanent) game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl);
        if (targetPlayer !== undefined) burn(game, ctx, targetPlayer, 2);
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
          const x = game.perm(ctx.source)?.cast?.x ?? 0;
          const found = me.library.filter((card: any) => def(card.name).types.includes('land') && def(card.name).basic);
          const byName = [...new Map(found.map((card: any) => [card.name, card])).values()];
          game.pickCards(
            ctx.ctrl,
            `Search your library for up to ${x} basic land cards with different names.`,
            byName,
            0,
            x,
            (cards: any[]) => {
              for (const card of cards) if (game.take(card)) me.hand.push(card);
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
          for (const permanent of mine(game, ctx.ctrl, x => x.token)) permanent.tapped = false;
        }),
      ),
    );
  });
  // ponytail: this is an ordinary activated ability, so it uses the stack; the printed one is a mana ability.
  defineCard('Loot, the Nexus', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { tap: true },
      makeMode(
        after(cardDef.text),
        [],
        fn((game, ctx) =>
          chooseColor(game, ctx.ctrl, color =>
            addMana(
              game,
              ctx.ctrl,
              color,
              new Set(creatures(game, ctx.ctrl).map((permanent: any) => game.power(permanent))).size,
            ),
          ),
        ),
      ),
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
              if (!cards.length) return;
              game.discardCards(ctx.ctrl, cards);
              search(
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
          if (permanent && x) game.putCounters(permanent, '-1/-1', x);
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
          if (!permanent) return;
          permanent.tapped = false;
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
            if (left <= 0 || !permanents.length) return;
            game.pickPerms(
              ctx.ctrl,
              `Proliferate (${left} left): choose permanents to give another counter of each kind they have.`,
              permanents,
              0,
              permanents.length,
              (cards: any[]) => {
                for (const permanent of cards) {
                  for (const [k, n] of Object.entries(permanent.counters)) {
                    if ((n as number) > 0) game.putCounters(permanent, k, 1);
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
          if (!permanent) return;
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
          game.grant(card, { by: ctx.ctrl, zone: 'exile', spellOnly: true });
          // The permission is used up when the card is cast from exile, which is also when the land's ability ends.
          game.lasting.push({
            until: (x: G) => !x.grants.has(card.id),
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
              if (ids.length !== 2) return;
              game.event(`${game.pname(me)} reveals ${ids.join(' and ')} from outside the game.`);
              game.choose(
                1 - me,
                `Choose which of these ${game.pname(me)} puts into their hand.`,
                ids.map(opt),
                1,
                1,
                ([n]: string[]) => {
                  side.splice(side.indexOf(n), 1);
                  game.players[me].hand.push({ id: game.newId('c'), name: n, owner: me });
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
          if (!cards.length) return;
          for (const card of cards) game.move(card, 'exile');
          game.event(`${names(cards)} ${cards.length > 1 ? 'are' : 'is'} exiled from the graveyard and copied.`);
          game.castAmong(ctx.ctrl, cards, { total: 6, copy: true });
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by !== undefined },
    ),
  );
}
