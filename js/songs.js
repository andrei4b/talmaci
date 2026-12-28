/* songs.js — main page: the song list (search, add, navigate to detail). */
(function () {
const { $, el, toast, debounce, openSheet, closeSheet, closeSheetThen, icons, normalizeUrl, isShared, isOriginal, orderVersions,
        songStatus, statusLabel, songWorkers, isOffline, isNetworkError, failText, offlineNotice } = window.Utils;

const CHEVRON_DOWN_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`;
// A drawn plus rather than the "+" character — text glyphs sit off-center
// in a circular button depending on the font's own metrics (see icons in
// utils.js for the same reasoning); an SVG centers exactly regardless.
const PLUS_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`;

let _songs = [];
// Fetched once and kept — a tab switch or a "back" from a song re-renders
// this list without hitting Firestore again, matching how Rime/Biblie
// already only load their own data once. Mutations the user makes
// elsewhere (song-detail.js) update _songs directly through noteCreated/
// noteUpdated/noteDeleted below, rather than this ever needing to refetch
// to stay correct.
let _loaded = false;
let _listScrollTop = 0;
let _query = '';
// Which list is showing: the group's shared songs, or this user's own
// personal ones. Kept across restarts (see place.js), unlike _query: the
// button at the top always names the list, where a filter left on would
// only look like missing songs.
let _scope = 'group';
// Fetched once per session and cached — every visit after the first shows
// the real name immediately instead of a placeholder.
let _groupName = '';
let _scopeBtnEl = null;
// Song id -> its versions, for the compositions: having no original, they
// are previewed by the text of a version (see _snippet).
let _versionsOf = new Map();
// Those told by the song page since the list was last read. They are its
// own, kept current as they are written in, so what was read in the
// meantime does not take their place.
let _toldVersions = new Set();
let _listWrap = null;
// uid -> short name of everyone in the group, for who is working on what.
// Loaded once, with the list's first load, so it first draws with names.
let _memberNames = null;
// Bumped by reset(). A fetch that was already in flight for the previous
// account must not write its result into the next account's list.
let _gen = 0;
// Whether the list is unloaded because the last attempt found no connection.
let _offline = false;
// Whether the list showing came from the device's copy, offline. It is
// read again from the server as soon as the connection is back.
let _fromDevice = false;
window.addEventListener('online', () => {
  if (!_loaded || !_fromDevice) return;
  if (_listWrap && _listWrap.isConnected) _loadSongs(true);
  else _loaded = false;   // the next visit to the list reads it
});

async function render(root) {
  root.innerHTML = '';
  root.appendChild(el('div', { class: 'topbar' }, [
    el('h1', { class: 'topbar__title' }, ['Tălmaci']),
    _renderScopeButton(),
    el('button', { class: 'btn btn--icon', 'aria-label': 'Cont', html: icons.kebab, onclick: () => window.App.openAccountMenu() })
  ]));

  _listWrap = el('div', { class: 'song-list-wrap' });
  _listWrap.addEventListener('scroll', () => { _listScrollTop = _listWrap.scrollTop; });
  root.appendChild(el('div', { class: 'search-bar' }, [
    el('input', {
      type: 'search',
      placeholder: 'Caută o melodie…',
      class: 'search-bar__input',
      value: _query,
      oninput: debounce((e) => { _query = e.target.value; _renderList(_listWrap); }, 150)
    })
  ]));
  root.appendChild(_listWrap);

  root.appendChild(el('button', {
    class: 'fab',
    'aria-label': 'Adaugă o melodie',
    html: PLUS_ICON,
    onclick: () => _openAddSong()
  }));

  if (_loaded) {
    // Not got on the first load (offline): asked again, painted on arrival.
    if (!_groupName) _loadGroupName().then(_repaintScopeButton);
    // A tab switch or a "back" from a song, not a first visit — redraw
    // from the cache instead of hitting Firestore again, and land back
    // where the list was scrolled to instead of resetting to the top.
    _renderList(_listWrap);
    _listWrap.scrollTop = _listScrollTop;
    _checkUnread();
  } else {
    await _loadSongs();
  }
}

function _renderScopeButton() {
  // Before the first load is in, the group's name is not known: the button
  // keeps its place but shows nothing, rather than "Grup" turning into the
  // name a second later.
  const pending = !_loaded && !_offline && _scope === 'group' && !_groupName;
  _scopeBtnEl = el('button', { class: 'scope-btn' + (pending ? ' scope-btn--pending' : ''), onclick: _openScopeSheet }, [
    el('span', { class: 'scope-btn__label' }, [_scope === 'personal' ? 'Personal' : (_groupName || 'Grup')]),
    el('span', { html: CHEVRON_DOWN_ICON, 'aria-hidden': 'true' })
  ]);
  return _scopeBtnEl;
}

async function _loadGroupName() {
  const gen = _gen;
  let name;
  try {
    const group = await window.Db.getGroup(window.Auth.currentGroupId());
    name = (group && group.name) || 'Grup';
  } catch (_) {
    // Not kept: offline, the next visit to the list asks again.
    return;
  }
  if (gen !== _gen) return;
  _groupName = name;
}

function _repaintScopeButton() {
  if (_scopeBtnEl && _scopeBtnEl.isConnected) _scopeBtnEl.replaceWith(_renderScopeButton());
}

function _openScopeSheet() {
  const overlay = el('div', { class: 'sheet-overlay', onclick: (e) => { if (e.target === overlay) closeSheet(overlay); } });
  const pick = (value) => {
    closeSheet(overlay);
    if (_scope === value) return;
    _scope = value;
    window.Place.set({ scope: value });
    _scopeBtnEl.replaceWith(_renderScopeButton());
    _renderList(_listWrap);
  };
  overlay.appendChild(el('div', { class: 'sheet' }, [
    el('h2', { class: 'sheet__title' }, ['Alege lista']),
    el('button', { class: 'btn btn--wide' + (_scope === 'group' ? ' btn--primary' : ''), onclick: () => pick('group') }, [_groupName || 'Grup']),
    el('button', { class: 'btn btn--wide' + (_scope === 'personal' ? ' btn--primary' : ''), onclick: () => pick('personal') }, ['Personal'])
  ]));
  openSheet(overlay);
}

// `quiet` keeps the list on screen while it is read again, rather than a
// spinner in its place — for an update nobody asked for.
async function _loadSongs(quiet) {
  if (!_listWrap) return false;
  if (!quiet) {
    _listWrap.innerHTML = '';
    _listWrap.appendChild(el('div', { class: 'loading-state' }, [
      el('div', { class: 'spinner' }),
      'Se încarcă…'
    ]));
  }
  const gen = _gen;
  const offline = isOffline();
  // The group's name and the members' names are read alongside the songs
  // and the list is drawn once all are in, so nothing on it changes after.
  const extras = Promise.all([
    _groupName ? null : _loadGroupName(),
    _loadMemberNames()
  ]);
  try {
    const songs = await window.Db.listSongs(window.Auth.currentGroupId(), window.Auth.currentUser().uid);
    _toldVersions = new Set();
    await Promise.all([extras, _storedPreviews(songs, gen)]);
    if (gen !== _gen) return false;
    _songs = songs;
    _loaded = true;
    _offline = false;
    _fromDevice = offline;
    if (!offline) _keepAllOnDevice(songs, gen);
  } catch (err) {
    await extras;
    if (gen !== _gen) return false;
    if (_loaded) {
      // A refresh that failed: the list already there stays.
      if (!quiet) toast(failText('Nu am putut reîmprospăta', err), { kind: 'error' });
      _renderList(_listWrap);
      return false;
    }
    // Left unloaded — a later tab switch retries the fetch instead of
    // settling permanently on an empty list until someone thinks to use
    // "Reîmprospătează".
    _songs = [];
    _offline = isNetworkError(err);
    if (!_offline) toast('Nu am putut încărca melodiile: ' + err.message, { kind: 'error' });
  }
  const top = _listScrollTop;
  _repaintScopeButton();
  _renderList(_listWrap);
  if (quiet) _listWrap.scrollTop = top;
  if (_loaded) _checkUnread();
  return _loaded;
}

/* Every song's versions, read once per session in the background so that
 * all of them, not only those opened, are in the device's copy and open
 * offline (see auth.js). One read per version, a few at a time, once the
 * app has settled; a refresh reads only songs not read yet. Notes are left
 * to be read when a song is opened.
 *
 * The compositions come first and are read every time, on a refresh and
 * with nothing kept on the device too: the list previews their text. */
let _kept = new Set();   // song ids whose versions this session has read
async function _keepAllOnDevice(songs, gen) {
  const persistent = await window.Auth.persistence();
  const queue = [
    ...songs.filter(isOriginal),
    ...songs.filter(s => persistent && !isOriginal(s) && !_kept.has(s.id))
  ];
  queue.forEach(s => _kept.add(s.id));
  if (!queue.length) return;
  await new Promise(r => window.requestIdleCallback ? requestIdleCallback(r, { timeout: 5000 }) : setTimeout(r, 2000));
  const next = async () => {
    while (queue.length && gen === _gen) {
      const song = queue.shift();
      if (isOffline()) { _kept.delete(song.id); continue; }
      try {
        const versions = await window.Db.listVersions(song.id);
        if (gen === _gen && isOriginal(song)) _previewFrom(song.id, versions);
      } catch (_) { _kept.delete(song.id); }
    }
  };
  await Promise.all([next(), next(), next()]);
}

// The compositions' versions as the device has them, so the list is drawn
// with their previews already in. Not waited on for long: any that miss it
// come with _keepAllOnDevice.
const STORED_WAIT_MS = 500;
function _storedPreviews(songs, gen) {
  const read = Promise.all(songs.filter(isOriginal).map(async (song) => {
    try {
      const versions = await window.Db.listStoredVersions(song.id);
      if (gen === _gen && versions.length && !_versionsOf.has(song.id)) _previewFrom(song.id, versions);
    } catch (_) { /* nothing stored */ }
  }));
  return Promise.race([read, new Promise(r => setTimeout(r, STORED_WAIT_MS))]);
}

// Takes in a composition's versions, and its preview on the list if shown.
function _previewFrom(songId, versions) {
  if (_toldVersions.has(songId)) return;
  _versionsOf.set(songId, versions);
  const song = _songs.find(s => s.id === songId);
  const link = song && _listWrap && [..._listWrap.querySelectorAll('.song-list__link')].find(a => a.dataset.song === songId);
  if (link) link.querySelector('.song-list__snippet').textContent = _snippet(song);
}

// Called by the song page each time it draws the text: the versions
// themselves, not a copy, so what is written in them next is there too.
function noteVersions(songId, versions) {
  _versionsOf.set(songId, versions);
  _toldVersions.add(songId);
}

/* How a song begins: the original of a translation; of a composition, the
 * version it opens on, or while that one is empty, the last one with any
 * text. Ends in "…" where there is more of it. */
const SNIPPET_LENGTH = 80;
function _snippet(song) {
  let verses = song.originalVerses;
  if (isOriginal(song)) {
    const versions = orderVersions(song, _versionsOf.get(song.id) || []);
    const written = (v) => !!v && window.Verses.hasLyrics(window.Verses.read(v.verses));
    const opens = window.SongDetail.versionToOpen(song.id, versions);
    const shown = written(opens) ? opens : versions.filter(written).pop();
    verses = shown ? shown.verses : [];
  }
  const text = window.Sections.strip(window.Verses.toText(window.Verses.read(verses)));
  return text.length > SNIPPET_LENGTH ? text.slice(0, SNIPPET_LENGTH).trimEnd() + '…' : text;
}

// Re-fetches from Firestore — there are no live listeners for another
// group member's changes, so this (and the account menu's
// "Reîmprospătează") is the only way to pick those up now that a plain
// tab switch no longer does.
async function refresh() {
  if (await _loadSongs()) toast('Actualizat.');
}

function _renderList(listWrap) {
  listWrap.innerHTML = '';
  // Not loaded for want of a connection: that is the answer for either
  // list and any search, not "no songs".
  if (!_loaded && _offline) {
    listWrap.appendChild(offlineNotice({
      text: 'Lista de melodii nu a fost încărcată încă pe acest dispozitiv.',
      hint: 'Se încarcă o dată cu internet; după aceea se deschide și fără. Rimele și Biblia merg oricând.',
      retry: () => _loadSongs()
    }));
    return;
  }
  const myUid = window.Auth.currentUser().uid;
  // Firestore's own rules already keep another member's personal songs out
  // of what _loadSongs fetches at all — the createdBy check here is just
  // this list being explicit about what "personal" means, not a second
  // enforcement layer.
  const scoped = _songs.filter(s => _scope === 'personal'
    ? (!isShared(s) && s.createdBy === myUid)
    : isShared(s));

  const q = _query.trim().toLowerCase();
  const filtered = scoped.filter(s => !q || (s.title || '').toLowerCase().includes(q));

  if (!filtered.length) {
    let msg;
    if (!scoped.length) {
      msg = _scope === 'personal'
        ? 'Nu ai nicio melodie personală. Apasă „+” pentru a începe.'
        : 'Nu a fost adăugată încă nicio melodie în grup. Apasă „+” pentru a începe.';
    } else {
      msg = 'Nicio melodie găsită.';
    }
    listWrap.appendChild(el('div', { class: 'empty-state' }, [msg]));
    return;
  }

  const ul = el('ul', { class: 'song-list' });
  filtered.forEach(song => {
    ul.appendChild(el('li', { class: 'song-list__item' }, [
      el('a', {
        href: `#/song/${song.id}`,
        class: 'song-list__link' + (isShared(song) && _unread.has(song.id) ? ' song-list__link--unread' : ''),
        'data-song': song.id
      }, [
        el('span', { class: 'song-list__title' }, [song.title || 'Fără titlu']),
        el('span', { class: 'song-list__snippet' }, [_snippet(song)]),
        _renderSongMeta(song)
      ])
    ]));
  });
  listWrap.appendChild(ul);
  // Not got with the first load (offline): asked again, redrawn on arrival.
  if (_scope !== 'personal' && !_memberNames) {
    _loadMemberNames().then(() => {
      if (_memberNames && _listWrap && _listWrap.isConnected) _renderList(_listWrap);
    });
  }
}

/* Under a song: where it stands and who is on it. A draft says nothing —
 * it is where every song starts, and a list full of "Ciornă" would bury
 * the two that mean something. Nothing at all when neither applies.
 * Not who on a personal song: that can only be you. */
function _renderSongMeta(song) {
  const status = songStatus(song);
  const workers = _scope === 'personal' ? [] : songWorkers(song);
  if (status === 'draft' && !workers.length) return null;
  const meta = el('span', { class: 'song-list__meta' });
  if (status !== 'draft') {
    meta.appendChild(el('span', { class: 'status-chip status-chip--' + status }, [statusLabel(status)]));
  }
  if (workers.length) {
    // A count only when the members could not be read (offline).
    const names = _memberNames
      ? workers.map(uid => _memberNames.get(uid) || 'Cineva').join(', ')
      : workers.length + (workers.length === 1 ? ' persoană' : ' persoane');
    meta.appendChild(el('span', { class: 'song-list__workers' }, ['Lucrează: ' + names]));
  }
  return meta;
}

// Never throws; on a failed read the names stay unknown, to be asked again.
async function _loadMemberNames() {
  if (_memberNames) return;
  const gen = _gen;
  const members = await window.Auth.groupMembers();
  if (gen !== _gen || _memberNames || !members.length) return;
  _memberNames = new Map(members.map(m => [m.uid, window.Auth.shortName(m)]));
}

// Called from song-detail.js after it changes a song directly, so the
// cached list here stays correct without needing a refetch — the whole
// point of caching is that "back to the list" no longer hits Firestore,
// so it has to learn about edits some other way.
function noteUpdated(songId, patch) {
  const song = _songs.find(s => s.id === songId);
  if (song) Object.assign(song, patch);
}

function noteDeleted(songId) {
  _songs = _songs.filter(s => s.id !== songId);
  _versionsOf.delete(songId);
}

function _openAddSong() {
  const overlay = el('div', { class: 'sheet-overlay', onclick: (e) => { if (e.target === overlay) closeSheet(overlay); } });
  // Not autofocused. The first thing to decide here is the type, and
  // focusing the title raises the keyboard over the choice on a phone.
  const titleInput = el('input', { class: 'field__input', type: 'text', placeholder: 'Titlul melodiei' });
  // A translation's original, pasted whole, the way lyrics come from the
  // web: split into its verses at the blank lines between them, a
  // "[Chorus]" line over one becoming its mark (see Verses.fromText).
  // Optional — it can as well be written verse by verse on the Text tab,
  // where the song opens straight after.
  const originalInput = el('textarea', {
    class: 'field__input field__input--textarea',
    rows: 5,
    placeholder: 'Lipește versurile. Un rând gol între strofe le desparte.'
  });
  const originalField = el('label', { class: 'field' }, [
    el('span', { class: 'field__label' }, ['Textul original (opțional)']), originalInput
  ]);
  const demoInput = el('input', { class: 'field__input', type: 'url', placeholder: 'https://…', autocapitalize: 'off', autocomplete: 'off' });

  let kind = 'translation';
  const kindRow = el('div', { class: 'pill-row' });
  const paintKind = () => {
    kindRow.innerHTML = '';
    [['translation', 'Traducere'], ['original', 'Compoziție']].forEach(([value, label]) => {
      kindRow.appendChild(el('button', {
        class: 'seg' + (kind === value ? ' seg--active' : ''),
        onclick: () => { kind = value; paintKind(); }
      }, [label]));
    });
    // A composition has no original.
    originalField.hidden = kind !== 'translation';
  };
  paintKind();

  // Defaults to whichever list is currently open — most of the time,
  // adding a song while looking at Personal means you want another
  // personal one — but it's a real choice, not inferred silently: it's
  // shown and can be flipped right here either way.
  let visibility = _scope === 'personal' ? 'personal' : 'group';
  const visRow = el('div', { class: 'pill-row' });
  const paintVis = () => {
    visRow.innerHTML = '';
    [['group', _groupName || 'Grup'], ['personal', 'Personal']].forEach(([value, label]) => {
      visRow.appendChild(el('button', {
        class: 'seg' + (visibility === value ? ' seg--active' : ''),
        onclick: () => { visibility = value; paintVis(); }
      }, [label]));
    });
  };
  paintVis();

  // Whether you are working on it — who adds a song is usually who starts
  // it, so yes unless said otherwise. The same list the song's Stare sheet
  // keeps, so it shows under the title from the start.
  let working = true;
  const workRow = el('div', { class: 'pill-row' });
  const paintWork = () => {
    workRow.innerHTML = '';
    [[true, 'Da'], [false, 'Nu']].forEach(([value, label]) => {
      workRow.appendChild(el('button', {
        class: 'seg' + (working === value ? ' seg--active' : ''),
        onclick: () => { working = value; paintWork(); }
      }, [label]));
    });
  };
  paintWork();

  const sheet = el('div', { class: 'sheet' }, [
    el('h2', { class: 'sheet__title' }, ['Melodie nouă']),
    el('div', { class: 'field' }, [el('span', { class: 'field__label' }, ['Tip']), kindRow]),
    el('div', { class: 'field' }, [el('span', { class: 'field__label' }, ['Vizibilitate']), visRow]),
    el('div', { class: 'field' }, [el('span', { class: 'field__label' }, ['Lucrezi la ea?']), workRow]),
    el('label', { class: 'field' }, [el('span', { class: 'field__label' }, ['Titlu']), titleInput]),
    originalField,
    el('label', { class: 'field' }, [el('span', { class: 'field__label' }, ['Link demo (opțional)']), demoInput]),
    el('div', { class: 'sheet__actions' }, [
      el('button', { class: 'btn', onclick: () => closeSheet(overlay) }, ['Anulează']),
      el('button', {
        class: 'btn btn--primary',
        onclick: async () => {
          const title = titleInput.value.trim();
          if (!title) { toast('Introdu un titlu.', { kind: 'error' }); return; }
          const demoUrl = normalizeUrl(demoInput.value);
          if (demoUrl === null) { toast('Linkul demo nu este valid.', { kind: 'error' }); return; }
          const originalVerses = kind === 'translation' ? window.Verses.fromText(originalInput.value) : [];
          try {
            const now = Date.now();
            const shared = visibility !== 'personal';
            const groupId = window.Auth.currentGroupId();
            const createdBy = window.Auth.currentUser().uid;
            const workers = working ? [createdBy] : [];
            const id = await window.Db.addSong({ title, kind, originalVerses, shared, demoUrl, workers, groupId, createdBy });
            // The cache won't otherwise learn about this until a manual
            // refresh — there's no fetch to pick it up on the way back
            // from the song this opens next.
            _songs.push({ id, title, kind, originalVerses, shared, demoUrl, workers, groupId, createdBy, createdAt: now, updatedAt: now });
            window.Activity.log({ id, title, shared }, 'song_created');
            closeSheetThen(overlay, () => {
              // Once the song's route has been taken, so the offer's sheet
              // comes after it in history rather than in its way.
              if (working && shared) window.addEventListener('hashchange', () => setTimeout(() => window.Push.offer()), { once: true });
              location.hash = `#/song/${id}`;
            });
          } catch (err) {
            toast(failText('Nu am putut salva melodia', err), { kind: 'error' });
          }
        }
      }, ['Salvează'])
    ])
  ]);
  overlay.appendChild(sheet);
  openSheet(overlay);
}

// Everything above is per-account, and the page is no longer reloaded
// between accounts, so signing in as someone else has to start from nothing
// instead of inheriting the previous account's list, scope and group name.
/* ---- the dots on songs with observations you have not read ----
 *
 * Someone else's, left since you last read them — what puts the dot on a
 * version's observations button (see _noteUnread in song-detail.js). Found
 * from the group's activity log rather than from the observations
 * themselves, which would be a read of every version of every song: its
 * entries for observations of the last UNREAD_DAYS, read once and then
 * only those added since, each held against when you last read that
 * song's — and the observation itself looked up, to be sure it is still
 * there. One older than that shows its dot only inside its song.
 *
 * A song with a dot is checked again every time the list is shown, as it
 * may have been read on another device. Meanwhile the song on screen
 * says itself whether it still has any (see notesUnread). */
const UNREAD_DAYS = 60;
// Entries are read again from a little before the last read, for one
// whose writer's clock runs behind this one's.
const CLOCK_SLACK_MS = 10 * 60 * 1000;
let _noteEntries = new Map();   // entry id -> entry, for others' observations
let _entriesAskedAt = 0;        // when they were last read, by this clock
let _unread = new Set();        // song ids
// songId -> when the open song last said whether it has any: a check that
// began before that knows less, and leaves the song as it said.
let _toldAt = new Map();
let _checking = false;
let _checkAgain = false;

async function _checkUnread() {
  if (_checking) { _checkAgain = true; return; }
  if (isOffline() || !_loaded) return;
  _checking = true;
  const gen = _gen;
  try {
    await _readUnread(gen);
  } catch (_) { /* the dots stay as they were, to be checked again */ }
  if (gen !== _gen) return;
  _checking = false;
  if (_checkAgain) { _checkAgain = false; _checkUnread(); }
}

async function _readUnread(gen) {
  const me = window.Auth.currentUser().uid;
  const started = Date.now();
  const since = _entriesAskedAt ? _entriesAskedAt - CLOCK_SLACK_MS : started - UNREAD_DAYS * 24 * 3600 * 1000;
  const fresh = await window.Activity.notesSince(window.Auth.currentGroupId(), since);
  if (gen !== _gen) return;
  _entriesAskedAt = started;
  const toCheck = new Set(_unread);
  fresh.forEach(e => {
    if (e.by === me || _noteEntries.has(e.id)) return;
    _noteEntries.set(e.id, e);
    toCheck.add(e.songId);
  });
  const shared = new Set(_songs.filter(isShared).map(s => s.id));
  const ids = [...toCheck].filter(id => shared.has(id));
  const unread = await Promise.all(ids.map(id => _songUnread(id, me).catch(() => null)));
  if (gen !== _gen) return;
  [..._unread].forEach(id => { if (!shared.has(id)) _unread.delete(id); });
  ids.forEach((id, i) => {
    if (unread[i] === null || (_toldAt.get(id) || 0) >= started) return;
    if (unread[i]) _unread.add(id); else _unread.delete(id);
  });
  _paintUnread();
}

// Whether the song has an observation of someone else's you have not
// read, newest first, as far as its entries in the log go.
async function _songUnread(songId, me) {
  const entries = [..._noteEntries.values()].filter(e => e.songId === songId).sort((a, b) => b.at - a.at);
  if (!entries.length) return false;
  const seen = await window.Db.getSeen(me, songId);
  for (const e of entries) {
    // Read already, by what the entry says; from release 133 to 198 one
    // named the thread a reply was in.
    if (e.at <= window.Db.seenAt(seen, e.versionId, { id: e.noteId, parentId: e.threadId })) continue;
    const n = await window.Db.getNote(songId, e.versionId, e.noteId);
    if (n && n.by !== me && n.at > window.Db.seenAt(seen, e.versionId, n)) return true;
  }
  return false;
}

function _paintUnread() {
  if (!_listWrap || !_listWrap.isConnected) return;
  _listWrap.querySelectorAll('.song-list__link[data-song]').forEach(a => {
    a.classList.toggle('song-list__link--unread', _unread.has(a.dataset.song));
  });
}

// From song-detail.js, for the song open there.
function notesUnread(songId, unread) {
  _toldAt.set(songId, Date.now());
  if (unread) _unread.add(songId); else _unread.delete(songId);
}

// Back on screen after a while away, the list checks again: an
// observation left meanwhile has most likely sent a notification.
const AWAY_MS = 30 * 1000;
let _hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { _hiddenAt = Date.now(); return; }
  const away = _hiddenAt && Date.now() - _hiddenAt >= AWAY_MS;
  _hiddenAt = 0;
  if (away && _listWrap && _listWrap.isConnected) _checkUnread();
});

// The list that was showing when the app was last open; before the first render.
function restore(scope) {
  _scope = scope === 'personal' ? 'personal' : 'group';
}

function reset() {
  _gen++;
  _songs = [];
  _loaded = false;
  _offline = false;
  _fromDevice = false;
  _kept = new Set();
  _versionsOf = new Map();
  _toldVersions = new Set();
  _listScrollTop = 0;
  _query = '';
  _scope = 'group';
  _groupName = '';
  _scopeBtnEl = null;
  _listWrap = null;
  _memberNames = null;
  _noteEntries = new Map();
  _entriesAskedAt = 0;
  _unread = new Set();
  _toldAt = new Map();
  _checking = false;
  _checkAgain = false;
}

// The group's name, for song-detail.js to say where a song is going; ''
// until the list has loaded it.
function groupName() { return _groupName; }

window.Songs = { render, restore, refresh, noteUpdated, noteDeleted, noteVersions, notesUnread, reset, groupName };

})();
