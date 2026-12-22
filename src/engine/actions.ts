/**
 * What a player with priority can do: play a land, cast, activate, cycle, pass. Also resolving the stack.
 *
 * @module
 */
import type { Activated, AltCost, CardDef, Cost, Mode, TargetSpec } from '../cards.ts';
import { def, lifeCost, stackMv } from '../cards.ts';
import { Effects } from './effects.ts';
import type { Activation, CastRoute } from './mechanics.ts';
import {
  type Card,
  type Ctx,
  costText,
  type Extra,
  err,
  type ManaSource,
  type Perm,
  type Permit,
  RuleError,
  type StackItem,
} from './types.ts';

/**
 * The terms of a spell an effect casts as it resolves (see castFree).
 */
export interface FreeCast {
  copy?: boolean;
  pay?: boolean;
  any?: boolean;
  exileAfter?: boolean;
  bottom?: boolean;
  add?: Extra;
  cost?: Cost; // paid in place of its mana cost, as a miracle cost is
  otherwise?: () => void; // what the effect does when the card is not cast after all: it cannot be, or its player stops
}

const ABILITY_X = 'send "x" with the value you choose; each {X} in the cost is that much more generic mana';
// For an ability whose X a cost other than mana sets ("exile artifacts with total mana value X").
const DEFINED_X = 'send "x" with the value you choose; the cost that is not mana must add up to it';
const xOf = (ability: Activated) => {
  if (ability.cost.mana?.x) {
    return { x: ABILITY_X };
  }
  return ability.cost.extra?.definesX ? { x: DEFINED_X } : {};
};

export class Actions extends Effects {
  protected sorceryTime(playerIndex: number) {
    return this.active === playerIndex && (this.step === 'main1' || this.step === 'main2') && !this.stack.length;
  }

  protected inHand(playerIndex: number, id: any): Card {
    const card = this.players[playerIndex].hand.find(entry => entry.id === id || entry.name === id);
    if (!card) {
      throw err('card_not_in_hand', `You have no card "${id}" in your hand.`);
    }
    return card;
  }

  /**
   * Every card this player may play from somewhere other than their hand, or from their hand on other terms than
   * the ordinary ones, and on what terms. The permissions come from three places: effects that handed one out, what
   * the card itself says, and permanents in play (`permit` for their controller, `permitAll` for every player).
   */
  protected permits(playerIndex: number): Permit[] {
    const player = this.players[playerIndex];
    const out: Permit[] = [];
    for (const owner of this.players) {
      for (const zone of ['exile', 'graveyard'] as const) {
        for (const card of owner[zone]) {
          const x = this.granted(card);
          if (x?.by === playerIndex && x.zone === zone) {
            out.push({ ...x, c: card, zone: owner[zone] });
          }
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
      if (cardDef.gyCast) {
        out.push({ c: card, zone: player.graveyard, spellOnly: true, ...cardDef.gyCast });
      }
    }
    for (const card of player.exile) {
      if (def(card.name).castFrom === 'exile' && !this.granted(card)) {
        out.push({ c: card, zone: player.exile, spellOnly: true });
      }
    }
    for (const source of this.holders('h:permit')) {
      if (source.ctrl === playerIndex) {
        out.push(...(this.defOf(source).h?.permit?.(this, source, playerIndex) ?? []));
      }
    }
    for (const source of this.holders('h:permitAll')) {
      out.push(...(this.defOf(source).h?.permitAll?.(this, source, playerIndex, [...out]) ?? []));
    }
    // A permission whose time is up, or whose condition does not hold right now, cannot be used.
    return out.filter(each => !each.ends?.(this) && (!each.while || each.while(this, playerIndex)));
  }

  /**
   * Finds a card the player may play: in their hand, or elsewhere while an effect allows it. A card with more than
   * one permission (its own flashback and one an effect gave it), or a card in hand with a permission to cast it on
   * other terms (without paying its mana cost), is played under the one numbered `which`; a card in hand with no
   * number is played the ordinary way.
   */
  protected holding(playerIndex: number, id: any, which?: any): Permit {
    const all = this.permits(playerIndex).filter(each => each.c.id === id || each.c.name === id);
    if (which !== undefined) {
      if (!Number.isInteger(which) || !all[which]) {
        throw err('bad_action', `"permit" must be one of the numbers listed with that card's cast options.`);
      }
      return all[which];
    }
    const { hand } = this.players[playerIndex];
    const own = hand.find(entry => entry.id === id || entry.name === id);
    return own ? { c: own, zone: hand } : (all[0] ?? { c: this.inHand(playerIndex, id), zone: hand });
  }

  /**
   * The cards this player may cast or play from where they are now: each card in their hand, then each other card a
   * permission covers, with the zone it is in and that permission. A mechanic's own way of casting (disguise, plot,
   * sneak) looks for its cards here, so whatever lets a card be cast from exile or the top of a library lets it be
   * cast that way too. A permission for lands only is left out.
   */
  castableCards(playerIndex: number): { card: Card; zone: Card[]; held?: Permit }[] {
    const { hand } = this.players[playerIndex];
    const out: { card: Card; zone: Card[]; held?: Permit }[] = hand.map(card => ({ card, zone: hand }));
    for (const held of this.permits(playerIndex)) {
      if (!held.landOnly && !out.some(entry => entry.card === held.c)) {
        out.push({ card: held.c, zone: held.zone, held });
      }
    }
    return out;
  }

  /**
   * Whether a permission's terms let the card be cast as this definition (see Terms' `spellIs`).
   */
  protected permitsSpell(held: Permit | undefined, cardDef: CardDef) {
    return !held?.spellIs || held.spellIs(cardDef);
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
    if (!def(card.name).types.includes('land')) {
      throw err('not_a_land', `${card.name} is not a land. Use "cast".`);
    }
    if (!this.sorceryTime(playerIndex)) {
      throw err('timing', 'You can play a land only during your own main phase while the stack is empty.');
    }
    const player = this.players[playerIndex];
    if (held.spellOnly) {
      throw err('not_a_spell', `${card.name} can only be cast from there, and a land is not cast.`);
    }
    if (player.landPlayed >= this.landLimit(playerIndex)) {
      throw err('land_limit', 'You have already played a land this turn.');
    }
    const ban = this.playBan(playerIndex, card);
    if (ban) {
      throw err('timing', ban);
    }
    if (held.once) {
      held.once.used.permit = this.turn;
    }
    held.onUse?.(this, card);
    player.landPlayed += 1;
    const from = this.whereIs(card)?.name;
    zone.splice(zone.indexOf(card), 1);
    this.grants.delete(card.id);
    this.turnLog.lands.push({ player: playerIndex, card, from });
    this.arrive(card, playerIndex, held.tapped);
    // A land being played, and the zone it was played from: "hand", "graveyard", "exile" or "library".
    this.emit('landPlayed', { player: playerIndex, card, from });
    this.passes = 0;
  }

  protected spellModes(cardDef: CardDef): Mode[] {
    if (cardDef.modes) {
      return cardDef.modes;
    }
    let targets: TargetSpec[] = [];
    if (cardDef.enchant) {
      targets = [{ zone: 'bf', filter: cardDef.enchant }];
    } else if (cardDef.enchantPlayer) {
      targets = [{ zone: cardDef.enchantPlayer === 'opp' ? 'opp' : 'player' }];
    }
    return [
      {
        text: cardDef.text,
        targets,
        effects: [],
      },
    ];
  }

  /**
   * Effects that stop every spell and every ability that is not a mana ability.
   */
  protected locked() {
    const spell = this.stack.find(
      item =>
        item.kind === 'spell' &&
        item.card &&
        this.has(item.ctrl, 'splitSecond') &&
        /instant|sorcery/.test(this.spellDef(item).types.join()),
    );
    if (spell) {
      return `${spell.name} has split second: nothing can be cast or activated while it is on the stack.`;
    }
    if (/Combat|declare/.test(this.step) && this.flagged('noSpellsInCombat').length) {
      return 'During combat, players cannot cast spells or activate abilities that are not mana abilities.';
    }
    return null;
  }

  /**
   * `face` is the face or half the card is being cast as, when a mechanic's way of casting names one. A card cast
   * while an effect resolves (`resolving`) ignores timing (CR 608.2g) and split second, and one cast under a
   * permission (`held`) with `flash` may be cast as though it had flash.
   */
  protected castCheck(playerIndex: number, card: Card, face?: string, resolving = false, held?: Permit) {
    const cardDef = def(face ?? card.name);
    const lock =
      (resolving ? null : this.locked()) ??
      cardDef.h?.castable?.(this, playerIndex, card) ??
      this.castBan(playerIndex, cardDef, card);
    if (lock) {
      throw err('timing', lock);
    }
    if (cardDef.types.includes('land')) {
      throw err('not_a_spell', `${card.name} is a land. Use "play_land".`);
    }
    if (!cardDef.supported) {
      throw err('unsupported_card', `${card.name} is not implemented by this engine.`);
    }
    if (
      !resolving &&
      !cardDef.types.includes('instant') &&
      !cardDef.keywords.includes('flash') &&
      !held?.flash &&
      !this.sorceryTime(playerIndex) &&
      !this.flashed(playerIndex, cardDef)
    ) {
      throw err('timing', `${card.name} can be cast only during your own main phase while the stack is empty.`);
    }
    // The spell with the subtypes an effect gives it (see typed()), for everything that asks what is being cast.
    return { d: this.typed(cardDef, playerIndex), cost: cardDef.cost, modes: this.spellModes(cardDef) };
  }

  /**
   * The modes of a spell its caster may choose right now: a mode's `ok` is asked as the spell is cast, as "if there are
   * eight or more permanent cards in your graveyard as you cast this spell, choose one or more instead" needs.
   */
  protected castableModes(modes: Mode[], playerIndex: number) {
    return modes.filter(mode => !mode.ok || mode.ok(this, undefined, playerIndex));
  }

  /**
   * The record of which printed modes a modal spell or ability was given (see StackItem's `chosen`).
   */
  protected chosenOf(modes: Mode[], mode: Mode) {
    if (mode.chosen) {
      return { chosen: mode.chosen };
    }
    const index = modes.indexOf(mode);
    return modes.length > 1 && index >= 0 ? { chosen: [index] } : {};
  }

  /**
   * Why a permanent's `cantCast` hook or a restriction stops this player casting the card from where it is.
   */
  protected castBan(playerIndex: number, cardDef: CardDef, card: Card) {
    if (!this.holders('h:cantCast').size && !this.restrictions.some(rule => rule.cast || rule.play)) {
      return null;
    }
    return (
      this.barred('cantCast', 'cast', playerIndex, cardDef, this.whereIs(card)?.name) ?? this.playBan(playerIndex, card)
    );
  }

  /**
   * Why a restriction stops this player playing the card (casting it or playing it as a land) from where it is.
   */
  protected playBan(playerIndex: number, card: Card) {
    if (!this.restrictions.some(rule => rule.play)) {
      return null;
    }
    return this.barred('cantPlay', 'play', playerIndex, card, this.whereIs(card)?.name);
  }

  /**
   * Whether something lets this player cast the spell as though it had flash: the card itself, a permanent's
   * static ability, or an effect that set the `flash` count for the turn.
   */
  protected flashed(playerIndex: number, cardDef: CardDef) {
    return (
      !!this.players[playerIndex].stats.flash ||
      !!cardDef.h?.flash?.(this, undefined, playerIndex, cardDef) ||
      [...this.holders('h:flash')].some(source => this.defOf(source).h?.flash?.(this, source, playerIndex, cardDef))
    );
  }

  /**
   * What the mana for a spell may be spent on, as the tags a restricted mana source asks about: "spell", "hand" and
   * "from:<zone>" for where it is cast from, "convoke", "improvise", "delve", "faceDown", its card types and subtypes, "x" and "mv<N>", its mana value
   * on the stack with the X chosen (CR 202.3e; a cast option, made before X is chosen, has the printed one).
   * A spell has convoke, improvise or delve when its card does or a permanent's hook of that name gives it.
   */
  protected spendTags(cardDef: CardDef, held?: Permit, from?: string, playerIndex = 0, x = 0) {
    const given = (kind: 'convoke' | 'improvise' | 'delve') =>
      cardDef.flags?.includes(kind) ||
      [...this.holders(`h:${kind}`)].some(source => this.defOf(source).h?.[kind]?.(this, source, playerIndex, cardDef));
    const convoke = given('convoke');
    // Cast from hand, ordinarily or by a permission; the ordinary cast reaches castWith as a permission too.
    return ['hand']
      .filter(() => from === 'hand' && !held?.resolving)
      .concat(
        convoke ? 'convoke' : [],
        // A face-down spell (CR 708.4), for mana that may be spent only on those.
        cardDef.faceDown ? 'faceDown' : [],
        given('improvise') ? 'improvise' : [],
        given('delve') ? 'delve' : [],
        cardDef.types,
        cardDef.subtypes,
        cardDef.cost.x ? 'x' : [],
        `mv${stackMv(cardDef, x)}`,
        'spell',
        from ? `from:${from}` : [],
      )
      .join(' ');
  }

  /**
   * The alternative costs (CR 118.9) this player may pay rather than the mana cost of the card cast on these terms:
   * the card's own, and those permanents and rules offer (Hooks.altCost), in that order; "alt" picks one by its place.
   * None when the permission sets the cost itself or the spell is cast as an effect resolves.
   */
  protected alternatives(playerIndex: number, card: Card, held: Permit | undefined, cardDef: CardDef): AltCost[] {
    if (held?.free || held?.cost || held?.resolving) {
      return [];
    }
    const from = this.whereIs(card)?.name;
    const out = cardDef.alt ? [cardDef.alt] : [];
    for (const source of this.holders('h:altCost')) {
      if (source.ctrl === playerIndex) {
        out.push(...(this.defOf(source).h?.altCost?.(this, source, playerIndex, cardDef, from) ?? []));
      }
    }
    return out.filter(alt => !alt.ok || alt.ok(this, playerIndex));
  }

  /**
   * The costs of a spell that are not mana and are paid by answering a question: the card's own, then the
   * permission's or the alternative cost's.
   */
  protected extras(cardDef: CardDef, held?: Permit, alt?: CardDef['alt']): Extra[] {
    return [cardDef.addCost, held?.add, alt?.add].filter((extra): extra is Extra => !!extra);
  }

  /**
   * The full price of a spell (CR 601.2f): its mana cost or what is paid instead, then every increase (kicker, X, a
   * permission's or a mechanic's extra cost, `tax` and `cost` hooks that add), then every reduction, generic mana
   * never below zero; and what must be sacrificed, and the life paid. A spell cast without paying its mana cost
   * starts from nothing but still pays the increases and its additional costs, and its X is 0 (CR 107.3b).
   * `mode` is the position of the chosen mode among the card's modes.
   */
  protected price(
    playerIndex: number,
    cardDef: CardDef,
    base: Cost,
    action: any,
    held: Permit | undefined,
    targets: (string | null)[],
    from?: string,
    mode = 0,
  ) {
    const free = !!held?.free;
    const xMana = !!cardDef.cost.x && !free && !held?.noX;
    const x = this.spellX(cardDef, held, action);
    // "Sacrifice any number of": a list of permanents, which may be empty.
    const ids: string[] = cardDef.addSacAny ? [action.sacrifice ?? []].flat() : [];
    const sacs = ids.map(id => this.perm(id));
    if (
      new Set(ids).size !== ids.length ||
      sacs.some(
        sac =>
          !sac ||
          sac.ctrl !== playerIndex ||
          !this.matches({ ...cardDef.addSacAny, ctrl: undefined }, sac, playerIndex) ||
          !this.canSacrifice(sac),
      )
    ) {
      throw err(
        'bad_action',
        `${cardDef.name} takes "sacrifice" as a list of different permanents you control that fit its additional cost.`,
      );
    }
    if (action.kicked && !cardDef.kicker) {
      throw err('bad_action', `${cardDef.name} has no kicker.`);
    }
    const kicked = !!action.kicked;
    const want = cardDef.addSac ?? (kicked ? cardDef.kicker!.sac : undefined);
    const sac = want ? this.perm(action.sacrifice) : undefined;
    if (
      want &&
      (!sac ||
        sac.ctrl !== playerIndex ||
        !this.matches({ ...want, ctrl: undefined }, sac, playerIndex) ||
        !this.canSacrifice(sac))
    ) {
      throw err(
        'bad_action',
        `${cardDef.name} needs "sacrifice" set to a permanent you control that fits its ${cardDef.addSac ? 'additional' : 'kicker'} cost.`,
      );
    }
    const k = kicked ? cardDef.kicker!.mana : undefined;
    // Static effects of permanents that make spells cost more or less, for either player. `from` is the zone the
    // spell is cast from.
    const tax = [...this.holders('h:tax')].reduce(
      (n, source) => n + (this.defOf(source).h?.tax?.(this, source, playerIndex, cardDef, from) ?? 0),
      0,
    );
    const less = (cardDef.h?.less?.(this, playerIndex, targets, kicked, sacs.length) ?? 0) - tax;
    const ctx = { targets, from, x, kicked, mode };
    const changes = [...this.holders('h:cost')].map(source =>
      this.defOf(source).h?.cost?.(this, source, playerIndex, cardDef, ctx),
    );
    changes.push(cardDef.h?.cost?.(this, undefined, playerIndex, cardDef, ctx));
    const adds = [
      ...this.mechanics.map(mechanic => mechanic.extraCost?.(this, cardDef, mode)),
      ...changes.map(change => change && { generic: Math.max(0, change.generic ?? 0), pips: change.pips ?? [] }),
    ].filter((add): add is Cost => !!add);
    const start = free ? { generic: 0, pips: [] } : base;
    const generic =
      start.generic +
      (k?.generic ?? 0) +
      (held?.more ?? 0) +
      (xMana ? x * (cardDef.cost.xn ?? 1) : 0) +
      adds.reduce((n, add) => n + add.generic, 0) -
      less +
      changes.reduce((n, change) => n + Math.min(0, change?.generic ?? 0), 0);
    let cost: Cost = {
      generic: Math.max(0, generic),
      pips: [...start.pips, ...(k?.pips ?? []), ...adds.flatMap(add => add.pips)],
    };
    // CR 118.7c: a reduction in coloured mana takes off a symbol of that colour, or generic mana when none is left.
    const remove = (color: string) => {
      const i = cost.pips.findIndex(pip => pip.length === 1 && pip[0] === color);
      if (i >= 0) {
        cost.pips.splice(i, 1);
      } else {
        cost.generic = Math.max(0, cost.generic - 1);
      }
    };
    for (const change of changes) {
      for (const color of change?.removePips ?? []) {
        remove(color);
      }
    }
    for (const source of this.holders('h:discount')) {
      for (const color of this.defOf(source).h?.discount?.(this, source, playerIndex, cardDef) ?? []) {
        remove(color);
      }
    }
    // Mana of any type may be spent: every coloured symbol left may be paid with any mana.
    if (held?.any) {
      cost = { generic: cost.generic + cost.pips.length, pips: [] };
    }
    const life = changes.reduce((n, change) => n + (change?.life ?? 0), 0);
    return { x, kicked, sacs: [...(sac ? [sac] : []), ...(sacs as Perm[])], cost, life };
  }

  /**
   * The X a cast action chose for a spell: what it sent as "x" when the spell has an X it pays for, in its mana cost
   * or in an additional cost, and 0 otherwise (CR 107.3b for a spell cast without paying its mana cost).
   */
  protected spellX(cardDef: CardDef, held: Permit | undefined, action: any): number {
    const free = !!held?.free || !!held?.noX;
    if (free && cardDef.cost.x && action.x) {
      throw err(
        'bad_action',
        `${cardDef.name} is cast ${held?.free ? 'without paying its mana cost' : 'for an alternative cost with no {X}'}, so its X is 0.`,
      );
    }
    const paysX = (!!cardDef.cost.x && !free) || !!cardDef.xExtra;
    if (paysX && (!Number.isInteger(action.x) || action.x < 0)) {
      throw err('bad_action', `${cardDef.name} has X in its cost. Send "x" with the value you choose (0 or more).`);
    }
    return paysX ? action.x : 0;
  }

  protected cast(playerIndex: number, action: any) {
    // A mechanic may claim the action as its own way of casting, as beam me up does with the "beam" field.
    let route: CastRoute | undefined;
    for (const mechanic of this.mechanics) {
      route ??= mechanic.route?.(this, playerIndex, action);
    }
    // A face no mechanic claimed (see faces.ts) is not one this card may be cast as.
    if (action.face !== undefined && !route) {
      const card = this.inHand(playerIndex, action.card);
      const known = def(card.name).faces ?? [];
      throw err(
        'bad_action',
        `${card.name} cannot be cast as "${action.face}". ${known.length ? `Its "face" can be: ${known.join(', ')}.` : 'Leave "face" out.'}`,
      );
    }
    this.castWith(
      playerIndex,
      route ? undefined : this.holding(playerIndex, action.card, action.permit),
      action,
      route,
    );
  }

  /**
   * Casts a card on the terms of a permission (`held`, the ordinary cast from hand included) or of a mechanic's way
   * of casting, with the choices a cast action carries: mode, targets, x, kicked, sacrifice, alt, spend and mana.
   * Every spell is cast through here, a spell an effect casts as it resolves included (see castFree).
   */
  protected castWith(playerIndex: number, given: Permit | undefined, action: any, route?: CastRoute) {
    let held = given; // the terms, which an alternative cost without X adds to (see Terms' `noX`)
    const player = this.players[playerIndex];
    const card = route ? route.card : held!.c;
    // The face it is cast as: what a mechanic's way of casting names, or what the permission allows.
    const face = route?.face ?? held?.face;
    const resolving = !!held?.resolving;
    const { d: cardDef, cost: printed, modes } = this.castCheck(playerIndex, card, face, resolving, held);
    route?.check();
    if (!this.permitsSpell(held ?? route?.permit, cardDef)) {
      throw err(
        'not_allowed',
        `What lets you cast ${card.name} from there does not allow casting it as ${cardDef.name}.`,
      );
    }
    // An alternative cost is paid in place of the mana cost; "alt" is its place among the alternatives (true is 0).
    let alt: AltCost | undefined;
    if (action.alt !== undefined && action.alt !== false) {
      const which = action.alt === true ? 0 : action.alt;
      alt = route ? undefined : this.alternatives(playerIndex, card, held, cardDef)[which];
      if (!alt) {
        throw err('bad_action', `${card.name} has no alternative cost numbered ${which} that you can pay now.`);
      }
      held = { ...held!, noX: true };
    }
    const base = alt?.cost ?? route?.cost ?? printed;
    const picked = this.modeOf(modes, action.mode);
    if (!this.castableModes([picked], playerIndex).length) {
      throw err('missing_mode', `That mode of ${card.name} cannot be chosen now.`);
    }
    // A mode whose number of targets follows X or the candidates has its slots once X is known (see Mode's `slots`).
    const aim = { by: cardDef, x: this.spellX(cardDef, held, action) };
    const mode = this.slotted(picked, undefined, playerIndex, undefined, aim.x, undefined, aim);
    const targets = this.checkTargets(mode, action.targets, playerIndex, undefined, aim);
    const from = this.whereIs(card)?.name;
    const { x, kicked, sacs, cost, life } = this.price(
      playerIndex,
      cardDef,
      held?.cost ?? base,
      action,
      held,
      targets,
      from,
      modes.indexOf(picked),
    );
    const divide = this.shares(mode, targets, action.divide, { ctrl: playerIndex, x });
    const bad = cardDef.h?.check?.(this, playerIndex, { x, kicked, targets, mode: modes.indexOf(picked) });
    if (bad) {
      throw err('illegal_target', bad);
    }
    const extras = [
      ...this.extras(cardDef, held, alt),
      ...(life ? [lifeCost(life)] : []),
      ...this.mechanics.flatMap(mechanic => mechanic.castCosts?.(this, playerIndex, cardDef, action) ?? []),
    ];
    if (extras.some(extra => !extra.can(this, { card }, playerIndex, x))) {
      throw err('cannot_pay', `You cannot pay the additional cost of ${card.name}.`);
    }
    // The card being cast cannot delve itself away; nor can a permanent being sacrificed pay mana.
    const exclude = [...(route?.exclude ?? []), ...sacs.map(sac => sac.id), card.id];
    const colors = action.spend;
    if (
      colors !== undefined &&
      (!Array.isArray(colors) || colors.some(color => typeof color !== 'string' || !/^[WUBRGC]$/.test(color)))
    ) {
      throw err('bad_action', 'Send "spend" as a list of colour letters: W, U, B, R, G or C.');
    }
    const asked = colors?.length ? this.spending(cost, colors) : cost;
    if (!asked) {
      throw err('insufficient_mana', `The cost ${costText(cost)} cannot include ${colors.join('')}.`);
    }
    const prefer = this.manaChoice(action);
    const plan = this.plan(playerIndex, asked, 0, exclude, this.spendTags(cardDef, held, from, playerIndex, x), prefer);
    if (!plan) {
      throw err(
        'insufficient_mana',
        `You cannot pay ${costText(cost)} for ${card.name} with ${prefer ? 'the mana sources you named' : 'your untapped mana sources'}.`,
      );
    }
    if (!this.afterMana(playerIndex, plan, () => extras.every(extra => extra.can(this, { card }, playerIndex, x)))) {
      throw err('cannot_pay', `Once its mana is paid you cannot pay the additional cost of ${card.name} as well.`);
    }
    // Every mana paid from here until the spell is on the stack, its additional costs included, is spent to cast it.
    const casting = { spent: [] as string[], sources: [] as ManaSource[] };
    this.casting = casting;
    this.pay(playerIndex, plan);
    // Delve exiles the cards that paid (CR 702.66a); the card being cast has already left the graveyard by then.
    const delved = plan.flatMap(unit => (unit.delve ? [unit.delve] : []));
    for (const each of delved) {
      this.move(each, 'exile');
    }
    if (delved.length) {
      this.event(`${player.name} exiles ${delved.map(each => each.name).join(', ')} to delve.`);
    }
    route?.pay();
    let paid: any = extras.length ? { x } : undefined;
    if (cardDef.addSacAny) {
      paid = { ...paid, sacrificed: sacs.length };
    } else if (sacs.length) {
      paid = { ...paid, def: this.defOf(sacs[0]), subtypes: this.subtypes(sacs[0]) };
    }
    for (const sac of sacs) {
      this.sacrifice(sac);
    }
    if (resolving) {
      if (!held?.copy) {
        this.take(card);
      }
    } else {
      const zone = route ? route.zone : held!.zone;
      zone.splice(zone.indexOf(card), 1);
    }
    this.grants.delete(card.id);
    const permit = held ?? route?.permit;
    if (permit?.once) {
      permit.once.used.permit = this.turn;
    }
    permit?.onUse?.(this, card);
    alt?.onUse?.(this);
    const finish = () => {
      if (this.casting === casting) {
        this.casting = undefined;
      }
      this.countCast(playerIndex, cardDef, from, x);
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: face ?? card.name,
        kind: 'spell',
        card,
        ...(face && { face }),
        ...(held?.adds && { adds: held.adds }),
        mode,
        targets,
        ...(held?.copy && { copy: true }),
        exileAfter: route?.exileAfter || held?.exile,
        ...(held?.bottom && { bottomAfter: true }),
        flashback: !!held?.exile && !resolving,
        from,
        text: mode.text,
        x,
        kicked,
        paid,
        ...this.chosenOf(modes, picked),
        divide,
        manaFrom: plan.flatMap(unit => (unit.perm ? [unit.perm.id] : [])),
        manaSources: casting.sources,
        spent: casting.spent,
        // Only the card's own alternative cost (evoke, impending) is remembered on the permanent.
        ...(alt && alt === cardDef.alt && { alt: true }),
        finality: held?.finality,
        // ponytail: sunburst counts the colours the tapped sources could have made, capped at the mana spent.
        colors: Math.min(plan.length, new Set(plan.flatMap(unit => unit.colors.filter(k => k !== 'C'))).size),
      });
      const item = this.stack.at(-1)!;
      for (const unit of plan) {
        unit.rider?.(this, item);
      }
      if (action.holdPriority) {
        item.hold = true;
      }
      // A spell cast as an effect resolves says whether it was free, and names X only when it was paid for.
      let how = route?.note ?? (held?.face ? ` as ${held.face}` : '');
      if (resolving) {
        how = held?.free ? ' without paying its mana cost' : '';
      }
      const named = (cardDef.cost.x && !held?.free) || cardDef.xExtra || (cardDef.cost.x && !resolving);
      this.event(
        `${player.name} casts ${card.name}${how}${named ? ` with X = ${x}` : ''}${kicked ? ' (kicked)' : ''}${mode.name && !resolving ? ` (${mode.name})` : ''}${targets.some(Boolean) ? ` targeting ${targets.filter(Boolean).join(', ')}` : ''}.`,
      );
      this.afterCast(playerIndex, item, modes.length > 1);
    };
    // Each remaining cost asks its own question (which card to discard, what to sacrifice) once the mana is paid.
    extras.reduceRight<() => void>(
      (next, extra) => () => this.payExtra(extra, { card }, playerIndex, paid, next),
      finish,
    )();
  }

  /**
   * Counts a cast spell in everything that counts the turn's spells: `casts`, the player's `spells` and `noncreature`,
   * each of its card types and subtypes ("cast:instant", "cast:Otter") and the zone it was cast from
   * ("castFrom:hand"); a copy cast from nowhere counts under no zone. The turn log keeps a record of it as well (see
   * TurnLog). Whatever casts a spell some other way than cast() calls this, as a prepared spell does.
   * `x` is the X chosen, which the mana value of the spell on the stack counts (CR 202.3e).
   */
  countCast(playerIndex: number, cardDef: CardDef, from?: string, x = 0) {
    this.casts[playerIndex] += 1;
    this.bump(playerIndex, 'spells');
    if (!cardDef.types.includes('creature')) {
      this.bump(playerIndex, 'noncreature');
    }
    for (const kind of new Set([...cardDef.types, ...cardDef.subtypes])) {
      this.bump(playerIndex, `cast:${kind}`);
    }
    if (from) {
      this.bump(playerIndex, `castFrom:${from}`);
    }
    this.turnLog.cast.push({
      player: playerIndex,
      name: cardDef.name,
      types: [...cardDef.types, ...cardDef.subtypes],
      legendary: cardDef.legendary,
      mv: stackMv(cardDef, x),
      from,
    });
  }

  /**
   * Asks a question about costs that are not mana as though a planned mana payment had been made: the permanents
   * it taps are tapped, those it sacrifices are gone and the mana it takes from the pool is spent, for the length of
   * the question. So a creature tapped for mana is not also one to tap for the cost, and a Treasure sacrificed for
   * mana is not the artifact to sacrifice.
   */
  protected afterMana(playerIndex: number, plan: NonNullable<ReturnType<Actions['plan']>>, ask: () => boolean) {
    const player = this.players[playerIndex];
    const { pool } = player;
    const all = this.battlefield;
    const tapped = plan.flatMap(unit => (unit.perm && !unit.sac && !unit.perm.tapped ? [unit.perm] : []));
    const gone = plan.flatMap(unit => (unit.perm && unit.sac ? [unit.perm] : []));
    for (const permanent of tapped) {
      permanent.tapped = true;
    }
    if (gone.length) {
      this.battlefield = all.filter(permanent => !gone.includes(permanent));
    }
    player.pool = pool.filter((_, i) => !plan.some(unit => unit.poolIdx === i));
    try {
      return ask();
    } finally {
      for (const permanent of tapped) {
        permanent.tapped = false;
      }
      if (gone.length) {
        this.battlefield = all;
      }
      player.pool = pool;
    }
  }

  protected afterCast(playerIndex: number, item: StackItem, modal: boolean) {
    const cardDef = this.spellDef(item);
    if (this.players[playerIndex].stats.nextNoCounter) {
      item.noCounter = true;
      this.players[playerIndex].stats.nextNoCounter = 0;
    }
    this.wardTriggers(item);
    cardDef.h?.onCast?.(this, item);
    for (const mechanic of this.mechanics) {
      mechanic.cast?.(this, item);
    }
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
    if (!cardDef.types.includes('creature')) {
      this.emit('castNoncreature', { player: playerIndex, item });
    }
    this.emit('cast', { player: playerIndex, item, d: cardDef });
    if (modal) {
      this.dilemma(playerIndex);
    }
    this.passes = 0;
  }

  protected dilemma(playerIndex: number) {
    this.bump(playerIndex, 'dilemmas');
    this.emit('dilemma', { player: playerIndex });
  }

  /**
   * Casts a card while something else resolves (CR 608.2g): timing rules do not apply and the card is cast from
   * wherever it is. Without `pay` it is cast without paying its mana cost, so its X is 0 (CR 107.3b), but cost
   * increases and additional costs are still paid (CR 601.2f); with `pay` it costs what casting it would, X and
   * reductions included. `copy` casts the given new card as a copy, `any` lets mana of any type be spent,
   * `exileAfter` and `bottom` send the card to exile or the bottom of its owner's library instead of a graveyard as
   * it leaves the stack, and `add` is a cost that is not mana, paid with it ("by discarding a card rather than paying
   * its mana cost"). The choices the cast needs (mode, targets, x, kicker, sacrifice) are asked as one "targets"
   * decision that lists them as a cast option does. `cost` is paid in place of the mana cost (a miracle cost).
   * Returns false when the card cannot be cast this way now. `otherwise` runs then, and when the player stops
   * casting it at the targets question, which comes after castFree has returned.
   */
  castFree(playerIndex: number, card: Card, options: FreeCast = {}) {
    const held = this.freeTerms(card, options);
    const option = this.castOption(playerIndex, card, undefined, undefined, undefined, undefined, held);
    if (!option) {
      options.otherwise?.();
      return false;
    }
    const [only] = option.modes;
    if (option.modes.length === 1 && !only.targets.length && !option.x && !option.kicker && !option.sacrifice) {
      this.castWith(playerIndex, held, { mode: only.mode });
      return true;
    }
    this.ask({
      player: playerIndex,
      kind: 'targets',
      prompt: `Casting ${card.name}${held.free ? ' without paying its mana cost' : ` for ${option.cost}`}. Choose ${option.modes.length > 1 ? 'a mode and ' : ''}targets${option.x ? ', x' : ''}${option.kicker ? ', whether to kick it' : ''}${option.sacrifice ? ' and what to sacrifice' : ''}.`,
      data: { ...option, cancel: 'send "cancel": true to stop casting it, as when no choice you could make is legal' },
      // CR 601.2: a cast that cannot be completed is undone, and the effect carries on as if the player had declined.
      answer: answer => {
        if (!answer.cancel) {
          this.castWith(playerIndex, held, { ...answer, card: card.id });
          return;
        }
        this.event(`${this.pname(playerIndex)} stops casting ${card.name}.`);
        options.otherwise?.();
      },
    });
    return true;
  }

  /**
   * Whether castFree could cast the card on these terms right now, for an effect that offers a choice of cards.
   */
  canCastNow(playerIndex: number, card: Card, options: FreeCast = {}) {
    return !!this.castOption(
      playerIndex,
      card,
      undefined,
      undefined,
      undefined,
      undefined,
      this.freeTerms(card, options),
    );
  }

  protected freeTerms(card: Card, options: FreeCast): Permit {
    return {
      c: card,
      zone: [],
      free: !options.pay,
      resolving: true,
      spellOnly: true,
      ...(options.copy && { copy: true }),
      ...(options.any && { any: true }),
      ...(options.exileAfter && { exile: true }),
      ...(options.bottom && { bottom: true }),
      ...(options.add && { add: options.add }),
      ...(options.cost && { cost: options.cost, free: false }),
    };
  }

  /**
   * Printed activated abilities, then equip, then what the game's mechanics add.
   */
  abilities(permanent: Perm): Activated[] {
    const cardDef = this.defOf(permanent);
    const out = this.printedAbilities(permanent, cardDef);
    // Loyalty abilities that other permanents give to planeswalkers.
    if (cardDef.types.includes('planeswalker')) {
      for (const source of this.holders('pwGrant')) {
        if (source.ctrl === permanent.ctrl) {
          out.push(...(this.defOf(source).pwGrant ?? []));
        }
      }
    }
    // Abilities an effect or another permanent's static ability gives it, after its own so those keep their numbers.
    for (const boost of this.granting(permanent)) {
      if (boost.abilities) {
        out.push(...boost.abilities);
      }
      for (const name of boost.gains ?? []) {
        out.push(...this.printedAbilities(permanent, def(name)));
      }
    }
    // Then the activated abilities of other cards it has (see the `abilitiesOf` hook), but not their mana abilities,
    // which pay for things as its own do.
    // With `once` each of them may be activated once each turn, counted by the card's name and its place there.
    // ponytail: a borrowed mana ability that pays automatically (see sources) is held back only by its tap cost.
    for (const source of this.holders('h:abilitiesOf')) {
      const got = this.defOf(source).h?.abilitiesOf?.(this, source, permanent);
      for (const name of got?.names ?? []) {
        const borrowed = this.printedAbilities(permanent, def(name));
        out.push(
          ...(got!.once ? borrowed.map((each, i) => ({ ...each, once: true, onceKey: `${name}#${i}` })) : borrowed),
        );
      }
    }
    return out;
  }

  /**
   * The activated abilities a card's definition gives the permanent: those printed, equip, and a mechanic's.
   */
  protected printedAbilities(permanent: Perm, cardDef: CardDef): Activated[] {
    const out = [...cardDef.activated];
    if (cardDef.equip) {
      out.push({
        cost: { mana: cardDef.equip },
        sorcery: true,
        kind: 'equip',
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
    for (const mechanic of this.mechanics) {
      mechanic.abilities?.(this, permanent, cardDef, out);
    }
    return out;
  }

  protected activateCheck(playerIndex: number, permanent: Perm, idx: number) {
    const ability = this.abilities(permanent)[idx];
    if (!ability) {
      throw err('no_such_ability', `${this.label(permanent)} has no ability ${idx}.`);
    }
    const lock = this.locked();
    if (lock && !ability.mana) {
      throw err('timing', lock);
    }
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
    if (ability.once && permanent.used[ability.onceKey ?? `a${idx}`] === this.turn) {
      throw err('once_per_turn', 'That ability has already been activated this turn.');
    }
    const why = ability.only?.(this, permanent, playerIndex) ?? this.activateBan(playerIndex, permanent, ability);
    if (why) {
      throw err('timing', why);
    }
    if (ability.cost.sac && !this.canSacrifice(permanent)) {
      throw err('cannot_pay', `${this.label(permanent)} can't be sacrificed, so that cost can't be paid.`);
    }
    // A permanent that taps itself for {T} is no longer untapped to pay the rest of the cost (tap another).
    const untapped = !permanent.tapped;
    if (ability.cost.tap && untapped) {
      permanent.tapped = true;
    }
    const able = !ability.cost.extra || ability.cost.extra.can(this, permanent, playerIndex);
    if (ability.cost.tap && untapped) {
      permanent.tapped = false;
    }
    if (!able) {
      throw err('cannot_pay', `You cannot pay the cost of that ability: ${ability.text}`);
    }
    if (ability.cost.tap) {
      if (permanent.tapped) {
        throw err('already_tapped', `${this.label(permanent)} is already tapped.`);
      }
      if (this.isCreature(permanent) && permanent.sick && !this.ignoresSickness(permanent)) {
        throw err(
          'summoning_sick',
          `${this.label(permanent)} has summoning sickness and cannot use {T} abilities yet.`,
        );
      }
    }
    return ability;
  }

  /**
   * Whether an ability's further cost can still be paid once the mana is: a Treasure that is sacrificed for mana
   * cannot also be the artifact the ability has its controller sacrifice.
   */
  protected affordable(
    playerIndex: number,
    permanent: Perm,
    ability: Activated,
    plan: { perm?: Perm; sac?: boolean }[],
  ) {
    const spent = plan.filter(unit => unit.sac).map(unit => unit.perm);
    if (!ability.cost.extra || !spent.length) {
      return true;
    }
    const all = this.battlefield;
    this.battlefield = all.filter(other => !spent.includes(other));
    const can = ability.cost.extra.can(this, permanent, playerIndex);
    this.battlefield = all;
    return can;
  }

  /**
   * What the mana for an ability may be spent on, and whether creatures may be tapped to pay for it: "ability",
   * "source:<type>" for each card type and subtype of its source, "kind:<kind>" for an equip, crew or other kind of
   * ability, "artifact" when the source is an artifact, and "convoke".
   */
  protected abilityTag(permanent: Perm, ability: Activated) {
    const tags = [
      this.hasType(permanent, 'artifact') && 'artifact',
      ability.cost.convoke && 'convoke',
      'ability',
      ...this.kindsOf(permanent).map(kind => `source:${kind}`),
      ability.kind && `kind:${ability.kind}`,
    ];
    return tags.filter(Boolean).join(' ');
  }

  /**
   * The same for an ability of a card in a hand, a graveyard or exile, read from the card: "ability",
   * "source:<type>" for each card type and subtype it has, "artifact" when it is an artifact card, and
   * "kind:<kind>" for cycling, ninjutsu or another kind of ability.
   */
  cardAbilityTag(card: Card, kind?: string) {
    const cardDef = def(card.name);
    const tags = [
      cardDef.types.includes('artifact') && 'artifact',
      'ability',
      ...[...cardDef.types, ...cardDef.subtypes].map(type => `source:${type}`),
      kind && `kind:${kind}`,
    ];
    return tags.filter(Boolean).join(' ');
  }

  /**
   * The mana sources a player named to pay with, sent as "mana": permanent ids and "pool:<index>" for mana in
   * their pool. Without it the engine chooses.
   */
  protected manaChoice(action: any): string[] | undefined {
    const { mana } = action;
    if (mana === undefined) {
      return undefined;
    }
    if (!Array.isArray(mana) || mana.some(id => typeof id !== 'string')) {
      throw err(
        'bad_action',
        'Send "mana" as a list of the ids of permanents you tap for mana and "pool:<index>" entries.',
      );
    }
    return mana;
  }

  /**
   * The cheapest an ability can cost before its targets are chosen: with no target, or with any one candidate for
   * its first target, as a reduction for "abilities that target this creature" needs. Legal actions list the
   * ability when that much can be paid.
   */
  protected cheapestAbility(playerIndex: number, ability: Activated, holder: Perm | { card: Card }): Cost {
    const plain = this.abilityCost(playerIndex, ability, holder);
    if (!this.holders('h:abilityTax').size) {
      return plain;
    }
    const source = 'id' in holder ? holder.id : undefined;
    let best = plain;
    for (const mode of ability.modes) {
      if (!mode.targets.length) {
        continue;
      }
      for (const id of this.candidates(mode.targets[0], playerIndex, source)) {
        const cost = this.abilityCost(playerIndex, ability, holder, 0, [id]);
        if (cost.generic < best.generic) {
          best = cost;
        }
      }
    }
    return best;
  }

  /**
   * The X a player chose for an activated ability with {X} in its mana cost or in a cost that defines X, sent as
   * "x"; 0 for any other ability.
   */
  protected abilityX(ability: Activated, action: any): number {
    if (!ability.cost.mana?.x && !ability.cost.extra?.definesX) {
      return 0;
    }
    if (!Number.isInteger(action.x) || action.x < 0) {
      throw err('bad_action', 'That ability has X in its cost. Send "x" with the value you choose (0 or more).');
    }
    return action.x;
  }

  /**
   * The keywords a spell resolves with: its own and those `spellKws` hooks give it ("Instant and sorcery spells you
   * control have lifelink").
   */
  protected spellKws(item: StackItem, cardDef?: CardDef) {
    const out = new Set([...(cardDef?.keywords ?? []), ...(item.kws ?? [])]);
    if (item.kind !== 'spell') {
      return out;
    }
    for (const source of this.holders('h:spellKws')) {
      for (const keyword of this.defOf(source).h?.spellKws?.(this, source, item) ?? []) {
        out.add(keyword);
      }
    }
    return out;
  }

  /**
   * Abilities of cards that are in a hand, a graveyard or exile, such as "Discard this card:".
   */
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
        if (x?.by === playerIndex && this.same(x.ref)) {
          out.push({ c: card, zone: 'exile', ab: x.ab, ability: 0 });
        }
      }
      if (!this.gyAbs.size) {
        continue;
      }
      for (const card of owner.graveyard) {
        const own = (def(card.name).zoneAbs ?? []).filter(z => z.zone === 'graveyard').length;
        (this.gyAbs.get(card.id) ?? []).forEach((x, i) => {
          if (x.by === playerIndex && !x.until?.(this)) {
            out.push({ c: card, zone: 'graveyard', ab: x.ab, ability: own + i });
          }
        });
      }
    }
    return out;
  }

  protected cardAbilityOk(playerIndex: number, z: { c: Card; ab: Activated }) {
    const { ab: ability, c: card } = z;
    if (this.locked()) {
      return this.locked();
    }
    if (ability.sorcery && !this.sorceryTime(playerIndex)) {
      return 'That ability can be activated only during your own main phase while the stack is empty.';
    }
    return (
      ability.only?.(this, { card }, playerIndex) ??
      this.activateBan(playerIndex, { card }, ability) ??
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
    if (why) {
      throw err('timing', why);
    }
    const x = this.abilityX(ability, action);
    // The card is the ability's source, for "another target" and for protection from its qualities.
    const aim = { x, by: def(card.name) };
    const mode = this.slotted(
      this.modeOf(ability.modes, action.mode),
      undefined,
      playerIndex,
      undefined,
      x,
      card.id,
      aim,
    );
    const targets = this.checkTargets(mode, action.targets, playerIndex, card.id, aim);
    if (ability.cost.extra && !ability.cost.extra.can(this, { card }, playerIndex, x)) {
      throw err('cannot_pay', `You cannot pay the cost of that ability: ${ability.text}`);
    }
    const cost = this.abilityCost(playerIndex, ability, { card }, x, targets);
    const plan = this.plan(playerIndex, cost, 0, [], this.cardAbilityTag(card, ability.kind), this.manaChoice(action));
    if (!plan) {
      throw err('insufficient_mana', `You cannot pay ${costText(cost)} with those mana sources.`);
    }
    this.pay(playerIndex, plan);
    // "Discard this card" is a discard, which the log already shows as the activation.
    if (ability.cost.card === 'discard' && z.zone === 'hand') {
      this.discardCards(playerIndex, [card], playerIndex, true);
    } else if (ability.cost.card) {
      let destination: 'graveyard' | 'bottom' | 'exile' = 'exile';
      if (ability.cost.card === 'discard') {
        destination = 'graveyard';
      } else if (ability.cost.card === 'bottom') {
        destination = 'bottom';
      }
      this.move(card, destination);
    }
    // `ref` is the card as the object it is now (CR 400.7): an ability that returns "this card" finds it only while
    // game.same(ctx.paid.ref) holds.
    const paid: any = { card, x, ref: this.ref(card) };
    const push = () => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: `${card.name} ability`,
        kind: 'ability',
        abilityKind: 'activated',
        ...(ability.uncopiable && { uncopiable: true }),
        mode,
        targets,
        text: mode.text,
        paid,
        x,
      });
      const item = this.stack.at(-1)!;
      this.event(
        `${player.name} activates ${card.name} from their ${z.zone}: ${ability.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(item);
      this.emit('activated', { player: playerIndex, name: card.name, card, item, ability });
      this.passes = 0;
    };
    if (ability.cost.extra) {
      this.payExtra(ability.cost.extra, { card }, playerIndex, paid, push);
    } else {
      push();
    }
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
    const picked = this.modeOf(ability.modes, action.mode);
    const x = this.abilityX(ability, action);
    const mode = this.slotted(picked, permanent, playerIndex, undefined, x, permanent.id, { x });
    const targets = this.checkTargets(mode, action.targets, playerIndex, permanent.id, { x });
    if ((x || ability.cost.extra?.definesX) && ability.cost.extra) {
      const untapped = !permanent.tapped;
      if (ability.cost.tap && untapped) {
        permanent.tapped = true;
      }
      const able = ability.cost.extra.can(this, permanent, playerIndex, x);
      if (ability.cost.tap && untapped) {
        permanent.tapped = false;
      }
      if (!able) {
        throw err('cannot_pay', `You cannot pay the cost of that ability with X = ${x}: ${ability.text}`);
      }
    }
    // A mechanic may take over the ability: station taps a creature as a cost, a prepared spell is cast.
    let special: Activation | undefined;
    for (const mechanic of this.mechanics) {
      special ??= mechanic.activating?.(this, playerIndex, permanent, ability, mode, targets, x);
    }
    const cost = this.abilityCost(playerIndex, ability, permanent, x, targets);
    const plan = this.plan(
      playerIndex,
      cost,
      0,
      [permanent.id, ...(special?.exclude ?? [])],
      this.abilityTag(permanent, ability),
      this.manaChoice(action),
    );
    if (!plan) {
      throw err('insufficient_mana', `You cannot pay ${costText(cost)} with those mana sources.`);
    }
    if (!this.affordable(playerIndex, permanent, ability, plan)) {
      throw err('cannot_pay', `You cannot pay the cost of that ability: ${ability.text}`);
    }
    const loyaltyX = ability.cost.loyalty === 'X' ? action.x : 0;
    if (
      ability.cost.loyalty === 'X' &&
      (!Number.isInteger(loyaltyX) || loyaltyX < 0 || loyaltyX > (permanent.counters.loyalty ?? 0))
    ) {
      throw err('loyalty', `Send "x" from 0 to ${permanent.counters.loyalty ?? 0}, the loyalty counters you remove.`);
    }
    const divide = this.shares(mode, targets, action.divide, { ctrl: playerIndex, source: permanent.id, x: loyaltyX });
    this.pay(playerIndex, plan);
    if (ability.cost.tap) {
      this.tap(permanent, playerIndex);
    }
    if (ability.cost.sac) {
      this.sacrifice(permanent);
    }
    permanent.used[`a${idx}`] = this.turn;
    if (ability.onceKey) {
      permanent.used[ability.onceKey] = this.turn;
    }
    if (ability.cost.loyalty !== undefined) {
      const loyaltyChange = ability.cost.loyalty === 'X' ? -loyaltyX : ability.cost.loyalty;
      permanent.used.loyalty = this.turn;
      if (loyaltyChange > 0) {
        this.putCounters(permanent, 'loyalty', loyaltyChange, true);
      } else {
        permanent.counters.loyalty = (permanent.counters.loyalty ?? 0) + loyaltyChange;
      }
      this.bump(playerIndex, 'loyalty');
      this.emit('loyalty', { player: playerIndex, perm: permanent, removed: -loyaltyChange });
    }
    let item: Mode = mode;
    let chosen = targets;
    if (special) {
      const replaced = special.paid();
      if (!replaced) {
        return;
      }
      item = replaced.mode;
      chosen = replaced.targets;
    }
    const { name } = this.defOf(permanent);
    const label = this.label(permanent);
    const paid: any = x ? { x } : {};
    const push = () => {
      // CR 605.3b: a mana ability resolves as it is activated and does not use the stack.
      if (ability.mana) {
        this.event(`${this.pname(playerIndex)} activates ${label}: ${ability.text}`);
        // A mana ability activated: `mana` says so, and there is no `item`.
        this.emit('activated', { player: playerIndex, name, perm: permanent, ability, mana: true });
        this.run(item.effects, {
          ctrl: playerIndex,
          targets: chosen,
          source: permanent.id,
          name,
          kws: this.kws(permanent),
          paid,
          x,
          tapMana: !!ability.cost.tap,
        });
        return;
      }
      this.stack.push({
        id: this.newId('s'),
        ctrl: playerIndex,
        name: `${name} ability`,
        kind: 'ability',
        abilityKind: 'activated',
        ...(ability.uncopiable && { uncopiable: true }),
        mode: item,
        targets: chosen,
        source: permanent.id,
        text: item.text,
        paid,
        x: loyaltyX || x,
        divide,
        flips: permanent.flips ?? 0,
        ...this.chosenOf(ability.modes, picked),
      });
      this.event(
        `${this.pname(playerIndex)} activates ${label}: ${ability.text}${chosen.some(Boolean) ? ` (targets ${chosen.filter(Boolean).join(', ')})` : ''}`,
      );
      const pushed = this.stack.at(-1)!;
      this.wardTriggers(pushed);
      // An ability activated that is not a mana ability: `item` is it on the stack and `ability` what was activated.
      this.emit('activated', { player: playerIndex, name, perm: permanent, item: pushed, ability });
      if (ability.modes.length > 1) {
        this.dilemma(playerIndex);
      }
      this.passes = 0;
    };
    if (ability.cost.extra) {
      this.payExtra(ability.cost.extra, permanent, playerIndex, paid, push);
    } else {
      push();
    }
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
    } else {
      this.prio = null;
    }
  }

  protected resolveTop() {
    const item = this.stack.pop()!;
    const src = this.perm(item.source);
    const cardDef = item.card && this.spellDef(item);
    const aim = this.aimOf(item);
    const legal = item.targets.map((targetId, i) =>
      targetId && this.candidates(item.mode.targets[i], item.ctrl, item.source, aim).includes(targetId)
        ? targetId
        : null,
    );
    // `resolved` is false for a spell that fizzled. A mechanic may put a resolved spell's card somewhere itself.
    const done = (resolved = false) => {
      if (!item.card || item.copy) {
        return;
      }
      if (resolved && this.mechanics.some(mechanic => mechanic.resolved?.(this, item))) {
        return;
      }
      this.offStack(item);
    };
    if (item.targets.some(Boolean) && !legal.some(Boolean)) {
      this.event(`${item.name} has no legal targets left and does not resolve.`);
      done();
      return;
    }
    this.event(`${item.name} resolves.`);
    if (item.kind === 'spell' && !cardDef!.types.includes('instant') && !cardDef!.types.includes('sorcery')) {
      this.enter(item.card!, item.ctrl, {
        attachTo: cardDef!.enchant || cardDef!.enchantPlayer ? legal[0]! : undefined,
        token: item.copy,
        face: item.face,
        // A copy that was put on the stack without being cast keeps the choices but has no caster.
        cast: {
          x: item.x,
          kicked: item.kicked,
          colors: item.colors,
          ...(!item.uncast && { by: item.ctrl, from: item.from }),
          ...(item.spent && { spent: item.spent }),
          ...(item.manaSources && { manaSources: item.manaSources }),
          ...(item.alt && { alt: true }),
        },
        ...(item.except && { except: item.except }),
        ...(item.adds && { perma: [item.adds] }),
        ...(item.finality && { counters: { finality: 1 } }),
        item,
      });
      return;
    }
    const ctx: Ctx = {
      ctrl: item.ctrl,
      targets: legal,
      source: item.source,
      name: item.name,
      // An ability whose source has left has the keywords that source last had (CR 608.2h), for its lifelink.
      kws: src ? this.kws(src) : (this.lki(item.source)?.kws ?? this.spellKws(item, cardDef)),
      x: item.x,
      kicked: item.kicked,
      ev: item.ev,
      paid: item.paid,
      divide: item.divide,
      item,
    };
    // What is resolving, so that damage a spell deals is recorded as dealt by it (see TurnLog's `damage`).
    this.resolving = item;
    this.queue.unshift(() => {
      if (this.resolving === item) {
        this.resolving = undefined;
      }
      done(true);
    });
    this.run(item.mode.effects, ctx);
  }

  /**
   * One entry of a player's legal casts for this card, or undefined when it cannot be cast now. `routeCost` is the
   * cost of a mechanic's own way of casting the card, which replaces any permission the player holds for it.
   * `which` picks one of several permissions the card has, and is sent back as "permit"; a card in hand with no
   * `which` is its ordinary cast. `known` is the player's permissions when the caller has them already, and `given`
   * the terms to use instead of a permission's, as castFree has them.
   */
  protected castOption(
    playerIndex: number,
    card: Card,
    routeCost?: Cost,
    face?: string,
    which?: number,
    known?: Permit[],
    given?: Permit,
  ) {
    const player = this.players[playerIndex];
    try {
      const plain = routeCost || (which === undefined && player.hand.includes(card));
      const held =
        given ?? (plain ? undefined : (known ?? this.permits(playerIndex)).filter(x => x.c === card)[which ?? 0]);
      const resolving = !!held?.resolving;
      const {
        d: cardDef,
        cost: printed,
        modes,
      } = this.castCheck(playerIndex, card, face ?? held?.face, resolving, held);
      const from = this.whereIs(card)?.name;
      if (held?.landOnly || !this.permitsSpell(held, cardDef)) {
        return undefined;
      }
      const tags = this.spendTags(cardDef, held, from, playerIndex);
      const aim = { by: cardDef };
      // The costs that are not mana must still be payable once the mana is (see afterMana).
      const able = (plan: ReturnType<Actions['plan']>, extras: Extra[]) =>
        !!plan &&
        this.afterMana(playerIndex, plan, () => extras.every(extra => extra.can(this, { card }, playerIndex)));
      const allowed = this.castableModes(modes, playerIndex);
      // A cost that depends on the mode or the targets (tiered, Hooks.cost) is tried for each mode, with no target
      // and with each candidate for its first target; the modes listed are those some choice makes affordable.
      // ponytail: only the first target slot is varied, which every such card so far needs.
      const varies =
        !!cardDef.h?.cost ||
        this.holders('h:cost').size > 0 ||
        this.mechanics.some(mechanic => mechanic.extraCost?.(this, cardDef, 0));
      const tries = varies
        ? allowed.flatMap(mode => {
            const index = modes.indexOf(mode);
            const firsts = mode.targets.length ? this.candidates(mode.targets[0], playerIndex, undefined, aim) : [];
            return [{ mode: index, targets: [] as string[] }, ...firsts.map(id => ({ mode: index, targets: [id] }))];
          })
        : [{ mode: 0, targets: [] as string[] }];
      const stripped = {
        ...cardDef,
        cost: { ...cardDef.cost, x: false },
        xExtra: false,
        addSac: undefined,
        addSacAny: undefined,
      };
      const priced = tries.map(choice => ({
        ...choice,
        ...this.price(
          playerIndex,
          stripped,
          held?.cost ?? routeCost ?? printed,
          {},
          held,
          choice.targets,
          from,
          choice.mode,
        ),
      }));
      const canPay = new Map<string, boolean>();
      const affordable = priced.filter(choice => {
        const key = `${costText(choice.cost)} ${choice.life}`;
        if (!canPay.has(key)) {
          const extras = [...this.extras(cardDef, held), ...(choice.life ? [lifeCost(choice.life)] : [])];
          canPay.set(key, able(this.plan(playerIndex, choice.cost, 0, [card.id], tags), extras));
        }
        return canPay.get(key);
      });
      const { cost } = affordable[0] ?? priced[0] ?? { cost: printed };
      const normal = affordable.length > 0;
      // The alternative costs this player could pay for this card right now, by their place among its alternatives.
      const alts = routeCost ? [] : this.alternatives(playerIndex, card, held, cardDef);
      const payable = alts.flatMap((alt, i) => {
        const terms = { c: card, zone: [], ...held, noX: true };
        const { cost: altCost } = this.price(playerIndex, stripped, alt.cost, {}, terms, [], from);
        return able(this.plan(playerIndex, altCost, 0, [card.id], tags), this.extras(cardDef, held, alt)) ? [i] : [];
      });
      const other = payable.length > 0;
      // A mode whose slots follow X is checked with no slots and shown with the most it could have.
      const least = modes.map(mode => this.unpicked(mode, playerIndex, undefined, aim, false));
      const ready = allowed.map(mode => least[modes.indexOf(mode)]);
      if ((!normal && !other) || !this.targetable(ready, playerIndex, undefined, aim)) {
        return undefined;
      }
      const fits = new Set(affordable.map(choice => choice.mode));
      const sacrificeOptions = this.battlefield.filter(
        permanent =>
          permanent.ctrl === playerIndex &&
          this.matches(
            { ...(cardDef.addSac ?? cardDef.addSacAny ?? cardDef.kicker?.sac), ctrl: undefined },
            permanent,
            playerIndex,
          ) &&
          this.canSacrifice(permanent),
      );
      if (cardDef.addSac && !sacrificeOptions.length) {
        return undefined;
      }
      let heldIn = 'exile';
      if (held?.zone === player.graveyard) {
        heldIn = 'graveyard';
      } else if (held?.zone === player.library) {
        heldIn = 'library';
      }
      const exes = '{X}'.repeat(cardDef.cost.xn ?? 1);
      // CR 107.3b: a spell cast without paying its mana cost has X = 0, so there is no X to choose.
      const showsX = cardDef.cost.x && !held?.free;
      let terms = held?.cost ? `costs ${costText(held.cost)}` : 'its own cost';
      if (held?.free) {
        terms = 'without paying its mana cost';
      }
      return {
        card: card.id,
        name: card.name,
        ...(face && { face }),
        ...(held?.face && { castAs: held.face }),
        cost: (showsX ? exes : '') + costText(cost),
        // Only the modes that can be cast now, each with targets enough for it and a cost that can be paid.
        modes: this.modeViews(
          modes.map(mode => this.unpicked(mode, playerIndex, undefined, aim, true)),
          playerIndex,
          undefined,
          aim,
        ).filter(
          (_view, i) =>
            allowed.includes(modes[i]) &&
            this.targetable([least[i]], playerIndex, undefined, aim) &&
            (!varies || !normal || fits.has(i)),
        ),
        ...(held && !resolving && { from: heldIn }),
        ...(which !== undefined && {
          permit: which,
          permitTerms: `${terms}${held?.face ? `, cast as ${held.face}` : ''}${held?.exile ? ', exiled as it leaves the stack' : ''}; send "permit": ${which} to cast it this way`,
        }),
        ...(cardDef.spendColors && {
          spend:
            'optional: send "spend" with a list of colour letters (W, U, B, R, G, C) that the mana you spend must include, since this card asks which colours were spent',
        }),
        ...(showsX && {
          x: `send "x" with the value you choose; each X costs ${cardDef.cost.xn ? `${cardDef.cost.xn} more generic mana, because the cost has ${exes}` : 'one more generic mana'}`,
        }),
        ...(cardDef.xExtra &&
          !cardDef.cost.x && { x: 'send "x" with the value you choose for the X in its additional cost' }),
        ...(cardDef.kicker && { kicker: `optional: send "kicked": true and pay ${cardDef.kicker.text} as well` }),
        ...((cardDef.addSac || cardDef.kicker?.sac) && {
          sacrifice: `send "sacrifice" with the id of the permanent you sacrifice for this ${cardDef.addSac ? 'additional' : 'kicker'} cost`,
          sacrificeOptions: sacrificeOptions.map(permanent => permanent.id),
        }),
        ...(cardDef.addSacAny && {
          sacrifice:
            'send "sacrifice" with a list of the ids of the permanents you sacrifice for this additional cost; the list may be empty',
          sacrificeMany: true,
          sacrificeOptions: sacrificeOptions.map(permanent => permanent.id),
        }),
        // One alternative keeps the plain "alt": true; with more, or when the first cannot be paid, "altOptions" lists
        // the numbers that can.
        ...(other &&
          (payable.length === 1 && payable[0] === 0
            ? { alt: `send "alt": true to pay ${alts[0].text} instead of this spell's mana cost` }
            : {
                alt: `send "alt" with one of the numbers in altOptions to pay that instead of this spell's mana cost: ${alts.map((alt, i) => `${i} = ${alt.text}`).join('; ')}`,
                altOptions: payable,
              })),
        ...(other && !normal && { altOnly: true }),
      };
    } catch (error) {
      if (!(error instanceof RuleError)) {
        throw error;
      }
      return undefined;
    }
  }

  legal(playerIndex: number) {
    const player = this.players[playerIndex];
    const out: Record<string, any[]> = { lands: [], cast: [] };
    for (const mechanic of this.mechanics) {
      if (mechanic.legalKey) {
        out[mechanic.legalKey] = [];
      }
    }
    out.activate = [];
    if (this.pending || this.prio !== playerIndex || this.winner !== null) {
      return out;
    }
    const others = this.permits(playerIndex);
    const seen = new Map<Card, number>();
    [...player.hand, ...others.map(x => x.c)].forEach((card, i) => {
      const cardDef = def(card.name);
      // A card in hand is listed for its ordinary cast first, and again, numbered, for each permission it has.
      const heldInHand = i >= player.hand.length && player.hand.includes(card);
      if (cardDef.types.includes('land')) {
        if (
          !heldInHand &&
          this.sorceryTime(playerIndex) &&
          player.landPlayed < this.landLimit(playerIndex) &&
          (i < player.hand.length || !others.find(x => x.c === card)?.spellOnly) &&
          !this.playBan(playerIndex, card)
        ) {
          out.lands.push(card.id);
        }
      } else {
        // A card outside the hand with two or more permissions on different terms is listed once for each of them,
        // numbered.
        let which: number | undefined;
        const terms = new Set(
          others
            .filter(x => x.c === card)
            .map(
              x =>
                `${x.cost ? costText(x.cost) : ''} ${!!x.exile} ${!!x.free} ${!!x.finality} ${!!x.spellOnly} ${x.face ?? ''}`,
            ),
        );
        if (heldInHand || (i >= player.hand.length && terms.size > 1)) {
          which = seen.get(card) ?? 0;
          seen.set(card, which + 1);
        }
        const option = this.castOption(playerIndex, card, undefined, undefined, which, others);
        if (option) {
          out.cast.push(option);
        }
      }
    });
    for (const mechanic of this.mechanics) {
      mechanic.legal?.(this, playerIndex, out);
    }
    for (const z of this.cardAbilities(playerIndex)) {
      if (this.cardAbilityOk(playerIndex, z)) {
        continue;
      }
      const tags = this.cardAbilityTag(z.c, z.ab.kind);
      if (
        !this.plan(playerIndex, this.cheapestAbility(playerIndex, z.ab, { card: z.c }), 0, [], tags) ||
        !this.targetable(this.unpickedAll(z.ab.modes, playerIndex, z.c.id, false), playerIndex, z.c.id, {
          by: def(z.c.name),
        })
      ) {
        continue;
      }
      out.activate.push({
        permanent: z.c.id,
        name: z.c.name,
        from: z.zone,
        ability: z.ability,
        text: z.ab.text,
        modes: this.modeViews(this.unpickedAll(z.ab.modes, playerIndex, z.c.id, true), playerIndex, z.c.id, {
          by: def(z.c.name),
        }),
        ...xOf(z.ab),
      });
    }
    for (const permanent of this.battlefield) {
      if (permanent.ctrl === playerIndex) {
        this.abilities(permanent).forEach((activated, ability) => {
          try {
            this.activateCheck(playerIndex, permanent, ability);
            const plan = this.plan(
              playerIndex,
              this.cheapestAbility(playerIndex, activated, permanent),
              0,
              [permanent.id],
              this.abilityTag(permanent, activated),
            );
            if (
              !plan ||
              !this.affordable(playerIndex, permanent, activated, plan) ||
              !this.targetable(
                this.unpickedAll(activated.modes, playerIndex, permanent.id, false),
                playerIndex,
                permanent.id,
              )
            ) {
              return;
            }
            const modes = this.modeViews(
              this.unpickedAll(activated.modes, playerIndex, permanent.id, true),
              playerIndex,
              permanent.id,
            );
            if (this.mechanics.some(mechanic => mechanic.abilityOption?.(this, activated, modes) === false)) {
              return;
            }
            out.activate.push({
              permanent: permanent.id,
              name: this.defOf(permanent).name,
              ability,
              text: activated.text,
              modes,
              ...(activated.cost.loyalty === 'X' && { x: 'send "x" with the number of loyalty counters you remove' }),
              ...xOf(activated),
            });
          } catch (error) {
            if (!(error instanceof RuleError)) {
              throw error;
            }
          }
        });
      }
    }
    return out;
  }

  /**
   * An ability's modes as legal actions list them, before its X is known (see unpicked).
   */
  protected unpickedAll(modes: Mode[], ctrl: number, source: string | undefined, most: boolean) {
    return modes.map(mode => this.unpicked(mode, ctrl, source, {}, most));
  }

  protected hasActions(playerIndex: number) {
    return Object.values(this.legal(playerIndex)).some(list => list.length > 0);
  }
}
