// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { def, parseCost, quotedDef, TOKENS, tokenName } from '../cards.ts';
import { costText } from '../engine/types.ts';
import { casualty } from '../mechanics/casualty.ts';
import { flipCoins } from '../mechanics/coin.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { paradigm } from '../mechanics/paradigm.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  anyNumber,
  battlefield,
  boost,
  both,
  type Ctx,
  colorsSpent,
  createNamed,
  creatures,
  defineCard,
  eitherCost,
  eot,
  exileFromGraveyard,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lifeX,
  makeMode,
  manaCost,
  manaSpent,
  mine,
  namedToken,
  names,
  OPP,
  scripted,
  search,
  searchRevealed,
  spell,
  tapN,
  targetPerms,
  thisTurn,
  trig,
  xSlots,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ reading a card's own wording

  // Text the way the compiler reads it: no reminder text, and "~" where the card names itself.
  const tidy = (cardDef: CardDef, text: string) =>
    text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Vehicle|token|permanent|spell|planeswalker)\b/gi, '~');
  // The line of the card that contains a snippet, as printed, for showing to the players.
  const row = (cardDef: CardDef, has: string) => {
    const found = cardDef.text.split('\n').find(line => line.includes(has));
    if (found === undefined) {
      throw new Error(`hand-written card: ${cardDef.name} has no line with "${has}"`);
    }
    return found;
  };
  // What a triggered ability does: its line without the condition in front of the first comma.
  const rest = (text: string) => text.slice(text.indexOf(', ') + 2);
  const sentences = (line: string) => line.split(/(?<=\.) /);
  // The mana an activated ability's line asks for: the symbols it starts with.
  const manaOf = (line: string) => parseCost(line.match(/^(?:\{[^}]+\})+/)![0]);
  // A mode that does what a slice of the card's text says, shown to the players as the whole line.
  const worded = (text: string, slice: string): Mode => ({ ...scripted(slice), text });
  // The effect of a triggered ability's line, compiled from that line.
  const does = (cardDef: CardDef, has: string): Mode =>
    worded(row(cardDef, has), rest(tidy(cardDef, row(cardDef, has))));

  // ------------------------------------------------------------------ questions about the game

  // A spell's colours: those of its card, or of its mana cost for the copy a prepared creature casts.
  const coloursOf = (cardDef: CardDef) =>
    new Set([...cardDef.colors, ...cardDef.cost.pips.flat().filter(symbol => 'WUBRG'.includes(symbol))]);
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  const playerOf = (ref?: string | null) => (ref?.match(/^P[01]$/) ? +ref[1] : undefined);
  const gained = (game: G, me: number) => (game.players[me].stats.lifeGained ?? 0) > 0;
  const died = (game: G) => game.players[0].stats.died ?? 0;
  const spellCards = (game: G, me: number) =>
    game.players[me].graveyard.filter((card: any) => isSpellCard(def(card.name)));
  // True while the life gain being announced is the player's first this turn. The engine writes the gain to the
  // log, adds it to the turn's total and only then announces it, so the gain is the first one exactly when the
  // amount in the newest log line is the whole of the turn's total.
  const firstGain = (game: G, me: number) => {
    const amount = game.log.at(-1)?.text?.match(/ gains (\d+) life \(now /)?.[1];
    return amount !== undefined && +amount === game.players[me].stats.lifeGained;
  };
  // Permanents that may be targeted and pass a test the filter words cannot express. The filter keeps emblems
  // out, which share the battlefield list but are not permanents, and the test is given the triggering event.
  const where = (
    desc: string,
    test: (game: G, permanent: any, ctrl: number, source?: string, event?: any) => boolean,
    overrides: Partial<TargetSpec> = {},
  ): TargetSpec => ({
    zone: 'bf',
    desc,
    pick: (game, ctrl, source, event) =>
      game
        .candidates({ zone: 'bf', filter: { types: ['permanent'] } }, ctrl, source)
        .filter((id: string) => test(game, game.perm(id), ctrl, source, event)),
    ...overrides,
  });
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
  // The permanents among some targets, each once: an ability or a prepared spell has no check as it is put on
  // the stack, so one object named twice is read as that one object.
  const permsOf = (game: G, ids: (string | null)[]) =>
    [...new Set(ids.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);

  // ------------------------------------------------------------------ tokens

  const INKLING = tokenName('Inkling', 1, 1, ['W', 'B'], ['Inkling'], false, ['flying']);
  const FRACTAL = tokenName('Fractal', 0, 0, ['G', 'U'], ['Fractal'], false, []);
  // Creates n of a named token the way a "create" effect does, so that effects changing how many are made apply.
  const create = (game: G, me: number, name: string, n = 1, extra: any = {}) =>
    game.createTokens(me, [{ name, n, opts: extra }]);
  // A 0/0 Fractal with n +1/+1 counters put on it.
  const fractal = (game: G, me: number, n: number) => create(game, me, FRACTAL, 1, { counters: { '+1/+1': n } });
  // The Pest token has an ability, which every card that makes one quotes.
  const pest = (cardDef: CardDef) => {
    if (!TOKENS.Pest) {
      const quoted = cardDef.text.match(/"([^"]+)"/)![1];
      namedToken('Pest', {
        types: ['creature'],
        subtypes: ['Pest'],
        colors: ['B', 'G'],
        power: 1,
        toughness: 1,
        typeLine: 'Token Creature — Pest',
        text: quoted,
        triggers: [{ on: 'attacks', modes: [worded(quoted, 'You gain 1 life.')] }],
      });
    }
    return 'Pest';
  };

  // ------------------------------------------------------------------ shared effects

  const PREPARE: Effect = { op: 'prepare', t: 'self' };
  // "... this creature becomes prepared", for a trigger with nothing else to it.
  const becomesPrepared = (cardDef: CardDef, on: string, has: string, extra: Partial<Trigger> = {}) =>
    trig(cardDef, on, makeMode(row(cardDef, has), [], PREPARE), extra);
  const prepSpell = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
    cardDef.prep!.modes = [makeMode(cardDef.prep!.text, targets, ...effects)];
  };
  // Exiles a permanent and returns its card to the battlefield under its owner's control.
  const flicker = (game: G, permanent: any, extra: any = {}) => {
    const { card, token } = permanent;
    game.leave(permanent, 'exile');
    if (!token && game.players[card.owner].exile.includes(card) && game.take(card)) {
      game.enter(card, card.owner, extra);
    }
  };
  // Casts a card without paying for it; the spell is exiled when it leaves the stack.
  const castThenExile = (game: G, playerIndex: number, card: any) =>
    game.castFree(playerIndex, card, { exileAfter: true });
  // Puts cards on the bottom of their owner's library in an order that player chooses.
  const bottomInOrder = (game: G, me: number, cards: any[]) => {
    if (cards.length < 2) {
      for (const card of cards) {
        game.players[me].library.push(card);
      }
      return;
    }
    game.pickCards(me, 'Choose the next card to put on the bottom of your library.', cards, 1, 1, ([card]: any[]) => {
      game.players[me].library.push(card);
      bottomInOrder(
        game,
        me,
        cards.filter(other => other !== card),
      );
    });
  };
  // The owner of a permanent puts it on the top or the bottom of their library.
  const topOrBottom = (game: G, permanent: any) =>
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
  // Returns a card from a graveyard to the battlefield under a player's control, if it is still there.
  const raise = (game: G, id: string | null | undefined, ctrl: number, extra: any = {}) => {
    const card = game.gyCard(id);
    if (!card || !game.take(card)) {
      return undefined;
    }
    game.enter(card, ctrl, extra);
    return card;
  };

  // ------------------------------------------------------------------ the set's ability words

  // Repartee: you cast an instant or sorcery spell with a creature among its targets.
  const repartee = (game: G, source: any, event: any) =>
    event.player === source.ctrl &&
    isSpellCard(event.d) &&
    event.item.targets.some((id: string | null) => {
      const permanent = game.perm(id);
      return !!permanent && game.isCreature(permanent);
    });
  const onRepartee = (cardDef: CardDef, mode: Mode = does(cardDef, 'Repartee')) =>
    trig(cardDef, 'cast', mode, { when: repartee });
  const yourSpell = (_game: G, source: any, event: any) => event.player === source.ctrl && isSpellCard(event.d);
  const lesson = (cardDef: CardDef) => flag(cardDef, 'paradigm');
  // Increment: you cast a spell and the mana spent on it is greater than this creature's power or its toughness.
  // That condition is asked again as the ability resolves, against the creature as it is then.
  const outgrown = (game: G, permanent: any, item: any) =>
    manaSpent(item.spent) > Math.min(game.power(permanent), game.toughness(permanent));
  const increment = (cardDef: CardDef) =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Increment'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent && outgrown(game, permanent, ctx.ev.item)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
      { when: (game, source, event) => event.player === source.ctrl && outgrown(game, source, event.item) },
    );

  // ------------------------------------------------------------------ colourless

  defineCard('The Dawning Archaic', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => spellCards(game, playerIndex).length;
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [graveyardTarget('an instant or sorcery card in your graveyard', isSpellCard)],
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
    );
  });
  defineCard('Together as One', cardDef => {
    cardDef.spendColors = true;
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }, { zone: 'any' }],
        fn((game, ctx) => {
          const n = colorsSpent(ctx.item?.spent);
          for (const effect of [
            { op: 'draw', n, t: 0 },
            { op: 'damage', n, t: 1 },
            { op: 'life', n },
          ]) {
            game.exec(effect, ctx);
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ white

  defineCard("Ajani's Response", cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
  });
  defineCard('Antiquities on the Loose', cardDef => {
    const line = row(cardDef, 'Spirit');
    const [tokens, then] = sentences(tidy(cardDef, line));
    const counters = scripted(rest(then)).effects;
    spell(
      cardDef,
      makeMode(
        line,
        [],
        ...scripted(tokens).effects,
        // A copy was never cast, so it has no zone it was cast from.
        fn((game, ctx) => {
          if (ctx.item?.from && ctx.item.from !== 'hand') {
            for (const effect of counters) {
              game.exec(effect, ctx);
            }
          }
        }),
      ),
    );
  });
  defineCard('Daydream', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            flicker(game, permanent, { counters: { '+1/+1': 1 } });
          }
        }),
      ),
    ),
  );
  defineCard('Elite Interceptor // Rejoinder', cardDef =>
    prepSpell(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.choose(
          ctx.ctrl,
          `Tap or untap ${game.label(permanent)}?`,
          [
            { id: 'tap', label: 'Tap it' },
            { id: 'untap', label: 'Untap it' },
            { id: 'neither', label: 'Neither' },
          ],
          1,
          1,
          ([id]: string[]) => {
            if (!game.here(permanent)) {
              return;
            }
            if (id === 'tap') {
              game.tap(permanent);
            } else if (id === 'untap') {
              game.untap(permanent);
            }
          },
        );
      }),
      { op: 'draw', n: 1 },
    ),
  );
  defineCard('Emeritus of Truce // Swords to Plowshares', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const maker = playerOf(ctx.targets[0]);
          if (maker === undefined) {
            return;
          }
          // The creatures are counted once the token is there, which waits for any question about token replacements.
          game.createTokens(maker, [{ name: INKLING, n: 1 }], () => {
            if (creatures(game, 1 - ctx.ctrl).length > creatures(game, ctx.ctrl).length) {
              game.exec(PREPARE, ctx);
            }
          });
        }),
      ),
    );
    prepSpell(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const power = game.power(permanent);
        game.leave(permanent, 'exile');
        game.life(permanent.ctrl, Math.max(0, power));
      }),
    );
  });
  defineCard('Erode', cardDef =>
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
          const { ctrl } = permanent;
          game.destroy(permanent);
          game.may(ctrl, 'Search your library for a basic land card to put onto the battlefield tapped?', () =>
            search(
              game,
              ctrl,
              'a basic land card',
              found => found.basic && isLand(found),
              card => game.enter(card, ctrl, { tapped: true }),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Graduation Day', cardDef => onRepartee(cardDef));
  defineCard('Informed Inkwright', cardDef => onRepartee(cardDef));
  defineCard('Inkshape Demonstrator', cardDef => onRepartee(cardDef));
  defineCard('Joined Researchers // Secret Rendezvous', cardDef => {
    const behind = (game: G, me: number) => game.players[1 - me].hand.length > game.players[me].hand.length;
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => behind(game, ctx.ctrl) && game.exec(PREPARE, ctx)),
      ),
      { when: (game, source) => behind(game, source.ctrl) },
    );
    prepSpell(
      cardDef,
      [OPP],
      fn((game, ctx) => {
        const opponent = playerOf(ctx.targets[0]);
        if (opponent === undefined) {
          return;
        }
        game.draw(ctx.ctrl, 3);
        game.draw(opponent, 3);
      }),
    );
  });
  defineCard('Owlin Historian', cardDef => trig(cardDef, 'leftGraveyard', does(cardDef, 'leave your graveyard')));
  defineCard('Practiced Offense', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'counter'),
        [{ zone: 'player' }, battlefield('creature')],
        fn((game, ctx) => {
          const owner = playerOf(ctx.targets[0]);
          if (owner === undefined) {
            return;
          }
          for (const permanent of creatures(game, owner)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[1]);
          if (!permanent) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Which does ${game.label(permanent)} gain until end of turn?`,
            [
              { id: 'double strike', label: 'Double strike' },
              { id: 'lifelink', label: 'Lifelink' },
            ],
            1,
            1,
            ([keyword]: string[]) => eot(permanent, { kws: [keyword] }),
          );
        }),
      ),
    ),
  );
  defineCard('Rapier Wit', cardDef =>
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
          game.tap(permanent);
          if (game.active === ctx.ctrl) {
            game.putCounters(permanent, 'stun', 1);
          }
        }),
        { op: 'draw', n: 1 },
      ),
    ),
  );
  defineCard('Rehearsed Debater', cardDef => onRepartee(cardDef));
  defineCard('Restoration Seminar', lesson);
  defineCard('Spiritcall Enthusiast // Scrollboost', cardDef => {
    // Tokens that enter together are one event, so a trigger of this still waiting to go on the stack covers them.
    becomesPrepared(cardDef, 'enters', 'tokens', {
      when: (game, source, event) =>
        event.perm.token &&
        event.perm.ctrl === source.ctrl &&
        !game.trigQ.some((queued: any) => queued.source === source.id && queued.trig.on === 'enters'),
    });
    prepSpell(
      cardDef,
      [battlefield('creature', { group: 'boost' }), battlefield('creature', { optional: true, group: 'boost' })],
      fn((game, ctx) => {
        for (const permanent of permsOf(game, ctx.targets)) {
          eot(permanent, { p: 2, t: 2 });
        }
      }),
    );
  });
  defineCard('Stirring Hopesinger', cardDef => onRepartee(cardDef));
  defineCard('Summoned Dromedary', cardDef => {
    cardDef.zoneAbs ??= [];
    const line = row(cardDef, 'Return');
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: manaOf(line) },
        text: line,
        sorcery: true,
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              if (game.same(ctx.paid.ref)) {
                game.move(ctx.paid.card, 'hand');
              }
            }),
          ),
        ],
      },
    });
  });

  // ------------------------------------------------------------------ blue

  defineCard('Echocasting Symposium', cardDef => {
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'copy'),
        [{ zone: 'player' }, battlefield('creature you control')],
        fn((game, ctx) => {
          const maker = playerOf(ctx.targets[0]);
          const permanent = game.perm(ctx.targets[1]);
          if (maker !== undefined && permanent) {
            game.copyToken(permanent, maker);
          }
        }),
      ),
    );
    lesson(cardDef);
  });
  defineCard('Emeritus of Ideation // Ancestral Recall', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const { graveyard } = game.players[ctx.ctrl];
          if (graveyard.length < 8) {
            return;
          }
          game.may(ctx.ctrl, 'Exile eight cards from your graveyard to prepare this creature?', () =>
            game.pickCards(
              ctx.ctrl,
              'Choose eight cards in your graveyard to exile.',
              graveyard,
              8,
              8,
              (cards: any[]) => {
                for (const card of cards) {
                  game.move(card, 'exile');
                }
                game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)} from their graveyard.`);
                game.exec(PREPARE, ctx);
              },
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Encouraging Aviator // Jump', cardDef => becomesPrepared(cardDef, 'attacks', 'attacks'));
  defineCard('Essence Scatter', cardDef =>
    spell(
      cardDef,
      makeMode(cardDef.text, [{ zone: 'stack', filter: { types: ['creature'] } }], { op: 'counter', t: 0 }),
    ),
  );
  defineCard('Flow State', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          if (!top.length) {
            return;
          }
          const kinds = spellCards(game, ctx.ctrl).flatMap((card: any) => def(card.name).types);
          const take = kinds.includes('instant') && kinds.includes('sorcery') ? 2 : 1;
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose ${take} to put into your hand; the rest go on the bottom of your library.`,
            top,
            take,
            take,
            (cards: any[]) => {
              player.hand.push(...cards);
              bottomInOrder(
                game,
                ctx.ctrl,
                top.filter((card: any) => !cards.includes(card)),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Fractal Anomaly', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => fractal(game, ctx.ctrl, game.players[ctx.ctrl].stats.drawn ?? 0)),
      ),
    ),
  );
  defineCard('Harmonized Trio // Brainstorm', cardDef => {
    const others = (game: G, permanent: any, playerIndex: number) =>
      creatures(game, playerIndex).filter((other: any) => !other.tapped && other !== permanent);
    const line = row(cardDef, 'Tap two');
    ability(
      cardDef,
      line,
      {
        tap: true,
        extra: {
          can: (game, permanent, playerIndex) => others(game, permanent, playerIndex).length >= 2,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose two untapped creatures you control to tap.',
              others(game, permanent, playerIndex),
              2,
              2,
              (permanents: any[]) => {
                for (const other of permanents) {
                  game.tap(other);
                }
                next();
              },
            ),
        },
      },
      makeMode(line, [], PREPARE),
    );
    prepSpell(
      cardDef,
      [],
      { op: 'draw', n: 3 },
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        // The first card chosen goes under the second, so the second is the top card of the library.
        const putBack = (left: number) => {
          if (!left || !player.hand.length) {
            return;
          }
          game.pickCards(
            ctx.ctrl,
            `Put a card from your hand on top of your library (${left} to go; the last one you choose ends up on top).`,
            player.hand,
            1,
            1,
            ([card]: any[]) => {
              game.move(card, 'top');
              putBack(left - 1);
            },
          );
        };
        putBack(2);
      }),
    );
  });
  defineCard('Homesickness', cardDef => {
    const creature = battlefield('creature', { optional: true });
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }, creature, creature],
        { op: 'draw', n: 2, t: 0 },
        // A spell cast without paying for it skips the check below, so the same creature named twice counts once.
        fn((game, ctx) => {
          for (const permanent of permsOf(game, ctx.targets.slice(1))) {
            game.tap(permanent);
            game.putCounters(permanent, 'stun', 1);
          }
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Matterbending Mage', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl && !!event.d.cost.x },
    ),
  );
  defineCard('Orysa, Tide Choreographer', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      creatures(game, playerIndex).reduce((total: number, permanent: any) => total + game.toughness(permanent), 0) >= 10
        ? 3
        : 0;
  });
  defineCard('Procrastinate', cardDef =>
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
          game.tap(permanent);
          game.putCounters(permanent, 'stun', 2 * (ctx.x ?? 0));
        }),
      ),
    ),
  );
  defineCard('Run Behind', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) =>
      game.combat?.attackers.some((attack: any) => attack.id === targets[0]) ? 1 : 0;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'owner'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            topOrBottom(game, permanent);
          }
        }),
      ),
    );
  });
  defineCard('Skycoach Conductor // All Aboard', cardDef =>
    prepSpell(
      cardDef,
      [
        where(
          'a non-Pilot creature you control',
          (game, permanent, ctrl) =>
            permanent.ctrl === ctrl && game.isCreature(permanent) && !game.subtypes(permanent).includes('Pilot'),
        ),
      ],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          flicker(game, permanent);
        }
      }),
    ),
  );
  defineCard('Wisdom of Ages', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          for (const card of spellCards(game, ctx.ctrl)) {
            game.move(card, 'hand');
          }
          player.noMax = 1e9;
          ctx.item!.exileAfter = true;
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard('Arnyn, Deathbloom Botanist', cardDef =>
    trig(cardDef, 'creatureDies', does(cardDef, 'dies'), {
      // As the creature last existed on the battlefield (CR 603.10a), with whatever left beside it still counted.
      when: (_game, source, event) =>
        event.perm.ctrl === source.ctrl && (event.lki.power <= 1 || event.lki.toughness <= 1),
    }),
  );
  defineCard('Decorum Dissertation', lesson);
  defineCard('Emeritus of Woe // Demonic Tutor', cardDef => {
    becomesPrepared(cardDef, 'endStep', 'end step', {
      when: (game, source, event) => event.player === source.ctrl && died(game) >= 2,
    });
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) =>
        search(
          game,
          ctx.ctrl,
          'a card',
          () => true,
          card => game.players[ctx.ctrl].hand.push(card),
        ),
      ),
    );
  });
  defineCard('End of the Hunt', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent === undefined) {
            return;
          }
          const pool = mine(
            game,
            opponent,
            permanent => game.isCreature(permanent) || game.hasType(permanent, 'planeswalker'),
          );
          const most = Math.max(...pool.map((permanent: any) => game.defOf(permanent).mv));
          game.pickPerms(
            opponent,
            'Choose a creature or planeswalker you control with the greatest mana value to exile.',
            pool.filter((permanent: any) => game.defOf(permanent).mv === most),
            1,
            1,
            ([permanent]: any[]) => permanent && game.leave(permanent, 'exile'),
          );
        }),
      ),
    ),
  );
  defineCard('Foolish Fate', cardDef =>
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
          const { ctrl } = permanent;
          game.destroy(permanent);
          if (gained(game, ctx.ctrl)) {
            game.life(ctrl, -3);
          }
        }),
      ),
    ),
  );
  defineCard('Forum Necroscribe', cardDef => onRepartee(cardDef));
  defineCard('Grave Researcher // Reanimate', cardDef => {
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        { op: 'surveil', n: 1 },
        fn((game, ctx) => {
          const count = game.players[ctx.ctrl].graveyard.filter((card: any) => isCreatureCard(def(card.name))).length;
          if (count >= 3) {
            game.exec(PREPARE, ctx);
          }
        }),
      ),
    );
    prepSpell(
      cardDef,
      [graveyardTarget('a creature card in a graveyard', isCreatureCard, false)],
      fn((game, ctx) => {
        const card = raise(game, ctx.targets[0], ctx.ctrl);
        if (card) {
          game.life(ctx.ctrl, -def(card.name).mv);
        }
      }),
    );
  });
  defineCard('Lecturing Scornmage', cardDef => onRepartee(cardDef));
  defineCard('Leech Collector // Bloodletting', cardDef =>
    becomesPrepared(cardDef, 'gainLife', 'gain life', {
      when: (game, source, event) => event.player === source.ctrl && firstGain(game, source.ctrl),
    }),
  );
  defineCard('Melancholic Poet', cardDef => onRepartee(cardDef));
  defineCard("Moseo, Vein's New Dean", cardDef => {
    const token = pest(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, token)),
      ),
    );
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'Infusion'),
        [
          {
            zone: 'gy',
            optional: true,
            desc: 'a creature card in your graveyard with mana value no greater than the life you gained this turn',
            pick: (game, ctrl) =>
              game.players[ctrl].graveyard
                .filter((card: any) => {
                  const found = def(card.name);
                  return isCreatureCard(found) && found.mv <= (game.players[ctrl].stats.lifeGained ?? 0);
                })
                .map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl)),
      ),
      { when: (game, source, event) => event.player === source.ctrl && gained(game, source.ctrl) },
    );
  });
  defineCard("Poisoner's Apprentice", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Infusion'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && gained(game, ctx.ctrl)) {
            eot(permanent, { p: -4, t: -4 });
          }
        }),
      ),
    ),
  );
  defineCard('Postmortem Professor', cardDef => {
    cardDef.zoneAbs ??= [];
    const line = row(cardDef, 'Return');
    const fuel = (game: G, card: any, playerIndex: number) =>
      spellCards(game, playerIndex).filter((other: any) => other !== card);
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: {
          mana: manaOf(line),
          extra: {
            can: (game, holder, playerIndex) => fuel(game, holder.card, playerIndex).length > 0,
            pay: (game, holder, playerIndex, _paid, next) =>
              game.pickCards(
                playerIndex,
                'Choose an instant or sorcery card in your graveyard to exile.',
                fuel(game, holder.card, playerIndex),
                1,
                1,
                ([card]: any[]) => {
                  game.move(card, 'exile');
                  next();
                },
              ),
          },
        },
        text: line,
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              if (game.same(ctx.paid.ref)) {
                raise(game, ctx.paid.card.id, ctx.ctrl);
              }
            }),
          ),
        ],
      },
    });
  });
  defineCard('Pox Plague', cardDef => {
    const half = (n: number) => Math.floor(Math.max(0, n) / 2);
    // Each player in turn order, the active player first.
    const inTurn = (game: G, apply: (playerIndex: number, next: () => void) => void) =>
      apply(game.active, () => apply(1 - game.active, () => {}));
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn(game => {
          for (const playerIndex of [game.active, 1 - game.active]) {
            game.life(playerIndex, -half(game.players[playerIndex].life));
          }
        }),
        fn(game => {
          const chosen: [number, any[]][] = [];
          inTurn(game, (playerIndex, next) => {
            const { hand } = game.players[playerIndex];
            const count = half(hand.length);
            game.pickCards(playerIndex, `Discard ${count} card(s).`, hand, count, count, (cards: any[]) => {
              chosen.push([playerIndex, cards]);
              if (chosen.length === 2) {
                for (const [who, list] of chosen) {
                  game.discardCards(who, list);
                }
              }
              next();
            });
          });
        }),
        fn(game => {
          const chosen: [number, any[]][] = [];
          let asked = 0;
          inTurn(game, (playerIndex, next) => {
            // Emblems share the battlefield list but are not permanents.
            const owned = mine(game, playerIndex, permanent => game.hasType(permanent, 'permanent'));
            const count = half(owned.length);
            game.pickPerms(
              playerIndex,
              `Sacrifice ${count} permanent(s).`,
              owned.filter((permanent: any) => game.canSacrifice(permanent)),
              count,
              count,
              (permanents: any[]) => {
                chosen.push([playerIndex, permanents]);
                asked += 1;
                if (asked === 2) {
                  game.sacrificeAll(chosen.flatMap(([, list]) => list));
                }
                next();
              },
            );
          });
        }),
      ),
    );
  });
  defineCard('Pull from the Grave', cardDef => {
    const creature = graveyardTarget('a creature card in your graveyard', isCreatureCard, true, true);
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [creature, creature],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const card = game.gyCard(id);
            if (card) {
              game.move(card, 'hand');
            }
          }
        }),
        { op: 'life', n: 2 },
      ),
    );
    distinct(cardDef);
  });
  defineCard('Scathing Shadelock // Venomous Words', cardDef => becomesPrepared(cardDef, 'main1', 'first main phase'));
  defineCard('Send in the Pest', cardDef => {
    const token = pest(cardDef);
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        { op: 'discard', n: 1, each: 'opp' },
        fn((game, ctx) => createNamed(game, ctx.ctrl, token)),
      ),
    );
  });
  defineCard('Tragedy Feaster', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'Infusion'),
        [],
        fn((game, ctx) => {
          if (!gained(game, ctx.ctrl)) {
            game.exec({ op: 'sacrifice', filter: { types: ['permanent'] } }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Ulna Alley Shopkeep', cardDef =>
    boost(cardDef, (game, source, permanent) => permanent === source && gained(game, source.ctrl) && { p: 2 }),
  );
  defineCard('Withering Curse', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          if (!gained(game, ctx.ctrl)) {
            game.exec({ op: 'pump', all: true, other: false, p: -2, tt: -2, kws: [] }, ctx);
            return;
          }
          game.destroyAll(game.battlefield.filter((each: any) => game.isCreature(each)));
        }),
      ),
    ),
  );
  // ------------------------------------------------------------------ red

  // The nth bulleted choice of a modal card, as printed without its bullet.
  const bullet = (cardDef: CardDef, n: number) => {
    const bullets = cardDef.text.split('\n').filter(line => line.startsWith('• '));
    return bullets[n].slice(2);
  };
  const bulletMode = (cardDef: CardDef, n: number) => worded(bullet(cardDef, n), tidy(cardDef, bullet(cardDef, n)));
  // The instant and sorcery spells a player has cast this turn.
  // ponytail: the engine counts spells and noncreature spells a turn but not these, so this reads the log line the
  // engine writes for every cast, and finds the card by the longest name the line starts with.
  const spellsCast = (game: G, me: number) => {
    const start = `${game.pname(me)} casts `;
    let count = 0;
    for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn; i -= 1) {
      const text: string = game.log[i].kind === 'event' ? (game.log[i].text ?? '') : '';
      if (text.startsWith(start)) {
        let name = text.slice(start.length).split(', the prepared spell of ')[0].replace(/\.$/, '');
        while (name && !def(name)) {
          name = name.slice(0, Math.max(0, name.lastIndexOf(' ')));
        }
        if (name && isSpellCard(def(name))) {
          count += 1;
        }
      }
    }
    return count;
  };
  const dealt = (game: G, ctx: Ctx, permanent: any, n: number) =>
    game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));

  defineCard('Ancestral Anger', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const buried = game.players[ctx.ctrl].graveyard.filter((card: any) => card.name === cardDef.name).length;
          if (permanent) {
            eot(permanent, { p: 1 + buried, kws: ['trample'] });
          }
        }),
        { op: 'draw', n: 1 },
      ),
    ),
  );
  defineCard('Artistic Process', cardDef =>
    spell(
      cardDef,
      bulletMode(cardDef, 0),
      makeMode(
        bullet(cardDef, 1),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            dealt(game, ctx, permanent, 2);
          }
        }),
      ),
      bulletMode(cardDef, 2),
    ),
  );
  defineCard('Duel Tactics', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'damage'),
        [battlefield('creature')],
        { op: 'damage', n: 1, t: 0 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ["can't block"] },
      ),
    ),
  );
  defineCard('Emeritus of Conflict // Lightning Bolt', cardDef => {
    becomesPrepared(cardDef, 'cast', 'third spell', {
      when: (game, source, event) => event.player === source.ctrl && game.players[source.ctrl].stats.spells === 3,
    });
    // Shown to the players under the spell's own name.
    cardDef.prep!.modes = cardDef.prep!.modes.map(mode => ({ ...mode, text: cardDef.prep!.text }));
  });
  defineCard('Flashback', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [graveyardTarget('an instant or sorcery card in your graveyard', isSpellCard)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          // CR 118.6: a card with no mana cost has a flashback cost that cannot be paid.
          if (!card || !def(card.name).manaCost) {
            return;
          }
          // ponytail: an effect gives a card one permission at a time, so this replaces one an effect gave the card
          // earlier in the turn (its own flashback is kept, and the caster picks one with "permit").
          game.grant(card, {
            by: ctx.ctrl,
            zone: 'graveyard',
            until: game.turn,
            cost: def(card.name).cost,
            exile: true,
            spellOnly: true,
          });
          game.event(`${card.name} gains flashback until end of turn.`);
        }),
      ),
    ),
  );
  defineCard('Garrison Excavator', cardDef => trig(cardDef, 'leftGraveyard', does(cardDef, 'leave your graveyard')));
  defineCard('Heated Argument', cardDef =>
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
          const { ctrl } = permanent;
          dealt(game, ctx, permanent, 6);
          game.pickCards(
            ctx.ctrl,
            `You may exile a card from your graveyard to have ${cardDef.name} deal 2 damage to ${game.pname(ctrl)}.`,
            game.players[ctx.ctrl].graveyard,
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} from their graveyard.`);
              game.damagePlayer(ctrl, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
            },
          );
        }),
      ),
    ),
  );
  defineCard('Impractical Joke', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature or planeswalker', { optional: true })],
        fn((game, ctx) => {
          game.players[ctx.ctrl].stats.noPrevent = 1;
        }),
        { op: 'damage', n: 3, t: 0 },
      ),
    ),
  );
  defineCard('Improvisation Capstone', cardDef => {
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const cards: any[] = [];
          let total = 0;
          while (total < 4 && player.library.length) {
            const card = player.library.shift();
            cards.push(card);
            player.exile.push(card);
            total += def(card.name).mv;
          }
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          game.castAmong(ctx.ctrl, cards);
        }),
      ),
    );
    lesson(cardDef);
  });
  defineCard('Maelstrom Artisan // Rocket Volley', cardDef =>
    prepSpell(
      cardDef,
      [where('a nonbasic land', (game, permanent) => game.hasType(permanent, 'land') && !game.defOf(permanent).basic)],
      { op: 'destroy', t: 0 },
    ),
  );
  defineCard('Mica, Reader of Ruins', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever you cast'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            `You may sacrifice an artifact to copy ${ctx.ev.item.name}.`,
            mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'artifact') && game.canSacrifice(permanent)),
            0,
            1,
            ([artifact]: any[]) => {
              if (!artifact || !game.sacrifice(artifact)) {
                return;
              }
              if (game.stack.includes(ctx.ev.item)) {
                game.copySpell(ctx.ev.item, ctx.ctrl);
              }
            },
          ),
        ),
      ),
      { when: yourSpell },
    ),
  );
  defineCard('Pigment Wrangler // Striking Palette', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => {
        // A delayed trigger for the rest of the turn that goes off once.
        let waiting = true;
        game.turnTrigs.push({
          on: 'cast',
          test: (event: any) => waiting && event.player === ctx.ctrl && isSpellCard(event.d),
          ctrl: ctx.ctrl,
          name: cardDef.prep!.name,
          text: cardDef.prep!.text,
          fn: (event: any) => {
            if (game.stack.includes(event.item)) {
              game.copySpell(event.item, ctx.ctrl);
            }
          },
        });
        const armed = game.turnTrigs.at(-1);
        const { test } = armed;
        armed.test = (event: any) => {
          if (!test(event)) {
            return false;
          }
          waiting = false;
          return true;
        };
      }),
    ),
  );
  defineCard('Seize the Spoils', cardDef => {
    // ponytail: the discard is asked for right after the spell goes on the stack, before anyone can respond, as
    // the other sets do for this additional cost.
    hooks(cardDef).castable = (game, playerIndex) => {
      const { hand } = game.players[playerIndex];
      return hand.length - (hand.some((card: any) => card.name === cardDef.name) ? 1 : 0) > 0
        ? null
        : `${cardDef.name} needs another card in your hand to discard.`;
    };
    hooks(cardDef).onCast = (game, item) => {
      if (item.uncast) {
        return;
      }
      game.pickCards(
        item.ctrl,
        `Discard a card as an additional cost to cast ${cardDef.name}.`,
        game.players[item.ctrl].hand,
        1,
        1,
        (cards: any[]) => game.discardCards(item.ctrl, cards),
      );
    };
  });
  defineCard('Steal the Show', cardDef => {
    const wheel = makeMode(
      bullet(cardDef, 0),
      [{ zone: 'player' }],
      fn((game, ctx) => {
        const chosen = playerOf(ctx.targets[0]);
        if (chosen === undefined) {
          return;
        }
        const { hand } = game.players[chosen];
        game.pickCards(
          chosen,
          'Discard any number of cards, then draw that many.',
          hand,
          0,
          hand.length,
          (cards: any[]) => {
            game.discardCards(chosen, cards);
            game.draw(chosen, cards.length);
          },
        );
      }),
    );
    const burn = makeMode(
      bullet(cardDef, 1),
      [battlefield('creature or planeswalker')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          dealt(game, ctx, permanent, spellCards(game, ctx.ctrl).length);
        }
      }),
    );
    spell(cardDef, wheel, burn, both(wheel, burn));
  });

  // ------------------------------------------------------------------ green

  // Looks at the top n cards, may reveal up to `max` that pass the test, and puts the rest on the bottom at random.
  const dig = (
    game: G,
    me: number,
    n: number,
    max: number,
    what: string,
    test: (cardDef: CardDef) => boolean,
    take: (card: any) => void,
  ) => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      me,
      `You look at ${names(top)}. You may reveal ${what} from among them; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
      0,
      max,
      (cards: any[]) => {
        if (cards.length) {
          game.event(`${player.name} reveals ${names(cards)}.`);
        }
        game.bottomRandom(
          me,
          top.filter((card: any) => !cards.includes(card)),
        );
        for (const card of cards) {
          take(card);
        }
      },
    );
  };
  const creatureOrLand = (cardDef: CardDef) => isCreatureCard(cardDef) || isLand(cardDef);

  defineCard('Ambitious Augmenter', cardDef => {
    increment(cardDef);
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          // The counters it had as it last existed on the battlefield, every kind of them.
          const had = Object.entries(ctx.ev.perm.counters as Record<string, number>).filter(([, n]) => n > 0);
          createNamed(game, ctx.ctrl, FRACTAL, {
            afterEntering: (token: any) => {
              for (const [kind, n] of had) {
                game.putCounters(token, kind, n);
              }
            },
          });
        }),
      ),
      { when: (_game, source, event) => event.perm === source && hasCounter(source) },
    );
  });

  defineCard('Burrog Barrage', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature you control'), battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          // This spell is one of the casts counted, unless it is a copy that was never cast.
          if (spellsCast(game, ctx.ctrl) > (ctx.item?.uncast ? 0 : 1)) {
            eot(permanent, { p: 1 });
          }
          const other = game.perm(ctx.targets[1]);
          if (other) {
            game.damagePerm(other, game.power(permanent), game.kws(permanent), permanent.ctrl, permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Chelonian Tackle', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature you control'), battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { t: 10 });
          if (game.perm(ctx.targets[1])) {
            game.exec({ op: 'fight', t: 0, t2: 1 }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Comforting Counsel', cardDef => {
    trig(
      cardDef,
      'gainLife',
      makeMode(row(cardDef, 'gain life'), [], { op: 'counters', n: 1, t: 'self', kind: 'growth' }),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        (source.counters.growth ?? 0) >= 5 &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: 3, t: 3 },
    );
  });
  defineCard('Efflorescence', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature')],
        { op: 'counters', n: 2, t: 0, kind: '+1/+1' },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && gained(game, ctx.ctrl)) {
            eot(permanent, { kws: ['trample', 'indestructible'] });
          }
        }),
      ),
    ),
  );
  defineCard('Emeritus of Abundance // Regrowth', cardDef => {
    const landed = (game: G, me: number) => game.lands(me).length >= 8;
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => landed(game, ctx.ctrl) && game.exec(PREPARE, ctx)),
      ),
      { when: (game, source, event) => event.perm === source && landed(game, source.ctrl) },
    );
    prepSpell(
      cardDef,
      [graveyardTarget('a card in your graveyard', () => true)],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card) {
          game.move(card, 'hand');
        }
      }),
    );
  });
  defineCard('Emil, Vastlands Roamer', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        (permanent.counters['+1/+1'] ?? 0) > 0 && { kws: ['trample'] },
    );
  });
  defineCard('Follow the Lumarets', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const two = gained(game, ctx.ctrl);
          dig(
            game,
            ctx.ctrl,
            4,
            two ? 2 : 1,
            two ? 'up to two creature and/or land cards' : 'a creature or land card',
            creatureOrLand,
            card => game.players[ctx.ctrl].hand.push(card),
          );
        }),
      ),
    ),
  );
  defineCard('Germination Practicum', lesson);
  defineCard("Lumaret's Favor", cardDef => {
    cardDef.castTrig = [
      makeMode(
        row(cardDef, 'Infusion'),
        [],
        fn((game, ctx) => {
          if (gained(game, ctx.ctrl) && game.stack.includes(ctx.ev.item)) {
            game.copySpell(ctx.ev.item, ctx.ctrl);
          }
        }),
      ),
    ];
  });
  defineCard('Pestbrood Sloth', cardDef => {
    const token = pest(cardDef);
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => create(game, ctx.ctrl, token, 2)),
      ),
    );
  });
  defineCard('Planar Engineering', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Sacrifice two lands.',
            game.lands(ctx.ctrl).filter((land: any) => game.canSacrifice(land)),
            2,
            2,
            (permanents: any[]) => {
              game.sacrificeAll(permanents);
            },
          ),
        ),
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'basic land cards',
            found => found.basic && isLand(found),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
            4,
          ),
        ),
      ),
    ),
  );
  defineCard('Slumbering Trudge', cardDef => {
    // X is 0 for one that was put onto the battlefield without being cast.
    hooks(cardDef).entering = (game, permanent) => {
      const chosen = permanent.cast?.x ?? 0;
      game.putCounters(permanent, 'stun', 3 - chosen);
      if (chosen <= 2) {
        permanent.tapped = true;
      }
    };
  });
  defineCard('Tenured Concocter', cardDef => {
    trig(
      cardDef,
      'targeted',
      makeMode(
        row(cardDef, 'becomes the target'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Draw a card?', () => game.draw(ctx.ctrl, 1))),
      ),
      { when: (_game, source, event) => event.perm === source && event.by !== source.ctrl },
    );
    boost(cardDef, (game, source, permanent) => permanent === source && gained(game, source.ctrl) && { p: 2 });
  });
  defineCard('Thornfist Striker', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        gained(game, source.ctrl) && { p: 1, kws: ['trample'] },
    ),
  );
  defineCard('Vastlands Scavenger // Bind to Life', cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => {
        const milled = game.mill(ctx.ctrl, 7);
        game.event(`${game.pname(ctx.ctrl)} mills ${names(milled)}.`);
        game.pickCards(
          ctx.ctrl,
          'Put a creature card from among the milled cards onto the battlefield.',
          milled.filter((card: any) => isCreatureCard(def(card.name))),
          1,
          1,
          ([card]: any[]) => {
            if (card) {
              raise(game, card.id, ctx.ctrl);
            }
          },
        );
      }),
    ),
  );
  defineCard("Zimone's Experiment", cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 5, 2, 'up to two creature and/or land cards', creatureOrLand, card => {
            if (isLand(def(card.name))) {
              game.enter(card, ctx.ctrl, { tapped: true });
            } else {
              game.players[ctx.ctrl].hand.push(card);
            }
          }),
        ),
      ),
    ),
  );
  // ------------------------------------------------------------------ two colours

  // Looks at the top n cards, puts one into hand and the rest where the card says.
  const lookAndKeep = (game: G, me: number, n: number, others: 'bottom' | 'graveyard') => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    game.pickCards(
      me,
      `You look at ${names(top)}. Choose one to put into your hand; the rest go ${others === 'graveyard' ? 'into your graveyard' : 'on the bottom of your library'}.`,
      top,
      1,
      1,
      ([card]: any[]) => {
        const left = top.filter((other: any) => other !== card);
        if (card) {
          player.hand.push(card);
        }
        if (others === 'graveyard') {
          for (const gone of left) {
            game.bury(gone);
          }
        } else {
          game.bottomRandom(me, left);
        }
      },
    );
  };
  // The turn through which "until the end of your next turn" lasts for a player.
  const nextTurnOf = (game: G, me: number) => game.turn + (game.active === me ? 2 : 1);
  // Cost: discard a card, or exile a card from your graveyard that passes a test.
  const discardOne = {
    can: (game: G, _permanent: any, playerIndex: number) => game.players[playerIndex].hand.length > 0,
    pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      game.pickCards(playerIndex, 'Choose a card to discard.', game.players[playerIndex].hand, 1, 1, (cards: any[]) => {
        game.discardCards(playerIndex, cards);
        next();
      }),
  };
  // An ability a card has while it is in a graveyard that returns it from there. CR 400.7: it does nothing once the
  // card has left the graveyard, even if it has come back since, so the card is remembered as it was activated.
  const fromGraveyard = (cardDef: CardDef, line: string, to: (game: G, ctx: Ctx) => void) => {
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: manaOf(line) },
        text: line,
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              if (game.same(ctx.paid.ref)) {
                to(game, ctx);
              }
            }),
          ),
        ],
      },
    });
  };
  // Cascade, for the spell whose casting is the event of this trigger.
  const cascade = (game: G, ctx: Ctx) => {
    const { item } = ctx.ev;
    const limit = game.spellDef(item).mv + (item.x ?? 0);
    const player = game.players[ctx.ctrl];
    const exiled: any[] = [];
    let found: any;
    while (player.library.length && !found) {
      const card = player.library.shift();
      exiled.push(card);
      player.exile.push(card);
      if (!isLand(def(card.name)) && def(card.name).mv < limit) {
        found = card;
      }
    }
    if (exiled.length) {
      game.event(`${player.name} exiles ${names(exiled)} from the top of their library.`);
    }
    const bottom = (cards: any[]) =>
      game.bottomRandom(
        ctx.ctrl,
        cards.filter((card: any) => game.take(card)),
      );
    if (!found) {
      bottom(exiled);
      return;
    }
    game.may(
      ctx.ctrl,
      `Cast ${found.name} without paying its mana cost?`,
      () => {
        let sunk = exiled.filter(card => card !== found);
        game.castFree(ctx.ctrl, found, {
          otherwise: () => {
            sunk = exiled;
          },
        });
        game.queue.unshift(() => bottom(sunk));
      },
      () => bottom(exiled),
    );
  };

  defineCard('Abigale, Poet Laureate // Heroic Stanza', cardDef =>
    becomesPrepared(cardDef, 'cast', 'creature spell', {
      when: (_game, source, event) => event.player === source.ctrl && isCreatureCard(event.d),
    }),
  );
  defineCard('Ark of Hunger', cardDef => {
    trig(cardDef, 'leftGraveyard', does(cardDef, 'leave your graveyard'));
    const line = row(cardDef, 'Mill a card');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          // ponytail: when a replacement mills more than one card, "that card" is read as the first of them.
          const [card] = game.mill(ctx.ctrl, 1);
          if (!card) {
            return;
          }
          game.event(`${game.pname(ctx.ctrl)} mills ${card.name} and may play it this turn.`);
          game.grant(card, { by: ctx.ctrl, zone: 'graveyard', until: game.turn });
        }),
      ),
    );
  });
  defineCard('Aziza, Mage Tower Captain', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const ready = () => creatures(game, ctx.ctrl).filter((permanent: any) => !permanent.tapped);
          if (ready().length < 3) {
            return;
          }
          game.may(ctx.ctrl, `Tap three untapped creatures you control to copy ${ctx.ev.item.name}?`, () =>
            game.pickPerms(ctx.ctrl, 'Choose three untapped creatures to tap.', ready(), 3, 3, (permanents: any[]) => {
              for (const permanent of permanents) {
                game.tap(permanent);
              }
              if (game.stack.includes(ctx.ev.item)) {
                game.copySpell(ctx.ev.item, ctx.ctrl);
              }
            }),
          );
        }),
      ),
      { when: yourSpell },
    ),
  );
  defineCard('Blech, Loafing Pest', cardDef => {
    const line = row(cardDef, 'gain life');
    const kinds = line.match(/[A-Z][a-z]+(?=,| you control|, and)/g)!.concat(line.match(/and ([A-Z][a-z]+)/)![1]);
    trig(
      cardDef,
      'gainLife',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, each =>
            game.subtypes(each).some((type: string) => kinds.includes(type)),
          )) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  defineCard('Borrowed Knowledge', cardDef => {
    const redraw = (game: G, me: number, count: (discarded: number) => number) => {
      const { hand } = game.players[me];
      const discarded = hand.length;
      game.discardCards(me, [...hand]);
      game.draw(me, count(discarded));
    };
    spell(
      cardDef,
      makeMode(
        bullet(cardDef, 0),
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent !== undefined) {
            redraw(game, ctx.ctrl, () => game.players[opponent].hand.length);
          }
        }),
      ),
      makeMode(
        bullet(cardDef, 1),
        [],
        fn((game, ctx) => redraw(game, ctx.ctrl, discarded => discarded)),
      ),
    );
  });
  defineCard('Colossus of the Blood Age', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          const draws = (cards: any[]) => {
            game.discardCards(ctx.ctrl, cards);
            game.draw(ctx.ctrl, cards.length + 1);
          };
          if (!hand.length) {
            draws([]);
          } else {
            game.choose(
              ctx.ctrl,
              'Discard any number of cards, then draw that many cards plus one.',
              hand.map((card: any) => ({ id: card.id, label: card.name })),
              0,
              hand.length,
              (ids: string[]) => draws(hand.filter((card: any) => ids.includes(card.id))),
            );
          }
        }),
      ),
    ),
  );
  defineCard("Conciliator's Duelist", cardDef =>
    onRepartee(
      cardDef,
      makeMode(
        row(cardDef, 'Repartee'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          // CR 400.7: a card that leaves exile and comes back is a new object, which this does not return.
          const exiled = game.ref(card);
          if (token || exiled?.zone !== 'exile') {
            return;
          }
          game.later(
            ctx.ctrl,
            cardDef.name,
            `Return ${card.name} to the battlefield under its owner's control.`,
            () => {
              if (game.same(exiled) && game.take(card)) {
                game.enter(card, card.owner);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard("Dina's Guidance", cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) =>
          searchRevealed(game, ctx.ctrl, 'a creature card', isCreatureCard, card => {
            const player = game.players[ctx.ctrl];
            game.event(`${player.name} reveals ${card.name}.`);
            game.choose(
              ctx.ctrl,
              `Put ${card.name} into your hand or your graveyard.`,
              [
                { id: 'hand', label: 'Hand' },
                { id: 'graveyard', label: 'Graveyard' },
              ],
              1,
              1,
              ([zone]: string[]) => (zone === 'hand' ? player.hand.push(card) : game.bury(card)),
            );
          }),
        ),
      ),
    ),
  );
  defineCard('Embrace the Paradox', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        { op: 'draw', n: 3 },
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from your hand onto the battlefield tapped.',
            game.players[ctx.ctrl].hand.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (card && game.take(card)) {
                game.enter(card, ctx.ctrl, { tapped: true });
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard("Geometer's Arthropod", cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => lookAndKeep(game, ctx.ctrl, ctx.ev.item.x ?? 0, 'bottom')),
      ),
      { when: (_game, source, event) => event.player === source.ctrl && !!event.d.cost.x },
    ),
  );
  defineCard('Growth Curve', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          game.putCounters(permanent, '+1/+1', permanent.counters['+1/+1'] ?? 0);
        }),
      ),
    ),
  );
  defineCard('Hardened Academic', cardDef => {
    const line = row(cardDef, 'Discard a card');
    ability(cardDef, line, { extra: discardOne }, worded(line, '~ gains lifelink until end of turn.'));
    trig(cardDef, 'leftGraveyard', does(cardDef, 'leave your graveyard'));
  });
  defineCard('Inkling Mascot', cardDef => onRepartee(cardDef));
  defineCard("Killian's Confidence", cardDef => {
    const line = row(cardDef, 'combat damage');
    const price = parseCost(line.match(/\{[^}]+\}/)![0]);
    cardDef.gyTrigs = [
      {
        on: 'combatDamage',
        // Creatures that deal their damage together are one event: one trigger a damage step for each card.
        when: (game, holder, event) =>
          event.perm.ctrl === holder.ctrl &&
          game.isCreature(event.perm) &&
          !game.trigQ.some((queued: any) => queued.ev?.card === holder.card && queued.trig.on === 'combatDamage'),
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              const buried = () => game.same(ctx.ev.ref);
              if (!buried() || !game.plan(ctx.ctrl, price)) {
                return;
              }
              game.may(ctx.ctrl, `Pay to return ${card.name} from your graveyard to your hand?`, () => {
                const plan = game.plan(ctx.ctrl, price);
                if (!plan || !buried()) {
                  return;
                }
                game.pay(ctx.ctrl, plan);
                game.move(card, 'hand');
              });
            }),
          ),
        ],
      },
    ];
  });
  defineCard('Kirol, History Buff // Pack a Punch', cardDef => {
    becomesPrepared(cardDef, 'leftGraveyard', 'leave your graveyard');
    prepSpell(
      cardDef,
      [battlefield('creature')],
      { op: 'mill', n: 1 },
      { op: 'counters', n: 2, t: 0, kind: '+1/+1' },
      { op: 'pump', t: 0, p: 0, tt: 0, kws: ['trample'] },
    );
  });
  defineCard('Lluwen, Exchange Student // Pest Friend', cardDef => {
    const token = pest(cardDef);
    const line = row(cardDef, 'Exile a creature card');
    const fuel = (game: G, playerIndex: number) =>
      game.players[playerIndex].graveyard.filter((card: any) => isCreatureCard(def(card.name)));
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, _permanent, playerIndex) => fuel(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(
              playerIndex,
              'Choose a creature card in your graveyard to exile.',
              fuel(game, playerIndex),
              1,
              1,
              ([card]: any[]) => {
                game.move(card, 'exile');
                next();
              },
            ),
        },
      },
      makeMode(line, [], PREPARE),
      { sorcery: true },
    );
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => createNamed(game, ctx.ctrl, token)),
    );
  });
  defineCard('Lorehold Charm', cardDef =>
    spell(
      cardDef,
      bulletMode(cardDef, 0),
      makeMode(
        bullet(cardDef, 1),
        [
          graveyardTarget(
            'an artifact or creature card with mana value 2 or less in your graveyard',
            found => (found.types.includes('artifact') || isCreatureCard(found)) && found.mv <= 2,
          ),
        ],
        fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl)),
      ),
      makeMode(
        bullet(cardDef, 2),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 1, t: 1, kws: ['trample'] });
          }
        }),
      ),
    ),
  );
  defineCard('Mind into Matter', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.x ?? 0)),
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            `You may put a permanent card with mana value ${ctx.x ?? 0} or less from your hand onto the battlefield tapped.`,
            game.players[ctx.ctrl].hand.filter(
              (card: any) => isPermanent(def(card.name)) && def(card.name).mv <= (ctx.x ?? 0),
            ),
            0,
            1,
            ([card]: any[]) => {
              if (card && game.take(card)) {
                game.enter(card, ctx.ctrl, { tapped: true });
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Mind Roots', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const chosen = playerOf(ctx.targets[0]);
          if (chosen === undefined) {
            return;
          }
          const owner = game.players[chosen];
          game.pickCards(chosen, 'Discard two cards.', owner.hand, 2, 2, (cards: any[]) => {
            game.discardCards(chosen, cards);
            game.pickCards(
              ctx.ctrl,
              'You may put a land card discarded this way onto the battlefield tapped under your control.',
              cards.filter(card => isLand(def(card.name)) && owner.graveyard.includes(card)),
              0,
              1,
              ([card]: any[]) => {
                if (card) {
                  raise(game, card.id, ctx.ctrl, { tapped: true });
                }
              },
            );
          });
        }),
      ),
    ),
  );
  defineCard('Moment of Reckoning', cardDef => {
    const ruin = bulletMode(cardDef, 0);
    const back = bulletMode(cardDef, 1);
    // Every way to choose the two modes up to four times in all; one mode chosen twice may name one object twice.
    const modes: Mode[] = [];
    for (let ruins = 0; ruins <= 4; ruins += 1) {
      for (let backs = 0; ruins + backs <= 4; backs += 1) {
        const parts = [...Array(ruins).fill(ruin), ...Array(backs).fill(back)];
        if (parts.length) {
          const mode: Mode = parts.reduce(both);
          modes.push({ ...mode, name: `destroy x${ruins}, return x${backs}` });
        }
      }
    }
    spell(cardDef, ...modes);
  });
  defineCard('Nita, Forum Conciliator', cardDef => {
    trig(cardDef, 'cast', does(cardDef, "don't own"), {
      when: (_game, source, event) =>
        event.player === source.ctrl && !!event.item.card && event.item.card.owner !== source.ctrl,
    });
    const line = row(cardDef, 'Sacrifice another creature');
    const fodder = (game: G, permanent: any, playerIndex: number) =>
      creatures(game, playerIndex).filter((other: any) => other !== permanent && game.canSacrifice(other));
    ability(
      cardDef,
      line,
      {
        mana: manaOf(line),
        extra: {
          can: (game, permanent, playerIndex) => fodder(game, permanent, playerIndex).length > 0,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose another creature to sacrifice.',
              fodder(game, permanent, playerIndex),
              1,
              1,
              ([other]: any[]) => {
                if (other) {
                  game.leave(other, 'graveyard');
                }
                next();
              },
            ),
        },
      },
      makeMode(
        line,
        [
          {
            zone: 'gy',
            desc: "an instant or sorcery card in an opponent's graveyard",
            pick: (game, ctrl) =>
              game.players[1 - ctrl].graveyard
                .filter((card: any) => isSpellCard(def(card.name)))
                .map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled; ${game.pname(ctx.ctrl)} may cast it this turn.`);
          game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, any: true, exile: true, spellOnly: true });
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Old-Growth Educator', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Infusion'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent && gained(game, ctx.ctrl)) {
            game.putCounters(permanent, '+1/+1', 2);
          }
        }),
      ),
    ),
  );
  defineCard('Paradox Surveyor', cardDef =>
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
            1,
            'a land card or a card with {X} in its mana cost',
            found => isLand(found) || !!found.cost.x,
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('Practiced Scrollsmith', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          graveyardTarget(
            'a noncreature, nonland card in your graveyard',
            found => !isCreatureCard(found) && !isLand(found),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled; ${game.pname(ctx.ctrl)} may cast it until the end of their next turn.`);
          game.grant(card, { by: ctx.ctrl, zone: 'exile', until: nextTurnOf(game, ctx.ctrl), spellOnly: true });
        }),
      ),
    ),
  );
  defineCard('Prismari Charm', cardDef => {
    spell(
      cardDef,
      bulletMode(cardDef, 0),
      makeMode(
        bullet(cardDef, 1),
        [{ zone: 'any' }, { zone: 'any', optional: true }],
        { op: 'damage', n: 1, t: 0 },
        { op: 'damage', n: 1, t: 1 },
      ),
      bulletMode(cardDef, 2),
    );
    distinct(cardDef);
  });
  defineCard('Prismari, the Inspiration', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'storm'),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          game.queue.unshift(
            ...Array.from({ length: ctx.ev.storm ?? 0 }, () => () => {
              if (game.stack.includes(item)) {
                game.copySpell(item, ctx.ctrl);
              }
            }),
          );
        }),
      ),
      {
        // Storm counts every spell cast before this one this turn, by either player.
        when: (game, source, event) => {
          if (!yourSpell(game, source, event)) {
            return false;
          }
          const cast = game.players.reduce((total: number, player: any) => total + (player.stats.spells ?? 0), 0);
          Object.assign(event, { storm: cast - 1 });
          return true;
        },
      },
    ),
  );
  defineCard('Quandrix, the Proof', cardDef => {
    cardDef.castTrig = [makeMode(row(cardDef, 'Cascade'), [], fn(cascade))];
    trig(cardDef, 'cast', makeMode(row(cardDef, 'from your hand'), [], fn(cascade)), {
      when: (game, source, event) => yourSpell(game, source, event) && event.item.from === 'hand',
    });
  });
  defineCard('Root Manipulation', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const affected = creatures(game, ctx.ctrl);
          for (const permanent of affected) {
            eot(permanent, { p: 2, t: 2, kws: ['menace'] });
          }
          game.turnTrigs.push({
            on: 'attacks',
            test: (event: any) => affected.includes(event.perm),
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: cardDef.text.match(/"([^"]+)"/)![1],
            fn: (event: any) => game.life(event.perm.ctrl, 1),
          });
        }),
      ),
    ),
  );
  defineCard('Sanar, Unfinished Genius // Wild Idea', cardDef => {
    const line = row(cardDef, 'Treasure');
    ability(cardDef, line, { tap: true }, makeMode(line, [], { op: 'token', n: 1, token: 'Treasure' }), {
      only: (game, _permanent, playerIndex) =>
        spellsCast(game, playerIndex) ? null : 'You have not cast an instant or sorcery spell this turn.',
    });
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) =>
        searchRevealed(game, ctx.ctrl, 'an instant or sorcery card', isSpellCard, card => {
          game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
          game.players[ctx.ctrl].hand.push(card);
        }),
      ),
    );
  });
  defineCard('Scolding Administrator', cardDef => {
    onRepartee(cardDef);
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters)) {
            if (n) {
              game.putCounters(permanent, kind, n);
            }
          }
        }),
      ),
      { when: (_game, source, event) => event.perm === source && hasCounter(source) },
    );
  });
  defineCard('Silverquill Charm', cardDef =>
    spell(
      cardDef,
      bulletMode(cardDef, 0),
      makeMode(
        bullet(cardDef, 1),
        [
          where(
            'a creature with power 2 or less',
            (game, permanent) => game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        { op: 'exile', t: 0 },
      ),
      bulletMode(cardDef, 2),
    ),
  );
  defineCard('Snooping Page', cardDef =>
    onRepartee(
      cardDef,
      makeMode(
        row(cardDef, 'Repartee'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    ),
  );
  defineCard('Social Snub', cardDef => {
    // The condition is read as the spell is cast, and the trigger does nothing when it was not met.
    hooks(cardDef).onCast = (game, item) => Object.assign(item, { snub: creatures(game, item.ctrl).length > 0 });
    cardDef.castTrig = [
      makeMode(
        row(cardDef, 'When you cast'),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          if (!item.snub || !game.stack.includes(item)) {
            return;
          }
          game.may(ctx.ctrl, `Copy ${cardDef.name}?`, () => game.copySpell(item, ctx.ctrl));
        }),
      ),
    ];
  });
  defineCard('Spirit Mascot', cardDef => trig(cardDef, 'leftGraveyard', does(cardDef, 'leave your graveyard')));
  defineCard('Splatter Technique', cardDef =>
    spell(
      cardDef,
      bulletMode(cardDef, 0),
      makeMode(
        bullet(cardDef, 1),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter(
            (each: any) => game.isCreature(each) || game.hasType(each, 'planeswalker'),
          )) {
            dealt(game, ctx, permanent, 4);
          }
        }),
      ),
    ),
  );
  defineCard('Stadium Tidalmage', cardDef => {
    const loot = makeMode(
      row(cardDef, 'enters or attacks'),
      [],
      fn((game, ctx) =>
        game.may(ctx.ctrl, 'Draw a card, then discard a card?', () => {
          game.draw(ctx.ctrl, 1);
          game.discard(ctx.ctrl, 1);
        }),
      ),
    );
    trig(cardDef, 'etb', loot);
    trig(cardDef, 'attacks', loot);
  });
  defineCard('Stirring Honormancer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => lookAndKeep(game, ctx.ctrl, creatures(game, ctx.ctrl).length, 'graveyard')),
      ),
    ),
  );
  defineCard('Stress Dream', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('creature', { optional: true })],
        { op: 'damage', n: 5, t: 0 },
        fn((game, ctx) => lookAndKeep(game, ctx.ctrl, 2, 'bottom')),
      ),
    ),
  );
  defineCard('Suspend Aggression', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const cards: any[] = [];
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.leave(permanent, 'exile');
            if (!permanent.token && game.players[permanent.card.owner].exile.includes(permanent.card)) {
              cards.push(permanent.card);
            }
          }
          const player = game.players[ctx.ctrl];
          const top = player.library.shift();
          if (top) {
            player.exile.push(top);
            cards.push(top);
            game.event(`${player.name} exiles ${top.name} from the top of their library.`);
          }
          for (const card of cards) {
            game.grant(card, { by: card.owner, zone: 'exile', until: nextTurnOf(game, card.owner) });
          }
        }),
      ),
    ),
  );
  defineCard('Tam, Observant Sequencer // Deep Sight', cardDef => becomesPrepared(cardDef, 'landfall', 'Landfall'));
  defineCard("Teacher's Pest", cardDef =>
    fromGraveyard(cardDef, row(cardDef, 'Return'), (game, ctx) =>
      raise(game, ctx.paid.card.id, ctx.ctrl, { tapped: true }),
    ),
  );
  defineCard("Visionary's Dance", cardDef => {
    const line = row(cardDef, 'Discard this card');
    zoneAb(
      cardDef,
      'hand',
      line,
      line.match(/^(?:\{[^}]+\})+/)![0],
      'discard',
      makeMode(
        line,
        [],
        fn((game, ctx) => lookAndKeep(game, ctx.ctrl, 2, 'graveyard')),
      ),
    );
  });
  defineCard('Witherbloom, the Balancer', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => creatures(game, playerIndex).length;
    hooks(cardDef).tax = (game, source, playerIndex, cast) =>
      playerIndex === source.ctrl && isSpellCard(cast) ? -creatures(game, playerIndex).length : 0;
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Biblioplex Tomekeeper', cardDef => {
    const creature = battlefield('creature', { optional: true });
    trig(cardDef, 'etb', [
      makeMode(bullet(cardDef, 0), [creature], { op: 'prepare', t: 0 }),
      makeMode(
        bullet(cardDef, 1),
        [creature],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent?.prepared) {
            return;
          }
          permanent.prepared = false;
          game.event(`${game.label(permanent)} becomes unprepared.`);
        }),
      ),
    ]);
  });
  // Mana that may be spent only to cast an instant or sorcery spell.
  const forSpells = (tags: string[]) => tags.includes('instant') || tags.includes('sorcery');
  // The effects of Great Hall of the Biblioplex that made a land a Wizard creature, which its quoted ability needs.
  const studied = new WeakSet<object>();
  defineCard('Great Hall of the Biblioplex', cardDef => {
    const paid = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      paid,
      { tap: true, extra: lifeCost(1) },
      makeMode(paid, [], { op: 'mana', out: [['W', 'U', 'B', 'R', 'G']], only: forSpells }),
      { mana: true },
    );
    const becomes = row(cardDef, '{5}');
    ability(
      cardDef,
      becomes,
      { mana: '{5}' },
      makeMode(
        becomes,
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (!permanent || game.isCreature(permanent)) {
            return;
          }
          const wizard = { p: 0, t: 0, kws: [], add: ['creature', 'Wizard'], base: [2, 4] };
          studied.add(wizard);
          permanent.perma = [...(permanent.perma ?? []), wizard];
          game.event(`${game.label(permanent)} becomes a 2/4 Wizard creature.`);
        }),
      ),
    );
    // ponytail: the quoted ability is the land's own trigger, answering only while the effect above applies, so an
    // effect that took its abilities away before it became a creature takes this one away too.
    const quoted = cardDef.text.match(/"([^"]+)"/)![1];
    trig(
      cardDef,
      'cast',
      makeMode(
        quoted,
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            eot(permanent, { p: 1 });
          }
        }),
      ),
      {
        when: (game, source, event) =>
          yourSpell(game, source, event) && !!source.perma?.some((effect: any) => studied.has(effect)),
      },
    );
  });
  defineCard('Mage Tower Referee', cardDef =>
    trig(cardDef, 'cast', does(cardDef, 'multicolored'), {
      when: (_game, source, event) => event.player === source.ctrl && coloursOf(event.d).size > 1,
    }),
  );
  defineCard('Page, Loose Leaf', cardDef => {
    const line = row(cardDef, 'Grandeur');
    const twins = (game: G, playerIndex: number) =>
      game.players[playerIndex].hand.filter((card: any) => card.name === cardDef.name);
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game, _permanent, playerIndex) => twins(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.discardCards(playerIndex, twins(game, playerIndex).slice(0, 1));
            next();
          },
        },
      },
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const { hit, rest: others } = game.digUntil(ctx.ctrl, isSpellCard);
          game.event(`${game.pname(ctx.ctrl)} reveals ${names([...others, ...hit])}.`);
          game.players[ctx.ctrl].hand.push(...hit);
          game.bottomRandom(ctx.ctrl, others);
        }),
      ),
    );
  });
  defineCard("Potioner's Trove", cardDef => {
    const line = row(cardDef, 'gain 2 life');
    ability(cardDef, line, { tap: true }, makeMode(line, [], { op: 'life', n: 2 }), {
      only: (game, _permanent, playerIndex) =>
        spellsCast(game, playerIndex) ? null : 'You have not cast an instant or sorcery spell this turn.',
    });
  });
  defineCard('Tablet of Discovery', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const card = player.library.shift();
          if (!card) {
            return;
          }
          game.bury(card);
          game.bump(ctx.ctrl, 'milled');
          // CR 701.17c: the milled card is found in the public zone it went to, which a replacement may make exile.
          const zone = game.whereIs(card)?.name;
          if (zone !== 'graveyard' && zone !== 'exile') {
            game.event(`${player.name} mills ${card.name}.`);
            return;
          }
          game.event(`${player.name} mills ${card.name} and may play it this turn.`);
          game.grant(card, { by: ctx.ctrl, zone, until: game.turn });
        }),
      ),
    );
    const line = row(cardDef, 'Spend this mana');
    ability(cardDef, line, { tap: true }, makeMode(line, [], { op: 'mana', out: [['R'], ['R']], only: forSpells }), {
      mana: true,
    });
  });

  // ------------------------------------------------------------------ the mana spent on a spell

  // The permanents whose triggers have been heard, by id, so an effect can still read one that has left the
  // battlefield as it last existed there.
  const lastSeen = new Map<string, any>();
  const seen = (game: G, ctx: Ctx) => game.perm(ctx.source) ?? lastSeen.get(ctx.source);
  const run = (game: G, ctx: Ctx, effects: Effect[]) => {
    for (const effect of effects) {
      game.exec(effect, ctx);
    }
  };
  const FIVE = 'If five or more mana was spent to cast that spell, ';
  // Opus: whenever you cast an instant or sorcery spell, do the first sentence; if five or more mana was spent on
  // that spell, do the second as well, or in place of the first when it says "instead". Either part is compiled from
  // the card's line unless the card passes its own.
  const opus = (cardDef: CardDef, small?: Effect[], big?: Effect[], targets: TargetSpec[] = []) => {
    const line = row(cardDef, 'Opus');
    const [first, second] = sentences(rest(tidy(cardDef, line)));
    const instead = second.endsWith(' instead.');
    const bigText = second
      .slice(FIVE.length)
      .replace(/ instead\.$/, '.')
      .replace(/^~ also /, '~ ');
    const plain = small ?? scripted(first).effects;
    const more = big ?? scripted(bigText).effects;
    trig(
      cardDef,
      'cast',
      makeMode(
        line,
        targets,
        fn((game, ctx) => {
          const five = manaSpent(ctx.ev.item.spent) >= 5;
          run(game, ctx, five && instead ? more : [...plain, ...(five ? more : [])]);
        }),
      ),
      {
        when: (game, source, event) => {
          lastSeen.set(source.id, source);
          return yourSpell(game, source, event);
        },
      },
    );
  };
  // Converge: the number of colours of mana spent to cast the permanent.
  const converged = (permanent: any) => colorsSpent(permanent?.cast?.spent);
  // "Enters with a +1/+1 counter on it for each color of mana spent to cast it."
  const convergeCounters = (cardDef: CardDef) => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, '+1/+1', converged(permanent));
  };
  const addMana = (game: G, ctx: Ctx, color: string, n: number) => {
    if (n > 0) {
      run(game, ctx, [{ op: 'mana', out: Array.from({ length: n }, () => [color]) }]);
    }
  };

  defineCard('Deluge Virtuoso', cardDef => opus(cardDef));
  defineCard('Exhibition Tidecaller', cardDef => {
    const mills = (n: number) =>
      fn((game, ctx) => {
        const who = playerOf(ctx.targets[0]);
        if (who === undefined) {
          return;
        }
        const milled = game.mill(who, n);
        game.event(`${game.pname(who)} mills ${names(milled)}.`);
      });
    opus(cardDef, [mills(3)], [mills(10)], [{ zone: 'player' }]);
  });
  // Its second sentence is "unless" rather than "if", so the discard is part of the first and asks on its own.
  defineCard('Muse Seeker', cardDef =>
    opus(
      cardDef,
      [
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          if (manaSpent(ctx.ev.item.spent) < 5) {
            run(game, ctx, [{ op: 'discard', n: 1 }]);
          }
        }),
      ],
      [],
    ),
  );
  defineCard('Expressive Firedancer', cardDef => opus(cardDef));
  defineCard('Molten-Core Maestro', cardDef =>
    opus(cardDef, undefined, [fn((game, ctx) => addMana(game, ctx, 'R', game.power(seen(game, ctx))))]),
  );
  defineCard('Tackle Artist', cardDef => opus(cardDef));
  defineCard('Thunderdrum Soloist', cardDef => opus(cardDef));
  defineCard('Colorstorm Stallion', cardDef =>
    opus(cardDef, undefined, [
      fn((game, ctx) => {
        const permanent = seen(game, ctx);
        if (permanent) {
          game.copyToken(permanent, ctx.ctrl);
        }
      }),
    ]),
  );
  defineCard('Elemental Mascot', cardDef => opus(cardDef, undefined, [{ op: 'impulse', n: 1 }]));
  defineCard('Spectacular Skywhale', cardDef => opus(cardDef));
  defineCard('Aberrant Manawurm', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) {
            eot(permanent, { p: manaSpent(ctx.ev.item.spent) });
          }
        }),
      ),
      { when: yourSpell },
    ),
  );
  defineCard('Mana Sculpt', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'stack', filter: {} }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          const n = manaSpent(item.spent);
          run(game, ctx, [{ op: 'counter', t: 0 }]);
          if (!mine(game, ctx.ctrl, permanent => game.subtypes(permanent).includes('Wizard')).length) {
            return;
          }
          // A delayed trigger at the beginning of your next main phase, whichever main phase that is and however
          // many turns are skipped before it, so it has no last turn of its own.
          const once = { done: false };
          const test = (event: any) => {
            if (once.done || event.player !== ctx.ctrl) {
              return false;
            }
            once.done = true;
            return true;
          };
          const text = `Add ${'{C}'.repeat(n) || 'no mana'}.`;
          const mode = makeMode(
            text,
            [],
            fn((inner, inCtx) => addMana(inner, inCtx, 'C', n)),
          );
          for (const on of ['main1', 'main2']) {
            game.whenever(ctx.ctrl, cardDef.name, on, [mode], { until: Number.POSITIVE_INFINITY, test });
          }
        }),
      ),
    ),
  );
  defineCard('Molten Note', cardDef => {
    const line = row(cardDef, 'deals damage');
    const [, untapAll] = sentences(tidy(cardDef, line));
    spell(
      cardDef,
      makeMode(
        line,
        [battlefield('creature')],
        fn((game, ctx) => run(game, ctx, [{ op: 'damage', n: manaSpent(ctx.item?.spent), t: 0 }])),
        ...scripted(untapAll).effects,
      ),
    );
  });

  defineCard('Hungry Graffalon', increment);
  defineCard('Cuboid Colony', increment);
  defineCard('Textbook Tabulator', increment);
  // "Whenever one or more +1/+1 counters are put on this creature."
  const onCounters = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'countersPut', mode, {
      when: (_game, source, event) => event.perm === source && event.kind === '+1/+1' && event.n > 0,
    });
  defineCard('Pensive Professor', cardDef => {
    increment(cardDef);
    onCounters(cardDef, does(cardDef, 'counters are put'));
  });
  defineCard('Topiary Lecturer', cardDef => {
    increment(cardDef);
    // One tap adds all of it, so the auto-payer sees it as that many green mana from one source.
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent === source && Array.from({ length: Math.max(0, game.power(source)) }, () => ({ colors: ['G'] }));
  });
  defineCard('Berta, Wise Extrapolator', cardDef => {
    increment(cardDef);
    onCounters(cardDef, makeMode(row(cardDef, 'any color'), [], { op: 'mana', out: [['W', 'U', 'B', 'R', 'G']] }));
    const line = row(cardDef, '{X}, {T}');
    ability(
      cardDef,
      line,
      { mana: '{X}', tap: true },
      makeMode(
        line,
        [],
        fn((game, ctx) => fractal(game, ctx.ctrl, ctx.x ?? 0)),
      ),
    );
  });
  defineCard('Fractal Tender', cardDef => {
    increment(cardDef);
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => fractal(game, ctx.ctrl, 3)),
      ),
      {
        when: (game, source) =>
          game.turnLog.counters.some((put: any) => put.perm === source.id && put.by === source.ctrl),
      },
    );
  });
  defineCard('Tester of the Tangential', cardDef => {
    increment(cardDef);
    const line = row(cardDef, 'beginning of combat');
    const reflex = rest(tidy(cardDef, sentences(line)[1]));
    trig(
      cardDef,
      'combat',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          let most = 0;
          while (game.plan(ctx.ctrl, { generic: most + 1, pips: [] })) {
            most += 1;
          }
          const options = Array.from({ length: most + 1 }, (_, n) => ({ id: String(n), label: `Pay {${n}}` }));
          options[0].label = 'Pay nothing';
          game.choose(ctx.ctrl, 'You may pay {X}. Choose X.', options, 1, 1, ([id]: string[]) => {
            const x = +id;
            if (!x) {
              return;
            }
            game.pay(ctx.ctrl, game.plan(ctx.ctrl, { generic: x, pips: [] }));
            game.event(`${game.pname(ctx.ctrl)} pays {${x}}.`);
            // "When you do": a reflexive trigger, whose target is chosen as it is put on the stack.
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
                    `${reflex} (X is ${x}.)`,
                    [battlefield('other creature')],
                    fn((inner, inCtx) => {
                      const from = inner.perm(inCtx.source);
                      const to = inner.perm(inCtx.targets[0]);
                      if (!from || !to) {
                        return;
                      }
                      const n = Math.min(x, from.counters['+1/+1'] ?? 0);
                      if (!n) {
                        return;
                      }
                      from.counters['+1/+1'] -= n;
                      inner.putCounters(to, '+1/+1', n, false, inCtx.ctrl);
                      inner.event(`${n} +1/+1 counter(s) move from ${inner.label(from)} to ${inner.label(to)}.`);
                    }),
                  ),
                ],
              },
            });
          });
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl },
    );
  });

  defineCard('Rancorous Archaic', convergeCounters);
  defineCard('Sundering Archaic', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Converge'),
        [
          where(
            'nonland permanent an opponent controls with mana value no greater than the colours spent on this creature',
            // The creature as it last existed on the battlefield counts, should it have left by the time this resolves.
            (game, permanent, ctrl, source, event) =>
              permanent.ctrl !== ctrl &&
              !game.hasType(permanent, 'land') &&
              game.defOf(permanent).mv <= converged(game.perm(source) ?? event?.perm),
          ),
        ],
        { op: 'exile', t: 0 },
      ),
    );
    const line = row(cardDef, '{2}:');
    ability(
      cardDef,
      line,
      { mana: '{2}' },
      makeMode(
        line,
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          game.players[card.owner].library.push(card);
          game.event(`${card.name} is put on the bottom of its owner's library.`);
        }),
      ),
    );
  });
  defineCard('Transcendent Archaic', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Converge'),
        [],
        fn((game, ctx) => {
          const n = converged(game.perm(ctx.source) ?? ctx.ev.perm);
          game.may(ctx.ctrl, `Draw ${n} card(s)? If you draw any, you then discard two cards.`, () => {
            const before = game.players[ctx.ctrl].stats.drawn ?? 0;
            game.draw(ctx.ctrl, n);
            if ((game.players[ctx.ctrl].stats.drawn ?? 0) > before) {
              run(game, ctx, [{ op: 'discard', n: 2 }]);
            }
          });
        }),
      ),
    ),
  );
  defineCard('Arcane Omens', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }],
        fn((game, ctx) => run(game, ctx, [{ op: 'discard', n: colorsSpent(ctx.item?.spent), t: 0 }])),
      ),
    ),
  );
  defineCard("Archaic's Agony", cardDef =>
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
          // CR 120.10: the excess is the damage dealt beyond what was lethal to the creature as it was dealt.
          const lethal = Math.max(0, game.toughness(permanent) - permanent.damage);
          const before = game.turnLog.damage.length;
          run(game, ctx, [{ op: 'damage', n: colorsSpent(ctx.item?.spent), t: 0 }]);
          const hurt = game.turnLog.damage
            .slice(before)
            .filter((hit: any) => hit.perm === permanent.id)
            .reduce((sum: number, hit: any) => sum + hit.n, 0);
          const excess = Math.max(0, hurt - lethal);
          if (excess) {
            run(game, ctx, [{ op: 'impulse', n: excess }]);
          }
        }),
      ),
    ),
  );
  defineCard('Magmablood Archaic', cardDef => {
    convergeCounters(cardDef);
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const n = colorsSpent(ctx.ev.item.spent);
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: n });
          }
        }),
      ),
      { when: yourSpell },
    );
  });
  defineCard('Snarl Song', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const n = colorsSpent(ctx.item?.spent);
          fractal(game, ctx.ctrl, n);
          fractal(game, ctx.ctrl, n);
          game.life(ctx.ctrl, n);
        }),
      ),
    ),
  );
  defineCard('Wildgrowth Archaic', cardDef => {
    convergeCounters(cardDef);
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          const n = colorsSpent(item.spent);
          if (!n || !game.stack.includes(item)) {
            return;
          }
          // A replacement effect for that creature as it enters, which outlasts this permanent. A spell is never on
          // the stack as its turn ends, so the effect is over with the turn whether or not the spell resolved.
          const { turn } = game;
          let done = false;
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                enters: (inner: G, _source: any, permanent: any) => {
                  if (done || permanent.card !== item.card || permanent.from !== 'stack') {
                    return;
                  }
                  done = true;
                  inner.putCounters(permanent, '+1/+1', n);
                },
              },
            },
            (inner: G) => done || inner.turn !== turn,
          );
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl && isCreatureCard(event.d) },
    );
  });

  // ------------------------------------------------------------------ records of the turn

  // Whether a card left the player's graveyard this turn. The graveyards are compared first, so a card that left
  // during this step is counted too.
  const leftGraveyard = (game: G, playerIndex: number) => {
    game.putIntoGraveyard(playerIndex);
    return (game.players[playerIndex].stats.leftGraveyard ?? 0) > 0;
  };
  // "At the beginning of your end step, if ..., ...": the condition is the test, and the rest of the line the effect.
  const yourEndStep = (cardDef: CardDef, test: (game: G, me: number) => boolean) => {
    const line = row(cardDef, 'At the beginning of your end step');
    trig(cardDef, 'endStep', worded(line, rest(rest(tidy(cardDef, line)))), {
      when: (game, source, event) => event.player === source.ctrl && test(game, source.ctrl),
    });
  };

  defineCard('Ennis, Debate Moderator', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('other creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          if (token || !game.players[card.owner].exile.includes(card)) {
            return;
          }
          game.later(
            ctx.ctrl,
            cardDef.name,
            `Return ${card.name} to the battlefield under its owner's control.`,
            () => {
              if (game.players[card.owner].exile.includes(card) && game.take(card)) {
                game.enter(card, card.owner);
              }
            },
          );
        }),
      ),
    );
    yourEndStep(cardDef, game => {
      game.putIntoExile(0);
      return game.turnLog.exiled.length > 0;
    });
  });
  defineCard('Primary Research', cardDef => yourEndStep(cardDef, leftGraveyard));
  defineCard('Living History', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(row(cardDef, 'Whenever you attack'), [battlefield('attacking creature')], {
        op: 'pump',
        t: 0,
        p: 2,
        tt: 0,
        kws: [],
      }),
      { when: (game, source, event) => event.player === source.ctrl && leftGraveyard(game, source.ctrl) },
    ),
  );
  defineCard('Wilt in the Heat', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (leftGraveyard(game, playerIndex) ? 2 : 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'deals 5 damage'),
        [battlefield('creature')],
        { op: 'damage', n: 5, t: 0 },
        fn((game, ctx) => {
          const id = ctx.targets[0];
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                graveyard: (_game: G, _source: any, _card: any, permanent: any) =>
                  permanent?.id === id ? 'exile' : undefined,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    );
  });
  defineCard('Essenceknit Scholar', cardDef => {
    const token = pest(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => create(game, ctx.ctrl, token)),
      ),
    );
    yourEndStep(cardDef, (game, me) => (game.players[me].stats['died:creature'] ?? 0) > 0);
  });

  // ------------------------------------------------------------------ costs, X and copies

  defineCard('Group Project', cardDef => {
    // Flashback whose cost is tapping three untapped creatures, with no mana.
    cardDef.gyCast = {
      cost: parseCost(''),
      exile: true,
      add: tapN(3, 'creatures', (game, permanent) => game.isCreature(permanent)),
    };
  });
  defineCard('Soaring Stoneglider', cardDef => {
    cardDef.addCost = eitherCost(
      exileFromGraveyard(2),
      manaCost('{1}{W}'),
      'Exile two cards from your graveyard for the additional cost? Otherwise you pay {1}{W}.',
    );
  });
  defineCard("Fix What's Broken", cardDef => {
    cardDef.xExtra = true;
    cardDef.addCost = lifeX;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Return each'),
        [],
        fn((game, ctx) => {
          const x = ctx.x ?? 0;
          const back = game.players[ctx.ctrl].graveyard.filter((card: any) => {
            const found = def(card.name);
            return (found.types.includes('artifact') || isCreatureCard(found)) && found.mv === x;
          });
          game.enterAll(back.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })));
        }),
      ),
    );
  });
  defineCard('Vicious Rivalry', cardDef => {
    cardDef.xExtra = true;
    cardDef.addCost = lifeX;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Destroy all'),
        [],
        fn((game, ctx) => {
          const doomed = game.battlefield.filter(
            (permanent: any) =>
              (game.hasType(permanent, 'artifact') || game.isCreature(permanent)) &&
              game.defOf(permanent).mv <= (ctx.x ?? 0),
          );
          game.destroyAll(doomed);
        }),
      ),
    );
  });
  defineCard('Mathemagics', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who !== undefined) {
            game.draw(who, 2 ** (ctx.x ?? 0));
          }
        }),
      ),
    ),
  );
  // CR 205.3g-i and 205.3k: the subtypes that are not creature types but can be on a creature.
  const NOT_CREATURE_TYPES = new Set(
    (
      'Attraction Blood Bobblehead Clue Contraption Equipment Food Fortification Gold Incubator Infinity Junk Lander ' +
      'Map Mutagen Powerstone Spacecraft Stone Terminus Treasure Vehicle Aura Background Cartouche Case Class Curse ' +
      'Role Room Rune Saga Shard Shrine Cave Cloud Desert Forest Gate Island Lair Locus Mine Mountain Planet Plains ' +
      "Power-Plant Sphere Swamp Tower Town Urza's Siege"
    ).split(' '),
  );
  defineCard('Fractalize', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Until end of turn'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const size = (ctx.x ?? 0) + 1;
          const kept = game.subtypes(permanent).filter((sub: string) => NOT_CREATURE_TYPES.has(sub));
          eot(permanent, { colors: ['G', 'U'], subs: [...kept, 'Fractal'], base: [size, size] });
        }),
      ),
    ),
  );
  defineCard('Applied Geometry', cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [
          where(
            'non-Aura permanent you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && !game.subtypes(permanent).includes('Aura'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.copyToken(
            permanent,
            ctx.ctrl,
            { except: { power: 0, toughness: 0, also: { types: ['creature'], subtypes: ['Fractal'] } } },
            (token: any) => game.putCounters(token, '+1/+1', 6),
          );
        }),
      ),
    ),
  );
  defineCard('Infirmary Healer // Stream of Life', cardDef =>
    prepSpell(cardDef, [{ zone: 'player' }], { op: 'life', n: 'X', t: 0 }),
  );
  defineCard("Jadzi, Steward of Fate // Oracle's Gift", cardDef =>
    prepSpell(
      cardDef,
      [],
      fn((game, ctx) => {
        const x = ctx.x ?? 0;
        create(game, ctx.ctrl, FRACTAL, x);
        for (const permanent of mine(game, ctx.ctrl, other => game.subtypes(other).includes('Fractal'))) {
          game.putCounters(permanent, '+1/+1', x);
        }
      }),
    ),
  );
  defineCard('Scheming Silvertongue // Sign in Blood', cardDef =>
    becomesPrepared(cardDef, 'main2', 'second main phase', {
      // The turn's second main phase is the first one after combat, not a main phase an effect added later.
      when: (game, source, event) =>
        event.player === source.ctrl &&
        game.turnLog.steps.main2 === 1 &&
        (game.players[source.ctrl].stats.lifeGained ?? 0) >= 2,
    }),
  );

  defineCard('Lorehold, the Historian', cardDef => {
    // Miracle {2} given to instant and sorcery cards in hand (CR 702.94): when such a card is the first card its
    // owner draws in a turn, they may cast it for {2} as this trigger resolves.
    // ponytail: the card is not revealed as it is drawn, only when it is cast, and a card's own miracle is not modelled.
    const line = row(cardDef, 'miracle').replace(/\s*\([^)]*\)/g, '');
    const cost = parseCost(line.match(/miracle ((?:\{[^}]+\})+)/)![1]);
    const spellCard = (card: any) => ['instant', 'sorcery'].some(type => def(card.name).types.includes(type));
    trig(
      cardDef,
      'draw',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev;
          const terms = { pay: true, cost };
          if (!game.players[ctx.ctrl].hand.includes(card) || !game.canCastNow(ctx.ctrl, card, terms)) {
            return;
          }
          game.may(ctx.ctrl, `Miracle: cast ${card.name} for ${costText(cost)}?`, () =>
            game.castFree(ctx.ctrl, card, terms),
          );
        }),
      ),
      { when: (_game, self, event) => event.player === self.ctrl && event.first && spellCard(event.card) },
    );
    trig(cardDef, 'upkeep', does(cardDef, "opponent's upkeep"), {
      when: (_game, self, event) => event.player !== self.ctrl,
    });
  });
  defineCard('Silverquill, the Disputant', cardDef => {
    const n = +row(cardDef, 'has casualty').match(/casualty (\d+)/)![1];
    hooks(cardDef).casualty = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && (spellDef.types.includes('instant') || spellDef.types.includes('sorcery')) ? n : 0;
  });

  // ------------------------------------------------------------------ mana

  defineCard('Hydro-Channeler', cardDef => {
    const [blue, any] = cardDef.text.split('\n');
    ability(cardDef, blue, { tap: true }, makeMode(blue, [], { op: 'mana', out: [['U']], only: forSpells }), {
      mana: true,
    });
    ability(
      cardDef,
      any,
      { mana: '{1}', tap: true },
      makeMode(any, [], { op: 'mana', out: [['W', 'U', 'B', 'R', 'G']], only: forSpells }),
      { mana: true },
    );
  });
  defineCard('Rubble Rouser', cardDef => {
    const line = row(cardDef, 'Add {R}');
    const reflex = rest(tidy(cardDef, sentences(line).at(-1)!));
    ability(
      cardDef,
      line,
      { tap: true, extra: exileFromGraveyard(1) },
      makeMode(
        line,
        [],
        { op: 'mana', out: [['R']] },
        // "When you do": a reflexive trigger, which uses the stack although the mana ability does not.
        fn((game, ctx) =>
          game.trigQ.push({
            id: game.newId('t'),
            ctrl: ctx.ctrl,
            source: ctx.source ?? '',
            name: cardDef.name,
            kws: ctx.kws,
            trig: { on: 'reflex', modes: [makeMode(reflex, [], ...scripted(reflex).effects)] },
          }),
        ),
      ),
      { mana: true },
    );
  });
  defineCard('Abstract Paintmage', cardDef =>
    trig(
      cardDef,
      'main1',
      makeMode(row(cardDef, 'first main phase'), [], { op: 'mana', out: [['U'], ['R']], only: forSpells }),
      { when: (_game, source, event) => event.player === source.ctrl },
    ),
  );
  defineCard('Resonating Lute', cardDef => {
    const quoted = cardDef.text.match(/"([^"]+)"/)![1];
    const COLORS = ['W', 'U', 'B', 'R', 'G'];
    // Both mana are of the one colour chosen as the ability resolves.
    const given = {
      cost: { tap: true },
      text: quoted,
      mana: true,
      modes: [
        makeMode(
          quoted,
          [],
          fn((game, ctx) =>
            game.choose(
              ctx.ctrl,
              'Choose the colour of the two mana.',
              COLORS.map(color => ({ id: color, label: `{${color}}{${color}}` })),
              1,
              1,
              ([color]: string[]) => run(game, ctx, [{ op: 'mana', out: [[color], [color]], only: forSpells }]),
            ),
          ),
        ),
      ],
    };
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.hasType(permanent, 'land') && { abilities: [given] },
    );
    const line = row(cardDef, 'Draw a card');
    ability(cardDef, line, { tap: true }, makeMode(line, [], { op: 'draw', n: 1 }), {
      only: (game, _permanent, playerIndex) =>
        game.players[playerIndex].hand.length >= 7 ? null : 'You have fewer than seven cards in your hand.',
    });
  });
  defineCard('Diary of Dreams', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'page counter'), [], { op: 'counters', t: 'self', n: 1, kind: 'page' }),
      { when: yourSpell },
    );
    const line = row(cardDef, '{5}, {T}');
    ability(cardDef, line, { mana: '{5}', tap: true }, makeMode(line, [], { op: 'draw', n: 1 }));
    const [own] = cardDef.activated.slice(-1);
    hooks(cardDef).abilityTax = (_game, source, _playerIndex, holder, activated) =>
      holder === source && activated.text === own.text ? -(source.counters.page ?? 0) : 0;
  });
  defineCard('Strixhaven Skycoach', cardDef => {
    withCrew(cardDef, 2);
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
            'a basic land card',
            found => !!found.basic && isLand(found),
            card => {
              game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
              game.players[ctx.ctrl].hand.push(card);
            },
          ),
        ),
      ),
    );
  });
  defineCard('Professor Dellian Fel', cardDef => {
    const line = row(cardDef, 'emblem');
    const quoted = line.split('"')[1];
    const emblem = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: quoted,
      triggers: [
        {
          on: 'gainLife',
          when: (_game, source, event) => event.player === source.ctrl,
          modes: [
            makeMode(
              quoted,
              [OPP],
              fn((game, ctx) => {
                const who = playerOf(ctx.targets[0]);
                if (who !== undefined) {
                  game.life(who, -ctx.ev.n);
                }
              }),
            ),
          ],
        },
      ],
    });
    ability(
      cardDef,
      line,
      { loyalty: -6 },
      makeMode(
        line,
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, emblem)),
      ),
    );
  });
  defineCard('Ral Zarek, Guest Lecturer', cardDef => {
    // The loyalty abilities in printed order: the compiler read the first and the third.
    const [plus, minusTwo] = cardDef.activated.splice(0);
    const minusOne = row(cardDef, 'each discard');
    const minusSeven = row(cardDef, 'Flip five coins');
    cardDef.activated.push(
      plus,
      {
        cost: { loyalty: -1 },
        text: minusOne,
        modes: [
          makeMode(
            minusOne,
            anyNumber({ zone: 'player' }, 2),
            { op: 'discard', n: 1, t: 0 },
            { op: 'discard', n: 1, t: 1 },
          ),
        ],
      },
      minusTwo,
      {
        cost: { loyalty: -7 },
        text: minusSeven,
        modes: [
          makeMode(
            minusSeven,
            [OPP],
            fn((game, ctx) => {
              const heads = flipCoins(game, ctx.ctrl, 5).filter(Boolean).length;
              const who = playerOf(ctx.targets[0]);
              if (who === undefined || !heads) {
                return;
              }
              game.skipTurns[who] += heads;
              game.event(`${game.pname(who)} will skip their next ${heads} turn(s).`);
            }),
          ),
        ],
      },
    );
  });
  defineCard('Petrified Hamlet', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          game.chooseName(ctx.ctrl, 'Choose a land card name.', isLand, (name: string) => {
            if (permanent) {
              permanent.note = name;
            }
            game.event(`${game.pname(ctx.ctrl)} chooses ${name}.`);
          });
        }),
      ),
    );
    const named = (game: G, holder: any) => (game.here(holder) ? game.nameOf(holder) : holder.card?.name);
    hooks(cardDef).cantActivate = (game, source, _playerIndex, holder, activated) =>
      source.note !== undefined && !activated.mana && named(game, holder) === source.note
        ? `${source.note} was named by ${game.label(source)}, so only its mana abilities can be activated.`
        : null;
    hooks(cardDef).mana = (game, source, permanent) =>
      source.note !== undefined &&
      game.hasType(permanent, 'land') &&
      game.nameOf(permanent) === source.note && [{ colors: ['C'] }];
  });
  // Once during each of its controller's turns, an instant or sorcery card from their hand may be cast for free.
  defineCard('Zaffai and the Tempests', cardDef => {
    hooks(cardDef).permit = (game, source, playerIndex) => {
      if (game.active !== playerIndex || source.used.permit === game.turn) {
        return [];
      }
      const { hand } = game.players[playerIndex];
      // An adventure or other face that is an instant or sorcery is such a spell too, cast as that face.
      return hand.flatMap((card: any) =>
        [card.name, ...(def(card.name).faces ?? [])]
          .filter(name => isSpellCard(def(name)))
          .map(name => ({
            c: card,
            zone: hand,
            free: true,
            spellOnly: true,
            once: source,
            ...(name !== card.name && { face: name }),
          })),
      );
    };
  });
  // It costs less when its target is an instant or sorcery spell: generic mana and coloured symbols both come off.
  defineCard('Brush Off', cardDef => {
    const less = parseCost(row(cardDef, ' less').match(/costs ((?:\{[^}]+\})+) less/)![1]);
    hooks(cardDef).cost = (game, _source, _playerIndex, _spellDef, ctx) => {
      const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
      return item?.kind === 'spell' && isSpellCard(game.spellDef(item))
        ? { generic: -less.generic, removePips: less.pips.map(pip => pip[0]) }
        : undefined;
    };
  });
  defineCard('Divergent Equation', cardDef =>
    spell(cardDef, {
      ...makeMode(
        tidy(cardDef, cardDef.text).replaceAll('\n', ' '),
        [
          graveyardTarget(
            'an instant or sorcery card in your graveyard',
            found => found.types.includes('instant') || found.types.includes('sorcery'),
            true,
            true,
          ),
        ],
        fn((game, ctx) => {
          for (const id of new Set<string>(ctx.targets.filter(Boolean))) {
            const card = game.gyCard(id);
            if (card && game.take(card)) {
              game.players[card.owner].hand.push(card);
            }
          }
          if (ctx.item) {
            ctx.item.exileAfter = true;
          }
        }),
      ),
      ...xSlots,
    }),
  );
  defineCard('Rabid Attack', cardDef => {
    const gains = quotedDef(cardDef.text.match(/"([^"]+)"/)![1])!;
    spell(cardDef, {
      ...makeMode(
        cardDef.text,
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            eot(permanent, { p: 1, gains: [gains] });
          }
        }),
      ),
      slots: 'candidates',
    });
  });
  defineCard('Choreographed Sparks', cardDef => {
    const before = cardDef.h?.onCast;
    hooks(cardDef).onCast = (game, item) => {
      before?.(game, item);
      item.uncopiable = true;
    };
    // A spell its controller controls that passes the test. Another Choreographed Sparks can't be copied, and this
    // one can't target itself (CR 115.5), so they are left out.
    const spellYouControl = (desc: string, test: (types: string[]) => boolean): TargetSpec => ({
      zone: 'stack',
      desc,
      pick: (game, ctrl) =>
        game.stack
          .filter(
            (item: any) =>
              item.kind === 'spell' &&
              item.ctrl === ctrl &&
              item.card?.name !== cardDef.name &&
              test(def(item.face ?? item.card.name).types),
          )
          .map((item: any) => item.id),
    });
    const copyOf = (except?: any) =>
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (item) {
          game.copySpell(item, ctx.ctrl, except);
        }
      });
    const sacrifice = quotedDef(bullet(cardDef, 1).match(/"([^"]+)"/)![1])!;
    const spells = makeMode(
      bullet(cardDef, 0),
      [
        spellYouControl(
          'an instant or sorcery spell you control',
          types => types.includes('instant') || types.includes('sorcery'),
        ),
      ],
      copyOf(),
    );
    const creature = makeMode(
      bullet(cardDef, 1),
      [spellYouControl('a creature spell you control', types => types.includes('creature'))],
      copyOf({ kws: ['haste'], gains: [sacrifice] }),
    );
    spell(cardDef, spells, creature, both(spells, creature));
  });
}

export const sos: SetPlugin = {
  code: 'sos',
  name: 'Secrets of Strixhaven',
  requires: ['standard'],
  data: false,
  mechanics: [casualty, crew, paradigm],
  cards: finishCards,
};
