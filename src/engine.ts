/**
 * Game state engine: takes an action from a player, checks it against the rules, and changes the game.
 * Every action (accepted or rejected) and every resulting event goes into `log`, which is the audit trail.
 *
 * ponytail: deliberate simplifications, each with its upgrade path.
 *  - Mana is paid automatically from untapped sources. Add a `payWith` action field if agents need control.
 *  - Priority is only offered in main phases, after attackers, after blockers and in the end step, unless the
 *    stack is non-empty. Add the missing stops in `STOPS` if upkeep/draw-step play matters.
 *  - Continuous effects apply in the layers of CR 613, in timestamp order within a layer. No card in the pool
 *    changes rules text (layer 3) or switches power and toughness (layer 7d), so those two do not exist.
 *  - A trampler with exactly one blocker assigns lethal damage to it and the rest to the player automatically.
 *
 * @module
 */
import { def, tally } from './cards.ts';
import { Turns } from './engine/turns.ts';
import { ACTION_FOR, type Card, err, type LogEntry, type Perm, RuleError, STEPS, STOPS } from './engine/types.ts';

export * from './engine/types.ts';

/**
 * The public face of the engine: build a game, send it actions, and ask what a seat can see.
 * The rules themselves are in src/engine/, layered from game state up to turn structure.
 */
export class Game extends Turns {
  // ponytail: a saved game is its starting arguments plus every action it was sent, replayed on load. That is cheap
  // because the engine is deterministic; switch to real state serialisation if games ever get long enough to notice.
  snapshot() {
    return {
      ...this.init,
      actions: this.log
        .filter(entry => entry.kind === 'action')
        .map(entry => ({ player: entry.player!, action: entry.action, ok: entry.ok! })),
    };
  }

  static restore(saved: ReturnType<Game['snapshot']>) {
    const game = new Game(saved.id, saved.names, saved.decks, saved.seed, saved.first, saved.sides);
    for (const step of saved.actions) {
      if (game.act(step.player, step.action).ok !== step.ok) {
        throw new Error(`replay of game ${saved.id} diverged`);
      }
    }
    return game;
  }

  constructor(
    id: string,
    names: string[],
    decks: string[][],
    seed = Date.now() % 2 ** 32,
    first = 0,
    sides: string[][] = [],
  ) {
    super(id, names, decks, seed, first, sides);
    this.event(`Game ${id} starts (seed ${seed}). ${names[first]} plays first.`);
    for (const i of [first, 1 - first]) {
      this.draw(i, 7, true);
    }
    this.queue.push(() => this.mulliganRound([first, 1 - first]));
    this.queue.push(() => this.openingHands([first, 1 - first]));
    this.queue.push(() => this.startTurn(first));
    this.advance();
  }

  act(playerIndex: number, action: any): { ok: boolean; code?: string; rule?: string; error?: string } {
    const entry: LogEntry = {
      seq: this.log.length + 1,
      kind: 'action',
      turn: this.turn,
      step: this.step,
      player: playerIndex,
      action,
      ok: true,
    };
    this.log.push(entry);
    try {
      if (this.winner !== null) {
        throw err('game_over', 'The game is over.');
      }
      if (!action || typeof action.type !== 'string') {
        throw err('bad_action', 'An action needs a "type".');
      }
      this.dispatch(playerIndex, action);
      this.advance();
    } catch (error) {
      if (!(error instanceof RuleError)) {
        throw error;
      }
      entry.ok = false;
      entry.code = error.code;
      entry.rule = error.rule;
      entry.error = error.message;
      this.players[playerIndex].violations += 1;
    }
    for (const logged of this.log.slice(entry.seq - 1)) {
      this.onLog?.(logged);
    } // the action first, then what it caused
    return { ok: entry.ok!, code: entry.code, rule: entry.rule, error: entry.error };
  }

  /**
   * `seat` is the player who sent the action. A player who controls another (CR 724) answers that player's decisions
   * and uses their priority, so the action is carried out as the controlled player; conceding and the stops a
   * player has set stay their own (CR 724.6).
   */
  protected dispatch(seat: number, action: any) {
    let playerIndex = seat;
    if (action.type === 'concede') {
      this.event(`${this.pname(playerIndex)} concedes.`);
      this.winner = 1 - playerIndex;
      return;
    }
    if (action.type === 'set_stops') {
      const steps: string[] = Array.isArray(action.steps) ? action.steps : [];
      const bad = steps.find(x => !STEPS.includes(x) || x === 'untap' || x === 'cleanup');
      if (bad !== undefined) {
        throw err(
          'bad_action',
          `"${bad}" is not a step you can stop in. Choose from: ${STEPS.filter(x => x !== 'untap' && x !== 'cleanup').join(', ')}.`,
        );
      }
      this.players[playerIndex].stops = [...new Set(steps)];
      return;
    }
    const waiting = this.pending ? this.pending.player : this.prio;
    if (waiting !== null && this.driver(waiting) !== waiting) {
      if (seat === waiting) {
        throw err('not_your_decision', `${this.pname(this.driver(waiting))} controls you and makes this decision.`);
      }
      playerIndex = waiting;
    }
    if (this.pending) {
      const pend = this.pending;
      if (pend.player !== playerIndex) {
        throw err('not_your_decision', `Waiting for ${this.pname(pend.player)} to decide: ${pend.prompt}`);
      }
      if (action.type !== ACTION_FOR[pend.kind]) {
        throw err(
          'decision_pending',
          `You must answer the pending decision with a "${ACTION_FOR[pend.kind]}" action: ${pend.prompt}`,
        );
      }
      this.pending = null;
      try {
        pend.answer(action);
      } catch (error) {
        this.pending = pend;
        throw error;
      }
      return;
    }
    if (this.prio !== playerIndex) {
      throw err(
        'not_your_priority',
        `You do not have priority. ${this.prio === null ? 'Nobody' : this.pname(this.prio)} does.`,
      );
    }
    if (action.type === 'to_combat' || action.type === 'end_turn') {
      if (this.active !== playerIndex || this.stack.length) {
        throw err(
          'wrong_time',
          `"${action.type}" works only on your own turn while the stack is empty. Use "pass" to pass priority.`,
        );
      }
      if (action.type === 'to_combat' && this.step !== 'main1') {
        throw err('wrong_time', `"to_combat" works only in your first main phase; it is the ${this.step} step.`);
      }
      if (action.type === 'end_turn') {
        this.players[playerIndex].yieldTurn = this.turn;
      }
      this.pass(playerIndex);
      return;
    }
    switch (action.type) {
      case 'pass':
        if (action.untilEndOfTurn) {
          this.players[playerIndex].yieldTurn = this.turn;
        }
        this.pass(playerIndex);
        return;
      case 'play_land':
        this.playLand(playerIndex, action);
        return;
      case 'cast':
      case 'activate': {
        const before = this.stack.length;
        if (action.type === 'cast') {
          this.cast(playerIndex, action);
        } else {
          this.activate(playerIndex, action);
        }
        if (action.holdPriority && this.stack.length > before) {
          this.stack.at(-1)!.hold = true;
        }
        return;
      }
      case 'declare_attackers':
      case 'declare_blockers':
      case 'choose':
      case 'choose_targets':
      case 'assign_damage':
      case 'name_card':
        throw err(
          'wrong_time',
          `There is nothing to answer with "${action.type}" right now. It is the ${this.step} step and you have priority.`,
        );
      default: {
        // An action that belongs to a mechanic, such as "cycle".
        const handle = this.mechanics.map(mechanic => mechanic.actions?.[action.type]).find(Boolean);
        if (!handle) {
          throw err('bad_action', `Unknown action type "${action.type}".`);
        }
        handle(this, playerIndex, action);
      }
    }
  }

  /**
   * Untapped mana sources and the colours they can make. Lands are public, so both players see both totals.
   */
  protected manaView(playerIndex: number) {
    const src = this.sources(playerIndex, []);
    const colors: Record<string, number> = {};
    for (const x of src) {
      for (const color of x.colors) {
        colors[color] = (colors[color] ?? 0) + 1;
      }
    }
    // A permanent with more than one mana ability is tapped for one of them, so only the largest is counted.
    const most = new Map<Perm, number>();
    for (const { perm, alt } of src) {
      if (perm) {
        most.set(perm, Math.max(most.get(perm) ?? 0, src.filter(x => x.perm === perm && x.alt === alt).length));
      }
    }
    const total = src.filter(unit => !unit.perm).length + [...most.values()].reduce((sum, n) => sum + n, 0);
    return { total, sourcesByColor: colors };
  }

  /**
   * Says in words what a pass will do right now, because that depends on the stack and on whose turn it is.
   */
  protected passHint(playerIndex: number) {
    const top = this.stack.at(-1);
    if (top) {
      return top.ctrl === playerIndex
        ? `Your ${top.name} is on the stack and resolves only after both players pass, so pass now unless you want to respond to it yourself.`
        : `${this.pname(top.ctrl)}'s ${top.name} is on the stack. Pass to let it resolve, or respond.`;
    }
    const mine = this.active === playerIndex;
    if (this.step === 'main1') {
      return mine
        ? 'The stack is empty, so passing leaves this main phase and moves to combat (to_combat does the same; end_turn skips combat as well).'
        : 'The stack is empty. Passing lets the turn move on to combat.';
    }
    if (this.step === 'main2') {
      return mine
        ? 'The stack is empty, so passing leaves this main phase for the end step (end_turn passes through the rest of the turn).'
        : 'The stack is empty. Passing lets the turn move on to the end step.';
    }
    return 'The stack is empty, so passing moves the game on to the next step.';
  }

  /**
   * Whether the seat may see the card a face-down permanent is: its controller may (CR 708.5), and so may a player
   * who controls a permanent with the "seeFaceDown" flag, for a card that lets its controller look at them all.
   */
  protected seesFaceDown(seat: number | null, permanent: Perm) {
    const ward = this.puppet?.by === seat ? this.puppet.of : seat;
    return seat === null || [seat, ward].includes(permanent.ctrl) || this.has(seat, 'seeFaceDown') > 0;
  }

  protected permView(permanent: Perm, spectator = false, seat: number | null = null) {
    const cardDef = this.defOf(permanent);
    const creature = this.isCreature(permanent);
    const secret = cardDef.faceDown && this.seesFaceDown(seat, permanent);
    return {
      id: permanent.id,
      faceDownCard: secret ? def(permanent.as ?? permanent.card.name).name : undefined,
      cardId: spectator ? permanent.card.id : undefined,
      name: this.nameOf(permanent),
      controller: permanent.ctrl,
      type: cardDef.typeLine,
      tapped: permanent.tapped,
      prepared: permanent.prepared || undefined,
      face: permanent.face,
      isCreature: creature,
      ...(creature
        ? {
            power: this.power(permanent),
            toughness: this.toughness(permanent),
            damage: permanent.damage,
            summoningSick: permanent.sick && !this.kws(permanent).has('haste'),
          }
        : {}),
      keywords: [...this.kws(permanent)],
      counters: permanent.counters,
      attachedTo: permanent.attached,
      token: permanent.token || undefined,
      attacking: this.combat?.attackers.some(attack => attack.id === permanent.id) || undefined,
      blocking: this.combat?.attackers.find(attack => attack.blockers.includes(permanent.id))?.id,
      image: spectator ? cardDef.image : undefined,
    };
  }

  /**
   * seat = null gives the spectator view with both hands visible.
   */
  view(seat: number | null) {
    const names = new Set<string>();
    // CR 724.3: a player who controls another sees everything that player may see.
    const ward = seat !== null && this.puppet?.by === seat ? this.puppet.of : null;
    const eyes = (i: number) => seat === null || seat === i || ward === i;
    const cards = (list: Card[]): { id?: string; name: string; faceDown?: boolean }[] =>
      list.map(card => {
        if (!this.sees(seat, card) && !(ward !== null && this.sees(ward, card))) {
          return { name: 'face-down card', faceDown: true };
        }
        names.add(card.name);
        return { id: card.id, name: def(card.name).name, ...(this.hidden.has(card) && { faceDown: true }) };
      });
    const players = this.players.map((player, i) => ({
      seat: i,
      name: player.name,
      life: player.life,
      poison: player.poison || undefined,
      handCount: player.hand.length,
      libraryCount: player.library.length,
      graveyard: cards(player.graveyard),
      exile: cards(player.exile),
      manaPool: player.pool.map(mana => mana.join('/')),
      violations: player.violations,
      availableMana: this.manaView(i),
      stops: seat === null || seat === i ? [...STOPS, ...player.stops.filter(x => !STOPS.includes(x))] : undefined,
      // Your own library by card name, sorted, so it says what is left without saying in what order.
      remainingLibrary:
        seat === i
          ? Object.entries(tally(player.library.map(card => card.name)))
              .sort()
              .map(([name, count]) => ({ name, count }))
          : undefined,
      hand: eyes(i) ? cards(player.hand) : undefined,
      // Your sideboard: the cards you own outside the game, which a few cards can fetch.
      sideboard: (seat === null || seat === i) && player.side.length ? [...player.side].sort() : undefined,
      // CR 402.2: the most cards the player may keep at their cleanup step, or "none" with no maximum hand size.
      maxHandSize: Number.isFinite(this.maxHand(i)) ? this.maxHand(i) : 'none',
      landDropsRemaining: i === this.active ? Math.max(0, this.landLimit(i) - player.landPlayed) : 0,
      // Shown only to a player whose own card lets them look at the top card of their library.
      // Or one of their permanents has that ability from another card (see the `abilitiesOf` hook).
      libraryTop:
        (seat === i || ward === i) &&
        (this.has(i, 'lookTop') ||
          this.battlefield.some(
            permanent =>
              permanent.ctrl === i && this.borrowed(permanent).some(other => other.flags?.includes('lookTop')),
          ))
          ? player.library[0]?.name
          : undefined,
    }));
    for (const permanent of this.battlefield) {
      if (!this.defOf(permanent).faceDown) {
        names.add(permanent.card.name);
      } else if (this.seesFaceDown(seat, permanent)) {
        names.add(permanent.as ?? permanent.card.name);
      } else {
        names.add(this.nameOf(permanent));
      }
    }
    for (const item of this.stack) {
      if (!item.card) {
        continue;
      }
      // A spell cast face down shows what it is to its controller only.
      if (item.face && def(item.face).faceDown && seat !== null && seat !== item.ctrl) {
        names.add(item.face);
      } else {
        names.add(item.card.name);
      }
    }
    let decision: any = null;
    // `asked` is the player the game is asking, and `waitingOn` the one who answers: the player who controls them
    // if there is one. `decidingFor` tells that player whose decision it is.
    let asked = this.pending ? this.pending.player : this.prio;
    if (this.winner !== null) {
      asked = null;
    }
    const waitingOn = asked === null ? null : this.driver(asked);
    if (seat !== null && asked !== null && waitingOn === seat) {
      const theirs = asked === seat ? '' : `You control ${this.pname(asked)} and decide for them. `;
      decision = this.pending
        ? {
            answerWith: ACTION_FOR[this.pending.kind],
            prompt: theirs + this.pending.prompt,
            options: this.pending.options,
            min: this.pending.min,
            max: this.pending.max,
            ...this.pending.data,
          }
        : {
            answerWith: 'pass, play_land, cast, activate, cycle, to_combat or end_turn',
            prompt:
              asked === seat
                ? `You have priority in the ${this.step} step. ${this.passHint(seat)}`
                : `${theirs}${this.pname(asked)} has priority in the ${this.step} step, and a pass is theirs.`,
            ...this.legal(asked),
          };
      if (asked !== seat) {
        decision.decidingFor = asked;
      }
    }
    return {
      gameId: this.id,
      you: seat,
      turn: this.turn,
      step: this.step,
      activePlayer: this.active,
      waitingOn,
      winner: this.winner,
      decision,
      players,
      battlefield: this.battlefield.map(permanent => this.permView(permanent, seat === null, seat)),
      stack: this.stack.map(item => ({
        id: item.id,
        name: item.name,
        controller: item.ctrl,
        kind: item.kind,
        ...(item.abilityKind && { abilityKind: item.abilityKind }),
        ...(item.copy && { copy: true }),
        text: item.text,
        targets: item.targets,
        resolvesNext: item === this.stack.at(-1),
        cardId: seat === null ? item.card?.id : undefined,
        source: item.source,
      })),
      waitingFor: seat === null ? this.pending?.prompt : undefined,
      combat: this.combat,
      cards: Object.fromEntries(
        [...names].map(n => {
          const cardDef = def(n);
          return [
            cardDef.name,
            {
              manaCost: cardDef.manaCost,
              type: cardDef.typeLine,
              text: cardDef.text,
              pt: cardDef.power !== undefined ? `${cardDef.power}/${cardDef.toughness}` : undefined,
              image: seat === null ? cardDef.image : undefined,
            },
          ];
        }),
      ),
    };
  }
}
