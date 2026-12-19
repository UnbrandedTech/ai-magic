// Moving things between zones, life and damage, the trigger queue, and asking a player to choose.
import { def } from '../cards.ts';
import { GameState } from './gameState.ts';
import { type Card, err, type Option, type Perm } from './types.ts';

export class Zones extends GameState {
  protected pay(playerIndex: number, plan: NonNullable<ReturnType<GameState['plan']>>) {
    const { pool } = this.players[playerIndex];
    this.players[playerIndex].pool = pool.filter((_, i) => !plan.some(unit => unit.poolIdx === i));
    for (const unit of plan) {
      if (unit.perm) {
        if (unit.sac) this.leave(unit.perm, 'graveyard');
        else this.tap(unit.perm);
      }
    }
  }

  tap(permanent: Perm) {
    if (!permanent.tapped) {
      permanent.tapped = true;
      this.emit('tapped', { perm: permanent });
    }
  }

  draw(playerIndex: number, n: number, quiet = false) {
    const player = this.players[playerIndex];
    const count = quiet ? n : n * 2 ** this.has(playerIndex, 'drawDouble');
    for (let i = 0; i < count; i += 1) {
      const card = player.library.shift();
      if (!card) {
        player.drewEmpty = true;
        break;
      }
      player.hand.push(card);
      this.bump(playerIndex, 'drawn');
      if (!quiet) this.emit('draw', { player: playerIndex });
    }
    if (!quiet) this.event(`${player.name} draws ${count} card${count === 1 ? '' : 's'}.`);
  }

  life(playerIndex: number, n: number) {
    if (!n) return;
    this.players[playerIndex].life += n;
    this.event(
      `${this.pname(playerIndex)} ${n > 0 ? 'gains' : 'loses'} ${Math.abs(n)} life (now ${this.players[playerIndex].life}).`,
    );
    this.bump(playerIndex, n > 0 ? 'lifeGained' : 'lifeLost', Math.abs(n));
    if (n > 0) this.emit('gainLife', { player: playerIndex });
  }

  enter(
    card: Card,
    ctrl: number,
    options: {
      tapped?: boolean;
      attachTo?: string;
      token?: boolean;
      counters?: Record<string, number>;
      as?: string;
      cast?: Perm['cast'];
    } = {},
  ) {
    let entering = card;
    if (options.token && this.has(ctrl, 'tokensIllusion')) entering = { ...card, name: 'Illusion artifact 3/3' };
    if (options.token && def(entering.name).types.includes('artifact') && this.has(ctrl, 'artifactTokensDragons')) {
      entering = { ...entering, name: 'Dragon 5/5 flying' };
    }
    const cardDef = def(options.as ?? entering.name);
    const land = cardDef.types.includes('land');
    const permanent: Perm = {
      id: this.newId('p'),
      card: entering,
      ctrl,
      tapped:
        !(land && this.has(ctrl, 'landsUntapped')) &&
        !!(
          options.tapped ||
          cardDef.entersTapped ||
          this.lands(ctrl).length < (cardDef.tappedUnlessLands ?? 0) ||
          (cardDef.tappedUnless &&
            !this.battlefield.some(x => x.ctrl === ctrl && this.hasType(x, cardDef.tappedUnless!)))
        ),
      sick: true,
      damage: 0,
      dt: false,
      counters: {},
      mods: [],
      attached: options.attachTo,
      token: !!options.token,
      used: { entered: this.turn },
      as: options.as,
      cast: options.cast,
    };
    this.put(permanent);
    this.event(`${this.label(permanent)} enters the battlefield under ${this.pname(ctrl)}'s control.`);
    for (const [k, n] of Object.entries(options.counters ?? {})) this.putCounters(permanent, k, n);
    if (cardDef.loyalty) this.putCounters(permanent, 'loyalty', cardDef.loyalty);
    if (cardDef.prep?.enters) permanent.prepared = true;
    for (const source of [...this.holders('h:enters')]) {
      if (source !== permanent) this.defOf(source).h?.enters?.(this, source, permanent);
    }
    cardDef.h?.entering?.(this, permanent);
    if (cardDef.subtypes.includes('Equipment') || cardDef.subtypes.includes('Spacecraft')) this.bump(ctrl, 'gear');
    this.emit('etb', { perm: permanent });
    if (!permanent.tapped) this.emit('etbUntapped', { perm: permanent });
    if (land) this.emit('landfall', { perm: permanent });
    if (this.isCreature(permanent)) this.emit('creatureEnters', { perm: permanent });
    this.emit('enters', { perm: permanent });
    if (cardDef.saga) this.putCounters(permanent, 'lore', 1);
    return permanent;
  }

  lands(ctrl: number) {
    return this.battlefield.filter(
      permanent => permanent.ctrl === ctrl && this.defOf(permanent).types.includes('land'),
    );
  }

  // A permanent arriving from somewhere its controller chose to put it: asks any "as this enters" question first.
  protected arrive(card: Card, ctrl: number) {
    const n = def(card.name).payOrTapped;
    if (!n || this.players[ctrl].life < n) {
      this.enter(card, ctrl, { tapped: !!n });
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
        if (id === 'pay') this.life(ctrl, -n);
        this.enter(card, ctrl, { tapped: id !== 'pay' });
      },
    );
  }

  // Every counter goes through here, so effects that change how many are put have one place to act.
  putCounters(permanent: Perm, kind: string, n: number) {
    if (n <= 0) return;
    let count = n;
    for (const source of [...this.holders('h:counters')]) {
      count = this.defOf(source).h?.counters?.(this, source, permanent, kind, count) ?? count;
    }
    count += this.players[permanent.ctrl].stats.extraCounters ?? 0;
    permanent.counters[kind] = (permanent.counters[kind] ?? 0) + count;
    this.emit('countersPut', { perm: permanent, kind, n: count });
    if (kind === 'lore') {
      this.event(`${this.label(permanent)} has ${permanent.counters.lore} lore counter(s).`);
      this.emit('chapter', { perm: permanent, n: permanent.counters.lore });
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

  leave(permanent: Perm, destination: 'graveyard' | 'hand' | 'exile' | 'top' | 'bottom') {
    const wasCreature = this.isCreature(permanent);
    // A finality counter, or "if it would die this turn, exile it instead".
    const exiledInstead =
      destination === 'graveyard' &&
      (permanent.counters.finality || this.own(permanent).some(boost => boost.kws.includes('exile instead')));
    const to = exiledInstead ? 'exile' : destination;
    this.drop(permanent);
    let outcome = `is put on the ${to} of its owner's library`;
    if (to === 'graveyard') outcome = wasCreature ? 'dies' : 'is put into the graveyard';
    else if (to === 'hand') outcome = "returns to its owner's hand";
    else if (to === 'exile') outcome = 'is exiled';
    this.event(`${this.label(permanent)} ${outcome}.`);
    const owner = this.players[permanent.card.owner];
    if (!permanent.token) {
      if (to === 'top') owner.library.unshift(permanent.card);
      else if (to === 'bottom') owner.library.push(permanent.card);
      else owner[to].push(permanent.card);
    }
    if (to === 'hand') this.bump(permanent.card.owner, 'bounced');
    for (const apply of permanent.onLeave ?? []) apply();
    this.emit('leaves', { perm: permanent, to }, permanent);
    if (wasCreature && to === 'graveyard') {
      this.bump(0, 'died');
      this.bump(1, 'died');
      for (const on of ['dies', 'otherCreatureDies', 'creatureDies']) this.emit(on, { perm: permanent }, permanent);
    }
  }

  // CR 701.8: destruction, which indestructible and a few replacement effects stop.
  destroy(permanent: Perm) {
    if (this.kws(permanent).has('indestructible')) return;
    if (
      (permanent.counters['+1/+1'] ?? 0) > 0 &&
      this.isCreature(permanent) &&
      this.flagged('shieldCounters').some(source => source !== permanent && source.ctrl === permanent.ctrl)
    ) {
      delete permanent.counters['+1/+1'];
      permanent.damage = 0;
      permanent.dt = false;
      this.event(`${this.label(permanent)} loses its +1/+1 counters instead of being destroyed.`);
      return;
    }
    this.leave(permanent, 'graveyard');
  }

  protected damagePerm(permanent: Perm, n: number, srcKws: Set<string>, srcCtrl: number) {
    if (n <= 0) return;
    let dealt = n;
    if (!this.inCombatDamage && permanent.ctrl !== srcCtrl) dealt += this.has(srcCtrl, 'noncombatPlus1');
    // CR 120.3c: damage dealt to a planeswalker removes that many loyalty counters from it.
    if (!this.isCreature(permanent)) {
      if (!this.hasType(permanent, 'planeswalker')) return;
      permanent.counters.loyalty = Math.max(0, (permanent.counters.loyalty ?? 0) - dealt);
      if (srcKws.has('lifelink')) this.life(srcCtrl, dealt);
      this.event(`${this.label(permanent)} takes ${dealt} damage and has ${permanent.counters.loyalty} loyalty.`);
      return;
    }
    permanent.damage += dealt;
    this.emit('damaged', { perm: permanent, n: dealt });
    if (srcKws.has('deathtouch')) permanent.dt = true;
    if (srcKws.has('lifelink')) this.life(srcCtrl, dealt);
    this.event(`${this.label(permanent)} takes ${dealt} damage.`);
  }

  protected damagePlayer(playerIndex: number, n: number, srcKws: Set<string>, srcCtrl: number) {
    if (n <= 0 || this.players[playerIndex].stats.prevent) return;
    let dealt = n;
    if (!this.inCombatDamage && playerIndex !== srcCtrl) dealt += this.has(srcCtrl, 'noncombatPlus1');
    this.life(playerIndex, -dealt);
    if (srcKws.has('lifelink')) this.life(srcCtrl, dealt);
    if (!this.inCombatDamage) {
      this.bump(playerIndex, 'noncombat');
      this.emit('noncombatDamage', { player: playerIndex });
    }
  }

  // Whether a trigger with no `when` test of its own answers this event when it is on this permanent.
  protected hearsByDefault(on: string, permanent: Perm, event: any): boolean {
    if (['etb', 'etbUntapped', 'chapter', 'dies', 'attacks', 'tapped'].includes(on)) return event.perm === permanent;
    if (['landfall', 'creatureEnters'].includes(on)) return event.perm!.ctrl === permanent.ctrl;
    if (on === 'otherCreatureDies') return event.perm !== permanent;
    if (on === 'creatureDies') return true;
    if (on === 'equippedAttacks') return permanent.attached === event.perm!.id;
    return event.player === permanent.ctrl;
  }

  emit(on: string, event: any, extra?: Perm) {
    if (
      ['etb', 'etbUntapped', 'creatureEnters', 'enters'].includes(on) &&
      (this.isCreature(event.perm) || this.hasType(event.perm, 'artifact')) &&
      this.flagged('noEtbTriggers').length
    ) {
      return;
    }
    for (const trigger of this.turnTrigs) {
      if (trigger.on === on && trigger.test(event)) {
        this.stackFnLater(trigger.ctrl, trigger.name, trigger.text, () => trigger.fn(event));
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
              ev: { ...event, card },
            });
          }
        }
      }
    }
    // Only the permanents with an ability that triggers on this event, plus the one that has just left.
    const heard = [...this.holders(`on:${on}`)];
    for (const permanent of extra && !heard.includes(extra) ? [...heard, extra] : heard) {
      this.defOf(permanent).triggers.forEach((trig, i) => {
        if (trig.on !== on) return;
        if (trig.chapters && !(event.perm === permanent && trig.chapters.includes(event.n))) return;
        const ok = trig.when ? trig.when(this, permanent, event) : this.hearsByDefault(on, permanent, event);
        if (!ok) return;
        if (trig.once) {
          if (permanent.used[`t${i}`] === this.turn) return;
          permanent.used[`t${i}`] = this.turn;
        }
        let times = 1;
        for (const source of this.holders('h:trigX')) {
          times += this.defOf(source).h?.trigX?.(this, source, permanent, on) ?? 0;
        }
        for (let k = 0; k < times; k += 1) {
          this.trigQ.push({
            id: this.newId('t'),
            ctrl: permanent.ctrl,
            source: permanent.id,
            name: this.defOf(permanent).name,
            trig,
            kws: this.kws(permanent),
            ev: event,
          });
        }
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
    callback: (ids: string[]) => void,
    ask = false,
  ) {
    // A choice with nothing to choose is made for the player, unless the prompt itself shows them something.
    if (!ask && !this.fullControl && min === max && options.length === min) {
      callback(options.map(option => option.id));
      return;
    }
    this.pending = {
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
    };
  }

  protected cardOpts = (cards: Card[]): Option[] => cards.map(card => ({ id: card.id, label: card.name }));

  protected discard(playerIndex: number, n: number) {
    const player = this.players[playerIndex];
    const count = Math.min(n, player.hand.length);
    if (!count) return;
    this.choose(playerIndex, `Discard ${count} card(s).`, this.cardOpts(player.hand), count, count, ids =>
      this.discardCards(
        playerIndex,
        player.hand.filter(card => ids.includes(card.id)),
      ),
    );
  }

  discardCards(playerIndex: number, cards: Card[]) {
    const player = this.players[playerIndex];
    const held = cards.filter(card => player.hand.includes(card));
    if (!held.length) return;
    player.hand = player.hand.filter(card => !held.includes(card));
    player.graveyard.push(...held);
    this.event(`${player.name} discards ${held.map(card => card.name).join(', ')}.`);
    this.bump(playerIndex, 'discarded', held.length);
    this.emit('discard', { player: playerIndex, n: held.length });
    for (const card of held) this.emit('discarded', { player: playerIndex, card });
  }
}
