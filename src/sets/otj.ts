// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/. The Big Score cards are here too.
import type { Boost, CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { flipCoins } from '../mechanics/coin.ts';
import { crew, crewedBy, withCrew } from '../mechanics/crew.ts';
import { keywordCounters as keywordCounterMechanic } from '../mechanics/keywordCounters.ts';
import { plot, plotCard, usesPlot, whenPlotted, withPlot } from '../mechanics/plot.ts';
import { plotOnResolve, usesPlotOnResolve } from '../mechanics/plotOnResolve.ts';
import { isSaddled, saddle, saddlers, withSaddle } from '../mechanics/saddle.ts';
import { chosenModes, spree, withSpree } from '../mechanics/spree.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  blankWhile,
  boost,
  type Ctx,
  combos,
  copyFx,
  createNamed,
  creatures,
  defineCard,
  discardCost,
  effectsOf,
  endOfTurn,
  eot,
  flag,
  fn,
  fromGraveyard,
  type G,
  graveyardTarget,
  hit,
  hooks,
  isLand,
  isPermanent,
  makeMode,
  manaSpent,
  millAndTake,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  oneColorMana,
  onStack,
  pickOf,
  plusToken,
  retargetFx,
  sacOne,
  scripted,
  search,
  searchRevealed,
  show,
  singleTarget,
  spell,
  thisTurn,
  tokenFx,
  trig,
  untilStep,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ reading a card's own wording

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|Vehicle)\b/gi, '~');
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
  // What a line says after its trigger condition.
  const rest = (line: string) => line.slice(line.indexOf(', ') + 2);

  // ------------------------------------------------------------------ shared pieces

  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const controls = (game: G, playerIndex: number, ...types: string[]) =>
    mine(game, playerIndex, permanent => sub(game, permanent, ...types)).length > 0;
  const PLAYER: TargetSpec = { zone: 'player' };
  // The player a "target player" slot holds.
  const playerAt = (ctx: Ctx, slot = 0) => Number(ctx.targets[slot]?.slice(1));
  // True when the same ability of this permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);
  // Asks the player to put cards in an order, one card at a time, and hands them back first to last.
  const inOrder = (game: G, playerIndex: number, cards: any[], what: string, then: (ordered: any[]) => void) => {
    const ordered: any[] = [];
    const step = (left: any[]) => {
      if (left.length < 2) {
        then([...ordered, ...left]);
        return;
      }
      game.pickCards(playerIndex, `Choose the card that goes ${what} next.`, left, 1, 1, ([card]: any[]) => {
        ordered.push(card);
        step(left.filter(other => other !== card));
      });
    };
    step(cards);
  };
  // Scry: the player looks at the top cards, chooses which go to the bottom, and orders both groups.
  const scry = (game: G, playerIndex: number, n: number) => {
    const player = game.players[playerIndex];
    const top = player.library.slice(0, n);
    game.bump(playerIndex, 'scried');
    game.emit('scry', { player: playerIndex });
    game.pickCards(
      playerIndex,
      `Scry ${n}: you see ${names(top)}. Choose the cards to put on the bottom of your library.`,
      top,
      0,
      top.length,
      (down: any[]) => {
        const keep = top.filter((card: any) => !down.includes(card));
        inOrder(game, playerIndex, down, 'on the bottom of your library', bottoms => {
          for (const card of bottoms) {
            game.move(card, 'bottom');
          }
          inOrder(game, playerIndex, keep, 'on top of your library', tops => {
            for (const card of [...tops].reverse()) {
              game.move(card, 'top');
            }
          });
        });
      },
    );
  };
  const scryFx = (n: number) => fn((game, ctx) => scry(game, ctx.ctrl, n));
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
  // Exiles a permanent and returns its card at the beginning of the next end step under its owner's control.
  const blink = (game: G, permanent: any, ctx: Ctx) => {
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
  // Puts a card from a graveyard onto the battlefield under a player's control.
  const raise = (game: G, id: string | null | undefined, ctrl: number, options: any = {}) => {
    const card = game.gyCard(id);
    return card && game.take(card) ? game.enter(card, ctrl, options) : undefined;
  };
  const damage = (n: number | ((game: G, ctx: Ctx) => number), slot = 0) =>
    fn((game, ctx) => game.exec({ op: 'damage', t: slot, n: typeof n === 'number' ? n : n(game, ctx) }, ctx));

  // The Mercenary token several cards make; its ability is worded by the first card that makes one.
  const mercenary = (cardDef: CardDef, n: number | string = 1): Effect => {
    if (!TOKENS.Mercenary) {
      const text = cardDef.text.match(/Mercenary creature tokens? with "([^"]+)"/)![1];
      const token =
        TOKENS[
          namedToken('Mercenary', {
            types: ['creature'],
            subtypes: ['Mercenary'],
            colors: ['R'],
            power: 1,
            toughness: 1,
            typeLine: 'Token Creature — Mercenary',
            text,
          })
        ];
      ability(token, text, { tap: true }, scripted(after(text).split('. ')[0]), { sorcery: true });
    }
    return { op: 'token', token: 'Mercenary', n };
  };
  // A triggered ability worded by the card's line with this snippet.
  const when = (
    cardDef: CardDef,
    on: string,
    has: string | RegExp,
    targets: TargetSpec[],
    effects: Effect[],
    test?: (game: G, self: any, event: any) => boolean,
    once = false,
  ) => trig(cardDef, on, makeMode(rest(row(cardDef, has)), targets, ...effects), { when: test, once });

  // Plot and saddle, read from the card's own line.
  const plotted = (cardDef: CardDef) => withPlot(cardDef, row(cardDef, /^Plot /).slice(5));
  const mount = (cardDef: CardDef, first?: (game: G, self: any) => void) =>
    withSaddle(cardDef, Number(row(cardDef, /^Saddle /).slice(7)), first);
  // "Whenever this attacks while saddled": the Mount's saddle ability and that trigger.
  // Whether the Mount whose trigger this is was saddled, as it last existed if it has left (CR 608.2h): the event
  // holds the permanent, which keeps its saddled mark once gone.
  const wasSaddled = (game: G, ctx: Ctx) => {
    const ridden = game.perm(ctx.source) ?? (ctx.ev?.perm?.id === ctx.source ? ctx.ev.perm : undefined);
    return !!ridden && isSaddled(game, ridden);
  };
  const ride = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
    mount(cardDef);
    when(
      cardDef,
      'attacks',
      'while saddled',
      targets,
      effects,
      (game, self, event) => event.perm === self && isSaddled(game, self),
    );
  };
  // A spree card. Each printed mode is scripted from its own words unless `build` supplies it.
  const spreeCard = (
    name: string,
    build: (text: string, i: number) => Mode | undefined = () => undefined,
    distinct: number[] = [],
  ) =>
    defineCard(name, cardDef => {
      const parts = clean(cardDef)
        .split('\n')
        .filter(line => line.startsWith('+ '))
        .map((line, i) => {
          const [cost, text] = line.slice(2).split(' — ');
          return { cost, mode: build(text, i) ?? scripted(text), distinct: distinct.includes(i) };
        });
      withSpree(cardDef, parts);
    });
  const self = (apply: (game: G, permanent: any, ctx: Ctx) => void) =>
    fn((game, ctx) => {
      const permanent = game.perm(ctx.source);
      if (permanent) {
        apply(game, permanent, ctx);
      }
    });

  // ------------------------------------------------------------------ white

  defineCard('Armored Armadillo', cardDef => {
    const line = row(cardDef, '+X/+0');
    ability(
      cardDef,
      line,
      { mana: '{3}{W}' },
      makeMode(
        after(line),
        [],
        self((game, permanent) => eot(permanent, { p: game.toughness(permanent) })),
      ),
    );
  });
  defineCard('Bounding Felidar', cardDef =>
    ride(
      cardDef,
      [],
      fn((game, ctx) => {
        const others = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.id !== ctx.source);
        for (const permanent of others) {
          game.putCounters(permanent, '+1/+1', 1);
        }
        game.life(ctx.ctrl, others.length);
      }),
    ),
  );
  defineCard('Bridled Bighorn', cardDef => ride(cardDef, [], tokenFx(rest(row(cardDef, 'while saddled')))));
  defineCard('Dust Animus', cardDef => {
    plotted(cardDef);
    // The lifelink counter gives lifelink while it is there (the keywordCounters mechanic).
    hooks(cardDef).entering = (game, permanent) => {
      if (mine(game, permanent.ctrl, land => game.hasType(land, 'land') && !land.tapped).length < 5) {
        return;
      }
      game.putCounters(permanent, '+1/+1', 2);
      game.putCounters(permanent, 'lifelink', 1);
    };
  });
  spreeCard('Final Showdown', (text, i) => {
    if (i === 0) {
      return makeMode(
        text,
        [],
        fn(game => {
          for (const permanent of game.battlefield) {
            if (game.isCreature(permanent)) {
              eot(permanent, { blank: true });
            }
          }
        }),
      );
    }
    if (i === 1) {
      return makeMode(
        text,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose a creature you control.',
            creatures(game, ctx.ctrl),
            1,
            1,
            ([permanent]: any[]) => permanent && eot(permanent, { kws: ['indestructible'] }),
          ),
        ),
      );
    }
    // Destroyed at the same time (CR 701.8).
    return makeMode(
      text,
      [],
      fn(game => game.destroyAll(game.battlefield.filter((each: any) => game.isCreature(each)))),
    );
  });
  defineCard('Frontier Seeker', cardDef =>
    when(
      cardDef,
      'etb',
      'top five',
      [],
      [
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            5,
            found =>
              (found.types.includes('creature') && found.subtypes.includes('Mount')) ||
              found.subtypes.includes('Plains'),
          ),
        ),
      ],
    ),
  );
  spreeCard('Getaway Glamer', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [battlefield('nontoken creature')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              blink(game, permanent, ctx);
            }
          }),
        )
      : makeMode(
          text,
          [battlefield('creature')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (!permanent) {
              return;
            }
            const power = game.power(permanent);
            const greater = game.battlefield.some(
              (other: any) => other !== permanent && game.isCreature(other) && game.power(other) > power,
            );
            if (!greater) {
              game.destroy(permanent);
            }
          }),
        ),
  );
  defineCard('Holy Cow', cardDef => when(cardDef, 'etb', 'enters', [], [{ op: 'life', n: 2 }, scryFx(1)]));
  defineCard('Lassoed by the Law', cardDef => when(cardDef, 'etb', 'Mercenary', [], [mercenary(cardDef)]));
  defineCard('Mystical Tether', cardDef => {
    // Paying {2} more rides on the engine's kicker: the card may be cast at any time, and a cast outside its
    // controller's own main phase is legal only when the extra {2} was paid.
    const line = row(cardDef, 'as though it had flash');
    Object.assign(cardDef, {
      kicker: { mana: { generic: 2, pips: [] }, text: `{2} (${line})` },
      keywords: [...cardDef.keywords, 'flash'],
    });
    hooks(cardDef).check = (game, playerIndex, choice) =>
      choice.kicked || game.sorceryTime(playerIndex) ? null : `${cardDef.name}: ${line}`;
  });
  defineCard('Nurturing Pixie', cardDef =>
    when(
      cardDef,
      'etb',
      'enters',
      [
        pickOf(
          'a non-Faerie, nonland permanent you control',
          (game, permanent, ctrl) =>
            permanent.ctrl === ctrl && !game.hasType(permanent, 'land') && !sub(game, permanent, 'Faerie'),
          true,
        ),
      ],
      [
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'hand');
          const pixie = game.perm(ctx.source);
          if (pixie) {
            game.putCounters(pixie, '+1/+1', 1);
          }
        }),
      ],
    ),
  );
  spreeCard('One Last Job', (text, i) => {
    if (i === 0) {
      return makeMode(
        text,
        [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
        fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl)),
      );
    }
    if (i === 1) {
      return makeMode(
        text,
        [
          graveyardTarget('a Mount or Vehicle card in your graveyard', found =>
            found.subtypes.some(type => type === 'Mount' || type === 'Vehicle'),
          ),
        ],
        fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl)),
      );
    }
    return makeMode(
      text,
      [
        graveyardTarget('an Aura or Equipment card in your graveyard', found =>
          found.subtypes.some(type => type === 'Aura' || type === 'Equipment'),
        ),
      ],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card) {
          return;
        }
        const found = def(card.name);
        const aura = found.subtypes.includes('Aura');
        // An Aura needs a creature it could enchant; an Equipment with no creature to hold it returns unattached.
        const hosts = creatures(game, ctx.ctrl).filter(
          (permanent: any) => !aura || game.matches({ ...found.enchant, ctrl: undefined }, permanent, ctx.ctrl),
        );
        if (aura && !hosts.length) {
          return;
        }
        game.pickPerms(ctx.ctrl, `Choose a creature you control for ${card.name}.`, hosts, 1, 1, ([host]: any[]) => {
          const permanent = raise(game, card.id, ctx.ctrl, { attachTo: host?.id });
          if (permanent && host) {
            game.attach(permanent, host, true);
          }
        });
      }),
    );
  });
  defineCard('Prosperity Tycoon', cardDef => {
    when(cardDef, 'etb', 'Mercenary', [], [mercenary(cardDef)]);
    const line = row(cardDef, 'Sacrifice a token');
    ability(
      cardDef,
      line,
      { mana: '{2}', extra: sacOne('a token', (_game, permanent) => permanent.token) },
      makeMode(
        after(line),
        [],
        self((game, permanent) => {
          eot(permanent, { kws: ['indestructible'] });
          game.tap(permanent);
        }),
      ),
    );
  });
  spreeCard('Requisition Raid', (text, i) =>
    i === 2
      ? makeMode(
          text,
          [PLAYER],
          fn((game, ctx) => {
            if (!ctx.targets[0]) {
              return;
            }
            for (const permanent of creatures(game, playerAt(ctx))) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }),
        )
      : undefined,
  );
  spreeCard('Rustler Rampage', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [PLAYER],
          fn((game, ctx) => {
            if (!ctx.targets[0]) {
              return;
            }
            for (const permanent of creatures(game, playerAt(ctx))) {
              game.untap(permanent);
            }
          }),
        )
      : makeMode(text, [battlefield('creature')], { op: 'pump', t: 0, p: 0, tt: 0, kws: ['double strike'] }),
  );
  defineCard('Shepherd of the Clouds', cardDef =>
    when(
      cardDef,
      'etb',
      'enters',
      [
        graveyardTarget(
          'a permanent card with mana value 3 or less in your graveyard',
          found => isPermanent(found) && found.mv <= 3,
        ),
      ],
      [
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          if (controls(game, ctx.ctrl, 'Mount')) {
            raise(game, card.id, ctx.ctrl);
          } else {
            game.move(card, 'hand');
          }
        }),
      ],
    ),
  );
  defineCard('Sheriff of Safe Passage', cardDef => {
    plotted(cardDef);
    hooks(cardDef).entering = (game, permanent) =>
      game.putCounters(permanent, '+1/+1', creatures(game, permanent.ctrl).length);
  });
  defineCard('Stagecoach Security', cardDef => {
    plotted(cardDef);
    when(cardDef, 'etb', 'enters', [], [{ op: 'pump', team: true, p: 1, tt: 1, kws: ['vigilance'] }]);
  });
  defineCard('Steer Clear', cardDef => {
    // Whether its controller had a Mount is noted as the spell is cast.
    hooks(cardDef).onCast = (game, item) => Object.assign(item, { mount: controls(game, item.ctrl, 'Mount') });
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('attacking or blocking creature')],
        damage((_game, ctx) => (ctx.item?.mount ? 4 : 2)),
      ),
    );
  });
  defineCard('Sterling Keykeeper', cardDef => {
    const line = row(cardDef, 'non-Mount');
    ability(
      cardDef,
      line,
      { mana: '{2}', tap: true },
      makeMode(
        after(line),
        [
          pickOf(
            'a non-Mount creature',
            (game, permanent) => game.isCreature(permanent) && !sub(game, permanent, 'Mount'),
          ),
        ],
        { op: 'tap', t: 0 },
      ),
    );
  });
  defineCard('Thunder Lasso', cardDef => {
    when(cardDef, 'etb', 'enters', [battlefield('creature you control')], [{ op: 'attach', t: 0 }]);
    when(cardDef, 'equippedAttacks', 'attacks', [battlefield('creature an opponent controls')], [{ op: 'tap', t: 0 }]);
  });
  defineCard('Trained Arynx', cardDef =>
    ride(
      cardDef,
      [],
      self((_game, permanent) => eot(permanent, { kws: ['first strike'] })),
      scryFx(1),
    ),
  );
  defineCard('Vengeful Townsfolk', cardDef =>
    when(
      cardDef,
      'otherCreatureDies',
      'one or more',
      [],
      [{ op: 'counters', n: 1, t: 'self' }],
      (game, permanent, event) =>
        event.perm !== permanent &&
        event.perm.ctrl === permanent.ctrl &&
        !waiting(game, permanent, 'otherCreatureDies'),
    ),
  );
  defineCard('Wanted Griffin', cardDef => when(cardDef, 'dies', 'dies', [], [mercenary(cardDef)]));
  // ------------------------------------------------------------------ blue

  const OUTLAWS = ['Assassin', 'Mercenary', 'Pirate', 'Rogue', 'Warlock'];
  const outlawDef = (found: CardDef) => found.subtypes.some(type => OUTLAWS.includes(type));
  const outlaw = (game: G, permanent: any) => sub(game, permanent, ...OUTLAWS);
  const hasOutlaw = (game: G, playerIndex: number) => mine(game, playerIndex, each => outlaw(game, each)).length > 0;
  const spellCard = (found: CardDef) => found.types.includes('instant') || found.types.includes('sorcery');
  const spellsCast = (game: G, playerIndex: number): number => game.players[playerIndex].stats.spells ?? 0;
  const secondSpell = (game: G, permanent: any, event: any) =>
    event.player === permanent.ctrl && spellsCast(game, event.player) === 2;
  const deals = (_game: G, permanent: any, event: any) => event.perm === permanent;
  const unblockable = (permanent: any) => eot(permanent, { kws: ["can't be blocked"] });
  // Gives a card in a graveyard flashback until end of turn.
  const flashbackGrant = (game: G, ctx: Ctx, free = false) => {
    const card = game.gyCard(ctx.targets[0]);
    if (!card) {
      return;
    }
    game.grant(card, {
      by: ctx.ctrl,
      zone: 'graveyard',
      cost: free ? { generic: 0, pips: [] } : def(card.name).cost,
      exile: true,
      spellOnly: true,
      until: game.turn,
    });
    game.event(`${card.name} gains flashback until end of turn.`);
  };
  const spellInYard = () => graveyardTarget('an instant or sorcery card in your graveyard', spellCard);
  const theirCreature = () => battlefield('creature an opponent controls');

  defineCard("Archmage's Newt", cardDef => {
    mount(cardDef);
    when(
      cardDef,
      'combatDamage',
      'combat damage',
      [spellInYard()],
      [fn((game, ctx) => flashbackGrant(game, ctx, wasSaddled(game, ctx)))],
      deals,
    );
  });
  defineCard("Djinn of Fool's Fall", plotted);
  defineCard('Double Down', cardDef =>
    when(
      cardDef,
      'cast',
      'outlaw spell',
      [],
      [
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            game.copySpell(ctx.ev.item, ctx.ctrl);
          }
        }),
      ],
      (_game, permanent, event) => event.player === permanent.ctrl && outlawDef(event.d),
    ),
  );
  defineCard('Failed Fording', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('nonland permanent')],
        { op: 'bounce', t: 0 },
        fn((game, ctx) => {
          if (controls(game, ctx.ctrl, 'Desert')) {
            game.exec({ op: 'surveil', n: 1 }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Fleeting Reflection', cardDef => {
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      choice.targets[1] && choice.targets[0] === choice.targets[1]
        ? 'The second target must be another creature.'
        : null;
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['hexproof'] });
          game.untap(permanent);
          const other = game.perm(ctx.targets[1]);
          if (other) {
            game.becomeCopy(permanent, other, { until: endOfTurn(game) });
          }
        }),
      ),
    );
  });
  defineCard('Geyser Drake', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && game.active !== playerIndex ? -1 : 0;
  });
  spreeCard('Jailbreak Scheme', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [battlefield('creature')],
          { op: 'counters', n: 1, t: 0 },
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              unblockable(permanent);
            }
          }),
        )
      : makeMode(
          text,
          [battlefield('artifact or creature')],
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
              ([where]: string[]) => game.leave(permanent, where),
            );
          }),
        ),
  );
  defineCard('The Key to the Vault', cardDef =>
    when(
      cardDef,
      'combatDamage',
      'combat damage',
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, ctx.ev.n);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may exile a nonland card from among them; the rest go on the bottom of your library in a random order.`,
            top.filter((card: any) => !def(card.name).types.includes('land')),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                top.splice(top.indexOf(card), 1);
                player.exile.push(card);
                game.event(`${player.name} exiles ${card.name}.`);
              }
              game.bottomRandom(ctx.ctrl, top);
              if (!card) {
                return;
              }
              game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () =>
                game.castFree(ctx.ctrl, card),
              );
            },
          );
        }),
      ],
      (_game, permanent, event) => permanent.attached === event.perm.id,
    ),
  );
  defineCard('Loan Shark', cardDef => {
    plotted(cardDef);
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          if (spellsCast(game, ctx.ctrl) >= 2) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ],
      (game, permanent, event) => event.perm === permanent && spellsCast(game, permanent.ctrl) >= 2,
    );
  });
  defineCard('Outlaw Stitcher', cardDef => {
    plotted(cardDef);
    const line = row(cardDef, 'enters');
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          const { token } = tokenFx(rest(line).split(', then ')[0]);
          // The counters go on once the token has entered, which may wait on a question about token replacements.
          game.createTokens(ctx.ctrl, [{ name: token, n: 1 }], (made: any[]) => {
            for (const each of made) {
              game.putCounters(each, '+1/+1', 2 * Math.max(0, spellsCast(game, ctx.ctrl) - 1));
            }
          });
        }),
      ],
    );
  });
  spreeCard('Phantom Interference');
  defineCard('Plan the Heist', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'draw'),
        [],
        fn((game, ctx) => {
          if (!game.players[ctx.ctrl].hand.length) {
            game.exec({ op: 'surveil', n: 3 }, ctx);
          }
        }),
        { op: 'draw', n: 3 },
      ),
    );
  });
  defineCard('Razzle-Dazzler', cardDef =>
    when(
      cardDef,
      'cast',
      'second spell',
      [],
      [{ op: 'counters', n: 1, t: 'self' }, self((_game, permanent) => unblockable(permanent))],
      secondSpell,
    ),
  );
  defineCard('Shackle Slinger', cardDef =>
    when(
      cardDef,
      'cast',
      'second spell',
      [theirCreature()],
      [
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.exec({ op: permanent.tapped ? 'stun' : 'tap', t: 0 }, ctx);
          }
        }),
      ],
      secondSpell,
    ),
  );
  spreeCard(
    'Shifting Grift',
    (text, i) => {
      const what = ['creature', 'artifact', 'enchantment'][i];
      return makeMode(
        text,
        [battlefield(what), battlefield(what)],
        fn((game, ctx) => {
          const [first, second] = [game.perm(ctx.targets[0]), game.perm(ctx.targets[1])];
          // CR 701.10b: an exchange happens only if both halves can.
          if (!first || !second || first.ctrl === second.ctrl) {
            return;
          }
          const [mineNow, theirsNow] = [first.ctrl, second.ctrl];
          game.gainControl(first, theirsNow);
          game.gainControl(second, mineNow);
        }),
      );
    },
    [0, 1, 2],
  );
  defineCard('Slickshot Lockpicker', cardDef => {
    plotted(cardDef);
    when(cardDef, 'etb', 'enters', [spellInYard()], [fn((game, ctx) => flashbackGrant(game, ctx))]);
  });
  defineCard('Spring Splasher', cardDef =>
    when(cardDef, 'attacks', 'attacks', [theirCreature()], [{ op: 'pump', t: 0, p: -3, tt: 0, kws: [] }]),
  );
  defineCard('Step Between Worlds', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'shuffle'),
        [],
        fn((game, ctx) => {
          Object.assign(ctx.item, { exileAfter: true });
          // Both players decide and shuffle before anyone draws.
          const draws: number[] = [];
          const ask = (playerIndex: number, next: () => void) =>
            game.may(
              playerIndex,
              'Shuffle your hand and graveyard into your library, then draw seven cards?',
              () => {
                draws.push(playerIndex);
                next();
              },
              next,
            );
          ask(ctx.ctrl, () =>
            ask(1 - ctx.ctrl, () => {
              for (const playerIndex of draws) {
                const player = game.players[playerIndex];
                player.library.push(...player.hand.splice(0), ...player.graveyard.splice(0));
                game.shuffle(player.library);
                game.event(`${player.name} shuffles their hand and graveyard into their library.`);
              }
              for (const playerIndex of draws) {
                game.draw(playerIndex, 7);
              }
            }),
          );
        }),
      ),
    );
  });
  defineCard('Stoic Sphinx', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent === source && !spellsCast(game, source.ctrl) ? { kws: ['hexproof'] } : undefined;
  });
  defineCard('Stop Cold', cardDef => {
    when(cardDef, 'etb', 'enters', [], [{ op: 'tap', t: 'attached' }]);
    cardDef.flags = [...(cardDef.flags ?? []), 'freeze'];
    // The enchanted permanent has no abilities for as long as this Aura stays on it.
    // ponytail: as with blankAura, the loss follows the Aura's first host; nothing in the pool moves an Aura yet.
    hooks(cardDef).entering = (game, aura) => {
      const host = game.perm(aura.attached);
      if (host) {
        blankWhile(host, aura);
      }
    };
  });
  defineCard('Take the Fall', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replaceAll('\n', ' '),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: hasOutlaw(game, ctx.ctrl) ? -4 : -1 });
          }
        }),
        { op: 'draw', n: 1 },
      ),
    ),
  );
  spreeCard('Three Steps Ahead', (text, i) => {
    if (i === 1) {
      return makeMode(
        text,
        [battlefield('artifact or creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.copyToken(permanent, ctx.ctrl);
          }
        }),
      );
    }
    return i === 2 ? makeMode(text, [], { op: 'draw', n: 2 }, { op: 'discard', n: 1 }) : undefined;
  });
  defineCard('Visage Bandit', cardDef => {
    plotted(cardDef);
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickPerms(
        ctrl,
        `You may have ${cardDef.name} enter as a copy of a creature you control.`,
        creatures(game, ctrl),
        0,
        1,
        // The added types are an exception of the copy, so a copy of the Bandit has them too (CR 707.9b).
        ([copied]: any[]) => enter(copied ? { copyOf: copied, except: { add: ['Shapeshifter', 'Rogue'] } } : {}),
      );
  });
  // ------------------------------------------------------------------ black

  const died = (game: G, playerIndex: number) => (game.players[playerIndex].stats.died ?? 0) > 0;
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
  const treasure = (game: G, ctx: Ctx, n = 1, extra: any = {}) =>
    game.exec({ op: 'token', token: 'Treasure', n, ...extra }, ctx);
  // "Any number of target players" in a two-player game: yourself, the opponent, both or neither.
  const anyPlayers = (): TargetSpec[] => [
    { zone: 'player', optional: true, desc: 'yourself', pick: (_game: G, ctrl: number) => [`P${ctrl}`] },
    { zone: 'opp', optional: true },
  ];
  const chosenPlayers = (ctx: Ctx) => ctx.targets.filter(Boolean).map((id: string) => Number(id.slice(1)));
  // A reflexive trigger ("when you do"): it goes on the stack, and takes its targets, after the action happened.
  const reflexive = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        trig: { on: 'reflexive', modes: [mode] },
        kws: ctx.kws,
        ev: ctx.ev,
      },
      game.perm(ctx.source),
    );
  // A sacrifice the engine counts as one: "can't be sacrificed" stops it, and "whenever you sacrifice" hears it.
  // Returns whether it was sacrificed.
  const sacrifice = (game: G, permanent: any): boolean => {
    if (game.canSacrifice(permanent)) {
      game.event(`${game.pname(permanent.ctrl)} sacrifices ${game.label(permanent)}.`);
    }
    return game.sacrifice(permanent);
  };

  defineCard('Binding Negotiation', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const opp = playerAt(ctx);
          const them = game.players[opp];
          game.event(`${them.name} reveals their hand: ${names(them.hand)}.`);
          game.pickCards(
            ctx.ctrl,
            `${them.name}'s hand: ${names(them.hand)}. You may choose a nonland card for them to discard.`,
            them.hand.filter((card: any) => !def(card.name).types.includes('land')),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.discardCards(opp, [card]);
                return;
              }
              game.pickCards(
                ctx.ctrl,
                `You may put a face-up exiled card ${them.name} owns into their graveyard.`,
                them.exile.filter((exiled: any) => !game.hidden.has(exiled)),
                0,
                1,
                ([exiled]: any[]) => exiled && game.move(exiled, 'graveyard'),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Blacksnag Buzzard', cardDef => {
    plotted(cardDef);
    hooks(cardDef).entering = (game, permanent) => {
      if (died(game, permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
  });
  defineCard('Boneyard Desecrator', cardDef => {
    const line = row(cardDef, 'Sacrifice another creature');
    ability(
      cardDef,
      line,
      {
        mana: '{1}{B}',
        extra: sacOne('another creature', (game, other, permanent) => other !== permanent && game.isCreature(other)),
      },
      makeMode(
        after(line),
        [],
        { op: 'counters', n: 1, t: 'self' },
        fn((game, ctx) => {
          if (ctx.paid?.subtypes?.some((type: string) => OUTLAWS.includes(type))) {
            treasure(game, ctx);
          }
        }),
      ),
    );
  });
  defineCard('Caustic Bronco', cardDef => {
    mount(cardDef);
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const card = player.library.shift();
          if (!card) {
            return;
          }
          player.hand.push(card);
          game.event(`${player.name} reveals ${card.name} and puts it into their hand.`);
          game.life(wasSaddled(game, ctx) ? 1 - ctx.ctrl : ctx.ctrl, -def(card.name).mv);
        }),
      ],
    );
  });
  defineCard('Consuming Ashes', cardDef =>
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
          const small = game.defOf(permanent).mv <= 3;
          game.leave(permanent, 'exile');
          if (small) {
            game.exec({ op: 'surveil', n: 2 }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Corrupted Conviction', cardDef => {
    Object.assign(cardDef, { addSac: { types: ['creature'] } });
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), [], { op: 'draw', n: 2 }));
  });
  defineCard("Desert's Due", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const less = -2 - mine(game, ctx.ctrl, each => sub(game, each, 'Desert')).length;
          if (permanent) {
            eot(permanent, { p: less, t: less });
          }
        }),
      ),
    ),
  );
  defineCard('Desperate Bloodseeker', cardDef =>
    when(cardDef, 'etb', 'enters', [PLAYER], [fn((game, ctx) => ctx.targets[0] && mill(game, playerAt(ctx), 2))]),
  );
  defineCard('Hollow Marauder', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.players[playerIndex].graveyard.filter((card: any) => def(card.name).types.includes('creature')).length;
    when(
      cardDef,
      'etb',
      'enters',
      [{ zone: 'opp', optional: true }],
      [
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const opp = playerAt(ctx);
          const { hand } = game.players[opp];
          if (!hand.length) {
            game.draw(ctx.ctrl, 1);
            return;
          }
          game.pickCards(opp, 'Discard a card.', hand, 1, 1, ([card]: any[]) => {
            game.discardCards(opp, [card]);
            if (def(card.name).mv < 4) {
              game.draw(ctx.ctrl, 1);
            }
          });
        }),
      ],
    );
  });
  spreeCard('Insatiable Avarice', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [],
          // The card goes on top after the shuffle.
          fn((game, ctx) => {
            let found: any;
            search(
              game,
              ctx.ctrl,
              'a card',
              () => true,
              card => {
                found = card;
              },
              1,
              () => found && game.players[ctx.ctrl].library.unshift(found),
            );
          }),
        )
      : makeMode(text, [PLAYER], { op: 'draw', n: 3, t: 0 }, { op: 'life', n: -3, t: 0 }),
  );
  spreeCard('Lively Dirge', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [],
          fn((game, ctx) =>
            searchRevealed(
              game,
              ctx.ctrl,
              'a card',
              () => true,
              card => game.bury(card),
            ),
          ),
        )
      : makeMode(
          text,
          [],
          fn((game, ctx) => {
            // Both cards are chosen first and then return together.
            const take = (left: number, more: number, chosen: any[]) => {
              const cards = game.players[ctx.ctrl].graveyard.filter((card: any) => {
                const found = def(card.name);
                return !chosen.includes(card) && found.types.includes('creature') && found.mv <= left;
              });
              game.pickCards(
                ctx.ctrl,
                `Return a creature card with mana value ${left} or less from your graveyard to the battlefield, or choose none.`,
                cards,
                0,
                1,
                ([card]: any[]) => {
                  if (card && more > 1) {
                    take(left - def(card.name).mv, more - 1, [...chosen, card]);
                    return;
                  }
                  for (const each of card ? [...chosen, card] : chosen) {
                    raise(game, each.id, ctx.ctrl);
                  }
                },
              );
            };
            take(4, 2, []);
          }),
        ),
  );
  defineCard("Mourner's Surprise", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'), true, true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
        mercenary(cardDef),
      ),
    ),
  );
  defineCard('Neutralize the Guards', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          for (const permanent of creatures(game, playerAt(ctx))) {
            eot(permanent, { p: -1, t: -1 });
          }
        }),
        { op: 'surveil', n: 2 },
      ),
    ),
  );
  defineCard('Nezumi Linkbreaker', cardDef => when(cardDef, 'dies', 'dies', [], [mercenary(cardDef)]));
  defineCard('Pitiless Carnage', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Sacrifice'),
        [],
        fn((game, ctx) => {
          const all = mine(game, ctx.ctrl);
          game.choose(
            ctx.ctrl,
            'Sacrifice any number of permanents you control. You draw that many cards.',
            all.map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
            0,
            all.length,
            (ids: string[]) => {
              // "That many" is the number actually sacrificed; one that can't be sacrificed draws nothing.
              const gone = ids.filter(id => sacrifice(game, game.perm(id))).length;
              game.draw(ctx.ctrl, gone);
            },
          );
        }),
      ),
    );
  });
  defineCard('Rakish Crew', cardDef => {
    when(cardDef, 'etb', 'enters', [], [mercenary(cardDef)]);
    when(
      cardDef,
      'creatureDies',
      'outlaw you control dies',
      [],
      [
        { op: 'life', n: -1, each: 'opp' },
        { op: 'life', n: 1 },
      ],
      (game, permanent, event) => event.perm.ctrl === permanent.ctrl && outlaw(game, event.perm),
    );
  });
  defineCard('Rictus Robber', cardDef => {
    plotted(cardDef);
    const line = row(cardDef, 'enters');
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          if (died(game, ctx.ctrl)) {
            game.exec(tokenFx(line.slice(line.indexOf('create'))), ctx);
          }
        }),
      ],
      (game, permanent, event) => event.perm === permanent && died(game, permanent.ctrl),
    );
  });
  defineCard('Rooftop Assassin', cardDef =>
    when(
      cardDef,
      'etb',
      'enters',
      [
        pickOf(
          'a creature an opponent controls that was dealt damage this turn',
          // Marked damage is not the same: wither deals it as counters, and regeneration removes it.
          (game, permanent, ctrl) =>
            permanent.ctrl !== ctrl &&
            game.isCreature(permanent) &&
            game.turnLog.damage.some((record: any) => record.perm === permanent.id),
        ),
      ],
      [{ op: 'destroy', t: 0 }],
    ),
  );
  spreeCard('Rush of Dread', (text, i) =>
    makeMode(
      text,
      [{ zone: 'opp' }],
      fn((game, ctx) => {
        if (!ctx.targets[0]) {
          return;
        }
        const opp = playerAt(ctx);
        if (i === 0) {
          const theirs = creatures(game, opp);
          const half = Math.ceil(theirs.length / 2);
          // They are sacrificed at the same time, so each sees the others die (see leaveAll).
          game.pickPerms(opp, `Sacrifice ${half} creature(s).`, theirs, half, half, (chosen: any[]) => {
            for (const perm of chosen.filter((permanent: any) => game.canSacrifice(permanent))) {
              game.event(`${game.pname(opp)} sacrifices ${game.label(perm)}.`);
            }
            game.sacrificeAll(chosen);
          });
        } else if (i === 1) {
          game.discard(opp, Math.ceil(game.players[opp].hand.length / 2));
        } else {
          game.life(opp, -Math.ceil(game.players[opp].life / 2));
        }
      }),
    ),
  );
  defineCard('Shoot the Sheriff', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [pickOf('a non-outlaw creature', (game, permanent) => game.isCreature(permanent) && !outlaw(game, permanent))],
        { op: 'destroy', t: 0 },
      ),
    ),
  );
  defineCard('Skulduggery', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), theirCreature()],
        { op: 'pump', t: 0, p: 1, tt: 1, kws: [] },
        { op: 'pump', t: 1, p: -1, tt: -1, kws: [] },
      ),
    ),
  );
  defineCard('Tinybones Joins Up', cardDef => {
    when(cardDef, 'etb', /^When ~ enters/, anyPlayers(), [
      fn((game, ctx) => {
        for (const playerIndex of chosenPlayers(ctx)) {
          game.queue.push(() => game.discard(playerIndex, 1));
        }
      }),
    ]);
    when(
      cardDef,
      'creatureEnters',
      'legendary creature',
      anyPlayers(),
      [
        fn((game, ctx) => {
          for (const playerIndex of chosenPlayers(ctx)) {
            mill(game, playerIndex, 1);
            game.life(playerIndex, -1);
          }
        }),
      ],
      (game, permanent, event) => event.perm.ctrl === permanent.ctrl && game.defOf(event.perm).legendary,
    );
  });
  defineCard('Treasure Dredger', cardDef => {
    const line = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      line,
      {
        mana: '{1}',
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= 1,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -1);
            next();
          },
        },
      },
      makeMode(after(line), [], { op: 'token', token: 'Treasure', n: 1 }),
    );
  });
  spreeCard('Unfortunate Accident', (text, i) =>
    i === 1 ? makeMode(text, [], mercenary(def('Unfortunate Accident'))) : undefined,
  );
  // Its enters ability, with its "when you do" trigger, is compiled from the text; only plot is added here.
  defineCard('Unscrupulous Contractor', plotted);
  // ------------------------------------------------------------------ red

  const toGraveyard = (_game: G, permanent: any, event: any) => event.perm === permanent && event.to === 'graveyard';
  const damageEach = (test: (game: G, permanent: any) => boolean, n: number) =>
    fn((game, ctx) => {
      for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each) && test(game, each))) {
        game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
      }
    });

  defineCard('Brimstone Roundup', cardDef => {
    plotted(cardDef);
    when(cardDef, 'cast', 'second spell', [], [mercenary(cardDef)], secondSpell);
  });
  defineCard('Calamity, Galloping Inferno', cardDef =>
    ride(
      cardDef,
      [],
      fn((game, ctx) => {
        const copy = (again: boolean) => {
          // As it last existed if it has left (CR 608.2h): the event holds the permanent, saddle mark and all.
          const calamity = game.perm(ctx.source) ?? (ctx.ev?.perm?.id === ctx.source ? ctx.ev.perm : undefined);
          const riders = calamity ? saddlers(game, calamity).filter(each => !game.defOf(each).legendary) : [];
          game.pickPerms(
            ctx.ctrl,
            'Choose a nonlegendary creature that saddled it this turn.',
            riders.filter(each => game.isCreature(each)),
            1,
            1,
            ([rider]: any[]) => {
              if (rider) {
                game.copyToken(rider, ctx.ctrl, { tapped: true }, (token: any) => {
                  game.combat?.attackers.push({ id: token.id, blockers: [], blocked: false });
                  game.later(ctx.ctrl, ctx.name, `Sacrifice ${game.label(token)}.`, () => {
                    if (game.here(token)) {
                      sacrifice(game, token);
                    }
                  });
                });
              }
              if (again) {
                copy(false);
              }
            },
          );
        };
        copy(true);
      }),
    ),
  );
  spreeCard('Caught in the Crossfire', (text, i) =>
    makeMode(
      text,
      [],
      damageEach((game, permanent) => outlaw(game, permanent) === (i === 0), 2),
    ),
  );
  defineCard('Cunning Coyote', plotted);
  defineCard('Demonic Ruckus', cardDef => {
    plotted(cardDef);
    when(cardDef, 'leaves', 'graveyard from the battlefield', [], [{ op: 'draw', n: 1 }], toGraveyard);
  });
  spreeCard('Explosive Derailment');
  defineCard('Gila Courser', cardDef => ride(cardDef, [], { op: 'impulse', n: 1 }));
  defineCard('Hell to Pay', cardDef =>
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
          // CR 120.4a: the excess is what was dealt to it past lethal, after prevention and replacement effects.
          const lethal = Math.max(0, game.toughness(permanent) - permanent.damage);
          const before = game.turnLog.damage.length;
          game.exec({ op: 'damage', t: 0, n: ctx.x ?? 0 }, ctx);
          const dealt = game.turnLog.damage
            .slice(before)
            .filter((record: any) => record.perm === permanent.id)
            .reduce((sum: number, record: any) => sum + record.n, 0);
          const excess = Math.max(0, dealt - lethal);
          if (excess) {
            treasure(game, ctx, excess, { tapped: true });
          }
        }),
      ),
    ),
  );
  defineCard('Hellspur Brute', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => mine(game, playerIndex, each => outlaw(game, each)).length;
  });
  defineCard('Hellspur Posse Boss', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent !== source && permanent.ctrl === source.ctrl && outlaw(game, permanent)
        ? { kws: ['haste'] }
        : undefined;
    when(cardDef, 'etb', 'enters', [], [mercenary(cardDef, 2)]);
  });
  defineCard('Highway Robbery', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'draw two'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const landsHeld = mine(game, ctx.ctrl, each => game.hasType(each, 'land') && game.canSacrifice(each));
          const options = [
            ...(player.hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            ...(landsHeld.length ? [{ id: 'sacrifice', label: 'Sacrifice a land' }] : []),
            { id: 'no', label: 'Neither' },
          ];
          game.choose(
            ctx.ctrl,
            'You may discard a card or sacrifice a land. If you do, draw two cards.',
            options,
            1,
            1,
            ([id]: string[]) => {
              if (id === 'discard') {
                game.pickCards(ctx.ctrl, 'Discard a card.', player.hand, 1, 1, (cards: any[]) => {
                  game.discardCards(ctx.ctrl, cards);
                  game.draw(ctx.ctrl, 2);
                });
              } else if (id === 'sacrifice') {
                game.pickPerms(ctx.ctrl, 'Sacrifice a land.', landsHeld, 1, 1, ([land]: any[]) => {
                  if (sacrifice(game, land)) {
                    game.draw(ctx.ctrl, 2);
                  }
                });
              }
            },
          );
        }),
      ),
    );
  });
  defineCard('Irascible Wolverine', cardDef => {
    plotted(cardDef);
    when(cardDef, 'etb', 'enters', [], [{ op: 'impulse', n: 1, until: 'turn' }]);
  });
  defineCard('Iron-Fist Pulverizer', cardDef =>
    when(cardDef, 'cast', 'second spell', [{ zone: 'opp' }], [{ op: 'damage', n: 2, t: 0 }, scryFx(1)], secondSpell),
  );
  defineCard('Longhorn Sharpshooter', cardDef => {
    plotted(cardDef);
    whenPlotted(
      cardDef,
      makeMode(rest(row(cardDef, 'becomes plotted')), [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 }),
    );
  });
  defineCard('Magebane Lizard', cardDef =>
    when(
      cardDef,
      'castNoncreature',
      'noncreature spell',
      [],
      [
        fn((game, ctx) =>
          game.damagePlayer(
            ctx.ev.player,
            game.players[ctx.ev.player].stats.noncreature ?? 0,
            ctx.kws,
            ctx.ctrl,
            game.dealer(ctx),
          ),
        ),
      ],
      () => true,
    ),
  );
  defineCard('Mine Raider', cardDef => {
    const another = (game: G, permanent: any) =>
      mine(game, permanent.ctrl, each => each !== permanent && outlaw(game, each)).length > 0;
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          if (mine(game, ctx.ctrl, each => each.id !== ctx.source && outlaw(game, each)).length) {
            treasure(game, ctx);
          }
        }),
      ],
      (game, permanent, event) => event.perm === permanent && another(game, permanent),
    );
  });
  defineCard("Outlaws' Fury", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        { op: 'pump', team: true, p: 2, tt: 0, kws: [] },
        fn((game, ctx) => {
          if (hasOutlaw(game, ctx.ctrl)) {
            game.exec({ op: 'impulse', n: 1 }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Prickly Pair', cardDef => when(cardDef, 'etb', 'enters', [], [mercenary(cardDef)]));
  defineCard('Quilled Charger', cardDef =>
    ride(
      cardDef,
      [],
      self((_game, permanent) => eot(permanent, { p: 1, t: 2, kws: ['menace'] })),
    ),
  );
  defineCard('Rodeo Pyromancers', cardDef =>
    when(
      cardDef,
      'cast',
      'first spell',
      [],
      scripted(rest(row(cardDef, 'first spell'))).effects,
      (game, permanent, event) => event.player === permanent.ctrl && spellsCast(game, event.player) === 1,
    ),
  );
  defineCard('Scalestorm Summoner', cardDef => {
    const line = row(cardDef, 'attacks');
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) => {
          if (creatures(game, ctx.ctrl).some((each: any) => game.power(each) >= 4)) {
            game.exec(tokenFx(rest(line).split(' if ')[0]), ctx);
          }
        }),
      ],
    );
  });
  defineCard('Slickshot Show-Off', plotted);
  defineCard('Stingerback Terror', cardDef => {
    plotted(cardDef);
    hooks(cardDef).boost = (game, source, permanent) => {
      const less = -game.players[source.ctrl].hand.length;
      return permanent === source ? { p: less, t: less } : undefined;
    };
  });
  defineCard('Thunder Salvo', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        damage((game, ctx) => 1 + spellsCast(game, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Trick Shot', cardDef => {
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      choice.targets[1] && choice.targets[0] === choice.targets[1]
        ? 'The second target must be another creature.'
        : null;
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature'), battlefield('creature token', { optional: true })],
        { op: 'damage', n: 6, t: 0 },
        { op: 'damage', n: 2, t: 1 },
      ),
    );
  });
  // ------------------------------------------------------------------ green

  const ferocious = (game: G, playerIndex: number) =>
    creatures(game, playerIndex).some((each: any) => game.power(each) >= 4);
  const basicOrDesert = (found: CardDef) =>
    (found.types.includes('land') && found.basic) || found.subtypes.includes('Desert');
  const desertCount = (game: G, playerIndex: number) =>
    mine(game, playerIndex, each => sub(game, each, 'Desert')).length;
  // Searches for basic land cards and Desert cards and puts them into the hand or onto the battlefield.
  const fetchLand = (to: 'hand' | 'battlefield' | 'tapped', max = 1, test = basicOrDesert) =>
    fn((game, ctx) =>
      // The ones that put it into the hand reveal it.
      (to === 'hand' ? searchRevealed : search)(
        game,
        ctx.ctrl,
        max > 1 ? 'land cards' : 'a land card',
        test,
        card => {
          if (to === 'hand') {
            game.players[ctx.ctrl].hand.push(card);
          } else {
            game.enter(card, ctx.ctrl, { tapped: to === 'tapped' });
          }
        },
        max,
      ),
    );
  const doubleCounters = (game: G, permanent: any) => {
    const n = permanent.counters['+1/+1'] ?? 0;
    if (n) {
      game.putCounters(permanent, '+1/+1', n);
    }
  };
  const creatureCards = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => def(card.name).types.includes('creature')).length;
  const elemental = (game: G, ctx: Ctx, size: number) =>
    game.exec({ op: 'token', token: tokenName('Elemental', size, size, ['G'], ['Elemental'], false, []), n: 1 }, ctx);
  const allDifferent = (hooked: CardDef) => {
    hooks(hooked).check = (_game, _playerIndex, choice) => {
      const ids = choice.targets.filter(Boolean);
      return new Set(ids).size < ids.length ? 'Each target must be a different object.' : null;
    };
  };

  defineCard('Aloe Alchemist', cardDef => {
    plotted(cardDef);
    whenPlotted(
      cardDef,
      makeMode(rest(row(cardDef, 'becomes plotted')), [battlefield('creature')], {
        op: 'pump',
        t: 0,
        p: 3,
        tt: 2,
        kws: ['trample'],
      }),
    );
  });
  defineCard('Beastbond Outcaster', cardDef => {
    plotted(cardDef);
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          if (ferocious(game, ctx.ctrl)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ],
      (game, permanent, event) => event.perm === permanent && ferocious(game, permanent.ctrl),
    );
  });
  defineCard('Betrayal at the Vault', cardDef => {
    allDifferent(cardDef);
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), battlefield('creature'), battlefield('creature')],
        fn((game, ctx) => {
          const source = game.perm(ctx.targets[0]);
          if (!source) {
            return;
          }
          const power = game.power(source);
          for (const id of ctx.targets.slice(1)) {
            const permanent = game.perm(id);
            if (permanent) {
              hit(game, source, permanent, power);
            }
          }
        }),
      ),
    );
  });
  defineCard('Bristly Bill, Spine Sower', cardDef => {
    const line = row(cardDef, 'Double');
    ability(
      cardDef,
      line,
      { mana: '{3}{G}{G}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            doubleCounters(game, permanent);
          }
        }),
      ),
    );
  });
  defineCard('Cactarantula', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (controls(game, playerIndex, 'Desert') ? 1 : 0);
    const line = row(cardDef, 'becomes the target');
    when(
      cardDef,
      'targeted',
      'becomes the target',
      [],
      [fn((game, ctx) => game.may(ctx.ctrl, rest(line), () => game.draw(ctx.ctrl, 1)))],
      (_game, permanent, event) => event.perm === permanent && event.by !== permanent.ctrl,
    );
  });
  defineCard('Colossal Rattlewurm', cardDef => {
    // It is castable at any time, and outside its controller's main phase only beside a Desert.
    const line = row(cardDef, 'has flash');
    cardDef.keywords = [...cardDef.keywords, 'flash'];
    hooks(cardDef).castable = (game, playerIndex) =>
      game.sorceryTime(playerIndex) || controls(game, playerIndex, 'Desert') ? null : line;
    const unearth = row(cardDef, 'Exile this card from your graveyard');
    zoneAb(
      cardDef,
      'graveyard',
      unearth,
      '{1}{G}',
      'exile',
      makeMode(
        after(unearth),
        [],
        fetchLand('tapped', 1, found => found.subtypes.includes('Desert')),
      ),
    );
  });
  spreeCard('Dance of the Tumbleweeds', (text, i) =>
    i === 0
      ? makeMode(text, [], fetchLand('battlefield'))
      : makeMode(
          text,
          [],
          fn((game, ctx) => elemental(game, ctx, game.lands(ctx.ctrl).length)),
        ),
  );
  defineCard('Drover Grizzly', cardDef => ride(cardDef, [], { op: 'pump', team: true, p: 0, tt: 0, kws: ['trample'] }));
  defineCard('Giant Beaver', cardDef =>
    ride(
      cardDef,
      [
        {
          zone: 'bf',
          desc: 'a creature that saddled it this turn',
          pick: (game: G, _ctrl: number, source?: string) => {
            const beaver = game.perm(source);
            return beaver
              ? saddlers(game, beaver)
                  .filter(each => game.isCreature(each))
                  .map(each => each.id)
              : [];
          },
        },
      ],
      { op: 'counters', n: 1, t: 0 },
    ),
  );
  defineCard('Gold Rush', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature', { optional: true })],
        { op: 'token', token: 'Treasure', n: 1 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = 2 * mine(game, ctx.ctrl, each => sub(game, each, 'Treasure')).length;
          if (permanent) {
            eot(permanent, { p: n, t: n });
          }
        }),
      ),
    ),
  );
  defineCard('Map the Frontier', cardDef => spell(cardDef, makeMode(clean(cardDef), [], fetchLand('tapped', 2))));
  defineCard('Ornery Tumblewagg', cardDef =>
    ride(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          doubleCounters(game, permanent);
        }
      }),
    ),
  );
  defineCard('Outcaster Greenblade', cardDef => {
    when(cardDef, 'etb', 'enters', [], [fetchLand('hand')]);
    hooks(cardDef).boost = (game, source, permanent) => {
      const n = desertCount(game, source.ctrl);
      return permanent === source ? { p: n, t: n } : undefined;
    };
  });
  defineCard('Outcaster Trailblazer', cardDef => {
    plotted(cardDef);
    when(
      cardDef,
      'creatureEnters',
      'power 4 or greater',
      [],
      [{ op: 'draw', n: 1 }],
      (game, permanent, event) =>
        event.perm !== permanent && event.perm.ctrl === permanent.ctrl && game.power(event.perm) >= 4,
    );
  });
  defineCard('Patient Naturalist', cardDef =>
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) => {
          const found = mill(game, ctx.ctrl, 3).filter((card: any) => def(card.name).types.includes('land'));
          if (!found.length) {
            treasure(game, ctx);
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'Put a land card from among the milled cards into your hand.',
            found,
            1,
            1,
            ([card]: any[]) => game.move(card, 'hand'),
          );
        }),
      ],
    ),
  );
  defineCard('Railway Brawler', cardDef => {
    plotted(cardDef);
    when(
      cardDef,
      'creatureEnters',
      'another creature',
      [],
      [
        fn((game, ctx) => {
          const entered = ctx.ev.perm;
          if (game.here(entered) && game.power(entered) > 0) {
            game.putCounters(entered, '+1/+1', game.power(entered));
          }
        }),
      ],
      (_game, permanent, event) => event.perm !== permanent && event.perm.ctrl === permanent.ctrl,
    );
  });
  defineCard('Rambling Possum', cardDef =>
    ride(
      cardDef,
      [],
      self((_game, permanent) => eot(permanent, { p: 1, t: 2 })),
      // The riders can still go back if the Possum has left; the event holds it as it last was (CR 608.2h).
      fn((game, ctx) => {
        const riders = saddlers(game, game.perm(ctx.source) ?? ctx.ev.perm).filter(each => game.isCreature(each));
        game.pickPerms(
          ctx.ctrl,
          "You may return any number of creatures that saddled it this turn to their owner's hand.",
          riders,
          0,
          riders.length,
          (chosen: any[]) => {
            for (const rider of chosen) {
              game.leave(rider, 'hand');
            }
          },
        );
      }),
    ),
  );
  defineCard('Reach for the Sky', cardDef =>
    when(cardDef, 'leaves', 'graveyard from the battlefield', [], [{ op: 'draw', n: 1 }], toGraveyard),
  );
  defineCard('Rise of the Varmints', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Varmint'),
        [],
        fn((game, ctx) =>
          game.exec(
            {
              op: 'token',
              token: tokenName('Varmint', 2, 1, ['G'], ['Varmint'], false, []),
              n: creatureCards(game, ctx.ctrl),
            },
            ctx,
          ),
        ),
      ),
    );
  });
  spreeCard("Smuggler's Surprise", (text, i) => {
    if (i === 0) {
      return makeMode(
        text,
        [],
        fn((game, ctx) => {
          const found = mill(game, ctx.ctrl, 4).filter((card: any) =>
            def(card.name).types.some(type => type === 'creature' || type === 'land'),
          );
          game.pickCards(
            ctx.ctrl,
            'You may put up to two creature and/or land cards from among the milled cards into your hand.',
            found,
            0,
            2,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      );
    }
    if (i === 1) {
      return makeMode(
        text,
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put up to two creature cards from your hand onto the battlefield.',
            game.players[ctx.ctrl].hand.filter((card: any) => def(card.name).types.includes('creature')),
            0,
            2,
            (cards: any[]) => {
              game.enterAll(
                cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })),
              );
            },
          ),
        ),
      );
    }
    return makeMode(
      text,
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          if (game.power(permanent) >= 4) {
            eot(permanent, { kws: ['hexproof', 'indestructible'] });
          }
        }
      }),
    );
  });
  defineCard('Spinewoods Armadillo', cardDef => {
    const line = row(cardDef, 'Discard this card');
    zoneAb(
      cardDef,
      'hand',
      line,
      '{1}{G}',
      'discard',
      makeMode(after(line), [], fetchLand('hand'), { op: 'life', n: 3 }),
    );
  });
  defineCard('Spinewoods Paladin', plotted);
  defineCard('Stubborn Burrowfiend', cardDef => {
    const text = rest(row(cardDef, 'becomes saddled'));
    mount(cardDef, (game, burrowfiend) =>
      game.stackFnLater(
        burrowfiend.ctrl,
        cardDef.name,
        text,
        () => {
          mill(game, burrowfiend.ctrl, 2);
          const n = creatureCards(game, burrowfiend.ctrl);
          if (game.here(burrowfiend)) {
            eot(burrowfiend, { p: n, t: n });
          }
        },
        burrowfiend.id,
      ),
    );
  });
  defineCard('Throw from the Saddle', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          battlefield('creature you control'),
          pickOf(
            "a creature you don't control",
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          if (sub(game, permanent, 'Mount')) {
            game.putCounters(permanent, '+1/+1', 1);
          } else {
            eot(permanent, { p: 1, t: 1 });
          }
          const other = game.perm(ctx.targets[1]);
          if (other) {
            hit(game, permanent, other, game.power(permanent));
          }
        }),
      ),
    ),
  );
  spreeCard('Trash the Town', (text, i) => {
    if (i === 0) {
      return makeMode(text, [battlefield('creature')], { op: 'counters', n: 2, t: 0 });
    }
    if (i === 1) {
      return makeMode(text, [battlefield('creature')], { op: 'pump', t: 0, p: 0, tt: 0, kws: ['trample'] });
    }
    return makeMode(
      text,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.turnTrigs.push({
          on: 'combatDamage',
          ctrl: permanent.ctrl,
          name: game.defOf(permanent).name,
          text: text.match(/"([^"]+)"/)![1],
          test: (event: any) => event.perm === permanent,
          fn: () => game.draw(permanent.ctrl, 2),
        });
      }),
    );
  });
  defineCard('Tumbleweed Rising', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Elemental'),
        [],
        fn((game, ctx) =>
          elemental(game, ctx, Math.max(0, ...creatures(game, ctx.ctrl).map((each: any) => game.power(each)))),
        ),
      ),
    );
  });
  // ------------------------------------------------------------------ multicolour

  const legendaryMine = (game: G, permanent: any, event: any) =>
    event.perm.ctrl === permanent.ctrl && game.isCreature(event.perm) && game.defOf(event.perm).legendary;
  const nextTurnOf = (game: G, playerIndex: number) => game.turn + (game.active === playerIndex ? 2 : 1);

  defineCard('Akul the Unrepentant', cardDef => {
    const line = row(cardDef, 'Sacrifice three other creatures');
    const others = (game: G, akul: any) =>
      creatures(game, akul.ctrl).filter((each: any) => each !== akul && game.canSacrifice(each));
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, akul) => others(game, akul).length >= 3,
          pay: (game, akul, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Sacrifice three other creatures.',
              others(game, akul),
              3,
              3,
              (chosen: any[]) => {
                game.sacrificeAll(chosen);
                next();
              },
            ),
        },
      },
      makeMode(
        after(line).split('. ')[0],
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a creature card from your hand onto the battlefield.',
            game.players[ctx.ctrl].hand.filter((card: any) => def(card.name).types.includes('creature')),
            0,
            1,
            ([card]: any[]) => card && game.take(card) && game.enter(card, ctx.ctrl),
          ),
        ),
      ),
      { sorcery: true, once: true },
    );
  });
  // Their enters abilities, "if you cast it" included, are compiled from the text; writing them here too would make
  // them trigger twice.
  defineCard('Annie Flash, the Veteran', cardDef =>
    when(cardDef, 'tapped', 'becomes tapped', [], [{ op: 'impulse', n: 2, until: 'turn' }]),
  );
  defineCard('Annie Joins Up', cardDef => {
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) && game.defOf(permanent).legendary ? 1 : 0;
  });
  defineCard('Badlands Revival', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'), true, true),
          graveyardTarget('a permanent card in your graveyard', isPermanent, true, true),
        ],
        fn((game, ctx) => {
          raise(game, ctx.targets[0], ctx.ctrl);
          const card = game.gyCard(ctx.targets[1]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      ),
    ),
  );
  defineCard('Baron Bertram Graywater', cardDef => {
    const first = row(cardDef, 'tokens you control enter');
    when(
      cardDef,
      'enters',
      'tokens you control enter',
      [],
      [tokenFx(rest(first).split('. ')[0])],
      (_game, permanent, event) => event.perm.token && event.perm.ctrl === permanent.ctrl,
      true,
    );
    const line = row(cardDef, 'Sacrifice another');
    // In place of the compiled ability, whose cost would sacrifice a permanent that can't be sacrificed.
    cardDef.activated = [];
    ability(
      cardDef,
      line,
      {
        mana: '{1}{B}',
        extra: sacOne(
          'another creature or artifact',
          (game, other, permanent) =>
            other !== permanent && (game.isCreature(other) || game.hasType(other, 'artifact')),
        ),
      },
      makeMode(after(line), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Bruse Tarl, Roving Rancher', cardDef => {
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && sub(game, permanent, 'Ox') ? { kws: ['double strike'] } : undefined;
    const line = row(cardDef, 'enters or attacks');
    const token = tokenFx(`Create ${line.match(/create (an? [^.]+ token)/)![1]}.`);
    for (const on of ['etb', 'attacks']) {
      when(
        cardDef,
        on,
        'enters or attacks',
        [],
        [
          fn((game, ctx) => {
            const player = game.players[ctx.ctrl];
            const card = player.library.shift();
            if (!card) {
              return;
            }
            player.exile.push(card);
            game.event(`${player.name} exiles ${card.name} from the top of their library.`);
            if (def(card.name).types.includes('land')) {
              game.exec(token, ctx);
            } else {
              game.grant(card, { by: ctx.ctrl, zone: 'exile', spellOnly: true, until: nextTurnOf(game, ctx.ctrl) });
            }
          }),
        ],
      );
    }
  });
  defineCard('Cactusfolk Sureshot', cardDef =>
    when(
      cardDef,
      'combat',
      'beginning of combat',
      [],
      [
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source && game.power(permanent) >= 4) {
              eot(permanent, { kws: ['trample', 'haste'] });
            }
          }
        }),
      ],
    ),
  );
  defineCard('Congregation Gryff', cardDef =>
    ride(
      cardDef,
      [],
      self((game, permanent) => {
        const n = mine(game, permanent.ctrl, each => sub(game, each, 'Mount')).length;
        eot(permanent, { p: n, t: n });
      }),
    ),
  );
  defineCard('Form a Posse', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => game.exec({ ...mercenary(cardDef), n: ctx.x ?? 0 }, ctx)),
      ),
    ),
  );
  defineCard('The Gitrog, Ravenous Ride', cardDef => {
    mount(cardDef);
    when(
      cardDef,
      'combatDamage',
      'combat damage',
      [],
      [
        // The Gitrog as it last existed if it has left (CR 608.2h): the event holds it, with who saddled it.
        fn((game, ctx) => {
          const gitrog = game.perm(ctx.source) ?? ctx.ev.perm;
          const riders = saddlers(game, gitrog).filter(each => each.ctrl === ctx.ctrl && game.isCreature(each));
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a creature that saddled it this turn.',
            riders,
            0,
            1,
            ([rider]: any[]) => {
              if (!rider) {
                return;
              }
              const power = Math.max(0, game.power(rider));
              if (!sacrifice(game, rider)) {
                return;
              }
              game.draw(ctx.ctrl, power);
              game.queue.unshift(() =>
                game.pickCards(
                  ctx.ctrl,
                  `You may put up to ${power} land card(s) from your hand onto the battlefield tapped.`,
                  game.players[ctx.ctrl].hand.filter((card: any) => def(card.name).types.includes('land')),
                  0,
                  power,
                  (cards: any[]) => {
                    game.enterAll(
                      cards
                        .filter((card: any) => game.take(card))
                        .map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })),
                    );
                  },
                ),
              );
            },
          );
        }),
      ],
      deals,
    );
  });
  defineCard('Honest Rutstein', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, found) =>
      playerIndex === source.ctrl && found.types.includes('creature') ? -1 : 0;
  });
  defineCard('Jolene, Plundering Pugilist', cardDef => {
    when(
      cardDef,
      'attackAny',
      'you attack',
      [],
      [{ op: 'token', token: 'Treasure', n: 1 }],
      (game, permanent, event) =>
        event.player === permanent.ctrl &&
        !!game.combat?.attackers.some((attack: any) => game.perm(attack.id) && game.power(game.perm(attack.id)) >= 4),
    );
    const line = row(cardDef, 'Sacrifice a Treasure');
    // In place of the compiled ability, whose cost would sacrifice a Treasure that can't be sacrificed.
    cardDef.activated = [];
    ability(
      cardDef,
      line,
      { mana: '{1}{R}', extra: sacOne('a Treasure', (game, other) => sub(game, other, 'Treasure')) },
      makeMode(after(line), [{ zone: 'any' }], { op: 'damage', n: 1, t: 0 }),
    );
  });
  defineCard('Magda, the Hoardmaster', cardDef => {
    // The engine raises `crime` for its controller (CR 700.13); the trigger is limited to once each turn.
    when(
      cardDef,
      'crime',
      'commit a crime',
      [],
      [{ op: 'token', token: 'Treasure', n: 1, tapped: true }],
      undefined,
      true,
    );
    const line = row(cardDef, 'Sacrifice three Treasures');
    const treasures = (game: G, playerIndex: number) =>
      mine(game, playerIndex, other => sub(game, other, 'Treasure') && game.canSacrifice(other));
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, _magda, playerIndex) => treasures(game, playerIndex).length >= 3,
          pay: (game, _magda, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Sacrifice three Treasures.',
              treasures(game, playerIndex),
              3,
              3,
              (chosen: any[]) => {
                game.sacrificeAll(chosen);
                next();
              },
            ),
        },
      },
      makeMode(after(line).split('. ')[0], [], tokenFx(after(line).split('. ')[0])),
      { sorcery: true },
    );
  });
  defineCard('Kellan Joins Up', cardDef => {
    usesPlot(cardDef);
    when(
      cardDef,
      'etb',
      /^When ~ enters/,
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            'You may exile a nonland card with mana value 3 or less from your hand. It becomes plotted.',
            player.hand.filter((card: any) => !def(card.name).types.includes('land') && def(card.name).mv <= 3),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              plotCard(game, card);
            },
          );
        }),
      ],
    );
    when(cardDef, 'creatureEnters', 'legendary creature', [], [{ op: 'counters', team: true, n: 1 }], legendaryMine);
  });
  defineCard('Kraum, Violent Cacophony', cardDef =>
    when(
      cardDef,
      'cast',
      'second spell',
      [],
      [
        { op: 'counters', n: 1, t: 'self' },
        { op: 'draw', n: 1 },
      ],
      secondSpell,
    ),
  );
  defineCard('Make Your Own Luck', cardDef => {
    usesPlot(cardDef);
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may exile a nonland card from among them; it becomes plotted. The rest go to your hand.`,
            top.filter((card: any) => !def(card.name).types.includes('land')),
            0,
            1,
            ([card]: any[]) => {
              player.hand.push(...top.filter((other: any) => other !== card));
              if (!card) {
                return;
              }
              player.exile.push(card);
              plotCard(game, card);
            },
          );
        }),
      ),
    );
  });
  defineCard('Malcolm, the Eyes', cardDef =>
    when(cardDef, 'cast', 'second spell', [], scripted(rest(row(cardDef, 'second spell'))).effects, secondSpell),
  );
  defineCard('Miriam, Herd Whisperer', cardDef => {
    const ridden = (game: G, permanent: any) => sub(game, permanent, 'Mount', 'Vehicle');
    hooks(cardDef).boost = (game, source, permanent) =>
      game.active === source.ctrl && permanent.ctrl === source.ctrl && ridden(game, permanent)
        ? { kws: ['hexproof'] }
        : undefined;
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            game.putCounters(ctx.ev.perm, '+1/+1', 1);
          }
        }),
      ],
      (game, permanent, event) => event.perm.ctrl === permanent.ctrl && ridden(game, event.perm),
    );
  });
  defineCard('Pillage the Bog', cardDef => {
    plotted(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Look at'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 2 * game.lands(ctx.ctrl).length);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Put one of them into your hand.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                player.hand.push(card);
              }
              game.bottomRandom(
                ctx.ctrl,
                top.filter((other: any) => other !== card),
              );
            },
          );
        }),
      ),
    );
  });
  defineCard('Rakdos Joins Up', cardDef => {
    when(
      cardDef,
      'etb',
      /^When ~ enters/,
      [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
      [fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl, { counters: { '+1/+1': 2 } }))],
    );
    when(
      cardDef,
      'creatureDies',
      'legendary creature you control dies',
      [{ zone: 'opp' }],
      [damage((game, ctx) => Math.max(0, game.power(ctx.ev.perm)))],
      legendaryMine,
    );
  });
  defineCard('Seraphic Steed', cardDef => {
    ride(cardDef, [], tokenFx(rest(row(cardDef, 'while saddled'))));
  });
  defineCard('Slick Sequence', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'any' }],
        { op: 'damage', n: 2, t: 0 },
        fn((game, ctx) => {
          // A copy put on the stack was not cast (CR 707.10), so any spell cast this turn is another one.
          if (spellsCast(game, ctx.ctrl) >= (ctx.item?.uncast ? 1 : 2)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Vial Smasher, Gleeful Grenadier', cardDef =>
    when(
      cardDef,
      'enters',
      'another outlaw',
      [{ zone: 'opp' }],
      [{ op: 'damage', n: 1, t: 0 }],
      (game, permanent, event) =>
        event.perm !== permanent && event.perm.ctrl === permanent.ctrl && outlaw(game, event.perm),
    ),
  );
  defineCard('Vraska Joins Up', cardDef => {
    when(
      cardDef,
      'etb',
      /^When ~ enters/,
      [],
      [
        fn((game, ctx) => {
          // The counter itself grants deathtouch (keywordCounters), so it goes when the counter does.
          for (const permanent of creatures(game, ctx.ctrl)) {
            game.putCounters(permanent, 'deathtouch', 1);
          }
        }),
      ],
    );
    when(cardDef, 'combatDamage', 'combat damage', [], [{ op: 'draw', n: 1 }], legendaryMine);
  });
  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Boom Box', cardDef => {
    const line = row(cardDef, 'Destroy');
    ability(
      cardDef,
      line,
      { mana: '{6}', tap: true, sac: true },
      makeMode(
        after(line),
        [
          battlefield('artifact', { optional: true }),
          battlefield('creature', { optional: true }),
          battlefield('land', { optional: true }),
        ],
        // Destroyed at the same time (CR 701.8); one object may be the target of more than one of the words.
        fn((game, ctx) =>
          game.destroyAll([...new Set(ctx.targets.map((id: string | null) => game.perm(id)).filter(Boolean))]),
        ),
      ),
    );
  });
  defineCard('Mobile Homestead', cardDef => {
    withCrew(cardDef, Number(row(cardDef, /^Crew /).slice(5)));
    hooks(cardDef).boost = (game, source, permanent) =>
      permanent === source && controls(game, source.ctrl, 'Mount') ? { kws: ['haste'] } : undefined;
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [card] = player.library;
          if (!card) {
            return;
          }
          if (!def(card.name).types.includes('land')) {
            show(game, ctx.ctrl, `The top card of your library is ${card.name}.`);
            return;
          }
          game.may(
            ctx.ctrl,
            `The top card of your library is ${card.name}. Put it onto the battlefield tapped?`,
            () => {
              if (game.take(card)) {
                game.enter(card, ctx.ctrl, { tapped: true });
              }
            },
          );
        }),
      ],
    );
  });
  defineCard('Silver Deputy', cardDef => {
    const line = row(cardDef, 'enters');
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [
        fn((game, ctx) =>
          game.may(ctx.ctrl, rest(line), () => {
            const found: any[] = [];
            searchRevealed(
              game,
              ctx.ctrl,
              'a basic land card or a Desert card',
              basicOrDesert,
              card => found.push(card),
              1,
              () => game.players[ctx.ctrl].library.unshift(...found),
            );
          }),
        ),
      ],
    );
  });
  defineCard('Tomb Trawler', cardDef => {
    const line = row(cardDef, 'bottom of your library');
    ability(
      cardDef,
      line,
      { mana: '{2}' },
      makeMode(
        after(line),
        [graveyardTarget('a card in your graveyard', () => true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'bottom');
          }
        }),
      ),
    );
  });
  defineCard('Arid Archway', cardDef => {
    when(
      cardDef,
      'etb',
      'return a land',
      [],
      [
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            "Return a land you control to its owner's hand.",
            mine(game, ctx.ctrl, each => game.hasType(each, 'land')),
            1,
            1,
            ([land]: any[]) => {
              if (!land) {
                return;
              }
              const desert = land.id !== ctx.source && sub(game, land, 'Desert');
              game.leave(land, 'hand');
              if (desert) {
                game.exec({ op: 'surveil', n: 1 }, ctx);
              }
            },
          ),
        ),
      ],
    );
  });
  const COLORS = [
    { id: 'W', label: 'White' },
    { id: 'U', label: 'Blue' },
    { id: 'B', label: 'Black' },
    { id: 'R', label: 'Red' },
    { id: 'G', label: 'Green' },
  ];
  defineCard('Mirage Mesa', cardDef => {
    // CR 614.12: the colour is chosen before it enters, however it enters.
    noteAsEnters(cardDef, 'Choose a color.', () => COLORS.map(color => color.id));
    cardDef.entersTapped = true;
    cardDef.mana.push({ colors: ['chosen'] });
  });
  // These lands enter tapped unless their controller has at most two other lands.
  for (const name of [
    'Blooming Marsh',
    'Botanical Sanctum',
    'Concealed Courtyard',
    'Inspiring Vantage',
    'Spirebluff Canal',
  ]) {
    defineCard(name, cardDef => {
      hooks(cardDef).entering = (game, permanent) => {
        if (game.lands(permanent.ctrl).filter((land: any) => land !== permanent).length > 2) {
          Object.assign(permanent, { tapped: true });
        }
      };
    });
  }

  // ------------------------------------------------------------------ The Big Score

  defineCard('Harvester of Misery', cardDef => {
    when(cardDef, 'etb', 'enters', [], [{ op: 'pump', all: true, other: true, p: -2, tt: -2, kws: [] }]);
    const line = row(cardDef, 'Discard this card');
    zoneAb(
      cardDef,
      'hand',
      line,
      '{1}{B}',
      'discard',
      makeMode(after(line), [battlefield('creature')], { op: 'pump', t: 0, p: -2, tt: -2, kws: [] }),
    );
  });
  defineCard('Hostile Investigator', cardDef => {
    const line = row(cardDef, 'one or more players discard');
    when(
      cardDef,
      'discard',
      'one or more players discard',
      [],
      scripted(rest(line).split('. ')[0]).effects,
      (_game, _permanent, event) => event.n > 0,
      true,
    );
  });
  defineCard('Generous Plunderer', cardDef => {
    const [first, second] = rest(row(cardDef, 'upkeep')).split('. ');
    when(
      cardDef,
      'upkeep',
      'upkeep',
      [],
      [
        fn((game, ctx) =>
          game.may(ctx.ctrl, first, () => {
            treasure(game, ctx);
            reflexive(
              game,
              ctx,
              makeMode(
                second,
                [{ zone: 'opp' }],
                fn((inner, innerCtx) => {
                  if (!innerCtx.targets[0]) {
                    return;
                  }
                  const opp = playerAt(innerCtx);
                  inner.createTokens(opp, [{ name: 'Treasure', n: 1, tapped: true }]);
                }),
              ),
            );
          }),
        ),
      ],
    );
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          game.damagePlayer(
            opp,
            mine(game, opp, each => game.hasType(each, 'artifact')).length,
            ctx.kws,
            ctx.ctrl,
            game.dealer(ctx),
          );
        }),
      ],
    );
  });
  defineCard('Molten Duplication', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('artifact or creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.copyToken(permanent, ctx.ctrl, {}, (token: any) => {
            token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: [], add: ['artifact'] }];
            eot(token, { kws: ['haste'] });
            game.later(ctx.ctrl, ctx.name, `Sacrifice ${game.label(token)}.`, () => {
              if (game.here(token)) {
                sacrifice(game, token);
              }
            });
          });
        }),
      ),
    ),
  );
  defineCard('Bristlebud Farmer', cardDef => {
    when(cardDef, 'etb', 'Food tokens', [], [{ op: 'token', token: 'Food', n: 2 }]);
    const line = row(cardDef, 'attacks');
    when(
      cardDef,
      'attacks',
      'attacks',
      [],
      [
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            rest(line),
            mine(game, ctx.ctrl, each => sub(game, each, 'Food') && game.canSacrifice(each)),
            0,
            1,
            ([food]: any[]) => {
              if (!food || !sacrifice(game, food)) {
                return;
              }
              millAndTake(game, ctx.ctrl, 3);
            },
          ),
        ),
      ],
    );
  });
  defineCard('Sandstorm Salvager', cardDef => {
    const line = row(cardDef, 'creature token you control');
    ability(
      cardDef,
      line,
      { mana: '{2}', tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl).filter((each: any) => each.token)) {
            game.putCounters(permanent, '+1/+1', 1);
            eot(permanent, { kws: ['trample'] });
          }
        }),
      ),
    );
  });
  defineCard('Vaultborn Tyrant', cardDef => {
    when(
      cardDef,
      'creatureEnters',
      'power 4 or greater enters',
      [],
      [
        { op: 'life', n: 3 },
        { op: 'draw', n: 1 },
      ],
      (game, permanent, event) =>
        event.perm.ctrl === permanent.ctrl && (event.perm === permanent || game.power(event.perm) >= 4),
    );
    when(
      cardDef,
      'dies',
      'dies',
      [],
      [
        fn((game, ctx) => {
          game.copyToken(ctx.ev.perm, ctx.ctrl, {}, (token: any) => {
            token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: [], add: ['artifact'] }];
          });
        }),
      ],
      (_game, permanent, event) => event.perm === permanent && !permanent.token,
    );
  });
  defineCard('Pest Control', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Destroy'),
        [],
        fn(game => {
          // Destroyed at the same time (CR 701.8), so each sees the others die.
          game.destroyAll(
            game.battlefield.filter((each: any) => !game.hasType(each, 'land') && game.defOf(each).mv <= 1),
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ The Big Score and Breaking News, continued

  // The lines of a card that start with a bullet, without the bullet: the modes of a "choose one" ability.
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
  // The words a card puts in quotation marks, as printed: the ability it gives a token or another permanent.
  const quoted = (cardDef: CardDef) => cardDef.text.match(/"([^"]+)"/)![1];
  const equipped = (game: G, ctx: Ctx) => game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
  const castBy = (_game: G, holder: any, event: any) => event.player === holder.ctrl;
  // The ids of the cards exiled with a permanent, kept by the game under the permanent's id so that an ability of the
  // permanent still finds them after it has left the battlefield.
  const exiledWith = (game: G, id: string): string[] => {
    game.exiledWith ??= {};
    game.exiledWith[id] ??= [];
    return game.exiledWith[id];
  };
  // Sacrifices up to n permanents a player controls that pass the test, the player choosing which when they have more.
  const sacrificeN = (game: G, playerIndex: number, n: number, what: string, test: (permanent: any) => boolean) =>
    game.pickPerms(
      playerIndex,
      `Choose ${n} ${what} to sacrifice.`,
      mine(game, playerIndex, permanent => test(permanent) && game.canSacrifice(permanent)),
      n,
      n,
      (list: any[]) => {
        game.sacrificeAll(list);
      },
    );
  // Copies the spell whose casting triggered the ability, and the copy's controller may choose new targets.
  const copyThatSpell = fn((game, ctx) => {
    const item = ctx.ev?.item;
    if (item && game.stack.includes(item)) {
      game.copySpell(item, ctx.ctrl);
    }
  });
  // Puts a land card that has left its zone onto the battlefield, asking any question it asks as it enters (a colour,
  // paying life to enter untapped), as playing it would.
  const putLand = (game: G, card: any, ctrl: number, tapped = false) => {
    if (!tapped) {
      game.arrive(card, ctrl);
    } else {
      game.enter(card, ctrl, { tapped: true });
    }
  };
  // Adds n mana of one colour the player chooses to their pool.
  const oneColor = (game: G, playerIndex: number, n: number) =>
    game.choose(playerIndex, 'Choose a color.', COLORS, 1, 1, ([color]: string[]) => {
      game.players[playerIndex].pool.push(...Array.from({ length: n }, () => [color]));
      game.event(`${game.pname(playerIndex)} adds ${n} ${color} mana.`);
    });

  defineCard('Oltec Matterweaver', cardDef => {
    const [gnome, copy] = bullets(cardDef);
    trig(
      cardDef,
      'cast',
      [
        scripted(gnome),
        makeMode(
          copy,
          [
            pickOf(
              'an artifact token you control',
              (game, permanent, ctrl) =>
                permanent.ctrl === ctrl && permanent.token && game.hasType(permanent, 'artifact'),
            ),
          ],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              game.copyToken(permanent, ctx.ctrl);
            }
          }),
        ),
      ],
      { when: (game, holder, event) => castBy(game, holder, event) && event.d.types.includes('creature') },
    );
  });
  defineCard('Simulacrum Synthesizer', cardDef => {
    when(cardDef, 'etb', 'scry 2', [], [scryFx(2)]);
    const text = quoted(cardDef);
    const construct = namedToken('Construct 0/0 counting artifacts', {
      name: 'Construct',
      types: ['artifact', 'creature'],
      subtypes: ['Construct'],
      power: 0,
      toughness: 0,
      typeLine: 'Token Artifact Creature — Construct',
      text,
    });
    boost(
      TOKENS[construct],
      (game, source, permanent) =>
        permanent === source && {
          p: mine(game, source.ctrl, each => game.hasType(each, 'artifact')).length,
          t: mine(game, source.ctrl, each => game.hasType(each, 'artifact')).length,
          kws: [],
        },
    );
    when(
      cardDef,
      'enters',
      'mana value 3 or greater enters',
      [],
      [{ op: 'token', token: construct, n: 1 }],
      (game, holder, event) =>
        event.perm !== holder &&
        event.perm.ctrl === holder.ctrl &&
        game.hasType(event.perm, 'artifact') &&
        game.defOf(event.perm).mv >= 3,
    );
  });
  defineCard("Greed's Gambit", cardDef => {
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [{ op: 'draw', n: 3 }, { op: 'life', n: 6 }, ...effectsOf(rest(row(cardDef, 'Bat')).replace(/^.* and c/, 'C'))],
    );
    when(
      cardDef,
      'endStep',
      'end step',
      [],
      [{ op: 'discard', n: 1 }, { op: 'life', n: -2 }, ...effectsOf('Sacrifice a creature.')],
    );
    when(
      cardDef,
      'leaves',
      'leaves the battlefield',
      [],
      [
        { op: 'discard', n: 3 },
        { op: 'life', n: -6 },
        fn((game, ctx) => sacrificeN(game, ctx.ctrl, 3, 'creatures', each => game.isCreature(each))),
      ],
      (_game, holder, event) => event.perm === holder,
    );
  });
  defineCard('Ancient Cornucopia', cardDef =>
    when(
      cardDef,
      'cast',
      'one or more colors',
      [],
      [
        fn((game, ctx) => {
          const n = ctx.ev.d.colors.length;
          // "Do this only once each turn": the ability still triggers, but only one of them a turn may gain life. The
          // turn is kept by the permanent's id, so triggers still waiting after it has left share it too.
          game.cornucopia ??= {};
          if (game.cornucopia[ctx.source] === game.turn) {
            return;
          }
          game.may(ctx.ctrl, `${cardDef.name}: gain ${n} life?`, () => {
            game.cornucopia[ctx.source] = game.turn;
            game.life(ctx.ctrl, n);
          });
        }),
      ],
      (game, holder, event) => castBy(game, holder, event) && event.d.colors.length > 0,
    ),
  );
  defineCard('Omenpath Journey', cardDef => {
    // Asks for one land at a time, each with a name not chosen yet, until five are chosen or the player stops.
    const lands = (game: G, playerIndex: number, chosen: any[], then: (cards: any[]) => void) => {
      const taken = new Set(chosen.map(card => card.name));
      const options = [
        ...new Map(
          game.players[playerIndex].library
            .filter((card: any) => isLand(def(card.name)) && !taken.has(card.name))
            .map((card: any) => [card.name, card]),
        ).values(),
      ];
      if (chosen.length === 5 || !options.length) {
        then(chosen);
        return;
      }
      game.pickCards(
        playerIndex,
        `Search your library for land cards with different names: choose one more (${chosen.length} of 5 so far), or nothing to stop.`,
        options,
        0,
        1,
        ([card]: any[]) => (card ? lands(game, playerIndex, [...chosen, card], then) : then(chosen)),
      );
    };
    when(
      cardDef,
      'etb',
      'search your library',
      [],
      [
        fn((game, ctx) => {
          game.emit('searched', { player: ctx.ctrl });
          lands(game, ctx.ctrl, [], cards => {
            const linked = exiledWith(game, ctx.source);
            for (const card of cards) {
              game.move(card, 'exile');
              linked.push(card.id);
            }
            game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)} with ${cardDef.name}.`);
            game.shuffle(game.players[ctx.ctrl].library);
          });
        }),
      ],
    );
    when(
      cardDef,
      'endStep',
      'at random',
      [],
      [
        fn((game, ctx) => {
          const linked = exiledWith(game, ctx.source);
          const cards = game.players
            .flatMap((player: any) => player.exile)
            .filter((card: any) => linked.includes(card.id));
          if (!cards.length) {
            return;
          }
          const card = cards[Math.floor(game.rng() * cards.length)];
          linked.splice(linked.indexOf(card.id), 1);
          if (game.take(card)) {
            putLand(game, card, ctx.ctrl, true);
          }
        }),
      ],
    );
  });
  defineCard('Loot, the Key to Everything', cardDef =>
    when(
      cardDef,
      'upkeep',
      'upkeep',
      [],
      [
        fn((game, ctx) => {
          const others = mine(game, ctx.ctrl, each => each.id !== ctx.source && !game.hasType(each, 'land'));
          // The engine keeps no card type of battle or kindred, so those two are read from the type line.
          const printed = (each: any, kind: string) =>
            game.defOf(each).typeLine.split(' — ')[0].toLowerCase().split(' ').includes(kind);
          const kinds = ['artifact', 'battle', 'creature', 'enchantment', 'kindred', 'planeswalker'].filter(kind =>
            others.some((each: any) =>
              kind === 'battle' || kind === 'kindred' ? printed(each, kind) : game.hasType(each, kind),
            ),
          );
          game.exec({ op: 'impulse', n: kinds.length, until: 'turn' }, ctx);
        }),
      ],
    ),
  );
  defineCard('Lost Jitte', cardDef => {
    // Once for each combat damage step in which the equipped creature deals damage, however many things it hits.
    when(
      cardDef,
      'damage',
      'deals combat damage',
      [],
      [self((game, jitte) => game.putCounters(jitte, 'charge', 1))],
      (_game, holder, event) => {
        if (!event.combat || !event.src || event.src.id !== holder.attached || holder.used.jitte === event.batch) {
          return false;
        }
        holder.used.jitte = event.batch;
        return true;
      },
    );
    const [untap, noBlock, counter] = bullets(cardDef);
    ability(
      cardDef,
      row(cardDef, 'Remove a charge counter'),
      {
        extra: {
          can: (_game, permanent) => (permanent.counters.charge ?? 0) > 0,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            permanent.counters.charge -= 1;
            game.event(`${game.label(permanent)} has ${permanent.counters.charge} charge counter(s).`);
            next();
          },
        },
      },
      [
        scripted(untap),
        scripted(noBlock),
        makeMode(
          counter,
          [],
          fn((game, ctx) => {
            const creature = equipped(game, ctx);
            if (creature) {
              game.putCounters(creature, '+1/+1', 1);
            }
          }),
        ),
      ],
    );
  });
  defineCard('Lotus Ring', cardDef => {
    const text = quoted(cardDef);
    const given = {
      cost: { tap: true, sac: true },
      text,
      mana: true,
      modes: [
        makeMode(
          after(text),
          [],
          fn((game, ctx) => oneColor(game, ctx.ctrl, 3)),
        ),
      ],
    };
    cardDef.attach = { p: 3, t: 3, kws: ['vigilance'] };
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { p: 0, t: 0, kws: [], abilities: [given] },
    );
  });
  defineCard('Nexus of Becoming', cardDef => {
    const line = rest(row(cardDef, 'beginning of combat'));
    when(
      cardDef,
      'combat',
      'beginning of combat',
      [],
      [
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            `${line} Choose a card to exile, or nothing.`,
            player.hand.filter((card: any) => /artifact|creature/.test(def(card.name).types.join())),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.event(`${player.name} exiles ${card.name} from their hand.`);
              game.createTokens(ctx.ctrl, [
                { name: card.name, n: 1, opts: { except: { base: [3, 3], add: ['artifact', 'creature', 'Golem'] } } },
              ]);
            },
          );
        }),
      ],
    );
  });
  defineCard('Sword of Wealth and Power', cardDef => {
    const line = rest(row(cardDef, 'combat damage to a player'));
    const copy = line.slice(line.indexOf('When you next'));
    when(
      cardDef,
      'combatDamage',
      'combat damage to a player',
      [],
      [
        fn((game, ctx) => {
          treasure(game, ctx);
          let used = false;
          game.whenever(ctx.ctrl, cardDef.name, 'cast', [makeMode(copy, [], copyThatSpell)], {
            test: (event: any) => {
              if (used || event.player !== ctx.ctrl || !spellCard(event.d)) {
                return false;
              }
              used = true;
              return true;
            },
          });
        }),
      ],
      (_game, holder, event) => !!event.perm && event.perm.id === holder.attached,
    );
  });
  defineCard('Fomori Vault', cardDef => {
    const line = row(cardDef, 'Discard a card');
    ability(
      cardDef,
      line,
      { mana: '{3}', tap: true, extra: discardCost(1) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, mine(game, ctx.ctrl, each => game.hasType(each, 'artifact')).length);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose the card to put into your hand; the rest go on the bottom in a random order.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                player.hand.push(card);
              }
              game.bottomRandom(
                ctx.ctrl,
                top.filter((each: any) => each !== card),
              );
            },
          );
        }),
      ),
    );
  });
  // The mana value of a spell on the stack, which counts the value chosen for X.
  const spellValue = (game: G, item: any) => {
    const cardDef = game.spellDef(item);
    return cardDef.mv + (cardDef.cost.x ? (item.x ?? 0) * (cardDef.cost.xn ?? 1) : 0);
  };

  defineCard('Bonny Pall, Clearcutter', cardDef => {
    const beau = namedToken('Beau', {
      legendary: true,
      types: ['creature'],
      subtypes: ['Ox'],
      colors: ['U'],
      typeLine: 'Legendary Token Creature — Ox',
      text: quoted(cardDef),
    });
    hooks(TOKENS[beau]).base = (game, permanent) => {
      const n = game.lands(permanent.ctrl).length;
      return [n, n];
    };
    when(cardDef, 'etb', 'enters', [], [fn((game, ctx) => createNamed(game, ctx.ctrl, beau))]);
    const line = rest(row(cardDef, 'Whenever you attack'));
    when(
      cardDef,
      'attackAny',
      'Whenever you attack',
      [],
      [
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const landCards = (cards: any[]) => cards.filter((card: any) => isLand(def(card.name)));
          game.pickCards(
            ctx.ctrl,
            `${line} Choose a land card from your hand or graveyard, or nothing.`,
            [...landCards(player.hand), ...landCards(player.graveyard)],
            0,
            1,
            ([card]: any[]) => {
              if (card && game.take(card)) {
                putLand(game, card, ctx.ctrl);
              }
            },
          );
        }),
      ],
    );
  });
  defineCard('Breeches, the Blastmaker', cardDef => {
    const [offer, , ...more] = rest(row(cardDef, 'second spell')).split('. ');
    const won = `${more[0]}. ${more[1]}.`;
    const lost = more[2];
    when(
      cardDef,
      'cast',
      'second spell',
      [],
      [
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            `${offer}: choose an artifact to sacrifice, or nothing.`,
            mine(game, ctx.ctrl, each => game.hasType(each, 'artifact')),
            0,
            1,
            ([artifact]: any[]) => {
              if (!artifact) {
                return;
              }
              game.sacrifice(artifact);
              const value = spellValue(game, ctx.ev.item);
              const [heads] = flipCoins(game, ctx.ctrl, 1);
              reflexive(
                game,
                ctx,
                heads ? makeMode(won, [], copyThatSpell) : makeMode(lost, [{ zone: 'any' }], damage(value)),
              );
            },
          ),
        ),
      ],
      secondSpell,
    );
  });
  defineCard('Ghired, Mirror of the Wilds', cardDef => {
    const text = quoted(cardDef);
    const given = {
      cost: { tap: true },
      text,
      modes: [
        makeMode(
          after(text),
          [
            pickOf(
              'a token you control that entered this turn',
              (game, permanent, ctrl) =>
                permanent.ctrl === ctrl && permanent.token && permanent.used.entered === game.turn,
            ),
          ],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (permanent) {
              game.copyToken(permanent, ctx.ctrl);
            }
          }),
        ),
      ],
    };
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        !permanent.token &&
        game.isCreature(permanent) && { p: 0, t: 0, kws: [], abilities: [given] },
    );
  });
  defineCard('Kambal, Profiteering Mayor', cardDef => {
    // "One or more tokens enter": the tokens that enter while the first one's trigger is still waiting to go on the
    // stack entered with it, and the trigger's event collects them.
    const batchOf = (game: G, holder: any, trigger: any) =>
      game.trigQ.find((queued: any) => queued.source === holder.id && queued.trig === trigger)?.ev;
    let copies: any;
    when(
      cardDef,
      'enters',
      'your opponents control enter',
      [],
      [
        fn((game, ctx) => {
          for (const token of ctx.ev.kambal[ctx.source]) {
            game.copyToken(token, ctx.ctrl, { tapped: true });
          }
        }),
      ],
      (game, holder, event) => {
        if (!event.perm.token || event.perm.ctrl === holder.ctrl) {
          return false;
        }
        const batch = batchOf(game, holder, copies);
        if (batch) {
          batch.kambal[holder.id].push(event.perm);
          return false;
        }
        if (holder.used.kambal === game.turn) {
          return false;
        }
        holder.used.kambal = game.turn;
        event.kambal = { ...event.kambal, [holder.id]: [event.perm] };
        return true;
      },
    );
    copies = cardDef.triggers.at(-1);
    let drain: any;
    when(
      cardDef,
      'enters',
      'tokens you control enter',
      [],
      effectsOf(rest(row(cardDef, 'tokens you control enter'))),
      (game, holder, event) => event.perm.token && event.perm.ctrl === holder.ctrl && !batchOf(game, holder, drain),
    );
    drain = cardDef.triggers.at(-1);
  });
  defineCard('Kellan, the Kid', cardDef => {
    const [first, second] = rest(row(cardDef, 'anywhere other than your hand')).split('. ');
    when(
      cardDef,
      'cast',
      'anywhere other than your hand',
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const value = spellValue(game, ctx.ev.item);
          const land = () =>
            game.pickCards(
              ctx.ctrl,
              `${second} Choose one, or nothing.`,
              player.hand.filter((card: any) => isLand(def(card.name))),
              0,
              1,
              ([card]: any[]) => {
                if (card && game.take(card)) {
                  putLand(game, card, ctx.ctrl);
                }
              },
            );
          game.pickCards(
            ctx.ctrl,
            `${first}. Choose one, or nothing.`,
            player.hand.filter((card: any) => {
              const held = def(card.name);
              return isPermanent(held) && !isLand(held) && held.mv <= value;
            }),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.castFree(ctx.ctrl, card, { otherwise: land });
              } else {
                land();
              }
            },
          );
        }),
      ],
      (game, holder, event) => castBy(game, holder, event) && event.item.from !== 'hand',
    );
  });
  defineCard('Laughing Jasper Flint', cardDef => {
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.ctrl === source.ctrl &&
      permanent.card.owner !== source.ctrl &&
      game.isCreature(permanent) && { add: ['Mercenary'] };
    when(
      cardDef,
      'upkeep',
      'upkeep',
      [{ zone: 'opp' }],
      [
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const them = game.players[playerAt(ctx)];
          const cards = them.library.splice(0, mine(game, ctx.ctrl, each => outlaw(game, each)).length);
          for (const card of cards) {
            them.exile.push(card);
            game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, any: true, spellOnly: true });
          }
          game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)} from the top of ${them.name}'s library.`);
        }),
      ],
    );
  });
  defineCard('Lilah, Undefeated Slickshot', cardDef => {
    usesPlot(cardDef);
    usesPlotOnResolve(cardDef);
    when(
      cardDef,
      'cast',
      'multicolored instant or sorcery',
      [],
      [
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            ctx.ev.item.plotOnResolve = true;
          }
        }),
      ],
      (game, holder, event) =>
        castBy(game, holder, event) && event.item.from === 'hand' && spellCard(event.d) && event.d.colors.length > 1,
    );
  });
  defineCard('Oko, the Ringleader', cardDef => {
    when(
      cardDef,
      'combat',
      'beginning of combat',
      [
        pickOf(
          'a creature you control',
          (game, permanent, ctrl) => permanent.ctrl === ctrl && game.isCreature(permanent),
          true,
        ),
      ],
      [
        self((game, oko, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          // The exceptions the creature was copied with are copied too, and "he has hexproof" is one more.
          const exceptions = [
            ...(target.perma ?? []).filter((each: any) => each.copiable),
            { p: 0, t: 0, kws: ['hexproof'], copiable: true },
          ];
          const was = { as: oko.as, face: oko.face };
          game.become(oko, target.face ?? target.as ?? target.card.name);
          oko.perma = [...(oko.perma ?? []), ...exceptions];
          game.atCleanup.push(() => {
            if (!game.here(oko)) {
              return;
            }
            game.become(oko, was.as);
            if (was.face) {
              game.turnFace(oko, was.face);
            }
            oko.perma = oko.perma.filter((each: any) => !exceptions.includes(each));
          });
        }),
      ],
    );
    const [elk] = cardDef.activated;
    const draw = row(cardDef, /^\+1:/);
    const copies = row(cardDef, /^−5:/);
    cardDef.activated = [];
    ability(
      cardDef,
      draw,
      { loyalty: 1 },
      makeMode(
        after(draw),
        [],
        { op: 'draw', n: 2 },
        fn((game, ctx) => game.exec({ op: 'discard', n: game.players[ctx.ctrl].stats.crimes ? 1 : 2 }, ctx)),
      ),
    );
    cardDef.activated.push(elk);
    ability(
      cardDef,
      copies,
      { loyalty: -5 },
      makeMode(
        after(copies),
        [],
        fn((game, ctx) => {
          const others = mine(game, ctx.ctrl, each => each.id !== ctx.source && !game.hasType(each, 'land'));
          for (const permanent of others) {
            game.copyToken(permanent, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Vraska, the Silencer', cardDef => {
    const line = rest(row(cardDef, 'you may pay {1}'));
    const text = quoted(cardDef).replace(/,$/, '');
    const treasureAbility = {
      cost: { tap: true, sac: true },
      text,
      mana: true,
      modes: [scripted(after(text))],
    };
    // The artifact types it keeps: losing its other card types takes the subtypes of those types with them.
    const ARTIFACT_KINDS = [
      'Attraction',
      'Blood',
      'Bobblehead',
      'Book',
      'Clue',
      'Communicator',
      'Contraption',
      'Equipment',
      'Food',
      'Fortification',
      'Gold',
      'Incubator',
      'Infinity',
      'Junk',
      'Lander',
      'Map',
      'Powerstone',
      'Spacecraft',
      'Stone',
      'Treasure',
      'Vehicle',
    ];
    when(
      cardDef,
      'creatureDies',
      'nontoken creature an opponent controls dies',
      [],
      [
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          const one = { generic: 1, pips: [] };
          if (!game.plan(ctx.ctrl, one)) {
            return;
          }
          game.may(ctx.ctrl, `${line.split('. ')[0]}?`, () => {
            game.pay(ctx.ctrl, game.plan(ctx.ctrl, one));
            game.event(`${game.pname(ctx.ctrl)} pays {1}.`);
            if (!game.players[card.owner].graveyard.includes(card) || !game.take(card)) {
              return;
            }
            const subs = [
              'Treasure',
              ...def(card.name).subtypes.filter(kind => ARTIFACT_KINDS.includes(kind) && kind !== 'Treasure'),
            ];
            // It is a Treasure from the moment it enters, which is not an exception of a copy effect.
            game.enter(card, ctx.ctrl, {
              tapped: true,
              perma: [{ types: ['artifact'], subs, abilities: [treasureAbility] }],
            });
          });
        }),
      ],
      (_game, holder, event) => !event.perm.token && event.perm.ctrl !== holder.ctrl,
    );
  });
  defineCard('Jace Reawakened', cardDef => {
    usesPlot(cardDef);
    const line = row(cardDef, "can't cast");
    hooks(cardDef).castable = (game, playerIndex) =>
      game.active === playerIndex && (game.players[playerIndex].turns ?? 0) <= 3 ? line : null;
    const exile = clean(cardDef)
      .split('\n')
      .filter(each => each.startsWith('+1:'))[1];
    ability(
      cardDef,
      exile,
      { loyalty: 1 },
      makeMode(
        after(exile),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            `${after(exile)} Choose a card, or nothing.`,
            game.players[ctx.ctrl].hand.filter((card: any) => {
              const held = def(card.name);
              return !isLand(held) && held.mv <= 3;
            }),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              plotCard(game, card);
            },
          ),
        ),
      ),
    );
    const copies = row(cardDef, /^−6:/);
    // The trigger it sets up is worded by the part of the line that says what it does, after its condition.
    const whenever = after(copies).split(', ').slice(2).join(', ');
    ability(
      cardDef,
      copies,
      { loyalty: -6 },
      makeMode(
        after(copies),
        [],
        fn((game, ctx) => game.whenever(ctx.ctrl, cardDef.name, 'cast', [makeMode(whenever, [], copyThatSpell)])),
      ),
    );
  });

  // ------------------------------------------------------------------ crimes (CR 700.13)

  // Whether the player has committed a crime this turn; the engine counts them in `crimes`.
  const crimed = (game: G, playerIndex: number) => !!game.players[playerIndex].stats.crimes;
  // "Whenever you commit a crime, ...", worded by the card's own line, and with `once` "This ability triggers only
  // once each turn". The engine's `crime` event is heard by its player's permanents by default.
  const onCrime = (cardDef: CardDef, targets: TargetSpec[], effects: Effect[], once = false) =>
    when(cardDef, 'crime', 'commit a crime', targets, effects, undefined, once);
  // A static ability of the permanent itself that holds while its controller has committed a crime this turn.
  const whileCrimed = (cardDef: CardDef, boosted: Partial<Boost>) =>
    boost(cardDef, (game, source, permanent) => permanent === source && crimed(game, source.ctrl) && boosted);
  const selfCounter = (kind = '+1/+1') => self((game, permanent) => game.putCounters(permanent, kind, 1));

  defineCard('Omenport Vigilante', cardDef => whileCrimed(cardDef, { p: 0, t: 0, kws: ['double strike'] }));
  defineCard('Slickshot Vault-Buster', cardDef => whileCrimed(cardDef, { p: 2, t: 0, kws: [] }));
  defineCard('Nimble Brigand', cardDef => whileCrimed(cardDef, { p: 0, t: 0, kws: ["can't be blocked"] }));
  defineCard('Deepmuck Desperado', cardDef =>
    onCrime(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const milled = game.mill(1 - ctx.ctrl, 3);
          game.event(`${game.pname(1 - ctx.ctrl)} mills ${names(milled)}.`);
        }),
      ],
      true,
    ),
  );
  defineCard('Marauding Sphinx', cardDef => onCrime(cardDef, [], [{ op: 'surveil', n: 2 }], true));
  defineCard('Blood Hustler', cardDef => onCrime(cardDef, [], [selfCounter()], true));
  defineCard('Raven of Fell Omens', cardDef =>
    onCrime(cardDef, [], effectsOf('each opponent loses 1 life and you gain 1 life.'), true),
  );
  defineCard('Hardbristle Bandit', cardDef => onCrime(cardDef, [], [{ op: 'untap', t: 'self' }], true));
  defineCard("Bandit's Haul", cardDef => {
    onCrime(cardDef, [], [selfCounter('loot')], true);
    const line = row(cardDef, 'Remove two loot counters');
    ability(
      cardDef,
      line,
      {
        mana: '{2}',
        tap: true,
        extra: {
          can: (_game, permanent) => (permanent.counters.loot ?? 0) >= 2,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            permanent.counters.loot -= 2;
            next();
          },
        },
      },
      makeMode(after(line), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Vadmir, New Blood', cardDef => {
    onCrime(cardDef, [], [selfCounter()], true);
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent === source && (permanent.counters['+1/+1'] ?? 0) >= 4 && { p: 0, t: 0, kws: ['menace', 'lifelink'] },
    );
  });
  defineCard('Duelist of the Mind', cardDef => {
    hooks(cardDef).base = (game, permanent) => [game.players[permanent.ctrl].stats.drawn ?? 0, cardDef.toughness!];
    const line = rest(row(cardDef, 'commit a crime'));
    onCrime(
      cardDef,
      [],
      [
        fn((game, ctx) =>
          game.may(ctx.ctrl, `${line.split('. ')[0]}?`, () => {
            game.exec({ op: 'draw', n: 1 }, ctx);
            game.exec({ op: 'discard', n: 1 }, ctx);
          }),
        ),
      ],
      true,
    );
  });
  defineCard('Seize the Secrets', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (crimed(game, playerIndex) ? 1 : 0);
  });
  defineCard('Overzealous Muscle', cardDef =>
    when(
      cardDef,
      'crime',
      'commit a crime',
      [],
      [self((_game, permanent) => eot(permanent, { kws: ['indestructible'] }))],
      (game, permanent, event) => event.player === permanent.ctrl && game.active === permanent.ctrl,
    ),
  );
  defineCard('Rattleback Apothecary', cardDef =>
    onCrime(
      cardDef,
      [battlefield('creature you control')],
      [
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Choose the ability ${game.label(permanent)} gains until end of turn.`,
            [
              { id: 'menace', label: 'Menace' },
              { id: 'lifelink', label: 'Lifelink' },
            ],
            1,
            1,
            ([keyword]: string[]) => eot(permanent, { kws: [keyword] }),
          );
        }),
      ],
    ),
  );
  defineCard('Gisa, the Hellraiser', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Skeleton', 'Zombie') && { p: 1, t: 1, kws: ['menace'] },
    );
    const zombie = tokenName('Zombie Rogue', 2, 2, ['U', 'B'], ['Zombie', 'Rogue'], false, []);
    onCrime(cardDef, [], [{ op: 'token', token: zombie, n: 2, tapped: true }], true);
  });
  defineCard('Servant of the Stinger', cardDef => {
    const line = rest(row(cardDef, 'combat damage to a player'));
    when(
      cardDef,
      'combatDamage',
      'combat damage to a player',
      [],
      [
        self((game, permanent, ctx) => {
          // The condition is checked again as the ability resolves (CR 603.4).
          if (!crimed(game, ctx.ctrl)) {
            return;
          }
          game.may(ctx.ctrl, `${line.split('. ')[0]}?`, () => {
            game.sacrifice(permanent);
            search(
              game,
              ctx.ctrl,
              'a card',
              () => true,
              card => game.players[ctx.ctrl].hand.push(card),
            );
          });
        }),
      ],
      (game, permanent, event) => event.perm === permanent && crimed(game, permanent.ctrl),
    );
  });
  defineCard('Forsaken Miner', cardDef => {
    const line = rest(row(cardDef, 'commit a crime'));
    fromGraveyard(
      cardDef,
      'crime',
      makeMode(line, [], {
        op: 'ifDo',
        may: true,
        text: line,
        cost: { mana: parseCost('{B}') },
        after: makeMode(
          line,
          [],
          fn((game, ctx) => {
            const { card } = ctx.ev;
            if (game.same(ctx.ev.ref) && game.take(card)) {
              game.enter(card, ctx.ctrl);
            }
          }),
        ),
      }),
      (_game, holder, event) => event.player === holder.ctrl,
    );
  });
  defineCard('Take for a Ride', cardDef => {
    hooks(cardDef).flash = (game, _source, playerIndex) => crimed(game, playerIndex);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Gain control'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'] });
        }),
      ),
    );
  });
  defineCard('Freestrider Lookout', cardDef =>
    onCrime(
      cardDef,
      [],
      [fn((game, ctx) => dig(game, ctx.ctrl, 5, isLand, card => game.enter(card, ctx.ctrl, { tapped: true })))],
      true,
    ),
  );
  defineCard('At Knifepoint', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        outlaw(game, permanent) && { p: 0, t: 0, kws: ['first strike'] },
    );
    onCrime(cardDef, [], [mercenary(cardDef)], true);
  });
  defineCard('Intimidation Campaign', cardDef => {
    when(
      cardDef,
      'etb',
      'enters',
      [],
      [...effectsOf('each opponent loses 1 life and you gain 1 life.'), { op: 'draw', n: 1 }],
    );
    const line = rest(row(cardDef, 'commit a crime'));
    onCrime(
      cardDef,
      [],
      [self((game, permanent, ctx) => game.may(ctx.ctrl, `${line}?`, () => game.leave(permanent, 'hand')))],
    );
  });
  defineCard('Marchesa, Dealer of Death', cardDef => {
    const line = rest(row(cardDef, 'commit a crime'));
    onCrime(
      cardDef,
      [],
      [
        {
          op: 'ifDo',
          may: true,
          text: line,
          cost: { mana: parseCost('{1}') },
          after: makeMode(
            line,
            [],
            fn((game, ctx) => {
              const player = game.players[ctx.ctrl];
              const top = player.library.slice(0, 2);
              game.pickCards(
                ctx.ctrl,
                `You see ${names(top)}. Choose the card to put into your hand; the other goes to your graveyard.`,
                top,
                1,
                1,
                ([card]: any[]) => {
                  for (const each of top) {
                    game.move(each, each === card ? 'hand' : 'graveyard');
                  }
                },
              );
            }),
          ),
        },
      ],
    );
  });
  defineCard('Lazav, Familiar Stranger', cardDef =>
    onCrime(
      cardDef,
      [],
      [
        // The exile happens even when Lazav has left the battlefield; only the counter and the copy need it.
        fn((game, ctx) => {
          const lazav = game.perm(ctx.source);
          if (lazav) {
            game.putCounters(lazav, '+1/+1', 1);
          }
          const cards = game.players.flatMap((player: any) => player.graveyard);
          game.pickCards(ctx.ctrl, 'You may exile a card from a graveyard.', cards, 0, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.move(card, 'exile');
            if (!def(card.name).types.includes('creature') || !lazav || !game.here(lazav)) {
              return;
            }
            game.may(ctx.ctrl, `Have ${game.label(lazav)} become a copy of ${card.name} until end of turn?`, () =>
              game.becomeCopy(lazav, card.name, { until: endOfTurn(game) }),
            );
          });
        }),
      ],
      true,
    ),
  );

  // ------------------------------------------------------------------ spells cast from hand

  // "At the beginning of your end step, if you haven't cast a spell from your hand this turn [and ...], ...": the
  // condition is checked as it triggers and again as it resolves (CR 603.4). A permanent that has left by then is
  // judged as it last existed, so an effect that does not need it, such as drawing a card, still happens.
  const quietEnd = (cardDef: CardDef, effects: Effect[], also: (game: G, permanent: any) => boolean = () => true) => {
    const holds = (game: G, playerIndex: number, permanent: any) =>
      !game.players[playerIndex].stats['castFrom:hand'] && (!permanent || also(game, permanent));
    when(
      cardDef,
      'endStep',
      "haven't cast a spell from your hand",
      [],
      [fn((game, ctx) => holds(game, ctx.ctrl, game.perm(ctx.source)) && game.run(effects, ctx))],
      (game, permanent, event) => event.player === permanent.ctrl && holds(game, permanent.ctrl, permanent),
    );
  };
  defineCard('Inventive Wingsmith', cardDef =>
    quietEnd(cardDef, [selfCounter('flying')], (_game, permanent) => !permanent.counters.flying),
  );
  defineCard('Canyon Crab', cardDef =>
    quietEnd(cardDef, [
      { op: 'draw', n: 1 },
      { op: 'discard', n: 1 },
    ]),
  );
  defineCard('Jem Lightfoote, Sky Explorer', cardDef => quietEnd(cardDef, [{ op: 'draw', n: 1 }]));
  defineCard('Wrangler of the Damned', cardDef =>
    quietEnd(cardDef, [{ op: 'token', token: tokenName('Spirit', 2, 2, ['W'], ['Spirit'], false, ['flying']), n: 1 }]),
  );
  defineCard('Emergent Haunting', cardDef =>
    quietEnd(
      cardDef,
      [
        self((_game, permanent) => {
          permanent.perma = [
            ...(permanent.perma ?? []),
            { p: 0, t: 0, kws: ['flying'], add: ['creature', 'Spirit'], base: [3, 3] },
          ];
        }),
      ],
      (game, permanent) => !game.isCreature(permanent),
    ),
  );
  defineCard('High Noon', cardDef => {
    const line = row(cardDef, "can't cast more than one spell");
    hooks(cardDef).cantCast = (game, _source, playerIndex) =>
      game.turnLog.cast.some((entry: any) => entry.player === playerIndex) ? line : null;
  });
  defineCard('Geralf, the Fleshwright', cardDef => {
    const zombie = tokenName('Zombie Rogue', 2, 2, ['U', 'B'], ['Zombie', 'Rogue'], false, []);
    when(
      cardDef,
      'cast',
      'other than your first spell',
      [],
      [{ op: 'token', token: zombie, n: 1 }],
      (game, permanent, event) =>
        event.player === permanent.ctrl &&
        game.active === permanent.ctrl &&
        game.turnLog.cast.filter((entry: any) => entry.player === permanent.ctrl).length >= 2,
    );
    when(
      cardDef,
      'enters',
      'Whenever a Zombie you control enters',
      [],
      [
        fn((game, ctx) => {
          const entering = ctx.ev.perm;
          if (!game.here(entering)) {
            return;
          }
          const others = game.turnLog.entered.filter(
            (entry: any) => entry.player === ctx.ctrl && entry.perm !== entering.id && entry.types.includes('Zombie'),
          ).length;
          game.putCounters(entering, '+1/+1', others, false, ctx.ctrl);
        }),
      ],
      (game, permanent, event) => event.perm.ctrl === permanent.ctrl && sub(game, event.perm, 'Zombie'),
    );
  });

  // ------------------------------------------------------------------ combat and costs

  defineCard('Archangel of Tithes', cardDef => {
    const attacking = (game: G, source: any) => !!game.combat?.attackers.some((attack: any) => attack.id === source.id);
    hooks(cardDef).attackTax = (_game, source, attacker, target) =>
      !source.tapped &&
      attacker.ctrl !== source.ctrl &&
      (target === source.ctrl || (typeof target === 'object' && target.ctrl === source.ctrl))
        ? 1
        : 0;
    hooks(cardDef).blockTax = (game, source) => (attacking(game, source) ? 1 : 0);
  });
  defineCard('Doc Aurlock, Grizzled Genius', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, _found, from) =>
      playerIndex === source.ctrl && (from === 'graveyard' || from === 'exile') ? -2 : 0;
    // The plot mechanic reads this flag as "plotting cards from your hand costs {2} less".
    flag(cardDef, 'plotLess');
  });
  defineCard('Bristlepack Sentry', cardDef => {
    // The keyword it gives itself does not change any power, so while the powers are read the rule stays out.
    let reading = false;
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source || reading) {
        return undefined;
      }
      reading = true;
      try {
        if (!creatures(game, source.ctrl).some((other: any) => game.power(other) >= 4)) {
          return undefined;
        }
      } finally {
        reading = false;
      }
      return { p: 0, t: 0, kws: ["can attack as though it didn't have defender"] };
    });
  });
  defineCard('Full Steam Ahead', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Until end of turn'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 2, t: 2, kws: ['trample', "can't be blocked by more than one creature"] });
          }
        }),
      ),
    ),
  );
  // The subtypes that are not creature types (CR 205.3g to 205.3j), which a creature keeps when it becomes a new
  // creature type (CR 205.1b). A planeswalker's subtypes are all planeswalker types, so it keeps them all.
  const NOT_CREATURE_TYPES = new Set(
    (
      'Attraction Blood Bobblehead Clue Contraption Equipment Food Fortification Gold Incubator Infinity Junk Lander ' +
      'Map Powerstone Spacecraft Stone Treasure Vehicle Aura Background Cartouche Case Class Curse Role Room Rune Saga ' +
      "Shard Shrine Cave Desert Forest Gate Island Lair Locus Mine Mountain Planet Plains Power-Plant Sphere Swamp Tower Town Urza's Siege"
    ).split(' '),
  );
  spreeCard('Metamorphic Blast', (text, i) =>
    i === 0
      ? makeMode(
          text,
          [battlefield('creature')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (!permanent) {
              return;
            }
            const printed = game.defOf(permanent);
            const kept = printed.subtypes.filter(
              (kind: string) => NOT_CREATURE_TYPES.has(kind) || printed.types.includes('planeswalker'),
            );
            eot(permanent, { colors: ['W'], subs: [...kept, 'Rabbit'], base: [0, 1] });
          }),
        )
      : undefined,
  );
  spreeCard('Great Train Heist', (text, i) => {
    if (i === 0) {
      return makeMode(
        text,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            game.untap(permanent);
          }
          if (game.active === ctx.ctrl && COMBAT_STEPS.includes(game.step)) {
            game.addSteps([...COMBAT_STEPS]);
          }
        }),
      );
    }
    if (i === 1) {
      return makeMode(
        text,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 1, t: 0, kws: ['first strike'] });
          }
        }),
      );
    }
    const whenever = text.slice(text.indexOf('Whenever'));
    return makeMode(
      text,
      [{ zone: 'opp' }],
      fn((game, ctx) => {
        const victim = playerAt(ctx);
        game.whenever(
          ctx.ctrl,
          'Great Train Heist',
          'combatDamage',
          [
            makeMode(
              whenever,
              [],
              fn((inner, inCtx) => treasure(inner, inCtx, 1, { tapped: true })),
            ),
          ],
          {
            test: (event: any) => event.player === victim && event.perm?.ctrl === ctx.ctrl,
          },
        );
      }),
    );
  });
  defineCard('Obeka, Splitter of Seconds', cardDef =>
    when(
      cardDef,
      'combatDamage',
      'combat damage to a player',
      [],
      [fn((game, ctx) => game.addSteps(Array.from({ length: ctx.ev.n }, () => 'upkeep')))],
      (_game, permanent, event) => event.perm === permanent,
    ),
  );
  defineCard('Resilient Roadrunner', cardDef => {
    const line = row(cardDef, 'except by creatures with haste');
    ability(
      cardDef,
      line,
      { mana: '{3}' },
      makeMode(
        after(line),
        [],
        self((game, roadrunner) =>
          game.restrict({
            until: thisTurn(game),
            block: (inner: G, blocker: any, attacker: any) =>
              attacker === roadrunner && !inner.kws(blocker).has('haste') ? after(line) : null,
          }),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ mana worked out as it is made

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  // A mana ability with one mode for each colour, for "choose a color" or "of any one color": `units` says how many
  // mana of that colour it adds. The engine's automatic payment does not use these, so a player activates them while
  // they have priority and spends the mana from their pool. That is exact only for mana that can be spent on spells
  // alone, since attack and block costs are paid as attackers and blockers are declared, when no one has priority.
  const colorMana = (
    cardDef: CardDef,
    line: string,
    cost: any,
    units: (game: G, ctx: Ctx) => number,
    only?: (tags: string[]) => boolean,
  ) =>
    ability(
      cardDef,
      line,
      cost,
      WUBRG.map(color => ({
        ...makeMode(
          line,
          [],
          fn((game, ctx) => {
            const n = units(game, ctx);
            if (n > 0) {
              game.exec({ op: 'mana', out: Array.from({ length: n }, () => [color]), only }, ctx);
            }
          }),
        ),
        name: color,
      })),
      { mana: true },
    );
  const mountOnly = (tags: string[]) => tags.includes('spell') && tags.includes('Mount');
  defineCard('Intrepid Stablemaster', cardDef =>
    colorMana(
      cardDef,
      row(cardDef, 'Mount or Vehicle'),
      { tap: true },
      () => 2,
      tags => tags.includes('spell') && (tags.includes('Mount') || tags.includes('Vehicle')),
    ),
  );
  defineCard('Bucolic Ranch', cardDef => {
    // One mana of any colour is a single unit, so the automatic payment can use it for Mount spells.
    cardDef.mana.push({ colors: [...WUBRG], only: mountOnly });
    const line = row(cardDef, 'Look at the top card');
    ability(
      cardDef,
      line,
      { mana: '{3}', tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [top] = player.library;
          if (!top) {
            return;
          }
          const bottom = () =>
            show(game, ctx.ctrl, `The top card of your library is ${top.name}.`, () =>
              game.may(ctx.ctrl, `Put ${top.name} on the bottom of your library?`, () => game.move(top, 'bottom')),
            );
          if (!def(top.name).subtypes.includes('Mount')) {
            bottom();
            return;
          }
          game.may(
            ctx.ctrl,
            `The top card of your library is ${top.name}. Reveal it and put it into your hand?`,
            () => {
              game.event(`${player.name} reveals ${top.name} and puts it into their hand.`);
              game.move(top, 'hand');
            },
            () => game.may(ctx.ctrl, `Put ${top.name} on the bottom of your library?`, () => game.move(top, 'bottom')),
          );
        }),
      ),
    );
  });
  defineCard('Roxanne, Starfall Savant', cardDef => {
    const [, first, second] = cardDef.text.match(/named Meteorite with "([^"]+)" and "([^"]+)"/)!;
    if (!TOKENS.Meteorite) {
      const token =
        TOKENS[
          namedToken('Meteorite', {
            types: ['artifact'],
            colors: [],
            typeLine: 'Token Artifact',
            text: `${first}\n${second}`,
          })
        ];
      trig(token, 'etb', makeMode(rest(first), [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 }));
      token.mana.push({ colors: [...WUBRG] });
    }
    const make = (game: G, ctx: Ctx) => game.exec({ op: 'token', token: 'Meteorite', n: 1, tapped: true }, ctx);
    // Worded from the printed line, since clean() would turn the token's own "this token" into "~", Roxanne.
    const line = cardDef.text.split('\n').find(each => each.includes('enters or attacks'))!;
    trig(cardDef, 'etb', makeMode(rest(line), [], fn(make)));
    trig(cardDef, 'attacks', makeMode(rest(line), [], fn(make)));
    // "Add one mana of any type that artifact token produced": one unit that may be any of the types it made.
    hooks(cardDef).manaMade = (game, source, event) =>
      event.player === source.ctrl && event.perm.token && game.hasType(event.perm, 'artifact') && event.produced.length
        ? [[...new Set<string>(event.produced.flat())]]
        : undefined;
  });
  defineCard('Taii Wakeen, Perfect Shot', cardDef => {
    when(
      cardDef,
      'damaged',
      'noncombat damage to a creature',
      [],
      [{ op: 'draw', n: 1 }],
      (game, permanent, event) =>
        event.ctrl === permanent.ctrl && !event.combat && event.n === game.toughness(event.perm),
    );
    const line = row(cardDef, 'plus X');
    ability(
      cardDef,
      line,
      { mana: '{X}', tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const more = ctx.x ?? 0;
          const you = ctx.ctrl;
          game.addRule(
            you,
            cardDef.name,
            {
              h: {
                damage: (_game: G, _source: any, dealt: any) =>
                  !dealt.combat && dealt.ctrl === you && dealt.n > 0 ? dealt.n + more : dealt.n,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    );
  });
  defineCard('Luxurious Locomotive', cardDef => {
    withCrew(cardDef, 1, { once: true });
    when(
      cardDef,
      'attacks',
      'crewed it this turn',
      [],
      [
        self((game, vehicle, ctx) => {
          const n = crewedBy(game, vehicle).length;
          if (n) {
            treasure(game, ctx, n);
          }
        }),
      ],
    );
  });
  defineCard('Freestrider Commando', cardDef => {
    plotted(cardDef);
    hooks(cardDef).entering = (game, permanent) => {
      if (permanent.from !== 'stack' || !manaSpent(permanent.cast?.spent)) {
        game.putCounters(permanent, '+1/+1', 2);
      }
    };
  });
  defineCard('Another Round', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile any number'),
        [],
        fn((game, ctx) => {
          const times = (ctx.x ?? 0) + 1;
          const round = (k: number) => {
            if (k >= times) {
              return;
            }
            const yours = creatures(game, ctx.ctrl);
            game.pickPerms(
              ctx.ctrl,
              `Round ${k + 1} of ${times}: choose any number of creatures you control to exile and return.`,
              yours,
              0,
              yours.length,
              (chosen: any[]) => {
                const cards = chosen.map((permanent: any) => {
                  const { card, token } = permanent;
                  game.leave(permanent, 'exile');
                  return token ? undefined : card;
                });
                game.enterAll(
                  cards
                    .filter((card: any) => card && game.players[card.owner].exile.includes(card) && game.take(card))
                    .map((card: any) => ({ card, ctrl: card.owner })),
                );
                // The next round is asked once this one's creatures are back.
                game.queue.unshift(() => round(k + 1));
              },
            );
          };
          round(0);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ sacrifices, hideaway and saddlers

  defineCard("Collector's Cage", cardDef => {
    const hideaway = Number(row(cardDef, /^Hideaway /).slice(9));
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, /^Hideaway /),
        [],
        // The card remembers which Cage exiled it, so that the Cage's ability finds it even once the Cage has left
        // the battlefield; the face-down mark lasts only while it stays where hideaway put it.
        fn((game, ctx) => {
          const { library } = game.players[ctx.ctrl];
          const top = library.slice(0, hideaway);
          game.pickCards(
            ctx.ctrl,
            `Hideaway: you see ${names(top)}. Choose one to exile face down; the rest go on the bottom of your library in a random order.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.exileFaceDown([card], [ctx.ctrl]);
                Object.assign(card, { hiddenBy: ctx.source });
              }
              const others = top.filter((other: any) => other !== card && game.take(other));
              game.bottomRandom(ctx.ctrl, others);
            },
          );
        }),
      ),
    );
    const line = row(cardDef, 'different powers');
    // Playing the exiled card: a land only on your turn with a land play left (CR 305.2 and 305.3), a spell for free.
    const play = (game: G, playerIndex: number, card: any) => {
      if (!isLand(def(card.name))) {
        game.castFree(playerIndex, card);
        return;
      }
      const player = game.players[playerIndex];
      if (game.active !== playerIndex || player.landPlayed >= game.landLimit(playerIndex) || !game.take(card)) {
        return;
      }
      player.landPlayed += 1;
      game.arrive(card, playerIndex);
      game.emit('landPlayed', { player: playerIndex, card, from: 'exile' });
    };
    ability(
      cardDef,
      line,
      { mana: '{1}', tap: true },
      makeMode(
        after(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
          }
          const card = game.players
            .flatMap((player: any) => player.exile)
            .find((each: any) => each.hiddenBy === ctx.source && game.hidden.has(each));
          const powers = new Set(creatures(game, ctx.ctrl).map((each: any) => game.power(each)));
          if (!card || powers.size < 3) {
            return;
          }
          game.may(ctx.ctrl, `Play ${card.name} without paying its mana cost?`, () => play(game, ctx.ctrl, card));
        }),
      ),
    );
  });
  defineCard('Esoteric Duplicator', cardDef => {
    const line = rest(row(cardDef, 'Whenever you sacrifice'));
    const later = line.slice(line.indexOf('at the beginning'));
    when(
      cardDef,
      'sacrificed',
      'Whenever you sacrifice',
      [],
      [
        {
          op: 'ifDo',
          may: true,
          text: line,
          cost: { mana: parseCost('{2}') },
          after: makeMode(
            line,
            [],
            fn((game, ctx) => {
              const gone = ctx.ev.perm;
              game.later(ctx.ctrl, cardDef.name, later, () => game.copyToken(gone, ctx.ctrl));
            }),
          ),
        },
      ],
      (game, permanent, event) =>
        event.player === permanent.ctrl && (event.types.includes('artifact') || game.hasType(event.perm, 'artifact')),
    );
  });
  defineCard('Fortune, Loyal Steed', cardDef => {
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'scry 2')), [], scryFx(2)));
    const line = rest(row(cardDef, 'while saddled'));
    // Fortune is remembered as the permanent that attacked: if it has left the battlefield by the end of combat,
    // only the creature that saddled it is exiled and returned.
    ride(
      cardDef,
      [],
      fn((game, ctx) => {
        const fortune = game.perm(ctx.source) ?? ctx.ev.perm;
        game.endOfCombat(ctx.ctrl, cardDef.name, line, () => {
          game.pickPerms(
            ctx.ctrl,
            'Choose up to one creature that saddled it this turn to exile and return with it.',
            saddlers(game, fortune),
            0,
            1,
            (chosen: any[]) => {
              const cards = [...(game.here(fortune) ? [fortune] : []), ...chosen].map((permanent: any) => {
                const { card, token } = permanent;
                game.leave(permanent, 'exile');
                return token ? undefined : card;
              });
              game.enterAll(
                cards
                  .filter((card: any) => card && game.players[card.owner].exile.includes(card) && game.take(card))
                  .map((card: any) => ({ card, ctrl: card.owner })),
              );
            },
          );
        });
      }),
    );
  });
  defineCard('Rakdos, the Muscle', cardDef => {
    when(
      cardDef,
      'sacrificed',
      'Whenever you sacrifice another creature',
      [PLAYER],
      [
        fn((game, ctx) => {
          const victim = game.players[playerAt(ctx)];
          const cards = victim.library.slice(0, game.defOf(ctx.ev.perm).mv);
          const ends = untilStep(game, 'end', ctx.ctrl);
          for (const card of cards) {
            game.move(card, 'exile');
            game.grant(card, { by: ctx.ctrl, zone: 'exile', any: true, ends });
          }
          game.event(`${victim.name} exiles ${names(cards)} from the top of their library.`);
        }),
      ],
      (game, permanent, event) =>
        event.player === permanent.ctrl &&
        event.perm !== permanent &&
        (event.types.includes('creature') || game.isCreature(event.perm)),
    );
    const line = row(cardDef, 'Sacrifice another creature');
    ability(
      cardDef,
      line,
      { extra: sacOne('another creature', (game, other, rakdos) => other !== rakdos && game.isCreature(other)) },
      makeMode(
        after(line),
        [],
        self((game, rakdos) => {
          eot(rakdos, { kws: ['indestructible'] });
          game.tap(rakdos);
        }),
      ),
      { once: true },
    );
  });

  // ------------------------------------------------------------------ modes and borrowed abilities

  defineCard('Riku of Many Paths', cardDef => {
    // The number of times a mode was chosen for a spell: a spree spell keeps its modes in the spree mechanic, and every
    // other modal spell on its stack item (CR 700.2).
    const times = (item: any) => (item ? chosenModes(item.mode).length || (item.chosen?.length ?? 0) : 0);
    const [first, second, third] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const bird = tokenName('Bird', 1, 1, ['U'], ['Bird'], false, ['flying']);
    const modes = [
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const [card] = game.players[ctx.ctrl].library;
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} from the top of their library.`);
          game.grant(card, { by: ctx.ctrl, zone: 'exile', until: nextTurnOf(game, ctx.ctrl) });
        }),
      ),
      makeMode(
        second,
        [],
        self((game, riku) => {
          game.putCounters(riku, '+1/+1', 1);
          eot(riku, { kws: ['trample'] });
        }),
      ),
      makeMode(third, [], { op: 'token', token: bird, n: 1 }),
    ];
    trig(
      cardDef,
      'cast',
      [
        makeMode('Choose no modes.', []),
        ...combos(modes, 1, 3).map(mode => ({
          ...mode,
          ok: (_game: G, _self: any, _ctrl: number, event: any) => times(event?.item) >= mode.chosen!.length,
        })),
      ],
      // A modal spell is one with bullet-point or spree modes; a spell whose kicker is written as a second mode
      // records a mode as well, but it is not modal.
      {
        when: (_game, permanent, event) =>
          event.player === permanent.ctrl && /^[•+] /m.test(event.d.text) && times(event.item) > 0,
      },
    );
  });
  defineCard('Territory Forge', cardDef => {
    // The compiler read the enters ability without its "if you cast it", so it is written here in its place.
    cardDef.triggers = [];
    when(
      cardDef,
      'etb',
      'if you cast it',
      [battlefield('artifact or land')],
      [
        // The target is exiled even when the Forge has left the battlefield, though nothing then has its abilities.
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const forge = game.perm(ctx.source);
          const { card, token } = target;
          game.leave(target, 'exile');
          if (forge && !token && game.players[card.owner].exile.includes(card)) {
            Object.assign(forge, { forged: card });
          }
        }),
      ],
      (_game, permanent, event) => event.perm === permanent && permanent.cast?.by !== undefined,
    );
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent === source && source.forged && game.players[source.forged.owner].exile.includes(source.forged)
        ? { names: [source.forged.name] }
        : undefined;
  });

  // ------------------------------------------------------------------ mana abilities and who may activate abilities

  const SHADES = COLORS.map(color => color.id);
  defineCard('Grand Abolisher', cardDef => {
    const line = row(cardDef);
    const locked = (game: G, source: any, playerIndex: number) =>
      game.active === source.ctrl && playerIndex !== source.ctrl;
    hooks(cardDef).cantCast = (game, source, playerIndex) => (locked(game, source, playerIndex) ? line : null);
    // Abilities of cards in a hand or graveyard are not abilities of artifacts, creatures or enchantments.
    hooks(cardDef).cantActivate = (game, source, playerIndex, holder) =>
      locked(game, source, playerIndex) &&
      holder?.id !== undefined &&
      ['artifact', 'creature', 'enchantment'].some(type => game.hasType(holder, type))
        ? line
        : null;
  });
  defineCard('Tarnation Vista', cardDef => {
    cardDef.entersTapped = true;
    noteAsEnters(cardDef, 'Choose a color.', () => SHADES);
    cardDef.mana = [{ colors: ['chosen'] }];
    const line = row(cardDef, '{1}, {T}');
    const cost = parseCost(line.slice(0, line.indexOf(',')));
    const shades = (game: G, me: number) =>
      SHADES.filter(color =>
        mine(game, me, x => game.colorsOf(x).length === 1).some((x: any) => game.colorsOf(x)[0] === color),
      );
    // The second ability, for automatic payment: one activation adds every unit, and its {1} is paid from other sources.
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent === source &&
      shades(game, source.ctrl).map((color, i) => ({ colors: [color], ...(i === 0 && { cost }) }));
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.exec({ op: 'mana', out: shades(game, ctx.ctrl).map(color => [color]) }, ctx)),
      ),
      { mana: true },
    );
  });
  defineCard('Selvala, Eager Trailblazer', cardDef => {
    when(
      cardDef,
      'cast',
      'Whenever you cast a creature spell',
      [],
      [mercenary(cardDef)],
      (_game, source, event) => event.player === source.ctrl && !!event.d?.types.includes('creature'),
    );
    const powers = (game: G, me: number) => new Set(creatures(game, me).map((x: any) => game.power(x))).size;
    oneColorMana(cardDef, row(cardDef, 'Choose a color'), (game, permanent) => powers(game, permanent.ctrl));
  });
  defineCard('Prairie Dog', cardDef => {
    const quiet = (game: G, me: number) => !game.players[me].stats['castFrom:hand'];
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const dog = game.perm(ctx.source);
          if (dog && quiet(game, ctx.ctrl)) {
            game.putCounters(dog, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
      { when: (game, source, event) => event.player === source.ctrl && quiet(game, source.ctrl) },
    );
    const line = row(cardDef, 'Until end of turn');
    // Each activation adds one more; the turn's stats are cleared as the next turn begins.
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.bump(ctx.ctrl, 'extraPlusOne')),
      ),
    );
  });
  defineCard('Rest in Peace', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'exile all graveyards'),
        [],
        fn(game => {
          for (const player of game.players) {
            const cards = [...player.graveyard];
            for (const card of cards) {
              game.move(card, 'exile');
            }
            if (cards.length) {
              game.event(`${player.name} exiles their graveyard: ${names(cards)}.`);
            }
          }
        }),
      ),
    );
    hooks(cardDef).graveyard = () => 'exile';
  });
  defineCard('Aven Interrupter', cardDef => {
    usesPlot(cardDef);
    when(
      cardDef,
      'etb',
      'enters',
      [{ zone: 'stack' }],
      [
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          game.stack = game.stack.filter((entry: any) => entry !== item);
          game.event(`${item.name} is exiled.`);
          // A copy of a spell has no card to plot, and simply stops existing.
          if (!item.card || item.copy) {
            return;
          }
          game.players[item.card.owner].exile.push(item.card);
          plotCard(game, item.card);
        }),
      ],
      (_game, permanent, event) => event.perm === permanent,
    );
    const more = +row(cardDef, 'cost {').match(/cost \{(\d+)\} more/)![1];
    hooks(cardDef).tax = (_game, source, playerIndex, _spellDef, from) =>
      playerIndex !== source.ctrl && (from === 'graveyard' || from === 'exile') ? more : 0;
  });
  defineCard('Kaervek, the Punisher', cardDef => {
    const loss = +row(cardDef, 'lose').match(/lose (\d+) life/)![1];
    onCrime(
      cardDef,
      [graveyardTarget('black card in your graveyard', found => found.colors.includes('B'), true, true)],
      [
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          // The copy is cast paying its costs, additional and optional ones included, as any spell is.
          const copy = game.newCard(card.name, ctx.ctrl);
          if (!game.canCastNow(ctx.ctrl, copy, { copy: true, pay: true })) {
            return;
          }
          game.may(ctx.ctrl, `Cast a copy of ${card.name}, losing ${loss} life?`, () => {
            let due = -loss;
            game.castFree(ctx.ctrl, copy, {
              copy: true,
              pay: true,
              otherwise: () => {
                due = 0;
              },
            });
            game.queue.unshift(() => due && game.life(ctx.ctrl, due));
          });
        }),
      ],
    );
  });
  defineCard('Tinybones, the Pickpocket', cardDef => {
    // The target is a nonland permanent card in the graveyard of the player who was dealt the damage.
    const theirs: TargetSpec = {
      zone: 'gy',
      desc: "nonland permanent card in that player's graveyard",
      pick: (game, _ctrl, _source, event) =>
        (game.players[event?.player]?.graveyard ?? [])
          .filter((card: any) => isPermanent(def(card.name)) && !isLand(def(card.name)))
          .map((card: any) => card.id),
    };
    when(
      cardDef,
      'combatDamage',
      'combat damage',
      [theirs],
      [
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const terms = { pay: true, any: true };
          if (!card || !game.canCastNow(ctx.ctrl, card, terms)) {
            return;
          }
          game.may(ctx.ctrl, `Cast ${card.name}, spending mana of any type?`, () =>
            game.castFree(ctx.ctrl, card, terms),
          );
        }),
      ],
      deals,
    );
  });
  defineCard('Terror of the Peaks', cardDef => {
    const life = +row(cardDef, 'additional').match(/additional (\d+) life/)![1];
    // Asked with no source for Terror of the Peaks itself as it is cast.
    hooks(cardDef).cost = (_game, source, playerIndex, _spellDef, ctx) =>
      source && playerIndex !== source.ctrl && ctx.targets.includes(source.id) ? { life } : undefined;
    when(
      cardDef,
      'creatureEnters',
      'Whenever another creature',
      [{ zone: 'any' }],
      // The entered creature's power as it last existed if it has left (CR 608.2h).
      [
        damage((game, ctx) => {
          const entered = ctx.ev.perm;
          return Math.max(0, game.here(entered) ? game.power(entered) : (game.lki(entered.id)?.power ?? 0));
        }),
      ],
      (_game, permanent, event) => event.perm !== permanent && event.perm.ctrl === permanent.ctrl,
    );
  });
  // A spell or ability on the stack that may be copied: an instant or sorcery spell, or an ability.
  const copyable = onStack(
    'instant spell, sorcery spell, activated ability, or triggered ability',
    item =>
      item.kind === 'ability' ||
      (item.kind === 'spell' &&
        ['instant', 'sorcery'].some(type => def(item.face ?? item.card.name).types.includes(type))),
  );
  spreeCard('Return the Favor', (text, i) =>
    i === 0 ? makeMode(text, [copyable], copyFx()) : makeMode(text, [singleTarget()], retargetFx()),
  );
  defineCard('Ertha Jo, Frontier Mentor', cardDef => {
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], mercenary(cardDef)));
    trig(
      cardDef,
      'activated',
      makeMode(
        row(cardDef, 'Whenever you activate'),
        [],
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            game.copyItem(ctx.ev.item, ctx.ctrl);
          }
        }),
      ),
      {
        when: (game, source, event) =>
          event.player === source.ctrl &&
          !event.mana &&
          event.item.targets.some(
            (id: string | null) => id === 'P0' || id === 'P1' || (!!game.perm(id) && game.isCreature(game.perm(id))),
          ),
      },
    );
  });
  // Artifact tokens come with a Map; its ability copies an artifact token.
  defineCard('Worldwalker Helm', cardDef => {
    // The Map token, read from this card's reminder text, for when no other loaded set has made it.
    if (!TOKENS.Map) {
      const mapText = cardDef.text.match(/"([^"]+)"/)![1];
      namedToken('Map', {
        types: ['artifact'],
        subtypes: ['Map'],
        typeLine: 'Token Artifact — Map',
        text: mapText,
        activated: [
          {
            cost: { mana: parseCost('{1}'), tap: true, sac: true },
            sorcery: true,
            text: mapText,
            modes: [
              makeMode(
                mapText,
                [battlefield('creature you control')],
                fn((game, ctx) => {
                  const permanent = game.perm(ctx.targets[0]);
                  if (permanent) {
                    game.explore(permanent);
                  }
                }),
              ),
            ],
          },
        ],
      });
    }
    plusToken(cardDef, 'Map', (game, spec) => game.tokenTypes(spec).includes('artifact'));
    const line = row(cardDef, 'copy of target artifact token');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        after(line),
        [battlefield('artifact token you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.copyToken(permanent, ctx.ctrl);
          }
        }),
      ),
    );
  });
  // Its tokens come from the downloaded token data, so without the Blood token's there the card is left out.
  if (def('Blood')) {
    defineCard('Transmutation Font', cardDef => {
      const choice = row(cardDef, 'your choice of');
      ability(
        cardDef,
        choice,
        { tap: true },
        makeMode(
          after(choice),
          [],
          fn((game, ctx) =>
            game.choose(
              ctx.ctrl,
              'Choose the token to create.',
              ['Blood', 'Clue', 'Food'].map(id => ({ id, label: id })),
              1,
              1,
              ([name]: string[]) => game.createTokens(ctx.ctrl, [{ name, n: 1 }]),
            ),
          ),
        ),
      );
      // Cost: three artifact tokens with different names, chosen one at a time so that no name is chosen twice.
      const tokens = (game: G, me: number, taken: Set<string>) =>
        mine(
          game,
          me,
          (x: any) => x.token && game.hasType(x, 'artifact') && !taken.has(game.nameOf(x)) && game.canSacrifice(x),
        );
      const three = {
        can: (game: G, _permanent: any, me: number) =>
          new Set(tokens(game, me, new Set()).map((x: any) => game.nameOf(x))).size >= 3,
        pay: (game: G, _permanent: any, me: number, _paid: any, next: () => void) => {
          const picked: any[] = [];
          const pick = () => {
            const taken = new Set(picked.map(x => game.nameOf(x)));
            if (picked.length === 3 || !tokens(game, me, taken).length) {
              game.sacrificeAll(picked);
              next();
              return;
            }
            game.pickPerms(
              me,
              `Choose artifact token ${picked.length + 1} of 3 to sacrifice; each must have a different name.`,
              tokens(game, me, taken),
              1,
              1,
              ([x]: any[]) => {
                if (x) {
                  picked.push(x);
                }
                pick();
              },
            );
          };
          pick();
        },
      };
      const line = row(cardDef, 'Sacrifice three');
      ability(
        cardDef,
        line,
        { mana: line.slice(0, line.indexOf(',')), tap: true, extra: three },
        makeMode(
          after(line).replace(/ Activate only.*$/, ''),
          [],
          fn((game, ctx) =>
            search(
              game,
              ctx.ctrl,
              'an artifact card',
              found => found.types.includes('artifact'),
              (card: any) => game.enter(card, ctx.ctrl),
            ),
          ),
        ),
        { sorcery: true },
      );
    });
  }
  defineCard('Quick Draw', cardDef => {
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), OPP],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (creature) {
            eot(creature, { p: 1, t: 1, kws: ['first strike'] });
          }
          // CR 611.2c: the creatures affected are those the player controls as the spell resolves.
          if (!ctx.targets[1]) {
            return;
          }
          for (const permanent of creatures(game, +ctx.targets[1].slice(1))) {
            eot(permanent, { lose: ['first strike', 'double strike'] });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ plot from the top of the library

  defineCard('Fblthp, Lost on the Range', cardDef => {
    usesPlot(cardDef);
    row(cardDef, 'look at the top card of your library any time');
    flag(cardDef, 'lookTop');
    row(cardDef, 'plot nonland cards from the top of your library');
    // A card that has plot of its own may be plotted from the top for either cost.
    // ponytail: the plot mechanic takes one cost from the top of the library, so this offers the one with the lower
    // mana value; a spell is cast for free once plotted, so the cheaper cost is the one a player wants.
    const value = (text: string) => {
      const cost = parseCost(text);
      return cost.generic + cost.pips.length;
    };
    hooks(cardDef).plot = (_game, source, playerIndex, spellDef) => {
      if (playerIndex !== source.ctrl || spellDef.types.includes('land')) {
        return undefined;
      }
      const printed = spellDef.manaCost || '{0}';
      const own = spellDef.text.match(/^Plot ((?:\{[^}]+\})+)/m)?.[1];
      return own && value(own) < value(printed) ? own : printed;
    };
  });

  // ------------------------------------------------------------------ restrictions on playing cards

  defineCard('Memory Vessel', cardDef => {
    const line = row(cardDef, 'Exile');
    // The exile of the artifact itself is the second part of the cost.
    const exileSelf = {
      can: () => true,
      pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
        game.leave(permanent, 'exile');
        next();
      },
    };
    ability(
      cardDef,
      line,
      { tap: true, extra: exileSelf },
      makeMode(
        after(line).replace(/ Activate only as a sorcery\.$/, ''),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const until = nextTurnOf(game, me);
          for (const playerIndex of [me, 1 - me]) {
            const cards = game.players[playerIndex].library.slice(0, 7);
            for (const card of cards) {
              game.move(card, 'exile');
              // A grant lasts through the turn it names, and this one ends as that player's next turn begins.
              game.grant(card, { by: playerIndex, zone: 'exile', until: until - 1 });
            }
            game.event(`${game.pname(playerIndex)} exiles ${names(cards)} from the top of their library.`);
          }
          game.restrictions.push({
            until: (inner: G) => inner.turn >= until,
            play: (_inner: G, _playerIndex: number, _card: any, from?: string) =>
              from === 'hand'
                ? "Memory Vessel: players can't play cards from their hand until its controller's next turn."
                : null,
          });
        }),
      ),
      { sorcery: true },
    );
  });

  // ------------------------------------------------------------------ entering together, attaching

  defineCard('Torpor Orb', cardDef => {
    // ponytail: a batch of permanents that entered together is silenced only when all of them are creatures.
    hooks(cardDef).noTrigger = (game, _source, on, event) =>
      on === 'enteredTogether'
        ? event.perms.every((permanent: any) => game.isCreature(permanent))
        : ['etb', 'etbUntapped', 'creatureEnters', 'enters', 'landfall'].includes(on) && game.isCreature(event.perm);
  });
  defineCard('Satoru, the Infiltrator', cardDef => {
    const line = row(cardDef, 'Whenever');
    // Satoru and the other nontoken creatures of its controller's among those that entered together.
    const counted = (game: G, holder: any, perms: any[]) =>
      perms.filter(
        (permanent: any) =>
          permanent === holder || (permanent.ctrl === holder.ctrl && !permanent.token && game.isCreature(permanent)),
      );
    const draw = line.slice(line.lastIndexOf(', ') + 3);
    trig(
      cardDef,
      'enteredTogether',
      { ...scripted(`D${draw}`), text: rest(line) },
      {
        when: (game, holder, event) => {
          const them = counted(game, holder, event.perms);
          return (
            them.length > 0 &&
            them.every((permanent: any) => !(permanent.cast?.by !== undefined && permanent.cast.spent?.length))
          );
        },
      },
    );
  });
  defineCard('Assimilation Aegis', cardDef => {
    const line = row(cardDef, 'becomes attached');
    trig(
      cardDef,
      'attached',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const aegis = game.perm(ctx.source);
          const host = ctx.ev.to;
          const exiled = (aegis?.held ?? []).filter(
            (card: any) => game.players[card.owner].exile.includes(card) && def(card.name).types.includes('creature'),
          );
          if (!aegis || !game.here(host) || aegis.attached !== host.id || !exiled.length) {
            return;
          }
          const copy = (card: any) =>
            game.becomeCopy(host, card.name, {
              until: (inner: G) => !inner.here(aegis) || !inner.here(host) || aegis.attached !== host.id,
            });
          game.pickCards(ctx.ctrl, 'Choose the creature card it becomes a copy of.', exiled, 1, 1, ([card]: any[]) =>
            copy(card),
          );
        }),
      ),
      { when: (game, holder, event) => event.perm === holder && game.isCreature(event.to) },
    );
  });
  defineCard('Eriette, the Beguiler', cardDef => {
    const line = row(cardDef, 'becomes attached');
    // An Aura of hers attached to a nonland permanent of an opponent's whose mana value is no greater than its own.
    const takes = (game: G, holder: any, aura: any, target: any) =>
      aura.ctrl === holder.ctrl &&
      game.subtypes(aura).includes('Aura') &&
      target.ctrl !== holder.ctrl &&
      !game.hasType(target, 'land') &&
      game.defOf(target).mv <= game.defOf(aura).mv;
    trig(
      cardDef,
      'attached',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const { perm: aura, to: target } = ctx.ev;
          if (!game.here(aura) || !game.here(target) || aura.attached !== target.id) {
            return;
          }
          game.controlFor(target, ctx.ctrl, (inner: G) => !inner.here(aura) || aura.attached !== target.id);
        }),
      ),
      { when: (game, holder, event) => takes(game, holder, event.perm, event.to) },
    );
  });
}

export const otj: SetPlugin = {
  code: 'otj',
  name: 'Outlaws of Thunder Junction',
  requires: ['standard'],
  data: false,
  mechanics: [crew, keywordCounterMechanic, plot, plotOnResolve, saddle, spree],
  cards: finishCards,
};
