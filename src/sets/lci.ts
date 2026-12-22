// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, Boost, CardDef, Effect, Mode } from '../cards.ts';
import { blank, CARDS, craft, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { crew, crewedBy, withCrew } from '../mechanics/crew.ts';
import { giveRebound, givesRebound, rebound } from '../mechanics/rebound.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  bearerAttacks,
  blankWhile,
  boost,
  both,
  type Ctx,
  combos,
  createNamed,
  creatures,
  defineCard,
  descendCount,
  descended,
  discardCost,
  divided,
  eitherCost,
  endOfTurn,
  eot,
  filterOf,
  flag,
  fn,
  type G,
  gearOf,
  graveyardTarget,
  hit,
  hooks,
  isLand,
  isPermanent,
  lookAtHand,
  makeMode,
  mine,
  moreTokens,
  namedToken,
  names,
  notChosen,
  noteAsEnters,
  OPP,
  onStack,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  spellMv,
  tapN,
  thisTurn,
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
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|Vehicle|token|permanent|spell)\b/gi, '~');
  // The line of a card's text that contains a snippet, so the wording comes from the downloaded data.
  const row = (cardDef: CardDef, has: string | RegExp = '') => {
    const found = clean(cardDef)
      .split('\n')
      .find(line => (typeof has === 'string' ? line.includes(has) : has.test(line)));
    if (found === undefined) {
      throw new Error(`${cardDef.name}: no line with ${has}`);
    }
    return found.replace(/^• /, '');
  };
  // What a line says after its trigger condition or its cost.
  const rest = (line: string) => line.slice(line.search(/, |: /) + 2);
  // What an activated ability does: the line after its whole cost, which may itself hold a comma.
  const said = (line: string) => line.slice(line.indexOf(': ') + 2);
  // The two halves of a line around a reflexive "When you do".
  const halves = (line: string) => line.split(/(?<=\.) (?=When you do)/);

  // ------------------------------------------------------------------ questions about the game

  const artOrCreature = (game: G, permanent: any) => game.isCreature(permanent) || game.hasType(permanent, 'artifact');
  const attacking = (game: G, permanent: any) => game.matches({ attacking: true }, permanent, permanent.ctrl);
  const isCave = (cardDef: CardDef) => cardDef.subtypes.includes('Cave');
  // Descend: the permanent cards in a player's graveyard.
  const sunk = (game: G, me: number) =>
    game.players[me].graveyard.filter((card: any) => isPermanent(def(card.name))).length;
  const caves = (game: G, me: number) =>
    mine(game, me, permanent => game.subtypes(permanent).includes('Cave')).length +
    game.players[me].graveyard.filter((card: any) => isCave(def(card.name))).length;
  const yourCreature = () => battlefield('creature you control');
  // Cost: tap n other untapped permanents you control that pass the test (the shared tapN may tap the source itself).
  const tapOthers = (n: number, what: string, test: (game: G, x: any) => boolean) => {
    const options = (game: G, permanent: any, me: number) =>
      mine(game, me, x => x !== permanent && !x.tapped && test(game, x));
    return {
      can: (game: G, permanent: any, me: number) => options(game, permanent, me).length >= n,
      pay: (game: G, permanent: any, me: number, _paid: any, next: () => void) =>
        game.pickPerms(
          me,
          `Choose ${n} ${what} you control to tap.`,
          options(game, permanent, me),
          n,
          n,
          (list: any[]) => {
            for (const x of list) {
              game.tap(x);
            }
            next();
          },
        ),
    };
  };
  // "Transform ~", which does nothing once the permanent has transformed since the ability was put on the stack.
  const TRANSFORM: Effect = { op: 'transform', t: 'self' };
  const transformSelf = (game: G, ctx: Ctx) => game.exec(TRANSFORM, ctx);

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
  // Scry: the player looks at the top cards and chooses which go to the bottom; the others stay on top.
  // ponytail: the cards keep their order on top and on the bottom; ask for an order if that ever matters.
  const scry = (game: G, me: number, n: number) => {
    const top = game.players[me].library.slice(0, n);
    game.bump(me, 'scried');
    game.emit('scry', { player: me });
    game.pickCards(
      me,
      `Scry ${n}: you see ${names(top)}. Choose the cards to put on the bottom of your library.`,
      top,
      0,
      top.length,
      (cards: any[]) => {
        for (const card of cards) {
          game.move(card, 'bottom');
        }
      },
    );
  };
  const scryFx = (n: number) => fn((game, ctx) => scry(game, ctx.ctrl, n));
  const millCards = (game: G, me: number, n: number) => {
    // Through the engine, so the `mill` hooks of permanents and rules see it.
    const cards = game.mill(me, n);
    game.event(`${game.players[me].name} mills ${names(cards)}.`);
  };
  const mayMill = (n: number) =>
    fn((game, ctx) => game.may(ctx.ctrl, `Mill ${n} cards?`, () => millCards(game, ctx.ctrl, n)));
  // Looks at the top n cards and takes `keep` of them (or up to that many passing a test, when one is given);
  // the others go to the graveyard, or to the bottom of the library in a random order.
  const lookTake = (
    game: G,
    me: number,
    n: number,
    others: 'graveyard' | 'bottom',
    options: { keep?: number; test?: (cardDef: CardDef) => boolean; to?: 'hand' | 'top' } = {},
  ) => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    const keep = options.keep ?? 1;
    const dest = options.to ?? 'hand';
    if (!top.length) {
      return;
    }
    game.pickCards(
      me,
      `You look at ${names(top)}. Choose ${options.test || dest === 'top' ? 'up to ' : ''}${keep} to put ${dest === 'top' ? 'back on top of your library' : 'into your hand'}; the rest go ${others === 'bottom' ? 'on the bottom of your library in a random order' : 'into your graveyard'}.`,
      options.test ? top.filter((card: any) => options.test!(def(card.name))) : top,
      options.test || dest === 'top' ? 0 : keep,
      keep,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          if (options.test) {
            game.event(`${player.name} reveals ${card.name}.`);
          }
          if (dest === 'top') {
            player.library.unshift(card);
          } else {
            player.hand.push(card);
          }
        }
        if (others === 'bottom') {
          game.bottomRandom(me, top);
        } else {
          for (const gone of top) {
            game.bury(gone);
          }
        }
      },
    );
  };
  // Explore, for a creature that may have left the battlefield since: its controller still reveals the card.
  const explore = (game: G, permanent: any, me: number) => {
    if (permanent) {
      game.explore(permanent);
      return;
    }
    const player = game.players[me];
    const card = player.library[0];
    if (!card) {
      return;
    }
    game.event(`${player.name} reveals ${card.name} for an explore.`);
    if (isLand(def(card.name))) {
      player.hand.push(player.library.shift());
      return;
    }
    game.may(me, `Explore: put ${card.name} into your graveyard? Otherwise it stays on top of your library.`, () => {
      if (player.library[0] === card) {
        game.bury(player.library.shift());
      }
    });
  };
  const exploreSelf = fn((game, ctx) => explore(game, game.perm(ctx.source), ctx.ctrl));
  // "Target creature you control explores": nothing happens when the target is gone.
  const exploreTarget = fn((game, ctx) => {
    const permanent = game.perm(ctx.targets[0]);
    if (permanent) {
      game.explore(permanent);
    }
  });
  // The Map token; its wording is read from a card that prints it as reminder text.
  const mapText = def('Spyglass Siren').text.match(/"([^"]+)"/)![1];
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
        modes: [makeMode(mapText, [yourCreature()], exploreTarget)],
      },
    ],
  });
  const mapFx = (n = 1) =>
    fn((game, ctx) => {
      for (let i = 0; i < n; i += 1) {
        createNamed(game, ctx.ctrl, 'Map');
      }
    });
  // Discover N (CR 701.57): exile from the top until a nonland card with mana value N or less; cast it free or
  // take it; the other exiled cards go to the bottom in a random order.
  const discover = (game: G, me: number, n: number, then: (card?: any) => void = () => {}) => {
    const player = game.players[me];
    const { hit: found, rest: others } = game.digUntil(me, (cardDef: CardDef) => !isLand(cardDef) && cardDef.mv <= n);
    const [card] = found;
    game.event(`${player.name} discovers ${n}, exiling ${names([...others, ...found])}.`);
    game.emit('discover', { player: me, n });
    if (!card) {
      game.bottomRandom(me, others);
      then();
      return;
    }
    player.exile.push(card);
    const keep = () => {
      game.move(card, 'hand');
      game.bottomRandom(me, others);
      then(card);
    };
    game.may(
      me,
      `Discover: cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
      () => {
        game.castFree(me, card, { otherwise: () => game.move(card, 'hand') });
        game.bottomRandom(me, others);
        then(card);
      },
      keep,
    );
  };
  const discoverFx = (n: number) => fn((game, ctx) => discover(game, ctx.ctrl, n));
  // An "enters" trigger made of one hand-written effect, shown with the card's own line.
  const enters = (cardDef: CardDef, has: string, ...effects: any[]) =>
    trig(cardDef, 'etb', makeMode(row(cardDef, has), [], ...effects));
  // A static effect on the permanent itself that holds while a condition does.
  const selfBoost = (cardDef: CardDef, test: (game: G, source: any) => boolean, gain: any) =>
    boost(cardDef, (game, source, permanent) => permanent === source && test(game, source) && gain);
  // A mana ability whose mana is only for artifact spells and abilities of artifact sources.
  const artifactMana = (cardDef: CardDef) =>
    cardDef.mana.push({ colors: [row(cardDef, 'Spend this mana').match(/Add \{(.)\}/)![1]], only: 'artifact' });
  // A cost of mana plus the sacrifice of another permanent. The sacrifice is chosen first, from the permanents the
  // mana can be paid without, so a Treasure spent on the mana is never also the thing to sacrifice.
  const sacAndPay = (mana: string, what: string, test: (game: G, x: any) => boolean) => {
    const cost = parseCost(mana);
    const tag = (game: G, permanent: any) => (game.hasType(permanent, 'artifact') ? 'artifact' : undefined);
    const options = (game: G, permanent: any, me: number) =>
      mine(
        game,
        me,
        x =>
          x !== permanent &&
          test(game, x) &&
          game.canSacrifice(x) &&
          !!game.plan(me, cost, 0, [permanent.id, x.id], tag(game, permanent)),
      );
    return {
      can: (game: G, permanent: any, me: number) => options(game, permanent, me).length > 0,
      pay: (game: G, permanent: any, me: number, paid: any, next: () => void) =>
        game.pickPerms(me, `Choose ${what} to sacrifice.`, options(game, permanent, me), 1, 1, ([x]: any[]) => {
          paid.subtypes = game.subtypes(x);
          game.leave(x, 'graveyard');
          game.pay(me, game.plan(me, cost, 0, [permanent.id], tag(game, permanent)));
          next();
        }),
    };
  };

  // ------------------------------------------------------------------ white

  defineCard('Adaptive Gemguard', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { extra: tapN(2, 'artifacts and/or creatures', artOrCreature) },
      scripted('Put a +1/+1 counter on ~.'),
      { sorcery: true },
    ),
  );
  defineCard('Attentive Sunscribe', cardDef => trig(cardDef, 'tapped', makeMode(clean(cardDef), [], scryFx(1))));
  defineCard('Dusk Rose Reliquary', cardDef => {
    cardDef.addSac = filterOf('artifact or creature');
  });
  defineCard('Get Lost', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        scripted(clean(cardDef).split(/(?<=\.) /)[0]).targets,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { ctrl } = permanent;
          game.destroy(permanent);
          // "Two Map tokens" is one event, so a token replacement sees both at once.
          game.createTokens(ctrl, [{ name: 'Map', n: 2 }]);
        }),
      ),
    ),
  );
  defineCard('Glorifier of Suffering', cardDef => {
    const [first, second] = halves(clean(cardDef));
    enters(
      cardDef,
      'enters',
      fn((game, ctx) =>
        game.pickPerms(
          ctx.ctrl,
          first,
          mine(game, ctx.ctrl, x => x.id !== ctx.source && artOrCreature(game, x) && game.canSacrifice(x)),
          0,
          1,
          ([x]: any[]) => {
            if (!x || !game.sacrifice(x)) {
              return;
            }
            reflex(
              game,
              ctx,
              makeMode(
                second,
                // "Up to two target creatures": two different ones (CR 115.3).
                anyNumber(battlefield('creature'), 2),
                fn((later, inner) => {
                  for (const id of inner.targets) {
                    const permanent = id && later.perm(id);
                    if (permanent) {
                      later.putCounters(permanent, '+1/+1', 1);
                    }
                  }
                }),
              ),
            );
          },
        ),
      ),
    );
  });
  for (const name of ["Kinjalli's Dawnrunner", 'River Herald Scout']) {
    defineCard(name, cardDef => enters(cardDef, 'explores', exploreSelf));
  }
  defineCard("Miner's Guidewing", cardDef =>
    trig(cardDef, 'dies', makeMode(row(cardDef, 'dies'), [yourCreature()], exploreTarget)),
  );
  defineCard('Oltec Archaeologists', cardDef =>
    trig(cardDef, 'etb', [scripted(row(cardDef, 'Return')), makeMode(row(cardDef, 'Scry'), [], scryFx(3))]),
  );
  defineCard('Oteclan Levitator', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [
          pickOf(
            'an attacking creature without flying',
            (game, permanent) =>
              game.isCreature(permanent) && attacking(game, permanent) && !game.kws(permanent).has('flying'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['flying'] });
          }
        }),
      ),
    ),
  );
  defineCard('Oteclan Landmark // Oteclan Levitator', cardDef => enters(cardDef, 'enters', scryFx(2)));
  defineCard('Quicksand Whirlpool', cardDef => {
    hooks(cardDef).less = (game, _me, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
  });
  defineCard('Resplendent Angel', cardDef => {
    const gained = (game: G, source: any) => (game.players[source.ctrl].stats.lifeGained ?? 0) >= 5;
    const line = row(cardDef, 'end step');
    const token = scripted(`C${line.slice(line.indexOf('create') + 1)}`).effects;
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        line,
        [],
        fn((game, ctx) => gained(game, ctx) && game.run(token, ctx)),
      ),
      { when: gained },
    );
    ability(
      cardDef,
      row(cardDef, 'Until end of turn'),
      { mana: '{3}{W}{W}{W}' },
      makeMode(
        rest(row(cardDef, 'Until end of turn')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { p: 2, t: 2, kws: ['lifelink'] });
          }
        }),
      ),
    );
  });
  defineCard('Sanguine Evangelist', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        'Battle cry',
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield) {
            if (permanent.id !== ctx.source && attacking(game, permanent)) {
              eot(permanent, { p: 1 });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Bladewheel Chariot', cardDef => {
    withCrew(cardDef, 1);
    ability(
      cardDef,
      row(cardDef, 'Tap two'),
      { extra: tapOthers(2, 'other untapped artifacts', (game, x) => game.hasType(x, 'artifact')) },
      makeMode(
        rest(row(cardDef, 'Tap two')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { add: ['creature'] });
          }
        }),
      ),
    );
  });
  defineCard('Spring-Loaded Sawblades // Bladewheel Chariot', () => {});
  defineCard('Vanguard of the Rose', cardDef =>
    ability(
      cardDef,
      cardDef.text,
      { extra: sacAndPay('{1}', 'another creature or artifact', artOrCreature) },
      makeMode(
        rest(clean(cardDef)),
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
    ),
  );
  defineCard('Warden of the Inner Sky', cardDef => {
    selfBoost(
      cardDef,
      (_game, source) => Object.values(source.counters).reduce((sum: number, n: any) => sum + n, 0) >= 3,
      { kws: ['flying', 'vigilance'] },
    );
    ability(
      cardDef,
      row(cardDef, 'Tap three'),
      { extra: tapN(3, 'artifacts and/or creatures', artOrCreature) },
      makeMode(rest(row(cardDef, 'Tap three')), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }, scryFx(1)),
      { sorcery: true },
    );
  });

  // ------------------------------------------------------------------ blue

  defineCard('Brackish Blunder', cardDef =>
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
          const wasTapped = permanent.tapped;
          game.leave(permanent, 'hand');
          if (wasTapped) {
            createNamed(game, ctx.ctrl, 'Map');
          }
        }),
      ),
    ),
  );
  defineCard('Confounding Riddle', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Look at'),
        [],
        fn((game, ctx) => lookTake(game, ctx.ctrl, 4, 'graveyard')),
      ),
      scripted(row(cardDef, 'Counter')),
    ),
  );
  defineCard('Council of Echoes', cardDef => {
    const deep = (game: G, source: any) => sunk(game, source.ctrl) >= 4;
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Descend'),
        [
          {
            ...battlefield('nonland permanent', { optional: true }),
            filter: { ...filterOf('nonland permanent'), other: true },
          },
        ],
        fn((game, ctx) => deep(game, ctx) && game.exec({ op: 'bounce', t: 0 }, ctx)),
      ),
      { when: (game, source, event) => event.perm === source && deep(game, source) },
    );
  });
  defineCard('Didact Echo', cardDef =>
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) >= 4, { kws: ['flying'] }),
  );
  defineCard('Frilled Cave-Wurm', cardDef =>
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) >= 4, { p: 2 }),
  );
  defineCard('Hurl into History', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'stack', filter: filterOf('artifact or creature') }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          const value = spellMv(item, game.spellDef(item));
          game.exec({ op: 'counter', t: 0 }, ctx);
          discover(game, ctx.ctrl, value);
        }),
      ),
    ),
  );
  defineCard('Iceberg Titan', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [battlefield('artifact or creature')],
        fn((game, ctx) => {
          if (!game.perm(ctx.targets[0])) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `${ctx.name}: tap or untap ${game.label(game.perm(ctx.targets[0]))}?`,
            [
              { id: 'tap', label: 'Tap it' },
              { id: 'untap', label: 'Untap it' },
              { id: 'none', label: 'Neither' },
            ],
            1,
            1,
            ([id]: string[]) => id !== 'none' && game.exec({ op: id, t: 0 }, ctx),
          );
        }),
      ),
    ),
  );
  defineCard('Inverted Iceberg // Iceberg Titan', () => {});
  defineCard('Guidestone Compass', cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { mana: '{1}', tap: true },
      makeMode(clean(cardDef).slice(clean(cardDef).indexOf(': ') + 2), [yourCreature()], exploreTarget),
      { sorcery: true },
    ),
  );
  defineCard('Lodestone Needle // Guidestone Compass', () => {});
  defineCard('Malcolm, Alluring Scoundrel', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const player = game.players[ctx.ctrl];
          if (source) {
            game.putCounters(source, 'chorus', 1);
          }
          game.draw(ctx.ctrl, 1);
          game.pickCards(ctx.ctrl, 'Discard a card.', player.hand, 1, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.discardCards(ctx.ctrl, [card]);
            // CR 608.2h: a Malcolm that has left is counted as it last existed, which the event's object still is.
            const live = game.perm(ctx.source) ?? ctx.ev.perm;
            if ((live.counters.chorus ?? 0) < 4 || !player.graveyard.includes(card)) {
              return;
            }
            if (isLand(def(card.name))) {
              return;
            }
            game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () => game.castFree(ctx.ctrl, card));
          });
        }),
      ),
      { when: (_game, source, event) => event.perm === source && typeof event.player === 'number' },
    ),
  );
  defineCard('Oaken Siren', artifactMana);
  defineCard('Orazca Puzzle-Door', cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { mana: '{1}', tap: true, sac: true },
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => lookTake(game, ctx.ctrl, 2, 'graveyard')),
      ),
    ),
  );
  defineCard('Out of Air', cardDef => {
    hooks(cardDef).less = (game, _me, targets) => {
      const item = game.stack.find((entry: any) => entry.id === targets[0]);
      return item?.kind === 'spell' && game.spellDef(item).types.includes('creature') ? 2 : 0;
    };
  });
  defineCard('Pirate Hat', cardDef =>
    ability(
      cardDef,
      row(cardDef, 'Equip Pirate'),
      { mana: '{1}' },
      makeMode(
        row(cardDef, 'Equip Pirate'),
        [
          pickOf(
            'a Pirate creature you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.subtypes(permanent).includes('Pirate'),
          ),
        ],
        { op: 'attach', t: 0 },
      ),
      { sorcery: true },
    ),
  );
  defineCard("Relic's Roar", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('artifact or creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { subs: ['Dinosaur'], add: ['artifact', 'creature'], base: [4, 3] });
          }
        }),
      ),
    ),
  );
  defineCard('Sage of Days', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => lookTake(game, ctx.ctrl, 3, 'graveyard', { to: 'top' })),
    ),
  );
  defineCard('Sinuous Benthisaur', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => lookTake(game, ctx.ctrl, caves(game, ctx.ctrl), 'bottom', { keep: 2 })),
    ),
  );
  defineCard('Song of Stupefaction', cardDef => {
    enters(cardDef, 'enters', mayMill(2));
    boost(cardDef, (game, source, permanent) => permanent.id === source.attached && { p: -sunk(game, source.ctrl) });
  });
  for (const name of ['Spyglass Siren', 'Waterwind Scout']) {
    defineCard(name, cardDef => enters(cardDef, 'enters', mapFx()));
  }
  defineCard('Staunch Crewmate', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) =>
        lookTake(game, ctx.ctrl, 4, 'bottom', {
          test: found => found.types.includes('artifact') || found.subtypes.includes('Pirate'),
        }),
      ),
    ),
  );
  defineCard('Unlucky Drop', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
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
            ([id]: string[]) => game.here(permanent) && game.leave(permanent, id),
          );
        }),
      ),
    ),
  );
  defineCard('Watertight Gondola', cardDef => {
    withCrew(cardDef, 1);
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) >= 8, { kws: ["can't be blocked"] });
  });
  defineCard('Waterlogged Hulk // Watertight Gondola', () => {});
  defineCard('Waylaying Pirates', cardDef => {
    const armed = (game: G, source: any) => mine(game, source.ctrl, x => game.hasType(x, 'artifact')).length > 0;
    const line = row(cardDef, 'enters');
    const mode = scripted(`T${line.slice(line.indexOf('tap target') + 1)}`);
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        mode.targets,
        fn((game, ctx) => armed(game, ctx) && game.run(mode.effects, ctx)),
      ),
      { when: (game, source, event) => event.perm === source && armed(game, source) },
    );
  });
  defineCard('Zoetic Glyph', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && { subs: ['Golem'], add: ['creature'], base: [5, 4] as [number, number] },
    );
    trig(cardDef, 'leaves', makeMode(row(cardDef, 'graveyard'), [], discoverFx(3)), {
      when: (_game, source, event) => event.perm === source && event.to === 'graveyard',
    });
  });

  // ------------------------------------------------------------------ black

  const creatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  // Returns a card from a graveyard to the battlefield, if it is still there.
  const reanimate = (game: G, id: string | null | undefined, ctrl: number, extra: any = {}) => {
    const card = game.gyCard(id);
    return card && game.take(card) ? game.enter(card, ctrl, extra) : undefined;
  };
  // Each player chooses n creatures of theirs, the active player first, and then all of them are sacrificed.
  const eachSacrifices = (game: G, n: number) => {
    const chosen: any[] = [];
    const ask = (order: number[]) => {
      const [who, ...later] = order;
      if (who === undefined) {
        game.sacrificeAll(chosen.filter(permanent => game.here(permanent)));
        return;
      }
      game.pickPerms(
        who,
        `Choose ${n} creature(s) to sacrifice.`,
        mine(game, who, x => game.isCreature(x) && game.canSacrifice(x)),
        n,
        n,
        (list: any[]) => {
          chosen.push(...list);
          ask(later);
        },
      );
    };
    ask([game.active, 1 - game.active]);
  };
  const allCreatures = (game: G) => game.battlefield.filter((permanent: any) => game.isCreature(permanent));
  const fungus = () => tokenName('Fungus', 1, 1, ['B'], ['Fungus'], false, ["can't block"]);

  defineCard('Abyssal Gorestalker', cardDef =>
    enters(
      cardDef,
      'enters',
      fn(game => eachSacrifices(game, 2)),
    ),
  );
  defineCard('Another Chance', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const raise = () =>
            game.pickCards(
              ctx.ctrl,
              'Return up to two creature cards from your graveyard to your hand.',
              player.graveyard.filter((card: any) => creatureCard(def(card.name))),
              0,
              2,
              (cards: any[]) => {
                for (const card of cards) {
                  game.move(card, 'hand');
                }
              },
            );
          game.may(
            ctx.ctrl,
            'Mill two cards?',
            () => {
              millCards(game, ctx.ctrl, 2);
              raise();
            },
            raise,
          );
        }),
      ),
    ),
  );
  defineCard('Bloodthorn Flail', cardDef => {
    cardDef.equip = parseCost('{3}');
    // "Equipped creature ..." also contains "Equip", so the equip line is the one that starts with the word.
    const line = row(cardDef, /^Equip\b/);
    ability(
      cardDef,
      line,
      {
        extra: {
          can: (game: G, _permanent: any, me: number) => game.players[me].hand.length > 0,
          pay: (game: G, _permanent: any, me: number, _paid: any, next: () => void) =>
            game.pickCards(me, 'Discard a card.', game.players[me].hand, 1, 1, (cards: any[]) => {
              game.discardCards(me, cards);
              next();
            }),
        },
      },
      makeMode(line, [yourCreature()], { op: 'attach', t: 0 }),
      { sorcery: true },
    );
  });
  defineCard('Bringer of the Last Gift', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const gone = new Set<string>(
            game
              .sacrificeAll(allCreatures(game).filter((permanent: any) => permanent.id !== ctx.source))
              .map((permanent: any) => permanent.card.id),
          );
          const back = [game.active, 1 - game.active].flatMap(who =>
            game.players[who].graveyard
              .filter((card: any) => creatureCard(def(card.name)) && !gone.has(card.id))
              .map((card: any) => ({ card, ctrl: who })),
          );
          game.enterAll(back.filter(({ card }) => game.take(card)));
        }),
      ),
      { when: (_game, source, event) => event.perm === source && !!source.cast },
    ),
  );
  defineCard('Chupacabra Echo', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        clean(cardDef),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const amount = sunk(game, ctx.ctrl);
          if (permanent) {
            eot(permanent, { p: -amount, t: -amount });
          }
        }),
      ),
    ),
  );
  defineCard('Deathcap Marionette', cardDef => enters(cardDef, 'enters', mayMill(2)));
  defineCard('Deep-Cavern Bat', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) =>
          lookAtHand(game, ctx.ctrl, (cards: any[]) => {
            const source = game.perm(ctx.source);
            // Once the Bat is gone the exile would end at once, so nothing is exiled.
            if (!source) {
              return;
            }
            game.pickCards(
              ctx.ctrl,
              'You may exile a nonland card from that hand until this creature leaves the battlefield.',
              cards.filter((card: any) => !isLand(def(card.name))),
              0,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.move(card, 'exile');
                const exiled = game.ref(card);
                (source.onLeave ??= []).push(() => {
                  if (game.same(exiled)) {
                    game.move(card, 'hand');
                  }
                });
              },
            );
          }),
        ),
      ),
    ),
  );
  defineCard('Defossilize', cardDef => {
    const again = fn((game, ctx) => {
      const permanent = game.perm(ctx.raised);
      if (ctx.raised) {
        explore(game, permanent, ctx.ctrl);
      }
    });
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [graveyardTarget('a creature card in your graveyard', creatureCard)],
        fn((game, ctx) => {
          // It is known once it has entered, which is after the answer when it asks something as it enters.
          const afterEntering = (entered: any) => {
            ctx.raised = entered.id;
          };
          reanimate(game, ctx.targets[0], ctx.ctrl, { afterEntering });
        }),
        again,
        again,
      ),
    );
  });
  defineCard('Echo of Dusk', cardDef =>
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) >= 4, { p: 1, t: 1, kws: ['lifelink'] }),
  );
  defineCard('Fanatical Offering', cardDef => {
    cardDef.addSac = filterOf('artifact or creature');
    spell(cardDef, makeMode(row(cardDef, 'Draw'), [], { op: 'draw', n: 2 }, mapFx()));
  });
  defineCard('Fungal Fortitude', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          // CR 400.7: only the card it became in the graveyard, not the same card back there later (a token has none).
          const { ref } = ctx.ev;
          if (ref?.zone === 'graveyard' && game.same(ref) && game.take(ref.card)) {
            game.enter(ref.card, ref.card.owner, { tapped: true });
          }
        }),
      ),
      { when: (_game, source, event) => event.perm.id === source.attached },
    ),
  );
  defineCard('Gargantuan Leech', cardDef => {
    hooks(cardDef).less = (game, me) => caves(game, me);
  });
  defineCard('Greedy Freebooter', cardDef =>
    trig(cardDef, 'dies', makeMode(clean(cardDef), [], scryFx(1), { op: 'token', n: 1, token: 'Treasure' })),
  );
  defineCard('Join the Dead', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const amount = sunk(game, ctx.ctrl) >= 4 ? -10 : -5;
          if (permanent) {
            eot(permanent, { p: amount, t: amount });
          }
        }),
      ),
    ),
  );
  defineCard('Mephitic Draught', cardDef => {
    const mode = makeMode(clean(cardDef), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 });
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'leaves', mode, {
      when: (_game, source, event) => event.perm === source && event.to === 'graveyard',
    });
  });
  defineCard('Preacher of the Schism', cardDef => {
    const life = (game: G, who: number) => game.players[who].life;
    const atPlayer = (game: G, source: any) =>
      game.combat?.attackers.some((attack: any) => attack.id === source.id && !attack.target);
    const token = row(cardDef, 'create');
    trig(
      cardDef,
      'attacks',
      { ...scripted(`C${token.slice(token.indexOf('create') + 1)}`), text: token },
      {
        when: (game, source, event) =>
          event.perm === source && atPlayer(game, source) && life(game, 1 - source.ctrl) >= life(game, source.ctrl),
      },
    );
    trig(
      cardDef,
      'attacks',
      makeMode(row(cardDef, 'while you have'), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
      {
        when: (game, source, event) => event.perm === source && life(game, source.ctrl) >= life(game, 1 - source.ctrl),
      },
    );
  });
  defineCard('Primordial Gnawer', cardDef => trig(cardDef, 'dies', makeMode(clean(cardDef), [], discoverFx(3))));
  defineCard("Queen's Bay Paladin", cardDef => {
    const mode = makeMode(
      clean(cardDef),
      [graveyardTarget('a Vampire card in your graveyard', found => found.subtypes.includes('Vampire'), true, true)],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card) {
          return;
        }
        // The life is lost even while the card waits on an "as this enters" question (reanimate returns nothing then).
        reanimate(game, card.id, ctx.ctrl, { counters: { finality: 1 } });
        game.life(ctx.ctrl, -def(card.name).mv);
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Ray of Ruin', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          pickOf(
            'a creature, Vehicle, or nonbasic land',
            (game, permanent) =>
              game.isCreature(permanent) ||
              game.subtypes(permanent).includes('Vehicle') ||
              (game.hasType(permanent, 'land') && !game.defOf(permanent).basic),
          ),
        ],
        { op: 'exile', t: 0 },
        scryFx(1),
      ),
    ),
  );
  defineCard('Skullcap Snail', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        clean(cardDef),
        [OPP],
        fn((game, ctx) => {
          const who = 1 - ctx.ctrl;
          game.pickCards(who, 'Exile a card from your hand.', game.players[who].hand, 1, 1, (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'exile');
            }
          });
        }),
      ),
    ),
  );
  defineCard('Soulcoil Viper', cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { mana: '{B}', tap: true, sac: true },
      makeMode(
        after(clean(cardDef)),
        [graveyardTarget('a creature card in your graveyard', creatureCard)],
        fn((game, ctx) => {
          reanimate(game, ctx.targets[0], ctx.ctrl, { counters: { finality: 1 } });
        }),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Starving Revenant', cardDef => {
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.slice(0, 2);
        game.pickCards(
          ctx.ctrl,
          `Surveil 2: you see ${names(top)}. Choose the cards to put into your graveyard; the others stay on top.`,
          top,
          0,
          top.length,
          (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'graveyard');
            }
            // As the engine's surveil: it counts for "whenever you scry or surveil" and the cards put away.
            game.bump(ctx.ctrl, 'milled', cards.length);
            game.event(`${player.name} surveils 2 and puts ${cards.length} card(s) into the graveyard.`);
            game.bump(ctx.ctrl, 'scried');
            game.emit('scry', { player: ctx.ctrl });
            for (let i = cards.length; i < top.length; i += 1) {
              game.draw(ctx.ctrl, 1);
              game.life(ctx.ctrl, -3);
            }
          },
        );
      }),
    );
    const deep = (game: G, source: any) => sunk(game, source.ctrl) >= 8;
    trig(
      cardDef,
      'draw',
      makeMode(
        row(cardDef, 'Descend'),
        [OPP],
        fn((game, ctx) => {
          if (!deep(game, ctx)) {
            return;
          }
          game.life(1 - ctx.ctrl, -1);
          game.life(ctx.ctrl, 1);
        }),
      ),
      { when: (game, source, event) => event.player === source.ctrl && deep(game, source) },
    );
  });
  defineCard('Stinging Cave Crawler', cardDef => {
    const deep = (game: G, source: any) => sunk(game, source.ctrl) >= 4;
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Descend'),
        [],
        fn((game, ctx) => {
          if (!deep(game, ctx)) {
            return;
          }
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, -1);
        }),
      ),
      { when: (game, source, event) => event.perm === source && deep(game, source) },
    );
  });
  defineCard('Synapse Necromage', cardDef =>
    trig(cardDef, 'dies', makeMode(clean(cardDef), [], { op: 'token', n: 2, token: fungus() })),
  );
  defineCard('Terror Tide', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const amount = sunk(game, ctx.ctrl);
          for (const permanent of allCreatures(game)) {
            eot(permanent, { p: -amount, t: -amount });
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ red

  const dinosaur = (game: G, permanent: any) => game.subtypes(permanent).includes('Dinosaur');
  const artifacts = (game: G, me: number) => mine(game, me, x => game.hasType(x, 'artifact')).length;
  const raptor = () => tokenName('Dinosaur', 3, 1, ['R'], ['Dinosaur'], false, []);
  // Exiles the top n cards of a library; their owner may play them through the turn numbered `until`.
  const exileToPlay = (game: G, me: number, n: number, until: number) => {
    const player = game.players[me];
    const cards = player.library.splice(0, n);
    player.exile.push(...cards);
    game.event(`${player.name} exiles ${names(cards)} and may play them.`);
    for (const card of cards) {
      game.grant(card, { by: me, zone: 'exile', until });
    }
    return cards;
  };
  const selfPump = (cardDef: CardDef, on: string, has: string, test: (game: G, source: any) => boolean, gain: any) =>
    trig(
      cardDef,
      on,
      makeMode(
        row(cardDef, has),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, gain);
          }
        }),
      ),
      { when: (game, source, event) => event.perm === source && test(game, source) },
    );

  defineCard('Belligerent Yearling', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          const power = game.power(ctx.ev.perm);
          game.may(ctx.ctrl, `Have ${game.label(source)}'s base power become ${power} until end of turn?`, () =>
            eot(source, { base: [power, game.basePT(source)[1]] }),
          );
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm !== source && event.perm.ctrl === source.ctrl && dinosaur(game, event.perm),
      },
    ),
  );
  defineCard('Bonehoard Dracosaur', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const cards = exileToPlay(game, ctx.ctrl, 2, game.turn);
          if (cards.some((card: any) => isLand(def(card.name)))) {
            game.exec({ op: 'token', n: 1, token: raptor() }, ctx);
          }
          if (cards.some((card: any) => !isLand(def(card.name)))) {
            createNamed(game, ctx.ctrl, 'Treasure');
          }
        }),
      ),
    ),
  );
  defineCard('Brazen Blademaster', cardDef =>
    selfPump(cardDef, 'attacks', 'attacks', (game, source) => artifacts(game, source.ctrl) >= 2, { p: 2, t: 1 }),
  );
  defineCard('Burning Sun Cavalry', cardDef => {
    const ridden = (game: G, source: any) => mine(game, source.ctrl, x => dinosaur(game, x)).length > 0;
    selfPump(cardDef, 'attacks', 'attacks', ridden, { p: 1, t: 1 });
    selfPump(cardDef, 'blocks', 'attacks', ridden, { p: 1, t: 1 });
  });
  defineCard('Calamitous Cave-In', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const amount = caves(game, ctx.ctrl);
          const hurt = game.battlefield.filter((x: any) => game.isCreature(x) || game.hasType(x, 'planeswalker'));
          for (const permanent of hurt) {
            game.damagePerm(permanent, amount, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard("Curator of Sun's Creation", cardDef =>
    trig(
      cardDef,
      'discover',
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => discover(game, ctx.ctrl, ctx.ev.n)),
      ),
      { once: true },
    ),
  );
  defineCard('Daring Discovery', cardDef => {
    const anyCreature = () => battlefield('creature', { optional: true });
    hooks(cardDef).check = (_game, _me, choice) => {
      const chosen = choice.targets.filter(Boolean);
      return new Set(chosen).size === chosen.length ? null : 'Each target must be different.';
    };
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [anyCreature(), anyCreature(), anyCreature()],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              eot(permanent, { kws: ["can't block"] });
            }
          }
        }),
        discoverFx(4),
      ),
    );
  });
  defineCard("Etali's Favor", cardDef => enters(cardDef, 'enters', discoverFx(3)));
  defineCard('Geological Appraiser', cardDef =>
    trig(cardDef, 'etb', makeMode(clean(cardDef), [], discoverFx(3)), {
      when: (_game, source, event) => event.perm === source && !!source.cast,
    }),
  );
  defineCard('Goblin Tomb Raider', cardDef =>
    selfBoost(cardDef, (game, source) => artifacts(game, source.ctrl) > 0, { p: 1, kws: ['haste'] }),
  );
  defineCard('Goldfury Strider', cardDef =>
    ability(
      cardDef,
      row(cardDef, 'Tap two'),
      { extra: tapN(2, 'artifacts and/or creatures', artOrCreature) },
      scripted('Target creature gets +2/+0 until end of turn.'),
      { sorcery: true },
    ),
  );
  defineCard('Hit the Mother Lode', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          discover(game, ctx.ctrl, 10, card => {
            // One event makes all of them (CR 111.2).
            if (card) {
              game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: 10 - def(card.name).mv, tapped: true }]);
            }
          }),
        ),
      ),
    ),
  );
  defineCard('Poetic Ingenuity', cardDef => {
    const herd = (game: G, me: number) => mine(game, me, x => dinosaur(game, x) && attacking(game, x)).length;
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'attack'),
        [],
        fn((game, ctx) => game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: ctx.ev.herd }])),
      ),
      {
        // The number of Dinosaurs is fixed as the attack is declared.
        when: (game, source, event) => {
          if (event.player !== source.ctrl) {
            return false;
          }
          event.herd = herd(game, source.ctrl);
          return event.herd > 0;
        },
      },
    );
    trig(cardDef, 'cast', makeMode(row(cardDef, 'cast'), [], { op: 'token', n: 1, token: raptor() }), {
      once: true,
      when: (_game, source, event) => event.player === source.ctrl && event.d.types.includes('artifact'),
    });
  });
  defineCard('Rumbling Rockslide', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const lands = mine(game, ctx.ctrl, x => game.hasType(x, 'land')).length;
          if (permanent) {
            game.damagePerm(permanent, lands, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Scytheclaw Raptor', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        clean(cardDef).split('\n').pop()!,
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.player, 4, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
      { when: (game, _source, event) => event.player !== game.active },
    ),
  );
  defineCard('Sunshot Militia', cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { extra: tapN(2, 'artifacts and/or creatures', artOrCreature) },
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => game.damagePlayer(1 - ctx.ctrl, 1, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
      { sorcery: true },
    ),
  );
  defineCard('Tectonic Hazard', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          game.damagePlayer(1 - ctx.ctrl, 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
          for (const permanent of allCreatures(game)) {
            if (permanent.ctrl !== ctx.ctrl) {
              game.damagePerm(permanent, 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
            }
          }
        }),
      ),
    ),
  );
  defineCard('Triumphant Chomp', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const powers = mine(game, ctx.ctrl, x => game.isCreature(x) && dinosaur(game, x)).map((x: any) =>
            game.power(x),
          );
          if (permanent) {
            game.damagePerm(permanent, Math.max(2, ...powers), ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Trumpeting Carnosaur', cardDef => enters(cardDef, 'enters', discoverFx(5)));
  defineCard("Zoyowa's Justice", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          pickOf(
            'an artifact or creature with mana value 1 or greater',
            (game, permanent) => artOrCreature(game, permanent) && game.defOf(permanent).mv >= 1,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { owner } = permanent.card;
          const value = game.defOf(permanent).mv;
          game.leave(permanent, 'top');
          game.shuffle(game.players[owner].library);
          discover(game, owner, value);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  defineCard('Basking Capybara', cardDef =>
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) >= 4, { p: 3 }),
  );
  defineCard('Cavern Stomper', cardDef => {
    enters(cardDef, 'enters', scryFx(2));
    ability(
      cardDef,
      row(cardDef, "can't be blocked"),
      { mana: '{3}{G}' },
      makeMode(
        rest(row(cardDef, "can't be blocked")),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { kws: ['daunt'] });
          }
        }),
      ),
    );
  });
  defineCard('Cenote Scout', cardDef => enters(cardDef, 'explores', exploreSelf));
  defineCard('Coati Scavenger', cardDef => {
    const deep = (game: G, source: any) => sunk(game, source.ctrl) >= 4;
    trig(
      cardDef,
      'etb',
      makeMode(
        clean(cardDef),
        [graveyardTarget('a permanent card in your graveyard', isPermanent)],
        fn((game, ctx) => deep(game, ctx) && game.exec({ op: 'raise', t: 0 }, ctx)),
      ),
      { when: (game, source, event) => event.perm === source && deep(game, source) },
    );
  });
  defineCard('Earthshaker Dreadmaw', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) =>
        game.draw(ctx.ctrl, mine(game, ctx.ctrl, x => x.id !== ctx.source && dinosaur(game, x)).length),
      ),
    ),
  );
  defineCard("Explorer's Cache", cardDef => {
    trig(
      cardDef,
      'creatureDies',
      makeMode(row(cardDef, 'dies'), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }),
      {
        when: (_game, source, event) => event.perm.ctrl === source.ctrl && (event.perm.counters['+1/+1'] ?? 0) > 0,
      },
    );
    ability(
      cardDef,
      row(cardDef, 'Move'),
      { tap: true },
      makeMode(
        rest(row(cardDef, 'Move')),
        [battlefield('creature')],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          if (!source || !permanent || !(source.counters['+1/+1'] > 0)) {
            return;
          }
          source.counters['+1/+1'] -= 1;
          game.putCounters(permanent, '+1/+1', 1);
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Ghalta, Stampede Tyrant', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const options = player.hand.filter((card: any) => creatureCard(def(card.name)));
        game.pickCards(
          ctx.ctrl,
          'Put any number of creature cards from your hand onto the battlefield.',
          options,
          0,
          options.length,
          (cards: any[]) => {
            game.enterAll(cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })));
          },
        );
      }),
    ),
  );
  defineCard("Huatli's Final Strike", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [yourCreature(), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const victim = game.perm(ctx.targets[1]);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 1 });
          if (victim) {
            hit(game, permanent, victim, game.power(permanent));
          }
        }),
      ),
    ),
  );
  defineCard('In the Presence of Ages', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 4);
          game.event(`${player.name} reveals ${names(top)}.`);
          const take = (what: string, test: (found: CardDef) => boolean, then: () => void) =>
            game.pickCards(
              ctx.ctrl,
              `You may put a ${what} card from among the revealed cards into your hand.`,
              top.filter((card: any) => test(def(card.name))),
              0,
              1,
              (cards: any[]) => {
                for (const card of cards) {
                  top.splice(top.indexOf(card), 1);
                  player.hand.push(card);
                }
                then();
              },
            );
          take('creature', creatureCard, () =>
            take('land', isLand, () => {
              for (const gone of top) {
                game.bury(gone);
              }
            }),
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green, continued

  // A creature explores twice, the second time once the first is finished.
  const twice = [exploreTarget, exploreTarget];
  const landCard = (game: G, me: number, what: string, test: (found: CardDef) => boolean, tapped: boolean) =>
    search(game, me, what, test, (card: any) => game.enter(card, me, { tapped }));
  const basicOrCave = (found: CardDef) => (isLand(found) && found.basic) || isCave(found);

  defineCard('Jadelight Spelunker', cardDef =>
    enters(
      cardDef,
      'explores',
      // X is read from the permanent as it entered, so it still explores X times once it has left (CR 608.2h).
      fn((game, ctx) => game.run(Array(ctx.ev.perm?.cast?.x ?? 0).fill(exploreSelf), ctx)),
    ),
  );
  defineCard("Kaslem's Stonetree // Kaslem's Strider", cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 6);
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. You may put a land card from among them onto the battlefield tapped; the rest go on the bottom of your library in a random order.`,
          top.filter((card: any) => isLand(def(card.name))),
          0,
          1,
          (cards: any[]) => {
            for (const card of cards) {
              top.splice(top.indexOf(card), 1);
              game.enter(card, ctx.ctrl, { tapped: true });
            }
            game.bottomRandom(ctx.ctrl, top);
          },
        );
      }),
    ),
  );
  defineCard('Malamet Battle Glyph', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          yourCreature(),
          pickOf(
            "a creature you don't control",
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && permanent.used.entered === game.turn) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
        { op: 'fight', t: 0, t2: 1 },
      ),
    ),
  );
  defineCard('Malamet Scythe', cardDef =>
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [yourCreature()], { op: 'attach', t: 0 })),
  );
  defineCard('Malamet Veteran', cardDef => {
    const deep = (game: G, source: any) => sunk(game, source.ctrl) >= 4;
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Descend'),
        [battlefield('creature')],
        fn((game, ctx) => deep(game, ctx) && game.exec({ op: 'counters', n: 1, t: 0, kind: '+1/+1' }, ctx)),
      ),
      { when: (game, source, event) => event.perm === source && deep(game, source) },
    );
  });
  defineCard('Mineshaft Spider', cardDef => enters(cardDef, 'enters', mayMill(2)));
  defineCard('Over the Edge', cardDef =>
    spell(
      cardDef,
      makeMode(row(cardDef, 'Destroy'), [battlefield('artifact or enchantment')], { op: 'destroy', t: 0 }),
      makeMode(row(cardDef, 'explores'), [yourCreature()], ...twice),
    ),
  );
  for (const name of ['Pathfinding Axejaw', 'River Herald Guide']) {
    defineCard(name, cardDef => enters(cardDef, 'explores', exploreSelf));
  }
  defineCard('Pugnacious Hammerskull', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'stun', 1);
          }
        }),
      ),
      {
        when: (game, source, event) =>
          event.perm === source && !mine(game, source.ctrl, x => x !== source && dinosaur(game, x)).length,
      },
    ),
  );
  defineCard('Seeker of Sunlight', cardDef =>
    ability(cardDef, clean(cardDef), { mana: '{2}{G}' }, makeMode(rest(clean(cardDef)), [], exploreSelf), {
      sorcery: true,
    }),
  );
  defineCard('Sentinel of the Nameless City', cardDef => {
    const mode = makeMode(row(cardDef, 'Map'), [], mapFx());
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Tendril of the Mycotyrant', cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { mana: '{5}{G}{G}' },
      makeMode(
        rest(clean(cardDef)),
        [
          pickOf(
            'a noncreature land you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.hasType(permanent, 'land') && !game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 7);
          (permanent.perma ??= []).push({
            p: 0,
            t: 0,
            kws: ['haste'],
            subs: ['Fungus'],
            add: ['creature'],
            base: [0, 0],
          });
        }),
      ),
    ),
  );
  defineCard('Walk with the Ancestors', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [graveyardTarget('a permanent card in your graveyard', isPermanent, true, true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
        discoverFx(4),
      ),
    ),
  );

  // ------------------------------------------------------------------ gold

  defineCard('Abuelo, Ancestral Echo', cardDef =>
    ability(
      cardDef,
      row(cardDef, 'Exile'),
      { mana: '{1}{W}{U}' },
      makeMode(
        rest(row(cardDef, 'Exile')),
        [
          pickOf(
            'another creature or artifact you control',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl && permanent.id !== source && artOrCreature(game, permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent || permanent.id === ctx.source) {
            return;
          }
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
        }),
      ),
    ),
  );
  defineCard('Amalia Benavides Aguirre', cardDef =>
    trig(
      cardDef,
      'gainLife',
      makeMode(
        row(cardDef, 'gain life'),
        [],
        exploreSelf,
        fn((game, ctx) => {
          // Its power as it last existed if it has left (CR 608.2h); all the others are destroyed at once.
          const source = game.perm(ctx.source);
          const power = source ? game.power(source) : game.lki(ctx.source)?.power;
          if (power !== 20) {
            return;
          }
          game.destroyAll(allCreatures(game).filter((permanent: any) => permanent !== source));
        }),
      ),
    ),
  );
  defineCard('Caparocti Sunborn', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const untapped = mine(game, ctx.ctrl, x => !x.tapped && artOrCreature(game, x));
          if (untapped.length < 2) {
            return;
          }
          game.may(ctx.ctrl, 'Tap two untapped artifacts and/or creatures you control to discover 3?', () =>
            game.pickPerms(ctx.ctrl, 'Choose two to tap.', untapped, 2, 2, (list: any[]) => {
              for (const permanent of list) {
                game.tap(permanent);
              }
              discover(game, ctx.ctrl, 3);
            }),
          );
        }),
      ),
    ),
  );
  defineCard('Captain Storm, Cosmium Raider', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [
          pickOf(
            'a Pirate you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && game.subtypes(permanent).includes('Pirate'),
          ),
        ],
        { op: 'counters', n: 1, t: 0, kind: '+1/+1' },
      ),
      { when: (game, source, event) => event.perm.ctrl === source.ctrl && game.hasType(event.perm, 'artifact') },
    ),
  );
  defineCard("Gishath, Sun's Avatar", cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, ctx.ev.n);
          const options = top.filter(
            (card: any) => creatureCard(def(card.name)) && def(card.name).subtypes.includes('Dinosaur'),
          );
          game.event(`${player.name} reveals ${names(top)}.`);
          game.pickCards(
            ctx.ctrl,
            'Put any number of Dinosaur creature cards from among the revealed cards onto the battlefield.',
            options,
            0,
            options.length,
            (cards: any[]) => {
              for (const card of cards) {
                top.splice(top.indexOf(card), 1);
              }
              game.enterAll(cards.map(card => ({ card, ctrl: ctx.ctrl })));
              game.bottomRandom(ctx.ctrl, top);
            },
          );
        }),
      ),
      { when: (_game, source, event) => event.perm === source && typeof event.player === 'number' },
    ),
  );
  defineCard("Saheeli, the Sun's Brilliance", cardDef =>
    ability(
      cardDef,
      clean(cardDef),
      { mana: '{U}{R}', tap: true },
      makeMode(
        said(clean(cardDef)),
        [
          pickOf(
            'another creature or artifact you control',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl && permanent.id !== source && artOrCreature(game, permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent || permanent.id === ctx.source) {
            return;
          }
          game.copyToken(permanent, ctx.ctrl, { kws: ['haste'] }, (token: any) => {
            token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: [], add: ['artifact'] }];
            game.later(ctx.ctrl, ctx.name, `Sacrifice ${game.label(token)}.`, () => {
              if (game.here(token)) {
                game.sacrifice(token);
              }
            });
          });
        }),
      ),
    ),
  );
  defineCard('Sovereign Okinec Ahau', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const grown = mine(game, ctx.ctrl, x => game.isCreature(x)).map((x: any) => [
            x,
            game.power(x) - game.basePT(x)[0],
          ]);
          for (const [permanent, more] of grown) {
            if (more > 0) {
              game.putCounters(permanent, '+1/+1', more);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Squirming Emergence', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          {
            zone: 'gy',
            desc: 'a nonland permanent card in your graveyard with mana value no greater than the number of permanent cards there',
            pick: (game: G, ctrl: number) =>
              game.players[ctrl].graveyard
                .filter((card: any) => {
                  const found = def(card.name);
                  return isPermanent(found) && !isLand(found) && found.mv <= sunk(game, ctrl);
                })
                .map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          reanimate(game, ctx.targets[0], ctx.ctrl);
        }),
      ),
    ),
  );
  defineCard('Uchbenbak, the Great Mistake', cardDef => {
    const line = row(cardDef, 'Descend');
    (cardDef.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost('{4}{U}{B}') },
        text: line,
        sorcery: true,
        only: (game: G, _holder: any, me: number) =>
          sunk(game, me) >= 8 ? null : 'There must be eight or more permanent cards in your graveyard.',
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              if (game.same(ctx.paid?.ref)) {
                reanimate(game, ctx.paid.card.id, ctx.ctrl, { counters: { finality: 1 } });
              }
            }),
          ),
        ],
      },
    });
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Buried Treasure', cardDef => {
    const line = row(cardDef, 'Discover');
    zoneAb(cardDef, 'graveyard', line, '{5}', 'exile', makeMode(said(line), [], discoverFx(5)), true);
  });
  defineCard('Careening Mine Cart', cardDef => {
    withCrew(cardDef, 1);
    trig(cardDef, 'attacks', makeMode(row(cardDef, 'attacks'), [], { op: 'token', n: 1, token: 'Treasure' }));
  });
  defineCard("Cartographer's Companion", cardDef => enters(cardDef, 'enters', mapFx()));
  defineCard('Compass Gnome', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const taken: any[] = [];
        searchRevealed(
          game,
          ctx.ctrl,
          'a basic land card or Cave card',
          basicOrCave,
          (card: any) => taken.push(card),
          1,
          () => player.library.unshift(...taken),
        );
      }),
    ),
  );
  defineCard('Contested Game Ball', cardDef => {
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.gainControl(source, ctx.ev.perm.ctrl);
          game.untap(source);
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl },
    );
    ability(
      cardDef,
      row(cardDef, 'point counter'),
      { mana: '{2}', tap: true },
      makeMode(
        said(row(cardDef, 'point counter')),
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, 'point', 1);
          if ((source.counters.point ?? 0) < 5) {
            return;
          }
          game.sacrifice(source);
          createNamed(game, ctx.ctrl, 'Treasure');
        }),
      ),
    );
  });
  defineCard('Digsite Conservator', cardDef => {
    // One mode for each graveyard, so the cards chosen always share one.
    const from = (whose: 'yours' | 'theirs'): Mode =>
      makeMode(
        rest(row(cardDef, 'Sacrifice')),
        Array.from({ length: 4 }, () => ({
          zone: 'gy' as const,
          optional: true,
          group: 'cards', // four different cards (CR 115.3)
          desc: `a card in ${whose === 'yours' ? 'your' : "your opponent's"} graveyard`,
          pick: (game: G, ctrl: number) =>
            game.players[whose === 'yours' ? ctrl : 1 - ctrl].graveyard.map((card: any) => card.id),
        })),
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets)) {
            const card = game.gyCard(id);
            if (card) {
              game.move(card, 'exile');
            }
          }
        }),
      );
    ability(cardDef, row(cardDef, 'Sacrifice'), { sac: true }, [from('yours'), from('theirs')], { sorcery: true });
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const cost = parseCost('{4}');
          if (!game.plan(ctx.ctrl, cost)) {
            return;
          }
          game.may(ctx.ctrl, 'Pay {4} to discover 4?', () => {
            const plan = game.plan(ctx.ctrl, cost);
            if (!plan) {
              return;
            }
            game.pay(ctx.ctrl, plan);
            discover(game, ctx.ctrl, 4);
          });
        }),
      ),
    );
  });
  defineCard('Disruptor Wanderglyph', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        clean(cardDef),
        [
          {
            zone: 'gy',
            desc: "a card in an opponent's graveyard",
            pick: (game: G, ctrl: number) => game.players[1 - ctrl].graveyard.map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'exile');
          }
        }),
      ),
    ),
  );
  defineCard('Hoverstone Pilgrim', cardDef =>
    ability(
      cardDef,
      row(cardDef, 'bottom'),
      { mana: '{2}' },
      makeMode(
        rest(row(cardDef, 'bottom')),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'bottom');
          }
        }),
      ),
    ),
  );
  defineCard("Hunter's Blowgun", cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.id === source.attached && { kws: [game.active === source.ctrl ? 'deathtouch' : 'reach'] },
    ),
  );
  defineCard('Scampering Surveyor', cardDef =>
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => landCard(game, ctx.ctrl, 'a basic land card or Cave card', basicOrCave, true)),
    ),
  );
  defineCard("Tarrian's Soulcleaver", cardDef =>
    trig(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        // The creature it equipped as it last existed, if it has left since (CR 608.2h).
        fn((game, ctx) => {
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.putCounters(host, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
      {
        // What the other permanent was as it last existed on the battlefield.
        when: (_game, source, event) =>
          event.perm !== source &&
          event.to === 'graveyard' &&
          (event.lki.creature || event.lki.types.includes('artifact')),
      },
    ),
  );
  defineCard('Treasure Map // Treasure Cove', cardDef => {
    const line = row(cardDef, 'landmark');
    ability(
      cardDef,
      line,
      { mana: '{1}', tap: true },
      makeMode(
        said(line),
        [],
        scryFx(1),
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          game.putCounters(source, 'landmark', 1);
          if ((source.counters.landmark ?? 0) < 3) {
            return;
          }
          delete source.counters.landmark;
          game.transform(source);
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: 3 }]);
        }),
      ),
    );
  });
  defineCard('Cavernous Maw', cardDef =>
    ability(
      cardDef,
      row(cardDef, 'becomes'),
      { mana: '{2}' },
      makeMode(
        rest(row(cardDef, 'becomes')).replace(/ Activate only.*/, ''),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          // It stays a Cave, so the creature type is added to its subtypes and replaces none of them.
          if (source) {
            eot(source, { add: ['creature', 'Elemental'], base: [3, 3] });
          }
        }),
      ),
      {
        // The Maw itself is one of the Caves the count sees, and it does not count.
        only: (game: G, permanent: any, me: number) =>
          caves(game, me) - (game.subtypes(permanent).includes('Cave') ? 1 : 0) >= 3
            ? null
            : 'You need three other Caves between the battlefield and your graveyard.',
      },
    ),
  );
  for (const name of ['Hidden Cataract', 'Hidden Courtyard', 'Hidden Necropolis', 'Hidden Nursery', 'Hidden Volcano']) {
    defineCard(name, cardDef => {
      const line = row(cardDef, 'Discover');
      ability(
        cardDef,
        line,
        { mana: line.slice(0, line.indexOf(',')), tap: true, sac: true },
        makeMode(said(line).replace(/ Activate only as a sorcery\.$/, ''), [], discoverFx(4)),
        { sorcery: true },
      );
    });
  }
  defineCard('Volatile Fault', cardDef => {
    const line = row(cardDef, 'Destroy');
    ability(
      cardDef,
      line,
      { mana: '{1}', tap: true, sac: true },
      makeMode(
        said(line),
        [
          pickOf(
            'a nonbasic land an opponent controls',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl && game.hasType(permanent, 'land') && !game.defOf(permanent).basic,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const who = permanent.ctrl;
          game.destroy(permanent);
          game.may(who, 'Search your library for a basic land card and put it onto the battlefield?', () =>
            landCard(game, who, 'a basic land card', found => isLand(found) && found.basic, false),
          );
          createNamed(game, ctx.ctrl, 'Treasure');
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ the last few

  defineCard("Shadows' Lair", cardDef => {
    const line = row(cardDef, 'Remove');
    ability(
      cardDef,
      line,
      {
        mana: '{B}',
        tap: true,
        extra: {
          can: (_game: G, permanent: any) => (permanent.counters.dread ?? 0) > 0,
          pay: (_game: G, permanent: any, _me: number, _paid: any, next: () => void) => {
            permanent.counters.dread -= 1;
            next();
          },
        },
      },
      makeMode(after(line), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
    );
  });
  defineCard("Grasping Shadows // Shadows' Lair", cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks alone'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { kws: ['deathtouch', 'lifelink'] });
          }
          if (!source) {
            return;
          }
          game.putCounters(source, 'dread', 1);
          if ((source.counters.dread ?? 0) >= 3) {
            transformSelf(game, ctx);
          }
        }),
      ),
      {
        when: (game, source, event) => event.perm.ctrl === source.ctrl && game.combat?.attackers.length === 1,
      },
    ),
  );
  defineCard('Geode Grotto', cardDef => {
    const line = row(cardDef, 'Until end of turn');
    ability(
      cardDef,
      line,
      { mana: '{2}{R}', tap: true },
      makeMode(
        after(line),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: artifacts(game, ctx.ctrl), kws: ['haste'] });
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Dowsing Device // Geode Grotto', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: 1, kws: ['haste'] });
          }
          if (artifacts(game, ctx.ctrl) >= 4) {
            transformSelf(game, ctx);
          }
        }),
      ),
      { when: (game, source, event) => event.perm.ctrl === source.ctrl && game.hasType(event.perm, 'artifact') },
    ),
  );
  defineCard("Sovereign's Macuahuitl", cardDef =>
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [yourCreature()], { op: 'attach', t: 0 })),
  );
  defineCard("Idol of the Deep King // Sovereign's Macuahuitl", () => {});
  defineCard("Palani's Hatcher", cardDef => {
    const eggs = (game: G, me: number) => mine(game, me, x => game.subtypes(x).includes('Egg'));
    const line = row(cardDef, 'beginning of combat');
    const token = scripted(`C${line.slice(line.indexOf('create') + 1)}`).effects;
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && dinosaur(game, permanent) && { kws: ['haste'] },
    );
    trig(
      cardDef,
      'combat',
      makeMode(
        line,
        [],
        fn((game, ctx) =>
          game.pickPerms(ctx.ctrl, 'Choose an Egg to sacrifice.', eggs(game, ctx.ctrl), 1, 1, ([egg]: any[]) => {
            if (!egg) {
              return;
            }
            game.sacrifice(egg);
            game.run(token, ctx);
          }),
        ),
      ),
      { when: (game, source, event) => event.player === source.ctrl && eggs(game, source.ctrl).length > 0 },
    );
  });
  defineCard('Sunfire Torch', cardDef => {
    cardDef.attach = { p: 1, t: 0, kws: [] };
    const [first, second] = halves(row(cardDef, 'attacks').match(/"(.+)"/)![1]);
    bearerAttacks(
      cardDef,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          // Only its own controller can sacrifice the Torch, who may not be the creature's (CR 701.21a).
          const torch = gearOf(game, ctx, cardDef);
          if (torch?.ctrl !== ctx.ctrl || !game.canSacrifice(torch)) {
            return;
          }
          game.may(ctx.ctrl, `Sacrifice ${game.label(torch)}?`, () => {
            if (!game.here(torch) || !game.sacrifice(torch)) {
              return;
            }
            reflex(
              game,
              ctx,
              makeMode(
                second,
                [{ zone: 'any' }],
                fn((later, inner) => {
                  const [id] = inner.targets;
                  const permanent = later.perm(id);
                  if (permanent) {
                    later.damagePerm(permanent, 2, inner.kws, inner.ctrl, later.dealer(inner));
                  } else if (/^P[01]$/.test(id ?? '')) {
                    later.damagePlayer(+id[1], 2, inner.kws, inner.ctrl, later.dealer(inner));
                  }
                }),
              ),
            );
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ gods, crafted things and a confluence

  // A Temple turns back into its god at sorcery speed, and only while a condition holds.
  const temple = (name: string, test: (game: G, me: number) => boolean, why: string) =>
    defineCard(name, cardDef => {
      const line = row(cardDef, 'Transform');
      ability(
        cardDef,
        line,
        { mana: line.slice(0, line.indexOf(',')), tap: true },
        makeMode(said(line), [], TRANSFORM),
        { sorcery: true, only: (game: G, _permanent: any, me: number) => (test(game, me) ? null : why) },
      );
    });
  temple(
    'Temple of the Dead',
    game => game.players.some((player: any) => player.hand.length <= 1),
    'No player has one or fewer cards in hand.',
  );
  defineCard('Aclazotz, Deepest Betrayal // Temple of the Dead', cardDef => {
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
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
    const line = row(cardDef, 'discards a land');
    trig(cardDef, 'discarded', makeMode(line, [], ...scripted(`C${line.slice(line.indexOf('create') + 1)}`).effects), {
      when: (_game, source, event) => event.player !== source.ctrl && isLand(def(event.card.name)),
    });
  });
  temple(
    'Temple of Cultivation',
    // An emblem is kept with the permanents and is not one.
    (game, me) => mine(game, me, permanent => game.hasType(permanent, 'permanent')).length >= 10,
    'You need to control ten or more permanents.',
  );
  defineCard('Ojer Pakpatiq, Deepest Epoch // Temple of Cyclical Time', cardDef => {
    givesRebound(cardDef);
    trig(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'gains rebound'),
        [],
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            giveRebound(ctx.ev.item);
          }
        }),
      ),
      {
        when: (_game, self, event) =>
          event.player === self.ctrl && event.item.from === 'hand' && event.d.types.includes('instant'),
      },
    );
  });
  defineCard('Temple of Cyclical Time', cardDef => {
    // The mana ability also removes a time counter, as part of the ability rather than as a trigger.
    row(cardDef, 'Remove a time counter');
    cardDef.mana = [{ colors: ['U'] }];
    hooks(cardDef).manaMade = (game, source, event) => {
      if (event.perm === source && source.counters.time) {
        source.counters.time -= 1;
        game.event(`${game.label(source)} has ${source.counters.time} time counter(s).`);
      }
      return [];
    };
    const line = row(cardDef, 'Transform');
    ability(cardDef, line, { mana: line.slice(0, line.indexOf(',')), tap: true }, makeMode(said(line), [], TRANSFORM), {
      sorcery: true,
      only: (_game: G, permanent: any) => (permanent.counters.time ? 'It still has a time counter on it.' : null),
    });
  });
  defineCard('Ojer Kaslem, Deepest Growth // Temple of Cultivation', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const top = player.library.splice(0, ctx.ev.n);
          if (!top.length) {
            return;
          }
          game.event(`${player.name} reveals ${names(top)}.`);
          // One creature card and one land card at most; a card that is both may be taken as either.
          const taken: any[] = [];
          const offer = (kind: string, then: () => void) =>
            game.pickCards(
              me,
              `Revealed: ${names(top)}. You may put a ${kind} card from among them onto the battlefield.`,
              top.filter((card: any) => def(card.name).types.includes(kind)),
              0,
              1,
              (cards: any[]) => {
                for (const card of cards) {
                  taken.push(...top.splice(top.indexOf(card), 1));
                }
                then();
              },
            );
          offer('creature', () =>
            offer('land', () => {
              game.enterAll(taken.map((card: any) => ({ card, ctrl: me })));
              game.bottomRandom(me, top);
            }),
          );
        }),
      ),
      { when: (_game, source, event) => event.perm === source && typeof event.player === 'number' },
    ),
  );
  defineCard('Dire Blunderbuss', cardDef => {
    cardDef.attach = { p: 3, t: 0, kws: [] };
    const [first, second] = halves(row(cardDef, 'attacks').match(/"(.+)"/)![1]);
    bearerAttacks(
      cardDef,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const gun = gearOf(game, ctx, cardDef);
          const bearer = ctx.ev.perm;
          const me = ctx.ctrl;
          const others = () => mine(game, me, x => x !== gun && game.hasType(x, 'artifact') && game.canSacrifice(x));
          if (!others().length) {
            return;
          }
          game.may(me, 'Sacrifice an artifact?', () =>
            game.pickPerms(me, 'Choose an artifact to sacrifice.', others(), 1, 1, ([gone]: any[]) => {
              if (!gone || !game.sacrifice(gone)) {
                return;
              }
              reflex(
                game,
                ctx,
                makeMode(
                  second,
                  [battlefield('creature')],
                  fn((later, inner) => {
                    const target = later.perm(inner.targets[0]);
                    if (target) {
                      hit(later, bearer, target, later.power(bearer));
                    }
                  }),
                ),
              );
            }),
          );
        }),
      ),
    );
  });
  defineCard('Dire Flail // Dire Blunderbuss', () => {});
  defineCard('Cosmium Confluence', cardDef => {
    const rows = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    const isCavePerm = (game: G, permanent: any) => game.subtypes(permanent).includes('Cave');
    const options = [
      makeMode(
        rows[0],
        [],
        fn((game, ctx) => landCard(game, ctx.ctrl, 'a Cave card', isCave, true)),
      ),
      makeMode(
        rows[1],
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose a Cave you control to get three +1/+1 counters and become a creature.',
            mine(game, ctx.ctrl, permanent => isCavePerm(game, permanent)),
            1,
            1,
            ([cave]: any[]) => {
              if (!cave) {
                return;
              }
              game.putCounters(cave, '+1/+1', 3);
              cave.perma = [
                ...(cave.perma ?? []),
                { p: 0, t: 0, kws: ['haste'], add: ['creature', 'Elemental'], base: [0, 0] },
              ];
            },
          ),
        ),
      ),
      makeMode(rows[2], [battlefield('enchantment')], { op: 'destroy', t: 0 }),
    ];
    const labels = ['find a Cave', 'wake a Cave', 'destroy an enchantment'];
    // Three choices in the printed order, with repeats: ten ways. Each repeat of the last mode has its own target,
    // and two of them may name the same enchantment.
    const ways: Mode[] = [];
    for (let i = 0; i < 3; i += 1) {
      for (let j = i; j < 3; j += 1) {
        for (let k = j; k < 3; k += 1) {
          ways.push({
            ...both(both(options[i], options[j]), options[k]),
            name: [i, j, k].map(n => labels[n]).join(', '),
          });
        }
      }
    }
    spell(cardDef, ...ways);
  });
  defineCard('Roar of the Fifth People', cardDef => {
    const chapter = (n: number, has: string, ...effects: any[]) => {
      const line = row(cardDef, has);
      trig(cardDef, 'chapter', makeMode(line.slice(line.indexOf('— ') + 2), [], ...effects), { chapters: [n] });
    };
    const isDinosaur = (game: G, permanent: any) => game.subtypes(permanent).includes('Dinosaur');
    chapter(
      2,
      'gains',
      fn((game, ctx) => {
        const source = game.perm(ctx.source);
        if (!source) {
          return;
        }
        // The Saga has the ability for as long as it is on the battlefield and has not lost its abilities.
        game.lasting.push({
          until: (now: G) => !now.here(source),
          boost: (permanent: any) =>
            !game.blanked(source) && permanent.ctrl === source.ctrl && game.isCreature(permanent)
              ? { p: 0, t: 0, kws: [], mana: [['R', 'G', 'W']] }
              : undefined,
        });
      }),
    );
    chapter(
      3,
      'Search',
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'a Dinosaur card',
          found => found.subtypes.includes('Dinosaur'),
          card => game.players[ctx.ctrl].hand.push(card),
        ),
      ),
    );
    chapter(
      4,
      'double strike',
      fn((game, ctx) => {
        for (const permanent of mine(game, ctx.ctrl, x => isDinosaur(game, x))) {
          eot(permanent, { kws: ['double strike', 'trample'] });
        }
      }),
    );
  });
  defineCard('Huatli, Poet of Unity // Roar of the Fifth People', cardDef => {
    const line = row(cardDef, 'transformed');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(said(line), [], { op: 'returnTransformed' }),
      { sorcery: true },
    );
  });
  defineCard('Intrepid Paleontologist', cardDef => {
    const [exiling] = cardDef.activated;
    // The cards it exiles are remembered on it, for the permission below.
    exiling.modes = [
      makeMode(
        exiling.modes[0].text,
        exiling.modes[0].targets,
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const source = game.perm(ctx.source);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled from the graveyard.`);
          // As the object it is in exile: once it leaves, even to come back, it is a new object (CR 400.7).
          const ref = game.ref(card);
          if (source && ref) {
            (source.held ??= []).push(ref);
          }
        }),
      ),
    ];
    hooks(cardDef).permit = (game, source, me) => {
      const { exile } = game.players[me];
      return (source.held ?? [])
        .filter((ref: any) => {
          const found = def(ref.card.name);
          return (
            ref.card.owner === me &&
            game.same(ref) &&
            found.types.includes('creature') &&
            found.subtypes.includes('Dinosaur')
          );
        })
        .map((ref: any) => ({ c: ref.card, zone: exile, finality: true, spellOnly: true }));
    };
  });
  defineCard('Jadeheart Attendant', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          // The card exiled to craft it; there is none when it entered some other way or the material was a token.
          const material = ctx.ev.perm.note;
          game.life(ctx.ctrl, material ? def(material.name).mv : 0);
        }),
      ),
    ),
  );
  defineCard('Jade Seedstones // Jadeheart Attendant', cardDef => {
    // The division is announced with the targets (CR 601.2d), and each creature gets its share as one event.
    const slot = battlefield('creature you control', { group: 'seed' });
    trig(
      cardDef,
      'etb',
      divided(row(cardDef, 'distribute'), 3, [slot, { ...slot, optional: true }, { ...slot, optional: true }], {
        op: 'counters',
        kind: '+1/+1',
      }),
    );
    // Craft, remembering which card was exiled with it: the card that is new in exile once the cost is paid.
    const [crafting] = cardDef.activated;
    const exiled = (game: G) => game.players.flatMap((player: any) => player.exile);
    const { pay } = crafting.cost.extra!;
    crafting.cost.extra!.pay = (game, permanent, me, paid, next) => {
      const before = new Set(exiled(game));
      pay(game, permanent, me, paid, () => {
        paid.material = exiled(game).find((card: any) => !before.has(card) && card !== permanent.card);
        next();
      });
    };
    crafting.modes = [
      makeMode(
        crafting.text,
        [],
        fn((game, ctx) => {
          game.exec({ op: 'returnTransformed' }, ctx);
          const made = game.battlefield.find((permanent: any) => permanent.card === ctx.paid?.card);
          if (made) {
            made.note = ctx.paid.material;
          }
        }),
      ),
    ];
  });
  defineCard('Journey On', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          // One opponent, so X is one or two.
          const n = artifacts(game, 1 - ctx.ctrl) ? 2 : 1;
          game.createTokens(ctx.ctrl, [{ name: 'Map', n }]);
        }),
      ),
    ),
  );
  defineCard('Kellan, Daring Traveler // Journey On', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [card] = player.library;
          if (!card) {
            return;
          }
          const found = def(card.name);
          game.event(`${player.name} reveals ${card.name}.`);
          if (found.types.includes('creature') && found.mv <= 3) {
            game.move(card, 'hand');
            return;
          }
          game.may(ctx.ctrl, `Put ${card.name} into your graveyard? Otherwise it stays on top of your library.`, () => {
            if (player.library[0] === card) {
              game.move(card, 'graveyard');
            }
          });
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ gauntlet cards

  defineCard("Tishana's Tidebinder", cardDef => {
    const line = row(cardDef, 'enters');
    const anAbility = onStack('activated or triggered ability', item => item.kind === 'ability');
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [{ ...anAbility, optional: true }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          const source = game.perm(item.source);
          game.exec({ op: 'counter', id: item.id }, ctx);
          const binder = game.perm(ctx.source);
          const kind = source && ['artifact', 'creature', 'planeswalker'].some(type => game.hasType(source, type));
          // The duration ends as the Tidebinder leaves, so one that has already left takes nothing away.
          if (kind && binder) {
            blankWhile(source, binder);
          }
        }),
      ),
    );
  });

  defineCard('Restless Reef', cardDef => {
    const line = row(cardDef, 'becomes');
    ability(
      cardDef,
      line,
      { mana: '{2}{U}{B}' },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, { add: ['creature'], subs: ['Shark'], base: [4, 4], kws: ['deathtouch'], colors: ['U', 'B'] });
          }
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [{ zone: 'player' }],
        fn((game, ctx) => millCards(game, Number(ctx.targets[0].slice(1)), 4)),
      ),
    );
  });

  // Every creature type among the loaded cards; two-faced type lines and the non-creature subtypes an artifact
  // creature or the like may also have are passed over.
  const creatureTypes = () => {
    const other = 'Aura Blood Cave Clue Equipment Food Forest Island Map Mountain Plains Saga Swamp Treasure Vehicle';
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
  // "As this enters, choose a creature type", kept in its note.
  const chooseCreatureType = (cardDef: CardDef) => noteAsEnters(cardDef, 'Choose a creature type.', creatureTypes);
  defineCard('Cavern of Souls', cardDef => {
    chooseCreatureType(cardDef);
    // Its second mana ability, which it may tap for in place of {C}.
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent === source &&
      source.note !== undefined && [
        {
          colors: ['W', 'U', 'B', 'R', 'G'],
          only: (tags: string[]) => tags.includes('creature') && tags.includes(source.note),
          rider: (_inner: G, item: any) => {
            item.noCounter = true;
          },
        },
      ];
  });

  // ------------------------------------------------------------------ cards finished on a second pass

  // "At the beginning of your end step, if you descended this turn, ...": the condition is checked as it triggers
  // and again as it resolves (CR 603.4).
  const descendEnd = (cardDef: CardDef, mode: Mode) =>
    trig(
      cardDef,
      'endStep',
      {
        ...mode,
        text: row(cardDef, 'end step'),
        effects: [fn((game, ctx) => descended(game, ctx.ctrl) && game.run(mode.effects, ctx))],
      },
      { when: (game, self, event) => event.player === self.ctrl && descended(game, self.ctrl) },
    );
  const selfCounter = () => scripted('Put a +1/+1 counter on ~.');
  defineCard('Ruin-Lurker Bat', cardDef => descendEnd(cardDef, makeMode('', [], scryFx(1))));
  for (const name of ['Deep Goblin Skulltaker', 'Child of the Volcano']) {
    defineCard(name, cardDef => descendEnd(cardDef, selfCounter()));
  }
  defineCard('Broodrage Mycoid', cardDef =>
    descendEnd(cardDef, makeMode('', [], { op: 'token', n: 1, token: fungus() })),
  );
  defineCard('Enterprising Scallywag', cardDef => descendEnd(cardDef, scripted('Create a Treasure token.')));
  defineCard('Canonized in Blood', cardDef =>
    descendEnd(cardDef, scripted('Put a +1/+1 counter on target creature you control.')),
  );
  defineCard('Corpses of the Lost', cardDef => {
    const line = row(cardDef, 'end step');
    const offer = line.slice(line.indexOf('you may'));
    descendEnd(
      cardDef,
      makeMode('', [], {
        op: 'ifDo',
        may: true,
        text: offer,
        cost: { life: 1 },
        after: makeMode(offer, [], { op: 'bounce', t: 'self' }),
      }),
    );
  });
  defineCard('Stalactite Stalker', cardDef => {
    descendEnd(cardDef, selfCounter());
    // "Sacrifice this creature" is paid as a cost that first notes its power, which X is (CR 608.2h).
    const [sacrifice] = cardDef.activated;
    sacrifice.cost = {
      mana: sacrifice.cost.mana,
      extra: {
        can: (game, permanent) => game.here(permanent),
        pay: (game, permanent, _me, paid, next) => {
          paid.power = Math.max(0, game.power(permanent));
          game.sacrifice(permanent);
          next();
        },
      },
    };
    const [shrink] = sacrifice.modes;
    sacrifice.modes = [
      makeMode(
        shrink.text,
        shrink.targets,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = ctx.paid?.power ?? 0;
          if (permanent) {
            eot(permanent, { p: -n, t: -n });
          }
        }),
      ),
    ];
  });
  defineCard('The Mycotyrant', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = creatures(game, permanent.ctrl).filter((x: any) =>
        game.subtypes(x).some((type: string) => type === 'Fungus' || type === 'Saproling'),
      ).length;
      return [n, n];
    };
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => game.exec({ op: 'token', n: descendCount(game, ctx.ctrl), token: fungus() }, ctx)),
      ),
    );
  });
  defineCard('Zoyowa Lava-Tongue', cardDef =>
    descendEnd(
      cardDef,
      makeMode(
        '',
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          // Zoyowa deals the damage even once it has left the battlefield, as the card it last was.
          const burn = () => game.damagePlayer(opp, 3, ctx.kws, ctx.ctrl, game.perm(ctx.source) ?? cardDef);
          const able = mine(game, opp, (x: any) => game.canSacrifice(x));
          const options = [
            ...(game.players[opp].hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            ...(able.length ? [{ id: 'sacrifice', label: 'Sacrifice a permanent' }] : []),
            { id: 'neither', label: 'Do neither and be dealt 3 damage' },
          ];
          game.choose(
            opp,
            `${cardDef.name}: discard a card or sacrifice a permanent?`,
            options,
            1,
            1,
            ([id]: string[]) => {
              if (id === 'neither') {
                burn();
              } else if (id === 'discard') {
                game.pickCards(opp, 'Discard a card.', game.players[opp].hand, 1, 1, (cards: any[]) =>
                  game.discardCards(opp, cards, opp),
                );
              } else {
                game.pickPerms(opp, 'Sacrifice a permanent.', able, 1, 1, ([x]: any[]) => game.sacrifice(x));
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Molten Collapse', cardDef => {
    const lines = clean(cardDef).split('\n');
    const modes = combos(
      lines.slice(1).map(line => scripted(line.replace(/^• /, ''))),
      1,
      2,
    );
    // Both modes together only once you have descended this turn.
    modes[1].ok = (game, _self, ctrl) => descended(game, ctrl);
    spell(cardDef, ...modes);
  });

  // The Restless lands that become creatures until end of turn. "It's still a land" keeps its other types and
  // subtypes (CR 205.1b), so the creature type is added rather than set. A land whose attack trigger the compiler
  // already read passes no attack mode.
  const restless = (cardDef: CardDef, becomes: Partial<Boost>, attackMode?: Mode) => {
    const line = row(cardDef, 'becomes');
    const mana = line.slice(0, line.indexOf(':'));
    ability(
      cardDef,
      line,
      { mana },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            eot(source, becomes);
          }
        }),
      ),
    );
    if (attackMode) {
      trig(cardDef, 'attacks', { ...attackMode, text: rest(row(cardDef, 'attacks')) });
    }
  };
  defineCard('Restless Prairie', cardDef =>
    restless(
      cardDef,
      { add: ['creature', 'Llama'], base: [3, 3], colors: ['G', 'W'] },
      makeMode(
        '',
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
  defineCard('Restless Ridgeline', cardDef => {
    const pump = scripted(
      row(cardDef, 'attacks')
        .match(/another target[^.]*\./)![0]
        .replace(/^a/, 'A'),
    );
    restless(
      cardDef,
      { add: ['creature', 'Dinosaur'], base: [3, 4], colors: ['R', 'G'] },
      makeMode(
        '',
        pump.targets,
        ...pump.effects,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.untap(permanent);
          }
        }),
      ),
    );
  });
  // Its attack trigger is compiled from the card already.
  defineCard('Restless Vents', cardDef =>
    restless(cardDef, { add: ['creature', 'Insect'], base: [2, 3], colors: ['B', 'R'], kws: ['menace'] }),
  );
  // Whether an artifact entered the battlefield under this player's control this turn.
  const artifactEntered = (game: G, me: number) =>
    game.turnLog.entered.some((entry: any) => entry.player === me && entry.types.includes('artifact'));
  defineCard('Shipwreck Sentry', cardDef =>
    selfBoost(cardDef, (game, source) => artifactEntered(game, source.ctrl), {
      kws: ["can attack as though it didn't have defender"],
    }),
  );
  defineCard('Akal Pakal, First Among Equals', cardDef =>
    trig(
      cardDef,
      'eachEnd',
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => artifactEntered(game, ctx.ctrl) && lookTake(game, ctx.ctrl, 2, 'graveyard')),
      ),
      { when: (game, self) => artifactEntered(game, self.ctrl) },
    ),
  );
  defineCard("Kutzil's Flanker", cardDef => {
    const counters = makeMode(
      row(cardDef, 'left the battlefield'),
      [],
      fn((game, ctx) => {
        const source = game.perm(ctx.source);
        const n = game.players[ctx.ctrl].stats.creaturesLeft ?? 0;
        if (source && n) {
          game.putCounters(source, '+1/+1', n);
        }
      }),
    );
    const life = makeMode(row(cardDef, 'gain 2 life'), [], { op: 'life', n: 2 }, scryFx(2));
    const exile = makeMode(
      row(cardDef, 'graveyard'),
      [{ zone: 'player' }],
      fn((game, ctx) => {
        const player = game.players[Number(ctx.targets[0]?.slice(1))];
        if (!player?.graveyard.length) {
          return;
        }
        game.event(`${player.name} exiles their graveyard.`);
        for (const card of [...player.graveyard]) {
          game.move(card, 'exile');
        }
      }),
    );
    trig(cardDef, 'etb', [counters, life, exile]);
  });
  defineCard('Market Gnome', cardDef =>
    trig(cardDef, 'craftExiled', makeMode(row(cardDef, 'craft'), [], { op: 'life', n: 1 }, { op: 'draw', n: 1 }), {
      when: (_game, self, event) => event.perm === self,
    }),
  );
  defineCard('Subterranean Schooner', cardDef => {
    withCrew(cardDef, 1);
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [
          pickOf(
            'a creature that crewed it this turn',
            (game, permanent, _ctrl, source) =>
              game.isCreature(permanent) && !!source && crewedBy(game, { id: source } as any).includes(permanent.id),
          ),
        ],
        exploreTarget,
      ),
    );
  });
  defineCard('Bloodletter of Aclazotz', cardDef => {
    hooks(cardDef).lifeLoss = (game, source, playerIndex, n) =>
      playerIndex !== source.ctrl && game.active === source.ctrl ? 2 * n : n;
  });
  defineCard('Souls of the Lost', cardDef => {
    cardDef.addCost = eitherCost(
      discardCost(1),
      sacOne('a permanent', () => true),
      'Discard a card for the additional cost? Otherwise you sacrifice a permanent.',
    );
    hooks(cardDef).base = (game, permanent) => [sunk(game, permanent.ctrl), sunk(game, permanent.ctrl) + 1];
  });
  defineCard('Breeches, Eager Pillager', cardDef => {
    const exileTop = fn((game, ctx) => {
      const player = game.players[ctx.ctrl];
      const [card] = player.library;
      if (!card) {
        return;
      }
      game.move(card, 'exile');
      game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
      game.event(`${player.name} exiles ${card.name} and may play it this turn.`);
    });
    const modes = [
      scripted(row(cardDef, 'Treasure')),
      scripted(row(cardDef, "can't block")),
      makeMode(row(cardDef, 'Exile the top'), [], exileTop),
    ].map((mode, i) => ({ ...mode, ...notChosen(`m${i}`, true) }));
    trig(cardDef, 'attacks', modes, {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && game.subtypes(event.perm).includes('Pirate'),
    });
  });
  defineCard('Inti, Seneschal of the Sun', cardDef => {
    const [first, second] = halves(row(cardDef, 'attack'));
    const grow = makeMode(
      rest(second),
      [battlefield('attacking creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
        eot(permanent, { kws: ['trample'] });
      }),
    );
    trig(
      cardDef,
      'attackAny',
      makeMode(
        first,
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            `${first} Choose a card, or nothing.`,
            game.players[ctx.ctrl].hand,
            0,
            1,
            (cards: any[]) => {
              if (!cards.length) {
                return;
              }
              game.discardCards(ctx.ctrl, cards, ctx.ctrl);
              reflex(game, ctx, grow);
            },
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'discard',
      makeMode(
        row(cardDef, 'discard one or more'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [card] = player.library;
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.grant(card, { by: ctx.ctrl, zone: 'exile', ends: untilStep(game, 'end', ctx.ctrl) });
          game.event(`${player.name} exiles ${card.name} and may play it until their next end step.`);
        }),
      ),
    );
  });
  defineCard('Dauntless Dismantler', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl && game.hasType(permanent, 'artifact')) {
        permanent.tapped = true;
      }
    };
    const line = row(cardDef, 'Destroy each');
    ability(
      cardDef,
      line,
      { mana: '{X}{X}{W}', sac: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          game.destroyAll(
            game.battlefield.filter(
              (permanent: any) => game.hasType(permanent, 'artifact') && game.defOf(permanent).mv === (ctx.x ?? 0),
            ),
          );
        }),
      ),
    );
  });
  defineCard('Wail of the Forgotten', cardDef => {
    const look = row(cardDef, 'Look at the top three');
    const modes = combos(
      [
        scripted(row(cardDef, 'Return target')),
        scripted(row(cardDef, 'discards')),
        makeMode(
          look,
          [],
          fn((game, ctx) => lookTake(game, ctx.ctrl, 3, 'graveyard')),
        ),
      ],
      1,
      3,
    );
    // Descend 8: more than one mode only with eight or more permanent cards in your graveyard as you cast it.
    for (const mode of modes) {
      if (mode.chosen!.length > 1) {
        mode.ok = (game, _self, ctrl) => sunk(game, ctrl) >= 8;
      }
    }
    spell(cardDef, ...modes);
  });
  defineCard('Vito, Fanatic of Aclazotz', cardDef => {
    const token = scripted(`Create ${row(cardDef, 'third time').match(/create (.*)$/)![1]}`);
    trig(
      cardDef,
      'sacrificed',
      makeMode(
        rest(row(cardDef, 'sacrifice')),
        [],
        fn((game, ctx) => {
          // The turn's records reset each turn, so this counts the times this ability resolved this turn.
          game.bump(ctx.ctrl, `resolved:${ctx.source}`);
          const times = game.players[ctx.ctrl].stats[`resolved:${ctx.source}`];
          if (times === 1) {
            game.life(ctx.ctrl, 2);
          } else if (times === 2) {
            game.life(1 - ctx.ctrl, -2);
          } else if (times === 3) {
            game.run(token.effects, ctx);
          }
        }),
      ),
      { when: (_game, self, event) => event.player === self.ctrl && event.perm !== self },
    );
  });
  defineCard('Kutzil, Malamet Exemplar', cardDef => {
    hooks(cardDef).cantCast = (game, source, playerIndex) =>
      playerIndex !== source.ctrl && game.active === source.ctrl
        ? `${cardDef.name}: your opponents can't cast spells during its controller's turn.`
        : null;
    // "One or more": the damage of one combat damage step is dealt at once, so it triggers once for that step.
    trig(cardDef, 'combatDamage', makeMode(row(cardDef, 'combat damage'), [], { op: 'draw', n: 1 }), {
      when: (game, self, event) =>
        event.perm?.ctrl === self.ctrl &&
        game.power(event.perm) > game.basePT(event.perm)[0] &&
        !game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === 'combatDamage'),
    });
  });
  // The quoted abilities an Equipment gives, in the card's own words.
  const quotes = (cardDef: CardDef) => [...cardDef.text.matchAll(/"([^"]+?),?"/g)].map(found => found[1]);
  defineCard('Deconstruction Hammer', cardDef => {
    cardDef.attach = { p: 1, t: 1, kws: [] };
    const [text] = quotes(cardDef);
    const smash = scripted(after(text));
    // Each Hammer gives its own ability, whose cost sacrifices that Hammer, so it is kept on the Hammer.
    const given = (hammer: any): Activated => {
      hammer.given ??= {
        cost: {
          mana: parseCost(text.slice(0, text.indexOf(','))),
          tap: true,
          extra: {
            can: (game: G, _holder: any, me: number) => game.here(hammer) && hammer.ctrl === me,
            pay: (game: G, _holder: any, _me: number, _paid: any, next: () => void) => {
              game.sacrifice(hammer);
              next();
            },
          },
        },
        text,
        modes: [smash],
      };
      return hammer.given;
    };
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { abilities: [given(source)] });
  });
  defineCard("Swashbuckler's Whip", cardDef => {
    cardDef.attach = { p: 0, t: 0, kws: ['reach'] };
    const [tapText, discoverText] = quotes(cardDef);
    const abilities: Activated[] = [
      { cost: { mana: parseCost('{2}'), tap: true }, text: tapText, modes: [scripted(`${after(tapText)}.`)] },
      {
        cost: { mana: parseCost('{8}'), tap: true },
        text: discoverText,
        modes: [makeMode(after(discoverText), [], discoverFx(10))],
      },
    ];
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { abilities });
  });
  defineCard('Disturbed Slumber', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('land you control')],
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (land) {
            // "It's still a land": a Forest stays a Forest as well as becoming a Dinosaur (CR 205.1b).
            eot(land, {
              add: ['creature', 'Dinosaur'],
              base: [4, 4],
              kws: ['reach', 'haste', 'must be blocked'],
            });
          }
        }),
      ),
    ),
  );
  defineCard('Spelunking', cardDef => {
    flag(cardDef, 'landsUntapped');
    enters(
      cardDef,
      'enters',
      { op: 'draw', n: 1 },
      fn((game, ctx) =>
        game.pickCards(
          ctx.ctrl,
          'You may put a land card from your hand onto the battlefield.',
          game.players[ctx.ctrl].hand.filter((card: any) => isLand(def(card.name))),
          0,
          1,
          ([card]: any[]) => {
            if (!card || !game.take(card)) {
              return;
            }
            const afterEntering = (land: any) => {
              if (game.subtypes(land).includes('Cave')) {
                game.life(ctx.ctrl, 4);
              }
            };
            game.enter(card, ctx.ctrl, { afterEntering });
          },
        ),
      ),
    );
  });
  defineCard('Akawalli, the Seething Tower', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return false;
      }
      const n = sunk(game, source.ctrl);
      if (n >= 8) {
        return { p: 4, t: 4, kws: ['trample', "can't be blocked by more than one creature"] };
      }
      return n >= 4 && { p: 2, t: 2, kws: ['trample'] };
    }),
  );
  defineCard('The Ancient One', cardDef => {
    selfBoost(cardDef, (game, source) => sunk(game, source.ctrl) < 8, { kws: ["can't attack or block"] });
    const line = row(cardDef, 'Draw a card');
    const [first, second] = rest(line).split(/(?<=\.) (?=When you discard)/);
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        first,
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) =>
          game.pickCards(ctx.ctrl, 'Discard a card.', game.players[ctx.ctrl].hand, 1, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.discardCards(ctx.ctrl, [card], ctx.ctrl);
            const n = def(card.name).mv;
            reflex(
              game,
              ctx,
              makeMode(
                rest(second),
                [{ zone: 'player' }],
                fn((later, inner) => millCards(later, Number(inner.targets[0]?.slice(1)), n)),
              ),
            );
          }),
        ),
      ),
    );
  });
  defineCard('The Belligerent', cardDef => {
    withCrew(cardDef, 3);
    const line = row(cardDef, 'attacks');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line),
        [],
        { op: 'token', n: 1, token: 'Treasure' },
        fn((game, ctx) =>
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              flags: ['lookTop'],
              h: {
                permit: (inner: G, _source: any, me: number) => {
                  const { library } = inner.players[me];
                  return library[0] ? [{ c: library[0], zone: library }] : [];
                },
              },
            },
            thisTurn(game),
          ),
        ),
      ),
    );
  });
  defineCard("Ixalli's Lorekeeper", cardDef => {
    cardDef.mana = [
      {
        colors: ['W', 'U', 'B', 'R', 'G'],
        only: tags => (tags.includes('spell') && tags.includes('Dinosaur')) || tags.includes('source:Dinosaur'),
      },
    ];
  });
  // As it enters its controller chooses a colour; put onto the battlefield by an effect, it asks straight after.
  const chooseColor = (cardDef: CardDef) => {
    const ask = (game: G, ctrl: number, then: (color: string) => void) =>
      game.choose(
        ctrl,
        'Choose a color.',
        ['W', 'U', 'B', 'R', 'G'].map(color => ({ id: color, label: color })),
        1,
        1,
        ([color]: string[]) => then(color),
      );
    hooks(cardDef).asEnters = (game, ctrl, enter) => ask(game, ctrl, color => enter({ note: color }));
  };
  // A mana ability that adds several mana at once, which its controller activates; the engine's automatic payment
  // taps a permanent for one of its other mana abilities only.
  const manaAbility = (
    cardDef: CardDef,
    line: string,
    out: (game: G, source: any, ctx: Ctx) => string[][],
    extra: any = {},
  ) =>
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => game.exec({ op: 'mana', out: out(game, game.perm(ctx.source), ctx), ...extra }, ctx)),
      ),
      { mana: true },
    );
  defineCard('Sunken Citadel', cardDef => {
    cardDef.entersTapped = true;
    chooseColor(cardDef);
    cardDef.mana = [{ colors: ['chosen'] }];
    manaAbility(cardDef, row(cardDef, 'Add two'), (_game, source) => [[source?.note ?? 'C'], [source?.note ?? 'C']], {
      only: (tags: string[]) => tags.includes('ability') && tags.includes('source:land'),
    });
  });
  defineCard('Pit of Offerings', cardDef => {
    const spec = graveyardTarget('a card in a graveyard', () => true, false, true);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'exile up to three'),
        anyNumber(spec, 3),
        fn((game, ctx) => {
          const pit = game.perm(ctx.source);
          for (const id of ctx.targets) {
            const card = game.gyCard(id);
            if (!card) {
              continue;
            }
            game.move(card, 'exile');
            if (pit) {
              (pit.held ??= []).push(card);
            }
          }
        }),
      ),
    );
    // The colours of the cards exiled with it that are still in exile.
    hooks(cardDef).mana = (game, source, permanent) => {
      if (permanent !== source) {
        return false;
      }
      const colors = new Set<string>(
        (source.held ?? [])
          .filter((card: any) => game.players[card.owner].exile.includes(card))
          .flatMap((card: any) => def(card.name).colors),
      );
      return colors.size > 0 && [{ colors: [...colors] }];
    };
  });
  defineCard('Guardian of the Great Door', cardDef => {
    cardDef.addCost = tapN(
      4,
      'artifacts, creatures, and/or lands',
      (game, x) => artOrCreature(game, x) || game.hasType(x, 'land'),
    );
  });
  defineCard('Ojer Axonil, Deepest Might // Temple of Power', cardDef => {
    hooks(cardDef).damage = (game, source, dealt) => {
      const red = dealt.src ? game.colorsOf(dealt.src).includes('R') : !!dealt.by?.colors?.includes('R');
      const power = game.power(source);
      return dealt.player === 1 - source.ctrl && !dealt.combat && dealt.ctrl === source.ctrl && red && dealt.n < power
        ? power
        : dealt.n;
    };
  });
  temple(
    'Temple of Power',
    (game, me) =>
      game.turnLog.damage
        .filter((entry: any) => !entry.combat && entry.ctrl === me && entry.colors.includes('R'))
        .reduce((sum: number, entry: any) => sum + entry.n, 0) >= 4,
    'Red sources you controlled need to have dealt 4 or more noncombat damage this turn.',
  );
  defineCard("Master's Manufactory", cardDef => {
    const line = row(cardDef, 'Create');
    ability(cardDef, line, { tap: true }, scripted(rest(line).replace(/\. Activate only.*$/, '.')), {
      only: (game: G, _permanent: any, me: number) =>
        artifactEntered(game, me) ? null : 'No artifact entered the battlefield under your control this turn.',
    });
  });
  defineCard("Master's Guide-Mural // Master's Manufactory", () => {});
  defineCard('The Core', cardDef => {
    const line = row(cardDef, 'Add X');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const n = sunk(game, ctx.ctrl);
          if (!n) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Add ${n} mana of which color?`,
            ['W', 'U', 'B', 'R', 'G'].map(color => ({ id: color, label: color })),
            1,
            1,
            ([color]: string[]) => game.exec({ op: 'mana', out: Array.from({ length: n }, () => [color]) }, ctx),
          );
        }),
      ),
      { mana: true },
    );
  });
  defineCard('Matzalantli, the Great Door // The Core', cardDef => {
    const line = row(cardDef, 'Transform');
    const permanentTypes = ['artifact', 'battle', 'creature', 'enchantment', 'land', 'planeswalker'];
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(said(line).replace(/ Activate only.*$/, ''), [], { op: 'transform', t: 'self' }),
      {
        only: (game: G, _permanent: any, me: number) => {
          const kinds = new Set(game.players[me].graveyard.flatMap((card: any) => def(card.name).types));
          return permanentTypes.filter(type => kinds.has(type)).length >= 4
            ? null
            : 'There need to be four or more permanent types among cards in your graveyard.';
        },
      },
    );
  });
  defineCard('Itlimoc, Cradle of the Sun', cardDef =>
    manaAbility(cardDef, row(cardDef, 'for each creature'), (game, _source, ctx) =>
      creatures(game, ctx.ctrl).map(() => ['G']),
    ),
  );
  // Puts cards on the bottom of a library in the order their owner chooses.
  const bottomInOrder = (game: G, me: number, cards: any[]) => {
    if (cards.length < 2) {
      game.players[me].library.push(...cards);
      return;
    }
    game.choose(
      me,
      `Put ${names(cards)} on the bottom of your library: list them all, and the first you list goes on the bottom first.`,
      cards.map((card: any) => ({ id: card.id, label: card.name })),
      cards.length,
      cards.length,
      (ids: string[]) => {
        for (const id of ids) {
          game.players[me].library.push(cards.find((card: any) => card.id === id));
        }
      },
      true,
    );
  };
  defineCard('Growing Rites of Itlimoc // Itlimoc, Cradle of the Sun', cardDef => {
    enters(
      cardDef,
      'enters',
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 4);
        if (!top.length) {
          return;
        }
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. You may reveal a creature card from among them and put it into your hand.`,
          top.filter((card: any) => def(card.name).types.includes('creature')),
          0,
          1,
          (cards: any[]) => {
            for (const card of cards) {
              top.splice(top.indexOf(card), 1);
              game.event(`${player.name} reveals ${card.name}.`);
              player.hand.push(card);
            }
            bottomInOrder(game, ctx.ctrl, top);
          },
        );
      }),
    );
    const four = (game: G, me: number) => creatures(game, me).length >= 4;
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => four(game, ctx.ctrl) && game.exec({ op: 'transform', t: 'self' }, ctx)),
      ),
      { when: (game, self, event) => event.player === self.ctrl && four(game, self.ctrl) },
    );
  });
  defineCard('Itzquinth, Firstborn of Gishath', cardDef => {
    const line = row(cardDef, 'you may pay');
    const [first, second] = halves(rest(line));
    // The two targets can't be the same creature, which the shared group shows in the view.
    const yourDinosaur = pickOf(
      'a Dinosaur you control',
      (game, permanent, ctrl) => permanent.ctrl === ctrl && dinosaur(game, permanent),
    );
    const strike = makeMode(
      rest(second),
      [
        { ...yourDinosaur, group: 'pair' },
        { ...battlefield('creature'), group: 'pair' },
      ],
      fn((game, ctx) => {
        const [biter, bitten] = ctx.targets.map((id: string | null) => game.perm(id));
        // The Dinosaur is the source of the damage, so its colours and its other abilities count.
        if (biter && bitten) {
          game.damagePerm(bitten, game.power(biter), game.kws(biter), biter.ctrl, biter);
        }
      }),
    );
    strike.check = (_game, _ctrl, targets) =>
      targets[0] && targets[0] === targets[1] ? 'Choose another creature.' : null;
    trig(
      cardDef,
      'etb',
      makeMode(first, [], {
        op: 'ifDo',
        may: true,
        reflex: true,
        text: first,
        cost: { mana: parseCost('{2}') },
        after: strike,
      }),
    );
  });
  defineCard('Deepfathom Echo', cardDef => {
    const line = row(cardDef, 'beginning of combat');
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(line),
        [],
        exploreSelf,
        fn((game, ctx) => {
          const echo = game.perm(ctx.source);
          if (!echo) {
            return;
          }
          game.pickPerms(
            ctx.ctrl,
            'You may have it become a copy of another creature you control until end of turn.',
            creatures(game, ctx.ctrl).filter((x: any) => x !== echo),
            0,
            1,
            ([other]: any[]) => {
              if (other) {
                game.becomeCopy(echo, other, { until: endOfTurn(game) });
              }
            },
          );
        }),
      ),
    );
  });
  // Where the creature it is attacking a player with goes: that player, or a planeswalker they control.
  const joinAttack = (game: G, permanent: any, then: () => void = () => {}) => {
    permanent.tapped = true;
    if (!game.combat) {
      then();
      return;
    }
    const opp = 1 - permanent.ctrl;
    const walkers = mine(game, opp, (x: any) => game.hasType(x, 'planeswalker'));
    const join = (target?: string) => {
      game.combat.attackers.push({ id: permanent.id, blockers: [], blocked: game.step !== 'declareAttackers', target });
      game.event(`${game.label(permanent)} enters tapped and attacking.`);
      then();
    };
    if (!walkers.length) {
      join();
      return;
    }
    game.choose(
      permanent.ctrl,
      `Which is ${game.label(permanent)} attacking?`,
      [{ id: `P${opp}`, label: game.pname(opp) }, ...walkers.map((x: any) => ({ id: x.id, label: game.label(x) }))],
      1,
      1,
      ([id]: string[]) => join(id === `P${opp}` ? undefined : id),
    );
  };
  // The permanents last seen with an ability that reads them after they may have left (last known information).
  const lastSeen = new WeakMap<object, Map<string, any>>();
  defineCard('Anim Pakal, Thousandth Moon', cardDef => {
    const gnome = tokenName('Gnome', 1, 1, [], ['Gnome'], true, []);
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          const pakal = game.perm(ctx.source) ?? lastSeen.get(game)?.get(ctx.source);
          if (!pakal) {
            return;
          }
          if (game.here(pakal)) {
            game.putCounters(pakal, '+1/+1', 1, false, ctx.ctrl);
          }
          const n = pakal.counters['+1/+1'] ?? 0;
          game.createTokens(ctx.ctrl, [{ name: gnome, n, tapped: true }], (made: any[]) => {
            const next = (i: number) => {
              if (i < made.length) {
                joinAttack(game, made[i], () => next(i + 1));
              }
            };
            next(0);
          });
        }),
      ),
      {
        when: (game, self, event) => {
          if (event.player !== self.ctrl) {
            return false;
          }
          if (!lastSeen.has(game)) {
            lastSeen.set(game, new Map());
          }
          lastSeen.get(game)!.set(self.id, self);
          return game.combat.attackers.some((entry: any) => {
            const attacker = game.perm(entry.id);
            return attacker?.ctrl === self.ctrl && !game.subtypes(attacker).includes('Gnome');
          });
        },
      },
    );
  });
  defineCard('The Millennium Calendar', cardDef => {
    trig(
      cardDef,
      'untapStep',
      makeMode(
        row(cardDef, 'untap step'),
        [],
        fn((game, ctx) => {
          const calendar = game.perm(ctx.source);
          const n = ctx.ev.perms.filter((x: any) => x.ctrl === ctx.ctrl).length;
          if (calendar && n) {
            game.putCounters(calendar, 'time', n, false, ctx.ctrl);
          }
        }),
      ),
      {
        when: (_game, self, event) => event.player === self.ctrl && event.perms.some((x: any) => x.ctrl === self.ctrl),
      },
    );
    const line = row(cardDef, 'Double');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        said(line),
        [],
        fn((game, ctx) => {
          const calendar = game.perm(ctx.source);
          if (calendar?.counters.time) {
            game.putCounters(calendar, 'time', calendar.counters.time, false, ctx.ctrl);
          }
        }),
      ),
    );
    // A state trigger (CR 603.8): it triggers once, and not again while it is waiting or on the stack.
    const thousand = row(cardDef, '1,000 or more');
    trig(
      cardDef,
      'countersPut',
      makeMode(
        thousand,
        [],
        fn((game, ctx) => {
          const calendar = game.perm(ctx.source);
          if (calendar) {
            game.sacrifice(calendar);
          }
          game.life(1 - ctx.ctrl, -1000);
        }),
      ),
      {
        when: (game, self, event) =>
          event.perm === self &&
          (self.counters.time ?? 0) >= 1000 &&
          !game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === 'countersPut') &&
          !game.stack.some((item: any) => item.source === self.id && item.text === thousand),
      },
    );
  });
  defineCard('Bedrock Tortoise', cardDef => {
    flag(cardDef, 'toughnessDamage');
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { kws: ['hexproof'] },
    );
  });
  defineCard('Malicious Eclipse', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          for (const permanent of allCreatures(game)) {
            eot(permanent, { p: -2, t: -2 });
          }
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                graveyard: (inner: G, source: any, _card: any, permanent: any) =>
                  permanent && permanent.ctrl !== source.ctrl && inner.isCreature(permanent) ? 'exile' : undefined,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    ),
  );
  defineCard("Dreadmaw's Ire", cardDef => {
    const text = clean(cardDef);
    const quoted = text.match(/"([^"]+)"/)![1];
    const smash = makeMode(
      rest(quoted),
      [
        {
          zone: 'bf',
          desc: 'an artifact that player controls',
          pick: (game: G, _ctrl: number, _source?: string, event?: any) =>
            mine(game, event?.player, (x: any) => game.hasType(x, 'artifact')).map((x: any) => x.id),
        },
      ],
      { op: 'destroy', t: 0 },
    );
    spell(
      cardDef,
      makeMode(
        text,
        [battlefield('attacking creature')],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) {
            return;
          }
          eot(creature, { p: 2, t: 2, kws: ['trample'] });
          // The ability is the creature's for the rest of the turn, so whoever controls it then controls the trigger.
          game.whenever(creature.ctrl, game.label(creature), 'combatDamage', [smash], {
            test: (event: any) => event.perm === creature && game.here(creature),
          });
          Object.defineProperty(game.turnTrigs.at(-1), 'ctrl', { get: () => creature.ctrl });
        }),
      ),
    );
  });
  const isCreatureCard = (material: any, game: G) =>
    material.perm ? game.isCreature(material.perm) : def(material.card.name).types.includes('creature');
  const ofKind = (game: G, material: any, kind: string) =>
    material.perm ? game.subtypes(material.perm).includes(kind) : def(material.card.name).subtypes.includes(kind);
  // The cards exiled to craft a permanent that are still in exile.
  const craftedCards = (game: G, permanent: any) =>
    (permanent.crafted ?? []).filter((card: any) => game.players[card.owner].exile.includes(card));
  // A craft ability whose materials the compiler cannot read, worded as on the card.
  const craftWith = (cardDef: CardDef, using: any) => {
    const line = row(cardDef, 'Craft with');
    cardDef.activated.push(craft(line, parseCost(line.match(/\{[^ ]*\}$/)![0]), using));
  };
  defineCard('Dread Osseosaur', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    for (const on of ['etb', 'attacks']) {
      trig(cardDef, on, makeMode(rest(line), [], mayMill(2)));
    }
  });
  defineCard('Visage of Dread // Dread Osseosaur', cardDef => {
    craftWith(cardDef, { min: 2, max: 2, ok: (game: G, material: any) => isCreatureCard(material, game) });
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'reveals their hand'),
        [OPP],
        fn((game, ctx) => {
          const opp = Number(ctx.targets[0]?.slice(1));
          const { hand: cards } = game.players[opp];
          game.event(`${game.pname(opp)} reveals ${names(cards)}.`);
          game.pickCards(
            ctx.ctrl,
            `${game.pname(opp)}'s hand: ${names(cards)}. Choose an artifact or creature card to be discarded.`,
            cards.filter((card: any) => ['artifact', 'creature'].some(type => def(card.name).types.includes(type))),
            1,
            1,
            (chosen: any[]) => game.discardCards(opp, chosen, ctx.ctrl),
          );
        }),
      ),
    );
  });
  defineCard('Mastercraft Raptor', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      craftedCards(game, permanent).reduce((sum: number, card: any) => sum + (def(card.name).power ?? 0), 0),
      cardDef.toughness ?? 0,
    ];
  });
  defineCard("Saheeli's Lattice // Mastercraft Raptor", cardDef =>
    craftWith(cardDef, { min: 1, ok: (game: G, material: any) => ofKind(game, material, 'Dinosaur') }),
  );
  const craftColors = (game: G, permanent: any) =>
    [...new Set<string>(craftedCards(game, permanent).flatMap((card: any) => def(card.name).colors))].sort();
  defineCard('Sunbird Effigy', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      craftColors(game, permanent).length,
      craftColors(game, permanent).length,
    ];
    manaAbility(cardDef, row(cardDef, 'For each color'), (game, source) =>
      source ? craftColors(game, source).map(color => [color]) : [],
    );
  });
  defineCard('Sunbird Standard // Sunbird Effigy', cardDef => craftWith(cardDef, { min: 1 }));
  defineCard('The Grim Captain', cardDef => {
    const line = row(cardDef, 'attacks');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const opp = 1 - ctx.ctrl;
          game.pickPerms(
            opp,
            'Sacrifice a nonland permanent.',
            mine(game, opp, (x: any) => !game.hasType(x, 'land') && game.canSacrifice(x)),
            1,
            1,
            ([x]: any[]) => x && game.sacrifice(x),
          );
        }),
        fn((game, ctx) => {
          const captain = game.perm(ctx.source);
          const options = captain
            ? craftedCards(game, captain).filter((card: any) => def(card.name).types.includes('creature'))
            : [];
          game.pickCards(
            ctx.ctrl,
            'You may put an exiled creature card used to craft it onto the battlefield tapped and attacking.',
            options,
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              game.enter(card, ctx.ctrl, { tapped: true, afterEntering: (entered: any) => joinAttack(game, entered) });
            },
          );
        }),
      ),
    );
  });
  defineCard('Throne of the Grim Captain // The Grim Captain', cardDef =>
    craftWith(cardDef, {
      min: 4,
      kinds: ['Dinosaur', 'Merfolk', 'Pirate', 'Vampire'].map(kind => ({
        name: kind,
        ok: (game: G, material: any) => ofKind(game, material, kind),
      })),
    }),
  );
  defineCard('The Tomb of Aclazotz', cardDef => {
    const line = row(cardDef, 'graveyard this turn');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          // One creature spell: the permission is over once it is used.
          let used = false;
          const over = thisTurn(game);
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                permit: (inner: G, _source: any, me: number) => {
                  const { graveyard } = inner.players[me];
                  return graveyard
                    .filter((card: any) => def(card.name).types.includes('creature'))
                    .map((card: any) => ({
                      c: card,
                      zone: graveyard,
                      spellOnly: true,
                      finality: true,
                      adds: { add: ['Vampire'] },
                      ends: () => used,
                      onUse: () => {
                        used = true;
                      },
                    }));
                },
              },
            },
            (inner: G) => used || over(inner),
          );
        }),
      ),
    );
  });
  defineCard("Tarrian's Journal // The Tomb of Aclazotz", cardDef => {
    const line = row(cardDef, 'Discard your hand');
    ability(
      cardDef,
      line,
      {
        mana: line.slice(0, line.indexOf(',')),
        tap: true,
        extra: {
          can: () => true,
          pay: (game: G, _holder: any, me: number, _paid: any, next: () => void) => {
            game.discardCards(me, [...game.players[me].hand], me);
            next();
          },
        },
      },
      makeMode(said(line), [], { op: 'transform', t: 'self' }),
    );
  });
  defineCard('Thousand Moons Infantry', cardDef => {
    cardDef.keywords.push("untap during each other player's untap step");
  });
  defineCard('Rampaging Ceratops', cardDef => {
    cardDef.keywords.push("can't be blocked except by three or more creatures");
  });

  // ------------------------------------------------------------------ mana abilities and what paid for a spell

  // Whether mana a permanent made was spent to cast the spell on the stack (see StackItem's `manaSources`).
  const paidBy = (item: any, source: any) => (item?.manaSources ?? []).some((made: any) => made.id === source.id);
  // A spell on the stack, as "a permanent spell" and "an artifact or creature spell" describe it.
  const spellIs = (event: any, test: (cardDef: CardDef) => boolean) => !!event.d && test(event.d);
  // "Whenever you cast a ... spell using mana produced by ~".
  const castUsing = (cardDef: CardDef, test: (spell: CardDef) => boolean, mode: Mode) =>
    trig(cardDef, 'cast', mode, {
      when: (_game, source, event) =>
        event.player === source.ctrl && spellIs(event, test) && paidBy(event.item, source),
    });
  const held = (source: any, permanent: any) => !!permanent && permanent.id === source.attached;
  defineCard('Petrify', cardDef => {
    const line = row(cardDef, 'Enchanted');
    hooks(cardDef).attack = (_game, source, attacker) => (held(source, attacker) ? line : null);
    hooks(cardDef).block = (_game, source, _attacker, blocker) => (held(source, blocker) ? line : null);
    hooks(cardDef).cantActivate = (_game, source, _me, holder) => (held(source, holder) ? line : null);
  });
  defineCard('Braided Net // Braided Quipu', cardDef => {
    const entering = row(cardDef, 'enters with');
    const n = +(['one', 'two', 'three', 'four'].indexOf(entering.match(/with (\w+)/)![1]) + 1);
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'net', n);
    const line = row(cardDef, 'Remove a net counter');
    const [, lock] = after(line).split(/(?<=\.) /);
    ability(
      cardDef,
      line,
      {
        tap: true,
        extra: {
          can: (_game: G, permanent: any) => (permanent.counters.net ?? 0) > 0,
          pay: (_game: G, permanent: any, _me: number, _paid: any, next: () => void) => {
            permanent.counters.net -= 1;
            next();
          },
        },
      },
      makeMode(
        after(line),
        [
          pickOf(
            'another nonland permanent',
            (game, permanent, _ctrl, source) => permanent.id !== source && !game.hasType(permanent, 'land'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          // For as long as it remains tapped: once it untaps or leaves, the rule is over for good.
          let over = false;
          game.restrict({
            until: (inner: G) => {
              over ||= !inner.here(permanent) || !permanent.tapped;
              return over;
            },
            activate: (inner: G, _me: number, holder: any) =>
              holder === permanent ? `${inner.label(permanent)}: ${lock.replace(/^Its/, 'its')}` : null,
          });
        }),
      ),
    );
  });
  defineCard('Braided Quipu', cardDef => {
    const line = row(cardDef, 'Draw');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, artifacts(game, ctx.ctrl));
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          const { library } = game.players[self.card.owner];
          const { card, token } = self;
          game.leave(self, 'top');
          // Third from the top, or on the bottom of a library with fewer than two other cards.
          if (!token && library[0] === card) {
            library.splice(Math.min(2, library.length - 1), 0, library.shift());
          }
        }),
      ),
    );
  });
  defineCard('Bat Colony', cardDef => {
    const bat = tokenName('Bat', 1, 1, ['B'], ['Bat'], false, ['flying']);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          // How it was cast is read as it last existed, so the Bats come even if it has left the battlefield.
          const self = ctx.ev?.perm ?? game.perm(ctx.source);
          const fromCaves = (self?.cast?.manaSources ?? []).filter((made: any) => made.types.includes('Cave')).length;
          if (fromCaves) {
            game.exec({ op: 'token', n: fromCaves, token: bat }, ctx);
          }
        }),
      ),
    );
    const line = row(cardDef, 'Cave you control enters');
    trig(
      cardDef,
      'enters',
      { ...scripted(rest(line)), text: line },
      {
        when: (game, source, event) => event.perm.ctrl === source.ctrl && game.subtypes(event.perm).includes('Cave'),
      },
    );
  });
  defineCard('Forgotten Monument', cardDef => {
    // ponytail: the given ability pays costs automatically or by naming the Cave in "mana"; it is not listed as an
    // ability to activate on its own, so its mana cannot be put in the pool ahead of time.
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent !== source &&
      permanent.ctrl === source.ctrl &&
      game.subtypes(permanent).includes('Cave') && [{ colors: ['W', 'U', 'B', 'R', 'G'], life: 1 }];
  });
  // The white Gnome Soldier artifact creature token, whose power and toughness are each the number of artifacts
  // and/or creatures its controller controls.
  const gnomeSoldier = (cardDef: CardDef) =>
    namedToken('Gnome Soldier', {
      types: ['artifact', 'creature'],
      subtypes: ['Gnome', 'Soldier'],
      colors: ['W'],
      typeLine: 'Token Artifact Creature — Gnome Soldier',
      text: row(cardDef, 'Gnome Soldier').match(/"([^"]+)"/)![1],
      h: {
        base: (game, permanent) => {
          const n = mine(game, permanent.ctrl, x => artOrCreature(game, x)).length;
          return [n, n];
        },
      },
    });
  defineCard('Barracks of the Thousand', cardDef => {
    const gnome = gnomeSoldier(cardDef);
    castUsing(
      cardDef,
      cast => cast.types.includes('artifact') || cast.types.includes('creature'),
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, gnome)),
      ),
    );
  });
  defineCard('Thousand Moons Smithy // Barracks of the Thousand', cardDef => {
    const gnome = gnomeSoldier(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, gnome)),
      ),
    );
    const line = row(cardDef, 'first main phase');
    const n = 5;
    trig(
      cardDef,
      'main1',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const untapped = mine(game, ctx.ctrl, x => !x.tapped && artOrCreature(game, x));
          if (untapped.length < n) {
            return;
          }
          game.may(ctx.ctrl, `Tap ${n} untapped artifacts and/or creatures you control to transform it?`, () =>
            game.pickPerms(ctx.ctrl, `Choose ${n} to tap.`, untapped, n, n, (list: any[]) => {
              for (const permanent of list) {
                game.tap(permanent);
              }
              transformSelf(game, ctx);
            }),
          );
        }),
      ),
    );
  });
  defineCard('The Myriad Pools', cardDef => {
    castUsing(
      cardDef,
      isPermanent,
      makeMode(
        row(cardDef, 'Whenever'),
        [
          pickOf(
            'another permanent you control',
            (_game, permanent, ctrl, source) => permanent.ctrl === ctrl && permanent.id !== source,
            true,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const { item } = ctx.ev;
          if (permanent) {
            game.becomeCopy(permanent, item.face ?? item.card.name, { until: endOfTurn(game) });
          }
        }),
      ),
    );
  });
  defineCard('The Everflowing Well // The Myriad Pools', cardDef => {
    const deep = (game: G, me: number) => sunk(game, me) >= 8;
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => deep(game, ctx.ctrl) && transformSelf(game, ctx)),
      ),
      { when: (game, self, event) => event.player === self.ctrl && deep(game, self.ctrl) },
    );
  });
  defineCard('Tecutlan, the Searing Rift', cardDef => {
    castUsing(
      cardDef,
      isPermanent,
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => discover(game, ctx.ctrl, spellMv(ctx.ev.item, ctx.ev.d))),
      ),
    );
  });
  defineCard("Brass's Tunnel-Grinder // Tecutlan, the Searing Rift", cardDef => {
    const rummage = row(cardDef, 'enters');
    trig(
      cardDef,
      'etb',
      makeMode(
        rummage,
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            `${rest(rummage)} Choose the cards to discard.`,
            hand,
            0,
            hand.length,
            (cards: any[]) => {
              game.discardCards(ctx.ctrl, cards, ctx.ctrl);
              game.draw(ctx.ctrl, cards.length + 1);
            },
          );
        }),
      ),
    );
    descendEnd(
      cardDef,
      makeMode(
        '',
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, 'bore', 1, false, ctx.ctrl);
          if ((self.counters.bore ?? 0) < 3) {
            return;
          }
          delete self.counters.bore;
          game.transform(self);
        }),
      ),
    );
  });
  defineCard('Echoing Deeps', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickCards(
        ctrl,
        `You may have ${cardDef.name} enter tapped as a copy of a land card in a graveyard. Choose nothing to have it enter as itself.`,
        game.players
          .flatMap((player: any) => player.graveyard)
          .filter((card: any) => def(card.name).types.includes('land')),
        0,
        1,
        ([card]: any[]) => enter(card ? { as: card.name, tapped: true, except: { add: ['Cave'] } } : {}),
      );
  });
  defineCard('Fabrication Foundry', cardDef => {
    artifactMana(cardDef);
    const line = row(cardDef, 'Return target');
    // The other artifacts its controller could exile, and whether some of them total exactly X in mana value.
    const others = (game: G, permanent: any, me: number) =>
      mine(game, me, each => each !== permanent && game.hasType(each, 'artifact'));
    const reaches = (values: number[], x: number) => {
      let sums = new Set<number>();
      for (const value of values) {
        sums = new Set([...sums, value, ...[...sums].map(sum => sum + value)]);
      }
      return sums.has(x);
    };
    const mvOf = (game: G, permanent: any) => game.defOf(permanent).mv;
    const exile = {
      definesX: true,
      can: (game: G, permanent: any, me: number, x?: number) => {
        const values = others(game, permanent, me).map((each: any) => mvOf(game, each));
        return x === undefined ? values.length > 0 : reaches(values, x);
      },
      pay: (game: G, permanent: any, me: number, paid: any, next: () => void) => {
        const x = paid.x ?? 0;
        const ask = (short = '') =>
          game.pickPerms(
            me,
            `${short}Exile one or more other artifacts you control with total mana value ${x}.`,
            others(game, permanent, me),
            1,
            others(game, permanent, me).length,
            (chosen: any[]) => {
              const total = chosen.reduce((sum, each) => sum + mvOf(game, each), 0);
              if (total !== x) {
                ask(`Those artifacts have a total mana value of ${total}, not ${x}. `);
                return;
              }
              for (const each of chosen) {
                game.leave(each, 'exile');
              }
              next();
            },
          );
        ask();
      },
    };
    const target = graveyardTarget('artifact card in your graveyard', found => found.types.includes('artifact'));
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true, extra: exile },
      {
        ...makeMode(
          after(line),
          [target],
          fn((game, ctx) => {
            const card = game.gyCard(ctx.targets[0]);
            if (card && game.take(card)) {
              game.enter(card, ctx.ctrl);
            }
          }),
        ),
        check: (game: G, _ctrl: number, chosen: (string | null)[], _ev: any, x?: number) => {
          const card = game.gyCard(chosen[0]);
          return card && def(card.name).mv > (x ?? 0)
            ? `${card.name} has mana value ${def(card.name).mv}, more than X = ${x ?? 0}.`
            : null;
        },
      },
      { sorcery: true },
    );
  });
  defineCard('Quintorius Kand', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(rest(row(cardDef, 'from exile')), [], { op: 'damage', n: 2, each: 'opp' }, { op: 'life', n: 2 }),
      { when: (_game, self, event) => event.player === self.ctrl && event.item.from === 'exile' },
    );
    const third = row(cardDef, /^−3: /);
    ability(cardDef, third, { loyalty: -3 }, makeMode(rest(third), [], discoverFx(+third.match(/Discover (\d+)/)![1])));
    const last = row(cardDef, /^−6: /);
    ability(
      cardDef,
      last,
      { loyalty: -6 },
      {
        ...makeMode(
          rest(last),
          [graveyardTarget('a card in your graveyard', () => true, true, true)],
          fn((game, ctx) => {
            const cards = [...new Set<string>(ctx.targets.filter(Boolean))]
              .map(id => game.gyCard(id))
              .filter((card: any) => card && card.owner === ctx.ctrl && game.take(card));
            for (const card of cards) {
              game.players[card.owner].exile.push(card);
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
            }
            if (!cards.length) {
              return;
            }
            game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)}.`);
            game.exec({ op: 'mana', out: cards.map(() => ['R']) }, ctx);
          }),
        ),
        slots: 'candidates',
      },
    );
  });
  defineCard('The Enigma Jewel // Locus of Enlightenment', cardDef => {
    manaAbility(cardDef, row(cardDef, 'Spend this mana only'), () => [['C'], ['C']], {
      only: (tags: string[]) => tags.includes('ability'),
    });
    craftWith(cardDef, {
      min: +row(cardDef, 'Craft with')
        .match(/with (\w+) or more/)![1]
        .replace('four', '4'),
      // Mana abilities and equip count as activated abilities, though the engine keeps them apart from `activated`.
      ok: (game: G, material: any) => {
        if (material.perm) {
          const { perm } = material;
          return !game.hasType(perm, 'land') && (game.abilities(perm).length > 0 || game.defOf(perm).mana.length > 0);
        }
        const card = def(material.card.name);
        return !isLand(card) && (card.activated.length > 0 || card.mana.length > 0 || !!card.equip);
      },
    });
  });
  defineCard('Locus of Enlightenment', cardDef => {
    // The abilities of the cards it was crafted with, each of them once each turn (see abilitiesOf).
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent === source
        ? { names: craftedCards(game, source).map((card: any) => card.name), once: true }
        : undefined;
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
      { when: (_game, self, event) => event.player === self.ctrl && !event.mana },
    );
  });
  // Three times as many creature tokens; its Temple transforms back once three or more creatures attacked this turn.
  defineCard('Ojer Taq, Deepest Foundation // Temple of Civilization', cardDef =>
    moreTokens(cardDef, 3, (game, spec) => game.tokenTypes(spec).includes('creature')),
  );
  temple(
    'Temple of Civilization',
    (game, me) =>
      new Set(game.turnLog.attacks.filter((entry: any) => entry.player === me).map((entry: any) => entry.perm)).size >=
      3,
    'You need to have attacked with three or more creatures this turn.',
  );
  defineCard('Kitesail Larcenist', cardDef => {
    const line = row(cardDef, 'for each player');
    const treasure = def('Treasure');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [
          battlefield('other artifact or creature you control', { optional: true }),
          battlefield('artifact or creature an opponent controls', { optional: true }),
        ],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          const chosen = ctx.targets.map((id: string) => game.perm(id)).filter(Boolean);
          for (const permanent of chosen) {
            // For as long as the Larcenist stays: an artifact with the Treasure's subtype and mana ability, and no
            // other card types or abilities.
            const change = { p: 0, t: 0, kws: [], blank: true, types: ['artifact'], subs: treasure.subtypes };
            permanent.perma = [...(permanent.perma ?? []), change];
            (self.onLeave ??= []).push(() => {
              permanent.perma = permanent.perma.filter((mod: any) => mod !== change);
            });
          }
          // The mana ability is part of this resolved effect, so it is a rule of its own rather than a hook of the
          // Larcenist, which would lose it if the Larcenist lost its abilities.
          if (!chosen.length) {
            return;
          }
          const ids = chosen.map((permanent: any) => permanent.id);
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            { h: { mana: (_inner: G, _source: any, permanent: any) => ids.includes(permanent.id) && treasure.mana } },
            (inner: G) => !inner.here(self),
          );
        }),
      ),
    );
  });
  defineCard('Glowcap Lantern', cardDef => {
    // The two abilities the equipped creature has, as one card it has them from: looking at the top card is the
    // `lookTop` flag, and the explore trigger is the one this set's explorers use.
    const [, attacks] = [...cardDef.text.matchAll(/"([^"]+)"/g)].map(found => found[1]);
    const key = `${cardDef.name} (equipped)`;
    TOKENS[key] ??= {
      ...blank(key),
      flags: ['lookTop'],
      triggers: [
        {
          on: 'attacks',
          when: (_game, permanent, event) => event.perm === permanent,
          modes: [makeMode(attacks.slice(attacks.indexOf(', ') + 2), [], exploreSelf)],
        },
      ],
    };
    hooks(cardDef).abilitiesOf = (_game, source, permanent) =>
      permanent.id === source.attached ? { names: [key], triggered: true } : undefined;
  });

  // ------------------------------------------------------------------ excess damage and attack history

  defineCard('Magmatic Galleon', cardDef => {
    withCrew(cardDef, 2);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const [self, target] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          const kws = self ? game.kws(self) : (game.lki(ctx.source)?.kws ?? ctx.kws);
          if (target) {
            game.damagePerm(target, 5, kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
    trig(cardDef, 'damageDealt', makeMode(rest(row(cardDef, 'excess')), [], { op: 'token', n: 1, token: 'Treasure' }), {
      // "damageDealt" comes once for each source, so the Treasure is made once for each batch of damage.
      when: (game, self, event) => {
        if (event.combat || self.galleonBatch === event.damageBatch) {
          return false;
        }
        const excess = event.hits.some(
          (each: any) => each.perm && each.perm.ctrl !== self.ctrl && each.excess > 0 && game.isCreature(each.perm),
        );
        if (excess) {
          self.galleonBatch = event.damageBatch;
        }
        return excess;
      },
    });
  });
  defineCard('Sandswirl Wanderglyph', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'casts a spell')),
        [],
        fn((game, ctx) => {
          const [me, them] = [ctx.ctrl, ctx.ev.player];
          game.restrictions.push({
            until: thisTurn(game),
            attack: (_inner: G, attacker: any, target: any) =>
              attacker.ctrl === them && (target === me || (typeof target !== 'number' && target.ctrl === me))
                ? `${game.pname(them)} can't attack ${game.pname(me)} or their planeswalkers this turn.`
                : null,
          });
        }),
      ),
      { when: (game, self, event) => event.player !== self.ctrl && game.active === event.player },
    );
    // The turn's log of attacks holds what each attacked, so it still counts once the creature or the planeswalker
    // has gone.
    hooks(cardDef).cantCast = (game, source, playerIndex) =>
      playerIndex !== source.ctrl &&
      game.turnLog.attacks.some(
        (attack: any) =>
          attack.player === playerIndex &&
          (attack.target === source.ctrl ||
            (typeof attack.target === 'string' &&
              (game.perm(attack.target) ?? game.lki(attack.target))?.ctrl === source.ctrl)),
      )
        ? `${game.pname(playerIndex)} attacked ${game.pname(source.ctrl)} this turn and can't cast spells.`
        : null;
  });
  defineCard('Unstable Glyphbridge // Sandswirl Wanderglyph', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const kept = new Set<any>();
          // The controller chooses for each player in turn order, then everything else is destroyed at once.
          const pick = (i: number) => {
            if (i > 1) {
              game.destroyAll(game.battlefield.filter((x: any) => game.isCreature(x) && !kept.has(x)));
              return;
            }
            const who = (ctx.ctrl + i) % 2;
            const options = mine(game, who, x => game.isCreature(x) && game.power(x) <= 2);
            game.pickPerms(
              ctx.ctrl,
              `Choose the creature of ${game.pname(who)} to keep.`,
              options,
              1,
              1,
              ([chosen]: any[]) => {
                if (chosen) {
                  kept.add(chosen);
                }
                pick(i + 1);
              },
            );
          };
          pick(0);
        }),
      ),
      // An intervening "if": only when it was cast.
      { when: (_game, self, event) => event.perm === self && !!self.cast },
    ),
  );

  // ------------------------------------------------------------------ dying, tapping and exploring together

  // The subtypes a permanent has, or had as it last existed if it has left the battlefield (CR 603.10a).
  const typesThen = (game: G, permanent: any): string[] =>
    game.here(permanent) ? game.subtypes(permanent) : (game.lki(permanent.id)?.types ?? []);
  defineCard('The Skullspore Nexus', cardDef => {
    const line = row(cardDef, 'die, create');
    // Those of the creatures that died together that were nontoken creatures this permanent's controller controlled.
    const theirs = (self: any, event: any) =>
      event.lkis.filter((lki: any) => !lki.token && lki.ctrl === self.ctrl && lki.creature);
    trig(
      cardDef,
      'creaturesDied',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const total = theirs({ ctrl: ctx.ctrl }, ctx.ev).reduce((sum: number, lki: any) => sum + lki.power, 0);
          const name = tokenName('Fungus Dinosaur', 0, 0, ['G'], ['Fungus', 'Dinosaur'], false, []);
          game.createTokens(ctx.ctrl, [{ name, n: 1, opts: { perma: [{ base: [total, total] }] } }]);
        }),
      ),
      { when: (_game, self, event) => theirs(self, event).length > 0 },
    );
    const double = row(cardDef, 'Double target');
    ability(
      cardDef,
      double,
      { mana: double.slice(0, double.indexOf(',')), tap: true },
      makeMode(
        said(double),
        [battlefield('creature')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            eot(target, { p: game.power(target) });
          }
        }),
      ),
    );
  });
  defineCard('Deeproot Pilgrimage', cardDef => {
    const line = row(cardDef, 'become tapped');
    trig(cardDef, 'tappedTogether', scripted(`C${rest(line).slice(1)}`), {
      when: (game, self, event) =>
        event.perms.some(
          (permanent: any) =>
            permanent.ctrl === self.ctrl && !permanent.token && typesThen(game, permanent).includes('Merfolk'),
        ),
    });
  });
  defineCard('Roaming Throne', cardDef => {
    chooseCreatureType(cardDef);
    // The chosen type is added to its subtypes, which a boost cannot change.
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent === source && !!source.note && { add: [source.note] };
    hooks(cardDef).trigX = (game, source, permanent) =>
      source.note &&
      permanent !== source &&
      permanent.ctrl === source.ctrl &&
      (game.here(permanent) ? game.isCreature(permanent) : game.lki(permanent.id)?.creature) &&
      typesThen(game, permanent).includes(source.note)
        ? 1
        : 0;
  });
  defineCard('Merfolk Cave-Diver', cardDef =>
    trig(cardDef, 'explored', scripted(rest(row(cardDef, 'explores'))), {
      when: (_game, self, event) => event.perm.ctrl === self.ctrl,
    }),
  );
  defineCard('Nicanzil, Current Conductor', cardDef => {
    const land = row(cardDef, 'explores a land');
    trig(
      cardDef,
      'explored',
      makeMode(
        land,
        [],
        fn((game, ctx) => {
          const lands = game.players[ctx.ctrl].hand.filter((card: any) => isLand(def(card.name)));
          game.pickCards(ctx.ctrl, `${rest(land)} Choose up to one.`, lands, 0, 1, ([card]: any[]) => {
            if (card && game.take(card)) {
              game.enter(card, ctx.ctrl, { tapped: true });
            }
          });
        }),
      ),
      { when: (_game, self, event) => event.perm.ctrl === self.ctrl && event.land },
    );
    trig(cardDef, 'explored', scripted(rest(row(cardDef, 'explores a nonland'))), {
      when: (_game, self, event) => event.perm.ctrl === self.ctrl && !!event.card && !event.land,
    });
  });
  defineCard('Mycoid Maze', cardDef => {
    const line = row(cardDef, 'Look at the top four');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(',')), tap: true },
      makeMode(
        said(line),
        [],
        fn((game, ctx) =>
          lookTake(game, ctx.ctrl, 4, 'bottom', { test: (found: CardDef) => found.types.includes('creature') }),
        ),
      ),
    );
  });
  defineCard('Twists and Turns // Mycoid Maze', cardDef => {
    // "If a creature you control would explore, instead you scry 1, then that creature explores."
    hooks(cardDef).explore = (game, source, permanent, explores) => {
      if (permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      game.queue.unshift(
        () => scry(game, source.ctrl, 1),
        () => explores(),
      );
      return true;
    };
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters, target'), [yourCreature()], exploreTarget));
    const seven = (game: G, me: number) => game.lands(me).length >= 7;
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'seven or more lands'),
        [],
        fn((game, ctx) => {
          if (seven(game, ctx.ctrl)) {
            transformSelf(game, ctx);
          }
        }),
      ),
      { when: (game, self, event) => event.perm.ctrl === self.ctrl && seven(game, self.ctrl) },
    );
  });
}

export const lci: SetPlugin = {
  code: 'lci',
  name: 'The Lost Caverns of Ixalan',
  requires: ['standard'],
  data: false,
  mechanics: [crew, rebound],
  cards: finishCards,
};
