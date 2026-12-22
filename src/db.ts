const open = () => new Promise<IDBDatabase>((ok, ko) => {
  const r = indexedDB.open('sedici', 5);
  r.onupgradeneeded = () => {
    const db = r.result;
    // Non eliminare mai store legacy con possibili take utente: resta leggibile/migrabile.
    ['beats', 'projects', 'versions', 'recordings', 'jobs'].forEach(n => db.objectStoreNames.contains(n) || db.createObjectStore(n, { keyPath: 'id' }));
  };
  r.onsuccess = () => {
    const db = r.result;
    db.onversionchange = () => db.close();
    ok(db);
  };
  r.onerror = () => ko(r.error);
  r.onblocked = () => ko(new Error('Archivio locale occupato da un’altra finestra: chiudila e riprova.'));
});
const queues = new Map<string, Promise<unknown>>();
async function run<T>(store: string, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const previous = queues.get(store) ?? Promise.resolve(); let release!: () => void; const gate = new Promise<void>(r=>{release=r}); queues.set(store, previous.then(()=>gate)); await previous.catch(()=>{}); try { return await runNow<T>(store, mode, op); } finally { release(); }
}
async function runNow<T>(store: string, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise<T>((ok, ko) => {
    let t: IDBTransaction; let r: IDBRequest;
    try { t = db.transaction(store, mode); r = op(t.objectStore(store)); }
    catch (e) { db.close(); ko(e); return; }
    r.onerror = () => { /* l'errore arriva anche sulla transazione */ };
    t.oncomplete = () => { db.close(); ok(r.result); };
    t.onabort = () => { db.close(); ko(t.error ?? new Error('Salvataggio locale non riuscito.')); };
    t.onerror = () => { db.close(); ko(t.error ?? new Error('Salvataggio locale non riuscito.')); };
  });
}
export type Store = 'beats' | 'projects' | 'versions' | 'recordings' | 'jobs';
export const all = <T>(s: Store) => run<T[]>(s, 'readonly', o => o.getAll());
export const get = <T>(s: Store, id: string) => run<T | undefined>(s, 'readonly', o => o.get(id));
export const putIn = (s: Store, v: object) => run(s, 'readwrite', o => o.put(v));
export const add = (s: Store, v: object) => run(s, 'readwrite', o => o.add(v));
export const remove = (s: Store, id: string) => run(s, 'readwrite', o => o.delete(id));
export const put = (v: object) => putIn('projects', v);
