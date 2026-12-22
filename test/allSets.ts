// The tests look cards up across every set, so they load all of them first. Import this before anything else.
// SETS=blb,otj loads only those plugins and what they require, for working on one set while others are mid-edit.
import { useSets } from '../src/sets.ts';

await useSets(process.env.SETS?.split(','));
