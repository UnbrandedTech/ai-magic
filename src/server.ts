// HTTP server: the MCP endpoint that players use (/mcp) and the spectator viewer (/).
// Players reach the engine only through MCP tools, and every tool answers from Match.view(seat), which holds
// only what that seat may know. The viewer and full audit log sit behind a separate admin key.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { appendFileSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { CARDS } from './cards.ts';
import { ensureData } from './data.ts';
import { RuleError } from './engine.ts';
import { gauntlet } from './gauntlet.ts';
import { checkDeck, FORMATS, fullName, LOG_DIR, Match } from './match.ts';
import { DATA_SETS, SET_CODE, SETS, setsFor, useSets } from './sets.ts';

const PORT = +(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '127.0.0.1';
const ADMIN_KEY = process.env.ADMIN_KEY ?? randomBytes(12).toString('hex');
const PUBLIC_URL =
  process.env.PUBLIC_URL ?? `http://${['127.0.0.1', '0.0.0.0'].includes(HOST) ? 'localhost' : HOST}:${PORT}`;
/**
 * Pause between a player's narration and the engine applying the move, so a human can follow along in the
 * viewer. Spectators change it from the viewer's speed menu; players cannot.
 */
export const pace = { ms: +(process.env.ACTION_DELAY_MS ?? 1500) };
const sleep = (millis: number) =>
  new Promise(resolve => {
    setTimeout(resolve, millis);
  });

export const matches = new Map<string, Match>();
const seatOf = (token: string) => {
  for (const match of matches.values()) {
    const seat = match.seats.findIndex(seated => seated.token === token);
    if (seat >= 0) {
      return { m: match, seat };
    }
  }
  throw new RuleError('unknown_token', 'Unknown player token. Call join_match first and use the token it returns.');
};

// The sentence of the invitation that says how a limited pod gets its decks. Constructed players bring one.
const deckStepOf = (mode: Match['mode']) => {
  if (mode === 'draft') {
    return ' You will draft three packs with draft_pick, then build a deck of at least 40 cards with submit_deck.';
  }
  if (mode === 'sealed') {
    return ' You will build a deck of at least 40 cards from your pool with submit_deck.';
  }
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
Controlling another player: a few cards let you control your opponent for a turn or a combat phase. While you do, their decisions come to you: "game.decision.decidingFor" names the player you are deciding for, the cards and permanents listed are theirs, and you see their hand. You answer with take_action as usual and it is carried out as them, with their mana. While your opponent controls you, you have no decisions to make and wait_for_turn keeps waiting.
"say" is public and your opponent reads it. "note" is private reasoning that only the spectator sees. A chat entry whose "from" is "From Spectator" is a question from the person watching: answer it in your next "note", then keep playing as you were.
The engine does not check a move for you in advance: an illegal play is rejected and counted against you, and a call made at the wrong moment is counted separately as a protocol error.
How a limited pod runs: join_match -> (draft_pick until the draft ends: three packs, passed left, then right, then left) -> submit_deck -> then loop: wait_for_turn, read game.decision, take_action.
How a constructed match runs: create_match or join_match with your deck -> then the same loop. A coin flip decides who plays first.
Always read whatToDo in the state; it says what the match needs from you next.
game.decision.answerWith tells you which action type is expected, and lists the legal cards, abilities, modes and target candidates.
Action types for take_action:
- pass: pass priority. Set untilEndOfTurn=true to keep passing for the rest of the turn unless your opponent does something.
- play_land: card = id of a land in your hand.
- cast: card = id of a card in your hand; mode = index when the spell has modes; targets = one id per target, in order (use null to skip an optional target). Mana is paid automatically from your untapped sources, after any mana already in your pool; mana that may be spent only on some spells is used only for those. To choose which sources pay, send mana = a list of the ids of the permanents you tap (or sacrifice) for mana and "pool:<index>" for mana already in your pool, counting from 0 in the order of your manaPool; the engine then pays with those alone, and refuses if they cannot pay. This matters when a card cares what mana was spent, such as mana from a Treasure or mana produced by a particular land. A mana ability with a cost of its own, such as {1} or 1 life, is used and paid for in the same way. An entry with a "spend" field belongs to a card that asks which colours of mana were spent to cast it: send spend = a list of colour letters (W, U, B, R, G, C) that the mana you spend must include, for example ["U", "U"], and the engine pays accordingly. To use "beam me up", cast a card id from your graveyard and set beam to the id of a creature you control. A spell with {X} in its cost needs x = the value you choose, and so does an entry with an "x" field whose X is only in its additional cost (such as paying X life). A spell with kicker can be cast with kicked = true to pay the kicker as well. When a cost has you sacrifice a permanent, set sacrifice to its id; an entry marked sacrificeMany lets you sacrifice any number of the permanents in sacrificeOptions, and you set sacrifice to the list of their ids. An entry with an "alt" field can be cast for the alternative cost that field describes by sending alt = true, and one marked altOnly can only be paid for that way at the moment; an entry with "altOptions" has more than one alternative cost (its own, and those your permanents offer, such as "pay {0} rather than pay the mana cost"), and you send alt = one of those numbers. An alternative cost without {X} in it makes X 0. An entry with "casualty" may be cast with casualty = the id of a creature from casualtyOptions, which you sacrifice as you cast it, and one with "conspire" with conspire = the ids of two creatures from conspireOptions, which you tap as you cast it (not ones you tap for mana); either way the spell is then copied and you choose the copy's targets. A spell with improvise or delve can also be paid for by tapping untapped artifacts you control or exiling cards from your graveyard, each paying {1} of generic mana; automatic payment uses them only once your mana falls short, and with "mana" you name an artifact by its id and a graveyard card as "graveyard:<card id>". A card in exile or on top of your library that a permission covers can be cast face down with disguise when its entry has face = "Face-Down Creature", as from your hand. A cost that is not mana and needs a choice from you, such as discarding a card, is asked as a "choose" decision right after you cast, and the spell goes on the stack once you answer. Target slots with the same "distinct" number are one instance of the word "target": no id may fill two of them, though one id may fill a slot of each of two numbers (an artifact creature can be one of "two target creatures" and one of "two target artifacts"). A mode marked slotsFromX takes as many targets as the X you choose: decide x first, then send that many ids for its leading distinct slots (the view lists the most slots any X could use, and with an "up to X" mode you may leave some of them null). A mode marked divideX divides the X you choose among its targets. A mode with a "total" divides that amount among its targets: send divide = one whole number per target slot, at least 1 for each target you chose and 0 for a slot you skipped, adding up to the total (with a single target you may leave divide out). Some cards let you cast or play a card from your graveyard, from exile or from the top of your library: those cards are listed with a "from" field, and you cast them by card id in the same way. A card that may be cast in two such ways (its own flashback, and flashback an effect gave it) is listed once for each, with "permit" and "permitTerms": send that permit number with the cast to choose the way. A card in your hand that something lets you cast on other terms, such as without paying its mana cost, is listed once without "permit" for casting it the ordinary way and once with "permit" for each of those terms; leave "permit" out to pay its cost. A spell cast without paying its mana cost has X = 0, and still costs any increases and additional costs that apply to it. An entry with a "castAs" field may be cast that way only as the face or half it names, which happens by itself: do not send "face" for it. When an effect copies a spell of yours, you are asked for the copy's targets and may send the same ones or new ones. A card with two faces or halves (an adventurer card, a modal double-faced card, a split card or a Room) is listed once for each way you may cast it from your hand: an entry with a "face" field casts that face or half, and you send the same face with the cast; an entry without one casts the card itself. A split card or a Room is always cast as one of its halves. A resolved Adventure is exiled, and its card is then listed with from = "exile" for you to cast (or play, if it is a land) later; if the Adventure is countered or loses its targets the card goes to the graveyard instead. In a limited match the pool cards you left out of your deck are your sideboard, shown to you as "sideboard"; a card that refers to cards you own "outside the game" means those.
- activate: permanent = id, ability = index, plus mode and targets as for cast, and mana as for cast to choose the sources that pay its mana cost. An ability listed with an "x" field has {X} in its cost: send x = the value you choose, and each {X} costs that much generic mana; when the X is in a cost that is not mana (such as exiling artifacts with total mana value X), that cost must add up to exactly the x you send. The cost of an ability can depend on its targets, so an ability is listed when some choice of target makes it affordable. A card in your hand, graveyard or exile that has an ability usable from there is activated the same way, with permanent = the card id. Equip and Station are abilities; Station's target is the creature you tap. A planeswalker's loyalty abilities are abilities too: activating one adds or removes the loyalty counters shown in its cost, you may activate only one loyalty ability of each planeswalker each turn and only when you could cast a sorcery, and an ability that costs −X needs x. A planeswalker is put into the graveyard when it has no loyalty counters; damage dealt to it removes that many. A creature marked prepared has one more ability in its list, which casts a copy of its prepared spell for that spell's mana cost and unprepares the creature. A Room you control lists one "Unlock" ability for each locked door: it costs that door's mana cost, can be activated only when you could cast a sorcery, and unlocks the door at once without using the stack; a Room has the abilities of its unlocked doors only, and one put onto the battlefield without being cast has both doors locked. A Class lists the ability that gains its next level, also at sorcery speed. A Case becomes solved at your end step if its condition holds. A permanent showing another face than its card's front (a transformed permanent, a Room's unlocked doors, a Class's level, a solved Case) says which in "face". A card with flashback in your graveyard is listed with a "from" field and is cast by card id like any other; it is exiled afterwards.
- cycle: card = id of a card with cycling in your hand.
- foretell: card = id of a card with foretell in your hand, from the "foretell" list, any time you have priority during your own turn. You pay {2} and exile it face down; on a later turn it is listed with from = "exile" and is cast by card id for its foretell cost ("castFor").
- plot: card = id of a card in the "plot" list, as a sorcery. You pay its plot cost and exile it from your hand (or from the top of your library, for an entry with from = "library"); on a later turn it is listed with from = "exile" and plotted = true, and you cast it as a sorcery without paying its mana cost.
- ninjutsu: card = id of a card with ninjutsu in your hand, attacker = id of one of your unblocked attacking creatures, from the "ninjutsu" list once blockers are declared. You pay the cost and return that creature to your hand, and when the ability resolves the card enters tapped and attacking whatever that creature was attacking.
- declare_attackers: attackers = list of your creature ids (empty to skip combat). Creatures listed in mustAttack have to be among them. Each attacker attacks your opponent unless attackTargets maps its id to the id of a planeswalker your opponent controls, for example attackTargets = {"p12": "p30"}. cannotAttack, when present, lists for a creature the player ("P0" or "P1") or planeswalker ids it may not attack, and attackCosts gives the generic mana you pay for a creature to attack; it is paid automatically when you declare it, and the declaration is refused if you cannot pay.
- declare_blockers: blocks = list of {blocker, attacker} (empty to block nothing). An attacker listed in mustBlock has to be blocked by a creature that is able to. mustBlockWith, when present, maps a creature of yours that must block this combat if able to the attacker it must block, or to "any" when it may block any attacker; it has to block that way unless doing so would break a rule of blocking (a creature that can't block alone needs another blocker beside it). blockLimits, when present, gives for an attacker the least and most creatures that may block it, and blockCosts gives for an attacker the generic mana each listed blocker costs to block it, paid automatically when you declare the block.
- assign_damage: assignments = list of {to, amount}, when your attacker has two or more blockers. You divide its damage among them as you like; with trample, "player" may take what is left once every blocker has lethal damage.
- choose: ids = the option ids you pick, when a decision lists options (mulligan, discard, surveil, search, sacrifice, ordering your triggers, the legend rule, paying for ward). When an effect puts an Aura onto the battlefield without casting it or saying what it is attached to, this decision asks you which permanent it enchants, and an Aura with nothing it could enchant stays where it was.
- choose_targets: mode and targets for a triggered ability of yours, and divide when the mode has a total. When an effect lets you cast a spell as it resolves, this decision lists the spell's choices as a cast entry does (modes, and "x", "kicker", "sacrifice" and "sacrificeOptions" when it has them): send mode and targets, and x, kicked and sacrifice as you would with cast; its cost is paid automatically, and a cost that is not mana is asked next. Send "cancel": true instead to stop casting that spell, as when no choice you could make is legal; the effect then carries on as if you had declined to cast it. A mode with a "check" field states a rule that all of its targets together must follow, such as "from a single graveyard"; a choice that breaks it is refused. A trigger whose number of targets depends on what triggered it lists that many slots. The same decision asks for the targets of a copy of a spell or ability (send the same ones or new ones) and for a new target when an effect changes the target of a spell or ability: then it lists only the other legal targets for that one slot, and an illegal answer or none leaves the target as it was.
- name_card: name = a card name, when an effect has you choose one. Any card's name is accepted, spelled as printed (letter case does not matter), as long as it fits the prompt; "examples" lists names that fit among the cards you can see, but you are not limited to them.
- concede.
Narrate before you act: every take_action except pass, to_combat and end_turn needs "say", one or two sentences in your own words describing what you are doing and why, for example "I'll tap two Plains and cast Command Decision, choosing to draw a card." Your opponent and the spectators read this chat, so do not reveal hidden information you want to keep. Use the say tool for anything else you want to tell your opponent.
Each player's "maxHandSize" is the most cards they may keep in hand at their cleanup step ("none" when they have no maximum hand size). Each player's "poison" is their number of poison counters, and a player with ten or more loses the game. A card in exile marked faceDown was exiled face down: you are shown it only if you may look at it, and otherwise it is listed as a "face-down card". A face-down permanent you may look at (one you control, for a start) names the card it is in "faceDownCard". Players are P0 and P1 when a target can be a player. Illegal actions are rejected, leave the game unchanged, and are counted against you in the audit log.`;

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
    async args => {
      // Only now are the cards read and compiled: the one set of a draft, or all of Standard for constructed.
      await useSets(setsFor(args.mode, args.set));
      // A constructed match opened with a family needs that player's deck. One opened with neither leaves both
      // seats free, for an organiser who starts two players (a deck test) and does not play.
      if (args.mode === 'constructed' && (args.family || args.deck)) {
        if (!args.family || !args.deck) {
          throw new RuleError(
            'no_deck',
            'A constructed match request needs your model family, your version and your deck, or none of them to leave both seats open.',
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
        next: `Show your user the match code ${match.id} and the invitePrompt, word for word in a code block, to paste into another AI, and give them the watchUrl, where they can watch the match in a browser (the page asks for the spectator key printed in the server console; you do not have that key and must not ask for it). ${seat ? 'Then call wait_for_turn in a loop until the match starts.' : 'Both seats are open: call join_match yourself, or have the two players who will play it join.'}`,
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
      if (!match) {
        throw new RuleError('unknown_match', `No match "${args.matchId}".`);
      }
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
        'foretell',
        'ninjutsu',
        'plot',
        'declare_attackers',
        'declare_blockers',
        'assign_damage',
        'choose',
        'choose_targets',
        'name_card',
        'concede',
      ]),
      card: z.string().optional(),
      mode: z.number().int().optional(),
      targets: z.array(z.string().nullable()).optional(),
      beam: z.string().optional(),
      face: z.string().optional(),
      holdPriority: z.boolean().optional(),
      x: z.number().int().min(0).optional(),
      kicked: z.boolean().optional(),
      sacrifice: z.union([z.string(), z.array(z.string())]).optional(),
      alt: z.union([z.boolean(), z.number().int().min(0)]).optional(),
      casualty: z.string().optional(),
      conspire: z.array(z.string()).optional(),
      spend: z.array(z.string()).optional(),
      mana: z.array(z.string()).optional(),
      permit: z.number().int().min(0).optional(),
      attacker: z.string().optional(),
      divide: z.array(z.number().int().min(0)).optional(),
      permanent: z.string().optional(),
      ability: z.number().int().optional(),
      attackers: z.array(z.string()).optional(),
      attackTargets: z.record(z.string(), z.string()).optional(),
      blocks: z.array(z.object({ blocker: z.string(), attacker: z.string() })).optional(),
      ids: z.array(z.string()).optional(),
      assignments: z.array(z.object({ to: z.string(), amount: z.number().int() })).optional(),
      untilEndOfTurn: z.boolean().optional(),
      name: z.string().optional(),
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
      if (args.say) {
        match.say(seat, args.say);
      }
      const result = match.requestRematch(seat);
      if (match.next) {
        matches.set(match.next.id, match.next);
      }
      return { ...result, state: match.view(seat) };
    },
  );
  tool(
    'get_gauntlet',
    'The gauntlet: popular Standard decks kept for testing a deck against. Each has an id, a name, its list, and whether this engine can play it; a deck it cannot play lists the cards it is missing.',
    {},
    async () => {
      await useSets(setsFor('constructed'));
      return gauntlet().map(entry => {
        const missing = entry.deck.filter(card => !CARDS[fullName(card.name)]?.supported).map(card => card.name);
        return { ...entry, playable: !missing.length, ...(missing.length && { missing }) };
      });
    },
  );
  tool(
    'check_deck',
    'Check a deck list against a constructed format without opening a match. Returns the card count, or the reason the deck is refused.',
    { deck, format: z.string().default('standard') },
    async args => {
      await useSets(setsFor('constructed'));
      return { ok: true, cards: checkDeck(args.deck, args.format).length, format: args.format };
    },
  );
  tool(
    'get_match_report',
    "A summary of a match's finished games from public events only: who played first, who won, the number of turns, mulligans and the cards each player cast.",
    { matchId: z.string() },
    args => {
      const match = matches.get(args.matchId);
      if (!match) {
        throw new RuleError('unknown_match', `No match "${args.matchId}".`);
      }
      return match.report();
    },
  );
  tool('get_card', 'Look up the printed text of a card in the set by exact name.', { name: z.string() }, args => {
    const cardDef = CARDS[args.name];
    if (!cardDef) {
      throw new RuleError('unknown_card', `"${args.name}" is not a card in the sets in play.`);
    }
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
for (const match of await Match.loadAll()) {
  matches.set(match.id, match);
}
// Sets are read and compiled when a match first needs them, but the download behind that can take minutes, so it
// is done now, in the background, and no player has to wait for it.
(async () => {
  for (const code of DATA_SETS) {
    await ensureData(code);
  }
})().catch(error => console.error('Could not download card data:', (error as Error).message));
const isAdmin = (key: string | null) =>
  !!key && key.length === ADMIN_KEY.length && timingSafeEqual(Buffer.from(key), Buffer.from(ADMIN_KEY));
async function readBody(req: IncomingMessage) {
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 1e6) {
      throw new Error('body too large');
    }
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
        if (millis !== null) {
          pace.ms = Math.min(15000, Math.max(0, +millis || 0));
        }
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
      if (found) {
        send(res, 200, found.spectate());
      } else {
        send(res, 404, { error: 'No such match.' });
      }
      return;
    }
    send(res, 404, { error: 'Not found.' });
  } catch (error) {
    console.error(error);
    if (!res.headersSent) {
      send(res, 500, { error: 'Internal error.' });
    }
  }
});

if (process.argv[1] === new URL(import.meta.url).pathname) {
  server.listen(PORT, HOST, () => {
    console.log(`MCP endpoint for players:  http://${HOST}:${PORT}/mcp`);
    console.log(`Spectator viewer (private): http://${HOST}:${PORT}/?key=${ADMIN_KEY}`);
  });
}
