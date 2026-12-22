// Draws the ```mermaid blocks of the guides on the TypeDoc site. GitHub draws them itself; TypeDoc leaves them as text.
// ponytail: mermaid comes from a CDN at a pinned version; copy it into the site if the docs have to work offline.
const draw = () => {
  const blocks = document.querySelectorAll('pre > code.mermaid');
  if (!blocks.length) {
    return;
  }
  import('https://cdn.jsdelivr.net/npm/mermaid@13.0.0/dist/mermaid.esm.min.mjs').then(({ default: mermaid }) => {
    for (const code of blocks) {
      const figure = document.createElement('div');
      figure.className = 'mermaid';
      figure.textContent = code.textContent;
      code.parentElement.replaceWith(figure);
    }
    const dark =
      document.documentElement.dataset.theme === 'dark' ||
      (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    mermaid.initialize({ startOnLoad: false, theme: dark ? 'dark' : 'default' });
    mermaid.run();
  });
};
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', draw);
} else {
  draw();
}
