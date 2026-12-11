// Session preload for the site views (see google-login.js). It runs in every frame, but only acts on
// accounts.google.com: there the page claims to be Firefox (user agent), so the Chromium-only traces
// Google's sign-in page checks are removed to match. Every other site is left untouched.
const { contextBridge } = require('electron');

if (location.hostname === 'accounts.google.com') {
  try {
    contextBridge.executeInMainWorld({
      func: () => {
        const hide = (obj, key, value) => {
          try {
            Object.defineProperty(obj, key, { get: () => value, configurable: true });
          } catch {}
        };
        hide(Navigator.prototype, 'userAgentData', undefined); // Firefox has no User-Agent Client Hints
        hide(Navigator.prototype, 'vendor', ''); // Firefox: '', Chromium: 'Google Inc.'
        try {
          delete window.chrome;
        } catch {}
      },
    });
  } catch {}
}
