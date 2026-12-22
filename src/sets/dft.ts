// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, CardDef, Mode, TargetSpec, Trigger } from '../cards.ts';
import { CARDS, def, KEYWORDS, parseCost, script, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { creatureWhile, whileCreature } from '../mechanics/creatureWhile.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { exhaust, REFUEL } from '../mechanics/exhaust.ts';
import { isSaddled, saddle, saddlers, withSaddle } from '../mechanics/saddle.ts';
import { maxSpeed, setSpeed, speed, speedOf, withEngines } from '../mechanics/speed.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  blankWhile,
  boost,
  bothCosts,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  embalm,
  endOfTurn,
  eot,
  exertCost,
  filterOf,
  flag,
  fn,
  type G,
  hasCounter,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lookAtHand,
  lostControl,
  makeMode,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  oneColorMana,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  tokenFx,
  trig,
} from './shared/index.ts';

// Lines the shared patterns may finish without a card being named in this file.
const AUTO =
  /^(Crew \d+|Saddle \d+|Start your engines!|Affinity for artifacts|(Max speed — |Exhaust — |When |Whenever |At ).*)$/;

type When = NonNullable<Trigger['when']>;
type Extra = NonNullable<Activated['cost']['extra']>;

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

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
  // What a line says after its trigger condition or its cost.
  const rest = (line: string) => {
    const text = line.replace(/^(Max speed|Exhaust) — /, '');
    return text.slice(text.indexOf(/^(When|Whenever|At) /.test(text) ? ', ' : ': ') + 2);
  };
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const ride = (game: G, permanent: any) => sub(game, permanent, 'Mount', 'Vehicle');
  // A creature or a Vehicle, which is what most of this set's cards mean by a thing that can be hit.
  const body = (game: G, permanent: any) => game.isCreature(permanent) || sub(game, permanent, 'Vehicle');
  const self = (game: G, ctx: Ctx) => game.perm(ctx.source);
  // The player puts cards somewhere "in any order": with two or more, they list them, the first one uppermost.
  const inOrder = (game: G, playerIndex: number, cards: any[], where: string, then: (ordered: any[]) => void) =>
    cards.length < 2
      ? then(cards)
      : game.choose(
          playerIndex,
          `List these cards in the order they go on the ${where} of your library, the first one uppermost.`,
          cards.map(held => ({ id: held.id, label: held.name })),
          cards.length,
          cards.length,
          (ids: string[]) => then(ids.map(id => cards.find(held => held.id === id))),
        );
  // Scry: the player looks at the top cards, chooses which go to the bottom, and orders both piles.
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
      (sunk: any[]) => {
        player.library.splice(0, top.length);
        inOrder(
          game,
          playerIndex,
          top.filter((seen: any) => !sunk.includes(seen)),
          'top',
          kept =>
            inOrder(game, playerIndex, sunk, 'bottom', ordered => {
              player.library.unshift(...kept);
              player.library.push(...ordered);
            }),
        );
      },
    );
  };
  const mill = (game: G, playerIndex: number, n: number): any[] => {
    const player = game.players[playerIndex];
    const cards = player.library.splice(0, n);
    for (const gone of cards) {
      game.bury(gone);
    }
    game.bump(playerIndex, 'milled', cards.length);
    if (cards.length) {
      game.event(`${player.name} mills ${names(cards)}.`);
    }
    return cards;
  };
  const isType = (cardDef: CardDef, ...types: string[]) =>
    types.some(type => cardDef.types.includes(type) || cardDef.subtypes.includes(type));
  const relics = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => isType(def(card.name), 'artifact', 'creature')).length;
  const artifacts = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => game.hasType(permanent, 'artifact')).length;
  // Affinity for artifacts, as a reduction of the spell's generic cost.
  const affinity = (cardDef: CardDef) => {
    hooks(cardDef).less = (game, playerIndex) => artifacts(game, playerIndex);
  };
  // Returns a card from a graveyard to the battlefield under a player's control.
  const raise = (game: G, cardId: string | null | undefined, ctrl: number, options: any = {}) => {
    const card = game.gyCard(cardId);
    return card && game.take(card) ? game.enter(card, ctrl, options) : undefined;
  };
  // The Vehicle becomes an artifact creature until end of turn, as crewing it would make it.
  const animate = (permanent: any) => eot(permanent, { add: ['creature'] });
  // The Mount becomes saddled until end of turn without a creature saddling it. This is the record saddle.ts
  // keeps on a Mount, and the creatures that saddled it earlier in the turn stay on it.
  const saddleUp = (game: G, mount: any) =>
    Object.assign(mount, { saddle: { turn: game.turn, by: saddlers(game, mount).map((rider: any) => rider.id) } });
  // The Vehicle becomes an artifact creature for as long as it stays on the battlefield.
  const animateForGood = (permanent: any) => {
    permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature'] }];
  };

  // Damage from the spell or ability that is resolving.
  const zap = (game: G, ctx: Ctx, to: any, n: number) => game.damagePerm(to, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
  const burn = (game: G, ctx: Ctx, playerIndex: number, n: number) =>
    game.damagePlayer(playerIndex, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
  const VEHICLE = namedToken('Vehicle 3/2', {
    types: ['artifact'],
    subtypes: ['Vehicle'],
    typeLine: 'Token Artifact — Vehicle',
    power: 3,
    toughness: 2,
  });
  withCrew(def(VEHICLE), 1);

  // ------------------------------------------------------------------ costs

  const discardOne: Extra = {
    can: (game, _permanent, playerIndex) => game.players[playerIndex].hand.length > 0,
    pay: (game, _permanent, playerIndex, _paid, next) =>
      game.pickCards(playerIndex, 'Discard a card.', game.players[playerIndex].hand, 1, 1, (cards: any[]) => {
        game.discardCards(playerIndex, cards);
        next();
      }),
  };
  const payLife = (n: number): Extra => ({
    can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= n,
    pay: (game, _permanent, playerIndex, _paid, next) => {
      game.life(playerIndex, -n);
      next();
    },
  });
  // Sacrifice a permanent you control that passes the test. What was sacrificed is remembered in `paid.def`.
  const sacrifice = (what: string, test: (game: G, other: any, permanent: any) => boolean): Extra => {
    const able = (game: G, playerIndex: number, permanent: any) =>
      mine(game, playerIndex, other => test(game, other, permanent) && game.canSacrifice(other));
    return {
      can: (game, permanent, playerIndex) => able(game, playerIndex, permanent).length > 0,
      pay: (game, permanent, playerIndex, paid, next) =>
        game.pickPerms(
          playerIndex,
          `Choose ${what} to sacrifice.`,
          able(game, playerIndex, permanent),
          1,
          1,
          ([other]: any[]) => {
            if (other) {
              Object.assign(paid, { def: game.defOf(other), subtypes: game.subtypes(other) });
              game.leave(other, 'graveyard');
            }
            next();
          },
        ),
    };
  };
  // {X} in the cost of an ability: the player chooses X and pays it after the rest of the cost. X is kept in
  // `paid.x`. `exclude` names a permanent whose mana cannot pay, which is the ability's own source.
  const payX = (then?: Extra): Extra => ({
    can: (game, permanent, playerIndex) => then?.can(game, permanent, playerIndex) ?? true,
    pay: (game, permanent, playerIndex, paid, next) => {
      const exclude = permanent.id ? [permanent.id] : [];
      let most = 0;
      while (game.plan(playerIndex, { generic: most + 1, pips: [] }, 0, exclude)) {
        most += 1;
      }
      const done = () => (then ? then.pay(game, permanent, playerIndex, paid, next) : next());
      game.choose(
        playerIndex,
        'Choose the value of X. You pay that much more mana.',
        Array.from({ length: most + 1 }, (_, i) => ({ id: `${i}`, label: `X = ${i}` })),
        1,
        1,
        ([id]: string[]) => {
          Object.assign(paid, { x: +id });
          game.pay(playerIndex, game.plan(playerIndex, { generic: +id, pips: [] }, 0, exclude));
          done();
        },
      );
    },
  });
  // Reads the cost half of an activated ability's line. Returns nothing when a part of it needs writing by hand.
  const costOf = (text: string): { cost: Activated['cost']; x: boolean } | undefined => {
    const cost: Activated['cost'] = {};
    let hasX = false;
    for (const part of text.split(', ')) {
      if (part === '{T}') {
        cost.tap = true;
      } else if (part === 'Sacrifice ~') {
        cost.sac = true;
      } else if (/^(\{[^}]+\})+$/.test(part)) {
        cost.mana = parseCost(part);
        hasX = !!cost.mana.x;
      } else if (part === 'Discard a card') {
        cost.extra = discardOne;
      } else if (/^Pay \d+ life$/.test(part)) {
        cost.extra = payLife(+part.split(' ')[1]);
      } else if (/^Sacrifice another creature or Vehicle$/.test(part)) {
        cost.extra = sacrifice(
          'another creature or Vehicle',
          (game, other, permanent) => other !== permanent && body(game, other),
        );
      } else {
        return undefined;
      }
    }
    if (hasX) {
      cost.extra = payX(cost.extra);
    }
    return { cost, x: hasX };
  };

  // ------------------------------------------------------------------ max speed

  const SPEEDY = /^Max speed — /;
  const needMax = (game: G, _permanent: any, playerIndex: number) =>
    maxSpeed(game, playerIndex) ? null : 'You do not have max speed.';
  const hears =
    (on: string): When =>
    (game, permanent, event) =>
      game.hearsByDefault(on, permanent, event);
  const atMax =
    (when: When): When =>
    (game, permanent, event) =>
      maxSpeed(game, permanent.ctrl) && when(game, permanent, event);
  // A mana ability the permanent has while a condition holds. `out` lists what it adds, one entry for each mana,
  // each entry the colours that mana may be.
  const manaWhile = (
    cardDef: CardDef,
    test: (game: G, permanent: any) => boolean,
    out: (game: G, permanent: any) => string[][],
  ) => {
    const key = `manaWhile:${cardDef.name}:${cardDef.flags?.length ?? 0}`;
    flag(cardDef, key);
    const prev = cardDef.h?.entering;
    hooks(cardDef).entering = (game, permanent) => {
      prev?.(game, permanent);
      game.lasting.push({
        until: (now: G) => !now.here(permanent) && !now.phased.includes(permanent),
        boost: (other: any) =>
          other === permanent && game.defOf(other).flags?.includes(key) && test(game, other)
            ? { p: 0, t: 0, kws: [], mana: out(game, other) }
            : undefined,
      });
    };
  };
  const speedMana = (cardDef: CardDef, out: (game: G, permanent: any) => string[][]) =>
    manaWhile(cardDef, (game, permanent) => maxSpeed(game, permanent.ctrl), out);

  // ------------------------------------------------------------------ lines many cards share

  // Trigger conditions this set repeats, with the events they listen for.
  const youControl: When = (_game, permanent, event) => event.perm.ctrl === permanent.ctrl;
  const saddledNow: When = (game, permanent, event) => event.perm === permanent && isSaddled(game, permanent);
  const CONDITIONS: [RegExp, [string, When?][]][] = [
    [/^When ~ enters, /, [['etb']]],
    [/^Whenever ~ attacks, /, [['attacks']]],
    [/^Whenever ~ enters or attacks, /, [['etb'], ['attacks']]],
    [/^Whenever ~ attacks while saddled, /, [['attacks', saddledNow]]],
    [/^When ~ enters and whenever it attacks while saddled, /, [['etb'], ['attacks', saddledNow]]],
    [/^Whenever you activate an exhaust ability, /, [['exhaust']]],
    [/^Whenever you attack, /, [['attackAny']]],
    [/^At the beginning of combat on your turn, /, [['combat']]],
    [/^At the beginning of your end step, /, [['endStep']]],
    [/^At the beginning of your upkeep, /, [['upkeep']]],
    [/^Whenever you draw a card, /, [['draw']]],
    [/^Whenever a creature you control dies, /, [['creatureDies', youControl]]],
    [
      /^Whenever a nontoken creature you control dies, /,
      [['creatureDies', (game, permanent, event) => youControl(game, permanent, event) && !event.perm.token]],
    ],
  ];
  const kwList = (text: string) => {
    const list = text.toLowerCase().split(/, and |, | and /);
    return list.every(word => KEYWORDS.includes(word)) ? list : undefined;
  };
  // Adds triggers for a line that starts with one of the conditions above and does what `mode` says.
  const listen = (cardDef: CardDef, line: string, mode?: Mode, fast = false): boolean => {
    const found = CONDITIONS.find(([pattern]) => pattern.test(line));
    if (!found) {
      return false;
    }
    const text = line.replace(found[0], '');
    const built = mode ?? script(text.charAt(0).toUpperCase() + text.slice(1));
    if (!built) {
      return false;
    }
    for (const [on, when] of found[1]) {
      trig(cardDef, on, { ...built, text }, fast || when ? { when: fast ? atMax(when ?? hears(on)) : when } : {});
    }
    return true;
  };
  // Tries the patterns this set repeats on one line the compiler could not read. True when the line is done.
  const common = (cardDef: CardDef, line: string): boolean => {
    let found: RegExpMatchArray | null;
    found = line.match(/^Crew (\d+)$/);
    if (found) {
      withCrew(cardDef, +found[1]);
      return true;
    }
    found = line.match(/^Saddle (\d+)$/);
    if (found) {
      withSaddle(cardDef, +found[1]);
      return true;
    }
    if (/^Start your engines!$/.test(line)) {
      withEngines(cardDef);
      return true;
    }
    if (/^Affinity for artifacts$/.test(line)) {
      affinity(cardDef);
      return true;
    }
    const fast = SPEEDY.test(line);
    const text = line.replace(SPEEDY, '');
    if (!fast && /^Exhaust — /.test(line)) {
      const [costText, ...effect] = line.replace(/^Exhaust — /, '').split(': ');
      const read = costOf(costText);
      // "This Vehicle becomes an artifact creature" has no duration, and then it gets counters.
      const wakes = effect[0].match(/^~ becomes an artifact creature\. Put (a|two) \+1\/\+1 counters? on it\.$/);
      const mode = wakes
        ? makeMode(
            effect[0],
            [],
            fn((game, ctx) => {
              const vehicle = self(game, ctx);
              if (!vehicle) {
                return;
              }
              animateForGood(vehicle);
              game.putCounters(vehicle, '+1/+1', wakes[1] === 'a' ? 1 : 2);
            }),
          )
        : script(effect.join(': '));
      if (!read || read.x || !mode) {
        return false;
      }
      // CR 605.1a: one that only adds mana is a mana ability.
      const mana = mode.effects.every(effect2 => effect2.op === 'mana');
      exhaust(cardDef, line, { ...read.cost, mana: costText.match(/^(\{[^T}]+\})+/)?.[0] }, mode, mana ? { mana } : {});
      return true;
    }
    if (listen(cardDef, text, undefined, fast)) {
      return true;
    }
    if (!fast) {
      return false;
    }
    // A static ability of the permanent itself that applies at max speed.
    found = text.match(/^~ (?:gets ([+-]\d+)\/([+-]\d+))?(?: and )?(?:has (.+))?\.$/);
    const kws = found?.[3] ? kwList(found[3]) : [];
    if (found && kws && (found[1] || kws.length)) {
      const [, power = '0', toughness = '0'] = found;
      boost(
        cardDef,
        (game, source, permanent) =>
          source === permanent && maxSpeed(game, source.ctrl) && { p: +power, t: +toughness, kws },
      );
      return true;
    }
    // An ability of the card in its owner's graveyard: pay, exile the card and do what the line says.
    found = text.match(/^((?:\{[^}]+\})+), Exile this card from your graveyard: (.+)$/);
    if (found && script(found[2])) {
      cardDef.zoneAbs ??= [];
      cardDef.zoneAbs.push({
        zone: 'graveyard',
        ab: {
          cost: { mana: parseCost(found[1]), card: 'exile' },
          text: line,
          modes: [scripted(found[2])],
          only: (game, _held, playerIndex) => needMax(game, undefined, playerIndex),
        },
      });
      return true;
    }
    // An activated ability that can be used only at max speed. Mana abilities are written by hand.
    const [costText, ...effect] = text.split(': ');
    const read = effect.length ? costOf(costText) : undefined;
    const sorcery = / Activate only as a sorcery\.$/.test(text);
    const mode = script(effect.join(': ').replace(/ Activate only as a sorcery\.$/, ''));
    if (!read || read.x || !mode || mode.effects.some(effect2 => effect2.op === 'mana')) {
      return false;
    }
    cardDef.activated.push({ cost: read.cost, text: line, modes: [mode], sorcery, only: needMax });
    return true;
  };

  // Finishes a card: the patterns above take the lines they can, and `apply` writes the others. `line` hands
  // over one of the lines still to write, found by a snippet of it, and every line has to be asked for.
  const card = (name: string, apply: (cardDef: CardDef, line: (has: string | RegExp) => string) => void = () => {}) =>
    defineCard(name, cardDef => {
      const left = (cardDef.unsupported ?? '')
        .split(' | ')
        .map(line => line.replace(/\bthis Vehicle\b/gi, '~'))
        .filter(line => line && line !== 'no spell effect' && !common(cardDef, line));
      apply(cardDef, has => {
        const index = left.findIndex(line => (typeof has === 'string' ? line.includes(has) : has.test(line)));
        if (index < 0) {
          throw new Error(`${name}: no unwritten line with ${has}`);
        }
        return left.splice(index, 1)[0];
      });
      if (left.length) {
        throw new Error(`${name}: not written: ${left.join(' | ')}`);
      }
      if (isType(cardDef, 'instant', 'sorcery') && !cardDef.modes?.length) {
        throw new Error(`${name}: no spell effect`);
      }
    });

  // ------------------------------------------------------------------ white

  card('Alacrian Armory', (cardDef, line) => {
    line('Creatures you control');
    cardDef.anthems.push({ p: 0, t: 1, kws: ['vigilance'] });
    const text = line('At the beginning of combat');
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(text),
        [
          pickOf(
            'a Mount or Vehicle you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && ride(game, permanent),
            true,
          ),
        ],
        fn((game, ctx) => {
          const chosen = game.perm(ctx.targets[0]);
          if (!chosen) {
            return;
          }
          if (sub(game, chosen, 'Mount')) {
            saddleUp(game, chosen);
          }
          if (sub(game, chosen, 'Vehicle')) {
            animate(chosen);
          }
        }),
      ),
    );
  });
  card('Bulwark Ox', (cardDef, line) => {
    const text = line('Sacrifice ~');
    ability(
      cardDef,
      text,
      { sac: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl).filter(hasCounter)) {
            eot(creature, { kws: ['hexproof', 'indestructible'] });
          }
        }),
      ),
    );
  });
  card('Collision Course', (cardDef, line) => {
    const text = line('deals X damage');
    line('Destroy target artifact');
    spell(
      cardDef,
      makeMode(
        text,
        [{ zone: 'bf', filter: filterOf('creature') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            zap(game, ctx, target, mine(game, ctx.ctrl, other => body(game, other)).length);
          }
        }),
      ),
      scripted(row(cardDef, 'Destroy target artifact').replace(/^• /, '')),
    );
  });
  card('Guardian Sunmare', (cardDef, line) => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line('search your library')),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a nonland permanent card with mana value 3 or less',
            found => isPermanent(found) && !isLand(found) && found.mv <= 3,
            found => game.enter(found, ctx.ctrl),
          ),
        ),
      ),
      { when: saddledNow },
    );
  });
  card('Guidelight Synergist', (cardDef, line) => {
    line('for each artifact you control');
    boost(cardDef, (game, source, permanent) => source === permanent && { p: artifacts(game, source.ctrl) });
  });
  card('Perilous Snare');
  card("Ride's End", (cardDef, line) => {
    line('costs {3} less');
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? 3 : 0);
  });
  card('Salvation Engine', (cardDef, line) => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line('return up to one target artifact card')),
        [{ zone: 'gy', yours: true, optional: true, filter: { types: ['artifact'] } }],
        fn((game, ctx) => raise(game, ctx.targets[0], ctx.ctrl)),
      ),
    );
  });
  card('Spotcycle Scouter', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('scry 2')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
    );
  });
  card('Tune Up', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('Return target artifact card'),
        [{ zone: 'gy', yours: true, filter: { types: ['artifact'] } }],
        fn((game, ctx) => {
          // afterEntering, since the card may ask a question as it enters (Skyseer's Chariot names a card).
          raise(game, ctx.targets[0], ctx.ctrl, {
            afterEntering: (back: any) => sub(game, back, 'Vehicle') && animateForGood(back),
          });
        }),
      ),
    );
  });
  card('Voyager Glidecar', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('scry 1')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
    );
    const text = line('Tap three other untapped creatures');
    cardDef.activated.push({
      text,
      cost: {
        extra: {
          can: (game, permanent, playerIndex) =>
            creatures(game, playerIndex).filter((other: any) => other !== permanent && !other.tapped).length >= 3,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose three other untapped creatures you control to tap.',
              creatures(game, playerIndex).filter((other: any) => other !== permanent && !other.tapped),
              3,
              3,
              (chosen: any[]) => {
                for (const other of chosen) {
                  game.tap(other);
                }
                next();
              },
            ),
        },
      },
      modes: [
        makeMode(
          rest(text),
          [],
          fn((game, ctx) => {
            const car = self(game, ctx);
            if (!car) {
              return;
            }
            eot(car, { add: ['creature'], kws: ['flying'] });
            game.putCounters(car, '+1/+1', 1);
          }),
        ),
      ],
    });
  });
  card('Voyager Quickwelder', (cardDef, line) => {
    line('Artifact spells you cast');
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.types.includes('artifact') ? -1 : 0;
  });

  // ------------------------------------------------------------------ cycling

  // "When you cycle this card": what each card with such an ability does.
  const cycled = new Map<string, (x: number) => Mode>();
  // Cycling as this set needs it: the card is discarded, so abilities that watch for a discard see it, and the
  // card's own "when you cycle" ability triggers. {X} in a cycling cost is chosen and paid with the rest.
  const recycle = (cardDef: CardDef) => {
    if (!cardDef.cycling || cardDef.cycling.search) {
      return;
    }
    const { cost } = cardDef.cycling;
    const text = row(cardDef, /^Cycling /);
    delete cardDef.cycling;
    const discard: Extra = {
      can: () => true,
      pay: (game, held, playerIndex, paid, next) => {
        game.discardCards(playerIndex, [held.card]);
        game.event(`${game.pname(playerIndex)} cycles ${held.card.name}.`);
        const mode = cycled.get(cardDef.name)?.(paid.x ?? 0);
        if (mode) {
          game.trigQ.push({
            id: game.newId('t'),
            ctrl: playerIndex,
            source: '',
            name: cardDef.name,
            trig: { on: 'cycle', modes: [mode] },
            kws: new Set(cardDef.keywords),
            ev: { player: playerIndex, card: held.card, x: paid.x ?? 0 },
          });
        }
        next();
      },
    };
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'hand',
      ab: {
        cost: { mana: { ...cost, x: undefined }, extra: cost.x ? payX(discard) : discard },
        text,
        modes: [makeMode(text, [], { op: 'draw', n: 1 })],
      },
    });
  };
  const whenCycled = (cardDef: CardDef, mode: Mode | ((x: number) => Mode)) =>
    cycled.set(cardDef.name, typeof mode === 'function' ? mode : () => mode);

  // ------------------------------------------------------------------ blue

  card('Aether Syphon', (cardDef, line) => {
    trig(
      cardDef,
      'draw',
      makeMode(
        rest(line('each opponent mills')),
        [],
        fn((game, ctx) => {
          mill(game, 1 - ctx.ctrl, 2);
        }),
      ),
      { when: atMax(hears('draw')) },
    );
  });
  const SPELL_OF = (...types: string[]): TargetSpec => ({ zone: 'stack', filter: { types } });
  card('Diversion Unit', (cardDef, line) => {
    const text = line('Counter target instant or sorcery spell');
    ability(
      cardDef,
      text,
      { mana: '{U}', sac: true },
      makeMode(rest(text), [SPELL_OF('instant', 'sorcery')], { op: 'counter', t: 0, unless: 3 }),
    );
  });
  card('Spectral Interference', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(line('Counter target'), [SPELL_OF('artifact', 'creature')], { op: 'counter', t: 0, unless: 4 }),
    );
  });
  card('Gearseeker Serpent', (cardDef, line) => {
    const text = line("can't be blocked this turn");
    ability(
      cardDef,
      text,
      { mana: '{5}{U}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => self(game, ctx) && eot(self(game, ctx), { kws: ["can't be blocked"] })),
      ),
    );
  });
  card("Howler's Heavy", (cardDef, line) => {
    whenCycled(cardDef, scripted(rest(line('When you cycle this card'))));
  });
  card('Midnight Mangler', (cardDef, line) => {
    line('During turns other than yours');
    creatureWhile(cardDef, (game, permanent) => game.active !== permanent.ctrl);
  });
  card('Mindspring Merfolk', (cardDef, line) => {
    const text = line('Draw X cards');
    exhaust(
      cardDef,
      text,
      { mana: '{X}{U}{U}', tap: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, ctx.paid?.x ?? 0);
          for (const merfolk of creatures(game, ctx.ctrl).filter((other: any) => sub(game, other, 'Merfolk'))) {
            game.putCounters(merfolk, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  // "Whenever one or more ... deal combat damage to a player": once for each combat damage step, of every combat.
  const oncePerDamageStep = (permanent: any, game: G, key: string) => {
    const stamp = game.combatBatch;
    if (permanent.used[key] === stamp) {
      return false;
    }
    Object.assign(permanent.used, { [key]: stamp });
    return true;
  };
  card('Mu Yanling, Wind Rider', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('Vehicle artifact token')),
        [],
        fn((game, ctx) => {
          createNamed(game, ctx.ctrl, VEHICLE);
        }),
      ),
    );
    trig(cardDef, 'combatDamage', scripted(rest(line('deal combat damage to a player'))), {
      when: (game, permanent, event) =>
        event.perm.ctrl === permanent.ctrl &&
        game.kws(event.perm).has('flying') &&
        oncePerDamageStep(permanent, game, 'flyers'),
    });
  });
  card('Repurposing Bay', (cardDef, line) => {
    const text = line('Sacrifice another artifact');
    ability(
      cardDef,
      text,
      {
        mana: '{2}',
        tap: true,
        extra: sacrifice(
          'another artifact',
          (game, other, permanent) => other !== permanent && game.hasType(other, 'artifact'),
        ),
      },
      makeMode(
        rest(text).replace(/ Activate only as a sorcery\.$/, ''),
        [],
        fn((game, ctx) => {
          const want = 1 + (ctx.paid?.def?.mv ?? 0);
          search(
            game,
            ctx.ctrl,
            `an artifact card with mana value ${want}`,
            found => found.types.includes('artifact') && found.mv === want,
            found => game.enter(found, ctx.ctrl),
          );
        }),
      ),
      { sorcery: true },
    );
  });
  card('Riverchurn Monument', (cardDef, line) => {
    // "Any number of target players": yourself, your opponent, both or neither.
    const players: TargetSpec[] = [
      { zone: 'player', optional: true, desc: 'yourself', pick: (_game, ctrl) => [`P${ctrl}`] },
      { zone: 'opp', optional: true },
    ];
    const each = (count: (game: G, playerIndex: number) => number) =>
      fn((game, ctx) => {
        for (const id of ctx.targets) {
          if (id) {
            mill(game, +id[1], count(game, +id[1]));
          }
        }
      });
    const first = line('each mill two cards');
    ability(
      cardDef,
      first,
      { mana: '{1}', tap: true },
      makeMode(
        rest(first),
        players,
        each(() => 2),
      ),
    );
    const second = line('equal to the number of cards in their graveyard');
    exhaust(
      cardDef,
      second,
      { mana: '{2}{U}{U}', tap: true },
      makeMode(
        rest(second),
        players,
        each((game, playerIndex) => game.players[playerIndex].graveyard.length),
      ),
    );
  });
  card('Roadside Blowout', (cardDef, line) => {
    line('costs {2} less');
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const target = game.perm(targets[0]);
      return target && game.defOf(target).mv === 1 ? 2 : 0;
    };
  });
  card('Sabotage Strategist', (cardDef, line) => {
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(line('creatures attack you')),
        [],
        fn((game, ctx) => {
          for (const id of ctx.ev.atPlayer ?? []) {
            const attacker = game.perm(id);
            if (attacker) {
              eot(attacker, { p: -1 });
            }
          }
        }),
      ),
      {
        // "Those creatures" are the ones that were declared as attackers at the player, so they are noted on the
        // event as the ability triggers; a creature that joins the attack later is not one of them.
        when: (game, permanent, event) => {
          if (event.player === permanent.ctrl) {
            return false;
          }
          const atPlayer = game.combat.attackers
            .filter((attack: any) => !attack.target)
            .map((attack: any) => attack.id);
          Object.assign(event, { atPlayer });
          return atPlayer.length > 0;
        },
      },
    );
  });
  // "Whenever you discard one or more cards, put that many +1/+1 counters on this creature."
  for (const name of ['Scrounging Skyray', 'Marauding Mako']) {
    card(name, (cardDef, line) => {
      trig(
        cardDef,
        'discard',
        makeMode(
          rest(line('Whenever you discard one or more cards')),
          [],
          fn((game, ctx) => self(game, ctx) && game.putCounters(self(game, ctx), '+1/+1', ctx.ev.n)),
        ),
      );
    });
  }
  card('Spikeshell Harrier', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('return target creature or Vehicle')),
        [
          pickOf(
            'a creature or Vehicle an opponent controls',
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && body(game, permanent),
          ),
        ],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const opponent = target.ctrl;
          game.leave(target, 'hand');
          const theirs = speedOf(game, opponent);
          if (theirs > speedOf(game, 1 - opponent) && theirs > 1) {
            setSpeed(game, opponent, theirs - 1);
          }
        }),
      ),
    );
  });
  card('Stall Out', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('stun counters'),
        [pickOf('a creature or Vehicle', body)],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          game.tap(target);
          game.putCounters(target, 'stun', 3);
        }),
      ),
    );
  });
  card('Stock Up', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('top five cards'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 5);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose two to put into your hand; the rest go on the bottom of your library.`,
            top,
            2,
            2,
            (taken: any[]) => {
              player.hand.push(...taken);
              inOrder(
                game,
                ctx.ctrl,
                top.filter((seen: any) => !taken.includes(seen)),
                'bottom',
                ordered => player.library.push(...ordered),
              );
            },
          );
        }),
      ),
    );
  });
  card('Thopter Fabricator', (cardDef, line) => {
    trig(cardDef, 'draw', scripted(rest(line('draw your second card'))), {
      when: (game, permanent, event) =>
        event.player === permanent.ctrl && game.players[permanent.ctrl].stats.drawn === 2,
    });
  });
  card('Trade the Helm', (cardDef, line) => {
    const relic = (yours: boolean) =>
      pickOf(
        `an artifact or creature ${yours ? 'you control' : 'an opponent controls'}`,
        (game, permanent, ctrl) =>
          (permanent.ctrl === ctrl) === yours && (game.isCreature(permanent) || game.hasType(permanent, 'artifact')),
      );
    spell(
      cardDef,
      makeMode(
        line('Exchange control'),
        [relic(true), relic(false)],
        fn((game, ctx) => {
          const [given, taken] = ctx.targets.map((id: string | null) => game.perm(id));
          // CR 701.12b: with either target gone, nothing is exchanged.
          if (!given || !taken) {
            return;
          }
          game.gainControl(given, taken.ctrl);
          game.gainControl(taken, ctx.ctrl);
        }),
      ),
    );
  });
  card('Transit Mage', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('search your library')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'an artifact card with mana value 4 or 5',
            found => found.types.includes('artifact') && (found.mv === 4 || found.mv === 5),
            found => game.players[ctx.ctrl].hand.push(found),
          ),
        ),
      ),
    );
  });
  card('Trip Up', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('owner puts it'),
        [{ zone: 'bf', filter: filterOf('nonland permanent') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          game.choose(
            target.card.owner,
            `Put ${game.label(target)} on the top or on the bottom of your library.`,
            [
              { id: 'top', label: 'On top' },
              { id: 'bottom', label: 'On the bottom' },
            ],
            1,
            1,
            ([where]: string[]) => game.here(target) && game.leave(target, where),
          );
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ black

  const zombie = () => tokenName('Zombie', 2, 2, ['B'], ['Zombie'], false, []);
  // The player looks at an opponent's revealed hand and must choose a card that passes the test, if there is one.
  const pluck = (game: G, me: number, what: string, test: (cardDef: CardDef) => boolean, then: (card: any) => void) =>
    lookAtHand(game, me, hand =>
      game.pickCards(
        me,
        `Choose ${what} from the revealed hand.`,
        hand.filter((held: any) => test(def(held.name))),
        1,
        1,
        ([chosen]: any[]) => chosen && then(chosen),
      ),
    );
  card('Carrion Cruiser', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('mill two cards')),
        [],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 2);
          game.pickCards(
            ctx.ctrl,
            'Return a creature or Vehicle card from your graveyard to your hand.',
            game.players[ctx.ctrl].graveyard.filter((held: any) => isType(def(held.name), 'creature', 'Vehicle')),
            1,
            1,
            ([chosen]: any[]) => chosen && game.move(chosen, 'hand'),
          );
        }),
      ),
    );
  });
  card('Chitin Gravestalker', (cardDef, line) => {
    line('costs {1} less');
    hooks(cardDef).less = (game, playerIndex) => relics(game, playerIndex);
  });
  card('Cryptcaller Chariot', (cardDef, line) => {
    trig(
      cardDef,
      'discard',
      makeMode(
        rest(line('Whenever you discard one or more cards')),
        [],
        fn((game, ctx) => {
          // One event makes them all, so token replacements and "first time" counts see it once.
          game.createTokens(ctx.ctrl, [{ name: zombie(), n: ctx.ev.n, opts: { tapped: true } }]);
        }),
      ),
    );
  });
  card('Demonic Junker', (cardDef, line) => {
    const victim = (yours: boolean) =>
      pickOf(
        `a creature ${yours ? 'you control' : 'an opponent controls'}`,
        (game, permanent, ctrl) => (permanent.ctrl === ctrl) === yours && game.isCreature(permanent),
        true,
      );
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('for each player')),
        [victim(true), victim(false)],
        fn((game, ctx) => {
          const [own, other] = ctx.targets.map((id: string | null) => game.perm(id));
          // Both are destroyed at the same time, so each one's leaving triggers see the other go.
          game.destroyAll([own, other].filter(Boolean));
          const junker = self(game, ctx);
          if (own && !game.here(own) && junker) {
            game.putCounters(junker, '+1/+1', 2);
          }
        }),
      ),
    );
  });
  card('Gastal Raider', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('reveals their hand')),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          pluck(
            game,
            ctx.ctrl,
            'an instant or sorcery card',
            held => isType(held, 'instant', 'sorcery'),
            chosen => game.discardCards(1 - ctx.ctrl, [chosen]),
          );
        }),
      ),
    );
  });
  card('Intimidation Tactics', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('reveals their hand'),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          pluck(
            game,
            ctx.ctrl,
            'an artifact or creature card',
            held => isType(held, 'artifact', 'creature'),
            chosen => {
              game.move(chosen, 'exile');
              game.event(`${chosen.name} is exiled from ${game.pname(1 - ctx.ctrl)}'s hand.`);
            },
          );
        }),
      ),
    );
  });
  card('Grim Javelineer', (cardDef, line) => {
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(line('target attacking creature')),
        [{ zone: 'bf', filter: filterOf('attacking creature') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          eot(target, { p: 1 });
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === target,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: 'The creature died: surveil 1.',
            fn: () => game.exec({ op: 'surveil', n: 1 }, ctx),
          });
        }),
      ),
    );
  });
  card('Hellish Sideswipe', (cardDef, line) => {
    line('As an additional cost');
    Object.assign(cardDef, { addSac: { types: ['artifact', 'creature'] } });
    spell(
      cardDef,
      makeMode(
        line('If the sacrificed permanent was a Vehicle'),
        [pickOf('a creature or Vehicle', body)],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            game.destroy(target);
          }
          if (ctx.paid?.subtypes?.includes('Vehicle')) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
  });
  card('Hour of Victory', (cardDef, line) => {
    const text = line('Search your library for a card');
    ability(
      cardDef,
      text,
      { mana: '{1}{B}', sac: true },
      makeMode(
        rest(text).replace(/ Activate only as a sorcery\.$/, ''),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a card',
            () => true,
            found => game.players[ctx.ctrl].hand.push(found),
          ),
        ),
      ),
      { sorcery: true, only: needMax },
    );
  });
  card('The Last Ride', (cardDef, line) => {
    line('where X is your life total');
    boost(cardDef, (game, source, permanent) => {
      const { life } = game.players[source.ctrl];
      return source === permanent && { p: -life, t: -life };
    });
    const text = line('Pay 2 life');
    ability(cardDef, text, { mana: '{2}{B}', extra: payLife(2) }, scripted(rest(text)));
  });
  card('Momentum Breaker', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('each opponent sacrifices')),
        [],
        fn((game, ctx) => {
          const opponent = 1 - ctx.ctrl;
          const theirs = mine(game, opponent, other => body(game, other) && game.canSacrifice(other));
          if (!theirs.length) {
            game.discard(opponent, 1);
          } else {
            game.pickPerms(opponent, 'Sacrifice a creature or Vehicle.', theirs, 1, 1, ([chosen]: any[]) =>
              game.sacrifice(chosen),
            );
          }
        }),
      ),
    );
    const text = line('equal to your speed');
    ability(
      cardDef,
      text,
      { mana: '{2}', sac: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, speedOf(game, ctx.ctrl))),
      ),
    );
  });
  card('Pactdoll Terror', (cardDef, line) => {
    trig(cardDef, 'enters', scripted(rest(line('or another artifact you control enters'))), {
      when: (game, permanent, event) =>
        event.perm.ctrl === permanent.ctrl && (event.perm === permanent || game.hasType(event.perm, 'artifact')),
    });
  });
  card('Quag Feast', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('Mill two cards'),
        [
          pickOf(
            'a creature, planeswalker or Vehicle',
            (game, permanent) => body(game, permanent) || game.hasType(permanent, 'planeswalker'),
          ),
        ],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 2);
          const target = game.perm(ctx.targets[0]);
          if (target && game.defOf(target).mv <= game.players[ctx.ctrl].graveyard.length) {
            game.destroy(target);
          }
        }),
      ),
    );
  });
  card('The Speed Demon', (cardDef, line) => {
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(line('where X is your speed')),
        [],
        fn((game, ctx) => {
          const amount = speedOf(game, ctx.ctrl);
          game.draw(ctx.ctrl, amount);
          game.life(ctx.ctrl, -amount);
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ red

  // ponytail: an emblem is a token of type "emblem" that nothing can target, destroy or move, as in fra.ts.
  const emblem = (cardDef: CardDef, overrides: Partial<CardDef>) => {
    const name = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: row(cardDef, 'emblem').split('"')[1],
      ...overrides,
    });
    return fn((game, ctx) => {
      createNamed(game, ctx.ctrl, name);
    });
  };
  card('Adrenaline Jockey', (cardDef, line) => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(line("if it's not their turn")),
        [],
        fn((game, ctx) => burn(game, ctx, ctx.ev.player, 4)),
      ),
      { when: (game, _permanent, event) => event.player !== game.active },
    );
  });
  card('Chandra, Spark Hunter', (cardDef, line) => {
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(line('At the beginning of combat')),
        [
          pickOf(
            'a Vehicle you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && sub(game, permanent, 'Vehicle'),
            true,
          ),
        ],
        fn((game, ctx) => {
          const vehicle = game.perm(ctx.targets[0]);
          if (vehicle) {
            eot(vehicle, { add: ['creature'], kws: ['haste'] });
          }
        }),
      ),
    );
    const loot = line('+2: ');
    ability(
      cardDef,
      loot,
      { loyalty: 2 },
      makeMode(
        rest(loot),
        [],
        fn((game, ctx) => {
          const relic = mine(game, ctx.ctrl, other => game.hasType(other, 'artifact') && game.canSacrifice(other));
          const { hand } = game.players[ctx.ctrl];
          const options = [
            ...(relic.length ? [{ id: 'sacrifice', label: 'Sacrifice an artifact' }] : []),
            ...(hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            { id: 'no', label: 'Neither' },
          ];
          game.choose(
            ctx.ctrl,
            'You may sacrifice an artifact or discard a card. If you do, draw a card.',
            options,
            1,
            1,
            ([id]: string[]) => {
              if (id === 'sacrifice') {
                game.pickPerms(ctx.ctrl, 'Sacrifice an artifact.', relic, 1, 1, ([chosen]: any[]) => {
                  if (game.sacrifice(chosen)) {
                    game.draw(ctx.ctrl, 1);
                  }
                });
              } else if (id === 'discard') {
                game.pickCards(ctx.ctrl, 'Discard a card.', hand, 1, 1, (chosen: any[]) => {
                  game.discardCards(ctx.ctrl, chosen);
                  game.draw(ctx.ctrl, 1);
                });
              }
            },
          );
        }),
      ),
    );
    const make = line('0: ');
    ability(
      cardDef,
      make,
      { loyalty: 0 },
      makeMode(
        rest(make),
        [],
        fn((game, ctx) => {
          createNamed(game, ctx.ctrl, VEHICLE);
        }),
      ),
    );
    const last = line('emblem');
    ability(
      cardDef,
      last,
      { loyalty: -7 },
      makeMode(
        rest(last),
        [],
        emblem(cardDef, {
          triggers: [
            {
              on: 'enters',
              when: (game, permanent, event) =>
                event.perm.ctrl === permanent.ctrl && game.hasType(event.perm, 'artifact'),
              modes: [makeMode(row(cardDef, 'emblem').split('"')[1], [{ zone: 'any' }], { op: 'damage', t: 0, n: 3 })],
            },
          ],
        }),
      ),
    );
  });
  card('Daretti, Rocketeer Engineer', (cardDef, line) => {
    line('greatest mana value among artifacts');
    hooks(cardDef).base = (game, permanent) => [
      Math.max(
        0,
        ...mine(game, permanent.ctrl, other => game.hasType(other, 'artifact')).map(
          (other: any) => game.defOf(other).mv,
        ),
      ),
      cardDef.toughness ?? 0,
    ];
    const mode = makeMode(
      rest(line('choose target artifact card')),
      [{ zone: 'gy', yours: true, filter: { types: ['artifact'] } }],
      fn((game, ctx) =>
        game.pickPerms(
          ctx.ctrl,
          'You may sacrifice an artifact. If you do, the chosen card returns to the battlefield.',
          mine(game, ctx.ctrl, other => game.hasType(other, 'artifact') && game.canSacrifice(other)),
          0,
          1,
          ([chosen]: any[]) => {
            if (chosen && game.sacrifice(chosen)) {
              raise(game, ctx.targets[0], ctx.ctrl);
            }
          },
        ),
      ),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  card('Draconautics Engineer', (cardDef, line) => {
    const text = line('Other creatures you control gain haste');
    exhaust(
      cardDef,
      text,
      { mana: '{R}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          for (const other of creatures(game, ctx.ctrl)) {
            if (other.id !== ctx.source) {
              eot(other, { kws: ['haste'] });
            }
          }
          const engineer = self(game, ctx);
          if (engineer) {
            game.putCounters(engineer, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  card('Endrider Catalyzer', (cardDef, line) => {
    line('Add {R}{R}');
    speedMana(cardDef, () => [['R'], ['R']]);
  });
  card('Fuel the Flames', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('damage to each creature'),
        [],
        fn((game, ctx) => {
          for (const creature of game.battlefield.filter((other: any) => game.isCreature(other))) {
            zap(game, ctx, creature, 2);
          }
        }),
      ),
    );
  });
  card('Gastal Thrillroller', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('When ~ enters')),
        [],
        fn((game, ctx) => self(game, ctx) && animate(self(game, ctx))),
      ),
    );
    const text = line('Return this card from your graveyard');
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost('{2}{R}'), extra: discardOne },
        text,
        sorcery: true,
        modes: [
          makeMode(
            rest(text).replace(/ Activate only as a sorcery\.$/, ''),
            [],
            fn((game, ctx) => {
              const held = ctx.paid?.card;
              if (game.same(ctx.paid?.ref) && game.take(held)) {
                game.enter(held, ctx.ctrl, { counters: { finality: 1 } });
              }
            }),
          ),
        ],
      },
    });
  });
  card('Greasewrench Goblin', (cardDef, line) => {
    const text = line('Discard up to two cards');
    exhaust(
      cardDef,
      text,
      { mana: '{2}{R}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          game.pickCards(
            ctx.ctrl,
            'Discard up to two cards. You draw that many.',
            game.players[ctx.ctrl].hand,
            0,
            2,
            (chosen: any[]) => {
              game.discardCards(ctx.ctrl, chosen);
              game.draw(ctx.ctrl, chosen.length);
              const goblin = self(game, ctx);
              if (goblin) {
                game.putCounters(goblin, '+1/+1', 1);
              }
            },
          );
        }),
      ),
    );
  });
  card('Kickoff Celebrations', (cardDef, line) => {
    const text = line('Sacrifice ~');
    ability(
      cardDef,
      text,
      { sac: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          for (const other of mine(game, ctx.ctrl, permanent => body(game, permanent))) {
            eot(other, { kws: ['haste'] });
          }
        }),
      ),
      { only: needMax },
    );
  });
  card('Magmakin Artillerist', (cardDef, line) => {
    trig(
      cardDef,
      'discard',
      makeMode(
        rest(line('Whenever you discard one or more cards')),
        [],
        fn((game, ctx) => burn(game, ctx, 1 - ctx.ctrl, ctx.ev.n)),
      ),
    );
    whenCycled(cardDef, scripted(rest(line('When you cycle this card'))));
  });
  card('Outpace Oblivion', (cardDef, line) => {
    const text = line("doesn't have max speed");
    ability(
      cardDef,
      text,
      { mana: '{2}', sac: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          for (const playerIndex of [0, 1]) {
            if (!maxSpeed(game, playerIndex)) {
              burn(game, ctx, playerIndex, 2);
            }
          }
        }),
      ),
    );
  });
  card('Push the Limit', (cardDef, line) => {
    const text = `${line('Return all Mount and Vehicle cards')} ${line('Vehicles you control become artifact creatures')}`;
    spell(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          // Vehicles become creatures, then creatures gain haste, the returned ones too.
          const rev = (permanent: any) => {
            if (sub(game, permanent, 'Vehicle')) {
              animate(permanent);
            }
            if (game.isCreature(permanent)) {
              eot(permanent, { kws: ['haste'] });
            }
          };
          for (const permanent of mine(game, ctx.ctrl, () => true)) {
            rev(permanent);
          }
          const back: any[] = [];
          // afterEntering, since a card may ask a question as it enters (Skyseer's Chariot names a card).
          const wrecks = game.players[ctx.ctrl].graveyard.filter((held: any) =>
            isType(def(held.name), 'Mount', 'Vehicle'),
          );
          for (const held of wrecks) {
            raise(game, held.id, ctx.ctrl, {
              afterEntering: (returned: any) => {
                back.push(returned);
                rev(returned);
              },
            });
          }
          game.later(ctx.ctrl, ctx.name, 'Sacrifice the Mounts and Vehicles that were returned.', () => {
            for (const returned of back) {
              if (game.here(returned) && returned.ctrl === ctx.ctrl) {
                game.sacrifice(returned);
              }
            }
          });
        }),
      ),
    );
  });
  card('Road Rage', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('deals X damage'),
        [{ zone: 'bf', filter: filterOf('creature or planeswalker') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            zap(game, ctx, target, 2 + mine(game, ctx.ctrl, other => ride(game, other)).length);
          }
        }),
      ),
    );
  });
  card('Spire Mechcycle', (cardDef, line) => {
    const text = line('Tap another untapped Mount or Vehicle');
    const able = (game: G, permanent: any, playerIndex: number) =>
      mine(game, playerIndex, other => other !== permanent && !other.tapped && ride(game, other));
    exhaust(
      cardDef,
      text,
      {
        extra: {
          can: (game, permanent, playerIndex) => able(game, permanent, playerIndex).length > 0,
          pay: (game, permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Tap another untapped Mount or Vehicle you control.',
              able(game, permanent, playerIndex),
              1,
              1,
              ([chosen]: any[]) => {
                game.tap(chosen);
                next();
              },
            ),
        },
      },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const cycle = self(game, ctx);
          if (!cycle) {
            return;
          }
          animateForGood(cycle);
          game.putCounters(cycle, '+1/+1', mine(game, ctx.ctrl, other => other !== cycle && ride(game, other)).length);
        }),
      ),
    );
  });
  card('Thunderhead Gunner', (cardDef, line) => {
    const text = line('Discard a card');
    ability(cardDef, text, { extra: discardOne }, scripted('Draw a card.'), { sorcery: true, once: true });
  });

  // ------------------------------------------------------------------ green

  const COLORS = ['W', 'U', 'B', 'R', 'G'].map(code => ({ id: code, label: code }));
  // Adds n mana of one colour the player chooses.
  const addOneColor = (game: G, playerIndex: number, n: number, to = playerIndex) =>
    game.choose(playerIndex, `Choose a color: ${n} mana of it is added.`, COLORS, 1, 1, ([color]: string[]) => {
      game.players[to].pool.push(...Array.from({ length: n }, () => [color]));
    });
  // A creature card with no abilities: nothing is printed in its text box.
  const vanilla = (cardDef: CardDef) => cardDef.types.includes('creature') && !cardDef.text.trim();

  card('Afterburner Expert', (cardDef, line) => {
    cardDef.gyTrigs ??= [];
    cardDef.gyTrigs.push({
      on: 'exhaust',
      when: (_game, held, event) => event.player === held.ctrl,
      modes: [
        makeMode(
          rest(line('return this card from your graveyard')),
          [],
          fn((game, ctx) => {
            const held = ctx.ev.card;
            if (game.same(ctx.ev.ref) && game.take(held)) {
              game.enter(held, held.owner);
            }
          }),
        ),
      ],
    });
  });
  card('Agonasaur Rex', (cardDef, line) => {
    whenCycled(cardDef, scripted(rest(line('When you cycle this card'))));
  });
  card('Beastrider Vanguard', (cardDef, line) => {
    const text = line('top three cards');
    ability(
      cardDef,
      text,
      { mana: '{4}{G}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may reveal a permanent card and put it into your hand; the rest go on the bottom of your library.`,
            top.filter((seen: any) => isPermanent(def(seen.name))),
            0,
            1,
            (taken: any[]) => {
              for (const seen of taken) {
                game.event(`${player.name} reveals ${seen.name}.`);
              }
              player.hand.push(...taken);
              // ponytail: the rest keep the order they were in; ask for an order if that ever matters.
              player.library.push(...top.filter((seen: any) => !taken.includes(seen)));
            },
          );
        }),
      ),
    );
  });
  card('District Mascot', (cardDef, line) => {
    const text = line('Remove two +1/+1 counters');
    ability(
      cardDef,
      text,
      {
        mana: '{1}{G}',
        extra: {
          can: (_game, permanent) => (permanent.counters['+1/+1'] ?? 0) >= 2,
          pay: (_game, permanent, _playerIndex, _paid, next) => {
            Object.assign(permanent.counters, { '+1/+1': permanent.counters['+1/+1'] - 2 });
            next();
          },
        },
      },
      scripted(rest(text)),
    );
  });
  card('Earthrumbler', (cardDef, line) => {
    const text = line('Exile an artifact or creature card from your graveyard');
    const fuel = (game: G, playerIndex: number) =>
      game.players[playerIndex].graveyard.filter((held: any) => isType(def(held.name), 'artifact', 'creature'));
    cardDef.activated.push({
      text,
      cost: {
        extra: {
          can: (game, _permanent, playerIndex) => fuel(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(
              playerIndex,
              'Exile an artifact or creature card from your graveyard.',
              fuel(game, playerIndex),
              1,
              1,
              ([held]: any[]) => {
                game.move(held, 'exile');
                game.event(`${game.pname(playerIndex)} exiles ${held.name} from their graveyard.`);
                next();
              },
            ),
        },
      },
      modes: [
        makeMode(
          rest(text),
          [],
          fn((game, ctx) => {
            const vehicle = self(game, ctx);
            if (vehicle) {
              animate(vehicle);
            }
          }),
        ),
      ],
    });
  });
  card('Elvish Refueler', (cardDef, line) => {
    line('as though they haven');
    flag(cardDef, REFUEL);
  });
  card('Fang-Druid Summoner', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('creature card with no abilities')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const fromLibrary = () =>
            searchRevealed(game, ctx.ctrl, 'a creature card with no abilities', vanilla, found =>
              player.hand.push(found),
            );
          game.pickCards(
            ctx.ctrl,
            'You may take a creature card with no abilities from your graveyard. Choose none to search your library instead.',
            player.graveyard.filter((held: any) => vanilla(def(held.name))),
            0,
            1,
            ([held]: any[]) => {
              if (!held) {
                fromLibrary();
                return;
              }
              game.event(`${player.name} reveals ${held.name} from their graveyard.`);
              game.move(held, 'hand');
            },
          );
        }),
      ),
    );
  });
  card('Lumbering Worldwagon', (cardDef, line) => {
    line('number of lands you control');
    hooks(cardDef).base = (game, permanent) => [game.lands(permanent.ctrl).length, cardDef.toughness ?? 0];
  });
  // Exile a card from your graveyard, as a cost.
  const exileFromGraveyard: Extra = {
    can: (game, _permanent, playerIndex) => game.players[playerIndex].graveyard.length > 0,
    pay: (game, _permanent, playerIndex, _paid, next) =>
      game.pickCards(
        playerIndex,
        'Exile a card from your graveyard.',
        game.players[playerIndex].graveyard,
        1,
        1,
        ([held]: any[]) => {
          game.move(held, 'exile');
          game.event(`${game.pname(playerIndex)} exiles ${held.name} from their graveyard.`);
          next();
        },
      ),
  };
  card('Molt Tender', (cardDef, line) => {
    const text = line('Exile a card from your graveyard');
    ability(cardDef, text, { tap: true, extra: exileFromGraveyard }, scripted(rest(text)), { mana: true });
  });
  card('Ooze Patrol', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('mill two cards')),
        [],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 2);
          const ooze = self(game, ctx);
          if (ooze) {
            game.putCounters(ooze, '+1/+1', relics(game, ctx.ctrl));
          }
        }),
      ),
    );
  });
  card('Oviya, Automech Artisan', (cardDef, line) => {
    line('has trample');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        // Attacking the opponent, not one of their planeswalkers or battles.
        !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id && !attack.target) && {
          kws: ['trample'],
        },
    );
    const text = line('from your hand onto the battlefield');
    ability(
      cardDef,
      text,
      { mana: '{G}', tap: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            'You may put a creature or Vehicle card from your hand onto the battlefield.',
            hand.filter((held: any) => isType(def(held.name), 'creature', 'Vehicle')),
            0,
            1,
            ([held]: any[]) => {
              if (!held || !game.take(held)) {
                return;
              }
              // afterEntering, since the card may ask a question as it enters.
              game.enter(held, ctx.ctrl, {
                afterEntering: (entered: any) =>
                  game.hasType(entered, 'artifact') && game.putCounters(entered, '+1/+1', 2),
              });
            },
          );
        }),
      ),
    );
  });
  card('Point the Way', (cardDef, line) => {
    const text = line('basic land cards');
    ability(
      cardDef,
      text,
      { mana: '{3}{G}', sac: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'basic land cards',
            found => found.basic && isLand(found),
            found => game.enter(found, ctx.ctrl, { tapped: true }),
            speedOf(game, ctx.ctrl),
          ),
        ),
      ),
    );
  });
  card('Pothole Mole', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('mill three cards')),
        [],
        fn((game, ctx) => {
          mill(game, ctx.ctrl, 3);
          game.pickCards(
            ctx.ctrl,
            'You may return a land card from your graveyard to your hand.',
            game.players[ctx.ctrl].graveyard.filter((held: any) => isLand(def(held.name))),
            0,
            1,
            ([held]: any[]) => held && game.move(held, 'hand'),
          );
        }),
      ),
    );
  });
  card('Regal Imperiosaur', (cardDef, line) => {
    line('Other Dinosaurs you control');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Dinosaur') && { p: 1, t: 1 },
    );
  });
  card('Rise from the Wreck', (cardDef, line) => {
    const wreck = (desc: string, test: (held: CardDef) => boolean): TargetSpec => ({
      zone: 'gy',
      optional: true,
      desc,
      pick: (game, ctrl) =>
        game.players[ctrl].graveyard.filter((held: any) => test(def(held.name))).map((held: any) => held.id),
    });
    spell(
      cardDef,
      makeMode(
        line('from your graveyard to your hand'),
        [
          wreck('a creature card in your graveyard', held => held.types.includes('creature')),
          wreck('a Mount card in your graveyard', held => held.subtypes.includes('Mount')),
          wreck('a Vehicle card in your graveyard', held => held.subtypes.includes('Vehicle')),
          wreck('a creature card with no abilities in your graveyard', vanilla),
        ],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const held = game.gyCard(id);
            if (held) {
              game.move(held, 'hand');
            }
          }
        }),
      ),
    );
    // One card cannot be two of the targets.
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const ids = choice.targets.filter(Boolean);
      return new Set(ids).size === ids.length ? null : 'Each target must be a different card.';
    };
  });
  card('Run Over', (cardDef, line) => {
    line('costs {1} less');
    hooks(cardDef).less = (game, playerIndex, targets) =>
      targets.some(id => {
        const target = game.perm(id);
        return target && target.ctrl === playerIndex && ride(game, target);
      })
        ? 1
        : 0;
    spell(
      cardDef,
      makeMode(
        line('deals damage equal to its power'),
        [
          { zone: 'bf', filter: filterOf('creature you control') },
          { zone: 'bf', filter: filterOf('creature an opponent controls') },
        ],
        fn((game, ctx) => {
          const [mover, victim] = ctx.targets.map((id: string | null) => game.perm(id));
          if (mover && victim) {
            game.damagePerm(victim, game.power(mover), game.kws(mover), mover.ctrl, mover);
          }
        }),
      ),
    );
  });
  card('Silken Strength', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('untap enchanted permanent')),
        [],
        fn((game, ctx) => {
          // The permanent it enchanted as it last existed, if the Aura has left (CR 608.2h).
          const host = game.perm((self(game, ctx) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.untap(host);
          }
        }),
      ),
    );
  });
  card('Thunderous Velocipede', (cardDef, line) => {
    line('enters with an additional +1/+1 counter');
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent === source || permanent.ctrl !== source.ctrl || !body(game, permanent)) {
        return;
      }
      game.putCounters(permanent, '+1/+1', game.defOf(permanent).mv <= 4 ? 1 : 3);
    };
  });
  card('Webstrike Elite', (cardDef, line) => {
    const text = rest(line('When you cycle this card'));
    whenCycled(cardDef, x =>
      makeMode(
        text,
        [
          pickOf(
            `an artifact or enchantment with mana value ${x}`,
            (game, permanent) =>
              (game.hasType(permanent, 'artifact') || game.hasType(permanent, 'enchantment')) &&
              game.defOf(permanent).mv === x,
            true,
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    );
  });

  // ------------------------------------------------------------------ more than one colour

  const insect = () => tokenName('Insect', 1, 1, ['G'], ['Insect'], false, []);
  const thopter = () => tokenName('Thopter', 1, 1, [], ['Thopter'], true, ['flying']);
  // Two target slots that may name the same permanent are read as the permanents they name, each once.
  const distinct = (game: G, ctx: Ctx) =>
    [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  const rideSpec = (optional: boolean) => pickOf('a Mount or Vehicle', ride, optional);

  card('Aatchik, Emerald Radian', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('Insect creature token')),
        [],
        fn((game, ctx) => {
          game.createTokens(ctx.ctrl, [{ name: insect(), n: relics(game, ctx.ctrl) }]);
        }),
      ),
    );
    trig(cardDef, 'creatureDies', scripted(rest(line('another Insect you control dies'))), {
      when: (game, permanent, event) =>
        event.perm !== permanent && event.perm.ctrl === permanent.ctrl && sub(game, event.perm, 'Insect'),
    });
  });
  card('Apocalypse Runner', (cardDef, line) => {
    const text = line('with power 2 or less');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [
          pickOf(
            'a creature you control with power 2 or less',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            eot(target, { kws: ['lifelink', "can't be blocked"] });
          }
        }),
      ),
    );
  });
  card('Brightglass Gearhulk', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('search your library')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'artifact, creature, and/or enchantment cards with mana value 1 or less',
            found => isType(found, 'artifact', 'creature', 'enchantment') && found.mv <= 1,
            found => game.players[ctx.ctrl].hand.push(found),
            2,
          ),
        ),
      ),
    );
  });
  card('Captain Howler, Sea Scourge', (cardDef, line) => {
    const text = rest(line('Whenever you discard one or more cards'));
    trig(
      cardDef,
      'discard',
      makeMode(
        text,
        [{ zone: 'bf', filter: filterOf('creature') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          eot(target, { p: 2 * ctx.ev.n });
          game.turnTrigs.push({
            on: 'combatDamage',
            test: (event: any) => event.perm === target,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: text.slice(text.indexOf('Whenever')),
            fn: () => game.draw(ctx.ctrl, 1),
          });
        }),
      ),
    );
  });
  card('Caradora, Heart of Alacria', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('search your library')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a Mount or Vehicle card',
            found => isType(found, 'Mount', 'Vehicle'),
            found => game.players[ctx.ctrl].hand.push(found),
          ),
        ),
      ),
    );
    line('that many plus one');
    hooks(cardDef).counters = (game, source, permanent, kind, n) =>
      kind === '+1/+1' && permanent.ctrl === source.ctrl && body(game, permanent) ? n + 1 : n;
  });
  card('Cloudspire Skycycle', (cardDef, line) => {
    // One "target" word: the two slots cannot name the same permanent (CR 115.3).
    const other = (optional: boolean): TargetSpec => ({
      zone: 'bf',
      optional,
      group: 'skycycle',
      desc: 'another Vehicle or creature you control',
      pick: (game, ctrl, source) =>
        mine(game, ctrl, permanent => permanent.id !== source && body(game, permanent)).map(
          (permanent: any) => permanent.id,
        ),
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('distribute two +1/+1 counters')),
        [other(false), other(true)],
        fn((game, ctx) => {
          const chosen = distinct(game, ctx);
          for (const target of chosen) {
            game.putCounters(target, '+1/+1', chosen.length === 1 ? 2 : 1);
          }
        }),
      ),
    );
  });
  card('Coalstoke Gearhulk', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('with a finality counter')),
        [{ zone: 'gy', filter: { types: ['creature'], mvLE: 4 } }],
        fn((game, ctx) => {
          // afterEntering, since the card may ask a question as it enters.
          raise(game, ctx.targets[0], ctx.ctrl, {
            counters: { finality: 1 },
            afterEntering: (back: any) => {
              back.perma = [...(back.perma ?? []), { p: 0, t: 0, kws: ['menace', 'deathtouch', 'haste'] }];
              game.later(
                ctx.ctrl,
                ctx.name,
                `Exile ${back.card.name}.`,
                () => {
                  if (game.here(back)) {
                    game.leave(back, 'exile');
                  }
                },
                ctx.ctrl,
              );
            },
          });
        }),
      ),
    );
  });
  card('Dune Drifter', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('mana value X or less')),
        [
          {
            zone: 'gy',
            desc: 'an artifact or creature card in your graveyard with mana value X or less',
            // CR 107.3m: X is the X it was cast with, read from the permanent that entered even if it has left since.
            pick: (game, ctrl, source, event) =>
              game.players[ctrl].graveyard
                .filter(
                  (held: any) =>
                    isType(def(held.name), 'artifact', 'creature') &&
                    def(held.name).mv <= ((event?.perm ?? game.perm(source))?.cast?.x ?? 0),
                )
                .map((held: any) => held.id),
          },
        ],
        fn((game, ctx) => {
          raise(game, ctx.targets[0], ctx.ctrl);
        }),
      ),
    );
  });
  card('Explosive Getaway', (cardDef, line) => {
    const text = `${line('Exile up to one target')} ${line('damage to each creature')}`;
    spell(
      cardDef,
      makeMode(
        text,
        [
          pickOf(
            'an artifact or creature',
            (game, permanent) => game.isCreature(permanent) || game.hasType(permanent, 'artifact'),
            true,
          ),
        ],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            const { card: held, token } = target;
            game.leave(target, 'exile');
            // The card as the object it became in exile: one that has left exile since is a new object (CR 400.7).
            const ref = token ? undefined : game.ref(held);
            if (ref?.zone === 'exile') {
              game.later(
                ctx.ctrl,
                ctx.name,
                `Return ${held.name} to the battlefield under its owner's control.`,
                () => {
                  if (game.same(ref) && game.take(held)) {
                    game.enter(held, held.owner);
                  }
                },
              );
            }
          }
          for (const creature of game.battlefield.filter((other: any) => game.isCreature(other))) {
            zap(game, ctx, creature, 4);
          }
        }),
      ),
    );
  });
  card('Fearless Swashbuckler', (cardDef, line) => {
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(line('if a Pirate and a Vehicle attacked')).replace(/^[^,]+, /, ''),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 3);
          game.discard(ctx.ctrl, 2);
        }),
      ),
      {
        when: (game, permanent, event) => {
          const attackers = (game.combat?.attackers ?? []).map((attack: any) => game.perm(attack.id)).filter(Boolean);
          return (
            event.player === permanent.ctrl &&
            attackers.some((attacker: any) => sub(game, attacker, 'Pirate')) &&
            attackers.some((attacker: any) => sub(game, attacker, 'Vehicle'))
          );
        },
      },
    );
  });
  card('Guidelight Pathmaker', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('search your library')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'an artifact card',
            found => found.types.includes('artifact'),
            found => {
              if (def(found.name).mv <= 2) {
                game.enter(found, ctx.ctrl);
              } else {
                game.players[ctx.ctrl].hand.push(found);
              }
            },
          ),
        ),
      ),
    );
  });
  card('Haunt the Network', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('Choose target opponent'),
        [OPP],
        fn((game, ctx) => {
          const chosen = ctx.targets[0];
          if (!chosen) {
            return;
          }
          // One event makes both Thopters, and X is counted once they are on the battlefield.
          game.createTokens(ctx.ctrl, [{ name: thopter(), n: 2 }], () => {
            const amount = artifacts(game, ctx.ctrl);
            game.life(+chosen.slice(1), -amount);
            game.life(ctx.ctrl, amount);
          });
        }),
      ),
    );
  });
  card('Kolodin, Triumph Caster', (cardDef, line) => {
    line('Mounts and Vehicles you control have haste');
    boost(
      cardDef,
      (game, source, permanent) => permanent.ctrl === source.ctrl && ride(game, permanent) && { kws: ['haste'] },
    );
    const arrives = (type: string, apply: (game: G, permanent: any) => void) =>
      trig(
        cardDef,
        'enters',
        makeMode(
          rest(line(`Whenever a ${type} you control enters`)),
          [],
          fn((game, ctx) => {
            if (game.here(ctx.ev.perm)) {
              apply(game, ctx.ev.perm);
            }
          }),
        ),
        { when: (game, permanent, event) => event.perm.ctrl === permanent.ctrl && sub(game, event.perm, type) },
      );
    arrives('Mount', saddleUp);
    arrives('Vehicle', (_game, permanent) => animate(permanent));
  });
  card('Lagorin, Soul of Alacria', (cardDef, line) => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line('up to two target Mounts')),
        // The two targets share a group, so the same Mount or Vehicle cannot be chosen twice.
        [
          { ...rideSpec(true), group: 'ride' },
          { ...rideSpec(true), group: 'ride' },
        ],
        fn((game, ctx) => {
          for (const target of distinct(game, ctx)) {
            game.putCounters(target, '+1/+1', 1);
          }
        }),
      ),
      { when: saddledNow },
    );
  });
  card('Loot, the Pathfinder');
  card('Mendicant Core, Guidelight', (cardDef, line) => {
    line('number of artifacts you control');
    hooks(cardDef).base = (game, permanent) => [artifacts(game, permanent.ctrl), cardDef.toughness ?? 0];
    trig(cardDef, 'cast', scripted(rest(line('Whenever you cast an artifact spell'))), {
      when: atMax((_game, permanent, event) => event.player === permanent.ctrl && event.d.types.includes('artifact')),
    });
  });
  card('Oildeep Gearhulk', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line("look at target player's hand")),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const playerIndex = +ctx.targets[0][1];
          const { hand } = game.players[playerIndex];
          game.pickCards(
            ctx.ctrl,
            `${game.pname(playerIndex)}'s hand: ${names(hand)}. You may choose a card: its owner discards it, then draws a card.`,
            hand,
            0,
            1,
            ([held]: any[]) => {
              if (!held) {
                return;
              }
              game.discardCards(playerIndex, [held]);
              game.draw(playerIndex, 1);
            },
          );
        }),
      ),
    );
  });
  card('Riptide Gearhulk', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('third from the top')),
        [{ zone: 'bf', optional: true, filter: filterOf('nonland permanent an opponent controls') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const { library } = game.players[target.card.owner];
          const { card: held, token } = target;
          game.leave(target, 'top');
          // Third from the top, or on the bottom of a library with fewer than two cards.
          if (!token && library[0] === held) {
            library.splice(Math.min(2, library.length - 1), 0, library.shift());
          }
        }),
      ),
    );
  });
  card('Samut, the Driving Force', (cardDef, line) => {
    line('Other creatures you control');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: speedOf(game, source.ctrl) },
    );
    line('Noncreature spells you cast');
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && !spellDef.types.includes('creature') ? -speedOf(game, playerIndex) : 0;
  });
  card('Sita Varma, Masked Racer', (cardDef, line) => {
    const text = line('Put X +1/+1 counters');
    exhaust(
      cardDef,
      text,
      { mana: '{X}{G}{G}{U}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const sita = self(game, ctx);
          if (sita) {
            game.putCounters(sita, '+1/+1', ctx.paid?.x ?? 0);
          }
          // CR 608.2h: a Sita Varma that has left still sets the others' base power and toughness as it last was.
          const power = sita ? game.power(sita) : game.lki(ctx.source)?.power;
          if (power === undefined) {
            return;
          }
          game.may(ctx.ctrl, `Have each other creature you control become ${power}/${power} until end of turn?`, () => {
            for (const other of creatures(game, ctx.ctrl)) {
              if (other !== sita) {
                eot(other, { base: [power, power] });
              }
            }
          });
        }),
      ),
    );
  });
  card('Skyserpent Seeker', (cardDef, line) => {
    const text = line('until you reveal two land cards');
    exhaust(
      cardDef,
      text,
      { mana: '{4}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const { hit: found, rest: others } = game.digUntil(ctx.ctrl, isLand, 2);
          game.event(`${game.pname(ctx.ctrl)} reveals ${names([...found, ...others])}.`);
          game.enterAll(found.map((land: any) => ({ card: land, ctrl: ctx.ctrl, tapped: true })));
          game.bottomRandom(ctx.ctrl, others);
          const seeker = self(game, ctx);
          if (seeker) {
            game.putCounters(seeker, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  card('Veteran Beastrider', (cardDef, line) => {
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(line('untap each creature you control')),
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl)) {
            game.untap(creature);
          }
        }),
      ),
    );
  });
  card('Voyage Home');

  // ------------------------------------------------------------------ colourless

  card('Guidelight Matrix', (cardDef, line) => {
    const mount = line('Target Mount you control');
    ability(
      cardDef,
      mount,
      { mana: '{2}', tap: true },
      makeMode(
        rest(mount).replace(/ Activate only as a sorcery\.$/, ''),
        [{ zone: 'bf', filter: filterOf('Mount you control') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            saddleUp(game, target);
          }
        }),
      ),
      { sorcery: true },
    );
    const vehicle = line('Target Vehicle you control');
    ability(
      cardDef,
      vehicle,
      { mana: '{2}', tap: true },
      makeMode(
        rest(vehicle),
        [{ zone: 'bf', filter: filterOf('Vehicle you control') }],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            animate(target);
          }
        }),
      ),
    );
  });
  card('Marketback Walker', (cardDef, line) => {
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(line('for each +1/+1 counter on it')),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.ev.perm.counters['+1/+1'] ?? 0)),
      ),
    );
  });
  card('Monument to Endurance', (cardDef, line) => {
    line("hasn't been chosen this turn");
    // A mode is spent for the turn once it has been chosen: when an ability with it resolves, and already while
    // one waits on the stack.
    const modes: Mode[] = ['Draw a card', 'Create a Treasure token', 'Each opponent loses 3 life'].map((has, index) => {
      const built = scripted(line(has).replace(/^• /, ''));
      const mode: Mode = {
        ...built,
        effects: [
          fn((game, ctx) => {
            const monument = self(game, ctx);
            if (monument) {
              Object.assign(monument.used, { [`mode${index}`]: game.turn });
            }
          }),
          ...built.effects,
        ],
        ok: (game, monument) =>
          !!monument &&
          monument.used[`mode${index}`] !== game.turn &&
          !game.stack.some((item: any) => item.source === monument.id && item.mode === mode),
      };
      return mode;
    });
    trig(cardDef, 'discarded', modes);
  });
  card("Racers' Scoreboard", (cardDef, line) => {
    line('Spells you cast cost {1} less');
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && maxSpeed(game, playerIndex) ? -1 : 0;
  });
  card('Radiant Lotus', (cardDef, line) => {
    const text = line('Sacrifice one or more artifacts');
    const relic = (game: G, playerIndex: number) =>
      mine(game, playerIndex, other => game.hasType(other, 'artifact') && game.canSacrifice(other));
    // CR 605.1a: an ability with a target is not a mana ability, so this one uses the stack.
    cardDef.activated.push({
      text,
      cost: {
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => relic(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, paid, next) =>
            game.choose(
              playerIndex,
              'Sacrifice one or more artifacts.',
              relic(game, playerIndex).map((other: any) => ({ id: other.id, label: game.label(other) })),
              1,
              relic(game, playerIndex).length,
              (ids: string[]) => {
                Object.assign(paid, { count: ids.length });
                game.sacrificeAll(ids.map(id => game.perm(id)));
                next();
              },
              true,
            ),
        },
      },
      modes: [
        makeMode(
          rest(text),
          [{ zone: 'player' }],
          fn((game, ctx) => {
            if (ctx.targets[0]) {
              addOneColor(game, ctx.ctrl, 3 * (ctx.paid?.count ?? 0), +ctx.targets[0][1]);
            }
          }),
        ),
      ],
    });
  });
  card('Ticket Tortoise', (cardDef, line) => {
    const behind = (game: G, playerIndex: number) =>
      game.lands(1 - playerIndex).length > game.lands(playerIndex).length;
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('controls more lands than you')).replace(/^[^,]+, /, ''),
        [],
        fn((game, ctx) => {
          if (behind(game, ctx.ctrl)) {
            createNamed(game, ctx.ctrl, 'Treasure');
          }
        }),
      ),
      { when: (game, permanent, event) => event.perm === permanent && behind(game, permanent.ctrl) },
    );
  });

  // ------------------------------------------------------------------ lands

  card('Muraganda Raceway', (cardDef, line) => {
    line('Add {C}{C}');
    speedMana(cardDef, () => [['C'], ['C']]);
  });
  // A second mana ability that works only while its controller controls a land of one of two types.
  for (const [name, color, first, second] of [
    ['Bleachbone Verge', 'W', 'Plains', 'Swamp'],
    ['Riverpyre Verge', 'U', 'Island', 'Mountain'],
    ['Sunbillow Verge', 'R', 'Mountain', 'Plains'],
    ['Wastewood Verge', 'B', 'Swamp', 'Forest'],
    ['Willowrush Verge', 'G', 'Forest', 'Island'],
  ]) {
    card(name, (cardDef, line) => {
      line('Activate only if you control');
      manaWhile(
        cardDef,
        (game, permanent) => mine(game, permanent.ctrl, other => sub(game, other, first, second)).length > 0,
        () => [[color]],
      );
    });
  }
  card('Night Market', (cardDef, line) => {
    line('As it enters, choose a color');
    Object.assign(cardDef, { entersTapped: true });
    noteAsEnters(cardDef, `Choose a color for ${cardDef.name}.`, () => COLORS);
    line('mana of the chosen color');
    cardDef.mana.push({ colors: ['chosen'] });
  });

  // ------------------------------------------------------------------ pilots, crewing and saddling

  // "Saddles Mounts and crews Vehicles as though its power were 2 greater", as a `crews` hook of the creature.
  const plusTwo = (game: G, source: any, creature: any, _vehicle: any, kind: string) =>
    creature === source && kind !== 'station' ? game.power(creature) + 2 : undefined;
  // The 1/1 colorless Pilot token with that ability. Its text is the quoted part of the card that makes it.
  let pilotName: string | undefined;
  const pilot = (cardDef: CardDef) => {
    pilotName ??= namedToken('Pilot 1/1', {
      types: ['creature'],
      subtypes: ['Pilot'],
      typeLine: 'Token Creature — Pilot',
      power: 1,
      toughness: 1,
      text: cardDef.text.match(/"([^"]+)"/)?.[1] ?? '',
      h: { crews: plusTwo },
    });
    return pilotName;
  };
  const makePilots = (game: G, ctx: Ctx, cardDef: CardDef, n = 1) =>
    game.exec({ op: 'token', n, tapped: false, theirs: false, token: pilot(cardDef) }, ctx);
  const pilotMode = (cardDef: CardDef, text: string) =>
    makeMode(
      text,
      [],
      fn((game, ctx) => makePilots(game, ctx, cardDef)),
    );

  for (const name of ['Cloudspire Captain', 'Deathless Pilot', 'Dynamite Diver']) {
    card(name, (cardDef, line) => {
      line('as though its power were 2 greater');
      hooks(cardDef).crews = plusTwo;
      if (name === 'Cloudspire Captain') {
        line('Mounts and Vehicles you control get');
        boost(
          cardDef,
          (game, source, permanent) => permanent.ctrl === source.ctrl && ride(game, permanent) && { p: 1, t: 1 },
        );
      }
    });
  }
  card('Interface Ace', (cardDef, line) => {
    line('using its toughness rather than its power');
    hooks(cardDef).crews = (game, source, creature, _vehicle, kind) =>
      creature === source && kind !== 'station' ? game.toughness(creature) : undefined;
    const text = line('becomes tapped during your turn');
    trig(
      cardDef,
      'tapped',
      makeMode(
        rest(text).replace(/ This ability triggers only once each turn\.$/, ''),
        [],
        fn((game, ctx) => {
          const ace = self(game, ctx);
          if (ace) {
            game.untap(ace);
          }
        }),
      ),
      { once: true, when: (game, permanent, event) => event.perm === permanent && game.active === permanent.ctrl },
    );
  });
  // "Whenever this creature saddles a Mount or crews a Vehicle during your main phase, that Mount or Vehicle ..."
  for (const [name, gives] of [
    ['Canyon Vaulter', { kws: ['flying'] }],
    ['Reckless Velocitaur', { p: 2, kws: ['trample'] }],
  ] as const) {
    card(name, (cardDef, line) => {
      const text = rest(line('during your main phase'));
      const during: When = (game, permanent, event) =>
        event.perm === permanent && game.active === permanent.ctrl && /^main/.test(game.step);
      for (const on of ['crewed', 'saddled']) {
        trig(
          cardDef,
          on,
          makeMode(
            text,
            [],
            fn((game, ctx) => {
              const ridden = ctx.ev.vehicle ?? ctx.ev.mount;
              if (game.here(ridden)) {
                eot(ridden, { ...gives, kws: [...gives.kws] });
              }
            }),
          ),
          { when: during },
        );
      }
    });
  }
  card('Roadside Assistance', (cardDef, line) => {
    trig(cardDef, 'etb', pilotMode(cardDef, rest(line('Pilot creature token'))));
  });
  card('Defend the Rider', (cardDef, line) => {
    const [, first, second] = cardDef.text.split('\n');
    line('Pilot creature token');
    spell(cardDef, scripted(first.replace(/^• /, '')), pilotMode(cardDef, second.replace(/^• /, '')));
  });
  card('Back on Track', (cardDef, line) => {
    const text = line('Return target creature or Vehicle card');
    spell(
      cardDef,
      makeMode(
        text,
        [
          {
            zone: 'gy',
            yours: true,
            desc: 'a creature or Vehicle card in your graveyard',
            pick: (game, ctrl) =>
              game.players[ctrl].graveyard
                .filter((held: any) => isType(def(held.name), 'creature', 'Vehicle'))
                .map((held: any) => held.id),
          },
        ],
        fn((game, ctx) => {
          raise(game, ctx.targets[0], ctx.ctrl);
          makePilots(game, ctx, cardDef);
        }),
      ),
    );
  });
  card("Valor's Flagship", (cardDef, line) => {
    const text = rest(line('When you cycle this card'));
    whenCycled(cardDef, x =>
      makeMode(
        text,
        [],
        fn((game, ctx) => makePilots(game, ctx, cardDef, x)),
      ),
    );
  });
  card('Cloudspire Coordinator', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('scry 2')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
    );
    const text = line('{T}: Create X');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const arrived = game.turnLog.entered.filter(
            (entry: any) =>
              entry.player === ctx.ctrl && (entry.types.includes('Mount') || entry.types.includes('Vehicle')),
          ).length;
          makePilots(game, ctx, cardDef, arrived);
        }),
      ),
    );
  });
  for (const name of ['Country Roads', 'Foul Roads', 'Reef Roads', 'Rocky Roads', 'Wild Roads']) {
    card(name, (cardDef, line) => {
      line('enters tapped unless you control a Mount or Vehicle');
      hooks(cardDef).entering = (game, permanent) => {
        if (!mine(game, permanent.ctrl, other => ride(game, other)).length) {
          Object.assign(permanent, { tapped: true });
        }
      };
      const text = line('Sacrifice ~: Create a 1/1');
      ability(
        cardDef,
        text,
        { mana: text.match(/^(\{[^}]+\})+/)![0], tap: true, sac: true },
        pilotMode(cardDef, rest(text).replace(/ Activate only as a sorcery\.$/, '')),
        { sorcery: true },
      );
    });
  }
  card("Basri, Tomorrow's Champion", (cardDef, line) => {
    const text = line('Exert ~');
    ability(cardDef, text, { mana: '{W}', tap: true, extra: exertCost }, scripted(rest(text)));
    const cycledText = rest(line('When you cycle this card'));
    whenCycled(
      cardDef,
      makeMode(
        cycledText,
        [],
        fn((game, ctx) => {
          for (const cat of mine(game, ctx.ctrl, other => sub(game, other, 'Cat'))) {
            eot(cat, { kws: ['hexproof', 'indestructible'] });
          }
        }),
      ),
    );
  });
  card('Lightwheel Enhancements', (cardDef, line) => {
    line('You may cast this card from your graveyard');
    cardDef.gyCast = { while: (game, playerIndex) => maxSpeed(game, playerIndex) };
  });
  card('Wickerfolk Indomitable', (cardDef, line) => {
    line('You may cast this card from your graveyard');
    cardDef.gyCast = {
      add: bothCosts(
        lifeCost(2),
        sacOne('an artifact or creature', (game, other) => game.hasType(other, 'artifact') || game.isCreature(other)),
      ),
    };
  });

  // ------------------------------------------------------------------ static rules, restrictions and replacements

  card('Spectacular Pileup', (cardDef, line) => {
    spell(
      cardDef,
      makeMode(
        line('lose indestructible'),
        [],
        fn(game => {
          const wrecks = game.battlefield.filter((permanent: any) => body(game, permanent));
          for (const wreck of wrecks) {
            eot(wreck, { lose: ['indestructible'] });
          }
          game.destroyAll(wrecks.filter((wreck: any) => game.here(wreck)));
        }),
      ),
    );
  });
  card('Flood the Engine', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('tap enchanted permanent')),
        [],
        fn((game, ctx) => {
          const host = game.perm((self(game, ctx) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.tap(host);
          }
        }),
      ),
    );
    line('loses all abilities');
    // The Aura's static effect starts as it enters, before its trigger resolves.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (host) {
        blankWhile(host, source);
      }
    };
    hooks(cardDef).noUntap = (_game, source, permanent) => permanent.id === source.attached;
  });
  card('Vnwxt, Verbose Host', (cardDef, line) => {
    line('draw two cards instead');
    hooks(cardDef).draw = (game, source, playerIndex, n) =>
      playerIndex === source.ctrl && maxSpeed(game, playerIndex) ? n * 2 : n;
  });
  card('Hazoret, Godseeker', (cardDef, line) => {
    line("can't attack or block unless you have max speed");
    boost(
      cardDef,
      (game, source, permanent) =>
        source === permanent && !maxSpeed(game, source.ctrl) && { kws: ["can't attack or block"] },
    );
    const text = line("can't be blocked this turn");
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(
        rest(text),
        [
          pickOf(
            'a creature with power 2 or less',
            (game, permanent) => game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        fn((game, ctx) => {
          const chosen = game.perm(ctx.targets[0]);
          if (chosen) {
            eot(chosen, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
  const counterCount = (permanent: any) =>
    Object.values(permanent.counters).reduce((total: number, n) => total + (n as number), 0);
  card('Sab-Sunen, Luxa Embodied', (cardDef, line) => {
    line("can't attack or block unless it has an even number of counters");
    boost(
      cardDef,
      (_game, source, permanent) =>
        source === permanent && counterCount(source) % 2 === 1 && { kws: ["can't attack or block"] },
    );
    trig(
      cardDef,
      'main1',
      makeMode(
        rest(line('At the beginning of your first main phase')),
        [],
        fn((game, ctx) => {
          const god = self(game, ctx);
          if (!god) {
            return;
          }
          game.putCounters(god, '+1/+1', 1);
          if (counterCount(god) % 2 === 1) {
            game.draw(ctx.ctrl, 2);
          }
        }),
      ),
    );
  });
  card('Pyrewood Gearhulk', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line("Damage can't be prevented this turn")),
        [],
        fn((game, ctx) => {
          for (const other of creatures(game, ctx.ctrl)) {
            if (other.id !== ctx.source) {
              eot(other, { p: 2, t: 2, kws: ['vigilance', 'menace'] });
            }
          }
          game.bump(ctx.ctrl, 'noPrevent');
        }),
      ),
    );
  });
  card('Far Fortune, End Boss', (cardDef, line) => {
    line('deals that much damage plus 1 instead');
    hooks(cardDef).damage = (game, source, hit) => {
      const to = hit.player ?? hit.perm?.ctrl;
      return hit.n > 0 && hit.ctrl === source.ctrl && to !== source.ctrl && maxSpeed(game, source.ctrl)
        ? hit.n + 1
        : hit.n;
    };
  });
  card('Howlsquad Heavy', (cardDef, line) => {
    line('Other Goblins you control have haste');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Goblin') && { kws: ['haste'] },
    );
    const text = rest(line('That token attacks this combat if able'));
    const goblinToken = tokenFx(text.charAt(0).toUpperCase() + text.slice(1, text.indexOf('. ') + 1));
    trig(
      cardDef,
      'combat',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          game.exec(goblinToken, ctx);
          const { turn, turnLog } = game;
          const { combats } = turnLog;
          for (const goblin of ctx.made ?? []) {
            game.lasting.push({
              until: (now: G) => now.turn !== turn || now.turnLog.combats !== combats,
              boost: (permanent: any) => (permanent === goblin ? { p: 0, t: 0, kws: ['must attack'] } : undefined),
            });
          }
        }),
      ),
    );
    line('for each Goblin you control');
    speedMana(cardDef, (game, permanent) =>
      mine(game, permanent.ctrl, other => sub(game, other, 'Goblin')).map(() => ['R']),
    );
  });
  card('March of the World Ooze', (cardDef, line) => {
    line('base power and toughness 6/6');
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) && { base: [6, 6], add: ['Ooze'] };
    const text = line("if it's not their turn");
    const elephant = rest(text);
    trig(
      cardDef,
      'cast',
      { ...scripted(`Create ${elephant.slice(elephant.indexOf('you create ') + 11)}`), text: elephant },
      {
        when: (game, permanent, event) => event.player !== permanent.ctrl && game.active !== event.player,
      },
    );
  });
  card("Dredger's Insight", (cardDef, line) => {
    const insight = rest(line('mill four cards'));
    trig(
      cardDef,
      'leftGraveyard',
      makeMode(
        rest(line('leave your graveyard')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, 1)),
      ),
      {
        when: (_game, permanent, event) =>
          event.player === permanent.ctrl &&
          (event.cards ?? []).some((gone: any) => isType(def(gone.name), 'artifact', 'creature')),
      },
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        insight,
        [],
        fn((game, ctx) => {
          const milled = game.mill(ctx.ctrl, 4);
          game.event(`${game.pname(ctx.ctrl)} mills ${names(milled)}.`);
          game.pickCards(
            ctx.ctrl,
            insight.slice(insight.indexOf('. ') + 2),
            // A card that a replacement effect sent somewhere else was not milled into the graveyard.
            milled.filter(
              (held: any) =>
                game.players[ctx.ctrl].graveyard.includes(held) &&
                isType(def(held.name), 'artifact', 'creature', 'land'),
            ),
            0,
            1,
            (picked: any[]) => {
              for (const held of picked) {
                game.move(held, 'hand');
              }
            },
          );
        }),
      ),
    );
  });
  card('Possession Engine', (cardDef, line) => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line('gain control of target creature an opponent controls')),
        [
          pickOf(
            'a creature an opponent controls',
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const engine = self(game, ctx);
          const stolen = game.perm(ctx.targets[0]);
          if (!engine || !stolen) {
            return;
          }
          game.controlFor(stolen, ctx.ctrl, lostControl(game, engine));
          game.lasting.push({
            until: lostControl(game, engine),
            boost: (permanent: any) =>
              permanent === stolen ? { p: 0, t: 0, kws: ["can't attack or block"] } : undefined,
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ costs, copies, names and hidden cards

  card('Boom Scholar', (cardDef, line) => {
    line('Exhaust abilities of other permanents you control cost {2} less');
    // Every exhaust ability's text is its line on the card, which starts with the word.
    hooks(cardDef).abilityTax = (_game, source, playerIndex, holder, activated) =>
      holder !== source &&
      holder.ctrl === source.ctrl &&
      playerIndex === source.ctrl &&
      /^Exhaust — /.test(activated.text)
        ? -2
        : 0;
    const text = line('Creatures and Vehicles you control gain trample');
    exhaust(
      cardDef,
      text,
      { mana: '{4}{R}{G}' },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          for (const other of mine(game, ctx.ctrl, permanent => body(game, permanent))) {
            eot(other, { kws: ['trample'] });
          }
          const scholar = self(game, ctx);
          if (scholar) {
            game.putCounters(scholar, '+1/+1', 2);
          }
        }),
      ),
    );
  });
  card('Full Throttle', (cardDef, line) => {
    const phases = line('two additional combat phases');
    const untapText = line('untap all creatures that attacked this turn');
    spell(
      cardDef,
      makeMode(
        `${phases} ${untapText}`,
        [],
        fn((game, ctx) => {
          game.addSteps([...COMBAT_STEPS, ...COMBAT_STEPS]);
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'combat',
            [
              makeMode(
                untapText,
                [],
                fn(inner => {
                  for (const attack of inner.turnLog.attacks) {
                    const attacker = inner.perm(attack.perm);
                    if (attacker && game.isCreature(attacker)) {
                      inner.untap(attacker);
                    }
                  }
                }),
              ),
            ],
            { test: () => true },
          );
        }),
      ),
    );
  });
  card('Ancient Vendetta', (cardDef, line) => {
    const text = line('Choose a card name');
    spell(
      cardDef,
      makeMode(
        text,
        [OPP],
        fn((game, ctx) => {
          const target = ctx.targets[0];
          if (!target) {
            return;
          }
          const victim = game.players[+target.slice(1)];
          game.chooseName(
            ctx.ctrl,
            text.slice(0, text.indexOf('. ') + 1),
            () => true,
            (name: string) => {
              const zones: [string, any[]][] = [
                ['graveyard', victim.graveyard],
                ['hand', victim.hand],
                ['library', victim.library],
              ];
              const found = zones.flatMap(([zone, cards]) =>
                cards.filter(held => held.name === name).map(held => ({ held, zone })),
              );
              game.choose(
                ctx.ctrl,
                `Choose up to four cards named ${name} to exile.`,
                found.map(({ held, zone }) => ({ id: held.id, label: `${held.name} (${zone})` })),
                0,
                Math.min(4, found.length),
                (ids: string[]) => {
                  for (const { held } of found) {
                    if (ids.includes(held.id)) {
                      game.move(held, 'exile');
                    }
                  }
                  game.shuffle(victim.library);
                  game.event(`${victim.name} shuffles their library.`);
                },
              );
            },
          );
        }),
      ),
    );
  });
  card('Cursecloth Wrappings', (cardDef, line) => {
    const text = line('gains embalm until end of turn');
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [{ zone: 'gy', yours: true, filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const dead = game.gyCard(ctx.targets[0]);
          // A card with no mana cost gets an embalm cost that can't be paid, which is no ability to offer.
          const { manaCost } = dead ? def(dead.name) : { manaCost: '' };
          if (dead && manaCost) {
            game.giveCardAbility(dead, embalm(manaCost), ctx.ctrl, endOfTurn(game));
          }
        }),
      ),
    );
  });
  card('Gonti, Night Minister', (cardDef, line) => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(line("casts a spell they don't own")),
        [],
        fn((game, ctx) =>
          game.exec(
            { op: 'token', n: 1, tapped: false, theirs: false, token: 'Treasure' },
            Object.assign(Object.create(ctx), { ctrl: ctx.ev.player }),
          ),
        ),
      ),
      {
        when: (_game, _permanent, event) =>
          !!event.item?.card && !event.item.copy && event.item.card.owner !== event.player,
      },
    );
    trig(
      cardDef,
      'damage',
      makeMode(
        rest(line('exiles it face down')),
        [],
        fn((game, ctx) => {
          const looker = ctx.ev.ctrl;
          const [top] = game.players[ctx.ev.player].library;
          if (!top) {
            return;
          }
          game.exileFaceDown([top], [looker]);
          game.grant(top, { by: looker, zone: 'exile', any: true });
        }),
      ),
      {
        when: (game, permanent, event) =>
          !!event.combat &&
          event.player !== undefined &&
          event.player !== permanent.ctrl &&
          !!event.src &&
          'ctrl' in event.src &&
          game.isCreature(event.src),
      },
    );
  });

  card('The Aetherspark', (cardDef, line) => {
    const statics = line("can't be attacked");
    const host = (game: G, spark: any) => {
      const equipped = game.perm(spark.attached);
      return equipped && game.isCreature(equipped) ? equipped : undefined;
    };
    hooks(cardDef).attack = (game, source, _attacker, target) =>
      target?.id === source.id && host(game, source) ? `${cardDef.name} can't be attacked while it is attached.` : null;
    // One trigger for each combat damage step, for all the damage the equipped creature dealt in it, which the
    // events of that step add up as they are heard.
    const tally = (event: any) => `spark:${event.batch}:${event.src.id}`;
    trig(
      cardDef,
      'damage',
      makeMode(
        statics.split('"')[1],
        [],
        fn((game, ctx) => {
          const spark = self(game, ctx);
          if (spark) {
            game.putCounters(spark, 'loyalty', spark.used[tally(ctx.ev)] ?? 0);
          }
        }),
      ),
      {
        when: (game, permanent, event) => {
          if (!event.combat || game.active !== permanent.ctrl || !event.src || event.src !== host(game, permanent)) {
            return false;
          }
          const first = !(tally(event) in permanent.used);
          Object.assign(permanent.used, { [tally(event)]: (permanent.used[tally(event)] ?? 0) + event.n });
          return first;
        },
      },
    );
    const attach = line('+1: ');
    ability(
      cardDef,
      attach,
      { loyalty: 1 },
      makeMode(
        rest(attach),
        [
          pickOf(
            'a creature you control',
            (game, permanent, ctrl) => permanent.ctrl === ctrl && game.isCreature(permanent),
            true,
          ),
        ],
        fn((game, ctx) => {
          const creature = game.perm(ctx.targets[0]);
          if (!creature) {
            return;
          }
          game.exec({ op: 'attach', t: 0 }, ctx);
          game.putCounters(creature, '+1/+1', 1);
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ every card the shared patterns finish

  for (const cardDef of Object.values(CARDS)) {
    if (cardDef.set !== 'dft' || cardDef.supported || /^layout/.test(cardDef.unsupported ?? '')) {
      continue;
    }
    const lines = (cardDef.unsupported ?? '').split(' | ').map(line => line.replace(/\bthis Vehicle\b/gi, '~'));
    if (isType(cardDef, 'instant', 'sorcery') || lines.some(line => !AUTO.test(line))) {
      continue;
    }
    try {
      card(cardDef.name);
    } catch {
      // A line the patterns could not finish: the card stays unwritten and setcheck lists it.
    }
  }
  for (const cardDef of Object.values(CARDS)) {
    if (cardDef.set === 'dft') {
      recycle(cardDef);
    }
  }
  // ------------------------------------------------------------------ mana that may be spent only on some things

  // "Spend this mana only to cast an artifact spell or activate an ability".
  const artifactOrAbility = (tags: string[]) =>
    tags.includes('ability') || (tags.includes('spell') && tags.includes('artifact'));
  const abilitiesOnly = (tags: string[]) => tags.includes('ability');
  card('Guidelight Optimizer', (cardDef, line) => {
    line('Spend this mana');
    cardDef.mana.push({ colors: ['U'], only: artifactOrAbility });
  });
  card('Boommobile', (cardDef, line) => {
    const enters = line('enters');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(enters),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a color.',
            ['W', 'U', 'B', 'R', 'G'].map(color => ({ id: color, label: color })),
            1,
            1,
            ([color]: string[]) =>
              game.exec({ op: 'mana', out: [[color], [color], [color], [color]], only: abilitiesOnly }, ctx),
          ),
        ),
      ),
    );
    const text = line('Exhaust');
    exhaust(
      cardDef,
      text,
      { mana: text.match(/(?:\{[^}T]+\})+/)![0] },
      makeMode(
        rest(text),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          game.exec({ op: 'damage', t: 0, n: ctx.x ?? 0 }, ctx);
          const vehicle = self(game, ctx);
          if (vehicle) {
            game.putCounters(vehicle, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      ),
    );
  });
  card('Redshift, Rocketeer Chief', (cardDef, line) => {
    oneColorMana(cardDef, line('Add X'), (game, permanent) => game.power(permanent), abilitiesOnly);
    const text = line('Exhaust');
    exhaust(
      cardDef,
      text,
      { mana: text.match(/(?:\{[^}T]+\})+/)![0] },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          const cards = hand.filter((held: any) => isPermanent(def(held.name)));
          game.pickCards(ctx.ctrl, `${rest(text)} Choose the cards.`, cards, 0, cards.length, (chosen: any[]) => {
            // An Aura put onto the battlefield this way enchants what its controller chooses, and stays in hand when
            // there is nothing it could enchant (CR 303.4f).
            const next = (i: number) => {
              const held = chosen[i];
              if (!held) {
                return;
              }
              const { enchant } = def(held.name);
              const hosts = enchant ? game.battlefield.filter((x: any) => game.matches(enchant, x, ctx.ctrl)) : [];
              if (!enchant) {
                if (game.take(held)) {
                  game.enter(held, ctx.ctrl);
                }
                next(i + 1);
              } else if (!hosts.length) {
                next(i + 1);
              } else {
                game.pickPerms(ctx.ctrl, `Choose what ${held.name} enchants.`, hosts, 1, 1, ([host]: any[]) => {
                  if (game.take(held)) {
                    game.enter(held, ctx.ctrl, { attachTo: host.id });
                  }
                  next(i + 1);
                });
              }
            };
            next(0);
          });
        }),
      ),
    );
  });
  defineCard('Ketramose, the New Dawn', cardDef => {
    const exiled = (game: G) => game.players.reduce((n: number, player: any) => n + player.exile.length, 0);
    boost(cardDef, (game, source, permanent) =>
      permanent === source && exiled(game) < 7 ? { p: 0, t: 0, kws: ["can't attack or block"] } : undefined,
    );
    // The exile records come in one batch however many cards went at once, so one event is one trigger.
    trig(
      cardDef,
      'exiled',
      makeMode(rest(row(cardDef, 'during your turn')), [], { op: 'draw', n: 1 }, { op: 'life', n: -1 }),
      {
        when: (game, holder, event) =>
          game.active === holder.ctrl &&
          event.records.some(
            (record: any) => !record.token && (record.from === 'graveyard' || record.from === 'battlefield'),
          ),
      },
    );
  });
  defineCard('Waxen Shapethief', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickPerms(
        ctrl,
        `You may have ${cardDef.name} enter as a copy of an artifact or creature you control. Choose nothing to have it enter as itself.`,
        game.battlefield.filter(
          (permanent: any) =>
            permanent.ctrl === ctrl && (game.isCreature(permanent) || game.hasType(permanent, 'artifact')),
        ),
        0,
        1,
        ([copied]: any[]) => enter(copied ? { copyOf: copied } : {}),
      );
  });
  defineCard('Lifecraft Engine', cardDef => {
    // The creature types among the loaded creature cards, without the card types and the artifact, enchantment and
    // land types some of them also have, which are not creature types (CR 205.3m).
    const other = new Set('Clue Equipment Food Saga Treasure Vehicle Plains Island Swamp Mountain Forest'.split(' '));
    const types = [
      ...new Set(
        Object.values(CARDS)
          .filter(each => each.types.includes('creature'))
          .flatMap(each => each.subtypes)
          .filter(type => /^[A-Z]/.test(type) && !other.has(type)),
      ),
    ].sort();
    noteAsEnters(cardDef, 'Choose a creature type.', () => types);
    // ponytail: every Vehicle its controller controls has the type, creature or not, since asking whether a permanent
    // is a creature here would ask this hook again; a Vehicle that is not a creature has no use for a creature type.
    hooks(cardDef).types = (game, source, permanent) =>
      source.note && permanent.ctrl === source.ctrl && game.defOf(permanent).subtypes.includes('Vehicle')
        ? { add: [source.note] }
        : undefined;
    boost(cardDef, (game, source, permanent) =>
      source.note &&
      permanent !== source &&
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      game.hasType(permanent, source.note)
        ? { p: 1, t: 1 }
        : undefined,
    );
    withCrew(cardDef, 3);
  });
  defineCard('Mimeoplasm, Revered One', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter, info) => {
      const x = info.x ?? 0;
      const creatureCards = game.players[ctrl].graveyard.filter((each: any) =>
        def(each.name).types.includes('creature'),
      );
      if (!x || !creatureCards.length) {
        enter();
        return;
      }
      game.pickCards(
        ctrl,
        `Exile up to ${x} creature cards from your graveyard.`,
        creatureCards,
        0,
        Math.min(x, creatureCards.length),
        (cards: any[]) => {
          for (const each of cards) {
            game.move(each, 'exile');
          }
          // Each as the object it became in exile (CardRef), so a card that leaves exile is no longer one of them.
          const exiled = cards.map((each: any) => game.ref(each)).filter(Boolean);
          enter({
            ...(cards.length && { counters: { '+1/+1': 3 * cards.length } }),
            afterEntering: (permanent: any) => {
              permanent.exiledWith = exiled;
            },
          });
        },
      );
    };
    const line = row(cardDef, '{2}:');
    const exiledWith = (game: G, source: any) =>
      (game.perm(source)?.exiledWith ?? []).filter(
        (ref: any) => game.same(ref) && def(ref.card.name).types.includes('creature'),
      );
    // ponytail: the cards are in exile, which has no target zone of its own; the list of legal targets is what counts.
    const spec: TargetSpec = {
      zone: 'gy',
      desc: 'a creature card exiled with it',
      pick: (game, _ctrl, source) => exiledWith(game, source).map((ref: any) => ref.card.id),
    };
    ability(
      cardDef,
      line,
      { mana: '{2}' },
      makeMode(
        after(line),
        [spec],
        fn((game, ctx) => {
          const holder = game.perm(ctx.source);
          const ref = exiledWith(game, ctx.source).find((each: any) => each.card.id === ctx.targets[0]);
          if (!holder || !ref) {
            return;
          }
          game.becomeCopy(holder, ref.card.name, {
            except: { power: 0, toughness: 0, also: { activated: [cardDef.activated.at(-1)!] } },
          });
        }),
      ),
    );
  });
  defineCard("Skyseer's Chariot", cardDef => {
    withCrew(cardDef, +row(cardDef, /^Crew \d/).slice(5));
    // Asked as a name_card decision, so every loaded name is not listed as an option.
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.chooseName(
        ctrl,
        'Choose a nonland card name.',
        (found: CardDef) => !isLand(found),
        (name: string) => enter({ note: name }),
      );
    const more = +row(cardDef, 'more to activate').match(/cost \{(\d+)\} more/)![1];
    // Any player's abilities, of a permanent or of a card in another zone, whose source has the chosen name.
    // Mana abilities too, which automatic payment prices through the same hook.
    hooks(cardDef).abilityTax = (game, source, _playerIndex, holder) => {
      const name = holder.id ? game.nameOf(holder) : holder.card?.name;
      return source.note && name === source.note ? more : 0;
    };
  });
  defineCard('Pit Automaton', cardDef => {
    const mana = row(cardDef, 'Spend this mana only');
    ability(
      cardDef,
      mana,
      { tap: true },
      makeMode(
        rest(mana),
        [],
        fn((game, ctx) =>
          game.exec({ op: 'mana', out: [['C'], ['C']], only: (tags: string[]) => tags.includes('ability') }, ctx),
        ),
      ),
      { mana: true },
    );
    const line = row(cardDef, 'When you next activate');
    ability(
      cardDef,
      line,
      { mana: line.match(/^((?:\{[^}T]+\})+)/)![1], tap: true },
      makeMode(
        line.slice(line.indexOf('When you next')),
        [],
        fn((game, ctx) => {
          let fired = false;
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'activated',
            [
              makeMode(
                line.slice(line.indexOf('When you next')),
                [],
                fn((inner, later) => {
                  if (inner.stack.includes(later.ev.item)) {
                    inner.copyItem(later.ev.item, later.ctrl);
                  }
                }),
              ),
            ],
            {
              test: (event: any) => {
                if (fired || event.player !== ctx.ctrl || event.mana || event.ability?.kind !== 'exhaust') {
                  return false;
                }
                fired = true;
                return true;
              },
            },
          );
        }),
      ),
    );
  });
  defineCard('Winter, Cursed Rider', cardDef => {
    // The ward its artifacts have is the one printed on it.
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.hasType(permanent, 'artifact') && { wardAlt: cardDef.wardAlt },
    );
    const line = row(cardDef, 'Exhaust');
    const artifactCards = (game: G, me: number) =>
      game.players[me].graveyard.filter((each: any) => def(each.name).types.includes('artifact'));
    // The additional cost exiles that many artifact cards from its graveyard, so it is what X is.
    const exile = {
      definesX: true,
      can: (game: G, _permanent: any, me: number, x?: number) => x === undefined || artifactCards(game, me).length >= x,
      pay: (game: G, _permanent: any, me: number, paid: any, next: () => void) => {
        const x = paid.x ?? 0;
        game.pickCards(
          me,
          `Exile ${x} artifact card(s) from your graveyard.`,
          artifactCards(game, me),
          x,
          x,
          (cards: any[]) => {
            for (const each of cards) {
              if (game.take(each)) {
                game.players[me].exile.push(each);
              }
            }
            if (cards.length) {
              game.event(`${game.pname(me)} exiles ${names(cards)}.`);
            }
            next();
          },
        );
      },
    };
    exhaust(
      cardDef,
      line,
      { mana: line.match(/— ((?:\{[^}T]+\})+)/)![1], tap: true, extra: exile },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const x = ctx.x ?? 0;
          for (const permanent of game.battlefield.filter(
            (each: any) => each.id !== ctx.source && game.isCreature(each) && !game.hasType(each, 'artifact'),
          )) {
            eot(permanent, { p: -x, t: -x });
          }
        }),
      ),
    );
  });
}

export const dft: SetPlugin = {
  code: 'dft',
  name: 'Aetherdrift',
  requires: ['standard'],
  data: false,
  mechanics: [crew, saddle, speed, whileCreature],
  cards: finishCards,
};
