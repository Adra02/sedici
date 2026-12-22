import { describe, expect, test } from 'vitest';
import {
  assembleSharedAudio,
  base64ToBytes,
  clearSharedAudio,
  getPendingSharedAudio,
  onSharedAudio,
  parseSharedAudioPending,
  readSharedAudioFile,
  SHARED_AUDIO_CHUNK_BYTES,
  sharedAudioAvailable,
  type SharedAudioChunkReader,
  type SharedAudioMeta,
} from './shareImport';

const meta = (size: number): SharedAudioMeta => ({
  id: 'abcd1234-ef56-7890',
  name: 'beat condiviso.mp3',
  mime: 'audio/mpeg',
  size,
});

function mockReader(data: Uint8Array, calls?: Array<[number, number]>): SharedAudioChunkReader {
  return async (_id, offset, length) => {
    calls?.push([offset, length]);
    const slice = data.subarray(offset, Math.min(data.length, offset + length));
    let binary = '';
    for (let i = 0; i < slice.length; i += 0x8000) {
      binary += String.fromCharCode(...slice.subarray(i, i + 0x8000));
    }
    return {
      base64: btoa(binary),
      bytesRead: slice.length,
      eof: offset + slice.length >= data.length,
    };
  };
}

describe('parseSharedAudioPending', () => {
  test('accetta file validi ed errori, normalizza mime', () => {
    const parsed = parseSharedAudioPending({
      files: [
        { id: 'abcd1234-ef56', name: 'voce.opus', mime: 'Audio/OGG', size: 1234.9 },
        { id: 'wxyz9876-1234', name: 'beat.wav', size: 99 },
      ],
      errors: ['  un file troppo grande  ', 42, ''],
    });
    expect(parsed.files).toEqual([
      { id: 'abcd1234-ef56', name: 'voce.opus', mime: 'audio/ogg', size: 1234 },
      { id: 'wxyz9876-1234', name: 'beat.wav', mime: 'audio/mpeg', size: 99 },
    ]);
    expect(parsed.errors).toEqual(['un file troppo grande']);
  });

  test('scarta voci malformate, duplicati e dimensioni fuori limite', () => {
    const parsed = parseSharedAudioPending({
      files: [
        { id: '../etc/passwd', name: 'x.mp3', mime: 'audio/mpeg', size: 10 },
        { id: 'abcd1234-ef56', name: '', mime: 'audio/mpeg', size: 10 },
        { id: 'abcd1234-ef56', name: 'vuoto.mp3', mime: 'audio/mpeg', size: 0 },
        { id: 'abcd1234-ef56', name: 'enorme.mp3', mime: 'audio/mpeg', size: 251 * 1024 * 1024 },
        { id: 'abcd1234-ef56', name: 'ok.mp3', mime: 'audio/mpeg', size: 10 },
        { id: 'abcd1234-ef56', name: 'doppione.mp3', mime: 'audio/mpeg', size: 10 },
        null,
        'stringa',
      ],
      errors: 'non un array',
    });
    expect(parsed.files).toEqual([
      { id: 'abcd1234-ef56', name: 'ok.mp3', mime: 'audio/mpeg', size: 10 },
    ]);
    expect(parsed.errors).toEqual([]);
  });

  test('risposte vuote o non oggetto danno liste vuote', () => {
    expect(parseSharedAudioPending(null)).toEqual({ files: [], errors: [] });
    expect(parseSharedAudioPending(undefined)).toEqual({ files: [], errors: [] });
    expect(parseSharedAudioPending({})).toEqual({ files: [], errors: [] });
    expect(parseSharedAudioPending('x')).toEqual({ files: [], errors: [] });
  });
});

describe('base64ToBytes', () => {
  test('decodifica con padding e spazi', () => {
    expect([...base64ToBytes('aGVsbG8=')]).toEqual([...new TextEncoder().encode('hello')]);
    expect([...base64ToBytes(' aGVs\nbG8= ')]).toEqual([...new TextEncoder().encode('hello')]);
    expect(base64ToBytes('').length).toBe(0);
  });

  test('base64 corrotto da errore chiaro', () => {
    expect(() => base64ToBytes('!!!non-base64!!!')).toThrow(/corrotto/);
  });
});

describe('assembleSharedAudio', () => {
  test('assembla piu chunk in ordine con progresso fino a 1', async () => {
    const size = SHARED_AUDIO_CHUNK_BYTES * 2 + 123;
    const data = new Uint8Array(size);
    for (let i = 0; i < size; i++) data[i] = i % 251;
    const calls: Array<[number, number]> = [];
    const progress: number[] = [];
    const blob = await assembleSharedAudio(meta(size), mockReader(data, calls), r => progress.push(r));
    expect(blob.size).toBe(size);
    expect(blob.type).toBe('audio/mpeg');
    const roundTrip = new Uint8Array(await blob.arrayBuffer());
    const checksum = (bytes: Uint8Array) => {
      let sum = 0;
      for (let i = 0; i < bytes.length; i += 997) sum = (sum + bytes[i] * (i + 1)) % 1000000007;
      return sum;
    };
    expect(checksum(roundTrip)).toBe(checksum(data));
    expect(roundTrip[0]).toBe(data[0]);
    expect(roundTrip[size - 1]).toBe(data[size - 1]);
    expect(roundTrip[SHARED_AUDIO_CHUNK_BYTES]).toBe(data[SHARED_AUDIO_CHUNK_BYTES]);
    expect(calls).toEqual([
      [0, SHARED_AUDIO_CHUNK_BYTES],
      [SHARED_AUDIO_CHUNK_BYTES, SHARED_AUDIO_CHUNK_BYTES],
      [SHARED_AUDIO_CHUNK_BYTES * 2, 123],
    ]);
    expect(progress[progress.length - 1]).toBe(1);
    expect(progress.every((r, i) => i === 0 || r >= progress[i - 1])).toBe(true);
  });

  test('file piccolo in un solo chunk', async () => {
    const data = new TextEncoder().encode('fake mp3');
    const blob = await assembleSharedAudio(meta(data.length), mockReader(data));
    expect(await blob.text()).toBe('fake mp3');
  });

  test('chunk troncato, bloccato o incoerente da errore chiaro', async () => {
    const truncated: SharedAudioChunkReader = async () => ({
      base64: btoa('abc'), bytesRead: 3, eof: true,
    });
    await expect(assembleSharedAudio(meta(10), truncated)).rejects.toThrow(/troncato/);

    const stuck: SharedAudioChunkReader = async () => ({ base64: '', bytesRead: 0, eof: false });
    await expect(assembleSharedAudio(meta(10), stuck)).rejects.toThrow(/bloccata/);

    const lying: SharedAudioChunkReader = async () => ({
      base64: btoa('abc'), bytesRead: 9, eof: true,
    });
    await expect(assembleSharedAudio(meta(10), lying)).rejects.toThrow(/incompleto/);

    const oversized: SharedAudioChunkReader = async () => ({
      base64: btoa('0123456789!'), bytesRead: 11, eof: true,
    });
    await expect(assembleSharedAudio(meta(10), oversized)).rejects.toThrow(/piu' grande/);
  });

  test('meta non valida rifiutata prima di leggere', async () => {
    const reader = mockReader(new Uint8Array(4));
    await expect(assembleSharedAudio({ ...meta(4), id: '../x' }, reader))
      .rejects.toThrow(/Identificativo/);
    await expect(assembleSharedAudio(meta(0), reader)).rejects.toThrow(/dimensione/);
  });
});

describe('web senza plugin nativo', () => {
  test('non disponibile, pending vuoto, listener e clear no-op', async () => {
    expect(sharedAudioAvailable()).toBe(false);
    await expect(getPendingSharedAudio()).resolves.toEqual({ files: [], errors: [] });
    const off = onSharedAudio(() => { throw new Error('non deve chiamare'); });
    expect(typeof off).toBe('function');
    off();
    await expect(clearSharedAudio()).resolves.toBeUndefined();
    await expect(clearSharedAudio('abcd1234-ef56')).resolves.toBeUndefined();
  });

  test('readSharedAudioFile spiega il limite web', async () => {
    await expect(readSharedAudioFile(meta(10))).rejects.toThrow(/app Android/);
  });
});
