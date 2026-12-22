// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, Boost, CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { def, parseCost, tokenName } from '../cards.ts';
import { bargain, withBargain } from '../mechanics/bargain.ts';
import { celebrating, celebration, withCelebration } from '../mechanics/celebration.ts';
import { foodFight, withFoodFight } from '../mechanics/foodFight.ts';
import { modeOnce, withModeOnce } from '../mechanics/modeOnce.ts';
import { createRole, type RoleName, role } from '../mechanics/role.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  battlefield,
  boost,
  both,
  type Ctx,
  copyFx,
  createNamed,
  creatures,
  defineCard,
  eot,
  flag,
  fn,
  type G,
  graveyardTarget,
  hooks,
  isLand,
  isPermanent,
  make,
  makeMode,
  mine,
  namedToken,
  names,
  noteAsEnters,
  OPP,
  onStack,
  pairs,
  pickOf,
  sacOne,
  scripted,
  searchRevealed,
  spell,
  thisTurn,
  trig,
  untilStep,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell)\b/gi, '~');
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
  // A spell's text without its keyword lines.
  const body = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => !/^(Bargain|Flash|Enchant \w+)$/.test(line) && !line.startsWith('// '))
      .join(' ');
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(body(cardDef), targets, ...effects));
  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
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
  // "You may pay this much mana. If you do (or: when you do), ...": the engine's own op for it.
  const payThen = (mana: string, then: Mode, asReflex = false): Effect => ({
    op: 'ifDo',
    may: true,
    cost: { mana: parseCost(mana) },
    after: then,
    reflex: asReflex,
  });
  // CR 701.22: scry. The player sends cards to the bottom, then orders what stays on top and what went down.
  const scry = (game: G, me: number, n: number, then: () => void = () => {}) => {
    const player = game.players[me];
    const top = player.library.slice(0, n);
    const options = (cards: any[]) => cards.map(card => ({ id: card.id, label: card.name }));
    const finish = () => {
      game.bump(me, 'scried');
      game.emit('scry', { player: me });
      then();
    };
    if (!top.length) {
      finish();
      return;
    }
    const order = (cards: any[], where: string, next: (ordered: any[]) => void) =>
      cards.length < 2
        ? next(cards)
        : game.choose(
            me,
            `List these cards in the order they go on the ${where} of your library, the first one uppermost.`,
            options(cards),
            cards.length,
            cards.length,
            (ids: string[]) => next(ids.map(id => cards.find(card => card.id === id))),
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
  const scryFx = (n: number) => fn((game, ctx) => scry(game, ctx.ctrl, n));
  // Creates a Role token on the permanent a target slot names, or on the source itself.
  const roleFx = (name: RoleName, slot: number | 'self' = 0) =>
    fn((game, ctx) => createRole(game, ctx.ctrl, name, game.perm(slot === 'self' ? ctx.source : ctx.targets[slot])));
  const isEnchantment = (game: G, permanent: any) => game.hasType(permanent, 'enchantment');
  // "Whenever an enchantment you control is put into a graveyard from the battlefield".
  const enchantmentBuried: NonNullable<Trigger['when']> = (game, self, event) =>
    event.to === 'graveyard' && event.perm.ctrl === self.ctrl && isEnchantment(game, event.perm);
  const enchantmentEnters: NonNullable<Trigger['when']> = (game, self, event) =>
    event.perm.ctrl === self.ctrl && isEnchantment(game, event.perm);
  // "When this permanent is put into a graveyard from the battlefield".
  const buried: NonNullable<Trigger['when']> = (_game, self, event) => event.perm === self && event.to === 'graveyard';
  // Celebration as a static ability: the boost applies to the permanent itself while its controller celebrates.
  const celebrates = (cardDef: CardDef, gain: { p?: number; t?: number; kws?: string[] }) => {
    withCelebration(cardDef);
    boost(cardDef, (game, source, permanent) => permanent === source && celebrating(game, source.ctrl) && gain);
  };
  // An adventurer card whose own half the compiler already understood: only the Adventure was hand-written.
  const finished = (name: string) => defineCard(name, () => {});
  // Cost: sacrifice n permanents you control that pass the test.
  const sacN = (n: number, what: string, test: (game: G, x: any) => boolean) => {
    const fodder = (game: G, playerIndex: number) =>
      mine(game, playerIndex, x => test(game, x) && game.canSacrifice(x));
    return {
      can: (game: G, _holder: any, playerIndex: number) => fodder(game, playerIndex).length >= n,
      pay: (game: G, _holder: any, playerIndex: number, _paid: any, next: () => void) =>
        game.pickPerms(
          playerIndex,
          `Choose ${n} ${what} to sacrifice.`,
          fodder(game, playerIndex),
          n,
          n,
          (permanents: any[]) => {
            game.sacrificeAll(permanents);
            next();
          },
        ),
    };
  };

  // ------------------------------------------------------------------ white

  defineCard("Archon's Glory", cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: 2, t: 2, kws: ctx.kicked ? ['flying', 'lifelink'] : [] });
        }
      }),
    );
  });
  defineCard('Armory Mice', cardDef => celebrates(cardDef, { t: 2 }));
  defineCard('Betroth the Beast', cardDef => whole(cardDef, [battlefield('creature you control')], roleFx('Royal')));
  finished('Besotted Knight // Betroth the Beast');
  defineCard('Break the Spell', cardDef =>
    whole(
      cardDef,
      [battlefield('enchantment')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const counts = permanent.ctrl === ctx.ctrl || permanent.token;
        game.destroy(permanent);
        if (counts && !game.here(permanent)) {
          game.draw(ctx.ctrl, 1);
        }
      }),
    ),
  );
  defineCard('Charmed Clothier', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('another creature you control')], roleFx('Royal')),
    ),
  );
  defineCard('Cursed Courtier', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], roleFx('Cursed', 'self'))),
  );
  defineCard('Discerning Financier', cardDef => {
    const behind = (game: G, me: number) => game.lands(1 - me).length > game.lands(me).length;
    when(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => behind(game, ctx.ctrl) && createNamed(game, ctx.ctrl, 'Treasure')),
      ),
      (game, self, event) => event.player === self.ctrl && behind(game, self.ctrl),
    );
    const line = row(cardDef, 'gains control');
    ability(
      cardDef,
      line,
      { mana: '{2}{W}' },
      makeMode(
        after(line),
        [battlefield('Treasure you control')],
        fn((game, ctx) => {
          // With two players the other player is always the opponent.
          const treasure = game.perm(ctx.targets[0]);
          if (!treasure) {
            return;
          }
          game.gainControl(treasure, 1 - ctx.ctrl);
          game.draw(ctx.ctrl, 1);
        }),
      ),
    );
  });
  defineCard('Dutiful Griffin', cardDef => {
    const line = row(cardDef, 'graveyard');
    cardDef.zoneAbs = [
      {
        zone: 'graveyard',
        ab: {
          cost: { mana: parseCost('{2}{W}'), extra: sacN(2, 'enchantments', isEnchantment) },
          text: line,
          modes: [
            makeMode(
              after(line),
              [],
              fn((game, ctx) => {
                if (game.same(ctx.paid?.ref)) {
                  game.move(ctx.paid.card, 'hand');
                }
              }),
            ),
          ],
        },
      },
    ];
  });
  defineCard('Gallant Pie-Wielder', cardDef => celebrates(cardDef, { kws: ['double strike'] }));
  defineCard('Hopeful Vigil', cardDef =>
    when(cardDef, 'leaves', makeMode(rest(row(cardDef, 'graveyard')), [], scryFx(2)), buried),
  );
  defineCard("Kellan's Lightblades", cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [battlefield('attacking or blocking creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        if (ctx.kicked) {
          game.destroy(permanent);
        } else {
          game.exec({ op: 'damage', n: 3, t: 0 }, ctx);
        }
      }),
    );
  });
  defineCard('Knight of Doves', cardDef =>
    when(cardDef, 'leaves', scripted(rest(row(cardDef, 'graveyard')).replace(/^c/, 'C')), enchantmentBuried),
  );
  defineCard('Plunge into Winter', cardDef =>
    whole(
      cardDef,
      [battlefield('creature', { optional: true })],
      { op: 'tap', t: 0 },
      fn((game, ctx) => scry(game, ctx.ctrl, 1, () => game.draw(ctx.ctrl, 1))),
    ),
  );
  defineCard('Protective Parents', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [battlefield('creature you control', { optional: true })],
        roleFx('Young Hero'),
      ),
    ),
  );
  defineCard('Regal Bunnicorn', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = mine(game, permanent.ctrl, other => !game.hasType(other, 'land')).length;
      return [n, n];
    };
  });
  defineCard('Return Triumphant', cardDef => {
    const [returns] = scripted(row(cardDef).split('. ')[0]).targets;
    whole(
      cardDef,
      [returns],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        // A creature with an "as this enters" choice enters once it is answered, so the Role waits for it.
        if (card && game.take(card)) {
          game.enter(card, ctx.ctrl, {
            afterEntering: (permanent: any) => createRole(game, ctx.ctrl, 'Young Hero', permanent),
          });
        }
      }),
    );
  });
  defineCard('Rimefur Reindeer', cardDef =>
    when(cardDef, 'enters', scripted(rest(row(cardDef, 'enters')).replace(/^t/, 'T')), enchantmentEnters),
  );
  defineCard('Savior of the Sleeping', cardDef =>
    when(cardDef, 'leaves', scripted(rest(row(cardDef, 'graveyard')).replace(/^p/, 'P')), enchantmentBuried),
  );
  defineCard('Slumbering Keepguard', cardDef => {
    when(cardDef, 'enters', makeMode(rest(row(cardDef, 'enters')), [], scryFx(1)), enchantmentEnters);
    const line = row(cardDef, 'for each');
    ability(
      cardDef,
      line,
      { mana: '{2}{W}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const n = mine(game, ctx.ctrl, other => isEnchantment(game, other)).length;
          if (self) {
            eot(self, { p: n, t: n });
          }
        }),
      ),
    );
  });
  defineCard('Spellbook Vendor', cardDef => {
    const [pay, then] = rest(row(cardDef, 'combat')).split('. When you do, ');
    when(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'combat')),
        [],
        payThen('{1}', makeMode(then, [battlefield('creature you control')], roleFx('Sorcerer')), true),
      ),
      (_game, self, event) => !!pay && event.player === self.ctrl,
    );
  });
  defineCard('Stockpiling Celebrant', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('another nonland permanent you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.may(ctx.ctrl, `Return ${game.label(permanent)} to its owner's hand? If you do, scry 2.`, () => {
            game.leave(permanent, 'hand');
            scry(game, ctx.ctrl, 2);
          });
        }),
      ),
    ),
  );
  defineCard('A Tale for the Ages', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.battlefield.some((other: any) => other.attached === permanent.id && sub(game, other, 'Aura')) && {
          p: 2,
          t: 2,
        },
    ),
  );
  defineCard('Three Blind Mice', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'copy').replace(' — ', ': ')),
        [pickOf('a token you control', (_game, permanent, ctrl) => permanent.token && permanent.ctrl === ctrl)],
        fn((game, ctx) => {
          const token = game.perm(ctx.targets[0]);
          if (token) {
            game.copyToken(token, ctx.ctrl);
          }
        }),
      ),
      { chapters: [2, 3] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'vigilance').replace(' — ', ': ')),
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl)) {
            eot(creature, { p: 1, t: 1, kws: ['vigilance'] });
          }
        }),
      ),
      { chapters: [4] },
    );
  });
  defineCard('Tuinvale Guide', cardDef => celebrates(cardDef, { p: 1, kws: ['lifelink'] }));
  defineCard('Unassuming Sage', cardDef => {
    const [, then] = rest(row(cardDef, 'enters')).split('. If you do, ');
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [], payThen('{2}', makeMode(then, [], roleFx('Sorcerer', 'self')))),
    );
  });
  defineCard('Virtue of Loyalty // Ardenvale Fealty', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          const team = creatures(game, ctx.ctrl);
          for (const creature of team) {
            game.putCounters(creature, '+1/+1', 1);
          }
          for (const creature of team) {
            game.untap(creature);
          }
        }),
      ),
    ),
  );
  defineCard('Werefox Bodyguard', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [
          pickOf(
            'another creature that is not a Fox',
            (game, permanent, _ctrl, source) =>
              permanent.id !== source && game.isCreature(permanent) && !sub(game, permanent, 'Fox'),
            true,
          ),
        ],
        { op: 'exileUntil', t: 0 },
      ),
    ),
  );

  // ------------------------------------------------------------------ blue

  defineCard('Archive Dragon', cardDef => trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], scryFx(2))));
  defineCard('Asinine Antics', cardDef => {
    // Flash for {2} more: the extra mana rides on the kicker, and a cast outside sorcery timing must pay it.
    cardDef.keywords.push('flash');
    cardDef.kicker = { mana: parseCost('{2}'), text: '{2} more, to cast it as though it had flash' };
    hooks(cardDef).check = (game, playerIndex, choice) =>
      choice.kicked || game.sorceryTime(playerIndex)
        ? null
        : 'At this time the spell needs "kicked": true, which pays {2} more to cast it as though it had flash.';
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'For each'),
        [],
        fn((game, ctx) => {
          // One token event for all the Roles (createRole would make one event per creature).
          const specs = creatures(game, 1 - ctx.ctrl).map((creature: any) => ({
            name: 'Cursed Role',
            n: 1,
            opts: { attachTo: creature.id },
          }));
          game.createTokens(ctx.ctrl, specs);
        }),
      ),
    );
  });
  defineCard('Entry Denied', cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          "a creature you don't control with mana value 3 or less",
          (game, permanent, ctrl) =>
            permanent.ctrl !== ctrl && game.isCreature(permanent) && game.defOf(permanent).mv <= 3,
        ),
      ],
      { op: 'bounce', t: 0 },
    ),
  );
  finished("Beluna's Gatekeeper // Entry Denied");
  defineCard('Bitter Chill', cardDef => {
    flag(cardDef, 'freeze');
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], { op: 'tap', t: 'attached' }));
    const [, then] = rest(row(cardDef, 'graveyard')).split('. If you do, ');
    when(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef, 'graveyard')),
        [],
        payThen(
          '{1}',
          makeMode(
            then,
            [],
            fn((game, ctx) => scry(game, ctx.ctrl, 1, () => game.draw(ctx.ctrl, 1))),
          ),
        ),
      ),
      buried,
    );
  });
  defineCard('Chancellor of Tales', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Adventure')),
        [],
        fn((game, ctx) => {
          const item = ctx.ev?.item;
          if (!item || !game.stack.includes(item)) {
            return;
          }
          game.may(ctx.ctrl, `Copy ${item.name}? You may choose new targets for the copy.`, () =>
            game.copySpell(item, ctx.ctrl),
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && event.d.subtypes.includes('Adventure'),
    ),
  );
  defineCard('Diminisher Witch', cardDef => {
    withBargain(cardDef);
    when(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('creature an opponent controls')], roleFx('Cursed')),
      (_game, self, event) => event.perm === self && !!self.cast?.kicked,
    );
  });
  defineCard('Disdainful Stroke', cardDef =>
    whole(
      cardDef,
      [
        onStack(
          'a spell with mana value 4 or greater',
          (item: any) =>
            item.kind === 'spell' && !!item.card && def(item.face ?? item.card.name).mv + (item.x ?? 0) >= 4,
        ),
      ],
      { op: 'counter', t: 0 },
    ),
  );

  // ------------------------------------------------------------------ more shared pieces

  // The owner of a permanent puts it on their choice of the top or the bottom of their library.
  const topOrBottom = (game: G, permanent: any) =>
    game.choose(
      permanent.card.owner,
      `Put ${game.label(permanent)} on the top or on the bottom of your library.`,
      [
        { id: 'top', label: 'On top' },
        { id: 'bottom', label: 'On the bottom' },
      ],
      1,
      1,
      ([id]: string[]) => game.leave(permanent, id),
      true,
    );
  const youCast =
    (test: (cardDef: CardDef, event: any, game: G, self: any) => boolean): NonNullable<Trigger['when']> =>
    (game, self, event) =>
      event.player === self.ctrl && test(event.d, event, game, self);
  const spellMv = (event: any) => event.d.mv + (event.item?.x ?? 0);
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const controlsFaerie = (game: G, playerIndex: number, except?: any) =>
    mine(game, playerIndex, permanent => permanent !== except && sub(game, permanent, 'Faerie')).length > 0;
  // "When this creature enters, if it was bargained, ...".
  const bargainedEtb = (cardDef: CardDef, mode: Mode) => {
    withBargain(cardDef);
    when(cardDef, 'etb', mode, (_game, self, event) => event.perm === self && !!self.cast?.kicked);
  };
  // Looks at the top n cards, puts `keep` of them into the hand and the rest on the bottom at random.
  const lookAndKeep = (game: G, playerIndex: number, n: number, keep: number) => {
    const player = game.players[playerIndex];
    const top = player.library.slice(0, n);
    game.pickCards(
      playerIndex,
      `You look at ${names(top)}. Choose ${Math.min(keep, top.length)} to put into your hand; the rest go on the bottom of your library.`,
      top,
      keep,
      keep,
      (cards: any[]) => {
        player.library.splice(0, top.length);
        player.hand.push(...cards);
        game.bottomRandom(
          playerIndex,
          top.filter((card: any) => !cards.includes(card)),
        );
      },
    );
  };
  const different = (cardDef: CardDef) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const chosen = choice.targets.filter(Boolean);
      return new Set(chosen).size === chosen.length ? null : 'Each target must be different.';
    };
  };
  const rat = () => tokenName('Rat', 1, 1, ['B'], ['Rat'], false, ["can't block"]);

  // ------------------------------------------------------------------ blue, continued

  defineCard('Farsight Ritual', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [],
      fn((game, ctx) => lookAndKeep(game, ctx.ctrl, ctx.kicked ? 8 : 4, 2)),
    );
  });
  defineCard('Freeze in Place', cardDef =>
    whole(cardDef, [battlefield('creature an opponent controls')], { op: 'stun', t: 0, n: 3 }, scryFx(2)),
  );
  defineCard("Gadwick's First Duel", cardDef => {
    const chapter = (has: string) => after(row(cardDef, has).replace(' — ', ': '));
    trig(
      cardDef,
      'chapter',
      makeMode(chapter('Cursed'), [battlefield('creature', { optional: true })], roleFx('Cursed')),
      {
        chapters: [1],
      },
    );
    trig(cardDef, 'chapter', makeMode(chapter('Scry'), [], scryFx(2)), { chapters: [2] });
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter('copy'),
        [],
        fn((game, ctx) => {
          let used = false;
          game.turnTrigs.push({
            on: 'cast',
            test: (event: any) => {
              const fits = !used && event.player === ctx.ctrl && isSpellCard(event.d) && spellMv(event) <= 3;
              if (fits) {
                used = true;
              }
              return fits;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: 'Copy that spell. You may choose new targets for the copy.',
            fn: (event: any) => game.stack.includes(event.item) && game.copySpell(event.item, ctx.ctrl),
          });
        }),
      ),
      { chapters: [3] },
    );
  });
  defineCard('Galvanic Giant // Storm Reading', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever')).replace(/^t/, 'T')),
      youCast((_cardDef, event) => spellMv(event) >= 5),
    ),
  );
  defineCard('Lagoon Breach', cardDef =>
    whole(
      cardDef,
      [
        pickOf(
          "an attacking creature you don't control",
          (game, permanent, ctrl) =>
            permanent.ctrl !== ctrl && game.matches({ attacking: true, types: ['creature'] }, permanent, ctrl),
        ),
      ],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          topOrBottom(game, permanent);
        }
      }),
    ),
  );
  defineCard('Horned Loch-Whale // Lagoon Breach', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (game.active !== permanent.ctrl) {
        permanent.tapped = true;
      }
    };
  });
  defineCard('Ice Out', cardDef => {
    withBargain(cardDef);
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 1 : 0);
  });
  defineCard("Johann's Stopgap", cardDef => {
    withBargain(cardDef);
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 2 : 0);
  });
  defineCard('Living Lectern', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{1}', sac: true },
      makeMode(
        after(line),
        [battlefield('another creature you control', { optional: true })],
        { op: 'draw', n: 1 },
        roleFx('Sorcerer'),
      ),
      { sorcery: true },
    );
  });
  defineCard('Merfolk Coralsmith', cardDef =>
    trig(cardDef, 'dies', makeMode(rest(row(cardDef, 'dies')), [], scryFx(2))),
  );
  defineCard('Misleading Motes', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          topOrBottom(game, permanent);
        }
      }),
    ),
  );
  defineCard('Free the Fae', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        // game.mill, so that effects changing how many cards are milled see it.
        const milled = game.mill(ctx.ctrl, 4);
        game.event(`${player.name} mills ${names(milled)}.`);
        game.pickCards(
          ctx.ctrl,
          'Put an instant, sorcery or Faerie card from among the milled cards into your hand.',
          milled.filter(
            (card: any) =>
              player.graveyard.includes(card) &&
              (isSpellCard(def(card.name)) || def(card.name).subtypes.includes('Faerie')),
          ),
          1,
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
  finished('Picklock Prankster // Free the Fae');
  defineCard('Sleep-Cursed Faerie', cardDef => {
    cardDef.entersTapped = true;
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'stun', 3);
  });
  defineCard('Sleight of Hand', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => lookAndKeep(game, ctx.ctrl, 2, 1)),
    ),
  );
  defineCard('Spell Stutter', cardDef =>
    whole(
      cardDef,
      [onStack('a spell', (item: any) => item.kind === 'spell')],
      fn((game, ctx) => {
        const faeries = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Faerie')).length;
        game.exec({ op: 'counter', t: 0, unless: 2 + faeries }, ctx);
      }),
    ),
  );
  defineCard('Splashy Spellcaster', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [battlefield('another creature you control', { optional: true })],
        roleFx('Sorcerer'),
      ),
      youCast(isSpellCard),
    ),
  );
  defineCard('Stormkeld Prowler', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever')).replace(/^p/, 'P')),
      youCast((_cardDef, event) => spellMv(event) >= 5),
    ),
  );
  defineCard('Succumb to the Cold', cardDef => {
    const theirs = battlefield('creature an opponent controls');
    whole(cardDef, [theirs, { ...theirs, optional: true }], { op: 'stun', t: 0, n: 1 }, { op: 'stun', t: 1, n: 1 });
    different(cardDef);
  });
  defineCard("Talion's Messenger", cardDef => {
    const [, then] = rest(row(cardDef, 'Whenever')).split('. When you discard a card this way, ');
    when(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.pickCards(ctx.ctrl, 'Discard a card.', [...game.players[ctx.ctrl].hand], 1, 1, (cards: any[]) => {
            if (!cards.length) {
              return;
            }
            game.discardCards(ctx.ctrl, cards);
            reflex(
              game,
              ctx,
              makeMode(then, [battlefield('Faerie you control')], { op: 'counters', n: 1, t: 0, kind: '+1/+1' }),
            );
          });
        }),
      ),
      (game, self, event) =>
        event.player === self.ctrl &&
        !!game.combat?.attackers.some((attack: any) => {
          const attacker = game.perm(attack.id);
          return attacker && sub(game, attacker, 'Faerie');
        }),
    );
  });
  defineCard('Tenacious Tomeseeker', cardDef =>
    bargainedEtb(cardDef, scripted(rest(row(cardDef, 'enters')).replace(/^if it was bargained, r/, 'R'))),
  );
  defineCard('Croaking Curse', cardDef =>
    whole(cardDef, [battlefield('creature')], { op: 'tap', t: 0 }, roleFx('Cursed')),
  );
  finished('Vantress Transmuter // Croaking Curse');
  defineCard('Vantress Visions', cardDef =>
    whole(
      cardDef,
      [
        onStack(
          'an activated or triggered ability you control',
          (item: any, ctrl: number) => item.kind === 'ability' && item.ctrl === ctrl,
        ),
      ],
      copyFx(0),
    ),
  );
  defineCard('Virtue of Knowledge // Vantress Visions', cardDef => {
    hooks(cardDef).trigX = (_game, source, permanent, on) =>
      permanent.ctrl === source.ctrl &&
      ['etb', 'etbUntapped', 'enters', 'creatureEnters', 'landfall', 'enteredTogether'].includes(on)
        ? 1
        : 0;
  });
  defineCard('Water Wings', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { base: [4, 4], kws: ['flying', 'hexproof'] });
        }
      }),
    ),
  );

  // ------------------------------------------------------------------ black

  defineCard("Ashiok's Reaper", cardDef =>
    when(cardDef, 'leaves', scripted(rest(row(cardDef, 'graveyard')).replace(/^d/, 'D')), enchantmentBuried),
  );
  defineCard('Back for Seconds', cardDef => {
    withBargain(cardDef);
    const dead: TargetSpec = {
      zone: 'gy',
      optional: true,
      desc: 'a creature card in your graveyard',
      pick: (game, ctrl) =>
        game.players[ctrl].graveyard
          .filter((card: any) => def(card.name).types.includes('creature'))
          .map((card: any) => card.id),
    };
    whole(
      cardDef,
      [dead, dead],
      fn((game, ctx) => {
        const cards = ctx.targets.map((id: string | null) => game.gyCard(id)).filter(Boolean);
        const toHand = (list: any[]) => {
          for (const card of list) {
            game.move(card, 'hand');
          }
        };
        if (!ctx.kicked) {
          toHand(cards);
          return;
        }
        game.pickCards(
          ctx.ctrl,
          'You may put one of those cards with mana value 4 or less onto the battlefield instead of into your hand.',
          cards.filter((card: any) => def(card.name).mv <= 4),
          0,
          1,
          ([chosen]: any[]) => {
            if (chosen && game.take(chosen)) {
              game.enter(chosen, ctx.ctrl);
            }
            toHand(cards.filter((card: any) => card !== chosen));
          },
        );
      }),
    );
    different(cardDef);
  });
  defineCard('Barrow Naughty', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && controlsFaerie(game, source.ctrl, source) && { kws: ['lifelink'] },
    ),
  );
  defineCard('Beseech the Mirror', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        game.emit('searched', { player: ctx.ctrl });
        game.pickCards(
          ctx.ctrl,
          'Search your library for a card to exile face down.',
          [...new Map(player.library.map((card: any) => [card.name, card])).values()] as any[],
          1,
          1,
          ([card]: any[]) => {
            if (!card) {
              game.shuffle(player.library);
              return;
            }
            game.event(`${player.name} searches their library.`);
            game.exileFaceDown([card], [ctx.ctrl]);
            game.shuffle(player.library);
            const keep = () => game.move(card, 'hand');
            if (!ctx.kicked || def(card.name).mv > 4 || def(card.name).types.includes('land')) {
              keep();
              return;
            }
            game.may(
              ctx.ctrl,
              `Cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
              () => game.castFree(ctx.ctrl, card, { otherwise: keep }),
              keep,
            );
          },
        );
      }),
    );
  });
  defineCard('Candy Grapple', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = ctx.kicked ? -5 : -3;
        if (permanent) {
          eot(permanent, { p: n, t: n });
        }
      }),
    );
  });
  defineCard('Price of Beauty', cardDef => whole(cardDef, [battlefield('creature you control')], roleFx('Wicked')));
  finished('Conceited Witch // Price of Beauty');
  defineCard('Dream Spoilers', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever')).replace(/^u/, 'U')),
      (game, self, event) => event.player === self.ctrl && game.active !== self.ctrl,
    ),
  );
  defineCard('Ego Drain', cardDef =>
    whole(
      cardDef,
      [OPP],
      { op: 'handPick', t: 0 },
      fn((game, ctx) => !controlsFaerie(game, ctx.ctrl) && game.exec({ op: 'exileFromHand' }, ctx)),
    ),
  );
  defineCard('The End', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (game.players[playerIndex].life <= 5 ? 2 : 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Exile'),
        [battlefield('creature or planeswalker')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { name } = game.defOf(permanent);
          const who = permanent.ctrl;
          const player = game.players[who];
          game.leave(permanent, 'exile');
          const same = [...player.graveyard, ...player.hand, ...player.library].filter(
            (card: any) => card.name === name,
          );
          game.pickCards(
            ctx.ctrl,
            `Exile any number of cards named ${name} from ${player.name}'s graveyard, hand and library.`,
            same,
            0,
            same.length,
            (cards: any[]) => {
              const fromHand = cards.filter((card: any) => player.hand.includes(card)).length;
              for (const card of cards) {
                game.move(card, 'exile');
              }
              game.shuffle(player.library);
              game.event(`${cards.length} card(s) named ${name} are exiled, and ${player.name} shuffles.`);
              game.draw(who, fromHand);
            },
          );
        }),
      ),
    );
  });
  defineCard("Eriette's Whisper", cardDef =>
    whole(
      cardDef,
      [OPP, battlefield('creature you control', { optional: true })],
      { op: 'discard', n: 2, t: 0 },
      roleFx('Wicked', 1),
    ),
  );
  defineCard('Faerie Fencing', cardDef => {
    // Whether its controller had a Faerie is settled as the spell is cast and travels with the spell.
    hooks(cardDef).onCast = (game, item) => {
      item.paid = { ...item.paid, faerie: controlsFaerie(game, item.ctrl) };
    };
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = -(ctx.x ?? 0) - (ctx.paid?.faerie ? 3 : 0);
        if (permanent) {
          eot(permanent, { p: n, t: n });
        }
      }),
    );
  });
  defineCard('Feed the Cauldron', cardDef =>
    whole(
      cardDef,
      [battlefield('creature with mana value 3 or less')],
      { op: 'destroy', t: 0 },
      fn((game, ctx) => game.active === ctx.ctrl && createNamed(game, ctx.ctrl, 'Food')),
    ),
  );
  defineCard('Fell Horseman // Deathly Ride', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          // CR 400.7: only the card it became in the graveyard, not one that has left it and come back.
          const ref = ctx.ev?.ref;
          if (ref?.zone === 'graveyard' && game.same(ref)) {
            game.move(ref.card, 'bottom');
          }
        }),
      ),
    ),
  );
  defineCard('High Fae Negotiator', cardDef =>
    bargainedEtb(cardDef, scripted(rest(row(cardDef, 'enters')).replace(/^if it was bargained, e/, 'E'))),
  );
  defineCard("Lich-Knights' Conquest", cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const fodder = mine(
          game,
          ctx.ctrl,
          permanent =>
            (permanent.token || game.hasType(permanent, 'artifact') || isEnchantment(game, permanent)) &&
            game.canSacrifice(permanent),
        );
        game.pickPerms(
          ctx.ctrl,
          'Sacrifice any number of artifacts, enchantments and tokens.',
          fodder,
          0,
          fodder.length,
          (chosen: any[]) => {
            const n = chosen.filter((permanent: any) => game.sacrifice(permanent)).length;
            const dead = game.players[ctx.ctrl].graveyard.filter((card: any) =>
              def(card.name).types.includes('creature'),
            );
            game.pickCards(
              ctx.ctrl,
              `Return ${Math.min(n, dead.length)} creature card(s) from your graveyard to the battlefield.`,
              dead,
              n,
              n,
              (cards: any[]) => {
                game.enterAll(
                  cards.filter((card: any) => game.take(card)).map((card: any) => ({ card, ctrl: ctx.ctrl })),
                );
              },
            );
          },
        );
      }),
    ),
  );
  defineCard('Lord Skitter, Sewer King', cardDef => {
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'another Rat')),
        [
          {
            zone: 'gy',
            optional: true,
            desc: "a card in an opponent's graveyard",
            pick: (game, ctrl) => game.players[1 - ctrl].graveyard.map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'exile');
          }
        }),
      ),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Rat'),
    );
    when(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'combat')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, rat())),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );
  });
  defineCard("Lord Skitter's Blessing", cardDef => {
    const enchanted = (game: G, playerIndex: number) =>
      creatures(game, playerIndex).some((creature: any) =>
        game.battlefield.some((other: any) => other.attached === creature.id && sub(game, other, 'Aura')),
      );
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('creature you control')], roleFx('Wicked')),
    );
    when(
      cardDef,
      'drawStep',
      makeMode(
        rest(row(cardDef, 'draw step')),
        [],
        fn((game, ctx) => {
          if (!enchanted(game, ctx.ctrl)) {
            return;
          }
          game.life(ctx.ctrl, -1);
          game.draw(ctx.ctrl, 1);
        }),
      ),
      (game, self, event) => event.player === self.ctrl && enchanted(game, self.ctrl),
    );
  });
  defineCard("Lord Skitter's Butcher", cardDef => {
    const lines = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    trig(cardDef, 'etb', [
      makeMode(
        lines[0],
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, rat())),
      ),
      makeMode(
        lines[1],
        [],
        fn((game, ctx) => {
          const others = creatures(game, ctx.ctrl).filter(
            (creature: any) => creature.id !== ctx.source && game.canSacrifice(creature),
          );
          game.pickPerms(ctx.ctrl, 'You may sacrifice another creature.', others, 0, 1, ([chosen]: any[]) => {
            if (!chosen || !game.sacrifice(chosen)) {
              return;
            }
            scry(game, ctx.ctrl, 2, () => game.draw(ctx.ctrl, 1));
          });
        }),
      ),
      makeMode(
        lines[2],
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl)) {
            eot(creature, { kws: ['menace'] });
          }
        }),
      ),
    ]);
  });
  defineCard('Not Dead After All', cardDef => {
    const gained = body(cardDef).match(/dies, ([^"]+)"/)![1];
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.turnTrigs.push({
          on: 'dies',
          test: (event: any) => event.perm === permanent,
          ctrl: permanent.ctrl,
          name: game.defOf(permanent).name,
          text: gained[0].toUpperCase() + gained.slice(1),
          fn: (event: any) => {
            // CR 400.7: the card it became in the graveyard, if it is still there; a token has none.
            const { ref } = event;
            if (ref?.zone !== 'graveyard' || !game.same(ref) || !game.take(ref.card)) {
              return;
            }
            game.enter(ref.card, ref.card.owner, {
              tapped: true,
              afterEntering: (back: any) => createRole(game, permanent.ctrl, 'Wicked', back),
            });
          },
        });
      }),
    );
  });

  // ------------------------------------------------------------------ black, continued

  // Adds a line the compiler could not read to the spell mode it did build.
  const extend = (cardDef: CardDef, targets: TargetSpec[], effects: (shift: number) => Effect[], first = false) => {
    const [mode] = cardDef.modes!;
    const made = effects(mode.targets.length);
    mode.text = body(cardDef);
    mode.targets.push(...targets);
    if (first) {
      mode.effects.unshift(...made);
    } else {
      mode.effects.push(...made);
    }
  };
  // "Create n Rats" is one token event.
  const ratFx = (n = 1) => fn((game, ctx) => game.createTokens(ctx.ctrl, [{ name: rat(), n }]));
  const playerOf = (id?: string | null) => (id?.match(/^P[01]$/) ? +id[1] : undefined);
  // Celebration as a trigger at the beginning of combat on your turn.
  const celebrationCombat = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) => {
    withCelebration(cardDef);
    when(
      cardDef,
      'combat',
      makeMode(rest(row(cardDef, 'Celebration')), targets, ...effects),
      (game, self, event) => event.player === self.ctrl && celebrating(game, self.ctrl),
    );
  };
  // Cards in a graveyard that are instants, sorceries or have an Adventure.
  const storied = (game: G, playerIndex: number) =>
    game.players[playerIndex].graveyard.filter((card: any) => {
      const cardDef = def(card.name);
      return isSpellCard(cardDef) || (cardDef.faces ?? []).some(face => def(face).subtypes.includes('Adventure'));
    }).length;

  defineCard("Rankle's Prank", cardDef => {
    const lines = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    const each = (apply: (game: G, playerIndex: number) => void) =>
      [0, 1].map(offset => fn(game => apply(game, (game.active + offset) % 2)));
    const base = [
      makeMode(lines[0], [], ...each((game, playerIndex) => game.discard(playerIndex, 2))),
      makeMode(lines[1], [], { op: 'life', n: -4, each: 'all' }),
      makeMode(
        lines[2],
        [],
        ...each((game, playerIndex) => {
          const own = creatures(game, playerIndex).filter((creature: any) => game.canSacrifice(creature));
          game.pickPerms(playerIndex, 'Sacrifice two creatures.', own, 2, 2, (chosen: any[]) => {
            game.sacrificeAll(chosen);
          });
        }),
      ),
    ];
    const [discard, lose, sacrifice] = base;
    spell(
      cardDef,
      ...base,
      both(discard, lose),
      both(discard, sacrifice),
      both(lose, sacrifice),
      both(both(discard, lose), sacrifice),
    );
  });
  defineCard('Rat Out', cardDef =>
    whole(
      cardDef,
      [battlefield('creature', { optional: true })],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: -1, t: -1 });
        }
      }),
      ratFx(),
    ),
  );
  defineCard("Rowan's Grim Search", cardDef => {
    withBargain(cardDef);
    extend(
      cardDef,
      [],
      () => [
        fn((game, ctx) => {
          if (!ctx.kicked) {
            return;
          }
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 4);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose up to two to put back on top of your library; the rest go to your graveyard.`,
            top,
            0,
            2,
            (kept: any[]) => {
              for (const gone of top.filter((card: any) => !kept.includes(card))) {
                game.bury(gone);
              }
              if (kept.length < 2) {
                player.library.unshift(...kept);
                return;
              }
              game.choose(
                ctx.ctrl,
                'Which of the two goes on top?',
                kept.map((card: any) => ({ id: card.id, label: card.name })),
                1,
                1,
                ([id]: string[]) => player.library.unshift(...kept.sort((card: any) => (card.id === id ? -1 : 1))),
              );
            },
          );
        }),
      ],
      true,
    );
  });
  defineCard('Shatter the Oath', cardDef =>
    whole(
      cardDef,
      [battlefield('creature or enchantment'), battlefield('creature you control', { optional: true })],
      { op: 'destroy', t: 0 },
      roleFx('Wicked', 1),
    ),
  );
  defineCard('Specter of Mortality', cardDef => {
    const [, then] = rest(row(cardDef, 'enters')).split('. When you do, ');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const dead = game.players[ctx.ctrl].graveyard.filter((card: any) =>
            def(card.name).types.includes('creature'),
          );
          game.pickCards(
            ctx.ctrl,
            'You may exile one or more creature cards from your graveyard.',
            dead,
            0,
            dead.length,
            (cards: any[]) => {
              if (!cards.length) {
                return;
              }
              for (const card of cards) {
                game.move(card, 'exile');
              }
              game.event(`${game.pname(ctx.ctrl)} exiles ${names(cards)} from their graveyard.`);
              reflex(
                game,
                ctx,
                makeMode(
                  then,
                  [],
                  fn(() => {
                    for (const other of game.battlefield) {
                      if (other.id !== ctx.source && game.isCreature(other)) {
                        eot(other, { p: -cards.length, t: -cards.length });
                      }
                    }
                  }),
                ),
              );
            },
          );
        }),
      ),
    );
  });
  defineCard('Spiteful Hexmage', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('creature you control')], roleFx('Cursed')),
    ),
  );
  defineCard('Stingblade Assassin', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [
          // The turn's damage record, so damage dealt as -1/-1 counters (wither) counts too.
          pickOf(
            'a creature an opponent controls that was dealt damage this turn',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl &&
              game.isCreature(permanent) &&
              game.turnLog.damage.some((hit: any) => hit.perm === permanent.id && hit.n > 0),
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    ),
  );
  defineCard('Sweettooth Witch', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{2}', extra: sacOne('a Food', (game, permanent) => sub(game, permanent, 'Food')) },
      makeMode(
        after(line),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who !== undefined) {
            game.life(who, -2);
          }
        }),
      ),
    );
  });
  defineCard('Taken by Nightmares', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          game.leave(permanent, 'exile');
        }
        if (mine(game, ctx.ctrl, other => isEnchantment(game, other)).length) {
          scry(game, ctx.ctrl, 2);
        }
      }),
    ),
  );
  defineCard('Tangled Colony', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          // All the damage dealt to it this turn, from the turn's record (damage as -1/-1 counters too), in one event.
          const n = game.turnLog.damage
            .filter((hit: any) => hit.perm === ctx.ev?.perm?.id)
            .reduce((sum: number, hit: any) => sum + hit.n, 0);
          game.createTokens(ctx.ctrl, [{ name: rat(), n }]);
        }),
      ),
    ),
  );
  defineCard('Twisted Sewer-Witch', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        ratFx(),
        fn((game, ctx) => {
          // One token event for all the Roles (createRole would make one event per Rat).
          const specs = mine(
            game,
            ctx.ctrl,
            permanent => sub(game, permanent, 'Rat') && game.isCreature(permanent),
          ).map((each: any) => ({ name: 'Wicked Role', n: 1, opts: { attachTo: each.id } }));
          game.createTokens(ctx.ctrl, specs);
        }),
      ),
    ),
  );
  defineCard('Virtue of Persistence // Locthwain Scorn', cardDef =>
    when(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [graveyardTarget('a creature card in a graveyard', other => other.types.includes('creature'), false)],
        { op: 'reanimate', t: 0 },
      ),
      (_game, self, event) => event.player === self.ctrl,
    ),
  );
  defineCard('Voracious Vermin', cardDef => {
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], ratFx()));
    when(
      cardDef,
      'otherCreatureDies',
      scripted(rest(row(cardDef, 'dies')).replace(/^p/, 'P')),
      (_game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl,
    );
  });
  defineCard('Warehouse Tabby', cardDef =>
    when(cardDef, 'leaves', makeMode(rest(row(cardDef, 'graveyard')), [], ratFx()), enchantmentBuried),
  );
  defineCard('Wicked Visitor', cardDef =>
    when(cardDef, 'leaves', scripted(rest(row(cardDef, 'graveyard')).replace(/^e/, 'E')), enchantmentBuried),
  );
  defineCard("The Witch's Vanity", cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'Wicked').replace(' — ', ': ')),
        [battlefield('creature you control')],
        roleFx('Wicked'),
      ),
      { chapters: [3] },
    ),
  );

  // ------------------------------------------------------------------ red

  defineCard('Belligerent of the Ball', cardDef =>
    celebrationCombat(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { p: 1, kws: ['menace'] });
        }
      }),
    ),
  );
  defineCard('Beat a Path', cardDef => {
    const any = battlefield('creature', { optional: true });
    whole(
      cardDef,
      [any, any],
      fn((game, ctx) => {
        for (const id of ctx.targets) {
          const permanent = game.perm(id);
          if (permanent) {
            eot(permanent, { kws: ["can't block"] });
          }
        }
      }),
    );
    different(cardDef);
  });
  finished('Bellowing Bruiser // Beat a Path');
  defineCard('Bespoke Battlegarb', cardDef =>
    celebrationCombat(cardDef, [battlefield('creature you control', { optional: true })], { op: 'attach', t: 0 }),
  );
  defineCard('Boundary Lands Ranger', cardDef => {
    const big = (game: G, playerIndex: number) =>
      creatures(game, playerIndex).some((creature: any) => game.power(creature) >= 4);
    const text = rest(row(cardDef, 'combat'));
    const pay = scripted(text.slice(text.indexOf('you may')).replace(/^y/, 'Y'));
    when(
      cardDef,
      'combat',
      makeMode(
        text,
        [],
        fn((game, ctx) => big(game, ctx.ctrl) && game.run(pay.effects, ctx)),
      ),
      (game, self, event) => event.player === self.ctrl && big(game, self.ctrl),
    );
  });
  defineCard('Charming Scoundrel', cardDef => {
    const lines = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    trig(cardDef, 'etb', [
      scripted(lines[0]),
      scripted(lines[1]),
      makeMode(lines[2], [battlefield('creature you control')], roleFx('Wicked')),
    ]);
  });
  defineCard('Cut In', cardDef =>
    extend(cardDef, [battlefield('creature you control', { optional: true })], shift => [roleFx('Young Hero', shift)]),
  );
  defineCard('Edgewall Pack', cardDef => trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], ratFx())));
  defineCard('Embereth Veteran', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{1}', sac: true },
      makeMode(after(line), [battlefield('another creature')], roleFx('Young Hero')),
    );
  });
  defineCard('Flick a Coin', cardDef =>
    whole(
      cardDef,
      [{ zone: 'any' }],
      { op: 'damage', n: 1, t: 0 },
      fn((game, ctx) => createNamed(game, ctx.ctrl, 'Treasure')),
      { op: 'draw', n: 1 },
    ),
  );
  defineCard('Food Fight', cardDef => {
    const line = row(cardDef);
    withFoodFight(cardDef, line.slice(line.indexOf('"') + 1, line.lastIndexOf('"')));
  });
  defineCard('Frantic Firebolt', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => game.exec({ op: 'damage', n: 2 + storied(game, ctx.ctrl), t: 0 }, ctx)),
    ),
  );
  defineCard('Gnawing Crescendo', cardDef => {
    const [, made] = cardDef.text.split('dies this turn, ');
    whole(
      cardDef,
      [],
      { op: 'pump', team: true, artifactOnly: false, p: 2, tt: 0, kws: [] },
      fn((game, ctx) =>
        game.turnTrigs.push({
          on: 'dies',
          test: (event: any) => event.perm.ctrl === ctx.ctrl && !event.perm.token,
          ctrl: ctx.ctrl,
          name: cardDef.name,
          text: made[0].toUpperCase() + made.slice(1),
          fn: () => createNamed(game, ctx.ctrl, rat()),
        }),
      ),
    );
  });
  defineCard('Grand Ball Guest', cardDef => celebrates(cardDef, { p: 1, t: 1, kws: ['trample'] }));
  defineCard('Harried Spearguard', cardDef => trig(cardDef, 'dies', makeMode(rest(row(cardDef, 'dies')), [], ratFx())));
  defineCard('Stoke Genius', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
        game.draw(ctx.ctrl, 2);
      }),
    ),
  );
  defineCard('Hearth Elemental // Stoke Genius', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => storied(game, playerIndex);
  });
  defineCard('Kindled Heroism', cardDef =>
    whole(cardDef, [battlefield('creature')], { op: 'pump', t: 0, p: 1, tt: 0, kws: ['first strike'] }, scryFx(1)),
  );
  defineCard('Korvold and the Noble Thief', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'Exile').replace(' — ', ': ')),
        [OPP],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) {
            return;
          }
          const cards = game.players[who].library.splice(0, 3);
          for (const card of cards) {
            game.players[who].exile.push(card);
            game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
          }
          game.event(`${names(cards)} are exiled; ${game.pname(ctx.ctrl)} may play them this turn.`);
        }),
      ),
      { chapters: [3] },
    ),
  );
  defineCard('Merry Bards', cardDef => {
    const [, then] = rest(row(cardDef, 'enters')).split('. When you do, ');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        payThen('{1}', makeMode(then, [battlefield('creature you control')], roleFx('Young Hero')), true),
      ),
    );
  });
  defineCard('Raging Battle Mouse', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && (game.players[playerIndex].stats.spells ?? 0) === 1 ? -1 : 0;
    celebrationCombat(cardDef, [battlefield('creature you control')], { op: 'pump', t: 0, p: 1, tt: 1, kws: [] });
  });
  defineCard('Pest Problem', cardDef => whole(cardDef, [], ratFx(2)));
  finished('Ratcatcher Trainee // Pest Problem');
  defineCard('Realm-Scorcher Hellkite', cardDef =>
    bargainedEtb(
      cardDef,
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (let i = 0; i < 4; i += 1) {
            game.players[ctx.ctrl].pool.push(['W', 'U', 'B', 'R', 'G']);
          }
        }),
      ),
    ),
  );
  defineCard('Rotisserie Elemental', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, 'skewer', 1);
          const n = self.counters.skewer ?? 0;
          game.may(ctx.ctrl, `Sacrifice ${game.label(self)} to exile the top ${n} card(s) of your library?`, () => {
            if (!game.here(self) || !game.sacrifice(self)) {
              return;
            }
            game.exec({ op: 'impulse', n, until: 'turn' }, ctx);
          });
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Skewer Slinger', cardDef =>
    when(
      cardDef,
      'blocks',
      makeMode(
        rest(row(cardDef, 'blocks')),
        [],
        fn((game, ctx) => {
          const blocker = ctx.ev?.perm;
          const other = blocker?.id === ctx.source ? game.perm(ctx.ev.att) : blocker;
          if (other && game.here(other)) {
            game.damagePerm(other, 1, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
      (game, self, event) => {
        const attack = game.combat?.attackers.find((entry: any) => entry.blockers.includes(event.perm.id));
        if (!attack || (event.perm !== self && attack.id !== self.id)) {
          return false;
        }
        event.att = attack.id;
        return true;
      },
    ),
  );
  defineCard('Song of Totentanz', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        // One token event, and the haste waits for the Rats so they get it too.
        game.createTokens(ctx.ctrl, [{ name: rat(), n: ctx.x ?? 0 }], () => {
          for (const creature of creatures(game, ctx.ctrl)) {
            eot(creature, { kws: ['haste'] });
          }
        });
      }),
    ),
  );
  defineCard('Stonesplitter Bolt', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [battlefield('creature or planeswalker')],
      fn((game, ctx) => game.exec({ op: 'damage', n: (ctx.x ?? 0) * (ctx.kicked ? 2 : 1), t: 0 }, ctx)),
    );
  });
  defineCard('Tattered Ratter', cardDef =>
    when(
      cardDef,
      'blocks',
      makeMode(
        rest(row(cardDef, 'blocked')),
        [],
        fn((game, ctx) => {
          const attacker = game.perm(ctx.ev?.att);
          if (attacker) {
            eot(attacker, { p: 2 });
          }
        }),
      ),
      // One 'blocks' event is sent for each blocker; the attacker became blocked with its first one.
      (game, self, event) => {
        const attack = game.combat?.attackers.find((entry: any) => entry.blockers[0] === event.perm.id);
        const attacker = attack && game.perm(attack.id);
        if (!attacker || attacker.ctrl !== self.ctrl || !sub(game, attacker, 'Rat')) {
          return false;
        }
        event.att = attack.id;
        return true;
      },
    ),
  );
  defineCard('Torch the Tower', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [battlefield('creature or planeswalker')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.exec({ op: 'damage', n: ctx.kicked ? 3 : 2, t: 0 }, ctx);
        if (game.here(permanent)) {
          eot(permanent, { kws: ['exile instead'] });
        }
        if (ctx.kicked) {
          scry(game, ctx.ctrl, 1);
        }
      }),
    );
  });
  defineCard('Twisted Fealty', cardDef =>
    whole(
      cardDef,
      [battlefield('creature'), battlefield('creature', { optional: true })],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.gainControl(permanent, ctx.ctrl, true);
        game.untap(permanent);
        eot(permanent, { kws: ['haste'] });
      }),
      roleFx('Wicked', 1),
    ),
  );
  defineCard("Witch's Mark", cardDef =>
    extend(cardDef, [battlefield('creature you control', { optional: true })], shift => [roleFx('Wicked', shift)]),
  );

  // ------------------------------------------------------------------ green

  defineCard("Agatha's Champion", cardDef =>
    bargainedEtb(
      cardDef,
      makeMode(
        rest(row(cardDef, 'enters')),
        [
          pickOf(
            "a creature you don't control",
            (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
            true,
          ),
        ],
        { op: 'fight', t: 'self', t2: 0 },
      ),
    ),
  );

  // ------------------------------------------------------------------ green, continued

  const hasAdventure = (cardDef: CardDef) =>
    (cardDef.faces ?? []).some(face => def(face).subtypes.includes('Adventure'));
  const fight = (game: G, first: any, second: any) => {
    const [firstPower, secondPower] = [game.power(first), game.power(second)];
    const [firstKws, secondKws] = [game.kws(first), game.kws(second)];
    game.damagePerm(second, firstPower, firstKws, first.ctrl, first);
    game.damagePerm(first, secondPower, secondKws, second.ctrl, second);
  };
  const foe = (optional = false) =>
    pickOf(
      "a creature you don't control",
      (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
      optional,
    );
  const foods = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => sub(game, permanent, 'Food')).length;
  const human = () => tokenName('Human', 1, 1, ['W'], ['Human'], false, []);
  const isEnchanted = (game: G, permanent: any) =>
    game.battlefield.some((other: any) => other.attached === permanent.id && sub(game, other, 'Aura'));
  // Puts cards on the bottom of a library in an order their owner chooses.
  const bottomOrdered = (game: G, playerIndex: number, cards: any[]) => {
    const { library } = game.players[playerIndex];
    if (cards.length < 2) {
      library.push(...cards);
      return;
    }
    game.choose(
      playerIndex,
      'List these cards in the order they go on the bottom of your library, the first one uppermost.',
      cards.map(card => ({ id: card.id, label: card.name })),
      cards.length,
      cards.length,
      (ids: string[]) => library.push(...ids.map(id => cards.find(card => card.id === id))),
    );
  };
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

  defineCard('Plant Beans', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => game.bump(ctx.ctrl, 'extraLand')),
    ),
  );
  finished('Beanstalk Wurm // Plant Beans');
  defineCard('Fetch Quest', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const fits = mill(game, ctx.ctrl, 7).filter((card: any) =>
          ['creature', 'enchantment', 'land'].some(type => def(card.name).types.includes(type)),
        );
        game.pickCards(
          ctx.ctrl,
          'Put a creature, enchantment or land card from among the milled cards onto the battlefield.',
          fits,
          1,
          1,
          ([card]: any[]) => card && game.enter(card, ctx.ctrl),
        );
      }),
    ),
  );
  defineCard('Bramble Familiar // Fetch Quest', cardDef => {
    const line = row(cardDef, 'Discard');
    ability(
      cardDef,
      line,
      {
        mana: '{1}{G}',
        tap: true,
        extra: {
          can: (game: G, _self: any, playerIndex: number) => game.players[playerIndex].hand.length > 0,
          pay: (game: G, _self: any, playerIndex: number, _paid: any, next: () => void) =>
            game.pickCards(
              playerIndex,
              'Discard a card.',
              [...game.players[playerIndex].hand],
              1,
              1,
              (cards: any[]) => {
                game.discardCards(playerIndex, cards);
                next();
              },
            ),
        },
      },
      makeMode(after(line), [], { op: 'bounce', t: 'self' }),
    );
  });
  defineCard('Brave the Wilds', cardDef => {
    withBargain(cardDef);
    extend(
      cardDef,
      [battlefield('land you control', { optional: true })],
      () => [
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!ctx.kicked || !land) {
            return;
          }
          land.perma = [
            ...(land.perma ?? []),
            { p: 0, t: 0, kws: ['haste'], add: ['creature', 'Elemental'], base: [3, 3] },
          ];
        }),
      ],
      true,
    );
    // The land is targeted exactly when the spell is bargained.
    hooks(cardDef).check = (game, playerIndex, choice) => {
      if (!choice.kicked) {
        return choice.targets[0] ? 'The land is targeted only when the spell is bargained.' : null;
      }
      return choice.targets[0] || !game.lands(playerIndex).length
        ? null
        : 'A bargained cast targets a land you control.';
    };
  });
  defineCard('Commune with Nature', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 5);
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. You may reveal a creature card and put it into your hand.`,
          top.filter((card: any) => def(card.name).types.includes('creature')),
          0,
          1,
          ([card]: any[]) => {
            if (card) {
              player.hand.push(card);
              game.event(`${player.name} reveals ${card.name} and puts it into their hand.`);
            }
            bottomOrdered(
              game,
              ctx.ctrl,
              top.filter((other: any) => other !== card),
            );
          },
        );
      }),
    ),
  );
  defineCard('Curse of the Werefox', cardDef => {
    const [, then] = row(cardDef).split('. When you do, ');
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const host = game.perm(ctx.targets[0]);
        // ponytail: createRole's return is empty while a token replacement waits on a choice, so the host is checked.
        if (!host || !game.here(host) || !game.isCreature(host)) {
          return;
        }
        createRole(game, ctx.ctrl, 'Monster', host);
        reflex(
          game,
          ctx,
          makeMode(
            then,
            [foe(true)],
            fn((_game, inner) => {
              const other = game.perm(inner.targets[0]);
              if (other && game.here(host)) {
                fight(game, host, other);
              }
            }),
          ),
        );
      }),
    );
  });
  defineCard('Elvish Archivist', cardDef => {
    const entering =
      (type: string): NonNullable<Trigger['when']> =>
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && game.hasType(event.perm, type);
    const first = row(cardDef, 'artifacts');
    const second = row(cardDef, 'enchantments');
    when(
      cardDef,
      'enters',
      makeMode(rest(first), [], { op: 'counters', n: 2, t: 'self', kind: '+1/+1' }),
      entering('artifact'),
      true,
    );
    when(cardDef, 'enters', makeMode(rest(second), [], { op: 'draw', n: 1 }), entering('enchantment'), true);
  });
  defineCard('Feral Encounter', cardDef => {
    const sentences = row(cardDef).split('. ');
    const later = sentences.at(-1)!;
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.splice(0, 5);
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. You may exile a creature card, which you may cast this turn.`,
          top.filter((card: any) => def(card.name).types.includes('creature')),
          0,
          1,
          ([card]: any[]) => {
            if (card) {
              top.splice(top.indexOf(card), 1);
              player.exile.push(card);
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, spellOnly: true });
              game.event(`${player.name} exiles ${card.name} and may cast it this turn.`);
            }
            game.bottomRandom(ctx.ctrl, top);
          },
        );
      }),
      fn((game, ctx) => {
        let used = false;
        game.turnTrigs.push({
          on: 'eachCombat',
          // The delayed trigger takes targets, so it is queued here as an ability of its own.
          test: () => {
            if (used) {
              return false;
            }
            used = true;
            reflex(
              game,
              ctx,
              makeMode(
                later.slice(later.indexOf(', ') + 2),
                [battlefield('creature you control'), foe(true)],
                fn((_game, inner) => {
                  const [own, other] = inner.targets.map((id: string | null) => game.perm(id));
                  if (own && other) {
                    game.damagePerm(other, game.power(own), game.kws(own), own.ctrl, own);
                  }
                }),
              ),
            );
            return false;
          },
          ctrl: ctx.ctrl,
          name: cardDef.name,
          text: later,
          fn: () => {},
        });
      }),
    );
  });
  defineCard('Guard Change', cardDef => whole(cardDef, [battlefield('creature you control')], roleFx('Monster')));
  finished('Ferocious Werefox // Guard Change');
  defineCard('Gruff Triplets', cardDef => {
    when(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          // Copies of it as it last existed if it has left (CR 608.2h), both made in one event.
          const self = game.perm(ctx.source) ?? ctx.ev?.perm;
          if (!self || self.token) {
            return;
          }
          game.createTokens(ctx.ctrl, [{ copyOf: self, n: 2 }]);
        }),
      ),
      (_game, self, event) => event.perm === self && !self.token,
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const n = game.lki(ctx.source)?.power ?? 0;
          for (const creature of creatures(game, ctx.ctrl)) {
            if (game.defOf(creature).name === cardDef.name) {
              game.putCounters(creature, '+1/+1', n);
            }
          }
        }),
      ),
    );
  });
  defineCard('Hamlet Glutton', cardDef => {
    withBargain(cardDef);
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 2 : 0);
  });
  defineCard('Howling Galefang', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        game.players
          .flatMap((player: any) => player.exile)
          .some((card: any) => card.owner === source.ctrl && hasAdventure(def(card.name))) && { kws: ['haste'] },
    ),
  );
  defineCard("The Huntsman's Redemption", cardDef => {
    const chapter = (has: string) => after(row(cardDef, has).replace(' — ', ': '));
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter('sacrifice'),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a creature.',
            creatures(game, ctx.ctrl).filter((creature: any) => game.canSacrifice(creature)),
            0,
            1,
            ([chosen]: any[]) => {
              if (!chosen || !game.sacrifice(chosen)) {
                return;
              }
              searchRevealed(
                game,
                ctx.ctrl,
                'a creature or basic land card',
                found => found.types.includes('creature') || (found.basic && found.types.includes('land')),
                card => game.players[ctx.ctrl].hand.push(card),
              );
            },
          ),
        ),
      ),
      { chapters: [2] },
    );
    // Two different targets: the slots share a group, so one creature cannot fill both.
    const any = battlefield('creature', { optional: true, group: 'two' });
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter('trample'),
        [any, any],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              eot(permanent, { p: 2, t: 2, kws: ['trample'] });
            }
          }
        }),
      ),
      { chapters: [3] },
    );
  });
  defineCard("Night of the Sweets' Revenge", cardDef => {
    boost(
      cardDef,
      (game, source, permanent) => permanent.ctrl === source.ctrl && sub(game, permanent, 'Food') && { mana: [['G']] },
    );
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{5}{G}{G}', sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const n = foods(game, ctx.ctrl);
          for (const creature of creatures(game, ctx.ctrl)) {
            eot(creature, { p: n, t: n });
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Redtooth Genealogist', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('another creature you control')], roleFx('Royal')),
    ),
  );
  defineCard('Redtooth Vanguard', cardDef => {
    const text = rest(row(cardDef, 'Whenever'));
    const [, then] = text.split('. If you do, ');
    cardDef.gyTrigs = [
      {
        on: 'enters',
        when: (game, self, event) => event.perm.ctrl === self.ctrl && isEnchantment(game, event.perm),
        modes: [
          makeMode(
            text,
            [],
            payThen(
              '{2}',
              makeMode(
                then,
                [],
                fn((game, ctx) => {
                  if (game.same(ctx.ev.ref)) {
                    game.move(ctx.ev.card, 'hand');
                  }
                }),
              ),
            ),
          ),
        ],
      },
    ];
  });
  defineCard('Return from the Wilds', cardDef =>
    spell(
      cardDef,
      ...pairs(
        clean(cardDef)
          .split('\n')
          .filter(line => line.startsWith('• '))
          .map(line => scripted(line.slice(2))),
      ),
    ),
  );
  defineCard('Royal Treatment', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      { op: 'pump', t: 0, p: 0, tt: 0, kws: ['hexproof'] },
      roleFx('Royal'),
    ),
  );
  defineCard('Sentinel of Lost Lore', cardDef => {
    const lines = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const exiled = (desc: string, whose: (ctrl: number) => number): TargetSpec => ({
      zone: 'gy',
      desc,
      pick: (game, ctrl) =>
        game.players[whose(ctrl)].exile.filter((card: any) => hasAdventure(def(card.name))).map((card: any) => card.id),
    });
    const send = (to: 'hand' | 'bottom') =>
      fn((game, ctx) => {
        const card = game.players
          .flatMap((player: any) => player.exile)
          .find((each: any) => each.id === ctx.targets[0]);
        if (!card) {
          return;
        }
        game.grants.delete(card.id);
        game.move(card, to);
      });
    const base = [
      makeMode(lines[0], [exiled('a card you own in exile that has an Adventure', ctrl => ctrl)], send('hand')),
      makeMode(
        lines[1],
        [exiled("a card you don't own in exile that has an Adventure", ctrl => 1 - ctrl)],
        send('bottom'),
      ),
      makeMode(
        lines[2],
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) {
            return;
          }
          for (const card of [...game.players[who].graveyard]) {
            game.move(card, 'exile');
          }
          game.event(`${game.pname(who)}'s graveyard is exiled.`);
        }),
      ),
    ];
    const [own, theirs, yard] = base;
    trig(cardDef, 'etb', [
      ...base,
      both(own, theirs),
      both(own, yard),
      both(theirs, yard),
      both(both(own, theirs), yard),
    ]);
  });
  defineCard('Skybeast Tracker', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Food')),
      ),
      youCast((_cardDef, event) => spellMv(event) >= 5),
    ),
  );
  defineCard('Tanglespan Lookout', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'draw', n: 1 }),
      (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Aura'),
    ),
  );
  defineCard('Thunderous Debut', cardDef => {
    withBargain(cardDef);
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const player = game.players[ctx.ctrl];
        const top = player.library.slice(0, 20);
        game.pickCards(
          ctx.ctrl,
          `You look at ${names(top)}. You may reveal up to two creature cards.`,
          top.filter((card: any) => def(card.name).types.includes('creature')),
          0,
          2,
          (cards: any[]) => {
            for (const card of cards) {
              if (!game.take(card)) {
                continue;
              }
              if (ctx.kicked) {
                game.enter(card, ctx.ctrl);
              } else {
                player.hand.push(card);
              }
            }
            if (cards.length) {
              game.event(`${player.name} reveals ${names(cards)}.`);
            }
            game.shuffle(player.library);
          },
        );
      }),
    );
  });
  defineCard('Troublemaker Ouphe', cardDef =>
    bargainedEtb(cardDef, scripted(rest(row(cardDef, 'enters')).replace(/^if it was bargained, e/, 'E'))),
  );
  defineCard('Verdant Outrider', cardDef => {
    const line = row(cardDef, 'blocked');
    ability(
      cardDef,
      line,
      { mana: '{1}{G}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { kws: ['daunt'] });
          }
        }),
      ),
    );
  });
  defineCard('Welcome to Sweettooth', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'counters').replace(' — ', ': ')),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.putCounters(permanent, '+1/+1', 1 + foods(game, ctx.ctrl));
          }
        }),
      ),
      { chapters: [3] },
    ),
  );

  // ------------------------------------------------------------------ multicolour

  defineCard("The Apprentice's Folly", cardDef => {
    const nameOf = (game: G, permanent: any) => game.defOf(permanent).name;
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'copy').replace(' — ', ': ')),
        [
          pickOf(
            'a nontoken creature you control whose name no token you control has',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl &&
              !permanent.token &&
              game.isCreature(permanent) &&
              !mine(game, ctrl, other => other.token && nameOf(game, other) === nameOf(game, permanent)).length,
          ),
        ],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          // The exceptions are part of the copy's copiable values (CR 707.9b), so a copy of the token has them too.
          game.copyToken(original, ctx.ctrl, {
            except: { legendary: false, also: { subtypes: ['Reflection'], keywords: ['haste'] } },
          });
        }),
      ),
      { chapters: [1, 2] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        after(row(cardDef, 'Sacrifice').replace(' — ', ': ')),
        [],
        fn((game, ctx) => {
          game.sacrificeAll(mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Reflection')));
        }),
      ),
      { chapters: [3] },
    );
  });
  defineCard('Ash, Party Crasher', cardDef => {
    withCelebration(cardDef);
    when(
      cardDef,
      'attacks',
      makeMode(rest(row(cardDef, 'Celebration')), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }),
      (game, self, event) => event.perm === self && celebrating(game, self.ctrl),
    );
  });
  defineCard('Faunsbane Troll', cardDef => {
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], roleFx('Monster', 'self')));
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      {
        mana: '{1}',
        extra: sacOne(
          'an Aura attached to it',
          (game, other, self) => other.attached === self.id && sub(game, other, 'Aura'),
        ),
      },
      makeMode(
        after(line),
        [foe()],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const other = game.perm(ctx.targets[0]);
          if (!other) {
            return;
          }
          eot(other, { kws: ['exile instead'] });
          if (self) {
            fight(game, self, other);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Neva, Stalked by Nightmares', cardDef =>
    when(
      cardDef,
      'leaves',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }, scryFx(1)),
      enchantmentBuried,
    ),
  );
  defineCard('Obyra, Dreaming Duelist', cardDef =>
    when(
      cardDef,
      'enters',
      scripted(rest(row(cardDef, 'Whenever')).replace(/^e/, 'E')),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Faerie'),
    ),
  );
  defineCard('Syr Armont, the Redeemer', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [battlefield('another creature you control')], roleFx('Monster')),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.isCreature(permanent) && isEnchanted(game, permanent) && { p: 1, t: 1 },
    );
  });
  defineCard('Talion, the Kindly Lord', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        'Choose a number between 1 and 10.',
        Array.from({ length: 10 }, (_item, i) => ({ id: String(i + 1), label: String(i + 1) })),
        1,
        1,
        ([id]: string[]) => {
          enter({ note: +id });
          game.event(`${game.pname(ctrl)} chooses ${id}.`);
        },
      );
    // A spell's power and toughness, worked out the way the card defines them when an ability does.
    const spellStats = (game: G, event: any): number[] => {
      const cast: CardDef = event.d;
      if (!cast.types.includes('creature') && cast.power === undefined) {
        return [];
      }
      const pseudo = { id: '', card: event.item.card, ctrl: event.player, counters: {}, mods: [], used: {} };
      if (cast.h?.base) {
        return cast.h.base(game, pseudo);
      }
      const artifacts = () =>
        creatures(game, event.player).filter((creature: any) => game.hasType(creature, 'artifact')).length;
      return [cast.cda === 'artifactCreatures' ? artifacts() : (cast.power ?? 0), cast.toughness ?? 0];
    };
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          game.life(ctx.ev.player, -2);
          game.draw(ctx.ctrl, 1);
        }),
      ),
      (game, self, event) =>
        event.player !== self.ctrl &&
        self.note !== undefined &&
        [spellMv(event), ...spellStats(game, event)].includes(self.note),
    );
  });
  defineCard('Totentanz, Swarm Piper', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(rest(row(cardDef, 'dies')), [], ratFx()),
      (_game, self, event) => event.perm.ctrl === self.ctrl && (event.perm === self || !event.perm.token),
    ),
  );
  defineCard('Yenna, Redtooth Regent', cardDef => {
    const line = row(cardDef, 'copy');
    ability(
      cardDef,
      line,
      { mana: '{2}', tap: true },
      makeMode(
        after(line),
        [
          pickOf(
            'an enchantment you control whose name no other permanent you control has',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl &&
              isEnchantment(game, permanent) &&
              !mine(game, ctrl, other => other !== permanent && game.defOf(other).name === game.defOf(permanent).name)
                .length,
          ),
        ],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          // Once, however many tokens a replacement makes of it, and as the token enters however late that is.
          let done = false;
          const afterEntering = (token: any) => {
            if (done || !sub(game, token, 'Aura')) {
              return;
            }
            done = true;
            const self = game.perm(ctx.source);
            if (self) {
              game.untap(self);
            }
            scry(game, ctx.ctrl, 2);
          };
          const create = (attachTo?: string) =>
            game.createTokens(ctx.ctrl, [
              { copyOf: original, n: 1, nonLegend: true, opts: { attachTo, afterEntering } },
            ]);
          const { enchant } = game.defOf(original);
          if (!enchant) {
            create();
            return;
          }
          // A token copy of an Aura enters attached to something it could enchant, which its controller chooses, or
          // is not created.
          const hosts = game.battlefield.filter((permanent: any) => game.matches(enchant, permanent, ctx.ctrl));
          game.pickPerms(ctx.ctrl, 'Choose what the token enters attached to.', hosts, 1, 1, ([host]: any[]) => {
            if (host) {
              create(host.id);
            }
          });
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Seek Thrills', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        for (const card of mill(game, ctx.ctrl, 7)) {
          if (hasAdventure(def(card.name))) {
            game.move(card, 'hand');
          }
        }
      }),
    ),
  );
  defineCard('Beluna Grandsquall // Seek Thrills', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, cast) =>
      playerIndex === source.ctrl && isPermanent(cast) && hasAdventure(cast) ? -1 : 0;
  });
  defineCard("Can't Wake Up", cardDef =>
    whole(
      cardDef,
      [{ zone: 'player' }],
      fn((game, ctx) => {
        const who = playerOf(ctx.targets[0]);
        if (who !== undefined) {
          mill(game, who, 4);
        }
      }),
    ),
  );
  defineCard("Cruel Somnophage // Can't Wake Up", cardDef => {
    hooks(cardDef).base = game => {
      const n = game.players
        .flatMap((player: any) => player.graveyard)
        .filter((card: any) => def(card.name).types.includes('creature')).length;
      return [n, n];
    };
  });
  defineCard('Have for Dinner', cardDef =>
    whole(
      cardDef,
      [],
      // Both tokens in one event.
      fn((game, ctx) =>
        game.createTokens(ctx.ctrl, [
          { name: human(), n: 1 },
          { name: 'Food', n: 1 },
        ]),
      ),
    ),
  );
  defineCard('Devouring Sugarmaw // Have for Dinner', cardDef =>
    when(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          const fodder = mine(
            game,
            ctx.ctrl,
            permanent =>
              (permanent.token || game.hasType(permanent, 'artifact') || isEnchantment(game, permanent)) &&
              game.canSacrifice(permanent),
          );
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice an artifact, an enchantment or a token. If you do not, this creature is tapped.',
            fodder,
            0,
            1,
            ([chosen]: any[]) => {
              if (chosen && game.sacrifice(chosen)) {
                return;
              }
              const self = game.perm(ctx.source);
              if (self) {
                game.tap(self);
              }
            },
          );
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    ),
  );

  // ------------------------------------------------------------------ two-colour adventurers

  const threaten = (game: G, ctx: Ctx, permanent: any) => {
    game.gainControl(permanent, ctx.ctrl, true);
    game.untap(permanent);
    eot(permanent, { kws: ['haste'] });
  };
  const isFodder = (game: G, permanent: any) =>
    permanent.token || game.hasType(permanent, 'artifact') || isEnchantment(game, permanent);
  const hasBig = (game: G, playerIndex: number) =>
    creatures(game, playerIndex).some((creature: any) => game.power(creature) >= 4);

  defineCard("Imodane's Recruiter // Train Troops", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (const creature of creatures(game, ctx.ctrl)) {
            eot(creature, { p: 1, kws: ['haste'] });
          }
        }),
      ),
    ),
  );
  defineCard('Birthright Boon', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        searchRevealed(
          game,
          ctx.ctrl,
          'an Aura or Equipment card',
          found => found.subtypes.includes('Aura') || found.subtypes.includes('Equipment'),
          card => game.players[ctx.ctrl].hand.push(card),
        ),
      ),
    ),
  );
  defineCard('Kellan, the Fae-Blooded // Birthright Boon', cardDef =>
    boost(cardDef, (game, source, permanent) => {
      if (permanent === source || permanent.ctrl !== source.ctrl || !game.isCreature(permanent)) {
        return false;
      }
      const n = game.battlefield.filter(
        (other: any) => other.attached === source.id && sub(game, other, 'Aura', 'Equipment'),
      ).length;
      return n > 0 && { p: n };
    }),
  );
  defineCard('Stolen Goodies', cardDef => {
    // One slot for each counter, so naming a creature in two slots gives it two of the three.
    // At least one target, since all three counters are given out.
    const own = battlefield('creature you control', { optional: true });
    whole(
      cardDef,
      [{ ...own, optional: false }, own, own],
      fn((game, ctx) => {
        for (const id of new Set(ctx.targets.filter(Boolean))) {
          const permanent = game.perm(id);
          const n = ctx.targets.filter((other: string | null) => other === id).length;
          if (permanent) {
            game.putCounters(permanent, '+1/+1', n);
          }
        }
      }),
    );
  });
  defineCard('Picnic Ruiner // Stolen Goodies', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { kws: ['double strike'] });
          }
        }),
      ),
      (game, self, event) => event.perm === self && hasBig(game, self.ctrl),
    ),
  );
  defineCard('Hare Raising', cardDef =>
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const n = creatures(game, ctx.ctrl).length;
        if (permanent) {
          eot(permanent, { p: n, t: n, kws: ['vigilance'] });
        }
      }),
    ),
  );
  defineCard('Pollen-Shield Hare // Hare Raising', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token && permanent.ctrl === source.ctrl && game.isCreature(permanent) && { p: 1, t: 1 },
    ),
  );
  defineCard('Scalding Viper // Steam Clean', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.player, 1, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
      (_game, self, event) => event.player !== self.ctrl && spellMv(event) <= 3,
    ),
  );
  defineCard('Cleave Shadows', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        for (const creature of creatures(game, 1 - ctx.ctrl)) {
          eot(creature, { p: -1, t: -1 });
        }
      }),
    ),
  );
  finished('Shrouded Shepherd // Cleave Shadows');
  defineCard('Take It Back', cardDef =>
    whole(
      cardDef,
      [onStack('a spell', (item: any) => item.kind === 'spell')],
      fn((game, ctx) => {
        const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
        if (!item) {
          return;
        }
        game.stack = game.stack.filter((entry: any) => entry !== item);
        // CR 702.34a: a flashback (or harmonize) spell is exiled instead of going anywhere else as it leaves the stack.
        // ponytail: exileAfter also marks permissions that only replace the graveyard; none of those is in this pool.
        const where = item.exileAfter ? 'exile' : 'hand';
        if (item.card && !item.copy) {
          game.players[item.card.owner][where].push(item.card);
        }
        game.event(`${item.name} ${where === 'hand' ? "returns to its owner's hand" : 'is exiled'}.`);
      }),
    ),
  );
  finished('Spellscorn Coven // Take It Back');
  defineCard('Tempest Hart // Scan the Clouds', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever')).replace(/^p/, 'P')),
      youCast((_cardDef, event) => spellMv(event) >= 5),
    ),
  );
  defineCard('Swift Spiral', cardDef =>
    whole(
      cardDef,
      [pickOf('a nontoken creature', (game, permanent) => !permanent.token && game.isCreature(permanent))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const { card } = permanent;
        game.leave(permanent, 'exile');
        game.later(ctx.ctrl, cardDef.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
          if (game.players[card.owner].exile.includes(card) && game.take(card)) {
            game.enter(card, card.owner);
          }
        });
      }),
    ),
  );
  finished('Twining Twins // Swift Spiral');

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Candy Trail', cardDef => trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], scryFx(2))));
  defineCard("Eriette's Tempting Apple", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            threaten(game, ctx, permanent);
          }
        }),
      ),
    ),
  );
  defineCard("Hylda's Crown of Winter", cardDef => {
    // One ability with two prices: {1} on an opponent's turn and nothing on your own.
    const line = row(cardDef, 'Tap target');
    const tapper = makeMode(after(line), [battlefield('creature')], { op: 'tap', t: 0 });
    ability(cardDef, line, { mana: '{1}', tap: true }, tapper, {
      only: (game, _self, playerIndex) =>
        game.active === playerIndex ? 'During your turn this ability costs {1} less: use the cheaper listing.' : null,
    });
    ability(cardDef, line, { tap: true }, tapper, {
      only: (game, _self, playerIndex) =>
        game.active === playerIndex ? null : 'The reduced cost applies only during your turn.',
    });
    const second = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      second,
      { mana: '{3}', sac: true },
      makeMode(
        after(second),
        [],
        fn((game, ctx) =>
          game.draw(ctx.ctrl, creatures(game, 1 - ctx.ctrl).filter((creature: any) => creature.tapped).length),
        ),
      ),
    );
  });
  defineCard('The Irencrag', cardDef => {
    const everflame = namedToken("Everflame, Heroes' Legacy", {
      token: false,
      manaCost: cardDef.manaCost,
      cost: cardDef.cost,
      mv: cardDef.mv,
      typeLine: 'Legendary Artifact — Equipment',
      types: ['artifact'],
      subtypes: ['Equipment'],
      legendary: true,
      equip: parseCost('{3}'),
      attach: { p: 3, t: 3, kws: [] },
      text: 'What The Irencrag becomes: an Equipment that gives its creature +3/+3, with equip {3}.',
    });
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.may(ctx.ctrl, `Have ${game.label(self)} become ${everflame}?`, () => game.become(self, everflame));
        }),
      ),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && game.isLegendary(event.perm),
    );
  });
  defineCard('Syr Ginger, the Meal Ender', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        mine(game, 1 - source.ctrl, other => game.hasType(other, 'planeswalker')).length > 0 && {
          kws: ['trample', 'hexproof', 'haste'],
        },
    );
    when(
      cardDef,
      'leaves',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }, scryFx(1)),
      (game, self, event) =>
        event.to === 'graveyard' &&
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        game.hasType(event.perm, 'artifact'),
    );
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      {
        mana: '{2}',
        tap: true,
        // Sacrificing it is part of the cost; its power is noted as it goes.
        extra: {
          can: (game: G, self: any) => game.canSacrifice(self),
          pay: (game: G, self: any, _playerIndex: number, paid: any, next: () => void) => {
            Object.assign(paid, { power: game.power(self) });
            game.leave(self, 'graveyard');
            next();
          },
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, ctx.paid?.power ?? 0)),
      ),
    );
  });
  defineCard('Three Bowls of Porridge', cardDef => {
    const lines = clean(cardDef).split('\n');
    const bullets = lines.filter(line => line.startsWith('• ')).map(line => line.slice(2));
    ability(cardDef, lines.join(' '), { mana: '{2}', tap: true }, [
      makeMode(bullets[0], [battlefield('creature')], { op: 'damage', n: 2, t: 0 }),
      makeMode(bullets[1], [battlefield('creature')], { op: 'tap', t: 0 }),
      makeMode(bullets[2], [], { op: 'sacSelf' }, { op: 'life', n: 3 }),
    ]);
    withModeOnce(cardDef);
  });
  defineCard('Crystal Grotto', cardDef => trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], scryFx(1))));

  // ------------------------------------------------------------------ the cards outside the main set

  defineCard('Lady of Laughter', cardDef => {
    withCelebration(cardDef);
    when(
      cardDef,
      'endStep',
      makeMode(rest(row(cardDef, 'Celebration')), [], { op: 'draw', n: 1 }),
      (game, self, event) => event.player === self.ctrl && celebrating(game, self.ctrl),
    );
  });
  defineCard('Pests of Honor', cardDef =>
    celebrationCombat(cardDef, [], { op: 'counters', n: 1, t: 'self', kind: '+1/+1' }),
  );
  defineCard('Storyteller Pixie', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'draw', n: 1 }),
      youCast(cast => cast.subtypes.includes('Adventure')),
    ),
  );
  defineCard('Malevolent Witchkite', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const fodder = mine(game, ctx.ctrl, permanent => isFodder(game, permanent) && game.canSacrifice(permanent));
          game.pickPerms(
            ctx.ctrl,
            'Sacrifice any number of artifacts, enchantments and tokens, then draw that many cards.',
            fodder,
            0,
            fodder.length,
            (chosen: any[]) => {
              game.sacrificeAll(chosen);
              game.draw(ctx.ctrl, chosen.length);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Old Flitterfang', cardDef =>
    when(
      cardDef,
      'eachEnd',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Food')),
      ),
      game => (game.players[0].stats.died ?? 0) > 0,
    ),
  );
  defineCard('Become Brutes', cardDef => {
    const any = battlefield('creature');
    whole(
      cardDef,
      [any, { ...any, optional: true }],
      fn((game, ctx) => {
        const hosts = ctx.targets.map((id: string | null) => game.perm(id)).filter(Boolean);
        for (const permanent of hosts) {
          eot(permanent, { kws: ['haste'] });
        }
        // All the Roles in one token event (createRole would make one event per creature).
        const roles = hosts
          .filter((permanent: any) => game.isCreature(permanent))
          .map((permanent: any) => ({ name: 'Monster Role', n: 1, opts: { attachTo: permanent.id } }));
        if (roles.length) {
          game.createTokens(ctx.ctrl, roles);
        }
      }),
    );
    different(cardDef);
  });
  defineCard('Charging Hooligan', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const attackers = (game.combat?.attackers ?? []).map((attack: any) => game.perm(attack.id)).filter(Boolean);
          if (!self) {
            return;
          }
          eot(self, { p: attackers.length });
          if (attackers.some((attacker: any) => sub(game, attacker, 'Rat'))) {
            eot(self, { kws: ['trample'] });
          }
        }),
      ),
    ),
  );
  defineCard('Ogre Chitterlord', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      ratFx(2),
      fn((game, ctx) => {
        const rats = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Rat'));
        if (rats.length >= 5) {
          for (const each of rats) {
            eot(each, { p: 2 });
          }
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Intrepid Trufflesnout // Go Hog Wild', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, 'Food')),
      ),
      (game, self, event) => event.perm === self && game.combat?.attackers.length === 1,
    ),
  );
  defineCard('Provisions Merchant', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a Food.',
            mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Food') && game.canSacrifice(permanent)),
            0,
            1,
            ([food]: any[]) => {
              if (!food || !game.sacrifice(food)) {
                return;
              }
              for (const attack of game.combat?.attackers ?? []) {
                const attacker = game.perm(attack.id);
                if (attacker) {
                  eot(attacker, { p: 1, t: 1, kws: ['trample'] });
                }
              }
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Wildwood Mentor', cardDef => {
    when(
      cardDef,
      'enters',
      scripted(rest(row(cardDef, 'token')).replace(/^p/, 'P')),
      (_game, self, event) => event.perm.token && event.perm.ctrl === self.ctrl,
    );
  });

  defineCard('Edgewall Inn', cardDef => {
    noteAsEnters(cardDef, `Choose a color for ${cardDef.name}.`, () => ['W', 'U', 'B', 'R', 'G']);
    cardDef.mana.push({ colors: ['chosen'] });
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: '{3}', tap: true, sac: true },
      makeMode(
        after(line),
        [graveyardTarget('a card that has an Adventure in your graveyard', found => hasAdventure(found), true)],
        { op: 'raise', t: 0 },
      ),
    );
  });

  // ------------------------------------------------------------------ cards finished once the engine grew

  // The creatures that attacked this turn, each counted once, including those that have left since.
  const attackedThisTurn = (game: G) => new Set(game.turnLog.attacks.map((attack: any) => attack.perm)).size;
  // "For as long as it remains exiled": over once the card leaves exile, or is exiled anew after the permission.
  const whileExiled = (game: G, card: any) => {
    const { turn } = game;
    const records = (inner: G) => inner.putIntoExile(card.owner).filter((record: any) => record.card === card).length;
    const before = records(game);
    let over = false;
    return (inner: G) => {
      over ||= !inner.players[card.owner].exile.includes(card) || records(inner) > (inner.turn === turn ? before : 0);
      return over;
    };
  };
  // Exiles cards and lets a player play them for as long as each remains exiled, and until `until` if it is given.
  const exileToPlay = (game: G, cards: any[], player: number, until?: (inner: G) => boolean) => {
    for (const card of cards) {
      if (!game.take(card)) {
        continue;
      }
      game.players[card.owner].exile.push(card);
      const exiled = whileExiled(game, card);
      game.grant(card, { by: player, zone: 'exile', ends: (inner: G) => exiled(inner) || !!until?.(inner) });
    }
    game.event(`${names(cards)} ${cards.length === 1 ? 'is' : 'are'} exiled; ${game.pname(player)} may play them.`);
  };
  // The 1/1 blue Faerie with flying that can block only creatures with flying, with its text from the card.
  let faerieName: string | undefined;
  const faerie = (cardDef: CardDef) => {
    const text = cardDef.text.match(/"([^"]+)"/)?.[1] ?? '';
    faerieName ??= namedToken('Faerie 1/1 flying (Eldraine)', {
      types: ['creature'],
      subtypes: ['Faerie'],
      colors: ['U'],
      typeLine: 'Token Creature — Faerie',
      power: 1,
      toughness: 1,
      keywords: ['flying'],
      text: `Flying\n${text}`,
      h: {
        block: (game, source, attacker, blocker) =>
          blocker === source && !game.kws(attacker).has('flying') ? `${game.label(source)}: ${text}` : null,
      },
    });
    return faerieName;
  };
  const makeFaeries = (game: G, ctx: Ctx, cardDef: CardDef, n: number) =>
    make(game, ctx, { op: 'token', tapped: false, theirs: false, token: faerie(cardDef) }, n);

  defineCard('Archon of the Wild Rose', cardDef => {
    // Other creatures you control that are enchanted by an Aura you control.
    const covered = (game: G, source: any, permanent: any) =>
      permanent !== source &&
      permanent.ctrl === source.ctrl &&
      game.isCreature(permanent) &&
      game.battlefield.some(
        (aura: any) => aura.attached === permanent.id && aura.ctrl === source.ctrl && sub(game, aura, 'Aura'),
      );
    hooks(cardDef).types = (game, source, permanent) => covered(game, source, permanent) && { base: [4, 4] };
    boost(cardDef, (game, source, permanent) => covered(game, source, permanent) && { kws: ['flying'] });
  });
  defineCard('Squeak By', cardDef => {
    const unblockable = body(cardDef)
      .split('. ')
      .find(part => part.includes('blocked'));
    whole(
      cardDef,
      [battlefield('creature you control')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        eot(permanent, { p: 1, t: 1 });
        game.restrict({
          until: thisTurn(game),
          block: (inner: G, blocker: any, attacker: any) =>
            attacker === permanent && inner.power(blocker) >= 3 ? `${inner.label(attacker)}: ${unblockable}` : null,
        });
      }),
    );
  });
  finished('Cheeky House-Mouse // Squeak By');
  defineCard('Cooped Up', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) => source.attached === permanent.id && { kws: ["can't attack or block"] },
    );
    const line = row(cardDef, 'Exile');
    ability(cardDef, line, { mana: '{2}{W}' }, makeMode(after(line), [], { op: 'exile', t: 'attached' }));
  });
  defineCard('Aquatic Alchemist // Bubble Up', cardDef =>
    when(
      cardDef,
      'cast',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.player === self.ctrl &&
        isSpellCard(event.d) &&
        game.turnLog.cast.filter(
          (cast: any) =>
            cast.player === self.ctrl && (cast.types.includes('instant') || cast.types.includes('sorcery')),
        ).length === 1,
    ),
  );
  defineCard('Into the Fae Court', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        game.draw(ctx.ctrl, 3);
        makeFaeries(game, ctx, cardDef, 1);
      }),
    ),
  );
  defineCard('Faerie Slumber Party', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        let theirs = false;
        for (const permanent of game.battlefield.filter((x: any) => game.isCreature(x))) {
          const { ctrl } = permanent;
          game.leave(permanent, 'hand');
          if (!game.here(permanent) && ctrl !== ctx.ctrl) {
            theirs = true;
          }
        }
        // With two players the one opponent either controlled a creature returned this way or did not.
        if (theirs) {
          makeFaeries(game, ctx, cardDef, 2);
        }
      }),
    ),
  );
  defineCard('Witchstalker Frenzy', cardDef => {
    hooks(cardDef).less = game => attackedThisTurn(game);
  });
  defineCard('Rowdy Research', cardDef => {
    hooks(cardDef).less = game => attackedThisTurn(game);
  });
  defineCard('Territorial Witchstalker', cardDef => {
    const strong = (game: G, me: number) => creatures(game, me).some((x: any) => game.power(x) >= 4);
    when(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'beginning of combat')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          // The "if" is asked again as the ability resolves (CR 603.4).
          if (source && strong(game, ctx.ctrl)) {
            eot(source, { p: 1, kws: ["can attack as though it didn't have defender"] });
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && strong(game, self.ctrl),
    );
  });
  defineCard('Experimental Confectioner', cardDef =>
    when(
      cardDef,
      'sacrificed',
      makeMode(
        rest(row(cardDef, 'sacrifice')),
        [],
        fn((game, ctx) => make(game, ctx, { op: 'token', tapped: false, theirs: false, token: rat() })),
      ),
      (_game, self, event) => event.player === self.ctrl && event.types.includes('Food'),
    ),
  );
  // A Restless land's ability that makes it a creature until end of turn; the compiler read the rest of the land.
  const restless = (name: string, become: Partial<Boost>, more: (cardDef: CardDef) => void = () => {}) =>
    defineCard(name, cardDef => {
      const line = row(cardDef, 'becomes');
      ability(
        cardDef,
        line,
        { mana: line.slice(0, line.indexOf(':')) },
        makeMode(
          after(line),
          [],
          fn((game, ctx) => {
            const source = game.perm(ctx.source);
            if (source) {
              eot(source, { add: ['creature'], ...become });
            }
          }),
        ),
      );
      more(cardDef);
    });
  restless('Restless Bivouac', { subs: ['Ox'], base: [2, 2], colors: ['R', 'W'] });
  restless('Restless Cottage', { subs: ['Horror'], base: [4, 4], colors: ['B', 'G'] });
  restless('Restless Fortress', { subs: ['Nightmare'], base: [1, 4], colors: ['W', 'B'] }, cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          // With two players the defending player is always the opponent.
          game.life(1 - ctx.ctrl, -2);
          game.life(ctx.ctrl, 2);
        }),
      ),
    ),
  );
  restless('Restless Vinestalk', { subs: ['Plant'], base: [5, 5], colors: ['G', 'U'], kws: ['trample'] });
  defineCard('Blossoming Tortoise', cardDef => {
    const dig = makeMode(
      rest(row(cardDef, 'Whenever')),
      [],
      fn((game, ctx) => {
        game.mill(ctx.ctrl, 3);
        const graveyard = game.players[ctx.ctrl].graveyard.filter((card: any) => isLand(def(card.name)));
        game.pickCards(
          ctx.ctrl,
          'Choose a land card to return to the battlefield tapped.',
          graveyard,
          1,
          1,
          ([card]: any[]) => {
            if (card && game.take(card)) {
              game.enter(card, ctx.ctrl, { tapped: true });
            }
          },
        );
      }),
    );
    // One ability with two trigger events.
    trig(cardDef, 'etb', dig);
    trig(cardDef, 'attacks', dig);
    hooks(cardDef).abilityTax = (game, source, playerIndex, holder) =>
      playerIndex === source.ctrl && holder.ctrl === source.ctrl && game.hasType(holder, 'land') ? -1 : 0;
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.hasType(permanent, 'land') && { p: 1, t: 1 },
    );
  });
  defineCard('Virtue of Strength // Garenbrig Growth', cardDef => {
    hooks(cardDef).manaMade = (game, source, event) => {
      const tapped = event.perm;
      if (event.player !== source.ctrl || !game.hasType(tapped, 'land') || !game.defOf(tapped).basic) {
        return undefined;
      }
      // Each Virtue triples the mana again, so the first of them adds what all of them together make.
      const all = [...game.holders('h:manaMade')].filter(
        (x: any) => x.ctrl === source.ctrl && game.defOf(x).name === cardDef.name,
      );
      if (all[0] !== source) {
        return undefined;
      }
      return Array.from({ length: 3 ** all.length - 1 }, () => event.produced).flat();
    };
  });

  defineCard('Goddric, Cloaked Reveler', cardDef => {
    withCelebration(cardDef);
    const quoted = row(cardDef, 'Celebration').match(/"([^"]+)"/)![1];
    const pump: Activated = {
      cost: { mana: parseCost(quoted.slice(0, quoted.indexOf(':'))) },
      text: quoted,
      modes: [
        makeMode(
          after(quoted),
          [],
          fn((game, ctx) => {
            for (const dragon of mine(game, ctx.ctrl, x => sub(game, x, 'Dragon'))) {
              eot(dragon, { p: 1 });
            }
          }),
        ),
      ],
    };
    const dragon = (game: G, source: any, permanent: any) => permanent === source && celebrating(game, source.ctrl);
    // Dragon replaces its creature types, as the card's reminder says.
    hooks(cardDef).types = (game, source, permanent) =>
      dragon(game, source, permanent) && { subs: ['Dragon'], base: [4, 4] };
    boost(
      cardDef,
      (game, source, permanent) => dragon(game, source, permanent) && { kws: ['flying'], abilities: [pump] },
    );
  });
  defineCard('Imodane, the Pyrohammer', cardDef =>
    when(
      cardDef,
      'damaged',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => game.exec({ op: 'damage', n: ctx.ev.n, each: 'opp' }, ctx)),
      ),
      (game, self, event) => {
        // A spell deals the damage itself: there is no permanent source, and its card is the spell's.
        const item = game.resolving;
        if (event.src || !event.by || !isSpellCard(event.by) || item?.kind !== 'spell' || item.ctrl !== self.ctrl) {
          return false;
        }
        const chosen = new Set(item.targets.filter(Boolean));
        return chosen.size === 1 && chosen.has(event.perm.id);
      },
    ),
  );
  defineCard('Virtue of Courage // Embereth Blaze', cardDef =>
    when(
      cardDef,
      'noncombatDamage',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const { n } = ctx.ev;
          game.may(ctx.ctrl, `Exile the top ${n} card(s) of your library? You may play them this turn.`, () =>
            exileToPlay(game, game.players[ctx.ctrl].library.slice(0, n), ctx.ctrl, thisTurn(game)),
          );
        }),
      ),
      (_game, self, event) => event.ctrl === self.ctrl && event.player !== self.ctrl,
    ),
  );
  defineCard('Johann, Apprentice Sorcerer', cardDef => {
    flag(cardDef, 'lookTop');
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const { library } = game.players[playerIndex];
      const top = library[0];
      if (!top || source.used.permit === game.turn) {
        return [];
      }
      const card = def(top.name);
      // An instant or sorcery spell: the card itself, or the half or face of it that is one, cast as that face.
      if (isSpellCard(card)) {
        return [{ c: top, zone: library, spellOnly: true, once: source }];
      }
      return (card.faces ?? [])
        .filter(face => isSpellCard(def(face)))
        .map(face => ({ c: top, zone: library, spellOnly: true, once: source, face }));
    };
  });
  defineCard('Likeness Looter', cardDef => {
    const line = row(cardDef, 'becomes a copy');
    const copying: Activated = {
      cost: { mana: parseCost('{X}') },
      sorcery: true,
      text: line,
      modes: [
        {
          ...makeMode(
            after(line),
            [graveyardTarget('a creature card in your graveyard', found => found.types.includes('creature'))],
            fn((game, ctx) => {
              const card = game.gyCard(ctx.targets[0]);
              const source = game.perm(ctx.source);
              if (!card || !source) {
                return;
              }
              game.becomeCopy(source, card.name, { except: { also: { keywords: ['flying'], activated: [copying] } } });
            }),
          ),
          check: (game, _ctrl, targets, _event, x) => {
            const card = game.gyCard(targets[0]);
            return card && def(card.name).mv !== x ? `${card.name} does not have mana value ${x}.` : null;
          },
          checkText: 'The card has mana value X.',
        },
      ],
    };
    cardDef.activated.push(copying);
  });
  // "Spells you cast this turn that are <colours> cost {X} less", where X is a count the turn keeps for the player.
  const scion = (name: string, colors: string[], stat: string) =>
    defineCard(name, cardDef => {
      const line = row(cardDef, '{T}');
      ability(
        cardDef,
        line,
        { tap: true },
        makeMode(
          after(line),
          [],
          fn((game, ctx) =>
            game.addRule(
              ctx.ctrl,
              cardDef.name,
              {
                h: {
                  tax: (inner: G, source: any, playerIndex: number, spellDef: CardDef) =>
                    playerIndex === source.ctrl && spellDef.colors.some(color => colors.includes(color))
                      ? -(inner.players[playerIndex].stats[stat] ?? 0)
                      : 0,
                },
              },
              thisTurn(game),
            ),
          ),
        ),
        { sorcery: true },
      );
    });
  scion('Rowan, Scion of War', ['B', 'R'], 'lifeLost');
  scion('Will, Scion of Peace', ['W', 'U'], 'lifeGained');
  defineCard('Burn Together', cardDef => {
    whole(
      cardDef,
      // One group, so the view marks the two slots distinct and the creature can't also be the other target.
      [
        battlefield('creature you control', { group: 'burn' }),
        { zone: 'any', desc: 'any other target', group: 'burn' },
      ],
      fn((game, ctx) => {
        const creature = game.perm(ctx.targets[0]);
        if (!creature) {
          return;
        }
        const n = game.power(creature);
        const victim = game.perm(ctx.targets[1]);
        const who = playerOf(ctx.targets[1]);
        if (victim) {
          game.damagePerm(victim, n, game.kws(creature), creature.ctrl, creature);
        } else if (who !== undefined) {
          game.damagePlayer(who, n, game.kws(creature), creature.ctrl, creature);
        }
        game.sacrifice(creature);
      }),
    );
  });
  defineCard('Callous Sell-Sword // Burn Together', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      const n = game.players[permanent.ctrl].stats['died:creature'] ?? 0;
      if (n) {
        game.putCounters(permanent, '+1/+1', n);
      }
    };
  });
  defineCard('Expensive Taste', cardDef =>
    whole(
      cardDef,
      [OPP],
      fn((game, ctx) => {
        const who = playerOf(ctx.targets[0]);
        if (who === undefined) {
          return;
        }
        const cards = game.players[who].library.slice(0, 2);
        game.exileFaceDown(cards, [ctx.ctrl]);
        for (const card of cards) {
          game.grant(card, { by: ctx.ctrl, zone: 'exile', ends: whileExiled(game, card) });
        }
      }),
    ),
  );
  finished('Decadent Dragon // Expensive Taste');
  defineCard('Mosswood Dreadknight // Dread Whispers', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          // "Your graveyard": a Dreadknight that went to another player's graveyard can't be cast this way.
          if (!game.players[ctx.ctrl].graveyard.includes(card)) {
            return;
          }
          // "Until the end of your next turn": over as that turn's cleanup step begins, or once it is no longer it.
          const me = ctx.ctrl;
          const key = `${me}:untap`;
          const seen = game.begun[key] ?? 0;
          game.grant(card, {
            by: me,
            zone: 'graveyard',
            face: cardDef.faces![0],
            spellOnly: true,
            ends: (inner: G) => (inner.begun[key] ?? 0) > seen && (inner.active !== me || inner.step === 'cleanup'),
          });
        }),
      ),
    ),
  );
  defineCard('Seek the Beast', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) =>
        exileToPlay(game, game.players[ctx.ctrl].library.slice(0, 2), ctx.ctrl, untilStep(game, 'end', ctx.ctrl)),
      ),
    ),
  );
  defineCard('Questing Druid // Seek the Beast', cardDef =>
    when(
      cardDef,
      'cast',
      // The colours in the condition are listed with commas, so the effect is what follows the last one.
      makeMode(row(cardDef, 'Whenever').split(', ').at(-1)!, [], { op: 'counters', t: 'self', n: 1 }),
      (_game, self, event) =>
        event.player === self.ctrl && event.d.colors.some((color: string) => ['W', 'U', 'B', 'R'].includes(color)),
    ),
  );
  defineCard("Agatha's Soul Cauldron", cardDef => {
    hooks(cardDef).anyColor = (_game, source, playerIndex, tags) =>
      playerIndex === source.ctrl && tags.includes('ability') && tags.includes('source:creature');
    hooks(cardDef).abilitiesOf = (game, source, permanent) => {
      if (permanent.ctrl !== source.ctrl || !game.isCreature(permanent) || !permanent.counters['+1/+1']) {
        return undefined;
      }
      const exiled = (source.held ?? []).filter(
        (card: any) => game.players[card.owner].exile.includes(card) && def(card.name).types.includes('creature'),
      );
      return exiled.length ? { names: exiled.map((card: any) => card.name) } : undefined;
    };
    const line = row(cardDef, '{T}');
    const [first, then] = after(line).split(/(?<=\.) (?=When)/);
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        first,
        [graveyardTarget('a card in a graveyard', () => true, false)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          game.players[card.owner].exile.push(card);
          game.event(`${card.name} is exiled.`);
          const source = game.perm(ctx.source);
          if (source) {
            (source.held ??= []).push(card);
          }
          if (def(card.name).types.includes('creature')) {
            reflex(game, ctx, makeMode(then, [battlefield('creature you control')], { op: 'counters', t: 0, n: 1 }));
          }
        }),
      ),
    );
  });
  defineCard('Extraordinary Journey', cardDef => {
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (!permanent) {
              continue;
            }
            game.leave(permanent, 'exile');
            const { card } = permanent;
            if (!permanent.token && game.players[card.owner].exile.includes(card)) {
              game.grant(card, { by: card.owner, zone: 'exile', ends: whileExiled(game, card) });
            }
          }
        }),
      ),
      // "Up to X target creatures": as many slots as the X it was cast with.
      slots: (_game, self) => self.cast?.x ?? 0,
    });
    when(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'nontoken')),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, 1)),
      ),
      (game, _self, event) => {
        const { perm } = event;
        return (
          !perm.token &&
          game.isCreature(perm) &&
          (perm.from === 'exile' || (perm.from === 'stack' && perm.cast?.from === 'exile'))
        );
      },
      true,
    );
  });
  defineCard('Ashiok, Wicked Manipulator', cardDef => {
    hooks(cardDef).payLife = (game, source, playerIndex, n) => {
      const { library, exile } = game.players[playerIndex];
      if (playerIndex !== source.ctrl || library.length < n) {
        return false;
      }
      const cards = library.splice(0, n);
      exile.push(...cards);
      game.event(`${game.pname(playerIndex)} exiles ${names(cards)} from their library instead of paying ${n} life.`);
      return true;
    };
    const plus = row(cardDef, '+1:');
    ability(
      cardDef,
      plus,
      { loyalty: 1 },
      makeMode(
        after(plus),
        [],
        fn((game, ctx) => {
          const top = game.players[ctx.ctrl].library.slice(0, 2);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose the card to exile; the other goes into your hand.`,
            top,
            1,
            1,
            ([chosen]: any[]) => {
              for (const card of top) {
                game.move(card, card === chosen ? 'exile' : 'hand');
              }
            },
          );
        }),
      ),
    );
    const minus = row(cardDef, '−2:');
    const exiledThisTurn = (game: G) => game.putIntoExile(0).length + game.putIntoExile(1).length > 0;
    const nightmare = namedToken('Nightmare 1/1 (Ashiok)', {
      types: ['creature'],
      subtypes: ['Nightmare'],
      colors: ['B'],
      typeLine: 'Token Creature — Nightmare',
      power: 1,
      toughness: 1,
      text: minus.match(/"([^"]+)"/)![1],
      triggers: [
        {
          on: 'combat',
          modes: [
            makeMode(
              rest(minus.match(/"([^"]+)"/)![1]),
              [],
              fn((game, ctx) => {
                const self = game.perm(ctx.source);
                // The "if" is asked again as the ability resolves (CR 603.4).
                if (self && exiledThisTurn(game)) {
                  game.putCounters(self, '+1/+1', 1);
                }
              }),
            ),
          ],
          when: (game, self, event) => event.player === self.ctrl && exiledThisTurn(game),
        },
      ],
    });
    ability(
      cardDef,
      minus,
      { loyalty: -2 },
      makeMode(
        after(minus),
        [],
        // The token op, so effects that change how many tokens are created apply.
        fn((game, ctx) => make(game, ctx, { op: 'token', tapped: false, theirs: false, token: nightmare }, 2)),
      ),
    );
    const ultimate = row(cardDef, '−7:');
    ability(
      cardDef,
      ultimate,
      { loyalty: -7 },
      makeMode(
        after(ultimate),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) {
            return;
          }
          // A card exiled face down shows no mana cost, so only the face-up ones count toward X.
          const x = game.players[ctx.ctrl].exile
            .filter((card: any) => !game.hidden.has(card))
            .reduce((total: number, card: any) => total + def(card.name).mv, 0);
          const cards = game.players[who].library.slice(0, x);
          for (const card of cards) {
            game.move(card, 'exile');
          }
          game.event(`${game.pname(who)} exiles the top ${cards.length} card(s) of their library.`);
        }),
      ),
    );
  });
  defineCard('Agatha of the Vile Cauldron', cardDef => {
    // {X} less, X being Agatha's power, but never below one mana in that cost and never more than its generic part.
    hooks(cardDef).abilityTax = (game, source, playerIndex, holder, _ability, info) => {
      if (!holder.id || holder.ctrl !== source.ctrl || playerIndex !== source.ctrl || !game.isCreature(holder)) {
        return 0;
      }
      const mana = info.soFar.generic + info.soFar.pips.length;
      return -Math.max(0, Math.min(game.power(source), info.soFar.generic, mana - 1));
    };
    const line = row(cardDef, 'Other creatures');
    ability(
      cardDef,
      line,
      { mana: line.slice(0, line.indexOf(':')) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield) {
            if (permanent.ctrl !== ctx.ctrl || permanent.id === ctx.source || !game.isCreature(permanent)) {
              continue;
            }
            eot(permanent, { p: 1, t: 1, kws: ['trample', 'haste'] });
          }
        }),
      ),
    );
  });
  // Its targets are any number of enchanted creatures its controller controls, up to one other creature they control,
  // and last the creature they don't control that all of those deal damage to.
  defineCard('Graceful Takedown', cardDef => {
    const yours = (game: G, ctrl: number, source?: string) =>
      game.candidates({ zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } }, ctrl, source);
    const enchanted = (game: G, id: string) =>
      game.battlefield.some((aura: any) => aura.attached === id && game.subtypes(aura).includes('Aura'));
    spell(cardDef, {
      ...makeMode(
        clean(cardDef),
        [
          {
            zone: 'bf',
            desc: 'an enchanted creature you control',
            optional: true,
            pick: (game, ctrl, source) => yours(game, ctrl, source).filter((id: string) => enchanted(game, id)),
          },
          { zone: 'bf', desc: 'another creature you control', optional: true, group: 'slots', pick: yours },
          // With two players a creature you don't control is one your opponent controls.
          battlefield('creature an opponent controls'),
        ],
        fn((game, ctx) => {
          const victim = game.perm(ctx.targets.at(-1));
          if (!victim) {
            return;
          }
          for (const id of new Set<string>(ctx.targets.slice(0, -1).filter(Boolean))) {
            const permanent = game.perm(id);
            if (permanent) {
              game.damagePerm(victim, game.power(permanent), game.kws(permanent), ctx.ctrl, permanent);
            }
          }
        }),
      ),
      slots: 'candidates',
    });
  });
  defineCard('Heartflame Duelist // Heartflame Slash', cardDef => {
    hooks(cardDef).spellKws = (_game, source, item) => {
      const { types } = def(item.face ?? item.card.name);
      return item.ctrl === source.ctrl && (types.includes('instant') || types.includes('sorcery'))
        ? ['lifelink']
        : undefined;
    };
  });

  // ------------------------------------------------------------------ damage that names its source

  defineCard('Eerie Interference', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.addRule(
            me,
            cardDef.name,
            {
              h: {
                // A creature's ability whose creature has left still deals its damage as a creature (CR 608.2h).
                damage: (inner: G, _source: any, hit: any) =>
                  (hit.player === me || (hit.perm && hit.perm.ctrl === me && inner.isCreature(hit.perm))) &&
                  inner.byCreature(hit) &&
                  !hit.unpreventable
                    ? 0
                    : hit.n,
              },
            },
            thisTurn(game),
          );
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ tapping an opponent's creatures

  // "Whenever you tap an untapped creature an opponent controls": the engine names who tapped it (see Zones.tap).
  const tappedTheirs = (game: G, self: any, permanent: any, tapper: number) =>
    tapper === self.ctrl && permanent.ctrl !== self.ctrl && game.isCreature(permanent);
  const onTapping = (cardDef: CardDef, mode: Mode) =>
    when(cardDef, 'tapped', mode, (game, self, event) => tappedTheirs(game, self, event.perm, event.by));
  defineCard('Solitary Sanctuary', cardDef => onTapping(cardDef, scripted(rest(row(cardDef, 'Whenever you tap')))));
  defineCard('Icewrought Sentry', cardDef => onTapping(cardDef, scripted(rest(row(cardDef, 'Whenever you tap')))));
  defineCard('Hylda of the Icy Crown', cardDef => {
    const line = row(cardDef, 'Whenever you tap');
    const bullet = (has: string) => row(cardDef, has).replace(/^• /, '');
    const scryDraw = bullet('Scry 2');
    const modes = [
      scripted(bullet('Create a')),
      scripted(bullet('Put a +1/+1 counter')),
      makeMode(scryDraw, [], scryFx(2), { op: 'draw', n: 1 }),
    ];
    const offer = rest(line).slice(0, rest(line).indexOf(' When you do'));
    onTapping(
      cardDef,
      makeMode(rest(line), [], {
        op: 'ifDo',
        may: true,
        text: offer,
        cost: { mana: parseCost(offer.match(/\{[^}]+\}/)![0]) },
        after: makeMode(
          rest(line),
          [],
          fn((game, ctx) =>
            game.queueTrigger(
              {
                ctrl: ctx.ctrl,
                source: ctx.source ?? '',
                name: ctx.name.replace(/ (trigger|ability)$/, ''),
                kws: ctx.kws,
                trig: { on: 'reflex', modes },
              },
              game.perm(ctx.source),
            ),
          ),
        ),
      }),
    );
  });
  defineCard('Sharae of Numbing Depths', cardDef =>
    when(
      cardDef,
      'tappedTogether',
      (line => ({ ...scripted(`D${line.slice(1, line.indexOf('.') + 1)}`), text: line }))(
        rest(row(cardDef, 'Whenever you tap')),
      ),
      (game, self, event) => event.perms.some((permanent: any) => tappedTheirs(game, self, permanent, event.by)),
      true,
    ),
  );
}

export const woe: SetPlugin = {
  code: 'woe',
  name: 'Wilds of Eldraine',
  requires: ['standard'],
  data: false,
  mechanics: [bargain, celebration, foodFight, modeOnce, role],
  cards: finishCards,
};
