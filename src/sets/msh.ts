// The hand-written cards of this set and the plugin that describes it. The pieces that more than one set uses are in shared/.
import type { CardDef, Effect, Mode, TargetSpec, Trigger } from '../cards.ts';
import { CARDS, def, num, parseCost } from '../cards.ts';
import { COMBAT_STEPS } from '../engine/types.ts';
import { crew, withCrew } from '../mechanics/crew.ts';
import { GRANTS, grants } from '../mechanics/grants.ts';
import { herowatch, WATCH } from '../mechanics/herowatch.ts';
import { keywordCounters } from '../mechanics/keywordCounters.ts';
import { forbidPowerUps, POWERUP_AGAIN, POWERUP_LESS, powerup, withPowerUp } from '../mechanics/powerup.ts';
import { sneak, withSneak } from '../mechanics/sneak.ts';
import { teamwork, withTeamwork } from '../mechanics/teamwork.ts';
import type { SetPlugin } from '../sets.ts';
import {
  ability,
  after,
  anyNumber,
  battlefield,
  blankWhile,
  boost,
  both,
  type Ctx,
  creatures,
  defineCard,
  discardCost,
  divided,
  drawUpTo,
  effectsOf,
  eitherCost,
  eot,
  extort,
  flag,
  fn,
  type G,
  graveyardTarget,
  hooks,
  isLand,
  isPermanent,
  lifeCost,
  lostControl,
  make,
  makeMode,
  manaCost,
  maxHandSize,
  millAndTake,
  mine,
  namedToken,
  names,
  OPP,
  oneColorMana,
  pickOf,
  sacOne,
  scripted,
  search,
  searchRevealed,
  spell,
  thisTurn,
  tokenFx,
  topOfLibrary,
  trig,
  untilStep,
  zoneAb,
} from './shared/index.ts';

function finishCards() {
  // ------------------------------------------------------------------ reading a card's own wording

  // The short name a card's text uses for itself, where that is not the part of its name before a comma.
  const SHORT: Record<string, string> = {
    'Loki Laufeyson': 'Loki',
    'Kang the Conqueror': 'Kang',
    'Namor the Sub-Mariner': 'Namor',
  };
  // A card's rules text as the compiler reads it: no reminder text, and "~" where the card names itself.
  const clean = (cardDef: CardDef) =>
    cardDef.text
      .replace(/\s*\([^)]*\)/g, '')
      .replaceAll(cardDef.name, '~')
      .replaceAll(cardDef.name.split(',')[0], '~')
      .replace(new RegExp(`\\b${SHORT[cardDef.name] ?? '~'}\\b`, 'g'), '~')
      .replace(
        /\bthis (creature|artifact|enchantment|land|Equipment|Aura|Vehicle|Saga|token|permanent|spell)\b/gi,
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
  // What a line says after its trigger condition or its cost.
  const rest = (line: string) => line.slice(line.search(/, |: /) + 2);
  // What an activated ability's line says after its whole cost, which may itself hold ", " ("{1}, {T}: ...").
  const afterCost = (line: string) => line.slice(line.indexOf(': ') + 2);
  // The n-th bulleted choice of a modal card, with the bullet removed, and the name in front of it if it has one.
  const bullets = (cardDef: CardDef) =>
    clean(cardDef)
      .split('\n')
      .filter(line => line.startsWith('• '))
      .map(line => line.slice(2));
  const bullet = (cardDef: CardDef, i: number) => bullets(cardDef)[i].replace(/^[^—.]* — /, '');
  const bulletName = (cardDef: CardDef, i: number) => bullets(cardDef)[i].match(/^([^—.]*) — /)?.[1];
  // The chapter text of a Saga: the line that starts with the roman numeral.
  const chapterRow = (cardDef: CardDef, numeral: string) => row(cardDef, new RegExp(`^${numeral} — `));

  // ------------------------------------------------------------------ questions about the game

  const sub = (game: G, permanent: any, ...types: string[]) =>
    types.some(type => game.subtypes(permanent).includes(type));
  const isCreatureCard = (cardDef: CardDef) => cardDef.types.includes('creature');
  const creatureCards = (game: G, me: number) =>
    game.players[me].graveyard.filter((card: any) => isCreatureCard(def(card.name))).length;
  const playerOf = (id: string | null) => (id?.match(/^P([01])$/) ? +id[1] : undefined);
  // True when exactly one creature was declared as an attacker this combat.
  const alone = (game: G) => game.combat?.attackers.length === 1;
  // A spell that was just cast by this permanent's controller and targets a creature that player controls.
  const targetsMine: NonNullable<Trigger['when']> = (game, self, event) =>
    event.player === self.ctrl &&
    event.item.targets.some((id: string | null) => {
      const permanent = game.perm(id);
      return permanent && permanent.ctrl === self.ctrl && game.isCreature(permanent);
    });
  // True when the same ability of this permanent is already waiting to go on the stack, for "one or more" triggers.
  const waiting = (game: G, self: any, on: string) =>
    game.trigQ.some((queued: any) => queued.source === self.id && queued.trig.on === on);
  const upTo = (spec: TargetSpec): TargetSpec => ({ ...spec, optional: true });

  // ------------------------------------------------------------------ shared effects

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
  // Connive: the creature's controller draws a card, then discards a card, and a nonland card discarded this way
  // puts a +1/+1 counter on the creature. A Leader on that player's side draws a card first.
  const connive = (game: G, permanent: any) => {
    const me = permanent.ctrl;
    const player = game.players[me];
    game.draw(me, 1 + game.has(me, 'conniveDraw'));
    // A creature that has left the battlefield still connives (CR 701.50c), as it last existed.
    game.event(`${game.here(permanent) ? game.label(permanent) : permanent.def.name} connives.`);
    game.pickCards(me, 'Connive: discard a card.', player.hand, 1, 1, ([card]: any[]) => {
      if (!card) {
        return;
      }
      game.discardCards(me, [card]);
      if (!isLand(def(card.name)) && game.here(permanent)) {
        game.putCounters(permanent, '+1/+1', 1);
      }
    });
  };
  const conniveSelf = fn((game, ctx) => {
    const self = game.perm(ctx.source) ?? game.lki(ctx.source);
    if (self) {
      connive(game, self);
    }
  });
  // A second ability that triggers from the first one's resolution and takes its own targets then.
  const reflexOf = (game: G, ctx: Ctx) => ({
    id: game.newId('t'),
    ctrl: ctx.ctrl,
    source: ctx.source ?? '',
    name: ctx.name.replace(/ (trigger|ability)$/, ''),
    kws: ctx.kws,
  });
  const reflex = (game: G, ctx: Ctx, mode: Mode) =>
    game.trigQ.push({ ...reflexOf(game, ctx), trig: { on: 'fn', modes: [mode] } });
  const millCards = (game: G, me: number, n: number) => {
    const cards = game.mill(me, n);
    game.event(`${game.players[me].name} mills ${names(cards)}.`);
    return cards;
  };
  const menaceVillain = () => tokenFx('create a 2/1 black Villain creature token with menace');

  // ------------------------------------------------------------------ shared card shapes

  const when = (cardDef: CardDef, on: string, mode: Mode, test: NonNullable<Trigger['when']>, once = false) =>
    trig(cardDef, on, mode, { when: test, once });
  // "Whenever a creature you control attacks alone": the mode's effects find that creature in ctx.ev.perm.
  const attacksAlone = (cardDef: CardDef, mode: Mode, self = false) =>
    when(
      cardDef,
      'attacks',
      mode,
      (game, source, event) => (self ? event.perm === source : event.perm.ctrl === source.ctrl) && alone(game),
    );
  // "Whenever you draw your second card each turn".
  const secondDraw = (cardDef: CardDef, mode: Mode) =>
    when(
      cardDef,
      'draw',
      mode,
      (game, self, event) => event.player === self.ctrl && game.players[event.player].stats.drawn === 2,
    );
  const whole = (cardDef: CardDef, targets: TargetSpec[], ...effects: Effect[]) =>
    spell(cardDef, makeMode(clean(cardDef).replaceAll('\n', ' '), targets, ...effects));
  // A power-up ability: the cost and the wording come from the card's own line.
  const powerUp = (cardDef: CardDef, mode?: (text: string) => Mode) => {
    const line = row(cardDef, 'Power-up — ');
    const [, cost, text] = line.match(/^Power-up — ((?:\{[^}]+\})+): (.*)$/)!;
    withPowerUp(cardDef, parseCost(cost), line, mode ? mode(text) : scripted(text));
  };
  // A spell with teamwork whose text is the line after the keyword.
  const teamSpell = (cardDef: CardDef, need: number, targets: TargetSpec[], ...effects: Effect[]) => {
    withTeamwork(cardDef, need);
    spell(cardDef, makeMode(clean(cardDef).split('\n').slice(1).join(' '), targets, ...effects));
  };
  // "Choose one. If this spell was cast using teamwork, choose both instead." The third mode is both together, and
  // the number of targets sent tells the two apart from it, since each mode has at least one target of its own.
  const teamModes = (cardDef: CardDef, need: number, first: Mode, second: Mode) => {
    withTeamwork(cardDef, need);
    // ponytail: a cast without paying the mana cost is offered every mode and is not checked, so the combined mode
    // does only what the first mode does when teamwork was not paid.
    const pair = both(first, second);
    pair.effects = pair.effects.map((effect, i) =>
      i < first.effects.length
        ? effect
        : fn((game, ctx) => {
            if (ctx.kicked) {
              game.exec(effect, ctx);
            }
          }),
    );
    spell(cardDef, first, second, pair);
    hooks(cardDef).check = (_game, _playerIndex, choice) => {
      const chosenBoth = choice.targets.length === first.targets.length + second.targets.length;
      if (chosenBoth === choice.kicked) {
        return null;
      }
      return choice.kicked
        ? 'A spell cast using teamwork takes both modes: choose the last mode.'
        : 'Both modes can be chosen only when the spell is cast using teamwork.';
    };
  };
  // A Plan's payoff: triggers when the counter that makes it n plan counters is put on it.
  const planDone = (cardDef: CardDef, n: number, mode: Mode) =>
    when(
      cardDef,
      'countersPut',
      mode,
      (_game, self, event) =>
        event.perm === self && event.kind === 'plan' && self.counters.plan >= n && self.counters.plan - event.n < n,
    );
  const planCounter = fn((game, ctx) => {
    const self = game.perm(ctx.source);
    if (self) {
      game.putCounters(self, 'plan', 1);
    }
  });
  // Sacrifices the source of the ability; true when it was there to be sacrificed.
  const sacSelf = (game: G, ctx: Ctx) => {
    const self = game.perm(ctx.source);
    if (self) {
      game.sacrifice(self);
    }
    return !!self;
  };
  const chapter = (cardDef: CardDef, chapters: number[], mode: Mode) => trig(cardDef, 'chapter', mode, { chapters });

  // Exiles a permanent and returns its card at the beginning of the next end step under its owner's control.
  const blink = (game: G, permanent: any, ctx: Ctx) => {
    const { card, token: wasToken } = permanent;
    game.leave(permanent, 'exile');
    if (wasToken) {
      return;
    }
    game.later(ctx.ctrl, ctx.name, `Return ${card.name} to the battlefield under its owner's control.`, () => {
      if (game.players[card.owner].exile.includes(card) && game.take(card)) {
        game.enter(card, card.owner);
      }
    });
  };
  // Exiles a permanent, then returns its card to the battlefield at once under its owner's control.
  const flicker = (game: G, permanent: any, extra: any = {}) => {
    const { card, token: wasToken } = permanent;
    game.leave(permanent, 'exile');
    if (wasToken || !game.players[card.owner].exile.includes(card) || !game.take(card)) {
      return undefined;
    }
    return game.enter(card, card.owner, extra);
  };
  // Looks at the top n cards, may take one that passes the test, and puts the rest on the bottom at random.
  const dig = (game: G, me: number, n: number, what: string, test: (cardDef: CardDef) => boolean) => {
    const player = game.players[me];
    const top = player.library.splice(0, n);
    if (!top.length) {
      return;
    }
    game.pickCards(
      me,
      `You look at ${names(top)}. You may reveal ${what} from among them and put it into your hand; the rest go on the bottom of your library in a random order.`,
      top.filter((card: any) => test(def(card.name))),
      0,
      1,
      ([card]: any[]) => {
        if (card) {
          top.splice(top.indexOf(card), 1);
          game.event(`${player.name} reveals ${card.name}.`);
          player.hand.push(card);
        }
        game.bottomRandom(me, top);
      },
    );
  };
  // Whether an ability on the stack comes from a source of this type. A source that has left the battlefield is
  // judged by the card it was.
  const sourceIs = (game: G, item: any, type: string) => {
    const source = game.perm(item.source);
    if (source) {
      return game.hasType(source, type);
    }
    return !!def(item.name.replace(/ (ward trigger|trigger|ability|cycling)$/, ''))?.types.includes(type);
  };
  const abilityOf = (type: string): TargetSpec => ({
    zone: 'stack',
    desc: `an activated or triggered ability you control from ${type === 'artifact' ? 'an' : 'a'} ${type} source`,
    pick: (game: G, ctrl: number) =>
      game.stack
        .filter((item: any) => item.kind === 'ability' && item.ctrl === ctrl && sourceIs(game, item, type))
        .map((item: any) => item.id),
  });
  const copyTargetAbility = (type: string) =>
    fn((game, ctx) => {
      const item = game.stack.find((entry: any) => entry.id === ctx.targets[0]);
      if (item && sourceIs(game, item, type)) {
        game.copyItem(item, ctx.ctrl);
      }
    });
  // "When this Equipment enters, attach it to target creature you control", and whatever else happens to that creature.
  const entersAttached = (cardDef: CardDef, then: (game: G, permanent: any) => void = () => {}) =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters, attach'),
        [battlefield('creature you control')],
        { op: 'attach', t: 0 },
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            then(game, permanent);
          }
        }),
      ),
    );
  // "Whenever a Villain you control enters": `other` leaves out the permanent with the ability.
  const villainEnters = (cardDef: CardDef, mode: Mode, other: boolean, once = false) =>
    when(
      cardDef,
      'enters',
      mode,
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Villain') && !(other && event.perm === self),
      once,
    );
  // "You may cast up to n spells from among these cards without paying their mana costs", one at a time.
  const castUpTo = (game: G, me: number, cards: any[], left: number) => {
    if (!left) {
      return;
    }
    game.pickCards(
      me,
      `You may cast one of these without paying its mana cost (${left} more). Choose none to stop.`,
      cards.filter((card: any) => !isLand(def(card.name))),
      0,
      1,
      ([card]: any[]) => {
        if (!card) {
          return;
        }
        let more = left - 1;
        game.castFree(me, card, {
          otherwise: () => {
            more = left;
          },
        });
        const others = cards.filter(each => each !== card);
        game.queue.unshift(() => castUpTo(game, me, others, more));
      },
    );
  };
  // The turn number through which "until the end of your next turn" lasts.
  const nextTurnOf = (game: G, me: number) => game.turn + (game.active === me ? 2 : 1);
  // The power of the permanent with this id, as it last existed if it has left the battlefield (CR 608.2h).
  const lastPower = (game: G, id?: string | null) => {
    const permanent = game.perm(id);
    return permanent ? game.power(permanent) : game.lki(id)?.power;
  };
  const drain = (n: number) =>
    fn((game, ctx) => {
      game.life(1 - ctx.ctrl, -n);
      game.life(ctx.ctrl, n);
    });
  const gearOn = (game: G, permanent: any) =>
    game.battlefield.filter((each: any) => each.attached === permanent.id && sub(game, each, 'Equipment'));
  const creatureCard = (max?: number, optional = false) =>
    graveyardTarget(
      `a creature card${max === undefined ? '' : ` with mana value ${max} or less`} in your graveyard`,
      each => isCreatureCard(each) && (max === undefined || each.mv <= max),
      true,
      optional,
    );

  // "You may sacrifice an artifact or discard a card": asks which, and runs `then` once it is done.
  const sacOrDiscard = (game: G, me: number, then: () => void, test: (cardDef: CardDef) => boolean = () => true) => {
    const artifacts = mine(game, me, each => game.hasType(each, 'artifact'));
    const cards = game.players[me].hand.filter((card: any) => test(def(card.name)));
    const options = [
      ...artifacts.map((each: any) => ({ id: each.id, label: `Sacrifice ${game.label(each)}` })),
      ...cards.map((card: any) => ({ id: card.id, label: `Discard ${card.name}` })),
    ];
    if (!options.length) {
      return;
    }
    game.choose(
      me,
      'You may sacrifice an artifact or discard a card. Choose one, or nothing.',
      options,
      0,
      1,
      ([id]: string[]) => {
        if (!id) {
          return;
        }
        const permanent = game.perm(id);
        if (permanent) {
          game.sacrifice(permanent);
        } else {
          game.discardCards(me, [cards.find((card: any) => card.id === id)], me);
        }
        then();
      },
    );
  };
  // Any target other than the source of the ability.
  const anyOther: TargetSpec = {
    zone: 'any',
    desc: 'any other target (a creature, a planeswalker or a player, as P0 or P1)',
    pick: (game: G, ctrl: number, source?: string) =>
      game.candidates({ zone: 'any' }, ctrl, source).filter((id: string) => id !== source),
  };
  // Every way to choose between one and `max` of these modes, each choice as one combined mode.
  const subsets = (modes: Mode[], max: number): Mode[] => {
    const out: Mode[] = [];
    for (let mask = 1; mask < 2 ** modes.length; mask += 1) {
      const chosen = modes.filter((_, i) => Math.floor(mask / 2 ** i) % 2 === 1);
      if (chosen.length <= max) {
        out.push(chosen.reduce((first, second) => both(first, second)));
      }
    }
    return out;
  };
  // The mana value of a spell on the stack, with the X that was chosen for it.
  const spellValue = (game: G, item: any) => {
    const spellDef = game.spellDef(item);
    return spellDef.mv + (spellDef.cost.x ? (item.x ?? 0) : 0);
  };
  const isSpellCard = (cardDef: CardDef) => cardDef.types.includes('instant') || cardDef.types.includes('sorcery');
  const notLand = (cardDef: CardDef) => !isLand(cardDef);
  const TWO = { generic: 2, pips: [] };
  // The permanent becomes a copy of another, with the exceptions that one entered with (CR 707.9b). The function
  // returned ends the copy effect.
  const becomeCopy = (game: G, permanent: any, of: { name: string; perma?: any[] }) => {
    const was = { as: permanent.as, face: permanent.face, perma: permanent.perma };
    const copiable = (list: any[] | undefined) => (list ?? []).filter(each => each.copiable);
    const others = (list: any[] | undefined) => (list ?? []).filter(each => !each.copiable);
    game.become(permanent, of.name);
    permanent.perma = [...copiable(of.perma), ...others(permanent.perma)];
    return () => {
      if (!game.here(permanent)) {
        return;
      }
      game.become(permanent, was.as);
      if (was.face) {
        game.turnFace(permanent, was.face);
      }
      permanent.perma = [...copiable(was.perma), ...others(permanent.perma)];
    };
  };
  const copyOf = (permanent: any) => ({
    name: permanent.face ?? permanent.as ?? permanent.card.name,
    perma: permanent.perma,
  });
  // Cost: discard a nonland card.
  const discardNonland = {
    can: (game: G, _held: any, me: number) => game.players[me].hand.some((card: any) => notLand(def(card.name))),
    pay: (game: G, _held: any, me: number, paid: any, next: () => void) =>
      game.pickCards(
        me,
        'Discard a nonland card as part of the cost.',
        game.players[me].hand.filter((card: any) => notLand(def(card.name))),
        1,
        1,
        (cards: any[]) => {
          paid.discarded = cards;
          game.discardCards(me, cards, me);
          next();
        },
      ),
  };
  // Cost: remove any number of counters of one kind from the permanent; `paid.removed` says how many.
  const removeAny = (kind: string) => ({
    can: () => true,
    pay: (game: G, permanent: any, me: number, paid: any, next: () => void) => {
      const have = permanent.counters[kind] ?? 0;
      const done = (n: number) => {
        paid.removed = n;
        permanent.counters[kind] = have - n;
        next();
      };
      if (!have) {
        done(0);
        return;
      }
      game.choose(
        me,
        `Remove how many ${kind} counters from ${game.label(permanent)}?`,
        Array.from({ length: have + 1 }, (_, n) => ({ id: `${n}`, label: `${n}` })),
        1,
        1,
        ([id]: string[]) => done(+id),
      );
    },
  });
  // CR 115.7: a player may choose new targets for a spell. A target left as it was may stay even if it is no longer
  // legal, a new one must be legal, and the number of targets stays the same, so an empty slot stays empty.
  const retarget = (game: G, item: any, me: number) => {
    const aim = { by: game.spellDef(item) };
    const was: (string | null)[] = item.targets;
    const [view] = game.modeViews([item.mode], item.ctrl, item.source, aim);
    game.ask({
      player: me,
      kind: 'targets',
      prompt: `You may choose new targets for ${item.name}. Send its targets as they are (${was.map(id => id ?? 'none').join(', ')}) to keep them; an empty slot stays empty.`,
      data: { modes: [view] },
      answer: (answer: any) => {
        const sent: (string | null)[] = Array.isArray(answer.targets) ? answer.targets : [];
        const mode = {
          ...item.mode,
          targets: item.mode.targets.map((spec: TargetSpec, i: number) =>
            was[i] ? { ...spec, optional: false } : { ...spec, optional: true, pick: () => [] },
          ),
        };
        const chosen = game.checkTargets(mode, sent, item.ctrl, item.source, aim, was);
        const changed = chosen.filter((id: string | null, i: number) => id && id !== was[i]);
        item.targets = chosen;
        if (!changed.length) {
          return;
        }
        game.event(
          `${game.pname(me)} changes the targets of ${item.name} to ${chosen.map((id: string | null) => id ?? 'none').join(', ')}.`,
        );
        // The new targets become targets (ward triggers), but changing targets is no crime.
        game.wardTriggers({ ...item, uncast: true, targets: changed });
      },
    });
  };

  // ------------------------------------------------------------------ white

  defineCard('Agent 13, Sharon Carter', cardDef => attacksAlone(cardDef, scripted(rest(row(cardDef)))));
  defineCard('Agent Maria Hill', cardDef =>
    when(cardDef, 'teamworkTap', scripted(rest(row(cardDef))), (_game, self, event) => event.perm === self),
  );
  defineCard('Agents of S.H.I.E.L.D.', cardDef =>
    attacksAlone(
      cardDef,
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            eot(ctx.ev.perm, { p: 1, t: 1 });
          }
        }),
      ),
    ),
  );
  defineCard('Avengers Assemble!', cardDef => {
    flag(cardDef, WATCH);
    const text = row(cardDef, 'At the beginning');
    // The condition is checked as the end step begins and again as the ability resolves.
    const met = (game: G, me: number) => {
      const { stats } = game.players[me];
      return !!(stats.heroAttacked || stats.heroEntered);
    };
    when(
      cardDef,
      'eachEnd',
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          if (met(game, ctx.ctrl)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      (game, self) => met(game, self.ctrl),
    );
  });
  defineCard('Brave Brawler', cardDef => powerUp(cardDef));
  defineCard('Captain America, Wings of Freedom', cardDef =>
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          // X is Captain America's toughness as he last existed if he has left (CR 608.2h).
          const self = game.perm(ctx.source);
          const size = self ? game.toughness(self) : game.lki(ctx.source)?.toughness;
          if (size === undefined) {
            return;
          }
          for (const hero of creatures(game, ctx.ctrl)) {
            if (hero !== self && sub(game, hero, 'Hero')) {
              eot(hero, { p: size, t: size });
            }
          }
        }),
      ),
    ),
  );
  defineCard("Captain Marvel, Earth's Protector", cardDef => {
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1);
          game.putCounters(self, 'indestructible', 1);
        }),
      ),
    );
  });
  defineCard('Colleen Wing, Street Samurai', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(rest(row(cardDef)), [], { op: 'counters', n: 1, t: 'self' }, scryFx(1)),
      targetsMine,
    ),
  );
  defineCard('Crowd of True Believers', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [
          pickOf(
            "a creature you control that's attacking alone",
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl && alone(game) && game.combat.attackers[0].id === permanent.id,
          ),
        ],
        { op: 'pump', t: 0, p: 1, tt: 0, kws: [] },
        { op: 'life', n: 1 },
      ),
    );
  });
  defineCard('Helicarrier Strike', cardDef =>
    teamSpell(
      cardDef,
      2,
      [battlefield('attacking or blocking creature')],
      fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: ctx.kicked ? 4 : 2 }, ctx)),
    ),
  );
  defineCard('Invisible Woman, Sue Storm', cardDef => {
    const text = row(cardDef, 'Whenever');
    const wall = tokenFx(text.slice(text.indexOf('create ')));
    // ponytail: the engine does not record who put a counter, so counters on your Heroes count as put by you.
    when(
      cardDef,
      'countersPut',
      makeMode(
        text,
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Create a 0/4 Wall token?', () => game.exec(wall, ctx))),
      ),
      (game, self, event) =>
        event.kind === '+1/+1' &&
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        sub(game, event.perm, 'Hero') &&
        !waiting(game, self, 'countersPut'),
    );
  });
  defineCard('Luke Cage, Power Man', cardDef =>
    attacksAlone(
      cardDef,
      makeMode(row(cardDef), [], { op: 'pump', t: 'self', p: 2, tt: 0, kws: ['indestructible'] }),
      true,
    ),
  );
  defineCard('Mockingbird, Ace Agent', cardDef =>
    when(cardDef, 'cast', scripted(rest(row(cardDef, 'Whenever'))), targetsMine),
  );
  defineCard('Photon, Living Light', cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          for (const other of creatures(game, ctx.ctrl)) {
            if (other.id !== ctx.source) {
              game.putCounters(other, '+1/+1', 1);
            }
          }
        }),
      ),
    ),
  );
  defineCard('Monica Rambeau // Photon, Living Light', () => {});
  defineCard("Murdock's Crusade", cardDef =>
    teamModes(
      cardDef,
      4,
      scripted(bullet(cardDef, 0), bulletName(cardDef, 0)),
      scripted(bullet(cardDef, 1), bulletName(cardDef, 1)),
    ),
  );
  defineCard('Nick Fury, Agent of S.H.I.E.L.D.', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 2, t: 'self' },
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const top = game.players[me].library.splice(0, 7);
          if (!top.length) {
            return;
          }
          game.pickCards(
            me,
            `You look at ${names(top)}. You may put a Hero, Equipment or Vehicle card from among them onto the battlefield; the rest go on the bottom of your library in a random order.`,
            top.filter((card: any) =>
              ['Hero', 'Equipment', 'Vehicle'].some(type => def(card.name).subtypes.includes(type)),
            ),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                top.splice(top.indexOf(card), 1);
              }
              game.bottomRandom(me, top);
              if (!card) {
                return;
              }
              // The permanent may wait on a question as it enters, so the offer to transform waits for it too.
              game.enter(card, me, {
                afterEntering: (entered: any) => {
                  if (def(card.name).back) {
                    game.may(me, `Transform ${card.name}?`, () => game.transform(entered));
                  }
                },
              });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Okoye, Dora Milaje Leader', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.token &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        game.combat?.attackers.some((attack: any) => attack.id === permanent.id) && { kws: ['first strike'] },
    ),
  );
  defineCard('Origin of the Avengers', cardDef => {
    chapter(cardDef, [1], makeMode(chapterRow(cardDef, 'I'), [], scryFx(2)));
    chapter(
      cardDef,
      [2],
      makeMode(
        chapterRow(cardDef, 'II'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const fits = game.players[me].hand.filter((card: any) => {
            const cardDefOf = def(card.name);
            return isCreatureCard(cardDefOf) && cardDefOf.subtypes.includes('Hero') && cardDefOf.mv <= 3;
          });
          game.pickCards(
            me,
            'You may put a Hero creature card with mana value 3 or less from your hand onto the battlefield. If you do not, you draw a card.',
            fits,
            0,
            1,
            ([card]: any[]) => {
              if (card && game.take(card)) {
                game.enter(card, me);
              } else {
                game.draw(me, 1);
              }
            },
          );
        }),
      ),
    );
    chapter(cardDef, [3], makeMode(chapterRow(cardDef, 'III'), [], { op: 'counters', n: 1, team: true }));
  });
  defineCard('Panther Pounce', cardDef =>
    whole(
      cardDef,
      [{ zone: 'player' }, battlefield('creature')],
      fn((game, ctx) => {
        const player = playerOf(ctx.targets[0]);
        if (player !== undefined) {
          token(game, player, 'Clue');
        }
        const permanent = game.perm(ctx.targets[1]);
        if (!permanent) {
          return;
        }
        eot(permanent, { p: 1, kws: ['flying'] });
        game.untap(permanent);
      }),
    ),
  );
  defineCard('Political Triumph', cardDef => {
    trig(cardDef, 'creatureEnters', makeMode(row(cardDef, 'Whenever'), [], scryFx(1), planCounter));
    planDone(
      cardDef,
      4,
      makeMode(
        row(cardDef, 'When the'),
        [],
        fn((game, ctx) => {
          sacSelf(game, ctx);
          game.draw(ctx.ctrl, 1);
          for (const permanent of creatures(game, ctx.ctrl)) {
            game.putCounters(permanent, '+1/+1', 1);
          }
        }),
      ),
    );
  });
  defineCard('Quake, Agent of S.H.I.E.L.D.', cardDef =>
    trig(cardDef, 'castNoncreature', makeMode(row(cardDef), [battlefield('creature or land')], { op: 'tap', t: 0 })),
  );
  defineCard('Raft Security Officer', cardDef => {
    // The discount depends on the target alone, so it is two abilities: a cheaper one for the small creatures
    // and the printed one for the others.
    // The power is checked only as the ability is activated (CR 601.2f): the target stays legal on resolution
    // whatever its power is then.
    const text = row(cardDef);
    const sized = (mana: string, small: boolean, why: string) => {
      const mode = makeMode(rest(text), [battlefield('creature')], { op: 'tap', t: 0 });
      mode.check = (game, _ctrl, [id]) => {
        const permanent = game.perm(id);
        return permanent && game.power(permanent) <= 3 !== small ? why : null;
      };
      mode.checkText = why;
      ability(cardDef, text, { mana, tap: true }, mode);
    };
    sized('{1}', true, 'This costs {1} only when it targets a creature with power 3 or less.');
    sized('{2}', false, 'A creature with power 3 or less is targeted for {1}.');
  });
  defineCard('S.H.I.E.L.D. Spy Kit', cardDef =>
    when(
      cardDef,
      'equippedAttacks',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          if (game.here(ctx.ev.perm)) {
            game.untap(ctx.ev.perm);
          }
          scry(game, ctx.ctrl, 1);
        }),
      ),
      (game, self, event) => self.attached === event.perm.id && alone(game),
    ),
  );
  defineCard('Wakandan Drone Flock', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef, 'When'), [], scryFx(2))));
  defineCard('White Widow, Free Agent', cardDef =>
    trig(cardDef, 'etb', [
      makeMode(
        bullet(cardDef, 0),
        [upTo(battlefield('creature', { group: 'two' })), upTo(battlefield('creature', { group: 'two' }))],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', 1);
            }
          }
        }),
      ),
      scripted(bullet(cardDef, 1)),
    ]),
  );
  defineCard('The Mind Stone', cardDef => {
    const harness = row(cardDef, 'Harness');
    ability(
      cardDef,
      harness,
      { mana: '{5}{W}', tap: true },
      makeMode(
        harness.slice(harness.indexOf(': ') + 2),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            self.harnessed = true;
          }
        }),
      ),
    );
    when(
      cardDef,
      'endStep',
      makeMode(
        row(cardDef, '∞'),
        [
          pickOf(
            'another nonland permanent you control',
            (game, permanent, ctrl, source) =>
              permanent.ctrl === ctrl && permanent.id !== source && !game.hasType(permanent, 'land'),
            true,
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            flicker(game, permanent);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl && !!self.harnessed,
    );
  });

  // ------------------------------------------------------------------ blue

  defineCard('Aerial Doombot', cardDef => powerUp(cardDef));
  defineCard('A.I.M. Scientists', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], conniveSelf)));
  defineCard('Atlantean Cavalry', cardDef => secondDraw(cardDef, scripted(rest(row(cardDef, 'Whenever')))));
  defineCard('Atlantis Attacks', cardDef => {
    const leviathan = tokenFx(bullet(cardDef, 0).replace(/^Target player creates/, 'create'));
    const nonland = battlefield('nonland permanent', { group: 'return' });
    teamModes(
      cardDef,
      4,
      makeMode(
        bullet(cardDef, 0),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const player = playerOf(ctx.targets[0]);
          if (player !== undefined) {
            token(game, player, leviathan.token);
          }
        }),
      ),
      makeMode(
        bullet(cardDef, 1),
        [nonland, upTo(nonland)],
        fn((game, ctx) => {
          for (const id of new Set(ctx.targets.filter(Boolean))) {
            game.leave(game.perm(id), 'hand');
          }
        }),
      ),
    );
  });
  defineCard('Attuma, Atlantean Warlord', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Merfolk') && { p: 1, t: 1 },
    );
    when(
      cardDef,
      'attackAny',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.player === self.ctrl &&
        game.combat.attackers.some((attack: any) => !attack.target && sub(game, game.perm(attack.id), 'Merfolk')),
    );
  });
  defineCard('Bold Biochemist', cardDef => powerUp(cardDef));
  defineCard('Depower', cardDef => {
    hooks(cardDef).less = (game, _playerIndex, targets) =>
      game.combat?.attackers.some((attack: any) => attack.id === targets[0]) ? 2 : 0;
  });
  defineCard('Echo, Perceptive Prodigy', cardDef => {
    const text = row(cardDef, 'Copy target');
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(afterCost(text), [abilityOf('creature')], copyTargetAbility('creature')),
    );
  });
  defineCard('Falcon, Winged Wonder', cardDef => {
    const text = row(cardDef, 'enters');
    const said = text.match(/"([^"]+)"/)![1];
    const redwing = namedToken('Redwing', {
      types: ['creature'],
      subtypes: ['Bird', 'Scout'],
      typeLine: 'Token Legendary Creature — Bird Scout',
      legendary: true,
      colors: ['U'],
      power: 1,
      toughness: 1,
      keywords: ['flying'],
      text: `Flying\n${said}`,
      triggers: [{ on: 'attacks', modes: [makeMode(rest(said), [], { op: 'surveil', n: 1 })] }],
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        text,
        [],
        fn((game, ctx) => token(game, ctx.ctrl, redwing)),
      ),
    );
  });
  defineCard("Falcon's Wing Harness", cardDef => {
    entersAttached(cardDef);
  });
  defineCard('I Am Iron Man', cardDef =>
    whole(
      cardDef,
      [battlefield('artifact or creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { base: [4, 4], kws: ['flying'], add: ['artifact', 'creature'] });
        }
      }),
      { op: 'draw', n: 1 },
    ),
  );
  defineCard('Justice, Vance Astrovik', cardDef =>
    when(
      cardDef,
      'leaves',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.to === 'hand' &&
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        !game.hasType(event.perm, 'land'),
    ),
  );
  defineCard('Kang the Conqueror', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 1, t: 'self' },
        fn((game, ctx) => {
          // CR 500.7: the extra turn created last is taken first, so it is the very next turn.
          forbidPowerUps(game, game.turn + 1);
          game.extraTurns.unshift(ctx.ctrl);
          game.event(`${game.pname(ctx.ctrl)} will take an extra turn.`);
        }),
      ),
    ),
  );
  defineCard('Leader, Super-Genius', cardDef => {
    flag(cardDef, 'conniveDraw');
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'At the beginning'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            connive(game, permanent);
          }
        }),
      ),
    );
  });
  defineCard('Mister Fantastic, Reed Richards', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => game.may(ctx.ctrl, 'Draw a card?', () => game.draw(ctx.ctrl, 1))),
      ),
      (game, self, event) => event.perm.token && event.perm.ctrl === self.ctrl && !waiting(game, self, 'enters'),
    ),
  );
  defineCard('Ms. Marvel, Kamala Khan', cardDef => {
    // "You have no maximum hand size" is compiled to the noMaxHand flag, which the engine's maxHand() reads.
    hooks(cardDef).base = (game, permanent) => [
      permanent.used.embiggen === game.turn ? game.players[permanent.ctrl].hand.length : (cardDef.power ?? 0),
      cardDef.toughness ?? 0,
    ];
    when(
      cardDef,
      'cast',
      makeMode(
        rest(row(cardDef, 'Whenever')),
        [],
        { op: 'draw', n: 1 },
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            self.used.embiggen = game.turn;
          }
        }),
      ),
      targetsMine,
    );
  });
  defineCard('Multiversal Incursion', cardDef =>
    whole(
      cardDef,
      [],
      // One event creates every copy.
      fn((game, ctx) =>
        game.createTokens(
          ctx.ctrl,
          creatures(game, ctx.ctrl)
            .filter((each: any) => !each.token)
            .map((each: any) => ({ copyOf: each, n: 1, nonLegend: true })),
        ),
      ),
    ),
  );
  defineCard('Namor the Sub-Mariner', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      mine(game, permanent.ctrl, each => sub(game, each, 'Merfolk')).length,
      cardDef.toughness ?? 0,
    ];
    const text = row(cardDef, 'Whenever');
    const merfolk = tokenFx('create a 1/1 blue Merfolk creature token');
    const blue = (spellDef: CardDef) => spellDef.cost.pips.filter(pip => pip.includes('U')).length;
    when(
      cardDef,
      'castNoncreature',
      makeMode(
        text,
        [],
        fn((game, ctx) => game.exec({ ...merfolk, n: blue(game.spellDef(ctx.ev.item)) }, ctx)),
      ),
      (game, self, event) => event.player === self.ctrl && blue(game.spellDef(event.item)) > 0,
    );
  });
  defineCard('Pym Particles', cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { kws: ['vigilance', "can't be blocked"] });
        }
      }),
      { op: 'draw', n: 1 },
    ),
  );
  defineCard('Rewrite History', cardDef => {
    const spellCard = {
      ...graveyardTarget(
        'an instant or sorcery card in your graveyard',
        each => each.types.includes('instant') || each.types.includes('sorcery'),
        true,
        true,
      ),
      group: 'return',
    };
    when(
      cardDef,
      'tapped',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'draw', n: 1 }, { op: 'discard', n: 1 }, planCounter),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && !waiting(game, self, 'tapped'),
    );
    const [first, second] = row(cardDef, 'When the').split(/(?<=sacrifice it\.) /);
    planDone(
      cardDef,
      4,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          if (!sacSelf(game, ctx)) {
            return;
          }
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [spellCard, spellCard],
              fn((inner, innerCtx) => {
                for (const id of new Set(innerCtx.targets.filter(Boolean))) {
                  const card = inner.gyCard(id);
                  if (card) {
                    inner.move(card, 'hand');
                  }
                }
              }),
            ),
          );
        }),
      ),
    );
  });
  defineCard('S.H.I.E.L.D. Flying Car', cardDef => {
    withCrew(cardDef, 1);
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [upTo(battlefield('creature you control'))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
    );
  });
  defineCard('Shuri, Wakandan Inventor', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.types.includes('artifact') ? -1 : 0;
    const text = row(cardDef, 'becomes a copy');
    const artifact = battlefield('artifact you control', { group: 'artifacts' });
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(
        afterCost(text),
        [artifact, artifact],
        fn((game, ctx) => {
          const [first, second] = ctx.targets.map((id: string | null) => game.perm(id));
          if (!first || !second || first === second) {
            return;
          }
          const was = { as: first.as, face: first.face, nonLegend: first.nonLegend };
          game.become(first, second.face ?? second.as ?? second.card.name);
          first.nonLegend = true;
          game.atCleanup.push(() => {
            if (!game.here(first)) {
              return;
            }
            game.become(first, was.as);
            if (was.face) {
              game.turnFace(first, was.face);
            }
            first.nonLegend = was.nonLegend;
          });
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Super Intelligence', cardDef =>
    when(
      cardDef,
      'eachUpkeep',
      makeMode(
        row(cardDef, 'At the beginning'),
        [],
        fn((game, ctx) => game.draw(ctx.ev.player, 1)),
      ),
      (game, self, event) => game.perm(self.attached)?.ctrl === event.player,
    ),
  );
  defineCard('Super Suit', cardDef => entersAttached(cardDef, (game, permanent) => game.untap(permanent)));
  defineCard('Thirst for Knowledge', cardDef =>
    whole(
      cardDef,
      [],
      { op: 'draw', n: 3 },
      fn((game, ctx) => {
        const me = ctx.ctrl;
        const artifacts = game.players[me].hand.filter((card: any) => def(card.name).types.includes('artifact'));
        const two = () => game.discard(me, 2);
        if (!artifacts.length) {
          two();
        } else {
          game.may(
            me,
            'Discard an artifact card? Otherwise you discard two cards.',
            () =>
              game.pickCards(me, 'Discard an artifact card.', artifacts, 1, 1, (cards: any[]) =>
                game.discardCards(me, cards),
              ),
            two,
          );
        }
      }),
    ),
  );
  defineCard('The Invincible Iron Man', cardDef =>
    trig(
      cardDef,
      'combat',
      makeMode(
        row(cardDef, 'At the beginning'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.pickCards(
            me,
            'You may put an artifact card from your hand onto the battlefield.',
            game.players[me].hand.filter((card: any) => def(card.name).types.includes('artifact')),
            0,
            1,
            ([card]: any[]) => {
              if (!card || !game.take(card)) {
                return;
              }
              const self = game.perm(ctx.source);
              const gear = def(card.name).subtypes.includes('Equipment');
              game.enter(card, me, { attachTo: gear ? self?.id : undefined });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Tony Stark // The Invincible Iron Man', cardDef => {
    const text = row(cardDef, 'Look at');
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(
        afterCost(text),
        [],
        fn((game, ctx) => dig(game, ctx.ctrl, 4, 'an artifact card', each => each.types.includes('artifact'))),
      ),
    );
  });
  defineCard("Trickster's Stratagem", cardDef =>
    whole(
      cardDef,
      [battlefield('creature an opponent controls'), upTo(battlefield('creature you control'))],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        const mine1 = game.perm(ctx.targets[1]);
        const then = () => {
          if (mine1 && game.here(mine1)) {
            connive(game, mine1);
          }
        };
        if (!permanent) {
          then();
          return;
        }
        const { card, token: wasToken } = permanent;
        const { library } = game.players[card.owner];
        game.choose(
          card.owner,
          `Put ${game.label(permanent)} into your library second from the top or on the bottom.`,
          [
            { id: 'second', label: 'Second from the top' },
            { id: 'bottom', label: 'On the bottom' },
          ],
          1,
          1,
          ([id]: string[]) => {
            game.leave(permanent, id === 'bottom' ? 'bottom' : 'top');
            // Second from the top: under the card that was on top, when there is one.
            if (id === 'second' && !wasToken && library[0] === card && library.length > 1) {
              library.splice(1, 0, library.shift());
            }
            then();
          },
        );
      }),
    ),
  );
  defineCard('We Say Thee Nay!', cardDef =>
    teamSpell(
      cardDef,
      2,
      [{ zone: 'stack' }],
      fn((game, ctx) => game.exec({ op: 'counter', t: 0, unless: ctx.kicked ? 4 : 2 }, ctx)),
    ),
  );
  defineCard('Wiccan, Rising Magician', cardDef =>
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [
          pickOf(
            'another nonland, nontoken permanent',
            (game, permanent, _ctrl, source) =>
              permanent.id !== source && !permanent.token && !game.hasType(permanent, 'land'),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            blink(game, permanent, ctx);
          }
        }),
      ),
    ),
  );
  defineCard('The Wondrous Wasp', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [upTo(battlefield('creature'))],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          const self = game.perm(ctx.source);
          if (!permanent) {
            return;
          }
          game.tap(permanent);
          if (self) {
            blankWhile(permanent, self);
          }
        }),
      ),
    ),
  );
  defineCard('Secret Invasion', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          {
            zone: 'bf',
            desc: 'up to one creature other than enchanted creature',
            optional: true,
            pick: (game: G, ctrl: number, source?: string) =>
              game
                .candidates({ zone: 'bf', filter: { types: ['creature'] } }, ctrl, source)
                .filter((id: string) => id !== game.perm(source)?.attached),
          },
        ],
        fn((game, ctx) => {
          const aura = game.perm(ctx.source);
          const other = game.perm(ctx.targets[0]);
          // CR 610.3c: with the Aura gone, both effects would already have ended.
          if (!aura || !other) {
            return;
          }
          const of = copyOf(other);
          game.exec({ op: 'exileUntil', t: 0 }, ctx);
          const host = game.perm(aura.attached);
          if (host && game.here(aura)) {
            (aura.onLeave ??= []).push(becomeCopy(game, host, of));
          }
        }),
      ),
    );
  });

  // ------------------------------------------------------------------ black

  defineCard('Arnim Zola, Bio-Fanatic', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      { mana: '{3}', tap: true },
      makeMode(afterCost(text), [], { ...menaceVillain(), tapped: true }),
      {
        only: (game, _permanent, playerIndex) =>
          creatureCards(game, playerIndex) >= 2 ? null : 'You need two or more creature cards in your graveyard.',
      },
    );
  });
  defineCard('Baron Strucker, HYDRA Overlord', cardDef => {
    hooks(cardDef).tax = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && spellDef.subtypes.includes('Villain') ? -1 : 0;
    villainEnters(
      cardDef,
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          // CR 603.10 and 701.50c: with Strucker or the Villain gone, it resolves as they last existed.
          const self: any = game.perm(ctx.source) ?? game.lki(ctx.source);
          const villain = game.here(ctx.ev.perm) ? ctx.ev.perm : (game.lki(ctx.ev.perm.id) ?? ctx.ev.perm);
          self.used ??= {};
          const { used } = self;
          // Saying yes is what can be done once each turn; declining leaves it for the next Villain.
          if (used.strucker === game.turn) {
            return;
          }
          const name = game.here(villain) ? game.label(villain) : game.defOf(ctx.ev.perm).name;
          game.may(ctx.ctrl, `Have ${name} connive?`, () => {
            used.strucker = game.turn;
            connive(game, villain);
          });
        }),
      ),
      true,
    );
  });
  defineCard('Black Widow, Super Spy', cardDef =>
    when(
      cardDef,
      'combatDamage',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const them = game.players[ctx.ev.player];
          const { hit, rest: lands } = game.digUntil(ctx.ev.player, (each: CardDef) => !isLand(each));
          them.exile.push(...lands, ...hit);
          game.event(`${them.name} exiles ${names([...lands, ...hit])} from the top of their library.`);
          const self = game.perm(ctx.source);
          const [card] = hit;
          const play = () => {
            if (!card) {
              return;
            }
            game.may(me, `Take the permission to cast ${card.name} until end of turn, with mana of any type?`, () =>
              game.grant(card, { by: me, zone: 'exile', until: game.turn, any: true, spellOnly: true }),
            );
          };
          if (!self) {
            play();
          } else {
            game.may(me, `Put a +1/+1 counter on ${game.label(self)}?`, () => game.putCounters(self, '+1/+1', 1), play);
          }
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Crossbones, Malicious Mercenary', cardDef =>
    villainEnters(
      cardDef,
      makeMode(row(cardDef, 'Whenever'), [], { op: 'counters', n: 1, t: 'self' }, { op: 'damage', n: 2, each: 'opp' }),
      true,
      true,
    ),
  );
  defineCard('Cruel Alliance', cardDef => {
    teamSpell(
      cardDef,
      2,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent || (!ctx.kicked && game.defOf(permanent).mv > 3)) {
          return;
        }
        game.leave(permanent, 'exile');
        if (ctx.kicked) {
          game.life(ctx.ctrl, 3);
        }
      }),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      !choice.kicked && game.defOf(game.perm(choice.targets[0])).mv > 3
        ? 'Without teamwork the target must have mana value 3 or less.'
        : null;
  });
  defineCard('Decoy Ploy', cardDef => {
    const back = (type: string, i: number) =>
      makeMode(
        bullet(cardDef, i),
        [graveyardTarget(`a ${type} card in your graveyard`, each => each.subtypes.includes(type))],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      );
    const [villain, hero] = [back('Villain', 0), back('Hero', 1)];
    spell(cardDef, villain, hero, both(villain, hero));
  });
  defineCard('Doctor Doom', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source &&
        mine(
          game,
          source.ctrl,
          each => (game.isCreature(each) && game.hasType(each, 'artifact')) || sub(game, each, 'Plan'),
        ).length > 0 && { kws: ['indestructible'] },
    ),
  );
  defineCard('Construct a Cosmic Cube', cardDef => {
    secondDraw(cardDef, makeMode(rest(row(cardDef, 'second card')), [], menaceVillain(), planCounter));
    const [first, second] = row(cardDef, 'When the').split(/(?<=sacrifice it\.) /);
    planDone(
      cardDef,
      7,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          if (!sacSelf(game, ctx)) {
            return;
          }
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [OPP],
              fn((inner, innerCtx) => {
                const them = playerOf(innerCtx.targets[0]);
                if (them !== undefined) {
                  inner.controlPlayer(innerCtx.ctrl, them);
                }
              }),
            ),
          );
        }),
      ),
    );
  });
  defineCard('Doom Reigns Supreme', cardDef => {
    villainEnters(cardDef, makeMode(row(cardDef, 'Whenever'), [], drain(1), planCounter), false);
    const [first, second] = row(cardDef, 'When the').split(/(?<=sacrifice it\.) /);
    planDone(
      cardDef,
      5,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          if (!sacSelf(game, ctx)) {
            return;
          }
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [OPP],
              fn((inner, innerCtx) => {
                const them = inner.players[playerOf(innerCtx.targets[0])!];
                const cards = them.library.splice(0, 5);
                them.exile.push(...cards);
                inner.event(`${them.name} exiles ${names(cards)} from the top of their library.`);
                castUpTo(inner, innerCtx.ctrl, cards, 2);
              }),
            ),
          );
        }),
      ),
    );
  });
  defineCard('Elektra, Daughter of the Hand', cardDef => {
    withSneak(cardDef, '{1}{B}{B}');
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          pickOf(
            'a creature an opponent controls with power 3 or less',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl && game.isCreature(permanent) && game.power(permanent) <= 3,
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    );
  });
  defineCard('Grim Reaper, Lethal Legionnaire', cardDef => {
    const text = row(cardDef);
    const cost = parseCost('{3}{B}');
    const [first, second] = text.split(/(?<=\{3\}\{B\}\.) /);
    trig(
      cardDef,
      'attacks',
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          if (!game.plan(me, cost)) {
            return;
          }
          game.may(me, 'Pay {3}{B}?', () => {
            const plan = game.plan(me, cost);
            if (!plan) {
              return;
            }
            game.pay(me, plan);
            reflex(
              game,
              ctx,
              makeMode(
                second,
                [creatureCard()],
                fn((inner, innerCtx) => {
                  const card = inner.gyCard(innerCtx.targets[0]);
                  if (!card || !inner.take(card)) {
                    return;
                  }
                  const afterEntering = (entered: any) => {
                    // It attacks the player; the engine's combat has one opponent to attack.
                    if (inner.combat && inner.isCreature(entered)) {
                      inner.combat.attackers.push({ id: entered.id, blockers: [], blocked: false });
                    }
                  };
                  inner.enter(card, innerCtx.ctrl, { tapped: true, counters: { finality: 1 }, afterEntering });
                }),
              ),
            );
          });
        }),
      ),
    );
  });
  defineCard('HYDRA Infiltration', cardDef =>
    attacksAlone(cardDef, makeMode(row(cardDef, 'Whenever'), [OPP], { op: 'life', n: -1, t: 0 }, { op: 'life', n: 1 })),
  );
  defineCard('HYDRA Troopers', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => {
          if (creatureCards(game, ctx.ctrl) >= 2) {
            game.exec({ ...menaceVillain(), tapped: true }, ctx);
          } else {
            millCards(game, ctx.ctrl, 2);
          }
        }),
      ),
    ),
  );
  defineCard('Klaw, Sonic Subjugator', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [{ zone: 'player' }],
        fn((game, ctx) => {
          const who = playerOf(ctx.targets[0]);
          if (who === undefined) {
            return;
          }
          const n = 1 + creatureCards(game, ctx.ctrl);
          const { hand } = game.players[who];
          game.pickCards(
            who,
            `Reveal ${Math.min(n, hand.length)} card(s) from your hand.`,
            hand,
            n,
            n,
            (shown: any[]) => {
              game.event(`${game.pname(who)} reveals ${names(shown)}.`);
              game.pickCards(
                ctx.ctrl,
                `Choose a card for ${game.pname(who)} to discard.`,
                shown,
                1,
                1,
                (cards: any[]) => game.discardCards(who, cards),
              );
            },
          );
        }),
      ),
    ),
  );
  defineCard('Madame Masque', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], conniveSelf));
    secondDraw(cardDef, makeMode(row(cardDef, 'Whenever'), [], menaceVillain()));
  });
  defineCard('The Masters of Evil', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        sub(game, permanent, 'Villain') && { p: 2, t: 1 },
    );
    const text = row(cardDef, 'Discard');
    zoneAb(
      cardDef,
      'hand',
      text,
      '{1}{B}',
      'discard',
      makeMode(
        rest(text),
        [],
        fn((game, ctx) =>
          searchRevealed(
            game,
            ctx.ctrl,
            'a Plan card',
            each => each.subtypes.includes('Plan'),
            card => game.players[ctx.ctrl].hand.push(card),
          ),
        ),
      ),
    );
  });
  defineCard('M.O.D.O.K.', cardDef => {
    const text = row(cardDef, 'Pay 3 life');
    ability(
      cardDef,
      text,
      {
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].life >= 3,
          pay: (game, _permanent, playerIndex, _paid, next) => {
            game.life(playerIndex, -3);
            next();
          },
        },
      },
      makeMode(rest(text), [], conniveSelf),
      { only: (game, _permanent, playerIndex) => (game.active === playerIndex ? null : 'Only during your turn.') },
    );
    boost(
      cardDef,
      (game, source, permanent) => permanent.ctrl !== source.ctrl && game.isCreature(permanent) && { p: -1, t: -1 },
    );
  });
  defineCard('Moonstone, Harsh Mistress', cardDef =>
    trig(
      cardDef,
      'discarded',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const { card, ref } = ctx.ev;
          // CR 400.7: only the object the discard put into the graveyard, not the card back there later.
          const there = () => ref?.zone === 'graveyard' && game.same(ref) && game.players[me].graveyard.includes(card);
          if (!there()) {
            return;
          }
          game.may(
            me,
            `Exile ${card.name} from your graveyard? You may play it until the end of your next turn.`,
            () => {
              if (!there()) {
                return;
              }
              game.move(card, 'exile');
              game.grant(card, { by: me, zone: 'exile', until: nextTurnOf(game, me) });
            },
          );
        }),
      ),
    ),
  );
  defineCard('Ninja of the Hand', cardDef =>
    powerUp(cardDef, text =>
      makeMode(text, [], { op: 'discard', n: 1, each: 'opp' }, { op: 'counters', n: 1, t: 'self' }),
    ),
  );
  defineCard('Red Room Recruit', cardDef => trig(cardDef, 'etb', makeMode(row(cardDef), [], conniveSelf)));
  defineCard('Roxxon Brutes', cardDef =>
    secondDraw(cardDef, makeMode(row(cardDef, 'Whenever'), [battlefield('creature')], { op: 'counters', n: 1, t: 0 })),
  );
  defineCard('Stolen Stark Tech', cardDef =>
    entersAttached(cardDef, (_game, permanent) => eot(permanent, { kws: ['indestructible'] })),
  );
  defineCard('Swordsman, Sharp Scoundrel', cardDef => {
    villainEnters(
      cardDef,
      makeMode(
        row(cardDef, 'enters'),
        [
          upTo(
            pickOf(
              'an Equipment you control',
              (game, permanent, ctrl) => permanent.ctrl === ctrl && sub(game, permanent, 'Equipment'),
            ),
          ),
          battlefield('creature you control'),
        ],
        fn((game, ctx) => {
          const [gear, holder] = ctx.targets.map((id: string | null) => game.perm(id));
          if (!gear || !holder) {
            return;
          }
          game.attach(gear, holder, true);
          game.event(`${game.label(gear)} is attached to ${game.label(holder)}.`);
        }),
      ),
      true,
    );
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          // CR 701.50c: one that has left still connives, as it last existed.
          const { perm } = ctx.ev;
          connive(game, game.here(perm) ? perm : (game.lki(perm.id) ?? perm));
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && gearOn(game, event.perm).length > 0,
    );
  });
  defineCard('Thunderbolts Conspiracy', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          // CR 400.7: the card the creature became in the graveyard, not one that has left it and come back.
          const { ref } = ctx.ev;
          const card = ref?.card;
          if (ref?.zone !== 'graveyard' || !game.same(ref) || !game.take(card)) {
            return;
          }
          game.enter(card, card.owner, { counters: { finality: 1 }, perma: [{ add: ['Hero'] }] });
        }),
      ),
      (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Villain'),
    ),
  );
  defineCard('Too Evil to Stay Dead', cardDef => {
    teamSpell(
      cardDef,
      4,
      [creatureCard()],
      fn((game, ctx) => {
        const card = game.gyCard(ctx.targets[0]);
        if (!card || (!ctx.kicked && def(card.name).mv > 4) || !game.take(card)) {
          return;
        }
        game.enter(card, ctx.ctrl);
      }),
    );
    hooks(cardDef).check = (game, _playerIndex, choice) =>
      !choice.kicked && def(game.gyCard(choice.targets[0]).name).mv > 4
        ? 'Without teamwork the target must have mana value 4 or less.'
        : null;
  });
  defineCard('Unliving Legionnaire', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [creatureCard(undefined, true)],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
        { op: 'counters', n: 2, t: 'self' },
      ),
    ),
  );
  defineCard('Visions of Villainy', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, each => sub(game, each, 'Villain')).length ? 1 : 0;
  });
  defineCard('Whiplash, Vengeful Engineer', cardDef =>
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          // CR 603.4: "if he's equipped" is asked again as it resolves, and with Whiplash gone it counts the
          // Equipment that was attached to him as he left (CR 608.2h).
          const self = game.perm(ctx.source);
          const was = (id: string) => game.perm(id) ?? game.lki(id);
          const gone = (game.lki(ctx.source)?.attachments ?? []).filter((id: string) => {
            const each = was(id);
            return each && ('lki' in each ? each.types.includes('Equipment') : sub(game, each, 'Equipment'));
          });
          const n = self ? gearOn(game, self).length : gone.length;
          if (!n) {
            return;
          }
          game.life(1 - ctx.ctrl, -n);
          game.life(ctx.ctrl, n);
        }),
      ),
      (game, self, event) => event.perm === self && gearOn(game, self).length > 0,
    ),
  );
  defineCard("Widow's Bite", cardDef =>
    teamModes(cardDef, 3, scripted(bullet(cardDef, 0)), scripted(bullet(cardDef, 1))),
  );
  defineCard('Yellowjacket, Heartless Marauder', cardDef =>
    villainEnters(
      cardDef,
      makeMode(row(cardDef, 'Whenever'), [], { op: 'pump', t: 'self', p: 1, tt: 0, kws: ['lifelink'] }),
      true,
    ),
  );
  defineCard('Baron Helmut Zemo', cardDef => {
    when(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'Whenever you cast'), [], conniveSelf),
      (game, self, event) =>
        event.player === self.ctrl && event.item.from === 'hand' && game.spellDef(event.item).colors.includes('B'),
    );
    // Boast: the cost exiles black cards one at a time until their mana costs hold fifteen black mana symbols, and
    // after that as many more as the player likes.
    const black = (game: G, me: number) =>
      game.players[me].graveyard.filter((card: any) => def(card.name).colors.includes('B'));
    const symbols = (cards: any[]) =>
      cards.reduce((sum, card) => sum + def(card.name).cost.pips.filter(pip => pip.includes('B')).length, 0);
    const exileBlack = {
      can: (game: G, _self: any, me: number) => symbols(black(game, me)) >= 15,
      pay: (game: G, _self: any, me: number, paid: any, next: () => void) => {
        paid.exiled = [];
        const more = () => {
          const have = symbols(paid.exiled);
          const left = black(game, me);
          if (have >= 15 && !left.length) {
            next();
            return;
          }
          game.pickCards(
            me,
            `Boast: exile black cards from your graveyard with fifteen or more black mana symbols among their mana costs (${have} so far). Choose one more${have >= 15 ? ', or none to stop' : ''}.`,
            left,
            have >= 15 ? 0 : 1,
            1,
            ([card]: any[]) => {
              if (!card) {
                next();
                return;
              }
              game.move(card, 'exile');
              paid.exiled.push(card);
              more();
            },
          );
        };
        more();
      },
    };
    // "You may cast up to three of the copies", one at a time.
    const castCopies = (game: G, me: number, cards: any[], left: number) => {
      if (!left || !cards.length) {
        return;
      }
      game.pickCards(
        me,
        `You may cast a copy of one of these without paying its mana cost (${left} more). Choose none to stop.`,
        cards,
        0,
        1,
        ([card]: any[]) => {
          if (!card) {
            return;
          }
          let more = left - 1;
          game.castFree(me, game.newCard(card.name, me), {
            copy: true,
            otherwise: () => {
              more = left;
            },
          });
          const others = cards.filter(each => each !== card);
          game.queue.unshift(() => castCopies(game, me, others, more));
        },
      );
    };
    const line = row(cardDef, 'Boast — ');
    ability(
      cardDef,
      line,
      { extra: exileBlack },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => castCopies(game, ctx.ctrl, ctx.paid?.exiled ?? [], 3)),
      ),
      {
        once: true,
        only: (game, self) => (self.used.attacked === game.turn ? null : 'Boast: only if it attacked this turn.'),
      },
    );
  });

  // ------------------------------------------------------------------ red

  defineCard('Avengers Disassembled', cardDef => {
    const sweep = makeMode(
      bullet(cardDef, 0),
      [],
      fn((game, ctx) => {
        for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
          game.damagePerm(permanent, 3, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    );
    const raze = makeMode(
      bullet(cardDef, 1),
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
            each => each.basic && isLand(each),
            card => game.enter(card, owner, { tapped: true }),
          ),
        );
      }),
    );
    spell(cardDef, sweep, raze, both(sweep, raze));
  });
  defineCard('Death to Our Enemies', cardDef => {
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => token(game, ctx.ctrl, 'Treasure', { tapped: true })),
        planCounter,
      ),
    );
    const [first, second] = row(cardDef, 'When the').split(/(?<=sacrifice it\.) /);
    // "Among one or two targets": two slots of one group, so the same target cannot take both shares.
    const slots = anyNumber({ zone: 'any' }, 2, 'enemies');
    slots[0] = { ...slots[0], optional: false };
    const split = divided(second, 7, slots, { op: 'damage' });
    planDone(
      cardDef,
      4,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          if (sacSelf(game, ctx)) {
            game.trigQ.push({ ...reflexOf(game, ctx), trig: { on: 'fn', modes: [split] } });
          }
        }),
      ),
    );
  });
  defineCard("Evil's Thrall", cardDef =>
    whole(
      cardDef,
      [battlefield('creature')],
      fn((game, ctx) => {
        const me = ctx.ctrl;
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const value = game.defOf(permanent).mv;
        const longer = mine(game, me, each => sub(game, each, 'Villain') && game.defOf(each).mv > value).length > 0;
        if (longer) {
          // A control effect with a duration, so it ends in the cleanup step of that turn and whatever control
          // effect came before it applies again.
          const until = nextTurnOf(game, me);
          game.controlFor(
            permanent,
            me,
            (inner: G) => inner.turn > until || (inner.turn === until && inner.step === 'cleanup'),
          );
        } else {
          game.gainControl(permanent, me, true);
        }
        game.untap(permanent);
        eot(permanent, { kws: ['haste'] });
      }),
    ),
  );
  defineCard('Fin Fang Foom', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'copySpell' }, { op: 'counters', n: 2, t: 'self' }),
      (game, self, event) =>
        event.player === self.ctrl &&
        isSpellCard(game.spellDef(event.item)) &&
        event.item.targets.some((id: string | null) => {
          const permanent = game.perm(id);
          return permanent && (game.hasType(permanent, 'artifact') || game.hasType(permanent, 'land'));
        }),
    ),
  );
  defineCard('Hawkeye, Master Marksman', cardDef => {
    const arrows = [
      makeMode(bullet(cardDef, 0), [battlefield('creature')], { op: 'pump', t: 0, p: 0, tt: 0, kws: ["can't block"] }),
      makeMode(bullet(cardDef, 1), [{ zone: 'player' }], { op: 'damage', n: 2, t: 0 }),
      makeMode(bullet(cardDef, 2), [], { op: 'discard', n: 1 }, { op: 'draw', n: 1 }),
    ].map((mode, i) => ({ ...mode, name: bulletName(cardDef, i) }));
    trig(
      cardDef,
      'tapped',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const most = [3, 2, 1].find(n => game.plan(me, { generic: n, pips: [] })) ?? 0;
          if (!most) {
            return;
          }
          game.choose(
            me,
            'Pay {1} how many times?',
            Array.from({ length: most + 1 }, (_, n) => ({ id: `${n}`, label: `${n}` })),
            1,
            1,
            ([id]: string[]) => {
              const plan = +id && game.plan(me, { generic: +id, pips: [] });
              if (!plan) {
                return;
              }
              game.pay(me, plan);
              game.trigQ.push({ ...reflexOf(game, ctx), trig: { on: 'fn', modes: subsets(arrows, +id) } });
            },
            true,
          );
        }),
      ),
    );
  });
  defineCard("Hawkeye's Bow", cardDef =>
    when(
      cardDef,
      'tapped',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const { perm: holder } = ctx.ev;
          game.damagePlayer(1 - ctx.ctrl, 1, game.kws(holder), holder.ctrl, holder);
        }),
      ),
      (_game, self, event) => self.attached === event.perm.id,
    ),
  );
  defineCard('Hex Magic', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const me = ctx.ctrl;
        const player = game.players[me];
        const cards = player.hand.splice(0);
        player.exile.push(...cards);
        game.event(`${player.name} exiles ${names(cards)} from their hand.`);
        game.draw(me, cards.length);
        for (const card of cards) {
          game.grant(card, { by: me, zone: 'exile', until: nextTurnOf(game, me) });
        }
      }),
    ),
  );
  defineCard('HULK SMASH!', cardDef =>
    teamModes(
      cardDef,
      4,
      makeMode(
        bullet(cardDef, 0),
        [pickOf('a noncreature artifact', (game, each) => game.hasType(each, 'artifact') && !game.isCreature(each))],
        { op: 'destroy', t: 0 },
      ),
      makeMode(
        bullet(cardDef, 1),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const [source, victim] = ctx.targets.map((id: string | null) => game.perm(id));
          if (source && victim) {
            game.damagePerm(victim, game.power(source), game.kws(source), source.ctrl, source);
          }
        }),
      ),
    ),
  );
  defineCard('Human Torch, Johnny Storm', cardDef => {
    const allies = (game: G, self: any) =>
      mine(game, self.ctrl, each => each !== self && sub(game, each, 'Hero')).length > 0;
    when(
      cardDef,
      'draw',
      makeMode(
        row(cardDef, 'Whenever'),
        [OPP],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self ? allies(game, self) : mine(game, ctx.ctrl, each => sub(game, each, 'Hero')).length > 0) {
            game.exec({ op: 'damage', n: 1, t: 0 }, ctx);
          }
        }),
      ),
      (game, self, event) => event.player === self.ctrl && allies(game, self),
    );
    powerUp(cardDef);
  });
  defineCard('HYDRA Assault Robot', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef), [OPP], { op: 'damage', n: 1, t: 0 }),
      (game, self, event) =>
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        (sub(game, event.perm, 'Villain') || game.hasType(event.perm, 'artifact')),
    ),
  );
  defineCard('Iron Fist, Living Weapon', cardDef => {
    const text = row(cardDef);
    const said = text.match(/"([^"]+)"/)![1];
    const strike = {
      cost: { tap: true },
      text: said,
      modes: [
        makeMode(
          rest(said),
          [anyOther],
          fn((game, ctx) => {
            const power = lastPower(game, ctx.source);
            if (power !== undefined) {
              game.exec({ op: 'damage', n: power, t: 0 }, ctx);
            }
          }),
        ),
      ],
    };
    GRANTS.set(cardDef.name, (game, source, permanent) =>
      permanent === source && source.used.ironFist === game.turn && game.defOf(source).name === cardDef.name
        ? [strike]
        : [],
    );
    when(
      cardDef,
      'cast',
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            self.used.ironFist = game.turn;
          }
        }),
      ),
      targetsMine,
    );
  });
  defineCard('Jessica Jones, Private Eye', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      {
        tap: true,
        extra: {
          can: () => true,
          pay: (game, permanent, _playerIndex, _paid, next) => {
            game.putCounters(permanent, 'stun', 1);
            next();
          },
        },
      },
      makeMode(
        afterCost(text),
        [],
        fn((game, ctx) => {
          const power = lastPower(game, ctx.source);
          if (power !== undefined) {
            game.exec({ op: 'impulse', n: Math.max(0, power), until: 'turn' }, ctx);
          }
        }),
      ),
    );
  });
  defineCard("K'un-Lun Warrior", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) => sacOrDiscard(game, ctx.ctrl, () => game.draw(ctx.ctrl, 1))),
      ),
    ),
  );
  defineCard('Loki Laufeyson', cardDef => {
    const text = row(cardDef, 'When you next');
    ability(
      cardDef,
      text,
      { mana: '{1}', tap: true },
      makeMode(
        afterCost(text),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          let size = lastPower(game, ctx.source) ?? 0;
          let done = false;
          game.turnTrigs.push({
            on: 'cast',
            ctrl: ctx.ctrl,
            name: cardDef.name,
            text: afterCost(text).replace(/^.* this turn, c/, 'C'),
            test: (event: any) => {
              // His power is read as the spell is cast; once he is gone, the last power he had counts.
              if (self && game.here(self)) {
                size = game.power(self);
              }
              if (done || event.player !== ctx.ctrl || !isSpellCard(game.spellDef(event.item))) {
                return false;
              }
              if (spellValue(game, event.item) > size) {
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
    powerUp(cardDef);
  });
  defineCard('Machinesmith Automaton', cardDef =>
    when(
      cardDef,
      'enters',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.perm !== self && event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
    ),
  );
  defineCard('Misty Knight, Hero for Hire', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      {
        mana: '{2}',
        tap: true,
        extra: {
          can: (game, _permanent, playerIndex) => game.players[playerIndex].hand.length > 0,
          pay: (game, _permanent, playerIndex, _paid, next) =>
            game.pickCards(playerIndex, 'Discard a card.', game.players[playerIndex].hand, 1, 1, (cards: any[]) => {
              game.discardCards(playerIndex, cards);
              next();
            }),
        },
      },
      makeMode(
        afterCost(text),
        [],
        fn((game, ctx) => game.draw(ctx.ctrl, game.players[ctx.ctrl].stats.discarded ?? 0)),
      ),
    );
  });
  defineCard('Photon Blast Barrage', cardDef => {
    cardDef.castTrig = [
      makeMode(
        row(cardDef, 'When you cast'),
        [],
        fn((game, ctx) => {
          const { item } = ctx.ev;
          // Each copy is made, and given its targets, before the next one.
          const again = (left: number) => {
            if (!left || !game.stack.includes(item)) {
              return;
            }
            game.copySpell(item, ctx.ctrl);
            game.queue.unshift(() => again(left - 1));
          };
          again(item.x ?? 0);
        }),
      ),
    ];
  });
  defineCard('Red Hulk', cardDef => {
    const [first, second] = row(cardDef, 'Whenever').split(/ (?=When you do)/);
    when(
      cardDef,
      'damaged',
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1);
          reflex(
            game,
            ctx,
            makeMode(
              second,
              [anyOther],
              // Gone by now, he deals damage equal to the counters he last had (CR 608.2h), which the permanent he
              // was still holds.
              fn((inner, innerCtx) => inner.exec({ op: 'damage', n: self.counters['+1/+1'] ?? 0, t: 0 }, innerCtx)),
            ),
          );
        }),
      ),
      (_game, self, event) => event.perm === self,
    );
  });
  defineCard('Repulsor Blast', cardDef =>
    teamSpell(
      cardDef,
      2,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (!permanent) {
          return;
        }
        const owner = permanent.ctrl;
        game.damagePerm(permanent, 5, ctx.kws, ctx.ctrl, game.dealer(ctx));
        if (ctx.kicked) {
          game.damagePlayer(owner, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }
      }),
    ),
  );
  defineCard('The Scarlet Witch', cardDef => {
    hooks(cardDef).tax = (game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && isSpellCard(spellDef) && spellDef.mv >= 4 ? -Math.max(0, game.power(source)) : 0;
  });
  defineCard('Team Tactics', cardDef =>
    teamSpell(
      cardDef,
      1,
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          eot(permanent, { kws: ctx.kicked ? ['double strike', 'trample'] : ['double strike'] });
        }
      }),
    ),
  );
  defineCard('Thor, God of Thunder', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [
          graveyardTarget(
            'an Equipment, instant or sorcery card in your graveyard',
            each => each.subtypes.includes('Equipment') || isSpellCard(each),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (!card) {
            return;
          }
          game.move(card, 'exile');
          game.grant(card, { by: ctx.ctrl, zone: 'exile', until: nextTurnOf(game, ctx.ctrl) });
        }),
      ),
    );
    trig(
      cardDef,
      'castNoncreature',
      makeMode(
        row(cardDef, 'Whenever'),
        [{ zone: 'any' }],
        fn((game, ctx) => game.exec({ op: 'damage', n: spellValue(game, ctx.ev.item), t: 0 }, ctx)),
      ),
    );
  });
  defineCard('Truck Toss', cardDef => {
    hooks(cardDef).less = (game, playerIndex) =>
      mine(game, playerIndex, each => sub(game, each, 'Vehicle')).length ? 2 : 0;
  });
  defineCard('Vision of Love', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => sacOrDiscard(game, ctx.ctrl, () => game.draw(ctx.ctrl, 2))),
    ),
  );
  defineCard('Volcanic Villain', cardDef => powerUp(cardDef));
  defineCard('Wonder Man, Hollywood Hero', cardDef => {
    flag(cardDef, POWERUP_AGAIN);
    powerUp(cardDef);
  });

  // ------------------------------------------------------------------ green

  // Two creatures fight: each deals damage equal to its power to the other.
  const fight = (game: G, first: any, second: any) => {
    const [mine1, theirs] = [game.power(first), game.power(second)];
    game.damagePerm(second, mine1, game.kws(first), first.ctrl, first);
    game.damagePerm(first, theirs, game.kws(second), second.ctrl, second);
  };
  const fightMode = (text: string) =>
    makeMode(
      text,
      [battlefield('creature you control'), battlefield('creature an opponent controls')],
      fn((game, ctx) => {
        const [first, second] = ctx.targets.map((id: string | null) => game.perm(id));
        if (first && second) {
          fight(game, first, second);
        }
      }),
    );
  const double = (game: G, permanent: any, kws: string[] = []) =>
    eot(permanent, { p: game.power(permanent), t: game.toughness(permanent), kws });

  defineCard("Ant-Man's Army", cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Create a Food token or a Treasure token.',
            ['Food', 'Treasure'].map(id => ({ id, label: id })),
            1,
            1,
            ([id]: string[]) => token(game, ctx.ctrl, id),
          ),
        ),
      ),
    ),
  );
  defineCard('Call Damage Control', cardDef => {
    const kinds = ['artifact', 'creature', 'enchantment', 'land'].map((type, i) =>
      makeMode(
        bullet(cardDef, i),
        [
          graveyardTarget(
            `${type === 'land' ? 'a' : 'an'} ${type} card in your graveyard`.replace('an creature', 'a creature'),
            each => each.types.includes(type),
          ),
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      ),
    );
    spell(cardDef, ...subsets(kinds, 2), makeMode('Choose none of the four.', []));
  });
  defineCard('Claim the Kingdom', cardDef => {
    const [first, second] = row(cardDef, 'When the').split(/(?<=sacrifice it\.) /);
    trig(
      cardDef,
      'landfall',
      makeMode(
        row(cardDef, 'Landfall'),
        [battlefield('creature you control')],
        { op: 'counters', n: 1, t: 0 },
        planCounter,
      ),
    );
    planDone(
      cardDef,
      4,
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          if (!sacSelf(game, ctx)) {
            return;
          }
          reflex(
            game,
            ctx,
            makeMode(second, [battlefield('creature you control')], {
              op: 'counters',
              kind: 'indestructible',
              n: 1,
              t: 0,
            }),
          );
        }),
      ),
    );
  });
  defineCard("Earth's Mightiest Heroes", cardDef =>
    teamSpell(
      cardDef,
      5,
      [],
      fn((game, ctx) => {
        const me = ctx.ctrl;
        const player = game.players[me];
        const top = player.library.splice(0, 8);
        game.event(`${player.name} reveals ${names(top)}.`);
        game.pickCards(
          me,
          `You revealed ${names(top)}. You may put ${ctx.kicked ? 'any number of creature cards' : 'a creature card'} from among them onto the battlefield; the rest go to your graveyard.`,
          top.filter((card: any) => isCreatureCard(def(card.name))),
          0,
          ctx.kicked ? top.length : 1,
          (cards: any[]) => {
            for (const gone of top.filter((card: any) => !cards.includes(card))) {
              game.bury(gone);
            }
            game.enterAll(cards.map((card: any) => ({ card, ctrl: me })));
          },
        );
      }),
    ),
  );
  defineCard('Epic Fight', cardDef => {
    const grow = makeMode(
      bullet(cardDef, 0),
      [battlefield('creature')],
      fn((game, ctx) => {
        const permanent = game.perm(ctx.targets[0]);
        if (permanent) {
          double(game, permanent);
        }
      }),
    );
    const brawl = fightMode(bullet(cardDef, 1));
    spell(cardDef, grow, brawl, both(grow, brawl));
  });
  defineCard('Go Nuts!', cardDef =>
    teamModes(
      cardDef,
      3,
      makeMode(bullet(cardDef, 0), [battlefield('creature')], { op: 'counters', n: 1, t: 0 }),
      fightMode(bullet(cardDef, 1)),
    ),
  );
  defineCard('Guerrilla Gorilla', cardDef => {
    const text = row(cardDef, 'Sacrifice');
    ability(
      cardDef,
      text,
      { sac: true },
      makeMode(
        rest(text),
        [
          pickOf(
            'a noncreature artifact or noncreature enchantment',
            (game, each) =>
              !game.isCreature(each) && (game.hasType(each, 'artifact') || game.hasType(each, 'enchantment')),
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
      { sorcery: true },
    );
  });
  defineCard('Hellcat, Undying Vigilante', cardDef =>
    trig(
      cardDef,
      'dies',
      makeMode(
        row(cardDef, 'dies'),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (!game.players[card.owner].graveyard.includes(card) || !game.take(card)) {
            return;
          }
          game.enter(card, card.owner, { counters: { '+1/+1': 1 }, blank: true, perma: [{ kws: ['haste'] }] });
        }),
      ),
    ),
  );
  defineCard('Hercules, Prince of Power', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 1, t: 'self' },
        { op: 'pump', t: 'self', p: 0, tt: 0, kws: ['vigilance', 'indestructible', 'haste'] },
      ),
    ),
  );
  defineCard('Hulkling, Burgeoning Bruiser', cardDef => {
    // The entering creature as it last existed if it has left by the time the trigger resolves (CR 608.2h).
    const bigger = (game: G, self: any, other: any) => {
      const [power, toughness] = game.here(other)
        ? [game.power(other), game.toughness(other)]
        : [game.lki(other.id)?.power ?? 0, game.lki(other.id)?.toughness ?? 0];
      return power > game.power(self) || toughness > game.toughness(self);
    };
    when(
      cardDef,
      'creatureEnters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && bigger(game, self, ctx.ev.perm)) {
            game.putCounters(self, '+1/+1', 1);
          }
        }),
      ),
      (game, self, event) => event.perm !== self && event.perm.ctrl === self.ctrl && bigger(game, self, event.perm),
    );
  });
  defineCard('Mister Hyde, Monster Within', cardDef =>
    trig(cardDef, 'upkeep', [
      makeMode(bullet(cardDef, 0), [], { op: 'counters', n: 1, t: 'self' }),
      makeMode(
        bullet(cardDef, 1),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const kindsOf = (permanent: any) =>
            Object.keys(permanent.counters).filter(kind => permanent.counters[kind] > 0);
          game.pickPerms(
            me,
            'Choose a creature you control to remove a counter from.',
            creatures(game, me).filter((each: any) => kindsOf(each).length > 0),
            1,
            1,
            ([permanent]: any[]) => {
              if (!permanent) {
                return;
              }
              game.choose(
                me,
                `Remove which kind of counter from ${game.label(permanent)}?`,
                kindsOf(permanent).map(kind => ({ id: kind, label: kind })),
                1,
                1,
                ([kind]: string[]) => {
                  permanent.counters[kind] -= 1;
                  game.draw(me, 1);
                },
              );
            },
          );
        }),
      ),
    ]),
  );
  defineCard('Mole Man, Moloid Master', cardDef => {
    hooks(cardDef).permit = (game, _source, playerIndex) => {
      const { graveyard } = game.players[playerIndex];
      return graveyard
        .filter((card: any) => isLand(def(card.name)))
        .map((card: any) => ({ c: card, zone: graveyard, landOnly: true }));
    };
    const text = row(cardDef, 'Landfall');
    const said = text.match(/"([^"]+)"/)![1];
    const moloid = namedToken('Moloid', {
      types: ['creature'],
      subtypes: ['Minion'],
      typeLine: 'Token Creature — Minion',
      colors: ['G'],
      power: 1,
      toughness: 1,
      text: said,
      triggers: [
        {
          on: 'attacks',
          modes: [
            makeMode(
              rest(said),
              [],
              fn((game, ctx) => game.may(ctx.ctrl, 'Mill a card?', () => millCards(game, ctx.ctrl, 1))),
            ),
          ],
        },
      ],
    });
    trig(
      cardDef,
      'landfall',
      makeMode(
        text,
        [],
        fn((game, ctx) => token(game, ctx.ctrl, moloid)),
      ),
    );
  });
  defineCard('Pet Avengers', cardDef => powerUp(cardDef));
  defineCard('Powerful Broker', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      { tap: true },
      makeMode(
        rest(text),
        [
          {
            zone: 'any',
            desc: 'a permanent or a player (P0 or P1)',
            pick: (game: G, ctrl: number) => [
              ...game.candidates({ zone: 'player' }, ctrl),
              ...game.candidates({ zone: 'bf' }, ctrl),
            ],
          },
        ],
        fn((game, ctx) => {
          // Poison is the only kind of counter a player can have in this engine.
          const who = playerOf(ctx.targets[0]);
          if (who !== undefined) {
            if (game.players[who].poison) {
              game.poison(who, 1, ctx.ctrl);
            }
            return;
          }
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          for (const kind of Object.keys(permanent.counters)) {
            if (permanent.counters[kind] > 0) {
              game.putCounters(permanent, kind, 1);
            }
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Punishing Punch', cardDef => {
    hooks(cardDef).less = (game, playerIndex) => (creatureCards(game, playerIndex) >= 2 ? 2 : 0);
    spell(
      cardDef,
      makeMode(
        row(cardDef, 'Target creature'),
        [battlefield('creature you control'), battlefield('creature an opponent controls')],
        fn((game, ctx) => {
          const [source, victim] = ctx.targets.map((id: string | null) => game.perm(id));
          if (source && victim) {
            game.damagePerm(victim, 2 * game.power(source), game.kws(source), source.ctrl, source);
          }
        }),
      ),
    );
  });
  defineCard('Rapid Rescue', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => millAndTake(game, ctx.ctrl, 2)),
      { op: 'life', n: 2 },
    ),
  );
  defineCard('Reptil, Dinomorpher', cardDef => {
    const shape = (has: string, cost: string, base: [number, number], kws: string[]) => {
      const text = row(cardDef, has);
      ability(
        cardDef,
        text,
        { mana: cost },
        makeMode(
          rest(text),
          [],
          fn((game, ctx) => {
            const self = game.perm(ctx.source);
            if (self) {
              eot(self, { base, kws, subs: ['Dinosaur', 'Hero'] });
            }
          }),
        ),
      );
    };
    shape('{3}', '{3}', [3, 5], ['reach', 'vigilance']);
    shape('{6}', '{6}', [6, 6], ['trample']);
  });
  defineCard('Restorative Technique', cardDef =>
    whole(
      cardDef,
      [{ zone: 'player' }, upTo(battlefield('creature'))],
      fn((game, ctx) => {
        const who = playerOf(ctx.targets[0]);
        if (who === undefined) {
          return;
        }
        game.life(who, 2);
        search(
          game,
          who,
          'a basic land card',
          each => each.basic && isLand(each),
          card => game.enter(card, who, { tapped: true }),
        );
      }),
      { op: 'counters', n: 1, t: 1 },
    ),
  );
  defineCard('Rick Jones, Destined Sidekick', cardDef => {
    const text = row(cardDef);
    ability(
      cardDef,
      text,
      { mana: '{3}', tap: true },
      makeMode(
        rest(text),
        [],
        fn((game, ctx) => {
          const cards = millCards(game, ctx.ctrl, 4);
          game.pickCards(
            ctx.ctrl,
            'You may put a Hero or enchantment card from among the milled cards into your hand.',
            cards.filter((card: any) => {
              const each = def(card.name);
              return (
                game.players[ctx.ctrl].graveyard.includes(card) &&
                (each.subtypes.includes('Hero') || each.types.includes('enchantment'))
              );
            }),
            0,
            1,
            (chosen: any[]) => {
              for (const card of chosen) {
                game.move(card, 'hand');
              }
            },
          );
        }),
      ),
    );
  });
  defineCard('Serpent Specialist', cardDef => powerUp(cardDef));
  defineCard('She-Hulk, Jade Defender', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [upTo(battlefield('artifact or enchantment'))],
        { op: 'destroy', t: 0 },
        { op: 'counters', n: 1, t: 'self' },
      ),
    ),
  );
  defineCard('Training Regimen', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        (permanent.counters['+1/+1'] ?? 0) > 0 && { kws: ['trample'] },
    ),
  );
  defineCard('The Unbeatable Squirrel Girl', cardDef => {
    const squirrel = tokenFx('create a 1/1 green Squirrel creature token');
    const text = row(cardDef, 'enters or attacks');
    trig(cardDef, 'etb', makeMode(text, [], squirrel));
    trig(cardDef, 'attacks', makeMode(text, [], squirrel));
    const love = row(cardDef, '{1}{G}{G}{G}');
    ability(
      cardDef,
      love,
      { mana: '{1}{G}{G}{G}' },
      makeMode(
        rest(love),
        [],
        fn((game, ctx) =>
          game.exec({ ...squirrel, n: mine(game, ctx.ctrl, each => sub(game, each, 'Squirrel')).length }, ctx),
        ),
      ),
    );
  });
  defineCard('Wakandan Royal Guard', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [battlefield('creature')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (!permanent) {
            return;
          }
          game.putCounters(permanent, '+1/+1', permanent.id !== ctx.source && sub(game, permanent, 'Hero') ? 2 : 1);
        }),
      ),
    ),
  );

  // ------------------------------------------------------------------ multicolor, artifacts and lands

  const artifactsOf = (game: G, me: number) => mine(game, me, each => game.hasType(each, 'artifact'));

  defineCard('Abomination, Terrifying Titan', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [upTo(battlefield('creature an opponent controls'))],
        { op: 'counters', n: 1, t: 'self' },
        fn((game, ctx) => {
          const [self, other] = [game.perm(ctx.source), game.perm(ctx.targets[0])];
          if (self && other) {
            fight(game, self, other);
          }
        }),
      ),
    ),
  );
  defineCard('Wolverine, Fierce Fighter', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(rest(row(cardDef, 'enters')), [upTo(battlefield('other creature'))], { op: 'fight', t: 'self', t2: 0 }),
    );
    // The replacement is carried out as the damage is marked, so damage that is prevented heals nothing. Combat
    // damage of the same damage step is dealt at the same time, so a second hit in one batch heals nothing either.
    // ponytail: a prevention effect cannot be ordered after this replacement, so prevented damage never heals him.
    trig(cardDef, 'damaged', [], {
      when: (game, self, event) => {
        if (event.perm !== self) {
          return false;
        }
        const sameTime = event.batch !== undefined && self.healedIn === event.batch;
        // Damage from a source with wither was dealt as -1/-1 counters, so none of it is marked.
        const wither = event.src ? game.kws(event.src).has('wither') : !!event.lki?.kws.has('wither');
        if (!sameTime) {
          self.damage = wither ? 0 : event.n;
          self.dt = false;
        }
        self.healedIn = event.batch;
        return false;
      },
    });
  });
  defineCard('Avengers: Under Siege', cardDef => {
    chapter(
      cardDef,
      [2],
      makeMode(
        chapterRow(cardDef, 'II'),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter(
            (each: any) => game.isCreature(each) && !sub(game, each, 'Villain'),
          )) {
            game.damagePerm(permanent, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
          }
          game.damagePlayer(1 - ctx.ctrl, 2, ctx.kws, ctx.ctrl, game.dealer(ctx));
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        chapterRow(cardDef, 'III'),
        [],
        fn((game, ctx) => {
          const villains = mine(game, ctx.ctrl, each => sub(game, each, 'Villain')).length;
          if (villains) {
            game.createTokens(ctx.ctrl, [{ name: 'Treasure', n: villains }]);
          }
        }),
      ),
    );
  });
  defineCard('World War Hulk', cardDef => {
    // The next red or green creature spell its controller casts this turn may be cast for nothing rather than its
    // mana cost, from whatever zone it is cast from; the rule is over once such a spell is cast, used or not.
    const fits = (spellDef: CardDef) =>
      spellDef.types.includes('creature') && spellDef.colors.some(color => color === 'R' || color === 'G');
    const castSoFar = (game: G, playerIndex: number) =>
      game.turnLog.cast.filter((cast: any) => cast.player === playerIndex && fits(def(cast.name))).length;
    chapter(
      cardDef,
      [1],
      makeMode(
        chapterRow(cardDef, 'I'),
        [],
        fn((game, ctx) => {
          const before = castSoFar(game, ctx.ctrl);
          const over = thisTurn(game);
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                altCost: (_game: G, _source: any, _playerIndex: number, spellDef: CardDef) =>
                  fits(spellDef) ? [{ cost: parseCost('{0}'), text: 'nothing (World War Hulk)' }] : [],
              },
            },
            (inner: G) => over(inner) || castSoFar(inner, ctx.ctrl) > before,
          );
        }),
      ),
    );
    chapter(
      cardDef,
      [2],
      makeMode(chapterRow(cardDef, 'II'), [battlefield('creature you control')], { op: 'counters', t: 0, n: 3 }),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        chapterRow(cardDef, 'III'),
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            double(game, permanent, ['trample']);
          }
        }),
      ),
    );
  });
  defineCard('Black Panther, Vanguard', cardDef =>
    trig(
      cardDef,
      'enters',
      [
        makeMode(bullet(cardDef, 0), [], tokenFx('create a 1/1 white Soldier creature token')),
        makeMode(
          bullet(cardDef, 1),
          [],
          fn((game, ctx) => {
            for (const permanent of creatures(game, ctx.ctrl)) {
              eot(permanent, { p: 1, t: 1 });
            }
          }),
        ),
      ],
      {
        when: (game, self, event) =>
          event.perm !== self && event.perm.ctrl === self.ctrl && !event.perm.token && sub(game, event.perm, 'Hero'),
      },
    ),
  );
  defineCard('Black Widow, Double Agent', cardDef =>
    attacksAlone(
      cardDef,
      makeMode(
        row(cardDef, 'attacks alone'),
        [],
        fn((_game, ctx) => eot(ctx.ev.perm, { kws: ['first strike', 'menace'] })),
      ),
    ),
  );
  defineCard("Captain America's Shield", cardDef =>
    trig(
      cardDef,
      'equippedAttacks',
      makeMode(row(cardDef, 'Whenever'), [battlefield('creature an opponent controls')], { op: 'tap', t: 0 }),
    ),
  );
  defineCard('The Coming of Galactus', cardDef => {
    const text = chapterRow(cardDef, 'IV');
    const said = text.match(/"([^"]+)"/)![1];
    const galactus = namedToken('Galactus', {
      types: ['creature'],
      subtypes: ['Elder', 'Alien'],
      typeLine: 'Token Legendary Creature — Elder Alien',
      legendary: true,
      colors: ['B'],
      power: 16,
      toughness: 16,
      keywords: ['flying', 'trample'],
      text: `Flying, trample\n${said}`,
      triggers: [{ on: 'attacks', modes: [makeMode(rest(said), [battlefield('land')], { op: 'destroy', t: 0 })] }],
    });
    chapter(
      cardDef,
      [4],
      makeMode(
        text,
        [],
        fn((game, ctx) => token(game, ctx.ctrl, galactus)),
      ),
    );
  });
  defineCard('Dependable Quinjet', cardDef => withCrew(cardDef, 4));
  defineCard('Ghost, Spectral Saboteur', cardDef =>
    boost(cardDef, (_game, source, permanent) => permanent === source && { kws: ["can't be blocked"] }),
  );
  defineCard('H.E.R.B.I.E. Scout Unit', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enters'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          game.draw(me, 1);
          game.pickCards(
            me,
            'You may put a land card from your hand onto the battlefield tapped.',
            game.players[me].hand.filter((card: any) => isLand(def(card.name))),
            0,
            1,
            ([card]: any[]) => {
              if (card && game.take(card)) {
                game.enter(card, me, { tapped: true });
              }
            },
          );
        }),
      ),
    ),
  );
  defineCard('Hulk, Gamma Goliath', cardDef => {
    flag(cardDef, POWERUP_LESS);
    powerUp(cardDef, text => makeMode(text, [], { op: 'counters', n: 5, t: 'self' }));
  });
  defineCard('Iron Man, Master of Machines', cardDef => {
    flag(cardDef, WATCH);
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent === source && {
          p: artifactsOf(game, source.ctrl).filter((each: any) => each !== source).length,
          t: 0,
        },
    );
    const entered = (game: G, me: number) => (game.players[me].stats.artifactEntered ?? 0) > 0;
    when(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          if (entered(game, ctx.ctrl)) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
      (game, self, event) => event.perm === self && entered(game, self.ctrl),
    );
  });
  defineCard('Kang, Temporal Tyrant', cardDef => {
    trig(cardDef, 'attacks', makeMode(row(cardDef, 'attacks'), [], conniveSelf));
    secondDraw(cardDef, makeMode(row(cardDef, 'second card'), [], drain(1)));
  });
  defineCard('Killmonger, Scourge of Wakanda', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && creatureCards(game, source.ctrl) >= 2 && { p: 2, t: 1 },
    ),
  );
  defineCard('Madame Hydra', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(row(cardDef, 'Whenever'), [], menaceVillain()),
      (game, self, event) => event.player === self.ctrl && game.spellDef(event.item).subtypes.includes('Villain'),
    ),
  );
  defineCard('The Mighty Thor, Jane Foster', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [
          upTo(
            pickOf(
              'a nontoken artifact or creature',
              (game, each) => !each.token && (game.hasType(each, 'artifact') || game.isCreature(each)),
            ),
          ),
        ],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            flicker(game, permanent, { tapped: true });
          }
        }),
      ),
    );
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'Equipment'), [], { op: 'draw', n: 1 }),
      (game, self, event) => event.perm.ctrl === self.ctrl && sub(game, event.perm, 'Equipment'),
    );
  });
  defineCard('Moon Girl and Devil Dinosaur', cardDef => {
    secondDraw(
      cardDef,
      makeMode(
        row(cardDef, 'second card'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { base: [6, 6], kws: ['trample'] });
          }
        }),
      ),
    );
    when(
      cardDef,
      'enters',
      makeMode(row(cardDef, 'artifact you control'), [], { op: 'draw', n: 1 }),
      (game, self, event) => event.perm.ctrl === self.ctrl && game.hasType(event.perm, 'artifact'),
      true,
    );
  });
  defineCard('S.H.I.E.L.D. Helicarrier', cardDef => {
    trig(cardDef, 'etb', makeMode(row(cardDef, 'enters'), [], tokenFx('create two 1/1 white Soldier creature tokens')));
    withCrew(cardDef, 6);
  });
  defineCard('Spider-Man, To the Rescue', cardDef => {
    const [first, second] = row(cardDef, 'enters').split(/(?<=tap him\.) /);
    trig(
      cardDef,
      'etb',
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self || self.tapped) {
            return;
          }
          game.may(ctx.ctrl, `Tap ${game.label(self)}?`, () => {
            if (!game.here(self) || self.tapped) {
              return;
            }
            game.tap(self);
            reflex(
              game,
              ctx,
              makeMode(
                second,
                [
                  pickOf(
                    'another nonattacking creature you control',
                    (inner, each, ctrl, source) =>
                      each.ctrl === ctrl &&
                      each.id !== source &&
                      inner.isCreature(each) &&
                      !inner.combat?.attackers.some((attacker: any) => (attacker.id ?? attacker) === each.id),
                  ),
                ],
                { op: 'pump', t: 0, p: 0, tt: 0, kws: ['indestructible'] },
              ),
            );
          });
        }),
      ),
    );
  });
  defineCard('Thanos, the Mad Titan', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 2, t: 'self' },
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose odd or even.',
            ['odd', 'even'].map(id => ({ id, label: id })),
            1,
            1,
            ([id]: string[]) => {
              const odd = id === 'odd' ? 1 : 0;
              // Destroyed at the same time, so each of them sees the others die.
              game.destroyAll(
                game.battlefield.filter(
                  (each: any) => each.id !== ctx.source && game.isCreature(each) && game.defOf(each).mv % 2 === odd,
                ),
              );
            },
          ),
        ),
      ),
    ),
  );
  defineCard('Ultron Drone', cardDef =>
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        { op: 'counters', n: 2, t: 'self' },
        tokenFx('create a 2/2 colorless Robot Villain artifact creature token'),
      ),
    ),
  );
  defineCard('Viv Vision, Teen Synthezoid', cardDef => {
    trig(
      cardDef,
      'attacks',
      makeMode(
        row(cardDef, 'attacks'),
        [],
        fn((game, ctx) => {
          // Her power as she last existed if she has left by then (CR 608.2h).
          const self = game.perm(ctx.source);
          const power = self ? game.power(self) : (game.lki(ctx.source)?.power ?? 0);
          if (power >= 4) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
    powerUp(cardDef);
  });

  defineCard('The Astonishing Ant-Man', cardDef => {
    const line = row(cardDef, 'Remove any number');
    ability(
      cardDef,
      line,
      { mana: '{2}{G}', tap: true, extra: removeAny('+1/+1') },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          if (ctx.paid?.removed) {
            make(game, ctx, tokenFx('create a 1/1 green Insect creature token'), ctx.paid.removed);
          }
        }),
      ),
    );
  });
  defineCard('Bullseye, Death Dealer', cardDef => {
    const [first, second] = row(cardDef, 'enters').split(/(?<=nonland card\.) /);
    const shot = makeMode(second, [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 });
    trig(
      cardDef,
      'etb',
      makeMode(
        first,
        [],
        fn((game, ctx) => sacOrDiscard(game, ctx.ctrl, () => reflex(game, ctx, shot), notLand)),
      ),
    );
    const line = row(cardDef, /^\{3\}, /);
    ability(
      cardDef,
      line,
      {
        mana: '{3}',
        tap: true,
        extra: eitherCost(
          sacOne('an artifact', (game, each) => game.hasType(each, 'artifact')),
          discardNonland,
          'Sacrifice an artifact (yes) or discard a nonland card (no)?',
        ),
      },
      makeMode(after(line), [{ zone: 'any' }], { op: 'damage', n: 2, t: 0 }),
    );
  });
  defineCard('Cloak and Dagger, Entwined', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'enter'),
        [OPP, battlefield('creature an opponent controls', { optional: true })],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const self = game.perm(ctx.source);
          const opp = playerOf(ctx.targets[0]);
          const chosen = game.perm(ctx.targets[1]);
          const hand = opp === undefined ? [] : game.players[opp].hand;
          if (opp !== undefined) {
            game.event(`${game.pname(opp)} reveals their hand: ${names(hand)}.`);
          }
          // CR 610.3c: with Cloak and Dagger gone, nothing would be exiled.
          if (!self) {
            return;
          }
          const options = [
            ...hand
              .filter((card: any) => notLand(def(card.name)))
              .map((card: any) => ({ id: card.id, label: `Exile ${card.name} from their hand` })),
            ...(chosen ? [{ id: chosen.id, label: `Exile ${game.label(chosen)}` }] : []),
          ];
          if (!options.length) {
            return;
          }
          game.choose(
            me,
            'You may exile a nonland card from their hand or the chosen creature until Cloak and Dagger leave the battlefield. Choose one, or nothing.',
            options,
            0,
            1,
            ([id]: string[]) => {
              if (!id) {
                return;
              }
              if (chosen && id === chosen.id) {
                game.exec({ op: 'exileUntil', t: 1 }, ctx);
                return;
              }
              const card = hand.find((each: any) => each.id === id);
              game.move(card, 'exile');
              const exiled = game.ref(card);
              (self.onLeave ??= []).push(() => {
                if (game.same(exiled)) {
                  game.move(card, 'hand');
                }
              });
            },
          );
        }),
      ),
    );
  });
  defineCard('The Ruinous Wrecking Crew', cardDef => {
    const choices = [0, 1, 2, 3].map(i =>
      i === 2
        ? makeMode(bullet(cardDef, i), [{ zone: 'bf', filter: { token: true }, desc: 'target token' }], {
            op: 'destroy',
            t: 0,
          })
        : scripted(bullet(cardDef, i)),
    );
    const modes: Mode[] = [makeMode('Choose none of the modes.', [])];
    for (let mask = 1; mask < 16; mask += 1) {
      const chosen = choices.filter((_, i) => Math.floor(mask / 2 ** i) % 2 === 1);
      // "Up to X", X being the X paid to cast it, which is 0 for one that was not cast.
      modes.push({
        ...chosen.reduce((first, second) => both(first, second)),
        ok: (_game, _self, _ctrl, event) => chosen.length <= (event?.perm?.cast?.x ?? 0),
      });
    }
    trig(cardDef, 'etb', modes);
  });
  defineCard('Scientist Supreme of A.I.M.', cardDef => {
    const line = row(cardDef, 'Pay 2 life');
    ability(
      cardDef,
      line,
      { extra: lifeCost(2) },
      makeMode(rest(line).replace(/ Activate only.*$/, ''), [abilityOf('artifact')], copyTargetAbility('artifact')),
      { once: true, only: (game, _self, me) => (game.active === me ? null : 'Activate only during your turn.') },
    );
  });
  defineCard('Speedball, New Warrior', cardDef =>
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            eot(self, { p: 2, t: 2 });
          }
          const { item } = ctx.ev;
          if (game.stack.includes(item)) {
            retarget(game, item, ctx.ctrl);
          }
        }),
      ),
      (_game, self, event) => event.item.targets.includes(self.id),
    ),
  );
  defineCard('U.S.Agent, John Walker', cardDef => {
    const line = row(cardDef, 'enters');
    const said = line.match(/"([^"]+)"/)![1];
    const shield = namedToken('Sturdy Shield', {
      types: ['artifact'],
      subtypes: ['Equipment'],
      typeLine: 'Token Artifact — Equipment',
      text: `${said}\nEquip {2}`,
      attach: { p: 1, t: 2, kws: [] },
      equip: parseCost('{2}'),
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          token(game, ctx.ctrl, shield, {
            afterEntering: (made: any) => {
              const self = game.perm(ctx.source);
              if (!self) {
                return;
              }
              game.attach(made, self, true);
              game.event(`${game.label(made)} is attached to ${game.label(self)}.`);
            },
          });
        }),
      ),
    );
  });
  defineCard('Vision Quest', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const me = ctx.ctrl;
        const x = ctx.x ?? 0;
        const player = game.players[me];
        const fits = (card: any) => {
          const found = def(card.name);
          return found.types.includes('artifact') && isCreatureCard(found) && found.mv <= x;
        };
        const look = (library: boolean) => {
          if (library) {
            game.emit('searched', { player: me });
          }
          const options = [
            ...(library
              ? player.library.filter(fits).map((card: any) => ({ id: card.id, label: `${card.name} (library)` }))
              : []),
            ...player.graveyard.filter(fits).map((card: any) => ({ id: card.id, label: `${card.name} (graveyard)` })),
          ];
          if (!options.length) {
            if (library) {
              game.shuffle(player.library);
            }
            return;
          }
          game.choose(
            me,
            `Choose an artifact creature card with mana value ${x} or less to put onto the battlefield, or nothing.`,
            options,
            0,
            1,
            ([id]: string[]) => {
              const card = [...player.library, ...player.graveyard].find((each: any) => each.id === id);
              if (card && game.take(card)) {
                game.enter(card, me, {
                  counters: { '+1/+1': x },
                  afterEntering: (entered: any) => {
                    if (x >= 4) {
                      eot(entered, { kws: ['haste'] });
                    }
                  },
                });
              }
              if (library) {
                game.shuffle(player.library);
              }
            },
          );
        };
        game.may(
          me,
          'Search your library as well as your graveyard? If you do, you shuffle your library afterwards.',
          () => look(true),
          () => look(false),
        );
      }),
    ),
  );
  defineCard('Winter Soldier, Icy Assassin', cardDef => {
    boost(cardDef, (game, source, permanent) => permanent === source && { p: 2 * gearOn(game, source).length });
    const line = row(cardDef, 'Return this card');
    cardDef.zoneAbs ??= [];
    cardDef.zoneAbs.push({
      zone: 'graveyard',
      ab: {
        cost: { mana: parseCost('{3}{W}{B}') },
        text: line,
        modes: [
          makeMode(
            after(line),
            [],
            fn((game, ctx) => {
              const me = ctx.ctrl;
              const { card } = ctx.paid;
              if (!game.same(ctx.paid.ref) || !game.take(card)) {
                return;
              }
              const afterEntering = (soldier: any) => {
                const gear = mine(game, me, each => sub(game, each, 'Equipment') && !game.isCreature(each));
                game.pickPerms(me, 'You may attach an Equipment you control to him.', gear, 0, 1, ([chosen]: any[]) => {
                  if (!chosen || !game.here(soldier)) {
                    return;
                  }
                  game.attach(chosen, soldier, true);
                  game.event(`${game.label(chosen)} is attached to ${game.label(soldier)}.`);
                });
              };
              game.enter(card, me, { counters: { finality: 1 }, afterEntering });
            }),
          ),
        ],
      },
    });
  });
  defineCard('Worlds Within Worlds', cardDef =>
    whole(
      cardDef,
      [],
      fn((game, ctx) => {
        const exiled = game.battlefield
          .filter((permanent: any) => game.isCreature(permanent))
          .map((permanent: any) => {
            const { card, token: wasToken } = permanent;
            game.leave(permanent, 'exile');
            return wasToken ? undefined : card;
          })
          .filter(Boolean);
        // Each player in turn order chooses, and then the chosen cards are put onto the battlefield together.
        const order = [game.active, 1 - game.active];
        const putting: any[][] = [];
        const ask = (k: number) => {
          if (k === order.length) {
            const entries = order.flatMap((who, i) => putting[i].map((card: any) => ({ card, ctrl: who })));
            game.enterAll(entries.filter(({ card }) => game.take(card)));
            for (const card of exiled) {
              if (game.players[card.owner].exile.includes(card)) {
                game.move(card, 'hand');
              }
            }
            return;
          }
          const who = order[k];
          game.pickCards(
            who,
            'You may put any number of creature cards from your hand onto the battlefield.',
            game.players[who].hand.filter((card: any) => isCreatureCard(def(card.name))),
            0,
            game.players[who].hand.length,
            (cards: any[]) => {
              putting[k] = cards;
              ask(k + 1);
            },
          );
        };
        ask(0);
        ctx.item.exileAfter = true;
      }),
    ),
  );
  defineCard('Cosmic Cube', cardDef =>
    trig(
      cardDef,
      'attackAny',
      makeMode(
        row(cardDef, 'Whenever you attack'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const { library } = game.players[me];
          const top = library.slice(0, 6);
          if (!top.length) {
            return;
          }
          const most = Math.max(
            0,
            ...(game.combat?.attackers ?? [])
              .map((attack: any) => game.perm(attack.id))
              .filter((permanent: any) => permanent && permanent.ctrl === me && game.isCreature(permanent))
              .map((permanent: any) => game.power(permanent)),
          );
          // A card that turns out not to be castable leaves the choice open for another.
          const offer = (left: any[]) =>
            game.pickCards(
              me,
              `You look at ${names(top)}. You may cast a spell with mana value ${most} or less from among them without paying its mana cost; the rest go on the bottom of your library in a random order.`,
              left,
              0,
              1,
              ([card]: any[]) => {
                let settled = true;
                if (card) {
                  game.castFree(me, card, {
                    otherwise: () => {
                      settled = false;
                      offer(left.filter((each: any) => each !== card));
                    },
                  });
                }
                // The rest go to the bottom once the card is cast or the player wants none.
                game.queue.unshift(() => {
                  if (!settled) {
                    return;
                  }
                  const others = top.filter((each: any) => library.includes(each));
                  for (const each of others) {
                    library.splice(library.indexOf(each), 1);
                  }
                  game.bottomRandom(me, others);
                });
              },
            );
          offer(top.filter((card: any) => notLand(def(card.name)) && def(card.name).mv <= most));
        }),
      ),
    ),
  );
  defineCard('Iron Man Armor', cardDef => {
    entersAttached(cardDef);
    const line = row(cardDef, /^\{2\}: /);
    ability(
      cardDef,
      line,
      { mana: '{2}' },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self || game.isCreature(self)) {
            return;
          }
          // "Becomes an artifact creature" keeps its other types and subtypes (CR 205.1b), Equipment among them.
          self.mods.push({
            p: 0,
            t: 0,
            kws: ['flying'],
            add: ['creature', 'Construct', 'Hero'],
            base: [0, 0],
            suit: true,
          });
        }),
      ),
    );
    boost(cardDef, (game, source, permanent) => {
      if (permanent !== source || game.blanked(source) || !source.mods.some((mod: any) => mod.suit)) {
        return undefined;
      }
      const n = mine(game, source.ctrl, each => game.hasType(each, 'artifact')).length;
      return { p: n, t: n };
    });
    // The equip ability is written out so that it does nothing while the Equipment is a creature.
    const equip = row(cardDef, /^Equip /);
    delete cardDef.equip;
    ability(
      cardDef,
      equip,
      { mana: equip.replace(/^Equip /, '') },
      makeMode(
        'Attach to target creature you control.',
        [battlefield('creature you control')],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self && !game.isCreature(self)) {
            game.exec({ op: 'attach', t: 0 }, ctx);
          }
        }),
      ),
      { sorcery: true },
    );
  });
  defineCard('Super-Adaptoid', cardDef => {
    hooks(cardDef).base = (game, permanent) => [
      mine(game, permanent.ctrl, each => game.isCreature(each) && game.defOf(each).legendary).length,
      cardDef.toughness ?? 0,
    ];
    const line = row(cardDef, 'Whenever');
    const listed = line.match(/Do the same for (.+)\.$/)![1].split(/, (?:and )?/);
    const adapt = makeMode(
      line,
      [{ zone: 'bf', filter: { types: ['creature'], other: true }, desc: 'another target creature' }],
      fn((game, ctx) => {
        const self = game.perm(ctx.source);
        const other = game.perm(ctx.targets[0]);
        if (!self || !other) {
          return;
        }
        for (const keyword of ['haste', ...listed]) {
          if (game.kws(other).has(keyword) && !game.kws(self).has(keyword)) {
            game.putCounters(self, keyword, 1);
          }
        }
      }),
    );
    trig(cardDef, 'etb', adapt);
    trig(cardDef, 'attacks', adapt);
  });
  defineCard('Ultron, Artificial Malevolence', cardDef =>
    when(
      cardDef,
      'enters',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const original = ctx.ev.perm;
          if (!game.plan(me, TWO)) {
            return;
          }
          game.may(me, `Pay {2} to create a token that's a copy of ${game.label(original)}?`, () => {
            const plan = game.plan(me, TWO);
            if (!plan) {
              return;
            }
            game.pay(me, plan);
            game.copyToken(original, me, {}, (copy: any) => {
              if (game.isCreature(copy)) {
                return;
              }
              copy.perma = [
                ...(copy.perma ?? []),
                { p: 0, t: 0, kws: [], add: ['creature', 'Robot', 'Villain'], base: [2, 2] },
              ];
            });
          });
        }),
      ),
      (game, self, event) =>
        event.perm !== self &&
        event.perm.ctrl === self.ctrl &&
        !event.perm.token &&
        game.hasType(event.perm, 'artifact'),
    ),
  );
  defineCard('The Vision', cardDef => {
    const effects: Effect[][] = [
      [{ op: 'pump', t: 'self', p: 0, tt: 0, kws: ['double strike'] }],
      [{ op: 'pump', t: 'self', p: 0, tt: 0, kws: ['indestructible'] }],
      [{ op: 'draw', n: 1 }],
    ];
    // A mode counts as chosen from the moment its trigger is put on the stack, even if that trigger is countered.
    const spent = (game: G, self: any, i: number) => self.used[`vision${i}`] === game.turn;
    const modes: Mode[] = effects.map((list, i) => ({
      ...makeMode(bullet(cardDef, i), [], ...list),
      name: bulletName(cardDef, i),
      ok: (game, self) => {
        if (!self) {
          return true;
        }
        if (spent(game, self, i)) {
          return false;
        }
        // The only mode left is put on the stack at once, without a dilemma, so it is recorded here.
        if (effects.every((_, j) => j === i || spent(game, self, j))) {
          self.used[`vision${i}`] = game.turn;
        }
        return true;
      },
    }));
    trig(cardDef, 'cast', modes, {
      when: (_game, self, event) => event.player === self.ctrl && !event.d.types.includes('creature'),
    });
    // With two or more modes to choose from, the trigger goes on the stack with the chosen one and its controller
    // faces a dilemma, which is when that choice is recorded. Nothing is ever put on the stack for this listener.
    trig(cardDef, 'dilemma', [], {
      when: (game, self, event) => {
        const item = game.stack.at(-1);
        const i = modes.indexOf(item?.mode);
        if (event.player === self.ctrl && item?.source === self.id && i >= 0) {
          self.used[`vision${i}`] = game.turn;
        }
        return false;
      },
    });
  });

  // ------------------------------------------------------------------ cards the newer engine pieces finish

  // "Your opponents can't cast spells during your turn."
  const lockOpponents = (cardDef: CardDef) => {
    const line = row(cardDef, "can't cast spells");
    hooks(cardDef).cantCast = (game, source, playerIndex) =>
      playerIndex !== source.ctrl && game.active === source.ctrl ? `${game.label(source)}: ${line}` : null;
  };
  // A once-each-turn choice of one object, kept in its controller's records for the turn.
  const onceThisTurn = (game: G, ctx: Ctx) => {
    const key = `once:${ctx.source}:${ctx.name}`;
    if (game.players[ctx.ctrl].stats[key]) {
      return false;
    }
    game.bump(ctx.ctrl, key);
    return true;
  };
  // Deals damage from a card that is not on the battlefield, such as a card discarded to pay for its own ability.
  const cardHits = (game: G, cardDef: CardDef, ctrl: number, permanent: any, n: number) =>
    game.damagePerm(permanent, n, new Set(), ctrl, cardDef);

  defineCard('Captain Mar-Vell, Space-Born', cardDef => {
    hooks(cardDef).flash = (game, source, playerIndex) =>
      !!source && source.ctrl === playerIndex && game.turnLog.cast.some((entry: any) => entry.player !== playerIndex);
  });
  defineCard('Jennifer Walters // The Sensational She-Hulk', lockOpponents);
  defineCard('The Sensational She-Hulk', cardDef => {
    lockOpponents(cardDef);
    const line = row(cardDef, 'Whenever');
    when(
      cardDef,
      'damaged',
      makeMode(
        line,
        [{ zone: 'any' }],
        fn((game, ctx) => {
          if (game.players[ctx.ctrl].stats[`once:${ctx.source}:${ctx.name}`]) {
            return;
          }
          game.may(ctx.ctrl, `${line} (${ctx.ev.n} damage)`, () => {
            if (onceThisTurn(game, ctx)) {
              game.exec({ op: 'damage', t: 0, n: ctx.ev.n }, ctx);
            }
          });
        }),
      ),
      (game, self, event) => !!event.perm && event.perm.ctrl === self.ctrl && game.isCreature(event.perm),
    );
  });
  defineCard('Night Nurse, Healer of Heroes', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When'),
        [
          {
            zone: 'gy',
            desc: 'a permanent card in your graveyard that was put there from anywhere this turn',
            pick: (game, ctrl) => {
              const arrived = game.putIntoGraveyard(ctrl).map((record: any) => record.card);
              return game.players[ctrl].graveyard
                .filter((card: any) => arrived.includes(card) && isPermanent(def(card.name)))
                .map((card: any) => card.id);
            },
          },
        ],
        fn((game, ctx) => {
          const card = game.gyCard(ctx.targets[0]);
          if (card) {
            game.move(card, 'hand');
          }
        }),
      ),
    ),
  );
  defineCard('Red Guardian, Super-Soldier', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When'),
        [
          pickOf(
            'a creature an opponent controls that dealt damage this turn',
            (game, permanent, ctrl) =>
              permanent.ctrl !== ctrl &&
              game.isCreature(permanent) &&
              game.turnLog.damage.some((record: any) => record.src === permanent.id),
          ),
        ],
        { op: 'destroy', t: 0 },
      ),
    ),
  );
  defineCard('The Sentry, Golden Guardian', cardDef => {
    const line = row(cardDef, 'When');
    const said = line.match(/"([^"]+)"/)![1];
    const theVoid = namedToken('The Void', {
      types: ['creature'],
      subtypes: ['Horror', 'Villain'],
      typeLine: 'Token Legendary Creature — Horror Villain',
      legendary: true,
      colors: ['B'],
      power: 5,
      toughness: 5,
      keywords: ['flying', 'indestructible', 'must attack'],
      text: `Flying, indestructible\n${said}`,
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [OPP],
        fn((game, ctx) => {
          const opponent = playerOf(ctx.targets[0]);
          if (opponent !== undefined) {
            token(game, opponent, theVoid);
          }
        }),
      ),
    );
  });
  defineCard('Super-Soldier Serum', cardDef => {
    boost(
      cardDef,
      (_game, source, permanent) =>
        permanent.id === source.attached && { p: 2, t: 2, kws: ['first strike', 'vigilance'] },
    );
    hooks(cardDef).types = (_game, source, permanent) =>
      permanent.id === source.attached ? { add: ['Soldier'], legendary: true } : undefined;
    const line = row(cardDef, 'Whenever');
    const mode: Mode = {
      ...makeMode(
        line,
        [battlefield('Equipment you control', { optional: true })],
        fn((game, ctx) => {
          const host = game.perm(ctx.ev.perm?.id);
          if (!host) {
            return;
          }
          for (const id of ctx.targets) {
            const gear = game.perm(id);
            if (!gear || gear.attached === host.id) {
              continue;
            }
            game.attach(gear, host, true);
            game.event(`${game.label(gear)} is attached to ${game.label(host)}.`);
          }
        }),
      ),
      // "Any number": as many slots as there are Equipment to choose, none of them twice.
      slots: (game, _self, ctrl) => mine(game, ctrl, each => sub(game, each, 'Equipment')).length,
    };
    for (const on of ['attacks', 'blocks']) {
      when(cardDef, on, mode, (_game, self, event) => event.perm.id === self.attached);
    }
  });
  defineCard('Bruce Banner // The Incredible Hulk', cardDef => {
    const line = row(cardDef, /^\{X\}\{X\}/);
    ability(
      cardDef,
      line,
      { mana: '{X}{X}', tap: true },
      scripted(after(line).replace(/ Activate only as a sorcery\.$/, '')),
      { sorcery: true },
    );
  });
  defineCard('The Incredible Hulk', cardDef =>
    when(
      cardDef,
      'damaged',
      makeMode(
        row(cardDef, 'Enrage'),
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
          if (!game.combat?.attackers.some((attack: any) => attack.id === self.id)) {
            return;
          }
          game.untap(self);
          game.addSteps([...COMBAT_STEPS]);
          game.event('There is an additional combat phase after this phase.');
        }),
      ),
      (_game, self, event) => event.perm === self,
    ),
  );
  defineCard('Frozen in Ice', cardDef => {
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When'),
        [],
        fn((game, ctx) => {
          const host = game.perm((game.perm(ctx.source) ?? game.lki(ctx.source))?.attached);
          if (host) {
            game.tap(host);
          }
        }),
      ),
    );
    // The Aura's static effect starts as it enters, before its trigger resolves. Nothing in the engine moves an Aura
    // that is already attached, so the creature it enters attached to stays the enchanted creature while it stays.
    hooks(cardDef).entering = (game, source) => {
      const host = game.perm(source.attached);
      if (host) {
        blankWhile(host, source);
      }
    };
    boost(
      cardDef,
      (_game, source, permanent) => permanent.id === source.attached && { kws: ["can't become untapped"] },
    );
  });
  defineCard('Hydraulic Helper', cardDef => {
    cardDef.mana = [{ colors: ['U'], only: tags => !tags.includes('spell') || tags.includes('artifact') }];
  });
  defineCard('Iron Lad, Diverging Destiny', cardDef => {
    flag(cardDef, 'lookTop');
    const line = row(cardDef, '{T}: Reveal');
    ability(
      cardDef,
      line,
      { tap: true },
      makeMode(
        rest(line),
        [],
        fn((game, ctx) => {
          const [top] = game.players[ctx.ctrl].library;
          if (!top) {
            return;
          }
          game.event(`${game.pname(ctx.ctrl)} reveals ${top.name}.`);
          if (def(top.name).types.includes('artifact')) {
            game.draw(ctx.ctrl, 1);
          }
        }),
      ),
    );
  });
  defineCard('Hawkeye, Young Avenger', cardDef => {
    hooks(cardDef).damage = (game, source, event) => {
      const theirs = event.perm ? event.perm.ctrl !== source.ctrl : event.player !== source.ctrl;
      if (event.combat || event.ctrl !== source.ctrl || !theirs) {
        return event.n;
      }
      return event.n + Math.max(0, game.power(source));
    };
  });
  defineCard('Mjölnir, Hammer of Thor', cardDef => {
    hooks(cardDef).damage = (_game, source, event) =>
      source.attached && event.src?.id === source.attached ? event.n * 2 : event.n;
    const equip = row(cardDef, /^Equip worthy/);
    ability(
      cardDef,
      equip,
      { mana: equip.replace(/^Equip worthy /, '') },
      makeMode(
        'Attach to target worthy creature you control.',
        [
          pickOf(
            'a worthy creature you control (legendary, not a Villain, and red or white)',
            (game, permanent, ctrl) =>
              permanent.ctrl === ctrl &&
              game.isCreature(permanent) &&
              game.isLegendary(permanent) &&
              !sub(game, permanent, 'Villain') &&
              game.colorsOf(permanent).some((color: string) => color === 'R' || color === 'W'),
          ),
        ],
        { op: 'attach', t: 0 },
      ),
      { sorcery: true, kind: 'equip' },
    );
    const discard = row(cardDef, 'Discard this card');
    zoneAb(
      cardDef,
      'hand',
      discard,
      discard.split(',')[0],
      'discard',
      makeMode(
        rest(discard),
        [],
        fn((game, ctx) => {
          for (const permanent of game.battlefield.filter((each: any) => game.isCreature(each))) {
            cardHits(game, cardDef, ctx.ctrl, permanent, 2);
          }
        }),
      ),
    );
  });

  // Whether this player has put +1/+1 counters on the permanent this turn.
  const grownBy = (game: G, permanent: any, playerIndex: number) =>
    game.turnLog.counters.some(
      (record: any) => record.perm === permanent.id && record.kind === '+1/+1' && record.by === playerIndex,
    );
  // "Whenever you put a +1/+1 counter on a creature" (another one, with `other`).
  const youGrow = (other: boolean) => (game: G, self: any, event: any) =>
    event.by === self.ctrl &&
    event.kind === '+1/+1' &&
    event.n > 0 &&
    game.isCreature(event.perm) &&
    !(other && event.perm === self);
  const onceGrow = (cardDef: CardDef, line: string, other: boolean) =>
    when(
      cardDef,
      'countersPut',
      makeMode(line, [], ...effectsOf(rest(line).replace(/ This ability triggers only once each turn\.$/, ''))),
      youGrow(other),
      true,
    );
  // Every creature type, as the engine gives a card with changeling: the subtypes of a loaded changeling card. This
  // set requires Standard, which always loads changeling cards, so the list is never empty.
  const everyType = { known: -1, kinds: [] as string[] };
  const creatureTypes = () => {
    const known = Object.keys(CARDS).length;
    if (everyType.known !== known) {
      everyType.known = known;
      everyType.kinds =
        Object.values(CARDS).find(each => each.types.includes('creature') && each.keywords.includes('changeling'))
          ?.subtypes ?? [];
    }
    return everyType.kinds;
  };
  // A legendary creature token whose one ability is quoted in the line that creates it.
  const quotedToken = (line: string, name: string, overrides: Partial<CardDef>) =>
    namedToken(name, { types: ['creature'], legendary: true, text: line.match(/"([^"]+)"/)![1], ...overrides });

  defineCard('Kid Loki', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) =>
        permanent.ctrl === source.ctrl &&
        game.isCreature(permanent) &&
        grownBy(game, permanent, source.ctrl) && { kws: ['hexproof'] },
    );
    secondDraw(cardDef, scripted(rest(row(cardDef, 'Whenever'))));
  });
  defineCard('Stature, Size Shifter', cardDef => {
    const line = row(cardDef, "can't be blocked");
    hooks(cardDef).block = (game, source, attacker) =>
      attacker === source && game.power(source) <= 1 ? `${game.label(source)}: ${line}` : null;
    powerUp(cardDef);
  });
  defineCard('Robot Domination', cardDef => {
    when(
      cardDef,
      'toGraveyard',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          game.draw(ctx.ctrl, 1);
          game.life(ctx.ctrl, -1);
        }),
        planCounter,
      ),
      (_game, self, event) =>
        event.player === self.ctrl && event.records.some((record: any) => record.types.includes('creature')),
    );
    const line = row(cardDef, 'When the third');
    const robots = tokenFx(line.slice(line.indexOf('create ')).replace(/\.$/, ''));
    planDone(
      cardDef,
      3,
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          sacSelf(game, ctx);
          game.exec(robots, ctx);
        }),
      ),
    );
  });
  defineCard('Ronin, Shadow Stalker', cardDef => {
    const line = row(cardDef, 'Pay 2 life');
    ability(
      cardDef,
      line,
      { extra: lifeCost(2) },
      makeMode(
        after(line).replace(/ Activate only once each turn\.$/, ''),
        [],
        fn((game, ctx) =>
          game.choose(
            ctx.ctrl,
            'Choose the color of the two mana.',
            'WUBRG'.split('').map(color => ({ id: color, label: color })),
            1,
            1,
            ([color]: string[]) =>
              game.exec(
                {
                  op: 'mana',
                  out: [[color], [color]],
                  only: (tags: string[]) =>
                    (tags.includes('spell') && tags.includes('Equipment')) || tags.includes('kind:equip'),
                },
                ctx,
              ),
          ),
        ),
      ),
      { mana: true, once: true },
    );
    const sac = row(cardDef, 'Sacrifice an Equipment');
    ability(
      cardDef,
      sac,
      {
        tap: true,
        extra: sacOne(
          'an Equipment attached to Ronin',
          (game, each, self) => each.attached === self.id && sub(game, each, 'Equipment'),
        ),
      },
      scripted(after(sac).replace(/ Activate only as a sorcery\.$/, '')),
      { sorcery: true },
    );
  });
  defineCard('Quicksilver, Brash Blur', cardDef => {
    flag(cardDef, 'opening');
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (!self) {
            return;
          }
          game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
          game.putCounters(self, 'double strike', 1, false, ctx.ctrl);
        }),
      ),
    );
  });
  defineCard('Speed, Young Avenger', cardDef => {
    const line = row(cardDef, 'Whenever');
    const reflexive = line.slice(line.indexOf('When you do'));
    const why = reflexive.slice(reflexive.indexOf(', ') + 2);
    when(
      cardDef,
      'castNoncreature',
      makeMode(rest(line), [], {
        op: 'ifDo',
        may: true,
        reflex: true,
        text: rest(line),
        cost: { mana: parseCost('{1}') },
        after: makeMode(
          reflexive,
          [
            pickOf(
              'a creature with haste',
              (game, permanent) => game.isCreature(permanent) && game.kws(permanent).has('haste'),
            ),
          ],
          fn((game, ctx) => {
            const fast = game.perm(ctx.targets[0]);
            if (!fast) {
              return;
            }
            game.restrict({
              until: thisTurn(game),
              block: (inner: G, blocker: any, attacker: any) =>
                attacker === fast && !inner.kws(blocker).has('haste') ? `${inner.label(fast)}: ${why}` : null,
            });
          }),
        ),
      }),
      (_game, self, event) => event.player === self.ctrl,
    );
  });
  defineCard('Heroic Feast', cardDef => {
    const mode: Mode = {
      ...makeMode(
        row(cardDef, 'Whenever'),
        [battlefield('creature you control', { optional: true })],
        fn((game, ctx) => {
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              game.putCounters(permanent, '+1/+1', 1, false, ctx.ctrl);
            }
          }
        }),
      ),
      slots: (_game, _self, _ctrl, event) => event.n,
    };
    when(cardDef, 'gainLife', mode, (_game, self, event) => event.player === self.ctrl);
  });
  defineCard('Ka-Zar of the Savage Land', cardDef => {
    topOfLibrary(cardDef, isLand, { landOnly: true });
    const line = row(cardDef, 'When');
    const zabu = quotedToken(line, 'Zabu', {
      subtypes: ['Cat'],
      typeLine: 'Token Legendary Creature — Cat',
      colors: ['G'],
      power: 2,
      toughness: 2,
      triggers: [
        {
          on: 'landfall',
          modes: [makeMode(line.match(/"([^"]+)"/)![1], [], { op: 'counters', t: 'self', n: 1, kind: '+1/+1' })],
        },
      ],
    });
    trig(
      cardDef,
      'etb',
      makeMode(
        line,
        [],
        fn((game, ctx) => token(game, ctx.ctrl, zabu)),
      ),
    );
  });
  defineCard('Knight of Wundagore', cardDef => onceGrow(cardDef, row(cardDef, 'Whenever'), true));
  defineCard('The Thing, Ben Grimm', cardDef =>
    when(
      cardDef,
      'damage',
      scripted(rest(row(cardDef, 'Whenever'))),
      (game, self, event) =>
        event.player !== undefined &&
        !!event.src &&
        event.src.ctrl === self.ctrl &&
        sub(game, event.src, 'Hero') &&
        !waiting(game, self, 'damage'),
    ),
  );
  defineCard('Undercover Skrull', cardDef => {
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && creatureCards(game, source.ctrl) >= 2 && { p: 2, t: 2 },
    );
    hooks(cardDef).types = (game, source, permanent) =>
      permanent === source && creatureCards(game, source.ctrl) >= 2 ? { add: creatureTypes() } : undefined;
  });
  defineCard('White Tiger, Ava Ayala', cardDef => {
    const line = row(cardDef, 'Power-up');
    const said = line.match(/"([^"]+)"/)![1];
    const tiger = quotedToken(line, 'The Tiger God', {
      subtypes: ['Cat', 'God'],
      typeLine: 'Token Legendary Creature — Cat God',
      colors: ['G'],
      power: 4,
      toughness: 4,
      keywords: ["can't be blocked by more than one creature"],
      text: said,
    });
    powerUp(cardDef, text =>
      makeMode(
        text,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          if (self) {
            game.putCounters(self, '+1/+1', 1, false, ctx.ctrl);
          }
          token(game, ctx.ctrl, tiger);
        }),
      ),
    );
  });
  defineCard('Ant-Man, Colony Commander', cardDef => onceGrow(cardDef, row(cardDef, 'Whenever you put'), false));
  defineCard('Beast, Erudite Aerialist', cardDef =>
    boost(
      cardDef,
      (game, source, permanent) => permanent === source && grownBy(game, source, source.ctrl) && { kws: ['flying'] },
    ),
  );
  defineCard('Captain America, Living Legend', cardDef =>
    when(
      cardDef,
      'tapped',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.ev.perm.id);
          if (permanent && game.turnLog.tapped[permanent.id] === 1) {
            game.untap(permanent);
          }
        }),
      ),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && game.isCreature(event.perm) && game.active === self.ctrl && event.n === 1,
    ),
  );
  defineCard('Alien Invasion', cardDef => {
    const line = row(cardDef, 'At the beginning');
    const alien = quotedToken(line, 'Alien', {
      legendary: false,
      subtypes: ['Alien'],
      typeLine: 'Token Creature — Alien',
      colors: ['R'],
      power: 1,
      toughness: 1,
      keywords: ['haste', 'must attack'],
      text: `Haste\n${line.match(/"([^"]+)"/)![1]}`,
    });
    when(
      cardDef,
      'combat',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const n = (self ?? game.lki(ctx.source))?.counters.invasion ?? 0;
          token(game, ctx.ctrl, alien, {
            afterEntering: (made: any) => n && game.putCounters(made, '+1/+1', n, false, ctx.ctrl),
          });
          if (self) {
            game.putCounters(self, 'invasion', 1, false, ctx.ctrl);
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );
  });
  defineCard('Ares, God of War', cardDef =>
    when(
      cardDef,
      'creatureDies',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          const { card } = ctx.ev.perm;
          if (!ctx.ev.perm.token && game.players[card.owner].graveyard.includes(card)) {
            game.move(card, 'hand');
          }
        }),
      ),
      (game, self, event) =>
        event.perm.ctrl === self.ctrl && !!game.combat?.attackers.some((attack: any) => attack.id === event.perm.id),
    ),
  );

  // Puts cards on the bottom of a library in the order their owner lists them, the first one uppermost.
  const bottomInOrder = (game: G, me: number, cards: any[]) => {
    const down = (ordered: any[]) => {
      for (const card of ordered) {
        game.move(card, 'bottom');
      }
    };
    if (cards.length < 2) {
      down(cards);
      return;
    }
    game.choose(
      me,
      'List these cards in the order they go on the bottom of your library, the first one uppermost.',
      cards.map((card: any) => ({ id: card.id, label: card.name })),
      cards.length,
      cards.length,
      (ids: string[]) => down(ids.map(id => cards.find((card: any) => card.id === id))),
      // Asked even though every card is listed, since the order is the choice.
      true,
    );
  };
  // "{T}: Add one mana of any color. Spend this mana only to cast a <kind> spell or to activate an ability of a
  // <kind> source."
  const kindMana = (cardDef: CardDef, kind: string) =>
    cardDef.mana.push({
      colors: ['W', 'U', 'B', 'R', 'G'],
      only: tags => (tags.includes('spell') && tags.includes(kind)) || tags.includes(`source:${kind}`),
    });
  // The greatest mana value among artifacts a player controls.
  const biggestArtifact = (game: G, me: number) =>
    Math.max(0, ...mine(game, me, each => game.hasType(each, 'artifact')).map((each: any) => game.defOf(each).mv));
  // "At the beginning of your first main phase, until your next turn, <it> becomes a copy of up to one target ...":
  // the copy's exceptions, and the targets it may copy.
  const mimic = (cardDef: CardDef, line: string, target: TargetSpec, except: any) =>
    when(
      cardDef,
      'main1',
      makeMode(
        line,
        [upTo(target)],
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const id = ctx.targets[0];
          if (!self || !id) {
            return;
          }
          const of = game.perm(id) ?? game.gyCard(id)?.name;
          if (of) {
            game.becomeCopy(self, of, { except, until: untilStep(game, 'untap', ctx.ctrl) });
          }
        }),
      ),
      (_game, self, event) => event.player === self.ctrl,
    );

  defineCard("King T'Challa // Black Panther, Hope Enduring", cardDef =>
    when(
      cardDef,
      'draw',
      makeMode(row(cardDef, 'Whenever'), [], { op: 'draw', n: 1 }),
      (game, _self, event) => game.players[event.player].stats.drawn === 2,
    ),
  );
  defineCard('The Kingpin of Crime', cardDef => {
    extort(cardDef);
    const line = row(cardDef, 'Whenever you attack');
    trig(
      cardDef,
      'attackAny',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          if (game.players[ctx.ctrl].life < 2) {
            return;
          }
          game.may(ctx.ctrl, `${line} Pay 2 life?`, () => {
            game.payLife(ctx.ctrl, 2);
            game.addRule(ctx.ctrl, cardDef.name, { flags: ['toughnessDamage'] }, thisTurn(game));
          });
        }),
      ),
    );
  });
  defineCard('Spider-Woman, Secret Agent', cardDef =>
    trig(
      cardDef,
      'etb',
      makeMode(
        row(cardDef, 'When'),
        [battlefield('creature an opponent controls')],
        { op: 'tap', t: 0 },
        fn((game, ctx) => {
          const self = game.perm(ctx.source);
          const held = game.perm(ctx.targets[0]);
          if (!self || !held) {
            return;
          }
          game.lasting.push({
            until: lostControl(game, self),
            boost: (permanent: any) =>
              permanent === held ? { p: 0, t: 0, kws: ["can't become untapped"] } : undefined,
          });
        }),
      ),
    ),
  );
  defineCard('Storm, Windrider', cardDef => {
    const line = row(cardDef, "can't attack you");
    hooks(cardDef).attack = (game, source, attacker, target) =>
      target === source.ctrl && game.kws(attacker).has('flying') ? `${game.label(source)}: ${line}` : null;
    hooks(cardDef).block = (game, source, attacker, blocker) =>
      attacker.ctrl === source.ctrl && game.kws(blocker).has('flying') ? `${game.label(source)}: ${line}` : null;
    when(
      cardDef,
      'cast',
      makeMode(
        row(cardDef, 'Whenever'),
        [],
        fn((game, ctx) => {
          for (const id of new Set<string>(ctx.ev.item.targets)) {
            const permanent = game.perm(id);
            if (permanent && game.isCreature(permanent)) {
              eot(permanent, { kws: ['flying'] });
            }
          }
        }),
      ),
      (game, self, event) =>
        event.player === self.ctrl &&
        event.item.targets.some((id: string | null) => {
          const permanent = game.perm(id);
          return permanent && game.isCreature(permanent);
        }),
    );
  });
  defineCard('The Super Hero Civil War', cardDef => {
    const first = chapterRow(cardDef, 'I');
    const most = 6;
    chapter(cardDef, [1], {
      ...makeMode(
        first,
        [0, 1].map(() => battlefield('creature', { optional: true, group: 'civil' })),
        fn((game, ctx) => {
          const saga = game.perm(ctx.source);
          if (!saga) {
            return;
          }
          for (const id of ctx.targets) {
            const permanent = game.perm(id);
            if (permanent) {
              game.controlFor(permanent, ctx.ctrl, (inner: G) => !inner.here(saga));
            }
          }
        }),
      ),
      check: (game, _ctrl, chosen) =>
        chosen.reduce(
          (total: number, id: string | null) => total + (game.perm(id) ? game.defOf(game.perm(id)).mv : 0),
          0,
        ) > most
          ? `The total mana value of the targets must be ${most} or less.`
          : null,
      checkText: `the targets' total mana value is ${most} or less`,
    });
    chapter(
      cardDef,
      [2],
      makeMode(
        chapterRow(cardDef, 'II'),
        [],
        fn((game, ctx) => {
          for (const permanent of creatures(game, ctx.ctrl)) {
            eot(permanent, { p: 1, t: 1, kws: ['vigilance'] });
          }
        }),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        chapterRow(cardDef, 'III'),
        [
          battlefield('creature you control', { group: 'fight' }),
          battlefield('creature', { optional: true, group: 'fight' }),
        ],
        { op: 'fight', t: 0, t2: 1 },
      ),
    );
  });
  defineCard('Taskmaster, Mercenary Mimic', cardDef =>
    mimic(
      cardDef,
      row(cardDef, 'Photographic Reflexes'),
      {
        zone: 'bf',
        desc: 'a creature on the battlefield or a creature card in a graveyard',
        pick: (game: G, ctrl: number, source?: string) => [
          ...pickOf('', (inner, permanent) => inner.isCreature(permanent)).pick!(game, ctrl, source),
          ...game.players.flatMap((player: any) =>
            player.graveyard.filter((card: any) => isCreatureCard(def(card.name))).map((card: any) => card.id),
          ),
        ],
      },
      { name: cardDef.name, legendary: true, types: ['creature'], subtypes: ['Human', 'Mercenary', 'Villain'] },
    ),
  );
  defineCard('Absorbing Man', cardDef =>
    mimic(
      cardDef,
      row(cardDef, 'At the beginning'),
      pickOf(
        'an artifact, a non-Aura enchantment or a land',
        (game, permanent) =>
          game.hasType(permanent, 'artifact') ||
          game.hasType(permanent, 'land') ||
          (game.hasType(permanent, 'enchantment') && !sub(game, permanent, 'Aura')),
      ),
      {
        name: cardDef.name,
        legendary: true,
        power: 4,
        toughness: 4,
        also: { types: ['creature'], subtypes: ['Human', 'Villain'], keywords: ['vigilance'] },
      },
    ),
  );
  defineCard('Armor Wars', cardDef => {
    const first = chapterRow(cardDef, 'I');
    chapter(
      cardDef,
      [1],
      makeMode(
        first,
        [],
        fn((game, ctx) => {
          const n = mine(game, ctx.ctrl, each => game.hasType(each, 'artifact')).length;
          // Drawing no cards is not drawing, so with no artifacts the opponents draw nothing either.
          if (!n) {
            return;
          }
          game.may(ctx.ctrl, `${first} (${n} cards)`, () => {
            game.draw(ctx.ctrl, n);
            game.draw(1 - ctx.ctrl, 1);
          });
        }),
      ),
    );
    chapter(
      cardDef,
      [2],
      makeMode(
        chapterRow(cardDef, 'II'),
        [],
        fn((game, ctx) =>
          game.addRule(
            ctx.ctrl,
            cardDef.name,
            {
              h: {
                tax: (_game: G, source: any, playerIndex: number, spellDef: CardDef) =>
                  playerIndex === source.ctrl && spellDef.types.includes('artifact') ? -1 : 0,
              },
            },
            thisTurn(game),
          ),
        ),
      ),
    );
    chapter(
      cardDef,
      [3],
      makeMode(
        chapterRow(cardDef, 'III'),
        [OPP],
        fn((game, ctx) => game.exec({ op: 'damage', t: 0, n: biggestArtifact(game, ctx.ctrl) }, ctx)),
      ),
    );
  });
  defineCard('Daredevil, Man Without Fear', cardDef => {
    flag(cardDef, 'lookTop');
    const line = row(cardDef, 'Whenever you attack');
    trig(
      cardDef,
      'attackAny',
      makeMode(
        line,
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const [top] = game.players[me].library;
          if (!top) {
            return;
          }
          game.may(me, `${line} Exile the top card of your library?`, () => {
            game.move(top, 'exile');
            game.event(`${game.pname(me)} exiles ${top.name} from the top of their library.`);
            const self = game.perm(ctx.source);
            if (self && def(top.name).subtypes.includes('Hero')) {
              eot(self, { p: 2, t: 1 });
            }
            game.grant(top, { by: me, zone: 'exile', until: game.turn });
          });
        }),
      ),
    );
  });
  defineCard('Avengers Tower', cardDef => {
    kindMana(cardDef, 'Hero');
    const line = row(cardDef, 'Look at the top three');
    ability(
      cardDef,
      line,
      { mana: '{4}', tap: true },
      makeMode(
        after(line),
        [],
        fn((game, ctx) => {
          const me = ctx.ctrl;
          const player = game.players[me];
          const top = player.library.slice(0, 3);
          if (!top.length) {
            return;
          }
          game.pickCards(
            me,
            `You look at ${names(top)}. You may reveal a Hero card from among them and put it into your hand.`,
            top.filter((card: any) => def(card.name).subtypes.includes('Hero')),
            0,
            1,
            ([card]: any[]) => {
              if (card) {
                game.event(`${player.name} reveals ${card.name}.`);
                game.move(card, 'hand');
              }
              bottomInOrder(
                game,
                me,
                top.filter((each: any) => each !== card),
              );
            },
          );
        }),
      ),
    );
  });
  defineCard('Baxter Building', cardDef => {
    const four = row(cardDef, 'four mana');
    // The four colours are chosen one at a time and the mana is added together, so the land is tapped for it once.
    const colors = (game: G, ctx: Ctx, chosen: string[][]) => {
      if (chosen.length === 4) {
        game.exec({ op: 'mana', out: chosen }, ctx);
        return;
      }
      game.choose(
        ctx.ctrl,
        `Choose the colour of the next mana (${4 - chosen.length} to add).`,
        'WUBRG'.split('').map(color => ({ id: color, label: color })),
        1,
        1,
        ([color]: string[]) => colors(game, ctx, [...chosen, [color]]),
      );
    };
    ability(
      cardDef,
      four,
      { mana: '{4}', tap: true },
      makeMode(
        after(four),
        [],
        fn((game, ctx) => colors(game, ctx, [])),
      ),
      { mana: true },
    );
    const draw = row(cardDef, 'Draw a card');
    const why = draw.slice(draw.indexOf('Activate only'));
    ability(
      cardDef,
      draw,
      { mana: '{4}', tap: true },
      makeMode(after(draw).replace(` ${why}`, ''), [], { op: 'draw', n: 1 }),
      {
        only: (game, self) => (creatures(game, self.ctrl).some((each: any) => game.toughness(each) >= 4) ? null : why),
      },
    );
  });
  defineCard('Villainous Hideout', cardDef => {
    kindMana(cardDef, 'Villain');
    const line = row(cardDef, 'connives');
    ability(
      cardDef,
      line,
      { mana: '{3}', tap: true },
      makeMode(
        after(line).replace(/ Activate only as a sorcery\.$/, ''),
        [battlefield('Villain you control')],
        fn((game, ctx) => {
          const permanent = game.perm(ctx.targets[0]);
          if (permanent) {
            connive(game, permanent);
          }
        }),
      ),
      { sorcery: true },
    );
  });

  // A land that taps for either of two colours only on the turn it entered or beside a basic land. The engine's
  // mana abilities have no condition, so the ability is one that a lasting effect gives while the condition holds.
  // Its "{T}: Add {C}" has no condition and stays.
  const basicDual = (name: string, colors: string[]) =>
    defineCard(name, cardDef => {
      cardDef.mana = [{ colors: ['C'] }];
      hooks(cardDef).entering = (game, land) => {
        game.lasting.push({
          until: () => !game.here(land),
          boost: (permanent: any) =>
            permanent === land &&
            !game.blanked(land) &&
            (land.used.entered === game.turn ||
              mine(game, land.ctrl, each => game.hasType(each, 'land') && !!game.defOf(each).basic).length > 0)
              ? { p: 0, t: 0, kws: [], mana: [colors] }
              : undefined,
        });
      };
    });
  basicDual('Dark Fortress', ['B', 'R']);
  basicDual('Gathering Place', ['G', 'W']);
  basicDual('Gleaming Bastion', ['W', 'U']);
  basicDual('Hidden Lair', ['U', 'B']);
  basicDual('Training Compound', ['R', 'G']);
  defineCard('Castle Doom', cardDef => {
    // An artifact spell only: the "artifact" tag alone also covers the abilities of artifacts.
    cardDef.mana.push({
      colors: ['W', 'U', 'B', 'R', 'G'],
      only: tags => tags.includes('spell') && tags.includes('artifact'),
    });
  });
  defineCard('Shang-Chi, Master of Kung Fu', cardDef => {
    hooks(cardDef).tapAsHaste = (game, source, permanent) =>
      permanent.ctrl === source.ctrl && game.isCreature(permanent);
    const line = row(cardDef, 'Add two');
    oneColorMana(
      cardDef,
      line,
      () => 2,
      tags => tags.includes('ability') && tags.includes('source:creature'),
    );
  });
  defineCard('Doc Samson, Super Psychiatrist', cardDef => {
    // "You" is whoever puts the counters, which putCounters passes on as `byPlayer`.
    hooks(cardDef).counters = (_game, source, permanent, _kind, n, _cost, byPlayer) =>
      byPlayer === source.ctrl && permanent.ctrl === source.ctrl ? n + 1 : n;
    oneColorMana(cardDef, row(cardDef, 'Add X'), (game, permanent) => game.power(permanent));
  });
  defineCard('Titania, Rugged Rumbler', cardDef => {
    const mana = row(cardDef, 'additional cost').match(/pay (\{[^}]+\})/)![1];
    cardDef.addCost = eitherCost(
      discardCost(1),
      manaCost(mana),
      `Discard a card for the additional cost? Choose no to pay ${mana} instead.`,
    );
    // Ward: the player who targeted it may discard a card or pay the mana, or let their spell or ability be countered.
    const cost = parseCost(mana);
    cardDef.wardAlt = {
      text: row(cardDef, 'Ward')
        .replace(/^Ward—/, '')
        .replace(/\.$/, ''),
      pay: (game, payer, counter) => {
        const plan = game.plan(payer, cost, 0, []);
        const options = [
          ...(game.players[payer].hand.length ? [{ id: 'discard', label: 'Discard a card' }] : []),
          ...(plan ? [{ id: 'mana', label: `Pay ${mana}` }] : []),
          { id: 'none', label: 'Do not pay' },
        ];
        game.choose(payer, 'Pay the ward cost?', options, 1, 1, ([choice]: string[]) => {
          if (choice === 'discard') {
            game.discard(payer, 1);
          } else if (choice === 'mana') {
            game.pay(payer, plan);
            game.event(`${game.pname(payer)} pays ${mana}.`);
          } else {
            counter();
          }
        });
      },
    };
  });
  // Hears permanents and players becoming targets, and triggers the first time each turn that one becomes the
  // target of an ability its controller controls.
  defineCard('Loki, God of Mischief', cardDef => {
    const mode = makeMode(row(cardDef, 'becomes the target'), [], { op: 'draw', n: 1 });
    const first = (game: G, self: any, event: any) => {
      if (event.item?.kind !== 'ability' || event.item.ctrl !== self.ctrl || self.used.loki === game.turn) {
        return false;
      }
      self.used.loki = game.turn;
      return true;
    };
    trig(cardDef, 'targeted', mode, { when: first });
    trig(cardDef, 'playerTargeted', mode, { when: first });
  });

  // ------------------------------------------------------------------ improvise

  defineCard('Arc Reactor', cardDef => {
    flag(cardDef, 'improvise');
  });
  defineCard('Ironheart, Clever Champion', cardDef => {
    flag(cardDef, 'improvise');
    hooks(cardDef).improvise = (_game, source, playerIndex, spellDef) =>
      playerIndex === source.ctrl && !spellDef.types.includes('creature');
  });

  // ------------------------------------------------------------------ hand size

  defineCard('The Ten Rings', cardDef => {
    maxHandSize(cardDef, 10);
    drawUpTo(cardDef, 10, rest(row(cardDef, 'end step')));
  });

  // ------------------------------------------------------------------ shield counters

  defineCard('Captain America, Super-Soldier', cardDef => {
    // CR 122.1c: the engine removes a shield counter in place of damage or destruction.
    hooks(cardDef).entering = (game, permanent) => game.putCounters(permanent, 'shield', 1);
    const shielded = (source: any) => source.counters.shield > 0;
    hooks(cardDef).playerHexproof = (_game, source, playerIndex) => playerIndex === source.ctrl && shielded(source);
    boost(
      cardDef,
      (game, source, permanent) =>
        shielded(source) &&
        permanent !== source &&
        permanent.ctrl === source.ctrl &&
        sub(game, permanent, 'Hero') && { kws: ['hexproof'] },
    );
  });

  defineCard('The Serpent Society', cardDef => {
    const ward = row(cardDef, 'Ward—')
      .replace(/^Ward—/, '')
      .replace(/\.$/, '');
    const n = num(ward.split(' ')[1]);
    cardDef.wardAlt = {
      text: ward,
      pay: (game, payer, counter) =>
        game.choose(
          payer,
          'Pay the ward cost?',
          [
            { id: 'yes', label: ward },
            { id: 'no', label: 'Do not pay' },
          ],
          1,
          1,
          ([choice]: string[]) => (choice === 'yes' ? game.poison(payer, n) : counter()),
        ),
    };
    when(
      cardDef,
      'otherCreatureDies',
      scripted(rest(row(cardDef, 'with deathtouch dies')).replace(/^e/, 'E')),
      (_game, self, event) => event.perm !== self && event.lki.ctrl === self.ctrl && event.lki.kws.has('deathtouch'),
    );
  });
}

export const msh: SetPlugin = {
  code: 'msh',
  name: 'Marvel Super Heroes',
  requires: ['standard'],
  data: false,
  mechanics: [crew, grants, herowatch, keywordCounters, powerup, sneak, teamwork],
  cards: finishCards,
};
