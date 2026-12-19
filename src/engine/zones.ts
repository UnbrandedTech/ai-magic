// Moving things between zones, life and damage, the trigger queue, and asking a player to choose.
import { def } from '../cards.ts';
import { GameState } from './gameState.ts';
import { type Card, err, type Option, type Perm } from './types.ts';

export class Zones extends GameState {
  protected pay(pi: number, plan: NonNullable<ReturnType<GameState['plan']>>) {
    const pool = this.players[pi].pool;
    this.players[pi].pool = pool.filter((_, i) => !plan.some(u => u.poolIdx === i));
    for (const u of plan)
      if (u.perm) {
        if (u.sac) this.leave(u.perm, 'graveyard');
        else this.tap(u.perm);
      }
  }

  tap(p: Perm) {
    if (!p.tapped) {
      p.tapped = true;
      this.emit('tapped', { perm: p });
    }
  }

  draw(pi: number, n: number, quiet = false) {
    const pl = this.players[pi];
    if (!quiet) n *= 2 ** this.has(pi, 'drawDouble');
    for (let i = 0; i < n; i++) {
      const c = pl.library.shift();
      if (!c) {
        pl.drewEmpty = true;
        break;
      }
      pl.hand.push(c);
      this.bump(pi, 'drawn');
      if (!quiet) this.emit('draw', { player: pi });
    }
    if (!quiet) this.event(`${pl.name} draws ${n} card${n === 1 ? '' : 's'}.`);
  }

  life(pi: number, n: number) {
    if (!n) return;
    this.players[pi].life += n;
    this.event(`${this.pname(pi)} ${n > 0 ? 'gains' : 'loses'} ${Math.abs(n)} life (now ${this.players[pi].life}).`);
    this.bump(pi, n > 0 ? 'lifeGained' : 'lifeLost', Math.abs(n));
    if (n > 0) this.emit('gainLife', { player: pi });
  }

  enter(
    card: Card,
    ctrl: number,
    o: {
      tapped?: boolean;
      attachTo?: string;
      token?: boolean;
      counters?: Record<string, number>;
      as?: string;
      cast?: Perm['cast'];
    } = {},
  ) {
    if (o.token && this.has(ctrl, 'tokensIllusion')) card = { ...card, name: 'Illusion artifact 3/3' };
    if (o.token && def(card.name).types.includes('artifact') && this.has(ctrl, 'artifactTokensDragons'))
      card = { ...card, name: 'Dragon 5/5 flying' };
    const d = def(o.as ?? card.name);
    const land = d.types.includes('land');
    const p: Perm = {
      id: this.newId('p'),
      card,
      ctrl,
      tapped:
        !(land && this.has(ctrl, 'landsUntapped')) &&
        !!(
          o.tapped ||
          d.entersTapped ||
          this.lands(ctrl).length < (d.tappedUnlessLands ?? 0) ||
          (d.tappedUnless && !this.bf.some(x => x.ctrl === ctrl && this.hasType(x, d.tappedUnless!)))
        ),
      sick: true,
      damage: 0,
      dt: false,
      counters: {},
      mods: [],
      attached: o.attachTo,
      token: !!o.token,
      used: { entered: this.turn },
      as: o.as,
      cast: o.cast,
    };
    this.bf.push(p);
    this.event(`${this.label(p)} enters the battlefield under ${this.pname(ctrl)}'s control.`);
    for (const [k, n] of Object.entries(o.counters ?? {})) this.putCounters(p, k, n);
    if (d.loyalty) this.putCounters(p, 'loyalty', d.loyalty);
    if (d.prep?.enters) p.prepared = true;
    for (const s of this.bf) if (s !== p) this.d(s).h?.enters?.(this, s, p);
    d.h?.entering?.(this, p);
    if (d.subtypes.includes('Equipment') || d.subtypes.includes('Spacecraft')) this.bump(ctrl, 'gear');
    this.emit('etb', { perm: p });
    if (!p.tapped) this.emit('etbUntapped', { perm: p });
    if (land) this.emit('landfall', { perm: p });
    if (this.isCreature(p)) this.emit('creatureEnters', { perm: p });
    this.emit('enters', { perm: p });
    if (d.saga) this.putCounters(p, 'lore', 1);
    return p;
  }

  lands(ctrl: number) {
    return this.bf.filter(p => p.ctrl === ctrl && this.d(p).types.includes('land'));
  }

  // A permanent arriving from somewhere its controller chose to put it: asks any "as this enters" question first.
  protected arrive(card: Card, ctrl: number) {
    const n = def(card.name).payOrTapped;
    if (!n || this.players[ctrl].life < n) return void this.enter(card, ctrl, { tapped: !!n });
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
        if (id === 'pay') this.life(ctrl, -n);
        this.enter(card, ctrl, { tapped: id !== 'pay' });
      },
    );
  }

  // Every counter goes through here, so effects that change how many are put have one place to act.
  putCounters(p: Perm, kind: string, n: number) {
    if (n <= 0) return;
    for (const s of this.bf) n = this.d(s).h?.counters?.(this, s, p, kind, n) ?? n;
    n += this.players[p.ctrl].stats.extraCounters ?? 0;
    p.counters[kind] = (p.counters[kind] ?? 0) + n;
    this.emit('countersPut', { perm: p, kind, n });
    if (kind === 'lore') {
      this.event(`${this.label(p)} has ${p.counters.lore} lore counter(s).`);
      this.emit('chapter', { perm: p, n: p.counters.lore });
    }
  }

  // An ability that goes straight onto the stack with a hand-written effect.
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

  leave(p: Perm, to: 'graveyard' | 'hand' | 'exile' | 'top' | 'bottom') {
    const wasCreature = this.isCreature(p);
    // A finality counter, or "if it would die this turn, exile it instead".
    if (to === 'graveyard' && (p.counters.finality || this.own(p).some(b => b.kws.includes('exile instead'))))
      to = 'exile';
    this.bf = this.bf.filter(x => x !== p);
    this.event(
      `${this.label(p)} ${to === 'graveyard' ? (wasCreature ? 'dies' : 'is put into the graveyard') : to === 'hand' ? "returns to its owner's hand" : to === 'exile' ? 'is exiled' : `is put on the ${to} of its owner's library`}.`,
    );
    const owner = this.players[p.card.owner];
    if (!p.token)
      to === 'top'
        ? owner.library.unshift(p.card)
        : to === 'bottom'
          ? owner.library.push(p.card)
          : owner[to].push(p.card);
    if (to === 'hand') this.bump(p.card.owner, 'bounced');
    for (const f of p.onLeave ?? []) f();
    this.emit('leaves', { perm: p, to }, p);
    if (wasCreature && to === 'graveyard') {
      this.bump(0, 'died');
      this.bump(1, 'died');
      for (const on of ['dies', 'otherCreatureDies', 'creatureDies']) this.emit(on, { perm: p }, p);
    }
  }

  // CR 701.8: destruction, which indestructible and a few replacement effects stop.
  destroy(p: Perm) {
    if (this.kws(p).has('indestructible')) return;
    if (
      (p.counters['+1/+1'] ?? 0) > 0 &&
      this.isCreature(p) &&
      this.bf.some(s => s !== p && s.ctrl === p.ctrl && this.d(s).flags?.includes('shieldCounters'))
    ) {
      delete p.counters['+1/+1'];
      p.damage = 0;
      p.dt = false;
      return this.event(`${this.label(p)} loses its +1/+1 counters instead of being destroyed.`);
    }
    this.leave(p, 'graveyard');
  }

  protected damagePerm(p: Perm, n: number, srcKws: Set<string>, srcCtrl: number) {
    if (n <= 0) return;
    if (!this.inCombatDamage && p.ctrl !== srcCtrl) n += this.has(srcCtrl, 'noncombatPlus1');
    // CR 120.3c: damage dealt to a planeswalker removes that many loyalty counters from it.
    if (!this.isCreature(p)) {
      if (!this.hasType(p, 'planeswalker')) return;
      p.counters.loyalty = Math.max(0, (p.counters.loyalty ?? 0) - n);
      if (srcKws.has('lifelink')) this.life(srcCtrl, n);
      return this.event(`${this.label(p)} takes ${n} damage and has ${p.counters.loyalty} loyalty.`);
    }
    p.damage += n;
    this.emit('damaged', { perm: p, n });
    if (srcKws.has('deathtouch')) p.dt = true;
    if (srcKws.has('lifelink')) this.life(srcCtrl, n);
    this.event(`${this.label(p)} takes ${n} damage.`);
  }

  protected damagePlayer(pi: number, n: number, srcKws: Set<string>, srcCtrl: number) {
    if (n <= 0 || this.players[pi].stats.prevent) return;
    if (!this.inCombatDamage && pi !== srcCtrl) n += this.has(srcCtrl, 'noncombatPlus1');
    this.life(pi, -n);
    if (srcKws.has('lifelink')) this.life(srcCtrl, n);
    if (!this.inCombatDamage) {
      this.bump(pi, 'noncombat');
      this.emit('noncombatDamage', { player: pi });
    }
  }

  emit(on: string, c: any, extra?: Perm) {
    if (
      ['etb', 'etbUntapped', 'creatureEnters', 'enters'].includes(on) &&
      (this.isCreature(c.perm) || this.hasType(c.perm, 'artifact')) &&
      this.bf.some(p => this.d(p).flags?.includes('noEtbTriggers'))
    )
      return;
    for (const t of this.turnTrigs)
      if (t.on === on && t.test(c)) this.stackFnLater(t.ctrl, t.name, t.text, () => t.fn(c));
    for (const pl of this.players)
      for (const card of pl.graveyard)
        for (const trig of def(card.name).gyTrigs ?? [])
          if (trig.on === on && trig.when!(this, { card, ctrl: card.owner }, c))
            this.trigQ.push({
              id: this.newId('t'),
              ctrl: card.owner,
              source: '',
              name: card.name,
              trig,
              kws: new Set(),
              ev: { ...c, card },
            });
    for (const p of extra ? [...this.bf, extra] : this.bf) {
      this.d(p).triggers.forEach((trig, i) => {
        if (trig.on !== on) return;
        if (trig.chapters && !(c.perm === p && trig.chapters.includes(c.n!))) return;
        const ok = trig.when
          ? trig.when(this, p, c)
          : ['etb', 'etbUntapped', 'chapter', 'dies', 'attacks', 'tapped'].includes(on)
            ? c.perm === p
            : ['landfall', 'creatureEnters'].includes(on)
              ? c.perm!.ctrl === p.ctrl
              : on === 'otherCreatureDies'
                ? c.perm !== p
                : on === 'creatureDies'
                  ? true
                  : on === 'equippedAttacks'
                    ? p.attached === c.perm!.id
                    : c.player === p.ctrl;
        if (!ok) return;
        if (trig.once) {
          if (p.used[`t${i}`] === this.turn) return;
          p.used[`t${i}`] = this.turn;
        }
        let times = 1;
        for (const s of this.bf) times += this.d(s).h?.trigX?.(this, s, p, on) ?? 0;
        for (let k = 0; k < times; k++)
          this.trigQ.push({
            id: this.newId('t'),
            ctrl: p.ctrl,
            source: p.id,
            name: this.d(p).name,
            trig,
            kws: this.kws(p),
            ev: c,
          });
      });
    }
  }

  // Queues a hand-written triggered ability with the ordinary ones, so it is put on the stack at the usual time.
  protected stackFnLater(ctrl: number, name: string, text: string, fn: () => void, source = '') {
    this.trigQ.push({
      id: this.newId('t'),
      ctrl,
      source,
      name,
      kws: new Set(),
      trig: { on: 'fn', modes: [{ text, targets: [], effects: [{ op: 'fn', fn }] }] },
    });
  }

  protected choose(
    player: number,
    prompt: string,
    options: Option[],
    min: number,
    max: number,
    cb: (ids: string[]) => void,
    ask = false,
  ) {
    // A choice with nothing to choose is made for the player, unless the prompt itself shows them something.
    if (!ask && !this.fullControl && min === max && options.length === min) return cb(options.map(o => o.id));
    this.pending = {
      player,
      kind: 'choose',
      prompt,
      options,
      min,
      max,
      answer: a => {
        const ids: string[] = Array.isArray(a.ids) ? a.ids : [];
        if (
          new Set(ids).size !== ids.length ||
          ids.some(i => !options.some(o => o.id === i)) ||
          ids.length < min ||
          ids.length > max
        )
          throw err('invalid_choice', `Choose between ${min} and ${max} of: ${options.map(o => o.id).join(', ')}.`);
        cb(ids);
      },
    };
  }

  protected cardOpts = (cards: Card[]): Option[] => cards.map(c => ({ id: c.id, label: c.name }));

  protected discard(pi: number, n: number) {
    const pl = this.players[pi];
    n = Math.min(n, pl.hand.length);
    if (!n) return;
    this.choose(pi, `Discard ${n} card(s).`, this.cardOpts(pl.hand), n, n, ids =>
      this.discardCards(
        pi,
        pl.hand.filter(c => ids.includes(c.id)),
      ),
    );
  }

  discardCards(pi: number, cards: Card[]) {
    const pl = this.players[pi];
    cards = cards.filter(c => pl.hand.includes(c));
    if (!cards.length) return;
    pl.hand = pl.hand.filter(c => !cards.includes(c));
    pl.graveyard.push(...cards);
    this.event(`${pl.name} discards ${cards.map(c => c.name).join(', ')}.`);
    this.bump(pi, 'discarded', cards.length);
    this.emit('discard', { player: pi, n: cards.length });
    for (const card of cards) this.emit('discarded', { player: pi, card });
  }
}
