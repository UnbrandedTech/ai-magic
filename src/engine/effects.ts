// Carrying out card effects, and putting triggered abilities (ward included) on the stack.
import { def, type Effect, type Mode } from '../cards.ts';
import { type Card, type Ctx, costText, type Perm, RuleError, type StackItem } from './types.ts';
import { Zones } from './zones.ts';

export class Effects extends Zones {
  protected run(effects: Effect[], ctx: Ctx) {
    this.queue.unshift(...effects.map(e => () => this.exec(e, ctx)));
  }

  protected exec(e: Effect, ctx: Ctx) {
    const me = ctx.ctrl,
      opp = 1 - me;
    const src = this.perm(ctx.source);
    const ref =
      e.t === undefined
        ? undefined
        : e.t === 'self'
          ? ctx.source
          : e.t === 'attached'
            ? src?.attached
            : ctx.targets[e.t];
    if (e.t !== undefined && !ref) return; // target missing, illegal or not chosen
    const tp = this.perm(ref);
    const tpl = ref?.match(/^P([01])$/) ? +ref[1] : undefined;
    const n = this.amt(e.n, ctx);
    const each = e.each === 'all' ? [me, opp] : e.each === 'opp' ? [opp] : [tpl ?? me];
    const needPerm =
      ['destroy', 'exile', 'bounce', 'tap', 'untap', 'stun', 'attach', 'fight'].includes(e.op) ||
      (['pump', 'counters'].includes(e.op) && !e.team && !e.filter);
    if (needPerm && !tp) return;
    switch (e.op) {
      case 'destroy':
        ctx.lastCtrl = tp!.ctrl;
        this.destroy(tp!);
        break;
      case 'exile':
        if (src && !tp!.token) (src.held ??= []).push(tp!.card);
        this.leave(tp!, 'exile');
        break;
      case 'fn':
        e.fn(this, ctx);
        break;
      case 'returnHeld':
        for (const c of src?.held?.splice(0) ?? []) {
          const pl = this.players[c.owner],
            i = pl.exile.indexOf(c);
          if (i < 0) continue;
          pl.exile.splice(i, 1);
          this.enter(c, c.owner);
        }
        break;
      case 'exileFromHand': {
        const pl = this.players[me];
        if (pl.hand.length)
          this.choose(me, 'Exile a card from your hand.', this.cardOpts(pl.hand), 1, 1, ([id]) => {
            const [c] = pl.hand.splice(
              pl.hand.findIndex(x => x.id === id),
              1,
            );
            pl.exile.push(c);
            if (src) (src.held ??= []).push(c);
            this.event(`${pl.name} exiles ${c.name} from their hand.`);
          });
        break;
      }
      case 'reanimate':
      case 'gyShuffle':
        for (const pl of this.players) {
          const i = pl.graveyard.findIndex(c => c.id === ref);
          if (i < 0) continue;
          const [c] = pl.graveyard.splice(i, 1);
          if (e.op === 'reanimate')
            this.enter(c, me, { tapped: e.tapped, counters: e.counter ? { '+1/+1': 1 } : undefined });
          else {
            pl.library.push(c);
            this.shuffle(pl.library);
            this.event(`${c.name} is shuffled into ${pl.name}'s library.`);
          }
        }
        break;
      case 'bounce':
        this.leave(tp!, 'hand');
        break;
      case 'tap':
        this.tap(tp!);
        break;
      case 'untap':
        tp!.tapped = false;
        break;
      case 'stun':
        this.tap(tp!);
        this.putCounters(tp!, 'stun', n);
        break;
      case 'attach':
        if (!src) break;
        src.attached = tp!.id; // the Equipment left before its equip ability resolved
        this.event(`${this.label(src!)} is attached to ${this.label(tp!)}.`);
        break;
      case 'damageAll':
        for (const p of this.bf.filter(p => this.isCreature(p) && (!e.opp || p.ctrl === opp)))
          this.damagePerm(p, n, ctx.kws, me);
        for (const i of e.opp ? [opp] : [me, opp]) this.damagePlayer(i, n, ctx.kws, me);
        break;
      case 'damage':
        if (e.each) for (const i of each) this.damagePlayer(i, n, ctx.kws, me);
        else if (tpl !== undefined) this.damagePlayer(tpl, n, ctx.kws, me);
        else if (tp) this.damagePerm(tp, n, ctx.kws, me);
        break;
      case 'pump': {
        const who = e.all
          ? this.bf.filter(p => this.isCreature(p) && (!e.other || p.id !== ctx.source))
          : e.team
            ? this.bf.filter(
                p => p.ctrl === me && this.isCreature(p) && (!e.artifactOnly || this.hasType(p, 'artifact')),
              )
            : [tp!];
        for (const p of who) p.mods.push({ p: this.amt(e.p, ctx), t: this.amt(e.tt, ctx), kws: e.kws });
        break;
      }
      case 'counters': {
        const kind = e.kind ?? '+1/+1';
        const group = e.filter
          ? this.bf.filter(p => this.matches(e.filter, p, me, ctx.source))
          : e.team
            ? this.bf.filter(p => p.ctrl === me && this.isCreature(p))
            : [tp!];
        for (const p of group) this.putCounters(p, kind, n);
        break;
      }
      case 'draw':
        for (const i of e.each ? each : [tpl ?? me]) this.draw(i, n);
        break;
      case 'discard':
        this.queue.unshift(...each.map(i => () => this.discard(i, n)));
        break;
      case 'rummage':
        if (this.players[me].hand.length)
          this.choose(
            me,
            'You may discard a card. If you do, draw a card.',
            this.cardOpts(this.players[me].hand),
            0,
            1,
            ids => {
              if (!ids.length) return;
              const pl = this.players[me];
              pl.graveyard.push(
                pl.hand.splice(
                  pl.hand.findIndex(c => c.id === ids[0]),
                  1,
                )[0],
              );
              this.draw(me, 1);
            },
          );
        break;
      case 'life':
        for (const i of each) this.life(i, n);
        break;
      case 'exileUntil': {
        if (!tp || !src) break; // CR 610.3c: if the source is already gone, nothing is exiled
        const c = tp.card,
          token = tp.token;
        this.leave(tp, 'exile');
        if (!token)
          (src.onLeave ??= []).push(() => {
            if (this.players[c.owner].exile.includes(c) && this.take(c)) this.enter(c, c.owner);
          });
        break;
      }
      case 'sacSelf':
        if (src) this.leave(src, 'graveyard');
        break;
      case 'empower':
        this.empower(me, n);
        break;
      case 'setBase':
        tp?.mods.push({ p: 0, t: 0, kws: [], base: e.base });
        break;
      case 'prepare':
        if (tp && this.d(tp).prep && !tp.prepared) {
          tp.prepared = true;
          this.event(`${this.label(tp)} becomes prepared.`);
        }
        break;
      case 'handPick': {
        if (tpl === undefined) break;
        const pl = this.players[tpl];
        this.event(`${pl.name} reveals their hand: ${pl.hand.map(c => c.name).join(', ') || 'no cards'}.`);
        const ok = pl.hand.filter(c =>
          this.cardMatches({ not: ['land'], ...(e.permanent && { types: ['permanent'] }) }, c),
        );
        this.pickCards(me, `Choose a card from ${pl.name}'s hand.`, ok, 1, 1, ([c]) => {
          if (!c) return;
          this.move(c, e.exile ? 'exile' : 'graveyard');
          this.event(`${pl.name} ${e.exile ? 'exiles' : 'discards'} ${c.name}.`);
        });
        break;
      }
      case 'token':
        ctx.made = [];
        for (let i = 0; i < n; i++)
          ctx.made.push(
            this.enter(
              { id: this.newId('c'), name: e.token, owner: e.theirs ? (ctx.lastCtrl ?? me) : me },
              e.theirs ? (ctx.lastCtrl ?? me) : me,
              { token: true, tapped: e.tapped },
            ),
          );
        break;
      case 'madeGain':
        for (const p of ctx.made ?? []) p.mods.push({ p: 0, t: 0, kws: e.kws });
        break;
      case 'madeLater': {
        // "Sacrifice it at the beginning of the next end step."
        const made = ctx.made ?? [];
        if (made.length)
          this.delayed.push({
            at: 'end',
            ctrl: me,
            name: ctx.name,
            text: `${e.how === 'exile' ? 'Exile' : 'Sacrifice'} the token(s) made earlier this turn.`,
            fn: () => {
              for (const p of made) if (this.bf.includes(p)) this.leave(p, e.how === 'exile' ? 'exile' : 'graveyard');
            },
          });
        break;
      }
      case 'impulse': {
        // Exile cards from the top of your library; you may play them for a while.
        const pl = this.players[me],
          cards = pl.library.splice(0, n);
        const until = e.until === 'turn' ? this.turn : this.turn + (this.active === me ? 2 : 1);
        for (const c of cards) {
          pl.exile.push(c);
          this.playable.set(c.id, { by: me, until });
        }
        if (cards.length)
          this.event(
            `${pl.name} exiles ${cards.map(c => c.name).join(' and ')} from the top of their library and may play ${cards.length > 1 ? 'them' : 'it'} ${e.until === 'turn' ? 'this turn' : 'until the end of their next turn'}.`,
          );
        break;
      }
      case 'ifDo':
        this.ifDo(e, ctx);
        break;
      case 'mill': {
        const pl = this.players[me];
        const milled = pl.library.splice(0, n);
        pl.graveyard.push(...milled);
        this.bump(me, 'milled', milled.length);
        this.event(`${pl.name} mills ${e.n} card(s).`);
        break;
      }
      case 'surveil': {
        const pl = this.players[me],
          top = pl.library.slice(0, n);
        if (top.length)
          this.choose(
            me,
            `Surveil ${e.n}: choose which of these cards go to your graveyard. The rest stay on top of your library.`,
            this.cardOpts(top),
            0,
            top.length,
            ids => {
              for (const id of ids)
                pl.graveyard.push(
                  pl.library.splice(
                    pl.library.findIndex(c => c.id === id),
                    1,
                  )[0],
                );
              this.bump(me, 'milled', ids.length);
              this.event(`${pl.name} surveils ${e.n} and puts ${ids.length} card(s) into the graveyard.`);
            },
          );
        this.bump(me, 'scried');
        this.emit('scry', { player: me });
        break;
      }
      case 'counter': {
        const item = this.stack.find(s => s.id === (e.id ?? ref));
        if (!item) break;
        if (item.noCounter || (item.card && def(item.card.name).uncounterable)) {
          this.event(`${item.name} can't be countered.`);
          break;
        }
        const counter = () => {
          this.stack = this.stack.filter(s => s !== item);
          if (item.card && !item.copy)
            this.players[item.card.owner][item.exileAfter ? 'exile' : 'graveyard'].push(item.card);
          this.event(`${item.name} is countered.`);
        };
        const tax = this.plan(item.ctrl, { generic: e.unless ?? 0, pips: [] });
        if (!e.unless || !tax) counter();
        else
          this.choose(
            item.ctrl,
            `${ctx.name} will counter ${item.name} unless you pay {${e.unless}}.`,
            [
              { id: 'pay', label: `Pay {${e.unless}}` },
              { id: 'decline', label: 'Let it be countered' },
            ],
            1,
            1,
            ([id]) => {
              if (id === 'pay') {
                this.pay(item.ctrl, this.plan(item.ctrl, { generic: e.unless, pips: [] })!);
                this.event(`${this.pname(item.ctrl)} pays {${e.unless}}.`);
              } else counter();
            },
          );
        break;
      }
      case 'search': {
        const pl = this.players[me];
        const found = pl.library.filter(c => {
          const d = def(c.name);
          return (
            (d.basic && d.types.includes('land') && (e.what === 'basic' || d.subtypes.includes(e.what))) ||
            (e.planet && d.subtypes.includes('Planet'))
          );
        });
        const opts = [...new Map(found.map(c => [c.name, c])).values()];
        this.choose(me, 'Search your library: choose a card, or choose nothing.', this.cardOpts(opts), 0, 1, ids => {
          if (ids.length) {
            const c = pl.library.splice(
              pl.library.findIndex(x => x.id === ids[0]),
              1,
            )[0];
            this.event(`${pl.name} searches their library and finds ${c.name}.`);
            if (e.to === 'hand') pl.hand.push(c);
            else this.enter(c, me, { tapped: true });
          }
          this.shuffle(pl.library);
        });
        break;
      }
      case 'raise':
      case 'gyTop':
      case 'exileCard':
        for (const pl of this.players) {
          const i = pl.graveyard.findIndex(c => c.id === ref);
          if (i < 0) continue;
          const [c] = pl.graveyard.splice(i, 1);
          if (e.op === 'gyTop') pl.library.unshift(c);
          else (e.op === 'raise' ? pl.hand : pl.exile).push(c);
          this.event(
            `${c.name} ${e.op === 'raise' ? "returns to its owner's hand from the graveyard" : e.op === 'gyTop' ? "is put on top of its owner's library from the graveyard" : 'is exiled from the graveyard'}.`,
          );
        }
        break;
      case 'fight': {
        const b = this.perm(ctx.targets[e.t2]);
        if (!b) break;
        const pa = this.power(tp!),
          pb = this.power(b),
          ka = this.kws(tp!),
          kb = this.kws(b);
        this.damagePerm(b, pa, ka, tp!.ctrl);
        this.damagePerm(tp!, pb, kb, b.ctrl);
        break;
      }
      case 'sacrifice':
        this.queue.unshift(
          ...each.map(i => () => {
            const mine = this.bf.filter(p => p.ctrl === i && this.matches({ ...e.filter, ctrl: undefined }, p, i));
            if (mine.length === 1) this.leave(mine[0], 'graveyard');
            else if (mine.length)
              this.choose(
                i,
                'Choose a permanent to sacrifice.',
                mine.map(p => ({ id: p.id, label: this.d(p).name })),
                1,
                1,
                ([id]) => this.leave(this.perm(id)!, 'graveyard'),
              );
          }),
        );
        break;
      case 'mana':
        this.players[me].pool.push(...e.out);
        break;
      default:
        throw new Error(`unknown effect op ${e.op}`);
    }
  }

  // ---- Helpers the hand-written cards in custom.ts build on. ----

  may(pi: number, prompt: string, yes: () => void, no?: () => void) {
    this.choose(
      pi,
      prompt,
      [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      1,
      1,
      ([id]) => (id === 'yes' ? yes() : no?.()),
    );
  }

  // Empower Jace N: N loyalty counters on a Jace token you control, creating the token first if you have none.
  empower(pi: number, n: number) {
    const jace =
      this.bf.find(p => p.ctrl === pi && p.token && this.subtypes(p).includes('Jace')) ??
      this.enter({ id: this.newId('c'), name: 'Jace', owner: pi }, pi, { token: true });
    this.putCounters(jace, 'loyalty', n);
    this.event(`${this.pname(pi)} empowers Jace ${n}: ${this.label(jace)} has ${jace.counters.loyalty ?? 0} loyalty.`);
  }

  // Asks for cards from a list and hands back the cards chosen. With nothing to choose from it answers at once.
  pickCards(pi: number, prompt: string, cards: Card[], min: number, max: number, cb: (cs: Card[]) => void) {
    min = Math.min(min, cards.length);
    max = Math.min(max, cards.length);
    if (!max) return cb([]);
    this.choose(pi, prompt, this.cardOpts(cards), min, max, ids => cb(ids.map(id => cards.find(c => c.id === id)!)));
  }

  pickPerms(pi: number, prompt: string, perms: Perm[], min: number, max: number, cb: (ps: Perm[]) => void) {
    min = Math.min(min, perms.length);
    max = Math.min(max, perms.length);
    if (!max) return cb([]);
    if (min === perms.length) return cb(perms);
    this.choose(
      pi,
      prompt,
      perms.map(p => ({ id: p.id, label: this.label(p) })),
      min,
      max,
      ids => cb(ids.map(id => this.perm(id)!)),
    );
  }

  // Removes a card from whichever hand, graveyard, exile or library holds it.
  take(c: Card): Card | undefined {
    for (const pl of this.players)
      for (const zone of [pl.hand, pl.graveyard, pl.exile, pl.library]) {
        const i = zone.indexOf(c);
        if (i >= 0) return zone.splice(i, 1)[0];
      }
  }

  move(c: Card, to: 'hand' | 'graveyard' | 'exile' | 'top' | 'bottom') {
    if (!this.take(c)) return;
    const pl = this.players[c.owner];
    to === 'top' ? pl.library.unshift(c) : to === 'bottom' ? pl.library.push(c) : pl[to].push(c);
  }

  gyCard(id?: string | null): Card | undefined {
    return this.players.flatMap(pl => pl.graveyard).find(c => c.id === id);
  }

  later(ctrl: number, name: string, text: string, fn: () => void, yours?: number) {
    this.delayed.push({ at: 'end', ctrl, name, text, fn, yours });
  }

  win(pi: number, why: string) {
    this.winner = pi;
    this.event(`${why} ${this.pname(pi)} wins the game.`);
  }

  gainControl(p: Perm, pi: number, untilEndOfTurn = false) {
    const was = p.ctrl;
    if (was === pi) return;
    p.ctrl = pi;
    p.sick = true;
    if (this.combat) this.combat.attackers = this.combat.attackers.filter(a => a.id !== p.id);
    this.event(`${this.pname(pi)} gains control of ${this.label(p)}${untilEndOfTurn ? ' until end of turn' : ''}.`);
    if (untilEndOfTurn)
      this.atCleanup.push(() => {
        if (!this.bf.includes(p)) return;
        p.ctrl = was;
        p.sick = true;
      });
  }

  // A token that is a copy of a card or permanent (CR 707). `extra` holds the "except" clause.
  copyToken(of: Perm | string, ctrl: number, extra: { kws?: string[]; nonLegend?: boolean; tapped?: boolean } = {}) {
    const name = typeof of === 'string' ? of : (of.as ?? of.card.name);
    const p = this.enter({ id: this.newId('c'), name, owner: ctrl }, ctrl, { token: true, tapped: extra.tapped });
    if (extra.kws?.length) p.perma = [{ p: 0, t: 0, kws: extra.kws }];
    p.nonLegend = extra.nonLegend;
    return p;
  }

  // Assimilate: the card enters under your control with a +1/+1 counter as a Borg artifact creature.
  assimilate(c: Card, ctrl: number) {
    if (!this.take(c)) return;
    const p = this.enter(c, ctrl, { counters: { '+1/+1': 1 } });
    p.perma = [...(p.perma ?? []), { p: 0, t: 0, kws: [], subs: ['Borg'], add: ['artifact'] }];
    return p;
  }

  // CR 701.44: explore.
  explore(p: Perm) {
    const pl = this.players[p.ctrl],
      c = pl.library[0];
    if (!c) return;
    this.event(`${this.label(p)} explores and reveals ${c.name}.`);
    if (def(c.name).types.includes('land')) {
      pl.hand.push(pl.library.shift()!);
      return;
    }
    if (this.bf.includes(p)) this.putCounters(p, '+1/+1', 1);
    this.may(p.ctrl, `Explore: put ${c.name} into your graveyard? Otherwise it stays on top of your library.`, () => {
      if (pl.library[0] === c) pl.graveyard.push(pl.library.shift()!);
    });
  }

  // Exiles cards from the top of a library until one passes the test. Returns that card and the others.
  digUntil(pi: number, test: (d: any) => boolean, count = 1) {
    const pl = this.players[pi],
      hit: Card[] = [],
      rest: Card[] = [];
    while (pl.library.length && hit.length < count) {
      const c = pl.library.shift()!;
      (test(def(c.name)) ? hit : rest).push(c);
    }
    return { hit, rest };
  }

  bottomRandom(pi: number, cards: Card[]) {
    this.players[pi].library.push(...this.shuffle(cards));
  }

  // "You may pay {1}. If you do, draw a card." The cost may be mana, life, a sacrifice, a discard or an exiled card.
  protected ifDo(e: Effect, ctx: Ctx) {
    const me = ctx.ctrl,
      pl = this.players[me],
      c = e.cost;
    const sacs = c.sac
      ? this.bf.filter(p => p.ctrl === me && this.matches({ ...c.sac, ctrl: undefined }, p, me, ctx.source))
      : [];
    const plan = () => this.plan(me, c.mana ?? { generic: 0, pips: [] });
    const able =
      (!c.mana || !!plan()) &&
      (!c.life || pl.life >= c.life) &&
      (!c.sac || sacs.length > 0) &&
      (!(c.discard || c.exileHand) || pl.hand.length > 0) &&
      (!c.exileGy || pl.graveyard.length > 0);
    if (!able) return;
    const then = () => {
      if (e.reflex)
        this.trigQ.push({
          id: this.newId('t'),
          ctrl: me,
          source: ctx.source ?? '',
          name: ctx.name.replace(/ trigger$/, ''),
          kws: ctx.kws,
          trig: { on: 'reflex', modes: [e.after] },
        });
      else this.run(e.after.effects, ctx);
    };
    const pick = (
      prompt: string,
      opts: { id: string; label: string }[],
      cb: (id: string) => void,
      next: () => void,
    ) => {
      const done = (id: string) => {
        cb(id);
        next();
      };
      if (opts.length === 1) done(opts[0].id);
      else this.choose(me, prompt, opts, 1, 1, ([id]) => done(id));
    };
    const take = (from: Card[], id: string) =>
      from.splice(
        from.findIndex(x => x.id === id),
        1,
      )[0];
    const steps: ((next: () => void) => void)[] = [];
    if (c.mana)
      steps.push(next => {
        this.pay(me, plan()!);
        this.event(`${pl.name} pays ${costText(c.mana)}.`);
        next();
      });
    if (c.life)
      steps.push(next => {
        this.life(me, -c.life);
        next();
      });
    const opts = (ps: Perm[]) => ps.map(p => ({ id: p.id, label: this.label(p) }));
    if (c.sac)
      steps.push(next =>
        pick('Choose a permanent to sacrifice.', opts(sacs), id => this.leave(this.perm(id)!, 'graveyard'), next),
      );
    if (c.discard)
      steps.push(next =>
        pick(
          'Discard a card.',
          this.cardOpts(pl.hand),
          id => {
            pl.graveyard.push(take(pl.hand, id));
            this.event(`${pl.name} discards a card.`);
          },
          next,
        ),
      );
    if (c.exileHand)
      steps.push(next =>
        pick(
          'Exile a card from your hand.',
          this.cardOpts(pl.hand),
          id => {
            const x = take(pl.hand, id);
            pl.exile.push(x);
            const src = this.perm(ctx.source);
            if (src) (src.held ??= []).push(x);
            this.event(`${pl.name} exiles ${x.name} from their hand.`);
          },
          next,
        ),
      );
    if (c.exileGy)
      steps.push(next =>
        pick(
          'Exile a card from your graveyard.',
          this.cardOpts(pl.graveyard),
          id => {
            const x = take(pl.graveyard, id);
            pl.exile.push(x);
            this.event(`${pl.name} exiles ${x.name} from their graveyard.`);
          },
          next,
        ),
      );
    const go = (i: number): void => (i === steps.length ? then() : steps[i](() => this.queue.unshift(() => go(i + 1))));
    if (!e.may) return go(0);
    this.choose(
      me,
      `${ctx.name}: ${e.text}`,
      [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      1,
      1,
      ([id]) => {
        if (id === 'yes') go(0);
      },
    );
  }

  // CR 702.21a: when a permanent with ward becomes the target of an opponent's spell or ability, a trigger goes on
  // the stack above it that counters it unless that opponent pays the ward cost.
  protected wardTriggers(item: StackItem) {
    for (const t of new Set(item.targets)) {
      if (this.perm(t)) this.emit('targeted', { perm: this.perm(t), by: item.ctrl });
      const p = this.perm(t),
        n = p && p.ctrl !== item.ctrl ? this.d(p).ward : 0;
      const alt = p && p.ctrl !== item.ctrl && this.d(p).wardAlt;
      if (p && alt) {
        // Ward with a cost that is not mana: the card supplies how it is paid.
        const text = `Counter ${item.name} unless its controller pays the ward cost: ${alt.text}.`;
        const counter = (ctx: Ctx) => this.exec({ op: 'counter', id: item.id }, ctx);
        this.stack.push({
          id: this.newId('s'),
          ctrl: p.ctrl,
          name: `${this.d(p).name} ward trigger`,
          kind: 'ability',
          mode: {
            text,
            targets: [],
            effects: [{ op: 'fn', fn: (g: any, ctx: Ctx) => alt.pay(g, item.ctrl, () => counter(ctx)) }],
          },
          targets: [],
          source: p.id,
          text,
        });
        this.event(`${this.label(p)}'s ward triggers: ${text}`);
      }
      if (!p || !n) continue;
      const text = `Counter ${item.name} unless its controller pays {${n}}.`;
      this.stack.push({
        id: this.newId('s'),
        ctrl: p.ctrl,
        name: `${this.d(p).name} ward trigger`,
        kind: 'ability',
        mode: { text, targets: [], effects: [{ op: 'counter', id: item.id, unless: n }] },
        targets: [],
        source: p.id,
        text,
      });
      this.event(`${this.label(p)}'s ward triggers: ${text}`);
    }
  }

  protected placeTrigger() {
    const who = this.trigQ.some(x => x.ctrl === this.active) ? this.active : 1 - this.active;
    const mine = this.trigQ.filter(x => x.ctrl === who);
    const differ = new Set(mine.map(x => x.name + x.trig.modes.map(m => m.text).join())).size > 1; // identical triggers need no ordering
    if (differ && !mine.every(x => x.ordered)) {
      return this.choose(
        who,
        'Several of your abilities triggered at once. List all of them in the order they go on the stack: the first you list goes on first and resolves last.',
        mine.map(x => ({ id: x.id, label: `${x.name}: ${x.trig.modes.map(m => m.text).join(' / ')}` })),
        mine.length,
        mine.length,
        ids => {
          for (const x of mine) x.ordered = true;
          this.trigQ = [...ids.map(id => mine.find(x => x.id === id)!), ...this.trigQ.filter(x => x.ctrl !== who)];
        },
      );
    }
    const t = mine[0];
    this.trigQ.splice(this.trigQ.indexOf(t), 1);
    const self = this.perm(t.source);
    const modes = t.trig.modes.filter(m => !m.ok || m.ok(this, self, t.ctrl));
    if (!modes.length) return;
    const put = (mode: Mode, targets: (string | null)[]) => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: t.ctrl,
        name: `${t.name} trigger`,
        kind: 'ability',
        mode,
        targets,
        source: t.source,
        text: mode.text,
        ev: t.ev,
      });
      this.event(
        `${t.name}'s triggered ability goes on the stack: ${mode.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      if (modes.length > 1) (this as any).dilemma(t.ctrl);
      this.passes = 0;
      this.prio = this.active;
    };
    if (modes.length === 1 && !modes[0].targets.length) return put(modes[0], []);
    if (!this.targetable(modes, t.ctrl, t.source))
      return this.event(`${t.name}'s triggered ability has no legal targets and is removed.`);
    // One mode whose every target is required and has a single candidate leaves nothing to decide.
    const views = this.modeViews(modes, t.ctrl, t.source);
    const only = views[0].targets.map((x: any) => x.candidates[0]);
    if (
      !this.fullControl &&
      views.length === 1 &&
      views[0].targets.every((x: any) => !x.optional && x.candidates.length === 1)
    ) {
      try {
        return put(modes[0], this.checkTargets(modes[0], only, t.ctrl, t.source));
      } catch (e) {
        if (!(e instanceof RuleError)) throw e; // for example two slots that would need the same permanent
      }
    }
    this.pending = {
      player: t.ctrl,
      kind: 'targets',
      prompt: `${t.name} triggered. Choose ${modes.length > 1 ? 'a mode and ' : ''}targets.`,
      data: { modes: views },
      answer: a => {
        const mode = this.modeOf(modes, a.mode);
        put(mode, this.checkTargets(mode, a.targets, t.ctrl, t.source));
      },
    };
  }
}
