// Persistenz für Chess Arena.
// Browser: IndexedDB (auch in Web Workern verfügbar).
// Node/Tests: createMemoryStorage() mit identischer API.

export const DB_NAME = "chess-arena";
export const DB_VERSION = 1;

// keyPath je Store. "positions" und "games" wachsen am stärksten und bekommen
// Auto-Increment-Schlüssel, alles andere ist explizit adressiert.
export const STORES = {
  models: { keyPath: "id" },
  versions: { keyPath: "id" },
  positions: { keyPath: "id", autoIncrement: true },
  games: { keyPath: "id", autoIncrement: true },
  tournament: { keyPath: "id", autoIncrement: true },
  elo: { keyPath: "id" },
  stats: { keyPath: "key" },
  plan: { keyPath: "key" },
  settings: { keyPath: "key" },
};

const STORE_NAMES = Object.keys(STORES);

function assertStore(store) {
  if (!STORE_NAMES.includes(store)) {
    throw new Error(`Unbekannter Store: ${store}`);
  }
}

function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB-Fehler"));
  });
}

function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error("Transaktion fehlgeschlagen"));
    tx.onabort = () => reject(tx.error || new Error("Transaktion abgebrochen"));
  });
}

/** IndexedDB-Implementierung der Storage-API. */
export function createIDBStorage(name = DB_NAME) {
  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    if (typeof indexedDB === "undefined") {
      return Promise.reject(new Error("IndexedDB ist in dieser Umgebung nicht verfügbar."));
    }
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(name, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        for (const [store, config] of Object.entries(STORES)) {
          if (!db.objectStoreNames.contains(store)) {
            db.createObjectStore(store, {
              keyPath: config.keyPath,
              autoIncrement: Boolean(config.autoIncrement),
            });
          }
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("IndexedDB konnte nicht geöffnet werden"));
    });
    return dbPromise;
  }

  async function withStore(store, mode, fn) {
    assertStore(store);
    const db = await openDB();
    const tx = db.transaction(store, mode);
    const os = tx.objectStore(store);
    const result = await fn(os, tx);
    if (mode !== "readonly") await txDone(tx);
    return result;
  }

  return {
    kind: "indexeddb",
    openDB,

    get(store, key) {
      return withStore(store, "readonly", (os) => requestToPromise(os.get(key)));
    },

    getAll(store) {
      return withStore(store, "readonly", (os) => requestToPromise(os.getAll()));
    },

    count(store) {
      return withStore(store, "readonly", (os) => requestToPromise(os.count()));
    },

    put(store, value) {
      return withStore(store, "readwrite", async (os) => {
        await requestToPromise(os.put(value));
        return value;
      });
    },

    add(store, value) {
      return withStore(store, "readwrite", async (os) => {
        const key = await requestToPromise(os.add(value));
        return key;
      });
    },

    del(store, key) {
      return withStore(store, "readwrite", async (os) => {
        await requestToPromise(os.delete(key));
        return true;
      });
    },

    clear(store) {
      return withStore(store, "readwrite", async (os) => {
        await requestToPromise(os.clear());
        return true;
      });
    },

    /** Mehrere Schreibvorgänge in genau einer Transaktion (atomar). */
    async putMany(store, values) {
      assertStore(store);
      const db = await openDB();
      const tx = db.transaction(store, "readwrite");
      const os = tx.objectStore(store);
      for (const value of values) os.put(value);
      await txDone(tx);
      return values.length;
    },

    /** Kompakter Zähler im stats-Store (z. B. verarbeitete Aufgaben). */
    async bump(key, by = 1) {
      const current = (await this.get("stats", key)) || { key, value: 0 };
      const next = { key, value: (current.value || 0) + by, updatedAt: Date.now() };
      await this.put("stats", next);
      return next.value;
    },
  };
}

/** In-Memory-Adapter mit identischer API – für Node-Tests und Fallback. */
export function createMemoryStorage() {
  const data = new Map();
  for (const store of STORE_NAMES) data.set(store, new Map());
  const counters = new Map();

  const bucket = (store) => {
    assertStore(store);
    return data.get(store);
  };

  function nextId(store) {
    const next = (counters.get(store) || 0) + 1;
    counters.set(store, next);
    return next;
  }

  return {
    kind: "memory",
    openDB: async () => true,

    async get(store, key) {
      const value = bucket(store).get(key);
      return value === undefined ? undefined : structuredClone(value);
    },

    async getAll(store) {
      return [...bucket(store).values()].map((value) => structuredClone(value));
    },

    async count(store) {
      return bucket(store).size;
    },

    async put(store, value) {
      const keyPath = STORES[store].keyPath;
      const record = structuredClone(value);
      if (record[keyPath] === undefined) record[keyPath] = nextId(store);
      bucket(store).set(record[keyPath], record);
      return structuredClone(record);
    },

    async add(store, value) {
      const record = structuredClone(value);
      const keyPath = STORES[store].keyPath;
      if (record[keyPath] === undefined) record[keyPath] = nextId(store);
      bucket(store).set(record[keyPath], record);
      return record[keyPath];
    },

    async del(store, key) {
      return bucket(store).delete(key);
    },

    async clear(store) {
      bucket(store).clear();
      return true;
    },

    async putMany(store, values) {
      for (const value of values) await this.put(store, value);
      return values.length;
    },

    async bump(key, by = 1) {
      const current = (await this.get("stats", key)) || { key, value: 0 };
      const next = { key, value: (current.value || 0) + by, updatedAt: Date.now() };
      await this.put("stats", next);
      return next.value;
    },
  };
}

let sharedStorage = null;

/** Wählt automatisch IndexedDB (Browser/Worker) oder Memory (Node). */
export function getStorage() {
  if (sharedStorage) return sharedStorage;
  sharedStorage = typeof indexedDB !== "undefined" ? createIDBStorage() : createMemoryStorage();
  return sharedStorage;
}
