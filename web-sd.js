/*
 * Study Map for phones and tablets.
 *
 * Keeps a full copy of your subjects on this device (so the app works offline) and
 * syncs it with the "Study Map Data" folder in Google Drive, the same folder your
 * laptops use. The rules match the laptop app:
 *   - every subject is its own file, so different subjects never collide
 *   - if the same subject changed in both places, the newer version wins and the
 *     other one is saved in the folder's "backups" folder
 *
 * It presents the same small interface the desktop app does (window.studyDesktop),
 * so the study map screens do not know the difference.
 */
(function () {
  'use strict';
  var CFG = window.STUDYMAP_CONFIG || {};
  var API = CFG.apiBase || 'https://www.googleapis.com';
  var AUTH = CFG.authBase || 'https://accounts.google.com';
  var SCOPE = 'https://www.googleapis.com/auth/drive';
  var FOLDER = 'Study Map Data';
  var NOTICE = 'Both devices had new changes. The newer ones were kept and the other copy is saved in the backups folder.';

  var enc = encodeURIComponent;
  function validName(n) { return /^(subjects|subject-[a-z0-9-]{1,60})$/.test(String(n)); }
  function validate(json, name) {
    try {
      var d = JSON.parse(json);
      var ok = name === 'subjects' ? d && d.v === 2 && Array.isArray(d.subjects) : d && d.v === 1 && Array.isArray(d.cats) && Array.isArray(d.items);
      if (ok) return { json: json, updatedAt: Number(d.updatedAt) || 0 };
    } catch (e) { /* not a study map file */ }
    return null;
  }
  function stamp() { return new Date().toISOString().replace(/[:.]/g, '-'); }
  function uuid() { return (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); })); }
  function safeName(n) { n = String(n || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().replace(/^\.+/, ''); return (n || 'file').slice(0, 120); }

  /* ---------- this device's copy (IndexedDB) ---------- */
  var DB = null;
  function openDB() {
    return new Promise(function (res, rej) {
      var r = indexedDB.open('studymap-web', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('kv'); };
      r.onsuccess = function () { res(r.result); };
      r.onerror = function () { rej(r.error); };
    });
  }
  function kvAll() {
    return new Promise(function (res, rej) {
      var out = {}, c = DB.transaction('kv').objectStore('kv').openCursor();
      c.onsuccess = function () { var cur = c.result; if (cur) { out[cur.key] = cur.value; cur.continue(); } else res(out); };
      c.onerror = function () { rej(c.error); };
    });
  }
  function kvSet(k, v) {
    return new Promise(function (res) {
      if (!DB) return res(false);
      try { var t = DB.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = function () { res(true); }; t.onerror = function () { res(false); }; } catch (e) { res(false); }
    });
  }
  function kvDel(k) {
    return new Promise(function (res) {
      if (!DB) return res(false);
      try { var t = DB.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = function () { res(true); }; t.onerror = function () { res(false); }; } catch (e) { res(false); }
    });
  }

  var docs = new Map();                 // name -> { json, updatedAt }
  var meta = { known: {}, lastSyncAt: 0, connected: false, email: '', folderId: null, sub: {}, remoteM: {}, tomb: {} };
  var pending = new Map();              // newer copies waiting for the screen to take them
  var remoteCache = new Map();          // last downloaded copy of each remote document
  var ids = {};                         // name -> { id, m } for the files in the Drive folder
  var extCbs = [], noteCbs = [];
  var tok = null, state = 'idle', lastErr = '', authFailed = false, again = false, syncing = null, syncTimer = null;

  function persistMeta() { return kvSet('meta', meta); }
  function persistDoc(name) { var d = docs.get(name); return d ? kvSet('doc:' + name, d) : kvDel('doc:' + name); }
  function known(name) { return meta.known[name] || 0; }
  function setKnown(name, u) { meta.known[name] = u; }

  /* ---------- signing in to Google (a full-page redirect, which works inside an installed iPhone app) ---------- */
  function redirectUri() { return location.origin + location.pathname; }
  function signIn(silent) {
    if (!CFG.clientId) return;
    try { window.dispatchEvent(new Event('pagehide')); } catch (e) { /* save anything pending first */ }
    var st = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('sm.state', st);
    localStorage.setItem('sm.authTry', String(Date.now()));
    var q = new URLSearchParams({ client_id: CFG.clientId, redirect_uri: redirectUri(), response_type: 'token', scope: SCOPE, state: st, include_granted_scopes: 'true' });
    if (meta.email) q.set('login_hint', meta.email);
    if (silent) q.set('prompt', 'none');
    location.assign(AUTH + '/o/oauth2/v2/auth?' + q.toString());
  }
  function loadToken() {
    try {
      var t = JSON.parse(localStorage.getItem('sm.tok') || 'null');
      if (t && t.exp > Date.now()) tok = t; else localStorage.removeItem('sm.tok');
    } catch (e) { /* ignore */ }
  }
  async function handleRedirect() {
    var h = location.hash.replace(/^#/, '');
    if (!h) return;
    var p = new URLSearchParams(h);
    if (!p.get('access_token') && !p.get('error')) return;
    history.replaceState(null, '', location.pathname + location.search);
    if (p.get('error')) { authFailed = true; lastErr = p.get('error'); return; }
    if (p.get('state') !== localStorage.getItem('sm.state')) return;
    // only the full Drive scope lets the app see the folder the laptops created
    if (!/auth\/drive(\s|$)/.test(p.get('scope') || '')) { authFailed = true; lastErr = 'Full Google Drive access was not granted.'; return; }
    tok = { value: p.get('access_token'), exp: Date.now() + (Number(p.get('expires_in')) || 3600) * 1000 - 60000 };
    localStorage.setItem('sm.tok', JSON.stringify(tok));
    meta.connected = true;
    try { var r = await api('/drive/v3/about?fields=user(emailAddress)'); var j = await r.json(); meta.email = (j.user && j.user.emailAddress) || meta.email; } catch (e) { /* not essential */ }
    await persistMeta();
  }

  /* ---------- talking to Google Drive ---------- */
  function authErr() { var e = new Error('Sign in again'); e.auth = true; return e; }
  async function api(path, opt) {
    opt = opt || {};
    if (!tok) throw authErr();
    var r = await fetch(/^https?:/.test(path) ? path : API + path, { method: opt.method || 'GET', headers: Object.assign({ Authorization: 'Bearer ' + tok.value }, opt.headers || {}), body: opt.body });
    if (r.status === 401) { tok = null; localStorage.removeItem('sm.tok'); throw authErr(); }
    if (!r.ok) { var e = new Error('Google Drive said ' + r.status); e.status = r.status; throw e; }
    return r;
  }
  async function listKids(folderId) {
    var out = [], pt = '';
    do {
      var r = await api('/drive/v3/files?q=' + enc("'" + folderId + "' in parents and trashed=false") + '&fields=' + enc('nextPageToken,files(id,name,mimeType,modifiedTime)') + '&pageSize=200' + (pt ? '&pageToken=' + enc(pt) : ''));
      var j = await r.json(); out = out.concat(j.files || []); pt = j.nextPageToken || '';
    } while (pt);
    return out;
  }
  async function ensureFolder() {
    if (meta.folderId) return meta.folderId;
    var q = "name='" + FOLDER + "' and mimeType='application/vnd.google-apps.folder' and trashed=false";
    var r = await api('/drive/v3/files?q=' + enc(q) + '&fields=' + enc('files(id,modifiedTime)') + '&orderBy=' + enc('modifiedTime desc') + '&pageSize=10');
    var found = (await r.json()).files || [], pick = null;
    for (var i = 0; i < found.length && !pick; i++) {
      var kids = await listKids(found[i].id);
      if (kids.some(function (k) { return k.name === 'subjects.json'; })) pick = found[i].id;
    }
    if (!pick && found.length) pick = found[0].id;
    if (!pick) {
      var c = await api('/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: FOLDER, mimeType: 'application/vnd.google-apps.folder' }) });
      pick = (await c.json()).id;
    }
    meta.folderId = pick; meta.sub = {}; await persistMeta();
    return pick;
  }
  async function subFolder(name) {
    if (meta.sub[name]) return meta.sub[name];
    var kids = await listKids(await ensureFolder());
    var hit = kids.filter(function (k) { return k.name === name && k.mimeType === 'application/vnd.google-apps.folder'; })[0];
    if (!hit) {
      var c = await api('/drive/v3/files?fields=id', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, mimeType: 'application/vnd.google-apps.folder', parents: [meta.folderId] }) });
      hit = await c.json();
    }
    meta.sub[name] = hit.id; await persistMeta();
    return hit.id;
  }
  async function createFile(parent, name, mime, bodyBlob) {
    var b = 'smb' + Math.random().toString(36).slice(2);
    var pre = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify({ name: name, parents: [parent] }) + '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n';
    var r = await api('/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: new Blob([pre, bodyBlob, '\r\n--' + b + '--']) });
    return (await r.json()).id;
  }
  async function putDoc(name, json) {
    var cur = ids[name];
    if (cur && cur.id) {
      await api('/upload/drive/v3/files/' + cur.id + '?uploadType=media&fields=id', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: json });
      return cur.id;
    }
    return createFile(await ensureFolder(), name + '.json', 'application/json', new Blob([json]));
  }
  async function stash(name, json, label) {
    try { await createFile(await subFolder('backups'), 'conflict-' + name + '-' + label + '-' + stamp() + '.json', 'application/json', new Blob([json])); } catch (e) { /* best effort */ }
  }

  /* ---------- syncing ---------- */
  function deliver(name, R, note) {
    pending.set(name, { json: R.json, updatedAt: R.updatedAt });
    extCbs.forEach(function (cb) { try { cb(name, R.json, note || 'Updated from your other device'); } catch (e) { /* ignore */ } });
  }
  async function pushDoc(name, L) {
    var id = await putDoc(name, L.json);
    ids[name] = { id: id, m: null };
    setKnown(name, L.updatedAt);
    remoteCache.set(name, { json: L.json, updatedAt: L.updatedAt });
    meta.remoteM[name] = null;
  }
  async function step(name, L, R) {
    var k = known(name);
    if (L && R && L.updatedAt === R.updatedAt) { setKnown(name, R.updatedAt); return; }
    if (L && !R && k > 0 && name !== 'subjects') { docs.delete(name); await kvDel('doc:' + name); return; }   // removed on another device
    var folderAhead = !!R && R.updatedAt > k;
    var localAhead = !!L && L.updatedAt > k && (!R || L.updatedAt !== R.updatedAt);
    if (folderAhead && localAhead) {
      if (R.updatedAt > L.updatedAt) { await stash(name, L.json, 'this-device'); deliver(name, R, NOTICE); }
      else { await stash(name, R.json, 'other-laptop'); await pushDoc(name, L); noteCbs.forEach(function (cb) { cb(NOTICE); }); }
    } else if (folderAhead) deliver(name, R);
    else if (localAhead) await pushDoc(name, L);
    else if (R && !L) deliver(name, R);
    else if (L && !R) await pushDoc(name, L);
    else if (R && L) { if (R.updatedAt > L.updatedAt) deliver(name, R); else await pushDoc(name, L); }
  }
  async function syncOnce() {
    if (!CFG.clientId) { setState('local'); return; }
    if (!meta.connected) { setState('signedout'); return; }
    if (!navigator.onLine) { setState('offline'); return; }
    if (!tok) { setState('signedout'); return; }
    setState('syncing');
    try {
      var folderId = await ensureFolder(), kids;
      try { kids = await listKids(folderId); }
      catch (e) { if (e.status === 404) { meta.folderId = null; folderId = await ensureFolder(); kids = await listKids(folderId); } else throw e; }
      ids = {};
      kids.forEach(function (k) {
        var m = /^(subjects|subject-[a-z0-9-]+)\.json$/.exec(k.name);
        if (m && (!ids[m[1]] || k.modifiedTime > ids[m[1]].m)) ids[m[1]] = { id: k.id, m: k.modifiedTime };
        if (k.mimeType === 'application/vnd.google-apps.folder' && (k.name === 'files' || k.name === 'backups')) meta.sub[k.name] = k.id;
      });
      var remote = {};
      for (var name in ids) {
        var R = remoteCache.get(name);
        if (!(R && meta.remoteM[name] === ids[name].m)) {
          R = validate(await (await api('/drive/v3/files/' + ids[name].id + '?alt=media')).text(), name);
          if (!R) continue;
          remoteCache.set(name, R); meta.remoteM[name] = ids[name].m;
        }
        remote[name] = R;
      }
      // subjects deleted on this device: keep a copy in backups, then remove from the folder
      for (var t in meta.tomb) {
        if (remote[t]) { await stash(t, remote[t].json, 'deleted'); await api('/drive/v3/files/' + ids[t].id, { method: 'DELETE' }); delete remote[t]; delete ids[t]; }
        delete meta.tomb[t];
      }
      var names = {}; Object.keys(remote).concat(Array.from(docs.keys())).forEach(function (n) { names[n] = 1; });
      for (var n in names) await step(n, docs.get(n), remote[n]);
      meta.lastSyncAt = Date.now(); await persistMeta();
      setState('synced');
    } catch (e) {
      if (e.auth) setState('signedout');
      else if (!navigator.onLine) setState('offline');
      else { lastErr = e.message; setState('error'); }
    }
    if (again) { again = false; syncSoon(400); }
  }
  function syncNow() {
    if (syncing) { again = true; return syncing; }
    syncing = syncOnce().then(function () { syncing = null; }, function () { syncing = null; });
    return syncing;
  }
  function syncSoon(ms) { clearTimeout(syncTimer); syncTimer = setTimeout(syncNow, ms == null ? 1500 : ms); }

  /* ---------- the small status button ---------- */
  var pill = null, pillTimer = null;
  function setState(s) { state = s; paint(); }
  function statusText() {
    if (!CFG.clientId) return 'Sync is not set up yet. Your subjects are kept on this device only.';
    switch (state) {
      case 'syncing': return 'Syncing with Google Drive…';
      case 'synced': return 'Up to date with Google Drive' + (meta.email ? ' (' + meta.email + ')' : '') + '.';
      case 'offline': return 'You are offline. Changes are saved on this device and will sync later.';
      case 'signedout': return meta.connected ? 'Google signed you out. Tap Reconnect to sync again. Your changes are safe on this device.' : 'Not connected to Google Drive yet.';
      case 'error': return 'Sync hit a problem: ' + lastErr + '. Your changes are safe on this device.';
      default: return meta.connected ? 'Connected' + (meta.email ? ' as ' + meta.email : '') + '.' : 'Not connected to Google Drive yet.';
    }
  }
  function paint() {
    var m = document.getElementById('sm-status'); if (m) m.textContent = statusText();
    if (!document.body) return;
    if (!pill) {
      pill = document.createElement('button'); pill.id = 'smsync'; pill.type = 'button';
      pill.addEventListener('click', function () { if (!tok && CFG.clientId) signIn(false); else syncNow(); });
      document.body.appendChild(pill);
    }
    clearTimeout(pillTimer);
    var label = '', cls = '';
    if (!CFG.clientId) label = '';
    else if (state === 'syncing') { label = 'Syncing…'; cls = 'busy'; }
    else if (state === 'offline') { label = 'Offline · saved on this device'; cls = 'off'; }
    else if (state === 'signedout') { label = meta.connected ? 'Tap to reconnect Google Drive' : 'Connect Google Drive'; cls = 'act'; }
    else if (state === 'error') { label = 'Sync problem · tap to retry'; cls = 'act'; }
    else if (state === 'synced') { label = 'Synced'; cls = 'ok'; pillTimer = setTimeout(function () { pill.classList.remove('show'); }, 2200); }
    pill.textContent = label; pill.className = (label ? 'show ' : '') + cls;
  }

  /* ---------- attachments live in <folder>/files/<id>__<name> ---------- */
  async function filesFolder() { if (!tok) throw new Error('Connect to Google Drive to attach files.'); return subFolder('files'); }
  var assets = {
    upload: async function (blob) {
      if (!navigator.onLine) throw new Error('You are offline. Files can be attached when you are back online.');
      var parent = await filesFolder(), id = uuid();
      await createFile(parent, id + '__' + safeName(blob.name), blob.type || 'application/octet-stream', blob);
      return { id: id, url: 'smfile://f/' + id, sizeBytes: blob.size, contentType: blob.type || 'application/octet-stream' };
    },
    delete: async function (id) {
      try {
        var f = await findFile(id);
        if (f) await api('/drive/v3/files/' + f, { method: 'DELETE' });
      } catch (e) { /* ignore */ }
    }
  };
  async function findFile(id) {
    var parent = await filesFolder();
    var r = await api('/drive/v3/files?q=' + enc("'" + parent + "' in parents and name contains '" + id + "__' and trashed=false") + '&fields=' + enc('files(id,name)') + '&pageSize=5');
    var f = ((await r.json()).files || []).filter(function (x) { return x.name.indexOf(id + '__') === 0; })[0];
    return f ? f.id : null;
  }
  var blobUrls = new Map();
  async function blobFor(id) {
    if (blobUrls.has(id)) return blobUrls.get(id);
    var f = await findFile(id); if (!f) throw new Error('missing');
    var b = await (await api('/drive/v3/files/' + f + '?alt=media')).blob();
    var u = URL.createObjectURL(b); blobUrls.set(id, u); return u;
  }
  function idOf(href) { return String(href).replace(/^smfile:\/\/f\//, ''); }
  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href^="smfile:"]');
    if (!a) return;
    e.preventDefault();
    var w = window.open('', '_blank');
    blobFor(idOf(a.getAttribute('href'))).then(function (u) { if (w) w.location.href = u; else { var d = document.createElement('a'); d.href = u; d.download = a.getAttribute('title') || 'file'; d.click(); } })
      .catch(function () { if (w) w.close(); noteCbs.forEach(function (cb) { cb('That file could not be opened. Connect to the internet and Google Drive and try again.'); }); });
  }, true);
  new MutationObserver(function (list) {
    list.forEach(function (m) {
      m.addedNodes.forEach(function (n) {
        if (!n.querySelectorAll) return;
        var imgs = n.tagName === 'IMG' ? [n] : Array.prototype.slice.call(n.querySelectorAll('img[src^="smfile:"]'));
        imgs.forEach(function (img) { var s = img.getAttribute('src'); if (s && s.indexOf('smfile:') === 0) blobFor(idOf(s)).then(function (u) { img.src = u; }).catch(function () {}); });
      });
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  /* ---------- the "Google Drive sync" window ---------- */
  function dataModal(esc) {
    var connected = CFG.clientId && meta.connected;
    return '<h2>Google Drive sync</h2>' +
      '<p class="hint" style="margin:0">Your subjects are kept on this device, so the app works offline. When you are online they sync with the "Study Map Data" folder in your Google Drive, the same one your laptops use.</p>' +
      '<div class="fld"><span class="lb">Status</span><p id="sm-status" style="margin:0">' + esc(statusText()) + '</p>' +
      (meta.lastSyncAt ? '<p class="hint" style="margin:6px 0 0">Last synced ' + esc(new Date(meta.lastSyncAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })) + '.</p>' : '') + '</div>' +
      '<div class="acts">' + (connected ? '<button class="btn ghost" style="margin-right:auto" data-act="web-disconnect">Disconnect</button>' : '') +
      '<button class="btn" data-act="modal-close">Close</button>' +
      (CFG.clientId ? (connected && tok ? '<button class="btn pri" data-act="web-sync">Sync now</button>' : '<button class="btn pri" data-act="web-connect">' + (meta.connected ? 'Reconnect' : 'Connect Google Drive') + '</button>') : '') + '</div>';
  }
  document.addEventListener('click', function (e) {
    var t = e.target.closest && e.target.closest('[data-act^="web-"]'); if (!t) return;
    var a = t.dataset.act;
    if (a === 'web-sync') syncNow();
    else if (a === 'web-connect') signIn(false);
    else if (a === 'web-disconnect') { meta.connected = false; tok = null; localStorage.removeItem('sm.tok'); persistMeta(); setState('signedout'); var m = document.getElementById('mod-bg'); if (m) m.classList.remove('show'); }
  });

  /* ---------- the interface the screens use ---------- */
  var SD = {
    platform: 'web',
    dataModal: dataModal,
    readSync: function (name) { var d = docs.get(name); return d ? d.json : null; },
    writeSync: function (name, json, u) {
      if (!validName(name)) return { ok: false };
      docs.set(name, { json: json, updatedAt: u });
      try { localStorage.setItem('sm.pend.' + name, JSON.stringify({ json: json, updatedAt: u })); } catch (e) { /* too big: IndexedDB below */ }
      persistDoc(name); again = true; syncSoon(1500);
      return { ok: true };
    },
    write: function (name, json, u) {
      if (!validName(name)) return Promise.resolve({ ok: false });
      docs.set(name, { json: json, updatedAt: u });
      try { localStorage.removeItem('sm.pend.' + name); } catch (e) { /* ignore */ }
      again = true; syncSoon(1500);
      return persistDoc(name).then(function () { return { ok: true, synced: false }; });
    },
    ack: function (name, u) {
      var p = pending.get(name);
      if (p && p.updatedAt === u) { docs.set(name, { json: p.json, updatedAt: p.updatedAt }); setKnown(name, u); pending.delete(name); persistDoc(name); persistMeta(); }
      return Promise.resolve();
    },
    peek: function () {
      pending.forEach(function (p, name) { extCbs.forEach(function (cb) { try { cb(name, p.json, 'Updated from your other device'); } catch (e) { /* ignore */ } }); });
      syncSoon(0);
      return Promise.resolve();
    },
    stats: function (names) {
      var out = {};
      (names || []).forEach(function (n) {
        var d = docs.get(n); out[n] = null;
        if (d) { try { var j = JSON.parse(d.json); out[n] = { total: j.items.length, done: j.items.filter(function (i) { return i.status === 'done'; }).length, mins: j.items.reduce(function (s, i) { return s + (i.mins || 0); }, 0) }; } catch (e) { /* skip */ } }
      });
      return Promise.resolve(out);
    },
    archive: function (name) {
      if (!validName(name) || name === 'subjects') return Promise.resolve();
      docs.delete(name); pending.delete(name); meta.tomb[name] = true; kvDel('doc:' + name); persistMeta(); syncSoon(800);
      return Promise.resolve();
    },
    saveFile: function () { return Promise.reject(new Error('unused')); },
    deleteFile: function (id) { return assets.delete(id); },
    info: function () { return Promise.resolve({ dir: 'Google Drive › ' + FOLDER, reachable: !!tok, lastSyncAt: meta.lastSyncAt, platform: 'web', drive: [] }); },
    reveal: function () { return Promise.resolve(); },
    chooseFolder: function () { return Promise.resolve({ changed: false }); },
    onExternal: function (cb) { extCbs.push(cb); },
    onNotice: function (cb) { noteCbs.push(cb); },
    setup: function () { return Promise.resolve({ changed: false }); },
    setupInfo: function () { return Promise.resolve({ drive: [] }); }
  };
  window.studyDesktop = SD;
  window.claude = { use: function (n) { return Promise.resolve(n === 'assets' ? assets : null); } };

  /* ---------- start ---------- */
  async function init() {
    try {
      DB = await openDB();
      var all = await kvAll();
      Object.keys(all).forEach(function (k) {
        if (k.indexOf('doc:') === 0) docs.set(k.slice(4), all[k]);
        else if (k === 'meta') Object.assign(meta, all[k]);
      });
    } catch (e) { DB = null; }
    meta.known = meta.known || {}; meta.sub = meta.sub || {}; meta.remoteM = meta.remoteM || {}; meta.tomb = meta.tomb || {};
    try {   // edits saved while the page was closing
      var keys = []; for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf('sm.pend.') === 0) keys.push(k); }
      for (var j = 0; j < keys.length; j++) {
        var name = keys[j].slice(8), v = null; try { v = JSON.parse(localStorage.getItem(keys[j])); } catch (e) { /* ignore */ }
        var cur = docs.get(name);
        if (v && validName(name) && validate(v.json, name) && (!cur || v.updatedAt >= cur.updatedAt)) { docs.set(name, { json: v.json, updatedAt: v.updatedAt }); await persistDoc(name); }
        localStorage.removeItem(keys[j]);
      }
    } catch (e) { /* ignore */ }
    await handleRedirect();
    loadToken();
    var go = function () {
      paint();
      if (CFG.clientId && meta.connected) {
        if (!tok && navigator.onLine && !authFailed && Date.now() - Number(localStorage.getItem('sm.authTry') || 0) > 120000) { signIn(true); return; }
        if (!tok) { setState(navigator.onLine ? 'signedout' : 'offline'); return; }
        syncSoon(500);
      } else setState(CFG.clientId ? 'signedout' : 'local');
    };
    if (document.body) go(); else document.addEventListener('DOMContentLoaded', go);
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) syncSoon(400); });
  window.addEventListener('online', function () { syncSoon(500); });
  window.addEventListener('offline', function () { setState('offline'); });
  setInterval(function () { if (!document.hidden && tok) syncNow(); }, 90000);
  SD.ready = init();
})();
