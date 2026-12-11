// Google refuses sign-in from embedded Chromium ("This browser or app may not be secure").
// Workaround used by other multi-messenger apps: present as Firefox, only on accounts.google.com,
// and drop the Chromium client-hint headers there. Other sites keep the normal Chrome user agent.
// The page itself can still see it runs in Chromium, so google-login-preload.js hides those traces there.
const path = require('path');

const FIREFOX_UA = 'Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0';
const GOOGLE_AUTH_URLS = ['https://accounts.google.com/*'];

function isGoogleAuth(url) {
  try {
    return new URL(url).hostname === 'accounts.google.com';
  } catch {
    return false;
  }
}

function patchSession(ses) {
  try {
    ses.registerPreloadScript({ type: 'frame', id: 'google-login', filePath: path.join(__dirname, 'google-login-preload.js') });
  } catch {} // already registered
  ses.webRequest.onBeforeSendHeaders({ urls: GOOGLE_AUTH_URLS }, (details, callback) => {
    const headers = { ...details.requestHeaders, 'User-Agent': FIREFOX_UA };
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase().startsWith('sec-ch-ua')) delete headers[key];
    }
    callback({ requestHeaders: headers });
  });
}

// navigator.userAgent must match the header, so switch the page's UA before it navigates to/from Google.
function patchContents(wc, defaultUa) {
  const pick = (url) => {
    const ua = isGoogleAuth(url) ? FIREFOX_UA : defaultUa;
    if (wc.getUserAgent() !== ua) wc.setUserAgent(ua);
  };
  wc.on('will-navigate', (_e, url) => pick(url));
  wc.on('will-redirect', (_e, url) => pick(url));
  wc.on('did-start-navigation', (details) => details.isMainFrame && pick(details.url));
}

// Call once before any window is created.
function installGoogleLoginFix(app) {
  const defaultUa = app.userAgentFallback;
  app.on('session-created', patchSession);
  // Our own pages never navigate to Google, so patching every webContents is harmless.
  app.on('web-contents-created', (_e, wc) => patchContents(wc, defaultUa));
}

module.exports = { installGoogleLoginFix, FIREFOX_UA };
