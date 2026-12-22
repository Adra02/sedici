import { Capacitor, registerPlugin } from '@capacitor/core';

/**
 * Import audio condivisi da altre app Android (WhatsApp, Telegram, File).
 *
 * Integrazione consigliata nel parent:
 *   const off = onSharedAudio((files, errors) => { ... });
 *   const { files, errors } = await getPendingSharedAudio(); // avvio a freddo
 * Registrare prima il listener e poi leggere i pending: a freddo l'evento
 * puo' non arrivare (listener non ancora pronto) ma getPendingSharedAudio
 * aspetta la copia in cache e restituisce la lista completa; a caldo
 * (onNewIntent) arriva l'evento 'sharedAudio'. Deduplicare per `id`.
 * Dopo aver importato un file: clearSharedAudio(id). Gli `errors` restano
 * finche' non si chiama clearSharedAudio() senza id (dopo averli mostrati
 * e aver importato/cancellato i file pending).
 * In web tutto e' vuoto/non disponibile, senza crash.
 */

export type SharedAudioMeta = {
  id: string;
  name: string;
  mime: string;
  size: number;
};

export type SharedAudioPending = {
  files: SharedAudioMeta[];
  errors: string[];
};

export type SharedAudioChunk = {
  base64: string;
  bytesRead: number;
  eof: boolean;
};

type SediciSharePlugin = {
  getPendingSharedAudio(): Promise<unknown>;
  readSharedAudioChunk(options: { id: string; offset: number; length: number }): Promise<SharedAudioChunk>;
  clearSharedAudio(options?: { id?: string }): Promise<{ cleared: number }>;
  addListener(
    event: 'sharedAudio',
    listener: (event: unknown) => void,
  ): Promise<{ remove: () => Promise<void> }>;
};

const NativeShare = registerPlugin<SediciSharePlugin>('SediciShare');

/** Chunk richiesti al nativo: piccoli per il bridge Capacitor (base64 ~128 KB). */
export const SHARED_AUDIO_CHUNK_BYTES = 96 * 1024;
export const SHARED_AUDIO_MAX_FILES = 20;
export const SHARED_AUDIO_MAX_FILE_BYTES = 250 * 1024 * 1024;

export function sharedAudioAvailable(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('SediciShare');
  } catch {
    return false;
  }
}

/** Valida la risposta nativa: scarta voci malformate, deduplica per id. */
export function parseSharedAudioPending(raw: unknown): SharedAudioPending {
  const files: SharedAudioMeta[] = [];
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { files, errors };
  const record = raw as Record<string, unknown>;
  if (Array.isArray(record.files)) {
    const seen = new Set<string>();
    for (const item of record.files) {
      if (!item || typeof item !== 'object') continue;
      const file = item as Record<string, unknown>;
      const id = typeof file.id === 'string' ? file.id.trim() : '';
      const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : '';
      const mime = typeof file.mime === 'string' && file.mime.trim()
        ? file.mime.trim().toLowerCase()
        : 'audio/mpeg';
      const size = typeof file.size === 'number' && Number.isFinite(file.size)
        ? Math.floor(file.size)
        : -1;
      if (!/^[A-Za-z0-9_-]{8,64}$/.test(id) || seen.has(id)) continue;
      if (!name || size <= 0 || size > SHARED_AUDIO_MAX_FILE_BYTES) continue;
      seen.add(id);
      files.push({ id, name, mime, size });
      if (files.length >= SHARED_AUDIO_MAX_FILES) break;
    }
  }
  if (Array.isArray(record.errors)) {
    for (const error of record.errors) {
      if (typeof error === 'string' && error.trim()) errors.push(error.trim());
    }
  }
  return { files, errors };
}

export async function getPendingSharedAudio(): Promise<SharedAudioPending> {
  if (!sharedAudioAvailable()) return { files: [], errors: [] };
  return parseSharedAudioPending(await NativeShare.getPendingSharedAudio());
}

/**
 * Listener per gli share a caldo (app gia' aperta). Restituisce la funzione
 * di unsubscribe; in web e' un no-op. Il callback riceve la lista pending
 * completa al momento dell'evento (deduplicare per id) e gli errori.
 */
export function onSharedAudio(
  callback: (files: SharedAudioMeta[], errors: string[]) => void,
): () => void {
  if (!sharedAudioAvailable()) return () => {};
  let removed = false;
  let handle: { remove: () => Promise<void> } | null = null;
  NativeShare.addListener('sharedAudio', event => {
    const { files, errors } = parseSharedAudioPending(event);
    callback(files, errors);
  })
    .then(listener => {
      handle = listener;
      if (removed) void listener.remove().catch(() => {});
    })
    .catch(() => {});
  return () => {
    removed = true;
    if (handle) void handle.remove().catch(() => {});
    handle = null;
  };
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    throw new Error('Chunk audio condiviso corrotto (base64 non valido)');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export type SharedAudioChunkReader = (
  id: string,
  offset: number,
  length: number,
) => Promise<SharedAudioChunk>;

/**
 * Assembla i chunk base64 in un Blob. Reader iniettabile per i test.
 * onProgress riceve la frazione 0..1 (1 solo a file completo e verificato).
 */
export async function assembleSharedAudio(
  meta: SharedAudioMeta,
  readChunk: SharedAudioChunkReader,
  onProgress?: (ratio: number) => void,
): Promise<Blob> {
  if (!meta || !/^[A-Za-z0-9_-]{8,64}$/.test(meta.id)) {
    throw new Error('Identificativo audio condiviso non valido');
  }
  if (!Number.isFinite(meta.size) || meta.size <= 0 || meta.size > SHARED_AUDIO_MAX_FILE_BYTES) {
    throw new Error(`«${meta.name || 'file condiviso'}» ha una dimensione non valida`);
  }
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    const length = Math.min(SHARED_AUDIO_CHUNK_BYTES, meta.size - offset);
    const chunk = await readChunk(meta.id, offset, length);
    if (!chunk || typeof chunk.base64 !== 'string'
        || typeof chunk.bytesRead !== 'number' || typeof chunk.eof !== 'boolean') {
      throw new Error(`Risposta nativa non valida leggendo «${meta.name}»`);
    }
    const bytes = base64ToBytes(chunk.base64);
    if (bytes.length !== chunk.bytesRead) {
      throw new Error(`Chunk incompleto leggendo «${meta.name}»: riprova a condividerlo`);
    }
    if (chunk.bytesRead === 0 && !chunk.eof) {
      throw new Error(`Lettura bloccata di «${meta.name}»: riprova a condividerlo`);
    }
    if (offset + chunk.bytesRead > meta.size) {
      throw new Error(`«${meta.name}» e' piu' grande del dichiarato: non l'ho importato`);
    }
    if (bytes.length) parts.push(bytes);
    offset += chunk.bytesRead;
    if (chunk.eof) break;
    if (offset >= meta.size) {
      throw new Error(`«${meta.name}» risulta troncato: riprova a condividerlo dall'altra app`);
    }
    onProgress?.(Math.min(0.99, offset / meta.size));
  }
  if (offset !== meta.size) {
    throw new Error(`«${meta.name}» risulta troncato (${offset} di ${meta.size} byte):`
      + ' riprova a condividerlo dall\'altra app');
  }
  onProgress?.(1);
  return new Blob(parts as BlobPart[], { type: meta.mime || 'audio/mpeg' });
}

/** Legge un audio condiviso dalla cache nativa e lo restituisce come File. */
export async function readSharedAudioFile(
  meta: SharedAudioMeta,
  onProgress?: (ratio: number) => void,
): Promise<File> {
  if (!sharedAudioAvailable()) {
    throw new Error('Gli audio condivisi si importano solo nell’app Android:'
      + ' in anteprima web non sono disponibili.');
  }
  const blob = await assembleSharedAudio(
    meta,
    (id, offset, length) => NativeShare.readSharedAudioChunk({ id, offset, length }),
    onProgress,
  );
  return new File([blob], meta.name, {
    type: meta.mime || blob.type || 'audio/mpeg',
    lastModified: Date.now(),
  });
}

/** Senza id cancella tutti i pending e gli errori; in web e' un no-op. */
export async function clearSharedAudio(id?: string): Promise<void> {
  if (!sharedAudioAvailable()) return;
  await NativeShare.clearSharedAudio(id ? { id } : {});
}
