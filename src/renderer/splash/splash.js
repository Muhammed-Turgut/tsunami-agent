// Startup splash: shows the logo on the app's background color, then closes the window.
// main.js opens the main window when this one closes.
const SPLASH_MS = 3000;

const done = () => window.close();
setTimeout(done, SPLASH_MS);
// A click, Escape, Enter or Space skips it.
window.addEventListener('click', done);
window.addEventListener('keydown', (e) => ['Escape', 'Enter', ' '].includes(e.key) && done());
