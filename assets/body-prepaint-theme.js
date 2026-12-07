/**
 * @param {Document} document Shell document with its body mounted.
 * @param {'dark'|'light'} theme Resolved theme.
 * @returns {void} Applies the same theme to all shell selectors before paint.
 */
function applyResolvedShellTheme(document, theme) {
    const root = document.documentElement;
    const body = document.body;
    root.classList.toggle('dark', theme === 'dark');
    root.classList.toggle('light', theme === 'light');
    root.dataset.theme = theme;
    body.dataset.theme = theme;
    body.dataset.opsTheme = theme;
    body.dataset.opsThemeMode = theme;
    body.style.colorScheme = theme;
}

function applyRememberedThemeToBody() {
  let theme = 'dark';
  try {
    if (localStorage.getItem('gnc_last_theme_v1') === 'light') theme = 'light';
  } catch (error) {
    if (error.name !== 'SecurityError') throw error;
  }
  applyResolvedShellTheme(document, theme);
  document.documentElement.dataset.opsPrepaintTheme = theme;
}

applyRememberedThemeToBody();
