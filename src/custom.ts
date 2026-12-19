// Hand-written rules for the cards whose text the pattern matcher in cards.ts cannot express.
// Each entry finishes a card the compiler left incomplete: it adds what the failed lines say, using the same effect
// DSL where a line can be scripted and a closure over the game (`g`) where it cannot.
import type { Activated, CardDef, Effect, Filter, Mode, TargetSpec, Trigger } from './cards.ts';

type G = any;
type Ctx = any;

export function customize(CARDS: Record<string, CardDef>, api: any) {
  const { script, parseCost, parseFilter, tokenName, blank, TOKENS } = api;
  const def = (name: string): CardDef => CARDS[name] ?? TOKENS[name];
  const S = (text: string, name?: string): Mode => {
    const m = script(text, name);
    if (!m) throw new Error(`custom.ts: cannot script "${text}"`);
    return m;
  };
  const fx = (text: string) => S(text).effects;
  const fn = (f: (g: G, ctx: Ctx) => void): Effect => ({ op: 'fn', fn: f });
  const M = (text: string, targets: TargetSpec[], ...effects: Effect[]): Mode => ({ text, targets, effects });
  const F = (s: string): Filter => {
    const f = parseFilter(s);
    if (!f) throw new Error(`custom.ts: bad filter "${s}"`);
    return f;
  };
  const bf = (s: string, o: Partial<TargetSpec> = {}): TargetSpec => ({ zone: 'bf', filter: F(s), ...o });
  const OPP: TargetSpec = { zone: 'opp' };
  // A target chosen from cards in graveyards that pass a test.
  const gy = (desc: string, test: (d: CardDef) => boolean, yours = true, optional = false): TargetSpec => ({
    zone: 'gy',
    optional,
    desc,
    pick: (g, ctrl) =>
      g.players.flatMap((pl: any, i: number) =>
        yours && i !== ctrl ? [] : pl.graveyard.filter((c: any) => test(def(c.name))).map((c: any) => c.id),
      ),
  });
  const onStack = (desc: string, test: (s: any, ctrl: number) => boolean): TargetSpec => ({
    zone: 'stack',
    desc,
    pick: (g, ctrl) => g.stack.filter((s: any) => test(s, ctrl)).map((s: any) => s.id),
  });
  const isPermanent = (d: CardDef) => !d.types.includes('instant') && !d.types.includes('sorcery');
  const isLand = (d: CardDef) => d.types.includes('land');
  const mine = (g: G, pi: number, test: (p: any) => boolean = () => true) =>
    g.bf.filter((p: any) => p.ctrl === pi && test(p));
  const creatures = (g: G, pi: number) => mine(g, pi, p => g.isCreature(p));
  const hasCounter = (p: any) => Object.values(p.counters).some(n => (n as number) > 0);
  const eot = (
    p: any,
    b: { p?: number; t?: number; kws?: string[]; subs?: string[]; add?: string[]; base?: [number, number] },
  ) => p.mods.push({ p: 0, t: 0, kws: [], ...b });
  // Shows a player something only they should see, then carries on.
  const show = (g: G, pi: number, text: string, then: () => void = () => {}) =>
    g.choose(pi, text, [{ id: 'ok', label: 'Continue' }], 1, 1, then, true);
  const names = (cs: any[]) => cs.map(c => c.name).join(', ') || 'nothing';

  // Finishes a card: runs the fix, then marks the card as implemented.
  const card = (name: string, f: (d: CardDef) => void) => {
    const d = CARDS[name];
    if (!d) throw new Error(`custom.ts: no card named ${name}`);
    f(d);
    d.supported = true;
    delete d.unsupported;
  };
  const trig = (d: CardDef, on: string, modes: Mode | Mode[], extra: Partial<Trigger> = {}) =>
    d.triggers.push({ on, modes: [modes].flat(), ...extra });
  const hooks = (d: CardDef) => (d.h ??= {});
  const flag = (d: CardDef, f: string) => (d.flags ??= []).push(f);
  const spell = (d: CardDef, ...modes: Mode[]) => (d.modes = modes);
  // Two modes chosen together become one mode; the second mode's target numbers shift past the first's.
  const both = (a: Mode, b: Mode): Mode => ({
    name: [a.name, b.name].filter(Boolean).join(' + ') || undefined,
    text: `${a.text} ${b.text}`,
    targets: [...a.targets, ...b.targets],
    effects: [
      ...a.effects,
      ...b.effects.map(e =>
        typeof e.t === 'number'
          ? { ...e, t: e.t + a.targets.length }
          : e.op === 'fn'
            ? fn((g, ctx) =>
                e.fn(g, Object.assign(Object.create(ctx), { targets: ctx.targets.slice(a.targets.length) })),
              )
            : e,
      ),
    ],
  });
  const pairs = (ms: Mode[]) => ms.flatMap((a, i) => ms.slice(i + 1).map(b => both(a, b)));

  // Searches a library for up to `max` cards passing the test, then shuffles.
  const search = (
    g: G,
    pi: number,
    what: string,
    test: (d: CardDef) => boolean,
    cb: (c: any) => void,
    max = 1,
    after?: () => void,
  ) => {
    const pl = g.players[pi];
    const found = pl.library.filter((c: any) => test(def(c.name)));
    const opts = max === 1 ? [...new Map(found.map((c: any) => [c.name, c])).values()] : found;
    g.pickCards(pi, `Search your library for ${what}: choose up to ${max}, or nothing.`, opts, 0, max, (cs: any[]) => {
      for (const c of cs) {
        g.take(c);
        g.event(`${pl.name} searches their library and finds ${c.name}.`);
        cb(c);
      }
      g.shuffle(pl.library);
      after?.();
    });
  };
  // Looks at the top n cards, takes up to one that passes the test, and puts the rest away.
  const dig = (
    g: G,
    pi: number,
    n: number,
    test: (d: CardDef) => boolean,
    o: { to?: 'hand' | 'bfTapped'; rest: 'bottom' | 'graveyard'; must?: boolean },
  ) => {
    const pl = g.players[pi],
      top = pl.library.splice(0, n);
    if (!top.length) return;
    const dest = o.to === 'bfTapped' ? 'put onto the battlefield tapped' : 'put into your hand';
    g.pickCards(
      pi,
      `You see ${names(top)}. Choose ${o.must ? 'a card' : 'up to one card'} to ${dest}; the rest go ${o.rest === 'bottom' ? 'on the bottom of your library in a random order' : 'to your graveyard'}.`,
      top.filter((c: any) => test(def(c.name))),
      o.must ? 1 : 0,
      1,
      (cs: any[]) => {
        for (const c of cs) {
          top.splice(top.indexOf(c), 1);
          if (o.to === 'bfTapped') g.enter(c, pi, { tapped: true });
          else pl.hand.push(c);
          g.event(`${pl.name} takes ${o.to === 'bfTapped' || o.rest === 'graveyard' ? c.name : 'a card'}.`);
        }
        if (o.rest === 'graveyard') pl.graveyard.push(...top);
        else g.bottomRandom(pi, top);
      },
    );
  };
  // Mills n cards, then lets the player take a permanent card from among them.
  const millAndTake = (g: G, pi: number, n: number) => {
    const pl = g.players[pi],
      cards = pl.library.splice(0, n);
    pl.graveyard.push(...cards);
    g.event(`${pl.name} mills ${names(cards)}.`);
    g.pickCards(
      pi,
      'You may put a permanent card from among the milled cards into your hand.',
      cards.filter((c: any) => isPermanent(def(c.name))),
      0,
      1,
      (cs: any[]) => {
        for (const c of cs) g.move(c, 'hand');
      },
    );
  };
  // Exiles a permanent and returns its card to the battlefield at the beginning of the next end step.
  const blink = (g: G, p: any, ctx: Ctx) => {
    const c = p.card,
      token = p.token;
    g.leave(p, 'exile');
    if (!token)
      g.later(ctx.ctrl, ctx.name, `Return ${c.name} to the battlefield under its owner's control.`, () => {
        if (g.players[c.owner].exile.includes(c) && g.take(c)) g.enter(c, c.owner);
      });
  };
  const noMaxHand = (g: G, pi: number) => (g.players[pi].noMax = g.turn + 1);

  // ------------------------------------------------------------------ spells and modal cards

  card('70,000 Light-Years from Home', d =>
    spell(
      d,
      M(
        d.text,
        [bf(d.text.slice(13, 35))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const who = p.ctrl;
          g.leave(p, 'exile');
          search(
            g,
            who,
            'a basic land card',
            x => x.basic && isLand(x),
            c => g.players[who].hand.push(c),
          );
        }),
      ),
    ),
  );
  card('Federation Field Medic', d =>
    trig(d, 'etb', [
      S(d.text.slice(52, 129)),
      M(
        d.text.slice(132, 192),
        [],
        fn((g, ctx) => mine(g, ctx.ctrl, hasCounter).length && g.draw(ctx.ctrl, 1)),
      ),
    ]),
  );
  card('Federation Resupply', d =>
    spell(
      d,
      M(
        d.text.slice(0, 111),
        [],
        fn((g, ctx) =>
          search(
            g,
            ctx.ctrl,
            d.text.slice(24, 62),
            x => ['Aura', 'Equipment', 'Spacecraft'].some(t => x.subtypes.includes(t)),
            c => g.players[ctx.ctrl].hand.push(c),
          ),
        ),
      ),
    ),
  );
  card('The Needs of the Many', d => {
    d.addSac = F('creature');
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          for (const p of creatures(g, ctx.ctrl)) eot(p, { kws: ['hexproof', 'indestructible'] });
          g.players[ctx.ctrl].stats.hexproof = 1;
          g.players[ctx.ctrl].stats.prevent = 1;
          ctx.item.exileAfter = true;
        }),
      ),
    );
  });
  card('Pure Energy', d =>
    spell(
      d,
      M(
        d.text.slice(0, 64),
        [bf('creature'), bf('creature', { optional: true })],
        fn((g, ctx) => {
          const ps = ctx.targets.map((t: string) => g.perm(t)).filter(Boolean);
          if (ps.length === 1) g.putCounters(ps[0], '+1/+1', 2);
          else for (const p of ps) g.putCounters(p, '+1/+1', 1);
        }),
      ),
    ),
  );
  card('Shields Up!', d =>
    spell(
      d,
      M(
        d.text,
        [bf(d.text.slice(7, 39))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          eot(p, { kws: ['hexproof', 'indestructible'] });
          if (g.isCreature(p)) g.putCounters(p, '+1/+1', 1);
        }),
      ),
    ),
  );
  card("There's Coffee in that Nebula", d =>
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) =>
          dig(g, ctx.ctrl, 5, x => x.subtypes.includes('Plains') || (!isLand(x) && isPermanent(x) && x.mv <= 3), {
            rest: 'bottom',
          }),
        ),
      ),
    ),
  );
  card('The Caretaker', d =>
    trig(
      d,
      'eachEnd',
      M(
        [
          'Target opponent exiles cards from the top of their library until they exile a nonland card.',
          d.text.slice(181, 233),
        ].join(' '),
        [OPP],
        fn((g, ctx) => {
          const opp = 1 - ctx.ctrl,
            { hit, rest } = g.digUntil(opp, (x: CardDef) => !isLand(x));
          g.players[opp].exile.push(...rest, ...hit);
          g.event(`${g.pname(opp)} exiles ${names([...rest, ...hit])} from the top of their library.`);
          if (hit[0] && def(hit[0].name).supported)
            g.may(ctx.ctrl, `Cast ${hit[0].name} without paying its mana cost?`, () => g.castFree(ctx.ctrl, hit[0]));
        }),
      ),
      { when: (g, s) => g.players[s.ctrl].stats.dilemmas > 0 },
    ),
  );
  card('Deep Space Scan', d =>
    spell(
      d,
      M(
        d.text,
        [],
        ...fx(d.text.slice(21, 96)),
        fn((g, ctx) => noMaxHand(g, ctx.ctrl)),
      ),
    ),
  );
  card('Guidance Failure', d => {
    hooks(d).less = (g, _pi, targets) => (g.combat?.attackers.some((a: any) => a.id === targets[0]) ? 1 : 0);
    spell(
      d,
      M(
        d.text.slice(71, 171),
        [bf(d.text.slice(78, 100))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p)
            g.choose(
              p.card.owner,
              `Put ${g.label(p)} on the top or the bottom of your library.`,
              [
                { id: 'top', label: 'Top' },
                { id: 'bottom', label: 'Bottom' },
              ],
              1,
              1,
              ([id]: string[]) => g.leave(p, id),
            );
        }),
      ),
    );
  });
  card('Highly Illogical', d => {
    d.kicker = { mana: parseCost('{1}{U}'), text: '{1}{U}' };
    const mv = (g: G, id: string | null) => def(g.stack.find((s: any) => s.id === id)?.card?.name)?.mv ?? 0;
    hooks(d).check = (g, _pi, c) =>
      !c.kicked && mv(g, c.targets[0]) > 2
        ? 'Without its kicker, Highly Illogical can only target a spell with mana value 2 or less.'
        : null;
    spell(
      d,
      M(
        d.text.split('\n')[1],
        [onStack('a spell (mana value 2 or less unless kicked)', s => s.kind === 'spell')],
        fn((g, ctx) => {
          if (ctx.kicked || mv(g, ctx.targets[0]) <= 2) g.exec({ op: 'counter', t: 0 }, ctx);
        }),
      ),
    );
  });
  card('Jett Reno, Problem Solver', d =>
    trig(
      d,
      'tapped',
      M(
        "Surveil 1. If Jett Reno's power is 4 or greater, instead draw a card.",
        [],
        fn((g, ctx) => {
          const p = g.perm(ctx.source);
          g.exec(p && g.power(p) >= 4 ? { op: 'draw', n: 1 } : { op: 'surveil', n: 1 }, ctx);
        }),
      ),
    ),
  );
  card('Kobayashi Maru Scenario', d => {
    const once = (m: Mode, name: string): Mode => ({
      ...m,
      name,
      ok: (_g, s) => !s?.note?.includes(name),
      effects: [
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) s.note = [...(s.note ?? []), name];
        }),
        ...m.effects,
      ],
    });
    trig(d, 'upkeep', [
      once(M(d.text.slice(79, 179), [bf(d.text.slice(103, 158), { optional: true })], { op: 'bounce', t: 0 }), 'Hail'),
      once(S('Draw two cards.'), 'Sensors'),
      once(S(d.text.slice(222, 265)), 'Transport'),
      once(
        M(
          'You lose the game.',
          [],
          fn((g, ctx) => g.win(1 - ctx.ctrl, `${g.pname(ctx.ctrl)} abandons ship.`)),
        ),
        'Abandon Ship',
      ),
    ]);
  });
  card('Rules of Acquisition', d =>
    spell(
      d,
      {
        ...M(
          d.text.slice(37, 132),
          [bf(d.text.slice(60, 98))],
          fn((g, ctx) => {
            const p = g.perm(ctx.targets[0]);
            if (!p) return;
            g.gainControl(p, ctx.ctrl);
            g.draw(1 - ctx.ctrl, 3);
          }),
        ),
        name: 'Follow the 3rd Rule',
      },
      {
        ...M(
          d.text.slice(158, 262),
          [OPP, bf(d.text.slice(198, 227))],
          fn((g, ctx) => {
            const p = g.perm(ctx.targets[1]);
            if (!p || !ctx.targets[0]) return;
            g.gainControl(p, 1 - ctx.ctrl);
            g.draw(ctx.ctrl, 3);
          }),
        ),
        name: d.text.slice(135, 155),
      },
    ),
  );
  card("Subcommander T'Pol", d =>
    trig(d, 'etb', [
      M(d.text.slice(53, 99), [onStack('an activated or triggered ability on the stack', s => s.kind === 'ability')], {
        op: 'counter',
        t: 0,
      }),
      M(
        d.text.slice(102, 170),
        [bf(d.text.slice(123, 143), { optional: true })],
        { op: 'tap', t: 0 },
        { op: 'stun', t: 0, n: 1 },
      ),
    ]),
  );
  card('Test of Priorities', d =>
    spell(d, S(d.text.slice(34, 62), 'Power to Engines'), {
      ...M(
        d.text.slice(89, 224),
        [bf(d.text.slice(102, 122))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) blink(g, p, ctx);
        }),
      ),
      name: d.text.slice(65, 86),
    }),
  );
  card("V'Ger, the Intruder", d => {
    const modes = [
      M(
        d.text.slice(56, 105),
        [OPP],
        fn((g, ctx) =>
          show(g, ctx.ctrl, `${g.pname(1 - ctx.ctrl)}'s hand: ${names(g.players[1 - ctx.ctrl].hand)}.`, () =>
            g.draw(ctx.ctrl, 1),
          ),
        ),
      ),
      M(
        d.text.slice(108, 172),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.lasting.push({
            until: (x: G) => x.active === me,
            boost: (p: any) => (p.ctrl !== me && g.isCreature(p) ? { p: -1, t: 0, kws: [] } : undefined),
          });
        }),
      ),
    ];
    trig(d, 'etb', modes);
    trig(d, 'attacks', modes);
  });
  // ponytail: the exiled cards are not hidden from the other player, since the engine has no face-down exile.
  card('Vulcan Mind-Meld', d =>
    spell(
      d,
      M(
        d.text,
        [OPP],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            opp = 1 - me;
          const exile = (from: number, by: number, n: number) => {
            const cards = g.players[from].library.splice(0, n);
            g.players[from].exile.push(...cards);
            for (const c of cards) g.playable.set(c.id, { by, until: Infinity, any: true });
            g.event(
              `${g.pname(by)} exiles ${names(cards)} from the top of ${g.pname(from)}'s library and may play ${cards.length === 1 ? 'it' : 'them'}.`,
            );
          };
          exile(me, opp, 1);
          exile(opp, me, 2);
        }),
      ),
    ),
  );
  card('Wesley Crusher, Starfleet Cadet', d =>
    trig(
      d,
      'etb',
      pairs([
        M(
          d.text.slice(49, 113),
          [onStack('a noncreature spell', s => s.kind === 'spell' && !def(s.card.name).types.includes('creature'))],
          { op: 'counter', t: 0, unless: 2 },
        ),
        S(d.text.slice(116, 185)),
        M(
          d.text.slice(188, 231),
          [bf('creature')],
          fn((g, ctx) => {
            const p = g.perm(ctx.targets[0]);
            if (p) eot(p, { kws: ["can't be blocked"] });
          }),
        ),
        M(d.text.slice(234, 289), [{ zone: 'player' }], { op: 'draw', n: 2, t: 0 }, { op: 'discard', n: 2, t: 0 }),
      ]),
    ),
  );
  card(
    'Commander Raffi Musiker',
    d =>
      d.triggers.length ||
      trig(d, 'etb', [
        M(
          d.text.slice(46, 108),
          [gy('a card in a graveyard', () => true, false, true)],
          { op: 'exileCard', t: 0 },
          { op: 'life', n: 2 },
        ),
        S(d.text.slice(111, 140)),
      ]),
  );
  card('The Destruction of Praxis', d =>
    spell(
      d,
      M(
        d.text,
        [],
        ...fx(d.text.slice(21, 125)),
        fn((g, ctx) => {
          if (g.snw(ctx.ctrl) >= 6) g.run(fx('Create two 2/1 red Klingon Warrior creature tokens with haste.'), ctx);
        }),
      ),
    ),
  );
  card('Eject the Warp Core', d => {
    d.kicker = { sac: F(d.text.slice(20, 40)), text: d.text.slice(51, 84) };
    spell(
      d,
      M(
        d.text.split('\n')[1],
        [bf('creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            n = ctx.kicked ? -6 : -2;
          if (p) eot(p, { p: n, t: n });
        }),
      ),
    );
  });
  card('Gabriel Lorca, Mirror Menace', d => {
    d.gyTrigs = [
      {
        on: 'dilemma',
        when: (_g, s, ev) => ev.player === s.ctrl,
        modes: [
          M(
            'You may pay {B}. If you do, return Gabriel Lorca from your graveyard to your hand.',
            [],
            fn((g, ctx) => {
              const c = ctx.ev.card,
                plan = () => g.plan(ctx.ctrl, parseCost('{B}'));
              if (g.players[ctx.ctrl].graveyard.includes(c) && plan())
                g.may(ctx.ctrl, 'Pay {B} to return Gabriel Lorca from your graveyard to your hand?', () => {
                  const p = plan();
                  if (!p) return;
                  g.pay(ctx.ctrl, p);
                  g.move(c, 'hand');
                  g.event(`${g.pname(ctx.ctrl)} pays {B} and returns Gabriel Lorca to their hand.`);
                });
            }),
          ),
        ],
      },
    ];
  });
  card('A Good Day to Die', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            me = ctx.ctrl;
          if (!p) return;
          eot(p, { p: 2 });
          g.turnTrigs.push({
            on: 'dies',
            test: (c: any) => c.perm === p,
            ctrl: me,
            name: d.name,
            text: 'Draw a card.',
            fn: () => g.draw(me, 1),
          });
        }),
      ),
    ),
  );
  card('Pattern Buffer Preservation', d =>
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => dig(g, ctx.ctrl, 2, () => true, { rest: 'graveyard', must: true })),
      ),
    ),
  );
  card('Resistance Is Futile', d =>
    spell(
      d,
      S(d.text.slice(15, 51)),
      M(
        d.text.slice(54, 156),
        [
          gy(
            'an artifact creature card with mana value 3 or less in your graveyard',
            x => x.types.includes('artifact') && x.types.includes('creature') && x.mv <= 3,
          ),
        ],
        { op: 'reanimate', t: 0 },
      ),
    ),
  );
  card('Stray from History', d => {
    const t = (optional: boolean) =>
      gy(
        'a creature or Spacecraft card in your graveyard',
        x => x.types.includes('creature') || x.subtypes.includes('Spacecraft'),
        true,
        optional,
      );
    spell(
      d,
      {
        ...M(d.text.slice(34, 125), [t(false), t(true)], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }),
        name: 'Rewrite the Past',
      },
      {
        ...M(
          d.text.slice(150, 237),
          [OPP],
          fn((g, ctx) => {
            const opp = g.players[1 - ctx.ctrl];
            g.event(`${opp.name} reveals their hand: ${names(opp.hand)}.`);
            g.pickCards(
              ctx.ctrl,
              `Choose a nonland card from ${opp.name}'s hand to exile.`,
              opp.hand.filter((c: any) => !isLand(def(c.name))),
              1,
              1,
              (cs: any[]) => {
                for (const c of cs) {
                  g.move(c, 'exile');
                  g.event(`${c.name} is exiled from ${opp.name}'s hand.`);
                }
              },
            );
          }),
        ),
        name: 'Repair the Timeline',
      },
    );
  });
  card('Tell Me What You See', d => {
    trig(
      d,
      'etb',
      M(
        ['Target opponent may have you draw a card.', d.text.slice(72, 122)].join(' '),
        [OPP],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.may(
            1 - me,
            `Have ${g.pname(me)} draw a card? If you don't, you lose 4 life and they surveil 1.`,
            () => g.draw(me, 1),
            () => {
              g.life(1 - me, -4);
              g.exec({ op: 'surveil', n: 1 }, ctx);
            },
          );
        }),
      ),
    );
    trig(
      d,
      'dilemma',
      M(
        "You may return Tell Me What You See to its owner's hand.",
        [],
        fn((g, ctx) => {
          const p = g.perm(ctx.source);
          if (p)
            g.may(
              ctx.ctrl,
              "Return Tell Me What You See to its owner's hand?",
              () => g.bf.includes(p) && g.leave(p, 'hand'),
            );
        }),
      ),
    );
  });
  card('Brazen Bluff', d =>
    spell(
      d,
      M(
        d.text,
        [
          onStack(
            'a noncreature spell an opponent controls',
            (s, ctrl) => s.kind === 'spell' && s.ctrl !== ctrl && !def(s.card.name).types.includes('creature'),
          ),
        ],
        fn((g, ctx) => {
          const item = g.stack.find((s: any) => s.id === ctx.targets[0]),
            me = ctx.ctrl;
          if (!item) return;
          g.may(
            item.ctrl,
            `Exile your spell ${item.name}? If you don't, ${g.pname(me)} may cast a noncreature spell from their hand without paying its mana cost.`,
            () => {
              g.stack = g.stack.filter((s: any) => s !== item);
              if (!item.copy) g.players[item.card.owner].exile.push(item.card);
              g.event(`${item.name} is exiled.`);
            },
            () =>
              g.pickCards(
                me,
                'You may cast a noncreature spell from your hand without paying its mana cost.',
                g.players[me].hand.filter(
                  (c: any) => !isLand(def(c.name)) && !def(c.name).types.includes('creature') && def(c.name).supported,
                ),
                0,
                1,
                (cs: any[]) => {
                  for (const c of cs) g.castFree(me, c);
                },
              ),
          );
        }),
      ),
    ),
  );
  card('Captain James T. Kirk', d => {
    const ms = [S(d.text.slice(113, 146)), S(d.text.slice(149, 189)), S(d.text.slice(192, 242))];
    const more = [...pairs(ms), both(both(ms[0], ms[1]), ms[2])].map(m => ({
      ...m,
      ok: (g: G, _s: any, ctrl: number) => !g.players[ctrl].hand.length,
    }));
    d.triggers = d.triggers.filter(t => !['etb', 'attacks'].includes(t.on));
    trig(d, 'etb', [...ms, ...more]);
    trig(d, 'attacks', [...ms, ...more]);
  });
  card('Dominion Infiltration', d => {
    const slot = bf('creature an opponent controls', { optional: true });
    hooks(d).check = (_g, _pi, c) =>
      c.targets.filter(Boolean).length === c.x
        ? null
        : `Dominion Infiltration needs exactly X targets: you chose X = ${c.x}.`;
    spell(
      d,
      M(
        d.text,
        [slot, slot, slot, slot, slot, slot],
        fn((g, ctx) => {
          const made = [...new Set(ctx.targets as string[])]
            .map(t => g.perm(t))
            .filter(Boolean)
            .map(p => g.copyToken(p, ctx.ctrl, { kws: ['changeling', 'haste'] }));
          if (made.length)
            g.later(ctx.ctrl, d.name, 'Exile the copies.', () => {
              for (const p of made) if (g.bf.includes(p)) g.leave(p, 'exile');
            });
        }),
      ),
    );
  });
  card('Infinite Diversity', d =>
    spell(
      d,
      M(
        d.text,
        [
          gy(
            'an instant or sorcery card in your graveyard',
            x => x.types.includes('instant') || x.types.includes('sorcery'),
          ),
        ],
        fn((g, ctx) => {
          const c = g.gyCard(ctx.targets[0]),
            me = ctx.ctrl;
          ctx.item.exileAfter = true;
          if (!c) return;
          g.move(c, 'exile');
          const n = g.fed(me);
          g.event(`${c.name} is exiled and copied ${n} time(s).`);
          g.queue.unshift(
            ...Array.from(
              { length: n },
              (_, i) => () =>
                g.may(me, `Cast copy ${i + 1} of ${n} of ${c.name} without paying its mana cost?`, () =>
                  g.castFree(me, { id: g.newId('c'), name: c.name, owner: me }, { copy: true }),
                ),
            ),
          );
        }),
      ),
    ),
  );
  card('Khaaaaaaaaaaaannn!', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) eot(p, { kws: ['exile instead'] });
        }),
        { op: 'damage', n: 'XX', t: 0 },
      ),
    ),
  );
  card('Planetary Bombardment', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature')],
        fn((g, ctx) => g.exec({ op: 'damage', n: g.players[ctx.ctrl].stats.died ? 4 : 2, t: 0 }, ctx)),
      ),
    ),
  );
  card('Branching Timeline', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            top = g.players[me].library.splice(0, g.snw(me));
          g.event(`${g.pname(me)} reveals ${names(top)}.`);
          const stay = top.filter((c: any) => isPermanent(def(c.name)));
          g.bottomRandom(
            me,
            top.filter((c: any) => !stay.includes(c)),
          );
          for (const c of stay) g.enter(c, me, { tapped: true });
        }),
      ),
    ),
  );
  card('Common Goal', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature you control'), bf(d.text.slice(88, 117)), bf('creature you control', { optional: true })],
        fn((g, ctx) => {
          const to = g.perm(ctx.targets[1]);
          if (!to) return;
          for (const a of [...new Set([ctx.targets[0], ctx.targets[2]])].map(t => g.perm(t)).filter(Boolean))
            g.damagePerm(to, g.power(a), g.kws(a), a.ctrl);
        }),
      ),
    ),
  );
  card('Dr. Leonard "Bones" McCoy', d => {
    d.triggers = d.triggers.filter(t => t.on !== 'etb');
    trig(d, 'etb', [
      M(
        d.text.slice(44, 117),
        [gy('a non-Doctor permanent card in your graveyard', x => isPermanent(x) && !x.subtypes.includes('Doctor'))],
        { op: 'raise', t: 0 },
      ),
      M(
        d.text.slice(120, 311),
        [bf('other creature', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            me = ctx.ctrl;
          if (!p || p.token) return;
          g.turnTrigs.push({
            on: 'dies',
            test: (c: any) => c.perm === p,
            ctrl: me,
            name: d.name,
            text: `Return ${p.card.name} to the battlefield with a +1/+1 counter at the beginning of the next end step.`,
            fn: () =>
              g.later(me, d.name, `Return ${p.card.name} to the battlefield with a +1/+1 counter on it.`, () => {
                if (g.players[p.card.owner].graveyard.includes(p.card) && g.take(p.card))
                  g.enter(p.card, p.card.owner, { counters: { '+1/+1': 1 } });
              }),
          });
        }),
      ),
    ]);
  });
  card('First Contact', d => {
    hooks(d).onCast = (g, item) => (item.first = g.casts[item.ctrl] === 1);
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          millAndTake(g, ctx.ctrl, 4);
          if (ctx.item.first) g.queue.unshift(() => g.life(ctx.ctrl, 2));
        }),
      ),
    );
  });
  card("I'm a Doctor, Not a . . .", d =>
    spell(
      d,
      M(
        d.text,
        [bf(d.text.slice(30, 50))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          g.putCounters(p, '+1/+1', 1);
          p.tapped = false;
          eot(p, { p: 1, t: 1, subs: ['Doctor'] });
        }),
      ),
    ),
  );
  card('Live Long and Prosper', d => {
    d.uncounterable = true;
    spell(
      d,
      M(
        d.text.split('\n')[1],
        [],
        fn((g, ctx) => {
          const pl = g.players[ctx.ctrl];
          g.life(ctx.ctrl, pl.life);
          g.draw(ctx.ctrl, pl.hand.length);
          noMaxHand(g, ctx.ctrl);
        }),
      ),
    );
  });
  card('Mirror Universe Intrusion', d => {
    d.kicker = { mana: parseCost('{4}{U}{B}'), text: '{4}{U}{B}' };
    hooks(d).check = (_g, _pi, c) =>
      c.kicked
        ? c.targets[1]
          ? null
          : 'When kicked, Mirror Universe Intrusion targets an opponent: send it as the second target.'
        : c.targets[0]
          ? null
          : 'Mirror Universe Intrusion needs a target creature an opponent controls.';
    spell(
      d,
      M(
        d.text.split('\n')[1],
        [bf(d.text.slice(118, 147), { optional: true }), { ...OPP, optional: true }],
        fn((g, ctx) => {
          const from = ctx.kicked ? creatures(g, 1 - ctx.ctrl) : [g.perm(ctx.targets[0])].filter(Boolean);
          for (const p of from) g.copyToken(p, ctx.ctrl, { kws: ['menace'] });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ shared pieces for permanents

  const tokenFx = (text: string) => fx(text)[0];
  const OFFICER = tokenFx('Create a 1/1 red Officer creature token.');
  const BORG = tokenFx('Create a 1/1 colorless Borg artifact creature token.');
  const make = (g: G, ctx: Ctx, token: Effect, n = 1, o: any = {}) => g.exec({ ...token, n, ...o }, ctx);
  const namedToken = (name: string, o: Partial<CardDef>) => {
    TOKENS[name] = { ...blank(name), token: true, ...o };
    return name;
  };
  const createNamed = (g: G, pi: number, name: string, o: any = {}) =>
    g.enter({ id: g.newId('c'), name, owner: pi }, pi, { token: true, ...o });
  const ability = (
    d: CardDef,
    text: string,
    cost: Omit<Activated['cost'], 'mana'> & { mana?: any },
    mode: Mode | Mode[],
    o: Partial<Activated> = {},
  ) =>
    d.activated.push({
      cost: { ...cost, mana: typeof cost.mana === 'string' ? parseCost(cost.mana) : cost.mana },
      text,
      modes: [mode].flat(),
      ...o,
    });
  const zoneAb = (
    d: CardDef,
    zone: 'hand' | 'graveyard',
    text: string,
    mana: string,
    card: 'discard' | 'exile' | 'bottom',
    mode: Mode,
    sorcery = false,
  ) => (d.zoneAbs ??= []).push({ zone, ab: { cost: { mana: parseCost(mana), card }, text, modes: [mode], sorcery } });
  // Cost: tap n untapped permanents you control that pass the test.
  const tapN = (n: number, what: string, test: (g: G, x: any) => boolean) => ({
    can: (g: G, _p: any, pi: number) => mine(g, pi, x => !x.tapped && test(g, x)).length >= n,
    pay: (g: G, _p: any, pi: number, _paid: any, next: () => void) =>
      g.pickPerms(
        pi,
        `Choose ${n} untapped ${what} you control to tap.`,
        mine(g, pi, x => !x.tapped && test(g, x)),
        n,
        n,
        (ps: any[]) => {
          for (const x of ps) g.tap(x);
          next();
        },
      ),
  });
  // Cost: sacrifice one permanent you control that passes the test. What was sacrificed is remembered in `paid`.
  const sacOne = (what: string, test: (g: G, x: any, p: any) => boolean) => ({
    can: (g: G, p: any, pi: number) => mine(g, pi, x => test(g, x, p)).length > 0,
    pay: (g: G, p: any, pi: number, paid: any, next: () => void) =>
      g.pickPerms(
        pi,
        `Choose ${what} to sacrifice.`,
        mine(g, pi, x => test(g, x, p)),
        1,
        1,
        ([x]: any[]) => {
          paid.subtypes = g.subtypes(x);
          g.leave(x, 'graveyard');
          next();
        },
      ),
  });
  const yours = (_g: G, s: any, ev: any) => ev.player === s.ctrl;
  const lookAtHand = (g: G, me: number, then: (hand: any[]) => void) => {
    const opp = g.players[1 - me];
    show(g, me, `${opp.name}'s hand: ${names(opp.hand)}.`, () => then(opp.hand));
  };
  // "If this is the second time this ability has resolved this turn."
  const secondTime = (g: G, ctx: Ctx) => {
    const s = g.perm(ctx.source);
    if (!s) return false;
    s.used.resolved = s.used.resolvedTurn === g.turn ? s.used.resolved + 1 : 1;
    s.used.resolvedTurn = g.turn;
    return s.used.resolved === 2;
  };
  const revealUntilLands = (g: G, me: number, n: number, tapped: boolean) => {
    const { hit, rest } = g.digUntil(me, isLand, n);
    g.event(`${g.pname(me)} reveals ${names([...rest, ...hit])}.`);
    g.bottomRandom(me, rest);
    return hit.map((c: any) => g.enter(c, me, { tapped }));
  };
  const discover = (g: G, ctx: Ctx, n: number) => {
    const me = ctx.ctrl,
      pl = g.players[me],
      { hit, rest } = g.digUntil(me, (x: CardDef) => !isLand(x) && x.mv <= n);
    g.event(`${pl.name} discovers ${n}, exiling ${names([...rest, ...hit])}.`);
    const c = hit[0];
    const finish = () => g.bottomRandom(me, rest);
    if (!c) return finish();
    pl.exile.push(c);
    g.may(
      me,
      `Discover: cast ${c.name} without paying its mana cost? Otherwise it goes to your hand.`,
      () => {
        if (!g.castFree(me, c)) g.move(c, 'hand');
        finish();
      },
      () => {
        g.move(c, 'hand');
        finish();
      },
    );
  };
  const exileTopPlayable = (g: G, me: number, cards: any[], until: number, extra: any = {}) => {
    g.players[me].exile.push(...cards);
    for (const c of cards) g.playable.set(c.id, { by: me, until, ...extra });
  };

  // ------------------------------------------------------------------ white

  card('Andromedan Automatons', d =>
    trig(
      d,
      'etb',
      M(
        'You may search your library for any number of cards named Andromedan Automatons, reveal them, put them into your hand, then shuffle.',
        [],
        fn((g, ctx) =>
          search(
            g,
            ctx.ctrl,
            d.text.slice(73, 106),
            x => x.name === d.name,
            c => g.players[ctx.ctrl].hand.push(c),
            99,
          ),
        ),
      ),
    ),
  );
  const artifactCreatureHits = (g: G, s: any, ev: any) =>
    ev.perm &&
    ev.perm.ctrl === s.ctrl &&
    g.bf.includes(ev.perm) &&
    g.hasType(ev.perm, 'artifact') &&
    g.isCreature(ev.perm);
  card('Antagonist Incorporator', d =>
    trig(d, 'combatDamage', S(['You may pay {1}.', d.text.slice(110, 173)].join(' ')), {
      when: artifactCreatureHits,
    }),
  );
  card('Hive Mind Coprocessor', d =>
    trig(d, 'combatDamage', S(['You may pay 1 life.', d.text.slice(113, 136)].join(' ')), {
      when: artifactCreatureHits,
    }),
  );
  card('Brad Boimler, Eager Ensign', d =>
    trig(
      d,
      'tapped',
      M(
        'Until end of turn, if one or more counters would be put on a permanent you control, that many plus one are put on it instead.',
        [],
        fn((g, ctx) => g.bump(ctx.ctrl, 'extraCounters')),
      ),
    ),
  );
  card('Captain Benjamin Sisko', d => {
    trig(
      d,
      'endStep',
      M(
        "Create a 1/1 red Officer creature token for each dilemma you've faced this turn.",
        [],
        fn((g, ctx) => make(g, ctx, OFFICER, g.players[ctx.ctrl].stats.dilemmas ?? 0)),
      ),
    );
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{2}{W}{U}{B}{R}{G}', tap: true },
      M(
        [
          d.text.slice(141, 182),
          'You may cast spells with mana value up to the number of Officers you control from among them without paying their mana costs.',
        ].join(' '),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            pl = g.players[me],
            cards = pl.library.splice(0, 5);
          pl.exile.push(...cards);
          g.event(`${pl.name} exiles ${names(cards)}.`);
          const ask = () => {
            const max = mine(g, me, p => g.hasType(p, 'Officer')).length;
            const ok = cards.filter(
              (c: any) =>
                pl.exile.includes(c) && !isLand(def(c.name)) && def(c.name).supported && def(c.name).mv <= max,
            );
            g.pickCards(
              me,
              'You may cast one of these without paying its mana cost. Choose nothing to stop.',
              ok,
              0,
              1,
              ([c]: any[]) => {
                if (!c) return;
                g.queue.unshift(ask);
                g.castFree(me, c);
              },
            );
          };
          ask();
        }),
      ),
    );
  });
  card('Captain Jean-Luc Picard', d => {
    trig(d, 'cast', S('Create a 1/1 red Officer creature token.'), {
      when: (g, s, ev) => yours(g, s, ev) && (ev.d.types.includes('creature') || ev.d.subtypes.includes('Spacecraft')),
    });
    ability(
      d,
      d.text.split('\n')[1],
      { extra: tapN(7, 'Officers', (g, x) => g.hasType(x, 'Officer')) },
      M(
        d.text.slice(171, 289),
        [],
        fn((g, ctx) =>
          search(
            g,
            ctx.ctrl,
            'a Spacecraft card',
            x => x.subtypes.includes('Spacecraft'),
            c => g.enter(c, ctx.ctrl, { counters: { charge: 7 } }),
          ),
        ),
      ),
    );
  });
  card('Conquest Mission', d =>
    trig(
      d,
      'enters',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) g.putCounters(s, 'quest', 1);
          make(g, ctx, BORG, (s?.counters.quest ?? 0) >= 6 ? 2 : 1);
        }),
      ),
      { when: (g, s, ev) => ev.perm.ctrl === s.ctrl && !ev.perm.token && g.hasType(ev.perm, 'artifact') },
    ),
  );
  card(
    'Deanna Troi, Psychic Counsel',
    d => (hooks(d).enters = (g, s, p) => p.ctrl === s.ctrl && g.isCreature(p) && g.putCounters(p, '+1/+1', 1)),
  );
  card('Dr. Beverly Crusher', d => {
    hooks(d).trigX = (_g, s, p, on) => (on === 'gainLife' && p.ctrl === s.ctrl ? 1 : 0);
    if (!d.triggers.some(t => t.on === 'gainLife')) trig(d, 'gainLife', S('Put a +1/+1 counter on ~.'));
  });
  card('Dr. McCoy, Surly Surgeon', d => flag(d, 'shieldCounters'));
  card('Excalbian Gamemaster', d =>
    trig(d, 'creatureDies', S('Put a +1/+1 counter on target creature you control.'), {
      when: (_g, s, ev) => ev.perm === s || ev.perm.ctrl === s.ctrl,
    }),
  );
  card('Ghost of Illyria', d =>
    trig(
      d,
      'etb',
      M(
        d.text.split('\n').at(-1)!,
        [bf('other nonland permanent you control', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) blink(g, p, ctx);
        }),
      ),
    ),
  );
  card("Miles O'Brien, Transporter Ops", d =>
    trig(d, 'eachEnd', S('Draw a card.'), { when: (g, s) => g.players[s.ctrl].stats.bounced > 0 }),
  );
  card('Peace in Our Time', d => {
    trig(
      d,
      'eachCombat',
      M(
        "That player may draw a card. If they do, they can't attack this turn and you put a peace counter on Peace in Our Time.",
        [],
        fn((g, ctx) => {
          const who = g.active;
          g.may(who, "Peace in Our Time: draw a card? If you do, you can't attack this turn.", () => {
            g.draw(who, 1);
            g.players[who].stats.cantAttack = 1;
            const s = g.perm(ctx.source);
            if (s) g.putCounters(s, 'peace', 1);
          });
        }),
      ),
      { when: () => true },
    );
    trig(
      d,
      'upkeep',
      M(
        'You win the game.',
        [],
        fn((g, ctx) => g.win(ctx.ctrl, 'Peace in Our Time has twelve peace counters.')),
      ),
      { when: (g, s, ev) => yours(g, s, ev) && (s.counters.peace ?? 0) >= 12 },
    );
  });
  card('Rutherford, Upgraded Ensign', d => {
    trig(
      d,
      'etb',
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => dig(g, ctx.ctrl, 6, x => x.types.includes('artifact'), { rest: 'bottom' })),
      ),
    );
    trig(d, 'cast', S('Put a +1/+1 counter on target creature.'), {
      when: (g, s, ev) => yours(g, s, ev) && ev.d.subtypes.includes('Spacecraft'),
    });
  });
  card('Sulu, Space Swashbuckler', d =>
    trig(d, 'tapped', S('Draw a card.'), { when: (g, s, ev) => ev.perm === s && g.players[s.ctrl].stats.gear > 0 }),
  );
  card('Troubling Tribbles', d =>
    trig(
      d,
      'upkeep',
      M(
        "Create a token that's a copy of Troubling Tribbles.",
        [],
        fn((g, ctx) => g.copyToken(g.perm(ctx.source) ?? d.name, ctx.ctrl)),
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  card('Anthropological Mission', d =>
    trig(
      d,
      'castNoncreature',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) g.putCounters(s, 'quest', 1);
          g.draw(ctx.ctrl, 1);
          if ((s?.counters.quest ?? 0) < 3) g.queue.unshift(() => g.discard(ctx.ctrl, 1));
        }),
      ),
    ),
  );
  card('Cloak and Phaser', d => (hooks(d).less = (g, pi) => g.snw(pi)));
  card('Dominion Saboteur', d => {
    hooks(d).asEnters = (g, ctrl, enter) =>
      g.pickPerms(
        ctrl,
        'You may have Dominion Saboteur enter as a copy of an artifact or creature. Choose nothing to have it enter as itself.',
        g.bf.filter((p: any) => g.isCreature(p) || g.hasType(p, 'artifact')),
        0,
        1,
        ([p]: any[]) => {
          const me = enter(p ? { as: p.as ?? p.card.name, counters: { ...p.counters } } : {});
          if (p) me.nonLegend = true;
        },
      );
  });
  card('Ensign Pavel Chekov', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            opp = g.players[1 - me],
            cards = opp.library.splice(0, g.snw(me));
          opp.exile.push(...cards);
          g.event(`${opp.name} exiles ${names(cards)} from the top of their library.`);
          g.pickCards(
            me,
            'Choose a land card exiled this way. You may play it for as long as it remains exiled.',
            cards.filter((c: any) => isLand(def(c.name))),
            1,
            1,
            ([c]: any[]) => {
              if (c) g.playable.set(c.id, { by: me, until: Infinity });
            },
          );
        }),
      ),
    ),
  );
  card('Gwyndala, the Progeny', d => {
    const heirloom = namedToken('Neuroflux Heirloom', {
      types: ['artifact'],
      subtypes: ['Equipment'],
      typeLine: 'Token Artifact — Equipment',
      text: 'Equipped creature gets +1/+1.\nEquip {2}',
      attach: { p: 1, t: 1, kws: [] },
      equip: parseCost('{2}'),
    });
    trig(
      d,
      'etb',
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, heirloom, { attachTo: g.perm(ctx.source)?.id })),
      ),
    );
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{2}' },
      M(
        d.text.slice(170, 268),
        [bf(d.text.slice(228, 249))],
        fn((g, ctx) => {
          const of = g.perm(ctx.targets[0]);
          if (!of) return;
          for (const p of mine(g, ctx.ctrl, x => x.token && g.hasType(x, 'Equipment') && x !== of)) {
            const was = p.as;
            p.as = of.as ?? of.card.name;
            g.atCleanup.push(() => (p.as = was));
          }
        }),
      ),
    );
  });
  card('H.M.S. Bounty, Unlikely Timeship', d => {
    trig(
      d,
      'etb',
      M(
        'You may search your library for a Whale card, reveal it, put it into your hand, then shuffle.',
        [],
        fn((g, ctx) =>
          search(
            g,
            ctx.ctrl,
            'a Whale card',
            x => x.subtypes.includes('Whale'),
            c => g.players[ctx.ctrl].hand.push(c),
          ),
        ),
      ),
    );
    trig(
      d,
      'combatDamage',
      M(
        d.text.split('\n')[1],
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.draw(me, 1);
          if (mine(g, me, p => g.hasType(p, 'Whale')).length && !g.extraBegun[me] && !g.extraTurns.includes(me)) {
            g.extraTurns.push(me);
            g.event(`${g.pname(me)} will take an extra turn after this one.`);
          }
        }),
      ),
      { when: (_g, s, ev) => ev.perm === s },
    );
  });
  card('Hoshi Sato, Exolinguist', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [],
        fn((g, ctx) => dig(g, ctx.ctrl, g.fed(ctx.ctrl), () => true, { rest: 'bottom', must: true })),
      ),
    ),
  );
  card('Lieutenant Commander Data', d => {
    trig(d, 'cast', S('Put a +1/+1 counter on ~.'), { when: (_g, _s, ev) => !ev.d.types.includes('creature') });
    const withCounters = (g: G, pi: number) => creatures(g, pi).filter(hasCounter);
    const total = (g: G, pi: number) =>
      withCounters(g, pi).reduce(
        (n: number, p: any) => n + Object.values(p.counters).reduce((a: number, b: any) => a + b, 0),
        0,
      );
    // The creatures are fixed when payment starts, because a Spacecraft can stop being a creature as its counters go.
    const remove = (g: G, pi: number, left: number, next: () => void, from = withCounters(g, pi)): void =>
      left === 0
        ? next()
        : g.choose(
            pi,
            `Remove a counter from a creature you control (${left} more to remove).`,
            from.flatMap((p: any) =>
              Object.keys(p.counters)
                .filter(k => p.counters[k] > 0)
                .map(k => ({ id: `${p.id}:${k}`, label: `${k} counter from ${g.label(p)}` })),
            ),
            1,
            1,
            ([id]: string[]) => {
              const [pid, kind] = id.split(':'),
                p = g.perm(pid);
              if (--p.counters[kind] <= 0) delete p.counters[kind];
              remove(g, pi, left - 1, next, from);
            },
          );
    ability(
      d,
      d.text.split('\n')[1],
      {
        mana: '{1}',
        extra: { can: (g, _p, pi) => total(g, pi) >= 3, pay: (g, _p, pi, _paid, next) => remove(g, pi, 3, next) },
      },
      S('Draw a card.'),
    );
  });
  card(
    'Lt. Cmdr. Geordi La Forge',
    d =>
      (hooks(d).counters = (g, s, p, kind, n) =>
        kind === 'charge' && p.ctrl === s.ctrl && g.hasType(p, 'artifact') ? n * 2 : n),
  );
  card('Marooned', d => {
    flag(d, 'freeze');
    trig(
      d,
      'etb',
      M(['You may pay {3}.', d.text.slice(69, 104)].join(' '), [], {
        op: 'ifDo',
        may: true,
        cost: { mana: parseCost('{3}') },
        after: M('Tap enchanted permanent.', [], { op: 'tap', t: 'attached' }),
        text: 'Pay {3} to tap enchanted permanent?',
      }),
    );
  });
  card('Mr. Spock, Science Officer', d => flag(d, 'drawDouble'));
  card('Nyota Uhura, Communications', d => {
    hooks(d).asEnters = (g, ctrl, enter) =>
      g.choose(
        ctrl,
        'Nyota Uhura: choose a number between 0 and 10.',
        Array.from({ length: 11 }, (_, i) => ({ id: `${i}`, label: `${i}` })),
        1,
        1,
        ([n]: string[]) => {
          enter().note = +n;
          g.event(`${g.pname(ctrl)} chooses ${n} for Nyota Uhura.`);
        },
      );
    trig(d, 'cast', S('Draw a card.'), { when: (_g, s, ev) => ev.player !== s.ctrl && ev.d.mv === s.note });
  });
  card('Romulan Bird-of-Prey', d => {
    hooks(d).boost = (g, s, p) => p === s && !g.isCreature(p) && { kws: ['hexproof'] };
    trig(d, 'castNoncreature', S('Put two charge counters on ~.'), {
      when: (g, s, ev) => yours(g, s, ev) && !g.isCreature(s),
    });
  });
  card('Scotty, Miracle Worker', d => flag(d, 'scotty'));
  card('Seven of Nine, Unassimilated', d => {
    trig(
      d,
      'main1',
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          g.draw(ctx.ctrl, 1);
          if (g.snw(ctx.ctrl) < 5) g.queue.unshift(() => g.discard(ctx.ctrl, 1));
        }),
      ),
    );
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{6}{U}' },
      M(
        d.text.slice(141, 193),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) (s.perma ??= []).push({ p: 0, t: 0, kws: [], base: [7, 9] });
        }),
      ),
      {
        only: (g, _p, pi) =>
          g.snw(pi) >= 7
            ? null
            : 'That ability can be activated only if you control seven or more differently named lands.',
      },
    );
  });
  card('Starfleet Spanner Jockey', d => flag(d, 'attacksAfterNoncreature'));
  card('Suus Mahna Practitioner', d =>
    ability(d, d.text.split('\n').at(-1)!, { mana: '{4}{U}', tap: true, less: 'snw' }, S(d.text.slice(34, 54))),
  );
  card('Zefram Cochrane, Warp Pioneer', d => {
    flag(d, 'lookTop');
    hooks(d).permit = (g, s, pi) => {
      const lib = g.players[pi].library,
        c = lib[0];
      return c && g.active === pi && s.used.permit !== g.turn && def(c.name).types.includes('artifact')
        ? [{ c, zone: lib, spellOnly: true, once: s }]
        : [];
    };
    hooks(d).enters = (g, s, p) => p.ctrl === s.ctrl && g.hasType(p, 'Spacecraft') && g.putCounters(p, 'charge', 2);
  });

  // ------------------------------------------------------------------ black

  card('Blastoneuron', d => {
    trig(
      d,
      'etb',
      M(
        d.text.split('\n')[0],
        [
          gy(
            'a creature card with mana value 3 or less in your graveyard',
            x => x.types.includes('creature') && x.mv <= 3,
          ),
        ],
        fn((g, ctx) => {
          const c = g.gyCard(ctx.targets[0]);
          if (!c) return;
          g.move(c, 'exile');
          const p = g.copyToken(c.name, ctx.ctrl);
          eot(p, { kws: ['haste'] });
          g.later(
            ctx.ctrl,
            d.name,
            `Sacrifice the copy of ${c.name}.`,
            () => g.bf.includes(p) && g.leave(p, 'graveyard'),
          );
        }),
      ),
    );
    trig(
      d,
      'leftGraveyard',
      M(
        'Each opponent loses 1 life and you gain 1 life.',
        [],
        { op: 'life', n: -1, each: 'opp' },
        { op: 'life', n: 1 },
      ),
    );
  });
  card('Collation Trimatrix', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { extra: tapN(3, 'artifact creatures', (g, x) => g.isCreature(x) && g.hasType(x, 'artifact')) },
      M(d.text.slice(51, 83), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
    ),
  );
  card('Death Is Irrelevant', d =>
    trig(
      d,
      'endStep',
      M(
        'Assimilate target creature card from a graveyard.',
        [gy('a creature card in a graveyard', x => x.types.includes('creature'), false)],
        fn((g, ctx) => {
          const c = g.gyCard(ctx.targets[0]);
          if (c) g.assimilate(c, ctx.ctrl);
        }),
      ),
    ),
  );
  card('De-evolve', d => {
    d.attach = { p: -4, t: 0, kws: ["can't block"] };
    // The type change is stamped on the creature when the Aura arrives and lifted when it leaves.
    hooks(d).entering = (g, p) => {
      const host = g.perm(p.attached),
        b = { p: 0, t: 0, kws: [], subs: ['Salamander'] };
      if (!host) return;
      (host.perma ??= []).push(b);
      (p.onLeave ??= []).push(() => (host.perma = host.perma.filter((x: any) => x !== b)));
    };
    trig(d, 'eachUpkeep', M('Exile enchanted creature.', [], { op: 'exile', t: 'attached' }), {
      when: (g, s) => g.players[s.ctrl].graveyard.length >= 7,
    });
  });
  card('Georgiou, Terran Emperor', d => {
    flag(d, 'noLifeLoss');
    trig(
      d,
      'endStep',
      M(
        d.text.split('\n')[1],
        [],
        fn((g, ctx) => {
          g.life(ctx.ctrl, -3);
          g.draw(ctx.ctrl, 1);
          if (g.players[ctx.ctrl].life <= 0) make(g, ctx, OFFICER, 10);
        }),
      ),
    );
  });
  card('Grand Nagus Zek', d => {
    hooks(d).boost = (g, s, p) => {
      const n = p === s ? mine(g, s.ctrl, x => g.d(x).name === 'Treasure').length : 0;
      return n > 0 && { p: n, t: n };
    };
  });
  card('Gul Dukat, Colonial Prefect', d =>
    trig(
      d,
      'eachEnd',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const n = g.players[1 - ctx.ctrl].stats.lifeLost ?? 0;
          if (!n) return;
          g.life(1 - ctx.ctrl, -n);
          g.life(ctx.ctrl, n);
        }),
      ),
      { when: () => true },
    ),
  );
  card('Kai Winn, Faithless Leader', d => {
    hooks(d).asEnters = (g, ctrl, enter) =>
      g.choose(
        ctrl,
        'Kai Winn: choose a nonland card name.',
        Object.values(CARDS)
          .filter(x => !isLand(x))
          .map(x => ({ id: x.name, label: x.name })),
        1,
        1,
        ([n]: string[]) => {
          enter().note = n;
          g.event(`${g.pname(ctrl)} names ${n} for Kai Winn.`);
        },
      );
    const punish = M(
      'That player loses 3 life.',
      [],
      fn((g, ctx) => g.life(ctx.ev.player, -3)),
    );
    trig(d, 'cast', punish, { when: (_g, s, ev) => ev.player !== s.ctrl && ev.d.name === s.note });
    trig(d, 'activated', punish, { when: (_g, s, ev) => ev.player !== s.ctrl && ev.name === s.note });
  });
  card('Khan, Vengeful Heart', d => (d.castFrom = 'exile'));
  card('Overflow Submatrix', d => {
    hooks(d).permit = (g, s, pi) =>
      g.active === pi && s.used.permit !== g.turn
        ? g.players[pi].graveyard
            .filter((c: any) => def(c.name).types.includes('artifact') && def(c.name).types.includes('creature'))
            .map((c: any) => ({ c, zone: g.players[pi].graveyard, finality: true, spellOnly: true, once: s }))
        : [];
  });
  card('Salt Vampire', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [OPP],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            opp = 1 - me;
          lookAtHand(g, me, hand =>
            g.pickCards(
              me,
              'You may choose a nonland card. Its owner exiles it, then draws a card.',
              hand.filter((c: any) => !isLand(def(c.name))),
              0,
              1,
              ([c]: any[]) => {
                if (!c) return;
                g.move(c, 'exile');
                g.event(`${g.pname(opp)} exiles ${c.name} from their hand.`);
                g.draw(opp, 1);
              },
            ),
          );
        }),
      ),
    ),
  );
  card('Sela, Tal Shiar Paradox', d =>
    trig(d, 'leftGraveyard', S('Create a tapped 2/2 black Romulan creature token.')),
  );
  card('Storied Veteran', d => (d.castFrom = 'graveyard'));
  card("U.S.S. Reliant, From Hell's Heart", d => {
    const m = M(
      'Return target creature card with mana value 4 or less from your graveyard to the battlefield with a finality counter on it.',
      [
        gy(
          'a creature card with mana value 4 or less in your graveyard',
          x => x.types.includes('creature') && x.mv <= 4,
        ),
      ],
      fn((g, ctx) => {
        const c = g.gyCard(ctx.targets[0]);
        if (c && g.take(c)) g.enter(c, ctx.ctrl, { counters: { finality: 1 } });
      }),
    );
    trig(d, 'etb', m);
    trig(d, 'combatDamage', m, { when: (_g, s, ev) => ev.perm === s });
  });
  card('Vengeance Mission', d =>
    trig(
      d,
      'creatureDies',
      M(
        d.text,
        [OPP],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) g.putCounters(s, 'quest', 1);
          if (ctx.targets[0]) g.life(1 - ctx.ctrl, (s?.counters.quest ?? 0) >= 7 ? -2 : -1);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ red

  card('Academy Instructor', d => {
    hooks(d).boost = (g, s, p) => {
      const n = p === s ? mine(g, s.ctrl, x => x.token && g.hasType(x, 'Officer')).length : 0;
      return n > 0 && { p: n };
    };
  });
  card('Beckett Mariner, Impetuous Ensign', d =>
    trig(
      d,
      'tapped',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s) return;
          g.putCounters(s, 'promotion', 1);
          if (s.counters.promotion >= 3) {
            delete s.counters.promotion;
            g.exec({ op: 'damage', n: 2, each: 'opp' }, ctx);
          }
        }),
      ),
    ),
  );
  card('Cantankerous Captain', d =>
    trig(
      d,
      'combat',
      M(
        d.text,
        [bf(d.text.slice(48, 68))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          eot(p, { p: 1 });
          if (creatures(g, ctx.ctrl).reduce((n: number, x: any) => n + g.power(x), 0) >= 8) eot(p, { kws: ['menace'] });
        }),
      ),
    ),
  );
  card('Captain Michael Burnham', d =>
    trig(
      d,
      'landfall',
      M(
        d.text,
        [],
        { op: 'damage', n: 1, each: 'opp' },
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (secondTime(g, ctx) && s) g.putCounters(s, '+1/+1', 1);
        }),
      ),
    ),
  );
  card('D-7 Battle Cruiser', d =>
    trig(
      d,
      'combat',
      S(['Create a 2/1 red Klingon Warrior creature token with haste.', d.text.slice(269, 320)].join(' ')),
      { when: (g, s, ev) => yours(g, s, ev) && (s.counters.charge ?? 0) >= 3 },
    ),
  );
  card('Erica Ortegas, Plucky Pilot', d =>
    trig(
      d,
      'tapped',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.pickCards(
            me,
            'You may put a land card from your hand onto the battlefield.',
            g.players[me].hand.filter((c: any) => isLand(def(c.name))),
            0,
            1,
            ([c]: any[]) => {
              if (!c || !g.take(c)) return;
              g.enter(c, me);
              g.later(me, d.name, "Return a land you control to its owner's hand.", () =>
                g.pickPerms(
                  me,
                  "Choose a land you control to return to its owner's hand.",
                  g.lands(me),
                  1,
                  1,
                  ([p]: any[]) => p && g.leave(p, 'hand'),
                ),
              );
            },
          );
        }),
      ),
    ),
  );
  card('Exploratory Mission', d =>
    trig(
      d,
      'landfall',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            s = g.perm(ctx.source);
          if (s) g.putCounters(s, 'quest', 1);
          const { hit, rest } = g.digUntil(me, (x: CardDef) => !isLand(x));
          g.players[me].exile.push(...rest);
          exileTopPlayable(g, me, hit, g.turn);
          g.event(`${g.pname(me)} exiles ${names([...rest, ...hit])} and may play ${names(hit)} this turn.`);
          if ((s?.counters.quest ?? 0) >= 5) g.players[me].pool.push(['R'], ['R']);
        }),
      ),
    ),
  );
  card('Lwaxana Troi, Charming Guest', d => {
    flag(d, 'mayStayTapped');
    hooks(d).trigX = (_g, s, p) => (s.tapped && s.note === p.id ? 1 : 0);
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{2}', tap: true },
      M(
        [
          d.text.slice(75, 118),
          "For as long as Lwaxana Troi remains tapped, that creature's triggered abilities trigger an additional time.",
        ].join(' '),
        [bf('other creature you control')],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s && ctx.targets[0]) s.note = ctx.targets[0];
        }),
      ),
    );
  });
  card('The Naked Time', d => {
    d.saga = Math.max(d.saga ?? 0, 2);
    trig(
      d,
      'chapter',
      M(
        d.text.slice(195, 308),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.turnTrigs.push({
            on: 'creatureEnters',
            test: (c: any) => c.perm.ctrl === me,
            ctrl: me,
            name: d.name,
            text: 'Put a +1/+1 counter on that creature. It gains haste until end of turn.',
            fn: (c: any) => {
              if (!g.bf.includes(c.perm)) return;
              g.putCounters(c.perm, '+1/+1', 1);
              eot(c.perm, { kws: ['haste'] });
            },
          });
        }),
      ),
      { chapters: [2] },
    );
  });
  card('Q, Stacking the Deck', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            pl = g.players[me];
          g.shuffle(pl.library);
          const { hit, rest } = g.digUntil(me, (x: CardDef) => !isLand(x));
          pl.exile.push(...rest, ...hit);
          g.event(`${pl.name} shuffles, then exiles ${names([...rest, ...hit])}.`);
          const c = hit[0];
          if (!c) return;
          g.exileAbs.set(c.id, {
            by: me,
            ab: {
              text: `Exile a card from your hand: Create a copy of ${c.name}. You may cast the copy. Activate only during your turn.`,
              cost: {
                extra: {
                  can: (g2: G, _p: any, pi: number) => g2.players[pi].hand.length > 0,
                  pay: (g2: G, _p: any, pi: number, _paid: any, next: () => void) =>
                    g2.pickCards(pi, 'Exile a card from your hand.', g2.players[pi].hand, 1, 1, ([x]: any[]) => {
                      g2.move(x, 'exile');
                      g2.event(`${g2.pname(pi)} exiles ${x.name} from their hand.`);
                      next();
                    }),
                },
              },
              only: (g2: G, _p: any, pi: number) =>
                g2.active === pi ? null : 'That ability can be activated only during your turn.',
              modes: [
                M(
                  `Create a copy of ${c.name}. You may cast the copy.`,
                  [],
                  fn((g2, c2) => {
                    const copy = { id: g2.newId('c'), name: c.name, owner: c2.ctrl };
                    if (g2.plan(c2.ctrl, def(c.name).cost))
                      g2.may(c2.ctrl, `Cast the copy of ${c.name} by paying its cost?`, () =>
                        g2.castFree(c2.ctrl, copy, { copy: true, pay: true }),
                      );
                  }),
                ),
              ],
            },
          });
        }),
      ),
    ),
  );
  card('Quark, Humble Proprietor', d => flag(d, 'noSacTreasure'));
  card(
    'Ravenous Cosmozoan',
    d =>
      (hooks(d).less = (g, pi) =>
        g.players[pi].graveyard.filter((c: any) => !isLand(def(c.name)) && !def(c.name).types.includes('creature'))
          .length),
  );
  card('Red Alert!', d => (hooks(d).less = (g, pi) => (g.active !== pi && g.combat?.attackers.length ? 2 : 0)));
  card('Sarcophagus, Ship of the Dead', d =>
    trig(d, 'creatureDies', S('Put a charge counter on ~.'), { when: (g, s) => !g.isCreature(s) }),
  );
  card('Starfleet Security', d =>
    trig(d, 'dies', S('Investigate.'), { when: (g, s, ev) => ev.perm === s && g.active === s.ctrl }),
  );
  card('Targ Wrangler', d =>
    trig(d, 'endStep', S('Sacrifice a nonland permanent.'), {
      when: (g, s, ev) => yours(g, s, ev) && s.used.attacked === g.turn,
    }),
  );
  card('Tasha Yar, Out of Time', d =>
    zoneAb(
      d,
      'graveyard',
      d.text.split('\n').at(-1)!,
      '{2}{R}',
      'exile',
      M(
        ["Create a token that's a copy of Tasha Yar.", d.text.slice(208, 259)].join(' '),
        [],
        fn((g, ctx) => {
          const p = g.copyToken(d.name, ctx.ctrl);
          g.later(
            ctx.ctrl,
            d.name,
            'Sacrifice the copy of Tasha Yar.',
            () => g.bf.includes(p) && g.leave(p, 'graveyard'),
          );
        }),
      ),
      true,
    ),
  );
  card('Will Riker, First in the Field', d =>
    trig(
      d,
      'combat',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const lands = revealUntilLands(g, ctx.ctrl, 2, false);
          g.later(
            ctx.ctrl,
            d.name,
            'Sacrifice the lands Will Riker found.',
            () => {
              for (const p of lands) if (g.bf.includes(p)) g.leave(p, 'graveyard');
            },
            ctx.ctrl,
          );
        }),
      ),
    ),
  );
  card('Worf, Intelligence Contractor', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [bf('creature an opponent controls with mana value 3 or less', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          g.gainControl(p, ctx.ctrl, true);
          p.tapped = false;
          eot(p, { kws: ['haste'], add: ['Warrior'] });
        }),
      ),
    ),
  );
  card('The Wrath of Khan', d => {
    d.saga = Math.max(d.saga ?? 0, 1);
    trig(
      d,
      'chapter',
      M(
        [
          'The Wrath of Khan deals 4 damage to target creature an opponent controls.',
          d.text.slice(159, 254),
          'Untap it.',
          d.text.slice(265, 298),
        ].join(' '),
        [bf(d.text.slice(128, 157))],
        { op: 'damage', n: 4, t: 0 },
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            me = ctx.ctrl;
          if (!p) return;
          let done = false;
          g.turnTrigs.push({
            on: 'eachCombat',
            test: () => !done,
            ctrl: me,
            name: d.name,
            text: `Gain control of ${g.label(p)} until end of turn. Untap it. It gains haste.`,
            fn: () => {
              done = true;
              if (!g.bf.includes(p)) return;
              g.gainControl(p, me, true);
              p.tapped = false;
              eot(p, { kws: ['haste'] });
            },
          });
        }),
      ),
      { chapters: [1] },
    );
  });

  // ------------------------------------------------------------------ green

  card('Astute Terraformer', d =>
    ability(d, d.text.split('\n').at(-1)!, { mana: '{6}', less: 'snw' }, S('~ gets +2/+2 until end of turn.'), {
      once: true,
    }),
  );
  card('Captain Jonathan Archer', d => {
    const porthos = tokenName('Porthos', 1, 1, ['G'], ['Dog'], false, []);
    TOKENS[porthos].legendary = true;
    d.triggers = d.triggers.filter(t => t.on !== 'etb');
    trig(
      d,
      'etb',
      M(
        'Create Porthos, a legendary 1/1 green Dog creature token.',
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, porthos)),
      ),
    );
  });
  card('Captain Kathryn Janeway', d => {
    flag(d, 'extraLand');
    trig(
      d,
      'creatureEnters',
      M(
        'That creature explores.',
        [],
        fn((g, ctx) => g.bf.includes(ctx.ev.perm) && g.explore(ctx.ev.perm)),
      ),
    );
  });
  card('Captain Pike, Fullness of Time', d => {
    hooks(d).base = (g, p) => [g.snw(p.ctrl), g.snw(p.ctrl)];
    flag(d, 'lookTop');
    hooks(d).permit = (g, _s, pi) => {
      const lib = g.players[pi].library;
      return lib[0] && isLand(def(lib[0].name)) ? [{ c: lib[0], zone: lib, landOnly: true }] : [];
    };
  });
  card(
    'Dominion Supervisor',
    d => (hooks(d).boost = (g, s, p) => p.ctrl === s.ctrl && g.isCreature(p) && hasCounter(p) && { kws: ['trample'] }),
  );
  card("Dr. Joseph M'Benga", d => {
    hooks(d).boost = (g, s, p) =>
      p !== s && p.ctrl === s.ctrl && g.isCreature(p) && hasCounter(p) && { kws: ['hexproof'] };
    hooks(d).counters = (g, s, p, _kind, n) => (p.ctrl === s.ctrl && g.isCreature(p) ? n * 2 : n);
  });
  card('Genesis Device', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { mana: '{3}{G}{G}', tap: true, sac: true },
      M(
        d.text.slice(178, 329),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl;
          g.pickPerms(me, 'Sacrifice any number of lands you control.', g.lands(me), 0, 99, (ps: any[]) => {
            for (const p of ps) g.leave(p, 'graveyard');
            search(g, me, 'land cards', isLand, c => g.enter(c, me, { tapped: true }), ps.length);
          });
        }),
      ),
      { sorcery: true },
    ),
  );
  card('Holo-Engineer', d => flag(d, 'tokensIllusion'));
  const leftMine: Partial<Trigger> = { when: yours, once: true };
  card('Hologram Stalker', d =>
    trig(d, 'leftGraveyard', S('Create a 3/3 colorless Illusion artifact creature token.'), leftMine),
  );
  card('Vash, Freelance Archaeologist', d => trig(d, 'leftGraveyard', S('Draw a card.'), leftMine));
  card('Jadzia Dax, Living Legacy', d => {
    trig(
      d,
      'main1',
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s) return;
          g.putCounters(s, '+1/+1', 1);
          const n = Object.values(s.counters).reduce((a: number, b: any) => a + b, 0);
          g.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => ['G']));
          g.event(`${g.pname(ctx.ctrl)} adds ${n} green mana.`);
        }),
      ),
    );
    zoneAb(d, 'hand', d.text.split('\n')[1], '{2}{G}', 'discard', S(d.text.slice(191, 233)));
  });
  card('Jake Sisko, War Correspondent', d =>
    trig(
      d,
      'landfall',
      M(
        d.text,
        [],
        { op: 'life', n: 1 },
        fn((g, ctx) => secondTime(g, ctx) && g.run(fx('Investigate.'), ctx)),
      ),
    ),
  );
  card('MACO Strike Team', d =>
    trig(d, 'targeted', S('Create a tapped 1/1 red Officer creature token.'), {
      when: (g, s, ev) => ev.perm.ctrl === s.ctrl && ev.by !== s.ctrl && g.isCreature(ev.perm),
    }),
  );
  card('Rok-Tahk, Budding Scientist', d => {
    flag(d, 'creaturesTapGG');
    const murf = tokenName('Murf', 0, 1, ['G'], ['Ooze', 'Slug'], false, ['indestructible']);
    TOKENS[murf].legendary = true;
    d.triggers = d.triggers.filter(t => t.on !== 'etb');
    trig(
      d,
      'etb',
      M(
        'Create Murf, a legendary 0/1 green Ooze Slug creature token with indestructible.',
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, murf)),
      ),
    );
  });
  card('Species 8472', d => {
    flag(d, 'unblockableByArtifacts');
    flag(d, 'noArtifactAbilities');
  });
  const newPlanet = (g: G, pi: number) => createNamed(g, pi, 'New Planet', { tapped: true });
  card('Stable Wormhole', d =>
    trig(
      d,
      'attackAny',
      M(
        d.text,
        [],
        fn((g, ctx) => newPlanet(g, ctx.ctrl)),
      ),
    ),
  );
  card('Support Mission', d =>
    trig(
      d,
      'creatureEnters',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) g.putCounters(s, 'quest', 1);
          if (g.bf.includes(ctx.ev.perm)) g.putCounters(ctx.ev.perm, '+1/+1', (s?.counters.quest ?? 0) >= 5 ? 2 : 1);
        }),
      ),
    ),
  );
  card('Temporal Conqueror', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [],
        { op: 'mill', n: 3 },
        fn((g, ctx) => {
          const pl = g.players[ctx.ctrl],
            lands = pl.graveyard.filter((c: any) => isLand(def(c.name)));
          if (!lands.length) return g.run(fx('Create a Treasure token.'), ctx);
          g.pickCards(ctx.ctrl, 'Return a land card from your graveyard to your hand.', lands, 1, 1, ([c]: any[]) =>
            g.move(c, 'hand'),
          );
        }),
      ),
    ),
  );
  card('U.S.S. Discovery, at Black Alert', d => {
    const m = M(
      'Discover 5.',
      [],
      fn((g, ctx) => discover(g, ctx, 5)),
    );
    trig(d, 'etb', m);
    trig(d, 'attacks', m);
  });
  card('U.S.S. Voyager, Lone Wanderer', d =>
    trig(
      d,
      'etb',
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => void revealUntilLands(g, ctx.ctrl, 2, true)),
      ),
    ),
  );
  card('Warp Speed', d => {
    flag(d, 'landsUntapped');
    ability(d, d.text.split('\n').at(-1)!, { mana: '{7}{U}{U}', sac: true, less: 'snw' }, S('Draw two cards.'));
  });

  // ------------------------------------------------------------------ multicolour

  card('All Good Things...', d => {
    d.saga = 4;
    trig(
      d,
      'chapter',
      M(
        ['If all cards exiled with All Good Things...', d.text.slice(191, 227)].join(' '),
        [],
        fn((g, ctx) => {
          const held = (g.perm(ctx.source)?.held ?? []).map((c: any) => def(c.name).types);
          if (held.length && held[0].some((t: string) => held.every((ts: string[]) => ts.includes(t))))
            g.life(ctx.ctrl, 10);
        }),
      ),
      { chapters: [4] },
    );
  });
  card('Borg Cube', d => {
    d.station = { at: 12, kws: [] };
    hooks(d).less = (g, pi) => creatures(g, pi).filter((p: any) => g.hasType(p, 'artifact')).length;
    hooks(d).boost = (g, s, p) =>
      (s.counters.charge ?? 0) >= 12 &&
      p.ctrl === s.ctrl &&
      g.isCreature(p) &&
      g.hasType(p, 'artifact') && { kws: ['flying'] };
    const m = M(
      ['Assimilate a creature card exiled with Borg Cube.', d.text.slice(119, 165)].join(' '),
      [bf('creature', { optional: true })],
      fn((g, ctx) => {
        const s = g.perm(ctx.source),
          me = ctx.ctrl;
        const held = (s?.held ?? []).filter(
          (c: any) => g.players[c.owner].exile.includes(c) && def(c.name).types.includes('creature'),
        );
        if (held.length)
          return g.pickCards(
            me,
            'Choose a creature card exiled with Borg Cube to assimilate.',
            held,
            1,
            1,
            ([c]: any[]) => {
              s.held.splice(s.held.indexOf(c), 1);
              g.assimilate(c, me);
            },
          );
        const p = g.perm(ctx.targets[0]);
        if (!p) return;
        if (s && !p.token) (s.held ??= []).push(p.card);
        g.leave(p, 'exile');
      }),
    );
    trig(d, 'etb', m);
    trig(d, 'attacks', m);
  });
  card('The City on the Edge of Forever', d => {
    const human = `${tokenName('Human', 0, 1, ['W'], ['Human'], false, [])} guardian`;
    TOKENS[human] = { ...TOKENS['Human 0/1'], text: d.text.slice(178, 204), flags: ['cantPhaseIn'] };
    d.saga = 3;
    trig(
      d,
      'chapter',
      M(
        d.text.slice(93, 205),
        [],
        fn((g, ctx) => {
          const out = g.bf.filter((p: any) => g.isCreature(p) || g.hasType(p, 'artifact'));
          const gone = [...out, ...g.bf.filter((p: any) => out.some((o: any) => o.id === p.attached))];
          g.phased.push(...gone);
          g.bf = g.bf.filter((p: any) => !gone.includes(p));
          if (g.combat) g.combat.attackers = g.combat.attackers.filter((a: any) => g.perm(a.id));
          g.event(`${names(gone.map((p: any) => ({ name: g.label(p) })))} phase out.`);
          createNamed(g, ctx.ctrl, human);
        }),
      ),
      { chapters: [1] },
    );
  });
  card('Cleveland Booker, Empath', d => {
    const worm = tokenName('Worm', 2, 2, ['R', 'G'], ['Worm'], false, ["can't block"]);
    trig(
      d,
      'landfall',
      M(
        'Create a 2/2 red and green Worm creature token with "This token can\'t block."',
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, worm)),
      ),
    );
  });
  card('Daniels, Temporal Agent', d =>
    zoneAb(d, 'graveyard', d.text.split('\n').at(-1)!, '{2}', 'bottom', S('You gain 2 life.')),
  );
  card('Dathon, His Heart Open', d => {
    trig(
      d,
      'cast',
      M(
        d.text.split('\n')[0],
        [],
        { op: 'draw', n: 1 },
        fn((g, ctx) => ctx.ev.d.subtypes.includes('Saga') && g.exec({ op: 'damage', n: 2, each: 'opp' }, ctx)),
      ),
      { when: (g, s, ev) => yours(g, s, ev) && ev.d.types.includes('enchantment') },
    );
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{2}' },
      M(
        d.text.slice(120, 211),
        [bf(d.text.slice(147, 170))],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            kinds = Object.keys(p?.counters ?? {}).filter(k => p.counters[k] > 0);
          if (kinds.length === 1) g.putCounters(p, kinds[0], 1);
          else if (kinds.length)
            g.choose(
              ctx.ctrl,
              'Choose a kind of counter.',
              kinds.map(k => ({ id: k, label: k })),
              1,
              1,
              ([k]: string[]) => g.putCounters(p, k, 1),
            );
        }),
      ),
      { sorcery: true },
    );
  });
  card('The Doctor, EMH', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [bf('creature')],
        { op: 'counters', kind: '+1/+1', n: 1, t: 0 },
        fn((g, ctx) => {
          for (const p of creatures(g, ctx.ctrl).filter(hasCounter)) g.putCounters(p, '+1/+1', 1);
        }),
      ),
    ),
  );
  card('Gowron, Eager for Battle', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { extra: sacOne('another creature', (g, x, p) => x !== p && g.isCreature(x)) },
      M(
        d.text.slice(91, 201),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) eot(s, { kws: ['trample'] });
          if (!ctx.paid?.subtypes?.includes('Klingon')) return;
          g.draw(ctx.ctrl, 1);
          g.life(ctx.ctrl, -1);
        }),
      ),
    ),
  );
  card('Gray and Adira, Forever Joined', d =>
    trig(
      d,
      'combat',
      M(
        d.text,
        [bf(d.text.slice(126, 146))],
        fn((g, ctx) => {
          const of = g.perm(ctx.targets[0]);
          if (!of) return;
          const p = g.copyToken(of, ctx.ctrl, { nonLegend: true });
          eot(p, { kws: ['haste'] });
          g.later(ctx.ctrl, d.name, 'Sacrifice the copy.', () => g.bf.includes(p) && g.leave(p, 'graveyard'));
        }),
      ),
      { when: (g, s, ev) => yours(g, s, ev) && g.players[s.ctrl].stats.noncreature > 0 },
    ),
  );
  card(
    'Hemmer, Fixing What Is Broken',
    d =>
      (hooks(d).boost = (g, s, p) =>
        g.active === s.ctrl && p.ctrl === s.ctrl && g.hasType(p, 'Spacecraft') && { kws: ['hexproof'] }),
  );
  card('Hit It!', d =>
    trig(
      d,
      'etb',
      M(
        d.text.split('\n').at(-1)!,
        [],
        fn((g, ctx) => dig(g, ctx.ctrl, 5, isLand, { to: 'bfTapped', rest: 'graveyard', must: true })),
      ),
    ),
  );
  card('The Inner Light', d => {
    d.saga = 3;
    trig(
      d,
      'chapter',
      M(
        d.text.slice(181, 285),
        [bf('creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            me = ctx.ctrl;
          if (p)
            g.turnTrigs.push({
              on: 'combatDamage',
              test: (c: any) => c.perm === p,
              ctrl: me,
              name: d.name,
              text: 'Draw that many cards.',
              fn: (c: any) => g.draw(me, c.n),
            });
        }),
      ),
      { chapters: [2] },
    );
  });
  card('Kira Nerys, Firebrand', d => {
    hooks(d).enters = (g, s, p) => {
      if (p.ctrl !== s.ctrl || !g.isCreature(p) || !g.combat?.attackers.some((a: any) => g.perm(a.id)?.ctrl === s.ctrl))
        return;
      p.tapped = true;
      g.combat.attackers.push({ id: p.id, blockers: [], blocked: g.step !== 'declareAttackers' });
      g.event(`${g.label(p)} enters tapped and attacking.`);
    };
    trig(
      d,
      'creatureEnters',
      M(
        'It gets +1/+1 until end of turn.',
        [],
        fn((g, ctx) => g.bf.includes(ctx.ev.perm) && eot(ctx.ev.perm, { p: 1, t: 1 })),
      ),
      { when: (_g, s, ev) => ev.perm !== s && ev.perm.ctrl === s.ctrl },
    );
  });
  card('Nog, Ambitious Cadet', d => {
    const stage = (s: any) => (s.note === 'extraLand' ? 2 : s.note === 'scout' ? 1 : 0);
    ability(
      d,
      d.text.split('\n')[1],
      { mana: '{1}' },
      M(
        d.text.slice(12, 143),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s || !g.hasType(s, 'Rogue')) return;
          (s.perma ??= []).push({ p: 0, t: 0, kws: [], subs: ['Ferengi', 'Scout'], base: [3, 4] });
          s.note = 'scout';
        }),
      ),
    );
    ability(
      d,
      d.text.split('\n')[2],
      { mana: '{3}' },
      M(
        'If Nog is a Scout, he becomes a Ferengi Officer and may play lands from your graveyard and an additional land each turn.',
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s || !g.hasType(s, 'Scout')) return;
          (s.perma ??= []).push({ p: 0, t: 0, kws: [], subs: ['Ferengi', 'Officer'] });
          s.note = 'extraLand';
        }),
      ),
    );
    trig(d, 'tapped', S('Surveil 2.'), { when: (_g, s, ev) => ev.perm === s && stage(s) >= 1 });
    hooks(d).permit = (g, s, pi) =>
      stage(s) === 2
        ? g.players[pi].graveyard
            .filter((c: any) => isLand(def(c.name)))
            .map((c: any) => ({ c, zone: g.players[pi].graveyard, landOnly: true }))
        : [];
  });
  card('Phlox, Unorthodox Doctor', d =>
    trig(d, 'combatDamage', S('Draw a card.'), {
      when: (g, s, ev) => ev.perm.ctrl === s.ctrl && g.isCreature(ev.perm) && hasCounter(ev.perm),
    }),
  );
  card('Sarek, Federation Ambassador', d =>
    trig(
      d,
      'combat',
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const n = Math.floor(g.fed(ctx.ctrl) / 5);
          if (n) g.draw(ctx.ctrl, n);
          if (n >= 3) for (const p of creatures(g, ctx.ctrl)) g.putCounters(p, '+1/+1', 2);
        }),
      ),
    ),
  );
  card('Spock, Always Your Friend', d =>
    trig(
      d,
      'etb',
      M(
        d.text,
        [],
        fn((g, ctx) => dig(g, ctx.ctrl, 4, x => !isLand(x) && !x.types.includes('creature'), { rest: 'bottom' })),
      ),
    ),
  );
  card('The Traveler', d => (hooks(d).base = (g, p) => [g.snw(p.ctrl), d.toughness ?? 0]));
  card('Worf, Honor-Bound Warrior', d => {
    trig(
      d,
      'attack8',
      M(
        "Double Worf's power until end of turn.",
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) eot(s, { p: g.power(s) });
        }),
      ),
    );
    ability(
      d,
      d.text.split('\n')[1],
      { extra: tapN(2, d.text.slice(135, 161), (g, x) => g.isCreature(x) || g.hasType(x, 'artifact')) },
      S('Put a +1/+1 counter on ~.'),
      { sorcery: true },
    );
  });
  card('Zero, Incorporeal Sensate', d =>
    trig(
      d,
      'etb',
      M(
        d.text.split('\n').at(-1)!,
        [OPP],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            opp = 1 - me;
          lookAtHand(g, me, hand =>
            g.pickCards(
              me,
              [d.text.slice(59, 96), 'Its owner may play it from exile for {2} more.'].join(' '),
              hand.filter((c: any) => !isLand(def(c.name))),
              0,
              1,
              ([c]: any[]) => {
                if (!c) return;
                g.move(c, 'exile');
                g.playable.set(c.id, { by: opp, until: Infinity, more: 2 });
                g.event(`${c.name} is exiled from ${g.pname(opp)}'s hand. They may play it for {2} more.`);
              },
            ),
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ artifacts and lands

  card('Combadge', d => {
    hooks(d).onCast = (g, item) => {
      if (item.copy) return;
      g.stack.push({
        ...item,
        id: g.newId('s'),
        copy: true,
        card: { id: g.newId('c'), name: d.name, owner: item.ctrl },
      });
      g.event(['Combadge is copied.', d.text.slice(36, 61)].join(' '));
    };
    trig(
      d,
      'equippedAttacks',
      M(
        "Equipped creature can't be blocked this turn.",
        [],
        fn((g, ctx) => g.bf.includes(ctx.ev.perm) && eot(ctx.ev.perm, { kws: ["can't be blocked"] })),
      ),
      {
        when: (g, s, ev) =>
          s.attached === ev.perm.id &&
          g.bf.some(
            (o: any) =>
              o !== s &&
              g.hasType(o, 'Communicator') &&
              o.attached &&
              o.attached !== ev.perm.id &&
              g.perm(o.attached)?.ctrl === s.ctrl,
          ),
      },
    );
  });
  card('Crystalline Entity', d =>
    trig(
      d,
      'etb',
      M(
        'Destroy all nonartifact creatures.',
        [],
        fn(g => {
          for (const p of g.bf.filter((x: any) => g.isCreature(x) && !g.hasType(x, 'artifact'))) g.destroy(p);
        }),
      ),
      { when: (_g, s, ev) => ev.perm === s && !!s.cast },
    ),
  );
  card('Cybernetic Specialist', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { mana: '{1}', tap: true },
      M(
        d.text.slice(124, 190),
        [gy('a card in your graveyard', () => true)],
        fn((g, ctx) => {
          const c = g.gyCard(ctx.targets[0]);
          if (c) g.move(c, 'bottom');
        }),
      ),
    ),
  );
  card('Deep Space 9', d => {
    d.station = { at: 9, kws: [], never: true };
    hooks(d).boost = (g, s, p) =>
      (s.counters.charge ?? 0) >= 9 && p.ctrl === s.ctrl && g.isCreature(p) && { p: 3, t: 3 };
    const m = M(
      ['Exile the top four cards of your library.', d.text.slice(104, 165)].join(' '),
      [],
      fn((g, ctx) => {
        const pl = g.players[ctx.ctrl],
          cards = pl.library.splice(0, 4);
        g.event(`${pl.name} exiles ${names(cards)}.`);
        for (const c of cards) isPermanent(def(c.name)) ? g.enter(c, ctx.ctrl) : pl.exile.push(c);
      }),
    );
    trig(d, 'etb', m);
    trig(d, 'upkeep', m);
  });
  card('Engineered Explosives', d => {
    hooks(d).entering = (g, p) => g.putCounters(p, 'charge', p.cast?.colors ?? 0);
    ability(
      d,
      d.text.split('\n').at(-1)!,
      {
        mana: '{2}',
        sac: true,
        extra: {
          can: () => true,
          pay: (_g, p, _pi, paid, next) => {
            paid.n = p.counters.charge ?? 0;
            next();
          },
        },
      },
      M(
        'Destroy each nonland permanent with mana value equal to the number of charge counters that were on Engineered Explosives.',
        [],
        fn((g, ctx) => {
          for (const p of g.bf.filter((x: any) => !g.hasType(x, 'land') && g.d(x).mv === ctx.paid.n)) g.destroy(p);
        }),
      ),
    );
  });
  // ponytail: "from outside the game" is ignored, since a limited match has no sideboard here.
  card('The Holodeck', d => {
    hooks(d).permit = (g, s, pi) =>
      g.active === pi && s.used.permit !== g.turn
        ? g.players[pi].graveyard
            .filter((c: any) => isPermanent(def(c.name)))
            .map((c: any) => ({ c, zone: g.players[pi].graveyard, once: s }))
        : [];
  });
  card('Isolinear Processor', d => d.mana.push({ colors: ['C'], only: 'artifact' }));
  card('Replicator', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { mana: '{2}', tap: true },
      M(
        d.text.slice(133, 197),
        [
          {
            ...bf('permanent you control'),
            pick: (g, ctrl) => mine(g, ctrl, x => x.token).map((x: any) => x.id),
            desc: 'a token you control',
          },
        ],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) g.copyToken(p, ctx.ctrl, { tapped: true });
        }),
      ),
    ),
  );
  card('U.S.S. Enterprise-D, Galaxy-Class', d =>
    trig(
      d,
      'countersPut',
      M(['Exile the top card of your library.', d.text.slice(134, 167)].join(' '), [], {
        op: 'impulse',
        n: 1,
        until: 'turn',
      }),
      { when: (_g, s, ev) => ev.perm === s && ev.kind === 'charge', once: true },
    ),
  );
  card('Starfleet Academy', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { mana: '{5}', tap: true },
      M(
        d.text.slice(37, 164),
        [],
        fn((g, ctx) =>
          g.choose(
            ctx.ctrl,
            'Choose a color.',
            ['W', 'U', 'B', 'R', 'G'].map(c => ({ id: c, label: c })),
            1,
            1,
            ([c]: string[]) => {
              const n = g.fed(ctx.ctrl);
              g.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => [c]));
              g.event(`${g.pname(ctx.ctrl)} adds ${n} ${c} mana.`);
            },
          ),
        ),
      ),
    ),
  );
  card('Temporal Anomaly', d =>
    ability(
      d,
      d.text.split('\n').at(-1)!,
      { mana: '{3}{G}', tap: true, sac: true },
      M(
        ['Mill four cards.', d.text.slice(65, 125), 'Create a tapped New Planet token.'].join(' '),
        [],
        fn((g, ctx) => {
          millAndTake(g, ctx.ctrl, 4);
          newPlanet(g, ctx.ctrl);
        }),
      ),
    ),
  );
  // ================================================================== Reality Fracture

  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const T = (d: CardDef, has: string) => d.text.split('\n').find(l => l.includes(has)) ?? has;
  const pl = (ref?: string | null) => (ref?.match(/^P[01]$/) ? +ref[1] : undefined);
  const boost = (d: CardDef, f: (g: G, s: any, p: any) => any) => {
    const prev = d.h?.boost;
    hooks(d).boost = (g, s, p) => f(g, s, p) || prev?.(g, s, p);
  };
  const self = (d: CardDef, f: (g: G, s: any) => any) => boost(d, (g, s, p) => p === s && f(g, s));
  const sub = (g: G, p: any, t: string) => g.subtypes(p).includes(t);
  const walkers = (g: G, pi: number) => mine(g, pi, p => g.hasType(p, 'planeswalker'));
  const died = (g: G) => g.players[0].stats.died ?? 0;
  const scried = (g: G, pi: number) => {
    g.bump(pi, 'scried');
    g.emit('scry', { player: pi });
  };
  // Asks each player in turn order, starting with `first`.
  const eachPlayer = (first: number, f: (pi: number, next: () => void) => void, done: () => void = () => {}) =>
    f(first, () => f(1 - first, done));
  const prepSpell = (d: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    (d.prep!.modes = [M(d.prep!.text, targets, ...effects)]);
  const greatest = (xs: number[]) => Math.max(0, ...xs);

  // ------------------------------------------------------------------ white

  card('Enlightened Confidant', d =>
    trig(
      d,
      'endStep',
      M(
        T(d, 'end step'),
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl],
            c = me.library[0];
          scried(g, ctx.ctrl);
          if (!c) return;
          g.may(ctx.ctrl, `Surveil 1: you see ${c.name}. Put it into your graveyard?`, () => {
            if (me.library[0] !== c) return;
            me.graveyard.push(me.library.shift());
            g.bump(ctx.ctrl, 'milled');
            if (def(c.name).mv <= (me.stats.lifeGained ?? 0)) g.move(c, 'hand');
          });
        }),
      ),
      { when: (g, s, ev) => ev.player === s.ctrl && g.players[s.ctrl].stats.lifeGained > 0 },
    ),
  );
  card('Flickering Hound', d =>
    trig(
      d,
      'cast',
      M(
        T(d, 'Whenever'),
        [bf('other creature you control', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const c = p.card,
            token = p.token;
          g.leave(p, 'exile');
          if (!token && g.take(c)) g.enter(c, c.owner);
        }),
      ),
      { when: (_g, s, ev) => ev.player === s.ctrl && ev.d.types.includes('creature') },
    ),
  );
  card('Graft Surgeon', d =>
    trig(
      d,
      'dies',
      M(
        T(d, 'dies'),
        [bf('creature you control', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) for (const [k, n] of Object.entries(ctx.ev.perm.counters)) if (n) g.putCounters(p, k, n);
        }),
      ),
    ),
  );
  card('Guiding Hydra', d =>
    trig(
      d,
      'combat',
      M(
        T(d, 'beginning of combat'),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s?.counters['+1/+1'] > 0)
            g.may(
              ctx.ctrl,
              `Remove a +1/+1 counter from ${d.name} to put one on each other creature you control?`,
              () => {
                if (!(s.counters['+1/+1'] > 0)) return;
                s.counters['+1/+1']--;
                for (const p of creatures(g, ctx.ctrl)) if (p !== s) g.putCounters(p, '+1/+1', 1);
              },
            );
        }),
      ),
    ),
  );
  card('Kindred Judgment', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const all = g.bf.filter((p: any) => g.isCreature(p));
          const types = [...new Set(all.flatMap((p: any) => g.subtypes(p)))].sort() as string[];
          g.choose(
            ctx.ctrl,
            'Choose a creature type. Creatures of that type survive.',
            [...types.map(t => ({ id: t, label: t })), { id: '-', label: 'A type no creature has' }],
            1,
            1,
            ([t]: string[]) => {
              g.event(`${g.pname(ctx.ctrl)} chooses ${t === '-' ? 'a type no creature has' : t}.`);
              for (const p of all) if (!sub(g, p, t)) g.destroy(p);
            },
          );
        }),
      ),
    ),
  );
  card('Loyal Tutor', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          let found: any;
          search(
            g,
            ctx.ctrl,
            'a planeswalker card',
            x => x.types.includes('planeswalker'),
            c => (found = c),
            1,
            () => found && g.players[ctx.ctrl].library.unshift(found),
          );
        }),
      ),
    ),
  );
  card('Predictive Preparations', d =>
    spell(
      d,
      M(
        T(d, 'Put a'),
        [bf('creature'), bf('creature', { optional: true })],
        fn((g, ctx) => {
          for (const t of new Set(ctx.targets)) if (g.perm(t)) g.putCounters(g.perm(t), '+1/+1', 1);
        }),
      ),
    ),
  );
  card('Prophesied End', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const attacking = g.combat?.attackers.some((a: any) => a.id === p.id);
          g.destroy(p);
          if (!attacking) g.draw(p.ctrl, 1);
        }),
      ),
    ),
  );
  card('Return to the Light Realms', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          // ponytail: Auras stay in the graveyard, because returning one needs a choice of what it enchants.
          const cs = g.players[ctx.ctrl].graveyard.filter((c: any) => {
            const x = def(c.name);
            return isPermanent(x) && !isLand(x) && !x.enchant;
          });
          for (const c of cs) if (g.take(c)) g.enter(c, ctx.ctrl);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  const jaceSeen = (g: G, pi: number) =>
    mine(g, pi, p => sub(g, p, 'Jace')).length > 0 ||
    g.players[pi].hand.some((c: any) => def(c.name).subtypes?.includes('Jace'));
  // ponytail: "behold a Jace or pay {1}" is settled for the player: a Jace they control or hold is beheld without a
  // prompt, otherwise the spell costs {1} more. Ask instead if hiding a Jace in hand ever matters.
  card('Countersculpt', d => {
    d.cost = { ...d.cost, generic: d.cost.generic + 1 };
    hooks(d).less = (g, pi) => (jaceSeen(g, pi) ? 1 : 0);
  });
  card('Cruel Calculations', d =>
    spell(
      d,
      M(
        d.text,
        [{ zone: 'player' }],
        fn((g, ctx) => {
          const t = pl(ctx.targets[0]);
          if (t !== undefined) g.draw(ctx.ctrl, g.players[t].stats.milled ?? 0);
        }),
      ),
    ),
  );
  card('Icy Reception', d => {
    const counter = S('Counter target spell unless its controller pays {3}.');
    counter.text = T(d, 'Counter');
    counter.targets = [
      onStack('creature or legendary spell', s => {
        const x = s.card && def(s.card.name);
        return !!x && (x.types.includes('creature') || x.legendary);
      }),
    ];
    spell(d, counter, S('Target creature gets -5/-0 until end of turn.'));
  });
  card("Jace's Machinations", d =>
    d.modes![0].effects.unshift(fn((g, ctx) => (g.players[ctx.ctrl].stats.jaceAnyTime = 1))),
  );
  card('Plan for All Outcomes', d => {
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [bf('other nonland permanent', { optional: true })],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p)
            g.choose(
              p.card.owner,
              `Put ${g.label(p)} on the top or the bottom of your library.`,
              [
                { id: 'top', label: 'Top' },
                { id: 'bottom', label: 'Bottom' },
              ],
              1,
              1,
              ([to]: any[]) => g.bf.includes(p) && g.leave(p, to),
            );
        }),
      ),
    );
    trig(d, 'castNoncreature', S('Empower Jace 1.'), {
      when: (g, s, ev) => ev.player === s.ctrl && g.players[s.ctrl].stats.noncreature === 1,
    });
  });
  card('Seasoned Cryomancer', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            hand = g.players[me].hand;
          g.draw(me, 2);
          const n = Math.min(2, hand.length);
          g.pickCards(me, `Discard ${n} card(s).`, hand, n, n, (cs: any[]) => {
            for (const c of cs) g.move(c, 'graveyard');
            g.event(`${g.pname(me)} discards ${names(cs)}.`);
            g.bump(me, 'discarded', cs.length);
            if (cs.length) g.emit('discard', { player: me, n: cs.length });
            const k = cs.filter(c => !isLand(def(c.name))).length;
            // ponytail: the creatures are chosen as this resolves; the printed card targets them with a second trigger.
            if (k)
              g.pickPerms(
                me,
                `Tap up to ${k} creature(s) and put a stun counter on each.`,
                g.bf.filter((p: any) => g.isCreature(p) && g.candidates(bf('creature'), me, ctx.source).includes(p.id)),
                0,
                k,
                (ps: any[]) => {
                  for (const p of ps) {
                    g.tap(p);
                    g.putCounters(p, 'stun', 1);
                  }
                },
              );
          });
        }),
      ),
    ),
  );
  card('Sphinx of False Conclusions', d =>
    trig(
      d,
      'dies',
      M(
        T(d, 'dies'),
        [],
        fn((g, ctx) => g.copyToken(d.name, ctx.ctrl)),
      ),
      { when: (_g, s, ev) => ev.perm === s && !s.token },
    ),
  );
  card("Sphinx's Approach", d => {
    flag(d, 'anyNumber');
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            mine4 = () => g.players[me].graveyard.filter((c: any) => c.name === d.name).slice(0, 4);
          g.draw(me, 2);
          if (ctx.item.card && !ctx.item.copy && mine4().length === 4)
            g.may(
              me,
              `Exile ${d.name} and four cards named ${d.name} from your graveyard to search for a Sphinx?`,
              () => {
                const four = mine4();
                if (four.length < 4) return;
                for (const c of four) g.move(c, 'exile');
                ctx.item.exileAfter = true;
                search(
                  g,
                  me,
                  'a Sphinx creature card',
                  x => x.types.includes('creature') && !!x.subtypes?.includes('Sphinx'),
                  c => g.enter(c, me),
                );
              },
            );
        }),
      ),
    );
  });
  card('Surveillance Phantasm', d => flag(d, 'attacksAfterScry'));
  card('The Theorist, Jace Beleren', d =>
    trig(d, 'drawStep', S('Draw a card.'), { when: (_g, s, ev) => ev.player !== s.ctrl }),
  );
  card("Theorist's Proxy", d =>
    ability(
      d,
      T(d, 'Sacrifice'),
      { mana: '{U}', sac: true },
      M(
        T(d, 'Sacrifice').split(': ')[1],
        [],
        fn((g, ctx) => (g.players[ctx.ctrl].stats.nextNoCounter = 1)),
      ),
    ),
  );
  card('Variable Chaser // Arc of Fortune', d =>
    prepSpell(
      d,
      [],
      fn((g, ctx) =>
        eachPlayer(ctx.ctrl, (pi, next) =>
          g.may(
            pi,
            'Discard your hand and draw seven cards?',
            () => {
              const me = g.players[pi],
                n = me.hand.length;
              me.graveyard.push(...me.hand.splice(0));
              g.event(`${me.name} discards their hand.`);
              if (n) {
                g.bump(pi, 'discarded', n);
                g.emit('discard', { player: pi, n });
              }
              g.draw(pi, 7);
              next();
            },
            next,
          ),
        ),
      ),
    ),
  );

  // ------------------------------------------------------------------ black

  card('Bloodline Recollector // Ancestral Craving', d =>
    trig(d, 'eachEnd', M(T(d, 'end step'), [], { op: 'prepare', t: 'self' }), { when: g => died(g) >= 3 }),
  );
  card('Break Under Pressure', d =>
    spell(
      d,
      M(
        d.text,
        [OPP],
        fn((g, ctx) => {
          const t = pl(ctx.targets[0]);
          if (t === undefined) return;
          const ps = mine(g, t, p => g.isCreature(p) || g.hasType(p, 'planeswalker')),
            top = greatest(ps.map((p: any) => g.d(p).mv));
          g.pickPerms(
            t,
            'Sacrifice a creature or planeswalker with the greatest mana value.',
            ps.filter((p: any) => g.d(p).mv === top),
            1,
            1,
            ([p]: any[]) => p && g.leave(p, 'graveyard'),
          );
          g.life(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  card('Dark Matter Manipulator', d =>
    self(d, (g, s) => ({ p: 2 * Math.floor(g.players[s.ctrl].graveyard.length / 7), t: 0, kws: [] })),
  );
  card('Darklight Phoenix', d => {
    d.gyTrigs = [
      {
        on: 'combat',
        when: (g, s, ev) => ev.player === s.ctrl && died(g) >= 2,
        modes: [
          M(
            T(d, 'beginning of combat'),
            [],
            fn((g, ctx) => {
              const c = ctx.ev.card;
              if (g.players[c.owner].graveyard.includes(c) && g.take(c)) g.enter(c, c.owner);
            }),
          ),
        ],
      },
    ];
  });
  card('Overwrite the Multiverse', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) => {
          const all = g.bf.filter((p: any) => g.isCreature(p));
          for (const p of all) g.leave(p, 'exile');
          g.empower(ctx.ctrl, all.length);
        }),
      ),
    ),
  );
  card('Rise of the Deathbringer', d =>
    spell(
      d,
      M(
        T(d, 'Draw cards').replace('• ', ''),
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl],
            n = Math.min(greatest(creatures(g, ctx.ctrl).map((p: any) => g.power(p))), me.library.length);
          g.draw(ctx.ctrl, n);
          g.life(ctx.ctrl, -n);
        }),
      ),
      M(
        T(d, 'All creatures').replace('• ', ''),
        [],
        fn(g => {
          for (const p of g.bf) if (g.isCreature(p)) eot(p, { p: -3, t: -3 });
        }),
      ),
    ),
  );
  card('Sanctum Lurker', d => flag(d, 'pwStay'));
  card('Silence the Echo', d => {
    // ponytail: "sacrifice a creature or planeswalker or pay {3}" reuses kicker: the spell costs {3} more, and
    // sending "kicked" with "sacrifice" takes the {3} back off.
    d.cost = { ...d.cost, generic: d.cost.generic + 3 };
    d.kicker = { sac: F('creature or planeswalker'), text: `${T(d, 'additional cost')} Send "kicked" to sacrifice.` };
    hooks(d).less = (_g, _pi, _t, kicked) => (kicked ? 3 : 0);
  });

  // ------------------------------------------------------------------ red

  const CADET = tokenFx('Create a 2/2 colorless Wizard Soldier creature token named Cadet.');
  const hit = (g: G, src: any, to: any, n: number) => g.damagePerm(to, n, g.kws(src), src.ctrl);
  const burn = (g: G, ctx: Ctx, pi: number, n: number) => g.damagePlayer(pi, n, ctx.kws, ctx.ctrl);
  const chooseKw = (g: G, pi: number, p: any, kws: string[]) =>
    g.choose(
      pi,
      `Choose what ${g.label(p)} gains until end of turn.`,
      kws.map(k => ({ id: k, label: k })),
      1,
      1,
      ([k]: string[]) => eot(p, { kws: [k] }),
    );
  // An ability of this card while it is in its owner's graveyard that puts it onto the battlefield.
  const rise = (d: CardDef, mana: string, o: any, only?: Activated['only'], extra?: Activated['cost']['extra']) =>
    (d.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(mana), extra },
        text: T(d, 'from your graveyard to the battlefield'),
        only,
        modes: [
          M(
            T(d, 'from your graveyard to the battlefield').split(': ')[1],
            [],
            fn((g, ctx) => {
              const c = ctx.paid.card;
              if (g.players[c.owner].graveyard.includes(c) && g.take(c)) g.enter(c, c.owner, o);
            }),
          ),
        ],
      },
    });

  card('Command the Stage', d => {
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          const before = mine(g, ctx.ctrl, p => p.token && sub(g, p, 'Wizard'));
          make(g, ctx, CADET);
          for (const p of before) g.putCounters(p, '+1/+1', 1);
        }),
      ),
    );
    d.gyTrigs = [
      {
        on: 'eachUpkeep',
        when: (g, s) => !!g.players[1 - s.ctrl].last?.noncombat,
        modes: [
          M(
            T(d, 'each upkeep'),
            [],
            fn((g, ctx) => g.move(ctx.ev.card, 'hand')),
          ),
        ],
      },
    ];
  });
  card('Craterclaw Colossus', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const n = mine(g, ctx.ctrl, p => g.hasType(p, 'artifact')).length;
          for (const p of creatures(g, ctx.ctrl)) eot(p, { p: n, kws: ['trample'] });
        }),
      ),
    ),
  );
  card('Curse-Marred Demon', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl];
          search(
            g,
            ctx.ctrl,
            'a card',
            () => true,
            c => me.hand.push(c),
            1,
            () => {
              const c = me.hand[Math.floor(g.rng() * me.hand.length)];
              if (!c) return;
              g.move(c, 'graveyard');
              g.event(`${me.name} discards ${c.name} at random.`);
              g.bump(ctx.ctrl, 'discarded');
              g.emit('discard', { player: ctx.ctrl, n: 1 });
            },
          );
        }),
      ),
    ),
  );
  tokenFx('Create a 5/5 red Dragon creature token with flying.');
  card('Draconic Visitor', d => flag(d, 'artifactTokensDragons'));
  card('Eardrum Rattler', d =>
    ability(
      d,
      d.text,
      { mana: '{1}', tap: true },
      M(
        d.text.split(': ')[1],
        [
          {
            ...bf('another creature you control'),
            desc: 'another creature you control with power 2 or less',
            pick: (g, ctrl, src) =>
              g
                .candidates(bf('another creature you control'), ctrl, src)
                .filter((id: string) => g.power(g.perm(id)) <= 2),
          },
        ],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) eot(p, { kws: ["can't be blocked"] });
        }),
      ),
    ),
  );
  card('Essence Burn', d => {
    const m = S('~ deals 5 damage to target creature or planeswalker.');
    m.text = d.text.replaceAll(d.name, '~');
    m.targets[0] = {
      ...m.targets[0],
      desc: 'black or green creature or planeswalker',
      pick: (g, ctrl, src) =>
        g
          .candidates(bf('creature or planeswalker'), ctrl, src)
          .filter((id: string) => g.d(g.perm(id)).colors.some((c: string) => 'BG'.includes(c))),
    };
    m.effects.unshift(
      fn((g, ctx) => {
        const p = g.perm(ctx.targets[0]);
        if (p) eot(p, { kws: ['exile instead'] });
      }),
    );
    spell(d, m);
  });
  card('Face Yourself', d =>
    spell(
      d,
      M(
        d.text,
        [{ zone: 'player' }],
        fn((g, ctx) => {
          const t = pl(ctx.targets[0]),
            me = ctx.ctrl;
          if (t === undefined) return;
          for (const p of creatures(g, t)) {
            const tok = g.copyToken(p, me, { kws: ['haste'] });
            const check = () => {
              if (!g.bf.includes(tok)) return;
              if (walkers(g, tok.ctrl).length)
                g.later(me, d.name, 'Sacrifice the token if you control no planeswalker.', check);
              else g.leave(tok, 'graveyard');
            };
            g.later(me, d.name, 'Sacrifice the token if you control no planeswalker.', check);
          }
        }),
      ),
    ),
  );
  card('Fulminous Forte', d =>
    spell(
      d,
      M(
        T(d, 'each creature').replace('• ', ''),
        [],
        fn((g, ctx) => {
          for (const p of mine(g, 1 - ctx.ctrl, x => g.isCreature(x) || g.hasType(x, 'planeswalker')))
            g.damagePerm(p, 1, ctx.kws, ctx.ctrl);
        }),
      ),
      S('~ deals 5 damage to target creature or planeswalker.'),
    ),
  );
  card('Identity Echo', d =>
    ability(
      d,
      d.text,
      { mana: '{3}{R}' },
      M(
        d.text.split(': ')[1],
        [bf('creature or planeswalker you control')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            me = ctx.ctrl;
          if (!p) return;
          g.leave(p, 'exile');
          const { hit: found, rest } = g.digUntil(me, (x: CardDef) =>
            x.types.some(t => t === 'creature' || t === 'planeswalker'),
          );
          g.event(`${g.pname(me)} reveals ${names([...rest, ...found])}.`);
          for (const c of found) g.enter(c, me);
          g.bottomRandom(me, rest);
        }),
      ),
      { sorcery: true },
    ),
  );
  // ponytail: a Mountain simply offers a second red mana for the rest of the turn.
  card('Pyre Rhymer // Molten Tide', d =>
    prepSpell(
      d,
      [],
      fn((g, ctx) => (g.players[ctx.ctrl].stats.mountainsAddR = 1)),
    ),
  );
  card('Stingcaster Mage', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [gy('instant or sorcery card in your graveyard', x => x.types.some(t => t === 'instant' || t === 'sorcery'))],
        fn((g, ctx) => ctx.targets[0] && g.flash.set(ctx.targets[0], g.turn)),
      ),
    ),
  );
  card('Violent Echoes', d =>
    spell(
      d,
      M(
        d.text.split(' (')[0],
        [bf('creature or planeswalker')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const room = g.isCreature(p) ? Math.max(0, g.toughness(p) - p.damage) : (p.counters.loyalty ?? 0);
          g.damagePerm(p, 6, ctx.kws, ctx.ctrl);
          if (6 > room) g.empower(ctx.ctrl, 6 - room);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  const legendary = (x: CardDef) => !!x.legendary;
  card('Budding Insurgent', d =>
    ability(
      d,
      T(d, 'Sacrifice'),
      { sac: true },
      M(
        T(d, 'Sacrifice').split(': ')[1],
        [bf('artifact or enchantment')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const bonus = legendary(g.d(p)) && g.hasType(p, 'enchantment');
          g.destroy(p);
          if (bonus) g.draw(ctx.ctrl, 1);
        }),
      ),
      { sorcery: true },
    ),
  );
  card('Carnivorous Cultivator // Enroot', d =>
    prepSpell(
      d,
      [],
      fn((g, ctx) => search(g, ctx.ctrl, 'a land card', isLand, c => g.players[ctx.ctrl].graveyard.push(c))),
    ),
  );
  const THEIRS = 'creature or planeswalker an opponent controls';
  card('Compel Brutality', d =>
    spell(
      d,
      ...[
        ['creature you control', (g: G, p: any) => g.power(p)] as const,
        ['planeswalker you control', (_g: G, p: any) => p.counters.loyalty ?? 0] as const,
      ].map(([who, amount], i) =>
        M(
          d.text.split('\n')[i + 1].replace('• ', ''),
          [bf(who), bf(THEIRS)],
          fn((g, ctx) => {
            const a = g.perm(ctx.targets[0]),
              b = g.perm(ctx.targets[1]);
            if (a && b) hit(g, a, b, amount(g, a));
          }),
        ),
      ),
    ),
  );
  card('Flourishing Grapple', d =>
    spell(
      d,
      M(
        d.text,
        [
          {
            ...bf(THEIRS),
            desc: 'red or white creature or planeswalker an opponent controls',
            pick: (g, ctrl, src) =>
              g
                .candidates(bf(THEIRS), ctrl, src)
                .filter((id: string) => g.d(g.perm(id)).colors.some((c: string) => 'RW'.includes(c))),
          },
          bf('creature you control'),
        ],
        fn((g, ctx) => {
          const b = g.perm(ctx.targets[0]),
            a = g.perm(ctx.targets[1]);
          if (b) b.blank = g.turn;
          if (a && b) hit(g, a, b, g.power(a));
        }),
      ),
    ),
  );
  card('Infinite Coursework', d => {
    flag(d, 'freeze');
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source),
            host = g.perm(s?.attached);
          if (!host) return;
          g.tap(host);
          host.prepared = false;
        }),
      ),
    );
    // The Aura's static effect starts as it enters, before its trigger resolves.
    hooks(d).entering = (g, s) => {
      const host = g.perm(s.attached);
      if (!host) return;
      host.blank = true;
      (s.onLeave ??= []).push(() => delete host.blank);
    };
  });
  card('Gardenize', d =>
    trig(
      d,
      'main1',
      M(
        T(d, 'first main phase'),
        [],
        fn((g, ctx) => {
          const n = g.perm(ctx.source)?.counters.charge ?? 0;
          g.players[ctx.ctrl].pool.push(...Array.from({ length: n }, () => ['G']));
          if (n) g.event(`${g.pname(ctx.ctrl)} adds ${n} G mana.`);
        }),
      ),
    ),
  );
  card('Heartwood Crafter // Soul Tether', d => d.mana.push({ colors: ['C'], only: 'notHand' }));
  card('Hexhaven Invigorator', d =>
    trig(
      d,
      'damaged',
      M(
        T(d, 'dealt damage'),
        [],
        fn((g, ctx) =>
          search(g, ctx.ctrl, 'land cards', isLand, c => g.enter(c, ctx.ctrl, { tapped: true }), ctx.ev.n),
        ),
      ),
      { when: (_g, s, ev) => ev.perm === s },
    ),
  );
  card('Hungering Puppetbeast', d =>
    ability(
      d,
      T(d, 'Sacrifice another'),
      { mana: '{1}', extra: sacOne('another artifact', (g, x, p) => x !== p && g.hasType(x, 'artifact')) },
      M(
        T(d, 'Sacrifice another').split(': ')[1],
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s) return;
          g.putCounters(s, '+1/+1', 1);
          chooseKw(g, ctx.ctrl, s, ['trample', 'hexproof', 'haste']);
        }),
      ),
    ),
  );
  card("Hunter's Axe", d => {
    d.attach = { p: 2, t: 0, kws: [] };
    trig(
      d,
      'equippedAttacks',
      M(
        T(d, 'Equipped creature').split('"')[1],
        [],
        fn((g, ctx) => g.bf.includes(ctx.ev.perm) && chooseKw(g, ctx.ctrl, ctx.ev.perm, ['trample', 'deathtouch'])),
      ),
    );
  });
  card('Omnipresence', d => {
    hooks(d).permit = (g, _s, pi) => {
      const n = creatures(g, pi).length,
        hand = g.players[pi].hand;
      return hand
        .filter((c: any) => !isLand(def(c.name)) && def(c.name).mv <= n)
        .map((c: any) => ({ c, zone: hand, free: true, spellOnly: true }));
    };
  });
  card('Puppet Crafting', d => {
    // ponytail: "non-Aura enchantment" is read as any enchantment.
    d.enchant = F('artifact or enchantment');
    boost(
      d,
      (_g, s, p) =>
        s.attached === p.id && { p: 0, t: 0, kws: [], add: ['creature'], subs: ['Construct'], base: [5, 5] },
    );
  });
  card('Something Worth Saving', d =>
    spell(
      d,
      M(
        d.text.split(' (')[0],
        [],
        fn((g, ctx) => {
          millAndTake(g, ctx.ctrl, 4);
          g.life(ctx.ctrl, 1);
        }),
      ),
    ),
  );
  card('Tarmogoyf', d => {
    hooks(d).base = g => {
      const n = new Set(g.players.flatMap((x: any) => x.graveyard.flatMap((c: any) => def(c.name).types))).size;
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
  card('Verdant Kraken', d =>
    trig(
      d,
      'eachUpkeep',
      M(
        T(d, 'upkeep').split(' (')[0],
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, TENTACLE)),
      ),
      {
        when: () => true,
      },
    ),
  );

  // ------------------------------------------------------------------ two colours

  card('Avatar of Burgeoning Echoes', d => {
    const text = T(d, 'Planeswalkers you control').split('"')[1];
    (d.pwGrant ??= []).push({
      cost: { loyalty: -10 },
      text,
      modes: [
        M(
          text.split(': ')[1],
          [bf('creature')],
          fn((g, ctx) => {
            const p = g.perm(ctx.targets[0]);
            if (p) g.putCounters(p, '+1/+1', g.lands(ctx.ctrl).length);
          }),
        ),
      ],
    });
  });
  card('Clash of Elements', d =>
    spell(
      d,
      M(
        d.text,
        [bf('nonland permanent')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const o = p.card.owner;
          g.may(
            o,
            `Put ${g.label(p)} on top of your library and take 2 damage? Otherwise it goes on the bottom.`,
            () => {
              g.leave(p, 'top');
              burn(g, ctx, o, 2);
            },
            () => g.leave(p, 'bottom'),
          );
        }),
      ),
    ),
  );
  card('Craftwork Crusher', d =>
    trig(
      d,
      'etb',
      pairs([
        S('~ deals 4 damage to target creature or planeswalker.'),
        M(CADET.text ?? 'Create a Cadet token.', [], CADET),
        S('Draw a card.'),
      ]),
    ),
  );
  card('Desperate Futurescribe', d =>
    trig(
      d,
      'combat',
      M(
        T(d, 'beginning of combat'),
        [bf('another creature you control')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          if (g.players[ctx.ctrl].stats.scried) g.putCounters(p, '+1/+1', 1);
          else eot(p, { p: 1, t: 1 });
        }),
      ),
    ),
  );
  const isWalker = (x: CardDef) => x.types.includes('planeswalker');
  card('Entrust the Spark', d =>
    spell(
      d,
      M(
        d.text,
        [],
        fn((g, ctx) =>
          g.pickPerms(ctx.ctrl, 'You may sacrifice a planeswalker.', walkers(g, ctx.ctrl), 0, 1, ([p]: any[]) => {
            if (!p) return;
            g.leave(p, 'graveyard');
            search(g, ctx.ctrl, 'a planeswalker card', isWalker, c => g.enter(c, ctx.ctrl));
          }),
        ),
      ),
    ),
  );
  card('Fatehold Charm', d =>
    spell(
      d,
      S('Draw a card. Empower Jace 2.'),
      M(
        T(d, 'Return target').replace('• ', ''),
        [
          {
            zone: 'any',
            desc: 'spell or creature',
            pick: (g, ctrl, src) => [
              ...g.stack.filter((x: any) => x.kind === 'spell').map((x: any) => x.id),
              ...g.candidates(bf('creature'), ctrl, src),
            ],
          },
        ],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            i = g.stack.findIndex((x: any) => x.id === ctx.targets[0]);
          if (p) return g.leave(p, 'hand');
          if (i < 0) return;
          const [it] = g.stack.splice(i, 1);
          g.event(`${it.name} returns to its owner's hand.`);
          if (it.card && !it.copy) g.players[it.card.owner].hand.push(it.card);
        }),
      ),
      S('Creatures you control get +1/+2 until end of turn.'),
    ),
  );
  card('Ferocity of the Hunt', d =>
    trig(
      d,
      'creatureDies',
      M(
        T(d, 'dies'),
        [],
        fn((g, ctx) => {
          const p = ctx.ev.perm,
            c = p.card;
          if (!p.token && g.players[c.owner].graveyard.includes(c) && g.take(c)) g.enter(c, c.owner, { tapped: true });
        }),
      ),
      { when: (_g, s, ev) => s.attached === ev.perm.id },
    ),
  );
  card('Grim Repriser', d =>
    rise(d, '{B}{R}', { counters: { finality: 1 } }, (g, _p, pi) =>
      g.players[1 - pi].stats.noncombat ? null : 'No opponent has been dealt noncombat damage this turn.',
    ),
  );
  card('Ingris Stingerquill', d =>
    trig(
      d,
      'attacks',
      M(
        T(d, 'attacks'),
        [],
        fn((g, ctx) => g.damagePlayer(1 - ctx.ctrl, 1, g.kws(ctx.ev.perm), ctx.ctrl)),
      ),
      { when: (_g, s, ev) => ev.perm.ctrl === s.ctrl },
    ),
  );
  // ------------------------------------------------------------------ shared pieces for the rest of the set

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  const line = (d: CardDef, start: string) => d.text.split('\n').find(l => l.startsWith(start)) ?? start;
  const after = (l: string) => l.slice(l.indexOf(': ') + 2);
  // A loyalty ability, found by how its line starts ("+1:", "−3:", "0:").
  const loyal = (d: CardDef, start: string, n: number | 'X', targets: TargetSpec[], ...effects: Effect[]) =>
    ability(d, line(d, start), { loyalty: n }, M(after(line(d, start)), targets, ...effects));
  const grant = (d: CardDef, n: number, targets: TargetSpec[], ...effects: Effect[]) => {
    const text = T(d, 'Planeswalkers you control have').split('"')[1];
    (d.pwGrant ??= []).push({ cost: { loyalty: n }, text, modes: [M(after(text), targets, ...effects)] });
  };
  // ponytail: an emblem is a token of type "emblem" that nothing can target, destroy or move.
  const emblem = (d: CardDef, o: Partial<CardDef>) => {
    const name = namedToken(`${d.name} emblem`, { types: ['emblem'], text: T(d, 'emblem').split('"')[1], ...o });
    return fn((g, ctx) => createNamed(g, ctx.ctrl, name));
  };
  const alone = (g: G, s: any, ev: any) =>
    ev.perm.ctrl === s.ctrl && g.combat?.attackers.length === 1 && !g.combat.attackers[0].target;
  const chooseColor = (g: G, pi: number, then: (c: string) => void) =>
    g.choose(
      pi,
      'Choose a color.',
      WUBRG.map(c => ({ id: c, label: c })),
      1,
      1,
      ([c]: string[]) => then(c),
    );
  const addMana = (g: G, pi: number, c: string, n: number) => {
    g.players[pi].pool.push(...Array.from({ length: n }, () => [c]));
    if (n) g.event(`${g.pname(pi)} adds ${n} ${c} mana.`);
  };
  const untilMyNextTurn = (g: G, me: number, f: (p: any) => any) => {
    const from = g.turn;
    g.lasting.push({ until: (x: G) => x.active === me && x.turn > from, boost: f });
  };
  const copySpell = (g: G, pi: number, item: any) => item.card && g.castFree(pi, item.card, { copy: true });
  const targetsOf = (item: any) => (item.targets ?? []).filter(Boolean) as string[];
  const teyo = (d: CardDef, kw: string) =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters').split(' (')[0],
        [bf('permanent you control')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          eot(p, { kws: [kw] });
          if (g.isCreature(p)) g.putCounters(p, '+1/+1', 1);
          if (g.hasType(p, 'planeswalker')) g.putCounters(p, 'loyalty', 1);
        }),
      ),
    );
  const THEIR_CREATURE = bf('creature an opponent controls', { optional: true });

  // ------------------------------------------------------------------ more two-colour cards

  const LOTUS = namedToken('Lotus', { types: ['artifact'] });
  ability(
    TOKENS[LOTUS],
    '{T}, Sacrifice this token: Add three mana of any one color.',
    { tap: true, sac: true },
    M(
      'Add three mana of any one color.',
      [],
      fn((g, ctx) => chooseColor(g, ctx.ctrl, c => addMana(g, ctx.ctrl, c, 3))),
    ),
  );
  card('Kwia Vigorbloom', d =>
    trig(
      d,
      'gainLife',
      M(
        T(d, 'gain life'),
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, LOTUS)),
      ),
      { once: true },
    ),
  );
  card('Mind Meanderer', d =>
    trig(d, 'etb', M(T(d, 'enters').split(' (')[0], [THEIR_CREATURE], { op: 'fight', t: 'self', t2: 0 })),
  );
  card('Null Summoner', d => {
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [OPP],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          lookAtHand(g, ctx.ctrl, hand =>
            g.pickCards(
              ctx.ctrl,
              'Choose a nonland card to exile.',
              hand.filter((c: any) => !isLand(def(c.name))),
              1,
              1,
              ([c]: any[]) => {
                if (!c) return;
                g.move(c, 'exile');
                g.event(`${g.pname(ctx.ctrl)} exiles ${c.name}.`);
                if (s) s.note = c;
              },
            ),
          );
        }),
      ),
      { when: (_g, s, ev) => ev.perm === s && !!s.cast },
    );
    hooks(d).permit = (g, s, pi) => {
      const c = s.note,
        zone = c && g.players[c.owner].exile;
      return c && zone.includes(c) && g.players[pi].graveyard.length >= 7
        ? [{ c, zone, any: true, spellOnly: true }]
        : [];
    };
  });
  card('Paradox Shaper // Omit Variables', d =>
    ability(
      d,
      line(d, '{2}:'),
      { mana: '{2}' },
      M(
        after(line(d, '{2}:')),
        [gy('card in your graveyard', () => true)],
        fn((g, ctx) => {
          const c = g.gyCard(ctx.targets[0]);
          if (c) g.move(c, 'bottom');
        }),
      ),
    ),
  );
  card('Primal Witchstalker', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters').split(' (')[0],
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl],
            milled = me.library.splice(0, 4);
          me.graveyard.push(...milled);
          g.bump(ctx.ctrl, 'milled', milled.length);
          g.event(`${me.name} mills ${names(milled)}.`);
          // ponytail: the land is chosen as this resolves; the printed card targets it with a second trigger.
          g.pickCards(
            ctx.ctrl,
            'Return a land card from your graveyard to the battlefield tapped.',
            me.graveyard.filter((c: any) => isLand(def(c.name))),
            0,
            1,
            ([c]: any[]) => c && g.take(c) && g.enter(c, ctx.ctrl, { tapped: true }),
          );
        }),
      ),
    ),
  );
  card('Proctor of Potential', d =>
    rise(d, '{W}{U}', { counters: { finality: 1 } }, (g, _p, pi) =>
      g.players[pi].stats.scried ? null : 'You have not scried or surveilled this turn.',
    ),
  );
  card('Recursive Recruitment', d =>
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          const before = new Set(g.bf);
          make(g, ctx, CADET, 2);
          const n = ctx.item.flashback ? Math.floor(g.players[ctx.ctrl].graveyard.length / 3) : 0;
          for (const p of g.bf) if (!before.has(p) && n) g.putCounters(p, '+1/+1', n);
        }),
      ),
    ),
  );
  card('Solarium Sentry', d =>
    trig(d, 'cast', S('You gain 2 life.'), { when: (_g, s, ev) => ev.player !== s.ctrl && ev.d.mv <= 2 }),
  );
  card('Stinging Vitriol', d => {
    const m = S('~ deals 2 damage to target opponent.');
    m.text = d.text;
    m.effects.push({ op: 'handPick', t: 0, permanent: false, exile: false });
    spell(d, m);
  });
  card('Tenured Tethermage', d =>
    ability(
      d,
      line(d, 'Tap two'),
      { extra: tapN(2, 'artifacts', (g, x) => g.hasType(x, 'artifact')) },
      S('Put two +1/+1 counters on ~.'),
    ),
  );
  card('Twinned Vision', d => {
    // ponytail: the discard in the flashback cost happens as the spell resolves, so it can be cast with an empty hand.
    d.flashback = parseCost('{1}{U/R}{U/R}');
    spell(
      d,
      M(
        d.text.split('\n')[0],
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            hand = g.players[me].hand;
          if (!ctx.item.flashback) return g.draw(me, 1);
          g.pickCards(me, 'Discard a card for the flashback cost.', hand, Math.min(1, hand.length), 1, (cs: any[]) => {
            g.discardCards(me, cs);
            g.draw(me, 2);
          });
        }),
      ),
    );
  });
  card('Twisted Fates', d =>
    spell(
      d,
      M(
        d.text,
        [bf('nonland permanent'), { zone: 'player' }],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            t = pl(ctx.targets[1]);
          if (p) g.destroy(p);
          if (t !== undefined) for (const c of creatures(g, t)) g.putCounters(c, '+1/+1', 1);
        }),
      ),
    ),
  );
  card('Vigorbloom Charm', d => {
    const [a, b, c] = d.text
      .split('\n')
      .slice(1)
      .map(l => l.replace('• ', '').split(' (')[0]);
    spell(
      d,
      M(
        a,
        [bf('permanent you control')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (p) eot(p, { kws: ['hexproof', 'indestructible'] });
        }),
      ),
      M(
        b,
        [],
        fn((g, ctx) => {
          g.draw(ctx.ctrl, 1);
          g.life(ctx.ctrl, 3);
        }),
      ),
      M(
        c,
        [bf('creature you control'), bf('creature an opponent controls')],
        { op: 'counters', kind: '+1/+1', n: 1, t: 0 },
        { op: 'fight', t: 0, t2: 1 },
      ),
    );
  });
  card('Vindictive Triumph', d =>
    spell(
      d,
      M(
        d.text,
        [bf('creature or planeswalker')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const c = p.card,
            back = !p.token && g.d(p).mv <= 3;
          g.leave(p, 'exile');
          if (!back || !g.take(c)) return;
          const q = g.enter(c, ctx.ctrl, { tapped: true });
          g.later(ctx.ctrl, d.name, `Exile ${c.name}.`, () => g.bf.includes(q) && g.leave(q, 'exile'));
        }),
      ),
    ),
  );
  // ponytail: the equip cost is always {3}; the discount for +1/+1 counters on the creature is not applied.
  card("Warrior's Blades", d => (d.equip = parseCost('{3}')));

  // ------------------------------------------------------------------ artifacts and lands

  card('Codie, Ravenous Codex', d => {
    trig(
      d,
      'cast',
      M(
        T(d, 'prepared spell'),
        [],
        fn((g, ctx) => copySpell(g, ctx.ctrl, ctx.ev.item)),
      ),
      {
        when: (_g, s, ev) => ev.player === s.ctrl && !!ev.item.prepared,
      },
    );
    ability(
      d,
      line(d, '{W}'),
      { mana: '{W}{U}{B}{R}{G}', tap: true },
      M(
        after(line(d, '{W}')).split(' (')[0],
        [],
        fn((g, ctx) => {
          for (const p of creatures(g, ctx.ctrl)) if (g.d(p).prep) p.prepared = true;
        }),
      ),
    );
  });
  card('The Echoverse Fulcrum', d =>
    ability(
      d,
      line(d, '{5}'),
      {
        mana: '{5}',
        tap: true,
        extra: {
          can: () => true,
          pay: (g: G, p: any, _pi: number, _paid: any, next: () => void) => {
            g.leave(p, 'exile');
            next();
          },
        },
      },
      M(
        'Destroy all creatures.',
        [],
        fn(g => {
          for (const p of g.bf.filter((x: any) => g.isCreature(x))) g.destroy(p);
        }),
      ),
      { sorcery: true },
    ),
  );
  card('Eye of Jace', d =>
    trig(
      d,
      'upkeep',
      M(
        T(d, 'upkeep').split(' (')[0],
        [],
        { op: 'surveil', n: 1 },
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (!s || g.players[ctx.ctrl].graveyard.length < 7) return;
          g.leave(s, 'graveyard');
          burn(g, ctx, 1 - ctx.ctrl, 2);
          g.life(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  card('Living Library', d =>
    ability(
      d,
      d.text,
      { mana: '{6}', sac: true },
      M(
        after(d.text),
        [bf(THEIRS)],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          g.leave(p, 'top');
          g.shuffle(g.players[p.card.owner].library);
        }),
      ),
    ),
  );
  card('Hall of Echoes', d =>
    ability(
      d,
      line(d, '{5}'),
      { mana: '{5}' },
      M(
        after(line(d, '{5}')),
        [bf('creature you control')],
        fn((g, ctx) => {
          const s = g.perm(ctx.source),
            p = g.perm(ctx.targets[0]);
          g.players[ctx.ctrl].stats.noLegendRule = 1;
          if (!s || !p) return;
          const was = s.as;
          s.as = g.d(p).name;
          g.atCleanup.push(() => (s.as = was));
        }),
      ),
    ),
  );
  card('Hexhaven Dueling Arena', d =>
    ability(
      d,
      line(d, '{2}'),
      { mana: '{2}', tap: true },
      M(
        after(line(d, '{2}')).split(' (')[0],
        [
          {
            ...bf('creature'),
            desc: 'creature that attacked this turn',
            pick: (g, ctrl, src) =>
              g.candidates(bf('creature'), ctrl, src).filter((id: string) => g.perm(id).used.attacked === g.turn),
          },
        ],
        { op: 'prepare', t: 0 },
      ),
      { sorcery: true },
    ),
  );
  card('Roiling Canopy', d =>
    trig(d, 'landfall', S('Target creature you control gets +3/+3 until end of turn.'), {
      when: (g, s, ev) =>
        ev.perm.ctrl === s.ctrl &&
        sub(g, ev.perm, 'Forest') &&
        mine(g, s.ctrl, p => p !== ev.perm && sub(g, p, 'Forest')).length >= 5,
    }),
  );
  card('Room of Refuge', d => {
    hooks(d).asEnters = (g, ctrl, enter) =>
      chooseColor(g, ctrl, c => {
        enter({ tapped: true }).note = c;
        g.event(`${g.pname(ctrl)} chooses ${c}.`);
      });
    d.mana.push({ colors: ['chosen'] });
  });
  // ponytail: a Jace you control or hold is beheld without a prompt.
  card("Theorist's Sanctum", d => {
    hooks(d).asEnters = (g, ctrl, enter) => enter({ tapped: !jaceSeen(g, ctrl) });
  });
  card('Karn, Argent Defender', d => flag(d, 'noEtbTriggers'));
  card('Traxos, Scourge Eternal', d => flag(d, 'noUntap'));

  // ------------------------------------------------------------------ legends: white

  const PRIDEMATE = namedToken("Ajani's Pridemate", {
    types: ['creature'],
    subtypes: ['Cat', 'Soldier'],
    colors: ['W'],
    power: 2,
    toughness: 2,
    triggers: [{ on: 'gainLife', modes: [S('Put a +1/+1 counter on ~.')] }],
  });
  card('Ajani Resolute', d => {
    loyal(
      d,
      '−4',
      -4,
      [],
      fn((g, ctx) => createNamed(g, ctx.ctrl, PRIDEMATE)),
    );
    loyal(d, '−10', -10, [], emblem(d, { anthems: [{ p: 2, t: 2, kws: [] }] }));
  });
  card('Danitha, Sword of Hope', d =>
    trig(d, 'cast', S('Draw a card.'), {
      once: true,
      when: (g, s, ev) =>
        ev.player === s.ctrl &&
        (!!ev.d.subtypes?.includes('Equipment') ||
          targetsOf(ev.item).some(t => g.perm(t)?.ctrl === s.ctrl && g.isCreature(g.perm(t)))),
    }),
  );
  card('Ghalta the Immovable', d => {
    flag(d, 'noDefender');
    flag(d, 'toughnessDamage');
  });
  card("Gideon's Memorial", d => {
    boost(d, (g, s, p) => p.token && p.ctrl === s.ctrl && g.isCreature(p) && { p: 1, t: 0, kws: ['vigilance'] });
    d.mana.push({ colors: WUBRG, only: 'planeswalker' });
  });
  card('Rescue Girl, First Responder', d =>
    ability(
      d,
      line(d, '{T}'),
      { tap: true },
      M(after(line(d, '{T}')), [bf('another permanent you control')], { op: 'bounce', t: 0 }),
      { only: (g, _p, pi) => (g.active === pi ? null : 'That ability can be activated only during your turn.') },
    ),
  );
  card('Teyo, Lightshield Expert', d => teyo(d, 'hexproof'));
  card('Tomik, Orzhov Lawmage', d => flag(d, 'oneAttackerPerWalker'));
  card('Yoshimaru, Beloved Companion', d => {
    hooks(d).counters = (g, s, p, kind, n) => (kind === '+1/+1' && p.ctrl === s.ctrl && g.isCreature(p) ? n + 1 : n);
  });
  card('Yuriko, Blade of the Mighty', d => {
    flag(d, 'noSpellsInCombat');
    trig(
      d,
      'attacks',
      M(
        T(d, 'alone'),
        [],
        fn((g, ctx) => g.bf.includes(ctx.ev.perm) && eot(ctx.ev.perm, { kws: ['double strike'] })),
      ),
      { when: alone },
    );
  });

  // ------------------------------------------------------------------ legends: blue

  card('Chandra, Chill of Compliance', d => {
    loyal(
      d,
      '+1: Surveil',
      1,
      [],
      fn((g, ctx) => {
        const me = g.players[ctx.ctrl],
          c = me.library[0];
        scried(g, ctx.ctrl);
        if (!c) return;
        g.may(ctx.ctrl, `Surveil 1: you see ${c.name}. Put it into your graveyard?`, () => {
          if (me.library[0] !== c) return;
          me.graveyard.push(me.library.shift());
          g.bump(ctx.ctrl, 'milled');
          const x = def(c.name);
          if (!isLand(x) && !x.types.includes('creature')) g.move(c, 'hand');
        });
      }),
    );
    // ponytail: this blue mana can be spent on anything; the "noncreature spell only" limit is not tracked in the pool.
    loyal(
      d,
      '+1: Add',
      1,
      [],
      fn((g, ctx) => addMana(g, ctx.ctrl, 'U', 1)),
    );
    loyal(
      d,
      '−X',
      'X',
      [bf('artifact or creature')],
      fn((g, ctx) => {
        const p = g.perm(ctx.targets[0]);
        if (!p) return;
        g.tap(p);
        g.putCounters(p, 'stun', ctx.x ?? 0);
      }),
    );
    loyal(d, '−6', -6, [], emblem(d, { triggers: [{ on: 'cast', modes: [S('Draw a card.')] }] }));
  });
  card('Fblthp, Impossibly Lost', d =>
    trig(
      d,
      'combatDamage',
      M(
        d.text.split(' (')[0],
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl],
            s = g.perm(ctx.source);
          const empty = me.library.length <= 2;
          g.draw(ctx.ctrl, Math.min(2, me.library.length));
          if (empty) return g.win(ctx.ctrl, `${d.name}: ${me.name}'s library has no cards in it.`);
          if (!s) return;
          g.leave(s, 'top');
          g.shuffle(g.players[s.card.owner].library);
        }),
      ),
      {
        when: (g, s, ev) => {
          // "One or more": once for each combat damage step.
          const key = `${g.turn}:${g.fsStage}`;
          if (ev.player === s.ctrl || g.active !== s.ctrl || s.used.fblthp === key) return false;
          s.used.fblthp = key;
          return true;
        },
      },
    ),
  );
  card('Hapatra, the Desert Frost', d =>
    trig(d, 'etb', M(T(d, 'enters').split(' (')[0], [THEIR_CREATURE], { op: 'tap', t: 0 }, { op: 'stun', n: 1, t: 0 })),
  );
  card('Jace, Reality Sculptor', d => {
    // ponytail: the -5/-0 lasts while the creature is attacking rather than until the end of that turn.
    loyal(
      d,
      '−3',
      -3,
      [],
      fn((g, ctx) =>
        untilMyNextTurn(g, ctx.ctrl, p =>
          p.ctrl !== ctx.ctrl && g.combat?.attackers.some((a: any) => a.id === p.id)
            ? { p: -5, t: 0, kws: [] }
            : undefined,
        ),
      ),
    );
    const l = line(d, '0:');
    ability(
      d,
      l,
      { loyalty: 0 },
      M(
        after(l),
        [],
        fn((g, ctx) => {
          const opp = g.players[1 - ctx.ctrl];
          opp.exile.push(...opp.library.splice(0, Math.max(0, opp.library.length - 1)));
          g.event(`${opp.name}'s library is exiled except for its bottom card.`);
        }),
      ),
      {
        only: (g, _p, pi) =>
          mine(g, pi, p => sub(g, p, 'Jace')).reduce((n: number, p: any) => n + (p.counters.loyalty ?? 0), 0) >= 25
            ? null
            : 'That ability needs twenty-five or more loyalty counters among Jaces you control.',
      },
    );
  });
  card('Lyra, Tolarian Archangel', d => {
    trig(d, 'eachEnd', S('Create a 3/3 blue Angel creature token with flying.'), {
      when: (g, s) => g.players[s.ctrl].stats.drawn >= 3,
    });
    ability(
      d,
      line(d, '{3}'),
      { mana: '{3}{U}{U}' },
      M(
        after(line(d, '{3}')),
        [],
        fn((g, ctx) =>
          g.turnTrigs.push({
            on: 'combatDamage',
            test: (c: any) => !!c.perm && c.perm.id === ctx.source,
            ctrl: ctx.ctrl,
            name: d.name,
            text: 'Draw two cards.',
            fn: () => g.draw(ctx.ctrl, 2),
          }),
        ),
      ),
    );
  });
  card('Ruric Thar, Biomagus', d =>
    trig(d, 'targeted', S('Draw a card.'), { when: (_g, s, ev) => ev.perm === s && ev.by !== s.ctrl }),
  );
  card('Samut, Tyrant of Naktamun', d => flag(d, 'splitSecond'));
  card('Tetsuko Umezawa, Fugitive', d => {
    let busy = false; // power and toughness are read through the same static effects this one is part of
    boost(d, (g, s, p) => {
      if (busy || p.ctrl !== s.ctrl || !g.isCreature(p)) return;
      busy = true;
      const small = g.power(p) <= 1 || g.toughness(p) <= 1;
      busy = false;
      return small && { p: 0, t: 0, kws: ["can't be blocked"] };
    });
  });
  card('Way of the Cryomancer', d =>
    grant(
      d,
      -3,
      [],
      fn((g, ctx) => {
        let done = false;
        g.turnTrigs.push({
          on: 'cast',
          test: (c: any) => !done && c.player === ctx.ctrl && /instant|sorcery/.test(c.d.types.join()) && (done = true),
          ctrl: ctx.ctrl,
          name: d.name,
          text: 'Copy that spell. You may choose new targets for the copy.',
          fn: (c: any) => copySpell(g, ctx.ctrl, c.item),
        });
      }),
    ),
  );
  card('Way of the Mind Sculptor', d =>
    trig(d, 'loyalty', S('Draw a card.'), { when: (_g, s, ev) => ev.player === s.ctrl && ev.removed >= 2 }),
  );

  // ------------------------------------------------------------------ legends: black

  card('Danitha, Spear of Agony', d =>
    trig(d, 'cast', S('Put a +1/+1 counter on ~.'), {
      when: (g, s, ev) =>
        ev.player === s.ctrl &&
        targetsOf(ev.item).some(
          t => t === `P${1 - s.ctrl}` || (g.perm(t)?.ctrl === 1 - s.ctrl && g.isCreature(g.perm(t))),
        ),
    }),
  );
  card('Gallia, Tragic Host', d => {
    const others = (g: G, pi: number, c: any) =>
      g.players[pi].graveyard.filter((x: any) => x !== c && def(x.name).types.includes('creature'));
    rise(d, '{4}{B}', { tapped: true, counters: { '+1/+1': 1 } }, undefined, {
      can: (g, p, pi) => others(g, pi, p.card).length > 0,
      pay: (g, p, pi, _paid, next) =>
        g.pickCards(
          pi,
          'Exile another creature card from your graveyard.',
          others(g, pi, p.card),
          1,
          1,
          ([c]: any[]) => {
            g.move(c, 'exile');
            next();
          },
        ),
    });
  });
  const BEAST = tokenFx('Create a 4/4 green Beast creature token with trample.');
  card('Garruk, Veiled Butcher', d => {
    boost(d, (g, s, p) => p.ctrl !== s.ctrl && g.isCreature(p) && { p: 0, t: 0, kws: ['exile instead'] });
    loyal(
      d,
      '+2',
      2,
      [bf('creature', { optional: true })],
      fn((g, ctx) => {
        const id = ctx.targets[0];
        if (id) untilMyNextTurn(g, ctx.ctrl, p => (p.id === id ? { p: -4, t: -1, kws: [] } : undefined));
      }),
    );
    loyal(
      d,
      '−2',
      -2,
      [],
      fn((g, ctx) => {
        let did = false;
        eachPlayer(
          ctx.ctrl,
          (pi, next) => {
            const cs = creatures(g, pi);
            if (!cs.length) return next();
            g.pickPerms(pi, 'Sacrifice a creature.', cs, 1, 1, ([p]: any[]) => {
              g.leave(p, 'graveyard');
              did ||= pi === ctx.ctrl;
              next();
            });
          },
          () => did && make(g, ctx, BEAST),
        );
      }),
    );
    loyal(
      d,
      '−3',
      -3,
      [],
      fn((g, ctx) => {
        const opp = 1 - ctx.ctrl,
          hand = g.players[opp].hand,
          n = Math.min(2, hand.length);
        g.pickCards(opp, `Discard ${n} card(s).`, hand, n, n, (cs: any[]) => {
          g.discardCards(opp, cs);
          if (cs.filter(c => !isLand(def(c.name))).length < 2) g.draw(ctx.ctrl, 1);
        });
      }),
    );
  });
  card('Gideon the Oathless', d => {
    d.wardAlt = {
      text: 'discard a card',
      pay: (g, pi, counter) => {
        const hand = g.players[pi].hand;
        if (!hand.length) return counter();
        g.pickCards(
          pi,
          `Discard a card for ${d.name}'s ward, or choose nothing and have your spell or ability countered.`,
          hand,
          0,
          1,
          (cs: any[]) => (cs.length ? g.discardCards(pi, cs) : counter()),
        );
      },
    };
    const ping = (text: string) =>
      M(
        text,
        [],
        fn((g, ctx) => burn(g, ctx, 1 - ctx.ctrl, 1)),
      );
    trig(d, 'creatureEnters', ping(T(d, 'creature an opponent controls enters')), {
      when: (_g, s, ev) => ev.perm.ctrl !== s.ctrl,
    });
    trig(d, 'loyalty', ping(T(d, 'activates a loyalty ability')), { when: (_g, s, ev) => ev.player !== s.ctrl });
  });
  card('Liliana the Repentant', d => {
    const l = line(d, 'Exhaust');
    ability(
      d,
      l,
      {
        mana: '{5}{B}',
        extra: {
          can: (_g: G, p: any) => !p.used.exhausted,
          pay: (_g: G, p: any, _pi: number, _paid: any, next: () => void) => {
            p.used.exhausted = true;
            next();
          },
        },
      },
      M(
        after(l).split(' (')[0],
        [
          gy('creature or planeswalker card in your graveyard', x =>
            x.types.some(t => t === 'creature' || t === 'planeswalker'),
          ),
        ],
        { op: 'reanimate', t: 0 },
        ...fx('Put a +1/+1 counter on ~.'),
      ),
      { sorcery: true },
    );
  });
  card('Loot, the Anomaly', d => {
    flag(d, 'absPower');
    ability(
      d,
      line(d, 'Threshold'),
      {
        extra: sacOne(
          'another creature or planeswalker',
          (g, x, p) => x !== p && (g.isCreature(x) || g.hasType(x, 'planeswalker')),
        ),
      },
      S('~ gets -2/-0 until end of turn.'),
      {
        only: (g, _p, pi) =>
          g.players[pi].graveyard.length >= 7 ? null : 'That ability needs seven or more cards in your graveyard.',
      },
    );
  });
  card('Mabel, Bitter Recluse', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [bf('another creature or planeswalker')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          const opts = Object.entries(p.counters).flatMap(([k, n]) =>
            Array.from({ length: Math.min(3, n as number) }, (_, i) => ({ id: `${k}#${i}`, label: `a ${k} counter` })),
          );
          if (opts.length)
            g.choose(ctx.ctrl, `Remove up to three counters from ${g.label(p)}.`, opts, 0, 3, (ids: string[]) => {
              for (const id of ids) p.counters[id.split('#')[0]]--;
            });
        }),
      ),
    ),
  );
  card('Proft, Sinister Mastermind', d => {
    hooks(d).castable = (g, pi) =>
      g.players[pi].graveyard.length >= 7
        ? null
        : `${d.name} can be cast only with seven or more cards in your graveyard.`;
  });
  card('Teyo, Diamondblade Mage', d => teyo(d, 'deathtouch'));
  card('Winter, Tormented Loner', d =>
    self(d, (g, s) => ({
      p: g.players[s.ctrl].graveyard.filter((c: any) =>
        def(c.name).types.some(t => t === 'creature' || t === 'planeswalker'),
      ).length,
      t: 0,
      kws: [],
    })),
  );

  // ------------------------------------------------------------------ legends: red

  card('Ajani Unrelenting', d => {
    loyal(
      d,
      '+1',
      1,
      [],
      fn((g, ctx) => {
        for (const p of creatures(g, ctx.ctrl)) eot(p, { p: 1, kws: ['haste'] });
      }),
    );
    loyal(
      d,
      '−2',
      -2,
      [],
      fn((g, ctx) => {
        g.discardCards(ctx.ctrl, [...g.players[ctx.ctrl].hand]);
        g.draw(ctx.ctrl, creatures(g, ctx.ctrl).length);
      }),
    );
    loyal(
      d,
      '−3',
      -3,
      [],
      fn((g, ctx) => {
        for (const p of g.bf.filter((x: any) => g.isCreature(x) && !(x.token && x.ctrl === ctx.ctrl)))
          g.damagePerm(p, 4, ctx.kws, ctx.ctrl);
      }),
    );
  });
  card('Arni, Renowned Champion', d =>
    trig(
      d,
      'creatureEnters',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const s = g.perm(ctx.source);
          if (s) eot(s, { p: g.bf.includes(ctx.ev.perm) ? g.power(ctx.ev.perm) : 0 });
        }),
      ),
      { when: (_g, s, ev) => ev.perm !== s && ev.perm.ctrl === s.ctrl },
    ),
  );
  card('Chandra, Torch of Defiance', d => {
    loyal(
      d,
      '+1: Exile',
      1,
      [],
      fn((g, ctx) => {
        const me = g.players[ctx.ctrl],
          c = me.library.shift();
        const miss = () => burn(g, ctx, 1 - ctx.ctrl, 2);
        if (!c) return miss();
        me.exile.push(c);
        g.event(`${me.name} exiles ${c.name}.`);
        g.may(
          ctx.ctrl,
          `Cast ${c.name}? If you don't, ${d.name} deals 2 damage to each opponent.`,
          () => g.castFree(ctx.ctrl, c, { pay: true }) || miss(),
          miss,
        );
      }),
    );
    loyal(d, '−7', -7, [], emblem(d, { triggers: [{ on: 'cast', modes: [S('~ deals 5 damage to any target.')] }] }));
  });
  card('Jiang Yanggu, Alone', d =>
    trig(
      d,
      'attacks',
      M(
        T(d, 'alone'),
        [],
        fn((g, ctx) => {
          const me = ctx.ctrl,
            hand = g.players[me].hand;
          g.pickCards(me, 'Discard a card.', hand, Math.min(1, hand.length), 1, (cs: any[]) => {
            g.discardCards(me, cs);
            g.draw(me, 1);
            const n = g.players[me].stats.discarded ?? 0;
            if (n && g.bf.includes(ctx.ev.perm)) g.putCounters(ctx.ev.perm, '+1/+1', n);
          });
        }),
      ),
      { when: alone },
    ),
  );
  card('Koth, the Geomancer', d =>
    trig(
      d,
      'landfall',
      M(
        T(d, 'Landfall'),
        [],
        fn((g, ctx) => {
          burn(g, ctx, 1 - ctx.ctrl, 1);
          if (sub(g, ctx.ev.perm, 'Mountain')) addMana(g, ctx.ctrl, 'R', 1);
        }),
      ),
    ),
  );
  card('Tetsuko Umezawa, Pursuer', d =>
    trig(
      d,
      'blocks',
      M(
        T(d, 'blocks'),
        [],
        fn((g, ctx) => burn(g, ctx, 1 - ctx.ctrl, 1)),
      ),
      {
        when: (g, s, ev) => ev.perm.ctrl !== s.ctrl && (g.power(ev.perm) <= 1 || g.toughness(ev.perm) <= 1),
      },
    ),
  );
  card('Tomik, Izzet Sparkmage', d => flag(d, 'noncombatPlus1'));
  card('Way of the Warlord', d =>
    grant(
      d,
      -4,
      [bf('creature or planeswalker', { optional: true }), { zone: 'player' }],
      fn((g, ctx) => {
        const p = g.perm(ctx.targets[0]),
          t = pl(ctx.targets[1]);
        if (p) g.damagePerm(p, 2, ctx.kws, ctx.ctrl);
        if (t !== undefined) burn(g, ctx, t, 2);
      }),
    ),
  );
  card('Winter, Team Player', d => flag(d, 'convoke'));

  // ------------------------------------------------------------------ legends: green

  const BASICS = ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'];
  card('Edgar, Moonlit Sovereign', d =>
    trig(d, 'endStep', S('Put two +1/+1 counters on ~.'), {
      when: (g, s, ev) => ev.player === s.ctrl && !g.players[s.ctrl].stats.spells,
    }),
  );
  card('Fblthp, Knows the Way', d => {
    // ponytail: only his power is set by domain; his toughness stays the printed 2.
    self(d, (g, s) => ({
      p: BASICS.filter(t => g.lands(s.ctrl).some((l: any) => sub(g, l, t))).length,
      t: 0,
      kws: [],
    }));
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl],
            x = g.perm(ctx.source)?.cast?.x ?? 0;
          const found = me.library.filter((c: any) => def(c.name).types.includes('land') && def(c.name).basic);
          const byName = [...new Map(found.map((c: any) => [c.name, c])).values()];
          g.pickCards(
            ctx.ctrl,
            `Search your library for up to ${x} basic land cards with different names.`,
            byName,
            0,
            x,
            (cs: any[]) => {
              for (const c of cs) if (g.take(c)) me.hand.push(c);
              g.event(`${me.name} searches their library and takes ${names(cs)}.`);
              g.shuffle(me.library);
            },
          );
        }),
      ),
    );
  });
  card('Garruk, Curse Breaker', d => {
    trig(d, 'creatureEnters', S('Draw a card.'), {
      when: (g, s, ev) => ev.perm.ctrl === s.ctrl && g.power(ev.perm) >= 4,
    });
    loyal(
      d,
      '+2',
      2,
      [bf('land', { optional: true }), bf('land', { optional: true })],
      { op: 'untap', t: 0 },
      { op: 'untap', t: 1 },
    );
    // With two players, your creatures attack an opponent only on your own turn, so this lasts for the rest of this turn.
    loyal(
      d,
      '−4',
      -4,
      [],
      fn((g, ctx) =>
        g.turnTrigs.push({
          on: 'attackAny',
          test: (c: any) => c.player === ctx.ctrl,
          ctrl: ctx.ctrl,
          name: d.name,
          text: 'Those creatures get +2/+2 and gain trample until end of turn.',
          fn: () => {
            for (const a of g.combat?.attackers ?? [])
              if (!a.target && g.perm(a.id)) eot(g.perm(a.id), { p: 2, t: 2, kws: ['trample'] });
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
  card('Jiang Yanggu, Never Alone', d => {
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, MOWU)),
      ),
    );
    trig(
      d,
      'endStep',
      M(
        T(d, 'end step'),
        [],
        fn((g, ctx) => {
          for (const p of mine(g, ctx.ctrl, x => x.token)) p.tapped = false;
        }),
      ),
    );
  });
  // ponytail: this is an ordinary activated ability, so it uses the stack; the printed one is a mana ability.
  card('Loot, the Nexus', d =>
    ability(
      d,
      d.text,
      { tap: true },
      M(
        after(d.text),
        [],
        fn((g, ctx) =>
          chooseColor(g, ctx.ctrl, c =>
            addMana(g, ctx.ctrl, c, new Set(creatures(g, ctx.ctrl).map((p: any) => g.power(p))).size),
          ),
        ),
      ),
    ),
  );
  card('Pia, Aether Ascetic', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const me = g.players[ctx.ctrl];
          g.pickCards(
            ctx.ctrl,
            'You may discard a card to search for an enchantment card.',
            me.hand,
            0,
            1,
            (cs: any[]) => {
              if (!cs.length) return;
              g.discardCards(ctx.ctrl, cs);
              search(
                g,
                ctx.ctrl,
                'an enchantment card',
                x => x.types.includes('enchantment'),
                c => me.hand.push(c),
              );
            },
          );
        }),
      ),
    ),
  );
  card('Ruric Thar, Magecrusher', d => self(d, (_g, s) => !s.used.dealt && { p: 0, t: 0, kws: ['hexproof'] }));
  card('Titanbones, Towering Heart', d => {
    d.gyTrigs = [{ on: 'discarded', when: (_g, s, ev) => ev.card === s.card, modes: [S('You gain 3 life.')] }];
  });
  card('Way of the Paradox', d =>
    trig(
      d,
      'loyalty',
      M(
        T(d, 'loyalty ability'),
        [],
        fn((g, ctx) => {
          g.life(ctx.ctrl, 1);
          g.bump(ctx.ctrl, 'extraLand');
        }),
      ),
    ),
  );
  card('Yoshimaru, Scrappy Stray', d =>
    trig(
      d,
      'etb',
      M(T(d, 'enters').split(' (')[0], [bf('another creature you control'), THEIR_CREATURE], {
        op: 'fight',
        t: 0,
        t2: 1,
      }),
    ),
  );

  // ------------------------------------------------------------------ legends: several colours

  card('Hapatra, the Desert Fang', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [THEIR_CREATURE],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]),
            x = greatest(g.players[ctx.ctrl].graveyard.map((c: any) => def(c.name).mv));
          if (p && x) g.putCounters(p, '-1/-1', x);
        }),
      ),
    ),
  );
  card('Karn, Gilded Guardian', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters'),
        [],
        fn((g, ctx) => {
          const colors = mine(g, ctx.ctrl, p => p.id !== ctx.source && g.hasType(p, 'artifact')).flatMap(
            (p: any) => g.d(p).colors,
          );
          g.draw(ctx.ctrl, new Set(colors).size);
        }),
      ),
    ),
  );
  card('Kiora of Salt and Sand', d =>
    trig(
      d,
      'attackAny',
      M(
        T(d, 'Whenever you attack'),
        [bf('attacking creature')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          p.tapped = false;
          eot(p, { kws: ["can't be blocked"] });
        }),
      ),
      { when: (g, s, ev) => ev.player === s.ctrl && g.players[s.ctrl].stats.loyalty > 0 },
    ),
  );
  card('Tam, the Possibility', d =>
    ability(
      d,
      line(d, '{W}'),
      { mana: '{W}{U}{B}{R}{G}', tap: true },
      M(
        after(line(d, '{W}')).split(' (')[0],
        [],
        fn((g, ctx) => {
          const x = new Set(walkers(g, ctx.ctrl).flatMap((p: any) => g.subtypes(p))).size;
          // Each proliferate is its own choice of permanents that already have counters.
          const once = (left: number) => {
            const ps = g.bf.filter(hasCounter);
            if (left <= 0 || !ps.length) return;
            g.pickPerms(
              ctx.ctrl,
              `Proliferate (${left} left): choose permanents to give another counter of each kind they have.`,
              ps,
              0,
              ps.length,
              (cs: any[]) => {
                for (const p of cs)
                  for (const [k, n] of Object.entries(p.counters)) if ((n as number) > 0) g.putCounters(p, k, 1);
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
  card('Vraska, Soul of Stone', d =>
    trig(
      d,
      'castNoncreature',
      M(
        T(d, 'noncreature spell'),
        [],
        fn((g, ctx) => createNamed(g, ctx.ctrl, SCULPTURE)),
      ),
    ),
  );
  card('Vraska, the Cutting Glare', d =>
    trig(
      d,
      'etb',
      M(
        T(d, 'enters').split(' (')[0],
        [bf('permanent an opponent controls')],
        fn((g, ctx) => {
          const p = g.perm(ctx.targets[0]);
          if (!p) return;
          g.destroy(p);
          createNamed(g, p.ctrl, 'Treasure');
        }),
      ),
      { when: (g, s, ev) => ev.perm === s && g.lands(s.ctrl).length >= 6 },
    ),
  );
}
