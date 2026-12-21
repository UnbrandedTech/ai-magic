// The hand-written cards of this set and the plugin that describes it. See kit.ts for the shared pieces.

import type { CardDef, Effect, Mode, TargetSpec } from '../cards.ts';
import { def, parseCost, stackMv, tokenName } from '../cards.ts';
import { CANT_SACRIFICE, COMBAT_STEPS } from '../engine/types.ts';
import { GRANTED, grantedAbilities } from '../mechanics/grantedAbilities.ts';
import { harmonize as harmonizeMechanic } from '../mechanics/harmonize.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { omen } from '../mechanics/omen.ts';
import { suspend, suspendCard, usesSuspend } from '../mechanics/suspend.ts';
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
  divided,
  eot,
  flag,
  fn,
  type G,
  hasCounter,
  hooks,
  isLand,
  isPermanent,
  lifeX,
  makeMode,
  mine,
  moreTokens,
  namedToken,
  names,
  scripted,
  search,
  spell,
  tapN,
  targetPerms,
  trig,
  untilStep,
  xSlots,
  yours,
  zoneAb,
} from './kit.ts';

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
    if (found === undefined) throw new Error(`hand-written card: ${cardDef.name} has no line with "${has}"`);
    return found;
  };
  // What a triggered ability does: its line without the condition in front of the first comma.
  const rest = (row: string) => row.slice(row.indexOf(', ') + 2);
  // The options of a "choose one —" card, without their bullets.
  const bullets = (cardDef: CardDef) =>
    tidy(cardDef)
      .split('\n')
      .filter(row => row.startsWith('•'))
      .map(row => row.slice(1).trim());
  // One sentence of a line, found by a few of its words.
  const sentence = (row: string, has: string) => {
    const found = row.match(/[^.]+\./g)?.find(part => part.includes(has));
    if (!found) throw new Error(`hand-written card: no sentence with "${has}" in "${row}"`);
    return found.trim();
  };

  // ------------------------------------------------------------------ questions about the game

  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const isDragon = (game: G, permanent: any) => sub(game, permanent, 'Dragon');
  // Whether a card has a creature type, which a creature card with changeling has whatever is printed on it.
  const cardSub = (cardDef: CardDef, type: string) =>
    cardDef.subtypes.includes(type) || (cardDef.types.includes('creature') && cardDef.keywords.includes('changeling'));
  const dragonCard = (cardDef: CardDef) => cardSub(cardDef, 'Dragon');
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  const basicLand = (cardDef: CardDef) => cardDef.basic && isLand(cardDef);
  const spellsCast = (game: G, me: number): number => game.players[me].stats.spells ?? 0;
  const attackers = (game: G, me?: number): any[] =>
    (game.combat?.attackers ?? [])
      .map((attack: any) => game.perm(attack.id))
      .filter((permanent: any) => permanent && (me === undefined || permanent.ctrl === me));
  const attacking = (game: G, permanent: any) => attackers(game).includes(permanent);
  const countered = (game: G, me: number) => creatures(game, me).some(hasCounter);
  // Whether this player may target the permanent, for target lists a card builds itself.
  const canTarget = (game: G, ctrl: number, permanent: any) =>
    permanent.ctrl === ctrl || !game.kws(permanent).has('hexproof');
  const pickOf = (
    desc: string,
    test: (game: G, permanent: any, ctrl: number, source?: string) => boolean,
    optional = false,
  ) =>
    ({
      zone: 'bf',
      desc,
      optional,
      pick: (game: G, ctrl: number, source?: string) =>
        game.battlefield
          .filter((permanent: any) => test(game, permanent, ctrl, source) && canTarget(game, ctrl, permanent))
          .map((permanent: any) => permanent.id),
    }) as TargetSpec;
  // The power of a creature card that is not on the battlefield, which an ability of the card may define.
  const cardPower = (game: G, card: any): number => {
    const cardDef = def(card.name);
    if (!cardDef.h?.base) return cardDef.power ?? 0;
    return cardDef.h.base(game, { card, ctrl: card.owner, counters: {}, mods: [], used: {} })[0];
  };
  // A target chosen from the cards in graveyards that pass a test of the card itself.
  const buried = (
    desc: string,
    test: (game: G, card: any, cardDef: CardDef) => boolean,
    whose: 'yours' | 'any' = 'yours',
    optional = false,
  ): TargetSpec => ({
    zone: 'gy',
    desc,
    optional,
    pick: (game: G, ctrl: number) =>
      game.players.flatMap((player: any, i: number) =>
        whose === 'yours' && i !== ctrl
          ? []
          : player.graveyard.filter((card: any) => test(game, card, def(card.name))).map((card: any) => card.id),
      ),
  });
  // The targets an effect was given, each once: a slot that repeats an earlier one adds nothing.
  const chosen = (ctx: Ctx): string[] => [...new Set(ctx.targets.filter(Boolean))] as string[];
  // How many different targets were chosen as the spell or ability was put on the stack, legal now or not. A division
  // is announced then (CR 601.2d), so a target that has become illegal keeps its share and the others get no more.
  const aimedAt = (ctx: Ctx) => new Set((ctx.item?.targets ?? ctx.targets).filter(Boolean)).size;
  // A spell whose targets must all be different.
  const distinct = (cardDef: CardDef) => {
    const prev = hooks(cardDef).check;
    hooks(cardDef).check = (game, playerIndex, choice) => {
      const picked = choice.targets.filter(Boolean);
      if (new Set(picked).size !== picked.length) return 'Each target must be different.';
      return prev?.(game, playerIndex, choice) ?? null;
    };
  };

  // ------------------------------------------------------------------ shared effects

  // A reflexive trigger ("when you do, ..."): it goes on the stack once the effect that set it up is done.
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.queueTrigger(
      {
        ctrl: ctx.ctrl,
        source: ctx.source ?? '',
        name: ctx.name.replace(/ (trigger|ability)$/, ''),
        kws: ctx.kws,
        trig: { on: 'reflex', modes: [mode] },
      },
      game.perm(ctx.source),
    );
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
  // Through game.mill, so effects that change how many cards a player mills apply (CR 701.17).
  const millCards = (game: G, me: number, n: number) => {
    const cards = game.mill(me, n);
    game.event(`${game.players[me].name} mills ${names(cards)}.`);
    return cards;
  };
  // Puts a card that an effect has already taken out of its zone onto the battlefield. An Aura needs something
  // to enchant, which its new controller chooses; with nothing to enchant it goes to its owner's graveyard.
  const putOnto = (game: G, card: any, me: number, options: any = {}) => {
    const want = def(card.name).enchant;
    if (!want) {
      game.enter(card, me, options);
      return;
    }
    const hosts = game.battlefield.filter((permanent: any) => game.matches(want, permanent, me));
    if (!hosts.length) {
      game.bury(card);
      return;
    }
    game.pickPerms(me, `Choose what ${card.name} enchants.`, hosts, 1, 1, ([host]: any[]) =>
      game.enter(card, me, { ...options, attachTo: host.id }),
    );
  };
  // Returns a card to the battlefield from its owner's graveyard, if it is still there.
  const comeBack = (game: G, card: any, ctrl: number, options: any = {}) =>
    game.players[card.owner].graveyard.includes(card) && game.take(card) ? game.enter(card, ctrl, options) : undefined;
  const counters = (kind: string, n: number | string = 1, target: number | 'self' = 0): Effect => ({
    op: 'counters',
    kind,
    n,
    t: target,
  });

  // ------------------------------------------------------------------ the set's keyword actions
  // ponytail: mobilize, endure, renew, flurry and behold need nothing from the engine beyond triggers, costs and
  // choices, so they are helpers here. Omen, harmonize and keyword counters do hook into the engine and have
  // files of their own under src/mechanics/.

  const warrior = () => tokenName('Warrior', 1, 1, ['R'], ['Warrior'], false, []);
  // Puts a creature that has just entered into the current combat as an attacker. Its controller chooses what it
  // attacks when the defending player has a planeswalker.
  const joinAttack = (game: G, permanent: any) => {
    if (!game.combat) return;
    const attack: any = { id: permanent.id, blockers: [], blocked: false };
    game.combat.attackers.push(attack);
    const walkers = game.battlefield.filter(
      (other: any) => other.ctrl !== permanent.ctrl && game.hasType(other, 'planeswalker'),
    );
    if (!walkers.length) return;
    game.queue.unshift(() =>
      game.choose(
        permanent.ctrl,
        `Choose what ${game.label(permanent)} attacks.`,
        [
          { id: 'player', label: game.pname(1 - permanent.ctrl) },
          ...walkers.map((other: any) => ({ id: other.id, label: game.label(other) })),
        ],
        1,
        1,
        ([id]: string[]) => {
          if (id !== 'player') attack.target = id;
        },
      ),
    );
  };
  // Creates n 1/1 red Warrior tokens that are tapped and attacking, in one event, to be sacrificed at the next end step.
  const raiseWarriors = (game: G, ctx: Ctx, n: number) => {
    const made: any[] = [];
    if (n <= 0) return made;
    const afterEntering = (token: any) => {
      made.push(token);
      joinAttack(game, token);
    };
    game.createTokens(ctx.ctrl, [{ name: warrior(), n, tapped: true, opts: { afterEntering } }]);
    game.later(ctx.ctrl, ctx.name, 'Sacrifice the Warrior tokens created this turn.', () => {
      for (const token of made) if (game.here(token)) game.sacrifice(token);
    });
    return made;
  };
  const mobilize = (cardDef: CardDef, n: number | ((game: G, source: any, ctx: Ctx) => number)) =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rowOf(cardDef, 'Mobilize'),
        [],
        fn((game, ctx) => raiseWarriors(game, ctx, typeof n === 'number' ? n : n(game, game.perm(ctx.source), ctx))),
      ),
    );
  // CR 701.63: a permanent endures N. Its controller puts N +1/+1 counters on it or creates an N/N white Spirit;
  // when the permanent has gone, only the token is left to choose.
  const endure = (game: G, ctx: Ctx, permanent: any, n: number) => {
    if (n <= 0) return;
    const ctrl = permanent?.ctrl ?? ctx.ctrl;
    const spirit = () => createNamed(game, ctrl, tokenName('Spirit', n, n, ['W'], ['Spirit'], false, []));
    if (!permanent || !game.here(permanent)) {
      spirit();
      return;
    }
    game.choose(
      ctrl,
      `${game.label(permanent)} endures ${n}.`,
      [
        { id: 'counters', label: `Put ${n} +1/+1 counter(s) on it` },
        { id: 'token', label: `Create a ${n}/${n} white Spirit creature token` },
      ],
      1,
      1,
      ([id]: string[]) => {
        if (id === 'counters' && game.here(permanent)) game.putCounters(permanent, '+1/+1', n);
        else spirit();
      },
    );
  };
  const endures = (n: number) => fn((game, ctx) => endure(game, ctx, game.perm(ctx.source), n));
  // Flurry: an ability that triggers when its controller casts their second spell of the turn.
  const flurry = (cardDef: CardDef, mode?: Mode) => {
    const text = rest(rowOf(cardDef, 'Flurry'));
    trig(cardDef, 'cast', mode ?? scripted(text), {
      when: (game, source, event) => yours(game, source, event) && spellsCast(game, source.ctrl) === 2,
    });
    return text;
  };
  // Renew: an ability of the card in its owner's graveyard, paid for in part by exiling the card.
  const renew = (cardDef: CardDef, targets?: TargetSpec[], ...effects: Effect[]) => {
    const row = rowOf(cardDef, 'Renew');
    const text = after(row).replace(' Activate only as a sorcery.', '');
    const mana = row.match(/— ((?:\{[^}]+\})+),/)![1];
    zoneAb(
      cardDef,
      'graveyard',
      row,
      mana,
      'exile',
      targets ? makeMode(text, targets, ...effects) : scripted(text),
      true,
    );
  };
  // Behold a Dragon: choose a Dragon you control or reveal a Dragon card from your hand.
  const beholdable = (game: G, me: number) => ({
    here: mine(game, me, permanent => isDragon(game, permanent)),
    held: game.players[me].hand.filter((card: any) => dragonCard(def(card.name))),
  });
  const canBehold = (game: G, me: number) => {
    const { here, held } = beholdable(game, me);
    return here.length + held.length > 0;
  };
  // Carries the behold out. A Dragon on the battlefield shows the opponent nothing new, so one is named without
  // asking; otherwise the player picks which Dragon card to reveal.
  const behold = (game: G, me: number, then: () => void = () => {}) => {
    const { here, held } = beholdable(game, me);
    if (here.length) {
      game.event(`${game.pname(me)} beholds ${game.label(here[0])}.`);
      then();
      return;
    }
    const kinds = [...new Map(held.map((card: any) => [card.name, card])).values()];
    game.pickCards(me, 'Choose a Dragon card in your hand to reveal.', kinds, 1, 1, ([card]: any[]) => {
      if (card) game.event(`${game.pname(me)} beholds a Dragon: they reveal ${card.name} from their hand.`);
      then();
    });
  };
  // "As an additional cost to cast this spell, you may behold a Dragon": sent as "kicked" with the cast.
  const mayBehold = (cardDef: CardDef) => {
    cardDef.kicker = { text: 'behold a Dragon (a Dragon you control, or a Dragon card revealed from your hand)' };
    const prev = hooks(cardDef).check;
    hooks(cardDef).check = (game, playerIndex, choice) =>
      choice.kicked && !canBehold(game, playerIndex)
        ? 'To behold a Dragon you need a Dragon on the battlefield or a Dragon card in your hand.'
        : (prev?.(game, playerIndex, choice) ?? null);
    hooks(cardDef).onCast = (game, item) => {
      if (item.kicked) behold(game, item.ctrl);
    };
  };
  // Harmonize: see src/mechanics/harmonize.ts for why the cost is kept where flashback keeps its own.
  const harmonize = (cardDef: CardDef) => {
    cardDef.flashback = parseCost(rowOf(cardDef, 'Harmonize ').replace('Harmonize ', ''));
  };
  // "When a Dragon you control enters, return this enchantment to its owner's hand."
  const dragonstorm = (cardDef: CardDef) =>
    trig(cardDef, 'enters', makeMode(rest(rowOf(cardDef, 'When a Dragon')), [], { op: 'bounce', t: 'self' }), {
      when: (game, source, event) => event.perm.ctrl === source.ctrl && isDragon(game, event.perm),
    });
  // "This land enters tapped unless you control a <type> or a <type>."
  const tappedUnless = (cardDef: CardDef, ...types: string[]) => {
    hooks(cardDef).entering = (game, permanent) => {
      const found = mine(game, permanent.ctrl, other => other !== permanent && sub(game, other, ...types));
      if (!found.length && !game.has(permanent.ctrl, 'landsUntapped')) permanent.tapped = true;
    };
  };
  const onSelf = (cardDef: CardDef, apply: (game: G, source: any) => any) =>
    boost(cardDef, (game, source, permanent) => permanent === source && apply(game, source));

  // ------------------------------------------------------------------ colourless and white

  defineCard('Ugin, Eye of the Storms', cardDef => {
    const coloured = () =>
      pickOf("a permanent that's one or more colors", (game, permanent) => game.colorsOf(permanent).length > 0, true);
    const exile = (row: string) => makeMode(rest(row), [coloured()], { op: 'exile', t: 0 });
    cardDef.castTrig = [exile(rowOf(cardDef, 'When you cast ~'))];
    trig(cardDef, 'cast', exile(rowOf(cardDef, 'Whenever you cast a colorless spell')), {
      when: (game, source, event) => yours(game, source, event) && event.d.colors.length === 0,
    });
    const row = rowOf(cardDef, '−11:');
    ability(
      cardDef,
      row,
      { loyalty: -11 },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          search(
            game,
            ctx.ctrl,
            'any number of colorless nonland cards',
            found => found.colors.length === 0 && !isLand(found),
            card => {
              player.exile.push(card);
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn, free: true });
            },
            player.library.length,
          );
        }),
      ),
    );
  });
  defineCard('Anafenza, Unyielding Lineage', cardDef =>
    trig(cardDef, 'otherCreatureDies', makeMode(rest(rowOf(cardDef, 'endures')), [], endures(2)), {
      when: (_game, source, event) => event.perm !== source && event.perm.ctrl === source.ctrl && !event.perm.token,
    }),
  );
  defineCard('Coordinated Maneuver', cardDef => {
    const [first, second] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(first, [battlefield('creature or planeswalker')], { op: 'damage', n: 'creatures', t: 0 }),
      scripted(second),
    );
  });
  defineCard('Dalkovan Packbeasts', cardDef => mobilize(cardDef, 3));
  defineCard('Descendant of Storms', cardDef => {
    const text = rest(rowOf(cardDef, 'endures'));
    trig(
      cardDef,
      'attacks',
      makeMode(text, [], {
        op: 'ifDo',
        may: true,
        text,
        cost: { mana: parseCost('{1}{W}') },
        after: makeMode(text, [], endures(1)),
      }),
    );
  });
  defineCard('Dragonback Lancer', cardDef => mobilize(cardDef, 1));
  defineCard('Duty Beyond Death', cardDef => {
    cardDef.addSac = { types: ['creature'] };
  });
  defineCard('Fortress Kin-Guard', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(rowOf(cardDef, 'endures')), [], endures(1))),
  );
  // Whether the card went to the graveyard in the very batch of deaths being announced, in which case it was not
  // there to see the others die. The mark is cleared before anything else can happen.
  const fresh = new WeakSet<any>();
  // The zone-change stamp each card had when a creature's death triggered it, by the creature that died.
  const heardAt = new WeakMap<any, WeakMap<any, number>>();
  defineCard('Furious Forebear', cardDef => {
    const text = rest(rowOf(cardDef, 'If you do'));
    cardDef.gyTrigs = [
      {
        on: 'creatureDies',
        when: (game, self, event) => {
          if (event.perm.card === self.card) {
            fresh.add(self.card);
            game.queue.push(() => fresh.delete(self.card));
            return false;
          }
          if (event.perm.ctrl !== self.ctrl || fresh.has(self.card)) return false;
          if (!heardAt.has(event.perm)) heardAt.set(event.perm, new WeakMap());
          heardAt.get(event.perm)!.set(self.card, self.card.zc ?? 0);
          return true;
        },
        modes: [
          makeMode(text, [], {
            op: 'ifDo',
            may: true,
            text,
            cost: { mana: parseCost('{1}{W}') },
            after: makeMode(
              text,
              [],
              fn((game, ctx) => {
                // Only the card that saw the death: one that has left the graveyard since is a new object (CR 400.7).
                const { card, perm } = ctx.ev;
                const same = heardAt.get(perm)?.get(card) === (card.zc ?? 0);
                if (same && game.players[card.owner].graveyard.includes(card)) game.move(card, 'hand');
              }),
            ),
          }),
        ],
      },
    ];
  });
  defineCard('Osseous Exhale', cardDef => {
    mayBehold(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'deals 5 damage'),
        [battlefield('attacking or blocking creature')],
        { op: 'damage', n: 5, t: 0 },
        fn((game, ctx) => {
          if (ctx.kicked) game.life(ctx.ctrl, 2);
        }),
      ),
    );
  });
  defineCard('Taigam, Master Opportunist', cardDef => {
    usesSuspend(cardDef);
    const text = rest(rowOf(cardDef, 'Flurry'));
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];
    const n = words.indexOf(text.match(/with (\w+) time counters/)![1]);
    flurry(
      cardDef,
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          // The copy is made even when the spell has already left the stack; only then is there nothing to exile.
          game.copySpell(item, ctx.ctrl);
          if (!game.stack.includes(item)) return;
          game.stack = game.stack.filter((other: any) => other !== item);
          if (!item.card || item.copy) return;
          game.players[item.card.owner].exile.push(item.card);
          suspendCard(game, item.card, n);
        }),
      ),
    );
  });
  defineCard('Poised Practitioner', cardDef => {
    const text = rest(rowOf(cardDef, 'Flurry'));
    flurry(
      cardDef,
      makeMode(
        text,
        [],
        counters('+1/+1', 1, 'self'),
        fn((game, ctx) => scry(game, ctx.ctrl, 1)),
      ),
    );
  });
  // "This spell costs {2} less to cast if you've cast another spell this turn."
  const cheaperSecond = (cardDef: CardDef) => {
    hooks(cardDef).less = (game, playerIndex) => (spellsCast(game, playerIndex) > 0 ? 2 : 0);
  };
  defineCard('Rally the Monastery', cardDef => {
    cheaperSecond(cardDef);
    const [monks, pump, destroy] = bullets(cardDef);
    const yourCreature = () => battlefield('creature you control', { optional: true });
    spell(
      cardDef,
      scripted(monks),
      makeMode(
        pump,
        [yourCreature(), yourCreature()],
        { op: 'pump', t: 0, p: 2, tt: 2, kws: [] },
        { op: 'pump', t: 1, p: 2, tt: 2, kws: [] },
      ),
      scripted(destroy),
    );
    distinct(cardDef);
  });
  defineCard('Sage of the Skies', cardDef => {
    cardDef.castTrig = [
      {
        ...makeMode(
          rest(rowOf(cardDef, 'When you cast')),
          [],
          // The copy is made from the spell as it was cast, even when the spell itself has since been countered.
          fn((game, ctx) => game.copySpell(ctx.ev.item, ctx.ctrl)),
        ),
        ok: (game, _self, ctrl) => spellsCast(game, ctrl) >= 2,
      },
    ];
  });
  defineCard('Salt Road Packbeast', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => creatures(game, playerIndex).length;
  });
  defineCard('Smile at Death', cardDef => {
    const weak = (): TargetSpec => ({
      ...buried(
        'a creature card with power 2 or less in your graveyard',
        (game, card, found) => isCreatureCard(found) && cardPower(game, card) <= 2,
        'yours',
        true,
      ),
      group: 'smile',
    });
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(rowOf(cardDef, 'upkeep')),
        [weak(), weak()],
        // A creature that asks a question as it enters gets its counter once it has entered.
        // ponytail: the two enter one after the other, not together; matters only to "enters together" abilities.
        fn((game, ctx) => {
          const counter = (permanent: any) => game.here(permanent) && game.putCounters(permanent, '+1/+1', 1);
          const cards = chosen(ctx)
            .map(id => game.gyCard(id))
            .filter(Boolean);
          for (const card of cards) comeBack(game, card, ctx.ctrl, { afterEntering: counter });
        }),
      ),
    );
  });
  // "Attacking tokens you control have <keyword>."
  const attackingTokens = (cardDef: CardDef, keyword: string) =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token && permanent.ctrl === source.ctrl && attacking(game, permanent) && { kws: [keyword] },
    );
  defineCard('Starry-Eyed Skyrider', cardDef => attackingTokens(cardDef, 'flying'));
  defineCard('Static Snare', cardDef => {
    hooks(cardDef).less = game => attackers(game).length;
  });
  defineCard('Stormbeacon Blade', cardDef =>
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          if (attackers(game, ctx.ctrl).length >= 3) game.draw(ctx.ctrl, 1);
        }),
      ),
    ),
  );
  defineCard('Sunpearl Kirin', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'bf', optional: true, filter: { other: true, not: ['land'], ctrl: 'you' } }],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          const { token } = permanent;
          game.leave(permanent, 'hand');
          if (token) game.draw(ctx.ctrl, 1);
        }),
      ),
    ),
  );
  defineCard('Teeming Dragonstorm', dragonstorm);
  defineCard('Tempest Hawk', cardDef => {
    flag(cardDef, 'anyNumber');
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [],
        // Declining leaves the library alone: it is searched and shuffled only when the player chooses to search.
        fn((game, ctx) =>
          game.may(ctx.ctrl, `${ctx.name}: search your library for a card named ${cardDef.name}?`, () =>
            search(
              game,
              ctx.ctrl,
              `a card named ${cardDef.name}`,
              found => found.name === cardDef.name,
              card => game.players[ctx.ctrl].hand.push(card),
            ),
          ),
        ),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
  });
  defineCard('United Battlefront', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 7);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Put up to two noncreature, nonland permanent cards with mana value 3 or less onto the battlefield; the rest go on the bottom of your library in a random order.`,
            top.filter((card: any) => {
              const found = def(card.name);
              return isPermanent(found) && !isCreatureCard(found) && !isLand(found) && found.mv <= 3;
            }),
            0,
            2,
            (cards: any[]) => {
              game.bottomRandom(
                ctx.ctrl,
                top.filter((card: any) => !cards.includes(card)),
              );
              game.queue.unshift(...cards.map(card => () => putOnto(game, card, ctx.ctrl)));
            },
          );
        }),
      ),
    ),
  );
  defineCard('Wayspeaker Bodyguard', cardDef => flurry(cardDef));

  // ------------------------------------------------------------------ blue

  // Looks at the top n cards, may reveal one that passes the test and take it, and puts the rest on the bottom
  // of the library in a random order.
  const dig = (game: G, me: number, n: number, what: string, test: (cardDef: CardDef) => boolean) => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    if (!top.length) return;
    game.pickCards(
      me,
      `You look at ${names(top)}. You may reveal ${what} and put it into your hand; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
      0,
      1,
      (cards: any[]) => {
        for (const card of cards) {
          top.splice(top.indexOf(card), 1);
          game.event(`${player.name} reveals ${card.name}.`);
          player.hand.push(card);
        }
        game.bottomRandom(me, top);
      },
    );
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
  const exileFromGraveyard = (game: G, me: number, cards: any[]) => {
    for (const card of cards) game.move(card, 'exile');
    if (cards.length) game.event(`${game.pname(me)} exiles ${names(cards)} from their graveyard.`);
  };

  defineCard('Aegis Sculptor', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(rowOf(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          const { graveyard } = game.players[ctx.ctrl];
          if (graveyard.length < 2) return;
          game.may(ctx.ctrl, `${ctx.name}: exile two cards from your graveyard?`, () =>
            game.pickCards(
              ctx.ctrl,
              'Choose two cards in your graveyard to exile.',
              [...graveyard],
              2,
              2,
              (cards: any[]) => {
                exileFromGraveyard(game, ctx.ctrl, cards);
                const source = game.perm(ctx.source);
                if (source) game.putCounters(source, '+1/+1', 1);
              },
            ),
          );
        }),
      ),
    ),
  );
  defineCard('Agent of Kotis', cardDef => renew(cardDef));
  defineCard('Ambling Stormshell', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(rest(rowOf(cardDef, 'attacks')), [], counters('stun', 3, 'self'), { op: 'draw', n: 3 }),
    );
    trig(cardDef, 'cast', makeMode(rest(rowOf(cardDef, 'Turtle spell')), [], { op: 'untap', t: 'self' }), {
      when: (game, source, event) => yours(game, source, event) && cardSub(event.d, 'Turtle'),
    });
  });
  defineCard('Bewildering Blizzard', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        { op: 'draw', n: 3 },
        fn((game, ctx) => {
          for (const permanent of creatures(game, 1 - ctx.ctrl)) eot(permanent, { p: -3 });
        }),
      ),
    ),
  );
  defineCard('Constrictor Sage', cardDef => renew(cardDef));
  defineCard('Dispelling Exhale', cardDef => {
    mayBehold(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Counter target spell'),
        [{ zone: 'stack' }],
        fn((game, ctx) => game.exec({ op: 'counter', t: 0, unless: ctx.kicked ? 4 : 2 }, ctx)),
      ),
    );
  });
  defineCard('Dragonologist', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          dig(
            game,
            ctx.ctrl,
            6,
            'an instant, sorcery, or Dragon card',
            found => isSpellCard(found) || dragonCard(found),
          ),
        ),
      ),
    );
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && !permanent.tapped && isDragon(game, permanent) && { kws: ['hexproof'] },
    );
  });
  defineCard('Dragonstorm Forecaster', cardDef => {
    const row = rowOf(cardDef, 'Search your library');
    const wanted = ['Dragonstorm Globe', 'Boulderborn Dragon'];
    ability(
      cardDef,
      row,
      { mana: '{2}', tap: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            `a card named ${wanted.join(' or ')}`,
            found => wanted.includes(found.name),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
  });
  defineCard('Focus the Mind', cheaperSecond);
  defineCard('Fresh Start', cardDef => {
    cardDef.attach = { p: -5, t: 0, kws: [] };
    // The Aura's effect starts as it enters and ends when it leaves, unless another one is still there.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (!host) return;
      host.blank = true;
      (source.onLeave ??= []).push(() => {
        const another = game.battlefield.some(
          (other: any) => other !== source && other.attached === host.id && game.defOf(other).name === cardDef.name,
        );
        if (!another) delete host.blank;
      });
    };
  });
  defineCard('Highspire Bell-Ringer', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && spellsCast(game, playerIndex) === 1 ? -1 : 0;
  });
  defineCard('Kishla Trawlers', cardDef => {
    const row = rowOf(cardDef, 'When you do');
    const then = sentence(row, 'When you do');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) => {
          const options = game.players[ctx.ctrl].graveyard.filter((card: any) => isCreatureCard(def(card.name)));
          game.pickCards(
            ctx.ctrl,
            'You may exile a creature card from your graveyard.',
            options,
            0,
            1,
            (cards: any[]) => {
              if (!cards.length) return;
              exileFromGraveyard(game, ctx.ctrl, cards);
              reflex(
                game,
                ctx,
                makeMode(
                  rest(then),
                  [buried('an instant or sorcery card in your graveyard', (_game, _card, found) => isSpellCard(found))],
                  { op: 'raise', t: 0 },
                ),
              );
            },
          );
        }),
      ),
    );
  });
  // "Return up to two other target nonland permanents to their owners' hands."
  const bounceTwo = (cardDef: CardDef) => {
    const other = (): TargetSpec => ({
      zone: 'bf',
      optional: true,
      filter: { other: true, not: ['land'] },
      group: 'bounce',
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [other(), other()],
        fn((game, ctx) => {
          for (const id of chosen(ctx)) {
            const permanent = game.perm(id);
            if (permanent) game.leave(permanent, 'hand');
          }
        }),
      ),
    );
  };
  defineCard('Marang River Regent // Coil and Catch', bounceTwo);
  defineCard('Naga Fleshcrafter', cardDef => {
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.pickPerms(
        ctrl,
        `You may have ${cardDef.name} enter as a copy of a creature. Choose nothing to have it enter as itself.`,
        game.battlefield.filter((permanent: any) => game.isCreature(permanent)),
        0,
        1,
        ([copied]: any[]) => enter(copied ? { copyOf: copied } : {}),
      );
    renew(
      cardDef,
      [
        pickOf(
          'a nonlegendary creature you control',
          (game, permanent, ctrl) =>
            permanent.ctrl === ctrl && game.isCreature(permanent) && !game.defOf(permanent).legendary,
        ),
      ],
      counters('+1/+1'),
      fn((game, ctx) => {
        const model = game.perm(ctx.targets[0]);
        if (!model) return;
        const name = model.face ?? model.as ?? model.card.name;
        for (const permanent of creatures(game, ctx.ctrl)) {
          if (permanent === model) continue;
          const was = permanent.as;
          const { face } = permanent;
          game.become(permanent, name);
          game.atCleanup.push(() => {
            if (!game.here(permanent)) return;
            game.become(permanent, was);
            if (face) game.turnFace(permanent, face);
          });
        }
      }),
    );
  });
  defineCard('Ringing Strike Mastery', cardDef => {
    flag(cardDef, 'freeze');
    // "Enchanted creature" is the one the Aura was on as it last existed, if it has left by then (CR 608.2h).
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) game.tap(host, ctx.ctrl);
        }),
      ),
    );
    const given = rowOf(cardDef, 'Enchanted creature has').split('"')[1];
    GRANTED.set(cardDef.name, [
      {
        cost: { mana: parseCost(given.split(':')[0]) },
        text: given,
        modes: [makeMode(after(given), [], { op: 'untap', t: 'self' })],
      },
    ]);
  });
  defineCard('Fire-Rim Form', cardDef => {
    // The compiled trigger reads the Aura only while it is on the battlefield; "enchanted creature" is the one it was
    // on as it last existed, if it has left by then (CR 608.2h).
    cardDef.triggers = [];
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) eot(host, { kws: ['first strike'] });
        }),
      ),
    );
  });
  defineCard('Riverwalk Technique', cardDef => {
    const [tuck, counter] = bullets(cardDef);
    spell(
      cardDef,
      makeMode(
        tuck,
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) topOrBottom(game, permanent);
        }),
      ),
      scripted(counter),
    );
  });
  defineCard('Roiling Dragonstorm', dragonstorm);
  defineCard('Sibsig Appraiser', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 2);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose the card to put into your hand; the other goes to your graveyard.`,
            top,
            1,
            1,
            (cards: any[]) => {
              player.hand.push(...cards);
              for (const gone of top.filter((card: any) => !cards.includes(card))) game.bury(gone);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Snowmelt Stag', cardDef => {
    hooks(cardDef).base = (game, permanent) =>
      game.active === permanent.ctrl ? [5, 2] : [cardDef.power ?? 0, cardDef.toughness ?? 0];
    const row = rowOf(cardDef, "can't be blocked");
    ability(
      cardDef,
      row,
      { mana: row.split(':')[0] },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) eot(source, { kws: ["can't be blocked"] });
        }),
      ),
    );
  });
  const strong = (game: G, me: number) => creatures(game, me).filter((permanent: any) => game.power(permanent) >= 4);
  defineCard('Spectral Denial', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => strong(game, playerIndex).length;
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Counter target spell'),
        [{ zone: 'stack' }],
        // A tax of nothing is paid without asking, so the spell stays.
        fn((game, ctx) => {
          if (ctx.x) game.exec({ op: 'counter', t: 0, unless: ctx.x }, ctx);
        }),
      ),
    );
  });
  defineCard('Stillness in Motion', cardDef =>
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(rowOf(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          millCards(game, ctx.ctrl, 3);
          if (player.library.length) return;
          const source = game.perm(ctx.source);
          if (source) game.leave(source, 'exile');
          const n = Math.min(5, player.graveyard.length);
          if (!n) return;
          game.choose(
            ctx.ctrl,
            `Choose ${n} card(s) from your graveyard to put on top of your library, in order: the first you list ends up uppermost.`,
            player.graveyard.map((card: any) => ({ id: card.id, label: card.name })),
            n,
            n,
            (ids: string[]) => {
              const cards = ids.map(id => player.graveyard.find((card: any) => card.id === id));
              for (const card of cards) game.take(card);
              player.library.unshift(...cards);
              game.event(`${player.name} puts ${n} card(s) from their graveyard on top of their library.`);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Unending Whisper', harmonize);
  defineCard("Ureni's Rebuff", harmonize);
  defineCard('Veteran Ice Climber', cardDef => {
    cardDef.keywords.push("can't be blocked");
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [{ zone: 'player', optional: true }],
        fn((game, ctx) => {
          const ref = ctx.targets[0];
          if (ref) millCards(game, +ref.slice(1), Math.max(0, game.power(ctx.ev.perm)));
        }),
      ),
    );
  });
  defineCard('Wingblade Disciple', cardDef => flurry(cardDef));
  defineCard('Wingspan Stride', cardDef => {
    const row = rowOf(cardDef, "owner's hand");
    ability(cardDef, row, { mana: row.split(':')[0] }, makeMode(after(row), [], { op: 'bounce', t: 'self' }));
  });
  defineCard('Winternight Stories', cardDef => {
    harmonize(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Draw three cards'),
        [],
        { op: 'draw', n: 3 },
        fn((game, ctx) => {
          const { hand } = game.players[ctx.ctrl];
          const beasts = hand.filter((card: any) => isCreatureCard(def(card.name)));
          if (!beasts.length) {
            game.discard(ctx.ctrl, 2);
            return;
          }
          game.may(
            ctx.ctrl,
            `${ctx.name}: discard a creature card? Otherwise you discard two cards.`,
            () =>
              game.pickCards(ctx.ctrl, 'Discard a creature card.', beasts, 1, 1, (cards: any[]) =>
                game.discardCards(ctx.ctrl, cards),
              ),
            () => game.discard(ctx.ctrl, 2),
          );
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ black

  const zombieDruid = () => tokenName('Zombie Druid', 2, 2, ['B'], ['Zombie', 'Druid'], false, []);
  // Cost: sacrifice one permanent you control that passes the test. Does nothing when none is left to choose,
  // which the engine has already ruled out before the mana is paid.
  const sacCost = (what: string, test: (game: G, other: any, source: any) => boolean) => ({
    can: (game: G, source: any, playerIndex: number) =>
      mine(game, playerIndex, other => test(game, other, source) && game.canSacrifice(other)).length > 0,
    pay: (game: G, source: any, playerIndex: number, paid: any, next: () => void) => {
      const options = mine(game, playerIndex, other => test(game, other, source) && game.canSacrifice(other));
      if (!options.length) {
        next();
        return;
      }
      game.pickPerms(playerIndex, `Choose ${what} to sacrifice.`, options, 1, 1, ([gone]: any[]) => {
        Object.assign(paid, { subtypes: game.subtypes(gone), token: gone.token });
        game.leave(gone, 'graveyard');
        next();
      });
    },
  });
  const creature = () => battlefield('creature');

  defineCard('Adorned Crocodile', cardDef => renew(cardDef));
  defineCard('Aggressive Negotiations', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'opp' }, battlefield('creature you control', { optional: true })],
        { op: 'handPick', t: 0, exile: true },
        counters('+1/+1', 1, 1),
      ),
    ),
  );
  defineCard("Alchemist's Assistant", cardDef => renew(cardDef, [creature()], counters('lifelink')));
  defineCard('Avenger of the Fallen', cardDef =>
    mobilize(
      cardDef,
      (game, _source, ctx) =>
        game.players[ctx.ctrl].graveyard.filter((card: any) => isCreatureCard(def(card.name))).length,
    ),
  );
  defineCard('Caustic Exhale', cardDef => {
    mayBehold(cardDef);
    cardDef.kicker!.text = 'behold a Dragon instead of paying {1}';
    hooks(cardDef).less = (_game, _playerIndex, _targets, kicked) => (kicked ? 0 : -1);
  });
  defineCard('Corroding Dragonstorm', dragonstorm);
  defineCard('Delta Bloodflies', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          if (countered(game, ctx.ctrl)) game.life(1 - ctx.ctrl, -1);
        }),
      ),
      { when: (game, source, event) => event.perm === source && countered(game, source.ctrl) },
    ),
  );
  defineCard('Desperate Measures', cardDef => {
    const then = sentence(tidy(cardDef), 'When it dies');
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [creature()],
        { op: 'pump', t: 0, p: 1, tt: -1, kws: [] },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          game.turnTrigs.push({
            on: 'dies',
            test: (event: any) => event.perm === permanent && permanent.ctrl === ctx.ctrl,
            ctrl: ctx.ctrl,
            name: ctx.name,
            text: rest(then),
            fn: () => game.draw(ctx.ctrl, 2),
          });
        }),
      ),
    );
  });
  defineCard("Dragon's Prey", cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) => {
      const permanent = game.perm(targets[0]);
      return permanent && isDragon(game, permanent) ? -2 : 0;
    };
  });
  defineCard('Hundred-Battle Veteran', cardDef => {
    cardDef.castFrom = 'graveyard';
    onSelf(cardDef, (game, source) => {
      const kinds = new Set(
        creatures(game, source.ctrl).flatMap((permanent: any) =>
          Object.keys(permanent.counters).filter(kind => permanent.counters[kind] > 0),
        ),
      );
      return kinds.size >= 3 && { p: 2, t: 4 };
    });
  });
  defineCard('Kin-Tree Nurturer', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(rowOf(cardDef, 'endures')), [], endures(1))),
  );
  defineCard('Nightblade Brigade', cardDef => mobilize(cardDef, 1));
  defineCard('Qarsi Revenant', cardDef =>
    renew(cardDef, [creature()], counters('flying'), counters('deathtouch'), counters('lifelink')),
  );
  // Creates n Warrior tokens in one event; they gain keywords until end of turn and, with `sacrifice`, are
  // sacrificed at the next end step.
  const fleetingWarriors = (game: G, ctx: Ctx, n: number, kws: string[], sacrifice: boolean) => {
    const made: any[] = [];
    const afterEntering = (token: any) => {
      made.push(token);
      eot(token, { kws });
    };
    game.createTokens(ctx.ctrl, [{ name: warrior(), n, opts: { afterEntering } }]);
    if (!sacrifice) return;
    game.later(ctx.ctrl, ctx.name, 'Sacrifice the Warrior tokens created this turn.', () => {
      for (const token of made) if (game.here(token)) game.sacrifice(token);
    });
  };
  defineCard('Salt Road Skirmish', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [creature()],
        { op: 'destroy', t: 0 },
        fn((game, ctx) => fleetingWarriors(game, ctx, 2, ['haste'], true)),
      ),
    ),
  );
  defineCard('Sandskitter Outrider', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(rowOf(cardDef, 'endures')), [], endures(2))),
  );
  defineCard('Exude Toxin', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const n = ctx.x ?? 0;
          for (const permanent of game.battlefield) {
            if (game.isCreature(permanent) && !isDragon(game, permanent)) eot(permanent, { p: -n, t: -n });
          }
        }),
      ),
    ),
  );
  defineCard('Scavenger Regent // Exude Toxin', () => {});
  defineCard('The Sibsig Ceremony', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, found) =>
      playerIndex === source.ctrl && isCreatureCard(found) ? -2 : 0;
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(rowOf(cardDef, 'if you cast it')),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) game.destroy(ctx.ev.perm);
          createNamed(game, ctx.ctrl, zombieDruid());
        }),
      ),
      {
        when: (_game, source, event) => event.perm.ctrl === source.ctrl && event.perm.cast?.by === source.ctrl,
      },
    );
  });
  defineCard('Sinkhole Surveyor', cardDef =>
    trig(cardDef, 'attacks', makeMode(rest(rowOf(cardDef, 'attacks')), [], { op: 'life', n: -1 }, endures(1))),
  );
  defineCard('Strategic Betrayal', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          const them = +ctx.targets[0]!.slice(1);
          const player = game.players[them];
          const graveyard = () => {
            const cards = player.graveyard.splice(0);
            player.exile.push(...cards);
            game.event(`${player.name} exiles their graveyard (${cards.length} card(s)).`);
          };
          game.pickPerms(
            them,
            'Choose a creature you control to exile.',
            creatures(game, them),
            1,
            1,
            (gone: any[]) => {
              for (const permanent of gone) game.leave(permanent, 'exile');
              graveyard();
            },
          );
        }),
      ),
    ),
  );
  defineCard('Unrooted Ancestor', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice another creature');
    ability(
      cardDef,
      row,
      {
        mana: '{1}',
        extra: sacCost('another creature', (game, other, source) => other !== source && game.isCreature(other)),
      },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (!source) return;
          eot(source, { kws: ['indestructible'] });
          game.tap(source);
        }),
      ),
    );
  });
  defineCard('Venerated Stormsinger', cardDef => {
    mobilize(cardDef, 1);
    trig(cardDef, 'creatureDies', scripted(rest(rowOf(cardDef, 'dies'))), {
      when: (_game, source, event) => event.perm.ctrl === source.ctrl,
    });
  });
  defineCard('Wail of War', cardDef => {
    const [shrink, raise] = bullets(cardDef);
    const dead = () =>
      buried('a creature card in your graveyard', (_game, _card, found) => isCreatureCard(found), 'yours', true);
    spell(
      cardDef,
      makeMode(
        shrink,
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          for (const permanent of creatures(game, +ctx.targets[0]!.slice(1))) eot(permanent, { p: -1, t: -1 });
        }),
      ),
      makeMode(raise, [dead(), dead()], { op: 'raise', t: 0 }, { op: 'raise', t: 1 }),
    );
    distinct(cardDef);
  });
  defineCard('Worthy Cost', cardDef => {
    cardDef.addSac = { types: ['creature'] };
  });
  defineCard('Yathan Tombguard', cardDef =>
    trig(cardDef, 'combatDamage', scripted(rest(rowOf(cardDef, 'combat damage'))), {
      when: (_game, source, event) => event.perm.ctrl === source.ctrl && hasCounter(event.perm),
    }),
  );

  // ------------------------------------------------------------------ red

  const lord = (cardDef: CardDef, type: string) =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, type) && { p: 1, t: 1 },
    );
  const treasure = (game: G, me: number) => createNamed(game, me, 'Treasure');

  defineCard('Breaching Dragonstorm', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'When ~ enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const { hit, rest: passed } = game.digUntil(ctx.ctrl, (found: CardDef) => !isLand(found));
          player.exile.push(...passed, ...hit);
          game.event(`${player.name} exiles ${names([...passed, ...hit])} from the top of their library.`);
          const [card] = hit;
          if (!card) return;
          const keep = () => game.move(card, 'hand');
          if (def(card.name).mv > 8) {
            keep();
            return;
          }
          game.may(
            ctx.ctrl,
            `Cast ${card.name} without paying its mana cost? Otherwise it goes to your hand.`,
            () => {
              if (!game.castFree(ctx.ctrl, card)) keep();
            },
            keep,
          );
        }),
      ),
    );
    dragonstorm(cardDef);
  });
  defineCard('Channeled Dragonfire', harmonize);
  defineCard('Devoted Duelist', cardDef => {
    flurry(cardDef, makeMode(rest(rowOf(cardDef, 'Flurry')), [], { op: 'damage', each: 'opp', n: 1 }));
  });
  defineCard('Equilibrium Adept', cardDef => {
    flurry(
      cardDef,
      makeMode(rest(rowOf(cardDef, 'Flurry')), [], { op: 'pump', t: 'self', p: 0, tt: 0, kws: ['double strike'] }),
    );
  });
  defineCard('Fleeting Effigy', cardDef =>
    trig(cardDef, 'endStep', makeMode(rest(rowOf(cardDef, 'end step')), [], { op: 'bounce', t: 'self' })),
  );
  defineCard('Magmatic Hellkite', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [
          pickOf(
            'a nonbasic land an opponent controls',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl && game.hasType(permanent, 'land') && !game.defOf(permanent).basic,
          ),
        ],
        fn((game, ctx) => {
          const land = game.perm(ctx.targets[0]);
          if (!land) return;
          const owner = land.ctrl;
          game.destroy(land);
          search(game, owner, 'a basic land card', basicLand, card =>
            game.enter(card, owner, { tapped: true, counters: { stun: 1 } }),
          );
        }),
      ),
    ),
  );
  defineCard('Molten Exhale', cardDef => {
    // The card is offered at instant speed, and a cast outside its controller's main phase must behold a Dragon.
    cardDef.keywords.push('flash');
    mayBehold(cardDef);
    const beheld = hooks(cardDef).check!;
    hooks(cardDef).check = (game, playerIndex, choice) =>
      !choice.kicked && !game.sorceryTime(playerIndex)
        ? 'At this time you can cast it only by beholding a Dragon: send "kicked": true.'
        : beheld(game, playerIndex, choice);
  });
  defineCard("Narset's Rebuke", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [creature()],
        { op: 'damage', n: 5, t: 0 },
        {
          op: 'mana',
          out: [['U'], ['R'], ['W']],
        },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) eot(permanent, { kws: ['exile instead'] });
        }),
      ),
    ),
  );
  defineCard('Overwhelming Surge', cardDef => {
    const [burn, smash] = bullets(cardDef);
    const first = makeMode(burn, [creature()], { op: 'damage', n: 3, t: 0 });
    const second = scripted(smash);
    spell(cardDef, first, second, both(first, second));
  });
  defineCard('Reverberating Summons', cardDef => {
    trig(
      cardDef,
      'eachCombat',
      makeMode(
        rest(rowOf(cardDef, 'each combat')),
        [],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source && spellsCast(game, ctx.ctrl) >= 2) {
            eot(source, { add: ['creature', 'Monk'], base: [3, 3], kws: ['haste'] });
          }
        }),
      ),
      { when: (game, source) => spellsCast(game, source.ctrl) >= 2 },
    );
    const row = rowOf(cardDef, 'Discard your hand');
    ability(
      cardDef,
      row,
      {
        mana: '{1}{R}',
        sac: true,
        extra: {
          can: () => true,
          pay: (game, _source, playerIndex, _paid, next) => {
            game.discardCards(playerIndex, [...game.players[playerIndex].hand]);
            next();
          },
        },
      },
      makeMode(after(row), [], { op: 'draw', n: 2 }),
    );
  });
  defineCard('Sarkhan, Dragon Ascendant', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'behold')),
        [],
        fn((game, ctx) => {
          if (!canBehold(game, ctx.ctrl)) return;
          game.may(ctx.ctrl, `${ctx.name}: behold a Dragon to create a Treasure token?`, () =>
            behold(game, ctx.ctrl, () => treasure(game, ctx.ctrl)),
          );
        }),
      ),
    );
    trig(
      cardDef,
      'enters',
      makeMode(
        rest(rowOf(cardDef, 'Whenever a Dragon')),
        [],
        counters('+1/+1', 1, 'self'),
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          if (source) eot(source, { add: ['Dragon'], kws: ['flying'] });
        }),
      ),
      { when: (game, source, event) => event.perm.ctrl === source.ctrl && isDragon(game, event.perm) },
    );
  });
  defineCard('Seize Opportunity', cardDef => {
    const [dig2, pump] = bullets(cardDef);
    const any = () => battlefield('creature', { optional: true });
    spell(
      cardDef,
      makeMode(dig2, [], { op: 'impulse', n: 2, until: 'next' }),
      makeMode(
        pump,
        [any(), any()],
        { op: 'pump', t: 0, p: 2, tt: 1, kws: [] },
        { op: 'pump', t: 1, p: 2, tt: 1, kws: [] },
      ),
    );
    distinct(cardDef);
  });
  defineCard('Shock Brigade', cardDef => mobilize(cardDef, 1));
  defineCard('Stadium Headliner', cardDef => {
    mobilize(cardDef, 1);
    const row = rowOf(cardDef, 'Sacrifice ~');
    ability(
      cardDef,
      row,
      { mana: '{1}{R}', sac: true },
      makeMode(after(row), [creature()], { op: 'damage', n: 'creatures', t: 0 }),
    );
  });
  defineCard('Stormscale Scion', cardDef => {
    lord(cardDef, 'Dragon');
    // Storm counts the spells cast before this one as it is cast, by either player.
    hooks(cardDef).onCast = (game, item) => {
      item.storm = spellsCast(game, 0) + spellsCast(game, 1) - 1;
    };
    cardDef.castTrig = [
      makeMode(
        rowOf(cardDef, 'Storm'),
        [],
        fn((game, ctx) => {
          for (let i = 0; i < (ctx.ev.item.storm ?? 0); i += 1) game.copySpell(ctx.ev.item, ctx.ctrl);
        }),
      ),
    ];
  });
  defineCard('Tersa Lightshatter', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'Discard up to two cards, then draw that many.',
            [...game.players[ctx.ctrl].hand],
            0,
            2,
            (cards: any[]) => {
              game.discardCards(ctx.ctrl, cards);
              game.draw(ctx.ctrl, cards.length);
            },
          ),
        ),
      ),
    );
    const full = (game: G, me: number) => game.players[me].graveyard.length >= 7;
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          if (!full(game, ctx.ctrl)) return;
          const card = player.graveyard[Math.floor(game.rng() * player.graveyard.length)];
          game.move(card, 'exile');
          game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn });
          game.event(`${player.name} exiles ${card.name} at random from their graveyard and may play it this turn.`);
        }),
      ),
      { when: (game, source, event) => event.perm === source && full(game, source.ctrl) },
    );
  });
  defineCard('Twin Bolt', cardDef => {
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [{ zone: 'any' }, { zone: 'any', optional: true }],
        // Each target is dealt at least 1 damage, so two targets split the 2 evenly and one target takes it all.
        fn((game, ctx) => {
          const share = 2 / aimedAt(ctx);
          for (const id of chosen(ctx)) game.exec({ op: 'damage', n: share, t: ctx.targets.indexOf(id) }, ctx);
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Underfoot Underdogs', cardDef => {
    const row = rowOf(cardDef, "can't be blocked");
    ability(
      cardDef,
      row,
      { mana: '{1}', tap: true },
      makeMode(
        after(row),
        [
          pickOf(
            'a creature you control with power 2 or less',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) <= 2,
          ),
        ],
        { op: 'pump', t: 0, p: 0, tt: 0, kws: ["can't be blocked"] },
      ),
    );
  });
  defineCard('Unsparing Boltcaster', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [
          // Read from the turn's damage record, so damage that has been removed, or dealt as -1/-1 counters, still counts.
          pickOf(
            'a creature an opponent controls that was dealt damage this turn',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl &&
              game.isCreature(permanent) &&
              game.turnLog.damage.some((record: any) => record.perm === permanent.id && record.n > 0),
          ),
        ],
        { op: 'damage', n: 5, t: 0 },
      ),
    ),
  );
  defineCard('War Effort', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(rowOf(cardDef, 'Whenever you attack')),
        [],
        fn((game, ctx) => raiseWarriors(game, ctx, 1)),
      ),
    ),
  );
  defineCard('Wild Ride', harmonize);
  defineCard("Zurgo's Vanguard", cardDef => {
    mobilize(cardDef, 1);
    hooks(cardDef).base = (game, permanent) => [creatures(game, permanent.ctrl).length, cardDef.toughness ?? 0];
  });

  // ------------------------------------------------------------------ green

  const ANY_COLOR = ['W', 'U', 'B', 'R', 'G'];
  const yourCreature = (optional = false) => battlefield('creature you control', { optional });
  // "Distribute N +1/+1 counters among one, two, or three target creatures you control": one counter each, and
  // the player places whatever is left over when fewer targets were chosen.
  const distribute = (game: G, ctx: Ctx, n: number) => {
    const group = chosen(ctx)
      .map(id => game.perm(id))
      .filter(Boolean);
    if (!group.length) return;
    for (const permanent of group) game.putCounters(permanent, '+1/+1', 1);
    const spare = (left: number) => {
      if (left <= 0) return;
      game.pickPerms(
        ctx.ctrl,
        `Choose the creature that gets another +1/+1 counter (${left} left to place).`,
        group.filter((permanent: any) => game.here(permanent)),
        1,
        1,
        ([permanent]: any[]) => {
          if (!permanent) return;
          game.putCounters(permanent, '+1/+1', 1);
          game.queue.unshift(() => spare(left - 1));
        },
      );
    };
    // ponytail: the counters beyond one each are placed on resolution among the targets still legal, where the rules
    // have them divided as the spell is cast; that differs only when a target given two of three has become illegal.
    spare(n - aimedAt(ctx));
  };
  const landCards = (game: G, me: number) =>
    game.players[me].graveyard.filter((card: any) => isLand(def(card.name))).length;

  defineCard('Ainok Wayfarer', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const milled = millCards(game, ctx.ctrl, 3).filter(
            (card: any) => isLand(def(card.name)) && game.players[ctx.ctrl].graveyard.includes(card),
          );
          game.pickCards(
            ctx.ctrl,
            'You may put a land card from among the milled cards into your hand. If you take none, this creature gets a +1/+1 counter.',
            milled,
            0,
            1,
            ([card]: any[]) => {
              const source = game.perm(ctx.source);
              if (card) game.move(card, 'hand');
              else if (source) game.putCounters(source, '+1/+1', 1);
            },
          );
        }),
      ),
    ),
  );
  // "Whenever one or more cards leave your graveyard during your turn, ..."
  const leavesGraveyard = (cardDef: CardDef, mode: Mode, once = false) =>
    trig(cardDef, 'leftGraveyard', mode, {
      once,
      when: (game, source, event) => yours(game, source, event) && game.active === source.ctrl,
    });
  defineCard('Attuned Hunter', cardDef =>
    leavesGraveyard(cardDef, makeMode(rest(rowOf(cardDef, 'leave your graveyard')), [], counters('+1/+1', 1, 'self'))),
  );
  defineCard('Claim Territory', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const found: any[] = [];
          search(
            game,
            ctx.ctrl,
            'up to two basic Forest cards',
            card => basicLand(card) && card.subtypes.includes('Forest'),
            card => found.push(card),
            2,
            () => {
              if (found.length === 1) game.enter(found[0], ctx.ctrl, { tapped: true });
              if (found.length < 2) return;
              // Two cards with one name are alike, so there is nothing to choose between them.
              const [first, second] = found;
              game.enter(first, ctx.ctrl, { tapped: true });
              player.hand.push(second);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Bloomvine Regent // Claim Territory', cardDef =>
    trig(cardDef, 'enters', makeMode(rest(rowOf(cardDef, 'you gain 3 life')), [], { op: 'life', n: 3 }), {
      when: (game, source, event) =>
        event.perm === source || (event.perm.ctrl === source.ctrl && isDragon(game, event.perm)),
    }),
  );
  defineCard('Champion of Dusan', cardDef => renew(cardDef, [creature()], counters('+1/+1'), counters('trample')));
  defineCard('Craterhoof Behemoth', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const team = creatures(game, ctx.ctrl);
          for (const permanent of team) eot(permanent, { p: team.length, t: team.length, kws: ['trample'] });
        }),
      ),
    ),
  );
  defineCard('Dusyut Earthcarver', cardDef =>
    trig(cardDef, 'etb', makeMode(rest(rowOf(cardDef, 'endures')), [], endures(3))),
  );
  defineCard('Encroaching Dragonstorm', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'When ~ enters')),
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
    );
    dragonstorm(cardDef);
  });
  defineCard('Herd Heirloom', cardDef => {
    cardDef.mana = [{ colors: ANY_COLOR, only: 'creature' }];
    const row = rowOf(cardDef, 'Until end of turn');
    const given = row.split('"')[1];
    ability(
      cardDef,
      row,
      { tap: true },
      makeMode(
        after(row),
        [
          pickOf(
            'a creature you control with power 4 or greater',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && game.isCreature(permanent) && game.power(permanent) >= 4,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          eot(permanent, { kws: ['trample'] });
          game.turnTrigs.push({
            on: 'combatDamage',
            test: (event: any) => event.perm === permanent,
            ctrl: permanent.ctrl,
            name: game.defOf(permanent).name,
            text: rest(given),
            fn: () => game.draw(permanent.ctrl, 1),
          });
        }),
      ),
    );
  });
  defineCard('Inspirited Vanguard', cardDef => {
    const mode = () => makeMode(rest(rowOf(cardDef, 'endures')), [], endures(2));
    trig(cardDef, 'etb', mode());
    trig(cardDef, 'attacks', mode());
  });
  defineCard('Knockout Maneuver', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [yourCreature(), battlefield('creature an opponent controls')],
        counters('+1/+1', 1, 0),
        fn((game, ctx) => {
          const [mine0, theirs] = ctx.targets.map((id: string | null) => game.perm(id));
          if (mine0 && theirs) game.damagePerm(theirs, game.power(mine0), game.kws(mine0), mine0.ctrl, mine0);
        }),
      ),
    ),
  );
  defineCard('Lasyd Prowler', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const n = game.lands(ctx.ctrl).length;
          if (n) game.may(ctx.ctrl, `${ctx.name}: mill ${n} card(s)?`, () => millCards(game, ctx.ctrl, n));
        }),
      ),
    );
    renew(
      cardDef,
      [creature()],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) game.putCounters(permanent, '+1/+1', landCards(game, ctx.ctrl));
      }),
    );
  });
  defineCard("Nature's Rhythm", cardDef => {
    harmonize(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Search your library'),
        [],
        fn((game, ctx) =>
          search(
            game,
            ctx.ctrl,
            `a creature card with mana value ${ctx.x ?? 0} or less`,
            found => isCreatureCard(found) && found.mv <= (ctx.x ?? 0),
            card => game.enter(card, ctx.ctrl),
          ),
        ),
      ),
    );
  });
  defineCard('Piercing Exhale', cardDef => {
    mayBehold(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'deals damage equal to its power'),
        [yourCreature(), battlefield('creature or planeswalker')],
        fn((game, ctx) => {
          const [source, victim] = ctx.targets.map((id: string | null) => game.perm(id));
          if (source && victim) game.damagePerm(victim, game.power(source), game.kws(source), source.ctrl, source);
          if (ctx.kicked) game.exec({ op: 'surveil', n: 2 }, ctx);
        }),
      ),
    );
  });
  defineCard('Rite of Renewal', cardDef => {
    const own = () =>
      buried('a permanent card in your graveyard', (_game, _card, found) => isPermanent(found), 'yours', true);
    const theirs = () => buried("a card in the targeted player's graveyard", () => true, 'any', true);
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [own(), own(), { zone: 'player' }, theirs(), theirs(), theirs(), theirs()],
        { op: 'raise', t: 0 },
        { op: 'raise', t: 1 },
        fn((game, ctx) => {
          if (ctx.item) ctx.item.exileAfter = true;
          if (!ctx.targets[2]) return;
          const player = game.players[+ctx.targets[2].slice(1)];
          const cards = ctx.targets
            .slice(3)
            .map((id: string | null) => player.graveyard.find((card: any) => card.id === id))
            .filter(Boolean);
          for (const card of cards) game.move(card, 'bottom');
          game.shuffle(player.library);
          game.event(`${player.name} shuffles ${names(cards)} from their graveyard into their library.`);
        }),
      ),
    );
    distinct(cardDef);
    const unique = hooks(cardDef).check!;
    hooks(cardDef).check = (game, playerIndex, choice) => {
      const player = game.players[+(choice.targets[2] ?? 'P0').slice(1)];
      const stray = choice.targets.slice(3).some(id => id && !player.graveyard.some((card: any) => card.id === id));
      return stray
        ? "The cards to shuffle away must all be in the targeted player's graveyard."
        : unique(game, playerIndex, choice);
    };
  });
  defineCard("Roamer's Routine", harmonize);
  defineCard('Sage of the Fang', cardDef =>
    renew(
      cardDef,
      [creature()],
      counters('+1/+1'),
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) game.putCounters(permanent, '+1/+1', permanent.counters['+1/+1'] ?? 0);
      }),
    ),
  );
  defineCard('Sagu Pummeler', cardDef => renew(cardDef, [creature()], counters('+1/+1', 2), counters('reach')));
  defineCard('Surrak, Elusive Hunter', cardDef => {
    const draw = makeMode(rowOf(cardDef, 'becomes the target'), [], { op: 'draw', n: 1 });
    // A creature on the battlefield and a creature spell on the stack raise different events.
    trig(cardDef, 'targeted', draw, {
      when: (game, source, event) =>
        event.by !== source.ctrl && event.perm.ctrl === source.ctrl && game.isCreature(event.perm),
    });
    trig(cardDef, 'spellTargeted', draw, {
      when: (_game, source, event) =>
        event.by !== source.ctrl &&
        event.item.ctrl === source.ctrl &&
        !!event.item.card &&
        isCreatureCard(def(event.item.face ?? event.item.card.name)),
    });
  });
  defineCard('Synchronized Charge', cardDef => {
    harmonize(cardDef);
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Distribute'),
        [yourCreature(), yourCreature(true)],
        fn((game, ctx) => {
          distribute(game, ctx, 2);
          game.queue.push(() => {
            for (const permanent of creatures(game, ctx.ctrl).filter(hasCounter)) {
              eot(permanent, { kws: ['vigilance', 'trample'] });
            }
          });
        }),
      ),
    );
    distinct(cardDef);
  });
  defineCard('Trade Route Envoy', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const before = game.players[ctx.ctrl].stats.drawn ?? 0;
          if (countered(game, ctx.ctrl)) game.draw(ctx.ctrl, 1);
          const source = game.perm(ctx.source);
          if (source && (game.players[ctx.ctrl].stats.drawn ?? 0) === before) game.putCounters(source, '+1/+1', 1);
        }),
      ),
    ),
  );
  defineCard('Traveling Botanist', cardDef =>
    trig(
      cardDef,
      'tapped',
      makeMode(
        rest(rowOf(cardDef, 'becomes tapped')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const [card] = player.library;
          if (!card) return;
          const bury = () =>
            game.may(
              ctx.ctrl,
              `Put ${card.name} into your graveyard? Otherwise it stays on top of your library.`,
              () => {
                if (player.library[0] === card) game.bury(player.library.shift());
              },
            );
          if (!isLand(def(card.name))) {
            bury();
            return;
          }
          game.may(
            ctx.ctrl,
            `The top card of your library is ${card.name}. Reveal it and put it into your hand?`,
            () => {
              game.event(`${player.name} reveals ${card.name}.`);
              game.move(card, 'hand');
            },
            bury,
          );
        }),
      ),
    ),
  );
  // The permanent whose ability an event triggered, kept so the ability can still read it after it has left.
  const heard = new WeakMap<object, Map<string, any>>();
  const remember = (event: object, source: any) => {
    if (!heard.has(event)) heard.set(event, new Map());
    heard.get(event)!.set(source.id, source);
    return true;
  };
  const sourceOf = (game: G, ctx: Ctx) => game.perm(ctx.source) ?? heard.get(ctx.ev)?.get(ctx.source ?? '');
  const counterCount = (permanent: any): number =>
    Object.values((permanent?.counters ?? {}) as Record<string, number>).reduce((total, count) => total + count, 0);
  defineCard('Warden of the Grove', cardDef =>
    trig(
      cardDef,
      'creatureEnters',
      makeMode(
        rest(rowOf(cardDef, 'endures X')),
        [],
        fn((game, ctx) => endure(game, ctx, ctx.ev.perm, counterCount(sourceOf(game, ctx)))),
      ),
      {
        when: (_game, source, event) =>
          event.perm !== source && event.perm.ctrl === source.ctrl && !event.perm.token && remember(event, source),
      },
    ),
  );

  // ------------------------------------------------------------------ multicolour

  const total = (game: G, me: number) =>
    creatures(game, me).reduce((sum: number, permanent: any) => sum + game.toughness(permanent), 0);
  const playerOf = (ref: string | null | undefined) => +(ref ?? 'P0').slice(1);
  // A Saga's chapter line, and what the chapter does.
  const chapterRow = (cardDef: CardDef, label: string) => {
    const found = tidy(cardDef)
      .split('\n')
      .find(row => row.startsWith(`${label} — `));
    if (found === undefined) throw new Error(`hand-written card: ${cardDef.name} has no chapter ${label}`);
    return found.slice(label.length + 3);
  };
  // A Siege: its controller chooses one of two clans as it enters, and the choice is kept on the permanent.
  const siege = (cardDef: CardDef) => {
    const clans = rowOf(cardDef, 'choose ')
      .match(/choose (\w+) or (\w+)/)!
      .slice(1);
    hooks(cardDef).asEnters = (game, ctrl, enter) =>
      game.choose(
        ctrl,
        rowOf(cardDef, 'choose '),
        clans.map(clan => ({
          id: clan,
          label: `${clan}: ${after(rowOf(cardDef, `• ${clan} — `).replace(' — ', ': '))}`,
        })),
        1,
        1,
        ([clan]: string[]) => {
          enter().note = clan;
          game.event(`${game.pname(ctrl)} chooses ${clan}.`);
        },
      );
    return (clan: string) => rowOf(cardDef, `• ${clan} — `).split(' — ')[1];
  };
  const chose =
    (clan: string, test: (game: G, source: any, event: any) => boolean = yours) =>
    (game: G, source: any, event: any) =>
      source.note === clan && test(game, source, event);
  // An ability that triggers for the rest of the turn and takes targets each time. The engine's own turn-long
  // triggers take none, so this one listens through their test and queues an ordinary triggered ability itself.
  const thisTurn = (game: G, ctx: Ctx, on: string, test: (event: any) => boolean, mode: Mode) =>
    game.turnTrigs.push({
      on,
      test: (event: any) => {
        if (test(event)) {
          game.trigQ.push({
            id: game.newId('t'),
            ctrl: ctx.ctrl,
            source: '',
            name: ctx.name.replace(/ (trigger|ability)$/, ''),
            kws: new Set(),
            trig: { on: 'reflex', modes: [mode] },
            ev: event,
          });
        }
        return false;
      },
      ctrl: ctx.ctrl,
      name: ctx.name,
      text: mode.text,
      fn: () => {},
    });
  const double = (game: G, permanent: any) =>
    eot(permanent, { p: game.power(permanent), t: game.toughness(permanent) });
  const monument = (cardDef: CardDef, ...types: string[]) =>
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
            `a basic ${types.join(', ')} card`.replace(/, (\w+) card$/, ', or $1 card'),
            found => basicLand(found) && types.some(type => found.subtypes.includes(type)),
            card => {
              game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
              game.players[ctx.ctrl].hand.push(card);
            },
          ),
        ),
      ),
    );
  // A monument's second ability: mana, {T} and sacrificing it, at sorcery speed. The ones that only create tokens
  // the compiler makes from their text, so only Abzan's and Mardu's are written here.
  const monumentAbility = (cardDef: CardDef, ...effects: Effect[]) => {
    const row = rowOf(cardDef, 'Sacrifice ~');
    const text = after(row).replace(' Activate only as a sorcery.', '');
    ability(cardDef, row, { mana: row.split(',')[0], tap: true, sac: true }, makeMode(text, [], ...effects), {
      sorcery: true,
    });
  };

  defineCard('Armament Dragon', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [yourCreature(), yourCreature(true), yourCreature(true)].map(spec => ({ ...spec, group: 'distribute' })),
        fn((game, ctx) => distribute(game, ctx, 3)),
      ),
    ),
  );
  defineCard('Auroral Procession', cardDef =>
    spell(cardDef, makeMode(tidy(cardDef), [buried('a card in your graveyard', () => true)], { op: 'raise', t: 0 })),
  );
  defineCard('Betor, Kin to All', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(rowOf(cardDef, 'end step')),
        [],
        fn((game, ctx) => {
          if (total(game, ctx.ctrl) >= 10) game.draw(ctx.ctrl, 1);
          if (total(game, ctx.ctrl) >= 20) for (const permanent of creatures(game, ctx.ctrl)) game.untap(permanent);
          if (total(game, ctx.ctrl) >= 40) {
            const opp = game.players[1 - ctx.ctrl];
            game.life(1 - ctx.ctrl, -Math.ceil(opp.life / 2));
          }
        }),
      ),
      { when: (game, source, event) => yours(game, source, event) && total(game, source.ctrl) >= 10 },
    ),
  );
  defineCard('Bone-Cairn Butcher', cardDef => {
    mobilize(cardDef, 2);
    attackingTokens(cardDef, 'deathtouch');
  });
  defineCard('Call the Spirit Dragons', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl && isDragon(game, permanent) && { kws: ['indestructible'] },
    );
    const colorNames: Record<string, string> = { W: 'white', U: 'blue', B: 'black', R: 'red', G: 'green' };
    trig(
      cardDef,
      'upkeep',
      makeMode(
        rest(rowOf(cardDef, 'upkeep')),
        [],
        fn((game, ctx) => {
          const got = new Set<any>();
          const next = (i: number) => {
            if (i === ANY_COLOR.length) {
              if (got.size >= 5) {
                game.win(ctx.ctrl, `${ctx.name.replace(/ trigger$/, '')} put +1/+1 counters on five Dragons.`);
              }
              return;
            }
            const dragons = mine(
              game,
              ctx.ctrl,
              permanent => isDragon(game, permanent) && game.colorsOf(permanent).includes(ANY_COLOR[i]),
            );
            game.pickPerms(
              ctx.ctrl,
              `Choose a ${colorNames[ANY_COLOR[i]]} Dragon you control to put a +1/+1 counter on.`,
              dragons,
              1,
              1,
              ([dragon]: any[]) => {
                if (dragon) {
                  game.putCounters(dragon, '+1/+1', 1);
                  got.add(dragon);
                }
                game.queue.unshift(() => next(i + 1));
              },
            );
          };
          next(0);
        }),
      ),
    );
  });
  defineCard('Cori Mountain Stalwart', cardDef => {
    flurry(
      cardDef,
      makeMode(rest(rowOf(cardDef, 'Flurry')), [], { op: 'damage', each: 'opp', n: 2 }, { op: 'life', n: 2 }),
    );
  });
  defineCard('Death Begets Life', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const doomed = game.battlefield.filter(
            (permanent: any) => game.isCreature(permanent) || game.hasType(permanent, 'enchantment'),
          );
          game.destroyAll(doomed);
          game.draw(ctx.ctrl, doomed.filter((permanent: any) => !game.here(permanent)).length);
        }),
      ),
    ),
  );
  defineCard('Petty Revenge', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [
          pickOf(
            'a creature with power 3 or less',
            (game, permanent) => game.isCreature(permanent) && game.power(permanent) <= 3,
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    ),
  );
  defineCard('Disruptive Stormbrood // Petty Revenge', () => {});
  defineCard('Dragonback Assault', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'When ~ enters')),
        [],
        fn((game, ctx) => {
          for (const permanent of [...game.battlefield]) {
            if (game.isCreature(permanent) || game.hasType(permanent, 'planeswalker')) {
              game.damagePerm(permanent, 3, ctx.kws, ctx.ctrl, game.dealer(ctx));
            }
          }
        }),
      ),
    ),
  );
  defineCard('Dragonclaw Strike', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [yourCreature(), battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const [fighter, other] = ctx.targets.map((id: string | null) => game.perm(id));
          if (!fighter) return;
          double(game, fighter);
          if (other) game.exec({ op: 'fight', t: 0, t2: 1 }, ctx);
        }),
      ),
    ),
  );
  defineCard('Effortless Master', cardDef => {
    hooks(cardDef).entering = (game, permanent) => {
      if (spellsCast(game, permanent.ctrl) >= 2) game.putCounters(permanent, '+1/+1', 2);
    };
  });
  defineCard('Eshki Dragonclaw', cardDef => {
    const both2 = (game: G, me: number) => {
      const { spells = 0, noncreature = 0 } = game.players[me].stats;
      return noncreature > 0 && spells > noncreature;
    };
    trig(
      cardDef,
      'combat',
      makeMode(
        rest(rowOf(cardDef, 'beginning of combat')),
        [],
        fn((game, ctx) => {
          if (!both2(game, ctx.ctrl)) return;
          game.draw(ctx.ctrl, 1);
          const source = game.perm(ctx.source);
          if (source) game.putCounters(source, '+1/+1', 2);
        }),
      ),
      { when: (game, source, event) => yours(game, source, event) && both2(game, source.ctrl) },
    );
  });
  defineCard("Fangkeeper's Familiar", cardDef => {
    const [gain, smash, counter] = bullets(cardDef);
    trig(cardDef, 'etb', [
      makeMode(gain, [], { op: 'life', n: 3 }, { op: 'surveil', n: 3 }),
      scripted(smash),
      makeMode(counter, [{ zone: 'stack', filter: { types: ['creature'] } }], { op: 'counter', t: 0 }),
    ]);
  });
  defineCard('Felothar, Dawn of the Abzan', cardDef => {
    const row = rowOf(cardDef, 'When you do');
    const then = sentence(row, 'When you do');
    const mode = () =>
      makeMode(
        rest(row),
        [],
        fn((game, ctx) =>
          game.pickPerms(
            ctx.ctrl,
            'You may sacrifice a nonland permanent.',
            mine(
              game,
              ctx.ctrl,
              permanent =>
                !game.hasType(permanent, 'land') && !game.hasType(permanent, 'emblem') && game.canSacrifice(permanent),
            ),
            0,
            1,
            ([gone]: any[]) => {
              if (!gone || !game.sacrifice(gone)) return;
              reflex(game, ctx, makeMode(rest(then), [], { op: 'counters', n: 1, team: true, kind: '+1/+1' }));
            },
          ),
        ),
      );
    trig(cardDef, 'etb', mode());
    trig(cardDef, 'attacks', mode());
  });
  defineCard('Flamehold Grappler', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          let spent = false;
          game.turnTrigs.push({
            on: 'cast',
            test: (event: any) => {
              if (spent || event.player !== ctx.ctrl) return false;
              spent = true;
              return true;
            },
            ctrl: ctx.ctrl,
            name: ctx.name.replace(/ trigger$/, ''),
            text: 'Copy that spell. You may choose new targets for the copy.',
            // CR 707.10c: the copy is made even when the spell has left the stack, from what it last was.
            fn: (event: any) => game.copySpell(event.item, ctx.ctrl),
          });
        }),
      ),
    ),
  );
  // One event for each combat damage step in which creatures of one player dealt damage to a player.
  const damageSteps = new WeakMap<object, Set<string>>();
  const firstHit = (game: G, source: any, event: any) => {
    if (!game.combat || event.perm.ctrl !== source.ctrl) return false;
    if (!damageSteps.has(game.combat)) damageSteps.set(game.combat, new Set());
    const key = `${source.id}:${game.fsStage}`;
    if (damageSteps.get(game.combat)!.has(key)) return false;
    damageSteps.get(game.combat)!.add(key);
    return true;
  };
  defineCard('Frostcliff Siege', cardDef => {
    const text = siege(cardDef);
    trig(cardDef, 'combatDamage', makeMode(rest(text('Jeskai')), [], { op: 'draw', n: 1 }), {
      when: chose('Jeskai', firstHit),
    });
    boost(
      cardDef,
      (game, source, permanent) =>
        source.note === 'Temur' &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) && { p: 1, kws: ['trample', 'haste'] },
    );
  });
  defineCard('Glacial Dragonhunt', cardDef => {
    harmonize(cardDef);
    const row = rowOf(cardDef, 'Draw a card');
    const then = sentence(row, 'When you discard');
    spell(
      cardDef,
      makeMode(
        row,
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) =>
          game.pickCards(
            ctx.ctrl,
            'You may discard a card.',
            [...game.players[ctx.ctrl].hand],
            0,
            1,
            ([card]: any[]) => {
              if (!card) return;
              game.discardCards(ctx.ctrl, [card]);
              if (isLand(def(card.name))) return;
              reflex(game, ctx, makeMode(rest(then), [creature()], { op: 'damage', n: 3, t: 0 }));
            },
          ),
        ),
      ),
    );
  });
  defineCard('Glacierwood Siege', cardDef => {
    const text = siege(cardDef);
    trig(
      cardDef,
      'cast',
      makeMode(
        rest(text('Temur')),
        [{ zone: 'player' }],
        fn((game, ctx) => millCards(game, playerOf(ctx.targets[0]), 4)),
      ),
      { when: chose('Temur', (game, source, event) => yours(game, source, event) && isSpellCard(event.d)) },
    );
    hooks(cardDef).permit = (game, source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      return source.note === 'Sultai'
        ? graveyard
            .filter((card: any) => isLand(def(card.name)))
            .map((card: any) => ({ c: card, zone: graveyard, landOnly: true }))
        : [];
    };
  });
  defineCard('Gurmag Nightwatch', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. You may put one of them back on top of your library; the rest go to your graveyard.`,
            top,
            0,
            1,
            (cards: any[]) => {
              player.library.unshift(...cards);
              for (const gone of top.filter((card: any) => !cards.includes(card))) game.bury(gone);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Hardened Tactician', cardDef => {
    const row = rowOf(cardDef, 'Sacrifice a token');
    ability(
      cardDef,
      row,
      { mana: '{1}', extra: sacCost('a token', (_game, other) => other.token) },
      makeMode(after(row), [], { op: 'draw', n: 1 }),
    );
  });
  defineCard('Hollowmurk Siege', cardDef => {
    const text = siege(cardDef);
    trig(
      cardDef,
      'countersPut',
      makeMode(rest(text('Sultai')).replace(' This ability triggers only once each turn.', ''), [], {
        op: 'draw',
        n: 1,
      }),
      {
        once: true,
        when: chose('Sultai', (game, source, event) => event.perm.ctrl === source.ctrl && game.isCreature(event.perm)),
      },
    );
    trig(
      cardDef,
      'attackAny',
      makeMode(rest(text('Abzan')), [battlefield('attacking creature')], counters('+1/+1'), {
        op: 'pump',
        t: 0,
        p: 0,
        tt: 0,
        kws: ['menace'],
      }),
      { when: chose('Abzan') },
    );
  });
  defineCard('Host of the Hereafter', cardDef =>
    trig(
      cardDef,
      'creatureDies',
      makeMode(
        rest(rowOf(cardDef, 'dies')),
        [yourCreature(true)],
        fn((game, ctx) => {
          const to = game.perm(ctx.targets[0]);
          if (!to) return;
          for (const [kind, n] of Object.entries(ctx.ev.perm.counters as Record<string, number>)) {
            if (n > 0) game.putCounters(to, kind, n);
          }
        }),
      ),
      { when: (_game, source, event) => event.perm.ctrl === source.ctrl && hasCounter(event.perm) },
    ),
  );
  defineCard('Inevitable Defeat', cardDef => {
    cardDef.uncounterable = true;
    spell(
      cardDef,
      makeMode(
        rowOf(cardDef, 'Exile target'),
        [battlefield('nonland permanent')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          const loser = permanent.ctrl;
          game.leave(permanent, 'exile');
          game.life(loser, -3);
          game.life(ctx.ctrl, 3);
        }),
      ),
    );
  });
  defineCard('Jeskai Revelation', cardDef => {
    const monks = scripted(sentence(tidy(cardDef), 'Monk'));
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [
          {
            zone: 'bf',
            desc: 'a spell on the stack or a permanent',
            pick: (game: G, ctrl: number) => [
              ...game.stack.filter((item: any) => item.kind === 'spell').map((item: any) => item.id),
              ...game.battlefield
                .filter((permanent: any) => !game.hasType(permanent, 'emblem') && canTarget(game, ctrl, permanent))
                .map((permanent: any) => permanent.id),
            ],
          },
          { zone: 'any' },
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
          if (permanent) game.leave(permanent, 'hand');
          if (!item) return;
          game.stack = game.stack.filter((entry: any) => entry !== item);
          // A spell cast with flashback or harmonize is exiled instead of going anywhere else (CR 702.34a).
          const to = item.exileAfter ? 'exile' : 'hand';
          if (item.card && !item.copy) game.players[item.card.owner][to].push(item.card);
          game.event(`${item.name} ${item.exileAfter ? 'is exiled' : "returns to its owner's hand"}.`);
        }),
        { op: 'damage', n: 4, t: 1 },
        ...monks.effects,
        { op: 'draw', n: 2 },
        { op: 'life', n: 4 },
      ),
    );
  });
  defineCard('Kheru Goldkeeper', cardDef => {
    leavesGraveyard(
      cardDef,
      makeMode(
        rest(rowOf(cardDef, 'leave your graveyard')),
        [],
        fn((game, ctx) => treasure(game, ctx.ctrl)),
      ),
    );
    renew(cardDef, [creature()], counters('+1/+1', 2), counters('flying'));
  });
  defineCard('Kishla Skimmer', cardDef =>
    leavesGraveyard(
      cardDef,
      makeMode(
        rest(rowOf(cardDef, 'leaves your graveyard')).replace(' This ability triggers only once each turn.', ''),
        [],
        { op: 'draw', n: 1 },
      ),
      true,
    ),
  );
  defineCard('Kotis, the Fangkeeper', cardDef =>
    trig(
      cardDef,
      'combatDamage',
      makeMode(
        rest(rowOf(cardDef, 'combat damage')),
        [],
        fn((game, ctx) => {
          const { n, player: hurt } = ctx.ev;
          const player = game.players[hurt];
          const cards = player.library.splice(0, n);
          player.exile.push(...cards);
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          // One spell at a time, each with mana value X or less, until the player stops.
          const offer = (left: any[]) =>
            game.pickCards(
              ctx.ctrl,
              `You may cast one of these without paying its mana cost (mana value ${n} or less). Choose none to stop.`,
              left.filter(
                (card: any) => !isLand(def(card.name)) && def(card.name).mv <= n && player.exile.includes(card),
              ),
              0,
              1,
              ([card]: any[]) => {
                if (!card) return;
                game.castFree(ctx.ctrl, card);
                game.queue.unshift(() => offer(left.filter(other => other !== card)));
              },
            );
          offer(cards);
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    ),
  );
  defineCard('Lie in Wait', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [buried('a creature card in your graveyard', (_game, _card, found) => isCreatureCard(found)), creature()],
        fn((game, ctx) => {
          // CR 608.2b: a card that has become an illegal target still tells the spell its power.
          const id = ctx.item?.targets?.[0] ?? ctx.targets[0];
          const card =
            game.gyCard(id) ??
            game.players
              .flatMap((player: any) => [...player.hand, ...player.exile, ...player.library])
              .find((other: any) => other.id === id) ??
            game.battlefield.find((permanent: any) => permanent.card.id === id)?.card;
          game.exec({ op: 'raise', t: 0 }, ctx);
          if (card) game.exec({ op: 'damage', n: Math.max(0, cardPower(game, card)), t: 1 }, ctx);
        }),
      ),
    ),
  );
  defineCard('Lotuslight Dancers', cardDef => {
    const wanted: [string, string][] = [
      ['B', 'a black card'],
      ['G', 'a green card'],
      ['U', 'a blue card'],
    ];
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const next = (i: number) => {
            if (i === wanted.length) return;
            search(
              game,
              ctx.ctrl,
              wanted[i][1],
              found => found.colors.includes(wanted[i][0]),
              card => game.bury(card),
              1,
              () => game.queue.unshift(() => next(i + 1)),
            );
          };
          next(0);
        }),
      ),
    );
  });
  defineCard('Mammoth Bellow', harmonize);
  defineCard('Mardu Siegebreaker', cardDef => {
    cardDef.triggers = []; // the compiled exile trigger is replaced, so the creature is exiled once
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'bf', optional: true, filter: { types: ['creature'], ctrl: 'you', other: true } }],
        fn((game, ctx) => {
          const source = game.perm(ctx.source);
          const permanent = game.perm(ctx.targets[0]);
          if (!source || !permanent) return;
          const { card, token } = permanent;
          game.leave(permanent, 'exile');
          if (token) return;
          // CR 400.7: the card that was exiled, not the card once it has left exile and come back.
          const ref = game.ref(card);
          source.held = [card];
          source.exiled = ref;
          (source.onLeave ??= []).push(() => {
            if (game.same(ref) && game.take(card)) game.enter(card, card.owner);
          });
        }),
      ),
    );
    trig(
      cardDef,
      'attacks',
      makeMode(
        rest(rowOf(cardDef, 'attacks')),
        [],
        fn((game, ctx) => {
          const ref = sourceOf(game, ctx)?.exiled;
          if (!game.same(ref)) return;
          const { card } = ref;
          // One opponent, so one token.
          game.copyToken(card.name, ctx.ctrl, { tapped: true }, (token: any) => {
            joinAttack(game, token);
            game.later(
              ctx.ctrl,
              ctx.name,
              'Sacrifice the token copy.',
              () => {
                if (game.here(token)) game.sacrifice(token);
              },
              ctx.ctrl,
            );
          });
        }),
      ),
      { when: (_game, source, event) => event.perm === source && remember(event, source) },
    );
  });
  defineCard('Marshal of the Lost', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        rest(rowOf(cardDef, 'Whenever you attack')),
        [creature()],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const n = attackers(game).length;
          if (permanent) eot(permanent, { p: n, t: n });
        }),
      ),
    ),
  );
  defineCard('Monastery Messenger', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [
          buried(
            'a noncreature, nonland card in your graveyard',
            (_game, _card, found) => !isCreatureCard(found) && !isLand(found),
            'yours',
            true,
          ),
        ],
        { op: 'gyTop', t: 0 },
      ),
    ),
  );
  defineCard('Narset, Jeskai Waymaster', cardDef =>
    trig(
      cardDef,
      'endStep',
      makeMode(
        rest(rowOf(cardDef, 'end step')),
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, `${ctx.name}: discard your hand and draw ${spellsCast(game, ctx.ctrl)} card(s)?`, () => {
            game.discardCards(ctx.ctrl, [...game.players[ctx.ctrl].hand]);
            game.draw(ctx.ctrl, spellsCast(game, ctx.ctrl));
          }),
        ),
      ),
    ),
  );
  defineCard('Perennation', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [buried('a permanent card in your graveyard', (_game, _card, found) => isPermanent(found))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card && game.take(card)) putOnto(game, card, ctx.ctrl, { counters: { hexproof: 1, indestructible: 1 } });
        }),
      ),
    ),
  );
  defineCard('Purging Stormbrood // Absorb Essence', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [battlefield('creature', { optional: true })],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) return;
          permanent.counters = {};
          game.event(`All counters are removed from ${game.label(permanent)}.`);
        }),
      ),
    ),
  );
  defineCard("Rakshasa's Bargain", cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 4);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose two to put into your hand; the rest go to your graveyard.`,
            top,
            2,
            2,
            (cards: any[]) => {
              player.hand.push(...cards);
              for (const gone of top.filter((card: any) => !cards.includes(card))) game.bury(gone);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Rediscover the Way', cardDef => {
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapterRow(cardDef, 'I, II'),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const top = player.library.splice(0, 3);
          game.pickCards(
            ctx.ctrl,
            `You look at ${names(top)}. Choose one to put into your hand; the rest go on the bottom of your library.`,
            top,
            1,
            1,
            (cards: any[]) => {
              player.hand.push(...cards);
              const others = top.filter((card: any) => !cards.includes(card));
              if (others.length < 2) {
                player.library.push(...others);
                return;
              }
              game.choose(
                ctx.ctrl,
                'List these cards in the order they go on the bottom of your library, the first one uppermost.',
                others.map((card: any) => ({ id: card.id, label: card.name })),
                others.length,
                others.length,
                (ids: string[]) => player.library.push(...ids.map(id => others.find((card: any) => card.id === id))),
              );
            },
          );
        }),
      ),
      { chapters: [1, 2] },
    );
    const third = chapterRow(cardDef, 'III');
    trig(
      cardDef,
      'chapter',
      makeMode(
        third,
        [],
        fn((game, ctx) =>
          thisTurn(
            game,
            ctx,
            'castNoncreature',
            event => event.player === ctx.ctrl,
            makeMode(rest(third), [yourCreature()], { op: 'pump', t: 0, p: 0, tt: 0, kws: ['double strike'] }),
          ),
        ),
      ),
      { chapters: [3] },
    );
  });
  defineCard('Reigning Victor', cardDef => mobilize(cardDef, 1));
  defineCard('Revival of the Ancestors', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapterRow(cardDef, 'II'),
        [yourCreature(), yourCreature(true), yourCreature(true)].map(spec => ({ ...spec, group: 'distribute' })),
        fn((game, ctx) => distribute(game, ctx, 3)),
      ),
      { chapters: [2] },
    ),
  );
  defineCard('Riverwheel Sweep', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef).replace('\n', ' '),
        [creature()],
        { op: 'stun', t: 0, n: 3 },
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          const cards = player.library.splice(0, 2);
          player.exile.push(...cards);
          if (!cards.length) return;
          game.event(`${player.name} exiles ${names(cards)} from the top of their library.`);
          game.pickCards(
            ctx.ctrl,
            'Choose the card you may play until the end of your next turn.',
            cards,
            1,
            1,
            ([card]: any[]) => {
              if (!card) return;
              game.grant(card, { by: ctx.ctrl, zone: 'exile', until: game.turn + (game.active === ctx.ctrl ? 2 : 1) });
              game.event(`${player.name} may play ${card.name} until the end of their next turn.`);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Roar of Endless Song', cardDef =>
    trig(
      cardDef,
      'chapter',
      makeMode(
        chapterRow(cardDef, 'III'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) double(game, permanent);
        }),
      ),
      { chapters: [3] },
    ),
  );
  defineCard('Runescale Stormbrood // Chilling Screech', cardDef =>
    trig(
      cardDef,
      'cast',
      makeMode(rest(rowOf(cardDef, 'Whenever you cast')), [], { op: 'pump', t: 'self', p: 2, tt: 0, kws: [] }),
      {
        when: (game, source, event) => yours(game, source, event) && (!isCreatureCard(event.d) || dragonCard(event.d)),
      },
    ),
  );
  defineCard('Severance Priest', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'opp' }],
        fn((game, ctx) => {
          const player = game.players[playerOf(ctx.targets[0])];
          game.event(`${player.name} reveals their hand: ${names(player.hand)}.`);
          game.pickCards(
            ctx.ctrl,
            `${player.name}'s hand: ${names(player.hand)}. You may choose a nonland card to exile.`,
            player.hand.filter((card: any) => !isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (!card) return;
              game.move(card, 'exile');
              game.event(`${player.name} exiles ${card.name}.`);
              const source = game.perm(ctx.source);
              if (source) (source.held ??= []).push(card);
            },
          );
        }),
      ),
    );
    trig(
      cardDef,
      'leaves',
      makeMode(
        rest(rowOf(cardDef, 'leaves the battlefield')),
        [],
        fn((game, ctx) => {
          for (const card of ctx.ev.perm.held ?? []) {
            const n = def(card.name).mv;
            createNamed(game, card.owner, tokenName('Spirit', n, n, ['W'], ['Spirit'], false, []));
          }
        }),
      ),
      { when: (_game, source, event) => event.perm === source },
    );
  });
  defineCard('Shiko, Paragon of the Way', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [
          buried(
            'a nonland card with mana value 3 or less in your graveyard',
            (_game, _card, found) => !isLand(found) && found.mv <= 3,
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) return;
          game.move(card, 'exile');
          game.event(`${card.name} is exiled from the graveyard.`);
          game.may(ctx.ctrl, `Cast a copy of ${card.name} without paying its mana cost?`, () =>
            game.castFree(ctx.ctrl, game.newCard(card.name, ctx.ctrl), { copy: true }),
          );
        }),
      ),
    ),
  );
  defineCard('Songcrafter Mage', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [buried('an instant or sorcery card in your graveyard', (_game, _card, found) => isSpellCard(found))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) return;
          // The permission the harmonize mechanic reads: cast from the graveyard for the mana cost, then exiled.
          game.grant(card, {
            by: ctx.ctrl,
            zone: 'graveyard',
            until: game.turn,
            cost: def(card.name).cost,
            exile: true,
            harmonize: true,
          });
          game.event(`${card.name} gains harmonize until end of turn.`);
        }),
      ),
    ),
  );
  defineCard('Sonic Shrieker', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'any' }],
        fn((game, ctx) => {
          const ref = ctx.targets[0];
          const hurt = /^P[01]$/.test(ref ?? '') ? playerOf(ref) : undefined;
          const before = hurt === undefined ? 0 : game.players[hurt].life;
          game.exec({ op: 'damage', n: 2, t: 0 }, ctx);
          game.life(ctx.ctrl, 2);
          // ponytail: "was dealt damage" is read from the life total, which every point of damage to a player lowers.
          const dealt = hurt !== undefined && game.players[hurt].life < before + (hurt === ctx.ctrl ? 2 : 0);
          if (dealt) game.queue.unshift(() => game.discard(hurt, 1));
        }),
      ),
    ),
  );
  defineCard('Temur Battlecrier', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex) =>
      playerIndex === source.ctrl && game.active === playerIndex ? -strong(game, playerIndex).length : 0;
  });
  defineCard('Thunder of Unity', cardDef => {
    const later = chapterRow(cardDef, 'II, III');
    trig(
      cardDef,
      'chapter',
      makeMode(
        later,
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'creatureEnters',
            test: (event: any) => event.perm.ctrl === ctx.ctrl,
            ctrl: ctx.ctrl,
            name: ctx.name.replace(/ trigger$/, ''),
            text: rest(later),
            fn: () => {
              game.life(1 - ctx.ctrl, -1);
              game.life(ctx.ctrl, 1);
            },
          }),
        ),
      ),
      { chapters: [2, 3] },
    );
  });
  defineCard('Charring Bite', cardDef =>
    spell(
      cardDef,
      makeMode(
        tidy(cardDef),
        [
          pickOf(
            'a creature without flying',
            (game, permanent) => game.isCreature(permanent) && !game.kws(permanent).has('flying'),
          ),
        ],
        { op: 'damage', n: 5, t: 0 },
      ),
    ),
  );
  defineCard('Twinmaw Stormbrood // Charring Bite', () => {});
  defineCard('Yathan Roadwatcher', cardDef => {
    const row = rowOf(cardDef, 'When you do');
    const then = sentence(row, 'When you do');
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) => {
          if (!millCards(game, ctx.ctrl, 4).length) return;
          reflex(
            game,
            ctx,
            makeMode(
              rest(then),
              [
                buried(
                  'a creature card with mana value 3 or less in your graveyard',
                  (_game, _card, found) => isCreatureCard(found) && found.mv <= 3,
                ),
              ],
              fn((game2, ctx2) => {
                const card = game2.gyCard(ctx2.targets[0]);
                if (card) comeBack(game2, card, ctx2.ctrl);
              }),
            ),
          );
        }),
      ),
      { when: (_game, source, event) => event.perm === source && source.cast?.by === source.ctrl },
    );
  });

  // ------------------------------------------------------------------ artifacts and lands

  defineCard('Abzan Monument', cardDef => {
    monument(cardDef, 'Plains', 'Swamp', 'Forest');
    monumentAbility(
      cardDef,
      fn((game, ctx) => {
        const n = Math.max(0, ...creatures(game, ctx.ctrl).map((permanent: any) => game.toughness(permanent)));
        createNamed(game, ctx.ctrl, tokenName('Spirit', n, n, ['W'], ['Spirit'], false, []));
      }),
    );
  });
  defineCard('Dragonstorm Globe', cardDef => {
    hooks(cardDef).enters = (game, source, permanent) => {
      if (permanent.ctrl === source.ctrl && isDragon(game, permanent)) game.putCounters(permanent, '+1/+1', 1);
    };
  });
  defineCard('Embermouth Sentinel', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => {
          const player = game.players[ctx.ctrl];
          let found: any;
          search(
            game,
            ctx.ctrl,
            'a basic land card',
            basicLand,
            card => {
              found = card;
            },
            1,
            () => {
              if (!found) return;
              game.event(`${player.name} reveals ${found.name}.`);
              if (mine(game, ctx.ctrl, permanent => isDragon(game, permanent)).length) {
                game.enter(found, ctx.ctrl, { tapped: true });
              } else player.library.unshift(found);
            },
          );
        }),
      ),
    ),
  );
  defineCard('Jade-Cast Sentinel', cardDef => {
    const row = rowOf(cardDef, 'bottom of its owner');
    ability(
      cardDef,
      row,
      { mana: '{2}', tap: true },
      makeMode(
        after(row),
        [buried('a card in a graveyard', () => true, 'any')],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) return;
          game.move(card, 'bottom');
          game.event(`${card.name} is put on the bottom of its owner's library.`);
        }),
      ),
    );
  });
  defineCard('Jeskai Monument', cardDef => monument(cardDef, 'Island', 'Mountain', 'Plains'));
  defineCard('Mardu Monument', cardDef => {
    monument(cardDef, 'Mountain', 'Plains', 'Swamp');
    monumentAbility(
      cardDef,
      fn((game, ctx) => fleetingWarriors(game, ctx, 3, ['menace', 'haste'], false)),
    );
  });
  defineCard('Sultai Monument', cardDef => monument(cardDef, 'Swamp', 'Forest', 'Island'));
  defineCard('Temur Monument', cardDef => monument(cardDef, 'Forest', 'Island', 'Mountain'));
  defineCard('Watcher of the Wayside', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [{ zone: 'player' }],
        fn((game, ctx) => millCards(game, playerOf(ctx.targets[0]), 2)),
        { op: 'life', n: 2 },
      ),
    ),
  );
  defineCard('Cori Mountain Monastery', cardDef => tappedUnless(cardDef, 'Plains', 'Island'));
  defineCard('Dalkovan Encampment', cardDef => {
    tappedUnless(cardDef, 'Swamp', 'Mountain');
    const row = rowOf(cardDef, 'Whenever you attack this turn');
    ability(
      cardDef,
      row,
      { mana: '{2}{W}', tap: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          game.turnTrigs.push({
            on: 'attackAny',
            test: (event: any) => event.player === ctx.ctrl,
            ctrl: ctx.ctrl,
            name: ctx.name.replace(/ ability$/, ''),
            text: rest(after(row)),
            fn: () => raiseWarriors(game, ctx, 2),
          }),
        ),
      ),
    );
  });
  defineCard('Great Arashin City', cardDef => {
    tappedUnless(cardDef, 'Forest', 'Plains');
    const row = rowOf(cardDef, 'Exile a creature card');
    const dead = (game: G, me: number) =>
      game.players[me].graveyard.filter((card: any) => isCreatureCard(def(card.name)));
    ability(
      cardDef,
      row,
      {
        mana: '{1}{B}',
        tap: true,
        extra: {
          can: (game, _source, playerIndex) => dead(game, playerIndex).length > 0,
          pay: (game, _source, playerIndex, _paid, next) =>
            game.pickCards(
              playerIndex,
              'Choose a creature card in your graveyard to exile.',
              dead(game, playerIndex),
              1,
              1,
              (cards: any[]) => {
                exileFromGraveyard(game, playerIndex, cards);
                next();
              },
            ),
        },
      },
      scripted(after(row)),
    );
  });
  defineCard('Kishla Village', cardDef => tappedUnless(cardDef, 'Island', 'Swamp'));
  defineCard('Mistrise Village', cardDef => {
    tappedUnless(cardDef, 'Mountain', 'Forest');
    const row = rowOf(cardDef, "can't be countered");
    ability(
      cardDef,
      row,
      { mana: '{U}', tap: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          game.players[ctx.ctrl].stats.nextNoCounter = 1;
        }),
      ),
    );
  });
  defineCard('Nomad Outpost', cardDef => {
    cardDef.mana = [{ colors: ['R', 'W', 'B'] }];
  });

  // ------------------------------------------------------------------ cards finished once the engine grew

  // A Devotee's "{1}: Add one of three colours. Activate only once each turn.": a mana ability with a mana cost, so
  // its controller activates it and the mana waits in their pool, to be spent as any one of the three colours.
  const devotee = (cardDef: CardDef) => {
    const row = rowOf(cardDef, ': Add {');
    const colors = [...row.slice(row.indexOf(':')).matchAll(/\{([WUBRG])\}/g)].map(found => found[1]);
    ability(
      cardDef,
      row,
      { mana: row.slice(0, row.indexOf(':')) },
      makeMode(sentence(after(row), 'Add'), [], { op: 'mana', out: [colors] }),
      { mana: true, once: true },
    );
  };
  defineCard('Mardu Devotee', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(rowOf(cardDef, 'enters')),
        [],
        fn((game, ctx) => scry(game, ctx.ctrl, 2)),
      ),
    );
    devotee(cardDef);
  });
  defineCard('Temur Devotee', devotee);
  defineCard('Abzan Devotee', cardDef => {
    devotee(cardDef);
    // The compiled return takes the card from wherever it has gone by then, so it is made to look in the graveyard.
    const [back] = cardDef.zoneAbs![0].ab.modes;
    back.effects = [
      fn((game, ctx) => {
        const { card } = ctx.paid;
        if (game.players[card.owner].graveyard.includes(card)) game.move(card, 'hand');
      }),
    ];
  });
  defineCard('Sultai Devotee', devotee);
  defineCard('Jeskai Devotee', cardDef => {
    flurry(cardDef);
    devotee(cardDef);
  });
  defineCard('Mox Jasper', cardDef => {
    hooks(cardDef).mana = (game, source, permanent) =>
      permanent === source &&
      mine(game, source.ctrl, other => isDragon(game, other)).length > 0 && [{ colors: ['W', 'U', 'B', 'R', 'G'] }];
  });
  defineCard('Rainveil Rejuvenator', cardDef => {
    const milling = rest(rowOf(cardDef, 'mill'));
    trig(
      cardDef,
      'etb',
      makeMode(
        milling,
        [],
        fn((game, ctx) =>
          game.may(ctx.ctrl, `${cardDef.name}: ${milling}`, () => game.exec({ op: 'mill', n: 3 }, ctx)),
        ),
      ),
    );
    // Activated rather than tapped by the automatic payment, so mana it adds beyond what a cost needs stays in the
    // pool as it would on the table.
    const row = rowOf(cardDef, '{T}: Add');
    ability(
      cardDef,
      row,
      { tap: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          const n = permanent ? Math.max(0, game.power(permanent)) : 0;
          game.exec({ op: 'mana', out: Array.from({ length: n }, () => ['G']) }, ctx);
        }),
      ),
      { mana: true },
    );
  });
  defineCard('Maelstrom of the Spirit Dragon', cardDef => {
    cardDef.mana.push({
      colors: ['W', 'U', 'B', 'R', 'G'],
      only: tags => tags.includes('spell') && (tags.includes('Dragon') || tags.includes('Omen')),
    });
    const row = rowOf(cardDef, 'Search your library');
    ability(
      cardDef,
      row,
      { mana: row.slice(0, row.indexOf(',')), tap: true, sac: true },
      makeMode(
        after(row),
        [],
        fn((game, ctx) =>
          search(game, ctx.ctrl, 'a Dragon card', dragonCard, card => {
            game.event(`${game.pname(ctx.ctrl)} reveals ${card.name}.`);
            game.players[ctx.ctrl].hand.push(card);
          }),
        ),
      ),
    );
  });
  defineCard('Formation Breaker', cardDef => {
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker === source && game.power(blocker) < game.power(source)
        ? `${game.label(blocker)} has less power than ${game.label(source)}, so it can't block it.`
        : null;
    onSelf(cardDef, (game, source) => countered(game, source.ctrl) && { p: 1, t: 2, kws: [] });
  });
  defineCard('Krotiq Nestguard', cardDef => {
    const row = rowOf(cardDef, 'as though');
    ability(
      cardDef,
      row,
      { mana: row.slice(0, row.indexOf(':')) },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.source);
          if (permanent) eot(permanent, { kws: ["can attack as though it didn't have defender"] });
        }),
      ),
    );
  });
  defineCard('Karakyk Guardian', cardDef =>
    onSelf(cardDef, (_game, source) => !source.dealtDamage && { p: 0, t: 0, kws: ['hexproof'] }),
  );
  defineCard('Voice of Victory', cardDef => {
    mobilize(cardDef, 2);
    hooks(cardDef).cantCast = (game, source, playerIndex) =>
      playerIndex !== source.ctrl && game.active === source.ctrl
        ? `${game.label(source)} stops you casting spells during its controller's turn.`
        : null;
  });
  defineCard('Essence Anchor', cardDef => {
    const row = rowOf(cardDef, '{T}: Create');
    ability(cardDef, row, { tap: true }, scripted(sentence(after(row), 'Create')), {
      only: (game, _permanent, playerIndex) =>
        game.active === playerIndex && (game.players[playerIndex].stats.leftGraveyard ?? 0) > 0
          ? null
          : 'Only during your turn, after a card has left your graveyard this turn.',
    });
  });
  defineCard('Whirlwing Stormbrood // Dynamic Soar', cardDef => {
    hooks(cardDef).flash = (_game, source, playerIndex, spellDef) =>
      !!source &&
      playerIndex === source.ctrl &&
      (spellDef.types.includes('sorcery') || spellDef.subtypes.includes('Dragon'));
  });
  defineCard('Barrensteppe Siege', cardDef => {
    const text = siege(cardDef);
    const upper = (words: string) => words[0].toUpperCase() + words.slice(1);
    trig(cardDef, 'endStep', scripted(upper(rest(text('Abzan')))), { when: chose('Abzan') });
    const mardu = rest(text('Mardu'));
    const died = (game: G, me: number) => (game.players[me].stats['died:creature'] ?? 0) > 0;
    const [edict] = scripted(upper(rest(mardu))).effects;
    trig(
      cardDef,
      'endStep',
      makeMode(
        mardu,
        [],
        fn((game, ctx) => {
          if (died(game, ctx.ctrl)) game.exec(edict, ctx);
        }),
      ),
      { when: chose('Mardu', (game, source, event) => yours(game, source, event) && died(game, source.ctrl)) },
    );
  });
  defineCard('Krumar Initiate', cardDef => {
    const row = rowOf(cardDef, 'endures X');
    ability(
      cardDef,
      row,
      { mana: row.slice(0, row.indexOf(',')), tap: true, extra: lifeX },
      makeMode(
        after(row).replace(' Activate only as a sorcery.', ''),
        [],
        fn((game, ctx) => endure(game, ctx, game.perm(ctx.source), ctx.x ?? 0)),
      ),
      { sorcery: true },
    );
  });
  defineCard('Stalwart Successor', cardDef =>
    trig(
      cardDef,
      'countersPut',
      makeMode(
        rest(rowOf(cardDef, 'Whenever one or more counters')),
        [],
        fn((game, ctx) => {
          const permanent = ctx.ev?.perm;
          if (permanent && game.here(permanent)) game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
        }),
      ),
      {
        when: (game, source, event) =>
          event.n > 0 &&
          event.perm.ctrl === source.ctrl &&
          game.isCreature(event.perm) &&
          game.turnLog.counters.filter((record: any) => record.perm === event.perm.id).length === 1,
      },
    ),
  );
  defineCard('Neriv, Heart of the Storm', cardDef => {
    hooks(cardDef).damage = (game, source, hit) =>
      hit.src && hit.src.ctrl === source.ctrl && game.isCreature(hit.src) && hit.src.used.entered === game.turn
        ? hit.n * 2
        : hit.n;
  });
  // "When this creature enters, exile up to two target cards from a single graveyard."
  const exileFromOneGraveyard = (cardDef: CardDef) =>
    trig(cardDef, 'etb', {
      ...makeMode(
        rest(rowOf(cardDef, 'single graveyard')),
        anyNumber(
          buried('a card in a graveyard', () => true, 'any'),
          2,
        ),
        fn((game, ctx) => {
          const cards = chosen(ctx)
            .map(id => game.gyCard(id))
            .filter(Boolean);
          for (const card of cards) game.move(card, 'exile');
          if (cards.length) game.event(`${names(cards)} exiled.`);
        }),
      ),
      check: (game, _ctrl, targets) =>
        new Set(targets.filter(Boolean).map(id => game.gyCard(id)?.owner)).size > 1
          ? 'Both cards must come from the same graveyard.'
          : null,
      checkText: 'the cards chosen must all be in the same graveyard',
    });
  defineCard('Arashin Sunshield', exileFromOneGraveyard);
  defineCard('Feral Deathgorger // Dusk Sight', exileFromOneGraveyard);
  defineCard("Dragonbroods' Relic", cardDef => {
    const tapping = rowOf(cardDef, 'Tap an untapped creature');
    ability(
      cardDef,
      tapping,
      { tap: true, extra: tapN(1, 'creature', (game, permanent) => game.isCreature(permanent)) },
      scripted(after(tapping)),
      { mana: true },
    );
    const row = rowOf(cardDef, 'Reliquary Dragon');
    const quoted = row.match(/"([^"]+)"/)![1];
    const dragon = namedToken('Reliquary Dragon', {
      types: ['creature'],
      subtypes: ['Dragon'],
      typeLine: 'Token Creature — Dragon',
      power: 4,
      toughness: 4,
      colors: ['W', 'U', 'B', 'R', 'G'],
      keywords: ['flying', 'lifelink'],
      text: cardDef.text.match(/"([^"]+)"/)![1],
      triggers: [{ on: 'etb', modes: [{ ...scripted(rest(quoted)), text: quoted }] }],
    });
    ability(
      cardDef,
      row,
      { mana: row.slice(0, row.indexOf(',')), sac: true },
      makeMode(
        after(row).replace(' Activate only as a sorcery.', ''),
        [],
        fn((game, ctx) => createNamed(game, ctx.ctrl, dragon)),
      ),
      { sorcery: true },
    );
  });
  defineCard('All-Out Assault', cardDef => {
    cardDef.anthems.push({ p: 1, t: 1, kws: ['deathtouch'] });
    const row = rowOf(cardDef, 'additional combat');
    const mainPhase = (game: G, me: number) => game.active === me && ['main1', 'main2'].includes(game.step);
    trig(
      cardDef,
      'etb',
      makeMode(
        rest(row),
        [],
        fn((game, ctx) => {
          if (!mainPhase(game, ctx.ctrl)) return;
          game.addSteps([...COMBAT_STEPS, 'main2']);
          let spent = false;
          game.turnTrigs.push({
            on: 'attackAny',
            test: (event: any) => {
              if (spent || event.player !== ctx.ctrl) return false;
              spent = true;
              return true;
            },
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: sentence(row, 'next attack'),
            fn: () => {
              for (const permanent of creatures(game, ctx.ctrl)) game.untap(permanent);
            },
          });
        }),
      ),
      { when: (game, source, event) => event.perm === source && mainPhase(game, source.ctrl) },
    );
  });
  defineCard('Sidisi, Regent of the Mire', cardDef => {
    // X is announced as the ability is activated (CR 601.2b, 602.2b): it is sent as "x", costs no mana, and names the
    // mana value of the creature sacrificed and, one more, of the card returned.
    const row = rowOf(cardDef, 'Sacrifice a creature');
    const fodder = (game: G, me: number, x: number | undefined, sidisi: any) =>
      mine(
        game,
        me,
        permanent =>
          game.isCreature(permanent) && permanent !== sidisi && (x === undefined || game.defOf(permanent).mv === x),
      );
    // The permanent whose ability is being activated, for the target check, which is not told it. The engine asks
    // `only` about that permanent just before it checks the targets, in the same call.
    let holder: any;
    const sacrifice = {
      can: (game: G, permanent: any, playerIndex: number, x?: number) =>
        fodder(game, playerIndex, x, permanent).length > 0,
      pay: (game: G, permanent: any, playerIndex: number, paid: any, next: () => void) =>
        game.pickPerms(
          playerIndex,
          `Choose a creature with mana value ${paid.x ?? 0} to sacrifice.`,
          fodder(game, playerIndex, paid.x ?? 0, permanent),
          1,
          1,
          ([victim]: any[]) => {
            if (victim) game.sacrifice(victim);
            next();
          },
        ),
    };
    const returned = buried('a creature card with mana value X plus 1 in your graveyard', (_game, _card, found) =>
      isCreatureCard(found),
    );
    ability(
      cardDef,
      row,
      { mana: { generic: 0, pips: [], x: true, xn: 0 }, tap: true, extra: sacrifice },
      {
        ...makeMode(
          after(row).replace(' Activate only as a sorcery.', ''),
          [returned],
          fn((game, ctx) => {
            const card = game.gyCard(ctx.targets[0]);
            if (card) comeBack(game, card, ctx.ctrl);
          }),
        ),
        check: (game, ctrl, targets, _event, x) => {
          const card = game.gyCard(targets[0]);
          if (!fodder(game, ctrl, x ?? 0, holder).length) {
            return `You control no other creature with mana value ${x ?? 0}.`;
          }
          return card && def(card.name).mv === (x ?? 0) + 1 ? null : `The card must have mana value ${(x ?? 0) + 1}.`;
        },
        checkText: 'X is the mana value of the creature you sacrifice, and the card must have mana value X plus 1',
      },
      {
        sorcery: true,
        only: (_game, permanent) => {
          holder = permanent;
          return null;
        },
      },
    );
  });
  defineCard('New Way Forward', cardDef => {
    const text = tidy(cardDef);
    const payback = sentence(text, 'When damage is prevented');
    spell(
      cardDef,
      makeMode(
        sentence(text, 'The next time'),
        [],
        fn((game, ctx) => {
          const spellCard = ctx.item?.card;
          // CR 609.7a: a source of damage may be a permanent, a spell on the stack, or what an ability on the stack
          // comes from.
          const options = [
            ...game.battlefield.map((permanent: any) => ({ id: permanent.id, label: game.label(permanent) })),
            ...game.stack
              .filter((item: any) => item !== ctx.item)
              .map((item: any) =>
                item.kind === 'spell'
                  ? { id: item.id, label: `${item.name} (a spell on the stack)` }
                  : { id: item.source, label: `the source of ${item.name}` },
              )
              .filter((option: any) => option.id && !game.perm(option.id)),
          ];
          const unique = [...new Map(options.map(option => [option.id, option])).values()];
          if (!unique.length) return;
          game.choose(ctx.ctrl, 'Choose a source of damage.', unique, 1, 1, ([picked]: string[]) => {
            game.event(`${game.pname(ctx.ctrl)} chooses ${unique.find(option => option.id === picked)!.label}.`);
            const { turn } = game;
            let used = false;
            const from = (game2: G, hit: any) =>
              hit.src ? hit.src.id === picked : [game2.resolving?.id, game2.resolving?.source].includes(picked);
            game.addRule(
              ctx.ctrl,
              cardDef.name,
              {
                h: {
                  damage: (game2: G, source: any, hit: any) => {
                    if (used || hit.player !== source.ctrl || hit.n <= 0 || !from(game2, hit)) return hit.n;
                    used = true;
                    // CR 615.12: damage that can't be prevented uses the shield up and prevents nothing.
                    if (hit.unpreventable) return hit.n;
                    const { n } = hit;
                    const victim = hit.ctrl;
                    reflex(
                      game2,
                      ctx,
                      makeMode(
                        payback,
                        [],
                        fn((inner, inside) => {
                          inner.exec(
                            { op: 'damage', t: 0, n },
                            { ...inside, targets: [`P${victim}`], item: { card: spellCard } },
                          );
                          inner.draw(inside.ctrl, n);
                        }),
                      ),
                    );
                    return 0;
                  },
                },
              },
              (inner: G) => used || inner.turn !== turn,
            );
          });
        }),
      ),
    );
  });
  defineCard('Clarion Conqueror', cardDef => {
    const line = rowOf(cardDef, 'Activated abilities');
    // Mana abilities included; abilities of cards in a hand or graveyard are not abilities of these permanents.
    hooks(cardDef).cantActivate = (game, _source, _me, holder) =>
      holder?.id !== undefined && ['artifact', 'creature', 'planeswalker'].some(type => game.hasType(holder, type))
        ? line
        : null;
  });
  // Its controller may cast Dragon spells without paying their mana costs: from hand, and wherever another
  // permission lets them cast a Dragon card. The ordinary cast stays listed beside the free one.
  // ponytail: a Dragon an effect casts as it resolves (castFree) is not offered for free; add that when a card needs it.
  defineCard('Dracogenesis', cardDef => {
    hooks(cardDef).permitAll = (game, source, playerIndex, others) => {
      if (playerIndex !== source.ctrl) return [];
      const { hand } = game.players[playerIndex];
      return [
        ...hand
          .filter((card: any) => dragonCard(def(card.name)))
          .map((card: any) => ({ c: card, zone: hand, free: true, spellOnly: true })),
        ...others
          .filter((held: any) => !held.landOnly && !held.free && dragonCard(def(held.face ?? held.c.name)))
          .map((held: any) => ({ ...held, cost: undefined, free: true, spellOnly: true })),
      ];
    };
  });
  // Equip {4}, {1} less for each colour of the creature it targets.
  defineCard('Dragonfire Blade', cardDef => {
    cardDef.equip = parseCost(rowOf(cardDef, 'Equip {').match(/\{[^}]+\}/)![0]);
    hooks(cardDef).abilityTax = (game, source, _playerIndex, holder, activated, info) => {
      const target = holder === source && activated.kind === 'equip' && game.perm(info.targets[0]);
      return target ? -game.colorsOf(target).length : 0;
    };
  });
  defineCard('Rot-Curse Rakshasa', cardDef => {
    if (!cardDef.keywords.includes('decayed')) cardDef.keywords.push('decayed');
    const row = rowOf(cardDef, 'Renew');
    zoneAb(
      cardDef,
      'graveyard',
      row,
      row.match(/— ((?:\{[^}]+\})+),/)![1],
      'exile',
      {
        ...makeMode(
          after(row).replace(' Activate only as a sorcery.', ''),
          [battlefield('creature')],
          fn((game, ctx) => {
            for (const permanent of targetPerms(game, ctx)) game.putCounters(permanent, 'decayed', 1);
          }),
        ),
        ...xSlots,
      },
      true,
    );
  });
  defineCard('Ureni, the Song Unending', cardDef => {
    const row = rowOf(cardDef, 'enters');
    trig(cardDef, 'etb', {
      ...divided(
        rest(row),
        'lands',
        [battlefield('creature or planeswalker an opponent controls', { optional: true })],
        { op: 'damage', n: 0, t: 0 },
      ),
      slots: 'candidates',
    });
  });
  // Twice as many tokens; its 0 gives each of its controller's creatures a counter and flying until their next turn.
  defineCard('Elspeth, Storm Slayer', cardDef => {
    moreTokens(cardDef, 2);
    const row = rowOf(cardDef, '0: ');
    ability(
      cardDef,
      row,
      { loyalty: 0 },
      makeMode(
        after(row),
        [],
        fn((game, ctx) => {
          const team = new Set(creatures(game, ctx.ctrl));
          for (const permanent of team) game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
          const until = untilStep(game, 'untap', ctx.ctrl);
          game.lasting.push({
            until,
            boost: (permanent: any) => (team.has(permanent) ? { p: 0, t: 0, kws: ['flying'] } : undefined),
          });
        }),
      ),
    );
    // In printed order, between the +1 and the −3.
    cardDef.activated.splice(1, 0, cardDef.activated.pop()!);
  });

  defineCard('Teval, Arbiter of Virtue', cardDef => {
    hooks(cardDef).delve = (_game, source, playerIndex) => playerIndex === source.ctrl;
    const text = rowOf(cardDef, 'Whenever you cast a spell');
    trig(
      cardDef,
      'cast',
      makeMode(
        text,
        [],
        fn((game, ctx) => game.life(ctx.ctrl, -stackMv(game.spellDef(ctx.ev.item), ctx.ev.item.x))),
      ),
      { when: yours },
    );
  });

  // ------------------------------------------------------------------ permanents that can't be sacrificed

  defineCard("Zurgo, Thunder's Decree", cardDef => {
    mobilize(cardDef, 2);
    // Every sacrifice asks game.canSacrifice, so mobilize's own delayed sacrifice leaves them during that end step.
    boost(
      cardDef,
      (game, source, permanent) =>
        game.step === 'end' &&
        game.active === source.ctrl &&
        permanent.ctrl === source.ctrl &&
        permanent.token &&
        sub(game, permanent, 'Warrior') && { kws: [CANT_SACRIFICE] },
    );
  });
}

export const tdm: SetPlugin = {
  code: 'tdm',
  name: 'Tarkir: Dragonstorm',
  requires: ['standard'],
  data: false,
  mechanics: [grantedAbilities, harmonizeMechanic, keywordCounters, omen, suspend],
  cards: finishCards,
};
