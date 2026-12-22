// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/. These are the Standard cards whose printing is outside the main sets.
import type { Boost, CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { CARDS, def, parseCost, SET_NAMES, TOKENS } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { mayhem, withMayhem } from '../mechanics/mayhem.ts';
import { webSlinging, withWebSlinging } from '../mechanics/webSlinging.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  battlefield,
  blankWhile,
  boost,
  both,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  divided,
  effectsOf,
  endOfTurn,
  eot,
  fn,
  type G,
  hasCounter,
  hooks,
  impending,
  isLand,
  isPermanent,
  makeMode,
  mine,
  namedToken,
  names,
  onStack,
  scripted,
  search,
  spell,
  thisTurn,
  trig,
  yours,
  zoneAb,
} from './shared/index.ts';

// Statistics of the turn that two cards read: the creatures and the lands that entered under a player's control,
// wherever those are now.
const ENTERED = 'miscCreaturesEntered';
const LANDED = 'miscLandsEntered';
const COUNTS_ENTERING = ['Spider-UK', 'Zimone, All-Questioning'];
const entries: Mechanic = {
  name: 'misc: permanents entered this turn',
  uses: cardDef => COUNTS_ENTERING.includes(cardDef.name),
  entered(game, permanent) {
    if (game.isCreature(permanent)) {
      game.bump(permanent.ctrl, ENTERED);
    }
    if (game.hasType(permanent, 'land')) {
      game.bump(permanent.ctrl, LANDED);
    }
  },
};

// Subtypes a creature card can have that are not creature types: artifact, enchantment and land types.
const NOT_CREATURE_TYPES = [
  'Equipment',
  'Vehicle',
  'Food',
  'Treasure',
  'Clue',
  'Blood',
  'Map',
  'Gold',
  'Powerstone',
  'Junk',
  'Lander',
  'Spacecraft',
  'Fortification',
  'Aura',
  'Saga',
  'Shrine',
  'Role',
  'Background',
  'Class',
  'Case',
  'Room',
  'Curse',
  'Plains',
  'Island',
  'Swamp',
  'Mountain',
  'Forest',
  'Cave',
  'Desert',
  'Gate',
  'Town',
  'Planet',
  'Infinity',
  'Stone',
];
// Every creature type among the loaded creature cards and tokens, worked out again when another set has loaded.
let typesFor = -1;
let typeList: string[] = [];
const creatureTypes = () => {
  const loaded = Object.keys(SET_NAMES).length;
  if (loaded !== typesFor) {
    typesFor = loaded;
    typeList = [
      ...new Set(
        [...Object.values(CARDS), ...Object.values(TOKENS)]
          // A two-faced card carries both faces' type lines, so its own faces are read and not the pair.
          .filter(cardDef => cardDef.types.includes('creature') && !cardDef.name.includes(' // '))
          .flatMap(cardDef => Object.getOwnPropertyDescriptor(cardDef, 'subtypes')?.value ?? []),
      ),
    ]
      .filter(type => !NOT_CREATURE_TYPES.includes(type))
      .sort();
  }
  return typeList;
};

function finishCards() {
  // ------------------------------------------------------------------ reading a card's own wording

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|Vehicle|Saga|token|permanent|spell)\b/gi,
        '~',
      );
  // The one line of a card's text that holds a phrase, so the wording comes from the downloaded data.
  const row = (cardDef: CardDef, has: string) => {
    const found = clean(cardDef)
      .split('\n')
      .find(line => line.includes(has));
    if (found === undefined) {
      throw new Error(`hand-written card: ${cardDef.name} has no line with "${has}"`);
    }
    return found;
  };
  // What an ability does: its line without the cost or the condition in front.
  const rest = (line: string) => line.slice(line.indexOf(', ') + 2);
  const after = (line: string) => line.slice(line.indexOf(': ') + 2);
  // The first run of mana symbols in a line: an ability's mana cost.
  const manaIn = (line: string) => {
    const found = line.match(/(?:\{[^}T]+\})+/);
    if (!found) {
      throw new Error(`no mana cost in "${line}"`);
    }
    return found[0];
  };
  // The effect that makes one of the creature tokens a line describes.
  const tokenOf = (line: string) => {
    const found = line.match(
      /(\d+\/\d+ [^.]*? creature token)s?( with (?:flying|reach|haste|trample|vigilance|lifelink))?/,
    );
    if (!found) {
      throw new Error(`no token in "${line}"`);
    }
    return effectsOf(`Create a ${found[1]}${found[2] ?? ''}.`)[0];
  };

  // ------------------------------------------------------------------ questions about the game

  const sub = (game: G, permanent: any, type: string) => game.subtypes(permanent).includes(type);
  const attackers = (game: G): any[] =>
    (game.combat?.attackers ?? []).map((attack: any) => game.perm(attack.id)).filter(Boolean);
  const leavesSelf = (_game: G, self: any, event: any) => event.perm === self;
  const entersSelf = leavesSelf;
  // Another creature entering under the same player's control.
  const otherOfMine = (game: G, self: any, event: any) =>
    event.perm !== self && event.perm.ctrl === self.ctrl && game.isCreature(event.perm);
  // Another permanent entering under the same player's control.
  const otherOfMineAny = (self: any, event: any) => event.perm !== self && event.perm.ctrl === self.ctrl;
  // The mana value of a spell on the stack, which counts the X that was chosen for it.
  const spellMv = (event: any): number =>
    event.d.mv + (event.item.x ?? 0) * (event.d.manaCost.match(/\{X\}/g)?.length ?? 0);
  const bigSpell = (_game: G, self: any, event: any) => event.player === self.ctrl && spellMv(event) >= 4;
  // CR 700.9: a creature is modified if it has a counter on it, is equipped, or is enchanted by an Aura its
  // controller controls.
  const modified = (game: G, permanent: any) =>
    game.isCreature(permanent) &&
    (hasCounter(permanent) ||
      game.battlefield.some(
        (other: any) =>
          other.attached === permanent.id &&
          (sub(game, other, 'Equipment') || (sub(game, other, 'Aura') && other.ctrl === permanent.ctrl)),
      ));

  // ------------------------------------------------------------------ shared effects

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
  // CR 701.50: the creature's controller draws a card, then discards a card, and a nonland discard puts a +1/+1
  // counter on the creature.
  const connive = (game: G, permanent: any) => {
    if (!permanent) {
      return;
    }
    const who: number = permanent.ctrl;
    game.draw(who, 1);
    game.pickCards(who, 'Connive: discard a card.', game.players[who].hand, 1, 1, ([card]: any[]) => {
      if (!card) {
        return;
      }
      game.discardCards(who, [card]);
      if (!isLand(def(card.name)) && game.here(permanent)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    });
  };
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
  // Puts cards onto the battlefield tapped, together.
  const enterTapped = (game: G, ctrl: number, cards: any[]) =>
    game.enterAll(cards.map((card: any) => ({ card, ctrl, tapped: true })));
  const scryFx = (n: number) => fn((game, ctx) => scry(game, ctx.ctrl, n));
  const mayDraw = fn((game, ctx) => game.may(ctx.ctrl, `${ctx.name}: draw a card?`, () => game.draw(ctx.ctrl, 1)));
  // "If that creature would die this turn, exile it instead", for the creature in the first target.
  const exileInstead = fn((game, ctx) => {
    const permanent = game.perm(ctx.targets[0]);
    if (permanent) {
      eot(permanent, { kws: ['exile instead'] });
    }
  });
  // A choice of creature type made as the permanent enters, kept in its note.
  const typeAsEnters = (cardDef: CardDef) => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        `Choose a creature type for ${cardDef.name}.`,
        creatureTypes().map(type => ({ id: type, label: type })),
        1,
        1,
        ([type]: string[]) => {
          game.event(`${game.pname(ctrl)} chooses ${type}.`);
          enter({ note: type });
        },
      );
  };
  // A land that taps for one mana of any of three colours.
  const triLand = (name: string) =>
    defineCard(name, cardDef => {
      cardDef.mana = [{ colors: [...row(cardDef, 'Add').matchAll(/\{([WUBRG])\}/g)].map(hit => hit[1]) }];
    });
  // A mana ability that makes one mana of a colour for each permanent counted, offered to the engine's payer as
  // that many units from this one permanent for as long as the permanent is there with its abilities.
  const manaForEach = (cardDef: CardDef, color: string, count: (game: G, permanent: any) => number) => {
    const prev = hooks(cardDef).entering;
    hooks(cardDef).entering = (game, permanent) => {
      prev?.(game, permanent);
      game.lasting.push({
        until: (now: G) => !now.here(permanent),
        boost: (other: any) =>
          other === permanent && game.defOf(permanent).h
            ? { p: 0, t: 0, kws: [], mana: Array.from({ length: count(game, permanent) }, () => [color]) }
            : undefined,
      });
    };
  };
  // "Other <type> creatures you control get +1/+1."
  const lord = (cardDef: CardDef, type: string) =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, type) && { p: 1, t: 1 },
    );
  const creature = (text = 'creature', overrides: Partial<TargetSpec> = {}) => battlefield(text, overrides);

  // ------------------------------------------------------------------ lands

  triLand('Frontier Bivouac');
  triLand('Opulent Palace');
  triLand('Sandsteppe Citadel');
  triLand('Mystic Monastery');
  defineCard('Temple of Enlightenment', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'scry')), [], scryFx(1))),
  );
  defineCard('Fabled Passage', cardDef => {
    const line = row(cardDef, 'Search');
    ability(
      cardDef,
      line,
      { tap: true, sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          let found: any;
          search(
            game,
            ctx.ctrl,
            'a basic land card',
            cardDef2 => cardDef2.basic && isLand(cardDef2),
            card => {
              game.enter(card, ctx.ctrl, {
                tapped: true,
                afterEntering: (land: any) => {
                  found = land;
                },
              });
            },
            1,
            () => {
              if (found && game.here(found) && game.lands(ctx.ctrl).length >= 4) {
                game.untap(found);
              }
            },
          );
        }),
      ),
    );
  });
  defineCard("Rogue's Passage", cardDef => {
    const line = row(cardDef, "can't be blocked");
    ability(
      cardDef,
      line,
      { mana: manaIn(line), tap: true },
      makeMode(
        after(line),
        [creature()],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ white

  defineCard('Jazal Goldmane', cardDef => {
    const line = row(cardDef, 'Attacking creatures');
    ability(
      cardDef,
      line,
      { mana: manaIn(line) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const attacking = attackers(game);
          for (const permanent of attacking) {
            if (permanent.ctrl === ctx.ctrl) {
              eot(permanent, { p: attacking.length, t: attacking.length });
            }
          }
        }),
      ),
    );
  });
  defineCard('Fumigate', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const doomed = game.battlefield.filter((permanent: any) => game.isCreature(permanent));
          game.destroyAll(doomed);
          game.life(ctx.ctrl, doomed.filter((permanent: any) => !game.here(permanent)).length);
        }),
      ),
    ),
  );
  defineCard('Mentor of the Meek', cardDef =>
    trig(cardDef, 'creatureEnters', scripted(rest(row(cardDef, 'Whenever'))), {
      when: (game, self, event) => otherOfMine(game, self, event) && game.power(event.perm) <= 2,
    }),
  );
  defineCard('Ingenious Leonin', cardDef => {
    const line = row(cardDef, 'counter');
    ability(
      cardDef,
      line,
      { mana: manaIn(line) },
      makeMode(
        after(line),
        [creature('another attacking creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          if (sub(game, permanent, 'Cat')) {
            eot(permanent, { kws: ['first strike'] });
          }
        }),
      ),
    );
  });
  defineCard('Leonin Vanguard', cardDef => {
    const enough = (game: G, ctrl: number) => creatures(game, ctrl).length >= 3;
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          if (!enough(game, ctx.ctrl)) {
            return;
          }
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 1, t: 1 });
          }
          game.life(ctx.ctrl, 1);
        }),
      ),
      { when: (game, self, event) => yours(game, self, event) && enough(game, self.ctrl) },
    );
  });
  defineCard("Elspeth's Smite", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [creature('attacking or blocking creature')],
        { op: 'damage', n: 3, t: 0 },
        exileInstead,
      ),
    ),
  );
  defineCard('Windcrag Siege', cardDef => {
    const clans = ['Mardu', 'Jeskai'];
    const text = (clan: string) => row(cardDef, `• ${clan} — `).split(' — ')[1];
    const ask = (game: G, ctrl: number, then: (clan: string) => void) =>
      game.choose(
        ctrl,
        row(cardDef, 'choose '),
        clans.map(clan => ({ id: clan, label: `${clan}: ${text(clan)}` })),
        1,
        1,
        ([clan]: string[]) => {
          game.event(`${game.pname(ctrl)} chooses ${clan}.`);
          then(clan);
        },
      );
    hooks(cardDef).asEnters = (game, ctrl, enter) => ask(game, ctrl, clan => enter({ note: clan }));
    // The events a creature attacking raises.
    hooks(cardDef).trigX = (_game, source, permanent, on) =>
      source.note === 'Mardu' &&
      permanent.ctrl === source.ctrl &&
      /^(attacks|attackAny|equippedAttacks|attack8)$/.test(on)
        ? 1
        : 0;
    trig(
      cardDef,
      'upkeep',
      makeMode(rest(text('Jeskai')), [], tokenOf(text('Jeskai')), {
        op: 'pump',
        t: 'made',
        p: 0,
        tt: 0,
        kws: ['lifelink', 'haste'],
      }),
      { when: (game, self, event) => self.note === 'Jeskai' && yours(game, self, event) },
    );
  });

  // ------------------------------------------------------------------ black

  defineCard('Crossway Troublemakers', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Vampire') &&
        attackers(game).includes(permanent) && { kws: ['deathtouch', 'lifelink'] },
    );
    trig(cardDef, 'creatureDies', scripted(rest(row(cardDef, 'dies'))), {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Vampire'),
    });
  });
  defineCard('Eaten Alive', cardDef => {
    // The additional cost is one of two things. Paying the mana is sent as "kicked"; otherwise a creature is
    // sacrificed as the spell is cast.
    const line = row(cardDef, 'additional cost');
    const mana = manaIn(line);
    cardDef.kicker = { mana: parseCost(mana), text: `${mana} in place of sacrificing a creature` };
    const fodder = (game: G, me: number) =>
      creatures(game, me).filter((permanent: any) => game.canSacrifice(permanent));
    hooks(cardDef).check = (game, playerIndex, choice) =>
      !choice.kicked && !fodder(game, playerIndex).length
        ? `You control no creature to sacrifice: send "kicked": true to pay ${mana} instead.`
        : null;
    hooks(cardDef).onCast = (game, item) => {
      if (item.kicked) {
        return;
      }
      game.pickPerms(
        item.ctrl,
        `${cardDef.name}: choose a creature to sacrifice.`,
        fodder(game, item.ctrl),
        1,
        1,
        ([gone]: any[]) => {
          if (gone) {
            game.sacrifice(gone);
          }
        },
      );
    };
  });

  // ------------------------------------------------------------------ green

  defineCard("Garruk's Uprising", cardDef => {
    const big = (game: G, ctrl: number) => creatures(game, ctrl).some((permanent: any) => game.power(permanent) >= 4);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When ~ enters')),
        [],
        fn((game, ctx) => {
          if (big(game, ctx.ctrl)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      { when: (game, self, event) => entersSelf(game, self, event) && big(game, self.ctrl) },
    );
    trig(cardDef, 'creatureEnters', makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'draw', n: 1 }), {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && game.power(event.perm) >= 4,
    });
  });
  defineCard('Aftermath Analyst', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: manaIn(line), sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          enterTapped(
            game,
            ctx.ctrl,
            game.players[ctx.ctrl].graveyard.filter((card: any) => isLand(def(card.name))),
          );
        }),
      ),
    );
  });
  defineCard('Elvish Archdruid', cardDef => {
    lord(cardDef, 'Elf');
    manaForEach(cardDef, 'G', (game, permanent) => mine(game, permanent.ctrl, other => sub(game, other, 'Elf')).length);
  });
  defineCard('Armored Kincaller', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          const dinosaur = (cardDef2: CardDef) => cardDef2.subtypes.includes('Dinosaur');
          const another = mine(game, ctx.ctrl, other => other.id !== ctx.source && sub(game, other, 'Dinosaur'));
          if (another.length) {
            game.life(ctx.ctrl, 3);
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'You may reveal a Dinosaur card from your hand.',
            game.players[ctx.ctrl].hand.filter((card: any) => dinosaur(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
              game.life(ctx.ctrl, 3);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Tough Cookie', cardDef => {
    const line = row(cardDef, 'becomes');
    ability(
      cardDef,
      line,
      { mana: manaIn(line) },
      makeMode(
        after(line),
        [creature('noncreature artifact you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { add: ['creature'], base: [4, 4] });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ more than one colour

  defineCard("Worldsoul's Rage", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'any' }],
        { op: 'damage', n: 'X', t: 0 },
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            `Put up to ${ctx.x ?? 0} land card(s) from your hand and/or graveyard onto the battlefield tapped.`,
            [...player.hand, ...player.graveyard].filter((card: any) => isLand(def(card.name))),
            0,
            ctx.x ?? 0,
            (cards: any[]) => enterTapped(game, ctx.ctrl, cards),
          );
        }),
      ),
    ),
  );
  defineCard('Maelstrom Pulse', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (!target) {
            return;
          }
          const name = game.nameOf(target);
          game.destroyAll(game.battlefield.filter((permanent: any) => game.nameOf(permanent) === name));
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ artifacts

  defineCard('Soul-Guide Lantern', cardDef => {
    const line = row(cardDef, "opponent's graveyard");
    ability(
      cardDef,
      line,
      { tap: true, sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const opponent = game.players[1 - ctx.ctrl];
          const cards = [...opponent.graveyard];
          for (const card of cards) {
            game.move(card, 'exile');
          }
          game.event(`${opponent.name}'s graveyard is exiled (${cards.length} card(s)).`);
        }),
      ),
    );
  });
  defineCard('Threefold Thunderhulk', cardDef => {
    const line = row(cardDef, 'enters or attacks');
    const mode = makeMode(
      rest(line),
      [],
      fn((game, ctx) => {
        // Its power as it is now, or as it last was on the battlefield.
        const { perm } = ctx.ev;
        const n = game.here(perm) ? game.power(perm) : (game.lki(perm.id)?.power ?? 0);
        if (n > 0) {
          game.exec({ ...tokenOf(line), n }, ctx);
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  });
  defineCard('Patchwork Banner', cardDef => {
    typeAsEnters(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        !!source.note &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, source.note) && { p: 1, t: 1 },
    );
  });
  defineCard('Solemn Simulacrum', cardDef => trig(cardDef, 'dies', makeMode(rest(row(cardDef, 'dies')), [], mayDraw)));

  // ------------------------------------------------------------------ pieces for the cards below

  // Cost: discard a card.
  const discardCost = {
    can: (game: G, _permanent: any, playerIndex: number) => game.players[playerIndex].hand.length > 0,
    pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      game.pickCards(playerIndex, 'Choose a card to discard.', game.players[playerIndex].hand, 1, 1, (cards: any[]) => {
        game.discardCards(playerIndex, cards);
        next();
      }),
  };
  // An additional cost that is one of two things. The second is sent as "kicked"; without it the first is paid as
  // the spell is cast. `plain` and `kicked` say whether each can be paid and pay it.
  const eitherCost = (
    cardDef: CardDef,
    kicker: NonNullable<CardDef['kicker']>,
    plain: { can: (game: G, me: number) => boolean; pay: (game: G, me: number) => void; why: string },
    kicked?: { can: (game: G, me: number) => boolean; pay: (game: G, me: number) => void; why: string },
  ) => {
    cardDef.kicker = kicker;
    hooks(cardDef).check = (game, playerIndex, choice) => {
      if (choice.kicked) {
        return kicked && !kicked.can(game, playerIndex) ? kicked.why : null;
      }
      return plain.can(game, playerIndex) ? null : `${plain.why} Send "kicked": true to pay ${kicker.text}.`;
    };
    hooks(cardDef).onCast = (game, item) => (item.kicked ? kicked?.pay(game, item.ctrl) : plain.pay(game, item.ctrl));
  };
  // ponytail: the check runs before the spell leaves the hand and is not told which card is being cast, so it
  // asks for a card in hand besides one copy of this spell. Casting a second copy from another zone with only the
  // first in hand is refused; pass the card to the check hook to lift that.
  const discardOnCast = (cardDef: CardDef) => ({
    can: (game: G, me: number) => {
      const { hand } = game.players[me];
      return hand.length - (hand.some((card: any) => card.name === cardDef.name) ? 1 : 0) > 0;
    },
    pay: (game: G, me: number) =>
      game.pickCards(me, `${cardDef.name}: choose a card to discard.`, game.players[me].hand, 1, 1, (cards: any[]) =>
        game.discardCards(me, cards),
      ),
    why: 'You have no other card to discard.',
  });
  // The different permanents among an ability's targets, so one named twice counts once.
  const chosen = (game: G, ctx: Ctx, from = 0, to = ctx.targets.length): any[] =>
    [...new Set(ctx.targets.slice(from, to).filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
  // A spell whose first `n` targets must all be different.
  const distinct = (cardDef: CardDef, n: number) => {
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const picked = choice.targets.slice(0, n).filter(Boolean);
      return new Set(picked).size === picked.length ? null : 'Each target must be different.';
    };
  };
  // The options of a "choose one —" card: the name in front of the dash and the wording after it.
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => {
        const [name, ...text] = line.slice(1).trim().split(' — ');
        return { name, text: text.join(' — ') };
      });
  const temple = (name: string) =>
    defineCard(name, cardDef => trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'scry')), [], scryFx(1))));
  const kickerOf = (cardDef: CardDef) => {
    const cost = manaIn(row(cardDef, 'Kicker'));
    cardDef.kicker = { mana: parseCost(cost), text: cost };
  };
  // "<type> spells you cast cost {1} less to cast."
  const cheaper = (cardDef: CardDef, test: (spellDef: CardDef) => boolean) => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && test(spellDef) ? -1 : 0;
  };
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const controls = (game: G, me: number, type: string, except?: string) =>
    mine(game, me, permanent => permanent.id !== except && sub(game, permanent, type)).length > 0;
  // Mills n cards, then lets the player take one of them that passes the test.
  const millAndPick = (game: G, me: number, n: number, what: string, test: (cardDef: CardDef) => boolean) => {
    const player = game.players[me];
    // Through the engine, so that the `mill` hooks apply; a card that was exiled instead is not among them.
    const cards = game.mill(me, n);
    game.event(`${player.name} mills ${names(cards)}.`);
    game.pickCards(
      me,
      `You may put ${what} from among the milled cards into your hand.`,
      cards.filter((card: any) => player.graveyard.includes(card) && test(def(card.name))),
      0,
      1,
      (list: any[]) => {
        for (const card of list) {
          game.move(card, 'hand');
        }
      },
    );
  };

  temple('Temple of Epiphany');
  temple('Temple of Malady');
  temple('Temple of Mystery');
  temple('Temple of Silence');
  temple('Temple of Triumph');
  temple('Temple of Abandon');
  temple('Temple of Plenty');

  // ------------------------------------------------------------------ Spider-Man cards

  defineCard('Tombstone, Career Criminal', cardDef =>
    cheaper(cardDef, spellDef => spellDef.subtypes.includes('Villain')),
  );
  defineCard('Superior Foes of Spider-Man', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const self = ctx.ev.self ?? game.perm(ctx.source);
          if (!player.library.length) {
            return;
          }
          game.may(ctx.ctrl, `${ctx.name}: exile the top card of your library? You may play it.`, () => {
            const card = player.library.shift();
            if (!card) {
              return;
            }
            player.exile.push(card);
            // The card exiled before stops being playable now.
            const held = game.perm(ctx.source) ?? self;
            if (held?.note && game.grants.get(held.note)?.foes === held.id) {
              game.grants.delete(held.note);
            }
            game.grant(card, { by: ctx.ctrl, zone: 'exile', foes: held?.id });
            if (held) {
              held.note = card.id;
            }
            game.event(`${player.name} exiles ${card.name} from the top of their library and may play it.`);
          });
        }),
      ),
      { when: bigSpell },
    ),
  );
  defineCard('Prowler, Clawed Thief', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        // CR 701.50c: it connives even after it has left, as it last existed.
        fn((game, ctx) => connive(game, game.perm(ctx.source) ?? game.lki(ctx.source))),
      ),
      { when: (game, self, event) => otherOfMineAny(self, event) && sub(game, event.perm, 'Villain') },
    ),
  );
  defineCard('Aunt May', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          game.life(ctx.ctrl, 1);
          const entered = ctx.ev.perm;
          if (game.here(entered) && sub(game, entered, 'Spider')) {
            game.putCounters(entered, '+1/+1', 1);
          }
        }),
      ),
      { when: otherOfMine },
    ),
  );
  defineCard('City Pigeon', cardDef =>
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'leaves'))), { when: leavesSelf }),
  );
  defineCard('Costume Closet', cardDef => {
    const line = row(cardDef, 'Move');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        after(line).replace(/ Activate only as a sorcery\.$/, ''),
        [creature('creature you control')],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const target = game.perm(ctx.targets[0]);
          if (!self || !target || !self.counters['+1/+1']) {
            return;
          }
          self.counters['+1/+1'] -= 1;
          game.putCounters(target, '+1/+1', 1);
        }),
      ),
      { sorcery: true },
    );
    trig(cardDef, 'leaves', makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', n: 1, t: 'self' }), {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && modified(game, event.perm),
    });
  });
  defineCard('Daily Bugle Reporters', cardDef => {
    const [puff, journalism] = bullets(cardDef);
    trig(cardDef, 'etb', [
      {
        ...makeMode(
          puff.text,
          // CR 115.3: "each of up to two targets" names two different creatures.
          [
            creature('creature', { optional: true, group: 'puff' }),
            creature('creature', { optional: true, group: 'puff' }),
          ],
          fn((game, ctx) => {
            for (const permanent of chosen(game, ctx)) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }),
        ),
        name: puff.name,
      },
      {
        ...makeMode(journalism.text, [{ zone: 'gy', yours: true, filter: { types: ['creature'], mvLE: 2 } }], {
          op: 'raise',
          t: 0,
        }),
        name: journalism.name,
      },
    ]);
  });
  defineCard('Flash Thompson, Spider-Fan', cardDef => {
    const [heckle, worship] = bullets(cardDef);
    const tap = { ...makeMode(heckle.text, [creature()], { op: 'tap', t: 0 }), name: heckle.name };
    const untap = { ...makeMode(worship.text, [creature()], { op: 'untap', t: 0 }), name: worship.name };
    trig(cardDef, 'etb', [tap, untap, both(tap, untap)]);
  });
  defineCard('Selfless Police Captain', cardDef =>
    trig(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef, 'leaves')),
        [creature('creature you control')],
        fn((game, ctx) => {
          const target = game.perm(ctx.targets[0]);
          if (target) {
            game.putCounters(target, '+1/+1', ctx.ev.perm.counters['+1/+1'] ?? 0);
          }
        }),
      ),
      { when: leavesSelf },
    ),
  );
  defineCard('Spider-Man, Web-Slinger', cardDef => withWebSlinging(cardDef, manaIn(row(cardDef, 'Web-slinging'))));
  defineCard('Spider-UK', cardDef => {
    withWebSlinging(cardDef, manaIn(row(cardDef, 'Web-slinging')));
    const two = (game: G, me: number) => (game.players[me].stats[ENTERED] ?? 0) >= 2;
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          if (!two(game, ctx.ctrl)) {
            return;
          }
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, 2);
        }),
      ),
      { when: (game, self, event) => yours(game, self, event) && two(game, self.ctrl) },
    );
  });
  defineCard('Thwip!', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [creature()],
        { op: 'pump', t: 0, p: 2, tt: 2, kws: ['flying'] },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent && sub(game, permanent, 'Spider')) {
            game.life(ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );
  defineCard('Doc Ock, Sinister Scientist', cardDef => {
    hooks(cardDef).base = (game, permanent) =>
      game.players[permanent.ctrl].graveyard.length >= 8 ? [8, 8] : [cardDef.power ?? 0, cardDef.toughness ?? 0];
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && controls(game, source.ctrl, 'Villain', source.id) && { kws: ['hexproof'] },
    );
  });
  defineCard("Doc Ock's Henchmen", cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        // CR 701.50c: it connives even after it has left, as it last existed.
        fn((game, ctx) => connive(game, game.perm(ctx.source) ?? game.lki(ctx.source))),
      ),
    ),
  );
  defineCard('Flying Octobot', cardDef =>
    trig(
      cardDef,
      'enters',
      makeMode(rest(row(cardDef, 'Whenever')).replace(/ This ability triggers only once each turn\.$/, ''), [], {
        op: 'counters',
        n: 1,
        t: 'self',
      }),
      { once: true, when: (game, self, event) => otherOfMineAny(self, event) && sub(game, event.perm, 'Villain') },
    ),
  );
  defineCard('Unstable Experiment', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'player' }, creature('creature you control', { optional: true })],
        { op: 'draw', n: 1, t: 0 },
        fn((game, ctx) => connive(game, game.perm(ctx.targets[1]))),
      ),
    ),
  );
  defineCard('Whoosh!', cardDef => {
    kickerOf(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Return'),
        [battlefield('nonland permanent')],
        { op: 'bounce', t: 0 },
        fn((game, ctx) => {
          if (ctx.kicked) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
  });
  defineCard('Inner Demons Gangsters', cardDef => {
    const line = clean(cardDef);
    ability(
      cardDef,
      line,
      { extra: discardCost },
      makeMode(after(line).replace(/ Activate only as a sorcery\.$/, ''), [], {
        op: 'pump',
        t: 'self',
        p: 1,
        tt: 0,
        kws: ['menace'],
      }),
      { sorcery: true },
    );
  });
  defineCard("The Spot's Portal", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [creature()],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            game.leave(permanent, 'bottom');
          }
          if (!controls(game, ctx.ctrl, 'Villain')) {
            game.life(ctx.ctrl, -2);
          }
        }),
      ),
    ),
  );
  defineCard('Swarm, Being of Bees', cardDef => withMayhem(cardDef, manaIn(row(cardDef, 'Mayhem'))));
  defineCard("Heroes' Hangout", cardDef => {
    const [date, patrol] = bullets(cardDef);
    distinct(cardDef, 2);
    spell(
      cardDef,
      {
        ...makeMode(
          date.text,
          [],
          fn((game, ctx) => {
            const player = game.players[ctx.ctrl];
            const cards = player.library.splice(0, 2);
            player.exile.push(...cards);
            game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
            game.pickCards(
              ctx.ctrl,
              'Choose one of the exiled cards. You may play it until the end of your next turn.',
              cards,
              1,
              1,
              ([card]: any[]) => {
                if (!card) {
                  return;
                }
                game.grant(card, {
                  by: ctx.ctrl,
                  zone: 'exile',
                  until: game.turn + (game.active === ctx.ctrl ? 2 : 1),
                });
                game.event(`${player.name} may play ${card.name} until the end of their next turn.`);
              },
            );
          }),
        ),
        name: date.name,
      },
      {
        ...makeMode(
          patrol.text,
          [creature(), creature('creature', { optional: true })],
          fn((game, ctx) => {
            for (const permanent of chosen(game, ctx)) {
              eot(permanent, { p: 1, kws: ['first strike'] });
            }
          }),
        ),
        name: patrol.name,
      },
    );
  });
  defineCard('Hobgoblin, Mantled Marauder', cardDef =>
    trig(
      cardDef,
      'discarded',
      makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'pump', t: 'self', p: 2, tt: 0, kws: [] }),
    ),
  );
  defineCard('Masked Meower', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(cardDef, line, { sac: true, extra: discardCost }, makeMode(after(line), [], { op: 'draw', n: 1 }));
  });
  defineCard('Stegron the Dinosaur Man', cardDef => {
    const line = row(cardDef, 'Discard');
    zoneAb(
      cardDef,
      'hand',
      line,
      manaIn(line),
      'discard',
      makeMode(
        after(line),
        [creature('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: 3, t: 1, add: ['Dinosaur'] });
          }
        }),
      ),
    );
  });
  defineCard('Wisecrack', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [creature()],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const attacking = attackers(game).includes(permanent);
          game.damagePerm(permanent, game.power(permanent), game.kws(permanent), permanent.ctrl, permanent);
          if (attacking) {
            game.damagePlayer(permanent.ctrl, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Lurking Lizards', cardDef =>
    trig(cardDef, 'cast', makeMode(rest(row(cardDef, 'Whenever')), [], { op: 'counters', n: 1, t: 'self' }), {
      when: bigSpell,
    }),
  );
  defineCard('Scout the City', cardDef => {
    const [look, bring] = bullets(cardDef);
    spell(
      cardDef,
      {
        ...makeMode(
          look.text,
          [],
          fn((game, ctx) => millAndPick(game, ctx.ctrl, 3, 'a permanent card', isPermanent)),
          { op: 'life', n: 3 },
        ),
        name: look.name,
      },
      { ...makeMode(bring.text, [creature('creature with flying')], { op: 'destroy', t: 0 }), name: bring.name },
    );
  });
  defineCard('Terrific Team-Up', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => game.hasType(permanent, 'permanent') && game.defOf(permanent).mv >= 4).length
        ? 2
        : 0;
    distinct(cardDef, 2);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'One or two'),
        [
          creature('creature you control'),
          creature('creature you control', { optional: true }),
          creature('creature an opponent controls'),
        ],
        fn((game, ctx) => {
          const team = chosen(game, ctx, 0, 2);
          for (const permanent of team) {
            eot(permanent, { p: 1 });
          }
          const victim = game.perm(ctx.targets[2]);
          if (!victim) {
            return;
          }
          for (const permanent of team) {
            game.damagePerm(victim, game.power(permanent), game.kws(permanent), permanent.ctrl, permanent);
          }
        }),
      ),
    );
  });
  defineCard('Mob Lookout', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(clean(cardDef)),
        [creature('creature you control')],
        fn((game, ctx) => connive(game, game.perm(ctx.targets[0]))),
      ),
    ),
  );
  defineCard('Pumpkin Bombardment', cardDef => {
    const mana = manaIn(row(cardDef, 'additional cost'));
    eitherCost(
      cardDef,
      { mana: parseCost(mana), text: `${mana} in place of discarding a card` },
      discardOnCast(cardDef),
    );
  });
  defineCard("Rhino's Rampage", cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [creature('creature you control'), creature('creature an opponent controls')],
        { op: 'pump', t: 0, p: 1, tt: 0, kws: [] },
        fn((game, ctx) => {
          const [first, second] = [game.perm(ctx.targets[0]), game.perm(ctx.targets[1])];
          if (!first || !second) {
            return;
          }
          const [firstPower, secondPower] = [game.power(first), game.power(second)];
          const [firstKws, secondKws] = [game.kws(first), game.kws(second)];
          // CR 120.4a: damage beyond what is lethal, where any damage from a source with deathtouch is lethal.
          const room = Math.max(0, game.toughness(second) - second.damage);
          const lethal = firstKws.has('deathtouch') || second.dt ? Math.min(room, 1) : room;
          // What was dealt after prevention and the effects that add to it.
          const dealt = game.damagePerm(second, firstPower, firstKws, first.ctrl, first);
          game.damagePerm(first, secondPower, secondKws, second.ctrl, second);
          if (dealt <= lethal) {
            return;
          }
          reflex(
            game,
            ctx,
            makeMode(
              text.slice(text.indexOf('When excess')),
              [battlefield('noncreature artifact with mana value 3 or less', { optional: true })],
              { op: 'destroy', t: 0 },
            ),
          );
        }),
      ),
    );
  });
  defineCard('Eerie Gravestone', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      line,
      { mana: manaIn(line), sac: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          millAndPick(game, ctx.ctrl, 4, 'a creature card', cardDef2 => cardDef2.types.includes('creature')),
        ),
      ),
    );
  });
  defineCard('Rocket-Powered Goblin Glider', cardDef => {
    withMayhem(cardDef, manaIn(row(cardDef, 'Mayhem')));
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [creature('creature you control')], { op: 'attach', t: 0 }),
      {
        when: (game, self, event) =>
          entersSelf(game, self, event) && self.cast?.from === 'graveyard' && self.cast.by === self.card.owner,
      },
    );
  });
  defineCard('Spider-Mobile', cardDef => {
    withCrew(cardDef, 2);
    const mode = makeMode(
      rest(row(cardDef, 'attacks or blocks')),
      [],
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        const n = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Spider')).length;
        if (self && n) {
          eot(self, { p: n, t: n });
        }
      }),
    );
    trig(cardDef, 'attacks', mode);
    trig(cardDef, 'blocks', mode, { when: leavesSelf });
  });
  defineCard('Hero in Training', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(clean(cardDef)),
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          if (controls(game, ctx.ctrl, 'Hero', ctx.source)) {
            game.life(ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ other white cards

  defineCard('Moonshaker Cavalry', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const team = creatures(game, ctx.ctrl);
          for (const permanent of team) {
            eot(permanent, { p: team.length, t: team.length, kws: ['flying'] });
          }
        }),
      ),
    ),
  );
  defineCard('Angelic Destiny', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) =>
        source.attached === permanent.id && { p: 4, t: 4, kws: ['flying', 'first strike'], add: ['Angel'] },
    );
    // The Aura has usually left the battlefield by the time its ability resolves, so its card is kept here.
    const cards = new Map<string, any>();
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const card = cards.get(ctx.source ?? '');
          if (card && game.players[card.owner].graveyard.includes(card)) {
            game.move(card, 'hand');
          }
        }),
      ),
      {
        when: (_game, self, event) => {
          if (self.attached !== event.perm.id) {
            return false;
          }
          cards.set(self.id, self.card);
          return !self.token;
        },
      },
    );
  });
  defineCard('Claim Jumper', cardDef => {
    const behind = (game: G, me: number) => game.lands(1 - me).length > game.lands(me).length;
    const fetch = (game: G, me: number, again: boolean) => {
      if (!behind(game, me)) {
        return;
      }
      // The process repeats whether or not the player searched the first time.
      const next = () => {
        if (again) {
          fetch(game, me, false);
        }
      };
      game.may(
        me,
        `${cardDef.name}: search your library for a Plains card and put it onto the battlefield tapped?`,
        () =>
          search(
            game,
            me,
            'a Plains card',
            cardDef2 => cardDef2.subtypes.includes('Plains'),
            card => game.enter(card, me, { tapped: true }),
            1,
            next,
          ),
        next,
      );
    };
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => fetch(game, ctx.ctrl, true)),
      ),
      { when: (game, self, event) => entersSelf(game, self, event) && behind(game, self.ctrl) },
    );
  });
  defineCard('Expel the Interlopers', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a number between 0 and 10. Creatures with at least that much power are destroyed.',
            Array.from({ length: 11 }, (_unused, n) => ({ id: `${n}`, label: `${n}` })),
            1,
            1,
            ([id]: string[]) => {
              game.event(`${game.pname(ctx.ctrl)} chooses ${id}.`);
              game.destroyAll(
                game.battlefield.filter((permanent: any) => game.isCreature(permanent) && game.power(permanent) >= +id),
              );
            },
          ),
        ),
      ),
    ),
  );

  // ------------------------------------------------------------------ other blue cards

  defineCard('Rite of Replication', cardDef => {
    kickerOf(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Create'),
        [creature()],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.createTokens(ctx.ctrl, [{ copyOf: permanent, n: ctx.kicked ? 5 : 1 }]);
        }),
      ),
    );
  });
  defineCard('Opt', cardDef => spell(cardDef, makeMode(clean(cardDef), [], scryFx(1), { op: 'draw', n: 1 })));

  // ------------------------------------------------------------------ other black cards

  defineCard('Bloodghast', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && game.players[1 - source.ctrl].life <= 10 && { kws: ['haste'] },
    );
    (cardDef.gyTrigs ??= []).push({
      on: 'landfall',
      when: (_game, self, event) => event.perm.ctrl === self.ctrl,
      modes: [
        makeMode(
          rest(row(cardDef, 'Whenever')),
          [],
          fn((game, ctx) => {
            const { card } = ctx.ev;
            const inYard = () => game.same(ctx.ev.ref);
            if (!inYard()) {
              return;
            }
            game.may(ctx.ctrl, `Return ${card.name} from your graveyard to the battlefield?`, () => {
              if (inYard() && game.take(card)) {
                game.enter(card, card.owner);
              }
            });
          }),
        ),
      ],
    });
  });
  defineCard('Bitter Triumph', cardDef =>
    eitherCost(cardDef, { text: '3 life in place of discarding a card' }, discardOnCast(cardDef), {
      can: (game, me) => game.players[me].life >= 3,
      pay: (game, me) => game.life(me, -3),
      why: 'You cannot pay 3 life.',
    }),
  );
  defineCard('Reassembling Skeleton', cardDef => {
    const line = clean(cardDef);
    (cardDef.zoneAbs ??= []).push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost(manaIn(line)) },
        text: line,
        modes: [
          makeMode(
            after(line),
            [],
            fn((game, ctx) => {
              const { card } = ctx.paid;
              if (game.same(ctx.paid.ref) && game.take(card)) {
                game.enter(card, card.owner, { tapped: true });
              }
            }),
          ),
        ],
      },
    });
  });
  defineCard('Feed the Swarm', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature or enchantment an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { mv } = game.defOf(permanent);
          game.destroy(permanent);
          game.life(ctx.ctrl, -mv);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ other red cards

  const dragonToken = (line: string) => tokenOf(line);
  defineCard("Dragonlord's Servant", cardDef => cheaper(cardDef, spellDef => spellDef.subtypes.includes('Dragon')));
  defineCard('Dragonmaster Outcast', cardDef => {
    const six = (game: G, me: number) => game.lands(me).length >= 6;
    const line = clean(cardDef);
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          if (six(game, ctx.ctrl)) {
            game.exec(dragonToken(line), ctx);
          }
        }),
      ),
      { when: (game, self, event) => yours(game, self, event) && six(game, self.ctrl) },
    );
  });
  defineCard('Lathliss, Dragon Queen', cardDef => {
    const made = row(cardDef, 'Whenever');
    trig(cardDef, 'enters', makeMode(rest(made), [], dragonToken(made)), {
      when: (game, self, event) => otherOfMineAny(self, event) && !event.perm.token && sub(game, event.perm, 'Dragon'),
    });
    const line = row(cardDef, 'until end of turn');
    ability(
      cardDef,
      line,
      { mana: manaIn(line) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(game, ctx.ctrl, other => sub(game, other, 'Dragon'))) {
            eot(permanent, { p: 1 });
          }
        }),
      ),
    );
  });
  defineCard('Rapacious Dragon', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: 2 }]);
        }),
      ),
    ),
  );
  defineCard('Taurean Mauler', cardDef => {
    // Changeling: the card is every creature type, in every zone, and keeps them when it loses its abilities.
    // The list is read when it is asked for, since sets loaded after this one bring more creature types.
    const own = cardDef.subtypes;
    Object.defineProperty(cardDef, 'subtypes', {
      get: () => [...new Set([...own, ...creatureTypes()])],
      enumerable: true,
      configurable: true,
    });
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.may(ctx.ctrl, `Put a +1/+1 counter on ${game.label(self)}?`, () => {
            if (game.here(self)) {
              game.putCounters(self, '+1/+1', 1);
            }
          });
        }),
      ),
      { when: (_game, self, event) => event.player !== self.ctrl },
    );
  });

  // ------------------------------------------------------------------ other green cards

  defineCard('Goldvein Hydra', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          // Its power as it last existed on the battlefield (CR 608.2h), counters and Auras included.
          const n = ctx.ev.lki?.power ?? game.power(ctx.ev.perm);
          game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: Math.max(0, n), tapped: true }]);
        }),
      ),
    ),
  );
  defineCard('Inspiring Call', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const team = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.counters['+1/+1'] > 0);
          game.draw(ctx.ctrl, team.length);
          for (const permanent of team) {
            eot(permanent, { kws: ['indestructible'] });
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ other cards of more than one colour

  defineCard("Assassin's Trophy", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('permanent an opponent controls')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const who: number = permanent.ctrl;
          game.destroy(permanent);
          game.may(who, 'Search your library for a basic land card and put it onto the battlefield?', () =>
            search(
              game,
              who,
              'a basic land card',
              cardDef2 => cardDef2.basic && isLand(cardDef2),
              card => game.enter(card, who),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Deadly Brew', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const fits = (who: number) =>
            mine(
              game,
              who,
              permanent =>
                (game.isCreature(permanent) || game.hasType(permanent, 'planeswalker')) && game.canSacrifice(permanent),
            );
          const pick = (who: number, then: (gone?: any) => void) =>
            game.pickPerms(who, 'Choose a creature or planeswalker to sacrifice.', fits(who), 1, 1, ([gone]: any[]) =>
              then(gone),
            );
          // Both players choose, the player whose turn it is first, and then both permanents are sacrificed.
          const order = [game.active, 1 - game.active];
          pick(order[0], first =>
            pick(order[1], second => {
              // ponytail: sacrificed one after the other in the same effect, not in one event; nothing yet reads the gap.
              const gone = [first, second].filter(permanent => permanent && game.sacrifice(permanent));
              const lost = gone.find((permanent: any) => permanent.ctrl === ctx.ctrl);
              if (!lost) {
                return;
              }
              game.pickCards(
                ctx.ctrl,
                'You may return another permanent card from your graveyard to your hand.',
                game.players[ctx.ctrl].graveyard.filter(
                  (card: any) => card !== lost.card && isPermanent(def(card.name)),
                ),
                0,
                1,
                ([card]: any[]) => {
                  if (card) {
                    game.move(card, 'hand');
                  }
                },
              );
            }),
          );
        }),
      ),
    ),
  );
  defineCard('The Goose Mother', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'half X')),
        [],
        fn((game, ctx) => {
          game.createTokens(ctx.ctrl, [{ name: 'Food', n: Math.ceil((ctx.ev.perm.cast?.x ?? 0) / 2) }]);
        }),
      ),
    );
    // The attack trigger is compiled from the card's text.
  });
  defineCard('Stormcatch Mentor', cardDef => cheaper(cardDef, isSpellCard));
  defineCard('Tomik, Wielder of Law', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => game.hasType(permanent, 'planeswalker')).length;
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          game.life(1 - ctx.ctrl, -3);
          game.draw(ctx.ctrl, 1);
        }),
      ),
      // With two players, every attacking creature attacks this player or a planeswalker they control.
      { when: (game, self, event) => event.player !== self.ctrl && attackers(game).length >= 2 },
    );
  });
  defineCard('Zimone, All-Questioning', cardDef => {
    const line = clean(cardDef);
    const primo = namedToken(line.match(/create ([^,]+),/)![1], {
      types: ['creature'],
      subtypes: ['Fractal'],
      colors: ['G', 'U'],
      legendary: true,
      power: 0,
      toughness: 0,
      typeLine: 'Token Legendary Creature — Fractal',
    });
    const prime = (n: number) => n > 1 && Array.from({ length: n - 2 }, (_unused, i) => i + 2).every(k => n % k);
    const ready = (game: G, me: number) => (game.players[me].stats[LANDED] ?? 0) > 0 && prime(game.lands(me).length);
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          if (!ready(game, ctx.ctrl)) {
            return;
          }
          const n = game.lands(ctx.ctrl).length;
          createNamed(game, ctx.ctrl, primo, { afterEntering: (token: any) => game.putCounters(token, '+1/+1', n) });
        }),
      ),
      { when: (game, self, event) => yours(game, self, event) && ready(game, self.ctrl) },
    );
  });
  defineCard('Consuming Aberration', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = game.players[1 - permanent.ctrl].graveyard.length;
      return [n, n];
    };
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const opponent = game.players[1 - ctx.ctrl];
          const stop = opponent.library.findIndex((card: any) => isLand(def(card.name)));
          const cards = opponent.library.splice(0, stop < 0 ? opponent.library.length : stop + 1);
          for (const gone of cards) {
            game.bury(gone);
          }
          game.event(`${opponent.name} reveals ${names(cards)} and puts them into their graveyard.`);
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ other artifacts

  defineCard('Steel Hellkite', cardDef => {
    const line = row(cardDef, '{X}');
    ability(
      cardDef,
      line,
      { mana: parseCost('{X}') },
      makeMode(
        after(line).replace(/ Activate only once each turn\.$/, ''),
        [],
        fn((game, ctx) => {
          // The turn's log of combat damage to players, which still knows this creature once it has left.
          const hit = (player: number) =>
            game.turnLog.combatDamage.some((dealt: any) => dealt.perm === ctx.source && dealt.player === player);
          game.destroyAll(
            game.battlefield.filter(
              (permanent: any) =>
                !game.hasType(permanent, 'land') && game.defOf(permanent).mv === (ctx.x ?? 0) && hit(permanent.ctrl),
            ),
          );
        }),
      ),
      { once: true },
    );
  });

  // ------------------------------------------------------------------ cards Duskmourn finishes too

  // Overlord of the Mistmoors is also a Duskmourn card, and whichever of the two sets loads first finishes it.
  if (!def('Overlord of the Mistmoors').supported) {
    defineCard('Overlord of the Mistmoors', cardDef => {
      const line = row(cardDef, 'Whenever');
      const mode = { ...scripted(rest(line)), text: line };
      trig(cardDef, 'etb', mode);
      trig(cardDef, 'attacks', mode);
      const [, n, cost] = row(cardDef, 'Impending').match(/Impending (\d+)\D*(\{.*\})/)!;
      impending(cardDef, +n, cost);
    });
  }

  // ------------------------------------------------------------------ retried on the second pass

  const enchantedBy = (game: G, permanent: any, ctrl: number) =>
    game.battlefield.some(
      (aura: any) => aura.attached === permanent.id && aura.ctrl === ctrl && sub(game, aura, 'Aura'),
    );
  defineCard('Pacifism', cardDef =>
    boost(
      cardDef,
      (_game, source, permanent) => source.attached === permanent.id && { kws: ["can't attack or block"] },
    ),
  );
  defineCard('Gingerbrute', cardDef => {
    const line = row(cardDef, 'except by');
    ability(
      cardDef,
      line,
      { mana: manaIn(line) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.restrict({
            until: thisTurn(game),
            block: (inner: G, blocker: any, attacker: any) =>
              attacker === self && !inner.kws(blocker).has('haste')
                ? `${inner.label(attacker)}: ${after(line).replace('~', 'it')}`
                : null,
          });
        }),
      ),
    );
  });
  // The Map token, as lci.ts makes it, for when that set is not loaded; its wording is read from a card that prints
  // it as reminder text.
  if (!TOKENS.Map) {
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
          modes: [
            makeMode(
              mapText,
              [creature('creature you control')],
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
  // A Restless land's ability that makes it a creature until end of turn, and its attack trigger.
  const restless = (name: string, becomes: Partial<Boost>, onAttack: Effect, also?: (game: G, land: any) => void) =>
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
            const land = game.perm(ctx.source);
            if (!land) {
              return;
            }
            eot(land, { add: ['creature'], ...becomes });
            also?.(game, land);
          }),
        ),
      );
      trig(cardDef, 'attacks', makeMode(rest(row(cardDef, 'attacks')), [], onAttack));
    });
  restless(
    'Restless Anchorage',
    { subs: ['Bird'], base: [2, 3], colors: ['W', 'U'], kws: ['flying'] },
    fn((game, ctx) => createNamed(game, ctx.ctrl, 'Map')),
  );
  // "During your turn, this creature has first strike", given until end of turn with the rest.
  restless('Restless Spire', { subs: ['Elemental'], base: [2, 1], colors: ['U', 'R'] }, scryFx(1), (game, land) =>
    game.lasting.push({
      until: endOfTurn(game),
      boost: (permanent: any) =>
        permanent === land && game.active === permanent.ctrl ? { p: 0, t: 0, kws: ['first strike'] } : undefined,
    }),
  );
  // Discover N (CR 701.57), as lci.ts does it: exile from the top until a nonland card with mana value N or less,
  // cast it without paying its mana cost or put it into your hand, and the rest go to the bottom in a random order.
  const discover = (game: G, me: number, n: number) => {
    const player = game.players[me];
    const { hit: found, rest: others } = game.digUntil(me, (cardDef: CardDef) => !isLand(cardDef) && cardDef.mv <= n);
    const [card] = found;
    game.event(`${player.name} discovers ${n}, exiling ${names([...others, ...found])}.`);
    game.emit('discover', { player: me, n });
    if (!card) {
      game.bottomRandom(me, others);
      return;
    }
    player.exile.push(card);
    const keep = () => {
      game.move(card, 'hand');
      game.bottomRandom(me, others);
    };
    game.may(
      me,
      `Discover: cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
      () => {
        game.castFree(me, card, { otherwise: () => game.move(card, 'hand') });
        game.bottomRandom(me, others);
      },
      keep,
    );
  };
  defineCard('Chimil, the Inner Sun', cardDef => {
    hooks(cardDef).noCounter = (_game, source, item) => item.kind === 'spell' && item.ctrl === source.ctrl;
    const n = +row(cardDef, 'discover').match(/discover (\d+)/)![1];
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'discover')),
        [],
        fn((game, ctx) => discover(game, ctx.ctrl, n)),
      ),
    );
  });
  defineCard('Alien Symbiosis', cardDef => {
    boost(cardDef, (_game, source, permanent) => source.attached === permanent.id && { p: 1, t: 1, kws: ['menace'] });
    hooks(cardDef).types = (_game, source, permanent) => source.attached === permanent.id && { add: ['Symbiote'] };
    cardDef.gyCast = { add: discardCost };
  });
  defineCard('Troyan, Gutsy Explorer', cardDef => {
    const line = row(cardDef, 'Spend this mana');
    const only = (tags: string[]) =>
      tags.includes('spell') && (tags.includes('x') || tags.some(tag => /^mv\d+$/.test(tag) && +tag.slice(2) >= 5));
    // Activated by the player before casting, so the mana it makes waits in the pool with its restriction.
    ability(cardDef, line, { tap: true }, makeMode(line, [], { op: 'mana', out: [['G'], ['U']], only }), {
      mana: true,
    });
  });
  defineCard('Ingenious Prodigy', cardDef => {
    cardDef.keywords.push('skulk');
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) > game.power(attacker)
        ? `${game.label(attacker)} has skulk, and ${game.label(blocker)} has greater power.`
        : null;
    const counted = (self: any) => (self?.counters['+1/+1'] ?? 0) > 0;
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!counted(self)) {
            return;
          }
          game.may(ctx.ctrl, `${ctx.name}: remove a +1/+1 counter from it to draw a card?`, () => {
            self.counters['+1/+1'] -= 1;
            game.draw(ctx.ctrl, 1);
          });
        }),
      ),
      { when: (game, self, event) => yours(game, self, event) && counted(self) },
    );
  });
  defineCard('Eriette of the Charmed Apple', cardDef => {
    hooks(cardDef).attack = (game, source, attacker, target) =>
      (target === source.ctrl || target?.ctrl === source.ctrl) && enchantedBy(game, attacker, source.ctrl)
        ? `${game.label(attacker)} is enchanted by an Aura ${game.pname(source.ctrl)} controls and can't attack them or their planeswalkers.`
        : null;
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Aura')).length;
          game.life(1 - ctx.ctrl, -n);
          game.life(ctx.ctrl, n);
        }),
      ),
    );
  });
  defineCard('The Clone Saga', cardDef => {
    const chapter = (numeral: string) =>
      clean(cardDef)
        .split('\n')
        .find(line => line.startsWith(`${numeral} — `))!
        .slice(numeral.length + 3);
    const second = chapter('II');
    trig(
      cardDef,
      'chapter',
      makeMode(
        second,
        [],
        fn((game, ctx) => {
          let done = false;
          game.whenever(
            ctx.ctrl,
            cardDef.name,
            'cast',
            [
              makeMode(
                second,
                [],
                fn((inner, later) => {
                  const { item } = later.ev;
                  if (inner.stack.includes(item)) {
                    inner.copySpell(item, later.ctrl, { legendary: false });
                  }
                }),
              ),
            ],
            {
              test: (event: any) => {
                if (done || event.player !== ctx.ctrl || !event.d.types.includes('creature')) {
                  return false;
                }
                done = true;
                return true;
              },
            },
          );
        }),
      ),
      { chapters: [2] },
    );
    const third = chapter('III');
    const draws = third.slice(third.indexOf('. ') + 2);
    trig(
      cardDef,
      'chapter',
      makeMode(
        third,
        [],
        fn((game, ctx) =>
          game.chooseName(
            ctx.ctrl,
            `${cardDef.name}: choose a card name.`,
            () => true,
            (name: string) =>
              game.whenever(ctx.ctrl, cardDef.name, 'combatDamage', [makeMode(draws, [], { op: 'draw', n: 1 })], {
                test: (event: any) =>
                  game.isCreature(event.perm) && game.nameOf(event.perm).toLowerCase() === name.toLowerCase(),
              }),
          ),
        ),
      ),
      { chapters: [3] },
    );
  });
  // A spell or ability on the stack whose targets are one object or player, chosen once.
  const oneTarget = (item: any) => (item.targets ?? []).filter(Boolean).length === 1;
  const idLabel = (game: G, id: string) => {
    const permanent = game.perm(id);
    if (permanent) {
      return game.label(permanent);
    }
    if (/^P\d$/.test(id)) {
      return game.pname(+id[1]);
    }
    const item = game.stack.find((entry: any) => entry.id === id);
    const card = game.players.flatMap((player: any) => player.graveyard).find((each: any) => each.id === id);
    return item?.name ?? card?.name ?? id;
  };
  defineCard('Bolt Bend', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      creatures(game, playerIndex).some((permanent: any) => game.power(permanent) >= 4) ? 3 : 0;
    const line = row(cardDef, 'Change the target');
    spell(
      cardDef,
      makeMode(
        line,
        [onStack('spell or ability with a single target', oneTarget)],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item || !oneTarget(item)) {
            return;
          }
          // CR 115.7a: the target must change to another legal target if there is one, and stays as it is if not. A
          // spell or ability can never become its own target (CR 115.5).
          const slot = item.targets.findIndex(Boolean);
          const was = item.targets[slot];
          const aim = { by: item.card ? game.spellDef(item) : undefined, ev: item.ev, x: item.x };
          const legal = (id: string) => {
            const trial = item.targets.map((other: any, i: number) => (i === slot ? id : other));
            return !item.mode.check?.(game, item.ctrl, trial, aim.ev, aim.x);
          };
          const options = game
            .candidates(item.mode.targets[slot], item.ctrl, item.source, aim)
            .filter((id: string) => id !== was && id !== item.id && legal(id));
          if (!options.length) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `${ctx.name}: choose the new target of ${item.name} in place of ${idLabel(game, was)}.`,
            options.map((id: string) => ({ id, label: idLabel(game, id) })),
            1,
            1,
            ([id]: string[]) => {
              item.targets[slot] = id;
              game.event(`${game.pname(ctx.ctrl)} changes the target of ${item.name} to ${idLabel(game, id)}.`);
              // The new target becomes a target (ward triggers), but changing a target is no crime.
              game.wardTriggers({ ...item, uncast: true, targets: [id] });
            },
          );
        }),
      ),
    );
  });
  defineCard('Muldrotha, the Gravetide', cardDef => {
    const kinds = ['artifact', 'creature', 'enchantment', 'planeswalker', 'battle'];
    const key = (type: string) => `muldrotha:${type}`;
    // The permanent types this Muldrotha has not let its controller use yet this turn.
    const open = (game: G, self: any, types: string[]) => types.filter(type => self.used[key(type)] !== game.turn);
    // A card with more than one unused permanent type uses the one its controller chooses, asked once the spell is
    // cast and before anything else can happen.
    const use = (game: G, self: any, card: any, types: string[]) => {
      const mark = (type: string) => {
        self.used[key(type)] = game.turn;
        game.event(`${card.name} uses the ${type} permission of ${game.label(self)} this turn.`);
      };
      const left = open(game, self, types);
      if (left.length < 2) {
        if (left[0]) {
          mark(left[0]);
        }
        return;
      }
      game.queue.unshift(() =>
        game.choose(
          self.ctrl,
          `${game.label(self)}: choose which permanent type ${card.name} counts as.`,
          left.map(type => ({ id: type, label: type })),
          1,
          1,
          ([type]: string[]) => mark(type),
        ),
      );
    };
    hooks(cardDef).permit = (game, self, playerIndex) => {
      if (game.active !== playerIndex) {
        return [];
      }
      const { graveyard } = game.players[playerIndex];
      return graveyard.flatMap((card: any) => {
        const whole = def(card.name);
        if (isLand(whole)) {
          return open(game, self, ['land']).length
            ? [{ c: card, zone: graveyard, onUse: (now: G) => use(now, self, card, ['land']) }]
            : [];
        }
        // The card itself, and any other face of it that is a permanent spell, such as a modal card's back face.
        return [whole.name, ...(whole.faces ?? [])].flatMap(face => {
          const types = def(face).types.filter(type => kinds.includes(type));
          if (!open(game, self, types).length) {
            return [];
          }
          return [
            {
              c: card,
              zone: graveyard,
              spellOnly: true,
              ...(face !== whole.name && { face }),
              onUse: (now: G) => use(now, self, card, types),
            },
          ];
        });
      });
    };
  });
  // The subtypes of the loaded lands that are not creatures, worked out again when another set has loaded.
  let landTypesFor = -1;
  let landTypes = new Set<string>();
  const landTypeSet = () => {
    const loaded = Object.keys(SET_NAMES).length;
    if (loaded !== landTypesFor) {
      landTypesFor = loaded;
      landTypes = new Set(
        Object.values(CARDS)
          .filter(cardDef => cardDef.types.includes('land') && !cardDef.types.includes('creature'))
          .flatMap(cardDef => cardDef.subtypes),
      );
    }
    return landTypes;
  };
  defineCard('Imprisoned in the Moon', cardDef => {
    // ponytail: as with Witness Protection in fdn.ts, the permanent has no abilities for as long as the Aura stays
    // on the battlefield, so an Aura moved onto another permanent would leave the first one without them. No card
    // in the Standard pool moves an Aura that is already attached, so this cannot happen in a game yet; follow the
    // attachment if one arrives.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (host) {
        blankWhile(host, source);
      }
    };
    // It keeps its supertypes and land types (CR 205.1b) and loses every other type.
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.id === source.attached && {
        types: ['land'],
        subs: game.subtypes(permanent).filter((type: string) => landTypeSet().has(type)),
      };
    boost(cardDef, (_game, source, permanent) => permanent.id === source.attached && { colors: [] });
    hooks(cardDef).mana = (_game, source, permanent) => permanent.id === source.attached && [{ colors: ['C'] }];
  });
  defineCard('Secluded Courtyard', cardDef => {
    typeAsEnters(cardDef);
    // Its second mana ability, which it may tap for in place of {C}.
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent === source &&
      source.note !== undefined && [
        {
          colors: ['W', 'U', 'B', 'R', 'G'],
          only: (tags: string[]) =>
            (tags.includes('spell') && tags.includes('creature') && tags.includes(source.note)) ||
            (tags.includes('source:creature') && tags.includes(`source:${source.note}`)),
        },
      ];
  });
  defineCard('Chameleon, Master of Disguise', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickPerms(
        ctrl,
        `You may have ${cardDef.name} enter as a copy of a creature you control. Choose nothing to have it enter as itself.`,
        game.battlefield.filter((permanent: any) => permanent.ctrl === ctrl && game.isCreature(permanent)),
        0,
        1,
        ([copied]: any[]) => enter(copied ? { copyOf: copied, except: { name: cardDef.name } } : {}),
      );
    withMayhem(cardDef, manaIn(row(cardDef, 'Mayhem')));
  });
  defineCard("Elusive Otter // Grove's Bounty", cardDef => {
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) < game.power(attacker)
        ? `Creatures with power less than ${game.label(attacker)}'s can't block it.`
        : null;
  });
  defineCard("Grove's Bounty", cardDef =>
    spell(cardDef, {
      ...divided(clean(cardDef).split('\n').at(-1)!, 'X', [battlefield('creature you control', { optional: true })], {
        op: 'counters',
        kind: '+1/+1',
        n: 0,
        t: 0,
      }),
      slots: 'candidates',
    }),
  );

  // ------------------------------------------------------------------ compiled cards the compiler read wrongly

  defineCard('Massacre Girl, Known Killer', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) => permanent.ctrl === source.ctrl && game.isCreature(permanent) && { kws: ['wither'] },
    );
    const line = row(cardDef, 'toughness was less than 1');
    trig(
      cardDef,
      'creatureDies',
      { ...scripted(`D${line.slice(line.lastIndexOf(', ') + 3)}`), text: rest(line) },
      {
        when: (_game, self, event) => event.lki.ctrl !== self.ctrl && event.lki.toughness < 1,
      },
    );
  });
}

export const misc: SetPlugin = {
  code: 'misc',
  name: 'Other Standard cards',
  requires: ['standard'],
  data: false,
  mechanics: [crew, entries, mayhem, webSlinging],
  cards: finishCards,
};
