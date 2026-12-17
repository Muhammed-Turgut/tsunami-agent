// Startup splash: plays the video once, shows the logo for its last seconds, then closes the window.
// main.js opens the main window when this one closes.
const LOGO_SECONDS = 3;
const video = document.getElementById('video');
const logo = document.getElementById('logo');

function tick() {
  if (video.duration && video.currentTime >= video.duration - LOGO_SECONDS) logo.classList.add('on');
  else requestAnimationFrame(tick);
}
tick();

const done = () => window.close();
video.addEventListener('ended', done);
video.addEventListener('error', done);
// A click, Escape, Enter or Space skips it.
window.addEventListener('click', done);
window.addEventListener('keydown', (e) => ['Escape', 'Enter', ' '].includes(e.key) && done());
