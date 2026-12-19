import { Actions } from './actions.ts';
import { err, type Perm } from './types.ts';

export class Combat extends Actions {
  // Defender, except for a creature that may attack as though it didn't have it.
  protected defends(p: Perm) {
    return (
      this.kws(p).has('defender') &&
      !(this.d(p).flags?.includes('attacksAfterNoncreature') && this.players[p.ctrl].stats.noncreature) &&
      !(this.d(p).flags?.includes('attacksAfterScry') && this.players[p.ctrl].stats.scried) &&
      !this.has(p.ctrl, 'noDefender')
    );
  }

  protected canAttack(p: Perm) {
    const k = this.kws(p);
    return this.isCreature(p) && !p.tapped && (!p.sick || k.has('haste')) && !this.defends(p);
  }

  protected declareAttackers(pi: number, a: any) {
    const ids: string[] = Array.isArray(a.attackers) ? a.attackers : [];
    if (new Set(ids).size !== ids.length) throw err('illegal_attack', 'A creature was listed twice.');
    const atts = ids.map(id => {
      const p = this.perm(id);
      if (!p || p.ctrl !== pi) throw err('illegal_attack', `You control no creature "${id}".`);
      if (!this.isCreature(p))
        throw err(
          'illegal_attack',
          `${this.label(p)} is not a creature${this.d(p).station ? ` (it needs ${this.d(p).station!.at} charge counters and has ${p.counters.charge ?? 0})` : ''}.`,
        );
      if (p.tapped) throw err('illegal_attack', `${this.label(p)} is tapped.`);
      if (p.sick && !this.kws(p).has('haste')) throw err('summoning_sick', `${this.label(p)} has summoning sickness.`);
      if (this.defends(p)) throw err('illegal_attack', `${this.label(p)} has defender.`);
      return p;
    });
    if (atts.length === 1 && this.kws(atts[0]).has("can't attack alone"))
      throw err('illegal_attack', `${this.label(atts[0])} can't attack alone.`);
    const at: Record<string, string> = a.attackTargets ?? {};
    for (const [id, to] of Object.entries(at)) {
      const pw = this.perm(to);
      if (!ids.includes(id))
        throw err('illegal_attack', `attackTargets names "${id}", which is not among your attackers.`);
      if (!pw || pw.ctrl === pi || !this.hasType(pw, 'planeswalker'))
        throw err('illegal_attack', `"${to}" is not a planeswalker your opponent controls.`);
    }
    for (const to of new Set(Object.values(at)))
      if (this.has(1 - pi, 'oneAttackerPerWalker') && Object.values(at).filter(x => x === to).length > 1)
        throw err('illegal_attack', `No more than one creature can attack ${this.label(this.perm(to)!)} each combat.`);
    this.combat = { attackers: atts.map(p => ({ id: p.id, blockers: [], blocked: false, target: at[p.id] })) };
    if (!atts.length) {
      this.event(`${this.pname(pi)} attacks with nothing.`);
      this.combat = null;
      return;
    }
    this.event(
      `${this.pname(pi)} attacks with ${atts.map(p => this.label(p) + (at[p.id] ? ` (attacking ${this.label(this.perm(at[p.id])!)})` : '')).join(', ')}.`,
    );
    for (const p of atts) {
      if (!this.kws(p).has('vigilance')) this.tap(p);
      this.emit('attacks', { perm: p });
      this.emit('equippedAttacks', { perm: p });
      p.used.attacked = this.turn;
    }
    this.emit('attackAny', { player: pi });
    if (this.bf.filter(p => p.ctrl === pi && this.isCreature(p)).reduce((s, p) => s + this.power(p), 0) >= 8)
      this.emit('attack8', { player: pi });
  }

  protected declareBlockers(pi: number, a: any) {
    const blocks: { blocker: string; attacker: string }[] = Array.isArray(a.blocks) ? a.blocks : [];
    const seen = new Set<string>(),
      by: Record<string, Perm[]> = {};
    for (const b of blocks) {
      const blk = this.perm(b?.blocker),
        att = this.perm(b?.attacker);
      if (!blk || blk.ctrl !== pi || !this.isCreature(blk))
        throw err('illegal_block', `You control no creature "${b?.blocker}".`);
      if (!att || !this.combat!.attackers.some(x => x.id === att.id))
        throw err('illegal_block', `"${b?.attacker}" is not an attacking creature.`);
      if (seen.has(blk.id)) throw err('illegal_block', `${this.label(blk)} can block only one attacker.`);
      seen.add(blk.id);
      if (blk.tapped) throw err('illegal_block', `${this.label(blk)} is tapped.`);
      const why = this.blockProblem(blk, att);
      if (why) throw err('illegal_block', why);
      (by[att.id] ??= []).push(blk);
    }
    for (const [id, bs] of Object.entries(by))
      if (bs.length === 1 && this.kws(this.perm(id)!).has('menace'))
        throw err(
          'illegal_block',
          `${this.label(this.perm(id)!)} has menace and must be blocked by two or more creatures.`,
        );
    for (const att of this.combat!.attackers) {
      att.blockers = (by[att.id] ?? []).map(b => b.id);
      att.blocked = att.blockers.length > 0;
    }
    for (const b of new Set(Object.values(by).flat())) this.emit('blocks', { perm: b });
    this.event(
      blocks.length
        ? `${this.pname(pi)} blocks: ${blocks.map(b => `${this.label(this.perm(b.blocker)!)} blocks ${this.label(this.perm(b.attacker)!)}`).join('; ')}.`
        : `${this.pname(pi)} declares no blockers.`,
    );
  }

  protected blockProblem(blk: Perm, att: Perm): string | null {
    const bk = this.kws(blk),
      ak = this.kws(att);
    if (bk.has("can't block")) return `${this.label(blk)} can't block.`;
    if (this.d(att).flags?.includes('unblockableByArtifacts') && this.hasType(blk, 'artifact'))
      return `${this.label(att)} can't be blocked by artifact creatures.`;
    if (ak.has("can't be blocked")) return `${this.label(att)} can't be blocked this turn.`;
    if (ak.has('flying') && !bk.has('flying') && !bk.has('reach'))
      return `${this.label(att)} has flying; ${this.label(blk)} has neither flying nor reach.`;
    if (ak.has('daunt') && this.power(blk) <= 2)
      return `${this.label(att)} can't be blocked by creatures with power 2 or less.`;
    return null;
  }

  // The combat damage a creature assigns: its power, unless an effect says to use its toughness or to ignore the sign.
  protected strike(p: Perm) {
    const pw = this.power(p),
      t = this.toughness(p);
    if (t > pw && this.has(p.ctrl, 'toughnessDamage')) return Math.max(0, t);
    return this.d(p).flags?.includes('absPower') ? Math.abs(pw) : Math.max(0, pw);
  }

  protected combatDamage(first: boolean, anyFS: boolean) {
    const hits: { kws: Set<string>; ctrl: number; to: Perm | number; n: number; src?: Perm }[] = [];
    const deals = (p: Perm) => this.dealsNow(p, first, anyFS);
    for (const a of this.combat!.attackers) {
      const att = this.perm(a.id);
      if (!att || !this.isCreature(att)) continue;
      const blockers = a.blockers.map(id => this.perm(id)).filter((b): b is Perm => !!b && this.isCreature(b));
      const k = this.kws(att);
      // CR 506.4c: if the planeswalker it attacked is gone, an unblocked attacker deals no combat damage.
      const face: Perm | number | undefined = a.target ? this.perm(a.target) : 1 - att.ctrl;
      const hit = (n: number) => {
        if (face !== undefined) hits.push({ kws: k, ctrl: att.ctrl, to: face, n, src: att });
      };
      if (deals(att)) {
        let left = this.strike(att);
        if (first) this.fsDealt.add(att.id);
        if (!a.blocked) hit(left);
        else if (this.assigned[att.id]) {
          const chosen = this.assigned[att.id];
          for (const b of blockers) hits.push({ kws: k, ctrl: att.ctrl, to: b, n: chosen[b.id] ?? 0 });
          if (chosen.player) hit(chosen.player);
        } else {
          blockers.forEach((b, i) => {
            const lethal = k.has('deathtouch') ? 1 : Math.max(0, this.toughness(b) - b.damage);
            const n = i === blockers.length - 1 && !k.has('trample') ? left : Math.min(left, lethal);
            hits.push({ kws: k, ctrl: att.ctrl, to: b, n });
            left -= n;
          });
          if (left > 0 && k.has('trample')) hit(left);
        }
      }
      for (const b of blockers)
        if (deals(b)) {
          hits.push({ kws: this.kws(b), ctrl: b.ctrl, to: att, n: this.strike(b), src: b });
          if (first) this.fsDealt.add(b.id);
        }
    }
    this.assigned = {};
    this.inCombatDamage = true;
    for (const h of hits) if (h.src && h.n > 0) h.src.used.dealt = 1;
    for (const h of hits)
      if (typeof h.to !== 'number') this.damagePerm(h.to, h.n, h.kws, h.ctrl);
      else {
        this.damagePlayer(h.to, h.n, h.kws, h.ctrl);
        if (h.n > 0 && !this.players[h.to].stats.prevent)
          this.emit('combatDamage', { perm: h.src, player: h.to, n: h.n }, h.src);
      }
    this.inCombatDamage = false;
  }

  protected dealsNow(p: Perm, first: boolean, anyFS: boolean) {
    const k = this.kws(p),
      fs = k.has('first strike') || k.has('double strike');
    return !anyFS || (first ? fs : !this.fsDealt.has(p.id) || k.has('double strike'));
  }

  // Queues one decision per attacker that has two or more blockers, then the damage itself. With a single blocker
  // there is nothing to divide. ponytail: a trampler with one blocker assigns exactly lethal to it and the rest to the player.
  protected dealCombat(first: boolean, anyFS: boolean) {
    const asks = this.combat!.attackers.map(a => () => {
      const att = this.perm(a.id);
      if (!att || !this.isCreature(att) || !this.dealsNow(att, first, anyFS)) return;
      const blockers = a.blockers.map(id => this.perm(id)).filter((b): b is Perm => !!b && this.isCreature(b));
      const k = this.kws(att),
        power = this.strike(att),
        trample = k.has('trample');
      if (blockers.length < 2 || !power) return;
      const lethal = (b: Perm) => (k.has('deathtouch') ? 1 : Math.max(0, this.toughness(b) - b.damage));
      this.pending = {
        player: att.ctrl,
        kind: 'damage',
        prompt: `Divide ${power} combat damage from ${this.label(att)} among its blockers${trample ? ' and the defending player ("player"), who can take damage only once every blocker has lethal damage' : ''}. The amounts must add up to ${power}.`,
        data: {
          attacker: att.id,
          damage: power,
          trample,
          blockers: blockers.map(b => ({ id: b.id, lethal: lethal(b) })),
        },
        answer: act => {
          const got: Record<string, number> = {};
          for (const x of Array.isArray(act.assignments) ? act.assignments : []) {
            if (!Number.isInteger(x?.amount) || x.amount < 0)
              throw err('illegal_assignment', 'Each amount must be a whole number of 0 or more.');
            if (!blockers.some(b => b.id === x.to) && !(trample && x.to === 'player'))
              throw err('illegal_assignment', `"${x?.to}" is not one of the creatures blocking ${this.label(att)}.`);
            got[x.to] = (got[x.to] ?? 0) + x.amount;
          }
          const sum = Object.values(got).reduce((n, v) => n + v, 0);
          if (sum !== power)
            throw err(
              'illegal_assignment',
              `The amounts add up to ${sum}; ${this.label(att)} has ${power} damage to assign.`,
            );
          if (got.player && blockers.some(b => (got[b.id] ?? 0) < lethal(b)))
            throw err(
              'illegal_assignment',
              'Trample lets damage reach the defending player only after every blocker is assigned lethal damage.',
            );
          this.assigned[att.id] = got;
        },
      };
    });
    this.queue.push(...asks, () => this.combatDamage(first, anyFS));
  }
}
