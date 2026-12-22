const open = () => new Promise<IDBDatabase>((ok, ko) => {
  const r = indexedDB.open('sedici', 3);
  r.onupgradeneeded = () => {
    const db = r.result;
    // Registrazione rimossa su richiesta: lo store takes viene eliminato, non nascosto.
    if (db.objectStoreNames.contains('takes')) db.deleteObjectStore('takes');
    ['beats', 'projects', 'versions'].forEach(n => db.objectStoreNames.contains(n) || db.createObjectStore(n, { keyPath: 'id' }));
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => ko(r.error);
  r.onblocked = () => ko(new Error('Archivio locale occupato da un’altra finestra: chiudila e riprova.'));
});
async function run<T>(store: string, mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await open();
  return new Promise<T>((ok, ko) => {
    const t = db.transaction(store, mode), r = op(t.objectStore(store));
    t.oncomplete = () => { db.close(); ok(r.result); };
    t.onabort = () => { db.close(); ko(t.error ?? new Error('Salvataggio locale non riuscito.')); };
    t.onerror = () => { db.close(); ko(t.error ?? new Error('Salvataggio locale non riuscito.')); };
  });
}
export type Store = 'beats' | 'projects' | 'versions';
export const all = <T>(s: Store) => run<T[]>(s, 'readonly', o => o.getAll());
export const get = <T>(s: Store, id: string) => run<T | undefined>(s, 'readonly', o => o.get(id));
export const putIn = (s: Store, v: object) => run(s, 'readwrite', o => o.put(v));
export const add = (s: Store, v: object) => run(s, 'readwrite', o => o.add(v));
export const remove = (s: Store, id: string) => run(s, 'readwrite', o => o.delete(id));
export const put = (v: object) => putIn('projects', v);
