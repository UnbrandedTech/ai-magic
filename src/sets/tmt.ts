// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { CARDS, def, parseCost, TOKENS } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { castCounters, castWithCounters, withCastCounters } from '../mechanics/castCounters.ts';
import { CHEAPER, cheaperAbilities } from '../mechanics/cheaperAbilities.ts';
import { crew, crewedBy, withCrew } from '../mechanics/crew.ts';
import { disappear, disappeared, withDisappear } from '../mechanics/disappear.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { givesSneak, sneak, sneakedIn, sneakPaid, withSneak } from '../mechanics/sneak.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  anyNumber,
  battlefield,
  blankWhile,
  boost,
  both,
  type Ctx,
  createNamed,
  creatures,
  defineCard,
  discardCost,
  effectsOf,
  eot,
  filterOf,
  flag,
  fn,
  type G,
  graveyardTarget,
  hasCounter,
  hit,
  hooks,
  isLand,
  makeMode,
  manaSpent,
  mine,
  namedToken,
  names,
  notChosen,
  OPP,
  oneColorMana,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  spellMv,
  trig,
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
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|token|permanent|spell|Class|Vehicle)\b/gi,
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
  // What a line says after its trigger condition or its cost, and what it says after a marker.
  const rest = (line: string) => line.slice(line.search(/, |: /) + 2);
  const tail = (line: string, marker: string) => line.slice(line.indexOf(marker) + marker.length);
  const sentences = (text: string) => text.split(/(?<=\.) /);
  const NUMBER: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8 };
  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const attacking = (game: G, permanent: any) =>
    !!game.combat?.attackers.some((attack: any) => attack.id === permanent.id);

  // Trigger conditions.
  const itself = (_game: G, self: any, event: any) => event.perm === self;
  const another = (_game: G, self: any, event: any) => event.perm !== self && event.perm.ctrl === self.ctrl;

  // Scry (CR 701.22a): the player looks at the top cards, chooses which go to the bottom, and puts the rest back on
  // top, each group in any order they choose. The scry is counted once it is done.
  const scry = (game: G, playerIndex: number, n: number) => {
    const top = game.players[playerIndex].library.slice(0, n);
    // Asked even though every card must be listed, since the order is the choice; one card needs no order.
    const order = (cards: any[], where: string, then: (ordered: any[]) => void) =>
      cards.length < 2
        ? then(cards)
        : game.choose(
            playerIndex,
            `List these cards in the order they go on the ${where} of your library, the first one uppermost.`,
            cards.map(card => ({ id: card.id, label: card.name })),
            cards.length,
            cards.length,
            (ids: string[]) => then(ids.map(id => cards.find(card => card.id === id))),
            true,
          );
    game.pickCards(
      playerIndex,
      `Scry ${n}: you see ${names(top)}. Choose the cards to put on the bottom of your library.`,
      top,
      0,
      top.length,
      (sunk: any[]) =>
        order(
          top.filter((card: any) => !sunk.includes(card)),
          'top',
          kept =>
            order(sunk, 'bottom', below => {
              const { library } = game.players[playerIndex];
              library.splice(0, top.length);
              library.unshift(...kept);
              library.push(...below);
              game.bump(playerIndex, 'scried');
              game.emit('scry', { player: playerIndex });
            }),
        ),
    );
  };
  const scryFx = (n: number) => fn((game, ctx) => scry(game, ctx.ctrl, n));

  // The Mutagen token. Its ability is worded by the reminder text of a card that makes one.
  const mutagenText = def('Crustacean Commando').text.match(/"([^"]+)"/)![1];
  namedToken('Mutagen', { types: ['artifact'], subtypes: ['Mutagen'], typeLine: 'Token Artifact — Mutagen' });
  TOKENS.Mutagen.text = mutagenText;
  ability(
    TOKENS.Mutagen,
    mutagenText,
    { mana: mutagenText.match(/^\{[^,]+/)![0], tap: true, sac: true },
    scripted(sentences(tail(mutagenText, ': '))[0]),
    { sorcery: true },
  );
  const mutagen = (n: number | ((game: G, ctx: Ctx) => number) = 1) =>
    fn((game, ctx) => {
      // "Create X Mutagen tokens" is one event.
      game.createTokens(ctx.ctrl, [{ name: 'Mutagen', n: typeof n === 'number' ? n : n(game, ctx) }]);
    });
  // A line that makes a Mutagen token and may do something scriptable first.
  const withMutagen = (text: string): Mode => {
    const first = sentences(text).filter(sentence => !sentence.includes('Mutagen'));
    const mode = first.length ? scripted(first.join(' ')) : makeMode(text, []);
    return { ...mode, text, effects: [...mode.effects, mutagen()] };
  };

  // Sneak, with the cost read from the card.
  const sneaky = (cardDef: CardDef) => withSneak(cardDef, row(cardDef, /^Sneak /).match(/\{.*\}/)![0]);
  // Puts a creature that has just entered tapped into the current combat as an attacker.
  const joinAttack = (game: G, permanent: any, target?: string) => {
    if (!game.combat || !game.isCreature(permanent) || (target && !game.perm(target))) {
      return;
    }
    game.combat.attackers.push({ id: permanent.id, blockers: [], blocked: false, target });
    game.event(`${game.label(permanent)} is attacking.`);
  };

  // Alliance: an ability that triggers whenever another creature its controller controls enters.
  const alliance = (cardDef: CardDef, mode?: Mode) =>
    trig(cardDef, 'creatureEnters', mode ?? scripted(rest(row(cardDef, 'Alliance'))), { when: another });
  // Disappear at the end step: triggers only if a permanent left the battlefield under your control this turn.
  const vanishing = (cardDef: CardDef, mode?: Mode) => {
    withDisappear(cardDef);
    trig(cardDef, 'endStep', mode ?? scripted(tail(row(cardDef, 'Disappear'), 'this turn, ')), {
      when: (game: G, self: any, event: any) => event.player === self.ctrl && disappeared(game, self.ctrl),
    });
  };
  // "Whenever this enters or attacks": the same ability on both events.
  const entersOrAttacks = (cardDef: CardDef, mode: Mode) => {
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'attacks', mode);
  };
  // Two targets that must be different objects.
  const distinct = (cardDef: CardDef, first = 0, second = 1) => {
    hooks(cardDef).check = (_game, _playerIndex, { targets }) =>
      targets[first] && targets[first] === targets[second] ? 'The same object cannot be chosen twice.' : null;
  };
  // A creature card in the graveyard of the opponent of whoever controls the ability.
  const theirDead: TargetSpec = {
    zone: 'gy',
    optional: true,
    desc: "a creature card in your opponent's graveyard",
    pick: (game, ctrl) =>
      game.players[1 - ctrl].graveyard
        .filter((card: any) => def(card.name).types.includes('creature'))
        .map((card: any) => card.id),
  };

  // ------------------------------------------------------------------ white

  defineCard('East Wind Avatar', cardDef => alliance(cardDef));
  defineCard('Featherbrained Filcher', cardDef =>
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'leaves'))), { when: itself }),
  );
  defineCard('Hamato Guardian Stance', cardDef => {
    const [pump, look] = sentences(clean(cardDef));
    const mode = scripted(pump);
    spell(cardDef, { ...mode, text: clean(cardDef), effects: [...mode.effects, scryFx(+look.match(/\d+/)![0])] });
  });
  defineCard("The Last Ronin's Technique", cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'Create');
    const token = scripted(sentences(line)[0]).effects[0];
    spell(
      cardDef,
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          // With the sneak cost paid the tokens enter tapped and attacking what the returned creature attacked. They
          // join the attack once they are made, which may wait on a question about a token replacement.
          const paid = sneakPaid(ctx);
          game.createTokens(ctx.ctrl, [{ name: token.token, n: token.n, tapped: !!paid }], (made: any[]) => {
            if (paid) {
              for (const each of made) {
                joinAttack(game, each, paid.target);
              }
            }
          });
        }),
      ),
    );
  });
  defineCard('Leonardo, Big Brother', cardDef => {
    sneaky(cardDef);
    boost(cardDef, (game, source, permanent) => permanent === source && { p: creatures(game, source.ctrl).length - 1 });
  });
  defineCard('Leonardo, Cutting Edge', sneaky);
  defineCard('Leonardo, Leader in Blue', cardDef => {
    sneaky(cardDef);
    trig(cardDef, 'etb', scripted(tail(row(cardDef, 'sneak cost was paid'), 'paid, ')), {
      when: (game: G, self: any, event: any) => event.perm === self && sneakedIn(game, self),
    });
  });
  defineCard("Leonardo's Technique", cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'Return');
    const small = (optional: boolean) =>
      graveyardTarget(
        'a creature card with mana value 3 or less in your graveyard',
        dead => dead.types.includes('creature') && dead.mv <= +line.match(/\d+/)![0],
        true,
        optional,
      );
    spell(
      cardDef,
      makeMode(
        line,
        [small(false), small(true)],
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            const card = game.gyCard(id);
            if (card && game.take(card)) {
              game.enter(card, ctx.ctrl);
            }
          }
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Mighty Mutanimals', alliance);
  defineCard('Sally Pride, Lioness Leader', cardDef => {
    const line = row(cardDef, 'enters');
    const token = scripted(
      sentences(
        rest(line)
          .replace(/ X /, ' a ')
          .replace(/tokens, where.*/, 'token.'),
      )[0],
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const count = creatures(game, ctx.ctrl).filter((permanent: any) => !permanent.token).length;
          if (count) {
            game.exec({ ...token.effects[0], n: count }, ctx);
          }
        }),
      ),
    );
  });
  defineCard('Triceraton Commander', cardDef => {
    const line = row(cardDef, 'attacks');
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          for (const permanent of mine(
            game,
            ctx.ctrl,
            other => other.id !== ctx.source && sub(game, other, 'Dinosaur'),
          )) {
            eot(permanent, { p: 1, t: 1, kws: ['flying'] });
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ blue

  defineCard('Crustacean Commando', cardDef => trig(cardDef, 'etb', withMutagen(rest(row(cardDef, 'enters')))));
  defineCard('Donatello, Gadget Master', cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'combat damage');
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(line),
        [{ zone: 'bf', filter: { types: ['artifact'], ctrl: 'you' } }],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (original) {
            game.copyToken(original, ctx.ctrl);
          }
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Donatello, Turtle Techie', cardDef => {
    const line = row(cardDef, 'enters');
    const artifacts = (game: G, playerIndex: number) =>
      mine(game, playerIndex, permanent => game.hasType(permanent, 'artifact')).length > 0;
    // The condition is checked as it triggers and again as it resolves.
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          if (artifacts(game, ctx.ctrl)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      { when: (game: G, self: any, event: any) => event.perm === self && artifacts(game, self.ctrl) },
    );
  });
  defineCard('Donatello, Way with Machines', cardDef =>
    trig(cardDef, 'enters', scripted(rest(row(cardDef, 'Whenever'))), {
      when: (game: G, self: any, event: any) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    }),
  );
  defineCard("Donatello's Technique", sneaky);
  defineCard("Kitsune's Technique", cardDef => {
    sneaky(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'mills'),
        [OPP],
        fn((game, ctx) => {
          const opponent = 1 - ctx.ctrl;
          const cards = game.mill(opponent, Math.ceil(game.players[opponent].library.length / 2));
          game.event(`${game.players[opponent].name} mills ${cards.length} card(s): ${names(cards)}.`);
        }),
      ),
    );
  });
  defineCard('Ooze Spill', cardDef => spell(cardDef, withMutagen(clean(cardDef))));
  defineCard('Ray Fillet, Man Ray', cardDef => {
    trig(cardDef, 'etb', withMutagen(rest(row(cardDef, 'enters'))));
    const line = row(cardDef, 'Remove');
    const counted = (game: G, playerIndex: number) =>
      creatures(game, playerIndex).filter((permanent: any) => permanent.counters['+1/+1'] > 0);
    ability(
      cardDef,
      line,
      {
        mana: line.match(/^\{[^,]+/)![0],
        extra: {
          can: (game, _permanent, playerIndex) => counted(game, playerIndex).length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              'Choose a creature you control to remove a +1/+1 counter from.',
              counted(game, playerIndex),
              1,
              1,
              ([chosen]: any[]) => {
                chosen.counters['+1/+1'] -= 1;
                next();
              },
            ),
        },
      },
      scripted(tail(line, ': ')),
    );
  });
  defineCard('Return to the Sewers', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [{ zone: 'bf', filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const done = () => createNamed(game, ctx.ctrl, 'Mutagen');
          if (!permanent) {
            done();
            return;
          }
          game.choose(
            permanent.card.owner,
            `Put ${game.label(permanent)} on the top or on the bottom of your library.`,
            [
              { id: 'top', label: 'On top' },
              { id: 'bottom', label: 'On the bottom' },
            ],
            1,
            1,
            ([where]: ('top' | 'bottom')[]) => {
              if (game.battlefield.includes(permanent)) {
                game.leave(permanent, where);
              }
              done();
            },
          );
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ black

  defineCard('Dream Beavers', cardDef => {
    const [drain, look] = sentences(rest(row(cardDef, 'enters')));
    const mode = scripted(drain);
    trig(cardDef, 'etb', { ...mode, text: `${drain} ${look}`, effects: [...mode.effects, scryFx(1)] });
  });
  defineCard('Foot Mystic', cardDef => {
    withDisappear(cardDef);
    trig(cardDef, 'etb', scripted(tail(row(cardDef, 'Disappear'), 'this turn, ')), {
      when: (game: G, self: any, event: any) => event.perm === self && disappeared(game, self.ctrl),
    });
  });
  defineCard('Insectoid Exterminator', cardDef =>
    vanishing(cardDef, makeMode(tail(row(cardDef, 'Disappear'), 'this turn, '), [], scryFx(1))),
  );
  defineCard('Oroku Saki, Shredder Rising', sneaky);
  defineCard('Shark Shredder, Killer Clone', cardDef => {
    sneaky(cardDef);
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [theirDead],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          game.enter(card, ctx.ctrl, { tapped: true, afterEntering: (entered: any) => joinAttack(game, entered) });
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Shredder, Unrelenting', cardDef => {
    sneaky(cardDef);
    entersOrAttacks(cardDef, scripted(rest(row(cardDef, 'enters or attacks'))));
  });
  defineCard("Shredder's Technique", cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'Destroy');
    const [destroy, lose] = sentences(line);
    spell(
      cardDef,
      makeMode(
        line,
        scripted(destroy).targets,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const enchantment = game.hasType(permanent, 'enchantment');
          game.destroy(permanent);
          if (enchantment && !game.battlefield.includes(permanent)) {
            game.life(ctx.ctrl, -+lose.match(/\d+/)![0]);
          }
        }),
      ),
    );
  });
  defineCard('Splinter, Hamato Yoshi', cardDef => {
    sneaky(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source && permanent.ctrl === source.ctrl && sub(game, permanent, 'Ninja') && { p: 1, t: 1 },
    );
  });
  defineCard("Splinter's Technique", cardDef => {
    sneaky(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Search'),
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
    );
  });
  defineCard('Super Shredder', cardDef =>
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'Whenever'))), {
      when: (_game: G, self: any, event: any) => event.perm !== self,
    }),
  );

  // ------------------------------------------------------------------ red

  defineCard("Jennika's Technique", cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'damage');
    spell(
      cardDef,
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter((other: any) => game.isCreature(other))) {
            game.damagePerm(permanent, +line.match(/\d+/)![0], ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
        }),
      ),
    );
  });
  defineCard('Mutant Town Musicians', alliance);
  defineCard('Raphael, the Nightwatcher', cardDef => {
    sneaky(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        attacking(game, permanent) && { kws: ['double strike'] },
    );
  });
  defineCard('Raphael, Tough Turtle', alliance);
  defineCard("Raphael's Technique", cardDef => {
    sneaky(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Each player'),
        [],
        fn(game => {
          // CR 101.4: each player decides in turn order starting with the active player, then those who chose to
          // do it all do.
          const willing: number[] = [];
          game.queue.unshift(
            ...[game.active, 1 - game.active].map(
              playerIndex => () =>
                game.may(playerIndex, 'Discard your hand and draw seven cards?', () => willing.push(playerIndex)),
            ),
            () => {
              for (const playerIndex of willing) {
                game.discardCards(playerIndex, [...game.players[playerIndex].hand]);
              }
              for (const playerIndex of willing) {
                game.draw(playerIndex, 7);
              }
            },
          );
        }),
      ),
    );
  });
  defineCard('Slash, Reptile Rampager', alliance);

  // ------------------------------------------------------------------ green

  defineCard('Michelangelo, Game Master', vanishing);
  defineCard('Michelangelo, Improviser', cardDef => {
    sneaky(cardDef);
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          const put = (type: string, then: () => void) =>
            game.pickCards(
              ctx.ctrl,
              `You may put a ${type} card from your hand onto the battlefield.`,
              hand.filter((card: any) => def(card.name).types.includes(type)),
              0,
              1,
              ([card]: any[]) => {
                if (card && game.take(card)) {
                  game.enter(card, ctx.ctrl);
                }
                then();
              },
            );
          put('creature', () => put('land', () => {}));
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Michelangelo, Weirdness to 11', cardDef => {
    trig(cardDef, 'etb', withMutagen(rest(row(cardDef, 'enters'))));
    hooks(cardDef).counters = (game, source, permanent, kind, n) =>
      kind === '+1/+1' && permanent.ctrl === source.ctrl && game.isCreature(permanent) ? n + 1 : n;
  });
  defineCard("Michelangelo's Technique", cardDef => {
    sneaky(cardDef);
    const line = row(cardDef, 'Look');
    const WORDS: Record<string, number> = { eight: 8, two: 2 };
    const [depth, most, budget] = [...line.matchAll(/\b(eight|two|\d+)\b/g)].map(found => WORDS[found[1]] ?? +found[1]);
    spell(
      cardDef,
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const top: any[] = game.players[ctx.ctrl].library.splice(0, depth);
          // One card at a time, so the second can only be one the remaining mana value allows.
          const pick = (left: number, room: number) => {
            const fits = top.filter(card => def(card.name).types.includes('creature') && def(card.name).mv <= room);
            if (!left || !fits.length) {
              game.bottomRandom(ctx.ctrl, top);
              return;
            }
            game.pickCards(
              ctx.ctrl,
              `You see ${names(top)}. You may put a creature card with mana value ${room} or less onto the battlefield.`,
              fits,
              0,
              1,
              ([card]: any[]) => {
                if (!card) {
                  game.bottomRandom(ctx.ctrl, top);
                  return;
                }
                top.splice(top.indexOf(card), 1);
                game.enter(card, ctx.ctrl);
                pick(left - 1, room - def(card.name).mv);
              },
            );
          };
          pick(most, budget);
        }),
      ),
    );
  });
  defineCard('Mutant Chain Reaction', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [battlefield('artifact, enchantment, or creature with flying', { optional: true })],
        { op: 'destroy', t: 0 },
        mutagen(),
      ),
    ),
  );
  defineCard("New Generation's Technique", cardDef => {
    sneaky(cardDef);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Search'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            'up to two basic land cards',
            found => found.basic && isLand(found),
            card => game.enter(card, ctx.ctrl, { tapped: true }),
            2,
          ),
        ),
      ),
    );
  });
  defineCard('West Wind Avatar', cardDef => {
    const line = row(cardDef, 'sacrifice');
    entersOrAttacks(
      cardDef,
      makeMode(
        rest(line),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a token or a land to gain 3 life.',
            mine(
              game,
              ctx.ctrl,
              permanent => (permanent.token || game.hasType(permanent, 'land')) && game.canSacrifice(permanent),
            ),
            0,
            1,
            ([chosen]: any[]) => {
              if (chosen && game.sacrifice(chosen)) {
                game.life(ctx.ctrl, +line.match(/gain (\d+)/)![1]);
              }
            },
          ),
        ),
      ),
    );
    vanishing(cardDef);
  });
  defineCard('Zoo Escapees', cardDef =>
    trig(cardDef, 'leaves', withMutagen(rest(row(cardDef, 'leaves'))), { when: itself }),
  );

  // ------------------------------------------------------------------ more than one colour

  defineCard('Dark Leo & Shredder', cardDef => {
    sneaky(cardDef);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        sub(game, permanent, 'Ninja') &&
        attacking(game, permanent) && { kws: ['deathtouch'] },
    );
    const line = rest(row(cardDef, 'combat damage'));
    const token = scripted(sentences(line)[0]);
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        line,
        [],
        ...token.effects,
        fn((game, ctx) => {
          const ninjas = mine(game, ctx.ctrl, permanent => sub(game, permanent, 'Ninja')).length;
          const player = ctx.ev.player as number;
          if (ninjas >= 5) {
            game.life(player, -Math.ceil(game.players[player].life / 2));
          }
        }),
      ),
      { when: itself },
    );
  });
  defineCard('EPF Point Squad', alliance);
  defineCard('Foot Ninjas', sneaky);
  defineCard('Genghis Frog', cardDef =>
    trig(cardDef, 'enters', withMutagen(rest(row(cardDef, 'Whenever'))), {
      when: (game: G, self: any, event: any) =>
        event.perm === self || (event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Mutant')),
    }),
  );
  defineCard('Karai, Future of the Foot', cardDef => {
    sneaky(cardDef);
    const line = rest(row(cardDef, 'combat damage'));
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        line,
        scripted(sentences(line)[0]).targets,
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card || !game.take(card)) {
            return;
          }
          // To the battlefield if her sneak cost was paid this turn, to hand otherwise. The event's permanent is her as
          // she last existed, so this holds even if she has left before the ability resolves.
          if (sneakedIn(game, ctx.ev.perm, true)) {
            game.enter(card, ctx.ctrl);
          } else {
            game.players[card.owner].hand.push(card);
          }
        }),
      ),
      { when: itself },
    );
  });
  defineCard("Karai's Technique", cardDef => {
    sneaky(cardDef);
    const [grow, shrink] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => scripted(line.slice(2)));
    spell(cardDef, grow, shrink, both(grow, shrink));
  });
  defineCard('Slithering Cryptid', cardDef => trig(cardDef, 'etb', withMutagen(rest(row(cardDef, 'enters')))));
  // ------------------------------------------------------------------ second pass: shared pieces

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
  const dig = (game: G, playerIndex: number, n: number, test: (found: CardDef) => boolean) => {
    const player = game.players[playerIndex];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      playerIndex,
      `You look at ${names(top)}. You may reveal one of these and put it into your hand; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
      0,
      1,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          game.event(`${player.name} reveals ${card.name}.`);
          player.hand.push(card);
        }
        game.bottomRandom(playerIndex, top);
      },
    );
  };
  // Each player decides in turn order, starting with the one who controls the effect; then `all` runs for those
  // who said yes.
  const eachMay = (game: G, ctrl: number, prompt: string, all: (willing: number[]) => void) => {
    const willing: number[] = [];
    game.queue.unshift(
      ...[ctrl, 1 - ctrl].map(playerIndex => () => game.may(playerIndex, prompt, () => willing.push(playerIndex))),
      () => all(willing),
    );
  };
  const firstNumber = (text: string) => +text.match(/\d+/)![0];
  const manaOf = (line: string) => line.match(/^(\{[^{}]+\})+/)![0];
  const artifactsOf = (game: G, playerIndex: number) =>
    mine(game, playerIndex, permanent => game.hasType(permanent, 'artifact'));

  // ------------------------------------------------------------------ second pass: white

  defineCard('Action News Crew', cardDef => {
    const line = tail(row(cardDef, 'Channel'), '— ');
    zoneAb(cardDef, 'hand', line, manaOf(line), 'discard', scripted(tail(line, ': ')));
  });
  defineCard('Grounded for Life', cardDef => {
    const off = firstNumber(row(cardDef, 'less'));
    hooks(cardDef).less = (game, _playerIndex, targets) => (game.perm(targets[0])?.tapped ? off : 0);
  });
  defineCard('High-Flying Ace', cardDef => {
    const line = row(cardDef, 'without flying');
    ability(
      cardDef,
      line,
      { mana: manaOf(line) },
      makeMode(
        tail(line, ': '),
        [
          pickOf(
            'a creature without flying',
            (game, permanent) => game.isCreature(permanent) && !game.kws(permanent).has('flying'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ['flying'] });
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Koya, Death from Above', cardDef => {
    const line = rest(row(cardDef, 'enters'));
    const price = line.match(/pay ((\{[^{}]+\})+)/)![1];
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        scripted(sentences(line)[0]).targets,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          if (token) {
            return;
          }
          game.later(ctx.ctrl, ctx.name, sentences(line).slice(1).join(' '), () => {
            if (!game.players[card.owner].exile.includes(card)) {
              return;
            }
            const back = () => {
              if (game.take(card)) {
                game.enter(card, card.owner);
              }
            };
            if (!game.plan(ctx.ctrl, parseCost(price))) {
              back();
              return;
            }
            game.may(
              ctx.ctrl,
              `Pay ${price}? If you don't, ${card.name} returns to the battlefield.`,
              () => {
                const plan = game.plan(ctx.ctrl, parseCost(price));
                if (plan) {
                  game.pay(ctx.ctrl, plan);
                } else {
                  back();
                }
              },
              back,
            );
          });
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: blue

  defineCard('April, Reporter of the Weird', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, ctx.ev.n);
          game.exec({ op: 'discard', n: 1 }, ctx);
        }),
      ),
      { when: itself },
    ),
  );
  defineCard('Krang, Master Mind', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => artifactsOf(game, playerIndex).length;
    const line = rest(row(cardDef, 'enters'));
    const full = NUMBER[line.match(/fewer than (\w+)/)![1]];
    const short = (game: G, playerIndex: number) => full - game.players[playerIndex].hand.length;
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          if (short(game, ctx.ctrl) > 0) {
            game.draw(ctx.ctrl, short(game, ctx.ctrl));
          }
        }),
      ),
      { when: (game: G, self: any, event: any) => event.perm === self && short(game, self.ctrl) > 0 },
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && { p: artifactsOf(game, source.ctrl).filter((other: any) => other !== source).length },
    );
  });
  defineCard('Mind Transfer Protocol', cardDef => {
    const [become] = clean(cardDef).split('\n');
    const [power, toughness] = become
      .match(/(\d+)\/(\d+)/)!
      .slice(1)
      .map(Number);
    spell(
      cardDef,
      makeMode(
        clean(cardDef).replace('\n', ' '),
        [
          pickOf(
            'an artifact or creature',
            (game, permanent) => game.hasType(permanent, 'artifact') || game.isCreature(permanent),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { add: ['artifact', 'creature'], base: [power, toughness] });
          }
          game.draw(ctx.ctrl, 1);
        }),
      ),
    );
  });
  defineCard('Renet, Temporal Apprentice', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const fresh = game.battlefield.filter(
            (permanent: any) =>
              permanent.id !== ctx.source && !game.hasType(permanent, 'land') && permanent.used.entered === game.turn,
          );
          game.leaveAll(fresh.map((permanent: any) => ({ perm: permanent, to: 'hand' })));
        }),
      ),
    ),
  );
  defineCard('Sewer-veillance Cam', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'enters or leaves')),
      [{ zone: 'bf', filter: { types: ['creature'] } }],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        game.choose(
          ctx.ctrl,
          `You may tap or untap ${game.label(permanent)}.`,
          [
            { id: 'tap', label: 'Tap it' },
            { id: 'untap', label: 'Untap it' },
            { id: 'neither', label: 'Do neither' },
          ],
          1,
          1,
          ([id]: string[]) => {
            if (!game.battlefield.includes(permanent)) {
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
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'leaves', mode, { when: itself });
  });
  defineCard('Turtles in Time', cardDef => {
    const text = clean(cardDef).replace('\n', ' ');
    spell(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          game.leaveAll(
            game.battlefield
              .filter((other: any) => game.isCreature(other))
              .map((permanent: any) => ({ perm: permanent, to: 'hand' })),
          );
          eachMay(
            game,
            ctx.ctrl,
            'Shuffle your hand and graveyard into your library, then draw seven cards?',
            willing => {
              for (const playerIndex of willing) {
                const player = game.players[playerIndex];
                player.library.push(...player.hand.splice(0), ...player.graveyard.splice(0));
                game.shuffle(player.library);
                game.event(`${player.name} shuffles their hand and graveyard into their library.`);
              }
              for (const playerIndex of willing) {
                game.draw(playerIndex, 7);
              }
            },
          );
          if (ctx.item) {
            ctx.item.exileAfter = true;
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: black

  defineCard('Madame Null, Power Broker', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        fn((game, ctx) => {
          const entered = ctx.ev.perm;
          if (!game.battlefield.includes(entered)) {
            return;
          }
          const power = Math.max(0, game.power(entered));
          if (game.players[ctx.ctrl].life < power) {
            return;
          }
          game.may(ctx.ctrl, `Pay ${power} life to put ${power} +1/+1 counter(s) on ${game.label(entered)}?`, () => {
            game.life(ctx.ctrl, -power);
            game.putCounters(entered, '+1/+1', power);
          });
        }),
      ),
      { when: another },
    ),
  );
  defineCard('Pain 101', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [{ zone: 'bf', filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['deathtouch'] });
          // The ability it gains is its own: whoever controls the creature when it dies controls the trigger.
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent,
            ctrl: permanent.ctrl,
            name: game.defOf(permanent).name,
            text: text.match(/"([^"]+)"/)![1],
            fn: (event: any) => {
              const { card } = permanent;
              if (permanent.token || !game.same(event.ref) || !game.take(card)) {
                return;
              }
              game.enter(card, card.owner, { tapped: true });
            },
          });
        }),
      ),
    );
  });
  defineCard('Paramecia Coloniex', cardDef => {
    const [first, second] = rest(row(cardDef, 'dies')).split(/(?<=\.) (?=When you do)/);
    const then = makeMode(
      tail(second, 'When you do, '),
      [graveyardTarget('a creature card in your graveyard', dead => dead.types.includes('creature'))],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (card && game.take(card)) {
          game.players[card.owner].library.unshift(card);
        }
      }),
    );
    trig(
      cardDef,
      'dies',
      makeMode(
        `${first} ${second}`,
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (ctx.ev.perm.token || !game.same(ctx.ev.ref)) {
            return;
          }
          game.may(ctx.ctrl, `Exile ${card.name}?`, () => {
            game.move(card, 'exile');
            reflex(game, ctx, then);
          });
        }),
      ),
    );
  });
  defineCard("Savanti Romero, Time's Exile", cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'beginning of combat')),
        [],
        fn((game, ctx) => {
          // Gone by now, it gets no counter, and the counters it had as it left are counted (CR 608.2h).
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 1);
          }
          const counters: Record<string, number> = (self ?? game.lki(ctx.source))?.counters ?? {};
          const count = Object.values(counters).reduce((total, n) => total + n, 0);
          game.draw(ctx.ctrl, count);
          game.life(ctx.ctrl, -count);
        }),
      ),
    ),
  );
  // The compiler makes the life-gain trigger; the one for another creature dying is written here.
  defineCard('South Wind Avatar', cardDef =>
    trig(
      cardDef,
      'otherCreatureDies',
      makeMode(
        rest(row(cardDef, 'dies,')),
        [],
        fn((game, ctx) => game.life(ctx.ctrl, Math.max(0, ctx.ev.lki.toughness))),
      ),
      { when: (_game: G, self: any, event: any) => event.perm !== self && event.lki.ctrl === self.ctrl },
    ),
  );
  defineCard('Stomped by the Foot', cardDef => {
    const cost = tail(row(cardDef, 'Kicker'), '—');
    cardDef.kicker = { sac: filterOf(cost.replace(/^Sacrifice an? /, '').replace('.', '')), text: cost };
    const line = row(cardDef, 'Target');
    const [small, big] = [...line.matchAll(/-(\d+)\/-\d+/g)].map(found => +found[1]);
    spell(
      cardDef,
      makeMode(
        line,
        [{ zone: 'bf', filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = ctx.kicked ? big : small;
          if (permanent) {
            eot(permanent, { p: -n, t: -n });
          }
        }),
      ),
    );
  });
  defineCard('Tunnel Rats', cardDef => {
    const line = clean(cardDef);
    cardDef.zoneAbs = [
      {
        zone: 'graveyard',
        ab: {
          cost: { mana: parseCost(manaOf(line)) },
          text: line,
          modes: [
            makeMode(
              tail(line, ': '),
              [],
              fn((game, ctx) => {
                const card = ctx.paid?.card;
                if (card && game.same(ctx.paid.ref) && game.take(card)) {
                  game.enter(card, ctx.ctrl, { tapped: true });
                }
              }),
            ),
          ],
        },
      },
    ];
  });

  // ------------------------------------------------------------------ second pass: red

  defineCard('Bot Bashing Time', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        [{ zone: 'bf', filter: { types: ['creature'] } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          eot(permanent, { kws: ['exile instead'] });
          game.damagePerm(permanent, firstNumber(text), ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    );
  });
  defineCard('Broadcast Takeover', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          for (const permanent of artifactsOf(game, 1 - ctx.ctrl)) {
            game.gainControl(permanent, ctx.ctrl, true);
            game.untap(permanent);
            eot(permanent, { kws: ['haste'] });
          }
        }),
      ),
    ),
  );
  defineCard('Casey Jones, Jury-Rig Justiciar', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, found => found.types.includes('artifact'))),
      ),
    ),
  );
  defineCard('Manhole Missile', cardDef => {
    const text = clean(cardDef);
    const damage = scripted(sentences(text)[0]);
    spell(
      cardDef,
      makeMode(
        text,
        damage.targets,
        ...damage.effects,
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may put a card from your hand on the bottom of your library. If you do, you draw a card.',
            game.players[ctx.ctrl].hand,
            0,
            1,
            ([card]: any[]) => {
              if (!card) {
                return;
              }
              game.move(card, 'bottom');
              game.draw(ctx.ctrl, 1);
            },
          ),
        ),
      ),
    );
  });
  defineCard('Mouser Foundry', cardDef => {
    const mode = scripted(rest(row(cardDef, 'enters or leaves')));
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'leaves', mode, { when: itself });
  });
  defineCard('Old Hob, Alleycat Blues', cardDef => {
    const line = rest(row(cardDef, 'beginning of combat'));
    const token = scripted(sentences(line)[0]).effects[0];
    trig(
      cardDef,
      'combat',
      makeMode(
        line,
        [],
        token,
        fn((game, ctx) => {
          for (const made of ctx.made ?? []) {
            eot(made, { kws: ['haste'] });
            game.later(ctx.ctrl, ctx.name, sentences(line)[2], () => {
              if (game.battlefield.includes(made)) {
                game.destroy(made);
              }
            });
          }
        }),
      ),
    );
  });
  defineCard('Ravenous Robots', cardDef => {
    trig(cardDef, 'cast', scripted(rest(row(cardDef, 'Whenever you cast'))), {
      when: (_game: G, self: any, event: any) => event.player === self.ctrl && event.d.types.includes('artifact'),
    });
    const line = row(cardDef, 'gain haste');
    ability(
      cardDef,
      line,
      { mana: manaOf(line), tap: true },
      makeMode(
        tail(line, ': '),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            if (permanent.token) {
              eot(permanent, { kws: ['haste'] });
            }
          }
        }),
      ),
    );
  });
  defineCard('Spicy Oatmeal Pizza', cardDef => {
    const line = rest(row(cardDef, 'enters'));
    const [toTarget, toYou] = [...line.matchAll(/(\d+) damage/g)].map(found => +found[1]);
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [{ zone: 'any' }],
        { op: 'damage', n: toTarget, t: 0 },
        fn((game, ctx) => game.damagePlayer(ctx.ctrl, toYou, ctx.kws, ctx.ctrl, game.dealer(ctx))),
      ),
    );
  });
  defineCard('Wingnut, Bat on the Belfry', cardDef => {
    const line = rest(row(cardDef, 'Alliance'));
    const offered = ['flying', 'menace', 'haste'].filter(keyword => line.includes(keyword));
    alliance(
      cardDef,
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.choose(
            ctx.ctrl,
            `Choose what ${game.label(self)} gains until end of turn.`,
            offered.map(keyword => ({ id: keyword, label: keyword })),
            1,
            1,
            ([keyword]: string[]) => eot(self, { kws: [keyword] }),
          );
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
          for (const permanent of game.battlefield) {
            if (permanent.id !== ctx.source && attacking(game, permanent)) {
              eot(permanent, { p: 1 });
            }
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ second pass: green

  defineCard('Courier of Comestibles', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          let found = false;
          searchRevealed(
            game,
            ctx.ctrl,
            'a Food card',
            card => card.subtypes.includes('Food'),
            card => {
              found = true;
              game.players[ctx.ctrl].hand.push(card);
            },
            1,
            () => {
              if (!found) {
                createNamed(game, ctx.ctrl, 'Food');
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Cowabunga!', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            4,
            found => isLand(found) || ['Mutant', 'Ninja', 'Turtle'].some(type => found.subtypes.includes(type)),
          ),
        ),
      ),
    ),
  );
  defineCard('Saved by the Shell', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Turtle')).length ? 1 : 0;
    const line = row(cardDef, 'Put');
    const kws = ['trample', 'hexproof', 'indestructible'].filter(keyword => line.includes(keyword));
    spell(
      cardDef,
      makeMode(
        line,
        [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1);
          eot(permanent, { kws });
        }),
      ),
    );
  });
  defineCard('Tenderize', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [
          { zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } },
          { zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' } },
        ],
        fn((game, ctx) => {
          const [source, victim] = ctx.targets.map((id: string | null) => game.perm(id));
          if (source && victim) {
            hit(game, source, victim, game.power(source));
          }
        }),
      ),
    ),
  );
  defineCard('Venus, Torn Between Worlds', cardDef => {
    trig(
      cardDef,
      'damaged',
      makeMode(
        rest(row(cardDef, 'is dealt damage')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', ctx.ev.n);
          }
        }),
      ),
      { when: itself },
    );
    trig(cardDef, 'combatDamage', scripted(rest(row(cardDef, 'you may pay'))), {
      when: (_game: G, self: any, event: any) => event.perm?.ctrl === self.ctrl && hasCounter(event.perm),
    });
  });

  // ------------------------------------------------------------------ second pass: more than one colour, and none

  defineCard('Baxter Stockman', cardDef => {
    const line = rest(row(cardDef, 'beginning of combat'));
    const [power] = line
      .match(/\+(\d+)/)!
      .slice(1)
      .map(Number);
    trig(
      cardDef,
      'combat',
      makeMode(
        line,
        [
          pickOf(
            'an artifact creature you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.hasType(permanent, 'artifact'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { p: power, kws: ['first strike', 'vigilance'] });
          }
        }),
      ),
    );
  });
  defineCard('Bebop & Rocksteady', cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'attack or block')),
      [],
      fn((game, ctx) => {
        const sacrifice = () =>
          game.pickPerms(
            ctx.ctrl,
            'Choose a permanent to sacrifice.',
            mine(game, ctx.ctrl, permanent => game.canSacrifice(permanent)),
            1,
            1,
            ([chosen]: any[]) => {
              if (chosen) {
                game.sacrifice(chosen);
              }
            },
          );
        const { hand } = game.players[ctx.ctrl];
        if (!hand.length) {
          sacrifice();
          return;
        }
        game.pickCards(
          ctx.ctrl,
          'Discard a card, or choose nothing and sacrifice a permanent.',
          hand,
          0,
          1,
          ([card]: any[]) => {
            if (card) {
              game.discardCards(ctx.ctrl, [card]);
            } else {
              sacrifice();
            }
          },
        );
      }),
    );
    trig(cardDef, 'attacks', mode);
    trig(cardDef, 'blocks', mode, { when: itself });
  });
  defineCard('Brilliance Unleashed', cardDef => {
    const [burn, raise] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(2));
    const [power, toughness] = raise
      .match(/(\d+)\/(\d+)/)!
      .slice(1)
      .map(Number);
    const back = makeMode(
      raise,
      [graveyardTarget('an artifact card in your graveyard', dead => dead.types.includes('artifact'))],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card || !game.take(card)) {
          return;
        }
        const found = def(card.name);
        // A noncreature artifact is a 3/3 Robot creature with flying as it enters, so what sees it enter sees that.
        const robot = {
          p: 0,
          t: 0,
          kws: ['flying'],
          add: ['creature'],
          base: [power, toughness],
          subs: [...found.subtypes, 'Robot'],
        };
        game.enter(card, ctx.ctrl, found.types.includes('creature') ? {} : { perma: [robot] });
      }),
    );
    const damage = scripted(burn);
    spell(cardDef, damage, back, both(damage, back));
  });
  defineCard('Don & Leo, Problem Solvers', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [
          { zone: 'bf', filter: { types: ['artifact'], ctrl: 'you' }, optional: true },
          { zone: 'bf', filter: { types: ['creature'], ctrl: 'you' }, optional: true },
        ],
        fn((game, ctx) => {
          // One permanent named by both targets is exiled once and returns once.
          const chosen = [...new Set(ctx.targets.filter(Boolean))].map(id => game.perm(id)).filter(Boolean);
          const cards = chosen.filter((permanent: any) => !permanent.token).map((permanent: any) => permanent.card);
          for (const permanent of chosen) {
            game.leave(permanent, 'exile');
          }
          game.enterAll(
            cards
              .filter((card: any) => game.players[card.owner].exile.includes(card) && game.take(card))
              .map((card: any) => ({ card, ctrl: card.owner })),
          );
        }),
      ),
    ),
  );
  defineCard('Go Ninja Go', cardDef => {
    const [flicker, punch] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(2));
    const blink = makeMode(
      flicker,
      [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } }],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const { card, token } = permanent;
        game.leave(permanent, 'exile');
        if (!token && game.players[card.owner].exile.includes(card) && game.take(card)) {
          game.enter(card, card.owner);
        }
      }),
    );
    const damage = makeMode(
      punch,
      [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' } }],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const greatest = Math.max(0, ...creatures(game, ctx.ctrl).map((other: any) => game.power(other)));
        if (permanent) {
          game.damagePerm(permanent, greatest, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    );
    spell(cardDef, blink, damage, both(blink, damage));
  });
  defineCard('Lessons from Life', cardDef => {
    const text = clean(cardDef);
    const draw = scripted(sentences(text)[0]);
    spell(
      cardDef,
      makeMode(
        text,
        [],
        ...draw.effects,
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
    );
  });
  defineCard('The Neutrinos', cardDef => {
    alliance(
      cardDef,
      makeMode(
        rest(row(cardDef, 'Alliance')),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 1 });
          }
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attack,')),
        [
          pickOf(
            'a creature you own',
            (game, permanent, ctrl) => permanent.card.owner === ctrl && game.isCreature(permanent),
            true,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          if (token || !game.players[card.owner].exile.includes(card) || !game.take(card)) {
            return;
          }
          game.enter(card, ctx.ctrl, { tapped: true, afterEntering: (entered: any) => joinAttack(game, entered) });
        }),
      ),
    );
  });
  defineCard('Nobody', cardDef => {
    const [bounce] = sentences(rest(row(cardDef, 'enters')));
    const mode = scripted(bounce);
    trig(cardDef, 'etb', { ...mode, text: rest(row(cardDef, 'enters')), effects: [...mode.effects, scryFx(1)] });
  });
  defineCard('Raph & Mikey, Troublemakers', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attack,')),
        [],
        fn((game, ctx) => {
          const { hit: found, rest: others } = game.digUntil(ctx.ctrl, (card: CardDef) =>
            card.types.includes('creature'),
          );
          game.event(`${game.pname(ctx.ctrl)} reveals ${names([...others, ...found])}.`);
          for (const card of found) {
            game.enter(card, ctx.ctrl, { tapped: true, afterEntering: (entered: any) => joinAttack(game, entered) });
          }
          game.bottomRandom(ctx.ctrl, others);
        }),
      ),
    ),
  );
  defineCard('Splinter, Radical Rat', cardDef => {
    hooks(cardDef).trigX = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent) && sub(game, permanent, 'Ninja') ? 1 : 0;
    const line = row(cardDef, "can't be blocked");
    ability(
      cardDef,
      line,
      { mana: manaOf(line) },
      makeMode(
        tail(line, ': '),
        [pickOf('a Ninja', (game, permanent) => sub(game, permanent, 'Ninja'))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
  defineCard('Tainted Treats', cardDef => {
    const text = clean(cardDef);
    spell(
      cardDef,
      makeMode(
        text,
        scripted(sentences(text)[0]).targets,
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          const { mv } = game.defOf(permanent);
          game.destroy(permanent);
          if (mv <= firstNumber(sentences(text)[1])) {
            createNamed(game, ctx.ctrl, 'Food');
          }
        }),
      ),
    );
  });
  defineCard('Chrome Dome', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.hasType(permanent, 'artifact') && { p: 1 },
    );
    const line = row(cardDef, 'copy');
    ability(
      cardDef,
      line,
      { mana: manaOf(line) },
      makeMode(
        tail(line, ': '),
        [{ zone: 'bf', filter: { types: ['artifact'], ctrl: 'you', other: true } }],
        fn((game, ctx) => {
          const original = game.perm(ctx.targets[0]);
          if (!original) {
            return;
          }
          game.copyToken(original, ctx.ctrl, {}, (token: any) => {
            eot(token, { kws: ['haste'] });
            token.perma = [...(token.perma ?? []), { p: 0, t: 0, kws: ['haste'] }];
            game.later(ctx.ctrl, ctx.name, sentences(tail(line, ': '))[2], () => {
              if (game.battlefield.includes(token)) {
                game.sacrifice(token);
              }
            });
          });
        }),
      ),
    );
  });
  defineCard('Krang, Utrom Warlord', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.hasType(permanent, 'artifact') && { kws: ['flying', 'trample', 'indestructible', 'haste'] },
    ),
  );
  defineCard('The Ooze', cardDef => {
    trig(
      cardDef,
      'leaves',
      makeMode(
        rest(row(cardDef, 'leaves the battlefield')),
        [],
        mutagen((_game, ctx) => ctx.ev.perm.counters['+1/+1'] ?? 0),
      ),
      {
        when: (game: G, self: any, event: any) =>
          event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && event.perm.counters['+1/+1'] > 0,
      },
    );
    const line = row(cardDef, 'Exile');
    ability(cardDef, line, { tap: true }, withMutagen(tail(line, ': ')));
  });
  defineCard('Turtle Blimp', cardDef => {
    withCrew(cardDef, firstNumber(row(cardDef, 'Crew')));
    trig(cardDef, 'etb', scripted(rest(row(cardDef, 'enters'))));
  });
  // The compiler makes the search ability; the second ability is written here.
  defineCard('Escape Tunnel', cardDef => {
    const line = row(cardDef, "can't be blocked");
    ability(
      cardDef,
      line,
      { tap: true, sac: true },
      makeMode(
        tail(line, ': '),
        [
          pickOf(
            'a creature with power 2 or less',
            (game, permanent) => game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
  // ------------------------------------------------------------------ third pass

  defineCard('Turncoat Kunoichi', cardDef => {
    sneaky(cardDef);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          // For good if her sneak cost was paid, even if she has left by now; otherwise only until she leaves the
          // battlefield. The entering event still holds her as she entered.
          if (sneakedIn(game, ctx.ev.perm)) {
            game.leave(permanent, 'exile');
          } else {
            game.exec({ op: 'exileUntil', t: 0 }, ctx);
          }
        }),
      ),
    );
  });
  defineCard("Kitsune, Dragon's Daughter", cardDef => {
    const mode = makeMode(
      rest(row(cardDef, 'exchange control')),
      [
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'you', other: true } },
        { zone: 'bf', filter: { types: ['creature'], ctrl: 'opp' } },
      ],
      fn((game, ctx) => {
        const [first, second] = ctx.targets.map((id: string | null) => game.perm(id));
        // Both must still be there, under different players' control, or nothing is exchanged.
        if (!first || !second || first.ctrl === second.ctrl) {
          return;
        }
        game.may(ctx.ctrl, `Exchange control of ${game.label(first)} and ${game.label(second)}?`, () => {
          const [one, other] = [first.ctrl, second.ctrl];
          game.gainControl(first, other);
          game.gainControl(second, one);
        });
      }),
    );
    trig(cardDef, 'etb', mode);
    trig(cardDef, 'combatDamage', mode, { when: itself });
  });
  defineCard('Lord Dregg, Insect Invader', cardDef => {
    vanishing(cardDef);
    const line = row(cardDef, 'Sacrifice a token');
    ability(
      cardDef,
      line,
      { mana: manaOf(line), extra: sacOne('a token', (_game, other) => other.token) },
      scripted(tail(line, ': ')),
    );
  });
  defineCard('Improvised Arsenal', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) => source.attached === permanent.id && { p: artifactsOf(game, source.ctrl).length },
    );
    const line = row(cardDef, 'copy');
    ability(
      cardDef,
      line,
      { mana: manaOf(line) },
      makeMode(
        tail(line, ': '),
        [],
        fn((game, ctx) => {
          // A copy of the Equipment as it last existed if it has left the battlefield (CR 608.2h).
          const self = game.perm(ctx.source) ?? game.lki(ctx.source)?.def.name;
          if (self) {
            game.copyToken(self, ctx.ctrl);
          }
        }),
      ),
    );
  });
  defineCard('Ice Cream Kitty', cardDef => {
    const line = row(cardDef, 'Sacrifice another');
    ability(
      cardDef,
      line,
      {
        mana: manaOf(line),
        extra: sacOne(
          'another creature or token',
          (game, other, permanent) => other !== permanent && (game.isCreature(other) || other.token),
        ),
      },
      scripted(sentences(tail(line, ': '))[0]),
      { sorcery: true },
    );
  });
  defineCard('Putrid Pals', cardDef => {
    withDisappear(cardDef);
    const n = NUMBER[row(cardDef, 'Disappear').match(/with (\w+) \+1\/\+1/)![1]];
    hooks(cardDef).entering = (game, permanent) => {
      if (disappeared(game, permanent.ctrl)) {
        game.putCounters(permanent, '+1/+1', n);
      }
    };
  });
  // ------------------------------------------------------------------ cards from outside the game

  // Takes one copy of a named card out of a player's sideboard and makes it a card they own in the game.
  const fromOutside = (game: G, playerIndex: number, name: string) => {
    const { side } = game.players[playerIndex];
    side.splice(side.indexOf(name), 1);
    return game.newCard(name, playerIndex);
  };
  defineCard('North Wind Avatar', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        tail(row(cardDef, 'enters'), 'cast it, '),
        [],
        fn((game, ctx) => {
          const outside: string[] = [...new Set(game.players[ctx.ctrl].side as string[])];
          if (!outside.length) {
            return;
          }
          game.choose(
            ctx.ctrl,
            'You may put a card you own from outside the game into your hand.',
            outside.map(name => ({ id: name, label: name })),
            0,
            1,
            ([name]: string[]) => {
              if (!name) {
                return;
              }
              game.players[ctx.ctrl].hand.push(fromOutside(game, ctx.ctrl, name));
              // The card is not revealed, so the log does not name it.
              game.event(`${game.pname(ctx.ctrl)} puts a card from outside the game into their hand.`);
            },
          );
        }),
      ),
      { when: (_game: G, self: any, event: any) => event.perm === self && self.cast?.by !== undefined },
    ),
  );
  defineCard('Turtles Forever', cardDef =>
    spell(
      cardDef,
      makeMode(
        clean(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const fits = (name: string) => def(name)?.legendary && def(name).types.includes('creature');
          // Each choice is a card in the library or a name in the sideboard; a name already taken is not offered again.
          const found: { name: string; card?: any }[] = [];
          const offers = () =>
            [
              ...player.library
                .filter((card: any) => fits(card.name))
                .map((card: any) => ({ id: card.id, label: `${card.name} (library)`, name: card.name, card })),
              ...[...new Set(player.side as string[])]
                .filter(fits)
                .map(name => ({ id: `outside:${name}`, label: `${name} (outside the game)`, name })),
            ].filter(offer => !found.some(taken => taken.name === offer.name));
          const finish = () => {
            const cards = found.map(entry => entry.card ?? fromOutside(game, ctx.ctrl, entry.name));
            for (const card of cards) {
              game.take(card);
            }
            game.event(`${player.name} reveals ${names(cards)}.`);
            game.choose(
              1 - ctx.ctrl,
              `${player.name} revealed these cards. Choose two for them to put into their hand; the rest are shuffled into their library.`,
              cards.map(card => ({ id: card.id, label: card.name })),
              2,
              2,
              (ids: string[]) => {
                for (const card of cards) {
                  (ids.includes(card.id) ? player.hand : player.library).push(card);
                }
                game.shuffle(player.library);
              },
            );
          };
          const next = () => {
            if (found.length === 4) {
              finish();
              return;
            }
            const open = offers();
            // Exactly four differently named cards or none at all.
            if (new Set(open.map(offer => offer.name)).size < 4 - found.length) {
              game.shuffle(player.library);
              return;
            }
            game.choose(
              ctx.ctrl,
              `Choose legendary creature card ${found.length + 1} of 4 with a different name, or nothing to find no cards.`,
              open.map(({ id, label }) => ({ id, label })),
              0,
              1,
              ([id]: string[]) => {
                const offer = open.find(entry => entry.id === id);
                if (!offer) {
                  game.shuffle(player.library);
                  return;
                }
                found.push({ name: offer.name, card: offer.card });
                next();
              },
            );
          };
          next();
        }),
      ),
    ),
  );
  // ------------------------------------------------------------------ fourth pass: shared pieces

  // A Class is three definitions, one for each level, and a level has every ability of the levels below it. The
  // card itself is level 1 and is finished last.
  const classCard = (name: string, apply: (cardDef: CardDef, level: number) => void) => {
    for (const level of [2, 3, 1]) {
      defineCard(level === 1 ? name : `${name} (level ${level})`, cardDef => apply(cardDef, level));
    }
  };
  const reaches =
    (level: number): NonNullable<Trigger['when']> =>
    (_game, self, event) =>
      event.perm === self && event.n === level;
  // A chapter of a Saga: the text after its numeral.
  const chapter = (cardDef: CardDef, numerals: string) => tail(row(cardDef, new RegExp(`^${numerals} — `)), '— ');
  const creatureCard = (found: CardDef) => found.types.includes('creature');
  const stillExiled = (game: G, cards: any[] = []) =>
    cards.filter((card: any) => game.players[card.owner].exile.includes(card));
  // The power and toughness of a card that is not on the battlefield, where an ability may define them.
  const cardPT = (game: G, card: any): [number, number] => {
    const cardDef = def(card.name);
    const stand = { card, ctrl: card.owner, counters: {}, mods: [], used: {}, id: '' };
    return (
      cardDef.h?.base?.(game, stand) ?? [
        cardDef.cda === 'artifactCreatures'
          ? artifactsOf(game, card.owner).filter((permanent: any) => game.isCreature(permanent)).length
          : (cardDef.power ?? 0),
        cardDef.toughness ?? 0,
      ]
    );
  };
  // Puts +1/+1 counters on the first target; one that is not a creature becomes a 0/0 creature of the type the
  // line names, and keeps its other types.
  const upgrade = (line: string) => {
    const count = NUMBER[line.match(/put (\w+) \+1\/\+1 counters/i)![1]];
    const type = line.match(/0\/0 (\w+) creature/)![1];
    return fn((game, ctx) => {
      const permanent = game.perm(ctx.targets[0]);
      if (!permanent) {
        return;
      }
      const wasCreature = game.isCreature(permanent);
      game.putCounters(permanent, '+1/+1', count);
      if (wasCreature) {
        return;
      }
      permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], add: ['creature', type], base: [0, 0] }];
      game.event(`${game.label(permanent)} becomes a 0/0 ${type} creature.`);
    });
  };
  // A token that is a copy of a card, except that it is not legendary and is a Mutant as well. The exceptions are
  // part of what the token is from the moment it enters, so it is given a definition of its own.
  const mutantCopy = (game: G, name: string, ctrl: number) => {
    const key = `${name} (Mutant copy)`;
    const original = def(name);
    TOKENS[key] ??= {
      ...original,
      legendary: false,
      subtypes: [...new Set([...original.subtypes, 'Mutant'])],
      typeLine: `Token ${original.typeLine.replace('Legendary ', '')}${original.subtypes.includes('Mutant') ? '' : ' Mutant'}`,
      token: true,
    };
    return createNamed(game, ctrl, key);
  };

  // ------------------------------------------------------------------ fourth pass: Classes

  classCard('Ninja Teen', (cardDef, level) => {
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'leaves the battlefield'))), {
      when: (game: G, self: any, event: any) => event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    });
    if (level < 2) {
      return;
    }
    row(cardDef, 'get +1/+0 and have menace');
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && game.isCreature(permanent) && { p: 1, kws: ['menace'] },
    );
    if (level < 3) {
      return;
    }
    givesSneak(cardDef);
    row(cardDef, 'cast creature spells from your graveyard using their sneak');
    const cost = row(cardDef, 'have sneak').match(/sneak ((?:\{[^}]+\})+)/)![1];
    hooks(cardDef).sneak = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.types.includes('creature') ? cost : undefined;
  });
  classCard("Leader's Talent", (cardDef, level) => {
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'Whenever you attack'))));
    if (level < 2) {
      return;
    }
    trig(cardDef, 'leaves', scripted(tail(row(cardDef, 'leaves the battlefield'), 'on it, ')), {
      when: (game: G, self: any, event: any) =>
        event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && hasCounter(event.perm),
    });
    if (level < 3) {
      return;
    }
    trig(cardDef, 'cast', scripted(rest(row(cardDef, 'cast a spell'))));
  });
  classCard('Does Machines', (cardDef, level) => {
    const first = rest(row(cardDef, 'enters'));
    const cut = first.indexOf(', ');
    trig(
      cardDef,
      'etb',
      makeMode(first, [], ...effectsOf(`${first.slice(0, cut)}.`), ...effectsOf(first.slice(cut + 2))),
    );
    if (level < 2) {
      return;
    }
    // CR 115.3: the two targets share a group, so the same card can't be chosen for both.
    const scrap = () => ({
      ...graveyardTarget('an artifact card in your graveyard', found => found.types.includes('artifact'), true, true),
      group: 'scrap',
    });
    trig(
      cardDef,
      'level',
      makeMode(
        rest(row(cardDef, 'becomes level 2')),
        [scrap(), scrap()],
        fn((game, ctx) => {
          for (const id of ctx.targets.filter(Boolean)) {
            const card = game.gyCard(id);
            if (card) {
              game.move(card, 'hand');
            }
          }
        }),
      ),
      { when: reaches(2) },
    );
    if (level < 3) {
      return;
    }
    const third = rest(row(cardDef, 'beginning of combat'));
    trig(cardDef, 'combat', makeMode(third, [battlefield('artifact you control')], upgrade(third)));
  });
  classCard('Cool but Rude', (cardDef, level) => {
    trig(cardDef, 'attackAny', scripted(rest(row(cardDef, 'Whenever you attack'))));
    if (level < 2) {
      return;
    }
    trig(cardDef, 'discarded', scripted(rest(row(cardDef, 'you discard a card,'))));
    if (level < 3) {
      return;
    }
    trig(
      cardDef,
      'level',
      makeMode(
        rest(row(cardDef, 'becomes level 3')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          search(
            game,
            ctx.ctrl,
            'a card',
            () => true,
            card => player.hand.push(card),
            1,
            () => {
              if (!player.hand.length) {
                return;
              }
              const lost = player.hand[Math.floor(game.rng() * player.hand.length)];
              game.event(`${player.name} discards ${lost.name} at random.`);
              game.discardCards(ctx.ctrl, [lost]);
            },
          );
        }),
      ),
      { when: reaches(3) },
    );
  });
  classCard('Party Dude', (cardDef, level) => {
    const first = rest(row(cardDef, 'enters'));
    const [food] = effectsOf(first.replace(/^each player creates/, 'create'));
    trig(
      cardDef,
      'etb',
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          for (const playerIndex of [ctx.ctrl, 1 - ctx.ctrl]) {
            game.exec(food, { ...ctx, ctrl: playerIndex });
          }
        }),
      ),
    );
    if (level < 2) {
      return;
    }
    trig(cardDef, 'leaves', scripted(rest(row(cardDef, 'put into a graveyard'))), {
      when: (game: G, self: any, event: any) =>
        event.to === 'graveyard' && event.perm.ctrl !== self.ctrl && game.hasType(event.perm, 'artifact'),
    });
    if (level < 3) {
      return;
    }
    // An opponent is attacked when a creature attacks the player and not one of their planeswalkers.
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(row(cardDef, 'are attacked')),
        [battlefield('attacking creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const size = game.players[ctx.ctrl].hand.length;
          if (permanent) {
            eot(permanent, { p: size, t: size });
          }
        }),
      ),
      {
        when: (game: G, self: any, event: any) =>
          event.player === self.ctrl && !!game.combat?.attackers.some((attack: any) => !attack.target),
      },
    );
  });

  // ------------------------------------------------------------------ fourth pass: Sagas

  defineCard('The Cloning of Shredder', cardDef => {
    const first = chapter(cardDef, 'I');
    trig(
      cardDef,
      'chapter',
      makeMode(
        first,
        [graveyardTarget('a creature card in your graveyard', creatureCard)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.event(`${card.name} is exiled.`);
          const saga = ctx.ev.perm;
          saga.held = [...(saga.held ?? []), card];
          mutantCopy(game, card.name, ctx.ctrl);
        }),
      ),
      { chapters: [1] },
    );
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'II, III'),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Choose a card exiled with this Saga to create a token copy of.',
            stillExiled(game, ctx.ev.perm.held),
            1,
            1,
            ([card]: any[]) => card && mutantCopy(game, card.name, ctx.ctrl),
          ),
        ),
      ),
      { chapters: [2, 3] },
    );
  });
  defineCard('The Last Ronin', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapter(cardDef, 'I'),
        [],
        fn(game => game.destroyAll(game.battlefield.filter((other: any) => game.isCreature(other)))),
      ),
      { chapters: [1] },
    );
    const [mill, raise] = sentences(chapter(cardDef, 'II'));
    const depth = NUMBER[mill.match(/Mill (\w+)/)![1]];
    trig(
      cardDef,
      'chapter',
      makeMode(
        mill,
        [],
        fn((game, ctx) => {
          // "When you do" asks for all of them to have been milled.
          const whole = game.players[ctx.ctrl].library.length >= depth;
          game.exec({ op: 'mill', n: depth }, ctx);
          if (whole) {
            reflex(game, ctx, scripted(tail(raise, 'When you do, ')));
          }
        }),
      ),
      { chapters: [2] },
    );
    const third = chapter(cardDef, 'III');
    const [grow, gain] = sentences(rest(third));
    const count = NUMBER[grow.match(/put (\w+) /)![1]];
    const kws = tail(gain, 'gains ')
      .replace(/ until end of turn\.$/, '')
      .split(/, (?:and )?/);
    trig(
      cardDef,
      'chapter',
      makeMode(
        third,
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'attacks',
            test: (event: any) => event.perm.ctrl === ctx.ctrl && game.combat?.attackers.length === 1,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: rest(third),
            fn: (event: any) => {
              if (!game.here(event.perm)) {
                return;
              }
              game.putCounters(event.perm, '+1/+1', count);
              eot(event.perm, { kws });
            },
          }),
        ),
      ),
      { chapters: [3] },
    );
  });

  // ------------------------------------------------------------------ fourth pass: creatures

  defineCard('Leonardo, Sewer Samurai', cardDef => {
    sneaky(cardDef);
    const most = firstNumber(row(cardDef, 'from your graveyard'));
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      if (game.active !== playerIndex) {
        return [];
      }
      return graveyard
        .filter((card: any) => creatureCard(def(card.name)) && Math.min(...cardPT(game, card)) <= most)
        .map((card: any) => ({ c: card, zone: graveyard, finality: true, spellOnly: true }));
    };
  });
  defineCard('Donatello, Mutant Mechanic', cardDef => {
    const line = row(cardDef, /^\{T\}: /);
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(tail(line, ': '), [battlefield('artifact you control')], upgrade(line)),
      { sorcery: true },
    );
    const second = row(cardDef, 'put into a graveyard');
    trig(
      cardDef,
      'leaves',
      makeMode(
        tail(second, 'on it, '),
        [
          pickOf(
            'an artifact or creature you control',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && (game.hasType(permanent, 'artifact') || game.isCreature(permanent)),
            true,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters)) {
            game.putCounters(permanent, kind, n);
          }
        }),
      ),
      {
        when: (game: G, self: any, event: any) =>
          event.to === 'graveyard' &&
          event.perm.ctrl === self.ctrl &&
          game.hasType(event.perm, 'artifact') &&
          hasCounter(event.perm),
      },
    );
  });
  defineCard('Fugitive Droid', cardDef => {
    // Nothing in the engine counts the artifacts that entered this turn. This card's own arrival is one, and while
    // it is on the battlefield it sees every other, so the count is kept in the turn statistics from there.
    const seen = (game: G, permanent: any) => {
      if (game.hasType(permanent, 'artifact')) {
        game.bump(permanent.ctrl, 'artifactEntered');
      }
    };
    hooks(cardDef).entering = seen;
    hooks(cardDef).enters = (game, _source, permanent) => seen(game, permanent);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && game.players[source.ctrl].stats.artifactEntered > 0 && { kws: ["can't be blocked"] },
    );
    const line = row(cardDef, 'Counter');
    const aimed: TargetSpec = {
      zone: 'stack',
      desc: 'a spell that targets an artifact or creature you control',
      pick: (game, ctrl) =>
        game.stack
          .filter(
            (item: any) =>
              item.kind === 'spell' &&
              item.targets.some((id: string | null) => {
                const permanent = game.perm(id);
                return permanent?.ctrl === ctrl && (game.hasType(permanent, 'artifact') || game.isCreature(permanent));
              }),
          )
          .map((item: any) => item.id),
    };
    ability(
      cardDef,
      line,
      { mana: manaOf(line), sac: true },
      makeMode(tail(line, ': '), [aimed], { op: 'counter', t: 0 }),
    );
  });
  defineCard('Rat King, Verminister', cardDef => {
    vanishing(cardDef);
    const line = row(cardDef, 'Sacrifice');
    const count = NUMBER[line.match(/Sacrifice (\w+) Rats/)![1]];
    const rats = (game: G, playerIndex: number) =>
      mine(game, playerIndex, permanent => sub(game, permanent, 'Rat') && game.canSacrifice(permanent));
    ability(
      cardDef,
      line,
      {
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => rats(game, playerIndex).length >= count,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickPerms(
              playerIndex,
              `Choose ${count} Rats to sacrifice.`,
              rats(game, playerIndex),
              count,
              count,
              (chosen: any[]) => {
                game.leaveAll(chosen.map(rat => ({ perm: rat, to: 'graveyard' })));
                next();
              },
            ),
        },
      },
      makeMode(
        tail(line, ': '),
        [graveyardTarget('a creature card in your graveyard', creatureCard)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          const all = game.players[ctx.ctrl].graveyard.filter(
            (other: any) => other === card || other.name === card.name,
          );
          game.enterAll(all.map((each: any) => ({ card: each, ctrl: ctx.ctrl, tapped: true })));
        }),
      ),
    );
  });
  defineCard('Raphael, Most Attitude', cardDef => {
    // His attack ability lets one card exiled with him be played for each time it resolved this turn. Every such
    // card is given the permission, and the engine takes a card's permission away as the card is played, so the
    // permissions that are gone say how many of the plays are used up.
    const open = (game: G, self: any) =>
      self.mayPlay?.turn === game.turn &&
      self.mayPlay.given.filter(([id, grant]: [string, any]) => game.grants.get(id) !== grant).length <
        self.mayPlay.plays;
    const allow = (game: G, self: any, card: any) => {
      const grant = {
        zone: 'exile',
        until: game.turn,
        get by() {
          return open(game, self) ? self.mayPlay.by : -1;
        },
      };
      game.grant(card, grant);
      self.mayPlay.given.push([card.id, grant]);
    };
    alliance(
      cardDef,
      makeMode(
        rest(row(cardDef, 'Alliance')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          if (!player.library.length) {
            return;
          }
          game.may(ctx.ctrl, 'Exile the top card of your library?', () => {
            const card = player.library.shift();
            if (!card) {
              return;
            }
            player.exile.push(card);
            game.event(`${player.name} exiles ${card.name} from the top of their library.`);
            const self = game.perm(ctx.source);
            if (!self) {
              return;
            }
            self.held = [...(self.held ?? []), card];
            if (self.mayPlay?.turn === game.turn) {
              allow(game, self, card);
            }
          });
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
          const self = ctx.ev.perm;
          if (self.mayPlay?.turn === game.turn) {
            self.mayPlay.plays += 1;
          } else {
            self.mayPlay = { turn: game.turn, by: ctx.ctrl, plays: 1, given: [] };
          }
          const given = self.mayPlay.given.map(([id]: [string]) => id);
          for (const card of stillExiled(game, self.held)) {
            if (!given.includes(card.id)) {
              allow(game, self, card);
            }
          }
        }),
      ),
    );
    // A card that is cast is a new object from then on, and no longer one of the cards exiled with him.
    trig(cardDef, 'cast', [], {
      when: (_game: G, self: any, event: any) => {
        if (self.held) {
          self.held = self.held.filter((card: any) => card !== event.item.card);
        }
        return false;
      },
    });
  });
  defineCard('Leatherhead, Swamp Stalker', cardDef => {
    const counter = row(cardDef, 'enters with').match(/an? (\w+) counter/)![1];
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, counter, 1);
    const [remove, destroy] = sentences(rest(row(cardDef, 'combat damage')));
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        remove,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const kinds = self ? Object.keys(self.counters).filter(kind => self.counters[kind] > 0) : [];
          const damaged: number = ctx.ev.player;
          game.choose(
            ctx.ctrl,
            `You may remove a counter from ${ctx.name.replace(/ trigger$/, '')}.`,
            kinds.map(kind => ({ id: kind, label: `Remove a ${kind} counter` })),
            0,
            1,
            ([kind]: string[]) => {
              if (!kind || !game.here(self) || !(self.counters[kind] > 0)) {
                return;
              }
              self.counters[kind] -= 1;
              game.event(`${game.label(self)} loses a ${kind} counter.`);
              reflex(
                game,
                ctx,
                makeMode(
                  tail(destroy, 'When you do, '),
                  [
                    pickOf(
                      'an artifact or enchantment that player controls',
                      (state, permanent) =>
                        permanent.ctrl === damaged &&
                        (state.hasType(permanent, 'artifact') || state.hasType(permanent, 'enchantment')),
                    ),
                  ],
                  { op: 'destroy', t: 0 },
                ),
              );
            },
          );
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Mutagen Man, Living Ooze', cardDef => {
    const less = firstNumber(row(cardDef, 'less to activate'));
    CHEAPER.set(cardDef.name, (game, source, permanent) =>
      permanent.token && permanent.ctrl === source.ctrl && game.hasType(permanent, 'artifact') ? less : 0,
    );
    // X is what was chosen as he was cast, and nothing if he was not cast.
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row(cardDef, 'enters')),
        [],
        mutagen((_game, ctx) => ctx.ev.perm.cast?.x ?? 0),
      ),
    );
  });
  defineCard('Krang & Shredder', cardDef => {
    entersOrAttacks(
      cardDef,
      makeMode(
        rest(row(cardDef, 'enter or attack')),
        [],
        fn((game, ctx) => {
          const player = game.players[1 - ctx.ctrl];
          const cards: any[] = [];
          while (player.library.length) {
            cards.push(player.library.shift());
            if (!isLand(def(cards.at(-1).name))) {
              break;
            }
          }
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          const self = ctx.ev.perm;
          self.held = [...(self.held ?? []), ...cards];
        }),
      ),
    );
    vanishing(
      cardDef,
      makeMode(
        tail(row(cardDef, 'Disappear'), 'this turn, '),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may cast one of these cards without paying its mana cost.',
            stillExiled(game, game.perm(ctx.source)?.held).filter((card: any) => {
              const found = def(card.name);
              return found.supported && !isLand(found);
            }),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.castFree(ctx.ctrl, card);
              }
            },
          ),
        ),
      ),
    );
    // A card that is cast is a new object from then on, and no longer one of the cards exiled with them.
    trig(cardDef, 'cast', [], {
      when: (_game: G, self: any, event: any) => {
        if (self.held) {
          self.held = self.held.filter((card: any) => card !== event.item.card);
        }
        return false;
      },
    });
  });
  defineCard('Mikey & Don, Party Planners', cardDef => {
    flag(cardDef, 'lookTop');
    const kinds = row(cardDef, 'from the top of your library')
      .match(/cast (.+?) spells/)![1]
      .split(/, (?:or )?/);
    const fits = (found: CardDef) => kinds.some(kind => found.subtypes.includes(kind));
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { library } = game.players[playerIndex];
      const top = library[0] && def(library[0].name);
      if (!top) {
        return [];
      }
      if (isLand(top)) {
        return [{ c: library[0], zone: library, landOnly: true }];
      }
      return fits(top) ? [{ c: library[0], zone: library, spellOnly: true }] : [];
    };
    // A creature spell cast this way is marked as it is cast, so the counter does not depend on these two staying.
    // This listens to every spell cast and never triggers.
    withCastCounters(cardDef);
    trig(cardDef, 'cast', [], {
      when: (game: G, self: any, event: any) => {
        if (event.player === self.ctrl && event.item.from === 'library' && creatureCard(event.d) && fits(event.d)) {
          castWithCounters(game, event.item, { '+1/+1': 1 });
        }
        return false;
      },
    });
  });
  defineCard('Pizza Face, Gastromancer', cardDef => {
    const line = tail(row(cardDef, 'Disappear'), 'this turn, ');
    const other = battlefield('another artifact or creature', { optional: true });
    vanishing(cardDef, makeMode(line, [other], upgrade(line)));
  });

  // ------------------------------------------------------------------ fourth pass: artifacts and lands

  defineCard("Shredder's Armor", cardDef => {
    const attach = (text: string) => makeMode(text, [battlefield('creature you control')], { op: 'attach', t: 0 });
    trig(cardDef, 'etb', attach(rest(row(cardDef, 'enters'))));
    const line = row(cardDef, /^Equip—/);
    ability(
      cardDef,
      line,
      {
        extra: sacOne(
          'another nonland permanent',
          (game, other, permanent) => other !== permanent && !game.hasType(other, 'land'),
        ),
      },
      attach(line),
      { sorcery: true, once: true, kind: 'equip' },
    );
  });
  defineCard('Novel Nunchaku', cardDef => {
    const [attach, fight] = sentences(rest(row(cardDef, 'enters')));
    const foe = pickOf(
      'a creature an opponent controls',
      (game, permanent, ctrl) => permanent.ctrl !== ctrl && game.isCreature(permanent),
      true,
    );
    // The fight is an ability of its own that triggers once the Equipment has been attached, so what it fights is
    // chosen then.
    const brawl = makeMode(
      tail(fight, 'When you do, '),
      [foe],
      fn((game, ctx) => {
        const wearer = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
        const other = game.perm(ctx.targets[0]);
        if (!wearer || !other) {
          return;
        }
        const [dealt, taken] = [game.power(wearer), game.power(other)];
        hit(game, wearer, other, dealt);
        hit(game, other, wearer, taken);
      }),
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        attach,
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const gear = game.perm(ctx.source);
          const wearer = game.perm(ctx.targets[0]);
          if (!gear || !wearer) {
            return;
          }
          game.attach(gear, wearer, true);
          game.event(`${game.label(gear)} is attached to ${game.label(wearer)}.`);
          reflex(game, ctx, brawl);
        }),
      ),
    );
  });
  defineCard('Everything Pizza', cardDef => {
    const line = row(cardDef, 'Sacrifice');
    const [gain, discard, damage, grow] = sentences(tail(line, ': '));
    const [hurt, pump] = [scripted(damage), scripted(grow)];
    const shifted = (mode: Mode, offset: number) =>
      mode.effects.map(effect => (typeof effect.t === 'number' ? { ...effect, t: effect.t + offset } : effect));
    ability(
      cardDef,
      line,
      { mana: manaOf(line), tap: true, sac: true },
      makeMode(
        tail(line, ': '),
        [{ zone: 'player' }, ...hurt.targets, ...pump.targets],
        { op: 'life', n: firstNumber(gain), t: 0 },
        { op: 'draw', n: 1, t: 0 },
        ...effectsOf(discard.replace(/^Each of your opponents/, 'each opponent')),
        ...shifted(hurt, 1),
        ...shifted(pump, 2),
      ),
    );
  });
  defineCard('Northampton Farm', cardDef => {
    const away = row(cardDef, 'Exile target');
    ability(
      cardDef,
      away,
      { mana: manaOf(away), tap: true },
      makeMode(
        tail(away, ': '),
        [
          pickOf(
            'a creature you own',
            (game, permanent, ctrl) => game.isCreature(permanent) && permanent.card.owner === ctrl,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const farm = game.perm(ctx.source);
          if (!permanent) {
            return;
          }
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          // A reference, so a card that leaves exile and is exiled again is no longer one exiled with the land.
          const ref = !token && game.ref(card);
          if (farm && ref && ref.zone === 'exile') {
            farm.held = [...(farm.held ?? []), ref];
          }
        }),
      ),
    );
    // The land is sacrificed as a cost, so the cards exiled with it are noted while the cost is paid.
    const back = row(cardDef, 'Return a creature card');
    ability(
      cardDef,
      back,
      {
        mana: manaOf(back),
        tap: true,
        sac: true,
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            Object.assign(paid, { held: permanent.held ?? [] });
            next();
          },
        },
      },
      makeMode(
        tail(back, ': '),
        [],
        fn((game, ctx) => {
          const cards = (ctx.paid?.held ?? []).filter((ref: any) => game.same(ref)).map((ref: any) => ref.card);
          game.pickCards(
            ctx.ctrl,
            'Choose a creature card exiled with the land to return to the battlefield under your control.',
            cards.filter((card: any) => creatureCard(def(card.name))),
            1,
            1,
            ([chosen]: any[]) => {
              if (chosen && game.take(chosen)) {
                game.enter(chosen, ctx.ctrl);
              }
              for (const card of cards) {
                if (card !== chosen) {
                  game.move(card, 'hand');
                }
              }
            },
          );
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ fifth pass

  defineCard('Mondo Gecko', cardDef => {
    const COLORS: Record<string, string> = { white: 'W', blue: 'U', black: 'B', red: 'R', green: 'G' };
    const line = row(cardDef, 'Discard a card');
    ability(
      cardDef,
      line,
      { mana: manaOf(line), extra: discardCost(1) },
      makeMode(
        tail(line, ': '),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose a color.',
            Object.keys(COLORS).map(word => ({ id: word, label: word })),
            1,
            1,
            ([word]: string[]) => {
              const permanent = game.perm(ctx.source);
              if (!permanent) {
                return;
              }
              eot(permanent, { colors: [COLORS[word]], kws: [`hexproof from ${word}`] });
              game.event(`${game.label(permanent)} becomes ${word} and gains hexproof from ${word}.`);
            },
          ),
        ),
      ),
    );
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(row(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          const colors = new Set(
            mine(game, ctx.ctrl).flatMap((permanent: any) =>
              game.colorsOf(permanent).filter((color: string) => 'WUBRG'.includes(color)),
            ),
          );
          game.draw(ctx.ctrl, colors.size);
        }),
      ),
      { when: itself },
    );
  });

  // ------------------------------------------------------------------ sixth pass

  const WUBRG = ['W', 'U', 'B', 'R', 'G'];
  // "Up to n target creatures": optional slots, none of which may share a target.
  const upTo = (n: number) => anyNumber(battlefield('creature'), n);
  const onEach = (n: number, effect: Effect): Effect[] =>
    Array.from({ length: n }, (_, slot) => ({ ...effect, t: slot }));
  const blanked = (game: G, permanent: any) => game.blanked(permanent);
  // Removes n counters of a kind from the permanent whose ability this is, as a cost.
  const removeCounters = (kind: string, n: number) => ({
    can: (_game: G, permanent: any) => (permanent.counters[kind] ?? 0) >= n,
    pay: (_game: G, permanent: any, _playerIndex: number, _paid: any, next: () => void) => {
      permanent.counters[kind] -= n;
      next();
    },
  });
  // A static ability of an Aura or Equipment that applies to the permanent it is attached to.
  const onHost = (cardDef: CardDef, give: (game: G, source: any, permanent: any) => any) =>
    boost(cardDef, (game, source, permanent) => permanent.id === source.attached && give(game, source, permanent));

  defineCard('Agent Bishop, Man in Black', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(row(cardDef, 'beginning of combat')),
        upTo(2),
        ...onEach(2, { op: 'counters', n: 1, kind: '+1/+1' }),
      ),
    ),
  );
  defineCard('Armaggon, Future Shark', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), upTo(3), { op: 'destroy', ts: [0, 1, 2] })),
  );
  defineCard("April O'Neil, Kunoichi Trainee", cardDef => {
    trig(cardDef, 'etb', makeMode(rest(row(cardDef, 'enters')), [], scryFx(firstNumber(row(cardDef, 'scry')))));
    const line = row(cardDef, "can't be blocked");
    const most = firstNumber(line);
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) >= most ? line : null;
  });
  defineCard('Prehistoric Pet', cardDef => {
    const line = row(cardDef, "can't be blocked");
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) > game.power(source) ? line : null;
    const bounce = row(cardDef, 'Return');
    ability(cardDef, bounce, { mana: manaOf(bounce), tap: true }, scripted(sentences(tail(bounce, ': '))[0]), {
      only: (game, permanent) => (game.active === permanent.ctrl ? null : 'Activate only during your turn.'),
    });
  });
  defineCard('Lita, Little Orphan Amphibian', cardDef => {
    const [grow, food, look] = clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('•'))
      .map(line => line.slice(2));
    const modes = [scripted(grow), scripted(food), makeMode(look, [], scryFx(firstNumber(look)))];
    trig(
      cardDef,
      'creatureEnters',
      modes.map((mode, i) => ({ ...mode, ...notChosen(`lita${i}`, true) })),
      { when: another },
    );
  });
  // The ability Quintessential Katana gives the creature it equips, as a card of its own that the creature borrows
  // (see the abilitiesOf hook), so that the creature is its source and controls it. "Deals combat damage" is once
  // for each combat damage step, so it answers only the first damage event the creature deals in that step.
  const firstHit = new WeakMap<object, { batch: number; event: any }>();
  defineCard('Quintessential Katana', cardDef => {
    const line = row(cardDef, 'Equipped creature');
    const quoted = line.match(/"([^"]+)"/)![1];
    const granted = namedToken(`${cardDef.name} (granted ability)`, { text: quoted });
    TOKENS[granted].triggers.push({
      on: 'damage',
      when: (game, self, event) => {
        if (event.src !== self || !event.combat || blanked(game, self)) {
          return false;
        }
        const seen = firstHit.get(self);
        if (seen?.batch !== event.batch) {
          firstHit.set(self, { batch: event.batch, event });
        }
        return firstHit.get(self)!.event === event;
      },
      modes: [
        makeMode(rest(quoted), [], { op: 'untap', t: 'self' }, { op: 'life', n: +quoted.match(/gain (\d+)/)![1] }),
      ],
    });
    const [power, toughness] = line
      .match(/\+(\d+)\/\+(\d+)/)!
      .slice(1)
      .map(Number);
    onHost(cardDef, () => ({ p: power, t: toughness }));
    hooks(cardDef).abilitiesOf = (_game, source, permanent) =>
      permanent.id === source.attached ? { names: [granted], triggered: true } : undefined;
    trig(
      cardDef,
      'enters',
      makeMode(
        rest(row(cardDef, 'Ninja you control enters')),
        [],
        fn((game, ctx) => {
          const ninja = ctx.ev.perm;
          game.may(ctx.ctrl, `Attach ${cardDef.name} to ${game.label(ninja)}?`, () => {
            const self = game.perm(ctx.source);
            if (!self || !game.here(ninja) || !game.isCreature(ninja)) {
              return;
            }
            game.attach(self, ninja, true);
            game.event(`${game.label(self)} is attached to ${game.label(ninja)}.`);
          });
        }),
      ),
      { when: (game: G, self: any, event: any) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Ninja') },
    );
  });
  defineCard('Uneasy Alliance', cardDef => {
    onHost(cardDef, () => ({ kws: ["can't attack or block"] }));
    const line = row(cardDef, 'Sacrifice');
    const [exile, token] = sentences(tail(line, ': '));
    ability(
      cardDef,
      line,
      {
        mana: manaOf(line),
        sac: true,
        // The Aura is gone by the time this resolves, so the creature it enchanted is remembered as it is paid for.
        extra: {
          can: () => true,
          pay: (_game, permanent, _playerIndex, paid, next) => {
            paid.enchanted = permanent.attached;
            next();
          },
        },
      },
      makeMode(
        `${exile} ${token}`,
        [],
        fn((game, ctx) => {
          const host = game.perm(ctx.paid?.enchanted);
          if (host) {
            game.leave(host, 'exile');
          }
        }),
        ...scripted(token.replace(/^You create/, 'Create')).effects,
      ),
      { sorcery: true },
    );
  });
  defineCard("April O'Neil, Hacktivist", cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(row(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          const kinds = new Set(
            game.turnLog.cast
              .filter((record: any) => record.player === ctx.ctrl)
              .flatMap((record: any) => record.types.filter((type: string) => type === type.toLowerCase())),
          );
          if (kinds.size) {
            game.draw(ctx.ctrl, kinds.size);
          }
        }),
      ),
    ),
  );
  // The subtypes that are not creature types, which a creature keeps when it loses its creature types: those printed
  // on a loaded card or token that is neither a creature nor kindred, since no other card has a creature type
  // (CR 205.3d). It is worked out once for each game, after the sets it uses are loaded.
  const notCreatureTypes = new WeakMap<object, Set<string>>();
  const keptSubtypes = (game: G) => {
    let kept = notCreatureTypes.get(game);
    if (!kept) {
      kept = new Set(
        [...Object.values(CARDS), ...Object.values(TOKENS)]
          .filter(other => other.typeLine && !/Creature|Kindred|Tribal/.test(other.typeLine))
          .flatMap(other => other.subtypes),
      );
      notCreatureTypes.set(game, kept);
    }
    return kept;
  };
  defineCard('Retro-Mutation', cardDef => {
    const line = row(cardDef, 'Enchanted creature');
    const [power, toughness] = line
      .match(/(\d+)\/(\d+)/)!
      .slice(1)
      .map(Number);
    hooks(cardDef).types = (game, source, permanent) =>
      permanent.id === source.attached && {
        subs: [...game.subtypes(permanent).filter((kind: string) => keptSubtypes(game).has(kind)), 'Turtle'],
        base: [power, toughness] as [number, number],
      };
    onHost(cardDef, () => ({ kws: ["can't attack"] }));
    // The creature loses its abilities from the moment the Aura enters attached to it.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (host) {
        blankWhile(host, source);
      }
    };
  });
  defineCard('Casey Jones, Vigilante', cardDef => {
    const line = rest(row(cardDef, 'enters'));
    const [draw, later] = sentences(line);
    const discard = makeMode(
      later,
      [],
      fn((game, ctx) => {
        const n = NUMBER[later.match(/discard (\w+)/)![1]];
        const cards = game.shuffle([...game.players[ctx.ctrl].hand]).slice(0, n);
        game.event(`${game.pname(ctx.ctrl)} discards ${names(cards)} at random.`);
        game.discardCards(ctx.ctrl, cards, ctx.ctrl);
      }),
    );
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        ...scripted(draw).effects,
        fn((game, ctx) => {
          // A delayed trigger for this player's next upkeep only, which is spent once it triggers.
          let done = false;
          game.whenever(ctx.ctrl, cardDef.name, 'upkeep', [discard], {
            until: Number.POSITIVE_INFINITY,
            test: (event: any) => {
              if (done || event.player !== ctx.ctrl) {
                return false;
              }
              done = true;
              return true;
            },
          });
        }),
      ),
    );
  });
  // Enrage triggers once for damage dealt at the same time, as all the combat damage of one step is, and "that much"
  // is the total. The first event of a batch triggers and keeps the tally that the later ones of the batch add to.
  const enraged = new WeakMap<object, { batch: number; n: number }>();
  defineCard('Raphael, Ninja Destroyer', cardDef =>
    trig(
      cardDef,
      'damaged',
      makeMode(
        rest(row(cardDef, 'Enrage')),
        [],
        fn((game, ctx) => {
          const n = enraged.get(ctx.ev)?.n ?? (ctx.ev.n as number);
          if (n > 0) {
            game.exec({ op: 'mana', out: Array.from({ length: n }, () => ['R']), keep: true }, ctx);
          }
        }),
      ),
      {
        when: (_game: G, self: any, event: any) => {
          if (event.perm !== self) {
            return false;
          }
          if (event.batch === undefined) {
            return true;
          }
          if (self.used.enraged?.batch === event.batch) {
            self.used.enraged.n += event.n;
            return false;
          }
          self.used.enraged = { batch: event.batch, n: event.n };
          enraged.set(event, self.used.enraged);
          return true;
        },
      },
    ),
  );
  defineCard('Groundchuck & Dirtbag', cardDef => {
    hooks(cardDef).manaMade = (game, source, event) =>
      event.player === source.ctrl && game.hasType(event.perm, 'land') ? [['G']] : undefined;
  });
  defineCard('Michelangelo, Mutant BFF', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        hasCounter(permanent) && { kws: ["can't be blocked by more than one creature"] },
    );
    entersOrAttacks(cardDef, withMutagen(rest(row(cardDef, 'enters or attacks'))));
  });
  defineCard('Mona Lisa, Science Geek', cardDef => {
    const line = row(cardDef, 'Add X');
    // One mode for each colour, since the X mana are all of the one colour chosen.
    const modes = WUBRG.map(color => ({
      ...makeMode(
        line,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const n = self ? Math.max(0, game.power(self)) : 0;
          if (n) {
            game.exec({ op: 'mana', out: Array.from({ length: n }, () => [color]) }, ctx);
          }
        }),
      ),
      name: color,
    }));
    ability(cardDef, line, { tap: true }, modes, { mana: true });
  });
  defineCard('Rocksteady, Crash Courser', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        (permanent === source ||
          (permanent.ctrl === source.ctrl && game.isCreature(permanent) && sub(game, permanent, 'Boar'))) && {
          kws: ["can't be blocked by more than one creature"],
        },
    ),
  );
  defineCard('Don & Raph, Hard Science', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(row(cardDef, 'attack')),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const noncreature = () =>
            game.turnLog.cast.filter((record: any) => record.player === me && !record.types.includes('creature'))
              .length;
          const before = noncreature();
          const { turn } = game;
          // Affinity for artifacts on the next noncreature spell: the rule ends once that spell has been cast.
          game.addRule(
            me,
            cardDef.name,
            {
              h: {
                tax: (inner: G, _source: any, playerIndex: number, spellDef: CardDef) =>
                  playerIndex === me && !spellDef.types.includes('creature') ? -artifactsOf(inner, me).length : 0,
              },
            },
            (inner: G) => inner.turn !== turn || noncreature() > before,
          );
        }),
      ),
    ),
  );
  defineCard('Mikey & Leo, Chaos & Order', cardDef => {
    const line = rest(row(cardDef, 'Whenever'));
    trig(cardDef, 'countersPut', makeMode(line, [], ...scripted(sentences(line)[0]).effects), {
      once: true,
      when: (game: G, self: any, event: any) =>
        event.n > 0 && event.by === self.ctrl && event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    });
  });
  defineCard('Mouser Mark III', cardDef => {
    const line = row(cardDef, "can't attack");
    hooks(cardDef).attack = (game, source, attacker) =>
      attacker === source && !artifactsOf(game, source.ctrl).some((other: any) => other !== source) ? line : null;
  });
  defineCard('Raph & Leo, Sibling Rivals', cardDef => {
    const line = rest(row(cardDef, 'attack'));
    const first = (game: G) => game.turnLog.combats === 1;
    const attacker: TargetSpec = { zone: 'bf', filter: { types: ['creature'], attacking: true }, group: 'untap' };
    trig(
      cardDef,
      'attacks',
      makeMode(
        line,
        [attacker, { ...attacker, optional: true }],
        fn((game, ctx) => {
          if (!first(game)) {
            return;
          }
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              game.untap(permanent);
            }
          }
          game.addSteps([...COMBAT_STEPS]);
        }),
      ),
      { when: (game: G, self: any, event: any) => event.perm === self && first(game) },
    );
  });
  defineCard('Tokka & Rahzar, Terrible Twos', cardDef => {
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'casts a spell')),
        [],
        fn((game, ctx) => game.damagePlayer(ctx.ev.player, 3, ctx.kws, ctx.ctrl, game.perm(ctx.source) ?? cardDef)),
      ),
      {
        when: (_game: G, _self: any, event: any) => manaSpent(event.item.spent) < spellMv(event.item, event.d),
      },
    );
  });
  defineCard('Technodrome', cardDef => {
    const line = row(cardDef, "can't attack or block");
    const least = firstNumber(line);
    const weak = (game: G, source: any) => game.power(source) < least;
    hooks(cardDef).attack = (game, source, attacker) => (attacker === source && weak(game, source) ? line : null);
    hooks(cardDef).block = (game, source, _attacker, blocker) =>
      blocker === source && weak(game, source) ? line : null;
  });
  defineCard('Turtle Van', cardDef => {
    withCrew(cardDef, firstNumber(row(cardDef, 'Crew')));
    const line = rest(row(cardDef, 'attacks'));
    const crewer: TargetSpec = {
      zone: 'bf',
      desc: 'a creature that crewed it this turn',
      // The creatures that crewed it among those this ability could target, so hexproof and protection count.
      pick: (game, ctrl, source) => {
        const van = game.perm(source);
        const legal = game.candidates({ zone: 'bf', filter: { types: ['creature'] } }, ctrl, source);
        return (van ? crewedBy(game, van) : []).filter((id: string) => legal.includes(id));
      },
    };
    trig(
      cardDef,
      'attacks',
      makeMode(
        line,
        [crewer],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
          if (sub(game, permanent, 'Mutant', 'Ninja', 'Turtle')) {
            game.putCounters(permanent, '+1/+1', permanent.counters['+1/+1'] ?? 0, false, ctx.ctrl);
          }
        }),
      ),
      { when: itself },
    );
  });
  defineCard('Weather Maker', cardDef => {
    const removed = (line: string) => removeCounters('charge', NUMBER[line.match(/Remove (\w+)/)![1]]);
    const colorless = row(cardDef, 'Add {C}');
    ability(cardDef, colorless, { tap: true, extra: removed(colorless) }, scripted(tail(colorless, ': ')), {
      mana: true,
    });
    const damage = row(cardDef, 'damage');
    ability(cardDef, damage, { tap: true, extra: removed(damage) }, scripted(tail(damage, ': ').replace(/^It /, '~ ')));
  });
  defineCard('Purple Dragon Punks', cardDef => {
    cardDef.mana.push({
      colors: ['R'],
      only: tags => tags.includes('ability') || (tags.includes('spell') && tags.includes('artifact')),
    });
  });
  defineCard('Turtle Lair', cardDef => {
    const types = ['Ninja', 'Turtle'];
    oneColorMana(
      cardDef,
      row(cardDef, 'any color'),
      () => 1,
      tags => tags.includes('spell') && types.some(type => tags.includes(type)),
    );
    const line = row(cardDef, "can't be blocked");
    ability(
      cardDef,
      line,
      { mana: parseCost(line.slice(0, line.indexOf(','))), tap: true },
      makeMode(
        rest(line),
        [pickOf('Ninja or Turtle', (game, permanent) => sub(game, permanent, ...types))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            eot(permanent, { kws: ["can't be blocked"] });
          }
        }),
      ),
    );
  });
}

export const tmt: SetPlugin = {
  code: 'tmt',
  name: 'Teenage Mutant Ninja Turtles',
  requires: ['standard'],
  data: false,
  mechanics: [sneak, disappear, crew, keywordCounters, cheaperAbilities, castCounters],
  cards: finishCards,
};
