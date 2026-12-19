// What the rules tests do not cover, and why. Every three-digit rule in the Comprehensive Rules is either
// exercised by a test in rules.test.ts or listed here; the accounting test fails if one is in neither place.

// Rules that say what a word means or how a card is laid out. They give the engine nothing to decide.
export const DEFINITIONS = [
  '101',
  '102',
  '105',
  '108',
  '109',
  '110',
  '112',
  '113',
  '200',
  '201',
  '202',
  '203',
  '204',
  '206',
  '207',
  '208',
  '213',
  '300',
  '403',
  '501',
  '512',
  '600',
  '609',
  '610',
  '700',
];

// Rules that do apply to the games this engine runs, where the engine simplifies or stops short.
export const GAPS: Record<string, string> = {
  '106':
    'There is no mana pool. The engine pays costs for the player from untapped sources, so a player cannot float mana or choose which land to tap.',
  '607': 'Linked abilities are not modelled; no supported card needs them.',
  '613':
    'There is no layer system. Power, toughness and keywords are summed in one pass, which is right for the supported cards and wrong for effects that depend on layer order.',
  '614':
    'Only two replacement effects exist: entering tapped and stun counters. There is no general replacement framework.',
  '615': 'Damage prevention is not implemented.',
  '616': 'With no general replacement or prevention effects there is nothing to order.',
  '707': 'Copying spells and permanents is not implemented.',
  '715': 'The set has ten Sagas and none of them is supported, so chapter abilities and lore counters are untested.',
  '733':
    'The engine applies its own shortcuts (automatic passing when a player has no legal action, and default priority stops) instead of letting players propose them.',
};

// Individual rules inside tested sections that the engine is known to get differently from the book.
export const KNOWN_DEVIATIONS: Record<string, string> = {
  '702.19b':
    'A trampler with exactly one blocker assigns exactly lethal damage to it and the rest to the player; it cannot choose to put more on the blocker.',
};

// Rules about things that cannot come up: card types the Star Trek set does not have, multiplayer, and casual variants.
const out = (reason: string, ...rules: string[]) => Object.fromEntries(rules.map(rule => [rule, reason]));
export const OUT_OF_SCOPE: Record<string, string> = {
  ...out(
    'The set has no cards of this type or frame.',
    '114',
    '123',
    '209',
    '210',
    '211',
    '212',
    '306',
    '308',
    '309',
    '310',
    '311',
    '312',
    '313',
    '314',
    '315',
    '606',
    '708',
    '709',
    '710',
    '711',
    '712',
    '713',
    '714',
    '716',
    '717',
    '718',
    '719',
    '720',
    '721',
    '723',
  ),
  ...out(
    'No supported card uses this mechanic.',
    '612',
    '705',
    '706',
    '724',
    '725',
    '726',
    '727',
    '728',
    '729',
    '730',
    '731',
    '732',
  ),
  ...out('Ante and the command zone are not used in two-player limited or constructed play.', '407', '408'),
  ...out(
    'Multiplayer rules; every game here has two players.',
    '800',
    '801',
    '802',
    '803',
    '804',
    '805',
    '806',
    '807',
    '808',
    '809',
    '810',
    '811',
  ),
  ...out(
    'Casual variants. Commander is the only one that was asked about, and it is not implemented.',
    '900',
    '901',
    '902',
    '903',
    '904',
    '905',
  ),
};
