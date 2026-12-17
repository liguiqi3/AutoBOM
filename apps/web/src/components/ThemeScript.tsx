export const ThemeScript = () => (
  <script
    dangerouslySetInnerHTML={{
      __html: `
(() => {
  try {
    const stored = window.localStorage.getItem('autobom-theme');
    const preferred = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.dataset.theme = stored || preferred;
  } catch {
    document.documentElement.dataset.theme = 'light';
  }
})();
`,
    }}
  />
)
