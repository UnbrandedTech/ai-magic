/**
 * The steps of a turn, the state-based actions, and the loop that runs the game forward until a player has to do
 * something.
 *
 * @module
 */
import { def } from '../cards.ts';
import { Combat } from './combat.ts';
import {
  type Card,
  COMBAT_STEPS,
  type Ctx,
  endsPhase,
  newTurnLog,
  type Perm,
  type Restriction,
  STEPS,
  STOPS,
  type ZoneRecord,
} from './types.ts';

// A card's types and subtypes as its card says, which is what it has in a graveyard or in exile.
const kinds = (card: Card) => [...def(card.name).types, ...def(card.name).subtypes];
// The keyword of "untap this permanent during each other player's untap step".
const OTHER_UNTAP = "untap during each other player's untap step";

export class Turns extends Combat {
  extraBegun = [false, false];

  /**
   * The ids of the cards put into each player's graveyard this turn that are still there.
   */
  gyNew: Set<string>[] = [new Set(), new Set()];

  extraCombats = 0; // additional combat phases still to come this turn

  /**
   * CR 500.8 to 500.10: additional steps and phases effects have added to this turn, which begin after the step or
   * the phase in which they were added; `upcoming` are those under way, and `resumeAfter` is the step whose own
   * successor follows them. `attack` says why a creature can't attack during an additional combat phase.
   */
  protected inserted: { steps: string[]; after: 'step' | 'phase'; attack?: Restriction['attack'] }[] = [];
  protected upcoming: { step: string; attack?: Restriction['attack'] }[] = [];
  protected resumeAfter?: string;

  /**
   * Adds steps to this turn: an added end step right after this one is addSteps(['end'], { after: 'step' }), an
   * added combat phase with an added main phase after it, once this phase ends, is addSteps([...COMBAT_STEPS,
   * 'main2']), and a limit on which creatures attack in that combat passes an `attack` test, called as a
   * restriction's is. An additional main phase is a "main2" step.
   */
  addSteps(steps: string[], options: { after?: 'step' | 'phase'; attack?: Restriction['attack'] } = {}) {
    this.inserted.push({ steps, after: options.after ?? 'phase', attack: options.attack });
  }

  /**
   * How many of each player's next turns they skip.
   */
  skipTurns = [0, 0];

  // ponytail: cards arriving in and leaving a graveyard or exile are noticed by comparing each zone with what it held
  // at the last look, card by card and zone-change stamp by stamp, which covers every way a card can move without
  // each of them having to announce it. A card that left and came back since is seen to have done both, though it is
  // said to come from where it was at the last look. A permanent that left the battlefield says what it last was.
  protected gyWatch() {
    const key = (card: Card) => `${card.id}@${card.zc ?? 0}`;
    const record = (card: Card, i: number): ZoneRecord => {
      const left = this.leftField.get(card);
      return {
        player: i,
        card,
        zc: card.zc ?? 0,
        types: left?.types ?? kinds(card),
        from: left ? 'battlefield' : this.seenIn(card),
        ...(left && { ctrl: left.ctrl, creature: left.creature }),
      };
    };
    const tokens = this.leftTokens.splice(0);
    const exiled: ZoneRecord[] = tokens.filter(token => token.zone === 'exile');
    const exiledCards: Card[] = [];
    this.players.forEach((player, i) => {
      const now = new Map(player.graveyard.map(card => [key(card), card]));
      const gone = [...this.gySeen[i]].filter(([k]) => !now.has(k)).map(([, card]) => card);
      const arrived = [...now].filter(([k]) => !this.gySeen[i].has(k)).map(([, card]) => card);
      // The turn's counts, kept beside the event: `leftGraveyard` and `enteredGraveyard` cards, and which are new.
      for (const card of arrived) {
        this.gyNew[i].add(card.id);
      }
      for (const id of this.gyNew[i]) {
        if (!player.graveyard.some(card => card.id === id)) {
          this.gyNew[i].delete(id);
        }
      }
      if (arrived.length) {
        this.bump(i, 'enteredGraveyard', arrived.length);
      }
      const records = arrived.map(card => record(card, i));
      this.turnLog.graveyard.push(
        ...records,
        ...tokens.filter(token => token.zone === 'graveyard' && token.player === i),
      );
      if (gone.length) {
        this.bump(i, 'leftGraveyard', gone.length);
        this.emit('leftGraveyard', { player: i, n: gone.length, cards: gone });
      }
      // "Whenever one or more cards are put into your graveyard": the cards, each with where it came from.
      if (records.length) {
        this.emit('toGraveyard', { player: i, cards: arrived, records });
      }
      const inExile = new Map(player.exile.map(card => [key(card), card]));
      const put = [...inExile].filter(([k]) => !this.exSeen[i].has(k)).map(([, card]) => card);
      const out = [...this.exSeen[i]].filter(([k]) => !inExile.has(k)).map(([, card]) => card);
      if (out.length) {
        this.emit('leftExile', { player: i, n: out.length, cards: out });
      }
      if (put.length) {
        this.bump(i, 'exiled', put.length);
      }
      exiled.push(...put.map(card => record(card, i)));
      exiledCards.push(...put);
      this.gySeen[i] = now;
      this.exSeen[i] = inExile;
    });
    // Everything put into exile at once, whoever owns it, as one event: `cards` are the cards and `records` describe
    // them and any tokens that went too (see TurnLog).
    if (exiled.length) {
      this.turnLog.exiled.push(...exiled);
      this.emit('exiled', { cards: exiledCards, records: exiled });
    }
    this.leftField.clear();
    this.zoneSeen = this.players.map((player, i) => ({
      hand: [...player.hand],
      library: [...player.library],
      stack: this.stack.flatMap(item => (item.card && !item.copy && item.card.owner === i ? [item.card] : [])),
    }));
  }

  /**
   * The cards put into a player's graveyard this turn, from anywhere, including those that have left it since. Each
   * record has the card, its card types and subtypes, and `from`: "battlefield", "library", "hand", "stack" or "exile".
   * Tokens are not cards; turnLog.graveyard lists them too.
   */
  putIntoGraveyard(playerIndex: number) {
    this.gyWatch();
    return this.turnLog.graveyard.filter(record => record.player === playerIndex && !record.token);
  }

  /**
   * The same for cards put into exile; `player` is the card's owner.
   */
  putIntoExile(playerIndex: number) {
    this.gyWatch();
    return this.turnLog.exiled.filter(record => record.player === playerIndex && !record.token);
  }

  /**
   * CR 103.5: each player still deciding declares in turn order, then everyone who chose to mulligan does so at
   * once (shuffle, draw seven), and the round repeats for those players. A player bottoms one card per mulligan
   * taken only once they keep.
   */
  protected mulliganRound(deciding: number[]) {
    const taking: number[] = [];
    const take = () => {
      for (const playerIndex of taking) {
        const player = this.players[playerIndex];
        player.library.push(...player.hand.splice(0));
        this.shuffle(player.library);
        this.draw(playerIndex, 7, true);
        player.mulligans += 1;
        this.event(`${player.name} takes a mulligan.`);
      }
      if (taking.length) {
        this.queue.unshift(() => this.mulliganRound(taking));
      }
    };
    // A player who keeps after mulligans puts one card on the bottom for each mulligan taken.
    const bottom = (playerIndex: number) => {
      const player = this.players[playerIndex];
      const n = player.mulligans;
      if (!n) {
        return;
      }
      this.choose(
        playerIndex,
        `Put ${n} card(s) from your hand on the bottom of your library.`,
        this.cardOpts(player.hand),
        n,
        n,
        ids => {
          for (const id of ids) {
            player.library.push(
              player.hand.splice(
                player.hand.findIndex(card => card.id === id),
                1,
              )[0],
            );
          }
        },
      );
    };
    const ask = (i: number) => {
      const playerIndex = deciding[i];
      const player = this.players[playerIndex];
      if (playerIndex === undefined) {
        take();
        return;
      }
      const next = (kept = false) =>
        this.queue.unshift(
          () => kept && bottom(playerIndex),
          () => ask(i + 1),
        );
      if (player.mulligans >= 7) {
        this.event(`${player.name} keeps.`);
        next(true);
        return;
      } // another mulligan would leave no cards
      this.choose(
        playerIndex,
        `Opening hand: ${player.hand.map(card => card.name).join(', ')}. Keep it or mulligan? (You have taken ${player.mulligans} mulligan(s).)`,
        [
          { id: 'keep', label: 'Keep this hand' },
          {
            id: 'mulligan',
            label: `Shuffle it back and draw seven; when you keep, you put ${player.mulligans + 1} on the bottom`,
          },
        ],
        1,
        1,
        ([id]) => {
          if (id === 'mulligan') {
            taking.push(playerIndex);
          }
          this.event(id === 'mulligan' ? `${player.name} will take a mulligan.` : `${player.name} keeps.`);
          next(id !== 'mulligan');
        },
      );
    };
    ask(0);
  }

  /**
   * CR 103.6: a player may begin the game with a card from their opening hand on the battlefield when it says so.
   */
  protected openingHands(order: number[]) {
    const asks = order.flatMap(playerIndex =>
      this.players[playerIndex].hand
        .filter(card => def(card.name).flags?.includes('opening'))
        .map(
          card => () =>
            this.may(playerIndex, `Begin the game with ${card.name} on the battlefield?`, () => {
              if (this.take(card)) {
                this.enter(card, playerIndex);
              }
            }),
        ),
    );
    this.queue.unshift(...asks);
  }

  /**
   * CR 723: ends the turn. Everything on the stack is exiled, combat is over, and the turn goes to its cleanup step.
   */
  endTurn(ctx?: Ctx) {
    const ending = ctx?.item && !this.stack.includes(ctx.item) ? [ctx.item] : [];
    for (const item of [...this.stack.splice(0), ...ending]) {
      if (item.card && !item.copy) {
        this.players[item.card.owner].exile.push(item.card);
      }
    }
    this.trigQ = [];
    this.queue = [];
    this.asks = [];
    this.costing = undefined;
    this.combat = null;
    this.extraCombats = 0;
    this.atEndOfCombat = [];
    this.clearSteps();
    this.event('The turn ends.');
    this.step = 'cleanup';
    this.enterStep();
  }

  /**
   * CR 724: one player controlling another. While `puppet` is set, `by` makes every choice and decision that `of`
   * would make and sees what they see (see Game.dispatch and Game.view). `of` is still the player whose turn it is,
   * and what is paid comes from their own resources. `combat` marks control that lasts one combat phase only.
   */
  puppet: { of: number; by: number; combat?: boolean } | null = null;

  protected controls: { of: number; by: number; combat?: boolean }[] = [];

  /**
   * "You control target player during their next turn", or during their next combat phase. A later effect of the
   * same length replaces an earlier one that has not begun.
   */
  controlPlayer(ctrl: number, of: number, span: 'turn' | 'combat' = 'turn') {
    const combat = span === 'combat';
    this.controls = this.controls.filter(control => control.of !== of || !!control.combat !== combat);
    if (ctrl !== of) {
      this.controls.push({ of, by: ctrl, ...(combat && { combat }) });
    }
  }

  /**
   * The player who decides for this one right now.
   */
  driver(playerIndex: number) {
    return this.puppet?.of === playerIndex ? this.puppet.by : playerIndex;
  }

  protected beginControl(of: number, combat: boolean) {
    const found = this.controls.find(control => control.of === of && !!control.combat === combat);
    if (!found) {
      return;
    }
    this.controls = this.controls.filter(control => control !== found);
    this.puppet = found;
    this.event(`${this.pname(found.by)} controls ${this.pname(of)} during this ${combat ? 'combat phase' : 'turn'}.`);
  }

  protected startTurn(playerIndex: number) {
    this.turn += 1;
    this.active = playerIndex;
    this.puppet = null;
    this.beginControl(playerIndex, false);
    this.players[playerIndex].turns = (this.players[playerIndex].turns ?? 0) + 1;
    for (const player of this.players) {
      player.last = player.stats;
      player.stats = {};
    }
    this.gyNew = [new Set(), new Set()];
    this.turnLog = newTurnLog();
    this.extraCombats = 0;
    this.clearSteps();
    for (const [id, x] of this.grants) {
      const gone = x.ref && !this.same(x.ref);
      if (gone || (x.until ?? Infinity) < this.turn || x.ends?.(this)) {
        this.grants.delete(id);
      }
    }
    this.lasting = this.lasting.filter(lasting => !lasting.until(this));
    this.restrictions = this.restrictions.filter(rule => !rule.until(this));
    this.step = 'untap';
    // Effects that last "until your next turn" end as its untap step begins, before anything untaps.
    this.countStep(playerIndex);
    if (this.rules.length) {
      this.rules = this.rules.filter(rule => !rule.until(this));
    }
    this.copiesEnd();
    this.event(`Turn ${this.turn}: ${this.pname(playerIndex)}.`);
    this.enterStep();
  }

  protected clearSteps() {
    this.inserted = [];
    this.upcoming = [];
    this.resumeAfter = undefined;
  }

  protected nextStep() {
    // CR 500.5: unspent mana empties as each step ends, except mana an effect says its player doesn't lose, which
    // goes with the turn, and red mana while its player controls a permanent with the flag "keepRedMana", which
    // stays as the turn ends too.
    this.players.forEach((player, i) => {
      const red = this.has(i, 'keepRedMana') > 0;
      player.pool = player.pool.filter(
        unit =>
          (this.step !== 'cleanup' && unit.includes('keep')) ||
          (red && unit.includes('R') && unit.every(color => color === 'R' || color === 'keep')),
      );
    });
    if (this.step === 'endCombat' && this.extraCombats > 0) {
      // ponytail: an additional combat phase follows the last one directly; the additional main phase some cards
      // put in between is left out, so nothing can be cast at sorcery speed between the two combats.
      this.extraCombats -= 1;
      this.event('There is an additional combat phase.');
      this.step = 'beginCombat';
      this.enterStep();
      return;
    }
    if (this.step === 'cleanup') {
      let extra = this.extraTurns.shift();
      let next = extra ?? 1 - this.active;
      while (this.skipTurns[next] > 0) {
        this.skipTurns[next] -= 1;
        this.event(`${this.pname(next)} skips a turn.`);
        extra = this.extraTurns.shift();
        next = extra ?? 1 - next;
      }
      if (extra !== undefined) {
        this.extraBegun[extra] = true;
      }
      this.startTurn(next);
      return;
    }
    if (this.step === 'combatDamage' && this.fsStage === 1) {
      this.fsStage = 2;
      this.prio = this.active;
      this.passes = 0;
      this.dealCombat(false, true);
      return;
    }
    if (this.inserted.length || this.upcoming.length || this.resumeAfter) {
      this.additionalStep();
      return;
    }
    // CR 508.8: with no attackers, the declare blockers and combat damage steps are skipped.
    this.step = this.step === 'declareAttackers' && !this.combat ? 'endCombat' : STEPS[STEPS.indexOf(this.step) + 1];
    this.countStep(this.active);
    this.enterStep();
  }

  /**
   * The next step when steps have been added to the turn: those whose time has come, then the turn's own steps.
   */
  protected additionalStep() {
    const skipped = this.step === 'declareAttackers' && !this.combat;
    const due = this.inserted.filter(x => x.after === 'step' || endsPhase(this.step));
    if (due.length) {
      this.inserted = this.inserted.filter(x => !due.includes(x));
      this.resumeAfter ??= skipped ? 'combatDamage' : this.step;
      this.upcoming.unshift(...due.flatMap(x => x.steps.map(step => ({ step, attack: x.attack }))));
    }
    // CR 508.8: with no attackers, an additional combat phase skips its declare blockers and combat damage steps.
    while (skipped && ['declareBlockers', 'combatDamage'].includes(this.upcoming[0]?.step)) {
      this.upcoming.shift();
    }
    const next = this.upcoming.shift();
    if (next) {
      this.step = next.step;
      this.countStep(this.active);
      if (next.attack && next.step === 'beginCombat') {
        const { turn } = this;
        const n = this.turnLog.combats + 1;
        this.restrict({
          until: game => game.turn !== turn || game.turnLog.combats !== n || !COMBAT_STEPS.includes(game.step),
          attack: next.attack,
        });
      }
      this.enterStep();
      return;
    }
    const from = this.resumeAfter ?? this.step;
    this.resumeAfter = undefined;
    this.step = from === 'declareAttackers' && !this.combat ? 'endCombat' : STEPS[STEPS.indexOf(from) + 1];
    this.countStep(this.active);
    this.enterStep();
  }

  /**
   * Counts the beginning of a step for the player whose turn it is and for anyone (see `begun`).
   */
  protected countStep(playerIndex: number) {
    for (const key of [`${playerIndex}:${this.step}`, `any:${this.step}`]) {
      this.begun[key] = (this.begun[key] ?? 0) + 1;
    }
    this.turnLog.steps[this.step] = (this.turnLog.steps[this.step] ?? 0) + 1;
  }

  protected enterStep() {
    const playerIndex = this.active;
    const player = this.players[playerIndex];
    // Control for a combat phase begins with the phase and is over once a step outside it begins.
    if (this.puppet?.combat && (this.step === 'beginCombat' || !COMBAT_STEPS.includes(this.step))) {
      this.puppet = null;
    }
    if (this.step === 'beginCombat' && !this.puppet) {
      this.beginControl(playerIndex, true);
    }
    this.prio = playerIndex;
    this.passes = 0;
    switch (this.step) {
      case 'untap': {
        player.landPlayed = 0;
        // CR 502.1: phased-out permanents phase in, unless something says permanents can't.
        if (!this.flagged('cantPhaseIn').length) {
          this.put(...this.phased.filter(permanent => permanent.ctrl === playerIndex));
          this.phased = this.phased.filter(permanent => permanent.ctrl !== playerIndex);
        }
        const untapped: Perm[] = [];
        for (const permanent of this.battlefield) {
          if (permanent.ctrl === playerIndex) {
            permanent.sick = false;
            // CR 701.39b: an exerted permanent stays tapped this once.
            const { exerted } = permanent;
            if (exerted) {
              delete permanent.exerted;
            }
            if (!permanent.tapped || exerted || this.defOf(permanent).flags?.includes('noUntap')) {
              continue;
            }
            if (this.flagged('freeze').some(source => source.attached === permanent.id)) {
              continue;
            }
            if (this.untapBarred(permanent)) {
              continue;
            }
            if (this.defOf(permanent).flags?.includes('mayStayTapped')) {
              this.queue.push(() =>
                this.may(playerIndex, `Untap ${this.label(permanent)}?`, () => this.untap(permanent)),
              );
            } else if (this.untap(permanent)) {
              untapped.push(permanent);
            }
          } else if (permanent.tapped && this.kws(permanent).has(OTHER_UNTAP) && this.untap(permanent)) {
            untapped.push(permanent);
          }
        }
        // The permanents that untapped during this untap step, all at once.
        if (untapped.length) {
          this.emit('untapStep', { player: playerIndex, perms: untapped, n: untapped.length });
        }
        break;
      }
      case 'upkeep':
        this.emit('upkeep', { player: playerIndex });
        this.emit('eachUpkeep', { player: playerIndex });
        break;
      case 'draw':
        this.emit('drawStep', { player: playerIndex });
        if (this.turn > 1) {
          this.draw(playerIndex, 1);
        }
        break;
      case 'main1':
        for (const mechanic of this.mechanics) {
          mechanic.step?.(this, 'main1', playerIndex);
        }
        this.emit('main1', { player: playerIndex });
        break;
      case 'main2':
        this.emit('main2', { player: playerIndex });
        break;
      case 'beginCombat':
        this.turnLog.combats += 1;
        this.emit('combat', { player: playerIndex });
        this.emit('eachCombat', { player: playerIndex });
        break;
      case 'declareAttackers': {
        this.combat = null;
        this.fsStage = 0;
        this.fsDealt.clear();
        if (
          player.stats.cantAttack ||
          (player.yieldTurn === this.turn && !this.mustAttack(playerIndex).length) ||
          !this.battlefield.some(permanent => permanent.ctrl === playerIndex && this.canAttack(permanent))
        ) {
          break;
        } // no attackers, but players still get priority in this step
        const attackers = this.battlefield.filter(
          permanent => permanent.ctrl === playerIndex && this.canAttack(permanent),
        );
        const targetId = (target: number | Perm) => (typeof target === 'number' ? `P${target}` : target.id);
        // What a creature may not attack, and what attacking costs, listed only for the creatures that have them.
        const cannotAttack = Object.fromEntries(
          attackers
            .map(permanent => [
              permanent.id,
              this.attackable(permanent)
                .filter(target => this.attackProblem(permanent, target))
                .map(targetId),
            ])
            .filter(([, barred]) => barred.length),
        );
        const attackCosts = Object.fromEntries(
          attackers.map(permanent => [permanent.id, this.attackTax(permanent, 1 - playerIndex)]).filter(([, n]) => n),
        );
        this.pending = {
          player: playerIndex,
          kind: 'attackers',
          prompt:
            'Declare attackers. Send an empty list to skip combat. Each attacker attacks the defending player unless attackTargets maps its id to one of the planeswalkers listed.',
          data: {
            // Listed only when a creature attacks each combat if able: those must be among the attackers.
            ...(this.mustAttack(playerIndex).length && {
              mustAttack: this.mustAttack(playerIndex).map(permanent => permanent.id),
            }),
            canAttack: attackers.map(permanent => permanent.id),
            planeswalkers: this.battlefield
              .filter(permanent => permanent.ctrl !== playerIndex && this.hasType(permanent, 'planeswalker'))
              .map(permanent => permanent.id),
            ...(Object.keys(cannotAttack).length && { cannotAttack }),
            ...(Object.keys(attackCosts).length && { attackCosts }),
          },
          answer: answer => this.declareAttackers(playerIndex, answer),
        };
        break;
      }
      case 'declareBlockers': {
        // Attackers that left the battlefield since they were declared are no longer part of combat.
        this.combat!.attackers = this.combat!.attackers.filter(attack => {
          const permanent = this.perm(attack.id);
          return !!permanent && this.isCreature(permanent);
        });
        const atts = this.combat!.attackers.map(attack => this.perm(attack.id)!);
        if (!atts.length) {
          this.event('No attacking creatures remain.');
          break;
        }
        const opp = 1 - playerIndex;
        const able = this.battlefield.filter(
          permanent => permanent.ctrl === opp && this.isCreature(permanent) && !permanent.tapped,
        );
        // For each attacker, the creatures that may legally block it on their own (menace still needs two of them).
        const blockOptions = Object.fromEntries(
          atts.map(attacker => [
            attacker.id,
            able.filter(blocker => !this.blockProblem(blocker, attacker)).map(blocker => blocker.id),
          ]),
        );
        const canBlock = [...new Set(Object.values(blockOptions).flat())];
        if (!canBlock.length) {
          this.event(`${this.pname(opp)} has no creatures able to block.`);
          break;
        }
        // Listed only where they apply: how many creatures may block an attacker, and what each block costs.
        const blockLimits = Object.fromEntries(
          atts
            .map(attacker => [attacker.id, this.blockLimit(attacker)])
            .filter(([, limit]) => Object.keys(limit).length),
        );
        const blockCosts = Object.fromEntries(
          atts
            .map(attacker => [
              attacker.id,
              Object.fromEntries(
                blockOptions[attacker.id].map(id => [id, this.blockTax(this.perm(id)!, attacker)]).filter(([, n]) => n),
              ),
            ])
            .filter(([, costs]) => Object.keys(costs).length),
        );
        this.pending = {
          player: opp,
          kind: 'blockers',
          prompt:
            'Declare blockers. Send an empty list to block nothing. blockOptions lists, for each attacker, the creatures that can legally block it.',
          data: {
            attackers: atts.map(attacker => attacker.id),
            canBlock,
            blockOptions,
            // Listed only when an attacker must be blocked if able: each needs a blocker while one is free to block it.
            ...(this.mustBlock(opp).length && {
              mustBlock: this.mustBlock(opp).map(({ attacker }) => attacker.id),
            }),
            // Listed only when a creature must block if able: the attacker it must block, or "any".
            ...(this.blockRequirements(opp).length && {
              mustBlockWith: Object.fromEntries(
                this.blockRequirements(opp).map(({ blocker, attacker }) => [blocker.id, attacker?.id ?? 'any']),
              ),
            }),
            ...(Object.keys(blockLimits).length && { blockLimits }),
            ...(Object.keys(blockCosts).length && { blockCosts }),
          },
          answer: answer => this.declareBlockers(opp, answer),
        };
        break;
      }
      case 'combatDamage': {
        const fighters = this.combat!.attackers.flatMap(attack => [attack.id, ...attack.blockers])
          .map(id => this.perm(id))
          .filter((permanent): permanent is Perm => !!permanent);
        const anyFS = fighters.some(
          permanent => this.kws(permanent).has('first strike') || this.kws(permanent).has('double strike'),
        );
        if (anyFS) {
          this.dealCombat(true, true);
          this.fsStage = 1;
        } else {
          this.dealCombat(false, false);
        }
        break;
      }
      case 'endCombat':
        // "At end of combat": triggers and delayed triggers, while the creatures are still listed as in combat.
        this.emit('endCombat', { player: playerIndex });
        for (const later of this.atEndOfCombat.splice(0)) {
          this.stackFnLater(later.ctrl, later.name, later.text, later.fn);
        }
        this.combat = null;
        break;
      case 'end':
        this.emit('endStep', { player: playerIndex });
        this.emit('eachEnd', { player: playerIndex });
        for (const x of this.delayed.filter(each => each.yours === undefined || each.yours === playerIndex)) {
          this.stackFnLater(x.ctrl, x.name, x.text, x.fn);
        }
        this.delayed = this.delayed.filter(x => x.yours !== undefined && x.yours !== playerIndex);
        break;
      case 'cleanup': {
        const most = this.maxHand(playerIndex);
        if (player.hand.length > most) {
          this.discard(playerIndex, player.hand.length - most);
        }
        this.queue.push(() => {
          for (const permanent of this.battlefield) {
            // "Damage isn't removed from this creature during cleanup steps."
            if (!this.defOf(permanent).flags?.includes('keepsDamage')) {
              permanent.damage = 0;
              permanent.dt = false;
            }
            permanent.mods = [];
            delete permanent.hurtBy;
            delete permanent.witherDt;
          }
          this.turnTrigs = this.turnTrigs.filter(trigger => (trigger.until ?? 0) > this.turn);
          for (const apply of this.atCleanup.splice(0)) {
            apply();
          }
          this.controlEffects();
        });
        break;
      }
      default:
        break;
    }
  }

  /**
   * CR 402.2: a player's maximum hand size, seven changed by every `handSize` hook, and Infinity with none at all.
   * ponytail: the hooks are added together; "is equal to" and "is ten" from two cards would follow timestamps
   * (CR 613.7). Order them if two such cards ever meet.
   */
  maxHand(playerIndex: number) {
    if ((this.players[playerIndex].noMax ?? -1) >= this.turn || this.has(playerIndex, 'noMaxHand')) {
      return Infinity;
    }
    let n = 7;
    for (const source of this.holders('h:handSize')) {
      n += this.defOf(source).h?.handSize?.(this, source, playerIndex) ?? 0;
    }
    return Math.max(0, n);
  }

  /**
   * Whether a `noUntap` hook says the permanent doesn't untap during its controller's untap step.
   */
  protected untapBarred(permanent: Perm) {
    for (const source of this.holders('h:noUntap')) {
      if (this.defOf(source).h?.noUntap?.(this, source, permanent)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Whether a `noLegendRule` hook says the "legend rule" doesn't apply to the permanent.
   */
  protected legendExempt(permanent: Perm) {
    for (const source of this.holders('h:noLegendRule')) {
      if (this.defOf(source).h?.noLegendRule?.(this, source, permanent)) {
        return true;
      }
    }
    return false;
  }

  protected sba(): boolean {
    // A card exiled face down that has left exile is a new object, and is no longer hidden.
    // ponytail: a card that leaves exile and comes back face up before the next check stays hidden; clear the mark
    // wherever the card moves if a card ever does that.
    for (const card of this.hidden.keys()) {
      if (!this.players[card.owner].exile.includes(card)) {
        this.hidden.delete(card);
      }
    }
    // The same for abilities a card in a graveyard was given, which also end when their time is up.
    for (const [id, list] of this.gyAbs) {
      if (!this.gyCard(id) || list.every(x => x.until?.(this))) {
        this.gyAbs.delete(id);
      }
    }
    this.copiesEnd();
    const losers = this.players.map((player, i) => {
      if (this.has(i, 'cantLose')) {
        return null; // CR 104.3: nothing makes this player lose the game
      }
      if (player.life <= 0 && !this.has(i, 'noLifeLoss')) {
        return `${player.name} has ${player.life} life`;
      }
      if (player.drewEmpty) {
        return `${player.name} drew from an empty library`;
      }
      if ((player.poison ?? 0) >= 10) {
        return `${player.name} has ${player.poison} poison counters`; // CR 704.5c
      }
      return null;
    });
    if (losers.some(Boolean)) {
      if (losers.every(Boolean)) {
        this.winner = -1;
      } else {
        this.winner = losers[0] ? 1 : 0;
      }
      this.event(
        `${losers.filter(Boolean).join(' and ')}. ${this.winner < 0 ? 'The game is a draw.' : `${this.pname(this.winner)} wins the game.`}`,
      );
      return true;
    }
    if (this.controlEffects()) {
      return true;
    }
    let changed = false;
    // CR 704.3: everything one check finds is done at the same time, so what goes to the graveyard is gathered first
    // and leaves together, each as it last existed before any of it went (see leaveAll).
    const gone: Perm[] = [];
    for (const permanent of [...this.battlefield]) {
      const cardDef = this.defOf(permanent);
      if (this.isCreature(permanent)) {
        const toughness = this.toughness(permanent);
        if (toughness <= 0) {
          gone.push(permanent);
          changed = true;
          continue;
        }
        if (
          (permanent.damage >= toughness || (permanent.dt && (permanent.damage > 0 || permanent.witherDt))) &&
          !this.kws(permanent).has('indestructible')
        ) {
          if (this.destroyed(permanent)) {
            gone.push(permanent);
          }
          changed = true;
          continue;
        }
      }
      // CR 704.5i: a planeswalker with no loyalty is put into its owner's graveyard.
      if (
        cardDef.types.includes('planeswalker') &&
        !(permanent.counters.loyalty > 0) &&
        !this.has(permanent.ctrl, 'pwStay')
      ) {
        gone.push(permanent);
        changed = true;
        continue;
      }
      // What a mechanic's own state-based actions remove, such as a Saga whose final chapter has resolved.
      if (this.mechanics.some(mechanic => mechanic.sba?.(this, permanent, cardDef))) {
        changed = true;
        continue;
      }
      // CR 303.4d: an Aura that enchants a player stays with that player and goes only if it isn't attached to one.
      if (cardDef.enchantPlayer) {
        if (this.enchantedPlayer(permanent) === undefined) {
          gone.push(permanent);
          changed = true;
        }
        continue;
      }
      // CR 704.5n and 303.4d: an Equipment or Fortification that is also a creature becomes unattached, and an Aura
      // that is also a creature can enchant nothing.
      if (permanent.attached) {
        const host = this.perm(permanent.attached);
        if (
          this.isCreature(permanent) ||
          (cardDef.enchant
            ? !host || !this.matches({ ...cardDef.enchant, ctrl: undefined }, host, permanent.ctrl)
            : !host || !this.isCreature(host))
        ) {
          if (cardDef.enchant) {
            gone.push(permanent);
          } else {
            if (this.isCreature(permanent)) {
              this.event(`${this.label(permanent)} becomes unattached.`);
            }
            permanent.attached = undefined;
          }
          changed = true;
        }
      } else if (cardDef.enchant) {
        gone.push(permanent);
        changed = true;
      }
    }
    if (gone.length) {
      this.leaveAll(gone.map(perm => ({ perm, to: 'graveyard' })));
    }
    if (changed) {
      return true;
    }
    for (const permanent of this.battlefield) {
      const same =
        !this.players[permanent.ctrl].stats.noLegendRule && this.isLegendary(permanent) && !this.legendExempt(permanent)
          ? this.battlefield.filter(
              other =>
                other.ctrl === permanent.ctrl &&
                this.isLegendary(other) &&
                this.nameOf(other) === this.nameOf(permanent) &&
                !this.legendExempt(other),
            )
          : [];
      if (same.length < 2) {
        continue;
      }
      this.choose(
        permanent.ctrl,
        `Legend rule: you control ${same.length} permanents named ${this.nameOf(permanent)}. Choose the one to keep; the rest go to the graveyard.`,
        same.map(other => ({ id: other.id, label: this.label(other) })),
        1,
        1,
        ([keep]) => this.leaveAll(same.filter(other => other.id !== keep).map(perm => ({ perm, to: 'graveyard' }))),
      );
      return true;
    }
    return false;
  }

  /**
   * Runs the game forward until a player has to do something.
   */
  advance() {
    for (let guard = 0; guard < 100000; guard += 1) {
      // Each step of the queue is one instruction, so the damage it dealt was dealt at the same time.
      this.flushDamage();
      this.flushBatches();
      if (this.winner !== null || this.pending) {
        return;
      }
      if (this.asks.length) {
        this.pending = this.asks.shift()!;
        continue;
      }
      if (this.queue.length) {
        this.queue.shift()!();
        continue;
      }
      this.gyWatch();
      if (this.sba()) {
        continue;
      }
      if (this.trigQ.length) {
        this.placeTrigger();
        continue;
      }
      if (this.prio === null) {
        this.nextStep();
        continue;
      }
      if (
        !this.stack.length &&
        !STOPS.includes(this.step) &&
        !this.players.some(player => player.stops.includes(this.step))
      ) {
        this.prio = null;
        continue;
      }
      const playerIndex = this.prio;
      const priorityPlayer = this.players[playerIndex];
      if (!this.stack.length && !STOPS.includes(this.step) && !priorityPlayer.stops.includes(this.step)) {
        this.pass(playerIndex);
        continue;
      } // only the player who asked stops here
      const top = this.stack.at(-1);
      if (top && top.ctrl !== playerIndex) {
        priorityPlayer.yieldTurn = -1; // the opponent did something, so stop yielding
      }
      // Your own spell or ability is on top and you did not ask to hold priority, so you pass, as Arena does.
      if (top && top.ctrl === playerIndex && !top.hold && !this.fullControl) {
        this.pass(playerIndex);
        continue;
      }
      if (priorityPlayer.yieldTurn !== this.turn && this.hasActions(playerIndex)) {
        return;
      }
      this.pass(playerIndex);
    }
    throw new Error('engine did not settle');
  }
}
