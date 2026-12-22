/**
 * Combat: declaring attackers and blockers, and dealing combat damage.
 *
 * @module
 */
import { Actions } from './actions.ts';
import { err, type Perm, TOUGHNESS_DAMAGE } from './types.ts';

const WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5 };

export class Combat extends Actions {
  /**
   * Delayed triggers for the end of this turn's combat: "sacrifice that token at end of combat".
   */
  atEndOfCombat: { ctrl: number; name: string; text: string; fn: () => void }[] = [];
  endOfCombat(ctrl: number, name: string, text: string, fn: () => void) {
    this.atEndOfCombat.push({ ctrl, name, text, fn });
  }
  /**
   * Defender, except for a creature that may attack as though it didn't have it.
   */
  protected defends(permanent: Perm) {
    return (
      this.kws(permanent).has('defender') &&
      !(
        this.defOf(permanent).flags?.includes('attacksAfterNoncreature') &&
        this.players[permanent.ctrl].stats.noncreature
      ) &&
      !(this.defOf(permanent).flags?.includes('attacksAfterScry') && this.players[permanent.ctrl].stats.scried) &&
      !this.has(permanent.ctrl, 'noDefender') &&
      !this.kws(permanent).has("can attack as though it didn't have defender")
    );
  }

  protected canAttack(permanent: Perm) {
    const k = this.kws(permanent);
    return (
      this.isCreature(permanent) &&
      !permanent.tapped &&
      (!permanent.sick || k.has('haste')) &&
      !this.defends(permanent) &&
      this.attackable(permanent).some(target => !this.attackProblem(permanent, target))
    );
  }

  /**
   * What a creature could attack: the defending player, then each planeswalker that player controls.
   */
  protected attackable(permanent: Perm): (number | Perm)[] {
    const opp = 1 - permanent.ctrl;
    return [opp, ...this.battlefield.filter(other => other.ctrl === opp && this.hasType(other, 'planeswalker'))];
  }

  /**
   * Why a creature can't attack that target: a keyword it has, a permanent's `attack` hook, or a restriction.
   */
  protected attackProblem(permanent: Perm, target: number | Perm): string | null {
    const k = this.kws(permanent);
    if (k.has("can't attack") || k.has("can't attack or block")) {
      return `${this.label(permanent)} can't attack.`;
    }
    return this.barred('attack', 'attack', permanent, target);
  }

  /**
   * The generic mana the `attackTax` hooks ask for to declare this creature as an attacker of that target.
   */
  protected attackTax(permanent: Perm, target: number | Perm) {
    let n = 0;
    for (const source of this.holders('h:attackTax')) {
      n += this.defOf(source).h?.attackTax?.(this, source, permanent, target) ?? 0;
    }
    return n;
  }

  protected blockTax(blocker: Perm, attacker: Perm) {
    let n = 0;
    for (const source of this.holders('h:blockTax')) {
      n += this.defOf(source).h?.blockTax?.(this, source, blocker, attacker) ?? 0;
    }
    return n;
  }

  /**
   * CR 508.1h and 509.1d: a cost to attack or block is paid as the attackers or blockers are declared.
   */
  protected payTax(playerIndex: number, n: number, what: 'attack' | 'block') {
    if (!n) {
      return;
    }
    const plan = this.plan(playerIndex, { generic: n, pips: [] });
    if (!plan) {
      throw err(`${what}_cost`, `Those creatures cost {${n}} to ${what} with, which you cannot pay.`);
    }
    this.pay(playerIndex, plan);
    this.event(`${this.pname(playerIndex)} pays {${n}} to ${what}.`);
  }

  /**
   * How many creatures may block this attacker, when that is limited: "can't be blocked except by N or more
   * creatures" sets `least` and "can't be blocked by more than one creature" sets `most`. Menace is checked apart.
   */
  protected blockLimit(attacker: Perm): { least?: number; most?: number } {
    const limit: { least?: number; most?: number } = {};
    for (const keyword of this.kws(attacker)) {
      const found = keyword.match(/^can't be blocked except by (\w+) or more creatures$/);
      const n = found && (Number(found[1]) || WORDS[found[1]]);
      if (n) {
        limit.least = Math.max(limit.least ?? 1, n);
      }
      if (keyword === "can't be blocked by more than one creature") {
        limit.most = 1;
      }
    }
    return limit;
  }

  /**
   * CR 508.1d: a creature that must attack need not if attacking costs something.
   */
  protected mustAttack(playerIndex: number) {
    return this.battlefield.filter(
      permanent =>
        permanent.ctrl === playerIndex &&
        this.canAttack(permanent) &&
        this.kws(permanent).has('must attack') &&
        !this.attackTax(permanent, 1 - playerIndex),
    );
  }

  protected blocksAlone(permanent: Perm) {
    const k = this.kws(permanent);
    return !k.has("can't block alone") && !k.has("can't attack or block alone");
  }

  /**
   * The defending player's untapped creatures that are able to block one of the attackers. A creature that can't
   * block alone counts only while another of them could block beside it (CR 509.1c).
   */
  protected ableBlockers(playerIndex: number) {
    const attackers = (this.combat?.attackers ?? []).flatMap(attack => this.perm(attack.id) ?? []);
    const able = this.battlefield.filter(
      permanent =>
        permanent.ctrl === playerIndex &&
        this.isCreature(permanent) &&
        !permanent.tapped &&
        attackers.some(attacker => !this.blockProblem(permanent, attacker)),
    );
    return able.filter(permanent => this.blocksAlone(permanent) || able.some(other => other !== permanent));
  }

  /**
   * CR 509.1c: the creatures of the defending player that must block if able, each with the attacker it must block
   * when an effect names one ("blocks that Wolf this combat if able"), as boosts with `mustBlock` say. Listed only
   * while the creature is able to block (that attacker).
   */
  protected blockRequirements(playerIndex: number): { blocker: Perm; attacker?: Perm }[] {
    const attacking = (this.combat?.attackers ?? []).flatMap(attack => this.perm(attack.id) ?? []);
    return this.ableBlockers(playerIndex).flatMap(blocker =>
      this.boosts(blocker).flatMap(boost => {
        if (boost.mustBlock === undefined) {
          return [];
        }
        if (boost.mustBlock === true) {
          return [{ blocker }];
        }
        const attacker = attacking.find(each => each.id === boost.mustBlock);
        return attacker && !this.blockProblem(blocker, attacker) ? [{ blocker, attacker }] : [];
      }),
    );
  }

  /**
   * The attackers that must be blocked if able and that the defender's untapped creatures could legally block, which
   * takes two of them for menace and N for "can't be blocked except by N or more creatures".
   */
  protected mustBlock(playerIndex: number) {
    const able = this.ableBlockers(playerIndex);
    return this.combat!.attackers.flatMap(attack => {
      const attacker = this.perm(attack.id);
      if (!attacker || !this.kws(attacker).has('must be blocked')) {
        return [];
      }
      const blockers = able.filter(blocker => !this.blockProblem(blocker, attacker));
      const least = Math.max(this.blockLimit(attacker).least ?? 1, this.kws(attacker).has('menace') ? 2 : 1);
      return blockers.length >= least ? [{ attacker, blockers }] : [];
    });
  }

  protected declareAttackers(playerIndex: number, action: any) {
    const ids: string[] = Array.isArray(action.attackers) ? action.attackers : [];
    if (new Set(ids).size !== ids.length) {
      throw err('illegal_attack', 'A creature was listed twice.');
    }
    const atts = ids.map(id => {
      const permanent = this.perm(id);
      if (!permanent || permanent.ctrl !== playerIndex) {
        throw err('illegal_attack', `You control no creature "${id}".`);
      }
      if (!this.isCreature(permanent)) {
        throw err(
          'illegal_attack',
          `${this.label(permanent)} is not a creature${this.defOf(permanent).station ? ` (it needs ${this.defOf(permanent).station!.at} charge counters and has ${permanent.counters.charge ?? 0})` : ''}.`,
        );
      }
      if (permanent.tapped) {
        throw err('illegal_attack', `${this.label(permanent)} is tapped.`);
      }
      if (permanent.sick && !this.kws(permanent).has('haste')) {
        throw err('summoning_sick', `${this.label(permanent)} has summoning sickness.`);
      }
      if (this.defends(permanent)) {
        throw err('illegal_attack', `${this.label(permanent)} has defender.`);
      }
      return permanent;
    });
    // CR 508.1d: a creature that attacks each combat if able must be among the attackers when it can attack.
    const shirking = this.mustAttack(playerIndex).find(permanent => !atts.includes(permanent));
    if (shirking) {
      throw err('illegal_attack', `${this.label(shirking)} attacks each combat if able.`);
    }
    if (
      atts.length === 1 &&
      (this.kws(atts[0]).has("can't attack alone") || this.kws(atts[0]).has("can't attack or block alone"))
    ) {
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
    const targetOf = (permanent: Perm) =>
      attackTargets[permanent.id] ? this.perm(attackTargets[permanent.id])! : 1 - playerIndex;
    for (const permanent of atts) {
      const why = this.attackProblem(permanent, targetOf(permanent));
      if (why) {
        throw err('illegal_attack', why);
      }
    }
    this.payTax(
      playerIndex,
      atts.reduce((n, permanent) => n + this.attackTax(permanent, targetOf(permanent)), 0),
      'attack',
    );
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
      this.turnLog.attacks.push({
        player: playerIndex,
        perm: permanent.id,
        card: permanent.card,
        types: this.kindsOf(permanent),
        target: attackTargets[permanent.id] ?? 1 - playerIndex,
      });
    }
    for (const permanent of atts) {
      if (!this.kws(permanent).has('vigilance')) {
        this.tap(permanent, permanent.ctrl);
      }
      this.emit('attacks', { perm: permanent });
      this.emit('equippedAttacks', { perm: permanent });
      permanent.used.attacked = this.turn;
      // CR 702.147: a creature with decayed is sacrificed at end of combat once it attacks.
      if (this.kws(permanent).has('decayed')) {
        const name = this.nameOf(permanent);
        this.stackFnLater(
          permanent.ctrl,
          name,
          'Decayed: it is sacrificed at end of combat.',
          () =>
            this.endOfCombat(permanent.ctrl, name, 'Decayed: sacrifice it.', () => {
              if (this.here(permanent)) {
                this.sacrifice(permanent);
              }
            }),
          permanent.id,
        );
      }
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
      if (seen.has(blk.id)) {
        throw err('illegal_block', `${this.label(blk)} can block only one attacker.`);
      }
      seen.add(blk.id);
      if (blk.tapped) {
        throw err('illegal_block', `${this.label(blk)} is tapped.`);
      }
      const why = this.blockProblem(blk, att);
      if (why) {
        throw err('illegal_block', why);
      }
      (blockersOf[att.id] ??= []).push(blk);
    }
    for (const [id, permanents] of Object.entries(blockersOf)) {
      const attacker = this.perm(id)!;
      if (permanents.length === 1 && this.kws(attacker).has('menace')) {
        throw err('illegal_block', `${this.label(attacker)} has menace and must be blocked by two or more creatures.`);
      }
      const { least, most } = this.blockLimit(attacker);
      if (least && permanents.length < least) {
        throw err('illegal_block', `${this.label(attacker)} can't be blocked except by ${least} or more creatures.`);
      }
      if (most && permanents.length > most) {
        throw err('illegal_block', `${this.label(attacker)} can't be blocked by more than one creature.`);
      }
    }
    if (seen.size === 1) {
      const alone = this.perm([...seen][0])!;
      if (this.kws(alone).has("can't block alone") || this.kws(alone).has("can't attack or block alone")) {
        throw err('illegal_block', `${this.label(alone)} can't block alone.`);
      }
    }
    // ponytail: CR 509.1c asks for the block that obeys the most requirements. This rejects only the plain case,
    // an attacker that must be blocked left unblocked while a creature able to block it blocks nothing at all.
    for (const { attacker, blockers } of this.mustBlock(playerIndex)) {
      if (!blockersOf[attacker.id] && blockers.some(blocker => !seen.has(blocker.id))) {
        throw err('illegal_block', `${this.label(attacker)} must be blocked if able.`);
      }
    }
    // A creature that must block (that attacker) if able, and that blocks nothing or an attacker no requirement asks
    // it to block, must block where it was told to, as long as doing so breaks no rule of blocking.
    // ponytail: a requirement is checked by moving that one creature, not by finding the declaration that obeys the
    // most requirements (CR 509.1c); search the declarations if two requirements ever compete for one creature.
    const blocking = (blocker: Perm) => blocks.find(block => block.blocker === blocker.id)?.attacker;
    for (const { blocker, attacker } of this.blockRequirements(playerIndex)) {
      const now = blocking(blocker);
      if (now !== undefined && (!attacker || now === attacker.id)) {
        continue;
      }
      const nowAttacker = now === undefined ? undefined : this.perm(now)!;
      if (nowAttacker && this.kws(nowAttacker).has('must be blocked')) {
        continue;
      }
      const fits = (target: Perm) => {
        const others = (blockersOf[target.id] ?? []).filter(other => other !== blocker).length;
        const { least, most } = this.blockLimit(target);
        const need = Math.max(least ?? 1, this.kws(target).has('menace') ? 2 : 1);
        return (
          !this.blockProblem(blocker, target) &&
          others + 1 >= need &&
          others + 1 <= (most ?? Infinity) &&
          (this.blocksAlone(blocker) || seen.size - (now === undefined ? 0 : 1) >= 1)
        );
      };
      const targets = attacker ? [attacker] : this.combat!.attackers.flatMap(attack => this.perm(attack.id) ?? []);
      if (targets.some(fits)) {
        throw err(
          'illegal_block',
          `${this.label(blocker)} must block${attacker ? ` ${this.label(attacker)}` : ''} this combat if able.`,
        );
      }
    }
    this.payTax(
      playerIndex,
      blocks.reduce((n, block) => n + this.blockTax(this.perm(block.blocker)!, this.perm(block.attacker)!), 0),
      'block',
    );
    for (const att of this.combat!.attackers) {
      att.blockers = (blockersOf[att.id] ?? []).map(blocker => blocker.id);
      att.blocked = att.blockers.length > 0;
    }
    for (const blocker of new Set(Object.values(blockersOf).flat())) {
      this.emit('blocks', { perm: blocker });
    }
    // "Whenever this creature becomes blocked": once for each attacker, naming the creatures blocking it.
    for (const [id, blockers] of Object.entries(blockersOf)) {
      this.emit('becameBlocked', { perm: this.perm(id), blockers, player: this.perm(id)!.ctrl });
    }
    this.event(
      blocks.length
        ? `${this.pname(playerIndex)} blocks: ${blocks.map(block => `${this.label(this.perm(block.blocker)!)} blocks ${this.label(this.perm(block.attacker)!)}`).join('; ')}.`
        : `${this.pname(playerIndex)} declares no blockers.`,
    );
  }

  protected blockProblem(blk: Perm, att: Perm): string | null {
    const blockerKeywords = this.kws(blk);
    const attackerKeywords = this.kws(att);
    if (
      blockerKeywords.has("can't block") ||
      blockerKeywords.has("can't attack or block") ||
      blockerKeywords.has('decayed')
    ) {
      return `${this.label(blk)} can't block.`;
    }
    if (this.defOf(att).flags?.includes('unblockableByArtifacts') && this.hasType(blk, 'artifact')) {
      return `${this.label(att)} can't be blocked by artifact creatures.`;
    }
    if (attackerKeywords.has("can't be blocked")) {
      return `${this.label(att)} can't be blocked this turn.`;
    }
    // CR 702.16e: a creature with protection from a quality can't be blocked by creatures that have it.
    if (this.guards(attackerKeywords, 'protection from ', blk)) {
      return `${this.label(att)} has protection from ${this.label(blk)} and can't be blocked by it.`;
    }
    for (const source of this.holders('h:block')) {
      const why = this.defOf(source).h?.block?.(this, source, att, blk);
      if (why) {
        return why;
      }
    }
    if (attackerKeywords.has('flying') && !blockerKeywords.has('flying') && !blockerKeywords.has('reach')) {
      return `${this.label(att)} has flying; ${this.label(blk)} has neither flying nor reach.`;
    }
    if (attackerKeywords.has('daunt') && this.power(blk) <= 2) {
      return `${this.label(att)} can't be blocked by creatures with power 2 or less.`;
    }
    for (const rule of this.restrictions) {
      const why = !rule.until(this) && rule.block?.(this, blk, att);
      if (why) {
        return why;
      }
    }
    return null;
  }

  /**
   * The combat damage a creature assigns: its power, unless an effect says to use its toughness or to ignore the sign.
   * Both ways to use the toughness (the controller's flag and the creature's own keyword) apply while its toughness
   * is greater than its power, as every card with them says.
   */
  protected strike(permanent: Perm) {
    const power = this.power(permanent);
    const toughness = this.toughness(permanent);
    if (
      toughness > power &&
      (this.has(permanent.ctrl, 'toughnessDamage') || this.kws(permanent).has(TOUGHNESS_DAMAGE))
    ) {
      return Math.max(0, toughness);
    }
    return this.defOf(permanent).flags?.includes('absPower') ? Math.abs(power) : Math.max(0, power);
  }

  protected combatDamage(first: boolean, anyFS: boolean) {
    // `src` is set on the hits that count as the creature having dealt combat damage; `by` is always the dealer.
    const hits: { kws: Set<string>; ctrl: number; to: Perm | number; n: number; src?: Perm; by: Perm }[] = [];
    const deals = (permanent: Perm) => this.dealsNow(permanent, first, anyFS);
    for (const attack of this.combat!.attackers) {
      const att = this.perm(attack.id);
      if (!att || !this.isCreature(att)) {
        continue;
      }
      const blockers = attack.blockers
        .map(id => this.perm(id))
        .filter((blocker): blocker is Perm => !!blocker && this.isCreature(blocker));
      const k = this.kws(att);
      // CR 506.4c: if the planeswalker it attacked is gone, an unblocked attacker deals no combat damage.
      const face: Perm | number | undefined = attack.target ? this.perm(attack.target) : 1 - att.ctrl;
      const hit = (n: number) => {
        if (face !== undefined) {
          hits.push({ kws: k, ctrl: att.ctrl, to: face, n, src: att, by: att });
        }
      };
      if (deals(att)) {
        let left = this.strike(att);
        if (first) {
          this.fsDealt.add(att.id);
        }
        if (!attack.blocked) {
          hit(left);
        } else if (this.assigned[att.id]) {
          const chosen = this.assigned[att.id];
          for (const blocker of blockers) {
            hits.push({ kws: k, ctrl: att.ctrl, to: blocker, n: chosen[blocker.id] ?? 0, by: att });
          }
          if (chosen.player) {
            hit(chosen.player);
          }
        } else {
          blockers.forEach((blocker, i) => {
            const lethal = k.has('deathtouch') ? 1 : Math.max(0, this.toughness(blocker) - blocker.damage);
            const n = i === blockers.length - 1 && !k.has('trample') ? left : Math.min(left, lethal);
            hits.push({ kws: k, ctrl: att.ctrl, to: blocker, n, by: att });
            left -= n;
          });
          if (left > 0 && k.has('trample')) {
            hit(left);
          }
        }
      }
      for (const blocker of blockers) {
        if (deals(blocker)) {
          hits.push({
            kws: this.kws(blocker),
            ctrl: blocker.ctrl,
            to: att,
            n: this.strike(blocker),
            src: blocker,
            by: blocker,
          });
          if (first) {
            this.fsDealt.add(blocker.id);
          }
        }
      }
    }
    this.assigned = {};
    this.combatBatch += 1;
    this.inCombatDamage = true;
    for (const hit of hits) {
      if (hit.src && hit.n > 0) {
        hit.src.used.dealt = 1;
      }
    }
    for (const hit of hits) {
      if (typeof hit.to !== 'number') {
        this.damagePerm(hit.to, hit.n, hit.kws, hit.ctrl, hit.by);
      } else {
        const dealt = this.damagePlayer(hit.to, hit.n, hit.kws, hit.ctrl, hit.by);
        if (dealt > 0 && hit.src) {
          this.turnLog.combatDamage.push({
            player: hit.to,
            perm: hit.src.id,
            card: hit.src.card,
            ctrl: hit.ctrl,
            types: this.kindsOf(hit.src),
            legendary: this.isLegendary(hit.src),
            n: dealt,
          });
        }
        if (dealt > 0) {
          this.emit('combatDamage', { perm: hit.src, player: hit.to, n: dealt }, hit.src);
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

  /**
   * Queues one decision per attacker that has two or more blockers, then the damage itself. With a single blocker
   * there is nothing to divide. ponytail: a trampler with one blocker assigns exactly lethal to it and the rest to the player.
   */
  protected dealCombat(first: boolean, anyFS: boolean) {
    const asks = this.combat!.attackers.map(attack => () => {
      const att = this.perm(attack.id);
      if (!att || !this.isCreature(att) || !this.dealsNow(att, first, anyFS)) {
        return;
      }
      const blockers = attack.blockers
        .map(id => this.perm(id))
        .filter((blocker): blocker is Perm => !!blocker && this.isCreature(blocker));
      const k = this.kws(att);
      const power = this.strike(att);
      const trample = k.has('trample');
      if (blockers.length < 2 || !power) {
        return;
      }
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
