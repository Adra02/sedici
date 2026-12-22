const open = () => new Promise<IDBDatabase>((ok, ko) => {
  const r = indexedDB.open('sedici', 4);
  r.onupgradeneeded = () => {
    const db = r.result;
    // V2: registrazioni grezze in recordings; il vecchio store takes resta eliminato.
    if (db.objectStoreNames.contains('takes')) db.deleteObjectStore('takes');
    ['beats', 'projects', 'versions', 'recordings'].forEach(n => db.objectStoreNames.contains(n) || db.createObjectStore(n, { keyPath: 'id' }));
  };
  r.onsuccess = () => {
    const db = r.result;
    db.onversionchange = () => db.close();
    ok(db);
  };
  r.onerror = () => ko(r.error);
  r.onblocked = () => ko(new Error('Archivio locale occupato da un’altra finestra: chiudila e riprova.'));
});
async function run<T>(store: string, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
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
export type Store = 'beats' | 'projects' | 'versions' | 'recordings';
export const all = <T>(s: Store) => run<T[]>(s, 'readonly', o => o.getAll());
export const get = <T>(s: Store, id: string) => run<T | undefined>(s, 'readonly', o => o.get(id));
export const putIn = (s: Store, v: object) => run(s, 'readwrite', o => o.put(v));
export const add = (s: Store, v: object) => run(s, 'readwrite', o => o.add(v));
export const remove = (s: Store, id: string) => run(s, 'readwrite', o => o.delete(id));
export const put = (v: object) => putIn('projects', v);
