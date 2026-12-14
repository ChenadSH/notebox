/**
 * NoteBox 本地存储层（IndexedDB）
 * - notes:  笔记主体
 * - assets: 图片等二进制附件
 * - kv:     键值配置（同步游标、服务器设置等）
 */

const DB_NAME = 'notebox';
const DB_VERSION = 1;

let dbPromise = null;

export function openDB() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('notes')) {
        const s = db.createObjectStore('notes', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
        s.createIndex('createdAt', 'createdAt');
        s.createIndex('folder', 'folder');
        s.createIndex('type', 'type');
      }
      if (!db.objectStoreNames.contains('assets')) {
        const s = db.createObjectStore('assets', { keyPath: 'id' });
        s.createIndex('noteId', 'noteId');
      }
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(db, store, mode) {
  return db.transaction(store, mode).objectStore(store);
}

function wrap(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/* ---------------- notes ---------------- */

export async function putNote(note) {
  const db = await openDB();
  await wrap(tx(db, 'notes', 'readwrite').put(note));
  return note;
}

export async function putNotes(notes) {
  const db = await openDB();
  const t = db.transaction('notes', 'readwrite');
  const store = t.objectStore('notes');
  for (const n of notes) store.put(n);
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
  return notes.length;
}

export async function getNote(id) {
  const db = await openDB();
  return wrap(tx(db, 'notes', 'readonly').get(id));
}

export async function deleteNote(id) {
  const db = await openDB();
  const t = db.transaction(['notes', 'assets'], 'readwrite');
  t.objectStore('notes').delete(id);
  const assets = t.objectStore('assets');
  const req = assets.index('noteId').openCursor(IDBKeyRange.only(id));
  req.onsuccess = () => {
    const cursor = req.result;
    if (cursor) {
      cursor.delete();
      cursor.continue();
    }
  };
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

export async function allNotes() {
  const db = await openDB();
  const notes = await wrap(tx(db, 'notes', 'readonly').getAll());
  return notes.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

export async function countNotes() {
  const db = await openDB();
  return wrap(tx(db, 'notes', 'readonly').count());
}

/* ---------------- assets ---------------- */

export async function putAsset(asset) {
  const db = await openDB();
  await wrap(tx(db, 'assets', 'readwrite').put(asset));
  return asset;
}

export async function getAsset(id) {
  const db = await openDB();
  return wrap(tx(db, 'assets', 'readonly').get(id));
}

export async function deleteAsset(id) {
  const db = await openDB();
  await wrap(tx(db, 'assets', 'readwrite').delete(id));
}

export async function assetsOfNote(noteId) {
  const db = await openDB();
  const list = await wrap(tx(db, 'assets', 'readonly').index('noteId').getAll(noteId));
  return list;
}

export async function allAssets() {
  const db = await openDB();
  return wrap(tx(db, 'assets', 'readonly').getAll());
}

/* ---------------- kv ---------------- */

export async function getKV(key, fallback = null) {
  const db = await openDB();
  const row = await wrap(tx(db, 'kv', 'readonly').get(key));
  return row ? row.value : fallback;
}

export async function setKV(key, value) {
  const db = await openDB();
  await wrap(tx(db, 'kv', 'readwrite').put({ key, value }));
  return value;
}

/** 按前缀读取 kv（如同步删除标记 deleted:*） */
export async function getKVByPrefix(prefix) {
  const db = await openDB();
  const rows = await wrap(tx(db, 'kv', 'readonly').getAll());
  return rows.filter((r) => String(r.key).startsWith(prefix)).map((r) => r.value);
}

/** 删除 kv */
export async function deleteKV(key) {
  const db = await openDB();
  await wrap(tx(db, 'kv', 'readwrite').delete(key));
}

/** 清空全部数据（选项页「危险操作」使用） */
export async function wipeAll() {
  const db = await openDB();
  const t = db.transaction(['notes', 'assets', 'kv'], 'readwrite');
  t.objectStore('notes').clear();
  t.objectStore('assets').clear();
  t.objectStore('kv').clear();
  await new Promise((resolve, reject) => {
    t.oncomplete = resolve;
    t.onerror = () => reject(t.error);
  });
}

/** 估算占用空间 */
export async function storageEstimate() {
  if (navigator.storage && navigator.storage.estimate) {
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota };
  }
  return { usage: 0, quota: 0 };
}
