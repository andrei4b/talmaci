/* update.js — moving to a new release without closing the app.
 *
 * An app left open in the background keeps the release it was started
 * with: coming back to it does not load the page again, and the browser
 * looks for a new service-worker.js only on loading a page (and about once
 * a day). So on coming back to the foreground, and every two minutes
 * while the app is on screen, the worker is fetched again here. A deploy
 * bumps its CACHE_NAME, so a new release's worker installs, storing the
 * new page and every file it loads, and takes over (it skips waiting and
 * claims the page — see service-worker.js).
 *
 * The page is then told by the bar at the top, and moves only when its
 * Actualizează is tapped, never on its own: something may be half-written.
 * Except right at the start, while nothing has been touched yet: a start
 * on a slow connection opens the stored page, of the last release, and
 * finds the new one moments later. Then it moves by itself, once, and
 * js/place.js brings back the same place.
 * By then the whole release is stored, so the reload is quick, and even
 * on a stalled network the page it falls back to is the new one.
 *
 * Whether the worker in control is newer is asked of the worker itself,
 * not taken from its taking over: a page loaded off the network after a
 * deploy is already the new release while the worker is still the last
 * one, and the new worker taking over afterwards brings it nothing. The
 * same check runs from the account menu, on demand. */
(function () {
const { el } = window.Utils;
const sw = 'serviceWorker' in navigator ? navigator.serviceWorker : null;

// The release this page is running, read off the ?v= of this script — the
// number bumped with every deploy (see index.html). Shown in the account
// menu, so a phone still running an older release can be told.
const release = (() => {
  const s = document.currentScript;
  const m = s && s.src.match(/[?&]v=(\d+)/);
  return m ? m[1] : '';
})();

// While the app is on screen it asks again this often, so a release that
// lands while someone is looking at the app is offered without leaving it.
const CHECK_EVERY_MS = 2 * 60 * 1000;
// How long after the start the page may still move on its own.
const QUIET_FOR_MS = 10 * 1000;
// The release last moved to that way, so that a page that comes back the
// same is not loaded over and over: the second time, the bar.
const QUIET_KEY = 'talmaci.quietUpdate';
// Whether the page has been used since it opened. One opened by a tapped
// notification counts as used: its observations would not open again.
let _touched = /\/notes\//.test(location.hash);
['pointerdown', 'touchstart', 'wheel', 'keydown', 'input', 'popstate', 'hashchange'].forEach(type =>
  window.addEventListener(type, () => { _touched = true; }, { capture: true, passive: true }));
// The check under way, which another asking joins rather than repeats.
let _checking = null;
// The newer release the worker holds, once one is known.
let _newer = 0;
let _bar = null;

// The release a worker holds, or 0 when it does not say (a worker of
// release 149 or earlier, which was never asked).
function _workerRelease(worker) {
  if (!worker) return Promise.resolve(0);
  return new Promise(resolve => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(0), 3000);
    channel.port1.onmessage = (e) => { clearTimeout(timer); resolve(Number(e.data && e.data.release) || 0); };
    worker.postMessage({ type: 'talmaci-release' }, [channel.port2]);
  });
}

async function _compare(worker) {
  const r = await _workerRelease(worker);
  if (release && r > Number(release)) { _newer = r; if (!_moveQuietly()) _showBar(); }
  return _newer;
}

// Until the worker is in use or has failed to install.
function _settled(worker) {
  return new Promise(resolve => {
    const done = () => { if (worker.state === 'activated' || worker.state === 'redundant') resolve(); };
    worker.addEventListener('statechange', done);
    done();
  });
}

/* Fetches the worker again and waits for a new one to install, then
 * compares. onDownloading is called if there is one, as installing
 * downloads the whole release. Rejects when the worker cannot be fetched
 * (no connection). Resolves with the newer release, or 0. */
function check(onDownloading) {
  if (_newer) return Promise.resolve(_newer);
  if (!_checking) _checking = _check(onDownloading).finally(() => { _checking = null; });
  return _checking;
}

async function _check(onDownloading) {
  const reg = sw && await sw.getRegistration();
  if (!reg) return 0;
  await reg.update();
  const w = reg.installing || reg.waiting;
  if (w) {
    if (onDownloading) onDownloading();
    await _settled(w);
  }
  return _compare(reg.active);
}

function apply() { location.reload(); }

let _moving = false;
function _moveQuietly() {
  if (_moving) return true;
  if (_touched || performance.now() > QUIET_FOR_MS) return false;
  try {
    if (Number(sessionStorage.getItem(QUIET_KEY)) >= _newer) return false;
    sessionStorage.setItem(QUIET_KEY, String(_newer));
  } catch (_) { return false; }
  _moving = true;
  apply();
  return true;
}

function newer() { return _newer; }

function _showBar() {
  if (_bar) return;
  _bar = el('div', { class: 'update-bar', role: 'status' }, [
    el('span', { class: 'update-bar__text' }, ['Versiune nouă disponibilă']),
    el('button', { class: 'update-bar__btn', onclick: apply }, ['Actualizează'])
  ]);
  document.body.appendChild(_bar);
  // #app moves down by the bar's height rather than being covered by it.
  document.documentElement.style.setProperty('--update-bar-h', _bar.offsetHeight + 'px');
  document.body.classList.add('has-update-bar');
}

if (sw) {
  sw.addEventListener('controllerchange', () => { _compare(sw.controller); });
  // The worker may be the newer one already, installed while the app was
  // closed.
  _compare(sw.controller);
  // On coming back, on the connection coming back, and every so often
  // while on screen. Asking costs one small request, so there is no gap
  // between them: a check that ran just before a deploy finished must not
  // keep the next one from finding it.
  const autoCheck = () => {
    if (document.visibilityState !== 'visible' || _newer) return;
    check().catch(() => {});
  };
  document.addEventListener('visibilitychange', autoCheck);
  window.addEventListener('online', autoCheck);
  setInterval(autoCheck, CHECK_EVERY_MS);
}

window.Update = { release, check, newer, apply };

})();
