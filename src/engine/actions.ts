// What a player with priority can do: play a land, cast, activate, cycle, pass. Also resolving the stack.

import type { Activated, CardDef, Cost, Effect, Mode } from '../cards.ts';
import { def } from '../cards.ts';
import { Effects } from './effects.ts';
import { type Card, type Ctx, costText, err, type Perm, type Permit, RuleError, type StackItem } from './types.ts';

export class Actions extends Effects {
  protected sorceryTime(playerIndex: number) {
    return this.active === playerIndex && (this.step === 'main1' || this.step === 'main2') && !this.stack.length;
  }

  protected inHand(playerIndex: number, id: any): Card {
    const card = this.players[playerIndex].hand.find(entry => entry.id === id || entry.name === id);
    if (!card) throw err('card_not_in_hand', `You have no card "${id}" in your hand.`);
    return card;
  }

  // Every card this player may play from somewhere other than their hand, and on what terms. The permissions
  // come from three places: effects that handed one out, what the card itself says, and permanents in play.
  protected permits(playerIndex: number): Permit[] {
    const player = this.players[playerIndex];
    const out: Permit[] = [];
    for (const owner of this.players) {
      for (const zone of ['exile', 'graveyard'] as const) {
        for (const card of owner[zone]) {
          const x = this.grants.get(card.id);
          if (x?.by === playerIndex && x.zone === zone) out.push({ ...x, c: card, zone: owner[zone] });
        }
      }
    }
    for (const card of player.graveyard) {
      const cardDef = def(card.name);
      if (cardDef.castFrom === 'graveyard') {
        out.push({ c: card, zone: player.graveyard, finality: true, spellOnly: true });
      }
      if (cardDef.flashback) {
        out.push({ c: card, zone: player.graveyard, cost: cardDef.flashback, exile: true, spellOnly: true });
      }
    }
    for (const card of player.exile) {
      if (def(card.name).castFrom === 'exile' && !this.grants.has(card.id)) {
        out.push({ c: card, zone: player.exile, spellOnly: true });
      }
    }
    for (const source of this.holders('h:permit')) {
      if (source.ctrl === playerIndex) out.push(...(this.defOf(source).h?.permit?.(this, source, playerIndex) ?? []));
    }
    return out;
  }

  // Finds a card the player may play: in their hand, or elsewhere while an effect allows it.
  protected holding(playerIndex: number, id: any): Permit {
    const x = this.permits(playerIndex).find(each => each.c.id === id || each.c.name === id);
    return x ?? { c: this.inHand(playerIndex, id), zone: this.players[playerIndex].hand };
  }

  protected landLimit(playerIndex: number) {
    return (
      1 +
      this.has(playerIndex, 'extraLand') +
      (this.players[playerIndex].stats.extraLand ?? 0) +
      this.battlefield.filter(permanent => permanent.ctrl === playerIndex && permanent.note === 'extraLand').length
    );
  }

  protected playLand(playerIndex: number, action: any) {
    const held = this.holding(playerIndex, action.card);
    const { c: card, zone } = held;
    if (!def(card.name).types.includes('land')) throw err('not_a_land', `${card.name} is not a land. Use "cast".`);
    if (!this.sorceryTime(playerIndex)) {
      throw err('timing', 'You can play a land only during your own main phase while the stack is empty.');
    }
    const player = this.players[playerIndex];
    if (held.spellOnly) throw err('not_a_spell', `${card.name} can only be cast from there, and a land is not cast.`);
    if (player.landPlayed >= this.landLimit(playerIndex)) {
      throw err('land_limit', 'You have already played a land this turn.');
    }
    if (held.once) held.once.used.permit = this.turn;
    player.landPlayed += 1;
    zone.splice(zone.indexOf(card), 1);
    this.grants.delete(card.id);
    this.arrive(card, playerIndex);
    this.passes = 0;
  }

  protected spellModes(cardDef: CardDef): Mode[] {
    if (cardDef.modes) return cardDef.modes;
    return [
      { text: cardDef.text, targets: cardDef.enchant ? [{ zone: 'bf', filter: cardDef.enchant }] : [], effects: [] },
    ];
  }

  // Creatures that can pay for beam me up by returning to hand.
  protected beamable(playerIndex: number, cardDef: CardDef) {
    return this.battlefield.filter(
      permanent =>
        permanent.ctrl === playerIndex &&
        this.isCreature(permanent) &&
        !this.flagged('freeze').some(source => source.attached === permanent.id) &&
        (cardDef.beam || !this.defOf(permanent).flags?.includes('scotty')),
    );
  }
  // Effects that stop every spell and every ability that is not a mana ability.
  protected locked() {
    const spell = this.stack.find(
      item =>
        item.kind === 'spell' &&
        item.card &&
        this.has(item.ctrl, 'splitSecond') &&
        /instant|sorcery/.test(def(item.card.name).types.join()),
    );
    if (spell) return `${spell.name} has split second: nothing can be cast or activated while it is on the stack.`;
    if (/Combat|declare/.test(this.step) && this.flagged('noSpellsInCombat').length) {
      return 'During combat, players cannot cast spells or activate abilities that are not mana abilities.';
    }
    return null;
  }

  protected castCheck(playerIndex: number, card: Card, beam: boolean) {
    const cardDef = def(card.name);
    const lock = this.locked() ?? cardDef.h?.castable?.(this, playerIndex);
    if (lock) throw err('timing', lock);
    if (cardDef.types.includes('land')) throw err('not_a_spell', `${card.name} is a land. Use "play_land".`);
    if (!cardDef.supported) throw err('unsupported_card', `${card.name} is not implemented by this engine.`);
    // Scotty: during your main phase, each card in your graveyard has beam me up for its own mana cost.
    const scotty =
      this.has(playerIndex, 'scotty') &&
      this.active === playerIndex &&
      (this.step === 'main1' || this.step === 'main2');
    if (beam && !cardDef.beam && !scotty) throw err('no_beam', `${card.name} has no beam me up cost.`);
    if (!cardDef.types.includes('instant') && !cardDef.keywords.includes('flash') && !this.sorceryTime(playerIndex)) {
      throw err('timing', `${card.name} can be cast only during your own main phase while the stack is empty.`);
    }
    return { d: cardDef, cost: beam ? (cardDef.beam ?? cardDef.cost) : cardDef.cost, modes: this.spellModes(cardDef) };
  }

  // The full price of a spell: kicker, X, extra or reduced costs, and what must be sacrificed.
  protected price(
    playerIndex: number,
    cardDef: CardDef,
    base: Cost,
    action: any,
    held: Permit | undefined,
    targets: (string | null)[],
  ) {
    const x = cardDef.cost.x ? action.x : 0;
    if (cardDef.cost.x && (!Number.isInteger(x) || x < 0)) {
      throw err('bad_action', `${cardDef.name} has X in its cost. Send "x" with the value you choose (0 or more).`);
    }
    if (action.kicked && !cardDef.kicker) throw err('bad_action', `${cardDef.name} has no kicker.`);
    const kicked = !!action.kicked;
    const want = cardDef.addSac ?? (kicked ? cardDef.kicker!.sac : undefined);
    const sac = want ? this.perm(action.sacrifice) : undefined;
    if (want && (!sac || sac.ctrl !== playerIndex || !this.matches({ ...want, ctrl: undefined }, sac, playerIndex))) {
      throw err(
        'bad_action',
        `${cardDef.name} needs "sacrifice" set to a permanent you control that fits its ${cardDef.addSac ? 'additional' : 'kicker'} cost.`,
      );
    }
    const k = kicked ? cardDef.kicker!.mana : undefined;
    // Static effects of permanents that make spells cost more or less, for either player.
    const tax = [...this.holders('h:tax')].reduce(
      (n, source) => n + (this.defOf(source).h?.tax?.(this, source, playerIndex, cardDef) ?? 0),
      0,
    );
    const less = (cardDef.h?.less?.(this, playerIndex, targets, kicked) ?? 0) - tax;
    const any = held?.any ? base.pips.length : 0; // mana of any type may be spent
    const cost: Cost = held?.free
      ? { generic: 0, pips: [] }
      : {
          generic: Math.max(0, base.generic + (k?.generic ?? 0) + (held?.more ?? 0) + x + any - less),
          pips: [...(any ? [] : base.pips), ...(k?.pips ?? [])],
        };
    return { x, kicked, sac, cost };
  }

  protected cast(playerIndex: number, action: any) {
    const player = this.players[playerIndex];
    const beam = action.beam !== undefined;
    const held = beam ? undefined : this.holding(playerIndex, action.card);
    const card = beam
      ? player.graveyard.find(entry => entry.id === action.card || entry.name === action.card)
      : held!.c;
    if (!card) throw err('card_not_in_graveyard', `You have no card "${action.card}" in your graveyard to beam up.`);
    const { d: cardDef, cost: base, modes } = this.castCheck(playerIndex, card, beam);
    const returned = beam ? this.perm(action.beam) : undefined;
    if (beam && (!returned || returned.ctrl !== playerIndex || !this.isCreature(returned))) {
      throw err(
        'beam_cost',
        'Beam me up needs "beam" set to a creature you control, which returns to its owner\'s hand.',
      );
    }
    if (returned && !this.beamable(playerIndex, cardDef).includes(returned)) {
      throw err('beam_cost', `${this.label(returned)} can't be beamed up.`);
    }
    const mode = this.modeOf(modes, action.mode);
    const targets = this.checkTargets(mode, action.targets, playerIndex);
    const { x, kicked, sac, cost } = this.price(playerIndex, cardDef, held?.cost ?? base, action, held, targets);
    const bad = cardDef.h?.check?.(this, playerIndex, { x, kicked, targets });
    if (bad) throw err('illegal_target', bad);
    const exclude = [...(returned ? [returned.id] : []), ...(sac ? [sac.id] : [])];
    const plan = this.plan(
      playerIndex,
      cost,
      0,
      exclude,
      ['hand']
        .filter(() => !held)
        .concat(cardDef.flags?.includes('convoke') ? 'convoke' : [], cardDef.types)
        .join(' '),
    );
    if (!plan) {
      throw err(
        'insufficient_mana',
        `You cannot pay ${costText(cost)} for ${card.name} with your untapped mana sources.`,
      );
    }
    this.pay(playerIndex, plan);
    if (returned) this.leave(returned, 'hand');
    const paid = sac ? { def: this.defOf(sac), subtypes: this.subtypes(sac) } : undefined;
    if (sac) this.leave(sac, 'graveyard');
    const zone = beam ? player.graveyard : held!.zone;
    const from = this.whereIs(card)?.name;
    zone.splice(zone.indexOf(card), 1);
    this.grants.delete(card.id);
    if (held?.once) held.once.used.permit = this.turn;
    this.casts[playerIndex] += 1;
    this.bump(playerIndex, 'spells');
    if (!cardDef.types.includes('creature')) this.bump(playerIndex, 'noncreature');
    this.stack.push({
      id: this.newId('s'),
      ctrl: playerIndex,
      name: card.name,
      kind: 'spell',
      card,
      mode,
      targets,
      exileAfter: beam || held?.exile,
      flashback: !!held?.exile,
      from,
      text: mode.text,
      x,
      kicked,
      paid,
      finality: held?.finality,
      // ponytail: sunburst counts the colours the tapped sources could have made, capped at the mana spent.
      colors: Math.min(plan.length, new Set(plan.flatMap(unit => unit.colors.filter(k => k !== 'C'))).size),
    });
    const item = this.stack.at(-1)!;
    this.event(
      `${player.name} casts ${card.name}${beam ? ' from the graveyard with beam me up' : ''}${cardDef.cost.x ? ` with X = ${x}` : ''}${kicked ? ' (kicked)' : ''}${mode.name ? ` (${mode.name})` : ''}${targets.some(Boolean) ? ` targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
    );
    this.afterCast(playerIndex, item, modes.length > 1);
  }

  protected afterCast(playerIndex: number, item: StackItem, modal: boolean) {
    const cardDef = def(item.card!.name);
    if (this.players[playerIndex].stats.nextNoCounter) {
      item.noCounter = true;
      this.players[playerIndex].stats.nextNoCounter = 0;
    }
    this.wardTriggers(item);
    cardDef.h?.onCast?.(this, item);
    // "When you cast this spell": a trigger of the card itself, which resolves before the spell does.
    if (cardDef.castTrig) {
      this.trigQ.push({
        id: this.newId('t'),
        ctrl: playerIndex,
        source: '',
        name: cardDef.name,
        trig: { on: 'castSelf', modes: cardDef.castTrig },
        kws: new Set(),
        ev: { player: playerIndex, item },
      });
    }
    if (!cardDef.types.includes('creature')) this.emit('castNoncreature', { player: playerIndex, item });
    this.emit('cast', { player: playerIndex, item, d: cardDef });
    if (modal) this.dilemma(playerIndex);
    this.passes = 0;
  }

  protected dilemma(playerIndex: number) {
    this.bump(playerIndex, 'dilemmas');
    this.emit('dilemma', { player: playerIndex });
  }

  // Casts a card without paying its mana cost while something else is resolving: asks for the mode and targets.
  castFree(playerIndex: number, card: Card, options: { copy?: boolean; pay?: boolean } = {}) {
    const cardDef = def(card.name);
    if (options.pay && !this.plan(playerIndex, cardDef.cost)) return false;
    const modes = this.spellModes(cardDef).filter(mode =>
      mode.targets.every(spec => spec.optional || this.candidates(spec, playerIndex).length),
    );
    if (!cardDef.supported || cardDef.types.includes('land') || !modes.length) return false;
    const put = (mode: Mode, targets: (string | null)[]) => {
      if (options.pay) this.pay(playerIndex, this.plan(playerIndex, cardDef.cost)!);
      const from = this.whereIs(card)?.name;
      if (!options.copy) this.take(card);
      this.grants.delete(card.id);
      this.casts[playerIndex] += 1;
      this.bump(playerIndex, 'spells');
      if (!cardDef.types.includes('creature')) this.bump(playerIndex, 'noncreature');
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: card.name,
        kind: 'spell',
        card,
        mode,
        targets,
        text: mode.text,
        x: 0,
        copy: options.copy,
        from,
      });
      this.event(
        `${this.pname(playerIndex)} casts ${card.name}${options.pay ? '' : ' without paying its mana cost'}${targets.some(Boolean) ? ` targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
      );
      this.afterCast(playerIndex, this.stack.at(-1)!, this.spellModes(cardDef).length > 1);
    };
    if (modes.length === 1 && !modes[0].targets.length) put(modes[0], []);
    else {
      this.pending = {
        player: playerIndex,
        kind: 'targets',
        prompt: `Casting ${card.name} without paying its mana cost. Choose ${modes.length > 1 ? 'a mode and ' : ''}targets.`,
        data: { modes: this.modeViews(modes, playerIndex) },
        answer: answer => {
          const mode = this.modeOf(modes, answer.mode);
          put(mode, this.checkTargets(mode, answer.targets, playerIndex));
        },
      };
    }
    return true;
  }

  // Printed activated abilities, then equip, then station.
  abilities(permanent: Perm): Activated[] {
    const cardDef = this.defOf(permanent);
    const out = [...cardDef.activated];
    if (cardDef.equip) {
      out.push({
        cost: { mana: cardDef.equip },
        sorcery: true,
        text: `Equip ${costText(cardDef.equip)}`,
        modes: [
          {
            text: 'Attach to target creature you control.',
            targets: [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you' } }],
            effects: [{ op: 'attach', t: 0 }],
          },
        ],
      });
    }
    if (cardDef.station?.at) {
      out.push({
        cost: {},
        sorcery: true,
        text: `Station: tap another untapped creature you control to put charge counters equal to its power on this Spacecraft (creature at ${cardDef.station.at}+).`,
        modes: [
          {
            text: 'Station',
            targets: [{ zone: 'bf', filter: { types: ['creature'], ctrl: 'you', other: true } }],
            effects: [],
          },
        ],
      });
    }
    // Loyalty abilities that other permanents give to planeswalkers, and the spell of a prepared creature.
    if (cardDef.types.includes('planeswalker')) {
      for (const source of this.holders('pwGrant')) {
        if (source.ctrl === permanent.ctrl) out.push(...(this.defOf(source).pwGrant ?? []));
      }
    }
    if (cardDef.prep && permanent.prepared) {
      out.push({
        cost: { mana: cardDef.prep.cost },
        sorcery: !cardDef.prep.instant,
        prep: true,
        text: `Cast a copy of ${cardDef.prep.name} ${cardDef.prep.manaCost} (this creature becomes unprepared): ${cardDef.prep.text}`,
        modes: cardDef.prep.modes,
      });
    }
    return out;
  }

  // CR-style "prepared": the creature's controller casts a copy of its spell, which unprepares the creature.
  protected castPrepared(playerIndex: number, permanent: Perm, mode: Mode, targets: (string | null)[]) {
    const prep = this.defOf(permanent).prep!;
    permanent.prepared = false;
    this.casts[playerIndex] += 1;
    this.bump(playerIndex, 'spells');
    this.bump(playerIndex, 'noncreature');
    this.stack.push({
      id: this.newId('s'),
      ctrl: playerIndex,
      name: prep.name,
      kind: 'spell',
      card: { id: this.newId('c'), name: prep.name, owner: playerIndex },
      mode,
      targets,
      text: mode.text,
      x: 0,
      copy: true,
      prepared: true,
    });
    this.event(
      `${this.pname(playerIndex)} casts ${prep.name}, the prepared spell of ${this.label(permanent)}${targets.some(Boolean) ? `, targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
    );
    this.afterCast(playerIndex, this.stack.at(-1)!, false);
  }

  protected activateCheck(playerIndex: number, permanent: Perm, idx: number) {
    const ability = this.abilities(permanent)[idx];
    if (!ability) throw err('no_such_ability', `${this.label(permanent)} has no ability ${idx}.`);
    const lock = this.locked();
    if (lock) throw err('timing', lock);
    const loyal = ability.cost.loyalty !== undefined;
    if (
      (ability.sorcery ||
        (loyal && !(this.players[playerIndex].stats.jaceAnyTime && this.subtypes(permanent).includes('Jace')))) &&
      !this.sorceryTime(playerIndex)
    ) {
      throw err('timing', 'That ability can be activated only during your own main phase while the stack is empty.');
    }
    // CR 606.3: one loyalty ability of each planeswalker per turn.
    if (loyal && permanent.used.loyalty === this.turn) {
      throw err('loyalty', `A loyalty ability of ${this.label(permanent)} has already been activated this turn.`);
    }
    if (typeof ability.cost.loyalty === 'number' && (permanent.counters.loyalty ?? 0) + ability.cost.loyalty < 0) {
      throw err(
        'loyalty',
        `${this.label(permanent)} has ${permanent.counters.loyalty ?? 0} loyalty, too little for that ability.`,
      );
    }
    if (ability.once && permanent.used[`a${idx}`] === this.turn) {
      throw err('once_per_turn', 'That ability has already been activated this turn.');
    }
    const why = ability.only?.(this, permanent, playerIndex);
    if (why) throw err('timing', why);
    if (ability.cost.extra && !ability.cost.extra.can(this, permanent, playerIndex)) {
      throw err('cannot_pay', `You cannot pay the cost of that ability: ${ability.text}`);
    }
    if (ability.cost.tap) {
      if (permanent.tapped) throw err('already_tapped', `${this.label(permanent)} is already tapped.`);
      if (this.isCreature(permanent) && permanent.sick && !this.kws(permanent).has('haste')) {
        throw err(
          'summoning_sick',
          `${this.label(permanent)} has summoning sickness and cannot use {T} abilities yet.`,
        );
      }
    }
    return ability;
  }

  protected abilityCost(playerIndex: number, ability: Activated, source?: string): Cost {
    const cost = ability.cost.mana ?? { generic: 0, pips: [] };
    return ability.cost.less
      ? { ...cost, generic: Math.max(0, cost.generic - this.amt(ability.cost.less, { ctrl: playerIndex, source })) }
      : cost;
  }

  // Abilities of cards that are in a hand, a graveyard or exile, such as "Discard this card:".
  protected cardAbilities(playerIndex: number) {
    const player = this.players[playerIndex];
    const out: { c: Card; zone: string; ab: Activated; ability: number }[] = (['hand', 'graveyard'] as const).flatMap(
      zone =>
        player[zone].flatMap(card =>
          (def(card.name).zoneAbs ?? [])
            .filter(z => z.zone === zone)
            .map((z, ability) => ({ c: card, zone, ab: z.ab, ability })),
        ),
    );
    for (const owner of this.players) {
      for (const card of owner.exile) {
        const x = this.exileAbs.get(card.id);
        if (x?.by === playerIndex) out.push({ c: card, zone: 'exile', ab: x.ab, ability: 0 });
      }
    }
    return out;
  }

  protected cardAbilityOk(playerIndex: number, z: { c: Card; ab: Activated }) {
    const { ab: ability, c: card } = z;
    if (this.locked()) return this.locked();
    if (ability.sorcery && !this.sorceryTime(playerIndex)) {
      return 'That ability can be activated only during your own main phase while the stack is empty.';
    }
    return (
      ability.only?.(this, { card }, playerIndex) ??
      (ability.cost.extra && !ability.cost.extra.can(this, { card }, playerIndex)
        ? `You cannot pay the cost of that ability: ${ability.text}`
        : null)
    );
  }

  protected activateCard(playerIndex: number, action: any) {
    const z = this.cardAbilities(playerIndex).find(
      entry =>
        (entry.c.id === action.permanent || entry.c.name === action.permanent) &&
        entry.ability === (action.ability ?? 0),
    );
    if (!z) {
      throw err(
        'not_your_permanent',
        `You control no permanent "${action.permanent}", and no card of yours has that ability.`,
      );
    }
    const { c: card, ab: ability } = z;
    const player = this.players[playerIndex];
    const why = this.cardAbilityOk(playerIndex, z);
    if (why) throw err('timing', why);
    const mode = this.modeOf(ability.modes, action.mode);
    const targets = this.checkTargets(mode, action.targets, playerIndex);
    const cost = this.abilityCost(playerIndex, ability);
    const plan = this.plan(playerIndex, cost);
    if (!plan) throw err('insufficient_mana', `You cannot pay ${costText(cost)} with your untapped mana sources.`);
    this.pay(playerIndex, plan);
    if (ability.cost.card) {
      let destination: 'graveyard' | 'bottom' | 'exile' = 'exile';
      if (ability.cost.card === 'discard') destination = 'graveyard';
      else if (ability.cost.card === 'bottom') destination = 'bottom';
      this.move(card, destination);
    }
    const paid: any = { card };
    const push = () => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: `${card.name} ability`,
        kind: 'ability',
        mode,
        targets,
        text: mode.text,
        paid,
      });
      this.event(
        `${player.name} activates ${card.name} from their ${z.zone}: ${ability.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      this.emit('activated', { player: playerIndex, name: card.name });
      this.passes = 0;
    };
    if (ability.cost.extra) ability.cost.extra.pay(this, { card }, playerIndex, paid, push);
    else push();
  }

  protected activate(playerIndex: number, action: any) {
    const permanent = this.perm(action.permanent);
    if (!permanent) {
      this.activateCard(playerIndex, action);
      return;
    }
    if (permanent.ctrl !== playerIndex) {
      throw err('not_your_permanent', `You control no permanent "${action.permanent}".`);
    }
    const idx = action.ability ?? 0;
    const ability = this.activateCheck(playerIndex, permanent, idx);
    const station = ability.modes[0].text === 'Station';
    const mode = this.modeOf(ability.modes, action.mode);
    const targets = this.checkTargets(mode, action.targets, playerIndex, permanent.id);
    const crew = station ? this.perm(targets[0])! : undefined;
    if (crew?.tapped) throw err('already_tapped', `${this.label(crew)} is already tapped and cannot station.`);
    const cost = this.abilityCost(playerIndex, ability, permanent.id);
    const plan = this.plan(
      playerIndex,
      cost,
      0,
      [permanent.id, ...(crew ? [crew.id] : [])],
      this.hasType(permanent, 'artifact') ? 'artifact' : undefined,
    );
    if (!plan) throw err('insufficient_mana', `You cannot pay ${costText(cost)} with your untapped mana sources.`);
    const loyaltyX = ability.cost.loyalty === 'X' ? action.x : 0;
    if (
      ability.cost.loyalty === 'X' &&
      (!Number.isInteger(loyaltyX) || loyaltyX < 0 || loyaltyX > (permanent.counters.loyalty ?? 0))
    ) {
      throw err('loyalty', `Send "x" from 0 to ${permanent.counters.loyalty ?? 0}, the loyalty counters you remove.`);
    }
    this.pay(playerIndex, plan);
    if (ability.cost.tap) this.tap(permanent);
    if (ability.cost.sac) this.leave(permanent, 'graveyard');
    permanent.used[`a${idx}`] = this.turn;
    if (ability.cost.loyalty !== undefined) {
      const loyaltyChange = ability.cost.loyalty === 'X' ? -loyaltyX : ability.cost.loyalty;
      permanent.used.loyalty = this.turn;
      if (loyaltyChange > 0) this.putCounters(permanent, 'loyalty', loyaltyChange);
      else permanent.counters.loyalty = (permanent.counters.loyalty ?? 0) + loyaltyChange;
      this.bump(playerIndex, 'loyalty');
      this.emit('loyalty', { player: playerIndex, perm: permanent, removed: -loyaltyChange });
    }
    if (ability.prep) {
      this.castPrepared(playerIndex, permanent, mode, targets);
      return;
    }
    let item: Mode = mode;
    let chosen = targets;
    if (crew) {
      this.tap(crew);
      item = {
        text: `Put ${this.power(crew)} charge counter(s) on ${this.defOf(permanent).name}.`,
        targets: [],
        effects: [{ op: 'counters', kind: 'charge', n: Math.max(0, this.power(crew)), t: 'self' }],
      };
      chosen = [];
    }
    const { name } = this.defOf(permanent);
    const label = this.label(permanent);
    const paid: any = {};
    const push = () => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: `${name} ability`,
        kind: 'ability',
        mode: item,
        targets: chosen,
        source: permanent.id,
        text: item.text,
        paid,
        x: loyaltyX,
      });
      this.event(
        `${this.pname(playerIndex)} activates ${label}: ${ability.text}${chosen.some(Boolean) ? ` (targets ${chosen.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      this.emit('activated', { player: playerIndex, name });
      if (ability.modes.length > 1) this.dilemma(playerIndex);
      this.passes = 0;
    };
    if (ability.cost.extra) ability.cost.extra.pay(this, permanent, playerIndex, paid, push);
    else push();
  }

  protected cycle(playerIndex: number, action: any) {
    const card = this.inHand(playerIndex, action.card);
    const cardDef = def(card.name);
    const player = this.players[playerIndex];
    if (!cardDef.cycling) throw err('no_cycling', `${card.name} has no cycling ability.`);
    const plan = this.plan(playerIndex, cardDef.cycling.cost);
    if (!plan) {
      throw err('insufficient_mana', `You cannot pay ${costText(cardDef.cycling.cost)} to cycle ${card.name}.`);
    }
    this.pay(playerIndex, plan);
    player.graveyard.push(player.hand.splice(player.hand.indexOf(card), 1)[0]);
    const eff: Effect = cardDef.cycling.search
      ? { op: 'search', what: cardDef.cycling.search, to: 'hand' }
      : { op: 'draw', n: 1 };
    this.stack.push({
      id: this.newId('s'),
      ctrl: playerIndex,
      name: `${card.name} cycling`,
      kind: 'ability',
      mode: { text: 'cycling', targets: [], effects: [eff] },
      targets: [],
      text: 'cycling',
    });
    this.event(`${player.name} cycles ${card.name}.`);
    this.passes = 0;
  }

  protected pass(playerIndex: number) {
    this.passes += 1;
    if (this.passes < 2) {
      this.prio = 1 - playerIndex;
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
    const legal = item.targets.map((targetId, i) =>
      targetId && this.candidates(item.mode.targets[i], item.ctrl, item.source).includes(targetId) ? targetId : null,
    );
    const cardDef = item.card && def(item.card.name);
    const done = () => {
      if (item.card && !item.copy) {
        this.players[item.card.owner][item.exileAfter ? 'exile' : 'graveyard'].push(item.card);
      }
    };
    if (item.targets.some(Boolean) && !legal.some(Boolean)) {
      this.event(`${item.name} has no legal targets left and does not resolve.`);
      done();
      return;
    }
    this.event(`${item.name} resolves.`);
    if (item.kind === 'spell' && !cardDef!.types.includes('instant') && !cardDef!.types.includes('sorcery')) {
      const enter = (extra: any = {}) =>
        this.enter(item.card!, item.ctrl, {
          attachTo: cardDef!.enchant ? legal[0]! : undefined,
          token: item.copy,
          // A copy that was put on the stack without being cast keeps the choices but has no caster.
          cast: {
            x: item.x,
            kicked: item.kicked,
            colors: item.colors,
            ...(!item.uncast && { by: item.ctrl, from: item.from }),
          },
          ...extra,
          counters: { ...extra.counters, ...(item.finality && { finality: 1 }) },
        });
      if (cardDef!.h?.asEnters) cardDef!.h.asEnters(this, item.ctrl, enter);
      else enter();
      return;
    }
    const ctx: Ctx = {
      ctrl: item.ctrl,
      targets: legal,
      source: item.source,
      name: item.name,
      kws: src ? this.kws(src) : new Set(cardDef?.keywords ?? []),
      x: item.x,
      kicked: item.kicked,
      ev: item.ev,
      paid: item.paid,
      item,
    };
    this.queue.unshift(done);
    this.run(item.mode.effects, ctx);
  }

  legal(playerIndex: number) {
    const player = this.players[playerIndex];
    const out = {
      lands: [] as string[],
      cast: [] as any[],
      beam: [] as any[],
      cycle: [] as any[],
      activate: [] as any[],
    };
    if (this.pending || this.prio !== playerIndex || this.winner !== null) return out;
    const tryCast = (card: Card, beam: boolean) => {
      try {
        const { d: cardDef, cost: base, modes } = this.castCheck(playerIndex, card, beam);
        const held = beam ? undefined : this.permits(playerIndex).find(x => x.c === card);
        if (held?.landOnly) return;
        const { cost } = this.price(
          playerIndex,
          { ...cardDef, cost: { ...cardDef.cost, x: false }, addSac: undefined },
          held?.cost ?? base,
          {},
          held,
          [],
        );
        if (
          !this.plan(
            playerIndex,
            cost,
            0,
            [],
            ['hand']
              .filter(() => !held)
              .concat(cardDef.flags?.includes('convoke') ? 'convoke' : [], cardDef.types)
              .join(' '),
          ) ||
          !this.targetable(modes, playerIndex)
        ) {
          return;
        }
        if (
          cardDef.addSac &&
          !this.battlefield.some(
            permanent =>
              permanent.ctrl === playerIndex &&
              this.matches({ ...cardDef.addSac, ctrl: undefined }, permanent, playerIndex),
          )
        ) {
          return;
        }
        if (beam && !this.beamable(playerIndex, cardDef).length) return;
        let heldIn = 'exile';
        if (held?.zone === player.graveyard) heldIn = 'graveyard';
        else if (held?.zone === player.library) heldIn = 'library';
        (beam ? out.beam : out.cast).push({
          card: card.id,
          name: card.name,
          cost: (cardDef.cost.x ? '{X}' : '') + costText(cost),
          modes: this.modeViews(modes, playerIndex),
          ...(beam && { beamOptions: this.beamable(playerIndex, cardDef).map(permanent => permanent.id) }),
          ...(held && { from: heldIn }),
          ...(cardDef.cost.x && { x: 'send "x" with the value you choose; each X costs one more generic mana' }),
          ...(cardDef.kicker && { kicker: `optional: send "kicked": true and pay ${cardDef.kicker.text} as well` }),
          ...((cardDef.addSac || cardDef.kicker?.sac) && {
            sacrifice: `send "sacrifice" with the id of the permanent you sacrifice for this ${cardDef.addSac ? 'additional' : 'kicker'} cost`,
            sacrificeOptions: this.battlefield
              .filter(
                permanent =>
                  permanent.ctrl === playerIndex &&
                  this.matches({ ...(cardDef.addSac ?? cardDef.kicker!.sac), ctrl: undefined }, permanent, playerIndex),
              )
              .map(permanent => permanent.id),
          }),
        });
      } catch (error) {
        if (!(error instanceof RuleError)) throw error;
      }
    };
    const others = this.permits(playerIndex);
    for (const card of [...player.hand, ...others.map(x => x.c)]) {
      const cardDef = def(card.name);
      if (cardDef.types.includes('land')) {
        if (
          this.sorceryTime(playerIndex) &&
          player.landPlayed < this.landLimit(playerIndex) &&
          !others.find(x => x.c === card)?.spellOnly
        ) {
          out.lands.push(card.id);
        }
      } else tryCast(card, false);
      if (cardDef.cycling && player.hand.includes(card) && this.plan(playerIndex, cardDef.cycling.cost)) {
        out.cycle.push({ card: card.id, name: card.name, cost: costText(cardDef.cycling.cost) });
      }
    }
    for (const card of player.graveyard) tryCast(card, true);
    for (const z of this.cardAbilities(playerIndex)) {
      if (this.cardAbilityOk(playerIndex, z)) continue;
      if (!this.plan(playerIndex, this.abilityCost(playerIndex, z.ab)) || !this.targetable(z.ab.modes, playerIndex)) {
        continue;
      }
      out.activate.push({
        permanent: z.c.id,
        name: z.c.name,
        from: z.zone,
        ability: z.ability,
        text: z.ab.text,
        modes: this.modeViews(z.ab.modes, playerIndex),
      });
    }
    for (const permanent of this.battlefield) {
      if (permanent.ctrl === playerIndex) {
        this.abilities(permanent).forEach((activated, ability) => {
          try {
            this.activateCheck(playerIndex, permanent, ability);
            if (
              !this.plan(
                playerIndex,
                this.abilityCost(playerIndex, activated, permanent.id),
                0,
                [permanent.id],
                this.hasType(permanent, 'artifact') ? 'artifact' : undefined,
              ) ||
              !this.targetable(activated.modes, playerIndex, permanent.id)
            ) {
              return;
            }
            const modes = this.modeViews(activated.modes, playerIndex, permanent.id);
            if (activated.modes[0].text === 'Station') {
              modes[0].targets[0].candidates = modes[0].targets[0].candidates.filter(id => !this.perm(id)!.tapped);
              if (!modes[0].targets[0].candidates.length) return;
            }
            out.activate.push({
              permanent: permanent.id,
              name: this.defOf(permanent).name,
              ability,
              text: activated.text,
              modes,
              ...(activated.cost.loyalty === 'X' && { x: 'send "x" with the number of loyalty counters you remove' }),
            });
          } catch (error) {
            if (!(error instanceof RuleError)) throw error;
          }
        });
      }
    }
    return out;
  }

  protected hasActions(playerIndex: number) {
    const legal = this.legal(playerIndex);
    return !!(
      legal.lands.length ||
      legal.cast.length ||
      legal.beam.length ||
      legal.cycle.length ||
      legal.activate.length
    );
  }
}
