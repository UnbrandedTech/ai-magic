// Carrying out card effects, and putting triggered abilities (ward included) on the stack.
import { def, type Effect, type Mode } from '../cards.ts';
import { type Card, type Ctx, costText, type Perm, RuleError, type StackItem } from './types.ts';
import { Zones } from './zones.ts';

export class Effects extends Zones {
  protected run(effects: Effect[], ctx: Ctx) {
    this.queue.unshift(...effects.map(effect => () => this.exec(effect, ctx)));
  }

  protected exec(effect: Effect, ctx: Ctx) {
    const me = ctx.ctrl;
    const opp = 1 - me;
    const src = this.perm(ctx.source);
    let ref: string | null | undefined;
    if (effect.t === 'self') ref = ctx.source;
    else if (effect.t === 'attached') ref = src?.attached;
    else if (effect.t !== undefined) ref = ctx.targets[effect.t];
    if (effect.t !== undefined && !ref) return; // target missing, illegal or not chosen
    const permanent = this.perm(ref);
    const tpl = ref?.match(/^P([01])$/) ? +ref[1] : undefined;
    const n = this.amt(effect.n, ctx);
    let each = [tpl ?? me];
    if (effect.each === 'all') each = [me, opp];
    else if (effect.each === 'opp') each = [opp];
    const needPerm =
      ['destroy', 'exile', 'bounce', 'tap', 'stun', 'attach', 'fight'].includes(effect.op) ||
      (['pump', 'counters', 'untap'].includes(effect.op) && !effect.team && !effect.filter);
    if (needPerm && !permanent) return;
    switch (effect.op) {
      case 'destroy':
        ctx.lastCtrl = permanent!.ctrl;
        this.destroy(permanent!);
        break;
      case 'exile':
        if (src && !permanent!.token) (src.held ??= []).push(permanent!.card);
        this.leave(permanent!, 'exile');
        break;
      case 'fn':
        effect.fn(this, ctx);
        break;
      case 'returnHeld':
        for (const card of src?.held?.splice(0) ?? []) {
          const player = this.players[card.owner];
          const i = player.exile.indexOf(card);
          if (i < 0) continue;
          player.exile.splice(i, 1);
          this.enter(card, card.owner);
        }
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
            if (src) (src.held ??= []).push(card);
            this.event(`${player.name} exiles ${card.name} from their hand.`);
          });
        }
        break;
      }
      case 'reanimate':
      case 'gyShuffle':
        for (const player of this.players) {
          const i = player.graveyard.findIndex(card => card.id === ref);
          if (i < 0) continue;
          const [otherCard] = player.graveyard.splice(i, 1);
          if (effect.op === 'reanimate') {
            this.enter(otherCard, me, { tapped: effect.tapped, counters: effect.counter ? { '+1/+1': 1 } : undefined });
          } else {
            player.library.push(otherCard);
            this.shuffle(player.library);
            this.event(`${otherCard.name} is shuffled into ${player.name}'s library.`);
          }
        }
        break;
      case 'bounce':
        this.leave(permanent!, 'hand');
        break;
      case 'tap':
        this.tap(permanent!);
        break;
      case 'untap':
        for (const other of effect.filter
          ? this.battlefield.filter(candidate => this.matches(effect.filter, candidate, me, ctx.source))
          : [permanent!]) {
          other.tapped = false;
        }
        break;
      case 'copySpell': {
        // t is a spell this ability targets; without one it is the spell whose casting triggered the ability.
        const item = effect.t === undefined ? ctx.ev?.item : this.stack.find(entry => entry.id === ref);
        if (item && this.stack.includes(item)) this.copySpell(item, me);
        break;
      }
      case 'stun':
        this.tap(permanent!);
        this.putCounters(permanent!, 'stun', n);
        break;
      case 'attach':
        if (!src) break;
        src.attached = permanent!.id; // the Equipment left before its equip ability resolved
        this.event(`${this.label(src)} is attached to ${this.label(permanent!)}.`);
        break;
      case 'damageAll':
        for (const candidate of this.battlefield.filter(
          creature => this.isCreature(creature) && (!effect.opp || creature.ctrl === opp),
        )) {
          this.damagePerm(candidate, n, ctx.kws, me);
        }
        for (const i of effect.opp ? [opp] : [me, opp]) this.damagePlayer(i, n, ctx.kws, me);
        break;
      case 'damage':
        if (effect.each) for (const i of each) this.damagePlayer(i, n, ctx.kws, me);
        else if (tpl !== undefined) this.damagePlayer(tpl, n, ctx.kws, me);
        else if (permanent) this.damagePerm(permanent, n, ctx.kws, me);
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
        for (const candidate of who) {
          candidate.mods.push({ p: this.amt(effect.p, ctx), t: this.amt(effect.tt, ctx), kws: effect.kws });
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
        for (const candidate of group) this.putCounters(candidate, kind, n);
        break;
      }
      case 'draw':
        for (const i of effect.each ? each : [tpl ?? me]) this.draw(i, n);
        break;
      case 'discard':
        this.queue.unshift(...each.map(i => () => this.discard(i, n)));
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
              if (!ids.length) return;
              const player = this.players[me];
              player.graveyard.push(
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
        for (const i of each) this.life(i, n);
        break;
      case 'exileUntil': {
        if (!permanent || !src) break; // CR 610.3c: if the source is already gone, nothing is exiled
        const { card } = permanent;
        const { token } = permanent;
        this.leave(permanent, 'exile');
        if (!token) {
          (src.onLeave ??= []).push(() => {
            if (this.players[card.owner].exile.includes(card) && this.take(card)) this.enter(card, card.owner);
          });
        }
        break;
      }
      case 'sacSelf':
        if (src) this.leave(src, 'graveyard');
        break;
      case 'empower':
        this.empower(me, n);
        break;
      case 'setBase':
        permanent?.mods.push({ p: 0, t: 0, kws: [], base: effect.base });
        break;
      case 'prepare':
        if (permanent && this.defOf(permanent).prep && !permanent.prepared) {
          permanent.prepared = true;
          this.event(`${this.label(permanent)} becomes prepared.`);
        }
        break;
      case 'handPick': {
        if (tpl === undefined) break;
        const player = this.players[tpl];
        this.event(
          `${player.name} reveals their hand: ${player.hand.map(card => card.name).join(', ') || 'no cards'}.`,
        );
        const ok = player.hand.filter(card =>
          this.cardMatches({ not: ['land'], ...(effect.permanent && { types: ['permanent'] }) }, card),
        );
        this.pickCards(me, `Choose a card from ${player.name}'s hand.`, ok, 1, 1, ([card]) => {
          if (!card) return;
          this.move(card, effect.exile ? 'exile' : 'graveyard');
          this.event(`${player.name} ${effect.exile ? 'exiles' : 'discards'} ${card.name}.`);
        });
        break;
      }
      case 'token':
        ctx.made = [];
        for (let i = 0; i < n; i += 1) {
          ctx.made.push(
            this.enter(
              { id: this.newId('c'), name: effect.token, owner: effect.theirs ? (ctx.lastCtrl ?? me) : me },
              effect.theirs ? (ctx.lastCtrl ?? me) : me,
              { token: true, tapped: effect.tapped },
            ),
          );
        }
        break;
      case 'madeGain':
        for (const candidate of ctx.made ?? []) candidate.mods.push({ p: 0, t: 0, kws: effect.kws });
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
              for (const candidate of made) {
                if (this.here(candidate)) this.leave(candidate, effect.how === 'exile' ? 'exile' : 'graveyard');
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
        const player = this.players[me];
        const milled = player.library.splice(0, n);
        player.graveyard.push(...milled);
        this.bump(me, 'milled', milled.length);
        this.event(`${player.name} mills ${effect.n} card(s).`);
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
                player.graveyard.push(
                  player.library.splice(
                    player.library.findIndex(card => card.id === id),
                    1,
                  )[0],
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
      case 'counter': {
        const item = this.stack.find(entry => entry.id === (effect.id ?? ref));
        if (!item) break;
        if (item.noCounter || (item.card && def(item.card.name).uncounterable)) {
          this.event(`${item.name} can't be countered.`);
          break;
        }
        const counter = () => {
          this.stack = this.stack.filter(stackItem => stackItem !== item);
          if (item.card && !item.copy) {
            this.players[item.card.owner][item.exileAfter ? 'exile' : 'graveyard'].push(item.card);
          }
          this.event(`${item.name} is countered.`);
        };
        const tax = this.plan(item.ctrl, { generic: effect.unless ?? 0, pips: [] });
        if (!effect.unless || !tax) counter();
        else {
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
              } else counter();
            },
          );
        }
        break;
      }
      case 'search': {
        const player = this.players[me];
        const found = player.library.filter(card => {
          const cardDef = def(card.name);
          return (
            (cardDef.basic &&
              cardDef.types.includes('land') &&
              (effect.what === 'basic' || cardDef.subtypes.includes(effect.what))) ||
            (effect.planet && cardDef.subtypes.includes('Planet'))
          );
        });
        const opts = [...new Map(found.map(card => [card.name, card])).values()];
        this.choose(me, 'Search your library: choose a card, or choose nothing.', this.cardOpts(opts), 0, 1, ids => {
          if (ids.length) {
            const card = player.library.splice(
              player.library.findIndex(x => x.id === ids[0]),
              1,
            )[0];
            this.event(`${player.name} searches their library and finds ${card.name}.`);
            if (effect.to === 'hand') player.hand.push(card);
            else this.enter(card, me, { tapped: true });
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
          if (i < 0) continue;
          const [otherCard] = player.graveyard.splice(i, 1);
          if (effect.op === 'gyTop') player.library.unshift(otherCard);
          else (effect.op === 'raise' ? player.hand : player.exile).push(otherCard);
          let outcome = 'is exiled from the graveyard';
          if (effect.op === 'raise') outcome = "returns to its owner's hand from the graveyard";
          else if (effect.op === 'gyTop') outcome = "is put on top of its owner's library from the graveyard";
          this.event(`${otherCard.name} ${outcome}.`);
        }
        break;
      case 'fight': {
        const blocker = this.perm(ctx.targets[effect.t2]);
        if (!blocker) break;
        const firstPower = this.power(permanent!);
        const secondPower = this.power(blocker);
        const firstKeywords = this.kws(permanent!);
        const secondKeywords = this.kws(blocker);
        this.damagePerm(blocker, firstPower, firstKeywords, permanent!.ctrl);
        this.damagePerm(permanent!, secondPower, secondKeywords, blocker.ctrl);
        break;
      }
      case 'sacrifice':
        this.queue.unshift(
          ...each.map(i => () => {
            const mine = this.battlefield.filter(
              candidate => candidate.ctrl === i && this.matches({ ...effect.filter, ctrl: undefined }, candidate, i),
            );
            if (mine.length === 1) this.leave(mine[0], 'graveyard');
            else if (mine.length) {
              this.choose(
                i,
                'Choose a permanent to sacrifice.',
                mine.map(candidate => ({ id: candidate.id, label: this.defOf(candidate).name })),
                1,
                1,
                ([id]) => this.leave(this.perm(id)!, 'graveyard'),
              );
            }
          }),
        );
        break;
      case 'mana':
        this.players[me].pool.push(...effect.out);
        break;
      default:
        throw new Error(`unknown effect op ${effect.op}`);
    }
  }

  // ---- Helpers the hand-written cards in custom.ts build on. ----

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

  // Empower Jace N: N loyalty counters on a Jace token you control, creating the token first if you have none.
  empower(playerIndex: number, n: number) {
    const jace =
      this.battlefield.find(
        permanent => permanent.ctrl === playerIndex && permanent.token && this.subtypes(permanent).includes('Jace'),
      ) ?? this.enter({ id: this.newId('c'), name: 'Jace', owner: playerIndex }, playerIndex, { token: true });
    this.putCounters(jace, 'loyalty', n);
    this.event(
      `${this.pname(playerIndex)} empowers Jace ${n}: ${this.label(jace)} has ${jace.counters.loyalty ?? 0} loyalty.`,
    );
  }

  // Asks for cards from a list and hands back the cards chosen. With nothing to choose from it answers at once.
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

  // Removes a card from whichever hand, graveyard, exile or library holds it.
  take(card: Card): Card | undefined {
    for (const player of this.players) {
      for (const zone of [player.hand, player.graveyard, player.exile, player.library]) {
        const i = zone.indexOf(card);
        if (i >= 0) return zone.splice(i, 1)[0];
      }
    }
    return undefined;
  }

  move(card: Card, to: 'hand' | 'graveyard' | 'exile' | 'top' | 'bottom') {
    if (!this.take(card)) return;
    const player = this.players[card.owner];
    if (to === 'top') player.library.unshift(card);
    else if (to === 'bottom') player.library.push(card);
    else player[to].push(card);
  }

  gyCard(id?: string | null): Card | undefined {
    return this.players.flatMap(player => player.graveyard).find(card => card.id === id);
  }

  later(ctrl: number, name: string, text: string, fn: () => void, yours?: number) {
    this.delayed.push({ at: 'end', ctrl, name, text, fn, yours });
  }

  win(playerIndex: number, why: string) {
    this.winner = playerIndex;
    this.event(`${why} ${this.pname(playerIndex)} wins the game.`);
  }

  gainControl(permanent: Perm, playerIndex: number, untilEndOfTurn = false) {
    const was = permanent.ctrl;
    if (was === playerIndex) return;
    permanent.ctrl = playerIndex;
    permanent.sick = true;
    if (this.combat) this.combat.attackers = this.combat.attackers.filter(attack => attack.id !== permanent.id);
    this.event(
      `${this.pname(playerIndex)} gains control of ${this.label(permanent)}${untilEndOfTurn ? ' until end of turn' : ''}.`,
    );
    if (untilEndOfTurn) {
      this.atCleanup.push(() => {
        if (!this.here(permanent)) return;
        permanent.ctrl = was;
        permanent.sick = true;
      });
    }
  }

  // ---- Copies (CR 707). A copy of a spell is a stack item with no card behind it, and a copy of a permanent
  // spell becomes a token as it resolves. There are three ways to get one: copy a spell that is on the stack
  // (copySpell), cast a copy of a card (castFree with copy), and make a token copy of a permanent (copyToken).

  // CR 707.10: the copy is put on the stack without being cast, so nothing that watches for a cast sees it. It
  // keeps the original's mode, X and kicker, and its controller may choose new targets.
  copySpell(item: StackItem, playerIndex: number) {
    if (!item.card) return undefined;
    const copy: StackItem = {
      ...item,
      id: this.newId('s'),
      ctrl: playerIndex,
      card: { id: this.newId('c'), name: item.card.name, owner: playerIndex },
      copy: true,
      uncast: true,
      from: undefined,
      hold: false,
      exileAfter: false,
      flashback: false,
    };
    this.stack.push(copy);
    this.event(`${this.pname(playerIndex)} copies ${item.name}.`);
    if (!item.mode.targets.length) return copy;
    const [view] = this.modeViews([item.mode], playerIndex);
    // ponytail: a copy whose targets have all gone keeps the old ones and fizzles, since there is nothing to choose.
    if (view.targets.some(slot => !slot.optional && !slot.candidates.length)) return copy;
    this.pending = {
      player: playerIndex,
      kind: 'targets',
      prompt: `You copied ${item.name}. Choose the copy's targets; send the original's (${item.targets.join(', ')}) to keep them.`,
      data: { modes: [view] },
      answer: answer => {
        copy.targets = this.checkTargets(item.mode, answer.targets, playerIndex);
        this.wardTriggers(copy);
      },
    };
    return copy;
  }

  // "You may cast any number of spells with total mana value N or less from among them without paying their mana
  // costs": asks for one card at a time until the player stops or nothing more fits. `copy` casts copies of the
  // cards and leaves the cards where they are.
  castAmong(playerIndex: number, cards: Card[], options: { total?: number; copy?: boolean } = {}) {
    const fits = cards.filter(
      card => def(card.name).mv <= (options.total ?? Infinity) && !def(card.name).types.includes('land'),
    );
    this.pickCards(
      playerIndex,
      `You may cast one of these without paying its mana cost${options.total === undefined ? '' : ` (total mana value left: ${options.total})`}. Choose none to stop.`,
      fits,
      0,
      1,
      ([card]) => {
        if (!card) return;
        const rest = cards.filter(x => x !== card);
        const cast = (this as any).castFree(
          playerIndex,
          options.copy ? { id: this.newId('c'), name: card.name, owner: playerIndex } : card,
          options,
        );
        const total = options.total === undefined || !cast ? options.total : options.total - def(card.name).mv;
        this.queue.unshift(() => this.castAmong(playerIndex, rest, { ...options, total }));
      },
    );
  }

  // A token that is a copy of a card or permanent. `extra` holds the "except" clause.
  copyToken(of: Perm | string, ctrl: number, extra: { kws?: string[]; nonLegend?: boolean; tapped?: boolean } = {}) {
    const name = typeof of === 'string' ? of : (of.as ?? of.card.name);
    const permanent = this.enter({ id: this.newId('c'), name, owner: ctrl }, ctrl, {
      token: true,
      tapped: extra.tapped,
    });
    if (extra.kws?.length) permanent.perma = [{ p: 0, t: 0, kws: extra.kws }];
    permanent.nonLegend = extra.nonLegend;
    return permanent;
  }

  // Assimilate: the card enters under your control with a +1/+1 counter as a Borg artifact creature.
  assimilate(card: Card, ctrl: number) {
    if (!this.take(card)) return undefined;
    const permanent = this.enter(card, ctrl, { counters: { '+1/+1': 1 } });
    permanent.perma = [...(permanent.perma ?? []), { p: 0, t: 0, kws: [], subs: ['Borg'], add: ['artifact'] }];
    return permanent;
  }

  // CR 701.44: explore.
  explore(permanent: Perm) {
    const player = this.players[permanent.ctrl];
    const card = player.library[0];
    if (!card) return;
    this.event(`${this.label(permanent)} explores and reveals ${card.name}.`);
    if (def(card.name).types.includes('land')) {
      player.hand.push(player.library.shift()!);
      return;
    }
    if (this.here(permanent)) this.putCounters(permanent, '+1/+1', 1);
    this.may(
      permanent.ctrl,
      `Explore: put ${card.name} into your graveyard? Otherwise it stays on top of your library.`,
      () => {
        if (player.library[0] === card) player.graveyard.push(player.library.shift()!);
      },
    );
  }

  // Exiles cards from the top of a library until one passes the test. Returns that card and the others.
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

  // "You may pay {1}. If you do, draw a card." The cost may be mana, life, a sacrifice, a discard or an exiled card.
  protected ifDo(effect: Effect, ctx: Ctx) {
    const me = ctx.ctrl;
    const player = this.players[me];
    const { cost } = effect;
    const sacs = cost.sac
      ? this.battlefield.filter(
          permanent =>
            permanent.ctrl === me && this.matches({ ...cost.sac, ctrl: undefined }, permanent, me, ctx.source),
        )
      : [];
    const plan = () => this.plan(me, cost.mana ?? { generic: 0, pips: [] });
    const able =
      (!cost.mana || !!plan()) &&
      (!cost.life || player.life >= cost.life) &&
      (!cost.sac || sacs.length > 0) &&
      (!(cost.discard || cost.exileHand) || player.hand.length > 0) &&
      (!cost.exileGy || player.graveyard.length > 0);
    if (!able) return;
    const then = () => {
      if (effect.reflex) {
        this.trigQ.push({
          id: this.newId('t'),
          ctrl: me,
          source: ctx.source ?? '',
          name: ctx.name.replace(/ trigger$/, ''),
          kws: ctx.kws,
          trig: { on: 'reflex', modes: [effect.after] },
        });
      } else this.run(effect.after.effects, ctx);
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
      if (opts.length === 1) done(opts[0].id);
      else this.choose(me, prompt, opts, 1, 1, ([id]) => done(id));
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
        this.life(me, -cost.life);
        next();
      });
    }
    const opts = (permanents: Perm[]) =>
      permanents.map(permanent => ({ id: permanent.id, label: this.label(permanent) }));
    if (cost.sac) {
      steps.push(next =>
        pick('Choose a permanent to sacrifice.', opts(sacs), id => this.leave(this.perm(id)!, 'graveyard'), next),
      );
    }
    if (cost.discard) {
      steps.push(next =>
        pick(
          'Discard a card.',
          this.cardOpts(player.hand),
          id => {
            player.graveyard.push(take(player.hand, id));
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
            if (src) (src.held ??= []).push(x);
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
        if (id === 'yes') runStep(0);
      },
    );
  }

  // CR 702.21a: when a permanent with ward becomes the target of an opponent's spell or ability, a trigger goes on
  // the stack above it that counters it unless that opponent pays the ward cost.
  protected wardTriggers(item: StackItem) {
    for (const targetId of new Set(item.targets)) {
      if (this.perm(targetId)) this.emit('targeted', { perm: this.perm(targetId), by: item.ctrl });
      const permanent = this.perm(targetId);
      const n = permanent && permanent.ctrl !== item.ctrl ? this.defOf(permanent).ward : 0;
      const alt = permanent && permanent.ctrl !== item.ctrl && this.defOf(permanent).wardAlt;
      if (permanent && alt) {
        // Ward with a cost that is not mana: the card supplies how it is paid.
        const text = `Counter ${item.name} unless its controller pays the ward cost: ${alt.text}.`;
        const counter = (ctx: Ctx) => this.exec({ op: 'counter', id: item.id }, ctx);
        this.stack.push({
          id: this.newId('s'),
          ctrl: permanent.ctrl,
          name: `${this.defOf(permanent).name} ward trigger`,
          kind: 'ability',
          mode: {
            text,
            targets: [],
            effects: [{ op: 'fn', fn: (game: any, ctx: Ctx) => alt.pay(game, item.ctrl, () => counter(ctx)) }],
          },
          targets: [],
          source: permanent.id,
          text,
        });
        this.event(`${this.label(permanent)}'s ward triggers: ${text}`);
      }
      if (!permanent || !n) continue;
      const text = `Counter ${item.name} unless its controller pays {${n}}.`;
      this.stack.push({
        id: this.newId('s'),
        ctrl: permanent.ctrl,
        name: `${this.defOf(permanent).name} ward trigger`,
        kind: 'ability',
        mode: { text, targets: [], effects: [{ op: 'counter', id: item.id, unless: n }] },
        targets: [],
        source: permanent.id,
        text,
      });
      this.event(`${this.label(permanent)}'s ward triggers: ${text}`);
    }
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
          for (const x of mine) x.ordered = true;
          this.trigQ = [...ids.map(id => mine.find(x => x.id === id)!), ...this.trigQ.filter(x => x.ctrl !== who)];
        },
      );
      return;
    }
    const queued = mine[0];
    this.trigQ.splice(this.trigQ.indexOf(queued), 1);
    const self = this.perm(queued.source);
    const modes = queued.trig.modes.filter(mode => !mode.ok || mode.ok(this, self, queued.ctrl));
    if (!modes.length) return;
    const put = (mode: Mode, targets: (string | null)[]) => {
      this.stack.push({
        id: this.newId('s'),
        ctrl: queued.ctrl,
        name: `${queued.name} trigger`,
        kind: 'ability',
        mode,
        targets,
        source: queued.source,
        text: mode.text,
        ev: queued.ev,
      });
      this.event(
        `${queued.name}'s triggered ability goes on the stack: ${mode.text}${targets.some(Boolean) ? ` (targets ${targets.filter(Boolean).join(', ')})` : ''}`,
      );
      this.wardTriggers(this.stack.at(-1)!);
      if (modes.length > 1) (this as any).dilemma(queued.ctrl);
      this.passes = 0;
      this.prio = this.active;
    };
    if (modes.length === 1 && !modes[0].targets.length) {
      put(modes[0], []);
      return;
    }
    if (!this.targetable(modes, queued.ctrl, queued.source)) {
      this.event(`${queued.name}'s triggered ability has no legal targets and is removed.`);
      return;
    }
    // One mode whose every target is required and has a single candidate leaves nothing to decide.
    const views = this.modeViews(modes, queued.ctrl, queued.source);
    const only = views[0].targets.map((x: any) => x.candidates[0]);
    if (
      !this.fullControl &&
      views.length === 1 &&
      views[0].targets.every((x: any) => !x.optional && x.candidates.length === 1)
    ) {
      try {
        put(modes[0], this.checkTargets(modes[0], only, queued.ctrl, queued.source));
        return;
      } catch (error) {
        if (!(error instanceof RuleError)) throw error; // for example two slots that would need the same permanent
      }
    }
    this.pending = {
      player: queued.ctrl,
      kind: 'targets',
      prompt: `${queued.name} triggered. Choose ${modes.length > 1 ? 'a mode and ' : ''}targets.`,
      data: { modes: views },
      answer: answer => {
        const mode = this.modeOf(modes, answer.mode);
        put(mode, this.checkTargets(mode, answer.targets, queued.ctrl, queued.source));
      },
    };
  }
}
