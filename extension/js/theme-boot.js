/* Tab Out — theme-boot.js
   Runs in <head> before first paint: applies the last chosen theme from a
   synchronous localStorage mirror, so dark mode doesn't flash white. */
try {
  const theme = localStorage.getItem('tabout-theme');
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme;
} catch {}
