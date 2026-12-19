import { Actions } from './actions.ts';
import { err, type Perm } from './types.ts';

export class Combat extends Actions {
  // Defender, except for a creature that may attack as though it didn't have it.
  protected defends(permanent: Perm) {
    return (
      this.kws(permanent).has('defender') &&
      !(
        this.defOf(permanent).flags?.includes('attacksAfterNoncreature') &&
        this.players[permanent.ctrl].stats.noncreature
      ) &&
      !(this.defOf(permanent).flags?.includes('attacksAfterScry') && this.players[permanent.ctrl].stats.scried) &&
      !this.has(permanent.ctrl, 'noDefender')
    );
  }

  protected canAttack(permanent: Perm) {
    const k = this.kws(permanent);
    return (
      this.isCreature(permanent) && !permanent.tapped && (!permanent.sick || k.has('haste')) && !this.defends(permanent)
    );
  }

  protected declareAttackers(playerIndex: number, action: any) {
    const ids: string[] = Array.isArray(action.attackers) ? action.attackers : [];
    if (new Set(ids).size !== ids.length) throw err('illegal_attack', 'A creature was listed twice.');
    const atts = ids.map(id => {
      const permanent = this.perm(id);
      if (!permanent || permanent.ctrl !== playerIndex) throw err('illegal_attack', `You control no creature "${id}".`);
      if (!this.isCreature(permanent)) {
        throw err(
          'illegal_attack',
          `${this.label(permanent)} is not a creature${this.defOf(permanent).station ? ` (it needs ${this.defOf(permanent).station!.at} charge counters and has ${permanent.counters.charge ?? 0})` : ''}.`,
        );
      }
      if (permanent.tapped) throw err('illegal_attack', `${this.label(permanent)} is tapped.`);
      if (permanent.sick && !this.kws(permanent).has('haste')) {
        throw err('summoning_sick', `${this.label(permanent)} has summoning sickness.`);
      }
      if (this.defends(permanent)) throw err('illegal_attack', `${this.label(permanent)} has defender.`);
      return permanent;
    });
    if (atts.length === 1 && this.kws(atts[0]).has("can't attack alone")) {
      throw err('illegal_attack', `${this.label(atts[0])} can't attack alone.`);
    }
    const attackTargets: Record<string, string> = action.attackTargets ?? {};
    for (const [id, to] of Object.entries(attackTargets)) {
      const permanent = this.perm(to);
      if (!ids.includes(id)) {
        throw err('illegal_attack', `attackTargets names "${id}", which is not among your attackers.`);
      }
      if (!permanent || permanent.ctrl === playerIndex || !this.hasType(permanent, 'planeswalker')) {
        throw err('illegal_attack', `"${to}" is not a planeswalker your opponent controls.`);
      }
    }
    for (const to of new Set(Object.values(attackTargets))) {
      if (
        this.has(1 - playerIndex, 'oneAttackerPerWalker') &&
        Object.values(attackTargets).filter(x => x === to).length > 1
      ) {
        throw err('illegal_attack', `No more than one creature can attack ${this.label(this.perm(to)!)} each combat.`);
      }
    }
    this.combat = {
      attackers: atts.map(permanent => ({
        id: permanent.id,
        blockers: [],
        blocked: false,
        target: attackTargets[permanent.id],
      })),
    };
    if (!atts.length) {
      this.event(`${this.pname(playerIndex)} attacks with nothing.`);
      this.combat = null;
      return;
    }
    this.event(
      `${this.pname(playerIndex)} attacks with ${atts.map(permanent => this.label(permanent) + (attackTargets[permanent.id] ? ` (attacking ${this.label(this.perm(attackTargets[permanent.id])!)})` : '')).join(', ')}.`,
    );
    for (const permanent of atts) {
      if (!this.kws(permanent).has('vigilance')) this.tap(permanent);
      this.emit('attacks', { perm: permanent });
      this.emit('equippedAttacks', { perm: permanent });
      permanent.used.attacked = this.turn;
    }
    this.emit('attackAny', { player: playerIndex });
    if (
      this.battlefield
        .filter(permanent => permanent.ctrl === playerIndex && this.isCreature(permanent))
        .reduce((total, permanent) => total + this.power(permanent), 0) >= 8
    ) {
      this.emit('attack8', { player: playerIndex });
    }
  }

  protected declareBlockers(playerIndex: number, action: any) {
    const blocks: { blocker: string; attacker: string }[] = Array.isArray(action.blocks) ? action.blocks : [];
    const seen = new Set<string>();
    const blockersOf: Record<string, Perm[]> = {};
    for (const block of blocks) {
      const blk = this.perm(block?.blocker);
      const att = this.perm(block?.attacker);
      if (!blk || blk.ctrl !== playerIndex || !this.isCreature(blk)) {
        throw err('illegal_block', `You control no creature "${block?.blocker}".`);
      }
      if (!att || !this.combat!.attackers.some(x => x.id === att.id)) {
        throw err('illegal_block', `"${block?.attacker}" is not an attacking creature.`);
      }
      if (seen.has(blk.id)) throw err('illegal_block', `${this.label(blk)} can block only one attacker.`);
      seen.add(blk.id);
      if (blk.tapped) throw err('illegal_block', `${this.label(blk)} is tapped.`);
      const why = this.blockProblem(blk, att);
      if (why) throw err('illegal_block', why);
      (blockersOf[att.id] ??= []).push(blk);
    }
    for (const [id, permanents] of Object.entries(blockersOf)) {
      if (permanents.length === 1 && this.kws(this.perm(id)!).has('menace')) {
        throw err(
          'illegal_block',
          `${this.label(this.perm(id)!)} has menace and must be blocked by two or more creatures.`,
        );
      }
    }
    for (const att of this.combat!.attackers) {
      att.blockers = (blockersOf[att.id] ?? []).map(blocker => blocker.id);
      att.blocked = att.blockers.length > 0;
    }
    for (const blocker of new Set(Object.values(blockersOf).flat())) this.emit('blocks', { perm: blocker });
    this.event(
      blocks.length
        ? `${this.pname(playerIndex)} blocks: ${blocks.map(block => `${this.label(this.perm(block.blocker)!)} blocks ${this.label(this.perm(block.attacker)!)}`).join('; ')}.`
        : `${this.pname(playerIndex)} declares no blockers.`,
    );
  }

  protected blockProblem(blk: Perm, att: Perm): string | null {
    const blockerKeywords = this.kws(blk);
    const attackerKeywords = this.kws(att);
    if (blockerKeywords.has("can't block")) return `${this.label(blk)} can't block.`;
    if (this.defOf(att).flags?.includes('unblockableByArtifacts') && this.hasType(blk, 'artifact')) {
      return `${this.label(att)} can't be blocked by artifact creatures.`;
    }
    if (attackerKeywords.has("can't be blocked")) return `${this.label(att)} can't be blocked this turn.`;
    if (attackerKeywords.has('flying') && !blockerKeywords.has('flying') && !blockerKeywords.has('reach')) {
      return `${this.label(att)} has flying; ${this.label(blk)} has neither flying nor reach.`;
    }
    if (attackerKeywords.has('daunt') && this.power(blk) <= 2) {
      return `${this.label(att)} can't be blocked by creatures with power 2 or less.`;
    }
    return null;
  }

  // The combat damage a creature assigns: its power, unless an effect says to use its toughness or to ignore the sign.
  protected strike(permanent: Perm) {
    const power = this.power(permanent);
    const toughness = this.toughness(permanent);
    if (toughness > power && this.has(permanent.ctrl, 'toughnessDamage')) return Math.max(0, toughness);
    return this.defOf(permanent).flags?.includes('absPower') ? Math.abs(power) : Math.max(0, power);
  }

  protected combatDamage(first: boolean, anyFS: boolean) {
    const hits: { kws: Set<string>; ctrl: number; to: Perm | number; n: number; src?: Perm }[] = [];
    const deals = (permanent: Perm) => this.dealsNow(permanent, first, anyFS);
    for (const attack of this.combat!.attackers) {
      const att = this.perm(attack.id);
      if (!att || !this.isCreature(att)) continue;
      const blockers = attack.blockers
        .map(id => this.perm(id))
        .filter((blocker): blocker is Perm => !!blocker && this.isCreature(blocker));
      const k = this.kws(att);
      // CR 506.4c: if the planeswalker it attacked is gone, an unblocked attacker deals no combat damage.
      const face: Perm | number | undefined = attack.target ? this.perm(attack.target) : 1 - att.ctrl;
      const hit = (n: number) => {
        if (face !== undefined) hits.push({ kws: k, ctrl: att.ctrl, to: face, n, src: att });
      };
      if (deals(att)) {
        let left = this.strike(att);
        if (first) this.fsDealt.add(att.id);
        if (!attack.blocked) hit(left);
        else if (this.assigned[att.id]) {
          const chosen = this.assigned[att.id];
          for (const blocker of blockers) {
            hits.push({ kws: k, ctrl: att.ctrl, to: blocker, n: chosen[blocker.id] ?? 0 });
          }
          if (chosen.player) hit(chosen.player);
        } else {
          blockers.forEach((blocker, i) => {
            const lethal = k.has('deathtouch') ? 1 : Math.max(0, this.toughness(blocker) - blocker.damage);
            const n = i === blockers.length - 1 && !k.has('trample') ? left : Math.min(left, lethal);
            hits.push({ kws: k, ctrl: att.ctrl, to: blocker, n });
            left -= n;
          });
          if (left > 0 && k.has('trample')) hit(left);
        }
      }
      for (const blocker of blockers) {
        if (deals(blocker)) {
          hits.push({ kws: this.kws(blocker), ctrl: blocker.ctrl, to: att, n: this.strike(blocker), src: blocker });
          if (first) this.fsDealt.add(blocker.id);
        }
      }
    }
    this.assigned = {};
    this.inCombatDamage = true;
    for (const hit of hits) if (hit.src && hit.n > 0) hit.src.used.dealt = 1;
    for (const hit of hits) {
      if (typeof hit.to !== 'number') this.damagePerm(hit.to, hit.n, hit.kws, hit.ctrl);
      else {
        this.damagePlayer(hit.to, hit.n, hit.kws, hit.ctrl);
        if (hit.n > 0 && !this.players[hit.to].stats.prevent) {
          this.emit('combatDamage', { perm: hit.src, player: hit.to, n: hit.n }, hit.src);
        }
      }
    }
    this.inCombatDamage = false;
  }

  protected dealsNow(permanent: Perm, first: boolean, anyFS: boolean) {
    const k = this.kws(permanent);
    const fs = k.has('first strike') || k.has('double strike');
    return !anyFS || (first ? fs : !this.fsDealt.has(permanent.id) || k.has('double strike'));
  }

  // Queues one decision per attacker that has two or more blockers, then the damage itself. With a single blocker
  // there is nothing to divide. ponytail: a trampler with one blocker assigns exactly lethal to it and the rest to the player.
  protected dealCombat(first: boolean, anyFS: boolean) {
    const asks = this.combat!.attackers.map(attack => () => {
      const att = this.perm(attack.id);
      if (!att || !this.isCreature(att) || !this.dealsNow(att, first, anyFS)) return;
      const blockers = attack.blockers
        .map(id => this.perm(id))
        .filter((blocker): blocker is Perm => !!blocker && this.isCreature(blocker));
      const k = this.kws(att);
      const power = this.strike(att);
      const trample = k.has('trample');
      if (blockers.length < 2 || !power) return;
      const lethal = (blocker: Perm) =>
        k.has('deathtouch') ? 1 : Math.max(0, this.toughness(blocker) - blocker.damage);
      this.pending = {
        player: att.ctrl,
        kind: 'damage',
        prompt: `Divide ${power} combat damage from ${this.label(att)} among its blockers${trample ? ' and the defending player ("player"), who can take damage only once every blocker has lethal damage' : ''}. The amounts must add up to ${power}.`,
        data: {
          attacker: att.id,
          damage: power,
          trample,
          blockers: blockers.map(blocker => ({ id: blocker.id, lethal: lethal(blocker) })),
        },
        answer: act => {
          const got: Record<string, number> = {};
          for (const x of Array.isArray(act.assignments) ? act.assignments : []) {
            if (!Number.isInteger(x?.amount) || x.amount < 0) {
              throw err('illegal_assignment', 'Each amount must be a whole number of 0 or more.');
            }
            if (!blockers.some(blocker => blocker.id === x.to) && !(trample && x.to === 'player')) {
              throw err('illegal_assignment', `"${x?.to}" is not one of the creatures blocking ${this.label(att)}.`);
            }
            got[x.to] = (got[x.to] ?? 0) + x.amount;
          }
          const sum = Object.values(got).reduce((n, value) => n + value, 0);
          if (sum !== power) {
            throw err(
              'illegal_assignment',
              `The amounts add up to ${sum}; ${this.label(att)} has ${power} damage to assign.`,
            );
          }
          if (got.player && blockers.some(blocker => (got[blocker.id] ?? 0) < lethal(blocker))) {
            throw err(
              'illegal_assignment',
              'Trample lets damage reach the defending player only after every blocker is assigned lethal damage.',
            );
          }
          this.assigned[att.id] = got;
        },
      };
    });
    this.queue.push(...asks, () => this.combatDamage(first, anyFS));
  }
}
