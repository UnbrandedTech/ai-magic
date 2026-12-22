// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.

import type { CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { BASICS, def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS, ENTER_EVENTS } from '../engine/types.ts';
import { castCounters, castWithCounters, withCastCounters } from '../mechanics/castCounters.ts';
import { coin, flipCoins, TWO_HEADED } from '../mechanics/coin.ts';
import { creatureSpellsCast, creatureSpellTypes, withCreatureSpellTypes } from '../mechanics/creatureSpellTypes.ts';
import { crew, crewedBy, withCrew } from '../mechanics/crew.ts';
import { GRANTS, grants } from '../mechanics/grants.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { meld, meldPair } from '../mechanics/meld.ts';
import { tiered, withTiers } from '../mechanics/tiered.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  bearerAttacks,
  boost,
  both,
  type Ctx,
  copyFx,
  createNamed,
  creatures,
  defineCard,
  divided,
  effectsOf,
  eitherCost,
  eot,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lostControl,
  makeMode,
  manaCost,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  onStack,
  pairs,
  pickOf,
  plusToken,
  sacOne,
  scripted,
  search,
  searchRevealed,
  show,
  spell,
  thisTurn,
  tokenFx,
  topOfLibrary,
  trig,
  untilStep,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) => {
    // A two-faced card is named for both faces, and its text carries the back face after a "//" line.
    const [own] = cardDef.name.split(' // ');
    return cardDef.text
      .split('\n// ')[0]
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(own, '~')
      .replaceAll(own.split(',')[0], '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|Vehicle|Saga)\b/gi,
        '~',
      );
  };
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
  // What an activated ability's line says after its cost.
  const costless = (line: string) => line.slice(line.indexOf(': ') + 2);
  // What a line says after its last long dash: a chapter's or a named ability's own words.
  const said = (line: string) => line.slice(line.lastIndexOf(' — ') + 3);
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const legendary = (game: G, permanent: any) => game.defOf(permanent).legendary && !permanent.nonLegend;
  const equipment = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => sub(game, permanent, 'Equipment'));
  const artifacts = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => game.hasType(permanent, 'artifact'));
  // The Equipment attached to a permanent.
  const gear = (game: G, permanent: any) =>
    game.battlefield.filter((other: any) => other.attached === permanent.id && sub(game, other, 'Equipment'));
  const token = (game: G, playerIndex: number, name: string, extra: any = {}) =>
    game.createTokens(playerIndex, [{ name, n: 1, opts: extra }])[0];
  // Looks at the top n cards, takes up to one that passes the test, and puts the rest on the bottom at random.
  const dig = (game: G, playerIndex: number, n: number, test: (cardDef: CardDef) => boolean) => {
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
          player.hand.push(card);
        }
        game.bottomRandom(playerIndex, top);
      },
    );
  };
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
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  const chapter = (cardDef: CardDef, chapters: number[], mode: Mode) => trig(cardDef, 'chapter', mode, { chapters });
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(clean(cardDef).split('\n')[0], targets, ...effects));
  const tiers = (cardDef: CardDef) =>
    withTiers(
      cardDef,
      (cardDef.modes ?? []).map(mode => parseCost(mode.text.split(' — ')[1])),
    );
  // Exiles the source of an ability and returns its card to the battlefield under its owner's control.
  const flicker = fn((game, ctx) => {
    const self = game.perm(ctx.source);
    if (!self) {
      return;
    }
    const { card, token: wasToken } = self;
    game.leave(self, 'exile');
    if (!wasToken && game.players[card.owner].exile.includes(card) && game.take(card)) {
      game.enter(card, card.owner);
    }
  });
  const untilMyNextTurn = (game: G, me: number, apply: (permanent: any) => any) => {
    const from = game.turn;
    game.lasting.push({ until: (x: G) => x.active === me && x.turn > from, boost: apply });
  };
  const towns = (game: G, playerIndex: number) => mine(game, playerIndex, permanent => sub(game, permanent, 'Town'));
  // The engine's attach() raises the `attached` event, which "whenever this becomes attached" abilities hear.
  const attachTo = (game: G, worn: any, host: any) => game.attach(worn, host);
  // Counters a spell unless its controller pays n generic mana; it may be exiled instead of going to a graveyard.
  const counterUnless = (game: G, ctx: Ctx, itemId: string | null, n: number, exile: boolean) => {
    const item = game.stack.find((entry: any) => entry.id === itemId);
    if (!item) {
      return;
    }
    // The same tests as the engine's own counter op, a permanent's `noCounter` hook included.
    if (
      item.noCounter ||
      (item.card && game.spellDef(item).uncounterable) ||
      [...game.holders('h:noCounter')].some((source: any) => game.defOf(source).h?.noCounter?.(game, source, item))
    ) {
      game.event(`${item.name} can't be countered.`);
      return;
    }
    const counter = () => {
      game.stack = game.stack.filter((entry: any) => entry !== item);
      if (item.card && !item.copy) {
        // offStack() sends it where the way it was cast says, or through the graveyard's replacements.
        if (exile) {
          game.players[item.card.owner].exile.push(item.card);
        } else {
          game.offStack(item, ctx.ctrl);
        }
      }
      game.event(`${item.name} is countered${exile ? ' and exiled' : ''}.`);
    };
    const cost = { generic: n, pips: [] };
    if (!game.plan(item.ctrl, cost)) {
      counter();
      return;
    }
    game.choose(
      item.ctrl,
      `${ctx.name} will counter ${item.name} unless you pay {${n}}.`,
      [
        { id: 'pay', label: `Pay {${n}}` },
        { id: 'decline', label: 'Let it be countered' },
      ],
      1,
      1,
      ([id]: string[]) => {
        if (id !== 'pay') {
          counter();
          return;
        }
        game.pay(item.ctrl, game.plan(item.ctrl, cost));
        game.event(`${game.pname(item.ctrl)} pays {${n}}.`);
      },
    );
  };
  // The 0/1 black Wizard token that pings each opponent when its controller casts a noncreature spell.
  const WIZARD = namedToken('Wizard 0/1 pinger', {
    name: 'Wizard',
    types: ['creature'],
    subtypes: ['Wizard'],
    typeLine: 'Token Creature — Wizard',
    colors: ['B'],
    power: 0,
    toughness: 1,
    triggers: [{ on: 'castNoncreature', modes: [scripted('~ deals 1 damage to each opponent.')] }],
  });
  // Returns a creature that died to the battlefield tapped under its owner's control, if its card is still the object
  // it became in the graveyard (CR 400.7): the `dies` event's `ref`.
  const comeBack = (game: G, event: any) => {
    const { card, token: wasToken } = event.perm;
    if (wasToken || !game.same(event.ref) || !game.take(card)) {
      return;
    }
    game.enter(card, card.owner, { tapped: true });
  };
  // Puts a card onto the battlefield other than by casting or playing it. What it asks as it enters, and what an
  // Aura enchants, are asked as for any permanent (see Zones.enterAll). `then` runs once it has entered.
  const putOnto = (game: G, card: any, ctrl: number, options: any = {}, then: (permanent: any) => void = () => {}) =>
    game.enter(card, ctrl, { ...options, afterEntering: then });
  const attacking = (game: G, permanent: any) =>
    !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id);
  // The 2/2 green Bird token that grows for the turn whenever a land enters under its controller's control.
  const BIRD = namedToken('Bird 2/2 landfall', {
    name: 'Bird',
    types: ['creature'],
    subtypes: ['Bird'],
    typeLine: 'Token Creature — Bird',
    colors: ['G'],
    power: 2,
    toughness: 2,
    triggers: [{ on: 'landfall', modes: [scripted('~ gets +1/+0 until end of turn.')] }],
  });
  // "When you next cast a spell of this kind this turn": a delayed trigger that happens once.
  const nextCast = (
    game: G,
    me: number,
    name: string,
    text: string,
    test: (cardDef: CardDef) => boolean,
    apply: (item: any) => void,
  ) => {
    let spent = false;
    game.turnTrigs.push({
      on: 'cast',
      test: (event: any) => {
        if (spent || event.player !== me || !test(event.d)) {
          return false;
        }
        spent = true;
        return true;
      },
      ctrl: me,
      name,
      text,
      fn: (event: any) => apply(event.item),
    });
  };
  const vehicle = (cardDef: CardDef) => withCrew(cardDef, +row(cardDef, /^Crew \d/).slice(5));

  // ------------------------------------------------------------------ colorless

  defineCard('Summon: Bahamut', cardDef =>
    chapter(
      cardDef,
      [4],
      makeMode(
        row(cardDef, 'IV —'),
        [],
        fn((game, ctx) => {
          const total = mine(game, ctx.ctrl, permanent => permanent.id !== ctx.source).reduce(
            (sum: number, permanent: any) => sum + game.defOf(permanent).mv,
            0,
          );
          game.damagePlayer(1 - ctx.ctrl, total, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ white

  defineCard('Adelbert Steiner', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      const n = permanent === source ? equipment(game, source.ctrl).length : 0;
      return n > 0 && { p: n, t: n };
    }),
  );
  defineCard('Aerith Gainsborough', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const n = ctx.ev.perm.counters['+1/+1'] ?? 0;
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (n && legendary(game, permanent)) {
              game.putCounters(permanent, '+1/+1', n);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Aerith Rescue Mission', cardDef => {
    const [first, second] = clean(cardDef).split('\n').slice(1);
    // The slots share a group, so the view marks them distinct and none may repeat a creature.
    const any = battlefield('creature', { optional: true, group: 'any' });
    spell(
      cardDef,
      { ...scripted(said(first)), text: first },
      makeMode(
        second,
        [any, any, any],
        fn((game, ctx) => {
          const tapped = ctx.targets.map((id: string) => game.perm(id)).filter(Boolean);
          for (const permanent of tapped) {
            game.tap(permanent);
          }
          game.pickPerms(ctx.ctrl, 'Put a stun counter on one of them.', tapped, 1, 1, ([permanent]: any[]) => {
            if (permanent) {
              game.putCounters(permanent, 'stun', 1);
            }
          });
        }),
      ),
    );
  });
  defineCard('Ambrosia Whiteheart', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, you may'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            "You may return another permanent you control to its owner's hand.",
            mine(game, ctx.ctrl, permanent => permanent.id !== ctx.source),
            0,
            1,
            ([permanent]: any[]) => {
              if (permanent) {
                game.leave(permanent, 'hand');
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Ashe, Princess of Dalmasca', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 5, found => found.types.includes('artifact'))),
      ),
    ),
  );
  defineCard("Auron's Inspiration", cardDef => {
    whole(
      cardDef,
      [],
      fn(game => {
        for (const attack of game.combat?.attackers ?? []) {
          const permanent = game.perm(attack.id);
          if (permanent) {
            eot(permanent, { p: 2 });
          }
        }
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Cloud, Midgar Mercenary', cardDef => {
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
            'an Equipment card',
            found => found.subtypes.includes('Equipment'),
            card => game.move(card, 'hand'),
          ),
        ),
      ),
    );
    // While something is attached to it as Equipment, its own triggers and those of that Equipment happen twice.
    hooks(cardDef).trigX = (game, source, permanent) => {
      const worn = gear(game, source);
      return worn.length && (permanent === source || worn.includes(permanent)) ? 1 : 0;
    };
  });
  defineCard('Coeurl', cardDef =>
    ability(
      cardDef,
      row(cardDef),
      { mana: row(cardDef).split(',')[0], tap: true },
      makeMode(
        costless(row(cardDef)),
        [
          pickOf(
            'a nonenchantment creature',
            (game, permanent) => game.isCreature(permanent) && !game.hasType(permanent, 'enchantment'),
          ),
        ],
        { op: 'tap', t: 0 },
      ),
    ),
  );
  defineCard('Delivery Moogle', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const fits = (card: any) => def(card.name).types.includes('artifact') && def(card.name).mv <= 2;
          const find = (library: boolean) =>
            game.pickCards(
              ctx.ctrl,
              'Choose an artifact card with mana value 2 or less to put into your hand, or nothing.',
              [...player.graveyard.filter(fits), ...(library ? player.library.filter(fits) : [])],
              0,
              1,
              ([card]: any[]) => {
                if (card) {
                  game.event(`${player.name} reveals ${card.name}.`);
                  game.move(card, 'hand');
                }
                if (library) {
                  game.shuffle(player.library);
                }
              },
            );
          game.may(
            ctx.ctrl,
            'Search your library as well as your graveyard?',
            () => find(true),
            () => find(false),
          );
        }),
      ),
    ),
  );
  defineCard('Bahamut, Warden of Light', cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(
        row(cardDef, 'I, II —'),
        [],
        fn((game, ctx) => {
          const others = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.id !== ctx.source);
          for (const permanent of others) {
            game.putCounters(permanent, '+1/+1', 1);
          }
          for (const permanent of others) {
            if (game.here(permanent)) {
              eot(permanent, { kws: ['flying'] });
            }
          }
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(row(cardDef, 'III —'), [battlefield('permanent')], { op: 'destroy', t: 0 }, flicker),
    );
  });
  defineCard("Dion, Bahamut's Dominant // Bahamut, Warden of Light", cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        (permanent === source || (game.isCreature(permanent) && sub(game, permanent, 'Knight'))) && {
          kws: ['flying'],
        },
    ),
  );
  defineCard('Fate of the Sun-Cryst', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const permanent = game.perm(targets[0]);
      return permanent?.tapped && game.isCreature(permanent) ? 2 : 0;
    };
  });
  defineCard('From Father to Son', cardDef => {
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'a Vehicle card',
          found => found.subtypes.includes('Vehicle'),
          card => {
            if (ctx.item?.from === 'graveyard') {
              game.enter(card, ctx.ctrl);
            } else {
              game.move(card, 'hand');
            }
          },
        ),
      ),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard("G'raha Tia", cardDef =>
    when(
      cardDef,
      'leaves',
      { ...scripted(said(row(cardDef, 'die')).split(', ')[1].split('. ')[0]), text: row(cardDef, 'die') },
      (game, self, event) =>
        event.to === 'graveyard' &&
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        (game.isCreature(event.perm) || game.hasType(event.perm, 'artifact')),
      true,
    ),
  );
  defineCard('Gaelicat', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && artifacts(game, source.ctrl).length >= 2 && { p: 2 },
    ),
  );
  defineCard('Magitek Scythe', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, you may attach'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const scythe = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          if (!scythe || !permanent) {
            return;
          }
          game.may(ctx.ctrl, `Attach ${game.label(scythe)} to ${game.label(permanent)}?`, () => {
            game.attach(scythe, permanent, true);
            game.event(`${game.label(scythe)} is attached to ${game.label(permanent)}.`);
            eot(permanent, { kws: ['first strike', 'must be blocked'] });
          });
        }),
      ),
    ),
  );
  defineCard('Magitek Armor', cardDef => {
    vehicle(cardDef);
    trig(cardDef, 'etb', scripted(rest(row(cardDef, 'enters'))));
  });
  defineCard('Magitek Infantry', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && artifacts(game, source.ctrl).some((other: any) => other !== source) && { p: 1 },
    );
    const line = row(cardDef, ': Search');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            `a card named ${cardDef.name}`,
            found => found.name === cardDef.name,
            card => game.enter(card, ctx.ctrl, { tapped: true }),
          ),
        ),
      ),
    );
  });
  defineCard("Moogles' Valor", cardDef => {
    const [moogle, shield] = scripted(row(cardDef).slice(row(cardDef).indexOf(', ') + 2)).effects;
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        game.exec({ ...moogle, n: creatures(game, ctx.ctrl).length }, ctx);
        game.exec(shield, ctx);
      }),
    );
  });
  defineCard('Restoration Magic', cardDef => {
    const [first, second, third] = clean(cardDef).split('\n').slice(1);
    const safe = { kws: ['hexproof', 'indestructible'] };
    const one = (life: number) =>
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, safe);
        }
        if (life) {
          game.life(ctx.ctrl, life);
        }
      });
    spell(
      cardDef,
      makeMode(first, [battlefield('permanent')], one(0)),
      makeMode(second, [battlefield('permanent')], one(3)),
      makeMode(
        third,
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl)) {
            eot(permanent, safe);
          }
          game.life(ctx.ctrl, 6);
        }),
      ),
    );
    tiers(cardDef);
  });
  defineCard('Sidequest: Catch a Fish // Cooking Campsite', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [top] = player.library;
          if (!top) {
            return;
          }
          const found = def(top.name);
          if (!found.types.includes('artifact') && !found.types.includes('creature')) {
            show(game, ctx.ctrl, `The top card of your library is ${top.name}.`);
            return;
          }
          game.may(
            ctx.ctrl,
            `The top card of your library is ${top.name}. Reveal it and put it into your hand?`,
            () => {
              game.event(`${player.name} reveals ${top.name}.`);
              game.move(top, 'hand');
              token(game, ctx.ctrl, 'Food');
              game.exec({ op: 'transform', t: 'self' }, ctx);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Slash of Light', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = creatures(game, ctx.ctrl).length + equipment(game, ctx.ctrl).length;
        if (permanent) {
          game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    ),
  );
  defineCard('Snow Villiers', cardDef => {
    hooks(cardDef).base = (game, permanent) => [creatures(game, permanent.ctrl).length, cardDef.toughness ?? 0];
  });
  defineCard('Stiltzkin, Moogle Merchant', cardDef => {
    const line = row(cardDef, ': Target');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        costless(line),
        [OPP, battlefield('permanent you control', { filter: { types: ['permanent'], ctrl: 'you', other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[1]);
          if (!ctx.targets[0] || !permanent || permanent.ctrl !== ctx.ctrl) {
            return;
          }
          game.gainControl(permanent, 1 - ctx.ctrl);
          if (permanent.ctrl !== ctx.ctrl) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
  });
  defineCard('Summon: Choco/Mog', cardDef =>
    chapter(
      cardDef,
      [1, 2, 3, 4],
      makeMode(
        row(cardDef, 'I, II'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source) {
              eot(permanent, { p: 1 });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Summon: Knights of Round', cardDef =>
    chapter(
      cardDef,
      [5],
      makeMode(
        row(cardDef, /^V —/),
        [],
        fn((game, ctx) => {
          const others = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.id !== ctx.source);
          for (const permanent of others) {
            eot(permanent, { p: 2, t: 2 });
          }
          for (const permanent of others) {
            game.putCounters(permanent, 'indestructible', 1);
          }
        }),
      ),
    ),
  );
  defineCard('Summon: Primal Garuda', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(row(cardDef, 'I —'), [battlefield('tapped creature an opponent controls')], {
        op: 'damage',
        n: 4,
        t: 0,
      }),
    );
    chapter(
      cardDef,
      [2, 3],
      makeMode(
        row(cardDef, 'II, III —'),
        [battlefield('creature you control', { filter: { types: ['creature'], ctrl: 'you', other: true } })],
        { op: 'pump', t: 0, p: 1, tt: 0, kws: ['flying'] },
      ),
    );
  });
  defineCard('Hydaelyn, the Mothercrystal', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [battlefield('creature you control', { filter: { types: ['creature'], ctrl: 'you', other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          untilMyNextTurn(game, ctx.ctrl, other => other === permanent && { p: 0, t: 0, kws: ['indestructible'] });
          if (legendary(game, permanent)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Venat, Heart of Hydaelyn // Hydaelyn, the Mothercrystal', cardDef => {
    const cast = row(cardDef, 'legendary spell');
    when(
      cardDef,
      'cast',
      { ...scripted(cast.split(', ')[1].split('. ')[0]), text: cast },
      (_game, self, event) => event.player === self.ctrl && event.d.legendary,
      true,
    );
    const line = row(cardDef, ': Exile target');
    ability(
      cardDef,
      line,
      { mana: said(line).split(',')[0], tap: true },
      makeMode(
        costless(line).replace(' Activate only as a sorcery.', ''),
        [battlefield('nonland permanent')],
        { op: 'exile', t: 0 },
        { op: 'transform', t: 'self' },
      ),
      { sorcery: true },
    );
  });
  defineCard('Weapons Vendor', cardDef => {
    const line = row(cardDef, 'beginning of combat');
    const [offer, attach] = line.split('. When you do, ');
    when(
      cardDef,
      'combat',
      makeMode(
        offer,
        [],
        fn((game, ctx) => {
          const cost = parseCost('{1}');
          if (!equipment(game, ctx.ctrl).length || !game.plan(ctx.ctrl, cost)) {
            return;
          }
          game.may(ctx.ctrl, 'Pay {1}?', () => {
            game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost));
            reflex(
              game,
              ctx,
              makeMode(
                attach,
                [battlefield('Equipment you control'), battlefield('creature you control')],
                fn((x, inner) => {
                  const [worn, host] = inner.targets.map((id: string) => x.perm(id));
                  if (!worn || !host) {
                    return;
                  }
                  game.attach(worn, host, true);
                  x.event(`${x.label(worn)} is attached to ${x.label(host)}.`);
                }),
              ),
            );
          });
        }),
      ),
      (game, self, event) => event.player === self.ctrl && equipment(game, self.ctrl).length > 0,
    );
  });
  defineCard("You're Not Alone", cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = creatures(game, ctx.ctrl).length >= 3 ? 4 : 2;
        if (permanent) {
          eot(permanent, { p: n, t: n });
        }
      }),
    ),
  );
  defineCard('Zack Fair', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        // The sacrifice is paid here so that what it carried is remembered for the resolution.
        extra: {
          can: (game, permanent) => game.canSacrifice(permanent),
          pay(game, permanent, _playerIndex, paid, next) {
            Object.assign(paid, {
              counters: { ...permanent.counters },
              gear: gear(game, permanent).map((worn: any) => worn.id),
            });
            game.sacrifice(permanent);
            next();
          },
        },
      },
      makeMode(
        costless(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['indestructible'] });
          for (const [kind, n] of Object.entries(ctx.paid.counters)) {
            game.putCounters(permanent, kind, n);
          }
          const worn = ctx.paid.gear.map((id: string) => game.perm(id)).filter(Boolean);
          game.pickPerms(
            ctx.ctrl,
            `Attach an Equipment to ${game.label(permanent)}.`,
            worn,
            1,
            1,
            ([chosen]: any[]) => {
              if (!chosen) {
                return;
              }
              game.attach(chosen, permanent, true);
              game.event(`${game.label(chosen)} is attached to ${game.label(permanent)}.`);
            },
          );
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ blue

  defineCard('Cargo Ship', cardDef => {
    cardDef.mana.push({ colors: ['C'], only: 'artifact' });
    vehicle(cardDef);
  });
  defineCard('Edgar, King of Figaro', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, artifacts(game, ctx.ctrl).length)),
      ),
    );
    // The coin itself is in mechanics/coin.ts, which every card that flips a coin goes through.
    flag(cardDef, TWO_HEADED);
  });
  defineCard('Ice Magic', cardDef => {
    const [first, second, third] = clean(cardDef).split('\n').slice(1);
    spell(
      cardDef,
      makeMode(first, [battlefield('creature')], { op: 'bounce', t: 0 }),
      makeMode(
        second,
        [battlefield('creature')],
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
            ([place]: string[]) => game.here(permanent) && game.leave(permanent, place),
          );
        }),
      ),
      makeMode(
        third,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'top');
          game.shuffle(game.players[permanent.card.owner].library);
        }),
      ),
    );
    tiers(cardDef);
  });
  defineCard('Shiva, Warden of Ice', cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(
        row(cardDef, 'I, II —'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) => {
          for (const land of game.lands(1 - ctx.ctrl)) {
            game.tap(land);
          }
        }),
        flicker,
      ),
    );
  });
  defineCard("Jill, Shiva's Dominant // Shiva, Warden of Ice", () => {});
  defineCard('The Lunar Whale', cardDef => {
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const { library } = game.players[playerIndex];
      return library.length && source.used.attacked === game.turn ? [{ c: library[0], zone: library }] : [];
    };
    vehicle(cardDef);
  });
  defineCard('Memories Returning', cardDef => {
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const cards = player.library.splice(0, 5);
        game.event(`${player.name} reveals ${names(cards)}.`);
        // You take one, the opponent buries one, twice over, and the card left over is yours.
        const turns = [ctx.ctrl, 1 - ctx.ctrl, ctx.ctrl, 1 - ctx.ctrl];
        const step = (i: number) => {
          if (i === turns.length || !cards.length) {
            player.hand.push(...cards.splice(0));
            return;
          }
          const keeps = turns[i] === ctx.ctrl;
          game.pickCards(
            turns[i],
            keeps
              ? 'Put one of the revealed cards into your hand.'
              : `Put one of the revealed cards on the bottom of ${player.name}'s library.`,
            cards,
            1,
            1,
            ([card]: any[]) => {
              cards.splice(cards.indexOf(card), 1);
              (keeps ? player.hand : player.library).push(card);
              game.event(`${card.name} goes to ${player.name}'s ${keeps ? 'hand' : 'library, on the bottom'}.`);
              step(i + 1);
            },
          );
        };
        step(0);
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Qiqirn Merchant', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    const full = parseCost(line.split(',')[0]);
    const words = line.slice(line.indexOf(': ') + 2);
    const mode = scripted(words.split('. ')[0]);
    // The ability is built as it is asked for, because its cost depends on the Towns its controller has.
    GRANTS.set(cardDef.name, (game, source, permanent) =>
      source === permanent
        ? [
            {
              cost: {
                mana: { ...full, generic: Math.max(0, full.generic - towns(game, source.ctrl).length) },
                tap: true,
                sac: true,
              },
              text: line,
              modes: [{ ...mode, text: words }],
            },
          ]
        : [],
    );
  });
  defineCard("Relm's Sketching", cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          'an artifact, creature or land',
          (game, permanent) =>
            game.isCreature(permanent) || game.hasType(permanent, 'artifact') || game.hasType(permanent, 'land'),
        ),
      ],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          game.copyToken(permanent, ctx.ctrl);
        }
      }),
    ),
  );
  defineCard('Retrieve the Esper', cardDef => {
    const [robot] = scripted(row(cardDef).split('. ')[0]).effects;
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const flashback = ctx.item?.from === 'graveyard';
        // Each token as it enters, as the tokens may wait on a question about their replacements.
        const afterEntering = (made: any) => flashback && game.putCounters(made, '+1/+1', 2);
        game.createTokens(ctx.ctrl, [{ name: (robot as any).token, n: 1, opts: { afterEntering } }]);
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Rook Turret', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Draw a card, then discard a card?', () => {
            game.draw(ctx.ctrl, 1);
            game.discard(ctx.ctrl, 1);
          }),
        ),
      ),
      (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    ),
  );
  defineCard('Scorpion Sentinel', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && game.lands(source.ctrl).length >= 7 && { p: 3 },
    ),
  );
  defineCard('Magicked Card', vehicle);
  defineCard('Sidequest: Card Collection // Magicked Card', cardDef => {
    const full = (game: G, playerIndex: number) => game.players[playerIndex].graveyard.length >= 8;
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          if (full(game, ctx.ctrl)) {
            game.exec({ op: 'transform', t: 'self' }, ctx);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && full(game, self.ctrl),
    );
  });
  defineCard('Sleep Magic', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], { op: 'tap', t: 'attached' }));
    flag(cardDef, 'freeze');
    when(
      cardDef,
      'damaged',
      scripted(rest(row(cardDef, 'is dealt damage'))),
      (_game, self, event) => event.perm.id === self.attached,
    );
  });
  defineCard('Stolen Uniform', cardDef =>
    whole(
      cardDef,
      [
        battlefield('creature you control'),
        pickOf('an Equipment', (game, permanent) => sub(game, permanent, 'Equipment')),
      ],
      fn((game, ctx) => {
        const [host, worn] = ctx.targets.map((id: string) => game.perm(id));
        if (!worn) {
          return;
        }
        const borrowed = worn.ctrl !== ctx.ctrl;
        game.gainControl(worn, ctx.ctrl, true);
        if (host) {
          attachTo(game, worn, host);
        }
        // Losing control of it this turn takes it off a creature of yours. Control goes back at cleanup.
        if (borrowed) {
          game.atCleanup.push(() => {
            // A control effect with a duration ends in controlEffects(), after this runs, so let it end first.
            game.controlEffects();
            const wearer = game.perm(worn.attached);
            if (game.here(worn) && worn.ctrl !== ctx.ctrl && wearer?.ctrl === ctx.ctrl) {
              worn.attached = undefined;
            }
          });
        }
      }),
    ),
  );
  defineCard('Summon: Leviathan', cardDef => {
    const sea = (game: G, permanent: any) =>
      game.isCreature(permanent) && sub(game, permanent, 'Kraken', 'Leviathan', 'Merfolk', 'Octopus', 'Serpent');
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [],
        fn(game =>
          game.leaveAll(
            game.battlefield
              .filter((each: any) => game.isCreature(each) && !sea(game, each))
              .map((perm: any) => ({ perm, to: 'hand' })),
          ),
        ),
      ),
    );
    const line = row(cardDef, 'II, III —');
    chapter(
      cardDef,
      [2, 3],
      makeMode(
        line,
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'attacks',
            test: (event: any) => sea(game, event.perm),
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: said(line).split(', ').slice(2).join(', '),
            fn: () => game.draw(ctx.ctrl, 1),
          }),
        ),
      ),
    );
  });
  defineCard('Summon: Shiva', cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(row(cardDef, 'I, II —'), [battlefield('creature an opponent controls')], { op: 'stun', n: 1, t: 0 }),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) =>
          game.draw(ctx.ctrl, creatures(game, 1 - ctx.ctrl).filter((permanent: any) => permanent.tapped).length),
        ),
      ),
    );
  });
  defineCard('Swallowed by Leviathan', cardDef =>
    whole(
      cardDef,
      [onStack('a spell', item => item.kind === 'spell')],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.slice(0, 2);
        game.bump(ctx.ctrl, 'scried');
        game.emit('scry', { player: ctx.ctrl });
        game.pickCards(
          ctx.ctrl,
          `Surveil 2: you see ${names(top)}. Choose the cards to put into your graveyard.`,
          top,
          0,
          top.length,
          (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'graveyard');
            }
            game.bump(ctx.ctrl, 'milled', cards.length);
            counterUnless(game, ctx, ctx.targets[0], player.graveyard.length, false);
          },
        );
      }),
    ),
  );
  defineCard('Syncopate', cardDef =>
    whole(
      cardDef,
      [onStack('a spell', item => item.kind === 'spell')],
      fn((game, ctx) => counterUnless(game, ctx, ctx.targets[0], ctx.x ?? 0, true)),
    ),
  );
  defineCard('Travel the Overworld', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => towns(game, playerIndex).length;
  });
  defineCard('Valkyrie Aerial Unit', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => artifacts(game, playerIndex).length;
  });

  // ------------------------------------------------------------------ black

  defineCard('Al Bhed Salvagers', cardDef =>
    when(
      cardDef,
      'leaves',
      { ...scripted(rest(row(cardDef))), text: row(cardDef) },
      (game, self, event) =>
        event.to === 'graveyard' &&
        event.perm.ctrl === self.ctrl &&
        (event.perm === self || game.isCreature(event.perm) || game.hasType(event.perm, 'artifact')),
    ),
  );
  defineCard('Ardyn, the Usurper', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Demon') && { kws: ['menace', 'lifelink', 'haste'] },
    );
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [graveyardTarget('a creature card in a graveyard', found => found.types.includes('creature'), false, true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled.`);
          // The copy is a definition of its own: the card's, but a 5/5 black Demon.
          const key = `${card.name} as a 5/5 black Demon`;
          TOKENS[key] ??= {
            ...def(card.name),
            token: true,
            colors: ['B'],
            subtypes: ['Demon'],
            power: 5,
            toughness: 5,
            h: { ...def(card.name).h, base: undefined },
            cda: undefined,
          };
          token(game, ctx.ctrl, key);
        }),
      ),
    );
  });
  defineCard('Circle of Power', cardDef => {
    const [first, second] = clean(cardDef).split('\n');
    spell(
      cardDef,
      makeMode(
        `${first} ${second}`,
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 2);
          game.life(ctx.ctrl, -2);
          // The token may wait on a question about its replacements, so it gets the boost itself as it enters.
          const empower = (permanent: any) =>
            game.isCreature(permanent) && sub(game, permanent, 'Wizard') && eot(permanent, { p: 1, kws: ['lifelink'] });
          creatures(game, ctx.ctrl).forEach(empower);
          token(game, ctx.ctrl, WIZARD, { afterEntering: empower });
        }),
      ),
    );
  });
  defineCard('Cornered by Black Mages', cardDef => {
    const [first, second] = clean(cardDef).split('\n');
    spell(
      cardDef,
      makeMode(
        `${first} ${second}`,
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const theirs = creatures(game, 1 - ctx.ctrl).filter((permanent: any) => game.canSacrifice(permanent));
          game.pickPerms(1 - ctx.ctrl, 'Choose a creature to sacrifice.', theirs, 1, 1, ([permanent]: any[]) => {
            if (permanent) {
              game.sacrifice(permanent);
            }
          });
        }),
        fn((game, ctx) => token(game, ctx.ctrl, WIZARD)),
      ),
    );
  });
  defineCard('Dark Confidant', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const card = player.library.shift();
          if (!card) {
            return;
          }
          player.hand.push(card);
          game.event(`${player.name} reveals ${card.name} and puts it into their hand.`);
          game.life(ctx.ctrl, -def(card.name).mv);
        }),
      ),
    ),
  );
  defineCard('Evil Reawakened', cardDef =>
    whole(
      cardDef,
      [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card && game.take(card)) {
          game.enter(card, ctx.ctrl, { counters: { '+1/+1': 2 } });
        }
      }),
    ),
  );
  defineCard('Fight On!', cardDef => {
    const dead = graveyardTarget(
      'a creature card in your graveyard',
      found => found.types.includes('creature'),
      true,
      true,
    );
    whole(
      cardDef,
      [
        { ...dead, group: 'any' },
        { ...dead, group: 'any' },
      ],
      fn((game, ctx) => {
        for (const id of new Set<string>(ctx.targets.filter(Boolean))) {
          const card = game.gyCard(id);
          if (card) {
            game.move(card, 'hand');
          }
        }
      }),
    );
  });
  defineCard('The Final Days', cardDef => {
    const horror = tokenName('Horror', 2, 2, ['B'], ['Horror'], false, []);
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const dead = game.players[ctx.ctrl].graveyard.filter((card: any) => def(card.name).types.includes('creature'));
        const n = ctx.item?.from === 'graveyard' ? dead.length : 2;
        game.createTokens(ctx.ctrl, [{ name: horror, n, opts: { tapped: true } }]);
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard("Braska's Final Aeon", cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(
        row(cardDef, 'I, II —'),
        [],
        fn((game, ctx) => {
          game.discard(1 - ctx.ctrl, 1);
          game.draw(ctx.ctrl, 1);
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            1 - ctx.ctrl,
            'Choose two creatures to sacrifice.',
            creatures(game, 1 - ctx.ctrl).filter((permanent: any) => game.canSacrifice(permanent)),
            2,
            2,
            (chosen: any[]) => game.sacrificeAll(chosen),
          ),
        ),
      ),
    );
  });
  defineCard("Jecht, Reluctant Guardian // Braska's Final Aeon", cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          if (!game.perm(ctx.source)) {
            return;
          }
          game.may(ctx.ctrl, `Exile ${cardDef.name.split(' // ')[0]} and return it transformed?`, () =>
            game.exec({ op: 'returnTransformed' }, ctx),
          );
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Kain, Traitorous Dragoon', cardDef => {
    cardDef.yourTurnKws = ['flying'];
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const { player: hurt, n } = ctx.ev;
          if (!self || self.ctrl === hurt) {
            return;
          }
          game.gainControl(self, hurt);
          if (self.ctrl !== hurt) {
            return;
          }
          game.draw(ctx.ctrl, n);
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n, opts: { tapped: true } }]);
          game.life(ctx.ctrl, -n);
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  });
  defineCard('Malboro', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const opp = game.players[1 - ctx.ctrl];
          game.discard(1 - ctx.ctrl, 1);
          game.life(1 - ctx.ctrl, -2);
          const cards = opp.library.splice(0, 3);
          opp.exile.push(...cards);
          game.event(`${opp.name} exiles ${names(cards)} from the top of their library.`);
        }),
      ),
    ),
  );
  defineCard('Phantom Train', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      {
        extra: sacOne(
          'another artifact or creature',
          (game, other, self) => other !== self && (game.isCreature(other) || game.hasType(other, 'artifact')),
        ),
      },
      makeMode(
        line.slice(line.indexOf(': ') + 2),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1);
          eot(self, { add: ['creature', 'Spirit'] });
        }),
      ),
    );
  });
  defineCard('Poison the Waters', cardDef => {
    const [first, second] = clean(cardDef).split('\n').slice(1);
    spell(
      cardDef,
      { ...scripted(first.slice(2)), text: first },
      makeMode(
        second,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = ctx.targets[0] === 'P0' ? 0 : 1;
          if (!ctx.targets[0]) {
            return;
          }
          const { hand, name } = game.players[who];
          game.event(`${name} reveals their hand: ${names(hand)}.`);
          game.pickCards(
            ctx.ctrl,
            `Choose an artifact or creature card for ${name} to discard.`,
            hand.filter((card: any) => ['artifact', 'creature'].some(type => def(card.name).types.includes(type))),
            1,
            1,
            (cards: any[]) => game.discardCards(who, cards),
          );
        }),
      ),
    );
  });
  defineCard('Qutrub Forayer', cardDef => {
    const [first, second] = clean(cardDef).split('\n').slice(1);
    // One word "target", so the two slots may not name the same card (CR 115.3).
    const buried = (yours: boolean) => ({
      ...graveyardTarget(`a card in ${yours ? 'your' : "an opponent's"} graveyard`, () => true, false, true),
      group: 'any',
      pick: (game: G, ctrl: number) => game.players[yours ? ctrl : 1 - ctrl].graveyard.map((card: any) => card.id),
    });
    // The two cards come from one graveyard, so each graveyard is a choice of its own.
    const exile = (yours: boolean) =>
      makeMode(
        `${second} (${yours ? 'your' : "an opponent's"} graveyard)`,
        [buried(yours), buried(yours)],
        fn((game, ctx) => {
          for (const id of new Set<string>(ctx.targets.filter(Boolean))) {
            const card = game.gyCard(id);
            if (card) {
              game.move(card, 'exile');
            }
          }
        }),
      );
    trig(cardDef, 'etb', [
      makeMode(
        first,
        [
          pickOf(
            'a creature that was dealt damage this turn',
            (game, permanent) => game.isCreature(permanent) && permanent.damage > 0,
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
      exile(true),
      exile(false),
    ]);
  });
  defineCard('Reno and Rude', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const hurt = game.players[ctx.ev.player];
          const card = hurt.library.shift();
          if (card) {
            hurt.exile.push(card);
            game.event(`${card.name} is exiled from the top of ${hurt.name}'s library.`);
          }
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice another creature or artifact.',
            mine(
              game,
              ctx.ctrl,
              permanent =>
                permanent.id !== ctx.source &&
                (game.isCreature(permanent) || game.hasType(permanent, 'artifact')) &&
                game.canSacrifice(permanent),
            ),
            0,
            1,
            ([permanent]: any[]) => {
              if (!permanent || !game.sacrifice(permanent)) {
                return;
              }
              if (card && hurt.exile.includes(card)) {
                game.grant(card, { by: ctx.ctrl, zone: 'exile', any: true, until: game.turn });
              }
            },
          );
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Resentful Revelation', cardDef => {
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 3);
        game.pickCards(
          ctx.ctrl,
          `You see ${names(top)}. Put one of them into your hand.`,
          top,
          1,
          1,
          ([card]: any[]) => {
            if (card) {
              player.hand.push(...top.splice(top.indexOf(card), 1));
            }
            for (const gone of top) {
              game.bury(gone);
            }
          },
        );
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard("Shambling Cie'th", cardDef => {
    const line = row(cardDef, 'Whenever');
    const cost = parseCost('{B}');
    cardDef.gyTrigs = [
      {
        on: 'castNoncreature',
        when: (_game, self, event) => event.player === self.ctrl,
        modes: [
          makeMode(
            line,
            [],
            fn((game, ctx) => {
              const { card } = ctx.ev;
              const inGraveyard = () => game.same(ctx.ev.ref);
              if (!inGraveyard() || !game.plan(ctx.ctrl, cost)) {
                return;
              }
              game.may(ctx.ctrl, `Pay {B} to return ${card.name} to your hand?`, () => {
                game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost));
                if (inGraveyard()) {
                  game.move(card, 'hand');
                }
              });
            }),
          ),
        ],
      },
    ];
  });
  defineCard('Summon: Anima', cardDef => {
    chapter(
      cardDef,
      [1, 2, 3],
      makeMode(
        row(cardDef, 'I, II, III —'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, -1);
        }),
      ),
    );
    chapter(
      cardDef,
      [4],
      makeMode(
        row(cardDef, 'IV —'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            1 - ctx.ctrl,
            'Choose a creature to sacrifice.',
            creatures(game, 1 - ctx.ctrl).filter((permanent: any) => game.canSacrifice(permanent)),
            1,
            1,
            ([permanent]: any[]) => {
              if (permanent) {
                game.sacrifice(permanent);
              }
              game.life(1 - ctx.ctrl, -3);
            },
          ),
        ),
      ),
    );
  });
  defineCard('Summon: Primal Odin', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(row(cardDef, 'I —'), [battlefield('creature an opponent controls')], { op: 'destroy', t: 0 }),
    );
    const gains = row(cardDef, 'II —');
    chapter(
      cardDef,
      [2],
      makeMode(
        gains,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            Object.assign(self, { zantetsuken: true });
          }
        }),
      ),
    );
    // The ability it gains in chapter II is always written on it and only heard once it has been gained.
    when(
      cardDef,
      'combatDamage',
      makeMode(
        gains.slice(gains.indexOf('"') + 1, gains.lastIndexOf('"')),
        [],
        fn((game, ctx) =>
          game.win(1 - ctx.ev.player, `${cardDef.name} dealt combat damage to ${game.pname(ctx.ev.player)}`),
        ),
      ),
      (_game, self, event) => event.perm === self && !!self.zantetsuken,
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 2);
          game.life(ctx.ctrl, -2);
          game.life(1 - ctx.ctrl, -2);
        }),
      ),
    );
  });
  defineCard('Tonberry', cardDef => {
    cardDef.entersTapped = true;
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'stun', 1);
    cardDef.yourTurnKws = ['first strike', 'deathtouch'];
  });
  defineCard('Undercity Dire Rat', cardDef =>
    trig(cardDef, 'dies', { ...scripted(row(cardDef).split(', ')[1]), text: row(cardDef) }),
  );
  defineCard("Vayne's Treachery", cardDef => {
    cardDef.kicker = { sac: { types: ['artifact', 'creature'] }, text: row(cardDef, 'Kicker').slice(7) };
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target'),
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
  defineCard('Galian Beast', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => comeBack(game, ctx.ev)),
      ),
    ),
  );
  defineCard('Vincent Valentine // Galian Beast', cardDef => {
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          // Its power as it last existed on the battlefield (CR 608.2h), anthems of creatures that died with it too.
          const n = ctx.ev.lki?.power ?? game.power(ctx.ev.perm);
          if (self && n > 0) {
            game.putCounters(self, '+1/+1', n);
          }
        }),
      ),
      (_game, self, event) => event.perm.ctrl !== self.ctrl,
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.may(ctx.ctrl, `Transform ${game.label(self)}?`, () => game.transform(self));
          }
        }),
      ),
    );
  });
  defineCard("Vincent's Limit Break", cardDef => {
    const [shared, ...rows] = clean(cardDef).split('\n').slice(1);
    spell(
      cardDef,
      ...rows.map(tier => {
        const [power, toughness] = said(tier).replace('.', '').split('/').map(Number);
        return makeMode(
          `${tier} ${shared}`,
          [battlefield('creature you control')],
          fn((game, ctx) => {
            const permanent = game.perm(ctx.targets[0]);
            if (!permanent) {
              return;
            }
            eot(permanent, { base: [power, toughness] });
            game.turnTrigs.push({
              on: 'dies',
              test: (event: any) => event.perm === permanent,
              ctrl: permanent.ctrl,
              name: game.defOf(permanent).name,
              text: shared.slice(shared.indexOf('"') + 1, shared.lastIndexOf('"')),
              fn: (event: any) => comeBack(game, event),
            });
          }),
        );
      }),
    );
    tiers(cardDef);
  });
  defineCard('Shinryu, Transcendent Rival', () => {
    // With one opponent, the chosen player losing the game is already the game won.
  });
  defineCard('Zenos yae Galvus // Shinryu, Transcendent Rival', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose a creature an opponent controls.',
            creatures(game, 1 - ctx.ctrl),
            1,
            1,
            ([chosen]: any[]) => {
              const self = game.perm(ctx.source);
              if (self) {
                self.note = chosen?.id;
              }
              for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
                if (permanent !== chosen && permanent.id !== ctx.source) {
                  eot(permanent, { p: -2, t: -2 });
                }
              }
            },
          ),
        ),
      ),
    );
    when(
      cardDef,
      'leaves',
      makeMode(row(cardDef, 'leaves the battlefield'), [], { op: 'transform', t: 'self' }),
      (_game, self, event) => !self.face && !!self.note && event.perm.id === self.note,
    );
  });

  // ------------------------------------------------------------------ red

  defineCard('Barret Wallace', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) =>
          game.damagePlayer(
            1 - ctx.ctrl,
            creatures(game, ctx.ctrl).filter((permanent: any) => gear(game, permanent).length).length,
            ctx.kws,
            ctx.ctrl,
            game.dealer(ctx),
          ),
        ),
      ),
    ),
  );
  defineCard('Call the Mountain Chocobo', cardDef => {
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'a Mountain card',
          found => found.subtypes.includes('Mountain'),
          card => game.move(card, 'hand'),
          1,
          () => token(game, ctx.ctrl, BIRD),
        ),
      ),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Choco-Comet', cardDef => {
    const [first, second] = clean(cardDef).split('\n');
    spell(
      cardDef,
      makeMode(
        `${first} ${second}`,
        [{ zone: 'any' }],
        { op: 'damage', n: 'X', t: 0 },
        fn((game, ctx) => token(game, ctx.ctrl, BIRD)),
      ),
    );
  });
  defineCard('Ifrit, Warden of Inferno', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [battlefield('creature', { optional: true, filter: { types: ['creature'], other: true } })],
        { op: 'fight', t: 'self', t2: 0 },
      ),
    );
    chapter(
      cardDef,
      [2, 3],
      makeMode(
        row(cardDef, 'II, III —'),
        [],
        fn((game, ctx) => {
          game.players[ctx.ctrl].pool.push(['R'], ['R'], ['R'], ['R']);
          game.event(`${game.pname(ctx.ctrl)} adds {R}{R}{R}{R}.`);
          if ((game.perm(ctx.source)?.counters.lore ?? 0) >= 3) {
            flicker.fn(game, ctx);
          }
        }),
      ),
    );
  });
  defineCard("Clive, Ifrit's Dominant // Ifrit, Warden of Inferno", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Discard your hand, then draw cards equal to your devotion to red?', () => {
            game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
            const devotion = mine(game, ctx.ctrl).reduce(
              (total: number, permanent: any) =>
                total + game.defOf(permanent).cost.pips.filter((pip: string[]) => pip.includes('R')).length,
              0,
            );
            game.draw(ctx.ctrl, devotion);
          }),
        ),
      ),
    ),
  );
  defineCard('Coral Sword', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const [self, host] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (!host) {
            return;
          }
          if (self) {
            attachTo(game, self, host);
          }
          eot(host, { kws: ['first strike'] });
        }),
      ),
    ),
  );
  defineCard('The Fire Crystal', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.colors.includes('R') ? -1 : 0;
    const line = row(cardDef, ': Create');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        line.slice(line.indexOf(': ') + 2),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.copyToken(permanent, ctx.ctrl, {}, (copy: any) =>
            game.later(ctx.ctrl, cardDef.name, `Sacrifice ${game.label(copy)}.`, () => {
              if (game.here(copy)) {
                game.sacrifice(copy);
              }
            }),
          );
        }),
      ),
    );
  });
  defineCard('Fire Magic', cardDef => {
    spell(
      cardDef,
      ...clean(cardDef)
        .split('\n')
        .slice(1)
        .map((tier, i) =>
          makeMode(
            tier,
            [],
            fn((game, ctx) => {
              for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
                game.damagePerm(permanent, i + 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
              }
            }),
          ),
        ),
    );
    tiers(cardDef);
  });
  defineCard('Gilgamesh, Master-at-Arms', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const [look, attach] = line.split('. When you put ');
    const mode = makeMode(
      `${look}.`,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 6);
        game.pickCards(
          ctx.ctrl,
          `You see ${names(top)}. Choose any number of Equipment cards to put onto the battlefield.`,
          top.filter((card: any) => def(card.name).subtypes.includes('Equipment')),
          0,
          top.length,
          (cards: any[]) => {
            const put: any[] = [];
            const afterEntering = (worn: any) => {
              put.push(worn);
            };
            for (const card of cards) {
              top.splice(top.indexOf(card), 1);
            }
            game.enterAll(cards.map(card => ({ card, ctrl: ctx.ctrl, afterEntering })));
            game.bottomRandom(ctx.ctrl, top);
            if (!cards.length) {
              return;
            }
            reflex(
              game,
              ctx,
              makeMode(
                `When you put ${attach}`,
                [],
                fn(x => {
                  const here = put.filter((worn: any) => x.here(worn));
                  const samurai = creatures(x, ctx.ctrl).filter((permanent: any) => sub(x, permanent, 'Samurai'));
                  if (!here.length || !samurai.length) {
                    return;
                  }
                  x.pickPerms(
                    ctx.ctrl,
                    'You may attach one of them to a Samurai you control.',
                    here,
                    0,
                    1,
                    ([worn]: any[]) => {
                      if (!worn) {
                        return;
                      }
                      x.pickPerms(
                        ctx.ctrl,
                        `Attach ${x.label(worn)} to which Samurai?`,
                        samurai,
                        1,
                        1,
                        ([host]: any[]) => {
                          if (host) {
                            attachTo(x, worn, host);
                          }
                        },
                      );
                    },
                  );
                }),
              ),
            );
          },
        );
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Item Shopkeep', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef),
        [
          pickOf(
            'an attacking equipped creature',
            (game, permanent) => attacking(game, permanent) && gear(game, permanent).length > 0,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['menace'] });
          }
        }),
      ),
    ),
  );
  defineCard('Light of Judgment', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const worn = gear(game, permanent);
        game.damagePerm(permanent, 6, ctx.kws, ctx.ctrl, game.dealer(ctx));
        game.pickPerms(
          ctx.ctrl,
          'Destroy up to one Equipment attached to that creature.',
          worn,
          0,
          1,
          ([chosen]: any[]) => {
            if (chosen) {
              game.destroy(chosen);
            }
          },
        );
      }),
    ),
  );
  defineCard('Mysidian Elder', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, WIZARD)),
      ),
    ),
  );
  defineCard('Nibelheim Aflame', cardDef => {
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const source = game.perm(ctx.targets[0]);
        if (source) {
          const n = game.power(source);
          for (const permanent of game.battlefield.filter((each: any) => each !== source && game.isCreature(each))) {
            game.damagePerm(permanent, n, game.kws(source), source.ctrl, source);
          }
        }
        if (ctx.item?.from !== 'graveyard') {
          return;
        }
        game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
        game.draw(ctx.ctrl, 4);
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Queen Brahne', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, WIZARD)),
      ),
    ),
  );
  defineCard('Random Encounter', cardDef => {
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        game.shuffle(player.library);
        const milled = game.mill(ctx.ctrl, 4);
        game.event(`${player.name} shuffles their library and mills ${names(milled)}.`);
        // Only the creature cards that reached the graveyard were milled "this way", not those exiled instead.
        const landed = milled.filter(
          (card: any) =>
            def(card.name).types.includes('creature') &&
            game.players[card.owner].graveyard.includes(card) &&
            game.take(card),
        );
        const entered: any[] = [];
        const afterEntering = (permanent: any) => {
          entered.push(permanent);
        };
        game.enterAll(
          landed.map((card: any) => ({ card, ctrl: ctx.ctrl, perma: [{ kws: ['haste'] }], afterEntering })),
        );
        if (!landed.length) {
          return;
        }
        game.later(ctx.ctrl, cardDef.name, "Return those creatures to their owner's hand.", () => {
          for (const permanent of entered) {
            if (game.here(permanent)) {
              game.leave(permanent, 'hand');
            }
          }
        });
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Raubahn, Bull of Ala Mhigo', cardDef => {
    const ward = row(cardDef, 'Ward');
    // ponytail: the ward cost reads the power of the first permanent of this name the other player controls,
    // which is this one unless something has made a second copy; pass the warded permanent to wardAlt.pay to fix.
    cardDef.wardAlt = {
      text: ward.slice(ward.indexOf('—') + 1),
      pay(game, playerIndex, counter) {
        const self = mine(game, 1 - playerIndex, permanent => game.defOf(permanent) === cardDef)[0];
        const n = Math.max(0, self ? game.power(self) : 0);
        if (game.players[playerIndex].life < n) {
          counter();
          return;
        }
        game.may(playerIndex, `Pay ${n} life for ward?`, () => game.life(playerIndex, -n), counter);
      },
    };
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [
          battlefield('Equipment you control', { optional: true }),
          pickOf('an attacking creature', (game, permanent) => attacking(game, permanent)),
        ],
        fn((game, ctx) => {
          const [worn, host] = ctx.targets.map((id: string) => game.perm(id));
          if (worn && host) {
            attachTo(game, worn, host);
          }
        }),
      ),
    );
  });
  defineCard('Sandworm', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('land')],
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!land) {
            return;
          }
          const owner = land.ctrl;
          game.destroy(land);
          game.may(owner, 'Search your library for a basic land card and put it onto the battlefield tapped?', () =>
            search(
              game,
              owner,
              'a basic land card',
              found => found.basic && found.types.includes('land'),
              card => game.enter(card, owner, { tapped: true }),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Seifer Almasy', cardDef => {
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks alone'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { kws: ['double strike'] });
          }
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.combat?.attackers.length === 1,
    );
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [
          graveyardTarget(
            'an instant or sorcery card with mana value 3 or less in your graveyard',
            found => (found.types.includes('instant') || found.types.includes('sorcery')) && found.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () => {
            // The spell is exiled when it leaves the stack, whichever way it leaves.
            game.castFree(ctx.ctrl, card, { exileAfter: true });
          });
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  });
  defineCard('Self-Destruct', cardDef => {
    whole(
      cardDef,
      [battlefield('creature you control'), { zone: 'any' }],
      fn((game, ctx) => {
        const source = game.perm(ctx.targets[0]);
        if (!source) {
          return;
        }
        const n = game.power(source);
        const kws = game.kws(source);
        const [, other] = ctx.targets;
        if (other === 'P0' || other === 'P1') {
          game.damagePlayer(+other[1], n, kws, source.ctrl, source);
        } else if (game.perm(other)) {
          game.damagePerm(game.perm(other), n, kws, source.ctrl, source);
        }
        game.damagePerm(source, n, kws, source.ctrl, source);
      }),
    );
    hooks(cardDef).check = (_game, _playerIndex, choice) =>
      choice.targets[0] === choice.targets[1] ? 'The second target must be another target.' : null;
  });
  defineCard("Sorceress's Schemes", cardDef => {
    const spellCard = (found: CardDef) => found.types.includes('instant') || found.types.includes('sorcery');
    whole(
      cardDef,
      [
        {
          zone: 'gy',
          desc: 'an instant or sorcery card in your graveyard or an exiled card with flashback you own',
          pick: (game, ctrl) =>
            [
              ...game.players[ctrl].graveyard.filter((card: any) => spellCard(def(card.name))),
              ...game.players[ctrl].exile.filter((card: any) => card.owner === ctrl && def(card.name).flashback),
            ].map((card: any) => card.id),
        },
      ],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const card = [...player.graveyard, ...player.exile].find((each: any) => each.id === ctx.targets[0]);
        if (card) {
          game.move(card, 'hand');
        }
        player.pool.push(['R']);
        game.event(`${player.name} adds {R}.`);
      }),
    );
    cardDef.flashback ??= parseCost(row(cardDef, 'Flashback'));
  });
  defineCard('Summon: Brynhildr', cardDef => {
    const playable = (game: G, source: any) => {
      const [card] = source.held ?? [];
      if (card && game.players[card.owner].exile.includes(card)) {
        game.grant(card, { by: source.ctrl, zone: 'exile', until: game.turn });
      }
    };
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const self = game.perm(ctx.source);
          const card = player.library.shift();
          if (!card) {
            return;
          }
          player.exile.push(card);
          game.event(`${player.name} exiles ${card.name} from the top of their library.`);
          // A lore counter was put on the Saga this turn, or this chapter would not be resolving.
          if (self) {
            self.held = [card];
            playable(game, self);
          } else {
            game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
          }
        }),
      ),
    );
    // Watches lore counters arrive on this Saga; the number of counters is left as it is.
    hooks(cardDef).counters = (game, source, permanent, kind, n) => {
      if (permanent === source && kind === 'lore') {
        playable(game, source);
      }
      return n;
    };
    const line = row(cardDef, 'II, III —');
    chapter(
      cardDef,
      [2, 3],
      makeMode(
        line,
        [],
        fn((game, ctx) =>
          nextCast(
            game,
            ctx.ctrl,
            cardDef.name,
            said(line),
            found => found.types.includes('creature'),
            item => {
              const { turn } = game;
              game.lasting.push({
                until: (x: G) => x.turn > turn,
                boost: (permanent: any) => permanent.card === item.card && { p: 0, t: 0, kws: ['haste'] },
              });
            },
          ),
        ),
      ),
    );
  });
  defineCard('Summon: Esper Ramuh', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = game.players[ctx.ctrl].graveyard.filter((card: any) => {
            const { types } = def(card.name);
            return !types.includes('creature') && !types.includes('land');
          }).length;
          if (permanent) {
            game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
    chapter(
      cardDef,
      [2, 3],
      makeMode(
        row(cardDef, 'II, III —'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (sub(game, permanent, 'Wizard')) {
              eot(permanent, { p: 1 });
            }
          }
        }),
      ),
    );
  });
  defineCard('Summon: G.F. Cerberus', cardDef => {
    for (const [n, has] of [
      [1, 'II —'],
      [2, 'III —'],
    ] as const) {
      const line = row(cardDef, has);
      chapter(
        cardDef,
        [n + 1],
        makeMode(
          line,
          [],
          fn((game, ctx) =>
            nextCast(
              game,
              ctx.ctrl,
              cardDef.name,
              said(line),
              found => found.types.includes('instant') || found.types.includes('sorcery'),
              item => {
                for (let i = 0; i < n; i += 1) {
                  if (game.stack.includes(item)) {
                    game.copySpell(item, ctx.ctrl);
                  }
                }
              },
            ),
          ),
        ),
      );
    }
  });
  defineCard('Starting Town', cardDef => {
    cardDef.untappedTurns = 3;
  });

  // ------------------------------------------------------------------ second pass: shared pieces

  // Creates tokens through the token effect, so that whatever changes how many are made applies, and returns them.
  const makeTokens = (game: G, ctx: Ctx, name: string, n = 1, extra: any = {}) => {
    const inner = Object.create(ctx);
    game.exec({ op: 'token', n, token: name, ...extra }, inner);
    return (inner.made ?? []) as any[];
  };
  // Adds +1/+1 counters to those a creature spell on the stack will enter with, on top of any it already has coming.
  const addCastCounters = (game: G, item: any, n: number) => {
    const marked = item.card && game.castCounters?.get(item.card.id);
    const before = marked?.item === item ? (marked.counters['+1/+1'] ?? 0) : 0;
    castWithCounters(game, item, { '+1/+1': before + n });
  };
  const HERO = tokenFx('Create a 1/1 colorless Hero creature token.').token as string;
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
  // Job select: as the Equipment enters, a 1/1 Hero token is created and the Equipment is attached to it.
  const jobSelect = (cardDef: CardDef) =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'Job select'),
        [],
        fn((game, ctx) => {
          const made = makeTokens(game, ctx, HERO);
          game.pickPerms(ctx.ctrl, `Attach ${cardDef.name} to one of the Hero tokens.`, made, 1, 1, ([hero]: any[]) => {
            const worn = game.perm(ctx.source);
            if (worn && hero && game.here(hero)) {
              attachTo(game, worn, hero);
            }
          });
        }),
      ),
    );
  // "Equipped creature gets +p/+t, has these keywords and is a <Job> in addition to its other types."
  const job = (cardDef: CardDef, power: number, toughness: number, kws: string[], subtype: string) => {
    jobSelect(cardDef);
    cardDef.attach = { p: power, t: toughness, kws };
    hooks(cardDef).types = (_game, source, permanent) => source.attached === permanent.id && { add: [subtype] };
  };
  // "Choose one —" and its bullets, each compiled on its own.
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '));
  const bulletMode = (line: string) => ({ ...scripted(line.slice(2)), text: line });
  const landsOf = (game: G, playerIndex: number) => game.lands(playerIndex);
  const permanentCards = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => isPermanent(def(card.name))).length;

  // ------------------------------------------------------------------ second pass: red

  defineCard('Suplex', cardDef => {
    const [hurt, artifact] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        hurt,
        [battlefield('creature')],
        { op: 'damage', n: 3, t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['exile instead'] });
          }
        }),
      ),
      bulletMode(artifact),
    );
  });
  defineCard('Triple Triad', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const order = [game.active, 1 - game.active];
          const exiled: any[] = [];
          for (const i of order) {
            const card = game.players[i].library.shift();
            if (!card) {
              continue;
            }
            game.players[i].exile.push(card);
            game.event(`${game.pname(i)} exiles ${card.name} from the top of their library.`);
            exiled.push(card);
          }
          const own = exiled.find(card => card.owner === ctx.ctrl);
          if (!own) {
            return;
          }
          const limit = def(own.name).mv;
          for (const card of exiled) {
            if (card === own || def(card.name).mv < limit) {
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, free: true });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Unexpected Request', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.gainControl(permanent, ctx.ctrl, true);
        game.untap(permanent);
        eot(permanent, { kws: ['haste'] });
        game.pickPerms(
          ctx.ctrl,
          `You may attach an Equipment you control to ${game.label(permanent)}.`,
          equipment(game, ctx.ctrl).filter((worn: any) => worn !== permanent),
          0,
          1,
          ([worn]: any[]) => {
            if (!worn || !game.here(permanent)) {
              return;
            }
            attachTo(game, worn, permanent);
            game.later(ctx.ctrl, cardDef.name, `Unattach ${game.label(worn)}.`, () => {
              if (!game.here(worn) || worn.attached !== permanent.id) {
                return;
              }
              worn.attached = undefined;
              game.event(`${game.label(worn)} becomes unattached.`);
            });
          },
        );
      }),
    ),
  );
  defineCard('Vaan, Street Thief', cardDef => {
    const thief = (game: G, permanent: any) => sub(game, permanent, 'Scout', 'Pirate', 'Rogue');
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const victim = game.players[ctx.ev.player];
          const card = victim.library.shift();
          const treasure = () => makeTokens(game, ctx, 'Treasure');
          if (!card) {
            treasure();
            return;
          }
          victim.exile.push(card);
          game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} from the top of ${victim.name}'s library.`);
          game.may(
            ctx.ctrl,
            `Cast ${card.name}? If you don't, you create a Treasure token.`,
            () => game.castFree(ctx.ctrl, card, { pay: true, otherwise: treasure }),
            treasure,
          );
        }),
      ),
      (game, self, event) => {
        if (event.perm.ctrl !== self.ctrl || !thief(game, event.perm)) {
          return false;
        }
        // "One or more": once for each player in each combat damage step.
        const key = `vaan${event.player}`;
        if (self.used[key] === `${game.turn}:${game.combatBatch}`) {
          return false;
        }
        self.used[key] = `${game.turn}:${game.combatBatch}`;
        return true;
      },
    );
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, "don't own"),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, (other: any) => thief(game, other))) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && !event.item.copy && event.item.card?.owner !== self.ctrl,
    );
  });
  defineCard("Warrior's Sword", cardDef => job(cardDef, 3, 2, [], 'Warrior'));
  defineCard('Zell Dincht', cardDef => {
    flag(cardDef, 'extraLand');
    boost(cardDef, (game, source, permanent) => permanent === source && { p: landsOf(game, source.ctrl).length });
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            "Return a land you control to its owner's hand.",
            landsOf(game, ctx.ctrl),
            1,
            1,
            ([land]: any[]) => land && game.leave(land, 'hand'),
          ),
        ),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: green

  defineCard("Bard's Bow", cardDef => {
    job(cardDef, 2, 2, ['reach'], 'Bard');
    cardDef.equip = parseCost(said(row(cardDef, 'Equip {')));
  });
  defineCard('Bartz and Boko', cardDef => {
    const birds = (game: G, playerIndex: number) =>
      mine(game, playerIndex, (permanent: any) => sub(game, permanent, 'Bird'));
    hooks(cardDef).less = (game, playerIndex) => birds(game, playerIndex).length;
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          for (const bird of birds(game, ctx.ctrl)) {
            const target = game.perm(ctx.targets[0]);
            if (bird.id !== ctx.source && target && game.isCreature(bird)) {
              game.damagePerm(target, game.power(bird), game.kws(bird), ctx.ctrl, bird);
            }
          }
        }),
      ),
    );
  });
  defineCard('Cactuar', cardDef => {
    const stayed = (game: G, permanent: any) => permanent.used.entered !== game.turn;
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && stayed(game, self)) {
            game.leave(self, 'hand');
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && stayed(game, self),
    );
  });
  defineCard('Chocobo Kick', cardDef => {
    // Kicker that is not mana: the caster may return a land as the spell is cast, which `paid.kicked` remembers.
    cardDef.addCost = {
      can: () => true,
      pay: (game, _held, playerIndex, paid, next) =>
        game.pickPerms(
          playerIndex,
          `Kicker: you may return a land you control to its owner's hand. Choose none to cast ${cardDef.name} unkicked.`,
          landsOf(game, playerIndex),
          0,
          1,
          ([land]: any[]) => {
            if (land) {
              game.leave(land, 'hand');
              paid.kicked = true;
            }
            next();
          },
        ),
    };
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target creature'),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const [kicker, theirs] = ctx.targets.map((id: string) => game.perm(id));
          if (!kicker || !theirs) {
            return;
          }
          const n = game.power(kicker) * (ctx.paid?.kicked ? 2 : 1);
          game.damagePerm(theirs, n, game.kws(kicker), kicker.ctrl, kicker);
        }),
      ),
    );
  });
  defineCard('Chocobo Racetrack', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'Landfall'),
        [],
        fn((game, ctx) => makeTokens(game, ctx, BIRD)),
      ),
    ),
  );
  defineCard('Clash of the Eikons', cardDef => {
    const [fight, remove, add] = bullets(cardDef);
    const saga = battlefield('Saga you control');
    const modes = [
      bulletMode(fight),
      makeMode(
        remove,
        [saga],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent?.counters.lore) {
            return;
          }
          permanent.counters.lore -= 1;
          game.event(`${game.label(permanent)} has ${permanent.counters.lore} lore counter(s).`);
        }),
      ),
      makeMode(add, [saga], { op: 'counters', kind: 'lore', n: 1, t: 0 }),
    ];
    spell(cardDef, ...modes, ...pairs(modes), both(both(modes[0], modes[1]), modes[2]));
  });
  defineCard('Commune with Beavers', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 3);
        const fits = (card: any) => ['artifact', 'creature', 'land'].some(type => def(card.name).types.includes(type));
        game.pickCards(
          ctx.ctrl,
          `You see ${names(top)}. You may reveal an artifact, creature or land card and put it into your hand.`,
          top.filter(fits),
          0,
          1,
          ([card]: any[]) => {
            if (card) {
              top.splice(top.indexOf(card), 1);
              game.event(`${player.name} reveals ${card.name} and puts it into their hand.`);
              player.hand.push(card);
            }
            inOrder(game, ctx.ctrl, top, 'bottom', ordered => player.library.push(...ordered));
          },
        );
      }),
    ),
  );
  defineCard('Diamond Weapon', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => permanentCards(game, playerIndex);
    cardDef.keywords.push('prevent combat damage');
  });
  defineCard('The Earth Crystal', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.colors.includes('G') ? -1 : 0;
    hooks(cardDef).counters = (game, source, permanent, kind, n) =>
      kind === '+1/+1' && permanent.ctrl === source.ctrl && game.isCreature(permanent) ? n * 2 : n;
    const line = row(cardDef, 'Distribute');
    const yours = battlefield('creature you control', { group: 'any' });
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      divided(after(line), 2, [yours, { ...yours, optional: true }], { op: 'counters' }),
    );
  });
  defineCard('Summon: Esper Maduin', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [top] = player.library;
          if (!top) {
            return;
          }
          game.event(`${player.name} reveals ${top.name}.`);
          if (isPermanent(def(top.name))) {
            game.move(top, 'hand');
          }
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source) {
              eot(permanent, { p: 2, t: 2, kws: ['trample'] });
            }
          }
        }),
      ),
    );
  });
  defineCard('Esper Origins // Summon: Esper Maduin', cardDef => {
    const line = row(cardDef, 'Surveil');
    spell(
      cardDef,
      makeMode(
        line,
        [],
        ...effectsOf(line.split(' If ')[0]),
        fn((game, ctx) => {
          const { item } = ctx;
          if (!item?.card || item.copy || item.from !== 'graveyard') {
            return;
          }
          const { card } = item;
          // The card leaves the stack itself, so the usual move to exile after resolving finds nothing to move.
          item.card = undefined;
          game.players[card.owner].exile.push(card);
          game.event(`${card.name} is exiled.`);
          if (game.take(card)) {
            game.enter(card, card.owner, { face: cardDef.back, counters: { finality: 1 } });
          }
        }),
      ),
    );
  });
  defineCard("Galuf's Final Act", cardDef => {
    const line = row(cardDef);
    const given = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'));
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        eot(permanent, { p: 1 });
        game.whenever(permanent.ctrl, game.defOf(permanent).name, 'dies', [
          makeMode(
            given,
            [battlefield('creature', { optional: true })],
            fn((x, inner) => {
              const host = x.perm(inner.targets[0]);
              const n = x.power(inner.ev.perm);
              if (host && n > 0) {
                x.putCounters(host, '+1/+1', n);
              }
            }),
          ),
        ]);
        // The creature's ability is controlled by whoever controls the creature as it dies.
        const granted = game.turnTrigs.at(-1);
        granted.test = (event: any) => {
          if (event.perm !== permanent) {
            return false;
          }
          granted.ctrl = permanent.ctrl;
          return true;
        };
      }),
    );
  });
  defineCard('Gigantoad', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && landsOf(game, source.ctrl).length >= 7 && { p: 2, t: 2 },
    ),
  );
  defineCard('Gran Pulse Ochu', cardDef => {
    const line = row(cardDef, '{8}:');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const n = permanentCards(game, ctx.ctrl);
          if (self) {
            eot(self, { p: n, t: n });
          }
        }),
      ),
    );
  });
  defineCard('Gysahl Greens', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => makeTokens(game, ctx, BIRD)),
    ),
  );
  defineCard('Jumbo Cactuar', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 9999 });
          }
        }),
      ),
    ),
  );
  const basicOrTown = (found: CardDef) =>
    (found.basic && found.types.includes('land')) || found.subtypes.includes('Town');
  defineCard("Prishe's Wanderings", cardDef => {
    const line = row(cardDef, 'Search');
    // The reflexive trigger is the sentence that starts with "When", and takes its target only once it triggers.
    const split = line.indexOf(' When ');
    const [first, second] = [line.slice(0, split), line.slice(split + 1)];
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        search(
          game,
          ctx.ctrl,
          'a basic land card or Town card',
          basicOrTown,
          card => game.enter(card, ctx.ctrl, { tapped: true }),
          1,
          () =>
            reflex(
              game,
              ctx,
              makeMode(second, [battlefield('creature you control')], {
                op: 'counters',
                n: 1,
                t: 0,
              }),
            ),
        ),
      ),
    );
    cardDef.modes![0].text = first;
  });
  defineCard('Reach the Horizon', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const found = () => player.library.filter((card: any) => basicOrTown(def(card.name)));
        const once = (taken: string | undefined, then: () => void) =>
          game.pickCards(
            ctx.ctrl,
            taken
              ? `Choose a second basic land or Town card, with a name other than ${taken}, or nothing.`
              : 'Choose the first of up to two basic land or Town cards, which must have different names, or nothing.',
            [...new Map(found().map((card: any) => [card.name, card])).values()].filter(
              (card: any) => card.name !== taken,
            ),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                then();
                return;
              }
              game.take(card);
              game.event(`${player.name} searches their library and finds ${card.name}.`);
              game.enter(card, ctx.ctrl, { tapped: true });
              if (taken) {
                then();
              } else {
                once(card.name, then);
              }
            },
          );
        game.emit('searched', { player: ctx.ctrl });
        once(undefined, () => game.shuffle(player.library));
      }),
    ),
  );
  defineCard('A Realm Reborn', cardDef => {
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent !== source && permanent.ctrl === source.ctrl && [{ colors: ['W', 'U', 'B', 'R', 'G'] }];
  });
  defineCard('Ride the Shoopuf', cardDef => {
    const line = row(cardDef, '{5}{G}{G}:');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          self.perma = [...(self.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature', 'Beast'], base: [7, 7] }];
          game.event(`${game.label(self)} becomes a 7/7 Beast creature.`);
        }),
      ),
    );
  });
  defineCard("Rydia's Return", cardDef => {
    const [team, back] = bullets(cardDef);
    spell(
      cardDef,
      bulletMode(team),
      makeMode(
        back,
        anyNumber(graveyardTarget('a permanent card in your graveyard', isPermanent), 2),
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const card = game.gyCard(id);
            if (card) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
    );
  });
  defineCard('Sazh Katzroy', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Search your library for a Bird or basic land card?', () =>
            searchRevealed(
              game,
              ctx.ctrl,
              'a Bird or basic land card',
              found => found.subtypes.includes('Bird') || (found.basic && found.types.includes('land')),
              card => {
                game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
                game.move(card, 'hand');
              },
            ),
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          game.putCounters(permanent, '+1/+1', permanent.counters['+1/+1'] ?? 0);
        }),
      ),
    );
  });
  const birdsOf = (game: G, playerIndex: number) =>
    mine(game, playerIndex, (permanent: any) => sub(game, permanent, 'Bird'));
  defineCard('Black Chocobo', cardDef => {
    trig(
      cardDef,
      'transformed',
      makeMode(
        row(cardDef, 'transforms'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a land card',
            found => found.types.includes('land'),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'Landfall'),
        [],
        fn((game, ctx) => {
          for (const bird of birdsOf(game, ctx.ctrl)) {
            if (game.isCreature(bird)) {
              eot(bird, { p: 1 });
            }
          }
        }),
      ),
    );
  });
  defineCard('Sidequest: Raise a Chocobo // Black Chocobo', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => makeTokens(game, ctx, BIRD)),
      ),
    );
    const enough = (game: G, playerIndex: number) => birdsOf(game, playerIndex).length >= 4;
    when(
      cardDef,
      'main1',
      makeMode(
        row(cardDef, 'first main phase'),
        [],
        fn((game, ctx) => {
          if (enough(game, ctx.ctrl)) {
            game.exec({ op: 'transform', t: 'self' }, ctx);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enough(game, self.ctrl),
    );
  });
  defineCard('Summon: Fat Chocobo', cardDef => {
    chapter(
      cardDef,
      [1],
      makeMode(
        row(cardDef, 'I —'),
        [],
        fn((game, ctx) => makeTokens(game, ctx, BIRD)),
      ),
    );
    const line = row(cardDef, 'II, III, IV —');
    chapter(cardDef, [2, 3, 4], { ...scripted(said(line)), text: line });
  });
  defineCard('Summon: Fenrir', cardDef => {
    const first = row(cardDef, 'I —');
    chapter(cardDef, [1], { ...scripted(said(first)), text: first });
    const second = row(cardDef, 'II —');
    chapter(
      cardDef,
      [2],
      makeMode(
        second,
        [],
        fn((game, ctx) =>
          nextCast(
            game,
            ctx.ctrl,
            cardDef.name,
            said(second),
            found => found.types.includes('creature'),
            item => addCastCounters(game, item, 1),
          ),
        ),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) => {
          const all = game.battlefield.filter((permanent: any) => game.isCreature(permanent));
          const most = Math.max(...all.map((permanent: any) => game.power(permanent)));
          if (creatures(game, ctx.ctrl).some((permanent: any) => game.power(permanent) === most)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
    withCastCounters(cardDef);
  });
  defineCard('Summon: Titan', cardDef => {
    chapter(
      cardDef,
      [2],
      makeMode(
        row(cardDef, 'II —'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const lands = player.graveyard.filter((each: any) => isLand(def(each.name)));
          game.enterAll(lands.map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })));
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [battlefield('creature you control', { filter: { types: ['creature'], ctrl: 'you', other: true } })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = landsOf(game, ctx.ctrl).length;
          if (permanent) {
            eot(permanent, { p: n, t: n, kws: ['trample'] });
          }
        }),
      ),
    );
  });
  defineCard("Summoner's Grimoire", cardDef => {
    job(cardDef, 0, 0, [], 'Shaman');
    cardDef.equip = parseCost(said(row(cardDef, 'Equip {')));
    const line = row(cardDef, 'Equipped creature');
    bearerAttacks(
      cardDef,
      makeMode(
        line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.pickCards(
            me,
            'Choose a creature card from your hand to put onto the battlefield, or nothing. An enchantment card enters tapped and attacking.',
            game.players[me].hand.filter((card: any) => def(card.name).types.includes('creature')),
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              const enchantment = def(card.name).types.includes('enchantment');
              const afterEntering = (permanent: any) => {
                if (!enchantment || !game.combat) {
                  return;
                }
                game.combat.attackers.push({
                  id: permanent.id,
                  blockers: [],
                  blocked: game.step !== 'declareAttackers',
                });
                game.event(`${game.label(permanent)} enters tapped and attacking.`);
              };
              game.enter(card, me, { tapped: enchantment, afterEntering });
            },
          );
        }),
      ),
    );
  });
  defineCard('Tifa Lockhart', cardDef =>
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'Landfall'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: game.power(self) });
          }
        }),
      ),
    ),
  );
  defineCard('Torgal, A Fine Hound', cardDef => {
    withCastCounters(cardDef);
    withCreatureSpellTypes(cardDef);
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Human creature spell'),
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, (permanent: any) => sub(game, permanent, 'Dog', 'Wolf')).length;
          if (n > 0) {
            addCastCounters(game, ctx.ev.item, n);
          }
        }),
      ),
      // The engine's own count of Human spells also counts a kindred spell with changeling, which is no creature.
      (game, self, event) =>
        event.player === self.ctrl &&
        event.d.types.includes('creature') &&
        event.d.subtypes.includes('Human') &&
        creatureSpellsCast(game, self.ctrl, 'Human') === 1,
    );
  });
  defineCard('Town Greeter', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const milled = player.library.slice(0, 4);
          game.exec({ op: 'mill', n: 4 }, ctx);
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from among the milled cards into your hand.',
            milled.filter((card: any) => player.graveyard.includes(card) && isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'hand');
              if (def(card.name).subtypes.includes('Town')) {
                game.life(ctx.ctrl, 2);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Traveling Chocobo', cardDef => {
    topOfLibrary(cardDef, top => top.types.includes('land') || top.subtypes.includes('Bird'));
    // The permanent whose entering the event is; those entering together each raise their own (see enterAll()).
    hooks(cardDef).trigX = (game, source, permanent, on, event) => {
      const arriving = ENTER_EVENTS.includes(on) && event.perm;
      return arriving &&
        permanent.ctrl === source.ctrl &&
        arriving.ctrl === source.ctrl &&
        (game.hasType(arriving, 'land') || sub(game, arriving, 'Bird'))
        ? 1
        : 0;
    };
  });

  // ------------------------------------------------------------------ second pass: multicolored

  // The permanent an ability belongs to, or as it last was if it has left the battlefield since it triggered.
  const remember = (game: G, self: any) => {
    game.finSeen ??= new Map();
    game.finSeen.set(self.id, self);
    return true;
  };
  const selfOf = (game: G, ctx: Ctx) => game.perm(ctx.source) ?? game.finSeen?.get(ctx.source);
  // The power a creature card has where it is: its printed power, or what its characteristic-defining ability says.
  const cardPower = (game: G, card: any) => {
    const found = def(card.name);
    if (found.h?.base) {
      return found.h.base(game, { card, ctrl: card.owner, counters: {}, mods: [], used: {} })[0];
    }
    return found.power ?? 0;
  };
  const sagas = (game: G, playerIndex: number) =>
    mine(game, playerIndex, (permanent: any) => sub(game, permanent, 'Saga'));
  const noncreatureNonland = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => {
      const { types } = def(card.name);
      return !types.includes('creature') && !types.includes('land');
    }).length;
  const castSpent = (event: any) => event.item?.spent?.length ?? 0;

  defineCard('Absolute Virtue', cardDef => {
    // "Protection from each of your opponents": they cannot target you, and damage from their sources is prevented.
    flag(cardDef, 'playerHexproof');
    hooks(cardDef).damage = (_game, source, hit) =>
      hit.player === source.ctrl && hit.ctrl !== source.ctrl && !hit.unpreventable ? 0 : hit.n;
  });
  defineCard('Choco, Seeker of Paradise', cardDef => {
    const birds = (game: G, playerIndex: number) =>
      (game.combat?.attackers ?? [])
        .map((attack: any) => game.perm(attack.id))
        .filter((permanent: any) => permanent && permanent.ctrl === playerIndex && sub(game, permanent, 'Bird'));
    when(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'attack,'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, selfOf(game, ctx)?.used.birds ?? 0);
          if (!top.length) {
            return;
          }
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may put one of them into your hand.`,
            top,
            0,
            1,
            (taken: any[]) => {
              for (const card of taken) {
                player.hand.push(card);
              }
              const left = top.filter((card: any) => !taken.includes(card));
              game.pickCards(
                ctx.ctrl,
                'Choose any number of land cards among the rest to put onto the battlefield tapped; the others go to your graveyard.',
                left.filter((card: any) => isLand(def(card.name))),
                0,
                left.length,
                (landed: any[]) => {
                  game.enterAll(landed.map((card: any) => ({ card, ctrl: ctx.ctrl, tapped: true })));
                  for (const card of left) {
                    if (!landed.includes(card)) {
                      game.bury(card);
                    }
                  }
                },
              );
            },
          );
        }),
      ),
      (game, self, event) => {
        if (event.player !== self.ctrl) {
          return false;
        }
        self.used.birds = birds(game, self.ctrl).length;
        return self.used.birds > 0 && remember(game, self);
      },
    );
  });
  defineCard('Cid, Timeless Artificer', cardDef => {
    flag(cardDef, 'anyNumber');
    boost(cardDef, (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      if (!game.hasType(permanent, 'artifact') && !sub(game, permanent, 'Hero')) {
        return false;
      }
      const n =
        mine(game, source.ctrl, (other: any) => sub(game, other, 'Artificer')).length +
        game.players[source.ctrl].graveyard.filter((card: any) => def(card.name).subtypes.includes('Artificer')).length;
      return n > 0 && { p: n, t: n };
    });
  });
  defineCard('Cloud of Darkness', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = permanentCards(game, ctx.ctrl);
          if (permanent) {
            eot(permanent, { p: -n, t: -n });
          }
        }),
      ),
    ),
  );
  defineCard('Hades, Sorcerer of Eld', cardDef => {
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      return game.active === source.ctrl ? graveyard.map((card: any) => ({ c: card, zone: graveyard })) : [];
    };
    hooks(cardDef).graveyard = (_game, source, card) => (card.owner === source.ctrl ? 'exile' : undefined);
  });
  defineCard('Emet-Selch, Unsundered // Hades, Sorcerer of Eld', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const loot = { ...scripted(rest(line)), text: line };
    trig(cardDef, 'etb', loot);
    trig(cardDef, 'attacks', loot);
    const full = (game: G, playerIndex: number) => game.players[playerIndex].graveyard.length >= 14;
    when(
      cardDef,
      'upkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && full(game, ctx.ctrl)) {
            game.may(ctx.ctrl, `Transform ${game.label(self)}?`, () => game.transform(self));
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && full(game, self.ctrl),
    );
  });
  defineCard('The Lord Master of Hell', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const self = selfOf(game, ctx);
          game.damagePlayer(1 - ctx.ctrl, noncreatureNonland(game, ctx.ctrl), ctx.kws, ctx.ctrl, self);
        }),
      ),
      (game, self, event) => event.perm === self && remember(game, self),
    ),
  );
  defineCard('The Emperor of Palamecia // The Lord Master of Hell', cardDef => {
    // Mana for a noncreature spell: a spell's tags always name its mana value, and an ability's never do.
    cardDef.mana.push({
      colors: ['U', 'R'],
      only: tags => tags.some(tag => /^mv\d+$/.test(tag)) && !tags.includes('creature'),
    });
    when(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'four mana'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1);
          if ((self.counters['+1/+1'] ?? 0) >= 3) {
            game.transform(self);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && castSpent(event) >= 4,
    );
  });
  defineCard("Neo Exdeath, Dimension's End", cardDef => {
    hooks(cardDef).base = (game, permanent) => [permanentCards(game, permanent.ctrl), cardDef.toughness ?? 0];
  });
  defineCard("Exdeath, Void Warlock // Neo Exdeath, Dimension's End", cardDef => {
    const enough = (game: G, playerIndex: number) => permanentCards(game, playerIndex) >= 6;
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && enough(game, ctx.ctrl)) {
            game.transform(self);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enough(game, self.ctrl),
    );
  });
  defineCard('Chaos, the Endless', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (game.players[card.owner].graveyard.includes(card)) {
            game.move(card, 'bottom');
          }
        }),
      ),
    ),
  );
  defineCard('Garland, Knight of Cornelia // Chaos, the Endless', cardDef => {
    const line = row(cardDef, 'from your graveyard');
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(line.split(':')[0]) },
        text: line,
        modes: [makeMode(rest(line), [], { op: 'returnTransformed', yours: true })],
        sorcery: true,
      },
    });
  });
  defineCard('Garnet, Princess of Alexandria', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'Choose any number of Sagas you control to remove a lore counter from each.',
            sagas(game, ctx.ctrl).filter((saga: any) => (saga.counters.lore ?? 0) > 0),
            0,
            99,
            (chosen: any[]) => {
              for (const saga of chosen) {
                saga.counters.lore -= 1;
                game.event(`${game.label(saga)} has ${saga.counters.lore} lore counter(s).`);
              }
              const self = game.perm(ctx.source);
              if (self) {
                game.putCounters(self, '+1/+1', chosen.length);
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Giott, King of the Dwarves', cardDef => {
    const line = row(cardDef, 'enters');
    when(
      cardDef,
      'enters',
      { ...scripted(line.slice(line.indexOf(', you may') + 2)), text: line },
      (game, self, event) =>
        event.perm === self || (event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Dwarf', 'Equipment')),
    );
  });
  defineCard('Gladiolus Amicitia', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'a land card',
            found => found.types.includes('land'),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
          ),
        ),
      ),
    ),
  );
  defineCard('Golbez, Crystal Collector', cardDef => {
    const line = row(cardDef, 'artifact you control enters');
    when(
      cardDef,
      'enters',
      { ...scripted(rest(line)), text: line },
      (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    );
    const enough = (game: G, playerIndex: number, n: number) => artifacts(game, playerIndex).length >= n;
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !enough(game, ctx.ctrl, 4)) {
            return;
          }
          game.move(card, 'hand');
          if (enough(game, ctx.ctrl, 8)) {
            game.life(1 - ctx.ctrl, -cardPower(game, card));
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enough(game, self.ctrl, 4),
    );
  });
  defineCard('Hope Estheim', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const n = game.players[ctx.ctrl].stats.lifeGained ?? 0;
          if (n > 0) {
            game.exec({ op: 'mill', n }, Object.assign(Object.create(ctx), { ctrl: 1 - ctx.ctrl }));
          }
        }),
      ),
    ),
  );
  defineCard('Ignis Scientia', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 6);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may put a land card from among them onto the battlefield tapped.`,
            top.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                top.splice(top.indexOf(card), 1);
                game.enter(card, ctx.ctrl, { tapped: true });
              }
              game.bottomRandom(ctx.ctrl, top);
            },
          );
        }),
      ),
    );
    const line = row(cardDef, 'Exile target card');
    ability(
      cardDef,
      line,
      { mana: said(line).split(',')[0], tap: true },
      makeMode(
        after(said(line)),
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          if (def(card.name).types.includes('creature')) {
            makeTokens(game, ctx, 'Food');
          }
        }),
      ),
    );
  });
  defineCard('Jenova, Ancient Calamity', cardDef => {
    when(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [battlefield('other creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const self = selfOf(game, ctx);
          if (!permanent || !self) {
            return;
          }
          game.putCounters(permanent, '+1/+1', game.power(self));
          permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], add: ['Mutant'] }];
        }),
      ),
      (game, self, event) => event.player === self.ctrl && remember(game, self),
    );
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'Mutant you control dies'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, Math.max(0, game.power(ctx.ev.perm)))),
      ),
      (game, self, event) =>
        game.active === self.ctrl && event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Mutant'),
    );
  });
  defineCard('Judge Magister Gabranth', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(row(cardDef, 'dies'), [], { op: 'counters', n: 1, t: 'self' }),
      (game, self, event) =>
        event.to === 'graveyard' &&
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        (game.isCreature(event.perm) || game.hasType(event.perm, 'artifact')),
    ),
  );
  defineCard('Kefka, Ruler of Ruin', cardDef =>
    when(
      cardDef,
      'loseLife',
      makeMode(
        row(cardDef, 'loses life'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.ev.n)),
      ),
      (game, self, event) => event.player !== self.ctrl && game.active === self.ctrl,
    ),
  );
  defineCard('Kefka, Court Mage // Kefka, Ruler of Ruin', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const madness = makeMode(
      line,
      [],
      fn((game, ctx) => {
        const chosen: any[][] = [];
        const ask = (i: number) => {
          if (i === 2) {
            for (const [seat, cards] of chosen.entries()) {
              game.discardCards(seat, cards);
            }
            const kinds = new Set(chosen.flat().flatMap((card: any) => def(card.name).types));
            if (kinds.size) {
              game.draw(ctx.ctrl, kinds.size);
            }
            return;
          }
          // CR 101.4: the active player chooses first, then the other, and the cards are discarded together.
          const seat = (game.active + i) % 2;
          game.pickCards(seat, 'Discard a card.', game.players[seat].hand, 1, 1, (cards: any[]) => {
            chosen[seat] = cards;
            ask(i + 1);
          });
        };
        ask(0);
      }),
    );
    trig(cardDef, 'etb', madness);
    trig(cardDef, 'attacks', madness);
  });
  defineCard('Trance Kuja, Fate Defied', cardDef => {
    hooks(cardDef).damage = (game, source, hit) =>
      hit.src && hit.src.ctrl === source.ctrl && sub(game, hit.src, 'Wizard') ? hit.n * 2 : hit.n;
  });
  defineCard('Kuja, Genome Sorcerer // Trance Kuja, Fate Defied', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          makeTokens(game, ctx, WIZARD, 1, { tapped: true });
          const self = game.perm(ctx.source);
          const wizards = mine(game, ctx.ctrl, (permanent: any) => sub(game, permanent, 'Wizard'));
          if (self && wizards.length >= 4) {
            game.transform(self);
          }
        }),
      ),
    ),
  );
  defineCard('Noctis, Prince of Lucis', cardDef => {
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      return graveyard
        .filter((card: any) => def(card.name).types.includes('artifact'))
        .map((card: any) => ({ c: card, zone: graveyard, add: lifeCost(3), finality: true, spellOnly: true }));
    };
  });
  defineCard('Omega, Heartless Evolution', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('nonland permanent an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const n = landsOf(game, ctx.ctrl).filter((land: any) => !game.defOf(land).basic).length;
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.tap(permanent);
            game.putCounters(permanent, 'stun', n);
          }
          game.life(ctx.ctrl, n);
        }),
      ),
    ),
  );
  const ANGELO = namedToken('Angelo', {
    types: ['creature'],
    subtypes: ['Dog'],
    typeLine: 'Legendary Token Creature — Dog',
    legendary: true,
    colors: ['G', 'W'],
    power: 1,
    toughness: 1,
  });
  defineCard('Rinoa Heartilly', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => makeTokens(game, ctx, ANGELO)),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [battlefield('another creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = creatures(game, ctx.ctrl).length;
          if (permanent) {
            eot(permanent, { p: n, t: n });
          }
        }),
      ),
    );
  });
  const DARKSTAR = namedToken('Darkstar', {
    types: ['creature'],
    subtypes: ['Dog'],
    typeLine: 'Legendary Token Creature — Dog',
    legendary: true,
    colors: ['W', 'B'],
    power: 2,
    toughness: 2,
  });
  defineCard('Rufus Shinra', cardDef => {
    const missing = (game: G, playerIndex: number) =>
      !creatures(game, playerIndex).some((permanent: any) => game.nameOf(permanent) === DARKSTAR);
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          if (missing(game, ctx.ctrl)) {
            makeTokens(game, ctx, DARKSTAR);
          }
        }),
      ),
      (game, self, event) => event.perm === self && missing(game, self.ctrl),
    );
  });
  defineCard('Shantotto, Tactician Magician', cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'noncreature spell'),
        [],
        fn((game, ctx) => {
          const n = castSpent(ctx.ev);
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: n });
          }
          if (n >= 4) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard("Sin, Spira's Punishment", cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const sink = makeMode(
      line,
      [],
      fn((game, ctx) => {
        const { graveyard } = game.players[ctx.ctrl];
        // The process runs again once the token is made, which may wait for a choice the copy makes as it enters.
        const exileOne = () => {
          const pool = graveyard.filter((card: any) => isPermanent(def(card.name)));
          if (!pool.length) {
            return;
          }
          const card = pool[Math.floor(game.rng() * pool.length)];
          game.move(card, 'exile');
          game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} at random.`);
          // The process goes on once, however many tokens replacements make of it.
          let again = isLand(def(card.name));
          const afterEntering = () => {
            if (!again) {
              return;
            }
            again = false;
            exileOne();
          };
          game.createTokens(ctx.ctrl, [{ name: card.name, n: 1, tapped: true, opts: { afterEntering } }]);
        };
        exileOne();
      }),
    );
    trig(cardDef, 'etb', sink);
    trig(cardDef, 'attacks', sink);
  });
  defineCard('Squall, SeeD Mercenary', cardDef => {
    // The compiled return puts the card straight onto the battlefield; an Aura or a card that chooses as it enters
    // needs its choice first.
    const hit = cardDef.triggers.find(trigger => trigger.on === 'combatDamage')!;
    hit.modes = hit.modes.map(mode => ({
      ...mode,
      effects: [
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            putOnto(game, card, ctx.ctrl);
          }
        }),
      ],
    }));
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks alone'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { kws: ['double strike'] });
          }
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.combat?.attackers.length === 1,
    );
  });
  defineCard('Tellah, Great Sage', cardDef =>
    when(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'noncreature spell'),
        [],
        fn((game, ctx) => {
          const n = castSpent(ctx.ev);
          makeTokens(game, ctx, HERO);
          if (n >= 4) {
            game.draw(ctx.ctrl, 2);
          }
          if (n < 8) {
            return;
          }
          const self = selfOf(game, ctx);
          if (self && game.here(self)) {
            game.sacrifice(self);
          }
          game.damagePlayer(1 - ctx.ctrl, n, self ? game.kws(self) : ctx.kws, ctx.ctrl, self);
        }),
      ),
      (game, self, event) => event.player === self.ctrl && remember(game, self),
    ),
  );
  defineCard('Esper Terra', cardDef => {
    const copies = row(cardDef, 'I, II, III —');
    chapter(
      cardDef,
      [1, 2, 3],
      makeMode(
        copies,
        [battlefield('nonlegendary enchantment you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const afterEntering = (copy: any) => {
            game.later(
              ctx.ctrl,
              cardDef.name,
              `Sacrifice ${game.label(copy)}.`,
              () => game.here(copy) && game.sacrifice(copy),
              ctx.ctrl,
            );
            if (!sub(game, copy, 'Saga')) {
              return;
            }
            // Asked once the copy is made, and once for each copy when replacements make more than one.
            game.queue.unshift(() =>
              game.choose(
                ctx.ctrl,
                `Put up to three lore counters on ${game.label(copy)}.`,
                ['0', '1', '2', '3'].map(n => ({ id: n, label: n })),
                1,
                1,
                ([n]: string[]) => {
                  if (!game.here(copy) || n === '0') {
                    return;
                  }
                  // The counters are put on at once, and each chapter they pass triggers (CR 714.2c).
                  const before = copy.counters.lore ?? 0;
                  game.putCounters(copy, 'lore', +n);
                  for (let k = before + 1; k < copy.counters.lore; k += 1) {
                    game.emit('chapter', { perm: copy, n: k });
                  }
                },
              ),
            );
          };
          game.createTokens(ctx.ctrl, [{ copyOf: permanent, n: 1, kws: ['haste'], opts: { afterEntering } }]);
        }),
      ),
    );
    chapter(
      cardDef,
      [4],
      makeMode(
        row(cardDef, 'IV —'),
        [],
        { op: 'mana', out: ['W', 'W', 'U', 'U', 'B', 'B', 'R', 'R', 'G', 'G'].map(color => [color]) },
        flicker,
      ),
    );
  });
  defineCard('Terra, Magical Adept // Esper Terra', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const milled = player.library.slice(0, 5);
          game.exec({ op: 'mill', n: 5 }, ctx);
          game.pickCards(
            ctx.ctrl,
            'You may put an enchantment card milled this way into your hand.',
            milled.filter(
              (card: any) => player.graveyard.includes(card) && def(card.name).types.includes('enchantment'),
            ),
            0,
            1,
            (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      ),
    );
    const line = row(cardDef, 'Trance');
    ability(
      cardDef,
      line,
      { mana: said(line).split(',')[0], tap: true },
      makeMode(after(said(line)), [], { op: 'returnTransformed' }),
      { sorcery: true },
    );
  });
  defineCard('Tidus, Blitzball Star', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'artifact you control enters'), [], { op: 'counters', n: 1, t: 'self' }),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    );
  });
  defineCard('Ultimecia, Omnipotent', cardDef =>
    trig(
      cardDef,
      'transformed',
      makeMode(
        row(cardDef, 'transforms'),
        [],
        fn((game, ctx) => game.extraTurns.unshift(ctx.ctrl)),
      ),
    ),
  );
  defineCard('Ultimecia, Time Sorceress // Ultimecia, Omnipotent', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const look = { ...scripted(rest(line)), text: line };
    trig(cardDef, 'etb', look);
    trig(cardDef, 'attacks', look);
    const end = row(cardDef, 'end step');
    const cost = parseCost(end.match(/(\{[^ ]+\})+/)![0]);
    trig(
      cardDef,
      'endStep',
      makeMode(
        end,
        [],
        fn((game, ctx) => {
          const { graveyard } = game.players[ctx.ctrl];
          if (graveyard.length < 8 || !game.plan(ctx.ctrl, cost)) {
            return;
          }
          game.may(ctx.ctrl, 'Pay the cost and exile eight cards from your graveyard to transform?', () => {
            game.pay(ctx.ctrl, game.plan(ctx.ctrl, cost));
            game.pickCards(ctx.ctrl, 'Exile eight cards from your graveyard.', graveyard, 8, 8, (cards: any[]) => {
              for (const card of cards) {
                game.move(card, 'exile');
              }
              const self = game.perm(ctx.source);
              if (self) {
                game.transform(self);
              }
            });
          });
        }),
      ),
    );
  });
  const ELEMENTAL = tokenName('Elemental', 2, 2, ['W', 'U', 'B', 'R', 'G'], ['Elemental'], false, []);
  defineCard('The Wandering Minstrel', cardDef => {
    flag(cardDef, 'landsUntapped');
    const enough = (game: G, playerIndex: number) => towns(game, playerIndex).length >= 5;
    when(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [],
        fn((game, ctx) => {
          if (enough(game, ctx.ctrl)) {
            makeTokens(game, ctx, ELEMENTAL);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enough(game, self.ctrl),
    );
    const line = row(cardDef, '{3}{W}{U}{B}{R}{G}:');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const n = towns(game, ctx.ctrl).length;
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source) {
              eot(permanent, { p: n, t: n });
            }
          }
        }),
      ),
    );
  });
  defineCard('Yuna, Hope of Spira', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        (permanent === source || (game.isCreature(permanent) && game.hasType(permanent, 'enchantment'))) && {
          kws: ['trample', 'lifelink'],
          ward: 2,
        },
    );
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [
          graveyardTarget(
            'an enchantment card in your graveyard',
            found => found.types.includes('enchantment'),
            true,
            true,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            putOnto(game, card, ctx.ctrl, { counters: { finality: 1 } });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: artifacts

  defineCard("Adventurer's Airship", cardDef => {
    vehicle(cardDef);
    const line = row(cardDef, 'attacks');
    trig(cardDef, 'attacks', { ...scripted(rest(line)), text: line });
  });
  defineCard('Aettir and Priwen', cardDef => {
    hooks(cardDef).types = (game, source, permanent) => {
      const { life } = game.players[source.ctrl];
      return source.attached === permanent.id && { base: [life, life] };
    };
  });
  defineCard('Buster Sword', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          const { n } = ctx.ev;
          // A card that turns out not to be castable (no legal targets, say) leaves the others still on offer.
          const offer = (fits: any[]) =>
            game.pickCards(
              ctx.ctrl,
              `You may cast a spell with mana value ${n} or less from your hand without paying its mana cost.`,
              fits,
              0,
              1,
              ([card]: any[]) => {
                if (card) {
                  game.castFree(ctx.ctrl, card, { otherwise: () => offer(fits.filter(other => other !== card)) });
                }
              },
            );
          offer(
            game.players[ctx.ctrl].hand.filter((card: any) => {
              const found = def(card.name);
              return !isLand(found) && found.mv <= n;
            }),
          );
        }),
      ),
      (_game, self, event) => !!event.perm && self.attached === event.perm.id,
    ),
  );
  defineCard('Elixir', cardDef => {
    const line = row(cardDef, 'Shuffle all');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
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
        after(line),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const shuffled = player.graveyard.filter((card: any) => !isLand(def(card.name)));
          player.graveyard = player.graveyard.filter((card: any) => !shuffled.includes(card));
          player.library.push(...shuffled);
          game.shuffle(player.library);
          game.event(
            `${game.pname(ctx.ctrl)} shuffles ${shuffled.length} card(s) from their graveyard into their library.`,
          );
          game.life(ctx.ctrl, shuffled.length);
        }),
      ),
    );
  });
  defineCard('Excalibur II', cardDef =>
    boost(cardDef, (_game, source, permanent) => {
      const n = source.counters.charge ?? 0;
      return source.attached === permanent.id && n > 0 && { p: n, t: n };
    }),
  );
  defineCard("Monk's Fist", cardDef => job(cardDef, 1, 0, [], 'Monk'));
  defineCard('PuPu UFO', cardDef => {
    const land = row(cardDef, 'land card from your hand');
    ability(
      cardDef,
      land,
      { tap: true },
      makeMode(
        after(land),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from your hand onto the battlefield.',
            game.players[ctx.ctrl].hand.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            (cards: any[]) => {
              // It arrives as a played land does, asking what such a land asks as it enters, without being played.
              for (const card of cards) {
                if (game.take(card)) {
                  game.arrive(card, ctx.ctrl);
                }
              }
            },
          ),
        ),
      ),
    );
    const grow = row(cardDef, 'base power');
    ability(
      cardDef,
      grow,
      { mana: grow.split(':')[0] },
      makeMode(
        after(grow),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { base: [towns(game, ctx.ctrl).length, game.basePT(self)[1]] });
          }
        }),
      ),
    );
  });
  defineCard('The Regalia', cardDef => {
    vehicle(cardDef);
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const { library } = game.players[ctx.ctrl];
          const index = library.findIndex((card: any) => isLand(def(card.name)));
          const shown = library.splice(0, index < 0 ? library.length : index + 1);
          game.event(`${game.pname(ctx.ctrl)} reveals ${names(shown)}.`);
          const land = index < 0 ? undefined : shown.pop();
          if (land) {
            putOnto(game, land, ctx.ctrl, { tapped: true });
          }
          game.bottomRandom(ctx.ctrl, shown);
        }),
      ),
    );
  });
  defineCard('Ring of the Lucii', cardDef => {
    const line = row(cardDef, 'Pay 1 life');
    ability(cardDef, line, { mana: line.split(',')[0], tap: true, extra: lifeCost(1) }, scripted(after(line)));
  });
  defineCard('World Map', cardDef => {
    const line = row(cardDef, '{3}, {T}');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true, sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a land card',
            found => isLand(found),
            card => {
              game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
              game.players[ctx.ctrl].hand.push(card);
            },
          ),
        ),
      ),
    );
  });
  defineCard("Sephiroth, Planet's Heir", cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            eot(permanent, { p: -2, t: -2 });
          }
        }),
      ),
    );
    when(
      cardDef,
      'creatureDies',
      makeMode(row(cardDef, 'dies'), [], { op: 'counters', n: 1, t: 'self' }),
      (_game, self, event) => event.perm.ctrl !== self.ctrl,
    );
  });
  defineCard('Ultimecia, Temporal Threat', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            game.tap(permanent);
          }
        }),
      ),
    );
    when(
      cardDef,
      'combatDamage',
      makeMode(row(cardDef, 'combat damage'), [], { op: 'draw', n: 1 }),
      (game, self, event) => !!event.perm && event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    );
  });
  defineCard('Deadly Embrace', cardDef =>
    whole(
      cardDef,
      [battlefield('creature an opponent controls')],
      { op: 'destroy', t: 0 },
      fn((game, ctx) => {
        const n = game.players[ctx.ctrl].stats.died ?? 0;
        if (n > 0) {
          game.draw(ctx.ctrl, n);
        }
      }),
    ),
  );
  defineCard('Judgment Bolt', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const victim = permanent.ctrl;
        game.exec({ op: 'damage', n: 5, t: 0 }, ctx);
        const n = equipment(game, ctx.ctrl).length;
        game.exec({ op: 'damage', n, t: 0 }, Object.assign(Object.create(ctx), { targets: [`P${victim}`] }));
      }),
    ),
  );
  defineCard('Xande, Dark Mage', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      const n = noncreatureNonland(game, source.ctrl);
      return permanent === source && n > 0 && { p: n, t: n };
    }),
  );
  defineCard('Beatrix, Loyal General', cardDef =>
    when(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const host = game.perm(ctx.targets[0]);
          if (!host) {
            return;
          }
          game.pickPerms(
            ctx.ctrl,
            `Choose any number of Equipment you control to attach to ${game.label(host)}.`,
            equipment(game, ctx.ctrl).filter((worn: any) => worn.attached !== host.id),
            0,
            99,
            (chosen: any[]) => {
              for (const worn of chosen) {
                if (game.here(host)) {
                  attachTo(game, worn, host);
                }
              }
            },
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    ),
  );
  defineCard('Crossroads Village', cardDef => {
    cardDef.entersTapped = true;
    noteAsEnters(cardDef, `Choose a color for ${cardDef.name}.`, () => ['W', 'U', 'B', 'R', 'G']);
    cardDef.mana.push({ colors: ['chosen'] });
  });
  defineCard('Eden, Seat of the Sanctum', cardDef => {
    const line = row(cardDef, 'Mill two');
    const base = graveyardTarget('another permanent card in your graveyard', isPermanent);
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          game.exec({ op: 'mill', n: 2 }, ctx);
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.may(ctx.ctrl, `Sacrifice ${game.label(self)}?`, () => {
            const { card } = self;
            game.sacrifice(self);
            const other = {
              ...base,
              pick: (inner: G, ctrl: number) => base.pick!(inner, ctrl).filter(id => id !== card.id),
            };
            reflex(
              game,
              ctx,
              makeMode(
                line.slice(line.indexOf('When you do')),
                [other],
                fn((inner, reflexive) => {
                  const found = inner.gyCard(reflexive.targets[0]);
                  if (found) {
                    inner.move(found, 'hand');
                  }
                }),
              ),
            );
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: Towns with an Adventure

  defineCard('Faith & Grief', cardDef =>
    whole(
      cardDef,
      anyNumber(
        graveyardTarget('an artifact or enchantment card in your graveyard', found =>
          found.types.some(type => type === 'artifact' || type === 'enchantment'),
        ),
        2,
      ),
      fn((game, ctx) => {
        for (const id of ctx.targets) {
          const card = game.gyCard(id);
          if (card) {
            game.move(card, 'hand');
          }
        }
      }),
    ),
  );
  defineCard('Overture', cardDef =>
    whole(
      cardDef,
      [OPP],
      fn((game, ctx) => {
        if (!ctx.targets[0]) {
          return;
        }
        const victim = 1 - ctx.ctrl;
        const n = Math.floor(game.players[victim].library.length / 2);
        if (n > 0) {
          game.exec({ op: 'mill', n }, Object.assign(Object.create(ctx), { ctrl: victim }));
        }
      }),
    ),
  );
  defineCard('Mage Siege', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => makeTokens(game, ctx, WIZARD)),
    ),
  );
  defineCard('Lasting Fayth', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        for (const hero of makeTokens(game, ctx, HERO)) {
          game.putCounters(hero, '+1/+1', landsOf(game, ctx.ctrl).length);
        }
      }),
    ),
  );
  for (const name of [
    'Ishgard, the Holy See // Faith & Grief',
    'Jidoor, Aristocratic Capital // Overture',
    'Lindblum, Industrial Regency // Mage Siege',
    'Zanarkand, Ancient Metropolis // Lasting Fayth',
  ]) {
    defineCard(name, () => {});
  }

  // ------------------------------------------------------------------ third pass: job select Equipment

  // A job Equipment whose equip ability has a name ("Gae Bolg — Equip {4}"), which the compiler leaves unread.
  const jobGear = (cardDef: CardDef, power: number, toughness: number, kws: string[], subtype: string) => {
    job(cardDef, power, toughness, kws, subtype);
    const line = clean(cardDef)
      .split('\n')
      .find(text => / — Equip \{/.test(text));
    if (line) {
      cardDef.equip = parseCost(said(line));
    }
  };
  // The triggered ability in quotes that the Equipment gives the equipped creature, as that creature's own: a
  // definition of its own holds it, and the Equipment lends it to the creature it is attached to.
  const lends = (cardDef: CardDef, ...triggers: Trigger[]) => {
    const held = namedToken(`${cardDef.name} (given ability)`, { triggers });
    hooks(cardDef).abilitiesOf = (_game, source, permanent) =>
      source.attached === permanent.id ? { names: [held], triggered: true } : undefined;
  };
  const quoted = (cardDef: CardDef) => {
    const line = row(cardDef, 'Equipped creature');
    return line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')).replace(/[,.]?$/, '.');
  };
  const given = (text: string, on: string, test?: Trigger['when'], mode?: Mode): Trigger => ({
    on,
    when: test,
    modes: [{ ...(mode ?? scripted(rest(text))), text }],
  });
  const dealtCombat = (_game: G, self: any, event: any) => event.perm === self;
  // "Whenever you cast a noncreature spell, if at least N mana was spent to cast it, ...": the amount spent cannot
  // change once the spell is cast, so checking it as the ability triggers also checks it as the ability resolves.
  const bigSpell = (cardDef: CardDef, n: number, mode: Mode) =>
    when(cardDef, 'castNoncreature', mode, (_game, self, event) => event.player === self.ctrl && castSpent(event) >= n);
  const onSelf = (apply: (game: G, self: any, ctx: Ctx) => void) =>
    fn((game, ctx) => {
      const self = game.perm(ctx.source);
      if (self) {
        apply(game, self, ctx);
      }
    });

  defineCard("Dragoon's Lance", cardDef => {
    jobGear(cardDef, 1, 0, [], 'Knight');
    // "During your turn" is the turn of the Equipment's controller.
    boost(
      cardDef,
      (game, source, permanent) =>
        source.attached === permanent.id && game.active === source.ctrl && { kws: ['flying'] },
    );
  });
  defineCard("Machinist's Arsenal", cardDef => {
    jobGear(cardDef, 0, 0, [], 'Artificer');
    boost(cardDef, (game, source, permanent) => {
      const n = 2 * artifacts(game, source.ctrl).length;
      return source.attached === permanent.id && { p: n, t: n };
    });
  });
  defineCard("Paladin's Arms", cardDef => {
    jobGear(cardDef, 2, 1, [], 'Knight');
    const ward = +row(cardDef, 'ward {').match(/ward \{(\d+)\}/)![1];
    boost(cardDef, (_game, source, permanent) => source.attached === permanent.id && { ward });
  });
  defineCard("Samurai's Katana", cardDef => jobGear(cardDef, 2, 2, ['trample', 'haste'], 'Samurai'));
  defineCard("White Mage's Staff", cardDef => {
    jobGear(cardDef, 1, 1, [], 'Cleric');
    lends(cardDef, given(quoted(cardDef), 'attacks'));
  });
  defineCard("Sage's Nouliths", cardDef => {
    jobGear(cardDef, 1, 0, [], 'Cleric');
    lends(cardDef, given(quoted(cardDef), 'attacks'));
  });
  defineCard("Thief's Knife", cardDef => {
    jobGear(cardDef, 1, 1, [], 'Rogue');
    lends(cardDef, given(quoted(cardDef), 'combatDamage', dealtCombat));
  });
  defineCard("Black Mage's Rod", cardDef => {
    jobGear(cardDef, 1, 0, [], 'Wizard');
    lends(cardDef, given(quoted(cardDef), 'castNoncreature'));
  });
  defineCard("Red Mage's Rapier", cardDef => {
    jobGear(cardDef, 0, 0, [], 'Wizard');
    lends(cardDef, given(quoted(cardDef), 'castNoncreature'));
  });
  defineCard("Astrologian's Planisphere", cardDef => {
    jobGear(cardDef, 0, 0, [], 'Wizard');
    const text = quoted(cardDef);
    // One ability with two trigger conditions, held as two triggers with the same words.
    lends(
      cardDef,
      given(text, 'castNoncreature'),
      given(
        text,
        'draw',
        (game, self, event) => event.player === self.ctrl && game.players[self.ctrl].stats.drawn === 3,
      ),
    );
  });
  defineCard("Ninja's Blades", cardDef => {
    jobGear(cardDef, 1, 1, [], 'Ninja');
    lends(
      cardDef,
      given(
        quoted(cardDef),
        'combatDamage',
        dealtCombat,
        makeMode(
          '',
          [],
          fn((game, ctx) => {
            const victim = ctx.ev.player;
            game.draw(ctx.ctrl, 1);
            game.pickCards(ctx.ctrl, 'Choose a card to discard.', game.players[ctx.ctrl].hand, 1, 1, (cards: any[]) => {
              if (!cards.length) {
                return;
              }
              game.discardCards(ctx.ctrl, cards);
              const n = def(cards[0].name).mv;
              if (n > 0) {
                game.life(victim, -n);
              }
            });
          }),
        ),
      ),
    );
  });
  // ------------------------------------------------------------------ third pass: white

  defineCard('Summon: Alexander', cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(
        row(cardDef, 'I, II —'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          // A prevention shield for the rest of the turn, for whatever creatures this player controls as damage comes.
          game.addRule(
            me,
            cardDef.name,
            {
              h: {
                damage: (inner: G, _source: any, hit: any) =>
                  hit.perm && hit.perm.ctrl === me && inner.isCreature(hit.perm) && !hit.unpreventable ? 0 : hit.n,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        row(cardDef, 'III —'),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter((x: any) => x.ctrl !== ctx.ctrl && game.isCreature(x))) {
            game.tap(permanent);
          }
        }),
      ),
    );
  });
  defineCard('Crystal Fragments // Summon: Alexander', () => {});
  defineCard('Ultima', cardDef =>
    whole(
      cardDef,
      [],
      fn((game: G) => {
        const doomed = game.battlefield.filter((x: any) => game.isCreature(x) || game.hasType(x, 'artifact'));
        game.destroyAll(doomed);
      }),
      { op: 'endTurn' },
    ),
  );
  defineCard('The Wind Crystal', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.colors.includes('W') ? -1 : 0;
    hooks(cardDef).lifeGain = (_game, source, playerIndex, n) => (playerIndex === source.ctrl ? n * 2 : n);
  });
  // ------------------------------------------------------------------ third pass: red

  // Exiles the top n cards of the player's library, which they may play until their next end step begins.
  const impulse = (game: G, me: number, n: number) => {
    const cards = game.players[me].library.slice(0, n);
    for (const card of cards) {
      game.move(card, 'exile');
      game.grant(card, { by: me, zone: 'exile', ends: untilStep(game, 'end', me) });
    }
    game.event(`${game.pname(me)} exiles ${names(cards)} from the top of their library.`);
  };
  defineCard('Haste Magic', cardDef => {
    const [pump] = clean(cardDef)
      .split('\n')[0]
      .split(/(?<=\.) /);
    whole(
      cardDef,
      scripted(pump).targets,
      ...effectsOf(pump),
      fn((game, ctx) => impulse(game, ctx.ctrl, 1)),
    );
  });
  defineCard('Opera Love Song', cardDef => {
    const [exile, pump] = bullets(cardDef);
    const slot = battlefield('creature', { group: 'any' });
    spell(
      cardDef,
      makeMode(
        exile,
        [],
        fn((game, ctx) => impulse(game, ctx.ctrl, 2)),
      ),
      makeMode(
        pump,
        [slot, { ...slot, optional: true }],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              eot(permanent, { p: 2 });
            }
          }
        }),
      ),
    );
  });
  defineCard('World Champion, Celestial Weapon', cardDef => {
    const line = row(cardDef, 'Equipped creature');
    const [, power] = line.match(/gets \+(\d+)\/\+0/)!;
    cardDef.attach = { p: +power, t: 0, kws: ['double strike'] };
  });
  defineCard('Sidequest: Play Blitzball // World Champion, Celestial Weapon', cardDef => {
    // "If a player was dealt 6 or more combat damage this turn", checked as it triggers and as it resolves.
    const hurt = (game: G) =>
      [0, 1].some(
        who =>
          game.turnLog.combatDamage
            .filter((hit: any) => hit.player === who)
            .reduce((sum: number, hit: any) => sum + hit.n, 0) >= 6,
      );
    when(
      cardDef,
      'endCombat',
      makeMode(
        row(cardDef, 'end of combat'),
        [],
        onSelf((game, self, ctx) => {
          if (!hurt(game) || self.face) {
            return;
          }
          game.transform(self);
          game.pickPerms(
            ctx.ctrl,
            `Choose a creature you control to attach ${game.label(self)} to.`,
            creatures(game, ctx.ctrl),
            1,
            1,
            ([host]: any[]) => {
              if (host && game.here(self) && game.here(host)) {
                attachTo(game, self, host);
              }
            },
          );
        }),
      ),
      (game, self, event) => event.player === self.ctrl && hurt(game),
    );
  });
  defineCard('Freya Crescent', cardDef => {
    // "During your turn, Freya Crescent has flying."
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && game.active === source.ctrl && { kws: ['flying'] },
    );
    cardDef.mana.push({
      colors: ['R'],
      only: tags => (tags.includes('spell') && tags.includes('Equipment')) || tags.includes('kind:equip'),
    });
  });
  defineCard('Firion, Wild Rose Warrior', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        gear(game, permanent).length > 0 && { kws: ['haste'] },
    );
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever a nontoken Equipment'),
        [],
        fn((game, ctx) => {
          const original = ctx.ev.perm;
          // The copiable values of the Equipment, as it is now or as it last was if it has left (CR 707.2).
          const copied = def(original.face ?? original.as ?? original.card.name);
          const own = copied.h?.abilityTax;
          game.copyToken(
            original,
            ctx.ctrl,
            {
              except: {
                h: {
                  ...copied.h,
                  abilityTax: (inner: G, source: any, playerIndex: number, holder: any, activated: any, info: any) =>
                    (holder === source && activated.kind === 'equip' ? -2 : 0) +
                    (own?.(inner, source, playerIndex, holder, activated, info) ?? 0),
                },
              },
            },
            (copy: any) => {
              let done = false;
              game.whenever(
                ctx.ctrl,
                cardDef.name,
                'upkeep',
                [
                  makeMode(
                    `Sacrifice ${game.label(copy)}.`,
                    [],
                    fn(inner => inner.here(copy) && inner.sacrifice(copy)),
                  ),
                ],
                {
                  until: Infinity,
                  test: () => {
                    if (done) {
                      return false;
                    }
                    done = true;
                    return true;
                  },
                },
              );
            },
          );
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && !event.perm.token && sub(game, event.perm, 'Equipment'),
    );
  });

  // ------------------------------------------------------------------ third pass: multicolour and colourless

  // "If it's the first combat phase of the turn", checked as the ability triggers and as it resolves.
  const firstCombat = (game: G) => game.turnLog.combats === 1;
  defineCard('Balthier and Fran', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(row(cardDef, 'crewed by'), [], {
        op: 'ifDo',
        may: true,
        text: rest(rest(row(cardDef, 'crewed by'))),
        cost: { mana: parseCost(row(cardDef, 'crewed by').match(/pay (\{[^.]+\})/)![1]) },
        after: makeMode(
          '',
          [],
          fn(game => {
            if (firstCombat(game)) {
              game.addSteps([...COMBAT_STEPS]);
            }
          }),
        ),
      }),
      (game, self, event) =>
        firstCombat(game) && sub(game, event.perm, 'Vehicle') && crewedBy(game, event.perm).includes(self.id),
    ),
  );
  defineCard('Genji Glove', cardDef =>
    when(
      cardDef,
      'equippedAttacks',
      makeMode(
        row(cardDef, 'Whenever equipped creature attacks'),
        [],
        fn((game, ctx) => {
          if (!firstCombat(game)) {
            return;
          }
          const attacker = ctx.ev.perm;
          if (game.here(attacker)) {
            game.untap(attacker);
          }
          game.addSteps([...COMBAT_STEPS]);
        }),
      ),
      (game, self, event) => self.attached === event.perm.id && firstCombat(game),
    ),
  );
  defineCard('Lightning, Army of One', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'Stagger'),
        [],
        fn((game, ctx) => {
          const victim = ctx.ev.player;
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                damage: (_inner: G, _source: any, hit: any) =>
                  hit.player === victim || hit.perm?.ctrl === victim ? hit.n * 2 : hit.n,
              },
            },
            untilStep(game, 'untap', ctx.ctrl),
          );
        }),
      ),
      dealtCombat,
    ),
  );
  defineCard('Lightning, Security Sergeant', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const [card] = game.players[ctx.ctrl].library;
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${game.pname(ctx.ctrl)} exiles ${card.name} from the top of their library.`);
          const self = game.perm(ctx.source) ?? { id: ctx.source };
          game.grant(card, { by: ctx.ctrl, zone: 'exile', ends: lostControl(game, self) });
        }),
      ),
      dealtCombat,
    ),
  );
  defineCard('Rydia, Summoner of Mist', cardDef => {
    const line = row(cardDef, 'Summon');
    const saga = graveyardTarget('a Saga card in your graveyard', found => found.subtypes.includes('Saga'));
    ability(
      cardDef,
      line,
      { mana: said(line).split(',')[0], tap: true },
      {
        ...makeMode(
          after(said(line)),
          [saga],
          fn((game, ctx) => {
            const card = game.gyCard(ctx.targets[0]);
            if (!card || card.owner !== ctx.ctrl) {
              return;
            }
            putOnto(game, card, ctx.ctrl, { counters: { finality: 1 } }, permanent => {
              if (permanent) {
                eot(permanent, { kws: ['haste'] });
              }
            });
          }),
        ),
        check: (game, _ctrl, chosen, _ev, x) => {
          const card = game.gyCard(chosen[0]);
          return !card || def(card.name).mv === (x ?? 0) ? null : 'The Saga card must have mana value X.';
        },
        checkText: 'the Saga card must have mana value X',
      },
      { sorcery: true },
    );
  });
  // CR 601.2f: the first legendary creature spell its controller casts each turn costs {2} less.
  const firstLegend = (cardDef: CardDef) => {
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl &&
      spellDef.legendary &&
      spellDef.types.includes('creature') &&
      !game.turnLog.cast.some(
        (entry: any) => entry.player === playerIndex && entry.legendary && entry.types.includes('creature'),
      )
        ? -2
        : 0;
  };
  defineCard('Crystallized Serah', cardDef => {
    firstLegend(cardDef);
    // Whether a creature is legendary is read from the boosts, this one among them, but this one never changes it,
    // so it stays out of that reading instead of asking itself again.
    let reading = false;
    boost(cardDef, (game, source, permanent) => {
      if (reading || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      reading = true;
      try {
        return game.isLegendary(permanent) && { p: 2, t: 2 };
      } finally {
        reading = false;
      }
    });
  });
  defineCard('Serah Farron // Crystallized Serah', cardDef => {
    firstLegend(cardDef);
    const legends = (game: G, self: any) =>
      mine(game, self.ctrl, (x: any) => x !== self && game.isCreature(x) && game.isLegendary(x)).length >= 2;
    when(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'beginning of combat'),
        [],
        onSelf((game, self, ctx) => {
          if (!legends(game, self) || self.face) {
            return;
          }
          game.may(ctx.ctrl, `Transform ${game.label(self)}?`, () => game.transform(self));
        }),
      ),
      (game, self, event) => event.player === self.ctrl && legends(game, self),
    );
  });
  defineCard('Zidane, Tantalus Thief', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'gain control'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['lifelink', 'haste'] });
        }),
      ),
    );
    when(
      cardDef,
      'controlChanged',
      makeMode(row(cardDef, 'Whenever an opponent gains control'), [], ...effectsOf('Create a Treasure token.')),
      (_game, self, event) => event.from === self.ctrl && event.to !== self.ctrl,
    );
  });
  defineCard('Phoenix, Warden of Fire', cardDef => {
    chapter(
      cardDef,
      [1, 2],
      makeMode(row(cardDef, 'I, II —'), [], {
        op: 'damage',
        n: +row(cardDef, 'I, II —').match(/deals (\d+) damage/)![1],
        each: 'opp',
      }),
    );
    const dead = graveyardTarget(
      'a creature card in your graveyard',
      found => found.types.includes('creature'),
      true,
      true,
    );
    chapter(cardDef, [3], {
      ...makeMode(
        row(cardDef, 'III —'),
        [dead],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const card = game.gyCard(id);
            if (card && card.owner === ctx.ctrl) {
              putOnto(game, card, ctx.ctrl);
            }
          }
        }),
        flicker,
      ),
      // "Any number of target creature cards": one slot for each creature card in its controller's graveyard.
      slots: (game, _self, ctrl) =>
        game.players[ctrl].graveyard.filter((card: any) => def(card.name).types.includes('creature')).length,
      check: (game, _ctrl, chosen) =>
        chosen
          .filter(Boolean)
          .reduce((sum: number, id: any) => sum + (game.gyCard(id) ? def(game.gyCard(id).name).mv : 0), 0) <= 6
          ? null
          : 'The total mana value of the cards must be 6 or less.',
      checkText: 'the total mana value of the chosen cards must be 6 or less',
    });
  });
  defineCard("Joshua, Phoenix's Dominant // Phoenix, Warden of Fire", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'discard up to two'),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Discard up to two cards; you then draw that many.',
            game.players[ctx.ctrl].hand,
            0,
            2,
            (cards: any[]) => {
              if (!cards.length) {
                return;
              }
              game.discardCards(ctx.ctrl, cards);
              game.draw(ctx.ctrl, cards.length);
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Blitzball', cardDef => {
    const line = row(cardDef, 'Sacrifice ~');
    ability(
      cardDef,
      line,
      { tap: true, sac: true },
      makeMode(`${after(said(line)).split('. ')[0]}.`, [], ...effectsOf('Draw two cards.')),
      {
        only: (game, _self, playerIndex) =>
          game.turnLog.combatDamage.some((hit: any) => hit.player !== playerIndex && hit.legendary)
            ? null
            : 'No opponent was dealt combat damage by a legendary creature this turn.',
      },
    );
  });
  defineCard('Relentless X-ATM092', cardDef => {
    cardDef.keywords.push(row(cardDef, "can't be blocked except").replace(/^~ /, '').replace(/\.$/, ''));
    const line = row(cardDef, 'from your graveyard');
    (cardDef.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(line.split(':')[0]) },
        text: line,
        modes: [
          makeMode(
            after(line),
            [],
            fn((game, ctx) => {
              const card = ctx.paid?.card;
              if (game.same(ctx.paid?.ref) && game.take(card)) {
                game.enter(card, card.owner, { tapped: true, counters: { finality: 1 } });
              }
            }),
          ),
        ],
      },
    });
  });
  defineCard("Clive's Hideaway", cardDef => {
    const hideaway = Number(row(cardDef, /^Hideaway /).match(/\d+/)![0]);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, /^Hideaway /),
        [],
        onSelf((game, self, ctx) => {
          const top = game.players[ctx.ctrl].library.slice(0, hideaway);
          game.pickCards(
            ctx.ctrl,
            `Hideaway: you see ${names(top)}. Choose one to exile face down; the rest go on the bottom of your library in a random order.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                game.exileFaceDown([card], [ctx.ctrl]);
                // Kept on the game by the land's id, so the linked ability finds the card even once the land has gone.
                (game.hideaways ??= {})[self.id] = card;
              }
              game.bottomRandom(
                ctx.ctrl,
                top.filter((other: any) => other !== card && game.take(other)),
              );
            },
          );
        }),
      ),
    );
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
    const line = row(cardDef, 'exiled card');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const card = game.hideaways?.[ctx.source];
          const legends = mine(game, ctx.ctrl, (x: any) => game.isCreature(x) && game.isLegendary(x)).length;
          if (!card || legends < 4 || !game.players[card.owner].exile.includes(card)) {
            return;
          }
          game.may(ctx.ctrl, `Play ${card.name} without paying its mana cost?`, () => play(game, ctx.ctrl, card));
        }),
      ),
    );
  });
  defineCard('Balamb Garden, Airborne', vehicle);
  defineCard('Balamb Garden, SeeD Academy // Balamb Garden, Airborne', cardDef => {
    const line = row(cardDef, 'Transform ~');
    const [paid] = line.split(': ');
    ability(
      cardDef,
      line,
      { mana: paid.split(',')[0], tap: true },
      makeMode(after(line).split('. ')[0], [], { op: 'transform', t: 'self' }),
    );
    const transform = cardDef.activated.at(-1);
    hooks(cardDef).abilityTax = (game, source, _playerIndex, holder, activated) =>
      holder === source && activated === transform
        ? -towns(game, source.ctrl).filter((x: any) => x !== source).length
        : 0;
  });
  // ------------------------------------------------------------------ third pass: blue

  defineCard('The Water Crystal', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.colors.includes('U') ? -1 : 0;
    hooks(cardDef).mill = (_game, source, playerIndex, n) => (playerIndex !== source.ctrl && n > 0 ? n + 4 : n);
    const line = row(cardDef, ', {T}: Each opponent mills');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const n = game.players[ctx.ctrl].hand.length;
          if (n > 0) {
            game.exec({ op: 'mill', n }, Object.assign(Object.create(ctx), { ctrl: 1 - ctx.ctrl }));
          }
        }),
      ),
    );
  });
  defineCard('Sahagin', cardDef =>
    bigSpell(
      cardDef,
      4,
      makeMode(
        row(cardDef, 'four mana'),
        [],
        onSelf((game, self) => {
          game.putCounters(self, '+1/+1', 1);
          eot(self, { kws: ["can't be blocked"] });
        }),
      ),
    ),
  );
  defineCard('The Prima Vista', cardDef => {
    vehicle(cardDef);
    bigSpell(
      cardDef,
      4,
      makeMode(
        row(cardDef, 'four mana'),
        [],
        onSelf((_game, self) => eot(self, { add: ['creature'] })),
      ),
    );
  });
  defineCard('Ultros, Obnoxious Octopus', cardDef => {
    const stun = row(cardDef, 'four mana');
    bigSpell(cardDef, 4, { ...scripted(rest(rest(stun))), text: stun });
    bigSpell(
      cardDef,
      8,
      makeMode(
        row(cardDef, 'eight mana'),
        [],
        onSelf((game, self) => game.putCounters(self, '+1/+1', 8)),
      ),
    );
  });
  defineCard('Blazing Bomb', cardDef => {
    bigSpell(
      cardDef,
      4,
      makeMode(
        row(cardDef, 'four mana'),
        [],
        onSelf((game, self) => game.putCounters(self, '+1/+1', 1)),
      ),
    );
    const line = row(cardDef, 'Blow Up');
    ability(
      cardDef,
      line,
      {
        tap: true,
        // "Sacrifice this creature" is paid as a cost that first notes the creature as it last existed, which deals
        // the damage and whose power the amount is (CR 608.2h).
        extra: {
          can: (game: G, permanent: any) => game.here(permanent),
          pay: (game: G, permanent: any, _playerIndex: number, paid: any, next: () => void) => {
            Object.assign(paid, {
              power: Math.max(0, game.power(permanent)),
              kws: game.kws(permanent),
              gone: permanent,
            });
            game.sacrifice(permanent);
            next();
          },
        },
      },
      makeMode(
        after(said(line)),
        [battlefield('creature')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          const { power, kws, gone } = ctx.paid ?? {};
          if (target && gone && power > 0) {
            game.damagePerm(target, power, kws, ctx.ctrl, gone);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Prompto Argentum', cardDef => {
    const line = row(cardDef, 'four mana');
    bigSpell(cardDef, 4, { ...scripted(rest(rest(said(line)))), text: line });
  });
  defineCard("Y'shtola Rhul", cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token: wasToken } = permanent;
          game.leave(permanent, 'exile');
          if (!wasToken && game.players[card.owner].exile.includes(card)) {
            putOnto(game, card, card.owner);
          }
          if (game.turnLog.steps.end === 1) {
            game.addSteps(['end'], { after: 'step' });
          }
        }),
      ),
    ),
  );
  defineCard("Louisoix's Sacrifice", cardDef => {
    cardDef.addCost = eitherCost(
      sacOne('a legendary creature', (game, permanent) => game.isCreature(permanent) && game.isLegendary(permanent)),
      manaCost(row(cardDef, 'additional cost').match(/pay (\{[^.]+\})/)![1]),
      'Sacrifice a legendary creature for the additional cost? Choose no to pay the mana instead.',
    );
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Counter target'),
        [
          onStack(
            'an activated ability, triggered ability, or noncreature spell',
            item => item.kind === 'ability' || !def(item.face ?? item.card.name).types.includes('creature'),
          ),
        ],
        { op: 'counter', t: 0 },
      ),
    );
  });
  defineCard('Ether', cardDef => {
    const line = row(cardDef, '{T}, Exile');
    const [made, delayed] = after(line).split(/(?<=\.) /);
    const exileSelf = {
      can: () => true,
      pay: (game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
        if (game.here(permanent)) {
          game.leave(permanent, 'exile');
        }
        next();
      },
    };
    // A mana ability, so the delayed trigger is set up as the mana is made, without using the stack.
    ability(
      cardDef,
      line,
      { tap: true, extra: exileSelf },
      makeMode(
        after(line),
        [],
        ...effectsOf(made),
        fn((game, ctx) =>
          nextCast(
            game,
            ctx.ctrl,
            cardDef.name,
            delayed,
            spellDef => spellDef.types.includes('instant') || spellDef.types.includes('sorcery'),
            item => {
              if (game.stack.includes(item)) {
                game.copySpell(item, ctx.ctrl);
              }
            },
          ),
        ),
      ),
      { mana: true },
    );
  });
  // ------------------------------------------------------------------ third pass: black

  // Every player begins a game here at 20 life, so 20 is always the starting life total.
  const STARTING_LIFE = 20;
  defineCard('Cecil, Redeemed Paladin', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Protect'),
        [],
        fn((game, ctx) => {
          for (const attack of game.combat?.attackers ?? []) {
            const permanent = game.perm(attack.id);
            if (permanent && permanent.id !== ctx.source) {
              eot(permanent, { kws: ['indestructible'] });
            }
          }
        }),
      ),
    ),
  );
  defineCard('Cecil, Dark Knight // Cecil, Redeemed Paladin', cardDef =>
    when(
      cardDef,
      'damage',
      makeMode(
        row(cardDef, 'Darkness'),
        [],
        fn((game, ctx) => {
          // Damage it dealt at the same time (to each of its blockers, say) is one event, added up as it triggered.
          game.life(ctx.ctrl, -(ctx.ev.n + (ctx.ev.alsoDealt ?? 0)));
          const self = game.perm(ctx.source);
          if (!self || game.players[ctx.ctrl].life > STARTING_LIFE / 2) {
            return;
          }
          game.untap(self);
          game.exec({ op: 'transform', t: 'self' }, ctx);
        }),
      ),
      (_game, self, event) => {
        if (event.src !== self) {
          return false;
        }
        const earlier = self.used.darkness;
        if (event.batch !== undefined && earlier?.batch === event.batch) {
          earlier.ev.alsoDealt = (earlier.ev.alsoDealt ?? 0) + event.n;
          return false;
        }
        self.used.darkness = { batch: event.batch, ev: event };
        return true;
      },
    ),
  );
  defineCard('Yiazmat, Ultimate Mark', cardDef => {
    const line = row(cardDef, 'Sacrifice another');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        extra: sacOne(
          'another creature or artifact',
          (game, x, self) => x !== self && (game.isCreature(x) || game.hasType(x, 'artifact')),
        ),
      },
      makeMode(
        after(line),
        [],
        onSelf((game, self) => {
          eot(self, { kws: ['indestructible'] });
          game.tap(self);
        }),
      ),
    );
  });
  defineCard('Sidequest: Hunt the Mark // Yiazmat, Ultimate Mark', cardDef => {
    // "If a creature died under an opponent's control this turn" is checked as it triggers and as it resolves.
    const marked = (game: G, me: number) => (game.players[1 - me].stats.diedOwn ?? 0) > 0;
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          if (!marked(game, ctx.ctrl)) {
            return;
          }
          makeTokens(game, ctx, 'Treasure');
          const treasures = mine(game, ctx.ctrl, (x: any) => sub(game, x, 'Treasure')).length;
          if (treasures >= 3) {
            game.exec({ op: 'transform', t: 'self' }, ctx);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && marked(game, self.ctrl),
    );
  });
  defineCard('Zodiark, Umbral God', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'each player sacrifices'),
        [],
        fn((game: G) => {
          // Each player in turn order chooses, and then the chosen creatures are sacrificed at the same time.
          const chosen: any[] = [];
          const order = [game.active, 1 - game.active];
          const ask = (i: number) => {
            if (i >= order.length) {
              game.sacrificeAll(chosen.filter((each: any) => game.here(each)));
              return;
            }
            const who = order[i];
            const pool = creatures(game, who).filter((x: any) => !sub(game, x, 'God'));
            const n = Math.floor(pool.length / 2);
            game.pickPerms(
              who,
              `Choose ${n} non-God creature(s) you control to sacrifice.`,
              pool.filter((x: any) => game.canSacrifice(x)),
              n,
              n,
              (picked: any[]) => {
                chosen.push(...picked);
                ask(i + 1);
              },
            );
          };
          ask(0);
        }),
      ),
    );
    when(
      cardDef,
      'sacrificed',
      makeMode(
        row(cardDef, 'Whenever a player sacrifices'),
        [],
        onSelf((game, self) => game.putCounters(self, '+1/+1', 1)),
      ),
      (_game, self, event) => event.perm !== self && event.types.includes('creature'),
    );
  });
  defineCard('Demon Wall', cardDef =>
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent === source && hasCounter(permanent) && { kws: ["can attack as though it didn't have defender"] },
    ),
  );
  defineCard('The Darkness Crystal', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.colors.includes('B') ? -1 : 0;
    hooks(cardDef).graveyard = (game, source, card, permanent) => {
      if (!permanent || permanent.ctrl === source.ctrl || permanent.token || !game.isCreature(permanent)) {
        return undefined;
      }
      (source.crystalExiled ??= []).push(card.id);
      game.life(source.ctrl, 2);
      return 'exile';
    };
    const line = row(cardDef, '{T}: Put target');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true },
      makeMode(
        after(line),
        [
          {
            zone: 'gy',
            desc: `a creature card exiled with ${cardDef.name}`,
            pick: (game: G, _ctrl: number, sourceId?: string) => {
              const source = game.perm(sourceId);
              return game.players
                .flatMap((player: any) => player.exile)
                .filter(
                  (card: any) => source?.crystalExiled?.includes(card.id) && def(card.name).types.includes('creature'),
                )
                .map((card: any) => card.id);
            },
          },
        ],
        fn((game, ctx) => {
          const card = game.players.flatMap((player: any) => player.exile).find((x: any) => x.id === ctx.targets[0]);
          if (card) {
            putOnto(game, card, ctx.ctrl, { tapped: true, counters: { '+1/+1': 2 } });
          }
        }),
      ),
    );
  });
  defineCard("Dark Knight's Greatsword", cardDef => {
    jobGear(cardDef, 3, 0, [], 'Knight');
    ability(
      cardDef,
      row(cardDef, 'Equip—'),
      { extra: lifeCost(+row(cardDef, 'Equip—').match(/Pay (\d+) life/)![1]) },
      makeMode('Attach to target creature you control.', [battlefield('creature you control')], { op: 'attach', t: 0 }),
      { sorcery: true, once: true, kind: 'equip' },
    );
  });
  defineCard("Stuck in Summoner's Sanctum", cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], { op: 'tap', t: 'attached' }));
    const line = row(cardDef, 'Enchanted permanent');
    hooks(cardDef).noUntap = (_game, source, permanent) => permanent.id === source.attached;
    // Mana abilities included: automatic payment asks cantActivate too, so it cannot tap the enchanted permanent.
    hooks(cardDef).cantActivate = (_game, source, _me, holder) => (holder?.id === source.attached ? line : null);
  });
  defineCard('The Gold Saucer', cardDef => {
    const [, flip, draw] = clean(cardDef).split('\n');
    ability(
      cardDef,
      flip,
      { mana: flip.slice(0, flip.indexOf(',')), tap: true },
      makeMode(
        after(flip),
        [],
        fn((game, ctx) => {
          if (flipCoins(game, ctx.ctrl, 1)[0]) {
            makeTokens(game, ctx, 'Treasure');
          }
        }),
      ),
    );
    const two = +(['one', 'two', 'three'].indexOf(draw.match(/Sacrifice (\w+) artifacts/)![1]) + 1);
    const yours = (game: G, me: number) => artifacts(game, me).filter((x: any) => game.canSacrifice(x));
    // ponytail: the engine pays the mana first and keeps a Treasure it sacrifices for mana out of this cost (see
    // affordable() in actions.ts); a player who wants other artifacts spent names the mana sources with "mana".
    ability(
      cardDef,
      draw,
      {
        mana: draw.slice(0, draw.indexOf(',')),
        tap: true,
        extra: {
          can: (game: G, _permanent: any, me: number) => yours(game, me).length >= two,
          pay: (game: G, _permanent: any, me: number, _paid: any, next: () => void) =>
            game.pickPerms(me, `Choose ${two} artifacts to sacrifice.`, yours(game, me), two, two, (list: any[]) => {
              game.sacrificeAll(list);
              next();
            }),
        },
      },
      makeMode(after(draw), [], { op: 'draw', n: 1 }),
    );
  });
  const FANG = "Fang, Fearless l'Cie";
  const VANILLE = "Vanille, Cheerful l'Cie";
  const RAGNAROK = 'Ragnarok, Divine Deliverance';
  meldPair(RAGNAROK, FANG, VANILLE);
  defineCard(FANG, cardDef =>
    trig(
      cardDef,
      'leftGraveyard',
      makeMode(
        rest(row(cardDef, 'leave your graveyard')).replace(/ This ability triggers only once each turn\.$/, ''),
        [],
        {
          op: 'draw',
          n: 1,
        },
        { op: 'life', n: -1 },
      ),
      { once: true, when: (_game, self, event) => event.player === self.ctrl },
    ),
  );
  defineCard(VANILLE, cardDef => {
    const isPermanentCard = (card: any) =>
      def(card.name).types.some(type =>
        ['creature', 'artifact', 'enchantment', 'land', 'planeswalker', 'battle'].includes(type),
      );
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When ~ enters')),
        [],
        { op: 'mill', n: 2 },
        fn((game, ctx) => {
          const cards = game.players[ctx.ctrl].graveyard.filter(isPermanentCard);
          if (!cards.length) {
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'Return a permanent card from your graveyard to your hand.',
            cards,
            1,
            1,
            ([card]: any[]) => {
              game.move(card, 'hand');
              game.event(`${card.name} returns to ${game.pname(ctx.ctrl)}'s hand.`);
            },
          );
        }),
      ),
    );
    // Vanille and a creature named Fang that its controller both owns and controls.
    const pair = (game: G, self: any) => {
      if (!self || !game.here(self)) {
        return undefined;
      }
      const ownAndControl = (permanent: any) =>
        permanent.ctrl === self.ctrl && permanent.card.owner === self.ctrl && !permanent.token;
      const fang = game.battlefield.find(
        (permanent: any) => ownAndControl(permanent) && game.isCreature(permanent) && game.nameOf(permanent) === FANG,
      );
      return ownAndControl(self) && fang ? [self, fang] : undefined;
    };
    const line = row(cardDef, 'first main phase');
    const payToMeld = {
      op: 'ifDo' as const,
      may: true,
      cost: { mana: parseCost(line.match(/pay (\{[^.]+\})/)![1]) },
      after: makeMode(
        line.slice(line.indexOf('If you do')),
        [],
        fn((game, ctx) => {
          const pairOf = pair(game, game.perm(ctx.source));
          if (pairOf) {
            meld(game, pairOf, RAGNAROK, ctx.ctrl);
          }
        }),
      ),
    };
    trig(
      cardDef,
      'main1',
      // CR 603.4: the "if" is checked again as it resolves, before the payment is offered.
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          if (pair(game, game.perm(ctx.source))) {
            game.exec(payToMeld, ctx);
          }
        }),
      ),
      { when: (game, self, event) => event.player === self.ctrl && !!pair(game, self) },
    );
  });
  // Ragnarok's own abilities, the back of the pair, are compiled from its text as they are.
  defineCard('Quistis Trepe', cardDef => {
    const spellCard = (found: CardDef) => found.types.includes('instant') || found.types.includes('sorcery');
    trig(
      cardDef,
      'etb',
      makeMode(
        said(row(cardDef, 'enters')),
        [graveyardTarget('instant or sorcery card in a graveyard', spellCard, false, true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const terms = { pay: true, any: true, exileAfter: true };
          if (!card || !game.canCastNow(ctx.ctrl, card, terms)) {
            return;
          }
          game.may(ctx.ctrl, `Cast ${card.name}, spending mana of any type?`, () =>
            game.castFree(ctx.ctrl, card, terms),
          );
        }),
      ),
      { when: (_game, self, event) => event.perm === self },
    );
  });
  defineCard('Thunder Magic', cardDef => {
    spell(
      cardDef,
      ...clean(cardDef)
        .split('\n')
        .slice(1)
        .map(line => ({ ...scripted(said(line)), text: line })),
    );
    tiers(cardDef);
  });
  defineCard("Tifa's Limit Break", cardDef => {
    const [first, ...others] = clean(cardDef).split('\n').slice(1);
    // Doubling or tripling gives the creature +X/+X, where X is its power or toughness times one or two.
    const times = (k: number) =>
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: game.power(permanent) * (k - 1), t: game.toughness(permanent) * (k - 1) });
        }
      });
    spell(
      cardDef,
      { ...scripted(said(first)), text: first },
      ...others.map((line, i) => makeMode(line, [battlefield('creature')], times(i + 2))),
    );
    tiers(cardDef);
  });
  defineCard("Cloud, Planet's Champion", cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        game.active === source.ctrl &&
        gear(game, source).length > 0 && { kws: ['double strike', 'indestructible'] },
    );
    const less = +row(cardDef, 'less to activate').match(/cost \{(\d+)\} less/)![1];
    hooks(cardDef).abilityTax = (_game, source, playerIndex, _holder, activated, info) =>
      activated.kind === 'equip' && playerIndex === source.ctrl && info.targets[0] === source.id ? -less : 0;
  });
  defineCard('Gogo, Master of Mimicry', cardDef => {
    const line = row(cardDef, 'Copy target');
    ability(
      cardDef,
      line,
      { mana: line.match(/^((?:\{[^}T]+\})+)/)![1], tap: true },
      {
        ...makeMode(
          costless(line),
          [
            onStack(
              'activated or triggered ability you control',
              (item, ctrl) => item.kind === 'ability' && item.ctrl === ctrl,
            ),
          ],
          copyFx(0, (_game, ctx) => ctx.x ?? 0),
        ),
        check: (_game, _ctrl, _targets, _event, x) => (x ? null : "X can't be 0."),
        checkText: "X can't be 0",
      },
      { uncopiable: true },
    );
  });
  // A replacement of token creation that adds a Frog to the tokens being made.
  defineCard('Quina, Qu Gourmet', cardDef => plusToken(cardDef, tokenName('Frog', 1, 1, ['G'], ['Frog'], false, [])));
  defineCard('Ultima, Origin of Oblivion', cardDef => {
    const line = row(cardDef, 'blight counter');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line),
        [battlefield('land')],
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!land) {
            return;
          }
          game.putCounters(land, 'blight', 1, false, ctx.ctrl);
          // While the counter stays, the land has no land types and no abilities, and "{T}: Add {C}".
          // ponytail: a land that is a creature as well keeps its other subtypes but the basic land types; one
          // with another land type and a creature type would need the full land type list.
          const subs = game.isCreature(land) ? game.subtypes(land).filter((type: string) => !BASICS[type]) : [];
          land.perma = [...(land.perma ?? []), { p: 0, t: 0, kws: [], blank: true, subs, whileCounter: 'blight' }];
          game.lasting.push({
            until: (state: G) => !state.here(land) || !(land.counters.blight > 0),
            boost: (permanent: any) => (permanent === land ? { p: 0, t: 0, kws: [], mana: [['C']] } : undefined),
          });
        }),
      ),
    );
    hooks(cardDef).manaMade = (game, source, event) =>
      event.player === source.ctrl &&
      game.hasType(event.perm, 'land') &&
      event.produced.some((unit: string[]) => unit.length === 1 && unit[0] === 'C')
        ? [['C']]
        : undefined;
  });

  // ------------------------------------------------------------------ damage that names its source

  defineCard('Ancient Adamantoise', cardDef => {
    // The engine leaves the damage of a permanent whose card has `keepsDamage` at cleanup.
    flag(cardDef, 'keepsDamage');
    hooks(cardDef).damage = (_game, source, hit) =>
      hit.player === source.ctrl || (hit.perm && hit.perm !== source && hit.perm.ctrl === source.ctrl)
        ? { redirect: source }
        : undefined;
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const ref = ctx.ev?.ref;
          if (game.same(ref)) {
            game.move(ref.card, 'exile');
          }
          // Ten, as the card says, in one token event.
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: 10, opts: { tapped: true } }]);
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ dying and triggering again

  // Whether this event is a creature dying (CR 700.4), as the death triggers and look-back hear it.
  const creatureDying = (on: string, event: any) =>
    ['dies', 'otherCreatureDies', 'creatureDies', 'creaturesDied'].includes(on) ||
    (on === 'leaves' && event.to === 'graveyard' && !!event.lki?.creature);
  defineCard('The Masamune', cardDef => {
    cardDef.equip = parseCost(said(row(cardDef, 'Equip {')));
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.id === source.attached && attacking(game, permanent) && { kws: ['first strike', 'must be blocked'] },
    );
    // The equipped creature's ability: its own triggered abilities, and those of emblems its controller owns.
    hooks(cardDef).trigX = (game, source, permanent, on, event) => {
      if (!source.attached || !creatureDying(on, event)) {
        return 0;
      }
      const host = game.perm(source.attached) ?? game.lki(source.attached);
      if (!host) {
        return 0;
      }
      return permanent.id === source.attached || (game.hasType(permanent, 'emblem') && permanent.ctrl === host.ctrl)
        ? 1
        : 0;
    };
  });
  defineCard('Sephiroth, One-Winged Angel', cardDef => {
    const nova = row(cardDef, 'emblem');
    const drain = nova.split('"')[1];
    const emblem = namedToken(`${cardDef.name} emblem`, {
      types: ['emblem'],
      text: drain,
      triggers: [{ on: 'creatureDies', when: () => true, modes: [scripted(`T${rest(drain).slice(1)}`)] }],
    });
    hooks(cardDef).transforming = (game, permanent) => {
      game.event(said(nova));
      createNamed(game, permanent.ctrl, emblem);
    };
    const line = row(cardDef, 'attacks');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const others = mine(
            game,
            ctx.ctrl,
            (permanent: any) => permanent.id !== ctx.source && game.isCreature(permanent),
          );
          game.pickPerms(ctx.ctrl, `${rest(line)} Choose them.`, others, 0, others.length, (chosen: any[]) => {
            // ponytail: sacrificed one at a time, so each death is its own event; a creaturesDied batch would see them
            // as several, which matters only to a "die together" ability.
            const n = chosen.filter((permanent: any) => game.sacrifice(permanent)).length;
            if (n) {
              game.draw(ctx.ctrl, n);
            }
          });
        }),
      ),
    );
  });
  defineCard('Sephiroth, Fabled SOLDIER // Sephiroth, One-Winged Angel', cardDef => {
    const sac = row(cardDef, 'enters or attacks');
    const mode = scripted(`Y${rest(sac).slice(1)}`);
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    const line = row(cardDef, 'Whenever another creature dies');
    const drain = scripted(`T${rest(line).slice(1, rest(line).indexOf('.') + 1)}`);
    // "If this is the fourth time this ability has resolved this turn": counted on this object, for this turn.
    const fourth = fn((game, ctx) => {
      const self = game.perm(ctx.source);
      if (!self) {
        return;
      }
      if (self.resolvedOn !== game.turn) {
        Object.assign(self, { resolvedOn: game.turn, resolved: 0 });
      }
      self.resolved += 1;
      if (self.resolved === 4) {
        game.transform(self);
      }
    });
    trig(cardDef, 'otherCreatureDies', { ...drain, text: rest(line), effects: [...drain.effects, fourth] });
  });
}

export const fin: SetPlugin = {
  code: 'fin',
  name: 'Final Fantasy',
  requires: ['standard'],
  data: false,
  mechanics: [castCounters, coin, creatureSpellTypes, crew, grants, keywordCounters, tiered],
  cards: finishCards,
};
