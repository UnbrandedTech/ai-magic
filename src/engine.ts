// Game state engine: takes an action from a player, checks it against the rules, and changes the game.
// Every action (accepted or rejected) and every resulting event goes into `log`, which is the audit trail.
//
// ponytail: deliberate simplifications, each with its upgrade path.
//  - Mana is paid automatically from untapped sources. Add a `payWith` action field if agents need control.
//  - Priority is only offered in main phases, after attackers, after blockers and in the end step, unless the
//    stack is non-empty. Add the missing stops in `STOPS` if upkeep/draw-step play matters.
//  - Continuous effects are summed without layers or timestamps. Fine for +N/+N and keywords, wrong for
//    copy/type-changing effects, which the card compiler rejects anyway.
//  - A trampler with exactly one blocker assigns lethal damage to it and the rest to the player automatically.
import { def, tally } from './cards.ts';
import { Turns } from './engine/turns.ts';
import { ACTION_FOR, type Card, err, type LogEntry, type Perm, RuleError, STEPS, STOPS } from './engine/types.ts';

export * from './engine/types.ts';

// The public face of the engine: build a game, send it actions, and ask what a seat can see.
// The rules themselves are in src/engine/, layered from game state up to turn structure.
export class Game extends Turns {
  // ponytail: a saved game is its starting arguments plus every action it was sent, replayed on load. That is cheap
  // because the engine is deterministic; switch to real state serialisation if games ever get long enough to notice.
  snapshot() {
    return {
      ...this.init,
      actions: this.log.filter(e => e.kind === 'action').map(e => ({ player: e.player!, action: e.action, ok: e.ok! })),
    };
  }

  static restore(s: ReturnType<Game['snapshot']>) {
    const g = new Game(s.id, s.names, s.decks, s.seed, s.first);
    for (const a of s.actions)
      if (g.act(a.player, a.action).ok !== a.ok) throw new Error(`replay of game ${s.id} diverged`);
    return g;
  }

  constructor(id: string, names: string[], decks: string[][], seed = Date.now() >>> 0, first = 0) {
    super(id, names, decks, seed, first);
    this.event(`Game ${id} starts (seed ${seed}). ${names[first]} plays first.`);
    for (const i of [first, 1 - first]) this.draw(i, 7, true);
    this.queue.push(() => this.mulliganRound([first, 1 - first]));
    this.queue.push(() => this.startTurn(first));
    this.advance();
  }

  act(pi: number, a: any): { ok: boolean; code?: string; rule?: string; error?: string } {
    const entry: LogEntry = {
      seq: this.log.length + 1,
      kind: 'action',
      turn: this.turn,
      step: this.step,
      player: pi,
      action: a,
      ok: true,
    };
    this.log.push(entry);
    try {
      if (this.winner !== null) throw err('game_over', 'The game is over.');
      if (!a || typeof a.type !== 'string') throw err('bad_action', 'An action needs a "type".');
      this.dispatch(pi, a);
      this.advance();
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      entry.ok = false;
      entry.code = e.code;
      entry.rule = e.rule;
      entry.error = e.message;
      this.players[pi].violations++;
    }
    for (const e of this.log.slice(entry.seq - 1)) this.onLog?.(e); // the action first, then what it caused
    return { ok: entry.ok!, code: entry.code, rule: entry.rule, error: entry.error };
  }

  protected dispatch(pi: number, a: any) {
    if (a.type === 'concede') {
      this.event(`${this.pname(pi)} concedes.`);
      this.winner = 1 - pi;
      return;
    }
    if (a.type === 'set_stops') {
      const steps: string[] = Array.isArray(a.steps) ? a.steps : [];
      const bad = steps.find(x => !STEPS.includes(x) || x === 'untap' || x === 'cleanup');
      if (bad !== undefined)
        throw err(
          'bad_action',
          `"${bad}" is not a step you can stop in. Choose from: ${STEPS.filter(x => x !== 'untap' && x !== 'cleanup').join(', ')}.`,
        );
      this.players[pi].stops = [...new Set(steps)];
      return;
    }
    if (this.pending) {
      const pend = this.pending;
      if (pend.player !== pi)
        throw err('not_your_decision', `Waiting for ${this.pname(pend.player)} to decide: ${pend.prompt}`);
      if (a.type !== ACTION_FOR[pend.kind])
        throw err(
          'decision_pending',
          `You must answer the pending decision with a "${ACTION_FOR[pend.kind]}" action: ${pend.prompt}`,
        );
      this.pending = null;
      try {
        pend.answer(a);
      } catch (e) {
        this.pending = pend;
        throw e;
      }
      return;
    }
    if (this.prio !== pi)
      throw err(
        'not_your_priority',
        `You do not have priority. ${this.prio === null ? 'Nobody' : this.pname(this.prio)} does.`,
      );
    if (a.type === 'to_combat' || a.type === 'end_turn') {
      if (this.active !== pi || this.stack.length)
        throw err(
          'wrong_time',
          `"${a.type}" works only on your own turn while the stack is empty. Use "pass" to pass priority.`,
        );
      if (a.type === 'to_combat' && this.step !== 'main1')
        throw err('wrong_time', `"to_combat" works only in your first main phase; it is the ${this.step} step.`);
      if (a.type === 'end_turn') this.players[pi].yieldTurn = this.turn;
      return this.pass(pi);
    }
    switch (a.type) {
      case 'pass':
        if (a.untilEndOfTurn) this.players[pi].yieldTurn = this.turn;
        return this.pass(pi);
      case 'play_land':
        return this.playLand(pi, a);
      case 'cast':
      case 'activate': {
        const before = this.stack.length;
        a.type === 'cast' ? this.cast(pi, a) : this.activate(pi, a);
        if (a.holdPriority && this.stack.length > before) this.stack.at(-1)!.hold = true;
        return;
      }
      case 'cycle':
        return this.cycle(pi, a);
      case 'declare_attackers':
      case 'declare_blockers':
      case 'choose':
      case 'choose_targets':
      case 'assign_damage':
        throw err(
          'wrong_time',
          `There is nothing to answer with "${a.type}" right now. It is the ${this.step} step and you have priority.`,
        );
      default:
        throw err('bad_action', `Unknown action type "${a.type}".`);
    }
  }

  // Untapped mana sources and the colours they can make. Lands are public, so both players see both totals.
  protected manaView(pi: number) {
    const src = this.sources(pi, []),
      colors: Record<string, number> = {};
    for (const x of src) for (const c of x.colors) colors[c] = (colors[c] ?? 0) + 1;
    return { total: src.length, sourcesByColor: colors };
  }

  // Says in words what a pass will do right now, because that depends on the stack and on whose turn it is.
  protected passHint(pi: number) {
    const top = this.stack.at(-1);
    if (top)
      return top.ctrl === pi
        ? `Your ${top.name} is on the stack and resolves only after both players pass, so pass now unless you want to respond to it yourself.`
        : `${this.pname(top.ctrl)}'s ${top.name} is on the stack. Pass to let it resolve, or respond.`;
    const mine = this.active === pi;
    if (this.step === 'main1')
      return mine
        ? 'The stack is empty, so passing leaves this main phase and moves to combat (to_combat does the same; end_turn skips combat as well).'
        : 'The stack is empty. Passing lets the turn move on to combat.';
    if (this.step === 'main2')
      return mine
        ? 'The stack is empty, so passing leaves this main phase for the end step (end_turn passes through the rest of the turn).'
        : 'The stack is empty. Passing lets the turn move on to the end step.';
    return 'The stack is empty, so passing moves the game on to the next step.';
  }

  protected permView(p: Perm, spectator = false) {
    const d = this.d(p),
      creature = this.isCreature(p);
    return {
      id: p.id,
      cardId: spectator ? p.card.id : undefined,
      name: d.name,
      controller: p.ctrl,
      type: d.typeLine,
      tapped: p.tapped,
      prepared: p.prepared || undefined,
      isCreature: creature,
      ...(creature
        ? {
            power: this.power(p),
            toughness: this.toughness(p),
            damage: p.damage,
            summoningSick: p.sick && !this.kws(p).has('haste'),
          }
        : {}),
      keywords: [...this.kws(p)],
      counters: p.counters,
      attachedTo: p.attached,
      token: p.token || undefined,
      attacking: this.combat?.attackers.some(a => a.id === p.id) || undefined,
      blocking: this.combat?.attackers.find(a => a.blockers.includes(p.id))?.id,
      image: spectator ? d.image : undefined,
    };
  }

  // seat = null gives the spectator view with both hands visible.
  view(seat: number | null) {
    const names = new Set<string>();
    const cards = (cs: Card[]) =>
      cs.map(c => {
        names.add(c.name);
        return { id: c.id, name: def(c.name).name };
      });
    const players = this.players.map((pl, i) => ({
      seat: i,
      name: pl.name,
      life: pl.life,
      handCount: pl.hand.length,
      libraryCount: pl.library.length,
      graveyard: cards(pl.graveyard),
      exile: cards(pl.exile),
      manaPool: pl.pool.map(o => o.join('/')),
      violations: pl.violations,
      availableMana: this.manaView(i),
      stops: seat === null || seat === i ? [...STOPS, ...pl.stops.filter(x => !STOPS.includes(x))] : undefined,
      // Your own library by card name, sorted, so it says what is left without saying in what order.
      remainingLibrary:
        seat === i
          ? Object.entries(tally(pl.library.map(c => c.name)))
              .sort()
              .map(([name, count]) => ({ name, count }))
          : undefined,
      hand: seat === null || seat === i ? cards(pl.hand) : undefined,
      landDropsRemaining: i === this.active ? Math.max(0, this.landLimit(i) - pl.landPlayed) : 0,
      // Shown only to a player whose own card lets them look at the top card of their library.
      libraryTop: seat === i && this.has(i, 'lookTop') ? pl.library[0]?.name : undefined,
    }));
    for (const p of this.bf) names.add(p.card.name);
    for (const s of this.stack) if (s.card) names.add(s.card.name);
    let decision: any = null;
    const waitingOn = this.winner !== null ? null : this.pending ? this.pending.player : this.prio;
    if (seat !== null && waitingOn === seat) {
      decision = this.pending
        ? {
            answerWith: ACTION_FOR[this.pending.kind],
            prompt: this.pending.prompt,
            options: this.pending.options,
            min: this.pending.min,
            max: this.pending.max,
            ...this.pending.data,
          }
        : {
            answerWith: 'pass, play_land, cast, activate, cycle, to_combat or end_turn',
            prompt: `You have priority in the ${this.step} step. ${this.passHint(seat)}`,
            ...this.legal(seat),
          };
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
      battlefield: this.bf.map(p => this.permView(p, seat === null)),
      stack: this.stack.map(s => ({
        id: s.id,
        name: s.name,
        controller: s.ctrl,
        kind: s.kind,
        text: s.text,
        targets: s.targets,
        resolvesNext: s === this.stack.at(-1),
        cardId: seat === null ? s.card?.id : undefined,
        source: s.source,
      })),
      waitingFor: seat === null ? this.pending?.prompt : undefined,
      combat: this.combat,
      cards: Object.fromEntries(
        [...names].map(n => {
          const d = def(n);
          return [
            d.name,
            {
              manaCost: d.manaCost,
              type: d.typeLine,
              text: d.text,
              pt: d.power !== undefined ? `${d.power}/${d.toughness}` : undefined,
              image: seat === null ? d.image : undefined,
            },
          ];
        }),
      ),
    };
  }
}
