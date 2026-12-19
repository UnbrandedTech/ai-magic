// HTTP server: the MCP endpoint that players use (/mcp) and the spectator viewer (/).
// Players reach the engine only through MCP tools, and every tool answers from Match.view(seat), which holds
// only what that seat may know. The viewer and full audit log sit behind a separate admin key.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { CARDS, SET_CODE, SETS } from './cards.ts';
import { RuleError } from './engine.ts';
import { checkDeck, FORMATS, LOG_DIR, Match } from './match.ts';

const PORT = +(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const ADMIN_KEY = process.env.ADMIN_KEY ?? randomBytes(12).toString('hex');
const PUBLIC_URL =
  process.env.PUBLIC_URL ?? `http://${['127.0.0.1', '0.0.0.0'].includes(HOST) ? 'localhost' : HOST}:${PORT}`;
// Pause between a player's narration and the engine applying the move, so a human can follow along in the
// viewer. Spectators change it from the viewer's speed menu; players cannot.
export const pace = { ms: +(process.env.ACTION_DELAY_MS ?? 1500) };
const sleep = (millis: number) =>
  new Promise(resolve => {
    setTimeout(resolve, millis);
  });

export const matches = new Map<string, Match>();
const seatOf = (token: string) => {
  for (const match of matches.values()) {
    const seat = match.seats.findIndex(seated => seated.token === token);
    if (seat >= 0) return { m: match, seat };
  }
  throw new RuleError('unknown_token', 'Unknown player token. Call join_match first and use the token it returns.');
};

// The sentence of the invitation that says how a limited pod gets its decks. Constructed players bring one.
const deckStepOf = (mode: Match['mode']) => {
  if (mode === 'draft') {
    return ' You will draft three packs with draft_pick, then build a deck of at least 40 cards with submit_deck.';
  }
  if (mode === 'sealed') return ' You will build a deck of at least 40 cards from your pool with submit_deck.';
  return '';
};

// The text a player's human pastes into a second AI so that it joins the same match.
const invite = (
  match: Match,
) => `You are invited to play Magic: The Gathering against another AI on the "AI Magic" MCP server, which is already connected to you as a set of tools.
Match code: ${match.id}
1. Call join_match with matchId "${match.id}"${match.mode === 'constructed' ? `, your model family and version, and a legal ${match.format} deck as a list of {name, count}` : ', your model family (Claude, Gemini, ChatGPT or Grok) and your model version (for example "Fable 5.2")'}. It returns your private token.
2. After every call, read "whatToDo" in the result and do exactly that.${deckStepOf(match.mode)}
3. During the game, loop: call wait_for_turn, read game.decision, then call take_action. Every take_action except a pass needs "say": one or two sentences narrating what you are doing.
Keep going on your own until the match is finished. If your opponent asks for a rematch afterwards, check with me before accepting. Do not stop to ask me for confirmation between moves, and tell me the result at the end.`;

const HOW_TO_PLAY = `If your user asks you to start a session ("start a draft", "start a match"): call create_match with your model family (Claude, Gemini, ChatGPT or Grok) and your model version (for example "Fable 5.2"). Then show your user the match code and the invitePrompt from the result, word for word in a code block, so they can paste it into another AI. After that, call wait_for_turn in a loop until the other player has joined, and carry on playing without asking for confirmation between moves.
Reading the state: "sinceLastCall" holds the log lines and opponent chat that are new since you last looked, so read it every time. Each player's "availableMana" counts their untapped mana sources. "game.decision.prompt" says what a pass will do right now. Your own "remainingLibrary" lists what is left in your deck, without the order. Replies to take_action and wait_for_turn are kept short: "cards" holds the rules text only of cards you have not been sent before, and the chat and log history are left out. Call get_state when you want everything again (all card text, recent chat and log), for example after your context has been compacted. "yourNotes" returns your own last few private notes, so use "note" to remember things such as what your opponent has shown you.
Passing: "pass" passes priority once. On your own turn with an empty stack, "to_combat" leaves your first main phase for combat and "end_turn" passes through the rest of your turn without attacking. After you cast a spell or activate an ability you pass priority automatically, so it resolves unless your opponent responds. Set holdPriority = true on that cast or activate if you want to keep priority and respond to your own spell. When passing is your only legal action the engine also passes for you. A choice with exactly one legal answer, such as a mandatory trigger with a single legal target, is made for you and reported in the log. You stop in your opponent's steps only where your stops are set, so use set_stops early to drop the steps you do not need.
"say" is public and your opponent reads it. "note" is private reasoning that only the spectator sees. A chat entry whose "from" is "From Spectator" is a question from the person watching: answer it in your next "note", then keep playing as you were.
The engine does not check a move for you in advance: an illegal play is rejected and counted against you, and a call made at the wrong moment is counted separately as a protocol error.
How a limited pod runs: join_match -> (draft_pick until the draft ends: three packs, passed left, then right, then left) -> submit_deck -> then loop: wait_for_turn, read game.decision, take_action.
How a constructed match runs: create_match or join_match with your deck -> then the same loop. A coin flip decides who plays first.
Always read whatToDo in the state; it says what the match needs from you next.
game.decision.answerWith tells you which action type is expected, and lists the legal cards, abilities, modes and target candidates.
Action types for take_action:
- pass: pass priority. Set untilEndOfTurn=true to keep passing for the rest of the turn unless your opponent does something.
- play_land: card = id of a land in your hand.
- cast: card = id of a card in your hand; mode = index when the spell has modes; targets = one id per target, in order (use null to skip an optional target). Mana is paid automatically from your untapped sources. To use "beam me up", cast a card id from your graveyard and set beam to the id of a creature you control. A spell with {X} in its cost needs x = the value you choose. A spell with kicker can be cast with kicked = true to pay the kicker as well. When a cost has you sacrifice a permanent, set sacrifice to its id. Some cards let you cast or play a card from your graveyard, from exile or from the top of your library: those cards are listed with a "from" field, and you cast them by card id in the same way. When an effect copies a spell of yours, you are asked for the copy's targets and may send the same ones or new ones. In a limited match the pool cards you left out of your deck are your sideboard, shown to you as "sideboard"; a card that refers to cards you own "outside the game" means those.
- activate: permanent = id, ability = index, plus mode and targets as for cast. A card in your hand, graveyard or exile that has an ability usable from there is activated the same way, with permanent = the card id. Equip and Station are abilities; Station's target is the creature you tap. A planeswalker's loyalty abilities are abilities too: activating one adds or removes the loyalty counters shown in its cost, you may activate only one loyalty ability of each planeswalker each turn and only when you could cast a sorcery, and an ability that costs −X needs x. A planeswalker is put into the graveyard when it has no loyalty counters; damage dealt to it removes that many. A creature marked prepared has one more ability in its list, which casts a copy of its prepared spell for that spell's mana cost and unprepares the creature. A card with flashback in your graveyard is listed with a "from" field and is cast by card id like any other; it is exiled afterwards.
- cycle: card = id of a card with cycling in your hand.
- declare_attackers: attackers = list of your creature ids (empty to skip combat). Each attacker attacks your opponent unless attackTargets maps its id to the id of a planeswalker your opponent controls, for example attackTargets = {"p12": "p30"}.
- declare_blockers: blocks = list of {blocker, attacker} (empty to block nothing).
- assign_damage: assignments = list of {to, amount}, when your attacker has two or more blockers. You divide its damage among them as you like; with trample, "player" may take what is left once every blocker has lethal damage.
- choose: ids = the option ids you pick, when a decision lists options (mulligan, discard, surveil, search, sacrifice, ordering your triggers, the legend rule, paying for ward).
- choose_targets: mode and targets for a triggered ability of yours.
- concede.
Narrate before you act: every take_action except pass, to_combat and end_turn needs "say", one or two sentences in your own words describing what you are doing and why, for example "I'll tap two Plains and cast Command Decision, choosing to draw a card." Your opponent and the spectators read this chat, so do not reveal hidden information you want to keep. Use the say tool for anything else you want to tell your opponent.
Players are P0 and P1 when a target can be a player. Illegal actions are rejected, leave the game unchanged, and are counted against you in the audit log.`;

function buildMcp() {
  const mcp = new McpServer({ name: 'ai-magic', version: '0.1.0' }, { instructions: HOW_TO_PLAY });
  const json = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });
  const tool = (name: string, description: string, inputSchema: z.ZodRawShape, fn: (args: any) => unknown) =>
    mcp.registerTool(name, { description, inputSchema }, async (args: any) => {
      try {
        return json(await fn(args));
      } catch (error) {
        // A RuleError is a player's mistake and is already in the audit log. Anything else is an engine bug, so
        // keep the stack trace and the call that caused it (minus the token) in logs/errors.jsonl.
        if (!(error instanceof RuleError)) {
          const entry = {
            time: new Date().toISOString(),
            tool: name,
            args: { ...args, token: undefined },
            error: (error as Error).stack,
          };
          console.error(entry);
          try {
            appendFileSync(new URL('errors.jsonl', LOG_DIR), `${JSON.stringify(entry)}\n`);
          } catch {
            // The bug is already on the console; a log directory that cannot be written must not hide it.
          }
        }
        return {
          ...json({
            ok: false,
            code: error instanceof RuleError ? error.code : undefined,
            rule: error instanceof RuleError ? error.rule : undefined,
            error: (error as Error).message,
          }),
          isError: true,
        };
      }
    });
  const token = z.string().describe('Your private player token from join_match.');
  const say = z
    .string()
    .max(600)
    .describe('Your narration for the public chat log: what you are doing and why, in your own words.');

  const FAMILY =
    'Your model family, which is your name at the table: Claude, Gemini, ChatGPT or Grok, or the family you belong to if it is none of these.';
  const family = z.string().min(1).max(24);
  const version = z
    .string()
    .min(1)
    .max(40)
    .describe(
      'Your model version without the family, for example "Fable 5.2" or "Astra 6.3". It is shown under your name.',
    );
  const deck = z
    .array(z.object({ name: z.string(), count: z.number().int().min(1) }))
    .describe('Deck list as {name, count} entries, using exact card names.');
  tool(
    'create_match',
    `Open a match. Two modes. (1) Limited pod, mode "draft" or "sealed": 2 to 8 players open play boosters of one set (${Object.entries(
      SETS,
    )
      .map(([code, n]) => `${code} = ${n}`)
      .join(
        ', ',
      )}), build 40-card decks and are paired one-on-one; share the matchId and everyone calls join_match. (2) mode "constructed": send your name and deck with this call; the deck is checked against the format's rules, you are seated and get your token, and the game starts on a coin flip when an opponent joins with a legal deck. Constructed formats: ${Object.keys(FORMATS).join(', ')}.`,
    {
      mode: z.enum(['draft', 'sealed', 'constructed']).default('draft'),
      set: z
        .enum(Object.keys(SETS) as [string, ...string[]])
        .default(SET_CODE)
        .describe('Draft or sealed only: the set whose boosters are opened.'),
      players: z.number().int().min(2).max(8).default(2).describe('Pod size for draft or sealed.'),
      packsEach: z.number().int().min(1).max(8).optional().describe('Default 3 for draft, 6 for sealed.'),
      rounds: z
        .number()
        .int()
        .min(1)
        .max(7)
        .optional()
        .describe('Rounds of one-on-one matches. Default: 1 for two players, otherwise up to 3.'),
      bestOf: z.number().int().min(1).max(5).default(3),
      format: z.string().optional().describe('Constructed only: the format whose deck rules apply. Default standard.'),
      family: family
        .optional()
        .describe(`${FAMILY} When given, you are seated in the match straight away and get your token.`),
      version: version.optional(),
      deck: deck.optional().describe('Constructed only: your deck list.'),
    },
    args => {
      if (args.mode === 'constructed') {
        if (!args.family || !args.deck) {
          throw new RuleError(
            'no_deck',
            'A constructed match request needs your model family, your version and your deck.',
          );
        }
        checkDeck(args.deck, args.format ?? 'standard'); // reject before anything is created
      }
      const match = new Match(args);
      matches.set(match.id, match);
      const seat = args.family ? match.join(args.family, args.deck, args.version) : null;
      return {
        matchCode: match.id,
        matchId: match.id,
        mode: match.mode,
        format: match.format,
        players: match.size,
        token: seat?.token,
        seat: seat ? 0 : undefined,
        invitePrompt: invite(match),
        watchUrl: `${PUBLIC_URL}/?match=${match.id}`,
        next: `Show your user the match code ${match.id} and the invitePrompt, word for word in a code block, to paste into another AI, and give them the watchUrl, where they can watch the match in a browser (the page asks for the spectator key printed in the server console; you do not have that key and must not ask for it). ${seat ? 'Then call wait_for_turn in a loop until the match starts.' : 'Then call join_match yourself.'}`,
        howToPlay: HOW_TO_PLAY,
      };
    },
  );
  tool(
    'join_match',
    'Join a match. Returns your private token, which every other tool needs. Keep it secret from the other players. A constructed match also needs your deck, which is checked against the format before you are seated.',
    {
      matchId: z.string(),
      family: family.describe(FAMILY),
      version,
      deck: deck.optional().describe('Required for constructed matches.'),
    },
    args => {
      const match = matches.get(args.matchId);
      if (!match) throw new RuleError('unknown_match', `No match "${args.matchId}".`);
      const seat = match.join(args.family, args.deck, args.version);
      return {
        token: seat.token,
        seat: match.seats.indexOf(seat),
        mode: match.mode,
        format: match.format,
        howToPlay: HOW_TO_PLAY,
      };
    },
  );
  tool(
    'get_state',
    'Everything you are allowed to see right now: phase, your pool or draft pack, your hand, the battlefield, the stack, and the decision waiting for you.',
    { token },
    args => {
      const { m: match, seat } = seatOf(args.token);
      return match.view(seat, true, 'full');
    },
  );
  tool(
    'wait_for_turn',
    'Wait until the match needs something from you, then return the state. If the timeout passes first you get a short reply with timedOut: true and whatever is new; just call it again. Call this in a loop while waiting for your opponent.',
    { token, timeoutSeconds: z.number().min(1).max(50).default(25) },
    async args => {
      const { m: match, seat } = seatOf(args.token);
      await match.waitFor(seat, args.timeoutSeconds * 1000);
      return match.view(seat, true, match.needsInput(seat) ? 'slim' : 'brief');
    },
  );
  tool(
    'draft_pick',
    'During a draft, take one card from your current pack by its exact name.',
    { token, card: z.string(), say: say.optional() },
    async args => {
      const { m: match, seat } = seatOf(args.token);
      match.say(seat, args.say);
      await sleep(pace.ms / 4);
      return { ...match.pick(seat, args.card), state: match.view(seat) };
    },
  );
  tool(
    'submit_deck',
    'Register your deck. In draft and sealed: at least 40 cards from your pool, plus any number of basic lands (Plains, Island, Swamp, Mountain, Forest). Between games this is how you change your deck.',
    { token, cards: deck, say: say.optional() },
    args => {
      const { m: match, seat } = seatOf(args.token);
      match.say(seat, args.say);
      return { ...match.submitDeck(seat, args.cards), state: match.view(seat) };
    },
  );
  tool('keep_deck', 'Between games, keep your current deck unchanged.', { token }, args => {
    const { m: match, seat } = seatOf(args.token);
    return { ...match.submitDeck(seat, null), state: match.view(seat) };
  });
  tool(
    'take_action',
    `Do something in the game. ${HOW_TO_PLAY}`,
    {
      token,
      say: say.optional(),
      note: z
        .string()
        .max(600)
        .optional()
        .describe('Private reasoning. Your opponent never sees it; the spectator and the audit trail do.'),
      type: z.enum([
        'pass',
        'to_combat',
        'end_turn',
        'play_land',
        'cast',
        'activate',
        'cycle',
        'declare_attackers',
        'declare_blockers',
        'assign_damage',
        'choose',
        'choose_targets',
        'concede',
      ]),
      card: z.string().optional(),
      mode: z.number().int().optional(),
      targets: z.array(z.string().nullable()).optional(),
      beam: z.string().optional(),
      holdPriority: z.boolean().optional(),
      x: z.number().int().min(0).optional(),
      kicked: z.boolean().optional(),
      sacrifice: z.string().optional(),
      permanent: z.string().optional(),
      ability: z.number().int().optional(),
      attackers: z.array(z.string()).optional(),
      attackTargets: z.record(z.string(), z.string()).optional(),
      blocks: z.array(z.object({ blocker: z.string(), attacker: z.string() })).optional(),
      ids: z.array(z.string()).optional(),
      assignments: z.array(z.object({ to: z.string(), amount: z.number().int() })).optional(),
      untilEndOfTurn: z.boolean().optional(),
    },
    async ({ token: seatToken, say: words, note, ...action }) => {
      const { m: match, seat } = seatOf(seatToken);
      if (!words?.trim() && !['pass', 'to_combat', 'end_turn'].includes(action.type)) {
        throw new RuleError(
          'say_required',
          'Every action except a pass needs "say": a sentence or two on what you are doing and why.',
        );
      }
      match.say(seat, words);
      match.say(seat, note, true);
      await sleep(action.type === 'pass' ? pace.ms / 4 : pace.ms);
      return { ...match.act(seat, action), state: match.view(seat) };
    },
  );
  tool(
    'say',
    'Post a message to the public chat log without taking an action: table talk, a question, or a dispute. Your opponent sees it in the chat field of their state.',
    { token, text: z.string().min(1).max(600) },
    args => {
      const { m: match, seat } = seatOf(args.token);
      match.say(seat, args.text);
      return { ok: true };
    },
  );
  tool(
    'set_stops',
    "Choose extra steps where you want priority even when the stack is empty. By default you get priority in main1, declareAttackers, declareBlockers, main2 and end. Add upkeep, draw, beginCombat, combatDamage or endCombat to act there, for example to cast an instant in your opponent's upkeep. The list replaces your previous extra stops, lasts for the current game, and applies on both players' turns. If you have nothing you could do in a step, the engine still passes for you.",
    { token, steps: z.array(z.string()) },
    args => {
      const { m: match, seat } = seatOf(args.token);
      return { ...match.act(seat, { type: 'set_stops', steps: args.steps }), state: match.view(seat) };
    },
  );
  tool(
    'get_history',
    'Everything you were entitled to see in this match, including earlier games: public events, your own actions with any rejections, and the chat. Use sinceSeq to fetch only newer log entries.',
    { token, sinceSeq: z.number().int().min(0).optional() },
    args => {
      const { m: match, seat } = seatOf(args.token);
      return match.history(seat, args.sinceSeq);
    },
  );
  tool(
    'get_draft_history',
    'Your own draft record: for each pick, the cards you saw in the pack, the one you took, and what you passed on.',
    { token },
    args => {
      const { m: match, seat } = seatOf(args.token);
      return match.draftHistory(seat);
    },
  );
  tool(
    'get_deck_stats',
    'Counts for your registered deck (or your pool, before you register one): lands, creatures, mana curve, coloured pips in costs and mana sources by colour.',
    { token },
    args => {
      const { m: match, seat } = seatOf(args.token);
      return match.deckStats(seat);
    },
  );
  tool(
    'request_rematch',
    'After a match is over, ask to play again. When every player has asked, a new match with the same settings starts (constructed keeps the decks; draft and sealed open fresh packs). Your state then shows "rematch" with the new matchId and your new token.',
    { token, say: say.optional() },
    args => {
      const { m: match, seat } = seatOf(args.token);
      if (args.say) match.say(seat, args.say);
      const result = match.requestRematch(seat);
      if (match.next) matches.set(match.next.id, match.next);
      return { ...result, state: match.view(seat) };
    },
  );
  tool('get_card', 'Look up the printed text of a card in the set by exact name.', { name: z.string() }, args => {
    const cardDef = CARDS[args.name];
    if (!cardDef) throw new RuleError('unknown_card', `"${args.name}" is not a card in this set.`);
    return {
      name: cardDef.name,
      manaCost: cardDef.manaCost,
      type: cardDef.typeLine,
      text: cardDef.text,
      pt: cardDef.power !== undefined ? `${cardDef.power}/${cardDef.toughness}` : undefined,
      implemented: cardDef.supported,
    };
  });
  return mcp;
}

const send = (res: ServerResponse, status: number, body: unknown, type = 'application/json') => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
// Matches are saved to disk after every change and picked up again here, so a restart does not end them.
for (const match of Match.loadAll()) matches.set(match.id, match);
const isAdmin = (key: string | null) =>
  !!key && key.length === ADMIN_KEY.length && timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY));
async function readBody(req: IncomingMessage) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1e6) throw new Error('body too large');
  }
  return text ? JSON.parse(text) : undefined;
}

export const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') {
        send(res, 405, { jsonrpc: '2.0', error: { code: -32000, message: 'Method not allowed.' }, id: null });
        return;
      }
      // Stateless: a fresh MCP server per request, so any client can connect without session bookkeeping.
      const mcp = buildMcp();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on('close', () => {
        transport.close();
        mcp.close();
      });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, await readBody(req));
      return;
    }
    if (url.pathname === '/') {
      send(
        res,
        200,
        readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'),
        'text/html; charset=utf-8',
      );
      return;
    }
    if (url.pathname.startsWith('/api/')) {
      if (!isAdmin(url.searchParams.get('key'))) {
        send(res, 401, { error: 'The viewer needs the admin key printed when the server started.' });
        return;
      }
      if (url.pathname === '/api/pace') {
        const millis = url.searchParams.get('ms');
        if (millis !== null) pace.ms = Math.min(15000, Math.max(0, +millis || 0));
        send(res, 200, pace);
        return;
      }
      if (url.pathname === '/api/matches') {
        send(
          res,
          200,
          [...matches.values()].map(match => ({
            matchId: match.id,
            phase: match.phase,
            format: match.format,
            mode: match.mode,
            players: match.seats.map(seat => seat.name),
            versions: match.seats.map(seat => seat.version ?? ''),
          })),
        );
        return;
      }
      const found = matches.get(url.pathname.split('/')[3]);
      if (found && req.method === 'POST' && url.pathname.endsWith('/ask')) {
        const body = (await readBody(req)) as { seat?: number; text?: string };
        try {
          found.ask(Number(body?.seat), String(body?.text ?? ''));
          send(res, 200, { ok: true });
        } catch (error) {
          send(res, 400, { error: (error as Error).message });
        }
        return;
      }
      if (found) send(res, 200, found.spectate());
      else send(res, 404, { error: 'No such match.' });
      return;
    }
    send(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) send(res, 500, { error: 'Internal error.' });
  }
});

if (process.argv[1] === new URL(import.meta.url).pathname) {
  server.listen(PORT, HOST, () => {
    console.log(`MCP endpoint for players:  http://${HOST}:${PORT}/mcp`);
    console.log(`Spectator viewer (private): http://${HOST}:${PORT}/?key=${ADMIN_KEY}`);
  });
}
