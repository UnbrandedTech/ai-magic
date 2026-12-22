// Teamwork N: as the spell is cast its controller may also tap untapped creatures they control whose total power
// is N or more. The promise rides on the engine's kicker, so a cast with "kicked" used teamwork. The creatures are
// named in the action's "teamwork" list; without one the engine picks the strongest creatures that reach N.
import { type CardDef, def } from '../cards.ts';
import type { Mechanic } from '../engine/mechanics.ts';
import { type Card, err, type Perm } from '../engine/types.ts';

const PREFIX = 'teamwork:';
export const teamworkOf = (cardDef: CardDef) => {
  const found = cardDef.flags?.find(flag => flag.startsWith(PREFIX));
  return found ? +found.slice(PREFIX.length) : undefined;
};
/**
 * Marks a card as having teamwork N.
 */
export const withTeamwork = (cardDef: CardDef, need: number) => {
  cardDef.kicker = { text: `teamwork ${need}: tap untapped creatures you control with total power ${need} or more` };
  cardDef.flags = [...(cardDef.flags ?? []), PREFIX + need];
};

const helpers = (game: any, playerIndex: number): Perm[] =>
  game.battlefield.filter(
    (permanent: Perm) => permanent.ctrl === playerIndex && !permanent.tapped && game.isCreature(permanent),
  );
const total = (game: any, team: Perm[]) => team.reduce((sum, permanent) => sum + game.power(permanent), 0);
// The default team: creatures that make no mana first, and the strongest of those first, until the power is enough.
const pickTeam = (game: any, playerIndex: number, need: number): Perm[] => {
  const team: Perm[] = [];
  const ranked = helpers(game, playerIndex)
    .filter(permanent => game.power(permanent) > 0)
    .sort(
      (left, right) =>
        game.defOf(left).mana.length - game.defOf(right).mana.length || game.power(right) - game.power(left),
    );
  for (const permanent of ranked) {
    if (total(game, team) >= need) {
      break;
    }
    team.push(permanent);
  }
  return team;
};

export const teamwork: Mechanic = {
  name: 'teamwork',
  uses: cardDef => teamworkOf(cardDef) !== undefined,

  route(game, playerIndex, action) {
    if (!action.kicked) {
      return undefined;
    }
    const player = game.players[playerIndex];
    const permit = game
      .permits(playerIndex)
      .find((each: any) => each.c.id === action.card || each.c.name === action.card);
    const card: Card | undefined =
      permit?.c ?? player.hand.find((entry: Card) => entry.id === action.card || entry.name === action.card);
    const need = card && teamworkOf(def(card.name));
    if (!card || need === undefined) {
      return undefined;
    }
    // ponytail: teamwork is offered from the hand and for a plain "you may play this card" permission. A permission
    // with terms of its own (flashback, a free cast, a changed cost) is cast without teamwork; carry those terms
    // through CastRoute if a card ever combines the two.
    if (permit && Object.keys(permit).some(key => !['c', 'zone', 'by', 'until', 'spellOnly'].includes(key))) {
      throw err('bad_action', `${card.name} cannot be cast with teamwork from there.`);
    }
    const ids: string[] | undefined = Array.isArray(action.teamwork) ? action.teamwork : undefined;
    const team: Perm[] = ids ? ids.map(id => game.perm(id)) : pickTeam(game, playerIndex, need);
    return {
      card,
      zone: permit?.zone ?? player.hand,
      cost: def(card.name).cost,
      exclude: team.filter(Boolean).map(permanent => permanent.id),
      exileAfter: false,
      note: ' using teamwork',
      check() {
        if (
          new Set(team).size !== team.length ||
          team.some(permanent => !helpers(game, playerIndex).includes(permanent))
        ) {
          throw err('bad_action', 'Teamwork needs "teamwork" set to different untapped creatures you control.');
        }
        if (total(game, team) < need) {
          throw err('cannot_pay', `Teamwork ${need} needs creatures with total power ${need} or more to tap.`);
        }
      },
      pay() {
        for (const permanent of team) {
          game.tap(permanent);
          game.emit('teamworkTap', { perm: permanent, player: playerIndex });
        }
      },
    };
  },

  // Says on each cast option how teamwork is paid, and withdraws the offer when no team is strong enough.
  legal(game, playerIndex, out) {
    for (const option of out.cast) {
      const need = teamworkOf(def(option.name));
      if (need === undefined || !option.kicker) {
        continue;
      }
      const team = helpers(game, playerIndex);
      if (
        total(
          game,
          team.filter(permanent => game.power(permanent) > 0),
        ) < need ||
        option.from
      ) {
        delete option.kicker;
      } else {
        option.teamwork = 'with "kicked", send "teamwork" with the ids of the creatures you tap, or leave it out';
        option.teamworkOptions = team.map(permanent => permanent.id);
      }
    }
  },
};
