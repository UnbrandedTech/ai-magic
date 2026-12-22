/**
 * Carrying out card effects, and putting triggered abilities (ward included) on the stack.
 *
 * @module
 */
import { type Activated, type Boost, type CardDef, def, type Effect, type Mode } from '../cards.ts';
import { derive } from './gameState.ts';
import { MECHANICS } from './mechanics.ts';
import {
  type Aim,
  type Card,
  type Ctx,
  costText,
  ENTER_EVENTS,
  type Perm,
  RuleError,
  type StackItem,
  type TokenSpec,
} from './types.ts';
import { type EnterEntry, type Source, Zones } from './zones.ts';

/**
 * The exceptions of a copy effect (CR 707.9): any part of the card in place of what the copy would have, and in
 * `also` what it has in addition to the copied types, subtypes, keywords and abilities.
 */
export type CopyExcept = Partial<CardDef> & {
  also?: Partial<Pick<CardDef, 'types' | 'subtypes' | 'keywords' | 'triggers' | 'activated'>>;
};
const LISTS = ['types', 'subtypes', 'keywords', 'triggers', 'activated'] as const;
const capital = (word: string) => word[0].toUpperCase() + word.slice(1);

export class Effects extends Zones {
  protected run(effects: Effect[], ctx: Ctx) {
    this.queue.unshift(...effects.map(effect => () => this.exec(effect, ctx)));
  }

  /**
   * What deals the damage of a resolving spell or ability: the permanent whose ability it is, as it last existed if it
   * has left the battlefield (CR 608.2h), or the card of the spell. Every effect that deals damage passes this on.
   */
  dealer(ctx: Ctx): Source | undefined {
    return this.perm(ctx.source) ?? this.lki(ctx.source) ?? (ctx.item?.card ? this.spellDef(ctx.item) : undefined);
  }

  /**
   * The different permanents in these target slots.
   */
  protected slotPerms(slots: number[], ctx: Ctx) {
    return [...new Set(slots.map(i => this.perm(ctx.targets[i])))].filter(permanent => !!permanent);
  }

  protected exec(effect: Effect, ctx: Ctx) {
    if (effect.t === 'made') {
      // Once for each token the mode made, as though it were the target.
      for (const token of ctx.made ?? []) {
        if (this.here(token)) {
          this.exec({ ...effect, t: 0 }, { ...ctx, targets: [token.id] });
        }
      }
      return;
    }
    const me = ctx.ctrl;
    const opp = 1 - me;
    const src = this.perm(ctx.source);
    let ref: string | null | undefined;
    if (effect.t === 'self') {
      ref = ctx.source;
    }
    // What an Aura or Equipment is attached to, or was as it last existed if it has left (CR 608.2h).
    else if (effect.t === 'attached') {
      ref = src ? src.attached : this.lki(ctx.source)?.attached;
    } else if (effect.t !== undefined) {
      ref = ctx.targets[effect.t];
    }
    if (effect.t !== undefined && !ref) {
      return; // target missing, illegal or not chosen
    }
    const permanent = this.perm(ref);
    const tpl = ref?.match(/^P([01])$/) ? +ref[1] : undefined;
    const n = this.amt(effect.n, ctx);
    let each = [tpl ?? me];
    if (effect.each === 'all') {
      each = [me, opp];
    } else if (effect.each === 'opp') {
      each = [opp];
    }
    // A divided effect is carried out once for each target, with the share its controller gave that target.
    if (effect.divided) {
      ctx.targets.forEach((id, i) => {
        if (id && ctx.divide?.[i]) {
          this.exec({ ...effect, divided: false, t: i, n: ctx.divide[i] }, ctx);
        }
      });
      return;
    }
    const dealer = this.dealer(ctx);
    const needPerm =
      ['destroy', 'exile', 'bounce', 'tap', 'stun', 'attach', 'fight'].includes(effect.op) ||
      (['pump', 'counters', 'untap'].includes(effect.op) && !effect.team && !effect.filter);
    if (needPerm && !permanent && !effect.ts) {
      return;
    }
    switch (effect.op) {
      // `ts` (a list of target positions in place of `t`), here and for 'bounce', is every one of those targets at the
      // same time: "destroy up to three target creatures".
      case 'destroy':
        if (effect.ts) {
          this.destroyAll(this.slotPerms(effect.ts, ctx));
        } else {
          ctx.lastCtrl = permanent!.ctrl;
          this.destroy(permanent!);
        }
        break;
      case 'exile':
        this.leave(permanent!, 'exile');
        if (src && !permanent!.token) {
          this.hold(src, permanent!.card);
        }
        break;
      case 'fn':
        effect.fn(this, ctx);
        break;
      case 'returnHeld':
        this.enterAll(
          (src?.held?.splice(0) ?? [])
            .filter(card => this.stillHeld(src!, card) && this.take(card))
            .map(card => ({ card, ctrl: card.owner })),
        );
        break;
      case 'exileFromHand': {
        const player = this.players[me];
        if (player.hand.length) {
          this.choose(me, 'Exile a card from your hand.', this.cardOpts(player.hand), 1, 1, ([id]) => {
            const [card] = player.hand.splice(
              player.hand.findIndex(x => x.id === id),
              1,
            );
            player.exile.push(card);
            if (src) {
              this.hold(src, card);
            }
            this.event(`${player.name} exiles ${card.name} from their hand.`);
          });
        }
        break;
      }
      // { op: 'reanimate', t } returns the target card from a graveyard to the battlefield, and with `ts` (a list of
      // target positions in place of `t`) every one of those cards, which enter together (see enterAll()).
      case 'reanimate': {
        const ids = new Set<string | null | undefined>(effect.ts?.map((i: number) => ctx.targets[i]) ?? [ref]);
        const cards = [...ids].map(id => this.gyCard(id)).filter(card => card !== undefined);
        const counters = effect.counter ? { '+1/+1': 1 } : undefined;
        this.enterAll(cards.map(card => ({ card, ctrl: me, tapped: effect.tapped, counters })));
        break;
      }
      case 'gyShuffle':
        for (const player of this.players) {
          const i = player.graveyard.findIndex(card => card.id === ref);
          if (i < 0) {
            continue;
          }
          const [otherCard] = player.graveyard.splice(i, 1);
          player.library.push(otherCard);
          this.shuffle(player.library);
          this.event(`${otherCard.name} is shuffled into ${player.name}'s library.`);
        }
        break;
      case 'bounce':
        if (effect.ts) {
          this.leaveAll(this.slotPerms(effect.ts, ctx).map(perm => ({ perm, to: 'hand' })));
        } else {
          this.leave(permanent!, 'hand');
        }
        break;
      case 'tap':
        this.tap(permanent!, me);
        break;
      case 'untap':
        for (const other of effect.filter
          ? this.battlefield.filter(candidate => this.matches(effect.filter, candidate, me, ctx.source))
          : [permanent!]) {
          this.untap(other);
        }
        break;
      case 'copySpell': {
        // t is a spell this ability targets; without one it is the spell whose casting triggered the ability.
        const item = effect.t === undefined ? ctx.ev?.item : this.stack.find(entry => entry.id === ref);
        if (item && this.stack.includes(item)) {
          this.copySpell(item, me);
        }
        break;
      }
      case 'stun':
        this.tap(permanent!, me);
        this.putCounters(permanent!, 'stun', n, false, me);
        break;
      case 'attach':
        if (src) {
          this.attach(src, permanent!); // not if the Equipment left before its equip ability resolved
        }
        break;
      case 'damageAll':
        for (const candidate of this.battlefield.filter(
          creature => this.isCreature(creature) && (!effect.opp || creature.ctrl === opp),
        )) {
          this.damagePerm(candidate, n, ctx.kws, me, dealer);
        }
        for (const i of effect.opp ? [opp] : [me, opp]) {
          this.damagePlayer(i, n, ctx.kws, me, dealer);
        }
        break;
      case 'damage':
        if (effect.each) {
          for (const i of each) {
            this.damagePlayer(i, n, ctx.kws, me, dealer);
          }
        } else if (tpl !== undefined) {
          this.damagePlayer(tpl, n, ctx.kws, me, dealer);
        } else if (permanent) {
          this.damagePerm(permanent, n, ctx.kws, me, dealer);
        }
        break;
      case 'pump': {
        let who = [permanent!];
        if (effect.all) {
          who = this.battlefield.filter(
            candidate => this.isCreature(candidate) && (!effect.other || candidate.id !== ctx.source),
          );
        } else if (effect.team) {
          who = this.battlefield.filter(
            candidate =>
              candidate.ctrl === me &&
              this.isCreature(candidate) &&
              (!effect.artifactOnly || this.hasType(candidate, 'artifact')),
          );
        }
        // Worked out once as it resolves, so a pump that counts the board does not grow as it goes (CR 608.2h).
        const power = this.amt(effect.p, ctx);
        const toughness = this.amt(effect.tt, ctx);
        for (const candidate of who) {
          candidate.mods.push({ p: power, t: toughness, kws: effect.kws });
        }
        break;
      }
      case 'counters': {
        const kind = effect.kind ?? '+1/+1';
        let group = [permanent!];
        if (effect.filter) {
          group = this.battlefield.filter(candidate => this.matches(effect.filter, candidate, me, ctx.source));
        } else if (effect.team) {
          group = this.battlefield.filter(candidate => candidate.ctrl === me && this.isCreature(candidate));
        }
        for (const candidate of group) {
          this.putCounters(candidate, kind, n, false, me);
        }
        break;
      }
      case 'draw':
        for (const i of effect.each ? each : [tpl ?? me]) {
          this.draw(i, n);
        }
        break;
      case 'discard':
        this.queue.unshift(...each.map(i => () => this.discard(i, n, me)));
        break;
      case 'rummage':
        if (this.players[me].hand.length) {
          this.choose(
            me,
            'You may discard a card. If you do, draw a card.',
            this.cardOpts(this.players[me].hand),
            0,
            1,
            ids => {
              if (!ids.length) {
                return;
              }
              const player = this.players[me];
              this.bury(
                player.hand.splice(
                  player.hand.findIndex(card => card.id === ids[0]),
                  1,
                )[0],
              );
              this.draw(me, 1);
            },
          );
        }
        break;
      case 'life':
        for (const i of each) {
          this.life(i, n);
        }
        break;
      case 'exileUntil': {
        if (!permanent || !src) {
          break; // CR 610.3c: if the source is already gone, nothing is exiled
        }
        const { card } = permanent;
        const { token } = permanent;
        this.leave(permanent, 'exile');
        // The object its card became in exile (CR 400.7): one that has left exile since, even to be exiled again,
        // is a new object, which stays where it is when the source leaves.
        const exiled = this.ref(card);
        if (!token && exiled?.zone === 'exile') {
          // A card "exiled with" the source, as its other abilities may call it, and "the exiled card".
          this.hold(src, card);
          src.exiled = exiled;
          (src.onLeave ??= []).push(() => {
            if (this.same(exiled) && this.take(card)) {
              this.enter(card, card.owner);
            }
          });
        }
        break;
      }
      case 'sacSelf':
        if (src) {
          this.sacrifice(src);
        }
        break;
      case 'empower':
        this.empower(me, n);
        break;
      case 'setBase':
        permanent?.mods.push({ p: 0, t: 0, kws: [], base: effect.base });
        break;
      case 'handPick': {
        if (tpl === undefined) {
          break;
        }
        const player = this.players[tpl];
        this.event(
          `${player.name} reveals their hand: ${player.hand.map(card => card.name).join(', ') || 'no cards'}.`,
        );
        const ok = player.hand.filter(card =>
          this.cardMatches({ not: ['land'], ...(effect.permanent && { types: ['permanent'] }) }, card),
        );
        this.pickCards(me, `Choose a card from ${player.name}'s hand.`, ok, 1, 1, ([card]) => {
          if (!card) {
            return;
          }
          if (!effect.exile) {
            this.discardCards(tpl, [card], me);
            return;
          }
          this.move(card, 'exile');
          this.event(`${player.name} exiles ${card.name}.`);
        });
        break;
      }
      case 'poison':
        for (const i of each) {
          this.poison(i, n, me);
        }
        break;
      case 'token':
        ctx.made = this.createTokens(effect.theirs ? (ctx.lastCtrl ?? me) : me, [
          { name: effect.token, n, tapped: effect.tapped },
        ]);
        break;
      case 'madeLater': {
        // "Sacrifice it at the beginning of the next end step."
        const made = ctx.made ?? [];
        if (made.length) {
          this.delayed.push({
            at: 'end',
            ctrl: me,
            name: ctx.name,
            text: `${effect.how === 'exile' ? 'Exile' : 'Sacrifice'} the token(s) made earlier this turn.`,
            fn: () => {
              const still = made.filter(candidate => this.here(candidate));
              if (effect.how === 'exile') {
                this.leaveAll(still.map(perm => ({ perm, to: 'exile' })));
              } else {
                this.sacrificeAll(still);
              }
            },
          });
        }
        break;
      }
      case 'impulse': {
        // Exile cards from the top of your library; you may play them for a while.
        const player = this.players[me];
        const cards = player.library.splice(0, n);
        const until = effect.until === 'turn' ? this.turn : this.turn + (this.active === me ? 2 : 1);
        for (const card of cards) {
          player.exile.push(card);
          this.grant(card, { by: me, zone: 'exile', until });
        }
        if (cards.length) {
          this.event(
            `${player.name} exiles ${cards.map(card => card.name).join(' and ')} from the top of their library and may play ${cards.length > 1 ? 'them' : 'it'} ${effect.until === 'turn' ? 'this turn' : 'until the end of their next turn'}.`,
          );
        }
        break;
      }
      case 'ifDo':
        this.ifDo(effect, ctx);
        break;
      case 'mill': {
        const count = this.millCount(me, n);
        this.mill(me, count, true);
        this.event(`${this.players[me].name} mills ${count === n ? effect.n : count} card(s).`);
        break;
      }
      case 'surveil': {
        const player = this.players[me];
        const top = player.library.slice(0, n);
        if (top.length) {
          this.choose(
            me,
            `Surveil ${effect.n}: choose which of these cards go to your graveyard. The rest stay on top of your library.`,
            this.cardOpts(top),
            0,
            top.length,
            ids => {
              for (const id of ids) {
                this.bury(
                  player.library.splice(
                    player.library.findIndex(card => card.id === id),
                    1,
                  )[0],
                  { from: 'library' },
                );
              }
              this.bump(me, 'milled', ids.length);
              this.event(`${player.name} surveils ${effect.n} and puts ${ids.length} card(s) into the graveyard.`);
            },
          );
        }
        this.bump(me, 'scried');
        this.emit('scry', { player: me });
        break;
      }
      case 'scry':
        this.scry(me, n);
        break;
      case 'counter': {
        const item = this.stack.find(entry => entry.id === (effect.id ?? ref));
        if (!item) {
          break;
        }
        // A spell's own "can't be countered", or a permanent's `noCounter` hook, which is asked of abilities as well
        // ("spells and abilities can't be countered") and tells them apart by `item.kind`.
        if (
          (item.kind === 'spell' && (item.noCounter || (item.card && this.spellDef(item).uncounterable))) ||
          [...this.holders('h:noCounter')].some(source => this.defOf(source).h?.noCounter?.(this, source, item))
        ) {
          this.event(`${item.name} can't be countered.`);
          break;
        }
        const counter = () => {
          this.stack = this.stack.filter(stackItem => stackItem !== item);
          if (item.card && !item.copy) {
            this.offStack(item, ctx.ctrl);
          }
          this.event(`${item.name} is countered.`);
        };
        const tax = this.plan(item.ctrl, { generic: effect.unless ?? 0, pips: [] });
        if (!effect.unless || !tax) {
          counter();
        } else {
          this.choose(
            item.ctrl,
            `${ctx.name} will counter ${item.name} unless you pay {${effect.unless}}.`,
            [
              { id: 'pay', label: `Pay {${effect.unless}}` },
              { id: 'decline', label: 'Let it be countered' },
            ],
            1,
            1,
            ([id]) => {
              if (id === 'pay') {
                this.pay(item.ctrl, this.plan(item.ctrl, { generic: effect.unless, pips: [] })!);
                this.event(`${this.pname(item.ctrl)} pays {${effect.unless}}.`);
              } else {
                counter();
              }
            },
          );
        }
        break;
      }
      case 'search': {
        const player = this.players[me];
        // `what` is a subtype or card type ("Island", "Halfling", "land"), or 'basic' for any basic land card, and
        // `basic` asks for the basic supertype too ("a basic Forest card"). Islandcycling finds a nonbasic Island.
        const found = player.library.filter(card => {
          const cardDef = def(card.name);
          if (effect.planet && cardDef.subtypes.includes('Planet')) {
            return true;
          }
          if (effect.what === 'basic') {
            return cardDef.basic && cardDef.types.includes('land');
          }
          return (
            (!effect.basic || cardDef.basic) &&
            (cardDef.subtypes.includes(effect.what) || cardDef.types.includes(effect.what.toLowerCase()))
          );
        });
        const opts = [...new Map(found.map(card => [card.name, card])).values()];
        this.emit('searched', { player: me });
        this.choose(me, 'Search your library: choose a card, or choose nothing.', this.cardOpts(opts), 0, 1, ids => {
          if (ids.length) {
            const card = player.library.splice(
              player.library.findIndex(x => x.id === ids[0]),
              1,
            )[0];
            this.event(`${player.name} searches their library and finds ${card.name}.`);
            if (effect.to === 'hand') {
              player.hand.push(card);
            } else {
              this.enter(card, me, { tapped: true });
            }
          }
          this.shuffle(player.library);
        });
        break;
      }
      case 'raise':
      case 'gyTop':
      case 'exileCard':
        for (const player of this.players) {
          const i = player.graveyard.findIndex(card => card.id === ref);
          if (i < 0) {
            continue;
          }
          const [otherCard] = player.graveyard.splice(i, 1);
          if (effect.op === 'gyTop') {
            player.library.unshift(otherCard);
          } else {
            (effect.op === 'raise' ? player.hand : player.exile).push(otherCard);
          }
          let outcome = 'is exiled from the graveyard';
          if (effect.op === 'raise') {
            outcome = "returns to its owner's hand from the graveyard";
          } else if (effect.op === 'gyTop') {
            outcome = "is put on top of its owner's library from the graveyard";
          }
          this.event(`${otherCard.name} ${outcome}.`);
        }
        break;
      case 'fight': {
        const blocker = this.perm(ctx.targets[effect.t2]);
        if (!blocker) {
          break;
        }
        const firstPower = this.power(permanent!);
        const secondPower = this.power(blocker);
        const firstKeywords = this.kws(permanent!);
        const secondKeywords = this.kws(blocker);
        this.damagePerm(blocker, firstPower, firstKeywords, permanent!.ctrl, permanent);
        this.damagePerm(permanent!, secondPower, secondKeywords, blocker.ctrl, blocker);
        break;
      }
      case 'sacrifice': {
        // CR 101.4: the players choose in turn order, and then what they chose is sacrificed at the same time.
        const chosen: Perm[] = [];
        const order = [...each].sort((one, two) => +(two === this.active) - +(one === this.active));
        this.queue.unshift(
          ...order.map(i => () => {
            const mine = this.battlefield.filter(
              candidate =>
                candidate.ctrl === i &&
                this.matches({ ...effect.filter, ctrl: undefined }, candidate, i) &&
                this.canSacrifice(candidate),
            );
            if (mine.length === 1) {
              chosen.push(mine[0]);
            } else if (mine.length) {
              this.choose(
                i,
                'Choose a permanent to sacrifice.',
                mine.map(candidate => ({ id: candidate.id, label: this.defOf(candidate).name })),
                1,
                1,
                ([id]) => {
                  chosen.push(this.perm(id)!);
                },
              );
            }
          }),
          () => {
            this.sacrificeAll(chosen);
          },
        );
        break;
      }
      case 'mana': {
        // `oneColor`: all of it is of one colour, which its player chooses as it is added.
        if (effect.oneColor) {
          const colors = [...new Set(effect.out.flat() as string[])];
          this.choose(
            me,
            'Choose a color.',
            colors.map(color => ({ id: color, label: color })),
            1,
            1,
            ([color]) => this.exec({ ...effect, oneColor: false, out: effect.out.map(() => [color]) }, ctx),
          );
          break;
        }
        // `keep` marks mana its player does not lose as steps and phases end; it lasts until the end of the turn.
        // `only` restricts what the mana may be spent on and `rider` is what spending it on a spell does, as for a
        // ManaUnit; each unit then gets an array of its own so that the rule stays with that one mana.
        // The permanent whose ability adds the mana is kept with each unit as well (see ManaUnit's `from`).
        const units: string[][] = effect.keep ? effect.out.map((unit: string[]) => [...unit, 'keep']) : effect.out;
        const from = src && this.manaSource(src);
        const ruled = effect.only || effect.rider || from ? units.map(unit => [...unit]) : units;
        if (effect.only || effect.rider || from) {
          for (const unit of ruled) {
            this.poolRules.set(unit, {
              colors: unit,
              only: effect.only,
              rider: effect.rider,
              ...(from && { from }),
            });
          }
        }
        this.players[me].pool.push(...ruled);
        // A mana ability with {T} in its cost, activated by its controller: its permanent was tapped for mana.
        if (ctx.tapMana && src) {
          this.manaMade(me, src, effect.out);
        }
        break;
      }
      case 'endTurn':
        (this as any).endTurn(ctx);
        break;
      case 'extraCombat':
        (this as any).extraCombats += n || 1;
        break;
      default: {
        // An effect that belongs to a mechanic. It does nothing in a game where no card has that mechanic.
        const known = MECHANICS.find(mechanic => mechanic.ops?.[effect.op]);
        if (!known) {
          throw new Error(`unknown effect op ${effect.op}`);
        }
        if (this.mechanics.includes(known)) {
          known.ops![effect.op](this, effect, ctx, permanent);
        }
      }
    }
  }

  // ---- Helpers the hand-written cards under src/sets/ build on. ----

  may(playerIndex: number, prompt: string, yes: () => void, decline?: () => void) {
    this.choose(
      playerIndex,
      prompt,
      [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      1,
      1,
      ([id]) => (id === 'yes' ? yes() : decline?.()),
    );
  }

  /**
   * Empower Jace N: N loyalty counters on a Jace token you control, creating the token first if you have none.
   */
  empower(playerIndex: number, n: number) {
    const jace =
      this.battlefield.find(
        permanent => permanent.ctrl === playerIndex && permanent.token && this.subtypes(permanent).includes('Jace'),
      ) ?? this.createTokens(playerIndex, [{ name: 'Jace', n: 1 }])[0];
    if (!jace) {
      return;
    }
    this.putCounters(jace, 'loyalty', n);
    this.event(
      `${this.pname(playerIndex)} empowers Jace ${n}: ${this.label(jace)} has ${jace.counters.loyalty ?? 0} loyalty.`,
    );
  }

  /**
   * Asks for cards from a list and hands back the cards chosen. With nothing to choose from it answers at once.
   * CR 701.22: the player looks at the top n cards of their library, puts any number of them on the bottom in any
   * order and the rest back on top in any order; `then` runs once they are down. Every card that scries comes here,
   * so that "whenever you scry" sees it.
   */
  scry(playerIndex: number, n: number, then: () => void = () => {}) {
    const top = this.players[playerIndex].library.slice(0, Math.max(0, n));
    // Asked although every card must be listed, since the order is the choice; one card needs no order.
    const order = (cards: Card[], where: string, next: (ordered: Card[]) => void) =>
      cards.length < 2
        ? next(cards)
        : this.choose(
            playerIndex,
            `List these cards in the order they go on the ${where} of your library, the first one uppermost.`,
            this.cardOpts(cards),
            cards.length,
            cards.length,
            ids => next(ids.map(id => cards.find(card => card.id === id)!)),
            true,
          );
    this.pickCards(
      playerIndex,
      `Scry ${n}: you look at ${top.map(card => card.name).join(', ') || 'nothing'}. Choose the cards to put on the bottom of your library; the rest stay on top.`,
      top,
      0,
      top.length,
      sunk =>
        order(sunk, 'bottom', below => {
          for (const card of below) {
            this.move(card, 'bottom');
          }
          order(
            top.filter(card => !sunk.includes(card)),
            'top',
            kept => {
              for (const card of kept.toReversed()) {
                this.move(card, 'top');
              }
              this.event(`${this.pname(playerIndex)} scries ${n} and puts ${sunk.length} card(s) on the bottom.`);
              this.bump(playerIndex, 'scried');
              this.emit('scry', { player: playerIndex });
              then();
            },
          );
        }),
    );
  }

  pickCards(
    playerIndex: number,
    prompt: string,
    cards: Card[],
    min: number,
    max: number,
    callback: (cards: Card[]) => void,
  ) {
    const least = Math.min(min, cards.length);
    const most = Math.min(max, cards.length);
    if (!most) {
      callback([]);
      return;
    }
    this.choose(playerIndex, prompt, this.cardOpts(cards), least, most, ids =>
      callback(ids.map(id => cards.find(card => card.id === id)!)),
    );
  }

  pickPerms(
    playerIndex: number,
    prompt: string,
    perms: Perm[],
    min: number,
    max: number,
    callback: (permanents: Perm[]) => void,
  ) {
    const least = Math.min(min, perms.length);
    const most = Math.min(max, perms.length);
    if (!most) {
      callback([]);
      return;
    }
    if (least === perms.length) {
      callback(perms);
      return;
    }
    this.choose(
      playerIndex,
      prompt,
      perms.map(permanent => ({ id: permanent.id, label: this.label(permanent) })),
      least,
      most,
      ids => callback(ids.map(id => this.perm(id)!)),
    );
  }

  /**
   * Exiles cards face down from wherever they are (CR 406.3): only the `lookers` may see what they are. Playing
   * one still needs a grant, which lasts while the card stays in exile.
   */
  exileFaceDown(cards: Card[], lookers: number[] = []) {
    let n = 0;
    for (const card of cards) {
      if (!this.take(card)) {
        continue;
      }
      this.players[card.owner].exile.push(card);
      this.hidden.set(card, [...lookers]);
      n += 1;
    }
    if (n) {
      this.event(`${n === 1 ? 'A card is' : `${n} cards are`} exiled face down.`);
    }
  }

  /**
   * A card in a graveyard gains an activated ability that the player may activate, until `until(game)` is true
   * (embalm given for a turn, say) or the card leaves the graveyard. Its index follows the card's own graveyard
   * abilities.
   */
  giveCardAbility(card: Card, ability: Activated, playerIndex: number, until?: (game: any) => boolean) {
    this.gyAbs.set(card.id, [...(this.gyAbs.get(card.id) ?? []), { by: playerIndex, ab: ability, until }]);
  }

  move(card: Card, to: 'hand' | 'graveyard' | 'exile' | 'top' | 'bottom') {
    if (!this.take(card)) {
      return;
    }
    const player = this.players[card.owner];
    if (to === 'graveyard') {
      this.bury(card);
    } else if (to === 'top') {
      player.library.unshift(card);
    } else if (to === 'bottom') {
      player.library.push(card);
    } else {
      player[to].push(card);
    }
  }

  gyCard(id?: string | null): Card | undefined {
    return this.players.flatMap(player => player.graveyard).find(card => card.id === id);
  }

  later(ctrl: number, name: string, text: string, fn: () => void, yours?: number) {
    this.delayed.push({ at: 'end', ctrl, name, text, fn, yours });
  }

  /**
   * Every token is created here (CR 111.2), so the replacements of token creation (Hooks.tokens) see every event:
   * one event creates every token in `specs` together, and the player counts it in `tokenEvents` for "the first time
   * you would create tokens each turn". Returns the tokens made, in a list that fills up later when a question has to
   * be answered first (about the replacements, or one a token asks as it enters); `then` is called with it once the
   * replacements are settled and every token has entered or is waiting on its own question.
   */
  createTokens(ctrl: number, specs: TokenSpec[], then?: (made: Perm[]) => void): Perm[] {
    const made: Perm[] = [];
    const wanted = specs.filter(spec => spec.n > 0);
    if (!wanted.length) {
      then?.(made);
      return made;
    }
    this.replaceTokens(ctrl, wanted, [], final => {
      this.bump(ctrl, 'tokenEvents');
      this.enterAll(final.flatMap(spec => Array.from({ length: spec.n }, () => this.tokenEntry(ctrl, spec, made))));
      then?.(made);
    });
    return made;
  }

  /**
   * The replacements that apply to a token event, each once (CR 614.5): one alone is applied, and when several
   * apply and the order changes what is made, the player chooses which comes first, then again among the rest.
   * ponytail: whether the order matters is judged by applying the rest in battlefield order after each first choice,
   * which is exact for two replacements; with three or more a player may be asked when it makes no difference.
   */
  protected replaceTokens(ctrl: number, specs: TokenSpec[], applied: Perm[], done: (specs: TokenSpec[]) => void) {
    const open = (now: TokenSpec[], used: Perm[]) =>
      [...this.holders('h:tokens')]
        .filter(source => !used.includes(source))
        .map(source => ({ source, out: this.defOf(source).h?.tokens?.(this, source, ctrl, now) }))
        .filter((option): option is { source: Perm; out: TokenSpec[] } => !!option.out);
    const options = open(specs, applied);
    if (!options.length) {
      done(specs);
      return;
    }
    if (this.pending) {
      // Another question is waiting; this one is asked once it has been answered.
      this.queue.unshift(() => this.replaceTokens(ctrl, specs, applied, done));
      return;
    }
    const apply = (option: { source: Perm; out: TokenSpec[] }) => {
      const used = [...applied, option.source];
      const may = this.defOf(option.source).h?.tokensMay;
      if (!may) {
        this.replaceTokens(ctrl, option.out, used, done);
      } else {
        this.may(
          ctrl,
          `${this.label(option.source)}: ${may}`,
          () => this.replaceTokens(ctrl, option.out, used, done),
          () => this.replaceTokens(ctrl, specs, used, done),
        );
      }
    };
    const key = (list: TokenSpec[]) =>
      list
        .map(spec => {
          const of = typeof spec.copyOf === 'object' ? spec.copyOf.id : spec.copyOf;
          return `${spec.n}x${spec.name ?? ''}/${of ?? ''}${spec.tapped ? '/tapped' : ''}`;
        })
        .join('|');
    const outcome = (option: { source: Perm; out: TokenSpec[] }) => {
      let now = option.out;
      const used = [...applied, option.source];
      for (let [next] = open(now, used); next; [next] = open(now, used)) {
        now = next.out;
        used.push(next.source);
      }
      return key(now);
    };
    const outcomes = options.map(outcome);
    if (outcomes.every(text => text === outcomes[0])) {
      apply(options[0]);
      return;
    }
    this.choose(
      ctrl,
      'More than one effect changes the tokens being created. Choose the one that applies first.',
      options.map(option => ({ id: option.source.id, label: this.label(option.source) })),
      1,
      1,
      ([id]) => apply(options.find(option => option.source.id === id)!),
    );
  }

  /**
   * The name of the definition a token of this spec is made from: its own, or that of what it copies.
   */
  protected specName(spec: TokenSpec): string {
    const of = spec.copyOf;
    if (of === undefined) {
      return spec.name!;
    }
    if (typeof of === 'string') {
      return of;
    }
    return of.face ?? of.as ?? of.card.name;
  }

  /**
   * The card types a token of this spec would have: its definition's, or those its copy exceptions give it.
   */
  tokenTypes(spec: TokenSpec): string[] {
    const name = this.specName(spec);
    return [...(spec.except?.types ?? def(name).types), ...(spec.except?.also?.types ?? [])];
  }

  /**
   * One token of the spec as it enters the battlefield; see copyToken for what a copy has. It joins `made` once it has
   * entered, which for a token that asks a question as it enters is once that is answered, and then its spec's own
   * `afterEntering` sees it.
   */
  protected tokenEntry(ctrl: number, spec: TokenSpec, made: Perm[]): EnterEntry {
    const of = spec.copyOf;
    const name = this.specName(spec);
    // The exceptions a copied permanent entered with are part of what is copied (CR 707.9b).
    const copied = typeof of === 'object' ? (of.perma ?? []).filter(boost => boost.copiable) : [];
    const after = spec.opts?.afterEntering;
    // A copy's exceptions are part of it as it enters (CR 707.9b), before anything sees it enter.
    const perma = [
      ...(spec.opts?.perma ?? []),
      ...copied,
      ...(spec.kws?.length ? [{ p: 0, t: 0, kws: spec.kws }] : []),
    ];
    // "Except it isn't legendary" is one of those exceptions too.
    const nonLegend = spec.nonLegend || (typeof of === 'object' && of.nonLegend);
    return {
      ...spec.opts,
      card: this.newCard(spec.except ? this.copyDef(name, spec.except) : name, ctrl),
      ctrl,
      token: true,
      ...(spec.tapped !== undefined && { tapped: spec.tapped }),
      ...(spec.counters && { counters: spec.counters }),
      ...(of !== undefined && { perma: perma.length ? perma : undefined, nonLegend }),
      afterEntering: (permanent: Perm) => {
        made.push(permanent);
        after?.(permanent);
      },
    };
  }

  /**
   * A triggered ability an effect sets up that lasts through turn `until` (this turn without one). With modes it
   * takes targets like any other trigger; a test may narrow the events it answers.
   */
  whenever(
    ctrl: number,
    name: string,
    on: string,
    modes: Mode[],
    options: { until?: number; test?: (event: any) => boolean } = {},
  ) {
    this.turnTrigs.push({
      on,
      ctrl,
      name,
      text: modes[0].text,
      modes,
      until: options.until,
      test: options.test ?? (event => event.player === ctrl),
    });
  }

  win(playerIndex: number, why: string) {
    // CR 104.3: a player who can't lose the game doesn't, so the other player can't win it.
    if (this.has(1 - playerIndex, 'cantLose')) {
      return;
    }
    this.winner = playerIndex;
    this.event(`${why} ${this.pname(playerIndex)} wins the game.`);
  }

  gainControl(permanent: Perm, playerIndex: number, untilEndOfTurn = false) {
    const was = permanent.ctrl;
    // A permanent that is under a control effect with a duration takes this one as the latest of them.
    if (permanent.control?.length || this.holders('h:control').size) {
      const { turn } = this;
      const until = (game: any) => game.turn !== turn || game.step === 'cleanup';
      this.controlFor(permanent, playerIndex, untilEndOfTurn ? until : () => false);
      return;
    }
    if (was === playerIndex) {
      return;
    }
    this.changeControl(permanent, playerIndex, untilEndOfTurn ? ' until end of turn' : '');
    if (untilEndOfTurn) {
      this.atCleanup.push(() => {
        if (!this.here(permanent)) {
          return;
        }
        const thief = permanent.ctrl;
        permanent.ctrl = was;
        permanent.sick = true;
        permanent.ctrlChanges = (permanent.ctrlChanges ?? 0) + 1;
        this.emit('controlChanged', { perm: permanent, from: thief, to: was, player: was });
      });
    }
  }

  /**
   * The permanent's controller changes. `controlChanged` names the permanent, the player who controlled it (`from`)
   * and the one who does now (`to`, and `player`).
   */
  protected changeControl(permanent: Perm, playerIndex: number, how = '') {
    const was = permanent.ctrl;
    permanent.ctrl = playerIndex;
    permanent.sick = true;
    permanent.ctrlChanges = (permanent.ctrlChanges ?? 0) + 1;
    if (this.combat) {
      this.combat.attackers = this.combat.attackers.filter(attack => attack.id !== permanent.id);
    }
    this.event(`${this.pname(playerIndex)} gains control of ${this.label(permanent)}${how}.`);
    this.emit('controlChanged', { perm: permanent, from: was, to: playerIndex, player: playerIndex });
  }

  /**
   * CR 611.2b and 613.1b: a control-changing effect with a duration. The player controls the permanent until
   * `until(game)` is true, as long as no later control effect says otherwise; then the one before it applies again.
   * An effect that lasts while its controller keeps some permanent passes lostControl(game, permanent) from src/sets/shared, and one
   * that lasts while an Aura stays attached passes a test of the Aura's `attached`. A permanent's `control` hook is
   * the static kind, as an Aura that steals its creature has, whose timestamp is when its source entered.
   */
  controlFor(permanent: Perm, playerIndex: number, until: (game: any) => boolean) {
    if (!this.here(permanent)) {
      return;
    }
    permanent.baseCtrl ??= { ctrl: permanent.ctrl, ts: 0 };
    (permanent.control ??= []).push({ ts: this.stamp(), ctrl: playerIndex, until });
    this.controlled.add(permanent);
    this.controlEffects();
  }

  protected controlled = new Set<Perm>();
  /**
   * Applies the control effects with a duration and the `control` hooks; true when a controller changed.
   */
  protected controlEffects() {
    const givers = this.holders('h:control');
    if (!this.controlled.size && !givers.size) {
      return false;
    }
    let changed = false;
    for (const permanent of givers.size ? this.battlefield : [...this.controlled]) {
      if (!this.here(permanent)) {
        this.controlled.delete(permanent);
        continue;
      }
      if (permanent.control) {
        permanent.control = permanent.control.filter(effect => !effect.until(this));
      }
      const base = permanent.baseCtrl ?? { ctrl: permanent.ctrl, ts: 0 };
      let best = base;
      for (const effect of permanent.control ?? []) {
        if (effect.ts >= best.ts) {
          best = effect;
        }
      }
      for (const source of givers) {
        const who = this.defOf(source).h?.control?.(this, source, permanent);
        if (who !== undefined && source.ts! >= best.ts) {
          best = { ctrl: who, ts: source.ts! };
        }
      }
      if (best.ctrl !== permanent.ctrl) {
        permanent.baseCtrl = base;
        this.controlled.add(permanent);
        this.changeControl(permanent, best.ctrl);
        changed = true;
      }
      // With no effect left, its controller is simply who controls it, as any other permanent's is.
      if (best === base) {
        delete permanent.control;
        delete permanent.baseCtrl;
        this.controlled.delete(permanent);
      }
    }
    return changed;
  }

  // ---- Copies (CR 707). A copy of a spell is a stack item with no card behind it, and a copy of a permanent
  // spell becomes a token as it resolves. There are three ways to get one: copy a spell that is on the stack
  // (copySpell), cast a copy of a card (castFree with copy), and make a token copy of a permanent (copyToken).

  /**
   * CR 707.10: the copy is put on the stack without being cast, so nothing that watches for a cast sees it. It
   * keeps the original's mode, X and kicker, and its controller may choose new targets.
   * `except` is what the copy of a permanent spell is besides, as the token it becomes: { legendary: false }
   * for "except the copy isn't legendary", { kws: ['haste'] } for "it gains haste".
   */
  copySpell(item: StackItem, playerIndex: number, except?: Partial<Boost>) {
    return this.copyItem(item, playerIndex, { except });
  }

  /**
   * A copy of a spell or of an activated or triggered ability on the stack (CR 707.10), controlled by the player. A
   * copy of an ability keeps its source, the event that triggered it, what was paid, its X and how it divides; like
   * any copy it is put on the stack without being cast or activated, so nothing that watches for those sees it.
   * Its controller may choose new targets unless `newTargets` is false. An item marked uncopiable is not copied,
   * and the result is undefined then.
   */
  copyItem(item: StackItem, playerIndex: number, options: { newTargets?: boolean; except?: Partial<Boost> } = {}) {
    if (item.uncopiable) {
      return undefined;
    }
    const { except } = options;
    const copy: StackItem = {
      ...item,
      ...(except && {
        except: { ...item.except, ...except, kws: [...(item.except?.kws ?? []), ...(except.kws ?? [])] },
      }),
      id: this.newId('s'),
      ctrl: playerIndex,
      ...(item.card && { card: this.newCard(item.card.name, playerIndex) }),
      copy: true,
      uncast: true,
      from: undefined,
      hold: false,
      exileAfter: false,
      flashback: false,
      spent: [], // CR 707.10: no mana was spent to cast a copy
    };
    this.stack.push(copy);
    this.event(`${this.pname(playerIndex)} copies ${item.name}.`);
    if (!item.mode.targets.length) {
      return copy;
    }
    if (options.newTargets === false) {
      this.wardTriggers(copy);
      return copy;
    }
    const { source } = item;
    const aim = this.aimOf(item);
    const [view] = this.modeViews([item.mode], playerIndex, source, aim);
    // ponytail: a copy whose targets have all gone keeps the old ones and fizzles, since there is nothing to choose.
    if (view.targets.some(slot => !slot.optional && !slot.candidates.length)) {
      return copy;
    }
    this.ask({
      player: playerIndex,
      kind: 'targets',
      prompt: `You copied ${item.name}. Choose the copy's targets; send the original's (${item.targets.join(', ')}) to keep them.`,
      data: { modes: [view] },
      answer: answer => {
        copy.targets = this.checkTargets(item.mode, answer.targets, playerIndex, source, aim, item.targets);
        this.wardTriggers(copy);
      },
    });
    return copy;
  }

  /**
   * CR 115.7: the player changes the target of a spell or ability on the stack. With `single` it is one that has a
   * single target, which must change to another legal target if there is one (CR 115.7a); otherwise the player may
   * choose new targets for any of its slots. The new targets must be legal for the item as its own controller would
   * choose them; an answer that is illegal or changes nothing leaves the targets as they were. Ward triggers for
   * what becomes a target.
   */
  retarget(item: StackItem, playerIndex: number, options: { single?: boolean } = {}) {
    if (!this.stack.includes(item) || !item.mode.targets.length) {
      return;
    }
    const aim = this.aimOf(item);
    const old = item.targets;
    const slot = options.single ? old.findIndex(Boolean) : -1;
    const [whole] = this.modeViews([item.mode], item.ctrl, item.source, aim);
    let view = whole;
    if (options.single) {
      const spec = item.mode.targets[slot];
      const others = this.candidates(spec, item.ctrl, item.source, aim).filter(id => !old.includes(id));
      if (!spec || !others.length) {
        this.event(`${item.name} has no other legal target, so its target stays ${old[slot] ?? 'unchosen'}.`);
        return;
      }
      view = { ...whole, targets: [{ ...whole.targets[slot], optional: false, candidates: others }] };
      delete view.check;
    }
    const change = (given: any) => {
      let targets: (string | null)[];
      try {
        const sent = Array.isArray(given) ? given : [];
        targets = this.checkTargets(
          item.mode,
          options.single ? old.map((id, i) => (i === slot ? (sent[0] ?? null) : id)) : sent,
          item.ctrl,
          item.source,
          aim,
          old,
        );
      } catch (error) {
        if (!(error instanceof RuleError)) {
          throw error;
        }
        targets = old;
      }
      const moved = targets.map((id, i) => (id !== old[i] ? id : null));
      if (!moved.some(Boolean)) {
        this.event(`The targets of ${item.name} stay as they were.`);
        return;
      }
      item.targets = targets;
      this.event(
        `${this.pname(playerIndex)} changes the targets of ${item.name} to ${targets.filter(Boolean).join(', ')}.`,
      );
      // Only what has just become a target is announced, and changing a target is not a crime (CR 700.13).
      this.wardTriggers({ ...item, targets: moved, uncast: true });
    };
    this.ask({
      player: playerIndex,
      kind: 'targets',
      prompt: options.single
        ? `Choose a new target for ${item.name}, in place of ${old[slot]}.`
        : `Choose new targets for ${item.name}; send its current ones (${old.join(', ')}) to keep them.`,
      data: { modes: [view] },
      answer: answer => change(answer.targets),
    });
  }

  /**
   * Where the card of a spell that leaves the stack goes when it would go to a graveyard: exile or the bottom of its
   * owner's library when the way it was cast says so, and its owner's graveyard otherwise. `cause` is the player
   * whose effect moved it, if one did.
   */
  protected offStack(item: StackItem, cause?: number) {
    const card = item.card!;
    if (item.exileAfter) {
      this.players[card.owner].exile.push(card);
    } else if (item.bottomAfter) {
      this.players[card.owner].library.push(card);
    } else {
      this.bury(card, { from: 'stack', ctrl: item.ctrl, ...(cause !== undefined && { cause }) });
    }
  }

  /**
   * "You may cast any number of spells with total mana value N or less from among them without paying their mana
   * costs": asks for one card at a time until the player stops or nothing more fits. `copy` casts copies of the
   * cards and leaves the cards where they are, and the other options are castFree's: with `pay` each is cast for
   * its cost.
   */
  castAmong(
    playerIndex: number,
    cards: Card[],
    options: { total?: number; copy?: boolean; pay?: boolean; any?: boolean; exileAfter?: boolean } = {},
  ) {
    const fits = cards.filter(
      card => def(card.name).mv <= (options.total ?? Infinity) && !def(card.name).types.includes('land'),
    );
    this.pickCards(
      playerIndex,
      `You may cast one of these${options.pay ? '' : ' without paying its mana cost'}${options.total === undefined ? '' : ` (total mana value left: ${options.total})`}. Choose none to stop.`,
      fits,
      0,
      1,
      ([card]) => {
        if (!card) {
          return;
        }
        const rest = cards.filter(x => x !== card);
        // The total goes down by a spell that is cast, and not by one the player stops casting.
        let total = options.total === undefined ? undefined : options.total - def(card.name).mv;
        (this as any).castFree(playerIndex, options.copy ? this.newCard(card.name, playerIndex) : card, {
          ...options,
          otherwise: () => {
            total = options.total;
          },
        });
        this.queue.unshift(() => this.castAmong(playerIndex, rest, { ...options, total }));
      },
    );
  }

  /**
   * A token that is a copy of a card or permanent. `extra` holds the "except" clause: `except` takes any part of
   * the card (see CopyExcept), which a copy of the token copies too, and `counters` are put on it as it enters.
   * Returns the first token made; replacements of token creation may make more, or other tokens beside it.
   * The return is undefined when a player has to answer a question before the token enters (the order of token
   * replacements, or a clone's choice as it enters), so an effect that does something to the token passes `each`,
   * which is called with every token as it enters, however late and however many.
   */
  copyToken(
    of: Perm | string,
    ctrl: number,
    extra: {
      kws?: string[];
      nonLegend?: boolean;
      tapped?: boolean;
      except?: CopyExcept;
      counters?: Record<string, number>;
    } = {},
    each?: (token: Perm) => void,
  ): Perm | undefined {
    return this.createTokens(ctrl, [{ copyOf: of, n: 1, ...extra, ...(each && { opts: { afterEntering: each } }) }])[0];
  }

  /**
   * CR 707.9: a card's copiable values with exceptions, as a definition of its own that a permanent can be a copy
   * of. Returns the name to find it under; a copy of a permanent that is a copy of it gets the exceptions too.
   */
  copyDef(name: string, except: CopyExcept): string {
    const base = def(name);
    const { also = {}, ...over } = except;
    const made: CardDef = { ...base, ...over };
    for (const list of LISTS) {
      (made as any)[list] = [...(over[list] ?? base[list]), ...(also[list] ?? [])];
    }
    if (over.types || over.subtypes || over.legendary !== undefined || also.types || also.subtypes) {
      const kinds = `${made.legendary ? 'Legendary ' : ''}${made.types.map(capital).join(' ')}`;
      made.typeLine = made.subtypes.length ? `${kinds} — ${made.subtypes.join(' ')}` : kinds;
    }
    return derive(made);
  }

  /**
   * CR 707.2 and 611.2: the permanent becomes a copy of a card (by name: a card in a graveyard or in exile, or the
   * face a spell was cast as) or of another permanent, with `except` (see CopyExcept), until `until` is true or,
   * without one, for as long as it stays on the battlefield. The latest copy effect wins, and when it ends the one
   * before it shows again (CR 613.7). A copied permanent's own exceptions come with it.
   * ponytail: the exceptions this permanent entered with are kept while it is a copy of something else; hide them
   * too if a card that entered as a copy ever becomes a copy of another card.
   */
  becomeCopy(
    permanent: Perm,
    of: Perm | string,
    options: { except?: CopyExcept; until?: (game: any) => boolean } = {},
  ) {
    if (!this.here(permanent)) {
      return;
    }
    const name = typeof of === 'string' ? of : (of.face ?? of.as ?? of.card.name);
    const perma =
      typeof of === 'string' ? [] : (of.perma ?? []).filter(boost => boost.copiable).map(boost => ({ ...boost }));
    const except = typeof of === 'object' && of.nonLegend ? { legendary: false, ...options.except } : options.except;
    const was = this.label(permanent);
    if (!permanent.copies?.length) {
      permanent.uncopied = { as: permanent.as, face: permanent.face };
    }
    permanent.copies = [
      ...(permanent.copies ?? []),
      { as: except ? this.copyDef(name, except) : name, perma, until: options.until },
    ];
    if (perma.length) {
      permanent.perma = [...(permanent.perma ?? []), ...perma];
    }
    this.copied.add(permanent);
    this.showCopy(permanent);
    this.event(`${was} becomes a copy of ${def(name).name}.`);
  }

  protected copied = new Set<Perm>();
  protected showCopy(permanent: Perm) {
    const top = permanent.copies?.at(-1);
    this.become(permanent, top ? top.as : permanent.uncopied?.as);
    if (!top && permanent.uncopied?.face) {
      this.turnFace(permanent, permanent.uncopied.face);
    }
  }

  /**
   * Ends the copy effects whose time is up. It runs with the state-based actions and as each turn begins.
   */
  protected copiesEnd() {
    for (const permanent of [...this.copied]) {
      if (!this.here(permanent)) {
        this.copied.delete(permanent);
        continue;
      }
      const over = permanent.copies!.filter(copy => copy.until?.(this));
      if (!over.length) {
        continue;
      }
      permanent.copies = permanent.copies!.filter(copy => !over.includes(copy));
      permanent.perma = permanent.perma?.filter(boost => !over.some(copy => copy.perma.includes(boost)));
      if (!permanent.copies.length) {
        this.copied.delete(permanent);
      }
      const was = this.label(permanent);
      this.showCopy(permanent);
      this.event(`${was} is no longer a copy of ${def(over.at(-1)!.as).name}.`);
    }
  }

  /**
   * Assimilate: the card enters under your control with a +1/+1 counter as a Borg artifact creature.
   */
  assimilate(card: Card, ctrl: number) {
    if (!this.take(card)) {
      return undefined;
    }
    return this.enter(card, ctrl, { counters: { '+1/+1': 1 }, perma: [{ subs: ['Borg'], add: ['artifact'] }] });
  }

  /**
   * CR 701.44: explore. The `explore` hooks may replace it first, each once (CR 614.5). Then `explored` { perm,
   * card, land } follows: the card revealed (undefined when the library was empty) and whether it was a land.
   */
  explore(permanent: Perm, applied: Perm[] = []) {
    for (const source of [...this.holders('h:explore')]) {
      if (applied.includes(source)) {
        continue;
      }
      const again = () => this.explore(permanent, [...applied, source]);
      if (this.defOf(source).h?.explore?.(this, source, permanent, again)) {
        return;
      }
    }
    const player = this.players[permanent.ctrl];
    const card = player.library[0];
    const land = !!card && def(card.name).types.includes('land');
    const explored = { perm: permanent, card, land };
    if (!card) {
      this.emit('explored', explored);
      return;
    }
    this.event(`${this.label(permanent)} explores and reveals ${card.name}.`);
    if (land) {
      player.hand.push(player.library.shift()!);
      this.emit('explored', explored);
      return;
    }
    if (this.here(permanent)) {
      this.putCounters(permanent, '+1/+1', 1);
    }
    this.emit('explored', explored);
    this.may(
      permanent.ctrl,
      `Explore: put ${card.name} into your graveyard? Otherwise it stays on top of your library.`,
      () => {
        if (player.library[0] === card) {
          this.bury(player.library.shift()!);
        }
      },
    );
  }

  /**
   * Exiles cards from the top of a library until one passes the test. Returns that card and the others.
   */
  digUntil(playerIndex: number, test: (cardDef: any) => boolean, count = 1) {
    const player = this.players[playerIndex];
    const hit: Card[] = [];
    const rest: Card[] = [];
    while (player.library.length && hit.length < count) {
      const card = player.library.shift()!;
      (test(def(card.name)) ? hit : rest).push(card);
    }
    return { hit, rest };
  }

  bottomRandom(playerIndex: number, cards: Card[]) {
    this.players[playerIndex].library.push(...this.shuffle(cards));
  }

  /**
   * "You may pay {1}. If you do, draw a card." The cost may be mana, life, a sacrifice, a discard or an exiled card.
   */
  protected ifDo(effect: Effect, ctx: Ctx) {
    const me = ctx.ctrl;
    const player = this.players[me];
    const { cost } = effect;
    const sacs = cost.sac
      ? this.battlefield.filter(
          permanent =>
            permanent.ctrl === me &&
            this.matches({ ...cost.sac, ctrl: undefined }, permanent, me, ctx.source) &&
            this.canSacrifice(permanent),
        )
      : [];
    const plan = () => this.plan(me, cost.mana ?? { generic: 0, pips: [] });
    const able =
      (!cost.mana || !!plan()) &&
      (!cost.life || player.life >= cost.life) &&
      (!cost.sac || sacs.length > 0) &&
      (!(cost.discard || cost.exileHand) || player.hand.length > 0) &&
      (!cost.exileGy || player.graveyard.length > 0);
    if (!able) {
      return;
    }
    const then = () => {
      if (effect.reflex) {
        // CR 603.12: a reflexive triggered ability is one of the permanent whose ability made it.
        this.queueTrigger(
          {
            ctrl: me,
            source: ctx.source ?? '',
            name: ctx.name.replace(/ trigger$/, ''),
            kws: ctx.kws,
            trig: { on: 'reflex', modes: [effect.after] },
          },
          this.perm(ctx.source),
        );
      } else {
        this.run(effect.after.effects, ctx);
      }
    };
    const pick = (
      prompt: string,
      opts: { id: string; label: string }[],
      callback: (id: string) => void,
      next: () => void,
    ) => {
      const done = (id: string) => {
        callback(id);
        next();
      };
      if (opts.length === 1) {
        done(opts[0].id);
      } else {
        this.choose(me, prompt, opts, 1, 1, ([id]) => done(id));
      }
    };
    const take = (from: Card[], id: string) =>
      from.splice(
        from.findIndex(x => x.id === id),
        1,
      )[0];
    const steps: ((next: () => void) => void)[] = [];
    if (cost.mana) {
      steps.push(next => {
        this.pay(me, plan()!);
        this.event(`${player.name} pays ${costText(cost.mana)}.`);
        next();
      });
    }
    if (cost.life) {
      steps.push(next => {
        this.payLife(me, cost.life);
        next();
      });
    }
    const opts = (permanents: Perm[]) =>
      permanents.map(permanent => ({ id: permanent.id, label: this.label(permanent) }));
    if (cost.sac) {
      steps.push(next =>
        pick('Choose a permanent to sacrifice.', opts(sacs), id => this.sacrifice(this.perm(id)!), next),
      );
    }
    if (cost.discard) {
      steps.push(next =>
        pick(
          'Discard a card.',
          this.cardOpts(player.hand),
          id => {
            this.discardCards(
              me,
              player.hand.filter(card => card.id === id),
              me,
              true,
            );
            this.event(`${player.name} discards a card.`);
          },
          next,
        ),
      );
    }
    if (cost.exileHand) {
      steps.push(next =>
        pick(
          'Exile a card from your hand.',
          this.cardOpts(player.hand),
          id => {
            const x = take(player.hand, id);
            player.exile.push(x);
            const src = this.perm(ctx.source);
            if (src) {
              this.hold(src, x);
            }
            this.event(`${player.name} exiles ${x.name} from their hand.`);
          },
          next,
        ),
      );
    }
    if (cost.exileGy) {
      steps.push(next =>
        pick(
          'Exile a card from your graveyard.',
          this.cardOpts(player.graveyard),
          id => {
            const x = take(player.graveyard, id);
            player.exile.push(x);
            this.event(`${player.name} exiles ${x.name} from their graveyard.`);
          },
          next,
        ),
      );
    }
    const runStep = (i: number): void =>
      i === steps.length ? then() : steps[i](() => this.queue.unshift(() => runStep(i + 1)));
    if (!effect.may) {
      runStep(0);
      return;
    }
    this.choose(
      me,
      `${ctx.name}: ${effect.text}`,
      [
        { id: 'yes', label: 'Yes' },
        { id: 'no', label: 'No' },
      ],
      1,
      1,
      ([id]) => {
        if (id === 'yes') {
          runStep(0);
        }
      },
    );
  }

  /**
   * CR 702.21a: when a permanent with ward becomes the target of an opponent's spell or ability, a trigger goes on
   * the stack above it that counters it unless that opponent pays the ward cost. Each instance of ward triggers on
   * its own (see ward), unless a `noWard` hook says that permanent's ward abilities don't trigger.
   * Each permanent that becomes a target raises `targeted` { perm, by, item }, each player `playerTargeted`
   * { player, by, item }, and each spell `spellTargeted` { item, by }; `by` controls what targets them.
   */
  protected wardTriggers(item: StackItem) {
    if (!item.uncast) {
      this.crime(item);
    }
    for (const targetId of new Set(item.targets)) {
      const permanent = this.perm(targetId);
      if (permanent) {
        this.emit('targeted', { perm: permanent, by: item.ctrl, item });
      }
      if (targetId === 'P0' || targetId === 'P1') {
        this.emit('playerTargeted', { player: +targetId[1], by: item.ctrl, item });
      }
      // A spell on the stack becoming a target: `item` is that spell, `by` who controls what targets it.
      const aimed = this.stack.find(entry => entry.id === targetId && entry.kind === 'spell');
      if (aimed) {
        this.emit('spellTargeted', { item: aimed, by: item.ctrl });
      }
      if (!permanent || permanent.ctrl === item.ctrl) {
        continue;
      }
      if ([...this.holders('h:noWard')].some(source => this.defOf(source).h?.noWard?.(this, source, permanent))) {
        continue;
      }
      for (const { n, alt } of this.ward(permanent)) {
        // Ward with a cost that is not mana: the card supplies how it is paid.
        const text = alt
          ? `Counter ${item.name} unless its controller pays the ward cost: ${alt.text}.`
          : `Counter ${item.name} unless its controller pays {${n}}.`;
        const counter = (ctx: Ctx) => this.exec({ op: 'counter', id: item.id }, ctx);
        const name = `${this.defOf(permanent).name} ward trigger`;
        const mode: Mode = {
          text,
          targets: [],
          effects: alt
            ? [{ op: 'fn', fn: (game: any, ctx: Ctx) => alt.pay(game, item.ctrl, () => counter(ctx)) }]
            : [{ op: 'counter', id: item.id, unless: n }],
        };
        // Ward is a triggered ability of the permanent, which the `trigX` hooks may have trigger more times.
        const event = { perm: permanent, by: item.ctrl, item };
        const entry = { ctrl: permanent.ctrl, source: permanent.id, name, trig: { on: 'ward', modes: [mode] } };
        for (let k = this.trigTimes(permanent, 'ward', event, entry); k > 0; k -= 1) {
          this.stack.push({
            id: this.newId('s'),
            ctrl: permanent.ctrl,
            name,
            kind: 'ability',
            abilityKind: 'triggered',
            mode,
            targets: [],
            source: permanent.id,
            text,
          });
          this.event(`${this.label(permanent)}'s ward triggers: ${text}`);
        }
      }
    }
  }

  /**
   * CR 700.13: a player commits a crime as they cast a spell, activate an ability or put a triggered ability on the
   * stack that targets an opponent, something an opponent controls or a card in an opponent's graveyard. The
   * `crime` event names the player, and `crimes` counts them for the turn.
   */
  protected crime(item: StackItem) {
    const opp = 1 - item.ctrl;
    const crooked = item.targets.some(
      id =>
        !!id &&
        (id === `P${opp}` ||
          this.perm(id)?.ctrl === opp ||
          this.stack.some(entry => entry.id === id && entry.ctrl === opp) ||
          this.players[opp].graveyard.some(card => card.id === id)),
    );
    if (!crooked) {
      return;
    }
    this.bump(item.ctrl, 'crimes');
    this.emit('crime', { player: item.ctrl, item });
  }

  /**
   * A mode whose number of targets is worked out as it is put on the stack (see Mode's `slots`): that many slots like
   * its first target, which cannot share a target with each other, then its other targets. `x` is the X of a spell
   * or an activated ability, and `source` and `aim` say who is choosing, for 'candidates'. Any other mode is
   * returned as it is.
   */
  protected slotted(
    mode: Mode,
    self: Perm | undefined,
    ctrl: number,
    event: any,
    x?: number,
    source?: string,
    aim: Aim = {},
  ): Mode {
    if (!mode.slots) {
      return mode;
    }
    const [spec, ...others] = mode.targets;
    const n =
      mode.slots === 'candidates'
        ? new Set(this.candidates(spec, ctrl, source ?? self?.id, aim)).size
        : Math.max(0, mode.slots(this, self, ctrl, event, x));
    return {
      ...mode,
      slots: undefined,
      targets: [...Array.from({ length: n }, () => ({ group: 'slots', ...spec })), ...others],
    };
  }

  /**
   * The same mode before its X is known, as legal actions show it: with as many slots as there are different
   * candidates when the slots follow X (`most`), and with none when they ask for X = 0, so a spell or ability is
   * never hidden for want of targets an X it need not choose would take.
   * ponytail: the slots shown are the most an X could fill, whether or not that X can be paid; the cast or
   * activation checks what is paid.
   */
  protected unpicked(mode: Mode, ctrl: number, source: string | undefined, aim: Aim, most: boolean): Mode {
    if (!mode.slotsFromX) {
      return this.slotted(mode, this.perm(source), ctrl, aim.ev, aim.x, source, aim);
    }
    const n = most ? new Set(this.candidates(mode.targets[0], ctrl, source, aim)).size : 0;
    return this.slotted(mode, this.perm(source), ctrl, aim.ev, n, source, aim);
  }

  protected placeTrigger() {
    const who = this.trigQ.some(x => x.ctrl === this.active) ? this.active : 1 - this.active;
    const mine = this.trigQ.filter(x => x.ctrl === who);
    const differ = new Set(mine.map(x => x.name + x.trig.modes.map(mode => mode.text).join())).size > 1; // identical triggers need no ordering
    if (differ && !mine.every(x => x.ordered)) {
      this.choose(
        who,
        'Several of your abilities triggered at once. List all of them in the order they go on the stack: the first you list goes on first and resolves last.',
        mine.map(x => ({ id: x.id, label: `${x.name}: ${x.trig.modes.map(mode => mode.text).join(' / ')}` })),
        mine.length,
        mine.length,
        ids => {
          for (const x of mine) {
            x.ordered = true;
          }
          this.trigQ = [...ids.map(id => mine.find(x => x.id === id)!), ...this.trigQ.filter(x => x.ctrl !== who)];
        },
      );
      return;
    }
    const queued = mine[0];
    this.trigQ.splice(this.trigQ.indexOf(queued), 1);
    const self = this.perm(queued.source);
    // CR 107.3m: a permanent's ability that triggers on its own entering has the X it was cast with, even if the
    // permanent has left since.
    const entered = ENTER_EVENTS.includes(queued.trig.on) ? queued.ev?.perm : undefined;
    const castX = entered?.id === queued.source ? entered?.cast?.x : undefined;
    // An ability of a card that is not on the battlefield, such as a spell's reflexive trigger or one that works in a
    // graveyard, is named after that card, whose qualities hexproof from and protection from look at (CR 113.7).
    const origin = queued.source ? undefined : def(queued.name.replace(/ (trigger|ability)$/, ''));
    const aim = { ev: queued.ev, x: castX, by: origin };
    const printed = queued.trig.modes;
    const open = printed.filter(mode => !mode.ok || mode.ok(this, self, queued.ctrl, queued.ev));
    const modes = open.map(mode => this.slotted(mode, self, queued.ctrl, queued.ev, castX, queued.source, aim));
    if (!modes.length) {
      return;
    }
    const put = (mode: Mode, targets: (string | null)[], given?: any) => {
      const divide = this.shares(mode, targets, given, { ctrl: queued.ctrl, source: queued.source });
      // Which printed mode this is, for a modal trigger (see StackItem's `chosen`), and the mode's own record of it.
      const index = printed.indexOf(open[modes.indexOf(mode)]);
      let chosen: number[] | undefined = mode.chosen;
      if (!chosen && printed.length > 1 && index >= 0) {
        chosen = [index];
      }
      mode.picked?.(this, self, queued.ctrl, queued.ev);
      this.stack.push({
        id: this.newId('s'),
        ctrl: queued.ctrl,
        name: `${queued.name} trigger`,
        kind: 'ability',
        abilityKind: 'triggered',
        mode,
        targets,
        source: queued.source,
        text: mode.text,
        ev: queued.ev,
        divide,
        ...(origin && { by: origin }),
        ...(self && { flips: self.flips ?? 0 }),
        ...(castX !== undefined && { x: castX }),
        ...(chosen && { chosen }),
      });
      this.event(
        `${queued.name}'s triggered ability goes on the stack: ${mode.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      const item = this.stack.at(-1)!;
      this.wardTriggers(item);
      // An ability triggering: `item` is it on the stack, `source` the permanent whose ability it is and `on` the
      // event it triggered on. A copy put on the stack raises nothing (CR 707.10).
      this.emit('abilityTriggered', { item, player: queued.ctrl, source: queued.source, on: queued.trig.on });
      if (modes.length > 1) {
        (this as any).dilemma(queued.ctrl);
      }
      this.passes = 0;
      this.prio = this.active;
    };
    if (modes.length === 1 && !modes[0].targets.length) {
      put(modes[0], []);
      return;
    }
    if (!this.targetable(modes, queued.ctrl, queued.source, aim)) {
      this.event(`${queued.name}'s triggered ability has no legal targets and is removed.`);
      return;
    }
    // One mode whose every target is required and has a single candidate leaves nothing to decide.
    const views = this.modeViews(modes, queued.ctrl, queued.source, aim);
    const only = views[0].targets.map((x: any) => x.candidates[0]);
    if (
      !this.fullControl &&
      views.length === 1 &&
      views[0].targets.every((x: any) => !x.optional && x.candidates.length === 1)
    ) {
      try {
        put(modes[0], this.checkTargets(modes[0], only, queued.ctrl, queued.source, aim));
        return;
      } catch (error) {
        if (!(error instanceof RuleError)) {
          throw error; // for example two slots that would need the same permanent
        }
      }
    }
    this.pending = {
      player: queued.ctrl,
      kind: 'targets',
      prompt: `${queued.name} triggered. Choose ${modes.length > 1 ? 'a mode and ' : ''}targets.`,
      data: { modes: views },
      answer: answer => {
        const mode = this.modeOf(modes, answer.mode);
        put(mode, this.checkTargets(mode, answer.targets, queued.ctrl, queued.source, aim), answer.divide);
      },
    };
  }
}
