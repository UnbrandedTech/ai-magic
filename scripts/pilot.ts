// The model pilots of the deck tester: what a question about one decision holds, how it is put to a model, and
// what the answer cost.
const JEV = 'jev-1.16.0';
/** Dollars for a million of Jev's input tokens. Its output is free. The rate is half until the end of 2026 (UTC). */
export const jevPrice = (now = Date.now()) => (now < Date.UTC(2027, 0, 1) ? 0.021 : 0.042);
const INSTRUCTIONS =
  'The `state` is a game of Magic: The Gathering as the player `you` sees it, with the rules text of the cards in ' +
  '`cards` and the question the game is asking in `decision`. You are that player and you want to win the game. ' +
  'Which of these plays is the best one to make right now?';

/** The play a pilot chose, as its place in the list, with the input tokens and the dollars the question cost. */
export interface Answer {
  picked: number;
  tokens: number;
  cost: number;
}

/** A copy without the entries that say nothing: false, null, an empty list and an empty object. */
const bare = (object: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(object).filter(
      ([, value]) => value !== false && value !== null && !(typeof value === 'object' && !Object.keys(value).length),
    ),
  );

/**
 * A player's view cut down to what a choice among `options` needs, because a model is paid for every token it reads.
 * Nothing is added to the view. The rules text is kept for the cards the choice can turn on: the ones in the
 * player's hand, on the battlefield, on the stack and in the decision. A graveyard is a list of names.
 *
 * This was measured on 187 saved questions that Jev answered in full and in this form. The trimmed question has 37%
 * fewer tokens. Jev picked a different play for about 9 in 100 of them, against about 4 in 100 when the full
 * question is only asked again, and the full question rated the trimmed pick one point of probability below its
 * own on average, so the plays that change are near ties. The decision is passed on whole, because the same
 * measure was two to three times as large when it was cut down to its prompt.
 */
export function slim(view: any, cards: Record<string, any>, options: string[]) {
  const names = (list: any[] = []) => list.map(card => card.name);
  const players = view.players.map(({ name, violations, maxHandSize, remainingLibrary, stops, ...player }: any) =>
    bare({ ...player, hand: names(player.hand), graveyard: names(player.graveyard), exile: names(player.exile) }),
  );
  // A permanent's type is given only where it differs from its card, as it does for a token.
  const battlefield = view.battlefield.map(({ isCreature, ...permanent }: any) =>
    bare({
      ...permanent,
      type: cards[permanent.name]?.type === permanent.type ? null : permanent.type,
      damage: permanent.damage || null,
    }),
  );
  const shown = JSON.stringify([players[view.you].hand, battlefield, view.stack, view.decision, options]);
  const text = Object.fromEntries(
    Object.entries(cards).filter(([name]) => shown.includes(JSON.stringify(name).slice(1, -1))),
  );
  return { ...view, players, battlefield, cards: text };
}

/** Sends a question, and sends it again after a wait when the service is busy or failing. */
async function post(url: string, key: string | undefined, body: unknown): Promise<any> {
  for (let attempt = 0; ; attempt += 1) {
    const reply = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (reply.ok) {
      return reply.json();
    }
    if (attempt >= 4 || (reply.status !== 429 && reply.status < 500)) {
      throw new Error(
        `The model refused the question with status ${reply.status}: ${(await reply.text()).slice(0, 300)}`,
      );
    }
    await new Promise(resolve => {
      setTimeout(resolve, 1000 * (Number(reply.headers.get('retry-after')) || 2 ** attempt));
    });
  }
}

/**
 * Asks a pilot which of the plays is the best one. The pilot is "jev" (TypeSafe's Jev, with TYPESAFE_API_KEY) or
 * the id of a chat model at PILOT_URL, which is OpenRouter unless it is set, with PILOT_KEY. `effort` is how much
 * that chat model thinks before it answers. It is left to the model when none is given, because a service refuses
 * the setting for a model that does not think.
 */
export async function ask(pilot: string, state: unknown, options: string[], effort?: string): Promise<Answer> {
  const letters = options.map((_, index) => String.fromCharCode(65 + index));
  const criteria = Object.fromEntries(options.map((text, index) => [letters[index], text]));
  if (pilot === 'jev') {
    const answer = await post('https://api.typesafe.ai/v1/systemone', process.env.TYPESAFE_API_KEY, {
      model: JEV,
      state,
      questions: { play: { type: 'choice', instructions: INSTRUCTIONS, criteria } },
    });
    const tokens = answer.usage.input_tokens;
    return {
      picked: Math.max(0, letters.indexOf(answer.answers.play.choice)),
      tokens,
      cost: (tokens / 1e6) * jevPrice(),
    };
  }
  const answer = await post(
    `${process.env.PILOT_URL ?? 'https://openrouter.ai/api/v1'}/chat/completions`,
    process.env.PILOT_KEY,
    {
      model: pilot,
      messages: [
        { role: 'system', content: `${INSTRUCTIONS} Answer with the letter of that play.` },
        { role: 'user', content: JSON.stringify({ state, plays: criteria }) },
      ],
      response_format: {
        type: 'json_schema',
        json_schema: {
          name: 'play',
          strict: true,
          schema: {
            type: 'object',
            properties: { choice: { type: 'string', enum: letters } },
            required: ['choice'],
            additionalProperties: false,
          },
        },
      },
      ...(effort ? { reasoning: { effort } } : {}),
      // Thinking is paid for as output, so a question that runs away is cut off here.
      max_tokens: 4000,
    },
  );
  // A model that does not keep to the format may still name a letter, and one that names none takes the first play.
  const text: string = answer.choices?.[0]?.message?.content ?? '';
  const choice = /"choice"\s*:\s*"([A-Z])"/.exec(text) ?? /\b([A-Z])\b/.exec(text);
  // ponytail: the cost is the one the service reports, which OpenRouter does in `usage.cost`. A service that leaves
  // it out counts as free, which is right for a model on your own computer. Add its prices here for one that is not.
  return {
    picked: Math.max(0, letters.indexOf(choice?.[1] ?? '')),
    tokens: answer.usage?.prompt_tokens ?? 0,
    cost: answer.usage?.cost ?? 0,
  };
}
