/**
 * Moving things between zones, life and damage, the trigger queue, and asking a player to choose.
 *
 * @module
 */
import { type Boost, CARDS, type CardDef, def, type Hooks } from '../cards.ts';
import { GameState, type ManaPlan } from './gameState.ts';
import {
  type Burial,
  type Card,
  ENTER_EVENTS,
  type Extra,
  err,
  type Lki,
  type ManaSource,
  NO_COUNTERS,
  type Option,
  type Origin,
  type Pending,
  type Perm,
  type StackItem,
  type ZoneRecord,
} from './types.ts';
import { ZoneList } from './zoneList.ts';

/**
 * What deals damage: a permanent, the card a spell is, or a permanent as it last existed (see Zones.lki).
 */
export type Source = Perm | CardDef | Lki;
/**
 * Where a permanent that leaves the battlefield goes.
 */
export type Destination = 'graveyard' | 'hand' | 'exile' | 'top' | 'bottom';

/**
 * How a card or token enters the battlefield (see Zones.enterAll).
 */
export interface EnterOptions {
  tapped?: boolean;
  attachTo?: string;
  token?: boolean;
  counters?: Record<string, number>;
  as?: string;
  face?: string; // the face it enters showing, such as the back of a card that returns transformed
  cast?: Perm['cast'];
  note?: any; // a choice made as it enters, in place before anything sees it enter
  /**
   * The exceptions of "enter as a copy of ..., except ...": a name, base power and toughness, added types. They are
   * part of what it copies (CR 707.9b), so a copy of this permanent has them too.
   */
  except?: Partial<Boost>;
  /**
   * The permanent it enters as a copy of, in place of `as`: its copiable exceptions come too (CR 707.9b).
   */
  copyOf?: Perm;
  /**
   * What it also is for as long as it stays on the battlefield, which a copy of it does not copy: "it's a Skeleton
   * in addition to its other types". With `blank` it has no abilities from the moment it enters.
   */
  perma?: Partial<Boost>[];
  blank?: boolean;
  nonLegend?: boolean; // "except it isn't legendary", for a copy (CR 707.9b)
  /**
   * The spell it was as it resolved, for an "as this enters" question that asks what was paid for it.
   */
  item?: StackItem;
  /**
   * The "as this enters" questions answered so far: true for all of them (what an Aura enchants too), or the name
   * of the definition whose question was answered, so that entering as another card asks that card's (see settle()).
   */
  asked?: boolean | string;
  /**
   * What the caller does with the permanent once it and those entering with it have entered, which may be after a
   * question is answered.
   */
  afterEntering?: (permanent: Perm) => void;
}
export type EnterEntry = EnterOptions & { card: Card; ctrl: number };

export class Zones extends GameState {
  /**
   * The colours of the mana the last payment spent, one letter per mana ("C" for colourless), which a spell
   * keeps as `spent`, and what made each of those mana whose maker is known. A creature tapped for convoke is not
   * mana spent (CR 702.51a), and nor is mana that paid for a mana ability's own cost.
   */
  lastPaid: string[] = [];
  lastSources: ManaSource[] = [];

  /**
   * While a spell is being cast, every mana paid for it, its additional costs included (see cast()).
   */
  protected casting?: { spent: string[]; sources: ManaSource[] };

  protected pay(playerIndex: number, plan: ManaPlan) {
    const paidAs = (unit: ManaPlan[0]) =>
      unit.real && !unit.real.includes(unit.as!) ? (unit.real[0] ?? 'C') : (unit.as ?? unit.colors[0] ?? 'C');
    const mana = plan.filter(unit => !unit.convoke && !unit.improvise && !unit.delve);
    const spent = mana.filter(unit => !unit.nested);
    this.lastPaid = spent.map(paidAs);
    const seen = new Map<Perm, ManaSource>();
    this.lastSources = spent.flatMap(unit => {
      if (!unit.perm) {
        return unit.from ? [unit.from] : [];
      }
      if (!seen.has(unit.perm)) {
        seen.set(unit.perm, this.manaSource(unit.perm));
      }
      return [seen.get(unit.perm)!];
    });
    if (this.casting) {
      this.casting.spent.push(...this.lastPaid);
      this.casting.sources.push(...this.lastSources);
    }
    const { pool } = this.players[playerIndex];
    this.players[playerIndex].pool = pool.filter((_, i) => !plan.some(unit => unit.poolIdx === i));
    // What each permanent tapped for mana produced, one entry per mana, for the hooks that add more (CR 605.1b).
    const produced = new Map<Perm, string[][]>();
    for (const unit of mana) {
      if (unit.perm) {
        produced.set(unit.perm, [...(produced.get(unit.perm) ?? []), [paidAs(unit)]]);
      }
    }
    // A mana ability that adds more than the cost takes leaves the rest in its controller's pool, and one with a
    // life payment in its cost has it paid.
    const groups = new Set(plan.flatMap(unit => (unit.group ? [unit.group] : [])));
    for (const kin of groups) {
      if (kin.life) {
        this.payLife(playerIndex, kin.life);
      }
    }
    const done = new Set<Perm>();
    for (const unit of plan) {
      if (!unit.perm || done.has(unit.perm)) {
        continue;
      }
      done.add(unit.perm);
      if (unit.sac) {
        this.sacrifice(unit.perm);
      } else {
        this.tap(unit.perm, playerIndex);
      }
    }
    for (const kin of groups) {
      const left = kin.units.filter(unit => !plan.includes(unit));
      if (!left.length) {
        continue;
      }
      const shade = kin.oneColor ? plan.find(unit => unit.group === kin)?.as : undefined;
      const from = seen.get(left[0].perm!) ?? this.manaSource(left[0].perm!);
      const added = left.map(unit => {
        const colors = shade ? [shade] : [...unit.colors];
        this.poolRules.set(colors, { colors, only: unit.src?.only, rider: unit.src?.rider, from });
        return colors;
      });
      this.players[playerIndex].pool.push(...added);
      this.event(`${this.pname(playerIndex)} adds ${added.map(unit => `{${unit.join('/')}}`).join('')} to their pool.`);
    }
    for (const [permanent, made] of produced) {
      this.manaMade(playerIndex, permanent, made);
      // Paying with a permanent's mana is activating its mana ability (CR 605.3a), as by hand (see activate()).
      this.emit('activated', { player: playerIndex, name: this.defOf(permanent).name, perm: permanent, mana: true });
    }
    if (!mana.length) {
      return;
    }
    // ponytail: every mana paid counts as spent, including mana paid for a ward cost, which expend (CR 700.14)
    // leaves out. Count only spells and abilities if a card ever turns on the difference.
    const before = this.players[playerIndex].stats.manaSpent ?? 0;
    this.bump(playerIndex, 'manaSpent', mana.length);
    this.emit('manaSpent', { player: playerIndex, n: mana.length, before, total: before + mana.length, units: plan });
  }

  /**
   * Notes a card in exile as exiled with the permanent, and which object it is there: once it has left exile it is
   * another object, which the permanent no longer holds even if it is exiled again (CR 400.7).
   */
  hold(permanent: Perm, card: Card) {
    (permanent.held ??= []).push(card);
    const ref = this.ref(card);
    if (ref) {
      (permanent.heldAs ??= []).push(ref);
    }
  }

  /**
   * Whether the card is still the one the permanent exiled.
   */
  stillHeld(permanent: Perm, card: Card) {
    const refs = permanent.heldAs?.filter(ref => ref.card === card) ?? [];
    return this.players[card.owner].exile.includes(card) && (!refs.length || refs.some(ref => this.same(ref)));
  }

  /**
   * CR 701.21: a permanent's controller sacrifices it. `sacrificed` and `sacrificed:<type>` count them for the turn.
   * Returns whether it was.
   */
  sacrifice(permanent: Perm) {
    return this.sacrificeAll([permanent]).length > 0;
  }

  /**
   * Permanents one event sacrifices, whoever controls each, leave together (see leaveAll()); one that can't be
   * sacrificed stays. Returns those that were.
   */
  sacrificeAll(permanents: Perm[]) {
    for (const stays of permanents.filter(permanent => !this.canSacrifice(permanent))) {
      this.event(`${this.label(stays)} can't be sacrificed.`);
    }
    const going = permanents.filter(permanent => this.canSacrifice(permanent));
    this.leaveAll(going.map(perm => ({ perm, to: 'graveyard', sac: true })));
    return going;
  }

  /**
   * The player who is paying a cost that is not mana, while they are choosing how. A permanent of theirs that goes
   * to the graveyard meanwhile was sacrificed, which is how the cost closures written before sacrifice() existed
   * (they call leave() themselves) still raise the event.
   */
  costing?: number;

  /**
   * Pays a cost that is not mana, then carries on with `next`.
   */
  protected payExtra(extra: Extra, holder: any, playerIndex: number, paid: any, next: () => void) {
    this.costing = playerIndex;
    extra.pay(this, holder, playerIndex, paid, () => {
      this.costing = undefined;
      next();
    });
  }

  /**
   * Returns whether it untapped: a permanent with "can't become untapped" stays as it is, whatever untaps it.
   * CR 122.1d: a permanent with a stun counter that would become untapped loses a stun counter instead. Returns
   * whether it untapped.
   */
  untap(permanent: Perm) {
    if (!permanent.tapped || this.kws(permanent).has("can't become untapped")) {
      return false;
    }
    if (permanent.counters.stun > 0) {
      permanent.counters.stun -= 1;
      return false;
    }
    permanent.tapped = false;
    this.emit('untapped', { perm: permanent });
    return true;
  }

  /**
   * CR 605.1b: a permanent was tapped for mana. `produced` lists the mana it made, one list of colours per mana. The
   * `manaMade` hooks of permanents and rules add any mana that comes with it to its controller's pool, and the
   * `tappedForMana` event follows.
   */
  manaMade(playerIndex: number, permanent: Perm, produced: string[][]) {
    const event = { perm: permanent, player: playerIndex, produced };
    for (const source of [...this.holders('h:manaMade')]) {
      const more = this.defOf(source).h?.manaMade?.(this, source, event);
      if (more?.length) {
        this.players[playerIndex].pool.push(...more.map(unit => [...unit]));
        this.event(`${this.pname(playerIndex)} adds ${more.map(unit => `{${unit.join('/')}}`).join('')}.`);
      }
    }
    this.emit('tappedForMana', event);
  }

  /**
   * CR 701.39: an exerted permanent won't untap during its controller's next untap step.
   */
  exert(permanent: Perm) {
    permanent.exerted = true;
    this.event(`${this.label(permanent)} is exerted.`);
    this.emit('exerted', { perm: permanent, player: permanent.ctrl });
  }

  /**
   * CR 701.27: the permanent turns to its other face and stays the same permanent. Only a card with a face to turn
   * to transforms, so a copy of one does not. CR 701.28f: an ability of the permanent that is resolving transforms it
   * only if it has not transformed since the ability was put on the stack (`flips` counts them).
   */
  transform(permanent: Perm) {
    const { back } = def(permanent.card.name);
    if (!back || permanent.as || !this.here(permanent)) {
      return;
    }
    const item = this.resolving as StackItem | undefined;
    if (item?.source === permanent.id && item.flips !== undefined && item.flips !== (permanent.flips ?? 0)) {
      return;
    }
    const was = this.label(permanent);
    permanent.flips = (permanent.flips ?? 0) + 1;
    this.turnFace(permanent, permanent.face ? undefined : back);
    this.event(`${was} transforms into ${this.defOf(permanent).name}.`);
    this.defOf(permanent).h?.transforming?.(this, permanent);
    this.emit('transformed', { perm: permanent, player: permanent.ctrl });
  }

  /**
   * CR 701.3: an Aura, Equipment or Fortification on the battlefield becomes attached to a permanent. Everything that
   * attaches one comes here (an Aura that enters attached raises the same event; see enter()), and `attached`
   * { perm, to } follows. `quiet` leaves out the line in the log, for a caller that says it its own way.
   */
  attach(attachment: Perm, target: Perm, quiet = false) {
    attachment.attached = target.id;
    attachment.ts = this.stamp(); // CR 613.7: an Aura or Equipment is stamped anew as it becomes attached
    if (!quiet) {
      this.event(`${this.label(attachment)} is attached to ${this.label(target)}.`);
    }
    this.emit('attached', { perm: attachment, to: target });
  }

  /**
   * `n` in the event is how many times the permanent has become tapped this turn, this time included, and `by` the
   * player who tapped it: whose spell, ability or cost it was (the payer taps what pays a cost, an attacker's
   * controller taps it as it attacks). Without one it is the controller of what is resolving, else the permanent's.
   */
  tap(permanent: Perm, tapper: number = (this.resolving as StackItem | undefined)?.ctrl ?? permanent.ctrl) {
    if (!permanent.tapped) {
      permanent.tapped = true;
      const { tapped } = this.turnLog;
      tapped[permanent.id] = (tapped[permanent.id] ?? 0) + 1;
      this.tappedNow.push({ perm: permanent, by: tapper });
      this.emit('tapped', { perm: permanent, n: tapped[permanent.id], by: tapper });
    }
  }

  /**
   * Permanents that enter the battlefield, or become tapped, during one instruction do so at the same time, as damage
   * is dealt (see flushDamage()). Once the instruction is done, flushBatches() raises `enteredTogether` { perms,
   * batch } for what entered, `batch` being the number the turn's log gives each of them, and `tappedTogether`
   * { perms, by } for what each player tapped.
   * ponytail: a permanent that waits on a question as it enters ("as this enters, choose") joins the batch of the
   * instruction that answers it.
   */
  enterBatch = 0;
  protected enteredNow: Perm[] = [];
  protected tappedNow: { perm: Perm; by: number }[] = [];
  flushBatches() {
    if (this.enteredNow.length) {
      const perms = this.enteredNow.splice(0);
      const batch = this.enterBatch;
      this.enterBatch += 1;
      this.emit('enteredTogether', { perms, batch });
    }
    if (!this.tappedNow.length) {
      return;
    }
    const taps = this.tappedNow.splice(0);
    for (const tapper of new Set(taps.map(tap => tap.by))) {
      this.emit('tappedTogether', { perms: taps.filter(tap => tap.by === tapper).map(tap => tap.perm), by: tapper });
    }
  }

  /**
   * CR 121.2: each card is drawn one at a time, so the "if you would draw" replacements (CR 614.11) are asked of each
   * draw, before doubling, the order that serves the drawer. A draw they turn into nothing is skipped.
   * ponytail: a doubled draw is two draws that the replacements are not asked about again, except that one a
   * replacement would skip right then (a draw from an empty library, say) is skipped.
   */
  draw(playerIndex: number, n: number, quiet = false) {
    const player = this.players[playerIndex];
    const skips = () =>
      [...this.holders('h:draw')].some(source => this.defOf(source).h?.draw?.(this, source, playerIndex, 1) === 0);
    // The cards the player draws, as the log says it, which counts a draw from an empty library too.
    let count = 0;
    const one = () => {
      count += 1;
      const card = player.library.shift();
      if (!card) {
        player.drewEmpty = true;
        return;
      }
      player.hand.push(card);
      this.bump(playerIndex, 'drawn');
      // Cards drawn in a draw step, for "except the first one you draw in each of your draw steps".
      if (this.step === 'draw') {
        this.bump(playerIndex, 'drawnInDraw');
      }
      // `first` marks the first card the player has drawn this turn, which miracle asks about (CR 702.94a).
      if (!quiet) {
        this.emit('draw', { player: playerIndex, card, first: player.stats.drawn === 1 });
      }
    };
    for (let i = 0; i < n; i += 1) {
      let wanted = 1;
      if (!quiet) {
        for (const source of [...this.holders('h:draw')]) {
          wanted = this.defOf(source).h?.draw?.(this, source, playerIndex, wanted) ?? wanted;
        }
        wanted *= 2 ** this.has(playerIndex, 'drawDouble');
      }
      for (let k = 0; k < wanted; k += 1) {
        if (!player.library.length && (player.drewEmpty || (k > 0 && skips()))) {
          if (player.drewEmpty) {
            count += 1;
          }
          continue;
        }
        one();
      }
    }
    if (!quiet) {
      this.event(`${player.name} draws ${count} card${count === 1 ? '' : 's'}.`);
    }
  }

  /**
   * `paid` marks life paid as a cost, which a `lifeLoss` hook leaves alone (a payment is not "would lose life").
   */
  life(playerIndex: number, amount: number, paid = false) {
    let n = amount;
    if (n > 0) {
      if (this.flagged('noLifeGain').length || this.has(1 - playerIndex, 'oppNoLifeGain')) {
        return;
      }
      for (const source of this.holders('h:lifeGain')) {
        n = this.defOf(source).h?.lifeGain?.(this, source, playerIndex, n) ?? n;
      }
      if (n < 0) {
        return;
      }
    } else if (n < 0 && !paid) {
      for (const source of this.holders('h:lifeLoss')) {
        n = -(this.defOf(source).h?.lifeLoss?.(this, source, playerIndex, -n) ?? -n);
      }
      if (n > 0) {
        return;
      }
    }
    if (!n) {
      return;
    }
    this.players[playerIndex].life += n;
    this.event(
      `${this.pname(playerIndex)} ${n > 0 ? 'gains' : 'loses'} ${Math.abs(n)} life (now ${this.players[playerIndex].life}).`,
    );
    this.bump(playerIndex, n > 0 ? 'lifeGained' : 'lifeLost', Math.abs(n));
    if (n > 0) {
      this.bump(playerIndex, 'lifeGains'); // how many times, for "whenever you gain life for the first time each turn"
      this.emit('gainLife', { player: playerIndex, n });
    } else {
      this.emit('loseLife', { player: playerIndex, n: -n });
    }
  }

  /**
   * CR 119.4 and 118.3: a player pays life as a cost. A `payLife` hook may replace the payment with something else.
   */
  payLife(playerIndex: number, n: number) {
    if (n <= 0) {
      return;
    }
    for (const source of [...this.holders('h:payLife')]) {
      if (this.defOf(source).h?.payLife?.(this, source, playerIndex, n)) {
        return;
      }
    }
    this.life(playerIndex, -n, true);
  }

  /**
   * CR 701.17: the player mills n cards, or as many as the `mill` hooks say instead, and returns the cards milled.
   * Every card effect that mills should come here, so that the hooks see it. `counted` says millCount was asked already.
   */
  mill(playerIndex: number, n: number, counted = false): Card[] {
    const count = counted ? n : this.millCount(playerIndex, n);
    const milled = this.players[playerIndex].library.splice(0, Math.max(0, count));
    for (const card of milled) {
      this.bury(card, { from: 'library' });
    }
    this.bump(playerIndex, 'milled', milled.length);
    return milled;
  }

  millCount(playerIndex: number, n: number) {
    let count = n;
    for (const source of [...this.holders('h:mill')]) {
      count = this.defOf(source).h?.mill?.(this, source, playerIndex, count) ?? count;
    }
    return count;
  }

  /**
   * `playerCounters` hooks may change how many are put on the player (CR 614.1a); `byPlayer` is the player putting them.
   */
  poison(playerIndex: number, n: number, byPlayer?: number) {
    let count = n;
    for (const source of this.holders('h:playerCounters')) {
      count = this.defOf(source).h?.playerCounters?.(this, source, playerIndex, 'poison', count, byPlayer) ?? count;
    }
    if (count <= 0) {
      return;
    }
    const player = this.players[playerIndex];
    player.poison = (player.poison ?? 0) + count;
    this.event(`${player.name} gets ${count} poison counter(s) (now ${player.poison}).`);
    this.emit('poisoned', { player: playerIndex, n: count });
  }

  /**
   * Whatever `put` has enter the battlefield, one enter() at a time, enters at the same time once `put` is done, for an
   * effect that hands its cards over one by one (a search for two lands). Its enter() calls return nothing.
   */
  protected gathering?: EnterEntry[];
  together(put: () => void) {
    if (this.gathering) {
      put();
      return;
    }
    const entries: EnterEntry[] = [];
    this.gathering = entries;
    try {
      put();
    } finally {
      this.gathering = undefined;
    }
    this.enterAll(entries);
  }

  /**
   * Events raised while several permanents are being placed (see enterAll()).
   */
  protected heldEvents?: [on: string, event: any, extra?: Perm][];

  enter(card: Card, ctrl: number, given: EnterOptions = {}): Perm | undefined {
    return this.enterAll([{ card, ctrl, ...given }])[0];
  }

  /**
   * CR 603.6a and 614.12: cards and tokens that one event puts onto the battlefield enter it at the same time. Each
   * one's "as this enters" questions are asked first, in turn, each once the one before it has been answered (and
   * once any question already waiting has been); then every one of them is put onto the battlefield, taken from
   * wherever it is, and only after that does any of them raise `etb`, `etbUntapped`, `landfall`, `creatureEnters`
   * and `enters`, so each one's triggers see the others. Returns the permanents, in a list that fills up once the
   * last question is answered. An Aura with nothing to enchant does not enter (see settle()).
   * As it is put there none of them counts the others ("enters with a counter for each other creature you control",
   * "enters tapped unless you control two or more other lands"), whatever order they are given in: each is placed
   * beside the permanents already here alone.
   */
  enterAll(entries: EnterEntry[]): Perm[] {
    if (this.gathering) {
      this.gathering.push(...entries);
      return [];
    }
    const entered: Perm[] = [];
    const ready: EnterEntry[] = [];
    const settleFrom = (i: number) => {
      if (i < entries.length) {
        this.settle(entries[i], settled => {
          if (settled) {
            ready.push(settled);
          }
          settleFrom(i + 1);
        });
        return;
      }
      // What makes another permanent enter differently ("enters with an additional counter") is that of the
      // permanents already here, not of those entering beside it.
      const watchers = [...this.holders('h:enters')];
      const apart = ready.length > 1;
      const holding = apart && !this.heldEvents;
      if (holding) {
        this.heldEvents = [];
      }
      const placed = ready.map(entry => {
        const each = { entry, ...this.place(entry, watchers) };
        if (apart) {
          this.drop(each.permanent);
        }
        return each;
      });
      if (apart) {
        this.put(...placed.map(each => each.permanent));
      }
      for (const { entry, permanent } of placed) {
        this.turnLog.entered.push({
          player: permanent.ctrl,
          perm: permanent.id,
          card: permanent.card,
          types: this.kindsOf(permanent),
          token: permanent.token,
          batch: this.enterBatch,
          ...(entry.face && { face: entry.face }),
        });
        this.enteredNow.push(permanent);
      }
      // What was raised as they were placed (counters they enter with, a Saga's first chapter) is heard by all of them.
      if (holding) {
        const held = this.heldEvents!;
        this.heldEvents = undefined;
        for (const [on, event, extra] of held) {
          this.emit(on, event, extra);
        }
      }
      entered.push(...placed.map(each => each.permanent));
      for (const { entry, permanent, land } of placed) {
        const fires = [true, !permanent.tapped, land, this.isCreature(permanent), true];
        ENTER_EVENTS.forEach((on, k) => {
          if (fires[k]) {
            this.emit(on, { perm: permanent });
          }
        });
        const host = this.perm(entry.attachTo);
        if (host) {
          this.emit('attached', { perm: permanent, to: host });
        }
      }
      for (const { entry, permanent, cardDef } of placed) {
        for (const mechanic of this.mechanics) {
          mechanic.entered?.(this, permanent, cardDef);
        }
        entry.afterEntering?.(permanent);
      }
    };
    settleFrom(0);
    return entered;
  }

  /**
   * The definition a card enters the battlefield as: the face it shows, or what it enters as a copy of.
   */
  protected enteringName({ card, face, as, copyOf }: EnterEntry) {
    return face ?? (copyOf ? (copyOf.face ?? copyOf.as ?? copyOf.card.name) : as) ?? card.name;
  }

  /**
   * Asks what is asked of a permanent as it enters (CR 614.12) and calls `done` with the entry as the answers leave
   * it, or with nothing when it does not enter. Its definition's own question comes first, riot's in place of one;
   * an answer that has it enter as another card (a clone's) asks that card's question in turn (CR 707.2). Then an
   * Aura that is neither cast nor attached by the effect asks its controller what it enchants, and with nothing it
   * could enchant it stays where it is (CR 303.4f) and a token Aura is not created. Each question waits for one that
   * is already waiting.
   */
  protected settle(entry: EnterEntry, done: (settled?: EnterEntry) => void) {
    const { card, ctrl, item } = entry;
    const name = this.enteringName(entry);
    const cardDef = def(name);
    const asking = (ask: () => void) => {
      if (this.pending) {
        this.queue.unshift(ask);
      } else {
        ask();
      }
    };
    const own =
      entry.asked === true || entry.asked === name ? undefined : (cardDef.h?.asEnters ?? this.riot(cardDef, ctrl));
    if (own) {
      const answer = (more: any = {}) => {
        // The answer's options join the caller's: the caller's win, though either can tap it, and the counters, the
        // lasting boosts and what is done once it has entered of both are added together. But an answer that has it
        // enter as a copy replaces the copy it would have entered as, exceptions and all: this is the question of
        // the card that one copies, whose own copy effect applies after it (CR 707.2).
        const merged: any = { ...more };
        const copying = more.as !== undefined || more.copyOf !== undefined;
        const replaced = copying ? ['as', 'copyOf', 'except', 'nonLegend'] : [];
        for (const [key, value] of Object.entries(entry)) {
          if (value !== undefined && !replaced.includes(key)) {
            merged[key] = value;
          }
        }
        const counters: Record<string, number> = { ...more.counters };
        for (const [k, n] of Object.entries(entry.counters ?? {})) {
          counters[k] = (counters[k] ?? 0) + n;
        }
        const perma = [...(more.perma ?? []), ...(entry.perma ?? [])];
        const answered = { ...merged, counters, tapped: !!(entry.tapped || more.tapped), asked: name };
        answered.perma = perma.length ? perma : undefined;
        if (more.afterEntering && entry.afterEntering) {
          answered.afterEntering = (permanent: Perm) => {
            more.afterEntering(permanent);
            entry.afterEntering!(permanent);
          };
        }
        // The permanent, for a hook that wants it, once it has entered; those entering with it may still be asking.
        let entered: Perm | undefined;
        this.settle(answered, settled => {
          done(settled);
          entered = settled && this.battlefield.find(permanent => permanent.card.id === card.id);
        });
        return entered;
      };
      const info = { item, x: item?.x, spent: item?.spent, from: entry.cast?.from ?? this.cameFrom(card) };
      asking(() => own(this, ctrl, answer, info));
      return;
    }
    if (!cardDef.enchant || entry.attachTo || entry.cast || entry.asked === true) {
      done(entry);
      return;
    }
    const hosts = this.battlefield.filter(
      permanent =>
        this.matches(cardDef.enchant, permanent, ctrl) &&
        !this.guards(this.kws(permanent), 'protection from ', cardDef),
    );
    if (!hosts.length) {
      // A card the caller has taken out of its zone goes back where it was (CR 303.4f), or, when nothing says where
      // that is, to its owner's graveyard.
      // ponytail: a face-down exiled card that goes back is face up; keep its `hidden` entry if one ever matters.
      if (!entry.token && !this.whereIs(card)) {
        ZoneList.restore(card);
      }
      const zone = entry.token ? undefined : this.whereIs(card)?.name;
      const lost = !entry.token && !zone;
      // A card that stays in a hand or library is not named, since both players read the log.
      if (zone !== 'hand' && zone !== 'library') {
        let outcome = lost ? 'is put into the graveyard' : 'stays where it is';
        if (entry.token) {
          outcome = 'is not created';
        }
        this.event(`${name} has nothing it could enchant and ${outcome}.`);
      }
      if (lost) {
        this.bury(card);
      }
      done();
      return;
    }
    asking(() =>
      this.choose(
        ctrl,
        `Choose what ${name} enchants as it enters the battlefield.`,
        hosts.map(permanent => ({ id: permanent.id, label: this.label(permanent) })),
        1,
        1,
        ([id]) => done({ ...entry, attachTo: id }),
      ),
    );
  }

  /**
   * Puts the permanent of a settled entry onto the battlefield, with what it enters with, before any of those
   * entering with it raises an event (see enterAll()). `watchers` are the permanents with an `enters` hook.
   */
  protected place(options: EnterEntry, watchers: Perm[]) {
    const { card, ctrl, copyOf } = options;
    const from = options.cast ? 'stack' : !options.token && this.cameFrom(card);
    this.take(card);
    const copied = copyOf ? (copyOf.face ?? copyOf.as ?? copyOf.card.name) : options.as;
    const cardDef = def(options.face ?? copied ?? card.name);
    const land = cardDef.types.includes('land');
    const permanent: Perm = {
      id: this.newId('p'),
      card,
      ctrl,
      tapped:
        !(land && this.has(ctrl, 'landsUntapped')) &&
        !!(
          options.tapped ||
          cardDef.entersTapped ||
          this.lands(ctrl).length < (cardDef.tappedUnlessLands ?? 0) ||
          (cardDef.tappedUnless &&
            !this.battlefield.some(x => x.ctrl === ctrl && this.hasType(x, cardDef.tappedUnless!))) ||
          (cardDef.untappedTurns !== undefined &&
            !(this.active === ctrl && (this.players[ctrl].turns ?? 0) <= cardDef.untappedTurns))
        ),
      sick: true,
      damage: 0,
      dt: false,
      counters: {},
      mods: [],
      attached: options.attachTo,
      token: !!options.token,
      used: { entered: this.turn },
      as: copied,
      cast: options.cast,
    };
    if (options.face) {
      permanent.face = options.face;
    }
    if (options.note !== undefined) {
      permanent.note = options.note;
    }
    if (options.nonLegend || copyOf?.nonLegend) {
      permanent.nonLegend = true;
    }
    if (from) {
      permanent.from = from;
    }
    const copiable = (copyOf?.perma ?? []).filter(boost => boost.copiable).map(boost => ({ ...boost }));
    if (options.except) {
      copiable.push({ p: 0, t: 0, kws: [], ...options.except, copiable: true });
    }
    if (copiable.length) {
      permanent.perma = copiable;
    }
    if (options.perma) {
      permanent.perma = [
        ...(permanent.perma ?? []),
        ...options.perma.map(boost => ({ p: 0, t: 0, kws: [], ...boost })),
      ];
    }
    // The loss comes first, so what the same effect gives it ("and has haste") is given after it.
    if (options.blank) {
      permanent.perma = [{ p: 0, t: 0, kws: [], blank: true }, ...(permanent.perma ?? [])];
    }
    this.put(permanent);
    this.event(`${this.label(permanent)} enters the battlefield under ${this.pname(ctrl)}'s control.`);
    for (const [k, n] of Object.entries(options.counters ?? {})) {
      this.putCounters(permanent, k, n);
    }
    if (cardDef.loyalty) {
      this.putCounters(permanent, 'loyalty', cardDef.loyalty);
    }
    for (const mechanic of this.mechanics) {
      mechanic.entering?.(this, permanent, cardDef);
    }
    for (const source of watchers) {
      this.defOf(source).h?.enters?.(this, source, permanent);
    }
    (options.blank ? this.defOf(permanent) : cardDef).h?.entering?.(this, permanent);
    if (cardDef.subtypes.includes('Equipment') || cardDef.subtypes.includes('Spacecraft')) {
      this.bump(ctrl, 'gear');
    }
    return { permanent, cardDef, land };
  }

  /**
   * CR 702.136: riot, the card's own (its "riot" flag) or given by a permanent's `riot` hook. It is an "as this
   * enters" choice: a +1/+1 counter, or haste for as long as it stays.
   */
  protected riot(cardDef: CardDef, ctrl: number): Hooks['asEnters'] {
    const has =
      cardDef.flags?.includes('riot') ||
      [...this.holders('h:riot')].some(source => this.defOf(source).h?.riot?.(this, source, cardDef, ctrl));
    if (!has) {
      return undefined;
    }
    return (game, who, enter) =>
      game.choose(
        who,
        `Riot: ${cardDef.name} enters with your choice of a +1/+1 counter or haste.`,
        [
          { id: 'counter', label: 'A +1/+1 counter' },
          { id: 'haste', label: 'Haste' },
        ],
        1,
        1,
        ([id]: string[]) =>
          enter(id === 'counter' ? { counters: { '+1/+1': 1 } } : { perma: [{ p: 0, t: 0, kws: ['haste'] }] }),
      );
  }

  /**
   * Removes a card from whichever hand, graveyard, exile or library holds it.
   */
  take(card: Card): Card | undefined {
    this.hidden.delete(card);
    this.gyAbs.delete(card.id);
    for (const player of this.players) {
      for (const zone of [player.hand, player.graveyard, player.exile, player.library]) {
        const i = zone.indexOf(card);
        if (i >= 0) {
          return zone.splice(i, 1)[0];
        }
      }
    }
    return undefined;
  }

  lands(ctrl: number) {
    return this.battlefield.filter(permanent => permanent.ctrl === ctrl && this.hasType(permanent, 'land'));
  }

  /**
   * A permanent arriving from somewhere its controller chose to put it: asks any "as this enters" question first.
   * `tapped` says it enters tapped whatever the answer, as a land played with a permission that says so does.
   */
  protected arrive(card: Card, ctrl: number, tapped = false) {
    // A land with a choice to make as it enters (a colour, a creature type) makes it as it is played.
    if (def(card.name).h?.asEnters) {
      this.enter(card, ctrl, { tapped });
      return;
    }
    const n = def(card.name).payOrTapped;
    if (tapped || !n || this.players[ctrl].life < n) {
      this.enter(card, ctrl, { tapped: tapped || !!n });
      return;
    }
    this.choose(
      ctrl,
      `${card.name}: pay ${n} life to have it enter untapped? Otherwise it enters tapped.`,
      [
        { id: 'pay', label: `Pay ${n} life` },
        { id: 'tapped', label: 'It enters tapped' },
      ],
      1,
      1,
      ([id]) => {
        if (id === 'pay') {
          this.payLife(ctrl, n);
        }
        this.enter(card, ctrl, { tapped: id !== 'pay' });
      },
    );
  }

  /**
   * Every counter goes through here, so effects that change how many are put have one place to act.
   * `cost` marks counters put there to pay a cost, such as a loyalty ability's.
   * `by` is the player putting them there, which is the permanent's controller unless the caller says otherwise.
   */
  putCounters(permanent: Perm, kind: string, n: number, cost = false, byPlayer = permanent.ctrl) {
    if (n <= 0 || !this.canHaveCounters(permanent, kind)) {
      return;
    }
    let count = n;
    for (const source of [...this.holders('h:counters')]) {
      count = this.defOf(source).h?.counters?.(this, source, permanent, kind, count, cost, byPlayer) ?? count;
    }
    // "If counters would be put on a permanent you control", by anyone.
    count += this.players[permanent.ctrl].stats.extraCounters ?? 0;
    // "If you would put +1/+1 counters on a creature you control, put that many plus one instead", this turn.
    if (kind === '+1/+1' && byPlayer === permanent.ctrl && this.isCreature(permanent)) {
      count += this.players[permanent.ctrl].stats.extraPlusOne ?? 0;
    }
    if (count > 0 && !((permanent.counters[kind] ?? 0) > 0)) {
      (permanent.counterTs ??= {})[kind] = this.stamp();
    }
    permanent.counters[kind] = (permanent.counters[kind] ?? 0) + count;
    if (count > 0) {
      this.turnLog.counters.push({
        perm: permanent.id,
        kind,
        n: count,
        by: byPlayer,
        creature: this.isCreature(permanent),
      });
    }
    this.emit('countersPut', { perm: permanent, kind, n: count, by: byPlayer });
    if (kind === 'lore') {
      this.event(`${this.label(permanent)} has ${permanent.counters.lore} lore counter(s).`);
      this.emit('chapter', { perm: permanent, n: permanent.counters.lore });
    }
  }

  // ponytail: every kind of counter is refused alike, as the one card that says so needs; give the keyword a kind
  // if "can't have -1/-1 counters put on it" ever appears.
  canHaveCounters(permanent: Perm, _kind: string) {
    return !this.kws(permanent).has(NO_COUNTERS);
  }

  /**
   * An ability that goes straight onto the stack with a hand-written effect.
   */
  protected stackFn(ctrl: number, name: string, text: string, fn: () => void, source?: string) {
    this.stack.push({
      id: this.newId('s'),
      ctrl,
      name,
      kind: 'ability',
      mode: { text, targets: [], effects: [{ op: 'fn', fn }] },
      targets: [],
      source,
      text,
    });
    this.event(`${name} goes on the stack: ${text}`);
    this.passes = 0;
    this.prio = this.active;
  }

  /**
   * The cards of permanents that left for a graveyard or exile since the engine last looked at the zones: where to,
   * and what the permanent was as it last existed (its controller, card types and subtypes, and creature-ness).
   */
  protected leftField = new Map<Card, { to: Origin; ctrl: number; types: string[]; creature: boolean }>();
  /**
   * Tokens that left the battlefield for a graveyard or exile since that look, which gyWatch records with the cards.
   */
  protected leftTokens: ZoneRecord[] = [];

  /**
   * What each player's graveyard and exile held at the engine's last look between steps, each card under its id and
   * zone-change stamp, so a card that left and came back since is seen to have done both; and where their other
   * cards were then, so that a card that has moved since can say where it came from.
   */
  protected gySeen: Map<string, Card>[] = [new Map(), new Map()];
  protected exSeen: Map<string, Card>[] = [new Map(), new Map()];
  protected zoneSeen: { hand: Card[]; library: Card[]; stack: Card[] }[] = [];

  /**
   * Where a card was at that last look: the stack or one of its owner's zones.
   */
  protected seenIn(card: Card): Origin | undefined {
    const seen = this.zoneSeen[card.owner];
    if (!seen) {
      return undefined;
    }
    if (seen.stack.includes(card)) {
      return 'stack';
    }
    if (seen.library.includes(card)) {
      return 'library';
    }
    if (seen.hand.includes(card)) {
      return 'hand';
    }
    if ([...this.gySeen[card.owner].values()].includes(card)) {
      return 'graveyard';
    }
    return [...this.exSeen[card.owner].values()].includes(card) ? 'exile' : undefined;
  }

  /**
   * The zone a card that is entering the battlefield comes from: where it is, where it went when it last left the
   * battlefield, or where it was at the last look.
   */
  protected cameFrom(card: Card): Origin | undefined {
    return this.whereIs(card)?.name ?? this.leftField.get(card)?.to ?? this.seenIn(card);
  }

  leave(permanent: Perm, destination: Destination) {
    this.leaveAll([{ perm: permanent, to: destination }]);
  }

  /**
   * The permanents leaving the battlefield together while leaveAll() carries out what follows, and the battlefield
   * as it was just before they went, which is the order they hear in.
   */
  protected leaving: Perm[] = [];
  protected fieldBefore: Perm[] = [];

  /**
   * CR 603.10a and 704.3: permanents that leave the battlefield at the same time (everything one check of the
   * state-based actions removes, or what one effect destroys) are each looked at as they last existed before any of
   * them goes: their keywords, power and toughness, and what replaces their going. Then they leave together, and as
   * each one's events follow, the others are still heard from (the triggers that look back, and their `trigX`), so
   * a creature that dies beside the source of its persist, deathtouch or anthem still had it. The `leaves`, `dies`,
   * `otherCreatureDies` and `creatureDies` events carry `lki`, the permanent as it last existed (see lki()), and
   * `creaturesDied` { perms, lkis } follows once for the creatures among them that died.
   * A move with `sac` is a sacrifice by its controller (see sacrificeAll()), as is one to the graveyard while its
   * controller is `costing`.
   */
  leaveAll(moves: { perm: Perm; to: Destination; sac?: boolean }[]) {
    const plans = moves.map(({ perm: permanent, to: destination, sac }) => {
      const wasCreature = this.isCreature(permanent);
      const sacrificed = destination === 'graveyard' && (!!sac || this.costing === permanent.ctrl);
      const kinds = sacrificed ? new Set([...this.defOf(permanent).types, ...this.subtypes(permanent)]) : [];
      const lastKinds = this.kindsOf(permanent);
      // What it was as it last existed here, for the abilities of it that are still to resolve (see lki()).
      const lki: Lki = {
        lki: true,
        id: permanent.id,
        card: permanent.card,
        def: this.defOf(permanent),
        types: lastKinds,
        colors: this.colorsOf(permanent),
        kws: this.kws(permanent),
        ctrl: permanent.ctrl,
        creature: wasCreature,
        power: this.power(permanent),
        toughness: this.toughness(permanent),
        token: permanent.token,
        attached: permanent.attached,
        counters: { ...permanent.counters },
        attachments: this.battlefield.filter(each => each.attached === permanent.id).map(each => each.id),
      };
      this.departed.set(permanent.id, lki);
      // A finality counter, or "if it would die this turn, exile it instead".
      const exiledInstead =
        destination === 'graveyard' &&
        (permanent.counters.finality || this.own(permanent).some(boost => boost.kws.includes('exile instead')));
      const burial: Burial = { from: 'battlefield', ctrl: permanent.ctrl, after: [] };
      const swap =
        destination === 'graveyard' && !exiledInstead ? this.instead(permanent.card, permanent, burial) : undefined;
      let to: Destination = exiledInstead ? 'exile' : destination;
      if (swap) {
        to = swap === 'exile' ? 'exile' : 'bottom';
      }
      // CR 702.79: persist, as the permanent last existed on the battlefield.
      const persists =
        to === 'graveyard' && !permanent.token && !(permanent.counters['-1/-1'] > 0) && lki.kws.has('persist');
      return { permanent, wasCreature, sacrificed, kinds, lastKinds, lki, burial, swap, to, persists };
    });
    const outer = { leaving: this.leaving, fieldBefore: this.fieldBefore };
    this.fieldBefore = this.battlefield;
    this.drop(...plans.map(plan => plan.permanent));
    this.leaving = plans.map(plan => plan.permanent);
    try {
      for (const plan of plans) {
        this.left(plan);
      }
      const died = plans.filter(plan => plan.wasCreature && plan.to === 'graveyard');
      if (died.length) {
        this.emit('creaturesDied', { perms: died.map(plan => plan.permanent), lkis: died.map(plan => plan.lki) });
      }
    } finally {
      this.leaving = outer.leaving;
      this.fieldBefore = outer.fieldBefore;
    }
  }

  /**
   * The rest of a permanent's leaving the battlefield, once it and those leaving with it have gone (see leaveAll()).
   */
  protected left({
    permanent,
    wasCreature,
    sacrificed,
    kinds,
    lastKinds,
    lki,
    burial,
    swap,
    to,
    persists,
  }: {
    permanent: Perm;
    wasCreature: boolean;
    sacrificed: boolean;
    kinds: Iterable<string>;
    lastKinds: string[];
    lki: Lki;
    burial: Burial;
    swap?: string;
    to: Destination;
    persists: boolean;
  }) {
    let outcome = `is put on the ${to} of its owner's library`;
    if (to === 'graveyard') {
      outcome = wasCreature ? 'dies' : 'is put into the graveyard';
    } else if (to === 'hand') {
      outcome = "returns to its owner's hand";
    } else if (to === 'exile') {
      outcome = 'is exiled';
    }
    this.event(`${this.label(permanent)} ${outcome}.`);
    const owner = this.players[permanent.card.owner];
    if (!permanent.token) {
      if (to === 'top') {
        owner.library.unshift(permanent.card);
      } else if (to === 'bottom') {
        owner.library.push(permanent.card);
      } else {
        owner[to].push(permanent.card);
      }
      if (swap === 'shuffle') {
        this.shuffle(owner.library);
      }
      if (to === 'graveyard' || to === 'exile') {
        this.leftField.set(permanent.card, { to, ctrl: permanent.ctrl, types: lastKinds, creature: wasCreature });
      }
      for (const then of burial.after!) {
        then(permanent.card);
      }
      // CR 712.4c: the cards of a melded permanent all go where it goes, each to its owner's zone.
      // ponytail: they are not asked about replacements of their own, nor ordered on a library; the first card is.
      for (const other of permanent.melded ?? []) {
        const theirs = this.players[other.owner];
        if (to === 'top') {
          theirs.library.unshift(other);
        } else if (to === 'bottom') {
          theirs.library.push(other);
        } else {
          theirs[to].push(other);
        }
        if (to === 'graveyard' || to === 'exile') {
          this.leftField.set(other, { to, ctrl: permanent.ctrl, types: lastKinds, creature: wasCreature });
        }
      }
    } else if (to === 'graveyard' || to === 'exile') {
      // CR 111.7: a token goes to the zone and ceases to exist there; the turn still records that it went.
      this.leftTokens.push({
        player: permanent.card.owner,
        card: permanent.card,
        types: lastKinds,
        from: 'battlefield',
        ctrl: permanent.ctrl,
        creature: wasCreature,
        token: true,
        perm: permanent.id,
        zone: to,
      });
    }
    // The object its card became where it went (see CardRef), for "return that card"; a token has none.
    const ref = permanent.token ? undefined : this.ref(permanent.card);
    if (to === 'hand') {
      this.bump(permanent.card.owner, 'bounced');
    }
    // Creatures that left the battlefield under each player's control this turn, and those that died, in all and by
    // each card type and subtype they had: `creaturesLeft`, `left:<type>`, `diedOwn` and `died:<type>`.
    if (wasCreature) {
      this.bump(permanent.ctrl, 'creaturesLeft');
      for (const kind of lastKinds) {
        this.bump(permanent.ctrl, `left:${kind}`);
        if (to === 'graveyard') {
          this.bump(permanent.ctrl, `died:${kind}`);
        }
      }
    }
    for (const apply of permanent.onLeave ?? []) {
      apply();
    }
    this.emit('leaves', { perm: permanent, to, ref, lki }, permanent);
    if (wasCreature && to === 'graveyard') {
      this.bump(0, 'died');
      this.bump(1, 'died');
      this.bump(permanent.ctrl, 'diedOwn');
      for (const on of ['dies', 'otherCreatureDies', 'creatureDies']) {
        this.emit(on, { perm: permanent, ref, lki }, permanent);
      }
    }
    if (persists) {
      const { card } = permanent;
      this.stackFnLater(
        permanent.ctrl,
        this.nameOf(permanent),
        'Persist returns the card to the battlefield with a -1/-1 counter.',
        () => {
          if (!this.same(ref)) {
            return;
          }
          const { graveyard } = this.players[card.owner];
          graveyard.splice(graveyard.indexOf(card), 1);
          this.enter(card, card.owner, { counters: { '-1/-1': 1 } });
        },
        '',
        permanent,
      );
    }
    if (sacrificed) {
      this.bump(permanent.ctrl, 'sacrificed');
      for (const kind of kinds) {
        this.bump(permanent.ctrl, `sacrificed:${kind}`);
      }
      // `types` holds its card types and subtypes as it last existed on the battlefield.
      this.emit('sacrificed', { perm: permanent, player: permanent.ctrl, types: [...kinds] }, permanent);
    }
  }

  /**
   * CR 614: where a card that would be put into a graveyard goes instead, when the card or a permanent says so.
   */
  protected instead(card: Card, permanent?: Perm, burial: Burial = {}): 'exile' | 'shuffle' | 'bottom' | undefined {
    const own = (permanent ? this.defOf(permanent) : def(card.name)).gyInstead;
    if (own) {
      return own;
    }
    for (const source of this.holders('h:graveyard')) {
      const to = this.defOf(source).h?.graveyard?.(this, source, card, permanent, burial);
      if (to) {
        return to;
      }
    }
    return undefined;
  }

  /**
   * Puts a card that is in no zone into its owner's graveyard, or where a replacement effect sends it instead. This
   * is the only way into a graveyard but a permanent's leave(): every effect that puts a card there comes here, so
   * that the replacements see it. `burial` says where it comes from and who controlled it, as far as the caller knows.
   */
  bury(card: Card, burial: Burial = {}) {
    const owner = this.players[card.owner];
    const told = { ...burial, after: [...(burial.after ?? [])] };
    const swap = this.instead(card, undefined, told);
    if (!swap) {
      owner.graveyard.push(card);
    } else if (swap === 'exile') {
      owner.exile.push(card);
    } else {
      owner.library.push(card);
      if (swap === 'shuffle') {
        this.shuffle(owner.library);
      }
    }
    for (const then of told.after) {
      then(card);
    }
    if (swap) {
      let outcome = "shuffled into its owner's library";
      if (swap === 'exile') {
        outcome = 'exiled';
      } else if (swap === 'bottom') {
        outcome = "put on the bottom of its owner's library";
      }
      this.event(`${card.name} is ${outcome} instead.`);
    }
  }

  /**
   * CR 701.8: destruction, which indestructible and a few replacement effects stop.
   */
  destroy(permanent: Perm) {
    this.destroyAll([permanent]);
  }

  /**
   * Permanents one event destroys are destroyed at the same time ("destroy all creatures"; see leaveAll()).
   */
  destroyAll(permanents: Perm[]) {
    this.leaveAll(permanents.filter(permanent => this.destroyed(permanent)).map(perm => ({ perm, to: 'graveyard' })));
  }

  /**
   * Whether the permanent is destroyed, once indestructible and the replacements of destruction have had their say.
   */
  protected destroyed(permanent: Perm) {
    if (!this.hasType(permanent, 'permanent')) {
      return false; // an emblem is not a permanent (CR 114.5)
    }
    if (this.kws(permanent).has('indestructible')) {
      return false;
    }
    if (this.shielded(permanent, 'destroyed')) {
      return false;
    }
    if (
      (permanent.counters['+1/+1'] ?? 0) > 0 &&
      this.isCreature(permanent) &&
      this.flagged('shieldCounters').some(source => source !== permanent && source.ctrl === permanent.ctrl)
    ) {
      delete permanent.counters['+1/+1'];
      permanent.damage = 0;
      permanent.dt = false;
      this.event(`${this.label(permanent)} loses its +1/+1 counters instead of being destroyed.`);
      return false;
    }
    return true;
  }

  /**
   * CR 122.1c: a permanent with a shield counter that would be dealt damage or destroyed loses a shield counter
   * instead. Returns whether it did.
   */
  protected shielded(permanent: Perm, what: string) {
    if (!(permanent.counters.shield > 0)) {
      return false;
    }
    permanent.counters.shield -= 1;
    this.event(`${this.label(permanent)} loses a shield counter instead of being ${what}.`);
    return true;
  }

  /**
   * Whether the source of a damage event (see hit()) was a creature, as it last existed if it has left.
   */
  byCreature(event: { src?: Perm; lki?: Lki }) {
    return event.src ? this.isCreature(event.src) : !!event.lki?.creature;
  }

  /**
   * CR 614 to 616: what a source's damage becomes once prevention and replacement effects have had their say.
   * Each `damage` hook applies once to the event, in battlefield order; one that returns { redirect } sends the
   * damage to that permanent or player instead (CR 614.9), and the hooks not yet applied are asked about it there.
   * ponytail: CR 616.1 lets the affected player (or the affected permanent's controller) choose the order of the
   * replacements. Damage is dealt in the middle of an effect whose caller reads the amount dealt, so there is no
   * point at which to ask; the engine takes battlefield order. Ask once damage can wait for a decision.
   */
  protected hit(n: number, srcCtrl: number, to: Perm | number, src: Source | undefined) {
    const lki = src && 'lki' in src ? src : undefined;
    const from = src && !lki && 'ctrl' in src ? (src as Perm) : undefined;
    let card = src as CardDef | undefined;
    if (from) {
      card = this.defOf(from);
    } else if (lki) {
      card = lki.def;
    }
    const perm = typeof to === 'number' ? undefined : to;
    const combat = this.inCombatDamage;
    // `batch` is the same for damage dealt at the same time, which is all the combat damage of one damage step;
    // `damageBatch` is the same for all damage dealt at the same time, combat or not (see flushDamage()). `lki` is
    // the source as it last existed when it has left the battlefield, and `srcId` the id of the permanent either way.
    // `unpreventable` says that something has ruled out preventing it, for a hook that prevents damage to ask.
    const event: any = {
      src: from,
      ...(lki && { lki }),
      srcId: from?.id ?? lki?.id,
      by: card,
      ctrl: srcCtrl,
      perm,
      player: perm ? undefined : (to as number),
      n,
      combat,
      batch: combat ? this.combatBatch : undefined,
      damageBatch: this.damageBatch,
      unpreventable: !this.preventable(combat),
    };
    const applied = new Set<Perm>();
    for (let again = true; again; ) {
      again = false;
      for (const source of [...this.holders('h:damage')]) {
        if (applied.has(source)) {
          continue;
        }
        const result = this.defOf(source).h?.damage?.(this, source, event);
        // A hook that leaves the event as it was has not applied, so it is asked again after a redirect.
        if (result === undefined || result === event.n) {
          continue;
        }
        applied.add(source);
        if (typeof result === 'number') {
          event.n = result;
        } else if (result?.redirect !== undefined) {
          // CR 614.9: the damage is dealt to the new recipient, and the rest of the replacements are asked anew.
          const onto = result.redirect;
          event.perm = typeof onto === 'number' ? undefined : onto;
          event.player = typeof onto === 'number' ? onto : undefined;
          if (result.n !== undefined) {
            event.n = result.n;
          }
          again = true;
          break;
        } else if (result?.n !== undefined) {
          event.n = result.n;
        }
      }
    }
    const target: Perm | undefined = event.perm;
    const kws = target && this.kws(target);
    const stopped =
      (kws &&
        (kws.has('prevent all damage') ||
          (combat && kws.has('prevent combat damage')) ||
          this.guards(kws, 'protection from ', from ?? card, srcCtrl))) ||
      (combat && from && this.kws(from).has('deals no combat damage'));
    if (stopped && !event.unpreventable) {
      event.n = 0;
    }
    if (target && event.n > 0 && this.shielded(target, 'dealt damage')) {
      event.n = 0;
    }
    return event;
  }

  /**
   * Counts the combat damage steps, so that damage dealt in one of them shares a `batch`.
   */
  combatBatch = 0;

  /**
   * Damage dealt at the same time (CR 120.3): every damage event one instruction deals, which is everything the engine
   * does between two steps of its queue (see Turns.advance), carries the same `damageBatch`. As each batch ends,
   * flushDamage() emits a "damageDealt" event for each source that dealt damage in it, with `n` its total and
   * `excess` the excess damage it dealt to creatures and planeswalkers (CR 120.4a), `hits` the damage events
   * themselves and `combat` whether it was combat damage.
   */
  damageBatch = 0;
  protected dealtNow: any[] = [];
  flushDamage() {
    if (!this.dealtNow.length) {
      return;
    }
    const hits = this.dealtNow.splice(0);
    this.damageBatch += 1;
    const bySource = new Map<string, any[]>();
    hits.forEach((event, i) => {
      const key = event.srcId ?? event.by?.name ?? `?${i}`;
      bySource.set(key, [...(bySource.get(key) ?? []), event]);
    });
    for (const events of bySource.values()) {
      const [first] = events;
      this.emit(
        'damageDealt',
        {
          src: first.src,
          lki: first.lki,
          srcId: first.srcId,
          by: first.by,
          ctrl: first.ctrl,
          n: events.reduce((total, event) => total + event.dealt, 0),
          excess: events.reduce((total, event) => total + event.excess, 0),
          hits: events,
          combat: first.combat,
          damageBatch: first.damageBatch,
        },
        first.src,
      );
    }
  }

  /**
   * CR 615.12: whether damage can be prevented. "Damage can't be prevented" is the flag `noPrevent`, the same for
   * combat damage alone `noPreventCombat`, and "damage can't be prevented this turn" a player's `noPrevent` stat.
   */
  preventable(combat: boolean) {
    return (
      !this.flagged('noPrevent').length &&
      !(combat && this.flagged('noPreventCombat').length) &&
      !this.players.some(player => player.stats.noPrevent)
    );
  }

  /**
   * `src` is the permanent dealing the damage, the card of the spell that is, or a permanent's last known information
   * once it has left the battlefield (see dealer()); it is undefined only when nothing deals the damage. Every damage
   * passes one, so that the hooks and the turn's log can tell what dealt it. Returns the damage dealt.
   */
  protected damagePerm(permanent: Perm, n: number, srcKws: Set<string>, srcCtrl: number, src: Source | undefined) {
    return this.deal(permanent, n, srcKws, srcCtrl, src);
  }

  protected damagePlayer(
    playerIndex: number,
    n: number,
    srcKws: Set<string>,
    srcCtrl: number,
    src: Source | undefined,
  ) {
    if (n > 0 && this.players[playerIndex].stats.prevent && this.preventable(this.inCombatDamage)) {
      return 0;
    }
    return this.deal(playerIndex, n, srcKws, srcCtrl, src);
  }

  /**
   * Damage to a permanent or a player, which replacement effects may send elsewhere (see hit()).
   */
  protected deal(to: Perm | number, n: number, srcKws: Set<string>, srcCtrl: number, src: Source | undefined) {
    if (n <= 0) {
      return 0;
    }
    let dealt = n;
    const victim = typeof to === 'number' ? to : to.ctrl;
    if (!this.inCombatDamage && victim !== srcCtrl) {
      dealt += this.has(srcCtrl, 'noncombatPlus1');
    }
    const event = this.hit(dealt, srcCtrl, to, src);
    if (event.n <= 0) {
      return 0;
    }
    if (event.perm) {
      return this.markDamage(event.perm, event, srcKws, srcCtrl, src);
    }
    if (typeof to !== 'number' && this.players[event.player].stats.prevent && this.preventable(event.combat)) {
      return 0;
    }
    return this.lifeDamage(event.player, event, srcKws, srcCtrl, src);
  }

  protected markDamage(permanent: Perm, event: any, srcKws: Set<string>, srcCtrl: number, src: Source | undefined) {
    const dealt: number = event.n;
    // CR 120.3c: damage dealt to a planeswalker removes that many loyalty counters from it.
    if (!this.isCreature(permanent)) {
      if (!this.hasType(permanent, 'planeswalker')) {
        return 0;
      }
      const loyalty = permanent.counters.loyalty ?? 0;
      permanent.counters.loyalty = Math.max(0, loyalty - dealt);
      this.recordDamage(event, dealt, src, Math.max(0, dealt - loyalty));
      if (srcKws.has('lifelink')) {
        this.life(srcCtrl, dealt);
      }
      this.event(`${this.label(permanent)} takes ${dealt} damage and has ${permanent.counters.loyalty} loyalty.`);
      this.emit('damage', event, event.src);
      return dealt;
    }
    // CR 120.4a: damage past what was lethal is excess; a source with deathtouch needs only 1 (CR 702.2c).
    const left = Math.max(0, this.toughness(permanent) - permanent.damage);
    const lethal = srcKws.has('deathtouch') ? Math.min(left, 1) : left;
    // CR 120.3c and 120.3e together: a planeswalker that is also a creature loses loyalty and is dealt damage.
    if (this.hasType(permanent, 'planeswalker')) {
      permanent.counters.loyalty = Math.max(0, (permanent.counters.loyalty ?? 0) - dealt);
    }
    this.recordDamage(event, dealt, src, Math.max(0, dealt - lethal));
    // CR 702.80c: damage from a source with wither is dealt to a creature as that many -1/-1 counters.
    const wither = srcKws.has('wither');
    if (!wither) {
      permanent.damage += dealt;
    }
    if (event.srcId) {
      (permanent.hurtBy ??= []).push(event.srcId);
    }
    this.emit('damaged', event);
    this.emit('damage', event, event.src);
    if (srcKws.has('deathtouch')) {
      permanent.dt = true;
      if (wither) {
        permanent.witherDt = true;
      }
    }
    if (srcKws.has('lifelink')) {
      this.life(srcCtrl, dealt);
    }
    if (wither) {
      this.event(`${this.label(permanent)} is dealt ${dealt} damage as -1/-1 counters.`);
      this.putCounters(permanent, '-1/-1', dealt, false, srcCtrl);
    } else {
      this.event(`${this.label(permanent)} takes ${dealt} damage.`);
    }
    return dealt;
  }

  protected lifeDamage(playerIndex: number, event: any, srcKws: Set<string>, srcCtrl: number, src: Source | undefined) {
    const dealt: number = event.n;
    this.recordDamage(event, dealt, src, 0);
    this.life(playerIndex, -dealt);
    if (srcKws.has('lifelink')) {
      this.life(srcCtrl, dealt);
    }
    this.emit('damage', event, event.src);
    if (!this.inCombatDamage) {
      this.bump(playerIndex, 'noncombat');
      this.emit('noncombatDamage', event);
    }
    return dealt;
  }

  /**
   * The stack item of the spell or ability that is resolving, for the damage record of a spell (see TurnLog).
   */
  resolving?: { id: string };

  /**
   * Records damage that is being dealt in the turn's log, and on a permanent that deals it, and keeps the event for
   * its batch's "damageDealt" (see flushDamage()) with what was dealt and how much of it was excess.
   */
  protected recordDamage(event: any, n: number, src: Source | undefined, excess: number) {
    const from: Perm | undefined = event.src;
    if (from) {
      from.dealtDamage = true;
    }
    let colors: string[] = (src as CardDef | undefined)?.colors ?? [];
    if (from) {
      colors = this.colorsOf(from);
    } else if (event.lki) {
      colors = event.lki.colors;
    }
    this.turnLog.damage.push({
      src: event.srcId ?? (src ? this.resolving?.id : undefined),
      ctrl: event.ctrl,
      colors,
      n,
      combat: !!event.combat,
      ...(event.perm ? { perm: event.perm.id } : { player: event.player }),
    });
    event.dealt = n;
    event.excess = excess;
    this.dealtNow.push(event);
  }

  /**
   * Whether a trigger with no `when` test of its own answers this event when it is on this permanent.
   */
  protected hearsByDefault(on: string, permanent: Perm, event: any): boolean {
    if (on === 'damage') {
      return event.src === permanent;
    }
    const own = ['etb', 'etbUntapped', 'chapter', 'dies', 'attacks', 'tapped', 'transformed', 'untapped'];
    if ([...own, 'becameBlocked', 'crewed', 'saddled'].includes(on)) {
      return event.perm === permanent;
    }
    if (['landfall', 'creatureEnters'].includes(on)) {
      return event.perm!.ctrl === permanent.ctrl;
    }
    if (on === 'otherCreatureDies') {
      return event.perm !== permanent;
    }
    if (on === 'creatureDies') {
      return true;
    }
    if (on === 'equippedAttacks') {
      return permanent.attached === event.perm!.id;
    }
    return event.player === permanent.ctrl;
  }

  /**
   * CR 603.2g: whether this event causes no abilities to trigger, as a `noTrigger` hook says ("creatures entering
   * don't cause abilities to trigger"). The `noEtbTriggers` flag is the same for creatures and artifacts entering.
   */
  protected noTrigger(on: string, event: any) {
    for (const source of this.holders('h:noTrigger')) {
      if (this.defOf(source).h?.noTrigger?.(this, source, on, event)) {
        return true;
      }
    }
    return (
      ENTER_EVENTS.includes(on) &&
      (this.isCreature(event.perm) || this.hasType(event.perm, 'artifact')) &&
      this.flagged('noEtbTriggers').length > 0
    );
  }

  /**
   * How many times a triggered ability of `permanent` triggers: once, and once more for each the `trigX` hooks add.
   * A hook is told the event and the trigger as it would be queued (the permanent's own, ward, persist, a reflexive
   * one, one an effect gave it), and those of permanents leaving the battlefield at the same time are asked too.
   * An ability that is no permanent's (an effect's, a card's in a graveyard) triggers once.
   */
  trigTimes(permanent: Perm | undefined, on: string, event: any, entry?: any) {
    if (!permanent) {
      return 1;
    }
    let times = 1;
    for (const source of [...this.holders('h:trigX'), ...this.leaving.filter(each => this.defOf(each).h?.trigX)]) {
      times += this.defOf(source).h?.trigX?.(this, source, permanent, on, event, entry) ?? 0;
    }
    return times;
  }

  /**
   * Every triggered ability a permanent has is queued here, as many times as trigTimes() says.
   */
  queueTrigger(entry: Omit<Zones['trigQ'][number], 'id'>, permanent?: Perm, on = entry.trig.on, event = entry.ev) {
    for (let k = this.trigTimes(permanent, on, event, entry); k > 0; k -= 1) {
      this.trigQ.push({ id: this.newId('t'), ...entry });
    }
  }

  emit(on: string, event: any, extra?: Perm) {
    if (this.heldEvents) {
      this.heldEvents.push([on, event, extra]);
      return;
    }
    if (this.noTrigger(on, event)) {
      return;
    }
    for (const trigger of this.turnTrigs) {
      if (trigger.on !== on || !trigger.test(event)) {
        continue;
      }
      // One that takes targets is queued as an ordinary triggered ability, so its controller chooses them each time.
      if (trigger.modes) {
        this.trigQ.push({
          id: this.newId('t'),
          ctrl: trigger.ctrl,
          source: '',
          name: trigger.name,
          trig: { on, modes: trigger.modes },
          kws: new Set(),
          ev: event,
        });
      } else {
        this.stackFnLater(trigger.ctrl, trigger.name, trigger.text, () => trigger.fn!(event));
      }
    }
    for (const player of this.players) {
      for (const card of player.graveyard) {
        for (const trig of def(card.name).gyTrigs ?? []) {
          if (trig.on === on && trig.when!(this, { card, ctrl: card.owner }, event)) {
            this.trigQ.push({
              id: this.newId('t'),
              ctrl: card.owner,
              source: '',
              name: card.name,
              trig,
              kws: new Set(),
              // `ref` is the card as the object it is in the graveyard now: game.same(ctx.ev.ref) says whether it
              // is still there and has not left since, even to come back (CR 400.7).
              ev: { ...event, card, ref: this.ref(card) },
            });
          }
        }
      }
    }
    // Only the permanents with an ability that triggers on this event, plus the one that has just left, and those
    // that have the triggered abilities of other cards (see the `abilitiesOf` hook).
    let heard = [...this.holders(`on:${on}`)];
    // CR 603.10a: the permanents leaving the battlefield together with this one still hear it, each in its place on
    // the battlefield as it was before they went.
    if (this.leaving.length) {
      const before = this.fieldBefore;
      heard = [...new Set([...heard, ...this.leaving.filter(each => each !== extra)])].sort(
        (first, second) => before.indexOf(first) - before.indexOf(second),
      );
    }
    const borrowers = this.holders('h:abilitiesOf').size ? this.battlefield : [];
    // And those an effect of their own has given abilities in quotation marks (see Boost.gains).
    const gainers = this.battlefield.filter(permanent => this.gained(permanent).length);
    for (const permanent of new Set([...heard, ...(extra ? [extra] : []), ...borrowers, ...gainers])) {
      const own = heard.includes(permanent) || permanent === extra ? this.defOf(permanent).triggers : [];
      const others = borrowers.length ? this.borrowed(permanent, true) : [];
      const trigs = [
        ...own.map((trig, i) => ({ trig, key: `t${i}` })),
        ...others.flatMap(other => other.triggers.map((trig, i) => ({ trig, key: `t${other.name}#${i}` }))),
        ...this.gained(permanent).flatMap(other =>
          other.triggers.map((trig, i) => ({ trig, key: `g${other.name}#${i}` })),
        ),
      ];
      trigs.forEach(({ trig, key }) => {
        if (trig.on !== on) {
          return;
        }
        if (trig.chapters && !(event.perm === permanent && trig.chapters.includes(event.n))) {
          return;
        }
        const ok = trig.when ? trig.when(this, permanent, event) : this.hearsByDefault(on, permanent, event);
        if (!ok) {
          return;
        }
        if (trig.once) {
          if (permanent.used[key] === this.turn) {
            return;
          }
          permanent.used[key] = this.turn;
        }
        // One that has left has the keywords it last had (CR 608.2h).
        const gone = !this.here(permanent) && this.lki(permanent.id);
        this.queueTrigger(
          {
            ctrl: permanent.ctrl,
            source: permanent.id,
            name: this.defOf(permanent).name,
            trig,
            kws: gone ? gone.kws : this.kws(permanent),
            ev: event,
          },
          permanent,
        );
      });
    }
  }

  /**
   * Queues a hand-written triggered ability with the ordinary ones, so it is put on the stack at the usual time.
   * `of` is the permanent whose ability it is, when that is not `source` (persist's, once its creature has gone).
   */
  protected stackFnLater(
    ctrl: number,
    name: string,
    text: string,
    fn: () => void,
    source = '',
    of: Perm | undefined = this.perm(source),
  ) {
    this.queueTrigger(
      {
        ctrl,
        source,
        name,
        kws: new Set(),
        trig: { on: 'fn', modes: [{ text, targets: [], effects: [{ op: 'fn', fn }] }] },
      },
      of,
    );
  }

  /**
   * Puts a question to a player. One that is asked while another waits, as when an effect goes on after putting a card
   * onto the battlefield that asks something as it enters, comes after it instead of replacing it.
   */
  protected ask(question: Pending) {
    if (this.pending) {
      this.asks.push(question);
    } else {
      this.pending = question;
    }
  }

  protected choose(
    player: number,
    prompt: string,
    options: Option[],
    min: number,
    max: number,
    callback: (ids: string[]) => void,
    ask = false,
  ) {
    // A choice with nothing to choose is made for the player, unless the prompt itself shows them something.
    if (!ask && !this.fullControl && min === max && options.length === min) {
      callback(options.map(option => option.id));
      return;
    }
    this.ask({
      player,
      kind: 'choose',
      prompt,
      options,
      min,
      max,
      answer: answer => {
        const ids: string[] = Array.isArray(answer.ids) ? answer.ids : [];
        if (
          new Set(ids).size !== ids.length ||
          ids.some(i => !options.some(option => option.id === i)) ||
          ids.length < min ||
          ids.length > max
        ) {
          throw err(
            'invalid_choice',
            `Choose between ${min} and ${max} of: ${options.map(option => option.id).join(', ')}.`,
          );
        }
        callback(ids);
      },
    });
  }

  /**
   * "Choose a card name" (CR 201.3). The player answers name_card with a name as free text, checked against the
   * loaded card definitions without listing them; `ok` narrows it, as "choose a nonland card name" does. The
   * decision offers `examples`: names that fit among the cards this player can see right now.
   * ponytail: a name is accepted if it is the name of any loaded definition, faces and halves included; a card
   * that is not loaded cannot be in the game, so refusing it changes nothing.
   */
  chooseName(player: number, prompt: string, ok: (cardDef: CardDef) => boolean, then: (name: string) => void) {
    const seen = new Set<string>();
    const look = (cards: Card[]) => {
      for (const card of cards) {
        if (this.sees(player, card)) {
          seen.add(card.name);
        }
      }
    };
    for (const each of this.players) {
      look(each.graveyard);
      look(each.exile);
    }
    look(this.players[player].hand);
    for (const permanent of this.battlefield) {
      seen.add(this.nameOf(permanent));
    }
    const examples = [...seen].filter(name => CARDS[name] && ok(CARDS[name])).sort();
    // With nothing in sight that fits, one loaded name that does, so there is always an example to send.
    if (!examples.length) {
      const any = Object.keys(CARDS)
        .sort()
        .find(name => ok(CARDS[name]));
      if (any) {
        examples.push(any);
      }
    }
    this.ask({
      player,
      kind: 'name',
      prompt: `${prompt} Answer with name_card and any card name, not only one of the examples.`,
      data: { examples },
      answer: answer => {
        const wanted = typeof answer.name === 'string' ? answer.name.trim().toLowerCase() : '';
        const found = Object.keys(CARDS).find(name => name.toLowerCase() === wanted);
        if (!found) {
          throw err('invalid_choice', `There is no card named "${answer.name}".`);
        }
        if (!ok(CARDS[found])) {
          throw err('invalid_choice', `${found} is not a name you may choose here: ${prompt}`);
        }
        this.event(`${this.pname(player)} chooses the name ${found}.`);
        then(found);
      },
    });
  }

  protected cardOpts = (cards: Card[]): Option[] => cards.map(card => ({ id: card.id, label: card.name }));

  /**
   * `cause` is the player whose spell or ability causes the discard, for cards that care who made them do it.
   */
  protected discard(playerIndex: number, n: number, cause?: number) {
    const player = this.players[playerIndex];
    const count = Math.min(n, player.hand.length);
    if (!count) {
      return;
    }
    this.choose(playerIndex, `Discard ${count} card(s).`, this.cardOpts(player.hand), count, count, ids =>
      this.discardCards(
        playerIndex,
        player.hand.filter(card => ids.includes(card.id)),
        cause,
      ),
    );
  }

  /**
   * The one way cards are discarded. `quiet` leaves out the line in the log, for a caller that says it its own way.
   */
  discardCards(playerIndex: number, cards: Card[], cause?: number, quiet = false) {
    const player = this.players[playerIndex];
    const held = cards.filter(card => player.hand.includes(card));
    if (!held.length) {
      return;
    }
    player.hand = player.hand.filter(card => !held.includes(card));
    for (const card of held) {
      if (!def(card.name).h?.discarded?.(this, card, cause)) {
        this.bury(card, { from: 'hand', cause });
      }
    }
    if (!quiet) {
      this.event(`${player.name} discards ${held.map(card => card.name).join(', ')}.`);
    }
    this.bump(playerIndex, 'discarded', held.length);
    this.emit('discard', { player: playerIndex, n: held.length });
    // `ref` is the object the card became where it went (see CardRef), for "exile it from their graveyard".
    for (const card of held) {
      const ref = this.ref(card);
      if (ref) {
        this.turnLog.discarded.push(ref);
      }
      this.emit('discarded', { player: playerIndex, card, cause, ref });
    }
  }
}
