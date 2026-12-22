// `npm run coverage` prints how much of each set the compiler understands. Add -v for the cards it does not.
import { CARDS, coverage, REGEX_FORM, SET_NAMES, TREE_FORM, TREE_GAPS, tally } from './cards.ts';
import { SETS, useSets } from './sets.ts';

await useSets();
const all = Object.values(CARDS);
for (const text of Object.keys(SETS)) {
  for (const rarity of ['common', 'uncommon', 'rare', 'mythic']) {
    const of = all.filter(cardDef => cardDef.rarity === rarity && cardDef.set === text);
    console.log(`${text} ${rarity}: ${of.filter(cardDef => cardDef.supported).length}/${of.length} supported`);
  }
}
// The rest of Standard, one line per set that is not complete enough to draft yet.
const rest = Object.keys(SET_NAMES).filter(text => !SETS[text] && coverage(text).of >= 20);
for (const text of rest.sort(
  (first, second) => coverage(second).ok / coverage(second).of - coverage(first).ok / coverage(first).of,
)) {
  const covered = coverage(text);
  console.log(
    `${text} ${SET_NAMES[text]}: ${covered.ok}/${covered.of} supported (${Math.round((100 * covered.ok) / covered.of)}%)`,
  );
}
const std = all.filter(cardDef => cardDef.legal?.standard === 'legal' && !cardDef.basic);
console.log(`Standard as a whole: ${std.filter(cardDef => cardDef.supported).length}/${std.length} supported`);
if (process.argv.includes('-v')) {
  for (const cardDef of all.filter(spellDef => !spellDef.supported)) {
    console.log(`  ${cardDef.rarity[0]} ${cardDef.name}: ${cardDef.unsupported}`);
  }
}
// How many cards take their abilities from the parse tree, and whether the regex compiler agrees with it.
const tree = Object.keys(TREE_FORM);
const differ = tree.filter(n => TREE_FORM[n] !== REGEX_FORM[n]);
console.log(`abilities from the parse tree: ${tree.length} cards, ${differ.length} where the regex compiler disagrees`);
if (process.argv.includes('-v')) {
  for (const n of differ) {
    console.log(`  DIFFERENT ${n}\n    regex ${REGEX_FORM[n]}\n    tree  ${TREE_FORM[n]}`);
  }
  const lacks = tally(Object.values(TREE_GAPS).flatMap(group => group.map(gap => gap.replace(/ ".*/, ''))));
  const top = Object.entries(lacks).sort((left, right) => right[1] - left[1]);
  console.log(
    `  ${Object.keys(TREE_GAPS).length} cards stay on regex or hand-written code; the translator lacks: ${top.map(([k, n]) => `${k} ${n}`).join(', ')}`,
  );
}
