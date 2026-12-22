// Airbnb's rules (through eslint-config-airbnb-extended, the flat-config port) with typescript-eslint.
// Biome stays the formatter, so every layout rule (the @stylistic ones) is switched off here.
import { configs, plugins } from 'eslint-config-airbnb-extended';

const layoutOff = Object.fromEntries(
  Object.keys(plugins.stylistic.plugins['@stylistic'].rules).map(rule => [`@stylistic/${rule}`, 'off']),
);

export default [
  { ignores: ['node_modules/**', 'data/**', 'logs/**', 'eslint.config.js'] },
  plugins.stylistic,
  plugins.importX,
  plugins.node,
  plugins.typescriptEslint,
  ...configs.base.recommended,
  ...configs.node.recommended,
  ...configs.base.typescript,
  {
    rules: {
      ...layoutOff,
      // The sources are run by Node directly, which needs the .ts extension on every import.
      'import-x/extensions': ['error', 'ignorePackages', { ts: 'always' }],
      // Deliberate departures from Airbnb, each for a reason that holds across this codebase:
      // for...of is the clearest loop for rules code that returns, continues or awaits part-way through.
      'no-restricted-syntax': [
        'error',
        'ForInStatement',
        'LabeledStatement',
        'WithStatement',
        // Every branch of an if is a block on lines of its own, which is easier to read than a statement after the
        // condition. Biome lays the block out.
        { selector: 'IfStatement > :not(BlockStatement).consequent', message: 'Put the branch of an if in braces.' },
        {
          selector: 'IfStatement > :not(BlockStatement, IfStatement).alternate',
          message: 'Put the else branch of an if in braces.',
        },
      ],
      'no-continue': 'off',
      // The Scryfall download is sequential on purpose, because the service is rate limited.
      'no-await-in-loop': 'off',
      // The server and the command-line scripts report through the console.
      'no-console': 'off',
      // Start-up and the scripts read and write files synchronously; nothing else is running then.
      'n/no-sync': 'off',
      // Several modules export one named thing among helpers, and named exports keep imports greppable.
      'import-x/prefer-default-export': 'off',
      // Engine methods are split across a class chain, and some do not need `this`.
      'class-methods-use-this': 'off',
      // The engine's whole job is to change the game objects it is handed, so changing a parameter's properties is
      // allowed. Pointing a parameter at something else is still an error.
      'no-param-reassign': ['error', { props: false }],
      // Names must say what they hold. Loop counters and coordinates are the usual exceptions.
      'id-length': ['error', { min: 3, properties: 'never', exceptions: ['i', 'j', 'k', 'n', 'x', 'id', 'on', 'to', 'of', 'ok', 'fs', 'z', '_', 'me', 'fn'] }],
    },
  },
];
