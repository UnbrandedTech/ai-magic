// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { def, parseCost, TOKENS, tokenName } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { airbend, airbendPerm, airbendSpell, airbent } from '../mechanics/airbend.ts';
import { creatureWhile, whileCreature } from '../mechanics/creatureWhile.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { cycling } from '../mechanics/cycling.ts';
import { earthbend, LAND_YOU_CONTROL } from '../mechanics/earthbend.ts';
import { exhaust } from '../mechanics/exhaust.ts';
import { faces } from '../mechanics/faces.ts';
import { firebending, fireTrigger, grantFirebending, withFirebending } from '../mechanics/firebending.ts';
import { foretell, withForetell } from '../mechanics/foretell.ts';
import { GRANTED, grantedAbilities } from '../mechanics/grantedAbilities.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { lessonLifelink } from '../mechanics/lessonLifelink.ts';
import { saga } from '../mechanics/saga.ts';
import { keepRedMana, unspentMana } from '../mechanics/unspentMana.ts';
import {
  canWaterbend,
  payWaterbend,
  spellWaterbend,
  waterbend,
  waterbendCost,
  waterbendX,
} from '../mechanics/waterbend.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  blankAura,
  boost,
  both,
  type Ctx,
  creatures,
  defineCard,
  eitherCost,
  endOfTurn,
  eot,
  filterOf,
  flag,
  fn,
  fromGraveyard,
  type G,
  graveyardTarget,
  hasCounter,
  hooks,
  lifeCost,
  lostControl,
  makeMode,
  manaCost,
  mine,
  namedToken,
  names,
  OPP,
  pickOf,
  retargetFx,
  scripted,
  search,
  searchRevealed,
  singleTarget,
  spell,
  tapN,
  targetPerms,
  trig,
  untilStep,
  xSlots,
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
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|Saga|Vehicle|token|permanent|spell)\b/gi,
        '~',
      );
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
  // The options of a "choose one —" card, without their bullets.
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(1).trim());
  // A spell whose whole text is one set of instructions. `skip` leaves out leading lines such as a kicker.
  const whole = (cardDef: CardDef, targets: TargetSpec[], effects: Effect[], skip = 0) =>
    spell(cardDef, makeMode(clean(cardDef).split('\n').slice(skip).join(' '), targets, ...effects));

  // ------------------------------------------------------------------ questions about the game

  const sub = (game: G, permanent: any, type: string) => game.subtypes(permanent).includes(type);
  const isType = (cardDef: CardDef, ...types: string[]) =>
    types.some(type => cardDef.types.includes(type) || cardDef.subtypes.includes(type));
  const lessons = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => def(card.name).subtypes.includes('Lesson')).length;
  const count = (game: G, playerIndex: number, type: string) =>
    mine(game, playerIndex, permanent => game.hasType(permanent, type)).length;
  const target = (game: G, ctx: Ctx, i = 0) => game.perm(ctx.targets[i]);
  // The different permanents among an ability's targets, for "up to two target" effects.
  const targeted = (game: G, ctx: Ctx): any[] =>
    [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  // A card's power away from the battlefield; an ability that defines it counts there too.
  const cardPower = (game: G, playerIndex: number, found: CardDef) => {
    const stub = {
      ctrl: playerIndex,
      card: { name: found.name, owner: playerIndex },
      counters: {},
      used: {},
      mods: [],
    };
    try {
      if (found.h?.base) {
        return found.h.base(game, stub)[0];
      }
    } catch {
      // That card's rule needs a real permanent; its printed power is the best answer left.
    }
    return found.power ?? 0;
  };
  // Target slots that may not share a target, which the view marks as distinct.
  const apart = (targets: TargetSpec[]) => targets.map(spec => ({ ...spec, group: 'apart' }));
  // A spell's targets must all be different objects.
  const distinct = (cardDef: CardDef) => {
    for (const mode of cardDef.modes ?? []) {
      mode.targets = apart(mode.targets);
    }
  };

  // ------------------------------------------------------------------ shared effects

  const CLUE: Effect = { op: 'token', n: 1, token: 'Clue' };
  const FOOD: Effect = { op: 'token', n: 1, token: 'Food' };
  const ally = tokenName('Ally', 1, 1, ['W'], ['Ally'], false, []);
  const allies = (n = 1): Effect => ({ op: 'token', n, token: ally });
  const token = (game: G, playerIndex: number, name: string, extra: any = {}) =>
    game.createTokens(playerIndex, [{ name, n: 1, opts: extra }])[0];
  // Scry: the player looks at the top cards and chooses which go to the bottom; the others stay on top.
  // ponytail: the cards keep their order on top and on the bottom; ask for an order if that ever matters.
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
      (cards: any[]) => {
        for (const card of cards) {
          game.move(card, 'bottom');
        }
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
  // Puts cards on the bottom of their owner's library in an order that player chooses.
  const bottomInOrder = (game: G, playerIndex: number, cards: any[]) => {
    if (cards.length < 2) {
      for (const card of cards) {
        game.players[playerIndex].library.push(card);
      }
      return;
    }
    game.choose(
      playerIndex,
      'List these cards in the order they go on the bottom of your library; the last you list ends up lowest.',
      cards.map(card => ({ id: card.id, label: card.name })),
      cards.length,
      cards.length,
      (ids: string[]) => {
        for (const id of ids) {
          game.players[playerIndex].library.push(cards.find(card => card.id === id));
        }
      },
      true,
    );
  };
  // "Whenever [this creature or] another Ally you control enters".
  const allyEnters = (cardDef: CardDef, mode: Mode, self = false) =>
    trig(cardDef, 'enters', mode, {
      when: (game, source, event) =>
        event.perm.ctrl === source.ctrl && (event.perm === source ? self : sub(game, event.perm, 'Ally')),
    });
  // "Whenever another Shrine you control enters".
  const shrineEnters = (cardDef: CardDef, mode: Mode) =>
    trig(cardDef, 'enters', mode, {
      when: (game, source, event) =>
        event.perm !== source && event.perm.ctrl === source.ctrl && sub(game, event.perm, 'Shrine'),
    });
  const whenYou = (
    cardDef: CardDef,
    on: string,
    mode: Mode | Mode[],
    test: NonNullable<Trigger['when']>,
    once = false,
  ) => trig(cardDef, on, mode, { when: test, once });
  const AIR = (slot = 0): Effect => ({ op: 'airbend', t: slot });
  const EARTH = (n: any, slot = 0): Effect => ({ op: 'earthbend', t: slot, n });

  // ------------------------------------------------------------------ colorless Lessons

  defineCard("Aang's Journey", cardDef => {
    cardDef.kicker = { mana: parseCost('{2}'), text: '{2}' };
    // Kicked, it is still one search of the library (one "searched" event, one shuffle) that finds up to two cards.
    const find = (game: G, playerIndex: number, what: string, test: (x: CardDef) => boolean, then: () => void) => {
      const player = game.players[playerIndex];
      const found = player.library.filter((card: any) => test(def(card.name)));
      game.pickCards(
        playerIndex,
        `Search your library for ${what}: choose up to 1, or nothing.`,
        [...new Map(found.map((card: any) => [card.name, card])).values()],
        0,
        1,
        (cards: any[]) => {
          for (const card of cards) {
            game.take(card);
            game.event(`${player.name} searches their library and finds ${card.name}.`);
            player.hand.push(card);
          }
          then();
        },
      );
    };
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const shuffle = () => game.shuffle(game.players[ctx.ctrl].library);
          game.emit('searched', { player: ctx.ctrl });
          find(
            game,
            ctx.ctrl,
            'a basic land card',
            x => x.basic && x.types.includes('land'),
            ctx.kicked
              ? () => find(game, ctx.ctrl, 'a Shrine card', x => x.subtypes.includes('Shrine'), shuffle)
              : shuffle,
          );
        }),
        { op: 'life', n: 2 },
      ],
      1,
    );
  });
  defineCard('Energybending', cardDef =>
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const lands = new Set(game.lands(ctx.ctrl));
          const { turn } = game;
          for (const land of lands) {
            eot(land, { add: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] });
          }
          // A land with every basic land type taps for one mana of any colour.
          game.lasting.push({
            until: (now: G) => now.turn !== turn,
            boost: (permanent: any) =>
              lands.has(permanent) ? { p: 0, t: 0, kws: [], mana: [['W', 'U', 'B', 'R', 'G']] } : undefined,
          });
        }),
        { op: 'draw', n: 1 },
      ],
    ),
  );
  defineCard("Zuko's Exile", cardDef =>
    whole(
      cardDef,
      [battlefield('artifact, creature, or enchantment')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const { ctrl } = permanent;
          game.leave(permanent, 'exile');
          token(game, ctrl, 'Clue');
        }),
      ],
    ),
  );

  // ------------------------------------------------------------------ white

  defineCard('Aang, the Last Airbender', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'enters'), [battlefield('other nonland permanent', { optional: true })], AIR()),
    );
    whenYou(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Lesson'))),
      (_game, self, event) => event.player === self.ctrl && event.d.subtypes.includes('Lesson'),
    );
  });
  defineCard("Aang's Iceberg", cardDef => {
    const line = row(cardDef, 'Waterbend');
    ability(
      cardDef,
      line,
      { extra: waterbendCost(3) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && game.sacrifice(self)) {
            scry(game, ctx.ctrl, 2);
          }
        }),
      ),
    );
  });
  defineCard('Airbender Ascension', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'enters, airbend'), [battlefield('creature', { optional: true })], AIR()),
    );
    const full = (self: any) => (self?.counters.quest ?? 0) >= 4;
    whenYou(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          // CR 603.4 asks again on resolution. One that has left is asked as it last existed (CR 608.2h).
          const permanent = target(game, ctx);
          if (!full(game.perm(ctx.source) ?? game.lki(ctx.source)) || !permanent) {
            return;
          }
          const { card, token: wasToken } = permanent;
          game.leave(permanent, 'exile');
          if (!wasToken && game.players[card.owner].exile.includes(card) && game.take(card)) {
            game.enter(card, card.owner);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && full(self),
    );
  });
  defineCard("Airbender's Reversal", cardDef => {
    const [first, second] = bullets(cardDef);
    spell(cardDef, scripted(first), makeMode(second, [battlefield('creature you control')], AIR()));
  });
  defineCard('Airbending Lesson', cardDef =>
    whole(cardDef, [battlefield('nonland permanent')], [AIR(), { op: 'draw', n: 1 }]),
  );
  defineCard('Appa, Loyal Sky Bison', cardDef => {
    const [first, second] = bullets(cardDef);
    const modes = [scripted(first), makeMode(second, [battlefield('other nonland permanent you control')], AIR())];
    trig(cardDef, 'etb', modes);
    trig(cardDef, 'attacks', modes);
  });
  defineCard('Avatar Enthusiasts', cardDef => allyEnters(cardDef, scripted(rest(row(cardDef)))));
  defineCard('Compassionate Healer', cardDef =>
    trig(cardDef, 'tapped', makeMode(row(cardDef), [], { op: 'life', n: 1 }, scryFx(1))),
  );
  defineCard('Destined Confrontation', cardDef => {
    // One creature at a time, so that whatever a player answers stays within the total.
    const keep = (game: G, playerIndex: number, done: (kept: any[]) => void, kept: any[] = []) => {
      const total = kept.reduce((sum, permanent) => sum + game.power(permanent), 0);
      const fits = creatures(game, playerIndex).filter(
        (permanent: any) => !kept.includes(permanent) && total + game.power(permanent) <= 4,
      );
      if (!fits.length) {
        done(kept);
        return;
      }
      game.pickPerms(
        playerIndex,
        `Choose a creature to keep (total power so far ${total}; it may reach 4), or none to stop.`,
        fits,
        0,
        1,
        ([permanent]: any[]) => (permanent ? keep(game, playerIndex, done, [...kept, permanent]) : done(kept)),
      );
    };
    whole(
      cardDef,
      [],
      [
        fn(game =>
          keep(game, game.active, first =>
            keep(game, 1 - game.active, second => {
              const kept = [...first, ...second];
              game.sacrificeAll(game.battlefield.filter((x: any) => game.isCreature(x) && !kept.includes(x)));
            }),
          ),
        ),
      ],
    );
  });
  defineCard('Earth Kingdom Protectors', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(cardDef, line, { sac: true }, scripted(after(line)));
  });
  defineCard('Enter the Avatar State', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            eot(permanent, { add: ['Avatar'], kws: ['flying', 'first strike', 'lifelink', 'hexproof'] });
          }
        }),
      ],
    ),
  );
  defineCard('Fancy Footwork', cardDef => {
    whole(
      cardDef,
      [battlefield('creature'), battlefield('creature', { optional: true })],
      [
        fn((game, ctx) => {
          for (const permanent of targeted(game, ctx)) {
            game.untap(permanent);
            eot(permanent, { p: 2, t: 2 });
          }
        }),
      ],
    );
    distinct(cardDef);
  });
  defineCard('Gather the White Lotus', cardDef =>
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const plains = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Plains')).length;
          if (plains) {
            game.createTokens(ctx.ctrl, [{ name: ally, n: plains }]);
          }
        }),
        scryFx(2),
      ],
    ),
  );
  defineCard('Glider Kids', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], scryFx(1))));
  defineCard('Glider Staff', cardDef =>
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [battlefield('creature', { optional: true })], AIR())),
  );
  defineCard('Hakoda, Selfless Commander', cardDef => {
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { library } = game.players[playerIndex];
      return library[0] && def(library[0].name).subtypes.includes('Ally')
        ? [{ c: library[0], zone: library, spellOnly: true }]
        : [];
    };
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { sac: true },
      makeMode(after(line), [], { op: 'pump', team: true, p: 0, tt: 5, kws: ['indestructible'] }),
    );
  });
  defineCard('Avatar Yangchen', cardDef =>
    whenYou(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'second spell'), [battlefield('other nonland permanent', { optional: true })], AIR()),
      (game, self, event) => event.player === self.ctrl && game.players[self.ctrl].stats.spells === 2,
    ),
  );
  defineCard('The Legend of Yangchen // Avatar Yangchen', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^I — /),
        [],
        fn((game, ctx) => {
          const pool = () => mine(game, 1 - ctx.ctrl, permanent => game.defOf(permanent).mv >= 3);
          const prompt = 'Choose up to one of these permanents to exile.';
          game.pickPerms(ctx.ctrl, prompt, pool(), 0, 1, (first: any[]) =>
            game.pickPerms(1 - ctx.ctrl, prompt, pool(), 0, 1, (second: any[]) => {
              const chosen = [...new Set([...first, ...second])].filter((permanent: any) => game.here(permanent));
              game.leaveAll(chosen.map((perm: any) => ({ perm, to: 'exile' })));
            }),
          );
        }),
      ),
      { chapters: [1] },
    );
    const second = row(cardDef, /^II — /);
    trig(
      cardDef,
      'chapter',
      makeMode(
        second,
        [OPP],
        fn((game, ctx) => {
          const opp = ctx.targets[0] ? 1 - ctx.ctrl : undefined;
          if (opp === undefined) {
            return;
          }
          game.may(ctx.ctrl, `${cardDef.name}: ${second.slice(5)}`, () => {
            game.draw(opp, 3);
            game.draw(ctx.ctrl, 3);
          });
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Master Piandao', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, found => isType(found, 'Ally', 'Equipment', 'Lesson'))),
      ),
    ),
  );
  defineCard('Momo, Playful Pet', cardDef => {
    const [first, second, third] = bullets(cardDef);
    trig(
      cardDef,
      'leaves',
      [
        makeMode(first, [], FOOD),
        makeMode(second, [battlefield('creature you control')], { op: 'counters', n: 1, t: 0 }),
        makeMode(third, [], scryFx(2)),
      ],
      { when: (_game, self, event) => event.perm === self },
    );
  });
  defineCard('Razor Rings', cardDef =>
    whole(
      cardDef,
      [battlefield('attacking or blocking creature')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const [lethal, before] = [Math.max(0, game.toughness(permanent) - permanent.damage), permanent.damage];
          game.damagePerm(permanent, 4, ctx.kws, ctx.ctrl, game.dealer(ctx));
          game.life(ctx.ctrl, Math.max(0, permanent.damage - before - lethal));
        }),
      ],
    ),
  );
  defineCard("Sandbenders' Storm", cardDef => {
    const [first, second] = bullets(cardDef);
    spell(cardDef, scripted(first), makeMode(second, [LAND_YOU_CONTROL], EARTH(3)));
  });
  defineCard('South Pole Voyager', cardDef =>
    allyEnters(
      cardDef,
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          game.life(ctx.ctrl, 1);
          const key = `voyager:${ctx.source}`;
          game.bump(ctx.ctrl, key);
          if (game.players[ctx.ctrl].stats[key] === 2) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      true,
    ),
  );
  defineCard('Southern Air Temple', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, put X'),
        [],
        fn((game, ctx) =>
          game.exec({ op: 'counters', n: count(game, ctx.ctrl, 'Shrine'), team: true, kind: '+1/+1' }, ctx),
        ),
      ),
    );
    shrineEnters(cardDef, scripted(rest(row(cardDef, 'another Shrine'))));
  });
  defineCard('Suki, Courageous Rescuer', cardDef =>
    whenYou(
      cardDef,
      'leaves',
      makeMode(row(cardDef, 'leaves'), [], allies()),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && game.active === self.ctrl,
      true,
    ),
  );
  defineCard('Team Avatar', cardDef => {
    whenYou(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks alone'),
        [],
        fn((game, ctx) => {
          const n = creatures(game, ctx.ctrl).length;
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { p: n, t: n });
          }
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.combat?.attackers.length === 1,
    );
    const line = row(cardDef, 'Discard');
    zoneAb(
      cardDef,
      'hand',
      line,
      '{2}{W}',
      'discard',
      makeMode(
        after(line),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            game.damagePerm(permanent, creatures(game, ctx.ctrl).length, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
  });
  defineCard('Vengeful Villagers', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          game.pickPerms(
            ctx.ctrl,
            `You may sacrifice an artifact or creature to put a stun counter on ${game.label(permanent)}.`,
            mine(game, ctx.ctrl, x => (game.isCreature(x) || game.hasType(x, 'artifact')) && game.canSacrifice(x)),
            0,
            1,
            ([paid]: any[]) => {
              if (!paid || !game.sacrifice(paid)) {
                return;
              }
              if (game.here(permanent)) {
                game.putCounters(permanent, 'stun', 1);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Water Tribe Rallier', cardDef => {
    const line = row(cardDef, 'Waterbend');
    ability(
      cardDef,
      line,
      { extra: waterbendCost(5) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          dig(game, ctx.ctrl, 4, found => found.types.includes('creature') && cardPower(game, ctx.ctrl, found) <= 3),
        ),
      ),
    );
  });
  defineCard('Yip Yip!', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            eot(permanent, { p: 2, t: 2, kws: sub(game, permanent, 'Ally') ? ['flying'] : [] });
          }
        }),
      ],
    ),
  );

  // ------------------------------------------------------------------ blue

  defineCard('Accumulate Wisdom', cardDef =>
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          if (lessons(game, ctx.ctrl) >= 3) {
            player.hand.push(...top);
            return;
          }
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Put one of them into your hand; the rest go on the bottom of your library.`,
            top,
            1,
            1,
            ([card]: any[]) => {
              if (card) {
                player.hand.push(card);
              }
              bottomInOrder(
                game,
                ctx.ctrl,
                top.filter((other: any) => other !== card),
              );
            },
          );
        }),
      ],
    ),
  );
  defineCard('Benevolent River Spirit', cardDef => {
    spellWaterbend(cardDef, 5);
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], scryFx(2)));
  });
  defineCard('Boomerang Basics', cardDef =>
    whole(
      cardDef,
      [battlefield('nonland permanent')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const yours = permanent.ctrl === ctx.ctrl;
          game.leave(permanent, 'hand');
          if (yours) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ],
    ),
  );
  defineCard('Ember Island Production', cardDef => {
    const [first, second] = bullets(cardDef);
    const copy = (base: [number, number], type: string) =>
      fn((game, ctx) => {
        const permanent = target(game, ctx);
        if (!permanent) {
          return;
        }
        // The exception is part of the token's copiable values (CR 707.9b), and its 4/4 or 2/2 overrides an ability
        // of the copied card that defines power and toughness (CR 707.9d).
        const copied = def(permanent.face ?? permanent.as ?? permanent.card.name);
        game.copyToken(permanent, ctx.ctrl, {
          nonLegend: true,
          except: {
            power: base[0],
            toughness: base[1],
            cda: undefined,
            ...(copied.h?.base && { h: { ...copied.h, base: undefined } }),
            also: { subtypes: [type] },
          },
        });
      });
    spell(
      cardDef,
      makeMode(first, [battlefield('creature you control')], copy([4, 4], 'Hero')),
      makeMode(second, [battlefield('creature an opponent controls')], copy([2, 2], 'Coward')),
    );
  });

  // ------------------------------------------------------------------ more shared pieces

  // The names of the cards a player has cast this turn, read from this turn's log, which has a line for every
  // spell cast however it was cast.
  const castNames = (game: G, playerIndex: number): string[] => {
    const start = `${game.pname(playerIndex)} casts `;
    const known = new Set<string>();
    for (const player of game.players) {
      for (const zone of ['hand', 'graveyard', 'exile', 'library']) {
        for (const card of player[zone]) {
          known.add(card.name);
        }
      }
    }
    for (const item of game.stack) {
      if (item.card) {
        known.add(item.card.name);
      }
    }
    for (const permanent of game.battlefield) {
      known.add(permanent.card.name);
    }
    const out: string[] = [];
    for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn; i -= 1) {
      const text: string = game.log[i].text ?? '';
      if (game.log[i].kind === 'event' && text.startsWith(start)) {
        const found = [...known]
          .filter(name => text.startsWith(start + name))
          .sort((first, second) => second.length - first.length)[0];
        if (found) {
          out.push(found);
        }
      }
    }
    return out;
  };
  const attacked = (game: G, playerIndex: number) => {
    const start = `${game.pname(playerIndex)} attacks with `;
    for (let i = game.log.length - 1; i >= 0 && game.log[i].turn === game.turn; i -= 1) {
      const text: string = game.log[i].text ?? '';
      if (game.log[i].kind === 'event' && text.startsWith(start) && !text.endsWith('with nothing.')) {
        return true;
      }
    }
    return false;
  };
  const drewTwo = (game: G, playerIndex: number) => (game.players[playerIndex].stats.drawn ?? 0) >= 2;
  const secondDraw = (cardDef: CardDef, mode: Mode) =>
    whenYou(
      cardDef,
      'draw',
      mode,
      (game, held, event) => event.player === held.ctrl && game.players[held.ctrl].stats.drawn === 2,
    );
  const millCards = (game: G, playerIndex: number, n: number) => {
    const player = game.players[playerIndex];
    const cards = player.library.splice(0, Math.max(0, n));
    for (const gone of cards) {
      game.bury(gone);
    }
    game.bump(playerIndex, 'milled', cards.length);
    game.event(`${player.name} mills ${names(cards)}.`);
    return cards;
  };
  // A reflexive trigger ("when you do, ..."): it goes on the stack, and takes its targets, once the effect that
  // set it up is done.
  const reflex = (game: G, ctx: Ctx, mode: Mode, event: any = ctx.ev) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        kws: ctx.kws,
        trig: { on: 'reflex', modes: [mode] },
        ev: event,
      },
      game.perm(ctx.source),
    );
  // A delayed trigger for the rest of this turn that takes targets as it triggers. The engine's own list of such
  // triggers runs a plain function, so the test queues the ability itself and then declines that function.
  const thisTurn = (game: G, ctx: Ctx, on: string, test: (event: any) => boolean, mode: Mode) =>
    game.turnTrigs.push({
      on,
      ctrl: ctx.ctrl,
      name: ctx.name,
      text: mode.text,
      fn: () => {},
      test: (event: any) => {
        if (test(event)) {
          reflex(game, { ...ctx, source: '' }, mode, event);
        }
        return false;
      },
    });
  // Cost: sacrifice one permanent you control that passes the test.
  const sacCost = (what: string, test: (game: G, candidate: any, source: any) => boolean) => {
    // CR 118.3: a permanent that can't be sacrificed can't pay the cost.
    const able = (game: G, source: any, playerIndex: number) =>
      mine(game, playerIndex, candidate => test(game, candidate, source) && game.canSacrifice(candidate));
    return {
      can: (game: G, source: any, playerIndex: number) => able(game, source, playerIndex).length > 0,
      pay: (game: G, source: any, playerIndex: number, paid: any, next: () => void) =>
        game.pickPerms(
          playerIndex,
          `Choose ${what} to sacrifice.`,
          able(game, source, playerIndex),
          1,
          1,
          ([chosen]: any[]) => {
            if (chosen) {
              Object.assign(paid, { def: game.defOf(chosen), power: game.power(chosen) });
              game.sacrifice(chosen);
            }
            next();
          },
        ),
    };
  };
  const yourTurn = (game: G, _source: any, playerIndex: number) =>
    game.active === playerIndex ? null : 'That ability can be activated only during your turn.';
  const self = (cardDef: CardDef, apply: (game: G, source: any) => any) =>
    boost(cardDef, (game, source, permanent) => permanent === source && apply(game, source));
  // An ability whose only cost is "Waterbend {N}", with {T} as well when `tap` says so.
  const bend = (cardDef: CardDef, n: number, mode: (text: string) => Mode, tap = false) => {
    const line = row(cardDef, 'Waterbend');
    ability(cardDef, line, { tap, extra: waterbendCost(n, tap) }, mode(after(line)));
  };
  const fire = (cardDef: CardDef, n: number) => withFirebending(cardDef, n, row(cardDef, /firebending/i));
  const vehicle = (cardDef: CardDef) => withCrew(cardDef, Number(row(cardDef, /^Crew \d+$/).slice(5)));
  // The artifact types (CR 205.3g), which an artifact keeps when an effect sets its creature types.
  const ARTIFACT_TYPES = [
    'Attraction',
    'Blood',
    'Bobblehead',
    'Clue',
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
    'Mutagen',
    'Powerstone',
    'Spacecraft',
    'Stone',
    'Treasure',
    'Vehicle',
  ];

  // ------------------------------------------------------------------ white and blue, continued

  defineCard('Momo, Friendly Flier', cardDef => {
    const fits = (spellDef: CardDef) =>
      spellDef.types.includes('creature') &&
      spellDef.keywords.includes('flying') &&
      !spellDef.subtypes.includes('Lemur');
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl &&
      game.active === playerIndex &&
      fits(spellDef) &&
      !castNames(game, playerIndex).some(name => fits(def(name)))
        ? -1
        : 0;
    whenYou(
      cardDef,
      'creatureEnters',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, source, event) =>
        event.perm !== source && event.perm.ctrl === source.ctrl && game.kws(event.perm).has('flying'),
    );
  });
  defineCard('First-Time Flyer', cardDef =>
    self(cardDef, (game, source) => lessons(game, source.ctrl) > 0 && { p: 1, t: 1 }),
  );
  defineCard('Flexible Waterbender', cardDef =>
    bend(cardDef, 3, text => makeMode(text, [], { op: 'setBase', t: 'self', base: [5, 2] })),
  );
  defineCard('Forecasting Fortune Teller', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef), [], CLUE)));
  defineCard('Geyser Leaper', cardDef =>
    bend(cardDef, 4, text => makeMode(text, [], { op: 'draw', n: 1 }, { op: 'discard', n: 1 })),
  );
  defineCard('Giant Koi', cardDef =>
    bend(cardDef, 3, text => makeMode(text, [], { op: 'pump', t: 'self', p: 0, tt: 0, kws: ["can't be blocked"] })),
  );
  defineCard('Invasion Submersible', cardDef => {
    trig(cardDef, 'etb', scripted(rest(row(cardDef, 'enters'))));
    const line = row(cardDef, 'Exhaust');
    exhaust(
      cardDef,
      line,
      { extra: waterbendCost(3) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          source.perma = [...(source.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature'] }];
          game.putCounters(source, '+1/+1', 3);
        }),
      ),
    );
  });
  defineCard('Katara, Bending Prodigy', cardDef => {
    whenYou(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source?.tapped) {
            game.putCounters(source, '+1/+1', 1);
          }
        }),
      ),
      (_game, source, event) => event.player === source.ctrl && source.tapped,
    );
    bend(cardDef, 6, text => makeMode(text, [], { op: 'draw', n: 1 }));
  });
  defineCard('Knowledge Seeker', cardDef => {
    secondDraw(cardDef, scripted(rest(row(cardDef, 'second card'))));
    trig(cardDef, 'dies', makeMode(row(cardDef, 'dies'), [], CLUE));
  });
  defineCard('Lost Days', cardDef =>
    whole(
      cardDef,
      [battlefield('creature or enchantment')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const { owner } = permanent.card;
          game.choose(
            owner,
            `Put ${game.label(permanent)} into your library second from the top or on the bottom.`,
            [
              { id: 'second', label: 'Second from the top' },
              { id: 'bottom', label: 'On the bottom' },
            ],
            1,
            1,
            ([id]: string[]) => {
              game.leave(permanent, id === 'bottom' ? 'bottom' : 'top');
              const { library } = game.players[owner];
              if (id === 'second' && !permanent.token && library.length > 1) {
                library.splice(1, 0, library.shift());
              }
            },
          );
        }),
        CLUE,
      ],
    ),
  );
  defineCard('Master Pakku', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        row(cardDef, 'becomes tapped'),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            millCards(game, Number(ctx.targets[0][1]), lessons(game, ctx.ctrl));
          }
        }),
      ),
    ),
  );
  defineCard('The Mechanist, Aerial Artisan', cardDef => {
    trig(cardDef, 'castNoncreature', makeMode(row(cardDef, 'noncreature'), [], CLUE));
    const line = row(cardDef, '{T}:');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [
          pickOf(
            'an artifact token you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && permanent.token && game.hasType(permanent, 'artifact'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const kept = game.subtypes(permanent).filter((type: string) => ARTIFACT_TYPES.includes(type));
          eot(permanent, { add: ['creature'], subs: [...kept, 'Construct'], base: [3, 1], kws: ['flying'] });
        }),
      ),
    );
  });
  defineCard('North Pole Patrol', cardDef => bend(cardDef, 3, text => scripted(text), true));
  defineCard('Otter-Penguin', cardDef => secondDraw(cardDef, scripted(rest(row(cardDef)))));
  defineCard('The Spirit Oasis', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, draw'),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, count(game, ctx.ctrl, 'Shrine'))),
      ),
    );
    shrineEnters(cardDef, scripted(rest(row(cardDef, 'another Shrine'))));
  });
  defineCard('Spirit Water Revival', cardDef => {
    spellWaterbend(cardDef, 6, true);
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          ctx.item.exileAfter = true;
          if (!ctx.kicked) {
            game.draw(ctx.ctrl, 2);
            return;
          }
          player.library.push(...player.graveyard.splice(0));
          game.shuffle(player.library);
          game.draw(ctx.ctrl, 7);
          player.noMax = 1e9;
        }),
      ],
      1,
    );
  });
  defineCard('Teo, Spirited Glider', cardDef => {
    const line = row(cardDef, 'Whenever');
    const then = makeMode(line.slice(line.indexOf('When you discard')), [battlefield('creature you control')], {
      op: 'counters',
      n: 1,
      t: 0,
    });
    whenYou(
      cardDef,
      'attackAny',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.pickCards(ctx.ctrl, 'Discard a card.', game.players[ctx.ctrl].hand, 1, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.discardCards(ctx.ctrl, [card]);
            if (!def(card.name).types.includes('land')) {
              reflex(game, ctx, then);
            }
          });
        }),
      ),
      (game, source, event) =>
        event.player === source.ctrl &&
        !!game.combat?.attackers.some((attack: any) => {
          const attacker = game.perm(attack.id);
          return attacker?.ctrl === source.ctrl && game.kws(attacker).has('flying');
        }),
    );
  });
  defineCard('Tiger-Seal', cardDef => {
    whenYou(
      cardDef,
      'upkeep',
      makeMode(row(cardDef, 'upkeep'), [], { op: 'tap', t: 'self' }),
      (_game, source, event) => event.player === source.ctrl,
    );
    secondDraw(cardDef, scripted(rest(row(cardDef, 'second card'))));
  });
  defineCard('The Unagi of Kyoshi Island', cardDef => {
    cardDef.wardAlt = {
      text: 'waterbend {4}',
      pay: (game, playerIndex, counter) => {
        if (!canWaterbend(game, playerIndex, 4)) {
          counter();
          return;
        }
        game.may(
          playerIndex,
          "Waterbend {4} for ward? If you don't, your spell or ability is countered.",
          () => payWaterbend(game, playerIndex, 4, [], () => {}),
          counter,
        );
      },
    };
    whenYou(
      cardDef,
      'draw',
      makeMode(row(cardDef, 'second card'), [], { op: 'draw', n: 2 }),
      (game, source, event) => event.player !== source.ctrl && game.players[event.player].stats.drawn === 2,
    );
  });
  defineCard('Wan Shi Tong, Librarian', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          // X is what was paid for it, read from the event in case he has already left the battlefield.
          const x = ctx.ev?.perm?.cast?.x ?? 0;
          const permanent = game.perm(ctx.source);
          if (permanent) {
            game.putCounters(permanent, '+1/+1', x);
          }
          game.draw(ctx.ctrl, Math.floor(x / 2));
        }),
      ),
    );
    whenYou(
      cardDef,
      'searched',
      scripted(rest(row(cardDef, 'searches')).replace(/^./, first => first.toUpperCase())),
      (_game, source, event) => event.player !== source.ctrl,
    );
  });
  defineCard('Waterbender Ascension', cardDef => {
    whenYou(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'combat damage'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'quest', 1);
          }
          if (((source ?? game.lki(ctx.source))?.counters.quest ?? 0) >= 4) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      (_game, source, event) => event.perm?.ctrl === source.ctrl,
    );
    bend(cardDef, 4, text =>
      makeMode(text, [battlefield('creature')], { op: 'pump', t: 0, p: 0, tt: 0, kws: ["can't be blocked"] }),
    );
  });
  defineCard('Waterbending Lesson', cardDef =>
    whole(
      cardDef,
      [],
      [
        { op: 'draw', n: 3 },
        fn((game, ctx) => {
          const discard = () => game.discard(ctx.ctrl, 1);
          if (!canWaterbend(game, ctx.ctrl, 2)) {
            discard();
          } else {
            game.may(
              ctx.ctrl,
              "Waterbend {2}? If you don't, you discard a card.",
              () => payWaterbend(game, ctx.ctrl, 2, [], () => {}),
              discard,
            );
          }
        }),
      ],
    ),
  );
  defineCard('Waterbending Scroll', cardDef => {
    const line = row(cardDef, '{6}');
    ability(
      cardDef,
      line,
      { mana: '{6}', tap: true, less: 'islands' },
      makeMode(after(line), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Watery Grasp', cardDef => {
    flag(cardDef, 'freeze');
    bend(cardDef, 5, text =>
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          // CR 608.2h: with the Aura gone, "enchanted creature" is what it enchanted as it last existed.
          const host = game.perm(game.perm(ctx.source)?.attached ?? game.lki(ctx.source)?.attached);
          if (!host) {
            return;
          }
          const { owner } = host.card;
          game.leave(host, 'bottom');
          game.shuffle(game.players[owner].library);
        }),
      ),
    );
  });
  defineCard('Yue, the Moon Spirit', cardDef =>
    bend(
      cardDef,
      5,
      text =>
        makeMode(
          text,
          [],
          fn((game, ctx) =>
            game.pickCards(
              ctx.ctrl,
              'You may cast a noncreature spell from your hand without paying its mana cost.',
              game.players[ctx.ctrl].hand.filter((card: any) => !isType(def(card.name), 'creature', 'land')),
              0,
              1,
              ([card]: any[]) => card && game.castFree(ctx.ctrl, card),
            ),
          ),
        ),
      true,
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard('Azula Always Lies', cardDef => {
    const [first, second] = bullets(cardDef).map(text => scripted(text));
    spell(cardDef, first, second, both(first, second));
  });
  defineCard('Azula, On the Hunt', cardDef => {
    fire(cardDef, 2);
    trig(cardDef, 'attacks', makeMode(row(cardDef, 'attacks'), [], { op: 'life', n: -1 }, CLUE));
  });
  defineCard('Boiling Rock Rioter', cardDef => {
    fire(cardDef, 1);
    const line = row(cardDef, 'Tap an untapped');
    ability(
      cardDef,
      line,
      { extra: tapN(1, 'Ally', (game, candidate) => sub(game, candidate, 'Ally')) },
      makeMode(
        after(line),
        [{ zone: 'gy' }],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          const source = game.perm(ctx.source);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled from the graveyard.`);
          // As the object it is in exile (CR 400.7): one that leaves exile is no longer exiled with this creature.
          const ref = game.ref(card);
          if (source && ref?.zone === 'exile') {
            (source.heldRefs ??= []).push(ref);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const held: any[] = game.perm(ctx.source)?.heldRefs ?? [];
          game.pickCards(
            ctx.ctrl,
            'You may cast an Ally spell from among these cards by paying its cost.',
            held
              .filter(
                ref => game.same(ref) && ref.card.owner === ctx.ctrl && def(ref.card.name).subtypes.includes('Ally'),
              )
              .map(ref => ref.card),
            0,
            1,
            ([card]: any[]) => card && game.castFree(ctx.ctrl, card, { pay: true }),
          );
        }),
      ),
    );
  });
  defineCard('Buzzard-Wasp Colony', cardDef =>
    whenYou(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) {
            return;
          }
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters)) {
            game.putCounters(source, kind, n);
          }
        }),
      ),
      (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl && hasCounter(event.perm),
    ),
  );
  defineCard('Callous Inspector', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ctrl, 1, ctx.kws, ctx.ctrl, game.dealer(ctx))),
        CLUE,
      ),
    ),
  );
  defineCard('Cat-Gator', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [{ zone: 'any' }],
        fn((game, ctx) => game.exec({ op: 'damage', n: count(game, ctx.ctrl, 'Swamp'), t: 0 }, ctx)),
      ),
    ),
  );
  defineCard('Dai Li Indoctrination', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(cardDef, scripted(first), makeMode(second, [LAND_YOU_CONTROL], EARTH(2)));
  });
  defineCard('Day of Black Sun', cardDef =>
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const hit = game.battlefield.filter(
            (permanent: any) => game.isCreature(permanent) && game.defOf(permanent).mv <= (ctx.x ?? 0),
          );
          for (const permanent of hit) {
            eot(permanent, { blank: true });
          }
          game.destroyAll(hit);
        }),
      ],
    ),
  );
  defineCard('Deadly Precision', cardDef => {
    // The choice between the two costs reuses kicker: sending "kicked" with "sacrifice" pays by sacrificing, and
    // otherwise the spell costs {4} more.
    cardDef.kicker = {
      sac: filterOf('artifact or creature'),
      text: 'a sacrifice of an artifact or creature in place of {4}',
    };
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 0 : -4);
  });
  defineCard('Fatal Fissure', cardDef => {
    const text = clean(cardDef);
    const then = makeMode(text.slice(text.indexOf('When that')), [LAND_YOU_CONTROL], EARTH(4));
    whole(
      cardDef,
      [battlefield('creature')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            thisTurn(game, ctx, 'dies', event => event.perm === permanent, then);
          }
        }),
      ],
    );
  });
  defineCard('Fire Nation Engineer', cardDef =>
    whenYou(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'Raid'),
        [
          pickOf(
            'another creature or Vehicle you control',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl &&
              permanent.id !== source &&
              (game.isCreature(permanent) || sub(game, permanent, 'Vehicle')),
          ),
        ],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent && attacked(game, ctx.ctrl)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
      (game, source, event) => event.player === source.ctrl && attacked(game, source.ctrl),
    ),
  );
  defineCard('Fire Navy Trebuchet', cardDef => {
    const boulder = tokenName('Ballistic Boulder', 2, 1, [], ['Construct'], true, ['flying']);
    whenYou(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever you attack'),
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, boulder, {
            tapped: true,
            afterEntering: (made: any) => {
              game.combat?.attackers.push({ id: made.id, blockers: [], blocked: false });
              game.later(ctx.ctrl, ctx.name, 'Sacrifice the Ballistic Boulder token.', () => {
                if (game.here(made)) {
                  game.sacrifice(made);
                }
              });
            },
          });
        }),
      ),
      (_game, source, event) => event.player === source.ctrl,
    );
  });
  defineCard('Foggy Swamp Hunters', cardDef =>
    self(cardDef, (game, source) => drewTwo(game, source.ctrl) && { kws: ['lifelink', 'menace'] }),
  );
  defineCard('Heartless Act', cardDef => {
    const [first, second] = bullets(cardDef);
    const remove = (game: G, playerIndex: number, permanent: any, left: number) => {
      const kinds = Object.keys(permanent.counters).filter(kind => permanent.counters[kind] > 0);
      if (!left || !kinds.length) {
        return;
      }
      game.choose(
        playerIndex,
        `Choose a counter to remove from ${game.label(permanent)}, or none to stop (${left} more at most).`,
        kinds.map(kind => ({ id: kind, label: `${kind} (${permanent.counters[kind]})` })),
        0,
        1,
        ([kind]: string[]) => {
          if (!kind) {
            return;
          }
          Object.assign(permanent.counters, { [kind]: permanent.counters[kind] - 1 });
          remove(game, playerIndex, permanent, left - 1);
        },
        true,
      );
    };
    spell(
      cardDef,
      makeMode(
        first,
        [
          pickOf(
            'a creature with no counters on it',
            (game, permanent) => game.isCreature(permanent) && !hasCounter(permanent),
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
      makeMode(
        second,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            remove(game, ctx.ctrl, permanent, 3);
          }
        }),
      ),
    );
  });
  defineCard('Hog-Monkey', cardDef => {
    const line = row(cardDef, 'Exhaust');
    exhaust(cardDef, line, { mana: '{5}' }, scripted(after(line)));
  });
  defineCard('Joo Dee, One of Many', cardDef => {
    const line = row(cardDef, '{T}:');
    ability(
      cardDef,
      line,
      { mana: '{B}', tap: true },
      makeMode(
        after(line).replace(/ Activate only as a sorcery\.$/, ''),
        [],
        { op: 'surveil', n: 1 },
        fn((game, ctx) => {
          game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl);
        }),
        { op: 'sacrifice', filter: filterOf('artifact or creature') },
      ),
      { sorcery: true },
    );
  });
  defineCard('June, Bounty Hunter', cardDef => {
    self(cardDef, (game, source) => drewTwo(game, source.ctrl) && { kws: ["can't be blocked"] });
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      {
        mana: '{1}',
        extra: sacCost(
          'another creature',
          (game, candidate, source) => candidate !== source && game.isCreature(candidate),
        ),
      },
      makeMode(after(line).replace(/ Activate only during your turn\.$/, ''), [], CLUE),
      { only: yourTurn },
    );
  });
  defineCard('Mai, Scornful Striker', cardDef =>
    whenYou(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => game.life(ctx.ev.player, -2)),
      ),
      () => true,
    ),
  );
  defineCard('Northern Air Temple', cardDef => {
    const drain = (n: (game: G, ctx: Ctx) => number) =>
      fn((game, ctx) => {
        const amount = n(game, ctx);
        game.life(1 - ctx.ctrl, -amount);
        game.life(ctx.ctrl, amount);
      });
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, each'),
        [],
        drain((game, ctx) => count(game, ctx.ctrl, 'Shrine')),
      ),
    );
    shrineEnters(
      cardDef,
      makeMode(
        rest(row(cardDef, 'another Shrine')),
        [],
        drain(() => 1),
      ),
    );
  });
  defineCard('Obsessive Pursuit', cardDef => {
    const clue = makeMode(row(cardDef, 'upkeep'), [], { op: 'life', n: -1 }, CLUE);
    trig(cardDef, 'etb', clue);
    trig(cardDef, 'upkeep', clue);
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever you attack'),
        [battlefield('attacking creature')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const x = game.players[ctx.ctrl].stats.sacrificed ?? 0;
          game.putCounters(permanent, '+1/+1', x);
          if (x >= 3) {
            eot(permanent, { kws: ['lifelink'] });
          }
        }),
      ),
      { when: (_game, source, event) => event.player === source.ctrl },
    );
  });
  defineCard('Raven Eagle', cardDef => {
    const mode = makeMode(
      row(cardDef, 'enters or attacks'),
      [{ zone: 'gy', optional: true }],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card) {
          return;
        }
        game.move(card, 'exile');
        game.event(`${card.name} is exiled from the graveyard.`);
        if (def(card.name).types.includes('creature')) {
          token(game, ctx.ctrl, 'Clue');
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    secondDraw(
      cardDef,
      makeMode(rest(row(cardDef, 'second card')), [], { op: 'life', n: -1, each: 'opp' }, { op: 'life', n: 1 }),
    );
  });
  defineCard('Ruinous Waterbending', cardDef => {
    spellWaterbend(cardDef, 4, true);
    whole(
      cardDef,
      [],
      [
        { op: 'pump', all: true, p: -2, tt: -2, kws: [] },
        fn((game, ctx) => {
          if (!ctx.kicked) {
            return;
          }
          game.turnTrigs.push({
            on: 'creatureDies',
            test: () => true,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: 'You gain 1 life.',
            fn: () => game.life(ctx.ctrl, 1),
          });
        }),
      ],
      1,
    );
  });
  defineCard('Sold Out', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          // Dealt damage this turn, which marked damage misses for wither and infect.
          const hurt = game.turnLog.damage.some((hit: any) => hit.perm === permanent.id && hit.n > 0);
          game.leave(permanent, 'exile');
          if (hurt) {
            token(game, ctx.ctrl, 'Clue');
          }
        }),
      ],
    ),
  );
  defineCard('Swampsnare Trap', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const permanent = game.perm(targets[0]);
      return permanent && game.kws(permanent).has('flying') ? 1 : 0;
    };
  });
  defineCard('Tundra Tank', cardDef => {
    fire(cardDef, 1);
    vehicle(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'enters'), [battlefield('creature you control')], {
        op: 'pump',
        t: 0,
        p: 0,
        tt: 0,
        kws: ['indestructible'],
      }),
    );
  });

  // ------------------------------------------------------------------ pieces for red and green

  // A spell of which the compiler reads one line; the other effects are added after that line's own.
  const lineAnd = (cardDef: CardDef, has: string | RegExp, ...effects: Effect[]) => {
    const mode = scripted(row(cardDef, has));
    spell(cardDef, { ...mode, text: clean(cardDef).split('\n').join(' '), effects: [...mode.effects, ...effects] });
  };
  const kick = (cardDef: CardDef, cost: string) => {
    cardDef.kicker = { mana: parseCost(cost), text: cost };
  };
  // A token that has firebending is its own definition, with the attack trigger on it.
  const fireToken = (
    name: string,
    power: number,
    colors: string[],
    subtypes: string[],
    n: number,
    kws: string[] = [],
  ) => {
    const key = tokenName(name, power, power, colors, subtypes, false, [...kws, `firebending ${n}`]);
    if (!TOKENS[key].triggers.length) {
      withFirebending(TOKENS[key], n, `Firebending ${n}`);
    }
    return key;
  };
  const soldier = () => fireToken('Soldier', 2, ['R'], ['Soldier'], 1);
  const monk = tokenName('Monk', 1, 1, ['R'], ['Monk'], false, ['prowess']);
  // A mana ability that a permanent gives for as long as it stays on the battlefield. `give` answers with the
  // mana one tap produces, one entry per mana, each listing the colours it may be.
  const granting = new WeakSet<object>();
  const manaFrom = (game: G, source: any, give: (permanent: any) => string[][] | false | undefined) => {
    // The engine asks every lasting effect whenever it works out a power, and `give` may itself need a power, so
    // while any of these grants is being worked out the others answer nothing. That is exact, because a grant adds
    // mana only and never changes a power, and it keeps the work linear when several such permanents are out.
    game.lasting.push({
      until: (now: G) => !now.here(source),
      boost: (permanent: any) => {
        if (granting.has(game) || !game.here(source)) {
          return undefined;
        }
        granting.add(game);
        try {
          const mana = give(permanent);
          return mana ? { p: 0, t: 0, kws: [], mana } : undefined;
        } finally {
          granting.delete(game);
        }
      },
    });
  };
  const manaWhile = (
    cardDef: CardDef,
    give: (game: G, source: any, permanent: any) => string[][] | false | undefined,
  ) => {
    hooks(cardDef).entering = (game, source) => manaFrom(game, source, permanent => give(game, source, permanent));
  };
  const ANY = ['W', 'U', 'B', 'R', 'G'];
  const big = (game: G, playerIndex: number) =>
    creatures(game, playerIndex).filter((permanent: any) => game.power(permanent) >= 4);
  const greatest = (game: G, playerIndex: number) =>
    Math.max(0, ...creatures(game, playerIndex).map((permanent: any) => game.power(permanent)));
  // One creature deals damage equal to its power to another, which does not deal damage back.
  const bite = (game: G, from: any, onto: any) => {
    if (from && onto) {
      game.damagePerm(onto, game.power(from), game.kws(from), from.ctrl, from);
    }
  };
  const basicToField = (game: G, playerIndex: number, max = 1) =>
    search(
      game,
      playerIndex,
      max === 1 ? 'a basic land card' : `up to ${max} basic land cards`,
      found => !!found.basic && found.types.includes('land'),
      card => game.enter(card, playerIndex, { tapped: true }),
      max,
    );
  const exhaustLine = (cardDef: CardDef, mana: string, mode: (text: string) => Mode) => {
    const line = row(cardDef, 'Exhaust');
    exhaust(cardDef, line, { mana }, mode(after(line)));
  };

  // ------------------------------------------------------------------ black and red, continued

  defineCard("Zuko's Conviction", cardDef => {
    kick(cardDef, '{4}');
    whole(
      cardDef,
      [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
      [
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          if (ctx.kicked) {
            game.enter(card, ctx.ctrl, { tapped: true });
          } else {
            game.players[card.owner].hand.push(card);
          }
        }),
      ],
      1,
    );
  });
  defineCard('Bumi Bash', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        first,
        [battlefield('creature')],
        fn((game, ctx) => game.exec({ op: 'damage', n: game.lands(ctx.ctrl).length, t: 0 }, ctx)),
      ),
      makeMode(
        second,
        [
          pickOf('a land creature or a nonbasic land', (game, permanent) => {
            const found = game.defOf(permanent);
            return game.hasType(permanent, 'land') && (game.isCreature(permanent) || !found.basic);
          }),
        ],
        { op: 'destroy', t: 0 },
      ),
    );
  });
  defineCard('The Cave of Two Lovers', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^II — /),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a Mountain or Cave card',
            found => isType(found, 'Mountain', 'Cave'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
      { chapters: [2] },
    );
    trig(cardDef, 'chapter', makeMode(row(cardDef, /^III — /), [LAND_YOU_CONTROL], EARTH(3)), { chapters: [3] });
  });
  defineCard('Combustion Man', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [battlefield('permanent')],
        fn((game, ctx) => {
          const [source, permanent] = [game.perm(ctx.source) ?? ctx.ev.perm, target(game, ctx)];
          if (!permanent) {
            return;
          }
          const n = game.power(source);
          game.may(
            permanent.ctrl,
            `Have ${cardDef.name} deal ${n} damage to you? If you don't, ${game.label(permanent)} is destroyed.`,
            () => game.damagePlayer(permanent.ctrl, n, game.kws(source), ctx.ctrl, source),
            () => game.destroy(permanent),
          );
        }),
      ),
    ),
  );
  defineCard('Combustion Technique', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['exile instead'] });
          game.damagePerm(permanent, 2 + lessons(game, ctx.ctrl), ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ],
    ),
  );
  defineCard('Crescent Island Temple', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, for each'),
        [],
        fn((game, ctx) => {
          game.createTokens(ctx.ctrl, [{ name: monk, n: count(game, ctx.ctrl, 'Shrine') }]);
        }),
      ),
    );
    shrineEnters(cardDef, makeMode(rest(row(cardDef, 'another Shrine')), [], { op: 'token', n: 1, token: monk }));
  });
  defineCard('Cunning Maneuver', cardDef => lineAnd(cardDef, 'Target creature', CLUE));
  defineCard("Deserter's Disciple", cardDef => {
    const line = row(cardDef, '{T}:');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [
          pickOf(
            'another creature you control with power 2 or less',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl &&
              permanent.id !== source &&
              game.isCreature(permanent) &&
              game.power(permanent) <= 2,
          ),
        ],
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ["can't be blocked"] },
      ),
    );
  });
  defineCard('Fire Nation Attacks', cardDef =>
    spell(cardDef, makeMode(row(cardDef, 'Create'), [], { op: 'token', n: 2, token: soldier() })),
  );
  defineCard('Fire Nation Cadets', cardDef => {
    cardDef.triggers.push(
      fireTrigger(
        row(cardDef, 'firebending'),
        2,
        (game, source, event) => event.perm === source && lessons(game, source.ctrl) > 0,
      ),
    );
  });
  defineCard('Fire Nation Raider', cardDef =>
    whenYou(
      cardDef,
      'etb',
      makeMode(row(cardDef, 'Raid'), [], CLUE),
      (game, source, event) => event.perm === source && attacked(game, source.ctrl),
    ),
  );
  defineCard('Fire Sages', cardDef => fire(cardDef, 1));
  defineCard('Firebending Lesson', cardDef => {
    kick(cardDef, '{4}');
    whole(
      cardDef,
      [battlefield('creature')],
      [fn((game, ctx) => game.exec({ op: 'damage', n: ctx.kicked ? 5 : 2, t: 0 }, ctx))],
      1,
    );
  });
  defineCard('Firebending Student', cardDef =>
    withFirebending(
      cardDef,
      (game: G, permanent: any) => Math.max(0, game.power(permanent)),
      row(cardDef, 'Firebending'),
    ),
  );
  defineCard('How to Start a Riot', cardDef => {
    const mode = scripted(row(cardDef, 'menace'));
    spell(cardDef, {
      text: clean(cardDef).split('\n').join(' '),
      targets: [...mode.targets, { zone: 'player' }],
      effects: [
        ...mode.effects,
        fn((game, ctx) => {
          if (!ctx.targets[1]) {
            return;
          }
          for (const permanent of creatures(game, Number(ctx.targets[1][1]))) {
            eot(permanent, { p: 2 });
          }
        }),
      ],
    });
  });
  defineCard("Iroh's Demonstration", cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            game.damagePerm(permanent, 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
      scripted(second),
    );
  });
  defineCard('Jeong Jeong, the Deserter', cardDef => {
    fire(cardDef, 1);
    exhaustLine(cardDef, '{3}', text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 1, t: 'self' },
        fn((game, ctx) => {
          let done = false;
          game.turnTrigs.push({
            on: 'cast',
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: text.slice(text.indexOf('When you next')),
            test: (event: any) => {
              if (done || event.player !== ctx.ctrl || !event.d.subtypes.includes('Lesson')) {
                return false;
              }
              done = true;
              return true;
            },
            fn: (event: any) => {
              if (game.stack.includes(event.item)) {
                game.copySpell(event.item, ctx.ctrl);
              }
            },
          });
        }),
      ),
    );
  });
  defineCard("Jet's Brainwashing", cardDef => {
    kick(cardDef, '{3}');
    whole(
      cardDef,
      [battlefield('creature')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ["can't block"] });
          if (!ctx.kicked) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'] });
        }),
        CLUE,
      ],
      1,
    );
  });
  defineCard('Avatar Roku', cardDef => {
    fire(cardDef, 4);
    const line = row(cardDef, '{8}');
    ability(
      cardDef,
      line,
      { mana: '{8}' },
      makeMode(after(line), [], { op: 'token', n: 1, token: fireToken('Dragon', 4, ['R'], ['Dragon'], 4, ['flying']) }),
    );
  });
  defineCard('The Legend of Roku // Avatar Roku', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^I — /),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          // ponytail: "your next turn" is two turns on, which is right while nobody takes an extra turn.
          const until = game.turn + (game.active === ctx.ctrl ? 2 : 1);
          for (const card of player.library.splice(0, 3)) {
            player.exile.push(card);
            game.grant(card, { by: ctx.ctrl, zone: 'exile', until });
          }
        }),
      ),
      { chapters: [1] },
    );
    // The compiled chapter II, one mana of any colour, is right as it is.
  });
  defineCard('Mai, Jaded Edge', cardDef =>
    exhaustLine(cardDef, '{3}', text => makeMode(text, [], { op: 'counters', n: 1, t: 'self', kind: 'double strike' })),
  );
  defineCard('Price of Freedom', cardDef =>
    whole(
      cardDef,
      [battlefield('artifact or land an opponent controls')],
      [
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          const { ctrl } = permanent;
          game.destroy(permanent);
          game.may(ctrl, 'Search your library for a basic land card and put it onto the battlefield tapped?', () =>
            basicToField(game, ctrl),
          );
        }),
        { op: 'draw', n: 1 },
      ],
    ),
  );
  defineCard('Ran and Shaw', cardDef => {
    if (!cardDef.keywords.includes('flying')) {
      cardDef.keywords.push('flying');
    }
    fire(cardDef, 2);
    // The intervening "if" is checked again as the trigger resolves (CR 603.4); having cast them cannot change.
    const fed = (game: G, playerIndex: number) =>
      game.players[playerIndex].graveyard.filter((card: any) => isType(def(card.name), 'Dragon', 'Lesson')).length >= 3;
    whenYou(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enter,'),
        [],
        fn((game, ctx) => {
          if (fed(game, ctx.ctrl)) {
            game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl, { nonLegend: true });
          }
        }),
      ),
      (game, source, event) => event.perm === source && !!source.cast && fed(game, source.ctrl),
    );
    const line = row(cardDef, '{3}{R}');
    ability(
      cardDef,
      line,
      { mana: '{3}{R}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, x => sub(game, x, 'Dragon'))) {
            eot(permanent, { p: 2 });
          }
        }),
      ),
    );
  });
  defineCard('Rough Rhino Cavalry', cardDef => {
    fire(cardDef, 2);
    exhaustLine(cardDef, '{8}', text =>
      makeMode(text, [], { op: 'counters', n: 2, t: 'self' }, { op: 'pump', t: 'self', p: 0, tt: 0, kws: ['trample'] }),
    );
  });
  defineCard('Solstice Revelations', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile cards'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          let card: any;
          while (player.library.length) {
            card = player.library.shift();
            player.exile.push(card);
            if (!def(card.name).types.includes('land')) {
              break;
            }
            card = undefined;
          }
          if (!card) {
            return;
          }
          game.event(`${player.name} exiles cards down to ${card.name}.`);
          const toHand = () => game.move(card, 'hand');
          if (def(card.name).mv >= count(game, ctx.ctrl, 'Mountain')) {
            toHand();
          } else {
            game.may(
              ctx.ctrl,
              `Cast ${card.name} without paying its mana cost? If you don't, it goes to your hand.`,
              () => game.castFree(ctx.ctrl, card, { otherwise: toHand }),
              toHand,
            );
          }
        }),
      ),
    ),
  );
  defineCard('Twin Blades', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const [source, permanent] = [game.perm(ctx.source), target(game, ctx)];
          if (!permanent) {
            return;
          }
          if (source) {
            game.attach(source, permanent, true);
            game.event(`${game.label(source)} is attached to ${game.label(permanent)}.`);
          }
          eot(permanent, { kws: ['double strike'] });
        }),
      ),
    ),
  );
  defineCard('War Balloon', cardDef => {
    vehicle(cardDef);
    const line = row(cardDef, '{1}:');
    ability(
      cardDef,
      line,
      { mana: '{1}' },
      makeMode(after(line), [], { op: 'counters', n: 1, t: 'self', kind: 'fire' }),
    );
    creatureWhile(cardDef, (_game, permanent) => (permanent.counters.fire ?? 0) >= 3);
  });
  defineCard('Wartime Protestors', cardDef =>
    allyEnters(
      cardDef,
      makeMode(
        row(cardDef, 'another Ally'),
        [],
        fn((game, ctx) => {
          if (!game.here(ctx.ev.perm)) {
            return;
          }
          game.putCounters(ctx.ev.perm, '+1/+1', 1);
          eot(ctx.ev.perm, { kws: ['haste'] });
        }),
      ),
    ),
  );
  defineCard('Zuko, Exiled Prince', cardDef => fire(cardDef, 3));

  // ------------------------------------------------------------------ green

  defineCard('Allies at Last', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => count(game, playerIndex, 'Ally');
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Up to two'),
        [
          ...apart([
            battlefield('creature you control', { optional: true }),
            battlefield('creature you control', { optional: true }),
          ]),
          battlefield('creature an opponent controls'),
        ],
        fn((game, ctx) => {
          const onto = game.perm(ctx.targets[2]);
          const from = [...new Set(ctx.targets.slice(0, 2).filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
          for (const permanent of from) {
            bite(game, permanent, onto);
          }
        }),
      ),
    );
  });
  defineCard('Avatar Destiny', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent.id !== source.attached) {
        return undefined;
      }
      const n = game.players[source.ctrl].graveyard.filter((card: any) =>
        def(card.name).types.includes('creature'),
      ).length;
      return { p: n, t: n };
    });
    // The added creature type goes through the types hook, which is where the engine looks for changes of type.
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent.id === source.attached ? { add: ['Avatar'] } : undefined;
    whenYou(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const milled = millCards(game, ctx.ctrl, ctx.ev.lastPower ?? 0);
          const aura = game.players
            .flatMap((player: any) => player.graveyard)
            .find((card: any) => card.id === ctx.ev.aura);
          if (aura) {
            game.move(aura, 'hand');
          }
          game.pickCards(
            ctx.ctrl,
            'You may put a creature card milled this way onto the battlefield.',
            milled.filter((card: any) => def(card.name).types.includes('creature') && game.gyCard(card.id)),
            0,
            1,
            ([card]: any[]) => card && game.take(card) && game.enter(card, ctx.ctrl),
          );
        }),
      ),
      (game, source, event) => {
        if (source.attached !== event.perm.id) {
          return false;
        }
        // The creature's power as it last was, with this Aura still on it, for when the ability resolves. The
        // creature's own card is in the graveyard by now and was not there while the creature was alive, unless it is
        // not a creature card (an earthbent land), which the Aura never counted.
        const own =
          game.players[source.ctrl].graveyard.includes(event.perm.card) &&
          def(event.perm.card.name).types.includes('creature')
            ? 1
            : 0;
        Object.assign(event, { lastPower: Math.max(0, game.power(event.perm) - own), aura: source.card.id });
        return true;
      },
    );
  });
  defineCard('Badgermole', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [LAND_YOU_CONTROL], EARTH(2)));
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        permanent.counters['+1/+1'] > 0 && { kws: ['trample'] },
    );
  });
  defineCard('The Boulder, Ready to Rumble', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [LAND_YOU_CONTROL],
        fn((game, ctx) => game.exec(EARTH(big(game, ctx.ctrl).length), ctx)),
      ),
    ),
  );
  defineCard('Bumi, King of Three Trials', cardDef => {
    const [first, second, third] = bullets(cardDef);
    const picks: Mode[] = [
      makeMode(first, [], { op: 'counters', n: 3, t: 'self' }),
      makeMode(
        second,
        [{ zone: 'player' }],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            scry(game, Number(ctx.targets[0][1]), 3);
          }
        }),
      ),
      makeMode(third, [LAND_YOU_CONTROL], EARTH(3)),
    ];
    // Every way to choose some of the three, each allowed while it has no more parts than there are Lessons.
    const modes: Mode[] = [makeMode('Choose none of them.', [])];
    for (let mask = 1; mask < 8; mask += 1) {
      const chosen = picks.filter((_mode, i) => Math.floor(mask / 2 ** i) % 2 === 1);
      modes.push({
        ...chosen.reduce((sum, mode) => both(sum, mode)),
        ok: (game: G, _self: any, ctrl: number) => chosen.length <= lessons(game, ctrl),
      });
    }
    trig(cardDef, 'etb', modes);
  });
  defineCard('Cycle of Renewal', cardDef =>
    whole(
      cardDef,
      [],
      [{ op: 'sacrifice', filter: filterOf('land') }, fn((game, ctx) => basicToField(game, ctx.ctrl, 2))],
    ),
  );
  defineCard('Diligent Zookeeper', cardDef => {
    // ponytail: a creature's subtypes that are artifact or land types are left out by name; a card with another
    // kind of noncreature subtype (an enchantment creature with one) would need the full type lists.
    const other = [
      ...ARTIFACT_TYPES,
      'Plains',
      'Island',
      'Swamp',
      'Mountain',
      'Forest',
      'Cave',
      'Desert',
      'Gate',
      'Town',
    ];
    boost(cardDef, (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl || !game.isCreature(permanent) || sub(game, permanent, 'Human')) {
        return undefined;
      }
      const n = Math.min(10, new Set(game.subtypes(permanent).filter((type: string) => !other.includes(type))).size);
      return { p: n, t: n };
    });
  });
  defineCard('The Earth King', cardDef =>
    whenYou(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => basicToField(game, ctx.ctrl, ctx.ev.bigOnes ?? 0)),
      ),
      (game, source, event) => {
        if (event.player !== source.ctrl) {
          return false;
        }
        const n = (game.combat?.attackers ?? [])
          .map((attack: any) => game.perm(attack.id))
          .filter((attacker: any) => attacker?.ctrl === source.ctrl && game.power(attacker) >= 4).length;
        Object.assign(event, { bigOnes: n });
        return n > 0;
      },
    ),
  );
  defineCard('Earth Kingdom General', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [LAND_YOU_CONTROL], EARTH(2)));
    const line = row(cardDef, 'Whenever');
    whenYou(
      cardDef,
      'countersPut',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          // Gone before this resolves, it still offers the life; a General that returns is a new object.
          const source = game.perm(ctx.source);
          if (source?.used.general === game.turn) {
            return;
          }
          game.may(ctx.ctrl, `${cardDef.name}: gain ${ctx.ev.n} life? You can do this only once each turn.`, () => {
            if (source) {
              source.used.general = game.turn;
            }
            game.life(ctx.ctrl, ctx.ev.n);
          });
        }),
      ),
      (game, source, event) =>
        event.kind === '+1/+1' &&
        event.n > 0 &&
        event.by === source.ctrl &&
        game.isCreature(event.perm) &&
        source.used.general !== game.turn,
    );
  });
  defineCard('Earth Rumble', cardDef => {
    const text = clean(cardDef);
    const fight = makeMode(
      text.slice(text.indexOf('When you do')),
      [battlefield('creature you control', { optional: true }), battlefield('creature an opponent controls')],
      fn((game, ctx) => {
        const [mineOne, theirs] = [game.perm(ctx.targets[0]), game.perm(ctx.targets[1])];
        if (!mineOne || !theirs) {
          return;
        }
        bite(game, mineOne, theirs);
        bite(game, theirs, mineOne);
      }),
    );
    whole(cardDef, [LAND_YOU_CONTROL], [EARTH(2), fn((game, ctx) => reflex(game, ctx, fight))]);
  });
  defineCard('Earthbender Ascension', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [LAND_YOU_CONTROL],
        EARTH(2),
        fn((game, ctx) => basicToField(game, ctx.ctrl)),
      ),
    );
    const line = row(cardDef, 'quest counter');
    const then = makeMode(
      line.slice(line.indexOf('When you do')),
      [battlefield('creature you control')],
      fn((game, ctx) => {
        // CR 603.4: the "if" is checked again as it resolves, of the permanent as it last existed if it has left.
        if (((game.perm(ctx.source) ?? game.lki(ctx.source))?.counters.quest ?? 0) < 4) {
          return;
        }
        game.exec({ op: 'counters', n: 1, t: 0 }, ctx);
        game.exec({ op: 'pump', t: 0, p: 0, tt: 0, kws: ['trample'] }, ctx);
      }),
    );
    trig(
      cardDef,
      'landfall',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            game.putCounters(source, 'quest', 1);
          }
          if (((source ?? game.lki(ctx.source))?.counters.quest ?? 0) >= 4) {
            reflex(game, ctx, then);
          }
        }),
      ),
    );
  });
  defineCard('Earthbending Lesson', cardDef => whole(cardDef, [LAND_YOU_CONTROL], [EARTH(4)]));
  defineCard('Earthen Ally', cardDef => {
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return undefined;
      }
      const colors = new Set(
        mine(game, source.ctrl, x => sub(game, x, 'Ally')).flatMap((x: any) => game.defOf(x).colors),
      );
      return { p: colors.size };
    });
    const line = row(cardDef, '{2}{W}{U}{B}{R}{G}');
    ability(cardDef, line, { mana: '{2}{W}{U}{B}{R}{G}' }, makeMode(after(line), [LAND_YOU_CONTROL], EARTH(5)));
  });
  defineCard('Elemental Teachings', cardDef =>
    whole(
      cardDef,
      [],
      [
        fn((game, ctx) => {
          const found: any[] = [];
          searchRevealed(
            game,
            ctx.ctrl,
            'up to four land cards with different names',
            x => x.types.includes('land'),
            card => found.push(card),
            4,
            () => {
              const player = game.players[ctx.ctrl];
              // Cards named the same as an earlier choice go back into the library.
              const kept = found.filter((card, i) => found.findIndex(other => other.name === card.name) === i);
              player.library.push(...found.filter(card => !kept.includes(card)));
              game.shuffle(player.library);
              const give = Math.min(2, kept.length);
              game.pickCards(
                1 - ctx.ctrl,
                `${player.name} reveals ${names(kept)}. Choose ${give} to put into their graveyard; the rest enter tapped.`,
                kept,
                give,
                give,
                (chosen: any[]) => {
                  for (const card of chosen) {
                    game.bury(card);
                  }
                  const stay = kept.filter(card => !chosen.includes(card));
                  game.enterAll(stay.map(card => ({ card, ctrl: ctx.ctrl, tapped: true })));
                },
              );
            },
          );
        }),
      ],
    ),
  );
  defineCard('Foggy Swamp Vinebender', cardDef => {
    const line = row(cardDef, 'Waterbend');
    ability(
      cardDef,
      line,
      { extra: waterbendCost(5) },
      makeMode(after(line).replace(/ Activate only during your turn\.$/, ''), [], { op: 'counters', n: 1, t: 'self' }),
      { only: yourTurn },
    );
  });
  defineCard('Great Divide Guide', cardDef =>
    manaWhile(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && (game.hasType(permanent, 'land') || sub(game, permanent, 'Ally')) && [ANY],
    ),
  );
  defineCard('Haru, Hidden Talent', cardDef =>
    allyEnters(cardDef, makeMode(row(cardDef, 'another Ally'), [LAND_YOU_CONTROL], EARTH(1))),
  );
  defineCard('Invasion Tactics', cardDef =>
    whenYou(
      cardDef,
      'combatDamage',
      makeMode(row(cardDef, 'combat damage'), [], { op: 'draw', n: 1 }),
      (game, source, event) => {
        // Creatures that deal their damage together count once, so each damage step is remembered.
        const key = `${game.turn}:${game.combatBatch}`;
        if (event.perm?.ctrl !== source.ctrl || !sub(game, event.perm, 'Ally') || source.used.tactics === key) {
          return false;
        }
        Object.assign(source.used, { tactics: key });
        return true;
      },
    ),
  );
  defineCard('Kyoshi Island Plaza', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, search'),
        [],
        fn((game, ctx) => basicToField(game, ctx.ctrl, count(game, ctx.ctrl, 'Shrine'))),
      ),
    );
    shrineEnters(
      cardDef,
      makeMode(
        rest(row(cardDef, 'another Shrine')),
        [],
        fn((game, ctx) => basicToField(game, ctx.ctrl)),
      ),
    );
  });
  defineCard('Leaves from the Vine', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^II — /),
        apart([
          battlefield('creature you control', { optional: true }),
          battlefield('creature you control', { optional: true }),
        ]),
        fn((game, ctx) => {
          for (const permanent of targeted(game, ctx)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
      { chapters: [2] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^III — /),
        [],
        fn((game, ctx) => {
          const has = game.players[ctx.ctrl].graveyard.some((card: any) =>
            isType(def(card.name), 'creature', 'Lesson'),
          );
          if (has) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      { chapters: [3] },
    );
  });
  defineCard('Avatar Kyoshi', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.hasType(permanent, 'land') && { kws: ['trample', 'hexproof'] },
    );
    // One mana ability per colour, so that all of the mana from one tap is a single colour.
    hooks(cardDef).entering = (game, source) => {
      for (const color of ANY) {
        manaFrom(
          game,
          source,
          permanent => permanent === source && Array.from({ length: greatest(game, source.ctrl) }, () => [color]),
        );
      }
    };
  });
  defineCard('The Legend of Kyoshi // Avatar Kyoshi', cardDef => {
    // The compiled chapter I gives way to the one below, so the chapter does not trigger twice.
    cardDef.triggers = cardDef.triggers.filter(trigger => !trigger.chapters?.includes(1));
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^I — /),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, greatest(game, ctx.ctrl))),
      ),
      { chapters: [1] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^II — /),
        [LAND_YOU_CONTROL],
        fn((game, ctx) => {
          const land = target(game, ctx);
          if (!land) {
            return;
          }
          game.exec(EARTH(game.players[ctx.ctrl].hand.length), ctx);
          land.perma = [...(land.perma ?? []), { p: 0, t: 0, kws: [], add: ['Island'] }];
          // An Island taps for blue.
          manaFrom(game, land, permanent => permanent === land && [['U']]);
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Ostrich-Horse', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const milled = millCards(game, ctx.ctrl, 3);
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from among the milled cards into your hand. If you take none, this creature gets a +1/+1 counter.',
            milled.filter((card: any) => def(card.name).types.includes('land')),
            0,
            1,
            ([card]: any[]) => {
              const source = game.perm(ctx.source);
              if (card) {
                game.move(card, 'hand');
              } else if (source) {
                game.putCounters(source, '+1/+1', 1);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Raucous Audience', cardDef => {
    cardDef.mana = [];
    manaWhile(cardDef, (game, source, permanent) => {
      if (permanent !== source) {
        return undefined;
      }
      return big(game, source.ctrl).length ? [['G'], ['G']] : [['G']];
    });
  });
  defineCard('Rebellious Captives', cardDef =>
    exhaustLine(cardDef, '{6}', text =>
      makeMode(text, [LAND_YOU_CONTROL], { op: 'counters', n: 2, t: 'self' }, EARTH(2)),
    ),
  );
  defineCard('Rockalanche', cardDef =>
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Earthbend X'),
        [LAND_YOU_CONTROL],
        fn((game, ctx) => game.exec(EARTH(count(game, ctx.ctrl, 'Forest')), ctx)),
      ),
    ),
  );
  defineCard('Rocky Rebuke', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      [fn((game, ctx) => bite(game, game.perm(ctx.targets[0]), game.perm(ctx.targets[1])))],
    ),
  );
  defineCard('Seismic Sense', cardDef =>
    whole(
      cardDef,
      [],
      [fn((game, ctx) => dig(game, ctx.ctrl, game.lands(ctx.ctrl).length, found => isType(found, 'creature', 'land')))],
    ),
  );
  defineCard('Sparring Dummy', cardDef => {
    const line = row(cardDef, '{T}:');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const [card] = millCards(game, ctx.ctrl, 1);
          if (!card) {
            return;
          }
          const found = def(card.name);
          if (found.subtypes.includes('Lesson')) {
            game.life(ctx.ctrl, 2);
          }
          if (found.types.includes('land')) {
            game.may(
              ctx.ctrl,
              `Put ${card.name} into your hand?`,
              () => game.gyCard(card.id) && game.move(card, 'hand'),
            );
          }
        }),
      ),
    );
  });
  defineCard('Toph, the Blind Bandit', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [LAND_YOU_CONTROL], EARTH(2)));
    hooks(cardDef).base = (game, permanent) => [
      game.lands(permanent.ctrl).reduce((sum: number, land: any) => sum + (land.counters['+1/+1'] ?? 0), 0),
      cardDef.toughness ?? 0,
    ];
  });
  defineCard('True Ancestry', cardDef => lineAnd(cardDef, 'Return up to one', CLUE));
  defineCard('Turtle-Duck', cardDef => {
    const line = row(cardDef, '{3}:');
    ability(
      cardDef,
      line,
      { mana: '{3}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          // Only the base power changes, so the base toughness is restated as it is now, which an earlier effect
          // that set it may have changed.
          if (source) {
            eot(source, { base: [4, game.basePT(source)[1]], kws: ['trample'] });
          }
        }),
      ),
    );
  });
  defineCard('Walltop Sentries', cardDef =>
    whenYou(
      cardDef,
      'dies',
      // CR 603.4: the "if" is checked again as the trigger resolves.
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          if (lessons(game, ctx.ctrl) > 0) {
            game.life(ctx.ctrl, 2);
          }
        }),
      ),
      (game, source, event) => event.perm === source && lessons(game, source.ctrl) > 0,
    ),
  );

  // ------------------------------------------------------------------ multicolour

  // The creature types among a permanent's subtypes.
  // ponytail: artifact and land types are left out by name; a creature with some other noncreature subtype would
  // need the full type lists.
  const NOT_CREATURE_TYPES = [
    ...ARTIFACT_TYPES,
    'Plains',
    'Island',
    'Swamp',
    'Mountain',
    'Forest',
    'Cave',
    'Desert',
    'Gate',
    'Town',
  ];
  const creatureTypes = (game: G, permanent: any): string[] =>
    game.subtypes(permanent).filter((type: string) => !NOT_CREATURE_TYPES.includes(type));
  const upToTwoCounters = (text: string, what: string) =>
    makeMode(
      text,
      apart([battlefield(what, { optional: true }), battlefield(what, { optional: true })]),
      fn((game, ctx) => {
        for (const permanent of targeted(game, ctx)) {
          game.putCounters(permanent, '+1/+1', 1);
        }
      }),
    );
  const others = (cardDef: CardDef, type: string, apply: Partial<{ p: number; t: number; kws: string[] }>) =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, type) && apply,
    );
  // "This land enters tapped unless you control a basic land."
  const tappedWithoutBasic = (cardDef: CardDef) => {
    hooks(cardDef).entering = (game, permanent) => {
      const basic = game.lands(permanent.ctrl).some((land: any) => land !== permanent && game.defOf(land).basic);
      if (!basic && !game.has(permanent.ctrl, 'landsUntapped')) {
        Object.assign(permanent, { tapped: true });
      }
    };
  };

  defineCard('Aang, Destined Savior', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.hasType(permanent, 'land') && { kws: ['vigilance'] },
    );
    whenYou(
      cardDef,
      'combat',
      makeMode(row(cardDef, 'beginning of combat'), [LAND_YOU_CONTROL], EARTH(2)),
      (_game, source, event) => event.player === source.ctrl,
    );
  });
  defineCard('Aang, at the Crossroads // Aang, Destined Savior', cardDef => {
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
            found => found.types.includes('creature') && found.mv <= 4,
            card => game.enter(card, ctx.ctrl),
          ),
        ),
      ),
    );
    // The delayed trigger is kept as a mark on this permanent, which the next upkeep's trigger reads.
    whenYou(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves'),
        [],
        fn(() => {}),
      ),
      (game, source, event) => {
        if (event.perm !== source && event.perm.ctrl === source.ctrl && game.isCreature(event.perm)) {
          Object.assign(source.used, { crossroads: true });
        }
        return false;
      },
    );
    whenYou(
      cardDef,
      'eachUpkeep',
      makeMode(
        row(cardDef, 'leaves'),
        [],
        fn((game, ctx) => game.exec({ op: 'transform', t: 'self' }, ctx)),
      ),
      (_game, source) => {
        if (!source.used.crossroads) {
          return false;
        }
        Object.assign(source.used, { crossroads: false });
        return true;
      },
    );
  });
  defineCard("Aang and La, Ocean's Fury", cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attack'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.tapped) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard("Aang, Swift Savior // Aang and La, Ocean's Fury", cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          {
            zone: 'bf',
            desc: 'another creature or a spell',
            optional: true,
            pick: (game: G, _ctrl: number, source?: string) => [
              ...game.battlefield
                .filter((permanent: any) => permanent.id !== source && game.isCreature(permanent))
                .map((permanent: any) => permanent.id),
              ...game.stack.filter((item: any) => item.kind === 'spell').map((item: any) => item.id),
            ],
          },
        ],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0] && entry.kind === 'spell');
          if (permanent) {
            airbendPerm(game, permanent, ctx.ctrl);
          } else if (item) {
            airbendSpell(game, item, ctx.ctrl);
          }
        }),
      ),
    );
    bend(cardDef, 8, text =>
      makeMode(
        text,
        [],
        fn((game, ctx) => game.exec({ op: 'transform', t: 'self' }, ctx)),
      ),
    );
  });
  defineCard('Air Nomad Legacy', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], CLUE));
    // Asking for a creature's keywords asks every static effect again, this one included, so the question this
    // effect asks is answered without it.
    let busy = false;
    boost(cardDef, (game, source, permanent) => {
      if (busy || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      busy = true;
      try {
        return game.kws(permanent).has('flying') && { p: 1, t: 1 };
      } finally {
        busy = false;
      }
    });
  });
  defineCard("Beifong's Bounty Hunters", cardDef =>
    whenYou(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef),
        [LAND_YOU_CONTROL],
        fn((game, ctx) => game.exec(EARTH(ctx.ev.lastPower ?? 0), ctx)),
      ),
      (game, source, event) => {
        if (event.perm.ctrl !== source.ctrl || game.hasType(event.perm, 'land')) {
          return false;
        }
        Object.assign(event, { lastPower: Math.max(0, game.power(event.perm)) });
        return true;
      },
    ),
  );
  defineCard('Bitter Work', cardDef => {
    whenYou(
      cardDef,
      'attackAny',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'draw', n: 1 }),
      (game, source, event) =>
        event.player === source.ctrl &&
        !!game.combat?.attackers.some((attack: any) => {
          const attacker = game.perm(attack.id);
          // An attack with no planeswalker or battle named is an attack on the player.
          return attacker?.ctrl === source.ctrl && game.power(attacker) >= 4 && !attack.to;
        }),
    );
    const line = row(cardDef, 'Exhaust');
    exhaust(
      cardDef,
      line,
      { mana: '{4}' },
      makeMode(after(line).replace(/ Activate only during your turn\.$/, ''), [LAND_YOU_CONTROL], EARTH(4)),
      { only: yourTurn },
    );
  });
  defineCard('Cruel Administrator', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (attacked(game, permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    };
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, soldier());
        }),
      ),
    );
  });
  defineCard('Dai Li Agents', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [LAND_YOU_CONTROL, LAND_YOU_CONTROL], EARTH(1), EARTH(1, 1)));
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          const n = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.counters['+1/+1'] > 0).length;
          game.life(1 - ctx.ctrl, -n);
          game.life(ctx.ctrl, n);
        }),
      ),
    );
  });
  defineCard('Dragonfly Swarm', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      game.players[permanent.ctrl].graveyard.filter((card: any) => !isType(def(card.name), 'creature', 'land')).length,
      cardDef.toughness ?? 0,
    ];
    whenYou(
      cardDef,
      'dies',
      // CR 603.4: the "if" is checked again as the trigger resolves.
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          if (lessons(game, ctx.ctrl) > 0) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      (game, source, event) => event.perm === source && lessons(game, source.ctrl) > 0,
    );
  });
  defineCard('Earth Kingdom Soldier', cardDef =>
    trig(cardDef, 'etb', upToTwoCounters(row(cardDef, 'enters'), 'creature you control')),
  );
  defineCard("Earth King's Lieutenant", cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, put'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.id !== ctx.source && sub(game, permanent, 'Ally')) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    );
    allyEnters(cardDef, makeMode(row(cardDef, 'another Ally'), [], { op: 'counters', n: 1, t: 'self' }));
  });
  defineCard('Earth Rumble Wrestlers', cardDef =>
    self(
      cardDef,
      (game, source) =>
        (game.players[source.ctrl].stats.landEntered > 0 ||
          game.lands(source.ctrl).some((land: any) => game.isCreature(land))) && { p: 1, kws: ['trample'] },
    ),
  );
  defineCard('Earth Village Ruffians', cardDef =>
    trig(cardDef, 'dies', makeMode(row(cardDef, 'dies'), [LAND_YOU_CONTROL], EARTH(2))),
  );
  defineCard("Sozin's Comet", cardDef => {
    withForetell(cardDef, row(cardDef, 'Foretell').match(/Foretell ((?:\{[^}]+\})+)/)![1]);
    const n = +row(cardDef, 'firebending').match(/firebending (\d+)/)![1];
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'firebending'),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield) {
            if (permanent.ctrl === ctx.ctrl && game.isCreature(permanent)) {
              grantFirebending(game, permanent, n, ctx.name);
            }
          }
        }),
      ),
    );
  });
  defineCard('Azula, Cunning Usurper', cardDef => {
    fire(cardDef, 2);
    // The opponent exiles a nontoken creature they control, then a nonland card from their graveyard; Azula keeps
    // both as the cards exiled with it.
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const opponent = Number(ctx.targets[0][1]);
          const source = game.perm(ctx.source);
          // As the object each card is in exile (CR 400.7): one that leaves exile is no longer exiled with Azula.
          const keep = (card: any) => {
            const ref = game.ref(card);
            if (source && ref?.zone === 'exile') {
              (source.heldRefs ??= []).push(ref);
            }
          };
          const theirs = game.battlefield.filter(
            (permanent: any) => permanent.ctrl === opponent && !permanent.token && game.isCreature(permanent),
          );
          game.pickPerms(opponent, 'Exile a nontoken creature you control.', theirs, 1, 1, ([chosen]: any[]) => {
            if (chosen) {
              const { card } = chosen;
              game.leave(chosen, 'exile');
              keep(card);
            }
            const { graveyard } = game.players[opponent];
            const nonland = graveyard.filter((card: any) => !def(card.name).types.includes('land'));
            game.pickCards(opponent, 'Exile a nonland card from your graveyard.', nonland, 1, 1, ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              keep(card);
            });
          });
        }),
      ),
    );
    // During its controller's turn: those cards, as though they had flash, with mana of any type.
    hooks(cardDef).permit = (game, source, playerIndex) =>
      game.active === playerIndex
        ? (source.heldRefs ?? []).flatMap((ref: any) =>
            game.same(ref)
              ? [{ c: ref.card, zone: game.players[ref.card.owner].exile, spellOnly: true, any: true, flash: true }]
              : [],
          )
        : [];
  });
  defineCard('Fire Lord Azula', cardDef => {
    fire(cardDef, 2);
    whenYou(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          if (game.stack.includes(ctx.ev.item)) {
            game.copySpell(ctx.ev.item, ctx.ctrl);
          }
        }),
      ),
      (game, source, event) =>
        event.player === source.ctrl && !!game.combat?.attackers.some((attack: any) => attack.id === source.id),
    );
  });
  defineCard('Guru Pathik', cardDef => {
    const wanted = (found: CardDef) => isType(found, 'Lesson', 'Saga', 'Shrine');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 5, wanted)),
      ),
    );
    whenYou(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [
          pickOf(
            'another creature you control',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl && permanent.id !== source && game.isCreature(permanent),
          ),
        ],
        { op: 'counters', n: 1, t: 0 },
      ),
      (_game, source, event) => event.player === source.ctrl && wanted(event.d),
    );
  });
  defineCard('Hei Bai, Spirit of Balance', cardDef => {
    const mode = makeMode(
      row(cardDef, 'enters or attacks'),
      [],
      fn((game, ctx) =>
        game.pickPerms(
          ctx.ctrl,
          'You may sacrifice another creature or artifact to put two +1/+1 counters on this creature.',
          mine(
            game,
            ctx.ctrl,
            x => x.id !== ctx.source && (game.isCreature(x) || game.hasType(x, 'artifact')) && game.canSacrifice(x),
          ),
          0,
          1,
          ([paid]: any[]) => {
            if (!paid || !game.sacrifice(paid)) {
              return;
            }
            const source = game.perm(ctx.source);
            if (source) {
              game.putCounters(source, '+1/+1', 2);
            }
          },
        ),
      ),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
    whenYou(
      cardDef,
      'leaves',
      makeMode(
        row(cardDef, 'leaves'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (!permanent) {
            return;
          }
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters)) {
            if (Number(n) > 0) {
              game.putCounters(permanent, kind, n);
            }
          }
        }),
      ),
      (_game, source, event) => event.perm === source,
    );
  });
  defineCard('Iroh, Grand Lotus', cardDef => {
    fire(cardDef, 2);
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      if (game.active !== playerIndex) {
        return [];
      }
      const { graveyard } = game.players[playerIndex];
      return graveyard
        .filter((card: any) => isType(def(card.name), 'instant', 'sorcery'))
        .map((card: any) => {
          const found = def(card.name);
          const cost = found.subtypes.includes('Lesson') ? parseCost('{1}') : found.cost;
          return { c: card, zone: graveyard, cost, exile: true, spellOnly: true };
        });
    };
  });
  defineCard('Iroh, Tea Master', cardDef => {
    const line = row(cardDef, 'beginning of combat');
    const then = makeMode(
      line.slice(line.indexOf('When you do')),
      [],
      fn((game, ctx) => {
        const n = mine(game, 1 - ctx.ctrl, permanent => permanent.card.owner === ctx.ctrl).length;
        token(game, ctx.ctrl, ally, { afterEntering: (made: any) => game.putCounters(made, '+1/+1', n) });
      }),
    );
    whenYou(
      cardDef,
      'combat',
      makeMode(
        line,
        [OPP, battlefield('permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[1]);
          if (!ctx.targets[0] || !permanent) {
            return;
          }
          game.may(ctx.ctrl, `Have your opponent gain control of ${game.label(permanent)}?`, () => {
            if (!game.here(permanent)) {
              return;
            }
            game.gainControl(permanent, 1 - ctx.ctrl);
            reflex(game, ctx, then);
          });
        }),
      ),
      (_game, source, event) => event.player === source.ctrl,
    );
  });
  defineCard('Jet, Freedom Fighter', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => game.exec({ op: 'damage', n: creatures(game, ctx.ctrl).length, t: 0 }, ctx)),
      ),
    );
    trig(cardDef, 'dies', upToTwoCounters(row(cardDef, 'dies'), 'creature'));
  });
  defineCard('Katara, the Fearless', cardDef => {
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && sub(game, permanent, 'Ally') ? 1 : 0;
  });
  defineCard("Katara, Water Tribe's Hope", cardDef => {
    const line = row(cardDef, 'Waterbend');
    ability(
      cardDef,
      line,
      { extra: waterbendX(1) },
      makeMode(
        after(line).replace(/ Activate only during your turn\.$/, ''),
        [],
        fn((game, ctx) => {
          const n = ctx.paid?.x ?? 0;
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { base: [n, n] });
          }
        }),
      ),
      { only: yourTurn },
    );
  });
  defineCard('Long Feng, Grand Secretariat', cardDef =>
    whenYou(
      cardDef,
      'leaves',
      makeMode(row(cardDef), [battlefield('creature you control')], { op: 'counters', n: 1, t: 0 }),
      (game, source, event) =>
        event.to === 'graveyard' &&
        event.perm !== source &&
        event.perm.ctrl === source.ctrl &&
        (game.isCreature(event.perm) || game.hasType(event.perm, 'land')),
    ),
  );
  defineCard('Messenger Hawk', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], CLUE));
    self(cardDef, (game, source) => drewTwo(game, source.ctrl) && { p: 2 });
  });
  defineCard('Professor Zei, Anthropologist', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{1}', tap: true, sac: true },
      makeMode(
        after(line).replace(/ Activate only during your turn\.$/, ''),
        [graveyardTarget('an instant or sorcery card in your graveyard', found => isType(found, 'instant', 'sorcery'))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      ),
      { only: yourTurn },
    );
  });
  defineCard('Sokka, Bold Boomeranger', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) =>
          game.pickCards(ctx.ctrl, 'Discard up to two cards.', game.players[ctx.ctrl].hand, 0, 2, (cards: any[]) => {
            game.discardCards(ctx.ctrl, cards);
            game.draw(ctx.ctrl, cards.length);
          }),
        ),
      ),
    );
    whenYou(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'counters', n: 1, t: 'self' }),
      (_game, source, event) => event.player === source.ctrl && isType(event.d, 'artifact', 'Lesson'),
    );
  });
  defineCard('Sokka, Lateral Strategist', cardDef =>
    whenYou(
      cardDef,
      'attacks',
      makeMode(row(cardDef, 'attack'), [], { op: 'draw', n: 1 }),
      (game, source, event) => event.perm === source && (game.combat?.attackers.length ?? 0) > 1,
    ),
  );
  defineCard('Sokka, Tenacious Tactician', cardDef => {
    others(cardDef, 'Ally', { kws: ['menace', 'prowess'] });
    // The keyword alone does nothing: the prowess the other Allies have is a triggered ability of each of them.
    const prowess = namedToken('"Prowess"', {
      triggers: [{ on: 'castNoncreature', modes: [scripted('~ gets +1/+1 until end of turn.')] }],
    });
    hooks(cardDef).abilitiesOf = (game, source, permanent) =>
      permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Ally')
        ? { names: [prowess], triggered: true }
        : undefined;
  });
  defineCard('Suki, Kyoshi Warrior', cardDef => {
    hooks(cardDef).base = (game, permanent) => [creatures(game, permanent.ctrl).length, cardDef.toughness ?? 0];
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, ally, {
            tapped: true,
            afterEntering: (made: any) => game.combat?.attackers.push({ id: made.id, blockers: [], blocked: false }),
          });
        }),
      ),
    );
  });
  defineCard('Sun Warriors', cardDef =>
    withFirebending(
      cardDef,
      (game: G, permanent: any) => creatures(game, permanent.ctrl).length,
      row(cardDef, 'Firebending'),
    ),
  );
  defineCard('Toph, Hardheaded Teacher', cardDef => {
    // The card to return is a target, chosen as the trigger goes on the stack and so before anything is discarded
    // (CR 603.3d); the compiler's reading chose it after the discard.
    cardDef.triggers = cardDef.triggers.filter(trigger => trigger.on !== 'etb');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [graveyardTarget('an instant or sorcery card in your graveyard', found => isType(found, 'instant', 'sorcery'))],
        fn((game, ctx) =>
          game.pickCards(ctx.ctrl, 'You may discard a card.', game.players[ctx.ctrl].hand, 0, 1, ([card]: any[]) => {
            if (!card) {
              return;
            }
            game.discardCards(ctx.ctrl, [card]);
            const back = game.gyCard(ctx.targets[0]);
            if (back) {
              game.move(back, 'hand');
            }
          }),
        ),
      ),
    );
    whenYou(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [LAND_YOU_CONTROL],
        EARTH(1),
        fn((game, ctx) => {
          const land = target(game, ctx);
          if (land && ctx.ev.d.subtypes.includes('Lesson')) {
            game.putCounters(land, '+1/+1', 1);
          }
        }),
      ),
      (_game, source, event) => event.player === source.ctrl,
    );
  });
  defineCard('Uncle Iroh', cardDef => {
    fire(cardDef, 1);
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.subtypes.includes('Lesson') ? -1 : 0;
  });
  defineCard('Vindictive Warden', cardDef => fire(cardDef, 1));
  defineCard('White Lotus Reinforcements', cardDef => others(cardDef, 'Ally', { p: 1, t: 1 }));
  defineCard('Zuko, Conflicted', cardDef => {
    const [first, second, third, fourth] = bullets(cardDef);
    const once = (i: number, text: string, ...effects: Effect[]): Mode => ({
      ...makeMode(
        text,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) {
            Object.assign(source.used, { [`zuko${i}`]: true });
          }
          game.life(ctx.ctrl, -2);
        }),
        ...effects,
      ),
      ok: (_game: G, source: any) => !source.used[`zuko${i}`],
    });
    whenYou(
      cardDef,
      'main1',
      [
        once(0, first, { op: 'draw', n: 1 }),
        once(1, second, { op: 'counters', n: 1, t: 'self' }),
        once(2, third, { op: 'mana', out: [['R']] }),
        once(
          3,
          fourth,
          fn((game, ctx) => {
            const source = game.perm(ctx.source);
            if (!source) {
              return;
            }
            const { card, token: wasToken } = source;
            game.leave(source, 'exile');
            if (!wasToken && game.players[card.owner].exile.includes(card) && game.take(card)) {
              game.enter(card, 1 - ctx.ctrl);
            }
          }),
        ),
      ],
      (_game, source, event) => event.player === source.ctrl,
    );
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Fire Nation Warship', cardDef => {
    vehicle(cardDef);
    trig(cardDef, 'dies', makeMode(row(cardDef, 'dies'), [], CLUE));
  });
  defineCard('Kyoshi Battle Fan', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, ally, {
            afterEntering: (made: any) => {
              const source = game.perm(ctx.source);
              if (source) {
                game.attach(source, made, true);
              }
            },
          });
        }),
      ),
    ),
  );
  defineCard('Planetarium of Wan Shi Tong', cardDef => {
    const line = row(cardDef, '{1}, {T}');
    ability(cardDef, line, { mana: '{1}', tap: true }, makeMode(after(line), [], scryFx(2)));
    whenYou(
      cardDef,
      'scry',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          // The trigger resolves even if the Planetarium has left (CR 608.2h); its once-each-turn mark is then kept on
          // its last known information.
          const source: any = game.perm(ctx.source) ?? game.lki(ctx.source);
          const marks = source?.used ?? source;
          const card = game.players[ctx.ctrl].library[0];
          if (!card) {
            return;
          }
          const found = def(card.name);
          const seen = `The top card of your library is ${card.name}.`;
          const free = marks && marks.planetarium !== game.turn && !found.types.includes('land') && found.supported;
          if (!free) {
            game.choose(ctx.ctrl, seen, [{ id: 'seen', label: 'Continue' }], 0, 1, () => {});
            return;
          }
          game.may(ctx.ctrl, `${seen} Cast it without paying its mana cost?`, () => {
            const before = marks.planetarium;
            marks.planetarium = game.turn;
            game.castFree(ctx.ctrl, card, {
              otherwise: () => {
                marks.planetarium = before;
              },
            });
          });
        }),
      ),
      (_game, source, event) => event.player === source.ctrl,
    );
  });
  defineCard('Trusty Boomerang', cardDef => {
    const line = row(cardDef, 'Equipped creature has');
    const inner = line.slice(line.indexOf('"') + 1, line.lastIndexOf('"'));
    // The Boomerang to return is the one attached as the ability is activated, so it still returns if the creature
    // or the Boomerang has moved on by the time the ability resolves.
    // ponytail: with two Boomerangs on one creature either ability names the first; track the granter per ability
    // if that ever matters.
    const worn = (game: G, permanent: any) =>
      game.battlefield.find((other: any) => other.attached === permanent.id && game.defOf(other).name === cardDef.name);
    GRANTED.set(cardDef.name, [
      {
        cost: {
          mana: parseCost('{1}'),
          tap: true,
          extra: {
            can: () => true,
            pay: (game, permanent, _playerIndex, paid, next) => {
              paid.boomerang = worn(game, permanent)?.id;
              next();
            },
          },
        },
        text: inner,
        modes: [
          makeMode(
            after(inner),
            [battlefield('creature')],
            { op: 'tap', t: 0 },
            fn((game, ctx) => {
              const boomerang = game.perm(ctx.paid?.boomerang);
              if (boomerang) {
                game.leave(boomerang, 'hand');
              }
            }),
          ),
        ],
      },
    ]);
  });
  defineCard('The Walls of Ba Sing Se', cardDef =>
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && { kws: ['indestructible'] },
    ),
  );
  defineCard('White Lotus Tile', cardDef => {
    const most = (game: G, playerIndex: number) => {
      const tally = new Map<string, number>();
      for (const permanent of creatures(game, playerIndex)) {
        for (const type of creatureTypes(game, permanent)) {
          tally.set(type, (tally.get(type) ?? 0) + 1);
        }
      }
      return Math.max(0, ...tally.values());
    };
    // One mana ability per colour, so that all of the mana from one tap is a single colour.
    hooks(cardDef).entering = (game, source) => {
      for (const color of ANY) {
        manaFrom(
          game,
          source,
          permanent => permanent === source && Array.from({ length: most(game, source.ctrl) }, () => [color]),
        );
      }
    };
  });
  for (const name of ['Abandoned Air Temple', "Agna Qel'a"]) {
    defineCard(name, tappedWithoutBasic);
  }
  defineCard('Ba Sing Se', cardDef => {
    tappedWithoutBasic(cardDef);
    const line = row(cardDef, 'Earthbend');
    ability(
      cardDef,
      line,
      { mana: '{2}{G}', tap: true },
      makeMode(after(line).replace(/ Activate only as a sorcery\.$/, ''), [LAND_YOU_CONTROL], EARTH(2)),
      { sorcery: true },
    );
  });
  defineCard('Fire Nation Palace', cardDef => {
    tappedWithoutBasic(cardDef);
    const line = row(cardDef, 'firebending');
    ability(
      cardDef,
      line,
      { mana: '{1}{R}', tap: true },
      makeMode(
        after(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          if (permanent) {
            grantFirebending(game, permanent, 4, ctx.name);
          }
        }),
      ),
    );
  });
  defineCard('Rumble Arena', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], scryFx(1)));
  });
  defineCard('Secret Tunnel', cardDef => {
    cardDef.keywords.push("can't be blocked");
    const line = row(cardDef, '{4}');
    const mineOne = battlefield('creature you control');
    const share = (game: G, first: any, second: any) => {
      const types = creatureTypes(game, second);
      return creatureTypes(game, first).some(type => types.includes(type));
    };
    ability(
      cardDef,
      line,
      { mana: '{4}', tap: true },
      {
        ...makeMode(
          after(line),
          apart([mineOne, mineOne]),
          fn((game, ctx) => {
            // Two different creatures with a creature type in common; any other pair of targets is not legal.
            const [first, second] = [game.perm(ctx.targets[0]), game.perm(ctx.targets[1])];
            if (!first || !second || first === second || !share(game, first, second)) {
              return;
            }
            for (const permanent of [first, second]) {
              eot(permanent, { kws: ["can't be blocked"] });
            }
          }),
        ),
        check: (game, _ctrl, targets) => {
          const [first, second] = targets.map(id => game.perm(id));
          return first && second && !share(game, first, second)
            ? 'The two creatures must share a creature type.'
            : null;
        },
        checkText: 'The two creatures must share a creature type.',
      },
    );
  });

  // ------------------------------------------------------------------ cards finished on a later pass

  // The 1/1 colourless Spirit token whose rule, quoted on the card that makes it, keeps it apart from creatures
  // that are not Spirits in combat.
  const spiritOf = (cardDef: CardDef) => {
    const quote = cardDef.text.match(/"([^"]+)"/)![1];
    const key = tokenName('Spirit', 1, 1, [], ['Spirit'], false, [quote]);
    const spirit = (game: G, permanent: any) => game.subtypes(permanent).includes('Spirit');
    Object.assign(TOKENS[key], {
      keywords: [],
      text: quote,
      h: {
        block: (game: G, source: any, attacker: any, blocker: any) => {
          if (blocker === source && !spirit(game, attacker)) {
            return `${game.label(source)} can't block non-Spirits.`;
          }
          if (attacker === source && !spirit(game, blocker)) {
            return `${game.label(source)} can't be blocked by non-Spirits.`;
          }
          return null;
        },
      },
    });
    return key;
  };
  // What the rule on a line says about this permanent, for the reason a refused attack or block gives.
  const said = (game: G, cardDef: CardDef, source: any, has: string) =>
    row(cardDef, has).replace('~', game.label(source));
  // The id of the creature an Aura was attached to, kept as the Aura is sacrificed to pay for its own ability.
  const hostCost = {
    can: () => true,
    pay: (_game: G, aura: any, _playerIndex: number, paid: any, next: () => void) => {
      paid.host = aura.attached;
      next();
    },
  };
  const spendOn =
    (...kinds: string[]) =>
    (tags: string[]) =>
      tags.includes('spell') && kinds.some(kind => tags.includes(kind));

  defineCard('Path to Redemption', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { kws: ["can't attack or block"] },
    );
    const line = row(cardDef, '{5}');
    ability(
      cardDef,
      line,
      { mana: '{5}', sac: true, extra: hostCost },
      makeMode(
        after(line).replace(/ Activate only during your turn\.$/, ''),
        [],
        fn((game, ctx) => {
          const host = game.perm(ctx.paid?.host);
          if (host) {
            game.leave(host, 'exile');
          }
        }),
        allies(),
      ),
      { only: yourTurn },
    );
  });
  defineCard('Tiger-Dillo', cardDef => {
    const strong = (game: G, source: any) =>
      mine(game, source.ctrl, other => other !== source && game.isCreature(other) && game.power(other) >= 4).length > 0;
    hooks(cardDef).attack = (game, source, attacker) =>
      attacker === source && !strong(game, source) ? said(game, cardDef, source, 'unless') : null;
    hooks(cardDef).block = (game, source, _attacker, blocker) =>
      blocker === source && !strong(game, source) ? said(game, cardDef, source, 'unless') : null;
  });
  defineCard('The Lion-Turtle', cardDef =>
    self(cardDef, (game, source) => lessons(game, source.ctrl) < 3 && { kws: ["can't attack or block"] }),
  );
  defineCard('Platypus-Bear', cardDef =>
    self(
      cardDef,
      (game, source) => lessons(game, source.ctrl) > 0 && { kws: ["can attack as though it didn't have defender"] },
    ),
  );
  defineCard("Bender's Waterskin", cardDef => cardDef.keywords.push("untap during each other player's untap step"));
  defineCard("Flopsie, Bumi's Buddy", cardDef => {
    // Asking for a creature's power asks every static effect again, this one included, and this one changes no
    // power, so the question is answered without it.
    let busy = false;
    boost(cardDef, (game, source, permanent) => {
      if (busy || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return undefined;
      }
      busy = true;
      try {
        return game.power(permanent) >= 4 && { kws: ["can't be blocked by more than one creature"] };
      } finally {
        busy = false;
      }
    });
  });
  defineCard('Foggy Swamp Spirit Keeper', cardDef =>
    secondDraw(cardDef, makeMode(row(cardDef, 'second'), [], { op: 'token', n: 1, token: spiritOf(cardDef) })),
  );
  defineCard('Realm of Koh', cardDef => {
    tappedWithoutBasic(cardDef);
    const line = row(cardDef, '{3}{B}');
    ability(
      cardDef,
      line,
      { mana: '{3}{B}', tap: true },
      makeMode(after(line), [], { op: 'token', n: 1, token: spiritOf(cardDef) }),
    );
  });
  defineCard('Unlucky Cabbage Merchant', cardDef =>
    whenYou(
      cardDef,
      'sacrificed',
      makeMode(
        row(cardDef, 'sacrifice'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, 'Search your library for a basic land card?', () =>
            search(
              game,
              ctx.ctrl,
              'a basic land card',
              found => found.basic && found.types.includes('land'),
              card => game.enter(card, ctx.ctrl, { tapped: true }),
              1,
              () => {
                const source = game.perm(ctx.source);
                if (!source) {
                  return;
                }
                const { owner } = source.card;
                game.leave(source, 'bottom');
                game.shuffle(game.players[owner].library);
              },
            ),
          ),
        ),
      ),
      (_game, source, event) => event.player === source.ctrl && event.types.includes('Food'),
    ),
  );
  defineCard('Sandbender Scavengers', cardDef => {
    const line = row(cardDef, 'dies');
    const then = makeMode(
      line.slice(line.indexOf('When you do')),
      [
        {
          zone: 'gy',
          desc: 'a creature card in your graveyard with mana value no greater than its power',
          pick: (game, ctrl, _source, event) =>
            game.players[ctrl].graveyard
              .filter((card: any) => {
                const found = def(card.name);
                return found.types.includes('creature') && found.mv <= (event?.lastPower ?? 0);
              })
              .map((card: any) => card.id),
        },
      ],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card && game.take(card)) {
          game.enter(card, ctx.ctrl);
        }
      }),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (!game.players[card.owner].graveyard.includes(card)) {
            return;
          }
          game.may(ctx.ctrl, `Exile ${card.name} from your graveyard?`, () => {
            game.move(card, 'exile');
            game.event(`${game.pname(ctx.ctrl)} exiles ${card.name}.`);
            reflex(game, ctx, then);
          });
        }),
      ),
      {
        when: (game, source, event) => {
          if (event.perm !== source) {
            return false;
          }
          // Its power as it last existed on the battlefield, for the ability that returns a card.
          event.lastPower = game.power(source);
          return true;
        },
      },
    );
  });
  defineCard('Tolls of War', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], CLUE));
    whenYou(
      cardDef,
      'sacrificed',
      makeMode(row(cardDef, 'sacrifice'), [], allies()),
      (game, source, event) => event.player === source.ctrl && game.active === source.ctrl,
      true,
    );
  });
  defineCard('Zhao, Ruthless Admiral', cardDef => fire(cardDef, 2));
  defineCard('Phoenix Fleet Airship', cardDef => {
    vehicle(cardDef);
    const sacrificed = (game: G, playerIndex: number) => (game.players[playerIndex].stats.sacrificed ?? 0) > 0;
    whenYou(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, 'end step'),
        [],
        fn((game, ctx) => {
          if (sacrificed(game, ctx.ctrl)) {
            game.copyToken(game.perm(ctx.source) ?? cardDef.name, ctx.ctrl);
          }
        }),
      ),
      (game, source, event) => event.player === source.ctrl && sacrificed(game, source.ctrl),
    );
    hooks(cardDef).types = (game, source, permanent) =>
      permanent === source &&
      mine(game, source.ctrl, other => game.nameOf(other) === cardDef.name).length >= 8 && { add: ['creature'] };
  });
  defineCard('Hermitic Herbalist', cardDef => {
    const unit = { colors: ANY, only: spendOn('Lesson') };
    hooks(cardDef).mana = (_game, source, permanent) => permanent === source && [unit, unit];
  });
  defineCard('White Lotus Hideout', cardDef => cardDef.mana.push({ colors: ANY, only: spendOn('Lesson', 'Shrine') }));
  defineCard('Jasmine Dragon Tea Shop', cardDef =>
    cardDef.mana.push({
      colors: ANY,
      only: tags => spendOn('Ally')(tags) || (tags.includes('ability') && tags.includes('source:Ally')),
    }),
  );
  // Airbends several permanents as one action: one "airbend" event for them all.
  const airbendAll = (game: G, permanents: any[], playerIndex: number) => {
    for (const permanent of permanents) {
      airbendPerm(game, permanent, playerIndex, true);
    }
    if (permanents.length) {
      airbent(game, playerIndex);
    }
  };
  const fromExile = (_game: G, source: any, event: any) => event.player === source.ctrl && event.item.from === 'exile';
  // A spell that exiles itself as it resolves; one that does not resolve goes to the graveyard as usual.
  const EXILE_ITSELF = fn(game => {
    if (game.resolving) {
      game.resolving.exileAfter = true;
    }
  });

  defineCard('Secret of Bloodbending', cardDef => {
    spellWaterbend(cardDef, 10, true);
    whole(
      cardDef,
      [OPP],
      [
        fn((game, ctx) => {
          const them = ctx.targets[0]?.match(/^P([01])$/);
          if (them) {
            game.controlPlayer(ctx.ctrl, +them[1], ctx.kicked ? 'turn' : 'combat');
          }
        }),
        EXILE_ITSELF,
      ],
      1,
    );
  });
  defineCard('Wolfbat', cardDef => {
    const line = row(cardDef, 'second');
    fromGraveyard(
      cardDef,
      'draw',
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
            if (!game.same(ctx.ev.ref) || !game.take(card)) {
              return;
            }
            game.enter(card, ctx.ctrl, { counters: { finality: 1 } });
          }),
        ),
      }),
      (game, held, event) => event.player === held.ctrl && game.players[held.ctrl].stats.drawn === 2,
    );
  });
  defineCard('Serpent of the Pass', cardDef => {
    // The card's own question comes with no source; asked as a permanent, it gives other spells nothing.
    hooks(cardDef).flash = (game, source, playerIndex) => !source && lessons(game, playerIndex) >= 3;
    hooks(cardDef).less = (game, playerIndex) =>
      game.players[playerIndex].graveyard.filter((card: any) => !isType(def(card.name), 'creature', 'land')).length;
  });
  defineCard('Fated Firepower', cardDef => {
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'fire', permanent.cast?.x ?? 0);
    hooks(cardDef).damage = (_game, source, hit) => {
      const theirs = hit.perm ? hit.perm.ctrl !== source.ctrl : hit.player !== undefined && hit.player !== source.ctrl;
      return hit.ctrl === source.ctrl && theirs && hit.n > 0 ? hit.n + (source.counters.fire ?? 0) : hit.n;
    };
  });
  defineCard('Ty Lee, Chi Blocker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = target(game, ctx);
          const source = game.perm(ctx.source);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          if (!source) {
            return;
          }
          const noUntap = (_game: G, _rule: any, other: any) => other === permanent;
          game.addRule(ctx.ctrl, cardDef.name, { h: { noUntap } }, lostControl(game, source));
        }),
      ),
    ),
  );
  defineCard('The Fire Nation Drill', cardDef => {
    vehicle(cardDef);
    const line = row(cardDef, 'enters');
    const then = makeMode(
      line.slice(line.indexOf('When you do')),
      [
        pickOf(
          'creature with power 4 or less',
          (game, permanent) => game.isCreature(permanent) && game.power(permanent) <= 4,
        ),
      ],
      { op: 'destroy', t: 0 },
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source || source.tapped) {
            return;
          }
          game.may(ctx.ctrl, `Tap ${game.label(source)}?`, () => {
            game.tap(source);
            reflex(game, ctx, then);
          });
        }),
      ),
    );
    const lose = row(cardDef, '{1}:');
    ability(
      cardDef,
      lose,
      { mana: '{1}' },
      makeMode(
        after(lose),
        [],
        fn((game, ctx) => {
          // The permanents are those the opponents control as it resolves (CR 611.2c).
          const theirs = new Set(game.battlefield.filter((permanent: any) => permanent.ctrl !== ctx.ctrl));
          game.lasting.push({
            until: endOfTurn(game),
            boost: (permanent: any) =>
              theirs.has(permanent) ? { p: 0, t: 0, kws: [], lose: ['hexproof', 'indestructible'] } : undefined,
          });
        }),
      ),
    );
  });
  defineCard('Fire Lord Zuko', cardDef => {
    withFirebending(cardDef, (game, permanent) => game.power(permanent), row(cardDef, /^Firebending/));
    const grow = makeMode(
      row(cardDef, 'Whenever'),
      [],
      fn((game, ctx) => {
        for (const permanent of creatures(game, ctx.ctrl)) {
          game.putCounters(permanent, '+1/+1', 1);
        }
      }),
    );
    whenYou(cardDef, 'cast', grow, fromExile);
    whenYou(
      cardDef,
      'enters',
      grow,
      (_game, source, event) => event.perm.ctrl === source.ctrl && event.perm.from === 'exile',
    );
  });
  defineCard("Avatar's Wrath", cardDef =>
    whole(
      cardDef,
      [battlefield('creature', { optional: true })],
      [
        EXILE_ITSELF,
        fn((game, ctx) => {
          const spared = ctx.targets[0];
          airbendAll(
            game,
            game.battlefield.filter((permanent: any) => game.isCreature(permanent) && permanent.id !== spared),
            ctx.ctrl,
          );
          game.restrict({
            until: untilStep(game, 'untap', ctx.ctrl),
            cast: (inner: G, playerIndex: number, _spell: CardDef, from?: string) =>
              playerIndex !== ctx.ctrl && from !== 'hand'
                ? `Until ${inner.pname(ctx.ctrl)}'s next turn, ${inner.pname(playerIndex)} can cast spells only from their hand.`
                : null,
          });
        }),
      ],
    ),
  );
  defineCard('Bumi, Unleashed', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [LAND_YOU_CONTROL], EARTH(4)));
    const line = row(cardDef, 'combat damage');
    whenYou(
      cardDef,
      'combatDamage',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          for (const land of mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'land'))) {
            game.untap(land);
          }
          game.addSteps([...COMBAT_STEPS], {
            attack: (inner: G, attacker: any) =>
              inner.hasType(attacker, 'land') ? null : `Only land creatures can attack during this combat phase.`,
          });
        }),
      ),
      (_game, source, event) => event.perm === source,
    );
  });
  defineCard('Hama, the Bloodbender', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [OPP],
        fn((game, ctx) => {
          const opp = ctx.targets[0] === null || ctx.targets[0] === undefined ? undefined : 1 - ctx.ctrl;
          if (opp === undefined) {
            return;
          }
          game.mill(opp, 3);
          const hama = game.perm(ctx.source);
          game.pickCards(
            ctx.ctrl,
            'You may exile a noncreature, nonland card from that graveyard.',
            game.players[opp].graveyard.filter((card: any) => !isType(def(card.name), 'creature', 'land')),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.event(`${game.pname(ctx.ctrl)} exiles ${card.name}.`);
              if (!hama) {
                return;
              }
              game.grant(card, {
                by: ctx.ctrl,
                zone: 'exile',
                free: true,
                add: waterbendCost(def(card.name).mv),
                spellOnly: true,
                while: (inner: G, playerIndex: number) => inner.active === playerIndex,
                ends: lostControl(game, hama),
              });
            },
          );
        }),
      ),
    ),
  );
  defineCard('The Last Agni Kai', cardDef => {
    flag(cardDef, 'unspentMana');
    whole(
      cardDef,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      [
        fn((game, ctx) => {
          const [yours, theirs] = [target(game, ctx, 0), target(game, ctx, 1)];
          if (yours && theirs) {
            const [yourPower, theirPower] = [game.power(yours), game.power(theirs)];
            const [yourKws, theirKws] = [game.kws(yours), game.kws(theirs)];
            // CR 120.4a: the damage beyond what is lethal, counting damage already marked and deathtouch.
            const left = theirs.dt ? 0 : Math.max(0, game.toughness(theirs) - theirs.damage);
            const lethal = yourKws.has('deathtouch') ? Math.min(left, 1) : left;
            const dealt = game.damagePerm(theirs, yourPower, yourKws, yours.ctrl, yours);
            game.damagePerm(yours, theirPower, theirKws, theirs.ctrl, theirs);
            const excess = Math.max(0, dealt - lethal);
            if (excess) {
              game.exec({ op: 'mana', out: Array.from({ length: excess }, () => ['R']) }, ctx);
            }
          }
          keepRedMana(game, ctx.ctrl);
        }),
      ],
    );
  });
  defineCard('Ozai, the Phoenix King', cardDef => {
    cardDef.keywords.push('trample', 'haste');
    // The trigger shows the firebending part of the keyword line, not the trample and haste beside it.
    withFirebending(cardDef, 4, row(cardDef, /firebending/i).match(/firebending \d+/i)![0]);
    flag(cardDef, 'unspentMana');
    flag(cardDef, 'manaBecomesRed');
    self(
      cardDef,
      (game, source) => game.players[source.ctrl].pool.length >= 6 && { kws: ['flying', 'indestructible'] },
    );
  });
  defineCard('Appa, Steadfast Guardian', cardDef => {
    const besides = (game: G, appa: any, ctrl: number) =>
      mine(game, ctrl, permanent => permanent !== appa && !game.hasType(permanent, 'land')).length;
    trig(cardDef, 'etb', {
      ...makeMode(
        row(cardDef, 'enters'),
        [battlefield('other nonland permanent you control', { optional: true })],
        fn((game, ctx) => airbendAll(game, targeted(game, ctx), ctx.ctrl)),
      ),
      slots: besides,
    });
    whenYou(cardDef, 'cast', makeMode(row(cardDef, 'from exile'), [], allies()), fromExile);
  });
  defineCard('The Legend of Kuruk // Avatar Kuruk', cardDef =>
    trig(cardDef, 'chapter', makeMode(row(cardDef, /^I, II — /), [], scryFx(2), { op: 'draw', n: 1 }), {
      chapters: [1, 2],
    }),
  );
  defineCard('Avatar Kuruk', cardDef => {
    whenYou(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'cast'), [], { op: 'token', n: 1, token: spiritOf(cardDef) }),
      (_game, source, event) => event.player === source.ctrl,
    );
    const line = row(cardDef, 'Exhaust');
    exhaust(
      cardDef,
      line,
      { extra: waterbendCost(20) },
      makeMode(
        after(line),
        [],
        // CR 500.7: the extra turn made most recently is taken first.
        fn((game, ctx) => game.extraTurns.unshift(ctx.ctrl)),
      ),
    );
  });
  defineCard('Lo and Li, Twin Tutors', cardDef => {
    const wanted = (found: CardDef) => found.subtypes.includes('Lesson') || found.subtypes.includes('Noble');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enter'),
        [],
        fn((game, ctx) =>
          searchRevealed(game, ctx.ctrl, 'a Lesson or Noble card', wanted, (card: any) =>
            game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Noble') && {
          kws: ['lifelink'],
        },
    );
    flag(cardDef, 'lessonLifelink');
  });
  defineCard('Avatar Aang // Aang, Master of Elements', cardDef => {
    if (!cardDef.keywords.includes('flying')) {
      cardDef.keywords.push('flying');
    }
    fire(cardDef, 2);
    const line = row(cardDef, 'Whenever you waterbend');
    for (const on of ['waterbend', 'earthbend', 'firebend', 'airbend']) {
      trig(
        cardDef,
        on,
        makeMode(
          line,
          [],
          fn((game, ctx) => {
            game.draw(ctx.ctrl, 1);
            const { stats } = game.players[ctx.ctrl];
            if (['waterbent', 'earthbent', 'firebent', 'airbent'].every(done => (stats[done] ?? 0) > 0)) {
              game.exec({ op: 'transform', t: 'self' }, ctx);
            }
          }),
        ),
        { when: (_game, holder, event) => event.player === holder.ctrl },
      );
    }
  });
  defineCard('Aang, Master of Elements', cardDef => {
    hooks(cardDef).discount = (_game, source, playerIndex) =>
      playerIndex === source.ctrl ? ['W', 'U', 'B', 'R', 'G'] : [];
    trig(
      cardDef,
      'eachUpkeep',
      makeMode(
        row(cardDef, 'upkeep'),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, `Transform ${cardDef.name}?`, () => {
            const holder = game.perm(ctx.source);
            if (!holder?.face) {
              return;
            }
            game.transform(holder);
            game.life(ctx.ctrl, 4);
            game.draw(ctx.ctrl, 4);
            game.putCounters(holder, '+1/+1', 4);
            game.exec({ op: 'damage', each: 'opp', n: 4 }, ctx);
          }),
        ),
      ),
      { when: () => true },
    );
  });
  // ------------------------------------------------------------------ target counts that follow X, copies and new targets

  // Puts n counters one at a time on permanents the player picks from a list, which is how a player distributes
  // counters among "any number of" permanents that aren't targeted.
  const spreadCounters = (game: G, playerIndex: number, list: () => any[], kind: string, n: number) => {
    if (n <= 0) {
      return;
    }
    game.pickPerms(
      playerIndex,
      `Choose a permanent to get a ${kind} counter (${n} left to place).`,
      list(),
      1,
      1,
      ([permanent]: any[]) => {
        if (!permanent) {
          return;
        }
        game.putCounters(permanent, kind, 1);
        game.queue.unshift(() => spreadCounters(game, playerIndex, list, kind, n - 1));
      },
    );
  };
  defineCard('Crashing Wave', cardDef => {
    spellWaterbend(cardDef, 'X');
    const n = +row(cardDef, 'distribute')
      .match(/distribute (\w+) stun/)![1]
      .replace('three', '3');
    spell(cardDef, {
      ...makeMode(
        row(cardDef, 'distribute'),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            game.tap(permanent);
          }
          const tapped = () =>
            game.battlefield.filter(
              (permanent: any) => permanent.ctrl !== ctx.ctrl && permanent.tapped && game.isCreature(permanent),
            );
          spreadCounters(game, ctx.ctrl, tapped, 'stun', n);
        }),
      ),
      ...xSlots,
    });
  });
  defineCard('Foggy Swamp Visions', cardDef => {
    spellWaterbend(cardDef, 'X');
    const line = row(cardDef, 'Exile X');
    spell(cardDef, {
      ...makeMode(
        line,
        [graveyardTarget('a creature card in a graveyard', found => found.types.includes('creature'), false)],
        fn((game, ctx) => {
          const exiled: any[] = [];
          for (const id of new Set<string>(ctx.targets.filter(Boolean))) {
            const card = game.gyCard(id);
            if (!card || !game.take(card)) {
              continue;
            }
            game.players[card.owner].exile.push(card);
            exiled.push(card);
          }
          if (!exiled.length) {
            return;
          }
          // One token event, so a replacement that makes more tokens has every one of them sacrificed too.
          const made = game.createTokens(
            ctx.ctrl,
            exiled.map(card => ({ copyOf: card.name, n: 1 })),
          );
          game.later(
            ctx.ctrl,
            cardDef.name,
            line.slice(line.indexOf('At the beginning')),
            () => {
              game.sacrificeAll(made.filter((each: any) => game.here(each)));
            },
            ctx.ctrl,
          );
        }),
      ),
      ...xSlots,
    });
  });
  defineCard('The Rise of Sozin // Fire Lord Sozin', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        row(cardDef, /^I — /).replace(/^I — /, ''),
        [],
        fn(game => game.destroyAll(game.battlefield.filter((x: any) => game.isCreature(x)))),
      ),
      { chapters: [1] },
    );
    const line = row(cardDef, /^II — /);
    trig(
      cardDef,
      'chapter',
      makeMode(
        line.replace(/^II — /, ''),
        [OPP],
        fn((game, ctx) => {
          const them = ctx.targets[0] === 'P0' ? 0 : 1;
          game.chooseName(
            ctx.ctrl,
            'Choose a card name.',
            () => true,
            (name: string) => {
              const player = game.players[them];
              const found = [...player.graveyard, ...player.hand, ...player.library].filter(
                (card: any) => card.name === name,
              );
              game.pickCards(ctx.ctrl, `Exile up to four cards named ${name}.`, found, 0, 4, (cards: any[]) => {
                for (const card of cards) {
                  if (game.take(card)) {
                    player.exile.push(card);
                  }
                }
                if (cards.length) {
                  game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)}.`);
                }
                game.shuffle(player.library);
              });
            },
          );
        }),
      ),
      { chapters: [2] },
    );
  });
  defineCard('Fire Lord Sozin', cardDef => {
    if (!cardDef.keywords.includes('menace')) {
      cardDef.keywords.push('menace');
    }
    fire(cardDef, 3);
    const line = row(cardDef, 'combat damage');
    const yours = line.slice(line.indexOf('When you do'));
    // One optional slot for each creature card the reflexive trigger could take, whose mana values together may not
    // exceed the X paid. ponytail: with two players the damaged player is always the opponent, so the cards come
    // from their graveyard.
    const back = {
      ...makeMode(
        yours,
        [
          {
            zone: 'gy',
            optional: true,
            desc: "a creature card in that player's graveyard",
            pick: (game: G, ctrl: number) =>
              game.players
                .flatMap((player: any, i: number) => (i === ctrl ? [] : player.graveyard))
                .filter((card: any) => def(card.name).types.includes('creature'))
                .map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          for (const id of new Set<string>(ctx.targets.filter(Boolean))) {
            const card = game.gyCard(id);
            if (card && game.take(card)) {
              game.enter(card, ctx.ctrl);
            }
          }
        }),
      ),
      slots: 'candidates' as const,
      check: (game: G, _ctrl: number, targets: (string | null)[], event?: any) => {
        const total = targets.filter(Boolean).reduce((sum, id) => sum + (def(game.gyCard(id)?.name ?? '')?.mv ?? 0), 0);
        return total > (event?.x ?? 0) ? `The cards' total mana value must be ${event?.x ?? 0} or less.` : null;
      },
      checkText: 'total mana value X or less',
    };
    whenYou(
      cardDef,
      'combatDamage',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          let most = 0;
          while (game.plan(ctx.ctrl, { generic: most + 1, pips: [] })) {
            most += 1;
          }
          const options = [
            { id: 'no', label: "Don't pay" },
            ...Array.from({ length: most + 1 }, (_, n) => ({ id: String(n), label: `Pay {${n}}` })),
          ];
          game.choose(ctx.ctrl, 'You may pay {X}. Choose X.', options, 1, 1, ([id]: string[]) => {
            if (id === 'no') {
              return;
            }
            const x = +id;
            if (x) {
              game.pay(ctx.ctrl, game.plan(ctx.ctrl, { generic: x, pips: [] }));
            }
            game.event(`${game.pname(ctx.ctrl)} pays {${x}}.`);
            reflex(game, ctx, back, { ...ctx.ev, x });
          });
        }),
      ),
      (_game, me, event) => event.perm === me,
    );
  });
  defineCard('Firebender Ascension', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], { op: 'token', n: 1, token: soldier() }));
    const line = row(cardDef, 'quest counter');
    const need = +line.match(/(\w+) or more quest/)![1].replace('four', '4');
    // ponytail: a trigger caused by attacking is read as an attack trigger of an attacking creature, which is every
    // such trigger the engine has; a creature's trigger on another creature attacking would count too.
    trig(
      cardDef,
      'abilityTriggered',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          // Gone by now, it gets no counter, and the counters it had as it left are counted (CR 608.2h).
          const me = game.perm(ctx.source);
          if (me) {
            game.putCounters(me, 'quest', 1);
          }
          const { item } = ctx.ev;
          const quest = (me ?? game.lki(ctx.source))?.counters.quest ?? 0;
          if (quest < need || !game.stack.includes(item)) {
            return;
          }
          game.may(ctx.ctrl, `Copy ${item.name}?`, () => game.copyItem(item, ctx.ctrl));
        }),
      ),
      {
        when: (game, me, event) => {
          const from = game.perm(event.source);
          return (
            event.on === 'attacks' &&
            event.player === me.ctrl &&
            !!from &&
            from.ctrl === me.ctrl &&
            game.isCreature(from) &&
            !!game.combat?.attackers.some((attack: any) => attack.id === from.id)
          );
        },
      },
    );
  });
  defineCard('Redirect Lightning', cardDef => {
    const [, life, mana] = row(cardDef, 'additional cost').match(/pay (\d+) life or pay (\{[^}]+\})/)!;
    cardDef.addCost = eitherCost(
      lifeCost(+life),
      manaCost(mana),
      `Pay ${life} life for the additional cost (yes), or pay ${mana} (no)?`,
    );
    spell(cardDef, makeMode(row(cardDef, 'Change the target'), [singleTarget()], retargetFx()));
  });
  defineCard('Honest Work', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          // The creature it enchanted as it last existed, if the Aura has already left (CR 608.2h).
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (!host) {
            return;
          }
          game.tap(host);
          host.counters = {};
        }),
      ),
    );
    // It keeps its card types, and the subtypes that are not creature types.
    blankAura(cardDef, row(cardDef, 'loses all abilities'), (game, permanent) =>
      game.subtypes(permanent).filter((type: string) => NOT_CREATURE_TYPES.includes(type)),
    );
  });
  defineCard('Zhao, the Moon Slayer', cardDef => {
    const nonbasicLand = (game: G, permanent: any) => game.hasType(permanent, 'land') && !game.defOf(permanent).basic;
    hooks(cardDef).enters = (game, _source, permanent) => {
      if (nonbasicLand(game, permanent)) {
        permanent.tapped = true;
      }
    };
    const line = row(cardDef, ': Put a conqueror counter');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const zhao = game.perm(ctx.source);
          if (zhao) {
            game.putCounters(zhao, 'conqueror', 1, false, ctx.ctrl);
          }
        }),
      ),
    );
    // CR 305.7: a land whose land types are set loses its other land types and the abilities of its rules text, and
    // has the mana ability of its new basic land type.
    hooks(cardDef).types = (game, source, permanent) =>
      (source.counters.conqueror ?? 0) > 0 &&
      nonbasicLand(game, permanent) && {
        subs: [...game.subtypes(permanent).filter((type: string) => !NOT_CREATURE_TYPES.includes(type)), 'Mountain'],
        blank: true,
      };
  });
  defineCard('Toph, the First Metalbender', cardDef => {
    // ponytail: "in addition to their other types" is read as the land card type added through `add`, which the
    // engine reads with the subtypes; nothing in the pool tells the two apart yet.
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && !permanent.token && game.hasType(permanent, 'artifact') && { add: ['land'] };
    const line = row(cardDef, 'end step');
    whenYou(
      cardDef,
      'endStep',
      makeMode(rest(line), [battlefield('land you control')], EARTH(+line.match(/earthbend (\d+)/)![1])),
      (_game, toph, event) => event.player === toph.ctrl,
    );
  });
  defineCard('Koh, the Face Stealer', cardDef => {
    // The cards exiled with this Koh, as the objects they are in exile (CR 400.7), and the one last chosen with its
    // ability: a card that leaves exile is no longer exiled with Koh.
    const keep = (game: G, koh: any, card: any) => {
      const ref = game.ref(card);
      if (koh && ref?.zone === 'exile') {
        (koh.kohExiled ??= []).push(ref);
      }
    };
    // The compiler's reading of the enters trigger does not remember what it exiled, so it is replaced here.
    cardDef.triggers = [];
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters, exile')),
        [battlefield('other creature', { optional: true })],
        fn((game, ctx) => {
          const [koh, permanent] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (!permanent) {
            return;
          }
          const { card, token: wasToken } = permanent;
          game.leave(permanent, 'exile');
          if (!wasToken) {
            keep(game, koh, card);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'otherCreatureDies',
      makeMode(
        rest(row(cardDef, 'dies, you may')),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (!game.players[card.owner].graveyard.includes(card)) {
            return;
          }
          game.may(ctx.ctrl, `Exile ${card.name} with ${cardDef.name}?`, () => {
            game.move(card, 'exile');
            keep(game, game.perm(ctx.source), card);
          });
        }),
      ),
      { when: (_game, koh, event) => event.perm !== koh && !event.perm.token },
    );
    const line = row(cardDef, 'Pay 1 life');
    ability(
      cardDef,
      line,
      { extra: lifeCost(+line.match(/Pay (\d+) life/)![1]) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const koh = game.perm(ctx.source);
          if (!koh) {
            return;
          }
          const cards = (koh.kohExiled ?? [])
            .filter((ref: any) => game.same(ref) && def(ref.card.name).types.includes('creature'))
            .map((ref: any) => ref.card);
          game.pickCards(
            ctx.ctrl,
            `Choose a creature card exiled with ${cardDef.name}.`,
            cards,
            1,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              koh.kohChosen = card.name;
              game.event(`${game.pname(ctx.ctrl)} chooses ${card.name}.`);
            },
          );
        }),
      ),
    );
    hooks(cardDef).abilitiesOf = (_game, source, permanent) =>
      permanent === source && source.kohChosen ? { names: [source.kohChosen], triggered: true } : undefined;
  });
}

export const tla: SetPlugin = {
  code: 'tla',
  name: 'Avatar: The Last Airbender',
  requires: ['standard'],
  data: false,
  mechanics: [
    airbend,
    crew,
    cycling,
    earthbend,
    faces,
    firebending,
    foretell,
    grantedAbilities,
    keywordCounters,
    lessonLifelink,
    saga,
    unspentMana,
    waterbend,
    whileCreature,
  ],
  cards: finishCards,
};
