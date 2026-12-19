// What a player with priority can do: play a land, cast, activate, cycle, pass. Also resolving the stack.

import type { Cost } from '../cards.ts';
import { type Activated, type CardDef, def, type Effect, type Mode } from '../cards.ts';
import { Effects } from './effects.ts';
import { type Card, type Ctx, costText, err, type Perm, RuleError, type StackItem } from './types.ts';

type Permit = {
  c: Card;
  zone: Card[];
  more?: number; // costs this much more generic mana
  free?: boolean;
  any?: boolean; // mana of any type can be spent
  finality?: boolean; // the permanent enters with a finality counter
  landOnly?: boolean;
  spellOnly?: boolean;
  once?: Perm; // the permanent whose once-a-turn permission this uses
  cost?: Cost; // an alternative cost, such as flashback
  exile?: boolean; // the spell is exiled as it leaves the stack
};

export class Actions extends Effects {
  protected sorceryTime(pi: number) {
    return this.active === pi && (this.step === 'main1' || this.step === 'main2') && !this.stack.length;
  }

  protected inHand(pi: number, id: any): Card {
    const c = this.players[pi].hand.find(c => c.id === id || c.name === id);
    if (!c) throw err('card_not_in_hand', `You have no card "${id}" in your hand.`);
    return c;
  }

  // Every card this player may play from somewhere other than their hand, and on what terms.
  protected permits(pi: number): Permit[] {
    const pl = this.players[pi],
      out: Permit[] = [];
    for (const o of this.players)
      for (const c of o.exile) {
        const x = this.playable.get(c.id);
        if (x?.by === pi) out.push({ c, zone: o.exile, more: x.more, free: x.free, any: x.any });
      }
    for (const c of pl.graveyard) {
      const d = def(c.name);
      if (d.castFrom === 'graveyard') out.push({ c, zone: pl.graveyard, finality: true, spellOnly: true });
      const fb = d.flashback ?? (this.flash.get(c.id) === this.turn ? d.cost : undefined);
      if (fb) out.push({ c, zone: pl.graveyard, cost: fb, exile: true, spellOnly: true });
    }
    for (const c of pl.exile)
      if (def(c.name).castFrom === 'exile' && !this.playable.has(c.id))
        out.push({ c, zone: pl.exile, spellOnly: true });
    for (const s of this.bf) if (s.ctrl === pi) out.push(...(this.d(s).h?.permit?.(this, s, pi) ?? []));
    return out;
  }

  // Finds a card the player may play: in their hand, or elsewhere while an effect allows it.
  protected holding(pi: number, id: any): Permit {
    const x = this.permits(pi).find(x => x.c.id === id || x.c.name === id);
    return x ?? { c: this.inHand(pi, id), zone: this.players[pi].hand };
  }

  protected landLimit(pi: number) {
    return (
      1 +
      this.has(pi, 'extraLand') +
      (this.players[pi].stats.extraLand ?? 0) +
      this.bf.filter(p => p.ctrl === pi && p.note === 'extraLand').length
    );
  }

  protected playLand(pi: number, a: any) {
    const held = this.holding(pi, a.card),
      { c, zone } = held;
    if (!def(c.name).types.includes('land')) throw err('not_a_land', `${c.name} is not a land. Use "cast".`);
    if (!this.sorceryTime(pi))
      throw err('timing', 'You can play a land only during your own main phase while the stack is empty.');
    const pl = this.players[pi];
    if (held.spellOnly) throw err('not_a_spell', `${c.name} can only be cast from there, and a land is not cast.`);
    if (pl.landPlayed >= this.landLimit(pi)) throw err('land_limit', 'You have already played a land this turn.');
    if (held.once) held.once.used.permit = this.turn;
    pl.landPlayed++;
    zone.splice(zone.indexOf(c), 1);
    this.playable.delete(c.id);
    this.arrive(c, pi);
    this.passes = 0;
  }

  protected spellModes(d: CardDef): Mode[] {
    if (d.modes) return d.modes;
    return [{ text: d.text, targets: d.enchant ? [{ zone: 'bf', filter: d.enchant }] : [], effects: [] }];
  }

  // Creatures that can pay for beam me up by returning to hand.
  protected beamable(pi: number, d: CardDef) {
    return this.bf.filter(
      p =>
        p.ctrl === pi &&
        this.isCreature(p) &&
        !this.bf.some(s => s.attached === p.id && this.d(s).flags?.includes('freeze')) &&
        (d.beam || !this.d(p).flags?.includes('scotty')),
    );
  }
  // Effects that stop every spell and every ability that is not a mana ability.
  protected locked() {
    const spell = this.stack.find(
      s =>
        s.kind === 'spell' &&
        s.card &&
        this.has(s.ctrl, 'splitSecond') &&
        /instant|sorcery/.test(def(s.card.name).types.join()),
    );
    if (spell) return `${spell.name} has split second: nothing can be cast or activated while it is on the stack.`;
    if (/Combat|declare/.test(this.step) && this.bf.some(p => this.d(p).flags?.includes('noSpellsInCombat')))
      return 'During combat, players cannot cast spells or activate abilities that are not mana abilities.';
    return null;
  }

  protected castCheck(pi: number, c: Card, beam: boolean) {
    const d = def(c.name);
    const lock = this.locked() ?? d.h?.castable?.(this, pi);
    if (lock) throw err('timing', lock);
    if (d.types.includes('land')) throw err('not_a_spell', `${c.name} is a land. Use "play_land".`);
    if (!d.supported) throw err('unsupported_card', `${c.name} is not implemented by this engine.`);
    // Scotty: during your main phase, each card in your graveyard has beam me up for its own mana cost.
    const scotty = this.has(pi, 'scotty') && this.active === pi && (this.step === 'main1' || this.step === 'main2');
    if (beam && !d.beam && !scotty) throw err('no_beam', `${c.name} has no beam me up cost.`);
    if (!d.types.includes('instant') && !d.keywords.includes('flash') && !this.sorceryTime(pi))
      throw err('timing', `${c.name} can be cast only during your own main phase while the stack is empty.`);
    return { d, cost: beam ? (d.beam ?? d.cost) : d.cost, modes: this.spellModes(d) };
  }

  // The full price of a spell: kicker, X, extra or reduced costs, and what must be sacrificed.
  protected price(pi: number, d: CardDef, base: Cost, a: any, held: Permit | undefined, targets: (string | null)[]) {
    const x = d.cost.x ? a.x : 0;
    if (d.cost.x && (!Number.isInteger(x) || x < 0))
      throw err('bad_action', `${d.name} has X in its cost. Send "x" with the value you choose (0 or more).`);
    if (a.kicked && !d.kicker) throw err('bad_action', `${d.name} has no kicker.`);
    const kicked = !!a.kicked;
    const want = d.addSac ?? (kicked ? d.kicker!.sac : undefined);
    const sac = want ? this.perm(a.sacrifice) : undefined;
    if (want && (!sac || sac.ctrl !== pi || !this.matches({ ...want, ctrl: undefined }, sac, pi)))
      throw err(
        'bad_action',
        `${d.name} needs "sacrifice" set to a permanent you control that fits its ${d.addSac ? 'additional' : 'kicker'} cost.`,
      );
    const k = kicked ? d.kicker!.mana : undefined;
    // Static effects of permanents that make spells cost more or less, for either player.
    const tax = this.bf.reduce((n, s) => n + (this.d(s).h?.tax?.(this, s, pi, d) ?? 0), 0);
    const less = (d.h?.less?.(this, pi, targets, kicked) ?? 0) - tax;
    const any = held?.any ? base.pips.length : 0; // mana of any type may be spent
    const cost: Cost = held?.free
      ? { generic: 0, pips: [] }
      : {
          generic: Math.max(0, base.generic + (k?.generic ?? 0) + (held?.more ?? 0) + x + any - less),
          pips: [...(any ? [] : base.pips), ...(k?.pips ?? [])],
        };
    return { x, kicked, sac, cost };
  }

  protected cast(pi: number, a: any) {
    const pl = this.players[pi];
    const beam = a.beam !== undefined;
    const held = beam ? undefined : this.holding(pi, a.card);
    const c = beam ? pl.graveyard.find(c => c.id === a.card || c.name === a.card) : held!.c;
    if (!c) throw err('card_not_in_graveyard', `You have no card "${a.card}" in your graveyard to beam up.`);
    const { d, cost: base, modes } = this.castCheck(pi, c, beam);
    const returned = beam ? this.perm(a.beam) : undefined;
    if (beam && (!returned || returned.ctrl !== pi || !this.isCreature(returned)))
      throw err(
        'beam_cost',
        'Beam me up needs "beam" set to a creature you control, which returns to its owner\'s hand.',
      );
    if (returned && !this.beamable(pi, d).includes(returned))
      throw err('beam_cost', `${this.label(returned)} can't be beamed up.`);
    const mode = this.modeOf(modes, a.mode);
    const targets = this.checkTargets(mode, a.targets, pi);
    const { x, kicked, sac, cost } = this.price(pi, d, held?.cost ?? base, a, held, targets);
    const bad = d.h?.check?.(this, pi, { x, kicked, targets });
    if (bad) throw err('illegal_target', bad);
    const exclude = [...(returned ? [returned.id] : []), ...(sac ? [sac.id] : [])];
    const plan = this.plan(
      pi,
      cost,
      0,
      exclude,
      ['hand']
        .filter(() => !held)
        .concat(d.flags?.includes('convoke') ? 'convoke' : [], d.types)
        .join(' '),
    );
    if (!plan)
      throw err('insufficient_mana', `You cannot pay ${costText(cost)} for ${c.name} with your untapped mana sources.`);
    this.pay(pi, plan);
    if (returned) this.leave(returned, 'hand');
    const paid = sac ? { def: this.d(sac), subtypes: this.subtypes(sac) } : undefined;
    if (sac) this.leave(sac, 'graveyard');
    const zone = beam ? pl.graveyard : held!.zone;
    zone.splice(zone.indexOf(c), 1);
    this.playable.delete(c.id);
    if (held?.once) held.once.used.permit = this.turn;
    this.casts[pi]++;
    this.bump(pi, 'spells');
    if (!d.types.includes('creature')) this.bump(pi, 'noncreature');
    this.stack.push({
      id: this.newId('s'),
      ctrl: pi,
      name: c.name,
      kind: 'spell',
      card: c,
      mode,
      targets,
      exileAfter: beam || held?.exile,
      flashback: !!held?.exile,
      text: mode.text,
      x,
      kicked,
      paid,
      finality: held?.finality,
      // ponytail: sunburst counts the colours the tapped sources could have made, capped at the mana spent.
      colors: Math.min(plan.length, new Set(plan.flatMap(u => u.colors.filter(k => k !== 'C'))).size),
    });
    const item = this.stack.at(-1)!;
    this.event(
      `${pl.name} casts ${c.name}${beam ? ' from the graveyard with beam me up' : ''}${d.cost.x ? ` with X = ${x}` : ''}${kicked ? ' (kicked)' : ''}${mode.name ? ` (${mode.name})` : ''}${targets.some(Boolean) ? ` targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
    );
    this.afterCast(pi, item, modes.length > 1);
  }

  protected afterCast(pi: number, item: StackItem, modal: boolean) {
    const d = def(item.card!.name);
    if (this.players[pi].stats.nextNoCounter) {
      item.noCounter = true;
      this.players[pi].stats.nextNoCounter = 0;
    }
    this.wardTriggers(item);
    d.h?.onCast?.(this, item);
    if (!d.types.includes('creature')) this.emit('castNoncreature', { player: pi, item });
    this.emit('cast', { player: pi, item, d });
    if (modal) this.dilemma(pi);
    this.passes = 0;
  }

  protected dilemma(pi: number) {
    this.bump(pi, 'dilemmas');
    this.emit('dilemma', { player: pi });
  }

  // Casts a card without paying its mana cost while something else is resolving: asks for the mode and targets.
  castFree(pi: number, c: Card, o: { copy?: boolean; pay?: boolean } = {}) {
    const d = def(c.name);
    if (o.pay && !this.plan(pi, d.cost)) return false;
    const modes = this.spellModes(d).filter(m => m.targets.every(s => s.optional || this.candidates(s, pi).length));
    if (!d.supported || d.types.includes('land') || !modes.length) return false;
    const put = (mode: Mode, targets: (string | null)[]) => {
      if (o.pay) this.pay(pi, this.plan(pi, d.cost)!);
      if (!o.copy) this.take(c);
      this.casts[pi]++;
      this.bump(pi, 'spells');
      if (!d.types.includes('creature')) this.bump(pi, 'noncreature');
      this.stack.push({
        id: this.newId('s'),
        ctrl: pi,
        name: c.name,
        kind: 'spell',
        card: c,
        mode,
        targets,
        text: mode.text,
        x: 0,
        copy: o.copy,
      });
      this.event(
        `${this.pname(pi)} casts ${c.name}${o.pay ? '' : ' without paying its mana cost'}${targets.some(Boolean) ? ` targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
      );
      this.afterCast(pi, this.stack.at(-1)!, this.spellModes(d).length > 1);
    };
    if (modes.length === 1 && !modes[0].targets.length) put(modes[0], []);
    else
      this.pending = {
        player: pi,
        kind: 'targets',
        prompt: `Casting ${c.name} without paying its mana cost. Choose ${modes.length > 1 ? 'a mode and ' : ''}targets.`,
        data: { modes: this.modeViews(modes, pi) },
        answer: a => {
          const mode = this.modeOf(modes, a.mode);
          put(mode, this.checkTargets(mode, a.targets, pi));
        },
      };
    return true;
  }

  // Printed activated abilities, then equip, then station.
  abilities(p: Perm): Activated[] {
    const d = this.d(p),
      out = [...d.activated];
    if (d.equip)
      out.push({
        cost: { mana: d.equip },
        sorcery: true,
        text: `Equip ${costText(d.equip)}`,
        modes: [
          {
            text: 'Attach to target creature you control.',
            targets: [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } }],
            effects: [{ op: 'attach', t: 0 }],
          },
        ],
      });
    if (d.station?.at)
      out.push({
        cost: {},
        sorcery: true,
        text: `Station: tap another untapped creature you control to put charge counters equal to its power on this Spacecraft (creature at ${d.station.at}+).`,
        modes: [
          {
            text: 'Station',
            targets: [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you', other: true } }],
            effects: [],
          },
        ],
      });
    // Loyalty abilities that other permanents give to planeswalkers, and the spell of a prepared creature.
    if (d.types.includes('planeswalker'))
      for (const s of this.bf) if (s.ctrl === p.ctrl) out.push(...(this.d(s).pwGrant ?? []));
    if (d.prep && p.prepared)
      out.push({
        cost: { mana: d.prep.cost },
        sorcery: !d.prep.instant,
        prep: true,
        text: `Cast a copy of ${d.prep.name} ${d.prep.manaCost} (this creature becomes unprepared): ${d.prep.text}`,
        modes: d.prep.modes,
      });
    return out;
  }

  // CR-style "prepared": the creature's controller casts a copy of its spell, which unprepares the creature.
  protected castPrepared(pi: number, p: Perm, mode: Mode, targets: (string | null)[]) {
    const prep = this.d(p).prep!;
    p.prepared = false;
    this.casts[pi]++;
    this.bump(pi, 'spells');
    this.bump(pi, 'noncreature');
    this.stack.push({
      id: this.newId('s'),
      ctrl: pi,
      name: prep.name,
      kind: 'spell',
      card: { id: this.newId('c'), name: prep.name, owner: pi },
      mode,
      targets,
      text: mode.text,
      x: 0,
      copy: true,
      prepared: true,
    });
    this.event(
      `${this.pname(pi)} casts ${prep.name}, the prepared spell of ${this.label(p)}${targets.some(Boolean) ? `, targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
    );
    this.afterCast(pi, this.stack.at(-1)!, false);
  }

  protected activateCheck(pi: number, p: Perm, idx: number) {
    const ab = this.abilities(p)[idx];
    if (!ab) throw err('no_such_ability', `${this.label(p)} has no ability ${idx}.`);
    const lock = this.locked();
    if (lock) throw err('timing', lock);
    const loyal = ab.cost.loyalty !== undefined;
    if (
      (ab.sorcery || (loyal && !(this.players[pi].stats.jaceAnyTime && this.subtypes(p).includes('Jace')))) &&
      !this.sorceryTime(pi)
    )
      throw err('timing', 'That ability can be activated only during your own main phase while the stack is empty.');
    // CR 606.3: one loyalty ability of each planeswalker per turn.
    if (loyal && p.used.loyalty === this.turn)
      throw err('loyalty', `A loyalty ability of ${this.label(p)} has already been activated this turn.`);
    if (typeof ab.cost.loyalty === 'number' && (p.counters.loyalty ?? 0) + ab.cost.loyalty < 0)
      throw err('loyalty', `${this.label(p)} has ${p.counters.loyalty ?? 0} loyalty, too little for that ability.`);
    if (ab.once && p.used[`a${idx}`] === this.turn)
      throw err('once_per_turn', 'That ability has already been activated this turn.');
    const why = ab.only?.(this, p, pi);
    if (why) throw err('timing', why);
    if (ab.cost.extra && !ab.cost.extra.can(this, p, pi))
      throw err('cannot_pay', `You cannot pay the cost of that ability: ${ab.text}`);
    if (ab.cost.tap) {
      if (p.tapped) throw err('already_tapped', `${this.label(p)} is already tapped.`);
      if (this.isCreature(p) && p.sick && !this.kws(p).has('haste'))
        throw err('summoning_sick', `${this.label(p)} has summoning sickness and cannot use {T} abilities yet.`);
    }
    return ab;
  }

  protected abilityCost(pi: number, ab: Activated, source?: string): Cost {
    const m = ab.cost.mana ?? { generic: 0, pips: [] };
    return ab.cost.less ? { ...m, generic: Math.max(0, m.generic - this.amt(ab.cost.less, { ctrl: pi, source })) } : m;
  }

  // Abilities of cards that are in a hand, a graveyard or exile, such as "Discard this card:".
  protected cardAbilities(pi: number) {
    const pl = this.players[pi];
    const out = (['hand', 'graveyard'] as const).flatMap(zone =>
      pl[zone].flatMap(c =>
        (def(c.name).zoneAbs ?? [])
          .filter(z => z.zone === zone)
          .map((z, ability) => ({ c, zone: zone as string, ab: z.ab as Activated, ability })),
      ),
    );
    for (const o of this.players)
      for (const c of o.exile) {
        const x = this.exileAbs.get(c.id);
        if (x?.by === pi) out.push({ c, zone: 'exile', ab: x.ab, ability: 0 });
      }
    return out;
  }

  protected cardAbilityOk(pi: number, z: { c: Card; ab: Activated }) {
    const { ab, c } = z;
    if (this.locked()) return this.locked();
    if (ab.sorcery && !this.sorceryTime(pi))
      return 'That ability can be activated only during your own main phase while the stack is empty.';
    return (
      ab.only?.(this, { card: c }, pi) ??
      (ab.cost.extra && !ab.cost.extra.can(this, { card: c }, pi)
        ? `You cannot pay the cost of that ability: ${ab.text}`
        : null)
    );
  }

  protected activateCard(pi: number, a: any) {
    const z = this.cardAbilities(pi).find(
      z => (z.c.id === a.permanent || z.c.name === a.permanent) && z.ability === (a.ability ?? 0),
    );
    if (!z)
      throw err(
        'not_your_permanent',
        `You control no permanent "${a.permanent}", and no card of yours has that ability.`,
      );
    const { c, ab } = z,
      pl = this.players[pi];
    const why = this.cardAbilityOk(pi, z);
    if (why) throw err('timing', why);
    const mode = this.modeOf(ab.modes, a.mode);
    const targets = this.checkTargets(mode, a.targets, pi);
    const cost = this.abilityCost(pi, ab);
    const plan = this.plan(pi, cost);
    if (!plan) throw err('insufficient_mana', `You cannot pay ${costText(cost)} with your untapped mana sources.`);
    this.pay(pi, plan);
    if (ab.cost.card)
      this.move(c, ab.cost.card === 'discard' ? 'graveyard' : ab.cost.card === 'bottom' ? 'bottom' : 'exile');
    const paid: any = { card: c };
    const push = () => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: pi,
        name: `${c.name} ability`,
        kind: 'ability',
        mode,
        targets,
        text: mode.text,
        paid,
      });
      this.event(
        `${pl.name} activates ${c.name} from their ${z.zone}: ${ab.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      this.emit('activated', { player: pi, name: c.name });
      this.passes = 0;
    };
    if (ab.cost.extra) ab.cost.extra.pay(this, { card: c }, pi, paid, push);
    else push();
  }

  protected activate(pi: number, a: any) {
    const p = this.perm(a.permanent);
    if (!p) return this.activateCard(pi, a);
    if (p.ctrl !== pi) throw err('not_your_permanent', `You control no permanent "${a.permanent}".`);
    const idx = a.ability ?? 0;
    const ab = this.activateCheck(pi, p, idx);
    const station = ab.modes[0].text === 'Station';
    const mode = this.modeOf(ab.modes, a.mode);
    const targets = this.checkTargets(mode, a.targets, pi, p.id);
    const crew = station ? this.perm(targets[0])! : undefined;
    if (crew?.tapped) throw err('already_tapped', `${this.label(crew)} is already tapped and cannot station.`);
    const cost = this.abilityCost(pi, ab, p.id);
    const plan = this.plan(
      pi,
      cost,
      0,
      [p.id, ...(crew ? [crew.id] : [])],
      this.hasType(p, 'artifact') ? 'artifact' : undefined,
    );
    if (!plan) throw err('insufficient_mana', `You cannot pay ${costText(cost)} with your untapped mana sources.`);
    const lx = ab.cost.loyalty === 'X' ? a.x : 0;
    if (ab.cost.loyalty === 'X' && (!Number.isInteger(lx) || lx < 0 || lx > (p.counters.loyalty ?? 0)))
      throw err('loyalty', `Send "x" from 0 to ${p.counters.loyalty ?? 0}, the loyalty counters you remove.`);
    this.pay(pi, plan);
    if (ab.cost.tap) this.tap(p);
    if (ab.cost.sac) this.leave(p, 'graveyard');
    p.used[`a${idx}`] = this.turn;
    if (ab.cost.loyalty !== undefined) {
      const dl = ab.cost.loyalty === 'X' ? -lx : ab.cost.loyalty;
      p.used.loyalty = this.turn;
      if (dl > 0) this.putCounters(p, 'loyalty', dl);
      else p.counters.loyalty = (p.counters.loyalty ?? 0) + dl;
      this.bump(pi, 'loyalty');
      this.emit('loyalty', { player: pi, perm: p, removed: -dl });
    }
    if (ab.prep) return this.castPrepared(pi, p, mode, targets);
    let item: Mode = mode,
      tg = targets;
    if (crew) {
      this.tap(crew);
      item = {
        text: `Put ${this.power(crew)} charge counter(s) on ${this.d(p).name}.`,
        targets: [],
        effects: [{ op: 'counters', kind: 'charge', n: Math.max(0, this.power(crew)), t: 'self' }],
      };
      tg = [];
    }
    const name = this.d(p).name,
      label = this.label(p),
      paid: any = {};
    const push = () => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: pi,
        name: `${name} ability`,
        kind: 'ability',
        mode: item,
        targets: tg,
        source: p.id,
        text: item.text,
        paid,
        x: lx,
      });
      this.event(
        `${this.pname(pi)} activates ${label}: ${ab.text}${tg.some(Boolean) ? ` (targets ${tg.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      this.emit('activated', { player: pi, name });
      if (ab.modes.length > 1) this.dilemma(pi);
      this.passes = 0;
    };
    if (ab.cost.extra) ab.cost.extra.pay(this, p, pi, paid, push);
    else push();
  }

  protected cycle(pi: number, a: any) {
    const c = this.inHand(pi, a.card),
      d = def(c.name),
      pl = this.players[pi];
    if (!d.cycling) throw err('no_cycling', `${c.name} has no cycling ability.`);
    const plan = this.plan(pi, d.cycling.cost);
    if (!plan) throw err('insufficient_mana', `You cannot pay ${costText(d.cycling.cost)} to cycle ${c.name}.`);
    this.pay(pi, plan);
    pl.graveyard.push(pl.hand.splice(pl.hand.indexOf(c), 1)[0]);
    const eff: Effect = d.cycling.search ? { op: 'search', what: d.cycling.search, to: 'hand' } : { op: 'draw', n: 1 };
    this.stack.push({
      id: this.newId('s'),
      ctrl: pi,
      name: `${c.name} cycling`,
      kind: 'ability',
      mode: { text: 'cycling', targets: [], effects: [eff] },
      targets: [],
      text: 'cycling',
    });
    this.event(`${pl.name} cycles ${c.name}.`);
    this.passes = 0;
  }

  protected pass(pi: number) {
    if (++this.passes < 2) {
      this.prio = 1 - pi;
      return;
    }
    this.passes = 0;
    if (this.stack.length) {
      this.resolveTop();
      this.prio = this.active;
    } else this.prio = null;
  }

  protected resolveTop() {
    const item = this.stack.pop()!;
    const src = this.perm(item.source);
    const legal = item.targets.map((t, i) =>
      t && this.candidates(item.mode.targets[i], item.ctrl, item.source).includes(t) ? t : null,
    );
    const d = item.card && def(item.card.name);
    const done = () => {
      if (item.card && !item.copy)
        this.players[item.card.owner][item.exileAfter ? 'exile' : 'graveyard'].push(item.card);
    };
    if (item.targets.some(Boolean) && !legal.some(Boolean)) {
      this.event(`${item.name} has no legal targets left and does not resolve.`);
      return done();
    }
    this.event(`${item.name} resolves.`);
    if (item.kind === 'spell' && !d!.types.includes('instant') && !d!.types.includes('sorcery')) {
      const enter = (o: any = {}) =>
        this.enter(item.card!, item.ctrl, {
          attachTo: d!.enchant ? legal[0]! : undefined,
          token: item.copy,
          cast: { x: item.x, kicked: item.kicked, colors: item.colors },
          ...o,
          counters: { ...o.counters, ...(item.finality && { finality: 1 }) },
        });
      if (d!.h?.asEnters) d!.h.asEnters(this, item.ctrl, enter);
      else enter();
      return;
    }
    const ctx: Ctx = {
      ctrl: item.ctrl,
      targets: legal,
      source: item.source,
      name: item.name,
      kws: src ? this.kws(src) : new Set(d?.keywords ?? []),
      x: item.x,
      kicked: item.kicked,
      ev: item.ev,
      paid: item.paid,
      item,
    };
    this.queue.unshift(done);
    this.run(item.mode.effects, ctx);
  }

  legal(pi: number) {
    const pl = this.players[pi];
    const out = {
      lands: [] as string[],
      cast: [] as any[],
      beam: [] as any[],
      cycle: [] as any[],
      activate: [] as any[],
    };
    if (this.pending || this.prio !== pi || this.winner !== null) return out;
    const tryCast = (c: Card, beam: boolean) => {
      try {
        const { d, cost: base, modes } = this.castCheck(pi, c, beam);
        const held = beam ? undefined : this.permits(pi).find(x => x.c === c);
        if (held?.landOnly) return;
        const cost = this.price(
          pi,
          { ...d, cost: { ...d.cost, x: false }, addSac: undefined },
          held?.cost ?? base,
          {},
          held,
          [],
        ).cost;
        if (
          !this.plan(
            pi,
            cost,
            0,
            [],
            ['hand']
              .filter(() => !held)
              .concat(d.flags?.includes('convoke') ? 'convoke' : [], d.types)
              .join(' '),
          ) ||
          !this.targetable(modes, pi)
        )
          return;
        if (d.addSac && !this.bf.some(p => p.ctrl === pi && this.matches({ ...d.addSac, ctrl: undefined }, p, pi)))
          return;
        if (beam && !this.beamable(pi, d).length) return;
        (beam ? out.beam : out.cast).push({
          card: c.id,
          name: c.name,
          cost: (d.cost.x ? '{X}' : '') + costText(cost),
          modes: this.modeViews(modes, pi),
          ...(beam && { beamOptions: this.beamable(pi, d).map(p => p.id) }),
          ...(held && {
            from: held.zone === pl.graveyard ? 'graveyard' : held.zone === pl.library ? 'library' : 'exile',
          }),
          ...(d.cost.x && { x: 'send "x" with the value you choose; each X costs one more generic mana' }),
          ...(d.kicker && { kicker: `optional: send "kicked": true and pay ${d.kicker.text} as well` }),
          ...((d.addSac || d.kicker?.sac) && {
            sacrifice: `send "sacrifice" with the id of the permanent you sacrifice for this ${d.addSac ? 'additional' : 'kicker'} cost`,
            sacrificeOptions: this.bf
              .filter(p => p.ctrl === pi && this.matches({ ...(d.addSac ?? d.kicker!.sac), ctrl: undefined }, p, pi))
              .map(p => p.id),
          }),
        });
      } catch (e) {
        if (!(e instanceof RuleError)) throw e;
      }
    };
    const others = this.permits(pi);
    for (const c of [...pl.hand, ...others.map(x => x.c)]) {
      const d = def(c.name);
      if (d.types.includes('land')) {
        if (this.sorceryTime(pi) && pl.landPlayed < this.landLimit(pi) && !others.find(x => x.c === c)?.spellOnly)
          out.lands.push(c.id);
      } else tryCast(c, false);
      if (d.cycling && pl.hand.includes(c) && this.plan(pi, d.cycling.cost))
        out.cycle.push({ card: c.id, name: c.name, cost: costText(d.cycling.cost) });
    }
    for (const c of pl.graveyard) tryCast(c, true);
    for (const z of this.cardAbilities(pi)) {
      if (this.cardAbilityOk(pi, z)) continue;
      if (!this.plan(pi, this.abilityCost(pi, z.ab)) || !this.targetable(z.ab.modes, pi)) continue;
      out.activate.push({
        permanent: z.c.id,
        name: z.c.name,
        from: z.zone,
        ability: z.ability,
        text: z.ab.text,
        modes: this.modeViews(z.ab.modes, pi),
      });
    }
    for (const p of this.bf)
      if (p.ctrl === pi)
        this.abilities(p).forEach((ab, ability) => {
          try {
            this.activateCheck(pi, p, ability);
            if (
              !this.plan(
                pi,
                this.abilityCost(pi, ab, p.id),
                0,
                [p.id],
                this.hasType(p, 'artifact') ? 'artifact' : undefined,
              ) ||
              !this.targetable(ab.modes, pi, p.id)
            )
              return;
            const modes = this.modeViews(ab.modes, pi, p.id);
            if (ab.modes[0].text === 'Station') {
              modes[0].targets[0].candidates = modes[0].targets[0].candidates.filter(id => !this.perm(id)!.tapped);
              if (!modes[0].targets[0].candidates.length) return;
            }
            out.activate.push({
              permanent: p.id,
              name: this.d(p).name,
              ability,
              text: ab.text,
              modes,
              ...(ab.cost.loyalty === 'X' && { x: 'send "x" with the number of loyalty counters you remove' }),
            });
          } catch (e) {
            if (!(e instanceof RuleError)) throw e;
          }
        });
    return out;
  }

  protected hasActions(pi: number) {
    const l = this.legal(pi);
    return !!(l.lands.length || l.cast.length || l.beam.length || l.cycle.length || l.activate.length);
  }
}
