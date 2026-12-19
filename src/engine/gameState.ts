// Everything the game knows, plus read-only questions about it: characteristics, targets and mana.
import type { Boost } from '../cards.ts';
import { type CardDef, type Cost, def, type Filter, type Mode, type TargetSpec, type Trigger } from '../cards.ts';
import {
  type Card,
  describeTarget,
  err,
  type LogEntry,
  mulberry32,
  type Pending,
  type Perm,
  type Player,
  type StackItem,
} from './types.ts';

export class GameState {
  id: string;

  seed: number;

  rng: () => number;

  players: Player[];

  bf: Perm[] = [];

  stack: StackItem[] = [];

  turn = 0;

  active = 0;

  step = 'pregame';

  prio: number | null = null;

  passes = 0;

  // target: the planeswalker an attacker is attacking; without one it attacks the defending player.
  combat: { attackers: { id: string; blockers: string[]; blocked: boolean; target?: string }[] } | null = null;

  fsStage = 0;

  fsDealt = new Set<string>();

  pending: Pending | null = null;

  queue: (() => void)[] = [];

  trigQ: {
    id: string;
    ctrl: number;
    source: string;
    name: string;
    trig: Trigger;
    kws: Set<string>;
    ordered?: boolean;
    ev?: any;
  }[] = [];

  // Things set to happen later: at the beginning of an end step, or when something happens during this turn.
  delayed: { at: 'end'; yours?: number; ctrl: number; name: string; text: string; fn: () => void }[] = [];

  turnTrigs: {
    on: string;
    test: (c: any) => boolean;
    ctrl: number;
    name: string;
    text: string;
    fn: (c: any) => void;
  }[] = [];

  protected assigned: Record<string, Record<string, number>> = {}; // combat damage divisions chosen for this damage step, by attacker id

  log: LogEntry[] = [];

  winner: number | null = null; // seat, or -1 for a draw

  onLog?: (e: LogEntry) => void;

  protected n = 0;

  protected init: { id: string; names: string[]; decks: string[][]; seed: number; first: number };

  constructor(id: string, names: string[], decks: string[][], seed = Date.now() >>> 0, first = 0) {
    this.init = { id, names, decks, seed, first };
    this.id = id;
    this.seed = seed;
    this.rng = mulberry32(seed);
    this.active = first;
    this.players = names.map((name, i) => ({
      name,
      life: 20,
      hand: [],
      graveyard: [],
      exile: [],
      pool: [],
      landPlayed: 0,
      yieldTurn: -1,
      mulligans: 0,
      drewEmpty: false,
      violations: 0,
      stops: [],
      stats: {},
      library: this.shuffle(decks[i].map(n => ({ id: this.newId('c'), name: n, owner: i }))),
    }));
  }

  newId(prefix: string) {
    return `${prefix}${++this.n}`;
  }

  shuffle<T>(a: T[]): T[] {
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  event(text: string) {
    this.push({ seq: this.log.length + 1, kind: 'event', turn: this.turn, step: this.step, text });
  }

  protected push(e: LogEntry) {
    this.log.push(e);
  }

  perm(id?: string | null) {
    return this.bf.find(p => p.id === id);
  }

  d(p: Perm): CardDef {
    const d = def(p.as ?? p.card.name);
    if (p.blank !== true && p.blank !== this.turn) return d;
    // CR 113.10-style "loses all abilities": the same card with nothing printed in its text box.
    let b = this.blanks.get(d.name);
    if (!b) {
      b = { ...d, keywords: [], triggers: [], activated: [], mana: [], anthems: [], flags: [] };
      for (const k of ['h', 'ward', 'pwGrant', 'prep', 'zoneAbs', 'cda', 'yourTurnKws', 'station'] as const)
        delete b[k];
      this.blanks.set(d.name, b);
    }
    return b;
  }

  protected blanks = new Map<string, CardDef>();

  own(p: Perm) {
    return p.perma ? [...p.perma, ...p.mods] : p.mods;
  }

  // How many permanents this player controls whose card carries the flag.
  has(pi: number, flag: string) {
    return this.bf.filter(p => p.ctrl === pi && this.d(p).flags?.includes(flag)).length;
  }

  subtypes(p: Perm): string[] {
    const own = this.own(p);
    return [...(own.findLast(b => b.subs)?.subs ?? this.d(p).subtypes), ...own.flatMap(b => b.add ?? [])];
  }

  // "Strange new worlds" and "Federation" counts.
  snw(pi: number) {
    return new Set(this.bf.filter(p => p.ctrl === pi && this.d(p).types.includes('land')).map(p => this.d(p).name))
      .size;
  }

  fed(pi: number) {
    return new Set(
      this.bf
        .filter(p => p.ctrl === pi && this.isCreature(p) && !this.hasType(p, 'Borg'))
        .flatMap(p => this.subtypes(p).filter(t => !['Spacecraft', 'Equipment', 'artifact', 'creature'].includes(t))),
    ).size;
  }

  // Effects that last past the end of the turn, such as "until your next turn".
  lasting: { until: (g: any) => boolean; boost: (p: Perm) => Boost | undefined }[] = [];

  phased: Perm[] = [];
  // Tests set this to stop the engine passing or choosing on a player's behalf.
  fullControl = false;

  extraTurns: number[] = [];

  casts = [0, 0]; // spells each player has cast this game

  atCleanup: (() => void)[] = [];

  // Abilities that cards in exile have been given, by card id.
  exileAbs = new Map<string, { by: number; ab: any }>();

  label(p: Perm) {
    return `${this.d(p).name} (${p.id})`;
  }

  pname(i: number) {
    return this.players[i].name;
  }

  charged(p: Perm) {
    const s = this.d(p).station;
    return !!s && s.at > 0 && (p.counters.charge ?? 0) >= s.at;
  }

  isCreature(p: Perm) {
    return (
      this.d(p).types.includes('creature') ||
      (this.charged(p) && !this.d(p).station!.never) ||
      this.own(p).some(b => b.add?.includes('creature'))
    );
  }

  hasType(p: Perm, t: string) {
    const d = this.d(p);
    // ponytail: an emblem is kept on the battlefield list so its abilities work, but it is not a permanent.
    if (d.types.includes('emblem')) return t === 'emblem';
    return (
      t === 'permanent' || (t === 'creature' ? this.isCreature(p) : d.types.includes(t)) || this.subtypes(p).includes(t)
    );
  }

  bump(pi: number, key: string, n = 1) {
    const s = this.players[pi].stats;
    s[key] = (s[key] ?? 0) + n;
  }

  // Cards a player may play from exile, and until which turn. Infinity means for as long as the card stays exiled.
  // Cards in a graveyard that have flashback for their mana cost during the turn given.
  flash = new Map<string, number>();
  inCombatDamage = false;
  playable = new Map<string, { by: number; until: number; free?: boolean; more?: number; any?: boolean }>();

  // A number on an effect is either printed or computed when the effect resolves.
  amt(v: any, ctx: { ctrl: number; source?: string; x?: number }): number {
    if (typeof v !== 'string') return v ?? 0;
    const neg = v[0] === '-',
      k = neg ? v.slice(1) : v,
      me = ctx.ctrl,
      src = this.perm(ctx.source);
    const mine = this.bf.filter(p => p.ctrl === me && this.isCreature(p));
    const val =
      k === 'XX'
        ? 2 * (ctx.x ?? 0)
        : k === 'X'
          ? (ctx.x ?? 0)
          : k === 'snw'
            ? this.snw(me)
            : k === 'fed'
              ? this.fed(me)
              : k === 'selfPower'
                ? src
                  ? this.power(src)
                  : 0
                : k === 'greatestPower'
                  ? Math.max(0, ...mine.map(p => this.power(p)))
                  : k === 'handSize'
                    ? this.players[me].hand.length
                    : k === 'lifeGained+1'
                      ? 1 + (this.players[me].stats.lifeGained ?? 0)
                      : k === 'lifeGained'
                        ? (this.players[me].stats.lifeGained ?? 0)
                        : k === 'creatures'
                          ? mine.length
                          : k === 'artifacts'
                            ? this.bf.filter(p => p.ctrl === me && this.hasType(p, 'artifact')).length
                            : k === 'islands'
                              ? this.bf.filter(p => p.ctrl === me && this.subtypes(p).includes('Island')).length
                              : k === 'graveyard'
                                ? this.players[me].graveyard.length
                                : 0;
    return neg ? -val : val;
  }

  protected boosts(p: Perm): Boost[] {
    const out = [...this.own(p)];
    const creature = this.isCreature(p);
    for (const l of this.lasting) {
      const b = l.boost(p);
      if (b) out.push(b);
    }
    for (const s of this.bf) {
      const sd = this.d(s);
      const b = sd.h?.boost?.(this, s, p);
      if (b) out.push({ p: 0, t: 0, kws: [], ...b });
      if (s.attached === p.id && sd.attach) out.push(sd.attach);
      if (creature && s.ctrl === p.ctrl)
        for (const a of sd.anthems)
          if ((!a.other || s !== p) && (!a.artifactOnly || this.hasType(p, 'artifact'))) out.push(a);
    }
    return out;
  }

  kws(p: Perm): Set<string> {
    const d = this.d(p);
    const k = new Set(d.keywords);
    if (this.charged(p)) for (const x of d.station!.kws) k.add(x);
    if (d.yourTurnKws && this.active === p.ctrl) for (const x of d.yourTurnKws) k.add(x);
    for (const b of this.boosts(p)) for (const x of b.kws) k.add(x);
    return k;
  }

  protected basePT(p: Perm): [number, number] {
    const d = this.d(p);
    return (
      this.own(p).findLast(b => b.base)?.base ??
      d.h?.base?.(this, p) ?? [
        d.cda === 'artifactCreatures'
          ? this.bf.filter(x => x.ctrl === p.ctrl && this.isCreature(x) && this.hasType(x, 'artifact')).length
          : (d.power ?? 0),
        d.toughness ?? 0,
      ]
    );
  }

  power(p: Perm) {
    return this.basePT(p)[0] + (p.counters['+1/+1'] ?? 0) + this.boosts(p).reduce((s, b) => s + b.p, 0);
  }

  toughness(p: Perm) {
    return this.basePT(p)[1] + (p.counters['+1/+1'] ?? 0) + this.boosts(p).reduce((s, b) => s + b.t, 0);
  }

  matches(f: Filter | undefined, p: Perm, ctrl: number, source?: string) {
    if (!f) return true;
    if (f.types && !f.types.some(t => this.hasType(p, t))) return false;
    if (f.not?.some(t => this.hasType(p, t))) return false;
    if (f.nontoken && p.token) return false;
    if (f.token && !p.token) return false;
    if (f.colors && !f.colors.some(c => this.d(p).colors.includes(c))) return false;
    if (f.ctrl === 'you' && p.ctrl !== ctrl) return false;
    if (f.ctrl === 'opp' && p.ctrl === ctrl) return false;
    if (f.other && p.id === source) return false;
    if (f.tapped && !p.tapped) return false;
    if (f.attacking || f.blocking) {
      const att = !!this.combat?.attackers.some(a => a.id === p.id),
        blk = !!this.combat?.attackers.some(a => a.blockers.includes(p.id));
      if (!((f.attacking && att) || (f.blocking && blk))) return false;
    }
    if (f.powerGE !== undefined && this.power(p) < f.powerGE) return false;
    if (f.mvLE !== undefined && this.d(p).mv > f.mvLE) return false;
    if (f.mvGE !== undefined && this.d(p).mv < f.mvGE) return false;
    if (f.toughnessGE !== undefined && this.toughness(p) < f.toughnessGE) return false;
    if (f.kw && !this.kws(p).has(f.kw)) return false;
    if (f.legendary !== undefined && this.d(p).legendary !== f.legendary) return false;
    if (f.counter && !p.counters[f.counter]) return false;
    if (f.entered && p.used.entered !== this.turn) return false;
    return true;
  }

  protected cardMatches(f: Filter | undefined, c: Card) {
    const d = def(c.name);
    if (f?.colors && !f.colors.some(x => d.colors.includes(x))) return false;
    if (f?.mvLE !== undefined && d.mv > f.mvLE) return false;
    if (f?.mvGE !== undefined && d.mv < f.mvGE) return false;
    if (f?.legendary !== undefined && d.legendary !== f.legendary) return false;
    if (f?.not?.some(t => d.types.includes(t) || d.subtypes.includes(t))) return false;
    return (
      !f?.types ||
      f.types.some(t =>
        t === 'permanent'
          ? !d.types.includes('instant') && !d.types.includes('sorcery')
          : d.types.includes(t) || d.subtypes.includes(t),
      )
    );
  }

  candidates(spec: TargetSpec, ctrl: number, source?: string): string[] {
    if (spec.pick) return spec.pick(this, ctrl, source);
    const src = this.perm(source);
    const canTarget = (p: Perm) =>
      p.ctrl === ctrl ||
      (!this.kws(p).has('hexproof') &&
        !(src && this.hasType(src, 'artifact') && this.d(p).flags?.includes('noArtifactAbilities')));
    const pls = ['P0', 'P1'].filter((_, i) => i === ctrl || !this.players[i].stats.hexproof);
    switch (spec.zone) {
      case 'bf':
        return this.bf.filter(p => this.matches(spec.filter, p, ctrl, source) && canTarget(p)).map(p => p.id);
      case 'any':
        return [
          ...pls,
          ...this.bf
            .filter(p => (this.isCreature(p) || this.hasType(p, 'planeswalker')) && canTarget(p))
            .map(p => p.id),
        ];
      case 'player':
        return pls;
      case 'opp':
        return pls.filter(x => x !== `P${ctrl}`);
      case 'stack':
        return this.stack.filter(s => s.kind === 'spell' && this.cardMatches(spec.filter, s.card!)).map(s => s.id);
      case 'gy':
        return this.players.flatMap((pl, i) =>
          spec.yours && i !== ctrl ? [] : pl.graveyard.filter(c => this.cardMatches(spec.filter, c)).map(c => c.id),
        );
    }
  }

  protected checkTargets(mode: Mode, given: any, ctrl: number, source?: string): (string | null)[] {
    const targets: (string | null)[] = Array.isArray(given) ? given : [];
    if (targets.length > mode.targets.length)
      throw err('illegal_target', `This takes ${mode.targets.length} target(s), but ${targets.length} were given.`);
    return mode.targets.map((spec, i) => {
      const t = targets[i] ?? null;
      if (t === null) {
        if (spec.optional) return null;
        throw err('missing_target', `Target ${i + 1} is required: ${describeTarget(spec)}.`);
      }
      if (!this.candidates(spec, ctrl, source).includes(t))
        throw err('illegal_target', `${t} is not a legal choice for target ${i + 1} (${describeTarget(spec)}).`);
      return t;
    });
  }

  protected modeOf(modes: Mode[], idx: any): Mode {
    if (modes.length === 1) return modes[0];
    if (!Number.isInteger(idx) || !modes[idx])
      throw err('missing_mode', `Choose a mode from 0 to ${modes.length - 1}.`);
    return modes[idx];
  }

  protected targetable(modes: Mode[], ctrl: number, source?: string) {
    return modes.some(m => m.targets.every(s => s.optional || this.candidates(s, ctrl, source).length));
  }

  protected modeViews(modes: Mode[], ctrl: number, source?: string) {
    return modes.map((m, index) => ({
      mode: index,
      name: m.name,
      text: m.text,
      targets: m.targets.map(s => ({
        needs: describeTarget(s),
        optional: !!s.optional,
        candidates: this.candidates(s, ctrl, source),
      })),
    }));
  }

  protected sources(pi: number, exclude: string[], tag?: string) {
    const out: { perm?: Perm; poolIdx?: number; colors: string[]; sac?: boolean }[] = this.players[pi].pool.map(
      (colors, poolIdx) => ({ poolIdx, colors }),
    );
    const tags = (tag ?? '').split(' ');
    for (const p of this.bf) {
      if (p.ctrl !== pi || p.tapped || exclude.includes(p.id)) continue;
      // CR 702.51: convoke. An untapped creature pays for {1} or for one mana of a colour it has.
      if (tags.includes('convoke') && this.isCreature(p)) {
        out.push({ perm: p, colors: this.d(p).colors });
        continue;
      }
      if (this.isCreature(p) && p.sick && !this.kws(p).has('haste')) continue;
      // The tag lists what the mana is for: "hand" for a spell cast from hand, "convoke", and the spell's card types.
      const m = this.d(p)
        .mana.filter(x => (!x.only ? true : x.only === 'notHand' ? !tags.includes('hand') : tags.includes(x.only)))
        .map(x => ({ ...x, colors: x.colors.map(c => (c === 'chosen' ? (p.note ?? 'C') : c)) }));
      if (m[0]?.sac && this.d(p).name === 'Treasure' && this.has(pi, 'noSacTreasure')) continue;
      // ponytail: a creature given "{T}: Add {G}{G}" is offered as two green units; mixing that with its own mana ability is not modelled.
      if (this.isCreature(p) && this.bf.some(s => s.ctrl === pi && this.d(s).flags?.includes('creaturesTapGG')))
        out.push({ perm: p, colors: ['G'] }, { perm: p, colors: ['G'] });
      else if (m.length) out.push({ perm: p, colors: [...new Set(m.flatMap(x => x.colors))], sac: m[0].sac });
      if (this.players[pi].stats.mountainsAddR && this.subtypes(p).includes('Mountain'))
        out.push({ perm: p, colors: ['R'] });
    }
    return out.sort((a, b) => +!!a.perm - +!!b.perm || +!!a.sac - +!!b.sac || a.colors.length - b.colors.length);
  }

  protected plan(pi: number, cost: Cost, extra = 0, exclude: string[] = [], tag?: string) {
    const units = this.sources(pi, exclude, tag);
    const used = new Array(units.length).fill(false);
    const solve = (i: number): boolean => {
      if (i === cost.pips.length) return true;
      for (let u = 0; u < units.length; u++) {
        if (used[u] || !units[u].colors.some(c => cost.pips[i].includes(c))) continue;
        used[u] = true;
        if (solve(i + 1)) return true;
        used[u] = false;
      }
      return false;
    };
    if (!solve(0)) return null;
    let need = cost.generic + extra;
    for (let u = 0; u < units.length && need > 0; u++)
      if (!used[u]) {
        used[u] = true;
        need--;
      }
    return need > 0 ? null : units.filter((_, u) => used[u]);
  }
}
