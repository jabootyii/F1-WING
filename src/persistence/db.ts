/** Minimal promise wrapper around IndexedDB. */
const NAME = 'strata';
/** 1: working copy, versions, pins. 2: named projects. Nothing from version 1 is removed. */
const VERSION = 2;
const STORES = ['kv', 'versions', 'pins', 'projects'] as const;
export type StoreName = (typeof STORES)[number];

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  return (opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, VERSION);
    req.onupgradeneeded = () => {
      for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
    };
    req.onblocked = () => { opening = null; reject(new Error('Another tab holds an older version of this app. Close it and reload.')); };
    req.onsuccess = () => {
      const db = req.result;
      // Let a newer version of the app upgrade in another tab, and reconnect here on the next call.
      db.onversionchange = () => { db.close(); opening = null; };
      db.onclose = () => { opening = null; };
      resolve(db);
    };
    req.onerror = () => { opening = null; reject(req.error); };
  }));
}

async function run<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('The browser refused to store this.'));
  });
}

export const db = {
  get: <T>(store: StoreName, key: string) => run<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>),
  put: (store: StoreName, key: string, value: unknown) => run(store, 'readwrite', (s) => s.put(value, key)),
  remove: (store: StoreName, key: string) => run(store, 'readwrite', (s) => s.delete(key)),
  all: <T>(store: StoreName) => run<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>),
  /** Read, decide and write in one transaction, so two tabs cannot interleave. Return undefined to write nothing. */
  async update<T, R>(store: StoreName, key: string, fn: (old: T | undefined) => { value?: T; result: R }): Promise<R> {
    const d = await open();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(store, 'readwrite');
      const s = tx.objectStore(store);
      let result: R;
      const req = s.get(key) as IDBRequest<T | undefined>;
      req.onsuccess = () => {
        try { const o = fn(req.result); result = o.result; if (o.value !== undefined) s.put(o.value, key); } catch (e) { tx.abort(); reject(e); }
      };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error('The browser refused to store this.'));
    });
  },
};
