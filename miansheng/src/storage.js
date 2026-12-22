/* storage.js — IndexedDB：设置、睡眠记录、可选事件片段、未完成会话。
 * 所有数据只在本机；没有账号、没有上传。
 */

const DB_NAME = 'miansheng-db';
const DB_VERSION = 1;

export const DEFAULT_SETTINGS = {
  targetBedtime: '23:00',
  targetWake: '07:00',
  tempC: null,
  humidity: null,
  co2: null,
  lightLux: null,
  splOffset: 95,
  keepClips: false,
  weatherEnabled: true,
  useMijia: true,
  useWatchSleep: true,
  weather: null,
  locationName: '',
  onboarded: false,
  maxClips: 8
};

let dbPromise = null;
const memory = { sessions: new Map(), clips: new Map(), settings: { ...DEFAULT_SETTINGS }, active: null };

function hasIDB() {
  try { return typeof indexedDB !== 'undefined'; } catch { return false; }
}

function openDB() {
  if (!hasIDB()) return Promise.resolve(null);
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('startedAt', 'startedAt');
      }
      if (!db.objectStoreNames.contains('settings')) db.createObjectStore('settings', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('clips')) {
        const c = db.createObjectStore('clips', { keyPath: 'id' });
        c.createIndex('sessionId', 'sessionId');
      }
      if (!db.objectStoreNames.contains('active')) db.createObjectStore('active', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
  }).catch((err) => {
    console.warn('IndexedDB unavailable, using memory only', err);
    return null;
  });
  return dbPromise;
}

function tx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    try { result = fn(s); } catch (e) { reject(e); return; }
    t.oncomplete = () => resolve(result && result.__req ? result.__req.result : result);
    t.onerror = () => reject(t.error || new Error('IndexedDB transaction failed'));
    t.onabort = () => reject(t.error || new Error('IndexedDB transaction aborted'));
  });
}

function requestPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function uid(prefix = 's') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function getSettings() {
  const db = await openDB();
  if (!db) return { ...DEFAULT_SETTINGS, ...memory.settings };
  try {
    const row = await requestPromise(db.transaction('settings', 'readonly').objectStore('settings').get('settings'));
    return { ...DEFAULT_SETTINGS, ...(row?.value || {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings) {
  memory.settings = { ...settings };
  const db = await openDB();
  if (!db) return;
  await tx(db, 'settings', 'readwrite', (s) => s.put({ key: 'settings', value: settings }));
}

export async function listSessions() {
  const db = await openDB();
  if (!db) return [...memory.sessions.values()].sort((a, b) => b.startedAt - a.startedAt);
  try {
    const all = await requestPromise(db.transaction('sessions', 'readonly').objectStore('sessions').getAll());
    return all.sort((a, b) => b.startedAt - a.startedAt);
  } catch {
    return [];
  }
}

export async function getSession(id) {
  const db = await openDB();
  if (!db) return memory.sessions.get(id) || null;
  return requestPromise(db.transaction('sessions', 'readonly').objectStore('sessions').get(id));
}

export async function saveSession(session) {
  memory.sessions.set(session.id, session);
  const db = await openDB();
  if (!db) return session;
  await tx(db, 'sessions', 'readwrite', (s) => s.put(session));
  return session;
}

export async function deleteSession(id) {
  memory.sessions.delete(id);
  const db = await openDB();
  if (!db) return;
  await tx(db, 'sessions', 'readwrite', (s) => s.delete(id));
  const clips = await listClips(id);
  for (const c of clips) await deleteClip(c.id);
}

export async function clearSessions() {
  memory.sessions.clear();
  memory.clips.clear();
  const db = await openDB();
  if (!db) return;
  await tx(db, 'sessions', 'readwrite', (s) => s.clear());
  await tx(db, 'clips', 'readwrite', (s) => s.clear());
  await tx(db, 'active', 'readwrite', (s) => s.clear());
}

export async function saveActive(snapshot) {
  memory.active = snapshot;
  const db = await openDB();
  if (!db) return;
  await tx(db, 'active', 'readwrite', (s) => s.put({ ...snapshot, sessionId: snapshot.id, id: 'current' }));
}

export async function getActive() {
  const db = await openDB();
  if (!db) return memory.active;
  try {
    const row = await requestPromise(db.transaction('active', 'readonly').objectStore('active').get('current'));
    if (!row) return null;
    const { sessionId, ...rest } = row;
    return { ...rest, id: sessionId || rest.id };
  } catch {
    return null;
  }
}

export async function clearActive() {
  memory.active = null;
  const db = await openDB();
  if (!db) return;
  await tx(db, 'active', 'readwrite', (s) => s.delete('current'));
}

export async function saveClip(clip) {
  memory.clips.set(clip.id, clip);
  const db = await openDB();
  if (!db) return;
  await tx(db, 'clips', 'readwrite', (s) => s.put(clip));
}

export async function listClips(sessionId) {
  const db = await openDB();
  if (!db) return [...memory.clips.values()].filter((c) => c.sessionId === sessionId);
  try {
    const idx = db.transaction('clips', 'readonly').objectStore('clips').index('sessionId');
    return await requestPromise(idx.getAll(sessionId));
  } catch {
    return [];
  }
}

export async function getClip(id) {
  const db = await openDB();
  if (!db) return memory.clips.get(id) || null;
  return requestPromise(db.transaction('clips', 'readonly').objectStore('clips').get(id));
}

export async function deleteClip(id) {
  memory.clips.delete(id);
  const db = await openDB();
  if (!db) return;
  await tx(db, 'clips', 'readwrite', (s) => s.delete(id));
}

export async function pruneClips(max) {
  const db = await openDB();
  if (!db) {
    const all = [...memory.clips.values()].sort((a, b) => a.createdAt - b.createdAt);
    while (all.length > max) memory.clips.delete(all.shift().id);
    return;
  }
  try {
    const all = (await requestPromise(db.transaction('clips', 'readonly').objectStore('clips').getAll()))
      .sort((a, b) => a.createdAt - b.createdAt);
    while (all.length > max) {
      const c = all.shift();
      await tx(db, 'clips', 'readwrite', (s) => s.delete(c.id));
    }
  } catch { /* 片段是可选功能，失败不影响主流程 */ }
}

export async function exportAll() {
  const [settings, sessions] = await Promise.all([getSettings(), listSessions()]);
  const clean = sessions.map((s) => {
    const copy = { ...s };
    delete copy.epochs;
    delete copy.slots;
    return copy;
  });
  return {
    app: '眠声 MianSheng',
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    sessions: clean
  };
}
