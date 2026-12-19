import { Combat } from './combat.ts';
import { type Perm, STEPS, STOPS } from './types.ts';

export class Turns extends Combat {
  extraBegun = [false, false];

  protected gyIds: Set<string>[] = [new Set(), new Set()];

  // ponytail: cards leaving a graveyard are noticed by comparing its contents between engine steps, which covers every
  // way a card can leave without each of them having to announce it. Cards that leave and return in one step are missed.
  protected gyWatch() {
    this.players.forEach((player, i) => {
      const now = new Set(player.graveyard.map(card => card.id));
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
      for (const playerIndex of taking) {
        const player = this.players[playerIndex];
        player.library.push(...player.hand.splice(0));
        this.shuffle(player.library);
        this.draw(playerIndex, 7, true);
        player.mulligans += 1;
        this.event(`${player.name} takes a mulligan.`);
      }
      if (taking.length) this.queue.unshift(() => this.mulliganRound(taking));
    };
    // A player who keeps after mulligans puts one card on the bottom for each mulligan taken.
    const bottom = (playerIndex: number) => {
      const player = this.players[playerIndex];
      const n = player.mulligans;
      if (!n) return;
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
          if (id === 'mulligan') taking.push(playerIndex);
          this.event(id === 'mulligan' ? `${player.name} will take a mulligan.` : `${player.name} keeps.`);
          next(id !== 'mulligan');
        },
      );
    };
    ask(0);
  }

  protected startTurn(playerIndex: number) {
    this.turn += 1;
    this.active = playerIndex;
    for (const player of this.players) {
      player.last = player.stats;
      player.stats = {};
    }
    for (const [id, x] of this.grants) if ((x.until ?? Infinity) < this.turn) this.grants.delete(id);
    this.lasting = this.lasting.filter(lasting => !lasting.until(this));
    this.step = 'untap';
    this.event(`Turn ${this.turn}: ${this.pname(playerIndex)}.`);
    this.enterStep();
  }

  protected nextStep() {
    for (const player of this.players) player.pool = [];
    if (this.step === 'cleanup') {
      const extra = this.extraTurns.shift();
      if (extra !== undefined) this.extraBegun[extra] = true;
      this.startTurn(extra ?? 1 - this.active);
      return;
    }
    if (this.step === 'combatDamage' && this.fsStage === 1) {
      this.fsStage = 2;
      this.prio = this.active;
      this.passes = 0;
      this.dealCombat(false, true);
      return;
    }
    // CR 508.8: with no attackers, the declare blockers and combat damage steps are skipped.
    this.step = this.step === 'declareAttackers' && !this.combat ? 'endCombat' : STEPS[STEPS.indexOf(this.step) + 1];
    this.enterStep();
  }

  protected enterStep() {
    const playerIndex = this.active;
    const player = this.players[playerIndex];
    this.prio = playerIndex;
    this.passes = 0;
    switch (this.step) {
      case 'untap':
        player.landPlayed = 0;
        // CR 502.1: phased-out permanents phase in, unless something says permanents can't.
        if (!this.flagged('cantPhaseIn').length) {
          this.put(...this.phased.filter(permanent => permanent.ctrl === playerIndex));
          this.phased = this.phased.filter(permanent => permanent.ctrl !== playerIndex);
        }
        for (const permanent of this.battlefield) {
          if (permanent.ctrl === playerIndex) {
            permanent.sick = false;
            if (!permanent.tapped || this.defOf(permanent).flags?.includes('noUntap')) continue;
            if (this.flagged('freeze').some(source => source.attached === permanent.id)) continue;
            if (permanent.counters.stun) permanent.counters.stun -= 1;
            else if (this.defOf(permanent).flags?.includes('mayStayTapped')) {
              this.queue.push(() =>
                this.may(playerIndex, `Untap ${this.label(permanent)}?`, () => {
                  permanent.tapped = false;
                }),
              );
            } else permanent.tapped = false;
          }
        }
        break;
      case 'upkeep':
        this.emit('upkeep', { player: playerIndex });
        this.emit('eachUpkeep', { player: playerIndex });
        break;
      case 'draw':
        this.emit('drawStep', { player: playerIndex });
        if (this.turn > 1) this.draw(playerIndex, 1);
        break;
      case 'main1':
        for (const permanent of this.battlefield) {
          if (permanent.ctrl === playerIndex && this.defOf(permanent).saga) this.putCounters(permanent, 'lore', 1);
        } // CR 714.3b
        this.emit('main1', { player: playerIndex });
        break;
      case 'beginCombat':
        this.emit('combat', { player: playerIndex });
        this.emit('eachCombat', { player: playerIndex });
        break;
      case 'declareAttackers':
        this.combat = null;
        this.fsStage = 0;
        this.fsDealt.clear();
        if (
          player.stats.cantAttack ||
          player.yieldTurn === this.turn ||
          !this.battlefield.some(permanent => permanent.ctrl === playerIndex && this.canAttack(permanent))
        ) {
          break;
        } // no attackers, but players still get priority in this step
        this.pending = {
          player: playerIndex,
          kind: 'attackers',
          prompt:
            'Declare attackers. Send an empty list to skip combat. Each attacker attacks the defending player unless attackTargets maps its id to one of the planeswalkers listed.',
          data: {
            canAttack: this.battlefield
              .filter(permanent => permanent.ctrl === playerIndex && this.canAttack(permanent))
              .map(permanent => permanent.id),
            planeswalkers: this.battlefield
              .filter(permanent => permanent.ctrl !== playerIndex && this.hasType(permanent, 'planeswalker'))
              .map(permanent => permanent.id),
          },
          answer: answer => this.declareAttackers(playerIndex, answer),
        };
        break;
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
        this.pending = {
          player: opp,
          kind: 'blockers',
          prompt:
            'Declare blockers. Send an empty list to block nothing. blockOptions lists, for each attacker, the creatures that can legally block it.',
          data: { attackers: atts.map(attacker => attacker.id), canBlock, blockOptions },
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
        } else this.dealCombat(false, false);
        break;
      }
      case 'endCombat':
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
      case 'cleanup':
        if (player.hand.length > 7 && (player.noMax ?? -1) < this.turn) {
          this.discard(playerIndex, player.hand.length - 7);
        }
        this.queue.push(() => {
          for (const permanent of this.battlefield) {
            permanent.damage = 0;
            permanent.dt = false;
            permanent.mods = [];
          }
          this.turnTrigs = [];
          for (const apply of this.atCleanup.splice(0)) apply();
        });
        break;
      default:
        break;
    }
  }

  protected sba(): boolean {
    const losers = this.players.map((player, i) => {
      if (player.life <= 0 && !this.has(i, 'noLifeLoss')) return `${player.name} has ${player.life} life`;
      if (player.drewEmpty) return `${player.name} drew from an empty library`;
      return null;
    });
    if (losers.some(Boolean)) {
      if (losers.every(Boolean)) this.winner = -1;
      else this.winner = losers[0] ? 1 : 0;
      this.event(
        `${losers.filter(Boolean).join(' and ')}. ${this.winner < 0 ? 'The game is a draw.' : `${this.pname(this.winner)} wins the game.`}`,
      );
      return true;
    }
    let changed = false;
    for (const permanent of [...this.battlefield]) {
      const cardDef = this.defOf(permanent);
      if (this.isCreature(permanent)) {
        const toughness = this.toughness(permanent);
        if (toughness <= 0) {
          this.leave(permanent, 'graveyard');
          changed = true;
          continue;
        }
        if (
          (permanent.damage >= toughness || (permanent.dt && permanent.damage > 0)) &&
          !this.kws(permanent).has('indestructible')
        ) {
          this.destroy(permanent);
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
        this.leave(permanent, 'graveyard');
        changed = true;
        continue;
      }
      // CR 714.4: a Saga whose final chapter has resolved is sacrificed.
      if (
        cardDef.saga &&
        (permanent.counters.lore ?? 0) >= cardDef.saga &&
        !this.stack.some(item => item.source === permanent.id) &&
        !this.trigQ.some(queued => queued.source === permanent.id)
      ) {
        this.leave(permanent, 'graveyard');
        changed = true;
        continue;
      }
      if (permanent.attached) {
        const host = this.perm(permanent.attached);
        if (
          cardDef.enchant
            ? !host || !this.matches({ ...cardDef.enchant, ctrl: undefined }, host, permanent.ctrl)
            : !host || !this.isCreature(host)
        ) {
          if (cardDef.enchant) this.leave(permanent, 'graveyard');
          else permanent.attached = undefined;
          changed = true;
        }
      } else if (cardDef.enchant) {
        this.leave(permanent, 'graveyard');
        changed = true;
      }
    }
    if (changed) return true;
    for (const permanent of this.battlefield) {
      const same =
        this.defOf(permanent).legendary && !this.players[permanent.ctrl].stats.noLegendRule
          ? this.battlefield.filter(
              other =>
                other.ctrl === permanent.ctrl &&
                !other.nonLegend &&
                !permanent.nonLegend &&
                this.defOf(other).name === this.defOf(permanent).name,
            )
          : [];
      if (same.length < 2) continue;
      this.choose(
        permanent.ctrl,
        `Legend rule: you control ${same.length} permanents named ${this.defOf(permanent).name}. Choose the one to keep; the rest go to the graveyard.`,
        same.map(other => ({ id: other.id, label: this.label(other) })),
        1,
        1,
        ([keep]) => {
          for (const other of same) if (other.id !== keep) this.leave(other, 'graveyard');
        },
      );
      return true;
    }
    return false;
  }

  // Runs the game forward until a player has to do something.
  advance() {
    for (let guard = 0; guard < 100000; guard += 1) {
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
      if (top && top.ctrl !== playerIndex) priorityPlayer.yieldTurn = -1; // the opponent did something, so stop yielding
      // Your own spell or ability is on top and you did not ask to hold priority, so you pass, as Arena does.
      if (top && top.ctrl === playerIndex && !top.hold && !this.fullControl) {
        this.pass(playerIndex);
        continue;
      }
      if (priorityPlayer.yieldTurn !== this.turn && this.hasActions(playerIndex)) return;
      this.pass(playerIndex);
    }
    throw new Error('engine did not settle');
  }
}
