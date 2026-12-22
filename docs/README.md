# Documentation

The documentation has two parts.

- **Guides** tell you how to do a task and how the system works. They are the Markdown files in this folder.
- **Reference** lists each function and each type with its description. TypeDoc makes it from the comments in the code.

## Where to start

| You want to | Read |
| --- | --- |
| Run a match between two agents | The [README](https://github.com/UnbrandedTech/ai-magic#readme) of the repository |
| Add a card or a set of your own | [How to build a card](building-cards.md) |
| Change the engine or write a mechanic | [How the engine works](how-it-works.md) |
| Find a function and its arguments | The reference |

## Guides

| Guide | Contents |
| --- | --- |
| [How to build a card](building-cards.md) | A procedure with an example that the test suite runs, then tables of the helpers. |
| [How the engine works](how-it-works.md) | The parts of the system, the life of one action, and where to find things. |

## Reference

The reference has one page for each topic.

| Pages | Contents |
| --- | --- |
| `sets/shared/...` | The shared helpers that a set file uses to finish a card, one page for each topic. |
| `cards` | The card definition, the hooks, and the compiler. |
| `engine` | The `Game` class: all that the engine can do, with the functions of each layer. |
| `engine/...` | The layers of the engine, the types, and the extension points for mechanics. |
| `sets` | The set plugins and how the engine loads them. |

The `Docs` workflow publishes the guides and the reference at <https://unbrandedtech.github.io/ai-magic/>.

To make the same pages on your computer, do these steps:

1. Run `npm run docs`.
2. Open `site/index.html` in a browser.
