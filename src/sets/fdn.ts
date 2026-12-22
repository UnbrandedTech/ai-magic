// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  blankAura,
  boost,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  divided,
  eot,
  exileUntilEnd,
  filterOf,
  flag,
  fn,
  freeFromHand,
  fromGraveyard,
  type G,
  graveyardTarget,
  hooks,
  isLand,
  lookAtHand,
  make,
  makeMode,
  mine,
  moreTokens,
  namedToken,
  names,
  notChosen,
  OPP,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  show,
  spell,
  targetPerms,
  thisTurn,
  tokenFx,
  topOfLibrary,
  trig,
  yours,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ reading a card's own wording

  // The card's text the way the compiler reads it: no reminder text, and "~" where the card names itself.
  const tidy = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|planeswalker)\b/gi,
        '~',
      );
  const rowOf = (cardDef: CardDef, has: string) => {
    const found = tidy(cardDef)
      .split('\n')
      .find(row => row.includes(has));
    if (found === undefined) {
      throw new Error(`hand-written card: ${cardDef.name} has no line with "${has}"`);
    }
    return found;
  };
  // What a triggered ability does: its line without the condition in front of the first comma.
  const rest = (row: string) => row.slice(row.indexOf(', ') + 2);

  // ------------------------------------------------------------------ questions about the game

  const sub = (game: G, permanent: any, type: string) => game.subtypes(permanent).includes(type);
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  // ponytail: the engine keeps no per-turn record of attacks or of single life gains, so these two read this
  // turn's log lines, which the engine writes for every attack declaration and every change of life total.
  const logged = (game: G, test: (text: string) => boolean) => {
    let count = 0;
    for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn; i -= 1) {
      if (game.log[i].kind === 'event' && test(game.log[i].text ?? '')) {
        count += 1;
      }
    }
    return count;
  };
  const attacked = (game: G, me: number) =>
    logged(game, text => text.startsWith(`${game.pname(me)} attacks with `) && !text.endsWith('with nothing.')) > 0;
  // True while the life gain being announced is that player's first this turn.
  const firstGain = (game: G, me: number) =>
    logged(game, text => text.startsWith(`${game.pname(me)} gains `) && text.includes(' life (now ')) === 1;
  const died = (game: G) => (game.players[0].stats.died ?? 0) > 0;
  const permanents = (game: G, me: number) => mine(game, me, permanent => game.hasType(permanent, 'permanent'));
  const bigOne = (game: G, me: number, except?: any) =>
    creatures(game, me).some((permanent: any) => permanent !== except && game.power(permanent) >= 4);

  // ------------------------------------------------------------------ shared effects

  // A reflexive trigger ("when you do, ..."): it goes on the stack once the effect that set it up is done.
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ trigger$/, ''),
        kws: ctx.kws,
        trig: { on: 'reflex', modes: [mode] },
      },
      game.perm(ctx.source),
    );
  // Looks at the top n cards, may take one that passes the test, and puts the rest on the bottom at random.
  const dig = (game: G, me: number, n: number, test: (cardDef: CardDef) => boolean, to: 'hand' | 'bf' = 'hand') => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      me,
      `You look at ${names(top)}. You may reveal one of these and put it ${to === 'bf' ? 'onto the battlefield' : 'into your hand'}; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
      0,
      1,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          game.event(`${player.name} reveals ${card.name}.`);
          if (to === 'bf') {
            game.enter(card, me);
          } else {
            player.hand.push(card);
          }
        }
        game.bottomRandom(me, top);
      },
    );
  };
  // The power of a card that is not on the battlefield. A power that an ability of the card defines counts in
  // every zone (CR 604.3), so the engine works it out as it would for a permanent of that player's with no changes.
  const cardPower = (game: G, cardDef: CardDef, me: number): number =>
    game.basePT({ card: { name: cardDef.name, owner: me }, ctrl: me, counters: {}, mods: [] })[0];
  // Mills through the engine, so that `mill` and `graveyard` replacement effects apply.
  const millCards = (game: G, me: number, n: number) => {
    const cards = game.mill(me, n);
    game.event(`${game.players[me].name} mills ${names(cards)}.`);
    return cards;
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
  // Returns a card to the battlefield from its owner's graveyard, if it is still there.
  const comeBack = (game: G, card: any, options: any = {}, ctrl: number = card.owner) =>
    game.players[card.owner].graveyard.includes(card) && game.take(card) ? game.enter(card, ctrl, options) : undefined;
  const loyal = (cardDef: CardDef, start: string, n: number, targets: TargetSpec[], ...effects: Effect[]) => {
    const row = rowOf(cardDef, `${start}:`);
    ability(cardDef, row, { loyalty: n }, makeMode(after(row), targets, ...effects));
  };
  // ponytail: an emblem is a token of type "emblem" that nothing can target, destroy or move, as in fra.ts.
  const emblem = (cardDef: CardDef, overrides: Partial<CardDef>) => {
    const name = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: rowOf(cardDef, 'emblem').split('"')[1],
      ...overrides,
    });
    return fn((game, ctx) => createNamed(game, ctx.ctrl, name));
  };
  const self = (cardDef: CardDef, apply: (game: G, source: any) => any) =>
    boost(cardDef, (game, source, permanent) => permanent === source && apply(game, source));
  // "Other <type>s you control get +1/+1."
  const lord = (cardDef: CardDef, type: string, bonus: any = { p: 1, t: 1 }) =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, type) &&
        bonus,
    );
  const gainTrigger = (cardDef: CardDef, yourTurnOnly: boolean) =>
    trig(cardDef, 'gainLife', scripted(rest(rowOf(cardDef, 'for the first time'))), {
      when: (game, source, event) =>
        yours(game, source, event) && (!yourTurnOnly || game.active === source.ctrl) && firstGain(game, source.ctrl),
    });
  const secondDraw = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'draw', mode, {
      when: (game, source, event) => yours(game, source, event) && game.players[source.ctrl].stats.drawn === 2,
    });
  const raidEtb = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'etb', mode, {
      when: (game, source, event) => event.perm === source && attacked(game, source.ctrl),
    });
  const copyOf = (game: G, ctx: Ctx, cardDef: CardDef) =>
    game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl);

  const from = (row: string, marker: string) => row.slice(row.indexOf(marker) + marker.length);
  // The options of a "choose one —" card, without their bullets.
  const bullets = (cardDef: CardDef) =>
    tidy(cardDef)
      .split('\n')
      .filter(row => row.startsWith('•'))
      .map(row => row.slice(1).trim());
  const raidEnd = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'endStep', mode, {
      when: (game, source, event) => yours(game, source, event) && attacked(game, source.ctrl),
    });
  const teamPump = (power: number, toughness: number, ...kws: string[]): Effect => ({
    op: 'pump',
    team: true,
    p: power,
    tt: toughness,
    kws,
  });
  // Exiles a permanent and returns its card to the battlefield at the beginning of the next end step.
  const blink = (game: G, permanent: any, ctx: Ctx) => {
    const { card, token } = permanent;
    game.leave(permanent, 'exile');
    if (token) {
      return;
    }
    game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
      if (game.players[card.owner].exile.includes(card) && game.take(card)) {
        game.enter(card, card.owner);
      }
    });
  };

  // Every creature type among the loaded cards and tokens.
  const creatureTypes = () =>
    [
      ...new Set(
        [...Object.values(CARDS), ...Object.values(TOKENS)].filter(isCreatureCard).flatMap(cardDef => cardDef.subtypes),
      ),
    ].sort();
  // What deals the damage of an effect: the permanent whose ability it is, or the card of the spell, so that
  // replacement effects and records see the source.
  const dealer = (game: G, ctx: Ctx) => game.dealer(ctx);
  const fight = (game: G, first: any, second: any) => {
    const [firstPower, secondPower] = [game.power(first), game.power(second)];
    const [firstKws, secondKws] = [game.kws(first), game.kws(second)];
    game.damagePerm(second, firstPower, firstKws, first.ctrl, first);
    game.damagePerm(first, secondPower, secondKws, second.ctrl, second);
  };

  const ANY_COLOR = ['W', 'U', 'B', 'R', 'G'];
  const playerOrWalker: TargetSpec = {
    zone: 'any',
    desc: 'a player (P0 or P1) or a planeswalker',
    pick: (game: G, ctrl: number) => [
      ...['P0', 'P1'].filter(
        (_ref, i) => i === ctrl || (!game.players[i].stats.hexproof && !game.has(i, 'playerHexproof')),
      ),
      ...game.battlefield
        .filter((permanent: any) => game.hasType(permanent, 'planeswalker'))
        .map((permanent: any) => permanent.id),
    ],
  };
  const playerOf = (ref: string | null) => +(ref ?? 'P0').slice(1);
  const countSpells = (game: G, me: number) =>
    game.players[me].graveyard.filter((card: any) => isSpellCard(def(card.name))).length;
  const basicLand = (cardDef: CardDef) => cardDef.basic && isLand(cardDef);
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
  // Searches a library for any one card and puts it into the hand, unseen, or into the graveyard.
  const tutor = (game: G, me: number, to: 'hand' | 'graveyard', then?: () => void) =>
    (to === 'hand' ? search : searchRevealed)(
      game,
      me,
      'a card',
      () => true,
      card => (to === 'hand' ? game.players[me].hand.push(card) : game.bury(card)),
      1,
      then,
    );
  // Cost: sacrifice another creature. `record` notes what the ability needs to know about it.
  const sacAnother = (record: (game: G, gone: any, paid: any) => void = () => {}) => ({
    can: (game: G, permanent: any, playerIndex: number) =>
      creatures(game, playerIndex).some((other: any) => other !== permanent && game.canSacrifice(other)),
    pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
      game.pickPerms(
        playerIndex,
        'Choose another creature to sacrifice.',
        creatures(game, playerIndex).filter((other: any) => other !== permanent && game.canSacrifice(other)),
        1,
        1,
        ([gone]: any[]) => {
          record(game, gone, paid);
          game.leave(gone, 'graveyard');
          next();
        },
      ),
  });
  // Cost: remove n counters of a kind from the permanent itself.
  const removeCounters = (kind: string, n: number) => ({
    can: (_game: G, permanent: any) => (permanent.counters[kind] ?? 0) >= n,
    pay: (_game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
      permanent.counters[kind] -= n;
      next();
    },
  });
  // "Until end of turn, target creature gains 'When this creature dies, return it to the battlefield ...'"
  const diesThisTurn = (game: G, permanent: any, text: string, apply: (event: any) => void) =>
    game.turnTrigs.push({
      on: 'dies',
      test: (event: any) => event.perm === permanent,
      ctrl: permanent.ctrl,
      name: game.defOf(permanent).name,
      text,
      fn: apply,
    });
  const exileInstead = (n: number) => [
    { op: 'damage', n, t: 0 },
    fn((game, ctx) => {
      const permanent = game.perm(ctx.targets[0]);
      if (permanent) {
        eot(permanent, { kws: ['exile instead'] });
      }
    }),
  ];
  const chooseColor = (game: G, ctrl: number, enter: (options?: any) => any) =>
    game.choose(
      ctrl,
      'Choose a color.',
      ANY_COLOR.map(code => ({ id: code, label: code })),
      1,
      1,
      ([code]: string[]) => enter({ note: code }),
    );
  const chooseType = (game: G, ctrl: number, then: (type: string) => void) =>
    game.choose(
      ctrl,
      'Choose a creature type.',
      creatureTypes().map(type => ({ id: type, label: type })),
      1,
      1,
      ([type]: string[]) => then(type),
    );

  // ------------------------------------------------------------------ white

  defineCard('Arahbo, the First Fang', cardDef => {
    lord(cardDef, 'Cat');
    trig(cardDef, 'enters', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (game, source, event) =>
        event.perm.ctrl === source.ctrl &&
        (event.perm === source || (!event.perm.token && sub(game, event.perm, 'Cat'))),
    });
  });
  defineCard('Armasaur Guide', cardDef =>
    trig(cardDef, 'attackAny', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (game, source, event) => yours(game, source, event) && game.combat?.attackers.length >= 3,
    }),
  );
  defineCard('Cat Collector', cardDef => gainTrigger(cardDef, true));
  defineCard('Celestial Armor', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [battlefield('creature you control')],
        { op: 'attach', t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['hexproof', 'indestructible'] });
          }
        }),
      ),
    ),
  );
  defineCard('Claws Out', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Cat')).length;
  });
  defineCard('Felidar Savior', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [1, 2].map(() => ({ ...battlefield('other creature you control'), optional: true, group: 'savior' })),
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            const permanent = game.perm(id);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Hare Apparent', cardDef => {
    flag(cardDef, 'anyNumber');
    const row = rowOf(cardDef, 'enters');
    const rabbit = tokenFx('Create a 1/1 white Rabbit creature token.');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) =>
          make(
            game,
            ctx,
            rabbit,
            creatures(game, ctx.ctrl).filter(
              (permanent: any) => permanent.id !== ctx.source && game.defOf(permanent).name === cardDef.name,
            ).length,
          ),
        ),
      ),
    );
  });
  defineCard('Inspiring Paladin', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        permanent.counters['+1/+1'] > 0 && { kws: ['first strike'] },
    ),
  );
  defineCard('Luminous Rebuke', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
  });
  defineCard('Raise the Past', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const small = game.players[ctx.ctrl].graveyard.filter(
            (card: any) => isCreatureCard(def(card.name)) && def(card.name).mv <= 2,
          );
          game.enterAll(small.map((card: any) => ({ card, ctrl: card.owner })));
        }),
      ),
    ),
  );
  defineCard('Skyknight Squire', cardDef =>
    self(cardDef, (_game, source) => source.counters['+1/+1'] >= 3 && { kws: ['flying'], add: ['Knight'] }),
  );
  defineCard('Squad Rallier', cardDef => {
    const row = tidy(cardDef);
    ability(
      cardDef,
      row,
      { mana: '{2}{W}' },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, x => isCreatureCard(x) && cardPower(game, x, ctx.ctrl) <= 2)),
      ),
    );
  });
  defineCard('Sun-Blessed Healer', cardDef => {
    cardDef.kicker = { mana: parseCost('{1}{W}'), text: '{1}{W}' };
    trig(cardDef, 'etb', scripted(rowOf(cardDef, 'if it was kicked').split('kicked, ')[1]), {
      when: (_game, source, event) => event.perm === source && !!source.cast?.kicked,
    });
  });
  defineCard('Vanguard Seraph', cardDef => gainTrigger(cardDef, false));

  // ------------------------------------------------------------------ blue

  defineCard('Arcane Epiphany', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Wizard')).length ? 1 : 0;
  });
  defineCard('Archmage of Runes', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && isSpellCard(spellDef) ? -1 : 0;
  });
  defineCard('Cephalid Inkmage', cardDef =>
    self(cardDef, (game, source) => game.players[source.ctrl].graveyard.length >= 7 && { kws: ["can't be blocked"] }),
  );
  defineCard('Curator of Destinies', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const top = player.library.splice(0, 5);
          if (!top.length) {
            return;
          }
          game.choose(
            me,
            `You look at ${names(top)}. Choose the cards for the face-up pile; the rest form the face-down pile.`,
            top.map((card: any) => ({ id: card.id, label: card.name })),
            0,
            top.length,
            (ids: string[]) => {
              const faceUp = top.filter((card: any) => ids.includes(card.id));
              const faceDown = top.filter((card: any) => !ids.includes(card.id));
              game.choose(
                1 - me,
                `${player.name} made a face-up pile (${names(faceUp)}) and a face-down pile of ${faceDown.length} card(s). Choose the pile that goes to their hand; the other goes to their graveyard.`,
                [
                  { id: 'up', label: 'The face-up pile' },
                  { id: 'down', label: 'The face-down pile' },
                ],
                1,
                1,
                ([pile]: string[]) => {
                  player.hand.push(...(pile === 'up' ? faceUp : faceDown));
                  for (const card of pile === 'up' ? faceDown : faceUp) {
                    game.bury(card);
                  }
                  game.event(`${player.name} takes the face-${pile} pile.`);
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
  defineCard('Drake Hatcher', cardDef => {
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'incubation', ctx.ev.n);
          }
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
    const row = rowOf(cardDef, 'Remove three');
    ability(
      cardDef,
      row,
      {
        extra: {
          can: (_game, permanent) => (permanent.counters.incubation ?? 0) >= 3,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            permanent.counters.incubation -= 3;
            next();
          },
        },
      },
      scripted(after(row)),
    );
  });
  defineCard('Erudite Wizard', cardDef => secondDraw(cardDef, scripted(rest(tidy(cardDef)))));
  defineCard('Faebloom Trick', cardDef => {
    const [first, second] = tidy(cardDef).split('. ');
    const tap = scripted(rest(second));
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          // The reflexive trigger waits for the tokens, which a question about token replacements can hold up.
          const faeries = tokenFx(`${first}.`);
          game.createTokens(ctx.ctrl, [{ name: faeries.token, n: faeries.n, tapped: false }], (made: any[]) => {
            if (made.length) {
              reflex(game, ctx, tap);
            }
          });
        }),
      ),
    );
  });
  defineCard('Homunculus Horde', cardDef =>
    secondDraw(
      cardDef,
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => copyOf(game, ctx, cardDef)),
      ),
    ),
  );
  defineCard('Inspiration from Beyond', cardDef =>
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Mill'),
        [],
        fn((game, ctx) => {
          millCards(game, ctx.ctrl, 3);
          game.pickCards(
            ctx.ctrl,
            'Return an instant or sorcery card from your graveyard to your hand.',
            game.players[ctx.ctrl].graveyard.filter((card: any) => isSpellCard(def(card.name))),
            1,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
                game.event(`${card.name} returns to its owner's hand from the graveyard.`);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Kaito, Cunning Infiltrator', cardDef => {
    const made = cardDef.activated.splice(0);
    trig(cardDef, 'combatDamage', scripted(rest(rowOf(cardDef, 'combat damage'))), {
      when: (_game, source, event) => event.perm?.ctrl === source.ctrl,
    });
    loyal(
      cardDef,
      '+1',
      1,
      [{ ...battlefield('creature you control'), optional: true }],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { kws: ["can't be blocked"] });
        }
      }),
      { op: 'draw', n: 1 },
      { op: 'discard', n: 1 },
    );
    cardDef.activated.push(...made);
    const ninja = made[0].modes[0];
    loyal(cardDef, '−9', -9, [], emblem(cardDef, { triggers: [{ on: 'cast', when: () => true, modes: [ninja] }] }));
  });
  defineCard('Kiora, the Rising Tide', cardDef => {
    const row = rowOf(cardDef, 'attacks');
    const scion = namedToken('Scion of the Deep', {
      types: ['creature'],
      subtypes: ['Octopus'],
      colors: ['U'],
      power: 8,
      toughness: 8,
      legendary: true,
      typeLine: 'Token Legendary Creature — Octopus',
    });
    const deep = (game: G, me: number) => game.players[me].graveyard.length >= 7;
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) => {
          if (deep(game, ctx.ctrl)) {
            game.may(ctx.ctrl, `Create ${scion}?`, () => createNamed(game, ctx.ctrl, scion));
          }
        }),
      ),
      { when: (game, source, event) => event.perm === source && deep(game, source.ctrl) },
    );
  });
  defineCard('Lunar Insight', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) =>
          game.draw(
            ctx.ctrl,
            new Set(
              permanents(game, ctx.ctrl)
                .filter((permanent: any) => !game.hasType(permanent, 'land'))
                .map((permanent: any) => game.defOf(permanent).mv),
            ).size,
          ),
        ),
      ),
    ),
  );
  defineCard('Mischievous Mystic', cardDef => secondDraw(cardDef, scripted(rest(rowOf(cardDef, 'second card')))));
  defineCard('Skyship Buccaneer', cardDef => raidEtb(cardDef, scripted('Draw a card.')));
  defineCard('Sphinx of Forgotten Lore', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [graveyardTarget('an instant or sorcery card in your graveyard', isSpellCard)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.grant(card, { by: ctx.ctrl, zone: 'graveyard', until: game.turn, exile: true, spellOnly: true });
          }
        }),
      ),
    ),
  );
  defineCard('Uncharted Voyage', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef).replace('\n', ' '),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            topOrBottom(game, permanent);
          }
        }),
        { op: 'surveil', n: 1 },
      ),
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard('Arbiter of Woe', cardDef => {
    cardDef.addSac = filterOf('creature');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        { op: 'discard', n: 1, each: 'opp' },
        { op: 'life', n: -2, each: 'opp' },
        { op: 'draw', n: 1 },
        { op: 'life', n: 2 },
      ),
    );
  });
  defineCard('Crypt Feaster', cardDef => {
    const threshold = (game: G, me: number) => game.players[me].graveyard.length >= 7;
    const pump = scripted(from(rowOf(cardDef, 'attacks'), 'graveyard, '));
    trig(
      cardDef,
      'attacks',
      makeMode(
        pump.text,
        [],
        // The condition is asked again as the ability resolves (CR 603.4).
        fn((game, ctx) => {
          if (threshold(game, ctx.ctrl)) {
            for (const effect of pump.effects) {
              game.exec(effect, ctx);
            }
          }
        }),
      ),
      { when: (game, source, event) => event.perm === source && threshold(game, source.ctrl) },
    );
  });
  defineCard('Gutless Plunderer', cardDef =>
    raidEtb(
      cardDef,
      makeMode(
        from(rowOf(cardDef, 'Raid'), 'this turn, '),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. You may put one back on top of your library; the rest go to your graveyard.`,
            top,
            0,
            1,
            (kept: any[]) => {
              player.library.unshift(...kept);
              for (const card of top.filter((other: any) => !kept.includes(other))) {
                game.bury(card);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('High-Society Hunter', cardDef =>
    trig(cardDef, 'creatureDies', scripted(rest(rowOf(cardDef, 'nontoken'))), {
      when: (_game, source, event) => event.perm !== source && !event.perm.token,
    }),
  );
  defineCard('Midnight Snack', cardDef => {
    raidEnd(cardDef, scripted(from(rowOf(cardDef, 'Raid'), 'this turn, ')));
    const row = rowOf(cardDef, 'Sacrifice');
    ability(
      cardDef,
      row,
      { mana: '{2}{B}', sac: true },
      makeMode(after(row), [OPP], { op: 'life', n: '-lifeGained', t: 0 }),
    );
  });
  defineCard('Revenge of the Rats', cardDef => {
    const row = rowOf(cardDef, 'Create');
    const rat = tokenFx(`${row.split(' for each')[0]}.`);
    spell(
      cardDef,
      makeMode(
        row,
        [],
        fn((game, ctx) =>
          make(
            game,
            ctx,
            rat,
            game.players[ctx.ctrl].graveyard.filter((card: any) => isCreatureCard(def(card.name))).length,
          ),
        ),
      ),
    );
  });
  defineCard("Seeker's Folly", cardDef => {
    const [discard, shrink] = bullets(cardDef);
    spell(
      cardDef,
      scripted(discard),
      makeMode(
        shrink,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            eot(permanent, { p: -1, t: -1 });
          }
        }),
      ),
    );
  });
  defineCard('Tragic Banshee', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = died(game) ? -13 : -1;
          if (permanent) {
            eot(permanent, { p: n, t: n });
          }
        }),
      ),
    ),
  );
  defineCard('Vampire Gourmand', cardDef => {
    const row = tidy(cardDef);
    trig(
      cardDef,
      'attacks',
      makeMode(rest(row), [], {
        op: 'ifDo',
        may: true,
        cost: { sac: filterOf('other creature') },
        text: rest(row),
        reflex: false,
        after: makeMode(
          from(row, 'If you do, '),
          [],
          { op: 'draw', n: 1 },
          fn((game, ctx) => {
            const source = game.perm(ctx.source);
            if (source) {
              eot(source, { kws: ["can't be blocked"] });
            }
          }),
        ),
      }),
    );
  });
  defineCard('Vengeful Bloodwitch', cardDef =>
    trig(cardDef, 'creatureDies', scripted(rest(tidy(cardDef))), {
      when: (_game, source, event) => event.perm.ctrl === source.ctrl,
    }),
  );
  defineCard('Zul Ashur, Lich Lord', cardDef => {
    const row = rowOf(cardDef, '{T}');
    ability(
      cardDef,
      row,
      { tap: true },
      makeMode(
        after(row),
        [
          graveyardTarget(
            'a Zombie creature card in your graveyard',
            x => isCreatureCard(x) && x.subtypes.includes('Zombie'),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.grant(card, { by: ctx.ctrl, zone: 'graveyard', until: game.turn, spellOnly: true });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ red

  defineCard('Battlesong Berserker', cardDef =>
    trig(cardDef, 'attackAny', scripted(rest(tidy(cardDef))), { when: yours }),
  );
  defineCard('Bulk Up', cardDef =>
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Double'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: game.power(permanent) });
          }
        }),
      ),
    ),
  );
  defineCard('Courageous Goblin', cardDef =>
    trig(cardDef, 'attacks', scripted(from(tidy(cardDef), 'greater, ')), {
      when: (game, source, event) => event.perm === source && bigOne(game, source.ctrl),
    }),
  );
  defineCard('Fiery Annihilation', cardDef => {
    const gear = pickOf(
      'an Equipment attached to the first target',
      (game, permanent) => sub(game, permanent, 'Equipment') && !!permanent.attached,
      true,
    );
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      choice.targets[1] && game.perm(choice.targets[1])?.attached !== choice.targets[0]
        ? 'The Equipment must be attached to the creature this spell targets.'
        : null;
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature'), gear],
        { op: 'damage', n: 5, t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const attached = game.perm(ctx.targets[1]);
          // The creature this spell was aimed at, which still says which Equipment is meant when the creature
          // itself has become an illegal target.
          const host = ctx.item?.targets[0] ?? ctx.targets[0];
          if (attached && game.perm(host) && attached.attached === host) {
            game.leave(attached, 'exile');
          }
          if (permanent) {
            eot(permanent, { kws: ['exile instead'] });
          }
        }),
      ),
    );
  });
  defineCard('Goblin Boarders', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (attacked(game, permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
  });
  defineCard('Goblin Negotiation', cardDef => {
    const goblin = tokenFx('Create a 1/1 red Goblin creature token.');
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const before = permanent.damage;
          const lethal = Math.max(0, game.toughness(permanent) - before);
          game.damagePerm(permanent, ctx.x ?? 0, ctx.kws, ctx.ctrl, dealer(game, ctx));
          make(game, ctx, goblin, Math.max(0, permanent.damage - before - lethal));
        }),
      ),
    );
  });
  defineCard('Gorehorn Raider', cardDef => raidEtb(cardDef, scripted(from(tidy(cardDef), 'this turn, '))));
  defineCard('Kellan, Planar Trailblazer', cardDef => {
    const [first, second] = tidy(cardDef).split('\n');
    const types = (source: any, ...subs: string[]) => {
      source.perma = [...(source.perma ?? []), { p: 0, t: 0, kws: [], subs }];
    };
    ability(
      cardDef,
      first,
      { mana: '{1}{R}' },
      makeMode(
        after(first),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || !sub(game, source, 'Scout')) {
            return;
          }
          types(source, 'Human', 'Faerie', 'Detective');
          source.note = 'gained';
        }),
      ),
    );
    trig(cardDef, 'combatDamage', scripted(first.split('"')[1].split(', ').slice(1).join(', ')), {
      when: (_game, source, event) => event.perm === source && source.note === 'gained',
    });
    ability(
      cardDef,
      second,
      { mana: '{2}{R}' },
      makeMode(
        after(second),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || !sub(game, source, 'Detective')) {
            return;
          }
          types(source, 'Human', 'Faerie', 'Rogue');
          source.perma.push({ p: 0, t: 0, kws: ['double strike'], base: [3, 2] });
        }),
      ),
    );
  });
  defineCard('Searslicer Goblin', cardDef => raidEnd(cardDef, scripted(from(tidy(cardDef), 'this turn, '))));
  defineCard('Slumbering Cerberus', cardDef => {
    flag(cardDef, 'noUntap');
    trig(cardDef, 'eachEnd', scripted(from(rowOf(cardDef, 'Morbid'), 'this turn, ')), { when: died });
  });
  defineCard('Strongbox Raider', cardDef =>
    raidEtb(
      cardDef,
      makeMode(
        from(tidy(cardDef), 'this turn, '),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const cards = player.library.splice(0, 2);
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          game.pickCards(
            me,
            'Choose the card you may play until the end of your next turn.',
            cards,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.grant(card, { by: me, zone: 'exile', until: game.turn + (game.active === me ? 2 : 1) });
              }
            },
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  defineCard('Cackling Prowler', cardDef =>
    trig(cardDef, 'endStep', scripted(from(rowOf(cardDef, 'Morbid'), 'this turn, ')), {
      when: (game, source, event) => yours(game, source, event) && died(game),
    }),
  );
  defineCard('Felling Blow', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const other = game.perm(ctx.targets[1]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          if (other) {
            game.damagePerm(other, game.power(permanent), game.kws(permanent), permanent.ctrl, permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Loot, Exuberant Explorer', cardDef => {
    flag(cardDef, 'extraLand');
    const row = rowOf(cardDef, '{T}');
    ability(
      cardDef,
      row,
      { mana: '{4}{G}{G}', tap: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const lands = game.lands(ctx.ctrl).length;
          dig(game, ctx.ctrl, 6, x => isCreatureCard(x) && x.mv <= lands, 'bf');
        }),
      ),
    );
  });
  defineCard('Mossborn Hydra', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        rest(rowOf(cardDef, 'Landfall')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, '+1/+1', source.counters['+1/+1'] ?? 0);
          }
        }),
      ),
    ),
  );
  defineCard('Needletooth Pack', cardDef =>
    trig(cardDef, 'endStep', scripted(from(tidy(cardDef), 'this turn, ')), {
      when: (game, source, event) => yours(game, source, event) && died(game),
    }),
  );
  defineCard('Preposterous Proportions', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [], teamPump(10, 10, 'vigilance'))),
  );
  defineCard('Spinner of Souls', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Reveal cards from the top of your library until you reveal a creature card?', () => {
            const { hit, rest: others } = game.digUntil(ctx.ctrl, isCreatureCard);
            game.event(`${game.pname(ctx.ctrl)} reveals ${names([...others, ...hit])}.`);
            game.players[ctx.ctrl].hand.push(...hit);
            game.bottomRandom(ctx.ctrl, others);
          }),
        ),
      ),
      {
        when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl && !event.perm.token,
      },
    ),
  );
  defineCard('Sylvan Scavenging', cardDef => {
    const [grow, raccoon] = bullets(cardDef);
    const token = tokenFx(`${raccoon.split(' if ')[0]}.`);
    trig(cardDef, 'endStep', [
      scripted(grow),
      makeMode(
        raccoon,
        [],
        fn((game, ctx) => bigOne(game, ctx.ctrl) && make(game, ctx, token)),
      ),
    ]);
  });

  // ------------------------------------------------------------------ multicolored

  defineCard('Alesha, Who Laughs at Fate', cardDef => {
    const fits: TargetSpec = {
      zone: 'gy',
      desc: "a creature card in your graveyard with mana value no greater than Alesha's power",
      pick: (game: G, ctrl: number, source?: string) => {
        // CR 608.2h: once Alesha has left, her power as she last existed on the battlefield.
        const alesha = game.perm(source);
        const power = alesha ? game.power(alesha) : (game.lki(source)?.power ?? -1);
        return game.players[ctrl].graveyard
          .filter((card: any) => isCreatureCard(def(card.name)) && def(card.name).mv <= power)
          .map((card: any) => card.id);
      },
    };
    raidEnd(cardDef, makeMode(from(rowOf(cardDef, 'Raid'), 'this turn, '), [fits], { op: 'reanimate', t: 0 }));
  });
  defineCard('Ashroot Animist', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [battlefield('other creature you control')],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          const n = source ? game.power(source) : (game.lki(ctx.source)?.power ?? 0);
          if (permanent) {
            eot(permanent, { p: n, t: n, kws: ['trample'] });
          }
        }),
      ),
    ),
  );
  defineCard('Dreadwing Scavenger', cardDef => {
    const loot = scripted(from(rowOf(cardDef, 'enters or attacks'), 'attacks, '));
    trig(cardDef, 'etb', loot);
    trig(cardDef, 'attacks', loot);
  });
  defineCard('Fiendish Panda', cardDef => {
    const fits: TargetSpec = {
      zone: 'gy',
      desc: "another non-Bear creature card in your graveyard with mana value no greater than this creature's power",
      pick: (game: G, ctrl: number, source?: string) => {
        // CR 603.10a: the Panda's power as it last existed, which counts what left the battlefield with it.
        const last = game.lki(source);
        return game.players[ctrl].graveyard
          .filter((card: any) => {
            const other = def(card.name);
            return (
              card !== last?.card &&
              isCreatureCard(other) &&
              !other.subtypes.includes('Bear') &&
              other.mv <= (last?.power ?? -1)
            );
          })
          .map((card: any) => card.id);
      },
    };
    trig(cardDef, 'dies', makeMode(rest(rowOf(cardDef, 'dies')), [fits], { op: 'reanimate', t: 0 }));
  });
  defineCard('Koma, World-Eater', cardDef => {
    const coil = tokenName("Koma's Coil", 3, 3, ['U'], ['Serpent'], false, []);
    trig(
      cardDef,
      'combatDamage',
      makeMode(rest(rowOf(cardDef, 'combat damage')), [], { op: 'token', n: 4, token: coil }),
      {
        when: (_game, source, event) => event.perm === source,
      },
    );
  });
  defineCard('Kykar, Zephyr Awakener', cardDef => {
    const [flicker, spirit] = bullets(cardDef);
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'castNoncreature');
    trig(cardDef, 'castNoncreature', [
      makeMode(
        flicker,
        [battlefield('other creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
      scripted(spirit),
    ]);
  });
  defineCard('Perforating Artist', cardDef =>
    raidEnd(
      cardDef,
      makeMode(
        from(tidy(cardDef), 'this turn, '),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          const sacs = permanents(game, opp).filter(
            (permanent: any) => !game.hasType(permanent, 'land') && game.canSacrifice(permanent),
          );
          const { hand } = game.players[opp];
          game.choose(
            opp,
            `${cardDef.name}: you lose 3 life unless you sacrifice a nonland permanent or discard a card.`,
            [
              ...(sacs.length ? [{ id: 'sacrifice', label: 'Sacrifice a nonland permanent' }] : []),
              ...(hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
              { id: 'lose', label: 'Lose 3 life' },
            ],
            1,
            1,
            ([id]: string[]) => {
              if (id === 'lose') {
                game.life(opp, -3);
              } else if (id === 'discard') {
                game.discard(opp, 1, ctx.ctrl);
              } else {
                game.pickPerms(opp, 'Sacrifice a nonland permanent.', sacs, 1, 1, ([permanent]: any[]) =>
                  game.sacrifice(permanent),
                );
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Wardens of the Cycle', cardDef =>
    trig(
      cardDef,
      'endStep',
      bullets(cardDef).map(text => scripted(text)),
      {
        when: (game, source, event) => yours(game, source, event) && died(game),
      },
    ),
  );
  defineCard('Zimone, Paradox Sculptor', cardDef => {
    const upToTwo = (what: string) => [1, 2].map(() => ({ ...battlefield(what), optional: true, group: 'zimone' }));
    const each = (game: G, ctx: Ctx, apply: (permanent: any) => void) => {
      for (const id of new Set(ctx.targets.filter(Boolean))) {
        const permanent = game.perm(id);
        if (permanent) {
          apply(permanent);
        }
      }
    };
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(rowOf(cardDef, 'combat')),
        upToTwo('creature you control'),
        fn((game, ctx) => each(game, ctx, permanent => game.putCounters(permanent, '+1/+1', 1))),
      ),
    );
    const row = rowOf(cardDef, '{T}');
    ability(
      cardDef,
      row,
      { mana: '{G}{U}', tap: true },
      makeMode(
        after(row),
        upToTwo('creature or artifact you control'),
        fn((game, ctx) =>
          each(game, ctx, permanent => {
            for (const [kind, n] of Object.entries(permanent.counters)) {
              game.putCounters(permanent, kind, n);
            }
          }),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Banner of Kinship', cardDef => {
    // ponytail: the list offered is every creature type among the loaded cards.
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Choose a creature type.',
        creatureTypes().map(type => ({ id: type, label: type })),
        1,
        1,
        ([type]: string[]) =>
          enter({
            note: type,
            counters: {
              fellowship: creatures(game, ctrl).filter((permanent: any) => sub(game, permanent, type)).length,
            },
          }),
      );
    boost(cardDef, (game, source, permanent) => {
      const n = source.counters.fellowship ?? 0;
      return (
        !!source.note &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, source.note) && { p: n, t: n }
      );
    });
  });
  defineCard('Quick-Draw Katana', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        source.attached === permanent.id && game.active === source.ctrl && { p: 2, t: 0, kws: ['first strike'] },
    ),
  );
  defineCard('Ravenous Amulet', cardDef => {
    const [feed, drain] = tidy(cardDef).split('\n');
    ability(
      cardDef,
      feed,
      { mana: '{1}', tap: true, extra: sacOne('a creature', (game, permanent) => game.isCreature(permanent)) },
      makeMode(after(feed), [], { op: 'draw', n: 1 }, { op: 'counters', kind: 'soul', n: 1, t: 'self' }),
      { sorcery: true },
    );
    ability(
      cardDef,
      drain,
      {
        mana: '{4}',
        tap: true,
        sac: true,
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            paid.soul = permanent.counters.soul ?? 0;
            next();
          },
        },
      },
      makeMode(
        after(drain),
        [],
        fn((game, ctx) => game.life(1 - ctx.ctrl, -ctx.paid.soul)),
      ),
    );
  });
  defineCard('Scrawling Crawler', cardDef =>
    trig(
      cardDef,
      'draw',
      makeMode(
        rest(rowOf(cardDef, 'opponent draws')),
        [],
        fn((game, ctx) => game.life(ctx.ev.player, -1)),
      ),
      { when: (_game, source, event) => event.player !== source.ctrl },
    ),
  );
  defineCard('Soulstone Sanctuary', cardDef => {
    const row = rowOf(cardDef, '{4}');
    ability(
      cardDef,
      row,
      { mana: '{4}' },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || source.note === 'awake') {
            return;
          }
          source.note = 'awake';
          source.perma = [
            ...(source.perma ?? []),
            { p: 0, t: 0, kws: ['vigilance'], add: ['creature', ...creatureTypes()], base: [3, 3] },
          ];
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ cards from earlier sets: white

  defineCard('Ajani, Caller of the Pride', cardDef => {
    const cat = tokenFx('Create a 2/2 white Cat creature token.');
    loyal(
      cardDef,
      '−8',
      -8,
      [],
      fn((game, ctx) => make(game, ctx, cat, Math.max(0, game.players[ctx.ctrl].life))),
    );
  });
  defineCard('Angel of Finality', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const player = game.players[+ctx.targets[0].slice(1)];
          game.event(`${player.name}'s graveyard is exiled.`);
          player.exile.push(...player.graveyard.splice(0));
        }),
      ),
    ),
  );
  defineCard('Authority of the Consuls', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl && game.isCreature(permanent)) {
        permanent.tapped = true;
      }
    };
    trig(cardDef, 'creatureEnters', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (_game, source, event) => event.perm.ctrl !== source.ctrl,
    });
  });
  defineCard('Day of Judgment', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn(game => game.destroyAll(game.battlefield.filter((permanent: any) => game.isCreature(permanent)))),
      ),
    ),
  );
  defineCard('Youthful Valkyrie', cardDef =>
    trig(cardDef, 'enters', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (game, source, event) =>
        event.perm !== source && event.perm.ctrl === source.ctrl && sub(game, event.perm, 'Angel'),
    }),
  );

  // ------------------------------------------------------------------ cards from earlier sets: blue

  defineCard('Aetherize', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn(game =>
          game.leaveAll(
            (game.combat?.attackers ?? [])
              .map((attack: any) => game.perm(attack.id))
              .filter(Boolean)
              .map((perm: any) => ({ perm, to: 'hand' })),
          ),
        ),
      ),
    ),
  );
  defineCard('Brineborn Cutthroat', cardDef =>
    trig(cardDef, 'cast', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (game, source, event) => event.player === source.ctrl && game.active !== source.ctrl,
    }),
  );
  defineCard('Extravagant Replication', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(tidy(cardDef)),
        [battlefield('other nonland permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.copyToken(permanent, ctx.ctrl);
          }
        }),
      ),
    ),
  );
  defineCard('Micromancer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'an instant or sorcery card with mana value 1',
            x => isSpellCard(x) && x.mv === 1,
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard("An Offer You Can't Refuse", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'stack', filter: { not: ['creature'] } }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          game.exec({ op: 'counter', t: 0 }, ctx);
          game.createTokens(item.ctrl, [{ name: 'Treasure', n: 2 }]);
        }),
      ),
    ),
  );
  defineCard('Self-Reflection', cardDef =>
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Create'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.copyToken(permanent, ctx.ctrl);
          }
        }),
      ),
    ),
  );
  defineCard('Tolarian Terror', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.players[playerIndex].graveyard.filter((card: any) => isSpellCard(def(card.name))).length;
  });

  // ------------------------------------------------------------------ cards from earlier sets: black

  defineCard('Exsanguinate', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          // With one opponent; what changes the life loss changes the life gained too.
          const opp = game.players[1 - ctx.ctrl];
          const before = opp.life;
          game.life(1 - ctx.ctrl, -(ctx.x ?? 0));
          game.life(ctx.ctrl, before - opp.life);
        }),
      ),
    ),
  );
  defineCard('Fake Your Own Death', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 2 });
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: permanent.ctrl,
            name: game.defOf(permanent).name,
            text: tidy(cardDef).split('"')[1],
            fn: (event: any) => {
              comeBack(game, permanent.card, { tapped: true });
              createNamed(game, event.perm.ctrl, 'Treasure');
            },
          });
        }),
      ),
    ),
  );
  defineCard('Liliana, Dreadhorde General', cardDef => {
    // Each player chooses two creatures in turn order, then all four are sacrificed together.
    loyal(
      cardDef,
      '−4',
      -4,
      [],
      fn(game => {
        const chosen: any[][] = [];
        const ask = (i: number) => {
          if (i === 2) {
            game.sacrificeAll(chosen.flat());
            return;
          }
          const who = i === 0 ? game.active : 1 - game.active;
          game.pickPerms(
            who,
            'Choose two creatures to sacrifice.',
            creatures(game, who).filter((permanent: any) => game.canSacrifice(permanent)),
            2,
            2,
            (picked: any[]) => {
              chosen.push(picked);
              game.queue.unshift(() => ask(i + 1));
            },
          );
        };
        ask(0);
      }),
    );
    const kinds = ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'];
    loyal(
      cardDef,
      '−9',
      -9,
      [],
      fn((game, ctx) => {
        const opp = 1 - ctx.ctrl;
        const keep = new Set<any>();
        const ask = (i: number) => {
          if (i === kinds.length) {
            game.sacrificeAll(permanents(game, opp).filter((permanent: any) => !keep.has(permanent)));
            return;
          }
          game.pickPerms(
            opp,
            `Choose ${/^[ae]/.test(kinds[i]) ? 'an' : 'a'} ${kinds[i]} you control to keep. Everything you do not choose is sacrificed.`,
            permanents(game, opp).filter((permanent: any) => game.hasType(permanent, kinds[i])),
            1,
            1,
            (chosen: any[]) => {
              for (const permanent of chosen) {
                keep.add(permanent);
              }
              game.queue.unshift(() => ask(i + 1));
            },
          );
        };
        ask(0);
      }),
    );
  });
  defineCard('Macabre Waltz', cardDef => {
    const corpse: TargetSpec = {
      zone: 'gy',
      yours: true,
      filter: { types: ['creature'] },
      optional: true,
      group: 'waltz',
    };
    spell(
      cardDef,
      makeMode(tidy(cardDef), [corpse, corpse], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }, { op: 'discard', n: 1 }),
    );
  });
  defineCard('Painful Quandary', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const who = ctx.ev.player;
          if (!game.players[who].hand.length) {
            game.life(who, -5);
            return;
          }
          game.choose(
            who,
            `${cardDef.name}: you lose 5 life unless you discard a card.`,
            [
              { id: 'discard', label: 'Discard a card' },
              { id: 'lose', label: 'Lose 5 life' },
            ],
            1,
            1,
            ([id]: string[]) => (id === 'lose' ? game.life(who, -5) : game.discard(who, 1, ctx.ctrl)),
          );
        }),
      ),
      { when: (_game, source, event) => event.player !== source.ctrl },
    ),
  );
  defineCard('Rise of the Dark Realms', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const dead = game.players.flatMap((player: any) => [...player.graveyard]);
          const back = dead.filter((card: any) => isCreatureCard(def(card.name)) && game.take(card));
          game.enterAll(back.map((card: any) => ({ card, ctrl: ctx.ctrl })));
        }),
      ),
    ),
  );
  defineCard('Rune-Scarred Demon', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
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
      ),
    ),
  );
  defineCard('Stromkirk Bloodthief', cardDef =>
    trig(cardDef, 'endStep', scripted(from(tidy(cardDef), 'this turn, ')), {
      when: (game, source, event) =>
        yours(game, source, event) && (game.players[1 - source.ctrl].stats.lifeLost ?? 0) > 0,
    }),
  );

  // ------------------------------------------------------------------ cards from earlier sets: red

  defineCard("Brass's Bounty", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => make(game, ctx, { op: 'token', token: 'Treasure' }, game.lands(ctx.ctrl).length)),
      ),
    ),
  );
  defineCard('Burst Lightning', cardDef => {
    cardDef.kicker = { mana: parseCost('{4}'), text: '{4}' };
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'damage'),
        [{ zone: 'any' }],
        fn((game, ctx) => game.exec({ op: 'damage', n: ctx.kicked ? 4 : 2, t: 0 }, ctx)),
      ),
    );
  });
  defineCard('Etali, Primal Storm', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const cards = game.players.flatMap((player: any) => player.library.splice(0, 1));
          for (const card of cards) {
            game.players[card.owner].exile.push(card);
          }
          game.event(`${names(cards)} ${cards.length === 1 ? 'is' : 'are'} exiled from the top of each library.`);
          game.castAmong(ctx.ctrl, cards);
        }),
      ),
    ),
  );
  defineCard('Heartfire Immolator', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice');
    ability(
      cardDef,
      row,
      {
        mana: '{R}',
        sac: true,
        extra: {
          can: () => true,
          pay: (game, permanent, _playerIndex, paid, next) => {
            paid.power = game.power(permanent);
            paid.kws = game.kws(permanent);
            paid.perm = permanent;
            next();
          },
        },
      },
      makeMode(
        after(row),
        [battlefield('creature or planeswalker')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.damagePerm(permanent, ctx.paid.power, ctx.paid.kws, ctx.ctrl, ctx.paid.perm);
          }
        }),
      ),
    );
  });
  defineCard("Hidetsugu's Second Rite", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = +ctx.targets[0].slice(1);
          if (game.players[who].life === 10) {
            game.damagePlayer(who, 10, ctx.kws, ctx.ctrl, dealer(game, ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Involuntary Employment', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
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
        { op: 'token', n: 1, token: 'Treasure' },
      ),
    ),
  );
  defineCard('Krenko, Mob Boss', cardDef => {
    const goblin = tokenFx('Create a 1/1 red Goblin creature token.');
    ability(
      cardDef,
      tidy(cardDef),
      { tap: true },
      makeMode(
        after(tidy(cardDef)),
        [],
        fn((game, ctx) =>
          make(game, ctx, goblin, mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Goblin')).length),
        ),
      ),
    );
  });
  defineCard('Seismic Rupture', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          for (const permanent of [...game.battlefield]) {
            if (game.isCreature(permanent) && !game.kws(permanent).has('flying')) {
              game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl, dealer(game, ctx));
            }
          }
        }),
      ),
    ),
  );
  defineCard('Slagstorm', cardDef => {
    const [toCreatures, toPlayers] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        toCreatures,
        [],
        fn((game, ctx) => {
          for (const permanent of [...game.battlefield]) {
            if (game.isCreature(permanent)) {
              game.damagePerm(permanent, 3, ctx.kws, ctx.ctrl, dealer(game, ctx));
            }
          }
        }),
      ),
      scripted(toPlayers),
    );
  });
  defineCard('Thrill of Possibility', cardDef => {
    // ponytail: the discard is asked for right after the spell goes on the stack, before anyone can respond.
    hooks(cardDef).castable = (game, playerIndex) => {
      const { hand } = game.players[playerIndex];
      return hand.length - (hand.some((card: any) => card.name === cardDef.name) ? 1 : 0) > 0
        ? null
        : `${cardDef.name} needs another card in your hand to discard.`;
    };
    hooks(cardDef).onCast = (game, item) =>
      game.pickCards(
        item.ctrl,
        `Discard a card as an additional cost to cast ${cardDef.name}.`,
        game.players[item.ctrl].hand,
        1,
        1,
        (cards: any[]) => game.discardCards(item.ctrl, cards),
      );
  });

  // ------------------------------------------------------------------ cards from earlier sets: green

  defineCard('Affectionate Indrik', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const other = game.perm(ctx.targets[0]);
          if (!source || !other) {
            return;
          }
          game.may(ctx.ctrl, `Have ${game.label(source)} fight ${game.label(other)}?`, () =>
            fight(game, source, other),
          );
        }),
      ),
    ),
  );
  defineCard('Bite Down', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature you control'), battlefield('creature or planeswalker an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const other = game.perm(ctx.targets[1]);
          if (permanent && other) {
            game.damagePerm(other, game.power(permanent), game.kws(permanent), permanent.ctrl, permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Blanchwood Armor', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      if (source.attached !== permanent.id) {
        return false;
      }
      const n = mine(game, source.ctrl, land => sub(game, land, 'Forest')).length;
      return { p: n, t: n };
    }),
  );
  defineCard('Bushwhack', cardDef => {
    const [fetch, brawl] = bullets(cardDef);
    spell(cardDef, scripted(fetch), {
      ...scripted(brawl.replace("you don't control", 'an opponent controls')),
      text: brawl,
    });
  });
  defineCard('Dwynen, Gilt-Leaf Daen', cardDef => {
    lord(cardDef, 'Elf');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) =>
          game.life(
            ctx.ctrl,
            (game.combat?.attackers ?? []).filter((attack: any) => {
              const permanent = game.perm(attack.id);
              return permanent?.ctrl === ctx.ctrl && sub(game, permanent, 'Elf');
            }).length,
          ),
        ),
      ),
    );
  });
  defineCard("Dwynen's Elite", cardDef => {
    const anotherElf = (game: G, me: number, itself?: string) =>
      mine(game, me, permanent => permanent.id !== itself && sub(game, permanent, 'Elf')).length > 0;
    const elf = scripted(from(tidy(cardDef), 'Elf, '));
    trig(
      cardDef,
      'etb',
      makeMode(
        elf.text,
        [],
        // The condition is asked again as the ability resolves (CR 603.4).
        fn((game, ctx) => {
          if (anotherElf(game, ctx.ctrl, ctx.source)) {
            for (const effect of elf.effects) {
              game.exec(effect, ctx);
            }
          }
        }),
      ),
      { when: (game, source, event) => event.perm === source && anotherElf(game, source.ctrl, source.id) },
    );
  });
  defineCard('Genesis Wave', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const size = ctx.x ?? 0;
          const top = player.library.splice(0, size);
          game.event(`${player.name} reveals ${names(top)}.`);
          const fits = top.filter((card: any) => {
            const cardDef2 = def(card.name);
            return !isSpellCard(cardDef2) && cardDef2.mv <= size;
          });
          game.pickCards(
            me,
            'Choose the permanent cards to put onto the battlefield; the rest go to your graveyard.',
            fits,
            0,
            fits.length,
            (chosen: any[]) => {
              for (const card of top.filter((other: any) => !chosen.includes(other))) {
                game.bury(card);
              }
              game.enterAll(chosen.map(card => ({ card, ctrl: me })));
              // An Aura with nothing to enchant was not put onto the battlefield, so it goes with the rest.
              game.queue.unshift(() => {
                for (const card of chosen) {
                  if (player.library.includes(card) && game.take(card)) {
                    game.bury(card);
                  }
                }
              });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Ghalta, Primal Hunger', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      Math.max(
        0,
        creatures(game, playerIndex).reduce((total: number, permanent: any) => total + game.power(permanent), 0),
      );
  });
  defineCard('Gnarlid Colony', cardDef => {
    cardDef.kicker = { mana: parseCost('{2}{G}'), text: '{2}{G}' };
    hooks(cardDef).entering = (game, permanent) => {
      if (permanent.cast?.kicked) {
        game.putCounters(permanent, '+1/+1', 2);
      }
    };
  });
  defineCard('Grow from the Ashes', cardDef => {
    cardDef.kicker = { mana: parseCost('{2}'), text: '{2}' };
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Search'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            ctx.kicked ? 'two basic land cards' : 'a basic land card',
            x => x.basic && isLand(x),
            card => game.enter(card, ctx.ctrl),
            ctx.kicked ? 2 : 1,
          ),
        ),
      ),
    );
  });
  defineCard('Mild-Mannered Librarian', cardDef => {
    const row = tidy(cardDef);
    ability(
      cardDef,
      row,
      {
        mana: '{3}{G}',
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            permanent.note = 'used';
            next();
          },
        },
      },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            source.perma = [...(source.perma ?? []), { p: 0, t: 0, kws: [], subs: ['Werewolf'] }];
            game.putCounters(source, '+1/+1', 2);
          }
          game.draw(ctx.ctrl, 1);
        }),
      ),
      { only: (_game, permanent) => (permanent.note === 'used' ? 'That ability can be activated only once.' : null) },
    );
  });
  defineCard('Nessian Hornbeetle', cardDef => {
    const grow = scripted(from(tidy(cardDef), 'greater, '));
    trig(
      cardDef,
      'combat',
      makeMode(
        grow.text,
        [],
        // The condition is asked again as the ability resolves (CR 603.4).
        fn((game, ctx) => {
          if (bigOne(game, ctx.ctrl, game.perm(ctx.source))) {
            for (const effect of grow.effects) {
              game.exec(effect, ctx);
            }
          }
        }),
      ),
      { when: (game, source, event) => yours(game, source, event) && bigOne(game, source.ctrl, source) },
    );
  });
  defineCard('Overrun', cardDef => spell(cardDef, makeMode(tidy(cardDef), [], teamPump(3, 3, 'trample'))));
  defineCard('Reclamation Sage', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(tidy(cardDef)), [{ ...battlefield('artifact or enchantment'), optional: true }], {
        op: 'destroy',
        t: 0,
      }),
    ),
  );
  defineCard('Scavenging Ooze', cardDef => {
    const row = tidy(cardDef);
    ability(
      cardDef,
      row,
      { mana: '{G}' },
      makeMode(
        after(row),
        [{ zone: 'gy' }],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.exec({ op: 'exileCard', t: 0 }, ctx);
          if (!isCreatureCard(def(card.name))) {
            return;
          }
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, '+1/+1', 1);
          }
          game.life(ctx.ctrl, 1);
        }),
      ),
    );
  });
  defineCard('Vivien Reid', cardDef => {
    // The compiler reads the −3; the +1 and −8 around it are written here, in the order they are printed.
    const minusThree = cardDef.activated.splice(0);
    loyal(
      cardDef,
      '+1',
      1,
      [],
      fn((game, ctx) => dig(game, ctx.ctrl, 4, x => isCreatureCard(x) || isLand(x))),
    );
    cardDef.activated.push(...minusThree);
    loyal(
      cardDef,
      '−8',
      -8,
      [],
      emblem(cardDef, { anthems: [{ p: 2, t: 2, kws: ['vigilance', 'trample', 'indestructible'] }] }),
    );
  });
  defineCard('Wildwood Scourge', cardDef =>
    trig(cardDef, 'countersPut', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (game, source, event) =>
        event.kind === '+1/+1' &&
        event.perm !== source &&
        event.perm.ctrl === source.ctrl &&
        game.isCreature(event.perm) &&
        !sub(game, event.perm, 'Hydra'),
    }),
  );

  // ------------------------------------------------------------------ cards from earlier sets: multicolored

  defineCard('Balmor, Battlemage Captain', cardDef =>
    trig(cardDef, 'cast', makeMode(rest(rowOf(cardDef, 'Whenever')), [], teamPump(1, 0, 'trample')), {
      when: (_game, source, event) => event.player === source.ctrl && isSpellCard(event.d),
    }),
  );
  defineCard('Empyrean Eagle', cardDef => {
    // Asking whether a creature has flying asks every static ability, this one included, so it must not ask again.
    let asking = false;
    boost(cardDef, (game, source, permanent) => {
      if (asking || permanent === source || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      asking = true;
      try {
        return game.kws(permanent).has('flying') && { p: 1, t: 1 };
      } finally {
        asking = false;
      }
    });
  });
  defineCard('Good-Fortune Unicorn', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => game.here(ctx.ev.perm) && game.putCounters(ctx.ev.perm, '+1/+1', 1)),
      ),
      { when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl },
    ),
  );
  defineCard('Heroic Reinforcements', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [], tokenFx(`${tidy(cardDef).split('. ')[0]}.`), teamPump(1, 1, 'haste'))),
  );
  defineCard('Lathril, Blade of the Elves', cardDef => {
    const elf = tokenFx('Create a 1/1 green Elf Warrior creature token.');
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => make(game, ctx, elf, ctx.ev.n)),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
    const row = rowOf(cardDef, '{T}');
    const others = (game: G, permanent: any, playerIndex: number) =>
      mine(game, playerIndex, x => x !== permanent && !x.tapped && sub(game, x, 'Elf'));
    ability(
      cardDef,
      row,
      {
        tap: true,
        extra: {
          can: (game, permanent, playerIndex) => others(game, permanent, playerIndex).length >= 10,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose ten untapped Elves you control to tap.',
              others(game, permanent, playerIndex),
              10,
              10,
              (elves: any[]) => {
                for (const each of elves) {
                  game.tap(each);
                }
                next();
              },
            ),
        },
      },
      makeMode(after(row), [], { op: 'life', n: -10, each: 'opp' }, { op: 'life', n: 10 }),
    );
  });
  defineCard('Ruby, Daring Tracker', cardDef =>
    trig(cardDef, 'attacks', scripted(from(rowOf(cardDef, 'attacks'), 'greater, ')), {
      when: (game, source, event) => event.perm === source && bigOne(game, source.ctrl),
    }),
  );
  defineCard('Thousand-Year Storm', cardDef => {
    // The name of the card a "casts" log line is about: the longest run of words after "casts" that is a card.
    const castName = (text: string, start: string) => {
      let name = text.slice(start.length).replace(/\.$/, '');
      while (name && !def(name)) {
        name = name.slice(0, Math.max(0, name.lastIndexOf(' ')));
      }
      return name;
    };
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          // A spell that has left the stack is still copied, as it last existed there (CR 608.2h).
          const { item } = ctx.ev;
          game.queue.unshift(...Array.from({ length: ctx.ev.storm ?? 0 }, () => () => game.copySpell(item, ctx.ctrl)));
        }),
      ),
      {
        when: (game, source, event) => {
          if (event.player !== source.ctrl || !isSpellCard(event.d)) {
            return false;
          }
          const start = `${game.pname(source.ctrl)} casts `;
          const earlier = logged(
            game,
            text => text.startsWith(start) && isSpellCard(def(castName(text, start)) ?? cardDef),
          );
          Object.assign(event, { storm: earlier - 1 });
          return true;
        },
      },
    );
  });

  // ------------------------------------------------------------------ cards from earlier sets: artifacts

  defineCard('Adventuring Gear', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        rest(rowOf(cardDef, 'Landfall')),
        [],
        fn((game, ctx) => {
          // An Equipment that has left still pumps the creature it was last attached to (CR 608.2h).
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            eot(host, { p: 2, t: 2 });
          }
        }),
      ),
    ),
  );
  defineCard('Burnished Hart', cardDef => {
    const row = tidy(cardDef);
    ability(
      cardDef,
      row,
      { mana: '{3}', sac: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'up to two basic land cards',
            x => x.basic && isLand(x),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
            2,
          ),
        ),
      ),
    );
  });
  defineCard('Campus Guide', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const found: any[] = [];
          searchRevealed(
            game,
            ctx.ctrl,
            'a basic land card',
            x => x.basic && isLand(x),
            card => found.push(card),
            1,
            () => game.players[ctx.ctrl].library.unshift(...found),
          );
        }),
      ),
    ),
  );
  defineCard('Goldvein Pick', cardDef =>
    trig(cardDef, 'combatDamage', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (_game, source, event) => !!event.perm && event.perm.id === source.attached,
    }),
  );
  defineCard('Heraldic Banner', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Choose a color.',
        ['W', 'U', 'B', 'R', 'G'].map(code => ({ id: code, label: code })),
        1,
        1,
        ([code]: string[]) => enter({ note: code }),
      );
    // A creature's colours are worked out from every static ability, this one included, so it must not ask again.
    let asking = false;
    boost(cardDef, (game, source, permanent) => {
      if (asking || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      asking = true;
      try {
        return game.colorsOf(permanent).includes(source.note) && { p: 1, t: 0 };
      } finally {
        asking = false;
      }
    });
    cardDef.mana.push({ colors: ['chosen'] });
  });

  // ------------------------------------------------------------------ cards from earlier sets: the rest

  defineCard('Ancestor Dragon', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, game.combat?.attackers.length ?? 0)),
      ),
      { when: yours },
    ),
  );
  defineCard('Twinblade Paladin', cardDef =>
    self(cardDef, (game, source) => game.players[source.ctrl].life >= 25 && { kws: ['double strike'] }),
  );
  defineCard('Corsair Captain', cardDef => lord(cardDef, 'Pirate'));
  defineCard('Into the Roil', cardDef => {
    cardDef.kicker = { mana: parseCost('{1}{U}'), text: '{1}{U}' };
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Return'),
        [battlefield('nonland permanent')],
        { op: 'bounce', t: 0 },
        fn((game, ctx) => ctx.kicked && game.draw(ctx.ctrl, 1)),
      ),
    );
  });
  defineCard('Starlight Snare', cardDef => {
    flag(cardDef, 'freeze');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          // An Aura that has left still taps the creature it last enchanted (CR 608.2h).
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.tap(host);
          }
        }),
      ),
    );
  });
  defineCard('Storm Fleet Spy', cardDef => raidEtb(cardDef, scripted(from(tidy(cardDef), 'this turn, '))));
  defineCard('Cemetery Recruitment', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'gy', yours: true, filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.exec({ op: 'raise', t: 0 }, ctx);
          if (def(card.name).subtypes.includes('Zombie')) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ the starter-deck and collector cards

  defineCard('Deadly Plot', cardDef => {
    const [kill, raise] = bullets(cardDef);
    spell(
      cardDef,
      scripted(kill),
      makeMode(
        raise,
        [
          graveyardTarget(
            'a Zombie creature card in your graveyard',
            x => isCreatureCard(x) && x.subtypes.includes('Zombie'),
          ),
        ],
        { op: 'reanimate', t: 0, tapped: true },
      ),
    );
  });
  defineCard('Death Baron', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        (sub(game, permanent, 'Skeleton') || (permanent !== source && sub(game, permanent, 'Zombie'))) && {
          p: 1,
          t: 1,
          kws: ['deathtouch'],
        },
    ),
  );
  defineCard('Undying Malice', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          diesThisTurn(game, permanent, tidy(cardDef).split('"')[1], () =>
            comeBack(game, permanent.card, { tapped: true, counters: { '+1/+1': 1 } }),
          );
        }),
      ),
    ),
  );
  defineCard('Battle-Rattle Shaman', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(rest(tidy(cardDef)), [{ ...battlefield('creature'), optional: true }], {
        op: 'pump',
        t: 0,
        p: 2,
        tt: 0,
        kws: [],
      }),
    ),
  );
  defineCard('Goblin Oriflamme', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id) && { p: 1, t: 0 },
    ),
  );
  defineCard('Goblin Smuggler', cardDef => {
    const row = rowOf(cardDef, '{T}');
    const small: TargetSpec = {
      zone: 'bf',
      desc: 'another creature with power 2 or less',
      // The engine's own target test, so protection and "hexproof from" count, narrowed by power.
      pick: (game: G, ctrl: number, source?: string, _event?: any, aim?: any) =>
        game
          .candidates(battlefield('another creature'), ctrl, source, aim)
          .filter((id: string) => game.power(game.perm(id)) <= 2),
    };
    ability(
      cardDef,
      row,
      { tap: true },
      makeMode(
        after(row),
        [small],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
  defineCard('Scorching Dragonfire', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [battlefield('creature or planeswalker')], ...exileInstead(3))),
  );
  defineCard('Obliterating Bolt', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [battlefield('creature or planeswalker')], ...exileInstead(4))),
  );
  defineCard('Volley Veteran', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = mine(game, ctx.ctrl, other => sub(game, other, 'Goblin')).length;
          if (permanent) {
            game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, dealer(game, ctx));
          }
        }),
      ),
    ),
  );
  defineCard('New Horizons', cardDef => {
    // A static ability of the Aura, so the land has it while the Aura is attached; both mana are one colour.
    hooks(cardDef).mana = (_game, aura, permanent) =>
      permanent.id === aura.attached && [{ colors: ANY_COLOR, oneColor: true, amount: () => 2 }];
  });
  defineCard("Pirate's Cutlass", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(rowOf(cardDef, 'enters')), [battlefield('Pirate you control')], { op: 'attach', t: 0 }),
    ),
  );
  defineCard('Archway Angel', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, 2 * mine(game, ctx.ctrl, land => sub(game, land, 'Gate')).length)),
      ),
    ),
  );
  defineCard('Ballyrush Banneret', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && ['Kithkin', 'Soldier'].some(type => spellDef.subtypes.includes(type)) ? -1 : 0;
  });
  defineCard('Charming Prince', cardDef => {
    const [look, gain, flicker] = bullets(cardDef);
    const owned: TargetSpec = {
      zone: 'bf',
      desc: 'another creature you own',
      pick: (game: G, ctrl: number, source?: string, _event?: any, aim?: any) =>
        game
          .candidates(battlefield('another creature'), ctrl, source, aim)
          .filter((id: string) => game.perm(id).card.owner === ctrl),
    };
    trig(cardDef, 'etb', [
      makeMode(
        look,
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
      scripted(gain),
      makeMode(
        flicker,
        [owned],
        // You own it, so returning it under its owner's control is returning it under yours.
        fn((game, ctx) =>
          exileUntilEnd(
            game,
            ctx,
            targetPerms(game, ctx),
            'Return the exiled card to the battlefield under your control.',
          ),
        ),
      ),
    ]);
  });
  defineCard('Devout Decree', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield("creature or planeswalker that's black or red")],
        { op: 'exile', t: 0 },
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
    ),
  );
  defineCard('Felidar Cub', cardDef => ability(cardDef, tidy(cardDef), { sac: true }, scripted(after(tidy(cardDef)))));
  defineCard('Felidar Retreat', cardDef => {
    const [cat, grow] = bullets(cardDef);
    trig(cardDef, 'landfall', [
      scripted(cat),
      makeMode(grow, [], { op: 'counters', n: 1, team: true, kind: '+1/+1' }, teamPump(0, 0, 'vigilance')),
    ]);
  });
  defineCard('Regal Caracal', cardDef => lord(cardDef, 'Cat', { p: 1, t: 1, kws: ['lifelink'] }));
  defineCard("Syr Alin, the Lion's Claw", cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source) {
              eot(permanent, { p: 1, t: 1 });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Chart a Course', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        { op: 'draw', n: 2 },
        fn((game, ctx) => !attacked(game, ctx.ctrl) && game.discard(ctx.ctrl, 1, ctx.ctrl)),
      ),
    ),
  );
  defineCard('Dictate of Kruphix', cardDef =>
    trig(
      cardDef,
      'drawStep',
      makeMode(
        rest(rowOf(cardDef, 'draw step')),
        [],
        fn((game, ctx) => game.draw(ctx.ev.player, 1)),
      ),
      { when: () => true },
    ),
  );
  defineCard('Finale of Revelation', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef).replace('\n', ' '),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const size = ctx.x ?? 0;
          ctx.item.exileAfter = true;
          if (size < 10) {
            game.draw(me, size);
            return;
          }
          player.library.push(...player.graveyard.splice(0));
          game.shuffle(player.library);
          game.event(`${player.name} shuffles their graveyard into their library.`);
          game.draw(me, size);
          player.noMax = 1e9;
          game.pickPerms(
            me,
            'Untap up to five lands.',
            game.battlefield.filter((permanent: any) => permanent.tapped && game.hasType(permanent, 'land')),
            0,
            5,
            (lands: any[]) => {
              for (const land of lands) {
                game.untap(land);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Gateway Sneak', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        rest(rowOf(cardDef, 'Gate')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { kws: ["can't be blocked"] });
          }
        }),
      ),
      { when: (game, source, event) => event.perm.ctrl === source.ctrl && sub(game, event.perm, 'Gate') },
    ),
  );
  defineCard('Harbinger of the Tides', cardDef => {
    // ponytail: the engine's timing test only knows the flash keyword, so the card carries it and costs {2} more
    // whenever it is cast at a time a creature could not otherwise be. The flag keeps it out of "card with flash".
    cardDef.keywords.push('flash');
    flag(cardDef, 'asThoughFlash');
    hooks(cardDef).less = (game, playerIndex) => (game.sorceryTime(playerIndex) ? 0 : -2);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ ...battlefield('tapped creature an opponent controls'), optional: true }],
        {
          op: 'bounce',
          t: 0,
        },
      ),
    );
  });
  defineCard('Mystical Teachings', cardDef =>
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Search'),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'an instant card or a card with flash',
            x => x.types.includes('instant') || (x.keywords.includes('flash') && !x.flags?.includes('asThoughFlash')),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard("River's Rebuke", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          // They all leave at once.
          game.leaveAll(
            permanents(game, playerOf(ctx.targets[0]))
              .filter((permanent: any) => !game.hasType(permanent, 'land'))
              .map((perm: any) => ({ perm, to: 'hand' })),
          );
        }),
      ),
    ),
  );
  defineCard('Voracious Greatshark', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(rowOf(cardDef, 'enters')), [{ zone: 'stack', filter: { types: ['artifact', 'creature'] } }], {
        op: 'counter',
        t: 0,
      }),
    ),
  );
  defineCard('Demonic Pact', cardDef => {
    const [drain, discard, draw, lose] = bullets(cardDef);
    // A mode is spent as the trigger goes on the stack, even if it never resolves.
    const once = (mode: Mode, index: number): Mode => ({ ...mode, ...notChosen(`pact${index}`) });
    trig(
      cardDef,
      'upkeep',
      [
        scripted(drain),
        scripted(discard),
        scripted(draw),
        makeMode(
          lose,
          [],
          fn((game, ctx) => game.win(1 - ctx.ctrl, `${game.pname(ctx.ctrl)} loses the game to ${cardDef.name}.`)),
        ),
      ].map(once),
    );
  });
  defineCard('Desecration Demon', cardDef =>
    trig(
      cardDef,
      'eachCombat',
      makeMode(
        rest(tidy(cardDef).split('\n').at(-1)!),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          game.pickPerms(
            opp,
            `${cardDef.name}: you may sacrifice a creature. If you do, it is tapped and gets a +1/+1 counter.`,
            creatures(game, opp),
            0,
            1,
            ([gone]: any[]) => {
              if (!gone) {
                return;
              }
              game.sacrifice(gone);
              const source = game.perm(ctx.source);
              if (!source) {
                return;
              }
              game.tap(source);
              game.putCounters(source, '+1/+1', 1);
            },
          );
        }),
      ),
      { when: () => true },
    ),
  );
  defineCard('Dread Summons', cardDef => {
    const zombie = tokenFx('Create a tapped 2/2 black Zombie creature token.');
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const milled = [ctx.ctrl, 1 - ctx.ctrl].flatMap(who => millCards(game, who, ctx.x ?? 0));
          // Only the creature cards that reached a graveyard count, not those a replacement sent elsewhere.
          const there = milled.filter((card: any) => game.players[card.owner].graveyard.includes(card));
          make(game, ctx, zombie, there.filter((card: any) => isCreatureCard(def(card.name))).length);
        }),
      ),
    );
  });
  defineCard('Duress', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [OPP],
        fn((game, ctx) => {
          const opp = playerOf(ctx.targets[0]);
          const { hand, name } = game.players[opp];
          game.event(`${name} reveals their hand: ${names(hand)}.`);
          const fits = hand.filter((card: any) => !isCreatureCard(def(card.name)) && !isLand(def(card.name)));
          if (!fits.length) {
            show(game, ctx.ctrl, `${name}'s hand: ${names(hand)}. There is nothing to choose.`);
            return;
          }
          game.choose(
            ctx.ctrl,
            `${name}'s hand: ${names(hand)}. Choose a noncreature, nonland card for them to discard.`,
            fits.map((card: any) => ({ id: card.id, label: card.name })),
            1,
            1,
            ([id]: string[]) =>
              game.discardCards(
                opp,
                hand.filter((card: any) => card.id === id),
              ),
            true,
          );
        }),
      ),
    ),
  );
  defineCard('Midnight Reaper', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          game.damagePlayer(ctx.ctrl, 1, ctx.kws, ctx.ctrl, dealer(game, ctx));
          game.draw(ctx.ctrl, 1);
        }),
      ),
      { when: (_game, source, event) => event.perm.ctrl === source.ctrl && !event.perm.token },
    ),
  );
  defineCard("Myojin of Night's Reach", cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (permanent.cast?.by !== undefined && permanent.cast.from === 'hand') {
        game.putCounters(permanent, 'divinity', 1);
      }
    };
    self(cardDef, (_game, source) => source.counters.divinity > 0 && { kws: ['indestructible'] });
    const row = rowOf(cardDef, 'Remove');
    ability(
      cardDef,
      row,
      { extra: removeCounters('divinity', 1) },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => game.discardCards(1 - ctx.ctrl, [...game.players[1 - ctx.ctrl].hand])),
      ),
    );
  });
  defineCard('Nullpriest of Oblivion', cardDef => {
    cardDef.kicker = { mana: parseCost('{3}{B}'), text: '{3}{B}' };
    trig(cardDef, 'etb', scripted(from(rowOf(cardDef, 'enters'), 'kicked, ')), {
      when: (_game, source, event) => event.perm === source && !!source.cast?.kicked,
    });
  });
  defineCard('Sanguine Indulgence', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => ((game.players[playerIndex].stats.lifeGained ?? 0) >= 3 ? 3 : 0);
    const corpse: TargetSpec = {
      zone: 'gy',
      yours: true,
      filter: { types: ['creature'] },
      optional: true,
      group: 'corpse',
    };
    spell(cardDef, makeMode(rowOf(cardDef, 'Return'), [corpse, corpse], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }));
  });
  defineCard('Tribute to Hunger', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [OPP],
        fn((game, ctx) => {
          const opp = playerOf(ctx.targets[0]);
          const able = creatures(game, opp).filter((x: any) => game.canSacrifice(x));
          game.pickPerms(opp, 'Choose a creature to sacrifice.', able, 1, 1, ([gone]: any[]) => {
            if (!gone) {
              return;
            }
            const toughness = game.toughness(gone);
            game.sacrifice(gone);
            game.life(ctx.ctrl, toughness);
          });
        }),
      ),
    ),
  );
  defineCard('Vile Entomber', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => tutor(game, ctx.ctrl, 'graveyard')),
      ),
    ),
  );
  defineCard('Wishclaw Talisman', cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'wish', 3);
    const row = rowOf(cardDef, '{T}');
    ability(
      cardDef,
      row,
      { mana: '{1}', tap: true, extra: removeCounters('wish', 1) },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          tutor(game, ctx.ctrl, 'hand', () => {
            const source = game.perm(ctx.source);
            if (source) {
              game.gainControl(source, 1 - ctx.ctrl);
            }
          }),
        ),
      ),
      {
        only: (game, _permanent, playerIndex) =>
          game.active === playerIndex ? null : 'That ability can be activated only during your turn.',
      },
    );
  });
  defineCard('Dragon Mage', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [],
        fn(game => {
          for (const who of [game.active, 1 - game.active]) {
            game.discardCards(who, [...game.players[who].hand]);
          }
          for (const who of [game.active, 1 - game.active]) {
            game.draw(who, 7);
          }
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    ),
  );
  defineCard('Ghitu Lavarunner', cardDef =>
    self(cardDef, (game, source) => countSpells(game, source.ctrl) >= 2 && { p: 1, t: 0, kws: ['haste'] }),
  );
  defineCard('Harmless Offering', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [OPP, battlefield('permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[1]);
          if (permanent && ctx.targets[0]) {
            game.gainControl(permanent, playerOf(ctx.targets[0]));
          }
        }),
      ),
    ),
  );
  defineCard('Hoarding Dragon', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'an artifact card',
            x => x.types.includes('artifact'),
            card => {
              game.players[card.owner].exile.push(card);
              const source = game.perm(ctx.source);
              if (!source) {
                return;
              }
              (source.held ??= []).push(card);
              // The exiled object, so that a card that leaves exile and comes back is a new one (CR 400.7).
              source.used[`hoard:${card.id}`] = card.zc ?? 0;
            },
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const { held = [], used } = ctx.ev.perm;
          const kept = held.filter((card: any) => game.same({ card, zc: used[`hoard:${card.id}`], zone: 'exile' }));
          if (kept.length) {
            game.may(ctx.ctrl, `Put ${names(kept)} into its owner's hand?`, () => {
              for (const card of kept) {
                game.move(card, 'hand');
              }
            });
          }
        }),
      ),
    );
  });
  defineCard('Mindsparker', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.player, 2, ctx.kws, ctx.ctrl, dealer(game, ctx))),
      ),
      {
        when: (_game, source, event) =>
          event.player !== source.ctrl &&
          isSpellCard(event.d) &&
          ['W', 'U'].some(color => event.d.colors.includes(color)),
      },
    ),
  );
  defineCard('Ravenous Giant', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ctrl, 1, ctx.kws, ctx.ctrl, dealer(game, ctx))),
      ),
    ),
  );
  defineCard('Redcap Gutter-Dweller', cardDef => {
    const rat = tokenName('Rat', 1, 1, ['B'], ['Rat'], false, ["can't block"]);
    trig(cardDef, 'etb', makeMode(rest(rowOf(cardDef, 'enters')), [], { op: 'token', n: 2, token: rat }));
  });
  defineCard('Viashino Pyromancer', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(tidy(cardDef)), [playerOrWalker], { op: 'damage', n: 2, t: 0 })),
  );
  defineCard('Circuitous Route', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'up to two basic land cards and/or Gate cards',
            x => basicLand(x) || x.subtypes.includes('Gate'),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
            2,
          ),
        ),
      ),
    ),
  );
  defineCard('Fierce Empath', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a creature card with mana value 6 or greater',
            x => isCreatureCard(x) && x.mv >= 6,
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('Gnarlback Rhino', cardDef =>
    trig(cardDef, 'cast', scripted(rest(rowOf(cardDef, 'Whenever'))), {
      when: (_game, source, event) => event.player === source.ctrl && event.item.targets.includes(source.id),
    }),
  );
  defineCard("Heroes' Bane", cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, '+1/+1', 4);
    const row = rowOf(cardDef, '{2}');
    ability(
      cardDef,
      row,
      { mana: '{2}{G}{G}' },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, '+1/+1', game.power(source));
          }
        }),
      ),
    );
  });
  defineCard('Mold Adder', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.may(ctx.ctrl, `Put a +1/+1 counter on ${game.label(source)}?`, () =>
              game.putCounters(source, '+1/+1', 1),
            );
          }
        }),
      ),
      {
        when: (_game, source, event) =>
          event.player !== source.ctrl && ['U', 'B'].some(color => event.d.colors.includes(color)),
      },
    ),
  );
  // How many times each Venom Connoisseur's ability has resolved, by turn (a fresh turn log each turn).
  const venomCounts = new WeakMap<object, Map<string, number>>();
  defineCard('Venom Connoisseur', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          // The count is kept by the ability's source id for this turn, so it goes on even once the source has left.
          const count = venomCounts.get(game.turnLog) ?? new Map<string, number>();
          venomCounts.set(game.turnLog, count);
          const n = (count.get(ctx.source ?? '') ?? 0) + 1;
          count.set(ctx.source ?? '', n);
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { kws: ['deathtouch'] });
          }
          if (n === 2) {
            game.exec(teamPump(0, 0, 'deathtouch'), ctx);
          }
        }),
      ),
      { when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl },
    ),
  );
  defineCard('Wildborn Preserver', cardDef => {
    const row = rowOf(cardDef, 'Whenever');
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          let most = 0;
          while (game.plan(me, { generic: most + 1, pips: [] })) {
            most += 1;
          }
          if (!most) {
            return;
          }
          game.choose(
            me,
            `${cardDef.name}: choose how much to pay for X, or 0 to pay nothing.`,
            Array.from({ length: most + 1 }, (_unused, n) => ({ id: String(n), label: `{${n}}` })),
            1,
            1,
            ([id]: string[]) => {
              const paid = +id;
              if (!paid) {
                return;
              }
              game.pay(me, game.plan(me, { generic: paid, pips: [] }));
              reflex(
                game,
                ctx,
                makeMode(
                  from(row, 'When you do, '),
                  [],
                  fn(() => {
                    const source = game.perm(ctx.source);
                    if (source) {
                      game.putCounters(source, '+1/+1', paid);
                    }
                  }),
                ),
              );
            },
          );
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm !== source && event.perm.ctrl === source.ctrl && !sub(game, event.perm, 'Human'),
      },
    );
  });

  // ------------------------------------------------------------------ the last stretch of the list

  defineCard('Ayli, Eternal Pilgrim', cardDef => {
    const [feed, banish] = tidy(cardDef)
      .split('\n')
      .filter(row => row.includes(': '));
    ability(
      cardDef,
      feed,
      {
        mana: '{1}',
        extra: sacAnother((game, gone, paid) => {
          paid.toughness = game.toughness(gone);
        }),
      },
      makeMode(
        after(feed),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, ctx.paid.toughness)),
      ),
    );
    ability(
      cardDef,
      banish,
      { mana: '{1}{W}{B}', extra: sacAnother() },
      makeMode(after(banish), [battlefield('nonland permanent')], { op: 'exile', t: 0 }),
      {
        only: (game, _permanent, playerIndex) =>
          game.players[playerIndex].life >= 30 ? null : 'That ability needs you to have at least 30 life.',
      },
    );
  });
  defineCard('Enigma Drake', cardDef => {
    hooks(cardDef).base = (game, permanent) => [countSpells(game, permanent.ctrl), 4];
  });
  defineCard('Garna, Bloodfist of Keld', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) =>
          ctx.ev.wasAttacking
            ? game.draw(ctx.ctrl, 1)
            : game.damagePlayer(1 - ctx.ctrl, 1, ctx.kws, ctx.ctrl, dealer(game, ctx)),
        ),
      ),
      {
        when: (game, source, event) => {
          if (event.perm === source || event.perm.ctrl !== source.ctrl) {
            return false;
          }
          event.wasAttacking = !!game.combat?.attackers.some((attack: any) => attack.id === event.perm.id);
          return true;
        },
      },
    ),
  );
  defineCard('Halana and Alena, Partners', cardDef => {
    const friend: TargetSpec = {
      zone: 'bf',
      desc: 'another creature you control',
      pick: (game: G, ctrl: number, source?: string) =>
        creatures(game, ctrl)
          .filter((permanent: any) => permanent.id !== source)
          .map((permanent: any) => permanent.id),
    };
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(rowOf(cardDef, 'combat')),
        [friend],
        fn((game, ctx) => {
          // X is the pair's power, as they last existed if they have left (CR 608.2h).
          const source = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', source ? game.power(source) : (game.lki(ctx.source)?.power ?? 0));
          eot(permanent, { kws: ['haste'] });
        }),
      ),
    );
  });
  defineCard('Immersturm Predator', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice');
    ability(
      cardDef,
      row,
      { extra: sacAnother() },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          eot(source, { kws: ['indestructible'] });
          game.tap(source);
        }),
      ),
    );
  });
  defineCard('Ovika, Enigma Goliath', cardDef => {
    const goblin = tokenName('Phyrexian Goblin', 1, 1, ['R'], ['Phyrexian', 'Goblin'], false, []);
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const size = ctx.ev.d.mv + (ctx.ev.item.x ?? 0);
          game.createTokens(ctx.ctrl, [{ name: goblin, n: size }], (made: any[]) => {
            for (const token of made) {
              eot(token, { kws: ['haste'] });
            }
          });
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl && !isCreatureCard(event.d) },
    );
  });
  defineCard('Prime Speaker Zegana', cardDef => {
    hooks(cardDef).entering = (game, permanent) =>
      game.putCounters(
        permanent,
        '+1/+1',
        Math.max(
          0,
          ...creatures(game, permanent.ctrl)
            .filter((other: any) => other !== permanent)
            .map((other: any) => game.power(other)),
        ),
      );
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'draw cards')),
        [],
        fn((game, ctx) => {
          // Its power as it last existed, if it has left (CR 608.2h).
          const source = game.perm(ctx.source);
          const power = source ? game.power(source) : (game.lki(ctx.source)?.power ?? 0);
          game.draw(ctx.ctrl, Math.max(0, power));
        }),
      ),
    );
  });
  defineCard('Teach by Example', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          let waiting = true;
          game.turnTrigs.push({
            on: 'cast',
            test: (event: any) => {
              const fits = waiting && event.player === ctx.ctrl && isSpellCard(event.d);
              if (fits) {
                waiting = false;
              }
              return fits;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: rest(tidy(cardDef)),
            // A spell that has left the stack is still copied, as it last existed there (CR 608.2h).
            fn: (event: any) => game.copySpell(event.item, ctx.ctrl),
          });
        }),
      ),
    ),
  );
  defineCard('Trygon Predator', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [{ ...battlefield('artifact or enchantment an opponent controls'), optional: true }],
        { op: 'destroy', t: 0 },
      ),
      { when: (_game, source, event) => event.perm === source },
    ),
  );
  defineCard("Feldon's Cane", cardDef =>
    ability(
      cardDef,
      tidy(cardDef),
      {
        tap: true,
        extra: {
          can: () => true,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            game.leave(permanent, 'exile');
            next();
          },
        },
      },
      makeMode(
        after(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          player.library.push(...player.graveyard.splice(0));
          game.shuffle(player.library);
          game.event(`${player.name} shuffles their graveyard into their library.`);
        }),
      ),
    ),
  );
  defineCard('Mazemind Tome', cardDef => {
    const [peek, read, full] = tidy(cardDef).split('\n');
    const page = {
      can: () => true,
      pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
        game.putCounters(permanent, 'page', 1);
        next();
      },
    };
    ability(
      cardDef,
      peek,
      { tap: true, extra: page },
      makeMode(
        after(peek),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
    );
    ability(cardDef, read, { mana: '{2}', tap: true, extra: page }, makeMode(after(read), [], { op: 'draw', n: 1 }));
    trig(
      cardDef,
      'countersPut',
      makeMode(
        rest(full),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.leave(source, 'exile');
          game.life(ctx.ctrl, 4);
        }),
      ),
      { when: (_game, source, event) => event.perm === source && (source.counters.page ?? 0) >= 4 },
    );
  });
  defineCard('Crawling Barrens', cardDef => {
    const row = rowOf(cardDef, '{4}');
    ability(
      cardDef,
      row,
      { mana: '{4}' },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, '+1/+1', 2);
          game.may(ctx.ctrl, `Have ${game.label(source)} become a 0/0 Elemental creature until end of turn?`, () =>
            eot(source, { add: ['creature'], subs: ['Elemental'], base: [0, 0] }),
          );
        }),
      ),
    );
  });
  defineCard('Demolition Field', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice');
    const nonbasic = pickOf(
      'a nonbasic land an opponent controls',
      (game, permanent, ctrl) =>
        permanent.ctrl !== ctrl && game.hasType(permanent, 'land') && !game.defOf(permanent).basic,
    );
    const fetch = (game: G, who: number, then: () => void = () => {}) =>
      search(game, who, 'a basic land card', basicLand, card => game.enter(card, who), 1, then);
    ability(
      cardDef,
      row,
      { mana: '{2}', tap: true, sac: true },
      makeMode(
        after(row),
        [nonbasic],
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!land) {
            return;
          }
          const owner = land.ctrl;
          game.destroy(land);
          fetch(game, owner, () => fetch(game, ctx.ctrl));
        }),
      ),
    );
  });
  for (const temple of ['Temple of Deceit', 'Temple of Malice']) {
    defineCard(temple, cardDef =>
      trig(
        cardDef,
        'etb',
        makeMode(
          rest(rowOf(cardDef, 'scry')),
          [],
          fn((game, ctx) => scry(game, ctx.ctrl, 1)),
        ),
      ),
    );
  }
  defineCard('Make a Stand', cardDef => spell(cardDef, makeMode(tidy(cardDef), [], teamPump(1, 0, 'indestructible'))));
  defineCard('Confiscate', cardDef => {
    // ponytail: control is handed over when the Aura arrives and handed back when it leaves; a later change of
    // the Aura's own controller is not followed.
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
  defineCard('Imperious Perfect', cardDef => lord(cardDef, 'Elf'));
  defineCard('Lyra Dawnbringer', cardDef => lord(cardDef, 'Angel', { p: 1, t: 1, kws: ['lifelink'] }));
  defineCard('Boros Charm', cardDef => {
    const [burn, guard, strike] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(burn, [playerOrWalker], { op: 'damage', n: 4, t: 0 }),
      makeMode(
        guard,
        [],
        fn((game, ctx) => {
          for (const permanent of permanents(game, ctx.ctrl)) {
            eot(permanent, { kws: ['indestructible'] });
          }
        }),
      ),
      makeMode(
        strike,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['double strike'] });
          }
        }),
      ),
    );
  });
  defineCard('Adaptive Automaton', cardDef => {
    // The type goes in with the permanent, so what sees it enter already sees the type.
    hooks(cardDef).asEnters = (game, ctrl, enter) => chooseType(game, ctrl, type => enter({ note: type }));
    // A Boost's `subs` would replace its creature types; `add` of the types hook keeps them.
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent === source && !!source.note && { add: [source.note] };
    boost(
      cardDef,
      (game, source, permanent) =>
        !!source.note &&
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, source.note) && { p: 1, t: 1 },
    );
  });
  defineCard('Expedition Map', cardDef =>
    ability(
      cardDef,
      tidy(cardDef),
      { mana: '{2}', tap: true, sac: true },
      makeMode(
        after(tidy(cardDef)),
        [],
        fn((game, ctx) =>
          searchRevealed(game, ctx.ctrl, 'a land card', isLand, card => game.players[ctx.ctrl].hand.push(card)),
        ),
      ),
    ),
  );
  defineCard("Maze's End", cardDef => {
    const row = rowOf(cardDef, '{3}');
    ability(
      cardDef,
      row,
      {
        mana: '{3}',
        tap: true,
        extra: {
          can: () => true,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            game.leave(permanent, 'hand');
            next();
          },
        },
      },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a Gate card',
            x => x.subtypes.includes('Gate'),
            card => game.enter(card, ctx.ctrl),
            1,
            () => {
              const gates = mine(game, ctx.ctrl, land => sub(game, land, 'Gate')).map(
                (land: any) => game.defOf(land).name,
              );
              if (new Set(gates).size >= 10) {
                game.win(ctx.ctrl, `${game.pname(ctx.ctrl)} controls ten Gates with different names.`);
              }
            },
          ),
        ),
      ),
    );
  });
  defineCard('Crusader of Odric', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = creatures(game, permanent.ctrl).length;
      return [n, n];
    };
  });
  defineCard('Exemplar of Light', cardDef =>
    trig(cardDef, 'countersPut', scripted(rest(rowOf(cardDef, 'one or more')).split('. ')[0]), {
      once: true,
      // "Whenever you put": counters an opponent puts on it do not count.
      when: (_game, source, event) =>
        event.perm === source && event.kind === '+1/+1' && event.n > 0 && event.by === source.ctrl,
    }),
  );
  defineCard('Linden, the Steadfast Queen', cardDef =>
    trig(cardDef, 'attacks', makeMode(rest(rowOf(cardDef, 'Whenever')), [], { op: 'life', n: 1 }), {
      when: (game, source, event) => event.perm.ctrl === source.ctrl && game.colorsOf(event.perm).includes('W'),
    }),
  );
  defineCard('Arcanis the Omnipotent', cardDef => {
    const row = rowOf(cardDef, '{2}{U}{U}');
    ability(
      cardDef,
      row,
      { mana: '{2}{U}{U}' },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.leave(source, 'hand');
          }
        }),
      ),
    );
  });
  defineCard('Kitesail Corsair', cardDef =>
    self(
      cardDef,
      (game, source) => !!game.combat?.attackers.some((attack: any) => attack.id === source.id) && { kws: ['flying'] },
    ),
  );
  defineCard('Mocking Sprite', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && isSpellCard(spellDef) ? -1 : 0;
  });
  defineCard('Tempest Djinn', cardDef =>
    self(cardDef, (game, source) => ({
      p: mine(game, source.ctrl, land => game.defOf(land).basic && sub(game, land, 'Island')).length,
      t: 0,
    })),
  );
  defineCard('Bloodtithe Collector', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(from(rowOf(cardDef, 'enters'), 'this turn, '), [], { op: 'discard', n: 1, each: 'opp' }),
      {
        when: (game, source, event) => event.perm === source && (game.players[1 - source.ctrl].stats.lifeLost ?? 0) > 0,
      },
    ),
  );
  defineCard('Gatekeeper of Malakir', cardDef => {
    cardDef.kicker = { mana: parseCost('{B}'), text: '{B}' };
    trig(
      cardDef,
      'etb',
      makeMode(
        from(rowOf(cardDef, 'enters'), 'kicked, '),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          const able = creatures(game, who).filter((x: any) => game.canSacrifice(x));
          if (!able.length) {
            return;
          }
          game.pickPerms(who, 'Choose a creature to sacrifice.', able, 1, 1, ([gone]: any[]) => game.sacrifice(gone));
        }),
      ),
      { when: (_game, source, event) => event.perm === source && !!source.cast?.kicked },
    );
  });
  defineCard('Kalastria Highborn', cardDef => {
    const price = parseCost('{B}');
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(tidy(cardDef)),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!game.plan(ctx.ctrl, price)) {
            return;
          }
          game.may(ctx.ctrl, `Pay {B} for ${cardDef.name}?`, () => {
            const plan = game.plan(ctx.ctrl, price);
            if (!plan) {
              return;
            }
            game.pay(ctx.ctrl, plan);
            game.life(playerOf(ctx.targets[0]), -2);
            game.life(ctx.ctrl, 2);
          });
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm === source || (event.perm.ctrl === source.ctrl && sub(game, event.perm, 'Vampire')),
      },
    );
  });
  defineCard('Massacre Wurm', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            eot(permanent, { p: -2, t: -2 });
          }
        }),
      ),
    );
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [],
        fn((game, ctx) => game.life(1 - ctx.ctrl, -2)),
      ),
      { when: (_game, source, event) => event.perm.ctrl !== source.ctrl },
    );
  });
  defineCard('Drakuseth, Maw of Flames', cardDef => {
    // "Other targets": the same group keeps any of the three from being chosen twice (CR 115.3).
    const first: TargetSpec = { zone: 'any', group: 'drakuseth' };
    const extra: TargetSpec = { ...first, optional: true };
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(tidy(cardDef).split('\n').at(-1)!),
        [first, extra, extra],
        { op: 'damage', n: 4, t: 0 },
        { op: 'damage', n: 3, t: 1 },
        { op: 'damage', n: 3, t: 2 },
      ),
    );
  });
  defineCard('Firespitter Whelp', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.damagePlayer(1 - ctx.ctrl, 1, ctx.kws, ctx.ctrl, dealer(game, ctx))),
      ),
      {
        when: (_game, source, event) =>
          event.player === source.ctrl && (!isCreatureCard(event.d) || event.d.subtypes.includes('Dragon')),
      },
    ),
  );
  defineCard('Kargan Dragonrider', cardDef =>
    self(
      cardDef,
      (game, source) =>
        mine(game, source.ctrl, permanent => sub(game, permanent, 'Dragon')).length > 0 && { kws: ['flying'] },
    ),
  );
  defineCard('Primal Might', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature you control'), { ...battlefield('creature an opponent controls'), optional: true }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: ctx.x ?? 0, t: ctx.x ?? 0 });
          const other = game.perm(ctx.targets[1]);
          if (other) {
            fight(game, permanent, other);
          }
        }),
      ),
    ),
  );
  defineCard('Springbloom Druid', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(tidy(cardDef)),
        [],
        fn((game, ctx) => {
          const lands = mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'land'));
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a land to search for two basic lands.',
            lands,
            0,
            1,
            ([gone]: any[]) => {
              if (!gone) {
                return;
              }
              game.sacrifice(gone);
              search(
                game,
                ctx.ctrl,
                'up to two basic land cards',
                basicLand,
                card => game.enter(card, ctx.ctrl, { tapped: true }),
                2,
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Surrak, the Hunt Caller', cardDef => {
    const formidable = (game: G, me: number) =>
      creatures(game, me).reduce((total: number, permanent: any) => total + game.power(permanent), 0) >= 8;
    trig(
      cardDef,
      'combat',
      makeMode(
        from(tidy(cardDef), 'greater, '),
        [battlefield('creature you control')],
        // The condition is asked again as the ability resolves (CR 603.4).
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && formidable(game, ctx.ctrl)) {
            eot(permanent, { kws: ['haste'] });
          }
        }),
      ),
      { when: (game, source, event) => yours(game, source, event) && formidable(game, source.ctrl) },
    );
  });
  defineCard('Diamond Mare', cardDef => {
    hooks(cardDef).asEnters = chooseColor;
    trig(cardDef, 'cast', makeMode(rest(rowOf(cardDef, 'Whenever')), [], { op: 'life', n: 1 }), {
      when: (_game, source, event) => event.player === source.ctrl && event.d.colors.includes(source.note),
    });
  });
  defineCard('Cryptic Caves', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice');
    ability(cardDef, row, { mana: '{1}', tap: true, sac: true }, makeMode(after(row), [], { op: 'draw', n: 1 }), {
      only: (game, _permanent, playerIndex) =>
        mine(game, playerIndex, permanent => game.hasType(permanent, 'land')).length >= 5
          ? null
          : 'That ability needs you to control five or more lands.',
    });
  });

  // ------------------------------------------------------------------ finished on the second pass

  defineCard('Crystal Barricade', cardDef => {
    // Defender and "You have hexproof" are compiled; this is the prevention.
    hooks(cardDef).damage = (game, source, hit) =>
      hit.perm &&
      hit.perm !== source &&
      hit.perm.ctrl === source.ctrl &&
      game.isCreature(hit.perm) &&
      !hit.combat &&
      !hit.unpreventable
        ? 0
        : hit.n;
  });
  defineCard('Fleeting Flight', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [battlefield('creature')],
        { op: 'counters', t: 0, n: 1 },
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['flying'] },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                damage: (_inner: G, _source: any, hit: any) =>
                  hit.perm === permanent && hit.combat && !hit.unpreventable ? 0 : hit.n,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    ),
  );
  defineCard('High Fae Trickster', cardDef => {
    hooks(cardDef).flash = (_game, source, playerIndex) => !!source && playerIndex === source.ctrl;
  });
  defineCard('Bloodthirsty Conqueror', cardDef =>
    trig(
      cardDef,
      'loseLife',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, ctx.ev.n)),
      ),
      { when: (_game, source, event) => event.player !== source.ctrl },
    ),
  );
  defineCard('Twinflame Tyrant', cardDef => {
    hooks(cardDef).damage = (_game, source, hit) =>
      hit.ctrl === source.ctrl && (hit.perm ? hit.perm.ctrl !== source.ctrl : hit.player !== source.ctrl)
        ? hit.n * 2
        : hit.n;
  });
  defineCard('Elenda, Saint of Dusk', cardDef =>
    // Every player begins a game here at 20 life, so 20 is always the starting life total.
    self(cardDef, (game, source) => {
      const ahead = game.players[source.ctrl].life - 20;
      if (ahead >= 10) {
        return { p: 6, t: 6, kws: ['menace'] };
      }
      return ahead > 0 && { p: 1, t: 1, kws: ['menace'] };
    }),
  );
  defineCard('Niv-Mizzet, Visionary', cardDef => {
    // Flying and "You have no maximum hand size" are compiled; this is the trigger.
    trig(
      cardDef,
      'noncombatDamage',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.ev.n)),
      ),
      { when: (_game, source, event) => event.ctrl === source.ctrl && event.player === 1 - source.ctrl },
    );
  });
  for (const [knight, color] of [
    ['Knight of Grace', 'B'],
    ['Knight of Malice', 'W'],
  ]) {
    defineCard(knight, cardDef => {
      // Asking for a permanent's colours asks this hook again, so it answers nothing while it is asking.
      let asking = false;
      self(cardDef, game => {
        if (asking) {
          return false;
        }
        asking = true;
        try {
          return (
            game.battlefield.some(
              (permanent: any) => game.hasType(permanent, 'permanent') && game.colorsOf(permanent).includes(color),
            ) && { p: 1, t: 0 }
          );
        } finally {
          asking = false;
        }
      });
    });
  }
  defineCard('Stromkirk Noble', cardDef => {
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && sub(game, blocker, 'Human') ? `${game.label(source)} can't be blocked by Humans.` : null;
    trig(cardDef, 'combatDamage', makeMode(rest(rowOf(cardDef, 'Whenever')), [], { op: 'counters', t: 'self', n: 1 }), {
      when: (_game, source, event) => event.perm === source,
    });
  });
  defineCard('Angel of Vitality', cardDef => {
    hooks(cardDef).lifeGain = (_game, source, playerIndex, n) => (playerIndex === source.ctrl ? n + 1 : n);
    self(cardDef, (game, source) => game.players[source.ctrl].life >= 25 && { p: 2, t: 2 });
  });
  defineCard('Sphinx of the Final Word', cardDef => {
    hooks(cardDef).noCounter = (game, source, item) =>
      item.kind === 'spell' && item.ctrl === source.ctrl && isSpellCard(game.spellDef(item));
  });
  defineCard('Time Stop', cardDef => spell(cardDef, makeMode(tidy(cardDef), [], { op: 'endTurn' })));
  defineCard('Joraga Invocation', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [], teamPump(3, 3, 'must be blocked'))),
  );
  defineCard('Leyline Axe', cardDef => flag(cardDef, 'opening'));
  defineCard("Cultivator's Caravan", cardDef => withCrew(cardDef, 3));
  defineCard('Gate Colossus', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Gate')).length;
    const row = rest(rowOf(cardDef, 'Gate you control enters'));
    fromGraveyard(
      cardDef,
      'enters',
      makeMode(
        row,
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev;
          if (!game.same(ctx.ev.ref)) {
            return;
          }
          game.may(ctx.ctrl, `${card.name}: put it from your graveyard on top of your library?`, () => {
            game.move(card, 'top');
            game.event(`${game.pname(ctx.ctrl)} puts ${card.name} on top of their library.`);
          });
        }),
      ),
      (game, holder, event) => event.perm.ctrl === holder.ctrl && sub(game, event.perm, 'Gate'),
    );
  });
  defineCard('Fynn, the Fangbearer', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.poison(ctx.ev.player, 2)),
      ),
      {
        when: (game, source, event) =>
          !!event.perm && event.perm.ctrl === source.ctrl && game.kws(event.perm).has('deathtouch'),
      },
    ),
  );
  defineCard('Ordeal of Nylea', cardDef => {
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        // "It" is the creature that attacked, which gets the counter even if this Aura has left the battlefield.
        fn((game, ctx) => {
          const creature = ctx.ev.perm;
          if (!game.here(creature)) {
            return;
          }
          game.putCounters(creature, '+1/+1', 1, false, ctx.ctrl);
          const aura = game.perm(ctx.source);
          if ((creature.counters['+1/+1'] ?? 0) >= 3 && aura) {
            game.sacrifice(aura);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'sacrificed',
      makeMode(
        rest(rowOf(cardDef, 'When you sacrifice')),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'up to two basic land cards',
            basicLand,
            card => game.enter(card, ctx.ctrl, { tapped: true }),
            2,
          ),
        ),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
  });
  defineCard('Aurelia, the Warleader', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        { op: 'untap', filter: filterOf('creature you control') },
        fn(game => game.addSteps([...COMBAT_STEPS])),
      ),
      {
        when: (game, source, event) =>
          event.perm === source && game.turnLog.attacks.filter((entry: any) => entry.perm === source.id).length === 1,
      },
    ),
  );
  defineCard('Savage Ventmaw', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(rest(rowOf(cardDef, 'Whenever')), [], {
        op: 'mana',
        out: [['R'], ['R'], ['R'], ['G'], ['G'], ['G']],
        keep: true,
      }),
    ),
  );
  defineCard('Flamewake Phoenix', cardDef => {
    const row = from(rowOf(cardDef, 'Ferocious'), 'greater, ');
    const pay: Effect = {
      op: 'ifDo',
      may: true,
      text: row,
      cost: { mana: parseCost('{R}') },
      after: makeMode(
        row,
        [],
        fn((game, ctx) => game.same(ctx.ev.ref) && comeBack(game, ctx.ev.card)),
      ),
    };
    fromGraveyard(
      cardDef,
      'combat',
      makeMode(
        row,
        [],
        // The condition is asked again as the ability resolves (CR 603.4).
        fn((game, ctx) => {
          if (bigOne(game, ctx.ctrl)) {
            game.exec(pay, ctx);
          }
        }),
      ),
      (game, holder, event) => event.player === holder.ctrl && bigOne(game, holder.ctrl),
    );
  });
  defineCard('Vizier of the Menagerie', cardDef => {
    topOfLibrary(cardDef, isCreatureCard, { spellOnly: true });
    hooks(cardDef).anyColor = (_game, source, playerIndex, tags) =>
      playerIndex === source.ctrl && tags.includes('spell') && tags.includes('creature');
  });
  defineCard('Giada, Font of Hope', cardDef => {
    cardDef.mana = [{ colors: ['W'], only: tags => tags.includes('spell') && tags.includes('Angel') }];
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl || !sub(game, permanent, 'Angel')) {
        return;
      }
      const n = mine(game, source.ctrl, other => other !== permanent && sub(game, other, 'Angel')).length;
      if (n) {
        game.putCounters(permanent, '+1/+1', n, false, source.ctrl);
      }
    };
  });
  defineCard('Blasphemous Edict', cardDef => {
    cardDef.alt = {
      cost: parseCost('{B}'),
      text: rowOf(cardDef, 'rather than'),
      ok: game => game.battlefield.filter((permanent: any) => game.isCreature(permanent)).length >= 13,
    };
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Each player'),
        [],
        fn(game => {
          // Each player chooses, the active player first, and then the chosen creatures are sacrificed together.
          const order = [game.active, 1 - game.active];
          const chosen: any[] = [];
          const ask = (k: number) => {
            if (k === order.length) {
              game.sacrificeAll(chosen.filter((each: any) => game.here(each)));
              return;
            }
            const theirs = creatures(game, order[k]).filter((x: any) => game.canSacrifice(x));
            const n = Math.min(13, theirs.length);
            if (n === theirs.length) {
              chosen.push(...theirs);
              ask(k + 1);
              return;
            }
            game.pickPerms(order[k], `Choose ${n} creatures to sacrifice.`, theirs, n, n, (list: any[]) => {
              chosen.push(...list);
              ask(k + 1);
            });
          };
          ask(0);
        }),
      ),
    );
  });
  defineCard('Biogenic Upgrade', cardDef => {
    const slot = { ...battlefield('creature'), group: 'upgrade' };
    spell(cardDef, {
      text: tidy(cardDef),
      targets: [slot, { ...slot, optional: true }, { ...slot, optional: true }],
      divide: 3,
      effects: [
        { op: 'counters', divided: true },
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', permanent.counters['+1/+1'] ?? 0, false, ctx.ctrl);
            }
          }
        }),
      ],
    });
  });
  defineCard('Soul-Shackled Zombie', cardDef => {
    const slot = { ...graveyardTarget('a card in a graveyard', () => true, false, true), group: 'single graveyard' };
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(rowOf(cardDef, 'enters')),
        [slot, slot],
        fn((game, ctx) => {
          const cards = ctx.targets.map((id: string | null) => game.gyCard(id)).filter(Boolean);
          for (const card of cards) {
            game.move(card, 'exile');
          }
          const exiled = cards.filter((card: any) => game.players[card.owner].exile.includes(card));
          if (!exiled.some((card: any) => isCreatureCard(def(card.name)))) {
            return;
          }
          game.life(1 - ctx.ctrl, -2);
          game.life(ctx.ctrl, 2);
        }),
      ),
      check: (game, _ctrl, targets) =>
        new Set(targets.filter(Boolean).map(id => game.gyCard(id)?.owner)).size > 1
          ? 'Both cards must come from a single graveyard.'
          : null,
      checkText: 'both cards from a single graveyard',
    });
  });
  // "Create a token that's a copy of target creature you control, except it has haste and 'At the beginning of the
  // end step, sacrifice this token.'" Both exceptions are part of the copy, so a copy of the token has them too.
  const hasteCopy = (cardDef: CardDef) => {
    const quote = cardDef.text.split('"')[1];
    const sacrificeIt = { on: 'endStep', when: () => true, modes: [makeMode(quote, [], { op: 'sacSelf' })] };
    return fn((game, ctx) => {
      const target = game.perm(ctx.targets[0]);
      if (target) {
        game.copyToken(target, ctx.ctrl, { except: { also: { keywords: ['haste'], triggers: [sacrificeIt] } } });
      }
    });
  };
  defineCard('Electroduplicate', cardDef =>
    spell(cardDef, makeMode(rowOf(cardDef, 'Create'), [battlefield('creature you control')], hasteCopy(cardDef))),
  );
  defineCard('Chandra, Flameshaper', cardDef => {
    loyal(
      cardDef,
      '+2',
      2,
      [],
      { op: 'mana', out: [['R'], ['R'], ['R']] },
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.slice(0, 3);
        for (const card of top) {
          game.move(card, 'exile');
        }
        const exiled = top.filter((card: any) => player.exile.includes(card));
        if (exiled.length) {
          game.event(`${player.name} exiles ${names(exiled)} from the top of their library.`);
        }
        game.pickCards(
          ctx.ctrl,
          'Choose one of the exiled cards. You may play it this turn.',
          exiled,
          1,
          1,
          (cards: any[]) => {
            for (const card of cards) {
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
              game.event(`${player.name} chooses ${card.name} and may play it this turn.`);
            }
          },
        );
      }),
    );
    loyal(cardDef, '+1', 1, [battlefield('creature you control')], hasteCopy(cardDef));
    const row = rowOf(cardDef, '−4:');
    ability(
      cardDef,
      row,
      { loyalty: -4 },
      divided(after(row), 8, anyNumber(battlefield('creature or planeswalker'), 8), { op: 'damage' }),
    );
  });
  defineCard('Dropkick Bomber', cardDef => {
    lord(cardDef, 'Goblin');
    const row = rowOf(cardDef, '{R}:');
    const quote = cardDef.text.split('"')[1];
    ability(
      cardDef,
      row,
      { mana: '{R}' },
      makeMode(
        after(row),
        [battlefield('other Goblin you control')],
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ['flying'] },
        fn((game, ctx) => {
          const goblin = game.perm(ctx.targets[0]);
          if (!goblin) {
            return;
          }
          // The ability it gains triggers once each time it deals combat damage, however many things it hits.
          const steps = new Set<number>();
          game.whenever(
            goblin.ctrl,
            game.defOf(goblin).name,
            'damage',
            [
              makeMode(
                quote,
                [],
                fn(inner => {
                  if (inner.here(goblin)) {
                    inner.sacrifice(goblin);
                  }
                }),
              ),
            ],
            {
              test: (event: any) => {
                if (event.src !== goblin || !event.combat || steps.has(event.batch)) {
                  return false;
                }
                steps.add(event.batch);
                return true;
              },
            },
          );
          // The ability is the Goblin's own, so whoever controls the Goblin as it triggers controls the trigger.
          Object.defineProperty(game.turnTrigs.at(-1), 'ctrl', { get: () => goblin.ctrl });
        }),
      ),
    );
  });
  defineCard('Fishing Pole', cardDef => {
    const fish = tokenName('Fish', 1, 1, ['U'], ['Fish'], false, []);
    const quote = cardDef.text.split('"')[1];
    // The ability the equipped creature has, one for each Fishing Pole, which names that Pole in its cost and effect.
    const given = new WeakMap<object>();
    const grantedBy = (pole: any) => {
      if (!given.has(pole)) {
        given.set(pole, {
          cost: {
            mana: parseCost('{1}'),
            tap: true,
            extra: {
              can: (game: G) => game.here(pole) && !pole.tapped,
              pay: (game: G, _holder: any, _playerIndex: number, _paid: any, next: () => void) => {
                game.tap(pole);
                next();
              },
            },
          },
          text: quote,
          modes: [
            makeMode(
              after(quote),
              [],
              fn(game => {
                if (game.here(pole)) {
                  game.putCounters(pole, 'bait', 1);
                }
              }),
            ),
          ],
        });
      }
      return given.get(pole);
    };
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { abilities: [grantedBy(source)] },
    );
    trig(
      cardDef,
      'untapped',
      makeMode(
        rest(rowOf(cardDef, 'becomes untapped')),
        [],
        fn((game, ctx) => {
          const pole = game.perm(ctx.source);
          if (!pole || !(pole.counters.bait > 0)) {
            return;
          }
          pole.counters.bait -= 1;
          game.exec({ op: 'token', n: 1, token: fish }, ctx);
        }),
      ),
      { when: (_game, source, event) => event.perm.id === source.attached },
    );
  });
  defineCard('Sorcerous Spyglass', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      lookAtHand(game, ctrl, () =>
        game.chooseName(
          ctrl,
          'Choose any card name.',
          () => true,
          (name: string) => enter({ note: name }),
        ),
      );
    hooks(cardDef).cantActivate = (game, source, _playerIndex, holder, held) => {
      const name = 'ctrl' in holder ? game.nameOf(holder) : holder.card?.name;
      return name === source.note && !held.mana
        ? `Activated abilities of sources named ${source.note} can't be activated unless they're mana abilities.`
        : null;
    };
  });
  defineCard('Ramos, Dragon Engine', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(rowOf(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const ramos = game.perm(ctx.source);
          const n = game.spellDef(ctx.ev.item).colors.length;
          if (ramos && n) {
            game.putCounters(ramos, '+1/+1', n, false, ctx.ctrl);
          }
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl },
    );
    const row = rowOf(cardDef, 'Remove five');
    const adds = from(row, ': ');
    ability(
      cardDef,
      row,
      { extra: removeCounters('+1/+1', 5) },
      makeMode(adds.slice(0, adds.indexOf('. ') + 1), [], {
        op: 'mana',
        out: ['W', 'W', 'U', 'U', 'B', 'B', 'R', 'R', 'G', 'G'].map(color => [color]),
      }),
      { mana: true, once: true },
    );
  });
  // A mana ability whose mana does something more when it is spent on a spell: the permanent gives the ability to
  // itself through a `mana` hook, which is where a unit of mana can carry a rider.
  const riderMana = (cardDef: CardDef, rider: (game: G, source: any, item: any) => void) => {
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent === source && [{ colors: ['R'], rider: (game: G, item: any) => rider(game, source, item) }];
  };
  defineCard("Pyromancer's Goggles", cardDef => {
    const text = from(rowOf(cardDef, '{T}:'), 'Add {R}. ');
    riderMana(cardDef, (game, source, item) => {
      const spellDef = game.spellDef(item);
      if (!spellDef.colors.includes('R') || !isSpellCard(spellDef)) {
        return;
      }
      game.trigQ.push({
        id: game.newId('t'),
        ctrl: source.ctrl,
        source: source.id,
        name: cardDef.name,
        kws: new Set(),
        trig: {
          on: 'reflex',
          modes: [
            makeMode(
              text,
              [],
              fn(inner => {
                if (inner.stack.includes(item)) {
                  inner.copySpell(item, source.ctrl);
                }
              }),
            ),
          ],
        },
      });
    });
  });
  defineCard('Carnelian Orb of Dragonkind', cardDef =>
    riderMana(cardDef, (game, source, item) => {
      const spellDef = game.spellDef(item);
      if (!isCreatureCard(spellDef) || !spellDef.subtypes.includes('Dragon')) {
        return;
      }
      game.event(`${game.label(source)}: ${item.name} gains haste until end of turn.`);
      // The permanent this spell becomes shares its record of the mana spent to cast it.
      game.addRule(
        source.ctrl,
        cardDef.name,
        {
          h: {
            boost: (_inner: G, _rule: any, permanent: any) =>
              !!item.spent && permanent.cast?.spent === item.spent && { p: 0, t: 0, kws: ['haste'] },
          },
        },
        thisTurn(game),
      );
    }),
  );
  defineCard('Quilled Greatwurm', cardDef => {
    // One trigger for each creature each time combat damage is dealt, however many things it was dealt to: the
    // first damage event of that creature in that damage step triggers, and the counters are the total it dealt
    // in that step, which is in the turn's damage records from that event on.
    const heard = new WeakMap<object, Set<string>>();
    const startOf = new WeakMap<object, number>();
    trig(
      cardDef,
      'damage',
      makeMode(
        rest(rowOf(cardDef, 'Whenever a creature')),
        [],
        fn((game, ctx) => {
          const { src } = ctx.ev;
          const n = game.turnLog.damage
            .slice(startOf.get(ctx.ev) ?? 0)
            .filter((entry: any) => entry.src === src.id && entry.combat)
            .reduce((total: number, entry: any) => total + entry.n, 0);
          if (game.here(src) && n) {
            game.putCounters(src, '+1/+1', n, false, ctx.ctrl);
          }
        }),
      ),
      {
        when: (game, source, event) => {
          if (!event.combat || !event.src || event.src.ctrl !== source.ctrl || game.active !== source.ctrl) {
            return false;
          }
          if (!game.isCreature(event.src)) {
            return false;
          }
          if (!heard.has(source)) {
            heard.set(source, new Set());
          }
          const key = `${event.batch}:${event.src.id}`;
          if (heard.get(source)!.has(key)) {
            return false;
          }
          heard.get(source)!.add(key);
          startOf.set(event, game.turnLog.damage.length - 1);
          return true;
        },
      },
    );
    const counted = (game: G, me: number) =>
      creatures(game, me).reduce(
        (total: number, permanent: any) =>
          total + Object.values(permanent.counters).reduce((sum: number, n: any) => sum + Math.max(0, n), 0),
        0,
      );
    cardDef.gyCast = {
      add: {
        can: (game: G, _held: any, playerIndex: number) => counted(game, playerIndex) >= 6,
        pay: (game: G, _held: any, playerIndex: number, _paid: any, next: () => void) => {
          const take = (left: number) => {
            if (!left) {
              next();
              return;
            }
            const options = creatures(game, playerIndex).flatMap((permanent: any) =>
              Object.entries(permanent.counters)
                .filter(([, n]) => (n as number) > 0)
                .map(([kind]) => ({
                  id: `${permanent.id}|${kind}`,
                  label: `a ${kind} counter from ${game.label(permanent)}`,
                })),
            );
            game.choose(
              playerIndex,
              `Remove a counter from among creatures you control (${left} to go).`,
              options,
              1,
              1,
              ([id]: string[]) => {
                const [permanentId, kind] = id.split('|');
                game.perm(permanentId).counters[kind] -= 1;
                take(left - 1);
              },
            );
          };
          take(6);
        },
      },
    };
  });

  // ------------------------------------------------------------------ cards on their way to a graveyard

  defineCard('Dryad Militant', cardDef => {
    hooks(cardDef).graveyard = (_game, _source, card) => (isSpellCard(def(card.name)) ? 'exile' : undefined);
  });
  defineCard('Wilt-Leaf Liege', cardDef => {
    // Each colour it has is a +1/+1 of its own, so a green-white creature gets +2/+2.
    // ponytail: the colours are the permanent's own (its card, and effects on it alone); a static effect that
    // colours other permanents is not seen, since asking for it here would ask this boost again.
    boost(cardDef, (game, source, permanent) => {
      if (permanent === source || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      const colors = game.own(permanent).findLast((each: any) => each.colors)?.colors ?? game.defOf(permanent).colors;
      const n = ['G', 'W'].filter(color => colors.includes(color)).length;
      return n > 0 && { p: n, t: n };
    });
    hooks(cardDef).discarded = (game, card, cause) => {
      if (cause === undefined || cause === card.owner) {
        return false;
      }
      game.enter(card, card.owner);
      return true;
    };
  });
  defineCard('Tinybones, Bauble Burglar', cardDef => {
    trig(
      cardDef,
      'discarded',
      makeMode(
        rowOf(cardDef, 'Whenever an opponent discards'),
        [],
        fn((game, ctx) => {
          const { ref } = ctx.ev;
          if (ref?.zone !== 'graveyard' || !game.same(ref)) {
            return;
          }
          game.move(ref.card, 'exile');
          ref.card.counters = { stash: 1 };
          game.event(`${ref.card.name} is exiled with a stash counter on it.`);
        }),
      ),
      { when: (_game, holder, event) => event.player !== holder.ctrl },
    );
    // Cards in exile lose their counters as they leave, so the stash counter is the whole record.
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active !== playerIndex
        ? []
        : game.players.flatMap((owner: any, i: number) =>
            i === source.ctrl
              ? []
              : owner.exile
                  .filter((card: any) => (card.counters?.stash ?? 0) > 0)
                  .map((card: any) => ({ c: card, zone: owner.exile, any: true })),
          );
  });
  // "Return that card": the card as it was put into the graveyard, if it is still there as that object (CardRef).
  const returnThat = (game: G, ref: any, options: any = {}) =>
    game.same(ref) && game.take(ref.card) ? game.enter(ref.card, ref.card.owner, options) : undefined;
  defineCard('Abyssal Harvester', cardDef => {
    const row = rowOf(cardDef, '{T}');
    // A card put into a graveyard this turn that has not left it since: the record of its arrival names this object.
    const fresh = (game: G, card: any) =>
      game.putIntoGraveyard(card.owner).some((record: any) => record.card === card && record.zc === card.zc);
    const spec: TargetSpec = {
      zone: 'gy',
      desc: 'a creature card put into a graveyard this turn',
      pick: game =>
        game.players.flatMap((player: any) =>
          player.graveyard
            .filter((card: any) => isCreatureCard(def(card.name)) && fresh(game, card))
            .map((card: any) => card.id),
        ),
    };
    ability(
      cardDef,
      row,
      { tap: true },
      makeMode(
        after(row),
        [spec],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.copyToken(card.name, ctx.ctrl, { except: { also: { subtypes: ['Nightmare'] } } }, (token: any) => {
            const others = game.battlefield.filter(
              (permanent: any) =>
                permanent !== token &&
                permanent.token &&
                permanent.ctrl === ctx.ctrl &&
                game.hasType(permanent, 'Nightmare'),
            );
            for (const other of others) {
              game.leave(other, 'exile');
            }
          });
        }),
      ),
    );
  });
  defineCard("Valkyrie's Call", cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        from(rowOf(cardDef, 'dies'), 'dies, '),
        [],
        fn((game, ctx) => {
          returnThat(game, ctx.ev.ref, { counters: { '+1/+1': 1 }, perma: [{ kws: ['flying'], add: ['Angel'] }] });
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm.ctrl === source.ctrl && !event.perm.token && !game.kindsOf(event.perm).includes('Angel'),
      },
    ),
  );
  defineCard('Infernal Vessel', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          returnThat(game, ctx.ev.ref, { counters: { '+1/+1': 2 }, perma: [{ add: ['Demon'] }] });
        }),
      ),
      { when: (game, holder, event) => event.perm === holder && !game.kindsOf(holder).includes('Demon') },
    ),
  );
  defineCard('Nine-Lives Familiar', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (permanent.cast?.by !== undefined) {
        game.putCounters(permanent, 'revival', 8);
      }
    };
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const { ref, perm } = ctx.ev;
          const n = (perm.counters.revival ?? 1) - 1;
          game.later(ctx.ctrl, ctx.name, `Return ${perm.card.name} to the battlefield.`, () =>
            returnThat(game, ref, { counters: n ? { revival: n } : {} }),
          );
        }),
      ),
      { when: (_game, holder, event) => event.perm === holder && (holder.counters.revival ?? 0) > 0 },
    );
  });
  // Spells from hand for free; the ordinary cast is still offered beside it, and a free X spell has X = 0.
  defineCard('Omniscience', cardDef => freeFromHand(cardDef, held => !isLand(held)));
  // "Target creature you control, or if it was kicked any number of them": one slot for each creature it could
  // target, and unkicked exactly one of them.
  defineCard('Divine Resilience', cardDef => {
    const kicker = rowOf(cardDef, 'Kicker ').replace('Kicker ', '');
    cardDef.kicker = { mana: parseCost(kicker), text: kicker };
    spell(cardDef, {
      ...makeMode(
        rowOf(cardDef, 'indestructible'),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            eot(permanent, { kws: ['indestructible'] });
          }
        }),
      ),
      slots: 'candidates',
    });
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      !choice.kicked && choice.targets.filter(Boolean).length !== 1
        ? 'Unless it is kicked, it takes exactly one target creature you control.'
        : null;
  });
  // Replacements: twice as many tokens created under its controller's control, and twice as many counters put by
  // an effect (not to pay a cost) on a permanent its controller controls.
  defineCard('Doubling Season', cardDef => {
    moreTokens(cardDef, 2);
    hooks(cardDef).counters = (_game, source, permanent, _kind, n, cost) =>
      permanent.ctrl === source.ctrl && !cost ? n * 2 : n;
  });
  defineCard('Witness Protection', cardDef => blankAura(cardDef, rowOf(cardDef, 'loses all abilities')));
  defineCard('Eaten by Piranhas', cardDef => blankAura(cardDef, rowOf(cardDef, 'loses all abilities')));

  // ------------------------------------------------------------------ damage that names its source

  defineCard('Predator Ooze', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(rest(rowOf(cardDef, 'dealt damage by')), [], { op: 'counters', n: 1, t: 'self' }),
      // `hurtBy` lists what dealt the creature damage this turn, by id, and is cleared at cleanup.
      { when: (_game, ooze, event) => event.perm !== ooze && !!event.perm.hurtBy?.includes(ooze.id) },
    ),
  );
  defineCard('Gratuitous Violence', cardDef => {
    hooks(cardDef).damage = (game, source, hit) =>
      hit.ctrl === source.ctrl && game.byCreature(hit) ? hit.n * 2 : hit.n;
  });
}

export const fdn: SetPlugin = {
  code: 'fdn',
  name: 'Foundations',
  requires: ['standard'],
  data: false,
  mechanics: [crew],
  cards: finishCards,
};
