import { Combat } from './combat.ts';
import { type Perm, STEPS, STOPS } from './types.ts';

export class Turns extends Combat {
  extraBegun = [false, false];

  protected gyIds: Set<string>[] = [new Set(), new Set()];

  // ponytail: cards leaving a graveyard are noticed by comparing its contents between engine steps, which covers every
  // way a card can leave without each of them having to announce it. Cards that leave and return in one step are missed.
  protected gyWatch() {
    this.players.forEach((pl, i) => {
      const now = new Set(pl.graveyard.map(c => c.id));
      const left = [...this.gyIds[i]].some(id => !now.has(id));
      this.gyIds[i] = now;
      if (left) this.emit('leftGraveyard', { player: i });
    });
  }

  // CR 103.5: each player still deciding declares in turn order, then everyone who chose to mulligan does so at
  // once (shuffle, draw seven), and the round repeats for those players. A player bottoms one card per mulligan
  // taken only once they keep.
  protected mulliganRound(deciding: number[]) {
    const taking: number[] = [];
    const take = () => {
      for (const pi of taking) {
        const pl = this.players[pi];
        pl.library.push(...pl.hand.splice(0));
        this.shuffle(pl.library);
        this.draw(pi, 7, true);
        pl.mulligans++;
        this.event(`${pl.name} takes a mulligan.`);
      }
      if (taking.length) this.queue.unshift(() => this.mulliganRound(taking));
    };
    // A player who keeps after mulligans puts one card on the bottom for each mulligan taken.
    const bottom = (pi: number) => {
      const pl = this.players[pi],
        n = pl.mulligans;
      if (!n) return;
      this.choose(
        pi,
        `Put ${n} card(s) from your hand on the bottom of your library.`,
        this.cardOpts(pl.hand),
        n,
        n,
        ids => {
          for (const id of ids)
            pl.library.push(
              pl.hand.splice(
                pl.hand.findIndex(c => c.id === id),
                1,
              )[0],
            );
        },
      );
    };
    const ask = (i: number) => {
      const pi = deciding[i],
        pl = this.players[pi];
      if (pi === undefined) return take();
      const next = (kept = false) =>
        this.queue.unshift(
          () => kept && bottom(pi),
          () => ask(i + 1),
        );
      if (pl.mulligans >= 7) {
        this.event(`${pl.name} keeps.`);
        return next(true);
      } // another mulligan would leave no cards
      this.choose(
        pi,
        `Opening hand: ${pl.hand.map(c => c.name).join(', ')}. Keep it or mulligan? (You have taken ${pl.mulligans} mulligan(s).)`,
        [
          { id: 'keep', label: 'Keep this hand' },
          {
            id: 'mulligan',
            label: `Shuffle it back and draw seven; when you keep, you put ${pl.mulligans + 1} on the bottom`,
          },
        ],
        1,
        1,
        ([id]) => {
          if (id === 'mulligan') taking.push(pi);
          this.event(id === 'mulligan' ? `${pl.name} will take a mulligan.` : `${pl.name} keeps.`);
          next(id !== 'mulligan');
        },
      );
    };
    ask(0);
  }

  protected startTurn(pi: number) {
    this.turn++;
    this.active = pi;
    for (const pl of this.players) {
      pl.last = pl.stats;
      pl.stats = {};
    }
    for (const [id, x] of this.playable) if (x.until < this.turn) this.playable.delete(id);
    this.lasting = this.lasting.filter(l => !l.until(this));
    this.step = 'untap';
    this.event(`Turn ${this.turn}: ${this.pname(pi)}.`);
    this.enterStep();
  }

  protected nextStep() {
    for (const pl of this.players) pl.pool = [];
    if (this.step === 'cleanup') {
      const extra = this.extraTurns.shift();
      if (extra !== undefined) this.extraBegun[extra] = true;
      return this.startTurn(extra ?? 1 - this.active);
    }
    if (this.step === 'combatDamage' && this.fsStage === 1) {
      this.fsStage = 2;
      this.prio = this.active;
      this.passes = 0;
      return this.dealCombat(false, true);
    }
    // CR 508.8: with no attackers, the declare blockers and combat damage steps are skipped.
    this.step = this.step === 'declareAttackers' && !this.combat ? 'endCombat' : STEPS[STEPS.indexOf(this.step) + 1];
    this.enterStep();
  }

  protected enterStep() {
    const pi = this.active,
      pl = this.players[pi];
    this.prio = pi;
    this.passes = 0;
    switch (this.step) {
      case 'untap':
        pl.landPlayed = 0;
        // CR 502.1: phased-out permanents phase in, unless something says permanents can't.
        if (!this.bf.some(p => this.d(p).flags?.includes('cantPhaseIn'))) {
          this.bf.push(...this.phased.filter(p => p.ctrl === pi));
          this.phased = this.phased.filter(p => p.ctrl !== pi);
        }
        for (const p of this.bf)
          if (p.ctrl === pi) {
            p.sick = false;
            if (!p.tapped || this.d(p).flags?.includes('noUntap')) continue;
            if (this.bf.some(s => s.attached === p.id && this.d(s).flags?.includes('freeze'))) continue;
            if (p.counters.stun) p.counters.stun--;
            else if (this.d(p).flags?.includes('mayStayTapped'))
              this.queue.push(() => this.may(pi, `Untap ${this.label(p)}?`, () => (p.tapped = false)));
            else p.tapped = false;
          }
        break;
      case 'upkeep':
        this.emit('upkeep', { player: pi });
        this.emit('eachUpkeep', { player: pi });
        break;
      case 'draw':
        this.emit('drawStep', { player: pi });
        if (this.turn > 1) this.draw(pi, 1);
        break;
      case 'main1':
        for (const p of this.bf) if (p.ctrl === pi && this.d(p).saga) this.putCounters(p, 'lore', 1); // CR 714.3b
        this.emit('main1', { player: pi });
        break;
      case 'beginCombat':
        this.emit('combat', { player: pi });
        this.emit('eachCombat', { player: pi });
        break;
      case 'declareAttackers':
        this.combat = null;
        this.fsStage = 0;
        this.fsDealt.clear();
        if (pl.stats.cantAttack || pl.yieldTurn === this.turn || !this.bf.some(p => p.ctrl === pi && this.canAttack(p)))
          break; // no attackers, but players still get priority in this step
        this.pending = {
          player: pi,
          kind: 'attackers',
          prompt:
            'Declare attackers. Send an empty list to skip combat. Each attacker attacks the defending player unless attackTargets maps its id to one of the planeswalkers listed.',
          data: {
            canAttack: this.bf.filter(p => p.ctrl === pi && this.canAttack(p)).map(p => p.id),
            planeswalkers: this.bf.filter(p => p.ctrl !== pi && this.hasType(p, 'planeswalker')).map(p => p.id),
          },
          answer: a => this.declareAttackers(pi, a),
        };
        break;
      case 'declareBlockers': {
        // Attackers that left the battlefield since they were declared are no longer part of combat.
        this.combat!.attackers = this.combat!.attackers.filter(a => {
          const p = this.perm(a.id);
          return !!p && this.isCreature(p);
        });
        const atts = this.combat!.attackers.map(a => this.perm(a.id)!);
        if (!atts.length) {
          this.event('No attacking creatures remain.');
          break;
        }
        const opp = 1 - pi,
          able = this.bf.filter(p => p.ctrl === opp && this.isCreature(p) && !p.tapped);
        // For each attacker, the creatures that may legally block it on their own (menace still needs two of them).
        const blockOptions = Object.fromEntries(
          atts.map(a => [a.id, able.filter(b => !this.blockProblem(b, a)).map(b => b.id)]),
        );
        const canBlock = [...new Set(Object.values(blockOptions).flat())];
        if (!canBlock.length) {
          this.event(`${this.pname(opp)} has no creatures able to block.`);
          break;
        }
        this.pending = {
          player: opp,
          kind: 'blockers',
          prompt:
            'Declare blockers. Send an empty list to block nothing. blockOptions lists, for each attacker, the creatures that can legally block it.',
          data: { attackers: atts.map(a => a.id), canBlock, blockOptions },
          answer: a => this.declareBlockers(opp, a),
        };
        break;
      }
      case 'combatDamage': {
        const fighters = this.combat!.attackers.flatMap(a => [a.id, ...a.blockers])
          .map(id => this.perm(id))
          .filter((p): p is Perm => !!p);
        const anyFS = fighters.some(p => this.kws(p).has('first strike') || this.kws(p).has('double strike'));
        if (anyFS) {
          this.dealCombat(true, true);
          this.fsStage = 1;
        } else this.dealCombat(false, false);
        break;
      }
      case 'endCombat':
        this.combat = null;
        break;
      case 'end':
        this.emit('endStep', { player: pi });
        this.emit('eachEnd', { player: pi });
        for (const x of this.delayed.filter(x => x.yours === undefined || x.yours === pi))
          this.stackFnLater(x.ctrl, x.name, x.text, x.fn);
        this.delayed = this.delayed.filter(x => x.yours !== undefined && x.yours !== pi);
        break;
      case 'cleanup':
        if (pl.hand.length > 7 && (pl.noMax ?? -1) < this.turn) this.discard(pi, pl.hand.length - 7);
        this.queue.push(() => {
          for (const p of this.bf) {
            p.damage = 0;
            p.dt = false;
            p.mods = [];
          }
          this.turnTrigs = [];
          for (const f of this.atCleanup.splice(0)) f();
        });
        break;
    }
  }

  protected sba(): boolean {
    const losers = this.players.map((pl, _i) =>
      pl.life <= 0 && !this.has(_i, 'noLifeLoss')
        ? `${pl.name} has ${pl.life} life`
        : pl.drewEmpty
          ? `${pl.name} drew from an empty library`
          : null,
    );
    if (losers.some(Boolean)) {
      this.winner = losers.every(Boolean) ? -1 : losers[0] ? 1 : 0;
      this.event(
        `${losers.filter(Boolean).join(' and ')}. ${this.winner < 0 ? 'The game is a draw.' : `${this.pname(this.winner)} wins the game.`}`,
      );
      return true;
    }
    let changed = false;
    for (const p of [...this.bf]) {
      const d = this.d(p);
      if (this.isCreature(p)) {
        const t = this.toughness(p);
        if (t <= 0) {
          this.leave(p, 'graveyard');
          changed = true;
          continue;
        }
        if ((p.damage >= t || (p.dt && p.damage > 0)) && !this.kws(p).has('indestructible')) {
          this.destroy(p);
          changed = true;
          continue;
        }
      }
      // CR 704.5i: a planeswalker with no loyalty is put into its owner's graveyard.
      if (d.types.includes('planeswalker') && !(p.counters.loyalty > 0) && !this.has(p.ctrl, 'pwStay')) {
        this.leave(p, 'graveyard');
        changed = true;
        continue;
      }
      // CR 714.4: a Saga whose final chapter has resolved is sacrificed.
      if (
        d.saga &&
        (p.counters.lore ?? 0) >= d.saga &&
        !this.stack.some(s => s.source === p.id) &&
        !this.trigQ.some(t => t.source === p.id)
      ) {
        this.leave(p, 'graveyard');
        changed = true;
        continue;
      }
      if (p.attached) {
        const host = this.perm(p.attached);
        if (
          d.enchant
            ? !host || !this.matches({ ...d.enchant, ctrl: undefined }, host, p.ctrl)
            : !host || !this.isCreature(host)
        ) {
          if (d.enchant) this.leave(p, 'graveyard');
          else p.attached = undefined;
          changed = true;
        }
      } else if (d.enchant) {
        this.leave(p, 'graveyard');
        changed = true;
      }
    }
    if (changed) return true;
    for (const p of this.bf) {
      const same =
        this.d(p).legendary && !this.players[p.ctrl].stats.noLegendRule
          ? this.bf.filter(o => o.ctrl === p.ctrl && !o.nonLegend && !p.nonLegend && this.d(o).name === this.d(p).name)
          : [];
      if (same.length < 2) continue;
      this.choose(
        p.ctrl,
        `Legend rule: you control ${same.length} permanents named ${this.d(p).name}. Choose the one to keep; the rest go to the graveyard.`,
        same.map(o => ({ id: o.id, label: this.label(o) })),
        1,
        1,
        ([keep]) => {
          for (const o of same) if (o.id !== keep) this.leave(o, 'graveyard');
        },
      );
      return true;
    }
    return false;
  }

  // Runs the game forward until a player has to do something.
  advance() {
    for (let guard = 0; guard < 100000; guard++) {
      if (this.winner !== null || this.pending) return;
      if (this.queue.length) {
        this.queue.shift()!();
        continue;
      }
      this.gyWatch();
      if (this.sba()) continue;
      if (this.trigQ.length) {
        this.placeTrigger();
        continue;
      }
      if (this.prio === null) {
        this.nextStep();
        continue;
      }
      if (!this.stack.length && !STOPS.includes(this.step) && !this.players.some(p => p.stops.includes(this.step))) {
        this.prio = null;
        continue;
      }
      const pi = this.prio,
        pl = this.players[pi];
      if (!this.stack.length && !STOPS.includes(this.step) && !pl.stops.includes(this.step)) {
        this.pass(pi);
        continue;
      } // only the player who asked stops here
      const top = this.stack.at(-1);
      if (top && top.ctrl !== pi) pl.yieldTurn = -1; // the opponent did something, so stop yielding
      // Your own spell or ability is on top and you did not ask to hold priority, so you pass, as Arena does.
      if (top && top.ctrl === pi && !top.hold && !this.fullControl) {
        this.pass(pi);
        continue;
      }
      if (pl.yieldTurn !== this.turn && this.hasActions(pi)) return;
      this.pass(pi);
    }
    throw new Error('engine did not settle');
  }
}
