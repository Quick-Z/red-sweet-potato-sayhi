const DB_NAME = "xhs-sayhi";
const DB_VERSION = 1;
let dbPromise = null;
function openDb() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains("candidates")) {
          const s = d.createObjectStore("candidates", { keyPath: "userId" });
          s.createIndex("status", "status");
          s.createIndex("positionId", "positionId");
          s.createIndex("feishuDirty", "feishuDirty");
        }
        if (!d.objectStoreNames.contains("messages")) {
          d.createObjectStore("messages", { keyPath: "id", autoIncrement: true }).createIndex("userId", "userId");
        }
        if (!d.objectStoreNames.contains("actions")) {
          d.createObjectStore("actions", { keyPath: "id", autoIncrement: true }).createIndex("at", "at");
        }
        if (!d.objectStoreNames.contains("counters")) d.createObjectStore("counters", { keyPath: "day" });
        if (!d.objectStoreNames.contains("positions")) d.createObjectStore("positions", { keyPath: "id" });
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => {
          d.close();
          dbPromise = null;
        };
        resolve(d);
      };
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
  }
  return dbPromise;
}
const done = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const txDone = (tx) => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
});
async function os(name, mode = "readonly") {
  return (await openDb()).transaction(name, mode).objectStore(name);
}
const db = {
  get: async (store, key) => done((await os(store)).get(key)),
  put: async (store, value) => done((await os(store, "readwrite")).put(value)),
  add: async (store, value) => done((await os(store, "readwrite")).add(value)),
  del: async (store, key) => done((await os(store, "readwrite")).delete(key)),
  all: async (store) => done((await os(store)).getAll()),
  count: async (store) => done((await os(store)).count()),
  byIndex: async (store, index, value) => done((await os(store)).index(index).getAll(IDBKeyRange.only(value))),
  countByIndex: async (store, index, value) => done((await os(store)).index(index).count(IDBKeyRange.only(value))),
  withIndex: async (store, index, limit) => done((await os(store)).index(index).getAll(null, limit)),
  async latest(store, n) {
    const s = await os(store);
    return new Promise((resolve, reject) => {
      const out = [];
      const req = s.openCursor(null, "prev");
      req.onsuccess = () => {
        const c = req.result;
        if (!c || out.length >= n) return resolve(out);
        out.push(c.value);
        c.continue();
      };
      req.onerror = () => reject(req.error);
    });
  },
  async putMany(store, values) {
    if (!values.length) return;
    const tx = (await openDb()).transaction(store, "readwrite");
    const s = tx.objectStore(store);
    values.forEach((v) => s.put(v));
    return txDone(tx);
  },
  async update(store, key, fn) {
    const tx = (await openDb()).transaction(store, "readwrite");
    const s = tx.objectStore(store);
    let result;
    const req = s.get(key);
    req.onsuccess = () => {
      const next = fn(req.result);
      if (next) {
        s.put(next);
        result = next;
      }
    };
    await txDone(tx);
    return result;
  },
  async trim(store, keep) {
    const total = await db.count(store);
    if (total <= keep) return 0;
    const tx = (await openDb()).transaction(store, "readwrite");
    const s = tx.objectStore(store);
    let left = total - keep;
    const req = s.openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c || left <= 0) return;
      c.delete();
      left--;
      c.continue();
    };
    await txDone(tx);
    return total - keep;
  },
  async clear(store) {
    return done((await os(store, "readwrite")).clear());
  }
};
export {
  db
};
