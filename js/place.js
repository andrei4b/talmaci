/* place.js — where you were, kept across a restart of the app.
 *
 * What is kept: which list was showing (the group's or Personal), the
 * dictionary last open, the Bible's chapter and how far down it, and the
 * song open in the Text tab with its scroll. Not what is typed in a
 * search: a filter left on by a past session looks like missing songs.
 *
 * Per device and per account, in localStorage: a phone and a computer are
 * rarely in the same place. Written as things change rather than on the
 * way out, since a phone drops an app in the background without a word.
 * Signing out forgets it (see Auth.signOut).
 *
 * Restored by _restorePlace in app.js. */
(function () {
const PREFIX = 'talmaci.place:';
// Scrolling changes the place many times a second; it is written this often.
const WRITE_EVERY_MS = 300;
// A song is gone back to only this soon after the app was last used. Later
// than that it is a new start, from the list.
const SONG_FOR_MS = 12 * 60 * 60 * 1000;

let _pending = null;   // { uid, patch } not written yet
let _timer = null;
// The account that just signed out. The page it leaves behind still counts
// as its own until the reload, and would write its place again on the way.
let _forgotten = null;

function _uid() {
  const user = window.Auth.currentUser();
  return user ? user.uid : null;
}

function _read(uid) {
  try {
    const p = JSON.parse(localStorage.getItem(PREFIX + uid) || 'null');
    return p && typeof p === 'object' ? p : {};
  } catch (_) { return {}; }
}

// What is stored is read again first, so that two windows of the app each
// write over only what they changed.
function _write(uid, patch) {
  try {
    localStorage.setItem(PREFIX + uid, JSON.stringify({ ..._read(uid), ...patch, at: Date.now() }));
  } catch (_) { /* no storage (private browsing etc.): no memory, no harm */ }
}

function _flush() {
  clearTimeout(_timer);
  _timer = null;
  const p = _pending;
  _pending = null;
  if (p) _write(p.uid, p.patch);
}

function get() {
  _flush();
  _forgotten = null;   // asked for on the way in, by whoever signs in next
  const uid = _uid();
  return uid ? _read(uid) : {};
}

function set(patch) {
  const uid = _uid();
  if (!uid || uid === _forgotten) return;
  if (_pending && _pending.uid !== uid) _flush();
  _pending = { uid, patch: { ...(_pending && _pending.patch), ...patch } };
  if (!_timer) _timer = setTimeout(_flush, WRITE_EVERY_MS);
}

function forget(uid) {
  _forgotten = uid;
  clearTimeout(_timer);
  _timer = null;
  _pending = null;
  try { localStorage.removeItem(PREFIX + uid); } catch (_) {}
}

// The song in a stored place, { id, top }, if it was left lately enough.
function recentSong(place) {
  const s = place.song;
  return s && typeof s.id === 'string' && s.id && Date.now() - place.at < SONG_FOR_MS ? s : null;
}

// Leaving the app is the last moment it was in use, which is what
// recentSong counts from, so that is written even with nothing changed.
function _leaving() {
  set({});
  _flush();
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') _leaving(); });
window.addEventListener('pagehide', _leaving);

window.Place = { get, set, forget, recentSong };

})();
