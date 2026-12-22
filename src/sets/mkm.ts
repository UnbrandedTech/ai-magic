// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { Activated, CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { CARDS, def, parseCost, script } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { cases } from '../mechanics/case.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import {
  AS_TURNED_UP,
  cloak,
  DISGUISE_LESS,
  disguise,
  disguiseOf,
  isFaceDown,
  LOCK,
  turnUp,
} from '../mechanics/disguise.ts';
import { faces } from '../mechanics/faces.ts';
import { GRANTS, grants } from '../mechanics/grants.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { ALIBI, clearSuspicion, isSuspected, suspect, suspectIt } from '../mechanics/suspect.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  boost,
  both,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  discardCost,
  divided,
  eitherCost,
  endOfTurn,
  eot,
  filterOf,
  flag,
  fn,
  fromGraveyard,
  type G,
  graveyardTarget,
  hit,
  hooks,
  isLand,
  isPermanent,
  make,
  makeMode,
  mine,
  namedToken,
  names,
  OPP,
  pickOf,
  plusToken,
  sacOne,
  scripted,
  search,
  searchRevealed,
  solving,
  spell,
  tapN,
  targetPerms,
  tokenFx,
  trig,
  xSlots,
  yours,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ shared pieces

  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(/\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|Case)\b/gi, '~');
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
  const itself = (_game: any, self: any, event: any) => event.perm === self;
  // "When this creature is turned face up": the disguise mechanic emits the event with the permanent.
  const faceUp = (cardDef: CardDef, mode: Mode) => trig(cardDef, 'turnedUp', mode, { when: itself });

  const tgt = (game: G, ctx: Ctx, i = 0) => game.perm(ctx.targets[i]);
  // The creature an Aura enchants, or last enchanted when the Aura has left (CR 608.2h).
  const auraHolder = (game: G, ctx: Ctx) =>
    game.perm(game.perm(ctx.source)?.attached ?? game.lki(ctx.source)?.attached);
  const keep = (permanent: any, change: any) => {
    permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], ...change }];
  };
  const clue = (game: G, playerIndex: number) => createNamed(game, playerIndex, 'Clue');
  // "Whenever you attack with three or more creatures": the rest of that line is the effect.
  const attackWithThree = (cardDef: CardDef) =>
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'Whenever you attack'))), {
      when: (game, source, event) => yours(game, source, event) && game.combat?.attackers.length >= 3,
    });
  // "Whenever another creature you control with power 2 or less enters": the rest of that line is the effect.
  const smallArrival = (cardDef: CardDef) =>
    trig(cardDef, 'creatureEnters', scripted(rest(row(cardDef, 'Whenever another'))), {
      when: (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && game.power(event.perm) <= 2,
    });
  // The same ability for when the creature enters and for when it attacks.
  const entersOrAttacks = (cardDef: CardDef, mode: Mode) => {
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  };

  // Collect evidence N (CR 701.59): exile cards with total mana value N or greater from your graveyard.
  // `casting` is a card being cast, which has left the graveyard by the time the cost is paid (CR 601.2a).
  const evidenceIn = (game: G, playerIndex: number, casting?: any) =>
    game.players[playerIndex].graveyard
      .filter((card: any) => card !== casting)
      .reduce((total: number, card: any) => total + def(card.name).mv, 0);
  const canCollect = (game: G, playerIndex: number, n: number, casting?: any) =>
    evidenceIn(game, playerIndex, casting) >= n;
  // `then` is told the cards exiled, for "cards exiled with it".
  const collect = (game: G, playerIndex: number, n: number, then: (exiled: any[]) => void, short = '') => {
    const { graveyard } = game.players[playerIndex];
    // Asked only once the cost was found payable, so this is a safeguard against asking for ever.
    if (!canCollect(game, playerIndex, n)) {
      game.event(`${game.pname(playerIndex)} cannot collect evidence ${n}.`);
      then([]);
      return;
    }
    game.pickCards(
      playerIndex,
      `${short}Collect evidence ${n}: exile cards with total mana value ${n} or greater from your graveyard.`,
      graveyard,
      1,
      graveyard.length,
      (chosen: any[]) => {
        const total = chosen.reduce((sum, card) => sum + def(card.name).mv, 0);
        // A choice that falls short does not collect evidence, so the player is asked again, as at a table.
        if (total < n) {
          collect(game, playerIndex, n, then, `Those cards have a total mana value of only ${total}. `);
          return;
        }
        for (const card of chosen) {
          game.move(card, 'exile');
        }
        game.event(`${game.pname(playerIndex)} collects evidence ${n} by exiling ${names(chosen)}.`);
        game.emit('evidence', { player: playerIndex });
        then(chosen);
      },
    );
  };
  // Collect evidence N as part of the cost of an activated ability.
  const evidenceCost = (n: number) => ({
    can: (game: G, holder: any, playerIndex: number) => canCollect(game, playerIndex, n, holder?.card),
    pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      collect(game, playerIndex, n, next),
  });
  // "As an additional cost to cast this spell, you may collect evidence N": offered the way a kicker is, and paid
  // as the spell is cast. The spell's effect reads ctx.kicked for whether evidence was collected.
  const evidenceKicker = (cardDef: CardDef, n: number) => {
    cardDef.kicker = { text: `collect evidence ${n}` };
    hooks(cardDef).check = (game, playerIndex, choice) =>
      choice.kicked && !canCollect(game, playerIndex, n)
        ? `Your graveyard does not hold cards with total mana value ${n} to collect as evidence.`
        : null;
    hooks(cardDef).onCast = (game, item) => {
      if (item.kicked) {
        collect(game, item.ctrl, n, () => {});
      }
    };
  };
  // "You may collect evidence N rather than pay the mana cost for spells you cast", from any zone.
  defineCard('Conspiracy Unraveler', cardDef => {
    const [, n] = cardDef.text.match(/collect evidence (\d+) rather than/)!;
    const alt = { cost: parseCost('{0}'), text: `collect evidence ${n}`, add: evidenceCost(+n) };
    hooks(cardDef).altCost = () => [alt];
  });
  // A Case: the solved face gets its ability, then the card gets its "to solve" ability. `shared` is for an
  // ability the Case has in both states that the compiler could not read.
  const caseOf = (
    name: string,
    test: (game: G, permanent: any) => boolean,
    solved: (face: CardDef) => void,
    shared: (face: CardDef) => void = () => {},
  ) => {
    defineCard(CARDS[name].solved!, face => {
      shared(face);
      solved(face);
    });
    defineCard(name, cardDef => {
      shared(cardDef);
      cardDef.triggers.push(solving(row(cardDef, 'To solve'), test));
    });
  };
  const solvedRow = (face: CardDef, has: string) => row(face, has).replace(/^Solved — /, '');

  // ------------------------------------------------------------------ white

  caseOf(
    'Case of the Shattered Pact',
    (game, permanent) =>
      new Set(mine(game, permanent.ctrl).flatMap((other: any) => game.defOf(other).colors)).size >= 5,
    face =>
      trig(
        face,
        'combat',
        makeMode(
          rest(solvedRow(face, 'beginning of combat')),
          [battlefield('creature you control')],
          fn((game, ctx) => {
            const permanent = tgt(game, ctx);
            if (permanent) {
              eot(permanent, { kws: ['flying', 'double strike', 'vigilance'] });
            }
          }),
        ),
      ),
  );
  defineCard('Absolving Lammasu', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn(game => {
          for (const permanent of game.battlefield) {
            clearSuspicion(game, permanent);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          game.life(ctx.ctrl, 3);
          suspectIt(game, tgt(game, ctx));
        }),
      ),
    );
  });
  defineCard('Call a Surprise Witness', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          graveyardTarget(
            'a creature card with mana value 3 or less in your graveyard',
            card => card.types.includes('creature') && card.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          game.enter(card, ctx.ctrl, { counters: { flying: 1 }, perma: [{ add: ['Spirit'] }] });
        }),
      ),
    ),
  );
  caseOf(
    'Case of the Uneaten Feast',
    (game, permanent) => (game.players[permanent.ctrl].stats.lifeGained ?? 0) >= 5,
    face =>
      ability(
        face,
        solvedRow(face, 'Sacrifice'),
        { sac: true },
        makeMode(
          after(solvedRow(face, 'Sacrifice')),
          [],
          fn((game, ctx) => {
            // The creature cards in the graveyard now are the ones that gain the permission (CR 611.2c).
            for (const card of game.players[ctx.ctrl].graveyard) {
              if (def(card.name).types.includes('creature')) {
                game.grant(card, { by: ctx.ctrl, zone: 'graveyard', until: game.turn, spellOnly: true });
              }
            }
          }),
        ),
      ),
  );
  defineCard('Doorkeeper Thrull', cardDef => flag(cardDef, 'noEtbTriggers'));
  defineCard('Due Diligence', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [
          pickOf(
            'a creature you control other than the enchanted creature',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && permanent.id !== game.perm(source)?.attached,
          ),
        ],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            eot(permanent, { p: 2, t: 2, kws: ['vigilance'] });
          }
        }),
      ),
    ),
  );
  defineCard('Essence of Antiquity', cardDef =>
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { kws: ['hexproof'] });
            game.untap(permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Griffnaut Tracker', cardDef => {
    const anyCard: TargetSpec = {
      zone: 'gy',
      optional: true,
      desc: 'a card in a graveyard',
      group: 'single graveyard',
      pick: game => game.players.flatMap((player: any) => player.graveyard.map((card: any) => card.id)),
    };
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(row(cardDef, 'enters')),
        [anyCard, anyCard],
        fn((game, ctx) => {
          for (const card of ctx.targets.map((id: string | null) => game.gyCard(id)).filter(Boolean)) {
            game.move(card, 'exile');
          }
        }),
      ),
      check: (game, _ctrl, targets) =>
        new Set(targets.filter(Boolean).map(id => game.gyCard(id)?.owner)).size > 1
          ? 'Both cards must come from a single graveyard.'
          : null,
      checkText: 'both cards from a single graveyard',
    });
  });
  defineCard('Haazda Vigilante', cardDef =>
    entersOrAttacks(
      cardDef,
      makeMode(
        rest(clean(cardDef)),
        [
          pickOf(
            'a creature you control with power 2 or less',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        { op: 'counters', n: 1, t: 0, kind: '+1/+1' },
      ),
    ),
  );
  defineCard('Karlov Watchdog', cardDef => {
    flag(cardDef, LOCK);
    attackWithThree(cardDef);
  });
  defineCard('Krovod Haunch', cardDef =>
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'graveyard from the battlefield'))), {
      when: (_game, self, event) => event.perm === self && event.to === 'graveyard',
    }),
  );
  defineCard('Marketwatch Phantom', smallArrival);
  defineCard('Neighborhood Guardian', smallArrival);
  defineCard('No Witnesses', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn(game => {
          const counts = [0, 1].map(playerIndex => creatures(game, playerIndex).length);
          for (const playerIndex of [0, 1]) {
            if (counts[playerIndex] === Math.max(...counts)) {
              clue(game, playerIndex);
            }
          }
          game.destroyAll(game.battlefield.filter((each: any) => game.isCreature(each)));
        }),
      ),
    ),
  );
  defineCard('Perimeter Enforcer', cardDef => {
    const line = row(cardDef, 'Detective');
    const mode = scripted(line.slice(line.lastIndexOf(', ') + 2));
    trig(cardDef, 'enters', mode, {
      when: (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'Detective'),
    });
    trig(cardDef, 'turnedUp', mode, {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'Detective'),
    });
  });
  defineCard('Anzrag, the Quake-Mole', cardDef => {
    const blocked = row(cardDef, 'becomes blocked');
    trig(
      cardDef,
      'becameBlocked',
      makeMode(
        after(blocked),
        [],
        { op: 'untap', filter: filterOf('creature you control') },
        fn(game => game.addSteps([...COMBAT_STEPS])),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
    const line = row(cardDef, 'must be blocked');
    ability(
      cardDef,
      line,
      { mana: '{3}{R}{R}{G}{G}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { kws: ['must be blocked'] });
          }
        }),
      ),
    );
  });
  defineCard('Sanctuary Wall', cardDef => {
    const line = row(cardDef, 'stun counter');
    ability(
      cardDef,
      line,
      { mana: '{2}{W}', tap: true },
      makeMode(
        after(line),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          game.may(ctx.ctrl, `Put a stun counter on ${game.label(permanent)}, and one on ${ctx.name}?`, () => {
            game.putCounters(permanent, 'stun', 1);
            const wall = game.perm(ctx.source);
            if (wall) {
              game.putCounters(wall, 'stun', 1);
            }
          });
        }),
      ),
    );
  });
  defineCard('Seasoned Consultant', attackWithThree);
  defineCard('Unyielding Gatekeeper', cardDef => {
    const text = rest(row(cardDef, 'turned face up'));
    const detective = tokenFx(`create ${text.match(/creates (an? [^.]+)\./)![1]}.`);
    faceUp(
      cardDef,
      makeMode(
        text,
        scripted(`${text.split('. ')[0]}.`).targets,
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          const { card, ctrl, token } = permanent;
          game.leave(permanent, 'exile');
          if (ctrl !== ctx.ctrl) {
            game.exec(detective, { ...ctx, ctrl });
          } else if (!token && game.players[card.owner].exile.includes(card) && game.take(card)) {
            game.enter(card, card.owner, { tapped: true });
          }
        }),
      ),
    );
  });
  defineCard('Wojek Investigator', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(row(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          if (game.players[1 - ctx.ctrl].hand.length > game.players[ctx.ctrl].hand.length) {
            clue(game, ctx.ctrl);
          }
        }),
      ),
    ),
  );
  defineCard('Wrench', cardDef => {
    const [, quoted] = row(cardDef, 'Equipped creature').match(/"([^"]+)"/)!;
    const given: Activated = {
      cost: { mana: parseCost(quoted.split(',')[0]), tap: true },
      text: quoted,
      modes: [scripted(after(quoted))],
    };
    cardDef.attach = { p: 1, t: 1, kws: ['vigilance'] };
    GRANTS.set(cardDef.name, (_game, source, permanent) => (source.attached === permanent.id ? [given] : []));
  });

  // ------------------------------------------------------------------ blue

  defineCard('Agency Outfitter', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const zones: [string, any[]][] = [
            ['graveyard', player.graveyard],
            ['hand', player.hand],
            ['library', player.library],
          ];
          let searched = false;
          // One card of each name, from whichever of the three zones the player picks for it.
          const find = ([name, ...others]: string[]) => {
            if (!name) {
              if (searched) {
                game.shuffle(player.library);
              }
              return;
            }
            const options = zones
              .filter(([, cards]) => cards.some(card => card.name === name))
              .map(([zone]) => ({ id: zone, label: `${name} from your ${zone}` }));
            game.choose(
              ctx.ctrl,
              `Put ${name} onto the battlefield? Choose where it comes from, or nothing.`,
              options,
              0,
              1,
              ([zone]: string[]) => {
                const card = zones.find(([each]) => each === zone)?.[1].find(each => each.name === name);
                searched ||= zone === 'library';
                if (card && game.take(card)) {
                  game.enter(card, ctx.ctrl);
                }
                find(others);
              },
            );
          };
          find(
            row(cardDef, 'enters')
              .match(/named ([A-Z][A-Za-z ]+?)(?= and\/or| and put)/g)!
              .map(found => found.slice(6)),
          );
        }),
      ),
    ),
  );
  defineCard('Behind the Mask', cardDef => {
    evidenceKicker(cardDef, 6);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Until end of turn'),
        [battlefield('artifact or creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            eot(permanent, { add: ['artifact', 'creature'], base: ctx.kicked ? [1, 1] : [4, 3] });
          }
        }),
      ),
    );
  });
  defineCard('Benthic Criminologists', cardDef => entersOrAttacks(cardDef, scripted(rest(clean(cardDef)))));
  defineCard('Bubble Smuggler', cardDef =>
    AS_TURNED_UP.set(cardDef.name, (game, permanent) => game.putCounters(permanent, '+1/+1', 4)),
  );
  caseOf(
    'Case of the Filched Falcon',
    (game, permanent) => mine(game, permanent.ctrl, other => game.hasType(other, 'artifact')).length >= 3,
    face => {
      const line = solvedRow(face, 'Sacrifice');
      ability(
        face,
        line,
        { mana: line.split(',')[0], sac: true },
        makeMode(
          after(line),
          [
            pickOf(
              'a noncreature artifact',
              (game, permanent) => game.hasType(permanent, 'artifact') && !game.isCreature(permanent),
            ),
          ],
          fn((game, ctx) => {
            const permanent = tgt(game, ctx);
            if (!permanent) {
              return;
            }
            game.putCounters(permanent, '+1/+1', 4);
            keep(permanent, { add: ['creature', 'Bird'], base: [0, 0], kws: ['flying'] });
          }),
        ),
      );
    },
  );

  // A token-making effect read from a phrase such as "creates two tapped 1/1 ... tokens" inside a longer line.
  const tokenIn = (line: string): Effect => {
    const [, what] = line.match(/[Cc]reates? ((?:an?|two|three) .*? tokens?(?: with [a-z ]+?)?)[,.]/)!;
    return { ...tokenFx(`create ${what.replace('tapped ', '')}.`), tapped: what.includes('tapped ') };
  };
  const topOrBottom = (game: G, playerIndex: number, what: string, then: (to: 'top' | 'bottom') => void) =>
    game.choose(
      playerIndex,
      `Put ${what} on the top or the bottom of your library?`,
      [
        { id: 'top', label: 'Top' },
        { id: 'bottom', label: 'Bottom' },
      ],
      1,
      1,
      ([to]: ('top' | 'bottom')[]) => then(to),
    );
  // Cost: sacrifice another creature. Whether it was suspected is remembered in `paid`.
  const sacAnotherCreature = {
    can: (game: G, permanent: any, playerIndex: number) =>
      creatures(game, playerIndex).some((other: any) => other !== permanent && game.canSacrifice(other)),
    pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
      game.pickPerms(
        playerIndex,
        'Choose another creature to sacrifice.',
        creatures(game, playerIndex).filter((other: any) => other !== permanent && game.canSacrifice(other)),
        1,
        1,
        ([other]: any[]) => {
          // Nothing is left to sacrifice when the only other creature was itself spent on the mana.
          if (other) {
            paid.suspected = isSuspected(other);
            game.leave(other, 'graveyard');
          }
          next();
        },
      ),
  };
  const opponentsCreature = () =>
    pickOf(
      "a creature you don't control",
      (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
    );

  defineCard('Crimestopper Sprite', cardDef => {
    evidenceKicker(cardDef, 6);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          // The spell's evidence, which still counts once the Sprite itself has left (CR 608.2h).
          if (ctx.ev?.perm?.cast?.kicked) {
            game.putCounters(permanent, 'stun', 1);
          }
        }),
      ),
    );
  });
  defineCard('Cryptic Coat', cardDef => {
    cardDef.attach = { p: 1, t: 0, kws: ["can't be blocked"] };
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const [card] = game.players[ctx.ctrl].library;
          const coat = game.perm(ctx.source);
          const wearer = card && cloak(game, ctx.ctrl, card);
          if (wearer && coat) {
            game.attach(coat, wearer, true);
          }
        }),
      ),
    );
    if (!cardDef.activated.length) {
      const line = row(cardDef, 'Return');
      ability(cardDef, line, { mana: line.split(':')[0] }, makeMode(after(line), [], { op: 'bounce', t: 'self' }));
    }
  });
  defineCard('Curious Inquiry', cardDef => {
    cardDef.attach = { p: 1, t: 1, kws: [] };
    const [, quoted] = row(cardDef, 'Enchanted creature').match(/"([^"]+)"/)!;
    // The enchanted creature has the ability, so its controller is the one who investigates, even once the Aura has
    // left.
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        quoted,
        [],
        fn((game, ctx) => {
          clue(game, ctx.ev.perm.ctrl);
        }),
      ),
      { when: (_game, self, event) => event.perm.id === self.attached },
    );
  });
  defineCard('Dramatic Accusation', cardDef => {
    flag(cardDef, 'freeze');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          if (auraHolder(game, ctx)) {
            game.tap(auraHolder(game, ctx));
          }
        }),
      ),
    );
    const line = row(cardDef, 'Shuffle');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const permanent = auraHolder(game, ctx);
          if (!permanent) {
            return;
          }
          game.leave(permanent, 'top');
          game.shuffle(game.players[permanent.card.owner].library);
        }),
      ),
    );
  });
  defineCard('Eliminate the Impossible', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          clue(game, ctx.ctrl);
          for (const permanent of creatures(game, 1 - ctx.ctrl)) {
            eot(permanent, { p: -2 });
            clearSuspicion(game, permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Forensic Researcher', cardDef => {
    const line = row(cardDef, 'Collect evidence');
    ability(
      cardDef,
      line,
      { tap: true, extra: evidenceCost(3) },
      makeMode(after(line), [opponentsCreature()], { op: 'tap', t: 0 }),
    );
  });
  defineCard('Hotshot Investigators', cardDef => {
    const text = rest(clean(cardDef));
    trig(
      cardDef,
      'etb',
      makeMode(
        text,
        scripted(`${text.split('. ')[0]}.`).targets,
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          const wasMine = permanent.ctrl === ctx.ctrl;
          game.leave(permanent, 'hand');
          if (wasMine) {
            clue(game, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Intrude on the Mind', cardDef => {
    const thopter = tokenIn(clean(cardDef));
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.slice(0, 5);
          game.event(`${player.name} reveals ${names(top)}.`);
          game.pickCards(
            ctx.ctrl,
            `You reveal ${names(top)}. Choose the cards of the first pile; the others make the second pile.`,
            top,
            0,
            top.length,
            (first: any[]) => {
              const second = top.filter((card: any) => !first.includes(card));
              game.choose(
                1 - ctx.ctrl,
                `Choose the pile ${player.name} puts into their hand; the other goes to their graveyard.`,
                [
                  { id: 'first', label: `First pile: ${names(first)}` },
                  { id: 'second', label: `Second pile: ${names(second)}` },
                ],
                1,
                1,
                ([pile]: string[]) => {
                  const [kept, lost] = pile === 'first' ? [first, second] : [second, first];
                  for (const card of kept) {
                    game.move(card, 'hand');
                  }
                  for (const card of lost) {
                    game.move(card, 'graveyard');
                  }
                  game.event(`${player.name} takes ${names(kept)}; ${names(lost)} go to the graveyard.`);
                  // The counters go on as the Thopter arrives, even when a replacement of its creation asks first.
                  game.createTokens(ctx.ctrl, [{ name: (thopter as any).token, n: 1 }], (made: any[]) => {
                    for (const token of made) {
                      game.putCounters(token, '+1/+1', lost.length);
                    }
                  });
                },
                true,
              );
            },
          );
        }),
      ),
    );
  });
  defineCard('Mistway Spy', cardDef => {
    const text = rest(row(cardDef, 'turned face up'));
    faceUp(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'combatDamage',
            test: (event: any) => event.perm.ctrl === ctx.ctrl,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: text.slice(text.indexOf('whenever')),
            fn: () => clue(game, ctx.ctrl),
          }),
        ),
      ),
    );
  });
  defineCard('Out Cold', cardDef => {
    cardDef.uncounterable = true;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'stun counter'),
        anyNumber(battlefield('creature'), 2),
        fn((game, ctx) => {
          for (const permanent of targetPerms(game, ctx)) {
            game.tap(permanent);
            game.putCounters(permanent, 'stun', 1);
          }
          clue(game, ctx.ctrl);
        }),
      ),
    );
  });
  defineCard('Projektor Inspector', cardDef => {
    const line = clean(cardDef);
    const mode = makeMode(
      line.slice(line.indexOf('you may')),
      [],
      fn((game, ctx) =>
        game.may(ctx.ctrl, 'Draw a card, then discard a card?', () => {
          game.draw(ctx.ctrl, 1);
          game.pickCards(ctx.ctrl, 'Discard a card.', game.players[ctx.ctrl].hand, 1, 1, (cards: any[]) =>
            game.discardCards(ctx.ctrl, cards),
          );
        }),
      ),
    );
    trig(cardDef, 'enters', mode, {
      when: (game, self, event) =>
        event.perm === self || (event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'Detective')),
    });
    trig(cardDef, 'turnedUp', mode, {
      when: (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'Detective'),
    });
  });
  defineCard('Reasonable Doubt', cardDef => {
    const counter = scripted(row(cardDef, 'Counter'));
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replace('\n', ' '),
        [...counter.targets, battlefield('creature', { optional: true })],
        ...counter.effects,
        fn((game, ctx) => suspectIt(game, tgt(game, ctx, 1))),
      ),
    );
  });
  defineCard('Steamcore Scholar', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 2);
          const { hand } = game.players[ctx.ctrl];
          const enough = (card: any) => {
            const cardDef2 = def(card.name);
            return (
              cardDef2.types.includes('instant') ||
              cardDef2.types.includes('sorcery') ||
              (cardDef2.types.includes('creature') && cardDef2.keywords.includes('flying'))
            );
          };
          game.pickCards(
            ctx.ctrl,
            'Discard a card. An instant, a sorcery or a creature card with flying is the only card you discard; after any other card you discard a second.',
            hand,
            1,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.discardCards(ctx.ctrl, [card]);
              if (enough(card)) {
                return;
              }
              // The hand as it is after the first discard, which the engine keeps as a new list.
              game.pickCards(ctx.ctrl, 'Discard a second card.', game.players[ctx.ctrl].hand, 1, 1, (more: any[]) =>
                game.discardCards(ctx.ctrl, more),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Sudden Setback', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          {
            zone: 'bf',
            desc: 'a spell or a nonland permanent',
            // The engine's own lists, so hexproof, protection and the rest still decide what can be targeted.
            pick: (game, ctrl, source, _ev, aim) => [
              ...game.candidates({ zone: 'stack', filter: {} }, ctrl, source, aim),
              ...game
                .candidates({ zone: 'bf' }, ctrl, source, aim)
                .filter((id: string) => !game.hasType(game.perm(id), 'land')),
            ],
          },
        ],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          const item = game.stack.find((each: any) => each.id === ctx.targets[0]);
          if (permanent) {
            topOrBottom(game, permanent.card.owner, game.label(permanent), to => game.leave(permanent, to));
          } else if (item) {
            game.stack = game.stack.filter((each: any) => each !== item);
            game.event(`${item.name} leaves the stack.`);
            if (!item.card || item.copy) {
              return;
            }
            const { library } = game.players[item.card.owner];
            topOrBottom(game, item.card.owner, item.card.name, to =>
              to === 'top' ? library.unshift(item.card) : library.push(item.card),
            );
          }
        }),
      ),
    ),
  );
  defineCard('Surveillance Monitor', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          if (canCollect(game, ctx.ctrl, 4)) {
            game.may(ctx.ctrl, 'Collect evidence 4?', () => collect(game, ctx.ctrl, 4, () => {}));
          }
        }),
      ),
    );
    trig(cardDef, 'evidence', scripted(rest(row(cardDef, 'Whenever you collect'))));
  });

  // ------------------------------------------------------------------ black

  defineCard('Agency Coroner', cardDef => {
    const line = clean(cardDef);
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], extra: sacAnotherCreature },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, ctx.paid?.suspected ? 2 : 1)),
      ),
    );
  });
  defineCard('Barbed Servitor', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => suspectIt(game, game.perm(ctx.source))),
      ),
    );
    trig(
      cardDef,
      'damaged',
      makeMode(
        rest(row(cardDef, 'is dealt damage')),
        [OPP],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            game.life(1 - ctx.ctrl, -ctx.ev.n);
          }
        }),
      ),
      { when: itself },
    );
  });
  caseOf(
    'Case of the Stashed Skeleton',
    (game, permanent) =>
      !mine(game, permanent.ctrl, other => isSuspected(other) && game.hasType(other, 'Skeleton')).length,
    face => {
      const line = solvedRow(face, 'Sacrifice');
      ability(
        face,
        line,
        { mana: line.split(',')[0], sac: true },
        makeMode(
          after(line),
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
        { sorcery: true },
      );
    },
    face => {
      const text = rest(row(face, 'enters'));
      const { token, n } = tokenFx(`${text.split(' and ')[0]}.`);
      trig(
        face,
        'etb',
        makeMode(
          text,
          [],
          // Only the Skeleton is suspected, as it enters: not a token a replacement adds to the event, and not
          // later than the token itself when a question about the replacements is answered first.
          fn((game, ctx) =>
            game.createTokens(ctx.ctrl, [
              { name: token, n, opts: { afterEntering: (made: any) => suspectIt(game, made) } },
            ]),
          ),
        ),
      );
    },
  );
  defineCard('Clandestine Meddler', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('another creature you control', { optional: true })],
        fn((game, ctx) => suspectIt(game, tgt(game, ctx))),
      ),
    );
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'Whenever one or more'))), {
      when: (game, self, event) =>
        yours(game, self, event) && game.combat?.attackers.some((attack: any) => isSuspected(game.perm(attack.id))),
    });
  });
  defineCard('Deadly Cover-Up', cardDef => {
    evidenceKicker(cardDef, 6);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Destroy'),
        [],
        fn((game, ctx) => {
          game.destroyAll(game.battlefield.filter((each: any) => game.isCreature(each)));
          if (!ctx.kicked) {
            return;
          }
          const victim = game.players[1 - ctx.ctrl];
          game.pickCards(
            ctx.ctrl,
            `Exile a card from ${victim.name}'s graveyard.`,
            victim.graveyard,
            1,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              const owner = game.players[card.owner];
              const same = [...owner.graveyard, ...owner.hand, ...owner.library].filter(
                (other: any) => other.name === card.name,
              );
              game.pickCards(
                ctx.ctrl,
                `Exile any number of cards named ${card.name} from ${owner.name}'s graveyard, hand and library.`,
                same,
                0,
                same.length,
                (found: any[]) => {
                  const fromHand = found.filter((other: any) => owner.hand.includes(other)).length;
                  for (const other of found) {
                    game.move(other, 'exile');
                  }
                  game.event(`${game.pname(ctx.ctrl)} exiles ${found.length + 1} cards named ${card.name}.`);
                  game.shuffle(owner.library);
                  game.draw(card.owner, fromHand);
                },
              );
            },
          );
        }),
      ),
    );
  });
  defineCard('Extract a Confession', cardDef => {
    evidenceKicker(cardDef, 6);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'sacrifices'),
        [],
        fn((game, ctx) => {
          const theirs = creatures(game, 1 - ctx.ctrl);
          const most = Math.max(...theirs.map((permanent: any) => game.power(permanent)));
          game.pickPerms(
            1 - ctx.ctrl,
            'Choose a creature to sacrifice.',
            theirs.filter(
              (permanent: any) => game.canSacrifice(permanent) && (!ctx.kicked || game.power(permanent) === most),
            ),
            1,
            1,
            (chosen: any[]) => {
              game.sacrificeAll(chosen);
            },
          );
        }),
      ),
    );
  });
  defineCard('Festerleech', cardDef =>
    trig(cardDef, 'combatDamage', makeMode(rest(row(cardDef, 'combat damage')), [], { op: 'mill', n: 2 }), {
      when: itself,
    }),
  );
  defineCard('Homicide Investigator', cardDef => {
    const line = clean(cardDef);
    trig(cardDef, 'creatureDies', scripted(`${rest(line).split('. ')[0]}.`), {
      once: true,
      when: (_game, self, event) => event.perm.ctrl === self.ctrl && !event.perm.token,
    });
  });
  defineCard('Hunted Bonebrute', cardDef => {
    const line = row(cardDef, 'enters');
    const dogs = tokenIn(line);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [OPP],
        fn((game, ctx) => {
          if (ctx.targets[0]) {
            game.exec(dogs, { ...ctx, ctrl: 1 - ctx.ctrl });
          }
        }),
      ),
    );
  });
  defineCard("It Doesn't Add Up", cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [graveyardTarget('a creature card in your graveyard', card => card.types.includes('creature'))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card && game.take(card)) {
            game.enter(card, ctx.ctrl, { afterEntering: (entered: any) => suspectIt(game, entered) });
          }
        }),
      ),
    ),
  );
  defineCard('Lead Pipe', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => game.life(1 - ctx.ctrl, -1)),
      ),
      { when: (_game, self, event) => event.perm.id === self.attached },
    ),
  );
  defineCard('Leering Onlooker', cardDef => {
    const line = row(cardDef, 'Exile this card');
    zoneAb(cardDef, 'graveyard', line, line.split(',')[0], 'exile', makeMode(after(line), [], tokenIn(line)));
  });
  defineCard('Polygraph Orb', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.slice(0, 4);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose two to put into your hand; the rest go to your graveyard.`,
            top,
            2,
            2,
            (kept: any[]) => {
              for (const card of top) {
                game.move(card, kept.includes(card) ? 'hand' : 'graveyard');
              }
              game.life(ctx.ctrl, -2);
            },
          );
        }),
      ),
    );
    const line = row(cardDef, 'Collect evidence');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true, extra: evidenceCost(3) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const them = 1 - ctx.ctrl;
          const able = creatures(game, them).filter((x: any) => game.canSacrifice(x));
          const options = [
            ...(game.players[them].hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            ...(able.length ? [{ id: 'sacrifice', label: 'Sacrifice a creature' }] : []),
            { id: 'life', label: 'Lose 3 life' },
          ];
          game.choose(
            them,
            `${ctx.name}: discard a card, sacrifice a creature or lose 3 life.`,
            options,
            1,
            1,
            ([id]: string[]) => {
              if (id === 'life') {
                game.life(them, -3);
              } else if (id === 'discard') {
                game.pickCards(them, 'Discard a card.', game.players[them].hand, 1, 1, (cards: any[]) =>
                  game.discardCards(them, cards),
                );
              } else {
                game.pickPerms(them, 'Sacrifice a creature.', able, 1, 1, (chosen: any[]) => {
                  game.sacrificeAll(chosen);
                });
              }
            },
          );
        }),
      ),
    );
  });

  // Until end of turn, when this creature dies, something happens: the event carries the permanent that died.
  const whenItDiesThisTurn = (game: G, permanent: any, text: string, then: () => void) =>
    game.turnTrigs.push({
      on: 'dies',
      test: (event: any) => event.perm === permanent,
      ctrl: permanent.ctrl,
      name: game.defOf(permanent).name,
      text,
      fn: then,
    });
  const smallCreature = () =>
    pickOf(
      'a creature you control with power 2 or less',
      (game, permanent, ctrl) => permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) <= 2,
    );

  defineCard('Presumed Dead', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 2 });
          whenItDiesThisTurn(game, permanent, text.match(/"([^"]+)"/)![1], () => {
            const { card } = permanent;
            if (game.players[card.owner].graveyard.includes(card) && game.take(card)) {
              game.enter(card, card.owner, { afterEntering: (entered: any) => suspectIt(game, entered) });
            }
          });
        }),
      ),
    );
  });
  defineCard('Repeat Offender', cardDef => {
    const line = clean(cardDef);
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          if (isSuspected(self)) {
            game.putCounters(self, '+1/+1', 1);
          } else {
            suspectIt(game, self);
          }
        }),
      ),
    );
  });
  defineCard('Slimy Dualleech', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(clean(cardDef)),
        [smallCreature()],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            eot(permanent, { p: 1, kws: ['deathtouch'] });
          }
        }),
      ),
    ),
  );
  defineCard('Snarling Gorehound', smallArrival);
  defineCard('Unscrupulous Agent', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(clean(cardDef)),
        [OPP],
        fn((game, ctx) => {
          if (!ctx.targets[0]) {
            return;
          }
          const them = 1 - ctx.ctrl;
          game.pickCards(them, 'Exile a card from your hand.', game.players[them].hand, 1, 1, (cards: any[]) => {
            for (const card of cards) {
              game.move(card, 'exile');
            }
          });
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ red

  caseOf(
    'Case of the Crimson Pulse',
    (game, permanent) => !game.players[permanent.ctrl].hand.length,
    face =>
      trig(
        face,
        'upkeep',
        makeMode(
          rest(solvedRow(face, 'upkeep')),
          [],
          fn((game, ctx) => {
            game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
            game.draw(ctx.ctrl, 2);
          }),
        ),
      ),
  );
  defineCard('Caught Red-Handed', cardDef => {
    cardDef.uncounterable = true;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Gain control'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          game.gainControl(permanent, ctx.ctrl, true);
          game.untap(permanent);
          eot(permanent, { kws: ['haste'] });
          suspectIt(game, permanent);
        }),
      ),
    );
  });
  defineCard('Concealed Weapon', cardDef =>
    faceUp(
      cardDef,
      makeMode(rest(row(cardDef, 'turned face up')), [battlefield('creature you control')], { op: 'attach', t: 0 }),
    ),
  );
  defineCard('Convenient Target', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => suspectIt(game, auraHolder(game, ctx))),
      ),
    ),
  );
  defineCard('Expedited Inheritance', cardDef =>
    trig(
      cardDef,
      'damaged',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          const { perm: permanent, n } = ctx.ev;
          const who = permanent.ctrl;
          const player = game.players[who];
          game.may(
            who,
            `Exile the top ${n} cards of your library? You may play them until the end of your next turn.`,
            () => {
              const cards = player.library.splice(0, n);
              player.exile.push(...cards);
              game.event(`${player.name} exiles ${names(cards)} and may play them.`);
              const until = game.turn + (game.active === who ? 2 : 1);
              for (const card of cards) {
                game.grant(card, { by: who, zone: 'exile', until });
              }
            },
          );
        }),
      ),
      {
        when: (game, _self, event) => game.isCreature(event.perm),
      },
    ),
  );
  defineCard('Expose the Culprit', cardDef => {
    const [first, second] = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    const reveal = makeMode(
      first,
      [pickOf('a face-down creature', (game, permanent) => isFaceDown(permanent) && game.isCreature(permanent))],
      fn((game, ctx) => {
        if (tgt(game, ctx)) {
          turnUp(game, tgt(game, ctx));
        }
      }),
    );
    const hide = makeMode(
      second,
      [],
      fn((game, ctx) => {
        const able = creatures(game, ctx.ctrl).filter(
          (permanent: any) => !isFaceDown(permanent) && disguiseOf(game.defOf(permanent)),
        );
        game.pickPerms(
          ctx.ctrl,
          'Choose the creatures with disguise to exile and cloak.',
          able,
          0,
          able.length,
          (chosen: any[]) => {
            const cards = chosen.filter((permanent: any) => !permanent.token).map((permanent: any) => permanent.card);
            // They are exiled together, and only the cards that reached exile are cloaked.
            game.leaveAll(chosen.map((perm: any) => ({ perm, to: 'exile' })));
            const exiled = cards.filter((card: any) => game.players[card.owner].exile.includes(card));
            for (const card of game.shuffle(exiled)) {
              cloak(game, ctx.ctrl, card);
            }
          },
        );
      }),
    );
    spell(cardDef, reveal, hide, both(reveal, hide));
  });
  defineCard('Felonious Rage', cardDef => {
    const text = clean(cardDef);
    const detective = tokenIn(text);
    spell(
      cardDef,
      makeMode(
        text,
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          eot(permanent, { p: 2, kws: ['haste'] });
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: text.slice(text.indexOf('When')),
            fn: () => game.exec(detective, ctx),
          });
        }),
      ),
    );
  });
  defineCard('Frantic Scapegoat', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters, suspect')),
        [],
        fn((game, ctx) => suspectIt(game, game.perm(ctx.source))),
      ),
    );
    // One trigger for the creatures that entered together; the intervening "if" is checked again as it resolves.
    const others = (game: G, self: any, perms: any[]) =>
      perms.filter((other: any) => other !== self && other.ctrl === self.ctrl && game.isCreature(other));
    trig(
      cardDef,
      'enteredTogether',
      makeMode(
        rest(row(cardDef, 'Whenever one or more')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self || !isSuspected(self)) {
            return;
          }
          const them = others(game, self, ctx.ev.perms).filter((other: any) => game.here(other));
          game.pickPerms(
            ctx.ctrl,
            `You may suspect one of them. If you do, ${game.label(self)} is no longer suspected.`,
            them,
            0,
            1,
            ([other]: any[]) => {
              if (!other) {
                return;
              }
              suspectIt(game, other);
              if (isSuspected(other)) {
                clearSuspicion(game, self);
              }
            },
          );
        }),
      ),
      { when: (game, self, event) => isSuspected(self) && others(game, self, event.perms).length > 0 },
    );
  });
  defineCard('Fugitive Codebreaker', cardDef => {
    DISGUISE_LESS.set(
      cardDef.name,
      (game, permanent) =>
        game.players[permanent.ctrl].graveyard.filter((card: any) =>
          def(card.name).types.some(type => type === 'instant' || type === 'sorcery'),
        ).length,
    );
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) => {
          game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
          game.draw(ctx.ctrl, 3);
        }),
      ),
    );
  });
  defineCard('Galvanize', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          const n = (game.players[ctx.ctrl].stats.drawn ?? 0) >= 2 ? 5 : 3;
          if (permanent) {
            game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    ),
  );
  defineCard('Goblin Maskmaker', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => game.bump(ctx.ctrl, 'faceDownLess')),
      ),
    ),
  );
  defineCard('Harried Dronesmith', cardDef => {
    const text = rest(clean(cardDef));
    const thopter = tokenIn(text);
    trig(
      cardDef,
      'combat',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          // Each Thopter as it enters, which is later when a replacement of the token's creation asks first.
          const afterEntering = (token: any) => {
            eot(token, { kws: ['haste'] });
            game.later(
              ctx.ctrl,
              ctx.name,
              text.slice(text.indexOf('Sacrifice')),
              () => {
                if (game.here(token) && token.ctrl === ctx.ctrl) {
                  game.sacrifice(token);
                }
              },
              ctx.ctrl,
            );
          };
          game.createTokens(ctx.ctrl, [{ name: thopter.token, n: 1, opts: { afterEntering } }]);
        }),
      ),
    );
  });
  defineCard('Incinerator of the Guilty', cardDef => {
    const text = rest(row(cardDef, 'combat damage'));
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const most = evidenceIn(game, ctx.ctrl);
          const victim = ctx.ev.player;
          if (!most) {
            return;
          }
          const options = Array.from({ length: most + 1 }, (_unused, n) => ({
            id: `${n}`,
            label: n ? `Collect evidence ${n}` : 'Do not collect evidence',
          }));
          game.choose(ctx.ctrl, 'You may collect evidence X. Choose X.', options, 1, 1, ([id]: string[]) => {
            const n = +id;
            if (!n) {
              return;
            }
            // "When you do" is its own ability, which goes on the stack once the evidence is collected.
            collect(game, ctx.ctrl, n, () =>
              game.stackFn(
                ctx.ctrl,
                ctx.name,
                text.slice(text.indexOf('When you do')).replaceAll('X', `${n}`),
                () => {
                  const kws = game.perm(ctx.source) ? game.kws(game.perm(ctx.source)) : ctx.kws;
                  for (const permanent of mine(
                    game,
                    victim,
                    each => game.isCreature(each) || game.hasType(each, 'planeswalker'),
                  )) {
                    game.damagePerm(permanent, n, kws, ctx.ctrl, game.dealer(ctx));
                  }
                },
                ctx.source,
              ),
            );
          });
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Innocent Bystander', cardDef =>
    trig(cardDef, 'damaged', scripted(rest(clean(cardDef))), {
      when: (_game, self, event) => event.perm === self && event.n >= 3,
    }),
  );
  defineCard('Knife', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        source.attached === permanent.id && game.active === source.ctrl && { p: 1, kws: ['first strike'] },
    ),
  );
  defineCard('Krenko, Baron of Tin Street', cardDef => {
    const text = rest(row(cardDef, 'put into a graveyard'));
    const goblin = tokenIn(text);
    trig(
      cardDef,
      'leaves',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const cost = parseCost(text.match(/pay ((?:\{[^}]+\})+)/)![1]);
          if (!game.plan(ctx.ctrl, cost)) {
            return;
          }
          game.may(ctx.ctrl, `Pay ${text.match(/pay ((?:\{[^}]+\})+)/)![1]} to create a Goblin with haste?`, () => {
            const plan = game.plan(ctx.ctrl, cost);
            if (!plan) {
              return;
            }
            game.pay(ctx.ctrl, plan);
            // Haste for each Goblin as it enters, which is later when a replacement of its creation asks first.
            const afterEntering = (token: any) => eot(token, { kws: ['haste'] });
            game.createTokens(ctx.ctrl, [{ name: goblin.token, n: 1, opts: { afterEntering } }]);
          });
        }),
      ),
      { when: (game, _self, event) => event.to === 'graveyard' && game.hasType(event.perm, 'artifact') },
    );
  });
  defineCard("Krenko's Buzzcrusher", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const chosen: any[] = [];
          const replace = ([who, ...others]: number[]) => {
            if (who === undefined) {
              return;
            }
            game.may(
              who,
              'Search your library for a basic land card and put it onto the battlefield tapped?',
              () =>
                search(
                  game,
                  who,
                  'a basic land card',
                  card => card.basic && card.types.includes('land'),
                  card => game.enter(card, who, { tapped: true }),
                  1,
                  () => replace(others),
                ),
              () => replace(others),
            );
          };
          const each = ([who, ...others]: number[]) => {
            if (who === undefined) {
              // The chosen lands are destroyed at the same time, then each one's controller may replace it.
              game.destroyAll(chosen);
              replace(chosen.filter(land => !game.here(land)).map(land => land.ctrl));
              return;
            }
            const nonbasic = mine(game, who, land => game.hasType(land, 'land') && !game.defOf(land).basic);
            game.pickPerms(
              ctx.ctrl,
              `Destroy up to one nonbasic land ${game.pname(who)} controls.`,
              nonbasic,
              0,
              1,
              ([land]: any[]) => {
                if (land) {
                  chosen.push(land);
                }
                each(others);
              },
            );
          };
          each([ctx.ctrl, 1 - ctx.ctrl]);
        }),
      ),
    ),
  );
  defineCard('Lamplight Phoenix', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          // Only the card it became as it died (CR 400.7). It is exiled first, so it is not among the evidence.
          const { ref } = ctx.ev;
          if (!game.same(ref) || ref.zone !== 'graveyard' || !canCollect(game, ctx.ctrl, 4, card)) {
            return;
          }
          game.may(
            ctx.ctrl,
            `Exile ${card.name} and collect evidence 4 to return it to the battlefield tapped?`,
            () => {
              game.move(card, 'exile');
              collect(game, ctx.ctrl, 4, (evidence: any[]) => {
                if (evidence.length && game.take(card)) {
                  game.enter(card, card.owner, { tapped: true });
                }
              });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Person of Interest', cardDef => {
    const text = rest(clean(cardDef));
    const detective = tokenIn(text);
    trig(
      cardDef,
      'etb',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          suspectIt(game, game.perm(ctx.source));
          game.exec(detective, ctx);
        }),
      ),
    );
  });
  defineCard('Pyrotechnic Performer', cardDef =>
    trig(
      cardDef,
      'turnedUp',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const creature = ctx.ev.perm;
          game.damagePlayer(1 - ctx.ctrl, game.power(creature), game.kws(creature), creature.ctrl, creature);
        }),
      ),
      { when: (game, self, event) => event.perm.ctrl === self.ctrl && game.isCreature(event.perm) },
    ),
  );
  defineCard('Reckless Detective', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          const artifacts = () =>
            mine(game, ctx.ctrl, permanent => game.hasType(permanent, 'artifact') && game.canSacrifice(permanent));
          const { hand } = game.players[ctx.ctrl];
          const reward = () => {
            game.draw(ctx.ctrl, 1);
            const self = game.perm(ctx.source);
            if (self) {
              eot(self, { p: 2 });
            }
          };
          const options = [
            ...(artifacts().length ? [{ id: 'sacrifice', label: 'Sacrifice an artifact' }] : []),
            ...(hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
            { id: 'no', label: 'Neither' },
          ];
          game.choose(
            ctx.ctrl,
            `${ctx.name}: sacrifice an artifact or discard a card?`,
            options,
            1,
            1,
            ([id]: string[]) => {
              if (id === 'sacrifice') {
                game.pickPerms(ctx.ctrl, 'Sacrifice an artifact.', artifacts(), 1, 1, ([artifact]: any[]) => {
                  if (artifact && game.sacrifice(artifact)) {
                    reward();
                  }
                });
              } else if (id === 'discard') {
                game.pickCards(ctx.ctrl, 'Discard a card.', hand, 1, 1, (cards: any[]) => {
                  if (!cards.length) {
                    return;
                  }
                  game.discardCards(ctx.ctrl, cards);
                  reward();
                });
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Rubblebelt Braggart', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(clean(cardDef)),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && !isSuspected(self)) {
            game.may(ctx.ctrl, `Suspect ${game.label(self)}?`, () => suspectIt(game, self));
          }
        }),
      ),
      { when: (_game, self, event) => event.perm === self && !isSuspected(self) },
    ),
  );
  defineCard('Torch the Witness', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          // CR 120.4a: excess is what was dealt past lethal damage, which deathtouch makes 1 (CR 702.2c).
          // ponytail: damage a replacement redirects elsewhere is compared with this creature's lethal damage.
          const left = Math.max(0, game.toughness(permanent) - permanent.damage);
          const lethal = ctx.kws.has('deathtouch') ? Math.min(left, 1) : left;
          const dealt = game.damagePerm(permanent, 2 * ctx.x, ctx.kws, ctx.ctrl, game.dealer(ctx));
          if (dealt > lethal) {
            clue(game, ctx.ctrl);
          }
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ green

  defineCard('Airtight Alibi', cardDef => {
    flag(cardDef, ALIBI);
    cardDef.attach = { p: 2, t: 2, kws: [] };
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const permanent = auraHolder(game, ctx);
          if (!permanent) {
            return;
          }
          game.untap(permanent);
          eot(permanent, { kws: ['hexproof'] });
          clearSuspicion(game, permanent);
        }),
      ),
    );
  });
  defineCard('Analyze the Pollen', cardDef => {
    evidenceKicker(cardDef, 8);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Search'),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            ctx.kicked ? 'a creature or land card' : 'a basic land card',
            card =>
              ctx.kicked
                ? card.types.includes('creature') || card.types.includes('land')
                : card.basic && card.types.includes('land'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
  });
  defineCard("Archdruid's Charm", cardDef => {
    const [find, bite, exile] = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    spell(
      cardDef,
      makeMode(
        find,
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a creature or land card',
            card => card.types.includes('creature') || card.types.includes('land'),
            card => {
              if (def(card.name).types.includes('land')) {
                game.enter(card, ctx.ctrl, { tapped: true });
              } else {
                game.players[ctx.ctrl].hand.push(card);
              }
            },
          ),
        ),
      ),
      makeMode(
        bite,
        [battlefield('creature you control'), opponentsCreature()],
        fn((game, ctx) => {
          const mineOne = tgt(game, ctx, 0);
          const theirs = tgt(game, ctx, 1);
          if (!mineOne) {
            return;
          }
          game.putCounters(mineOne, '+1/+1', 1);
          if (theirs) {
            hit(game, mineOne, theirs, game.power(mineOne));
          }
        }),
      ),
      scripted(exile),
    );
  });

  // A "when you do" ability: it is put on the stack on its own, and its target is chosen then.
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name,
        trig: { on: 'reflex', modes: [mode] },
        kws: ctx.kws,
        ev: ctx.ev,
      },
      game.perm(ctx.source),
    );
  // True when this ability of the permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);
  const anyCreature = (optional = false) => battlefield('creature', { optional });
  // Cost: sacrifice permanents you control that pass the test.
  const sacSome = (n: number, what: string, test: (game: G, permanent: any) => boolean) => ({
    can: (game: G, _permanent: any, playerIndex: number) =>
      mine(game, playerIndex, other => test(game, other) && game.canSacrifice(other)).length >= n,
    pay: (game: G, _permanent: any, playerIndex: number, _paid: any, next: () => void) =>
      game.pickPerms(
        playerIndex,
        `Choose ${what} to sacrifice.`,
        mine(game, playerIndex, other => test(game, other) && game.canSacrifice(other)),
        n,
        n,
        (chosen: any[]) => {
          game.sacrificeAll(chosen);
          next();
        },
      ),
  });
  const mayCollect = (game: G, ctx: Ctx, n: number, then: () => void = () => {}) => {
    if (canCollect(game, ctx.ctrl, n)) {
      game.may(ctx.ctrl, `Collect evidence ${n}?`, () => collect(game, ctx.ctrl, n, then));
    }
  };
  const bite = (game: G, ctx: Ctx, extra = 0) => {
    const biter = tgt(game, ctx, 0);
    const bitten = tgt(game, ctx, 1);
    if (!biter) {
      return;
    }
    if (extra) {
      eot(biter, { p: extra });
    }
    if (bitten) {
      hit(game, biter, bitten, game.power(biter));
    }
  };

  defineCard('Audience with Trostani', cardDef => {
    const plant = tokenIn(clean(cardDef));
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        // The cards are counted once the Plant is there, which is later when a replacement of its creation asks.
        fn((game, ctx) =>
          game.createTokens(ctx.ctrl, [{ name: plant.token, n: 1 }], () => {
            const tokens = creatures(game, ctx.ctrl).filter((permanent: any) => permanent.token);
            game.draw(ctx.ctrl, new Set(tokens.map((permanent: any) => game.defOf(permanent).name)).size);
          }),
        ),
      ),
    );
  });
  defineCard('Axebane Ferox', cardDef => {
    cardDef.wardAlt = {
      text: row(cardDef, 'Ward')
        .replace(/^Ward—/, '')
        .replace(/\.$/, ''),
      pay: (game, playerIndex, counter) => {
        if (!canCollect(game, playerIndex, 4)) {
          counter();
        } else {
          game.may(
            playerIndex,
            'Collect evidence 4 to pay for ward?',
            () => collect(game, playerIndex, 4, () => {}),
            counter,
          );
        }
      },
    };
  });
  defineCard('Bite Down on Crime', cardDef => {
    evidenceKicker(cardDef, 6);
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 2 : 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target creature'),
        [battlefield('creature you control'), opponentsCreature()],
        fn((game, ctx) => bite(game, ctx, 2)),
      ),
    );
  });
  caseOf(
    'Case of the Trampled Garden',
    (game, permanent) =>
      creatures(game, permanent.ctrl).reduce((total: number, other: any) => total + game.power(other), 0) >= 8,
    face =>
      trig(
        face,
        'attackAny',
        makeMode(
          rest(solvedRow(face, 'Whenever you attack')),
          [battlefield('attacking creature')],
          fn((game, ctx) => {
            const permanent = tgt(game, ctx);
            if (!permanent) {
              return;
            }
            game.putCounters(permanent, '+1/+1', 1);
            eot(permanent, { kws: ['trample'] });
          }),
        ),
      ),
    face =>
      // The counters are divided as the targets are chosen (CR 601.2d), so a target that has become illegal loses
      // its share, and the group keeps one creature from being both targets.
      trig(
        face,
        'etb',
        divided(
          rest(row(face, 'enters')),
          2,
          [
            battlefield('creature you control', { group: 'garden' }),
            battlefield('creature you control', { optional: true, group: 'garden' }),
          ],
          { op: 'counters', kind: '+1/+1' },
        ),
      ),
  );
  defineCard('Flourishing Bloom-Kin', cardDef => {
    if (cardDef.unsupported?.includes('for each Forest')) {
      boost(cardDef, (game, source, permanent) => {
        const forests = mine(game, source.ctrl, land => game.hasType(land, 'Forest')).length;
        return source === permanent && { p: forests, t: forests };
      });
    }
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) => {
          const found: any[] = [];
          const place = () => {
            if (!found.length) {
              return;
            }
            game.pickCards(
              ctx.ctrl,
              'Choose the Forest to put onto the battlefield tapped.',
              found,
              1,
              1,
              ([land]: any[]) => {
                game.enter(land, ctx.ctrl, { tapped: true });
                game.players[ctx.ctrl].hand.push(...found.filter(card => card !== land));
              },
            );
          };
          searchRevealed(
            game,
            ctx.ctrl,
            'up to two Forest cards',
            card => card.subtypes.includes('Forest'),
            card => found.push(card),
            2,
            place,
          );
        }),
      ),
    );
  });
  defineCard('Get a Leg Up', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [anyCreature()],
        fn((game, ctx) => {
          const n = creatures(game, ctx.ctrl).length;
          if (tgt(game, ctx)) {
            eot(tgt(game, ctx), { p: n, t: n, kws: ['reach'] });
          }
        }),
      ),
    ),
  );
  // The counters are divided as the targets are chosen (CR 601.2d), among three different creatures at most; a
  // target that has gone by resolution takes its share with it.
  defineCard('Glint Weaver', cardDef => {
    const slots = anyNumber(battlefield('creature'), 3, 'weave');
    slots[0] = { ...slots[0], optional: false };
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(row(cardDef, 'enters')),
        slots,
        { op: 'counters', divided: true },
        fn((game, ctx) =>
          game.life(ctx.ctrl, Math.max(0, ...creatures(game, ctx.ctrl).map((each: any) => game.toughness(each)))),
        ),
      ),
      divide: 3,
    });
  });
  defineCard('Hard-Hitting Question', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          battlefield('creature you control'),
          pickOf(
            "a creature or planeswalker you don't control",
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl && (game.isCreature(permanent) || game.hasType(permanent, 'planeswalker')),
          ),
        ],
        fn((game, ctx) => bite(game, ctx)),
      ),
    ),
  );
  defineCard('Hide in Plain Sight', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const top = game.players[ctx.ctrl].library.slice(0, 5);
          game.pickCards(ctx.ctrl, `You see ${names(top)}. Choose two to cloak.`, top, 2, 2, (chosen: any[]) => {
            for (const card of chosen) {
              cloak(game, ctx.ctrl, card);
            }
            const others = top.filter((card: any) => !chosen.includes(card));
            for (const card of others) {
              game.take(card);
            }
            game.bottomRandom(ctx.ctrl, others);
          });
        }),
      ),
    ),
  );
  defineCard('A Killer Among Us', cardDef => {
    const made = row(cardDef, 'enters').match(/an? \d\/\d \w+ (\w+) creature token/g)!;
    const kinds = made.map(phrase => phrase.match(/(\w+) creature token/)![1]);
    // The three tokens are one token event.
    const specs = made.map(phrase => ({ name: tokenFx(`create ${phrase}.`).token, n: 1 }));
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          game.createTokens(ctx.ctrl, specs, () =>
            game.choose(
              ctx.ctrl,
              'Secretly choose a creature type.',
              kinds.map(kind => ({ id: kind, label: kind })),
              1,
              1,
              ([kind]: string[]) => {
                const self = game.perm(ctx.source);
                if (self) {
                  self.note = kind;
                }
              },
              true,
            ),
          ),
        ),
      ),
    );
    const line = row(cardDef, 'Reveal');
    ability(
      cardDef,
      line,
      {
        sac: true,
        extra: {
          // With no type chosen (it entered some other way), there is nothing to reveal.
          can: (_game, permanent) => !!permanent?.note,
          pay: (game, permanent, _playerIndex, paid, next) => {
            paid.kind = permanent.note;
            game.event(`${game.label(permanent)}'s chosen creature type is revealed: ${paid.kind}.`);
            next();
          },
        },
      },
      makeMode(
        after(line),
        [
          pickOf(
            'an attacking creature token',
            (game, permanent) =>
              permanent.token &&
              game.isCreature(permanent) &&
              !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id),
          ),
        ],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent || !ctx.paid?.kind || !game.hasType(permanent, ctx.paid.kind)) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 3);
          eot(permanent, { kws: ['deathtouch'] });
        }),
      ),
    );
  });
  defineCard('Loxodon Eavesdropper', cardDef =>
    trig(cardDef, 'draw', scripted(rest(row(cardDef, 'second card'))), {
      when: (game, self, event) => event.player === self.ctrl && game.players[self.ctrl].stats.drawn === 2,
    }),
  );
  defineCard('Nervous Gardener', cardDef =>
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a land card with a basic land type',
            card =>
              card.types.includes('land') &&
              ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'].some(type => card.subtypes.includes(type)),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    ),
  );
  defineCard('Sample Collector', cardDef => {
    const text = rest(clean(cardDef));
    const reward = scripted(text.slice(text.indexOf('When you do, ') + 13));
    trig(
      cardDef,
      'attacks',
      makeMode(
        text,
        [],
        fn((game, ctx) => mayCollect(game, ctx, 3, () => reflex(game, ctx, reward))),
      ),
    );
  });
  defineCard('Sharp-Eyed Rookie', cardDef => {
    const bigger = (game: G, self: any, other: any) =>
      game.power(other) > game.power(self) || game.toughness(other) > game.toughness(self);
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          // Asked again as it resolves (CR 603.4), against the Rookie as it last was if it has left (CR 608.2h);
          // then there is no counter to put on it, but the Clue is still made.
          const self = game.perm(ctx.source);
          const was = self ? { power: game.power(self), toughness: game.toughness(self) } : game.lki(ctx.source);
          const other = ctx.ev.perm;
          if (!was || !(game.power(other) > was.power || game.toughness(other) > was.toughness)) {
            return;
          }
          if (self) {
            game.putCounters(self, '+1/+1', 1);
          }
          clue(game, ctx.ctrl);
        }),
      ),
      { when: (game, self, event) => event.perm.ctrl === self.ctrl && bigger(game, self, event.perm) },
    );
  });
  defineCard('Tunnel Tipster', cardDef =>
    trig(cardDef, 'endStep', scripted(rest(row(cardDef, 'end step')).replace(/^if [^,]+, /, '')), {
      when: (game, self, event) => yours(game, self, event) && game.players[self.ctrl].stats.faceDownEntered > 0,
    }),
  );
  defineCard('Vitu-Ghazi Inspector', cardDef => {
    evidenceKicker(cardDef, 6);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [anyCreature()],
        fn((game, ctx) => {
          if (tgt(game, ctx)) {
            game.putCounters(tgt(game, ctx), '+1/+1', 1);
          }
          game.life(ctx.ctrl, 2);
        }),
      ),
      { when: (_game, self, event) => event.perm === self && !!self.cast?.kicked },
    );
  });

  // ------------------------------------------------------------------ gold

  defineCard('Agrus Kos, Spirit of Justice', cardDef =>
    entersOrAttacks(
      cardDef,
      makeMode(
        rest(row(cardDef, 'enters or attacks')),
        [anyCreature(true)],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          if (isSuspected(permanent)) {
            game.leave(permanent, 'exile');
          } else {
            suspectIt(game, permanent);
          }
        }),
      ),
    ),
  );
  defineCard('Aurelia, the Law Above', cardDef => {
    const attackers = (n: number) => (game: G) => game.combat?.attackers.length >= n;
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'three or more'))), { when: attackers(3) });
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'five or more')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          game.damagePlayer(1 - ctx.ctrl, 3, self ? game.kws(self) : ctx.kws, ctx.ctrl, game.dealer(ctx));
          game.life(ctx.ctrl, 3);
        }),
      ),
      { when: attackers(5) },
    );
  });
  defineCard('Blood Spatter Analysis', cardDef => {
    const text = rest(row(cardDef, 'Whenever one or more'));
    const back = scripted(text.slice(text.indexOf('When you do, ') + 13));
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          game.exec({ op: 'mill', n: 1 }, ctx);
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, 'bloodstain', 1);
          if ((self.counters.bloodstain ?? 0) < 5) {
            return;
          }
          if (game.sacrifice(self)) {
            reflex(game, ctx, back);
          }
        }),
      ),
      { when: (game, self) => !waiting(game, self, 'creatureDies') },
    );
  });
  defineCard('Break Out', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 6);
          const finish = () => game.bottomRandom(ctx.ctrl, top);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. You may reveal a creature card from among them.`,
            top.filter((card: any) => def(card.name).types.includes('creature')),
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                finish();
                return;
              }
              top.splice(top.indexOf(card), 1);
              game.event(`${player.name} reveals ${card.name}.`);
              const toHand = () => {
                player.hand.push(card);
                finish();
              };
              if (def(card.name).mv > 2) {
                toHand();
              } else {
                game.may(
                  ctx.ctrl,
                  `Put ${card.name} onto the battlefield with haste? Otherwise it goes to your hand.`,
                  () => {
                    game.enter(card, ctx.ctrl, { afterEntering: (entered: any) => eot(entered, { kws: ['haste'] }) });
                    finish();
                  },
                  toHand,
                );
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Crowd-Control Warden', cardDef => {
    const arrive = (game: G, permanent: any) =>
      game.putCounters(
        permanent,
        '+1/+1',
        creatures(game, permanent.ctrl).filter((other: any) => other !== permanent).length,
      );
    hooks(cardDef).entering = arrive;
    AS_TURNED_UP.set(cardDef.name, arrive);
  });
  defineCard('Deadly Complication', cardDef => {
    const [kill, grow] = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    const first = scripted(kill);
    const second = makeMode(
      grow,
      [
        pickOf(
          'a suspected creature you control',
          (game, permanent, ctrl) => permanent.ctrl === ctrl && isSuspected(permanent) && game.isCreature(permanent),
        ),
      ],
      fn((game, ctx) => {
        const permanent = tgt(game, ctx);
        if (!permanent) {
          return;
        }
        game.putCounters(permanent, '+1/+1', 1);
        game.may(ctx.ctrl, `Have ${game.label(permanent)} become no longer suspected?`, () =>
          clearSuspicion(game, permanent),
        );
      }),
    );
    spell(cardDef, first, second, both(first, second));
  });
  defineCard('Dog Walker', cardDef =>
    faceUp(cardDef, makeMode(rest(row(cardDef, 'turned face up')), [], tokenIn(row(cardDef, 'turned face up')))),
  );
  defineCard('Drag the Canal', cardDef => {
    const detective = tokenIn(clean(cardDef));
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          game.exec(detective, ctx);
          if (!game.players[ctx.ctrl].stats.died) {
            return;
          }
          game.life(ctx.ctrl, 2);
          game.exec({ op: 'surveil', n: 2 }, ctx);
          game.queue.push(() => clue(game, ctx.ctrl));
        }),
      ),
    );
  });
  defineCard('Evidence Examiner', cardDef => {
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'beginning of combat')),
        [],
        fn((game, ctx) => mayCollect(game, ctx, 4)),
      ),
    );
    trig(cardDef, 'evidence', scripted(rest(row(cardDef, 'Whenever you collect'))));
  });
  defineCard('Ezrim, Agency Chief', cardDef => {
    const line = row(cardDef, 'Sacrifice an artifact');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        extra: sacSome(1, 'an artifact', (game, permanent) => game.hasType(permanent, 'artifact')),
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose what it gains until end of turn.',
            ['vigilance', 'lifelink', 'hexproof'].map(keyword => ({ id: keyword, label: keyword })),
            1,
            1,
            ([keyword]: string[]) => {
              const self = game.perm(ctx.source);
              if (self) {
                eot(self, { kws: [keyword] });
              }
            },
          ),
        ),
      ),
    );
  });
  defineCard('Faerie Snoop', cardDef =>
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) => {
          const top = game.players[ctx.ctrl].library.slice(0, 2);
          game.pickCards(
            ctx.ctrl,
            `You see ${names(top)}. Choose the card to put into your hand.`,
            top,
            1,
            1,
            (kept: any[]) => {
              for (const card of top) {
                game.move(card, kept.includes(card) ? 'hand' : 'graveyard');
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Granite Witness', cardDef =>
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [anyCreature()],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Tap or untap ${game.label(permanent)}?`,
            ['Tap', 'Untap', 'Neither'].map(label => ({ id: label, label })),
            1,
            1,
            ([id]: string[]) => {
              if (id === 'Tap') {
                game.tap(permanent);
              } else if (id === 'Untap') {
                game.untap(permanent);
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Ill-Timed Explosion', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 2);
          const { hand } = game.players[ctx.ctrl];
          if (hand.length < 2) {
            return;
          }
          game.pickCards(ctx.ctrl, 'You may discard two cards: choose two, or none.', hand, 0, 2, (cards: any[]) => {
            if (cards.length !== 2) {
              return;
            }
            game.discardCards(ctx.ctrl, cards);
            const n = Math.max(...cards.map(card => def(card.name).mv));
            game.stackFn(
              ctx.ctrl,
              ctx.name,
              text.slice(text.indexOf('When you do, ') + 13).replace(/X damage/, `${n} damage`),
              () => {
                for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
                  game.damagePerm(permanent, n, ctx.kws, ctx.ctrl, game.dealer(ctx));
                }
              },
            );
          });
        }),
      ),
    );
  });
  defineCard('Izoni, Center of the Web', cardDef => {
    const text = rest(row(cardDef, 'enters or attacks'));
    const spiders = tokenIn(text);
    entersOrAttacks(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) => mayCollect(game, ctx, 4, () => game.exec(spiders, ctx))),
      ),
    );
    const line = row(cardDef, 'Sacrifice four tokens');
    ability(
      cardDef,
      line,
      { extra: sacSome(4, 'four tokens', (_game, permanent) => permanent.token) },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          game.exec({ op: 'surveil', n: 2 }, ctx);
          game.queue.push(() => {
            game.draw(ctx.ctrl, 2);
            game.life(ctx.ctrl, 2);
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ gold, continued, then artifacts and lands

  const playerOf = (targetId?: string | null) => (targetId ? +targetId.slice(1) : undefined);
  // A target that is any card in any graveyard that passes the test.
  const graveCard = (desc: string, test: (cardDef: CardDef) => boolean = () => true) =>
    graveyardTarget(desc, test, false, true);
  // "Up to two target cards from a single graveyard": the cards the two slots name, once each, when they share a
  // graveyard. Casting the spell with two cards from different graveyards is refused.
  const fromOneGraveyard = (game: G, ids: (string | null)[]) => {
    const cards = [...new Set(ids)].map(id => game.gyCard(id)).filter(Boolean);
    return cards.filter((card: any) => card.owner === cards[0].owner);
  };
  const oneGraveyard = (cardDef: CardDef) => {
    hooks(cardDef).check = (game, _playerIndex, choice) => {
      const [first, second] = choice.targets.slice(0, 2).map(id => game.gyCard(id));
      return first && second && (first === second || first.owner !== second.owner)
        ? 'The two cards must be different cards from a single graveyard.'
        : null;
    };
  };
  // Casts a card without paying its mana cost; if the spell would go to a graveyard, it is exiled instead.
  const castExiling = (game: G, playerIndex: number, card: any) =>
    game.castFree(playerIndex, card, { exileAfter: true });

  caseOf(
    'Case of the Locked Hothouse',
    (game, permanent) => game.lands(permanent.ctrl).length >= 7,
    face => {
      flag(face, 'lookTop');
      hooks(face).permit = (game, _source, playerIndex) => {
        const { library } = game.players[playerIndex];
        const top = library[0] && def(library[0].name);
        if (!top) {
          return [];
        }
        if (isLand(top)) {
          return [{ c: library[0], zone: library, landOnly: true }];
        }
        return top.types.includes('creature') || top.types.includes('enchantment')
          ? [{ c: library[0], zone: library, spellOnly: true }]
          : [];
      };
    },
    face => flag(face, 'extraLand'),
  );
  defineCard('Etrata, Deadly Fugitive', cardDef => {
    const [, quoted] = row(cardDef, 'Face-down creatures').match(/"([^"]+)"/)!;
    const given: Activated = {
      cost: { mana: parseCost(quoted.split(':')[0]) },
      text: quoted,
      modes: [
        makeMode(
          after(quoted),
          [],
          fn((game, ctx) => {
            const self = game.perm(ctx.source);
            if (!self || turnUp(game, self)) {
              return;
            }
            const { card } = self;
            game.leave(self, 'exile');
            if (self.token || !game.players[card.owner].exile.includes(card)) {
              return;
            }
            game.may(ctx.ctrl, `Cast ${card.name} without paying its mana cost?`, () => game.castFree(ctx.ctrl, card));
          }),
        ),
      ],
    };
    GRANTS.set(cardDef.name, (game, source, permanent) =>
      permanent.ctrl === source.ctrl && isFaceDown(permanent) && game.isCreature(permanent) ? [given] : [],
    );
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'Whenever an Assassin')),
        [],
        fn((game, ctx) => {
          const [top] = game.players[ctx.ev.player].library;
          if (top) {
            cloak(game, ctx.ctrl, top);
          }
        }),
      ),
      {
        when: (game, self, event) =>
          !!event.perm &&
          event.perm.ctrl === self.ctrl &&
          event.player !== self.ctrl &&
          game.subtypes(event.perm).includes('Assassin'),
      },
    );
  });
  defineCard('Tail the Suspect', face =>
    spell(
      face,
      makeMode(
        clean(face),
        [],
        fn((game, ctx) => {
          clue(game, ctx.ctrl);
          game.bump(ctx.ctrl, 'extraLand');
        }),
      ),
    ),
  );
  defineCard('Kellan, Inquisitive Prodigy // Tail the Suspect', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [battlefield('artifact', { optional: true })],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (!permanent) {
            return;
          }
          // What matters is who controlled it, whether or not it was destroyed.
          const wasMine = permanent.ctrl === ctx.ctrl;
          game.destroy(permanent);
          if (wasMine) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    ),
  );
  defineCard('Kraul Whipcracker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [{ zone: 'bf', filter: { token: true, ctrl: 'opp' } }], {
        op: 'destroy',
        t: 0,
      }),
    ),
  );
  defineCard('Kylox, Visionary Inventor', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const others = creatures(game, ctx.ctrl).filter(
            (permanent: any) => permanent.id !== ctx.source && game.canSacrifice(permanent),
          );
          game.pickPerms(
            ctx.ctrl,
            'Sacrifice any number of other creatures.',
            others,
            0,
            others.length,
            (chosen: any[]) => {
              // X is the power of those sacrificed, as they last existed.
              const powers = chosen.map((permanent: any) => game.power(permanent));
              const total = chosen.reduce((sum, permanent, i) => sum + (game.sacrifice(permanent) ? powers[i] : 0), 0);
              const player = game.players[ctx.ctrl];
              const exiled = player.library.splice(0, Math.max(0, total));
              player.exile.push(...exiled);
              game.event(`${player.name} exiles ${names(exiled)} from the top of their library.`);
              game.castAmong(
                ctx.ctrl,
                exiled.filter((card: any) => /instant|sorcery/.test(def(card.name).types.join())),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Meddling Youths', attackWithThree);
  defineCard('No More Lies', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [{ zone: 'stack' }],
        fn((game, ctx) => {
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (!item) {
            return;
          }
          // While the payment is being decided the spell is marked to be exiled if it is countered; a spell that
          // is paid for, or that can't be countered, gets its old destination back.
          const before = item.exileAfter;
          item.exileAfter = true;
          game.exec({ op: 'counter', id: item.id, unless: 3 }, ctx);
          game.queue.push(() => {
            if (game.stack.includes(item)) {
              item.exileAfter = before;
            }
          });
        }),
      ),
    ),
  );
  defineCard('Private Eye', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.subtypes(permanent).includes('Detective') && { p: 1, t: 1 },
    );
    trig(
      cardDef,
      'draw',
      makeMode(
        rest(row(cardDef, 'second card')),
        [pickOf('a Detective', (game, permanent) => game.subtypes(permanent).includes('Detective'))],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
      { when: (game, self, event) => event.player === self.ctrl && game.players[self.ctrl].stats.drawn === 2 },
    );
  });
  defineCard('Rakdos, Patron of Chaos', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent === undefined) {
            return;
          }
          const options = mine(
            game,
            opponent,
            permanent => !game.hasType(permanent, 'land') && !permanent.token && game.canSacrifice(permanent),
          );
          const draw = () => game.draw(ctx.ctrl, 2);
          if (options.length < 2) {
            draw();
            return;
          }
          game.may(
            opponent,
            `Sacrifice two nonland, nontoken permanents? If you don't, ${game.pname(ctx.ctrl)} draws two cards.`,
            () =>
              game.pickPerms(opponent, 'Choose two permanents to sacrifice.', options, 2, 2, (chosen: any[]) => {
                game.sacrificeAll(chosen);
              }),
            draw,
          );
        }),
      ),
    ),
  );
  defineCard('Relive the Past', cardDef => {
    const slot = (what: string, test: (card: CardDef) => boolean) =>
      graveyardTarget(`${what} card in your graveyard`, test, true, true);
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          slot('an artifact', card => card.types.includes('artifact')),
          slot('a land', isLand),
          slot('a non-Aura enchantment', card => card.types.includes('enchantment') && !card.subtypes.includes('Aura')),
        ],
        fn((game, ctx) => {
          // Each enters as a 5/5 Elemental creature, which abilities that watch for creatures entering hear, and after
          // any "as this enters" choice it asks.
          const back = [...new Set(ctx.targets)].map(id => game.gyCard(id)).filter(card => card && game.take(card));
          game.enterAll(
            back.map(card => ({ card, ctrl: ctx.ctrl, perma: [{ add: ['creature', 'Elemental'], base: [5, 5] }] })),
          );
        }),
      ),
    );
  });
  defineCard('Repulsive Mutation', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature you control'), { zone: 'stack', optional: true }],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            game.putCounters(permanent, '+1/+1', ctx.x ?? 0);
          }
          const greatest = Math.max(0, ...creatures(game, ctx.ctrl).map((other: any) => game.power(other)));
          // A price of no mana is always paid.
          if (ctx.targets[1] && greatest > 0) {
            game.exec({ op: 'counter', id: ctx.targets[1], unless: greatest }, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('Rune-Brand Juggler', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => suspectIt(game, tgt(game, ctx))),
      ),
    );
    const line = row(cardDef, 'Sacrifice a suspected');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        extra: sacSome(
          1,
          'a suspected creature',
          (game, permanent) => isSuspected(permanent) && game.isCreature(permanent),
        ),
      },
      scripted(after(line)),
    );
  });
  defineCard('Soul Search', cardDef => {
    const spirit = tokenIn(clean(cardDef));
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent === undefined) {
            return;
          }
          const { hand, name } = game.players[opponent];
          game.event(`${name} reveals their hand: ${names(hand)}.`);
          game.pickCards(
            ctx.ctrl,
            `${name} reveals ${names(hand)}. Choose a nonland card to exile.`,
            hand.filter((card: any) => !isLand(def(card.name))),
            1,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'exile');
              game.event(`${card.name} is exiled from ${name}'s hand.`);
              if (def(card.name).mv <= 1) {
                game.exec(spirit, ctx);
              }
            },
          );
        }),
      ),
    );
  });
  defineCard('Sumala Sentry', cardDef =>
    trig(
      cardDef,
      'turnedUp',
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            game.putCounters(ctx.ev.perm, '+1/+1', 1);
          }
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 1);
          }
        }),
      ),
      { when: (_game, self, event) => event.perm.ctrl === self.ctrl },
    ),
  );
  defineCard('Teysa, Opulent Oligarch', cardDef => {
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          if (game.players[1 - ctx.ctrl].stats.lifeLost) {
            clue(game, ctx.ctrl);
          }
        }),
      ),
    );
    const line = row(cardDef, 'Whenever a Clue');
    trig(cardDef, 'leaves', makeMode(rest(line), [], tokenIn(line)), {
      once: true,
      when: (game, self, event) =>
        event.to === 'graveyard' && event.perm.ctrl === self.ctrl && game.subtypes(event.perm).includes('Clue'),
    });
  });
  defineCard('Urgent Necropsy', cardDef => {
    // X is the total mana value of the permanents targeted, each counted once however many slots name it.
    const evidence = (game: G, targets: (string | null)[]) =>
      [...new Set(targets)]
        .map(id => game.perm(id))
        .reduce((sum: number, permanent: any) => sum + (permanent ? game.defOf(permanent).mv : 0), 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Destroy'),
        ['artifact', 'creature', 'enchantment', 'planeswalker'].map(type => battlefield(type, { optional: true })),
        fn((game, ctx) => {
          game.destroyAll([...new Set(ctx.targets)].map(id => game.perm(id)).filter(Boolean));
        }),
      ),
    );
    hooks(cardDef).check = (game, playerIndex, choice) =>
      canCollect(game, playerIndex, evidence(game, choice.targets))
        ? null
        : 'Your graveyard does not hold enough mana value to collect evidence for those targets.';
    hooks(cardDef).onCast = (game, item) => {
      const n = evidence(game, item.targets);
      if (n > 0) {
        collect(game, item.ctrl, n, () => {});
      }
    };
  });
  defineCard('Vannifar, Evolved Enigma', cardDef => {
    const [hide, grow] = clean(cardDef)
      .split('\n')
      .slice(1)
      .map(line => line.replace(/^• /, ''));
    trig(cardDef, 'combat', [
      makeMode(
        hide,
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Choose a card from your hand to cloak.',
            game.players[ctx.ctrl].hand,
            1,
            1,
            ([card]: any[]) => card && cloak(game, ctx.ctrl, card),
          ),
        ),
      ),
      makeMode(
        grow,
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (!game.colorsOf(permanent).length) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
    ]);
  });
  defineCard('Wispdrinker Vampire', cardDef => {
    smallArrival(cardDef);
    const line = row(cardDef, /^\{5\}/);
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (game.power(permanent) <= 2) {
              eot(permanent, { kws: ['deathtouch', 'lifelink'] });
            }
          }
        }),
      ),
    );
  });
  defineCard('Yarus, Roar of the Old Gods', cardDef => {
    const hidden = (_game: G, self: any, event: any) =>
      !!event.perm && event.perm.ctrl === self.ctrl && isFaceDown(event.perm);
    trig(cardDef, 'combatDamage', makeMode(rest(row(cardDef, 'combat damage')), [], { op: 'draw', n: 1 }), {
      when: (game, self, event) => hidden(game, self, event) && !waiting(game, self, 'combatDamage'),
    });
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'dies')),
        [],
        fn((game, ctx) => {
          const { card, token } = ctx.ev.perm;
          if (token || !game.gyCard(card.id) || !isPermanent(def(card.name))) {
            return;
          }
          const permanent = cloak(game, card.owner, card);
          // It is turned up by this ability and not by being cloaked, so it keeps no way up if that fails.
          if (permanent && !turnUp(game, permanent)) {
            delete (permanent as any).cloaked;
          }
        }),
      ),
      { when: hidden },
    );
  });
  defineCard('Cease', face => {
    oneGraveyard(face);
    spell(
      face,
      makeMode(
        clean(face),
        [graveCard('a card in a graveyard'), graveCard('a card in the same graveyard'), { zone: 'player' }],
        fn((game, ctx) => {
          for (const card of fromOneGraveyard(game, ctx.targets.slice(0, 2))) {
            game.move(card, 'exile');
          }
          const player = playerOf(ctx.targets[2]);
          if (player === undefined) {
            return;
          }
          game.life(player, 2);
          game.draw(player, 1);
        }),
      ),
    );
  });
  defineCard('Desist', face =>
    spell(
      face,
      makeMode(
        clean(face),
        [],
        fn(game => {
          game.destroyAll(
            game.battlefield.filter(
              (permanent: any) => game.hasType(permanent, 'artifact') || game.hasType(permanent, 'enchantment'),
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Cease // Desist', () => {});
  defineCard('Jetsam', face =>
    spell(
      face,
      makeMode(
        clean(face),
        [],
        fn((game, ctx) => {
          const opponent = game.players[1 - ctx.ctrl];
          const milled = game.mill(1 - ctx.ctrl, 3);
          game.event(`${opponent.name} mills ${names(milled)}.`);
          game.pickCards(
            ctx.ctrl,
            `You may cast a spell from ${opponent.name}'s graveyard without paying its mana cost.`,
            opponent.graveyard.filter(
              (card: any) => !isLand(def(card.name)) && game.canCastNow(ctx.ctrl, card, { exileAfter: true }),
            ),
            0,
            1,
            ([card]: any[]) => card && castExiling(game, ctx.ctrl, card),
          );
        }),
      ),
    ),
  );
  defineCard('Flotsam // Jetsam', () => {});
  defineCard('Pull', face => {
    oneGraveyard(face);
    const creatureCard = (desc: string) => graveCard(desc, card => card.types.includes('creature'));
    spell(
      face,
      makeMode(
        clean(face),
        [creatureCard('a creature card in a graveyard'), creatureCard('a creature card in the same graveyard')],
        fn((game, ctx) => {
          // A creature may ask a question as it enters, so each is given haste once it has.
          const entered: any[] = [];
          const afterEntering = (permanent: any) => {
            eot(permanent, { kws: ['haste'] });
            entered.push(permanent);
          };
          const back = fromOneGraveyard(game, ctx.targets).filter((card: any) => game.take(card));
          game.enterAll(back.map((card: any) => ({ card, ctrl: ctx.ctrl, afterEntering })));
          const text = clean(face);
          game.later(ctx.ctrl, ctx.name, text.slice(text.indexOf('Sacrifice')), () => {
            game.sacrificeAll(entered.filter((each: any) => game.here(each)));
          });
        }),
      ),
    );
  });
  defineCard('Push // Pull', () => {});
  defineCard('Thinking Cap', cardDef => {
    const line = row(cardDef, 'Equip Detective');
    ability(
      cardDef,
      line,
      { mana: line.slice(line.indexOf('{')) },
      makeMode(
        line,
        [
          pickOf(
            'a Detective creature you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.subtypes(permanent).includes('Detective'),
          ),
        ],
        { op: 'attach', t: 0 },
      ),
      { sorcery: true },
    );
  });
  defineCard('Public Thoroughfare', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          const options = mine(
            game,
            ctx.ctrl,
            permanent => !permanent.tapped && (game.hasType(permanent, 'artifact') || game.hasType(permanent, 'land')),
          );
          const sacrifice = () => game.sacrifice(self);
          if (!options.length) {
            sacrifice();
            return;
          }
          game.may(
            ctx.ctrl,
            `Tap an untapped artifact or land you control? Otherwise ${game.label(self)} is sacrificed.`,
            () =>
              game.pickPerms(ctx.ctrl, 'Choose an artifact or land to tap.', options, 1, 1, ([chosen]: any[]) =>
                game.tap(chosen),
              ),
            sacrifice,
          );
        }),
      ),
    ),
  );
  defineCard('Voja, Jaws of the Conclave', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const count = (subtype: string) =>
            mine(game, ctx.ctrl, permanent => game.subtypes(permanent).includes(subtype)).length;
          const elves = count('Elf');
          if (elves) {
            for (const permanent of creatures(game, ctx.ctrl)) {
              game.putCounters(permanent, '+1/+1', elves);
            }
          }
          game.draw(ctx.ctrl, count('Wolf'));
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ cards finished in a later pass

  const ANY_COLOR = ['W', 'U', 'B', 'R', 'G'];
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');

  defineCard('Hedge Whisperer', cardDef => {
    flag(cardDef, 'mayStayTapped');
    const line = row(cardDef, 'Collect evidence');
    ability(
      cardDef,
      line,
      { mana: line.split(',')[0], tap: true, extra: evidenceCost(4) },
      makeMode(
        after(line).replace(/ Activate only as a sorcery\.$/, ''),
        [battlefield('land you control')],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const land = tgt(game, ctx);
          // CR 611.2b: if it is already untapped as the ability resolves, the effect does nothing.
          if (!self?.tapped || !land) {
            return;
          }
          // The effect belongs to the land, so it lasts even if this creature loses its abilities, and it ends
          // the moment this creature untaps or leaves the battlefield.
          const change = {
            p: 0,
            t: 0,
            kws: ['haste'],
            add: ['creature', 'Plant', 'Boar'],
            base: [5, 5],
            colors: ['G'],
          };
          land.perma = [...(land.perma ?? []), change];
          // The test never puts anything on the stack; it only hears the event.
          const watch = {
            on: 'untapped',
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: '',
            until: Infinity,
            test: (event: any) => {
              if (event.perm === self) {
                land.perma = land.perma?.filter((other: any) => other !== change);
                game.turnTrigs = game.turnTrigs.filter((other: any) => other !== watch);
              }
              return false;
            },
          };
          game.turnTrigs.push(watch);
          (self.onLeave ??= []).push(() => watch.test({ perm: self }));
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Lazav, Wearer of Faces', cardDef => {
    // `exiledWith` lists the cards its attack trigger exiled.
    const attacks = cardDef.triggers.find(trigger => trigger.on === 'attacks')!;
    attacks.modes[0].effects.splice(
      1,
      0,
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        const card = game.players.flatMap((player: any) => player.exile).find((x: any) => x.id === ctx.targets[0]);
        if (self && card) {
          (self.exiledWith ??= []).push(card.id);
        }
      }),
    );
    trig(
      cardDef,
      'sacrificed',
      makeMode(
        rest(row(cardDef, 'sacrifice a Clue')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          const options = game.players
            .flatMap((player: any) => player.exile)
            .filter((card: any) => self.exiledWith?.includes(card.id) && def(card.name).types.includes('creature'));
          game.pickCards(
            ctx.ctrl,
            `You may choose a creature card exiled with ${game.label(self)} for it to become a copy of until end of turn.`,
            options,
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.here(self)) {
                return;
              }
              // Two of these in one turn both end at cleanup, so the first one remembers what it was before either.
              if (!('lazavWas' in self)) {
                self.lazavWas = self.as;
              }
              game.become(self, card.name);
              game.atCleanup.push(() => {
                if (!('lazavWas' in self)) {
                  return;
                }
                if (game.here(self)) {
                  game.become(self, self.lazavWas);
                }
                delete self.lazavWas;
              });
            },
          );
        }),
      ),
      { when: (_game, self, event) => event.player === self.ctrl && event.types.includes('Clue') },
    );
  });
  defineCard('Leyline of the Guildpact', cardDef => {
    flag(cardDef, 'opening');
    const yourLand = (game: G, source: any, permanent: any) =>
      permanent.ctrl === source.ctrl && game.hasType(permanent, 'land');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && !game.hasType(permanent, 'land') && { colors: ANY_COLOR },
    );
    hooks(cardDef).types = (game, source, permanent) =>
      yourLand(game, source, permanent) && { add: ['Plains', 'Island', 'Swamp', 'Mountain', 'Forest'] };
    // The basic land types bring their mana abilities with them: one tap for one mana of any of their colours.
    hooks(cardDef).mana = (game, source, permanent) => yourLand(game, source, permanent) && [{ colors: ANY_COLOR }];
  });
  defineCard('Niv-Mizzet, Guildpact', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [{ zone: 'any' }, { zone: 'player' }],
        fn((game, ctx) => {
          const pairs = mine(game, ctx.ctrl)
            .map((permanent: any) => game.colorsOf(permanent))
            .filter((colors: string[]) => colors.length === 2)
            .map((colors: string[]) => [...colors].sort().join(''));
          const n = new Set(pairs).size;
          game.exec({ op: 'damage', t: 0, n }, ctx);
          game.exec({ op: 'draw', t: 1, n }, ctx);
          game.exec({ op: 'life', n }, ctx);
        }),
      ),
      { when: itself },
    ),
  );
  defineCard('Cryptex', cardDef => {
    const line = row(cardDef, 'Collect evidence');
    ability(
      cardDef,
      line,
      { tap: true, extra: evidenceCost(3) },
      makeMode(
        after(line),
        [],
        { op: 'mana', out: [ANY_COLOR] },
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, 'unlock', 1);
          }
        }),
      ),
      { mana: true },
    );
    const sacrifice = row(cardDef, 'Sacrifice ~');
    const [effect, condition] = after(sacrifice).split(/ (?=Activate only)/);
    ability(cardDef, sacrifice, { sac: true }, scripted(effect), {
      only: (_game, permanent) => ((permanent.counters.unlock ?? 0) >= 5 ? null : condition),
    });
  });
  defineCard('Magnetic Snuffler', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'When')),
        [graveyardTarget('an Equipment card in your graveyard', card => card.subtypes.includes('Equipment'))],
        fn((game, ctx) => {
          const card = game.players[ctx.ctrl].graveyard.find((x: any) => x.id === ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          // If this creature has left, the Equipment still returns, attached to nothing.
          const self = game.perm(ctx.source);
          game.enter(card, ctx.ctrl, self ? { attachTo: self.id } : {});
        }),
      ),
      { when: itself },
    ),
  );
  defineCard('Branch of Vitu-Ghazi', cardDef =>
    faceUp(
      cardDef,
      makeMode(
        rest(row(cardDef, 'turned face up')),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose the color of the two mana to add.',
            ANY_COLOR.map(color => ({ id: color, label: `{${color}}{${color}}` })),
            1,
            1,
            ([color]: string[]) => game.exec({ op: 'mana', out: [[color], [color]], keep: true }, ctx),
          ),
        ),
      ),
    ),
  );
  defineCard('Scene of the Crime', cardDef => {
    const line = row(cardDef, 'Tap an untapped creature');
    ability(
      cardDef,
      line,
      { tap: true, extra: tapN(1, 'creature', (game, permanent) => game.isCreature(permanent)) },
      scripted(after(line)),
      { mana: true },
    );
  });
  defineCard('Melek, Reforged Researcher', cardDef => {
    hooks(cardDef).base = (game, permanent) => {
      const n = game.players[permanent.ctrl].graveyard.filter((card: any) => isSpellCard(def(card.name))).length;
      return [2 * n, 2 * n];
    };
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) => {
      const { stats } = game.players[playerIndex];
      return playerIndex === source.ctrl && isSpellCard(spellDef) && !stats['cast:instant'] && !stats['cast:sorcery']
        ? -3
        : 0;
    };
  });

  // ------------------------------------------------------------------ cards retried once the engine could say more

  const isCreatureCard = (card: any) => def(card.name).types.includes('creature');
  const sacrificedArtifact = (game: G, playerIndex: number) =>
    (game.players[playerIndex].stats['sacrificed:artifact'] ?? 0) > 0;
  // "Whenever one or more creature cards leave your graveyard".
  const creatureCardsLeft = (_game: G, self: any, event: any) =>
    event.player === self.ctrl && event.cards.some(isCreatureCard);
  const sacrificedA =
    (kind: string, byYou = true) =>
    (_game: G, self: any, event: any) =>
      (event.player === self.ctrl) === byYou && event.types.includes(kind);

  defineCard('Persuasive Interrogators', cardDef =>
    trig(cardDef, 'sacrificed', makeMode(rest(row(cardDef, 'sacrifice a Clue')), [OPP], { op: 'poison', t: 0, n: 2 }), {
      when: sacrificedA('Clue'),
    }),
  );
  defineCard('Vengeful Tracker', cardDef =>
    trig(cardDef, 'sacrificed', makeMode(rest(row(cardDef, 'sacrifices')), [], { op: 'damage', each: 'opp', n: 2 }), {
      when: sacrificedA('artifact', false),
    }),
  );
  defineCard('Suspicious Detonation', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (sacrificedArtifact(game, playerIndex) ? 3 : 0);
  });
  defineCard("Detective's Satchel", cardDef => {
    const line = row(cardDef, '{T}');
    ability(cardDef, line, { tap: true }, scripted(after(line).replace(/ Activate only .*$/, '')), {
      only: (game, _permanent, playerIndex) =>
        sacrificedArtifact(game, playerIndex) ? null : 'You have not sacrificed an artifact this turn.',
    });
  });
  defineCard('Furtive Courier', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && sacrificedArtifact(game, source.ctrl) && { p: 0, t: 0, kws: ["can't be blocked"] },
    ),
  );
  defineCard('Curious Cadaver', cardDef =>
    fromGraveyard(
      cardDef,
      'sacrificed',
      makeMode(
        rest(row(cardDef, 'sacrifice a Clue')),
        [],
        fn((game, ctx) => {
          if (game.same(ctx.ev.ref)) {
            game.move(ctx.ev.card, 'hand');
          }
        }),
      ),
      sacrificedA('Clue'),
    ),
  );
  defineCard('Rot Farm Mortipede', cardDef =>
    trig(
      cardDef,
      'leftGraveyard',
      makeMode(
        rest(row(cardDef, 'leave your graveyard')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 1, kws: ['menace', 'lifelink'] });
          }
        }),
      ),
      { when: creatureCardsLeft },
    ),
  );
  for (const name of ['Soul Enervation', 'Chalk Outline']) {
    defineCard(name, cardDef =>
      trig(cardDef, 'leftGraveyard', scripted(rest(row(cardDef, 'leave your graveyard'))), {
        when: creatureCardsLeft,
      }),
    );
  }
  caseOf(
    'Case of the Ransacked Lab',
    (game, permanent) =>
      game.turnLog.cast.filter(
        (cast: any) =>
          cast.player === permanent.ctrl && (cast.types.includes('instant') || cast.types.includes('sorcery')),
      ).length >= 4,
    () => {},
    face => {
      hooks(face).tax = (_game, source, playerIndex, spellDef) =>
        playerIndex === source.ctrl && isSpellCard(spellDef) ? -1 : 0;
    },
  );
  caseOf(
    'Case of the Gateway Express',
    // Each creature is counted once, however many combats it attacked in.
    game => new Set(game.turnLog.attacks.map((attack: any) => attack.perm)).size >= 3,
    () => {},
    face =>
      trig(
        face,
        'etb',
        makeMode(
          rest(row(face, 'enters')),
          [
            pickOf(
              "a creature you don't control",
              (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
            ),
          ],
          fn((game, ctx) => {
            // Each creature is the source of its own 1 damage, so the damage is recorded as dealt by it.
            for (const creature of creatures(game, ctx.ctrl)) {
              const target = tgt(game, ctx);
              if (target) {
                game.damagePerm(target, 1, game.kws(creature), creature.ctrl, creature);
              }
            }
          }),
        ),
      ),
  );
  caseOf(
    "Case of the Gorgon's Kiss",
    game =>
      [0, 1].flatMap(i => game.putIntoGraveyard(i)).filter((record: any) => isCreatureCard(record.card)).length >= 3,
    face => {
      hooks(face).types = (_game, source, permanent) =>
        permanent === source && { add: ['creature', 'Gorgon'], base: [4, 4] };
      boost(
        face,
        (_game, source, permanent) => permanent === source && { p: 0, t: 0, kws: ['deathtouch', 'lifelink'] },
      );
    },
    face =>
      trig(
        face,
        'etb',
        makeMode(
          rest(row(face, 'enters')),
          [
            {
              ...pickOf(
                'a creature that was dealt damage this turn',
                (game, permanent) =>
                  game.isCreature(permanent) && game.turnLog.damage.some((record: any) => record.perm === permanent.id),
              ),
              optional: true,
            },
          ],
          { op: 'destroy', t: 0 },
        ),
      ),
  );
  defineCard('Macabre Reconstruction', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      game.putIntoGraveyard(playerIndex).some((record: any) => isCreatureCard(record.card)) ? 2 : 0;
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Return'),
        anyNumber(
          graveyardTarget('a creature card in your graveyard', card => card.types.includes('creature'), true, true),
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
  });
  defineCard('Demand Answers', cardDef => {
    cardDef.addCost = eitherCost(
      sacOne('an artifact', (game, permanent) => game.hasType(permanent, 'artifact')),
      discardCost(1),
      'Pay the additional cost by sacrificing an artifact (yes) or by discarding a card (no)?',
    );
  });
  defineCard('Rope', cardDef =>
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && {
          p: 1,
          t: 2,
          kws: ['reach', "can't be blocked by more than one creature"],
        },
    ),
  );
  defineCard('Jaded Analyst', cardDef =>
    trig(
      cardDef,
      'draw',
      makeMode(
        rest(row(cardDef, 'second card')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { lose: ['defender'], kws: ['vigilance'] });
          }
        }),
      ),
      { when: (game, self, event) => event.player === self.ctrl && game.players[event.player].stats.drawn === 2 },
    ),
  );
  defineCard('Alquist Proft, Master Sleuth', cardDef => {
    const line = row(cardDef, 'Sacrifice a Clue');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        tap: true,
        extra: sacOne('a Clue', (game, permanent) => game.hasType(permanent, 'Clue')),
      },
      scripted(after(line)),
    );
  });
  defineCard('Coerced to Kill', cardDef => {
    const enchanted = (source: any, permanent: any) => permanent.id === source.attached;
    hooks(cardDef).control = (_game, source, permanent) => (enchanted(source, permanent) ? source.ctrl : undefined);
    hooks(cardDef).types = (_game, source, permanent) =>
      enchanted(source, permanent) && { add: ['Assassin'], base: [1, 1] };
    boost(cardDef, (_game, source, permanent) => enchanted(source, permanent) && { p: 0, t: 0, kws: ['deathtouch'] });
  });
  defineCard('Case File Auditor', cardDef => {
    const line = row(cardDef, 'look at the top six');
    const mode = makeMode(
      rest(line),
      [],
      fn((game, ctx) => {
        const top = game.players[ctx.ctrl].library.slice(0, 6);
        game.pickCards(
          ctx.ctrl,
          `You see ${names(top)}. You may reveal an enchantment card from among them and put it into your hand.`,
          top.filter((card: any) => def(card.name).types.includes('enchantment')),
          0,
          1,
          (chosen: any[]) => {
            for (const card of chosen) {
              game.move(card, 'hand');
              game.event(`${game.pname(ctx.ctrl)} reveals ${card.name} and puts it into their hand.`);
            }
            const others = top.filter((card: any) => !chosen.includes(card));
            for (const card of others) {
              game.take(card);
            }
            game.bottomRandom(ctx.ctrl, others);
          },
        );
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'solved', mode, { when: yours });
    hooks(cardDef).anyColor = (_game, source, playerIndex, tags) => {
      const list = [tags].flat().join(' ').split(' ');
      return playerIndex === source.ctrl && list.includes('spell') && list.includes('Case');
    };
  });
  defineCard('Pompous Gadabout', cardDef => {
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && isFaceDown(blocker)
        ? `${game.label(attacker)} can't be blocked by creatures that don't have a name.`
        : null;
  });
  defineCard('Burden of Proof', cardDef => {
    const detectiveOf = (game: G, source: any, permanent: any) =>
      game.hasType(permanent, 'Detective') && permanent.ctrl === source.ctrl;
    const enchanted = (source: any, permanent: any) => permanent.id === source.attached;
    boost(
      cardDef,
      (game, source, permanent) =>
        enchanted(source, permanent) && detectiveOf(game, source, permanent) && { p: 2, t: 2, kws: [] },
    );
    hooks(cardDef).types = (game, source, permanent) =>
      enchanted(source, permanent) && !detectiveOf(game, source, permanent) && { base: [1, 1] };
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      enchanted(source, blocker) && !detectiveOf(game, source, blocker) && game.hasType(attacker, 'Detective')
        ? `${game.label(blocker)} can't block Detectives.`
        : null;
  });

  defineCard('Insidious Roots', cardDef => {
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && permanent.token && game.isCreature(permanent) && [{ colors: ANY_COLOR }];
    trig(cardDef, 'leftGraveyard', scripted(rest(row(cardDef, 'leave your graveyard'))), { when: creatureCardsLeft });
  });
  defineCard('Tenth District Hero', cardDef => {
    const [first, second] = [row(cardDef, 'Collect evidence 2'), row(cardDef, 'Collect evidence 4')];
    const [, mileva] = second.match(/named (.+?), it has/)!;
    // The second ability's "Other creatures you control have indestructible" is carried on the change it makes.
    const isMileva = (game: G, permanent: any) => game.own(permanent).some((change: any) => change.mileva);
    ability(
      cardDef,
      first,
      { mana: first.split(',')[0], extra: evidenceCost(2) },
      makeMode(
        after(first),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            keep(self, { subs: ['Human', 'Detective'], base: [4, 4], kws: ['vigilance'] });
          }
        }),
      ),
    );
    ability(
      cardDef,
      second,
      { mana: second.split(',')[0], extra: evidenceCost(4) },
      makeMode(
        after(second),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && game.hasType(self, 'Detective')) {
            keep(self, { name: mileva, legendary: true, base: [5, 5], mileva: true });
          }
        }),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        isMileva(game, source) && { p: 0, t: 0, kws: ['indestructible'] },
    );
  });
  defineCard('Lost in the Maze', cardDef => {
    trig(
      cardDef,
      'etb',
      {
        ...makeMode(
          rest(row(cardDef, 'enters')),
          [battlefield('creature')],
          fn((game, ctx) => {
            for (const id of ctx.targets) {
              const permanent = game.perm(id);
              if (!permanent) {
                continue;
              }
              game.tap(permanent);
              if (permanent.ctrl !== ctx.ctrl) {
                game.putCounters(permanent, 'stun', 1, false, ctx.ctrl);
              }
            }
          }),
        ),
        slots: (_game, self) => self?.cast?.x ?? 0,
      },
      { when: itself },
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        permanent.tapped &&
        game.isCreature(permanent) && { p: 0, t: 0, kws: ['hexproof'] },
    );
  });
  defineCard('The Pride of Hull Clade', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      creatures(game, playerIndex).reduce((total: number, permanent: any) => total + game.toughness(permanent), 0);
    const line = row(cardDef, 'Until end of turn');
    const [, quoted] = line.match(/"([^"]+?),?"/)!;
    // The ability in quotes, kept on a definition of its own that the creature borrows until end of turn, so it is
    // the creature's own triggered ability and its controller draws.
    const gained = namedToken(`${cardDef.name} (gained ability)`, {
      text: quoted,
      triggers: [
        {
          on: 'combatDamage',
          when: itself,
          modes: [
            makeMode(
              quoted,
              [],
              fn((game, ctx) => {
                const creature = game.perm(ctx.source) ?? ctx.ev.perm;
                game.draw(ctx.ctrl, Math.max(0, game.toughness(creature)));
              }),
            ),
          ],
        },
      ],
    });
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        after(line),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const creature = tgt(game, ctx);
          if (!creature) {
            return;
          }
          eot(creature, { p: 1, kws: ["can attack as though it didn't have defender"] });
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                abilitiesOf: (_game: G, _source: any, permanent: any) =>
                  permanent === creature ? { names: [gained], triggered: true } : undefined,
              },
            },
            endOfTurn(game),
          );
        }),
      ),
    );
  });
  defineCard('Buried in the Garden', cardDef => {
    const line = row(cardDef, 'enters');
    const mode = scripted(rest(line).replace("you don't control", 'an opponent controls'));
    trig(cardDef, 'etb', {
      ...mode,
      text: rest(line),
      targets: [
        pickOf(
          "a nonland permanent you don't control",
          (game, permanent, ctrl) => permanent.ctrl !== ctrl && !game.hasType(permanent, 'land'),
        ),
      ],
    });
    hooks(cardDef).manaMade = (_game, source, event) => (event.perm.id === source.attached ? [ANY_COLOR] : undefined);
  });
  defineCard('Treacherous Greed', cardDef => {
    cardDef.addCost = sacOne(
      'a creature that dealt damage this turn',
      (game, permanent) =>
        game.isCreature(permanent) && game.turnLog.damage.some((record: any) => record.src === permanent.id),
    );
  });

  defineCard('Slime Against Humanity', cardDef => {
    flag(cardDef, 'anyNumber');
    const { name } = cardDef;
    // Face-down cards in exile have no characteristics, so they are neither Oozes nor named anything.
    const counts = (game: G, card: any) => {
      if (game.hidden.has(card)) {
        return false;
      }
      const each = def(card.name);
      return each.name === name || each.subtypes.includes('Ooze') || each.keywords.includes('changeling');
    };
    spell(
      cardDef,
      makeMode(
        clean(cardDef).split('\n')[0],
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const n = 2 + [...player.graveyard, ...player.exile].filter(card => counts(game, card)).length;
          make(game, ctx, tokenFx(row(cardDef, 'Create').split('. ')[0]));
          for (const token of ctx.made ?? []) {
            game.putCounters(token, '+1/+1', n, false, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Lumbering Laundry', cardDef => {
    const line = row(cardDef, 'look at face-down');
    ability(
      cardDef,
      line,
      { mana: line.split(':')[0] },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => game.addRule(ctx.ctrl, cardDef.name, { flags: ['seeFaceDown'] }, endOfTurn(game))),
      ),
    );
  });
  defineCard('Illicit Masquerade', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            game.putCounters(permanent, 'impostor', 1, false, ctx.ctrl);
          }
        }),
      ),
    );
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(row(cardDef, 'impostor counter on it dies')),
        [
          {
            zone: 'gy',
            optional: true,
            desc: 'another creature card in your graveyard',
            pick: (game, ctrl, _source, event) =>
              game.players[ctrl].graveyard
                .filter((card: any) => isCreatureCard(card) && card !== event?.perm.card)
                .map((card: any) => card.id),
          },
        ],
        fn((game, ctx) => {
          const dead = ctx.ev.perm.card;
          if (!ctx.ev.perm.token && game.players[dead.owner].graveyard.includes(dead)) {
            game.move(dead, 'exile');
          }
          const card = game.gyCard(ctx.targets[0]);
          if (card && game.take(card)) {
            game.enter(card, ctx.ctrl);
          }
        }),
      ),
      {
        when: (_game, self, event) => event.perm.ctrl === self.ctrl && (event.perm.counters.impostor ?? 0) > 0,
      },
    );
  });
  defineCard('Connecting the Dots', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const [top] = game.players[ctx.ctrl].library;
          if (!self || !top) {
            return;
          }
          game.exileFaceDown([top], []);
          (self.dots ??= []).push(top);
        }),
      ),
      { when: (_game, self, event) => event.perm.ctrl === self.ctrl },
    );
    const line = row(cardDef, 'Discard your hand');
    ability(
      cardDef,
      line,
      {
        mana: line.split(',')[0],
        sac: true,
        extra: {
          can: () => true,
          pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) => {
            paid.dots = permanent.dots ?? [];
            game.discardCards(playerIndex, [...game.players[playerIndex].hand], playerIndex);
            next();
          },
        },
      },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          for (const card of ctx.paid?.dots ?? []) {
            if (game.players[card.owner].exile.includes(card)) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
    );
  });
  defineCard('Judith, Carnage Connoisseur', cardDef => {
    const [first, second] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
    const [, quoted] = second.match(/"([^"]+)"/)!;
    const imp = namedToken('Imp 2/2 (Judith)', {
      name: 'Imp',
      types: ['creature'],
      subtypes: ['Imp'],
      colors: ['R'],
      power: 2,
      toughness: 2,
      typeLine: 'Token Creature — Imp',
      text: quoted,
      triggers: [{ on: 'dies', modes: [makeMode(quoted, [], { op: 'damage', each: 'opp', n: 2 })] }],
    });
    trig(
      cardDef,
      'cast',
      [
        makeMode(
          first,
          [],
          fn((_game, ctx) => {
            const { item } = ctx.ev;
            item.kws = [...(item.kws ?? []), 'deathtouch', 'lifelink'];
          }),
        ),
        makeMode(
          second,
          [],
          fn((game, ctx) => createNamed(game, ctx.ctrl, imp)),
        ),
      ],
      { when: (_game, self, event) => event.player === self.ctrl && isSpellCard(event.d) },
    );
  });
  defineCard('Coveted Falcon', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [
          pickOf(
            "a permanent you own but don't control",
            (_game, permanent, ctrl) => permanent.card.owner === ctrl && permanent.ctrl !== ctrl,
          ),
        ],
        fn((game, ctx) => {
          const permanent = tgt(game, ctx);
          if (permanent) {
            game.gainControl(permanent, ctx.ctrl);
          }
        }),
      ),
    );
    // "Target opponent gains control of any number of target permanents you control": a slot for each thing that
    // could be chosen, the opponent among them, and `check` asks that the opponent is one of the targets. With no
    // opponent to target the ability is removed as it would be put on the stack.
    const choices = (game: G, ctrl: number, source?: string) => [
      ...game.candidates(OPP, ctrl, source),
      ...game.candidates({ zone: 'bf' }, ctrl, source).filter((id: string) => game.perm(id).ctrl === ctrl),
    ];
    const opponentOf = (ctrl: number) => `P${1 - ctrl}`;
    faceUp(cardDef, {
      ...makeMode(
        rest(row(cardDef, 'turned face up')),
        [{ zone: 'any', optional: true, desc: 'your opponent, or a permanent you control', pick: choices }],
        fn((game, ctx) => {
          // An opponent who can no longer be targeted gains control of nothing.
          if (!ctx.targets.includes(opponentOf(ctx.ctrl))) {
            return;
          }
          const opponent = 1 - ctx.ctrl;
          let n = 0;
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (!permanent || permanent.ctrl === opponent) {
              continue;
            }
            game.gainControl(permanent, opponent);
            if (permanent.ctrl === opponent) {
              n += 1;
            }
          }
          game.draw(ctx.ctrl, n);
        }),
      ),
      ok: (game, _self, ctrl) => game.candidates(OPP, ctrl).length > 0,
      slots: (game, self, ctrl) => choices(game, ctrl, self?.id).length,
      check: (_game, ctrl, targets) =>
        targets.includes(opponentOf(ctrl)) ? null : 'One of the targets must be your opponent.',
      checkText:
        'One of the targets must be your opponent (P0 or P1, whichever is not you); the others are the permanents you control that they gain control of.',
    });
  });

  // ------------------------------------------------------------------ cards the mechanics finish
  // A creature whose only unread lines are its disguise cost and an ability for when it is turned face up, whose
  // effect the compiler can read once the condition is taken off.
  for (const cardDef of Object.values(CARDS)) {
    if (cardDef.set !== 'mkm' || cardDef.supported || !cardDef.unsupported) {
      continue;
    }
    const modes: Mode[] = [];
    const entering: Mode[] = [];
    const read = cardDef.unsupported.split(' | ').every(piece => {
      if (/^Disguise (\{[^}]+\})+$/.test(piece)) {
        return true;
      }
      const mode = /^When ~ (enters or )?is turned face up, /.test(piece) && script(rest(piece));
      if (mode) {
        modes.push(mode);
      }
      if (mode && /^When ~ enters or /.test(piece)) {
        entering.push(mode);
      }
      return !!mode;
    });
    if (read) {
      defineCard(cardDef.name, () => {
        for (const mode of modes) {
          faceUp(cardDef, mode);
        }
        for (const mode of entering) {
          trig(cardDef, 'etb', mode);
        }
      });
    }
  }
  defineCard("Anzrag's Rampage", cardDef =>
    spell(
      cardDef,
      makeMode(
        cardDef.text,
        [],
        fn((game, ctx) => {
          const theirs = game.battlefield.filter(
            (permanent: any) => permanent.ctrl !== ctx.ctrl && game.hasType(permanent, 'artifact'),
          );
          game.destroyAll(theirs);
          // Asking for a player's graveyard records brings the turn's records, tokens included, up to date.
          game.putIntoGraveyard(ctx.ctrl);
          const x = game.turnLog.graveyard.filter(
            (record: any) => record.from === 'battlefield' && record.types.includes('artifact'),
          ).length;
          const { library, exile } = game.players[ctx.ctrl];
          const cards = library.slice(0, x);
          for (const card of cards) {
            game.move(card, 'exile');
          }
          game.event(`${game.pname(ctx.ctrl)} exiles the top ${cards.length} card(s) of their library.`);
          const creatureCards = cards.filter(
            (card: any) => exile.includes(card) && def(card.name).types.includes('creature'),
          );
          if (!creatureCards.length) {
            return;
          }
          game.pickCards(
            ctx.ctrl,
            'Put a creature card onto the battlefield?',
            creatureCards,
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              // Its delayed trigger is set up once it has entered, which waits for any "as this enters" choice.
              game.enter(card, ctx.ctrl, {
                perma: [{ kws: ['haste'] }],
                afterEntering: (permanent: any) =>
                  game.later(ctx.ctrl, cardDef.name, `Return ${card.name} to its owner's hand.`, () => {
                    if (game.here(permanent)) {
                      game.leave(permanent, 'hand');
                    }
                  }),
              });
            },
          );
        }),
      ),
    ),
  );
  defineCard("Kaya, Spirits' Justice", cardDef => {
    // The exiled creatures this Kaya cares about: creatures its controller controlled on the battlefield and
    // creature cards from that player's graveyard, as each was as it went.
    const ours = (ctrl: number, records: any[]) =>
      records.filter(
        (record: any) =>
          !record.token &&
          ((record.from === 'battlefield' && record.ctrl === ctrl && record.creature) ||
            (record.from === 'graveyard' && record.player === ctrl && record.types.includes('creature'))),
      );
    const yourToken: TargetSpec = {
      zone: 'bf',
      desc: 'a token you control',
      pick: (game, ctrl) =>
        game.battlefield
          .filter((permanent: any) => permanent.token && permanent.ctrl === ctrl)
          .map((permanent: any) => permanent.id),
    };
    trig(
      cardDef,
      'exiled',
      makeMode(
        rest(row(cardDef, 'are put into exile')),
        [yourToken],
        fn((game, ctx) => {
          const token = game.perm(ctx.targets[0]);
          const cards = ours(ctx.ctrl, ctx.ev.records).map((record: any) => record.card);
          if (!token || !cards.length) {
            return;
          }
          game.pickCards(ctx.ctrl, 'Choose a creature card for the token to copy.', cards, 0, 1, ([card]: any[]) => {
            if (card) {
              game.becomeCopy(token, card.name, { except: { also: { keywords: ['flying'] } }, until: endOfTurn(game) });
            }
          });
        }),
      ),
      { when: (_game, self, event) => ours(self.ctrl, event.records).length > 0 },
    );
    const plus = row(cardDef, /^\+2/);
    ability(
      cardDef,
      plus,
      { loyalty: 2 },
      makeMode(
        after(plus),
        [],
        fn((game, ctx) => {
          game.exec({ op: 'surveil', n: 2 }, ctx);
          game.queue.push(() => {
            const cards = game.players.flatMap((player: any) => player.graveyard);
            if (!cards.length) {
              return;
            }
            game.pickCards(ctx.ctrl, 'Exile a card from a graveyard.', cards, 1, 1, ([card]: any[]) => {
              game.move(card, 'exile');
              game.event(`${card.name} is exiled.`);
            });
          });
        }),
      ),
    );
    const minus = row(cardDef, /^−2/);
    const creatureOf = (isYours: boolean, optional: boolean): TargetSpec => ({
      zone: 'bf',
      optional,
      desc: isYours ? 'a creature you control' : 'a creature an opponent controls',
      pick: (game, ctrl) =>
        game.battlefield
          .filter((permanent: any) => game.isCreature(permanent) && (permanent.ctrl === ctrl) === isYours)
          .map((permanent: any) => permanent.id),
    });
    ability(
      cardDef,
      minus,
      { loyalty: -2 },
      makeMode(
        after(minus),
        [creatureOf(true, false), creatureOf(false, true)],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = id && game.perm(id);
            if (permanent) {
              game.leave(permanent, 'exile');
            }
          }
        }),
      ),
    );
  });
  defineCard('Reenact the Crime', cardDef => {
    const text = clean(cardDef);
    // A card put into a graveyard this turn that has not left it since: the record of its arrival names this object.
    const fresh = (game: G, card: any) =>
      game.putIntoGraveyard(card.owner).some((record: any) => record.card === card && record.zc === card.zc);
    const spec: TargetSpec = {
      zone: 'gy',
      desc: text.match(/target (.+?)\. /)![1],
      pick: game =>
        game.players.flatMap((player: any) =>
          player.graveyard
            .filter((card: any) => !isLand(def(card.name)) && fresh(game, card))
            .map((card: any) => card.id),
        ),
    };
    spell(
      cardDef,
      makeMode(
        text,
        [spec],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          // The copy is cast without paying its mana cost, but its additional costs are still paid.
          const copy = game.newCard(card.name, ctx.ctrl);
          if (!game.canCastNow(ctx.ctrl, copy, { copy: true })) {
            return;
          }
          game.may(ctx.ctrl, `Cast the copy of ${card.name} without paying its mana cost?`, () =>
            game.castFree(ctx.ctrl, copy, { copy: true }),
          );
        }),
      ),
    );
  });
  defineCard("Kylox's Voltstrider", cardDef => {
    withCrew(cardDef, +row(cardDef, /^Crew \d/).slice(5));
    const line = row(cardDef, 'Collect evidence');
    const n = +line.match(/^Collect evidence (\d+)/)![1];
    // The cards exiled by this cost are the cards exiled with it, kept as they were then so that one that leaves
    // exile is no longer among them.
    const evidence = {
      can: (game: G, _permanent: any, playerIndex: number) => canCollect(game, playerIndex, n),
      pay: (game: G, permanent: any, playerIndex: number, _paid: any, next: () => void) =>
        collect(game, playerIndex, n, (exiled: any[]) => {
          (permanent.heldRefs ??= []).push(...exiled.map((card: any) => game.ref(card)).filter(Boolean));
          next();
        }),
    };
    ability(
      cardDef,
      line,
      { extra: evidence },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { add: ['creature'] });
          }
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          // ponytail: the cards exiled with it live on the permanent, so a Vehicle that left before this resolves
          // offers none; keep them in the last known information if that comes up.
          const self = game.perm(ctx.source);
          const terms = { pay: true, bottom: true };
          const cards = (self?.heldRefs ?? [])
            .filter((ref: any) => game.same(ref) && isSpellCard(def(ref.card.name)))
            .map((ref: any) => ref.card)
            .filter((card: any) => game.canCastNow(ctx.ctrl, card, terms));
          game.pickCards(ctx.ctrl, 'You may cast one of these, paying its costs.', cards, 0, 1, ([card]: any[]) => {
            if (card) {
              game.castFree(ctx.ctrl, card, terms);
            }
          });
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Officious Interrogation', cardDef => {
    const text = clean(cardDef);
    const more = parseCost(text.match(/costs ((?:\{[^}]+\})+) more/)![1]);
    // {W}{U} more for each target beyond the first (CR 601.2f).
    hooks(cardDef).cost = (_game, _source, _playerIndex, _spellDef, ctx) => {
      const extra = ctx.targets.filter(Boolean).length - 1;
      return extra > 0
        ? { generic: more.generic * extra, pips: Array.from({ length: extra }, () => more.pips).flat() }
        : undefined;
    };
    spell(
      cardDef,
      makeMode(
        text.split('\n').slice(1).join(' '),
        anyNumber({ zone: 'player' }, 2, 'players'),
        fn((game, ctx) => {
          const players = new Set(ctx.targets.filter(Boolean).map((id: string) => +id.slice(1)));
          const n = game.battlefield.filter(
            (permanent: any) => players.has(permanent.ctrl) && game.isCreature(permanent),
          ).length;
          for (let i = 0; i < n; i += 1) {
            clue(game, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Forensic Gadgeteer', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => clue(game, ctx.ctrl)),
      ),
      {
        when: (_game, self, event) => event.player === self.ctrl && event.d.types.includes('artifact'),
      },
    );
    // {1} less for each activated ability of an artifact its controller controls, but never below one mana.
    hooks(cardDef).abilityTax = (game, source, playerIndex, holder, _ability, info) => {
      if (!holder.id || holder.ctrl !== source.ctrl || playerIndex !== source.ctrl) {
        return 0;
      }
      if (!game.hasType(holder, 'artifact')) {
        return 0;
      }
      const mana = info.soFar.generic + info.soFar.pips.length;
      return mana > 1 && info.soFar.generic > 0 ? -1 : 0;
    };
  });
  defineCard('Doppelgang', cardDef =>
    spell(cardDef, {
      ...makeMode(
        clean(cardDef),
        [battlefield('permanent')],
        fn((game, ctx) => {
          // All the copies are made in one token event, as "the first time you would create tokens" counts it.
          game.createTokens(
            ctx.ctrl,
            targetPerms(game, ctx).map(permanent => ({ copyOf: permanent, n: ctx.x ?? 0 })),
          );
        }),
      ),
      ...xSlots,
    }),
  );
  // Detectives entering or turning face up get a counter; solved, every token event brings a Clue with it.
  caseOf(
    'Case of the Pilfered Proof',
    (game, permanent) => mine(game, permanent.ctrl, (other: any) => game.hasType(other, 'Detective')).length >= 3,
    face => plusToken(face, 'Clue'),
    cardDef => {
      const mode = makeMode(
        rest(row(cardDef, 'Detective you control')),
        [],
        fn((game, ctx) => {
          const permanent = ctx.ev.perm;
          if (game.here(permanent)) {
            game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
          }
        }),
      );
      const detective = (game: G, self: any, event: any) =>
        event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'Detective');
      trig(cardDef, 'enters', mode, { when: detective });
      trig(cardDef, 'turnedUp', mode, { when: detective });
    },
  );

  // ------------------------------------------------------------------ disguise from any zone

  defineCard("Aurelia's Vindicator", cardDef => {
    // Up to X other creatures on the battlefield and creature cards in graveyards, X being what was paid for the
    // disguise cost, which the turned-face-up event carries.
    const prey: TargetSpec = {
      zone: 'gy',
      optional: true,
      desc: 'other creature, or creature card in a graveyard',
      pick: (game, ctrl, source) => [
        ...game.candidates(battlefield('other creature'), ctrl, source),
        ...game.players.flatMap((player: any) =>
          player.graveyard.filter((card: any) => def(card.name).types.includes('creature')).map((card: any) => card.id),
        ),
      ],
    };
    const line = row(cardDef, 'turned face up');
    faceUp(cardDef, {
      ...makeMode(
        rest(line),
        [prey],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            const card =
              permanent?.card ??
              game.players.flatMap((player: any) => player.graveyard).find((other: any) => other.id === id);
            if (!card) {
              continue;
            }
            if (permanent) {
              game.leave(permanent, 'exile');
            } else {
              game.move(card, 'exile');
            }
            const ref = game.ref(card);
            if (self && ref?.zone === 'exile') {
              (self.heldRefs ??= []).push(ref);
            }
          }
        }),
      ),
      slots: (_game, _self, _ctrl, event) => event?.x ?? 0,
    });
    trig(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef, 'leaves the battlefield')),
        [],
        fn((game, ctx) => {
          for (const ref of ctx.ev.perm.heldRefs ?? []) {
            if (game.same(ref)) {
              game.move(ref.card, 'hand');
            }
          }
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Tin Street Gossip', cardDef => {
    // "{T}: Add {R}{G}", both from one tap, spendable only on face-down spells and on turning creatures face up.
    const only = (tags: string[]) =>
      (tags.includes('spell') && tags.includes('faceDown')) || tags.includes('kind:turnFaceUp');
    cardDef.activated = cardDef.activated.filter(activated => !activated.text.startsWith('{T}: Add'));
    cardDef.mana = [];
    hooks(cardDef).mana = (_game, source, permanent) =>
      permanent === source && [
        { colors: ['R'], only },
        { colors: ['G'], only },
      ];
  });
  defineCard('Outrageous Robbery', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent === undefined) {
            return;
          }
          const cards = game.players[opponent].library.slice(0, ctx.x ?? 0);
          game.exileFaceDown(cards, [ctx.ctrl]);
          for (const card of cards) {
            if (!game.players[card.owner].exile.includes(card)) {
              continue;
            }
            const ref = game.ref(card);
            game.grant(card, { by: ctx.ctrl, zone: 'exile', any: true, ends: (inner: G) => !inner.same(ref) });
          }
        }),
      ),
    ),
  );
  caseOf(
    'Case of the Burning Masks',
    (game, permanent) =>
      new Set(
        game.turnLog.damage
          .filter((dealt: any) => dealt.ctrl === permanent.ctrl && dealt.src)
          .map((dealt: any) => dealt.src),
      ).size >= 3,
    face => {
      const line = solvedRow(face, 'Sacrifice');
      ability(
        face,
        line,
        { sac: true },
        makeMode(
          after(line),
          [],
          fn((game, ctx) => {
            const { library, exile } = game.players[ctx.ctrl];
            const cards = library.slice(0, 3);
            for (const card of cards) {
              game.move(card, 'exile');
            }
            const exiled = cards.filter((card: any) => exile.includes(card));
            game.event(`${game.pname(ctx.ctrl)} exiles ${names(exiled)}.`);
            game.pickCards(
              ctx.ctrl,
              'Choose one of them. You may play it this turn.',
              exiled,
              1,
              1,
              ([card]: any[]) => {
                if (card) {
                  game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
                }
              },
            );
          }),
        ),
      );
    },
  );
  defineCard('Assemble the Players', cardDef => {
    flag(cardDef, 'lookTop');
    // Once each turn, the top card of the library as a creature spell with power 2 or less, which a card cast face
    // down is (see disguise).
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const { library } = game.players[playerIndex];
      if (!library[0] || source.used.permit === game.turn) {
        return [];
      }
      const small = (spellDef: CardDef) => spellDef.types.includes('creature') && (spellDef.power ?? 0) <= 2;
      return [{ c: library[0], zone: library, spellOnly: true, once: source, spellIs: small }];
    };
  });

  // ------------------------------------------------------------------ draws

  defineCard('Living Conundrum', cardDef => {
    // The engine asks this of each card drawn, after which any doubling of that draw is skipped as well.
    hooks(cardDef).draw = (game, source, playerIndex, n) =>
      playerIndex === source.ctrl && !game.players[playerIndex].library.length ? 0 : n;
    const empty = (game: G, source: any) => !game.players[source.ctrl].library.length;
    hooks(cardDef).types = (game, source, permanent) =>
      permanent === source && empty(game, source) && { base: [10, 10] };
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && empty(game, source) && { kws: ['flying', 'vigilance'] },
    );
  });

  // ------------------------------------------------------------------ blocking requirements

  defineCard('Culvert Ambusher', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'blocks this turn')),
      [battlefield('creature')],
      fn((game, ctx) => {
        if (tgt(game, ctx)) {
          eot(tgt(game, ctx), { mustBlock: true });
        }
      }),
    );
    trig(cardDef, 'etb', mode);
    faceUp(cardDef, mode);
  });
  defineCard("Tolsimir, Midnight's Light", cardDef => {
    const line = row(cardDef, 'create');
    const name = line.match(/create (.+?), a legendary/)![1];
    namedToken(name, {
      types: ['creature'],
      subtypes: ['Wolf'],
      colors: ['G', 'W'],
      power: 5,
      toughness: 5,
      keywords: ['trample'],
      legendary: true,
      typeLine: 'Legendary Token Creature — Wolf',
      text: 'Trample',
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, name)),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'Wolf you control attacks')),
        [battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          // ponytail: "this combat" is kept until end of turn; the duty lapses once the Wolf is no longer attacking.
          if (tgt(game, ctx) && game.perm(ctx.ev.perm?.id)) {
            eot(tgt(game, ctx), { mustBlock: ctx.ev.perm.id });
          }
        }),
      ),
      {
        when: (game, self, event) =>
          event.perm.ctrl === self.ctrl &&
          game.subtypes(event.perm).includes('Wolf') &&
          game.combat.attackers.some((attack: any) => attack.id === self.id),
      },
    );
  });
  defineCard('Hustle', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('creature')],
        fn((game, ctx) => {
          if (tgt(game, ctx)) {
            eot(tgt(game, ctx), { kws: ['must attack'], mustBlock: true });
          }
        }),
      ),
    ),
  );
  defineCard('Bustle', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          for (const each of creatures(game, ctx.ctrl)) {
            eot(each, { p: 2, t: 2, kws: ['trample'] });
          }
          const hidden = mine(game, ctx.ctrl, x => isFaceDown(x) && game.isCreature(x));
          game.pickPerms(ctx.ctrl, 'You may turn a creature you control face up.', hidden, 0, 1, ([chosen]: any[]) => {
            if (chosen) {
              turnUp(game, chosen);
            }
          });
        }),
      ),
    ),
  );
  defineCard('Hustle // Bustle', () => {});

  defineCard('Delney, Streetwise Lookout', cardDef => {
    const evasion = row(cardDef, "can't be blocked");
    // A creature's power, or what it was as it last existed when it has left with the trigger (CR 603.10a).
    const powerThen = (game: G, permanent: any) =>
      game.here(permanent) ? game.power(permanent) : game.lki(permanent.id)?.power;
    const creatureThen = (game: G, permanent: any) =>
      game.here(permanent) ? game.isCreature(permanent) : !!game.lki(permanent.id)?.creature;
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker.ctrl === source.ctrl &&
      game.isCreature(attacker) &&
      game.power(attacker) <= 2 &&
      game.power(blocker) >= 3
        ? `${game.label(source)}: ${evasion}`
        : null;
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && creatureThen(game, permanent) && powerThen(game, permanent) <= 2 ? 1 : 0;
  });
}

export const mkm: SetPlugin = {
  code: 'mkm',
  name: 'Murders at Karlov Manor',
  requires: ['standard'],
  data: false,
  mechanics: [cases, crew, disguise, faces, grants, keywordCounters, suspect],
  cards: finishCards,
};
