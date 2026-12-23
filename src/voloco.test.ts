import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LatestWins, PLAY_BUDGET_MS, PLAY_LEAD_SEC, isSyntheticClickAfterPointer,
  playbackPosition, shouldSyncMeterState, shouldSyncPlayheadState,
  shouldSyncRenderProgress,
} from './transport';
import { renderInWorker } from './renderClient';
import { defaultTracks, normalizeProject } from './core';
import type { Pcm } from './audio';

const studio = readFileSync('src/Studio.tsx', 'utf8');
const css = readFileSync('src/style.css', 'utf8');
const remix = readFileSync('src/Remix.tsx', 'utf8');
const online = readFileSync('src/online.ts', 'utf8');

describe('ZENO 2.6 transport istantaneo simulato', () => {
  it('play schedulato a +8ms, pausa sincrona con posizione precisa, sotto budget 100ms', () => {
    // Clock audio simulato: handler pointerdown -> start(+8ms) -> pausa.
    let audioNow = 10;
    const anchor = { startedAt: audioNow + PLAY_LEAD_SEC, startPos: 42 };
    expect(PLAY_LEAD_SEC * 1000).toBeGreaterThanOrEqual(5);
    expect(PLAY_LEAD_SEC * 1000).toBeLessThanOrEqual(10);
    audioNow += 1.25;
    const pausedAt = playbackPosition(anchor, audioNow, 42, 180);
    expect(pausedAt).toBeCloseTo(43.242, 3);
    // 2000 toggle play/pausa simulati: costo handler medio << budget.
    const t0 = performance.now();
    let pos = 0;
    for (let i = 0; i < 2000; i++) {
      const a = { startedAt: i + PLAY_LEAD_SEC, startPos: pos };
      pos = playbackPosition(a, i + 0.5, pos, 180);
    }
    const perToggleMs = (performance.now() - t0) / 2000;
    expect(perToggleMs).toBeLessThan(PLAY_BUDGET_MS / 10);
  });

  it('playhead/meter/progresso fuori da React: stato throttled', () => {
    expect(shouldSyncPlayheadState(0, 100)).toBe(false);
    expect(shouldSyncPlayheadState(0, 250)).toBe(true);
    expect(shouldSyncPlayheadState(0, 10, true)).toBe(true);
    expect(shouldSyncMeterState(0, 50)).toBe(false);
    expect(shouldSyncMeterState(0, 100)).toBe(true);
    expect(shouldSyncRenderProgress(0, 100, 0.5)).toBe(false);
    expect(shouldSyncRenderProgress(0, 100, 1)).toBe(true);
    expect(isSyntheticClickAfterPointer(1000, 1200)).toBe(true);
    expect(isSyntheticClickAfterPointer(1000, 2000)).toBe(false);
    expect(studio).toContain("new AudioContext({ latencyHint: 'interactive' })");
    expect(studio).toContain('ctx.currentTime + PLAY_LEAD_SEC');
    expect(studio).toContain('onPointerDown={e => {');
    expect(studio).toContain('paintPlayhead(clamped)');
    expect(studio).not.toContain('setPlayhead(Math.max(0, Math.min(duration, pos)))');
  });
});

describe('render background latest-wins cancellabile', () => {
  it('stress: 25 richieste rapide, solo ultima vince, precedenti abortite', async () => {
    const gate = new LatestWins();
    const results: string[] = [];
    const jobs = Array.from({ length: 25 }, (_, i) => {
      const { token, signal } = gate.begin();
      return new Promise<void>(resolve => {
        const timer = setTimeout(() => {
          if (gate.isCurrent(token)) results.push(`done-${i}`);
          resolve();
        }, 5);
        signal.addEventListener('abort', () => {
          clearTimeout(timer); results.push(`abort-${i}`); resolve();
        }, { once: true });
      });
    });
    await Promise.all(jobs);
    expect(results.filter(r => r.startsWith('done'))).toEqual(['done-24']);
    expect(results.filter(r => r.startsWith('abort'))).toHaveLength(24);
  });

  it('worker: abort termina davvero il worker, risultato con PCM trasferito', async () => {
    const terminated: number[] = [];
    class FakeWorker {
      onmessage: ((e: MessageEvent) => void) | null = null;
      onerror: ((e: ErrorEvent) => void) | null = null;
      constructor(private url: URL) { void url; }
      postMessage(msg: { id: number }) {
        setTimeout(() => this.onmessage?.({
          data: {
            id: msg.id, type: 'done',
            result: {
              pcm: { sampleRate: 44100, channels: [new Float32Array([0.1]), new Float32Array([0.1])] },
              analysis: {}, loudness: { before: {}, after: {} }, tail: 0,
            },
          },
        } as MessageEvent), 30);
      }
      terminate() { terminated.push(1); }
    }
    const original = globalThis.Worker;
    // @ts-expect-error fake worker per test
    globalThis.Worker = FakeWorker;
    try {
      const project = normalizeProject({
        id: 'p', title: 'T', beatId: 'b', bpm: 140, offset: 0, key: '', text: '',
        material: { filo: '', immagini: '', direzioni: '', frasi: '', note: '' },
        tracks: defaultTracks(), beatVolume: 0.9, beatPan: 0,
        createdAt: 1, updatedAt: 1,
      } as never);
      const pcm: Pcm = { sampleRate: 44100, channels: [new Float32Array(10), new Float32Array(10)] };
      const controller = new AbortController();
      const job = renderInWorker(
        { project, beat: pcm, sources: new Map(), duration: 1, mode: 'mix' },
        controller.signal,
      );
      controller.abort();
      await expect(job).rejects.toMatchObject({ name: 'AbortError' });
      expect(terminated.length).toBeGreaterThanOrEqual(1);
      const ok = await renderInWorker(
        { project, beat: pcm, sources: new Map(), duration: 1, mode: 'mix' },
      );
      expect(ok.pcm.channels[0][0]).toBeCloseTo(0.1);
      // Originale non staccato dal transfer: copia trasferita.
      expect(pcm.channels[0].length).toBe(10);
    } finally {
      globalThis.Worker = original;
    }
    expect(studio).toContain('renderInWorker(renderArgs, controller.signal, onProgress)');
    expect(studio).toContain('previewRenderRef.current.adopt(controller)');
    expect(studio).toContain('syncLiveGains()');
  });
});

describe('editor Voloco semplice, niente duplicazioni', () => {
  it('waveform grande, preset alto, plugin basso icone grandi, avanzate richiudibili', () => {
    const editor = studio.slice(studio.indexOf("{tab === 'editor'"));
    expect(editor.indexOf('{editorWaveform}')).toBeLessThan(editor.indexOf('{studioPanel}'));
    expect(studio.indexOf('preset-strip')).toBeLessThan(studio.indexOf('plugin-dock'));
    for (const label of ['Auto-Tune', 'Voce', 'Effetti', 'Armonie', 'Mix'])
      expect(studio).toContain(`'${label}'`);
    expect(css).toContain('.plugin-dock button span{font-size:1.55rem');
    expect(css).toContain('.voloco-wave-body{');
    expect(studio.match(/className="advanced"/g)?.length).toBeGreaterThanOrEqual(6);
    // Un solo export visibile + un solo A/B.
    expect(studio.split('Scarica traccia WAV').length - 1).toBe(1);
    expect(studio).not.toContain('studio-ab');
    expect(studio).not.toContain('>Mix WAV</button>');
    // Pannelli morti eliminati.
    for (const dead of ['alignmentPanel', 'voiceTrainingPanel', 'attackPanel',
      'beatEditorPanel', 'finalCheckPanel', 'Pannello Delay', 'Pannello Riverbero'])
      expect(studio).not.toContain(dead);
    // Bottom nav corretta: 3 sezioni.
    expect(css).toContain('.bottom-nav{grid-template-columns:repeat(3,minmax(0,1fr))}');
    expect(css).toContain('backdrop-filter:none');
  });

  it('funzioni approvate mantenute', () => {
    for (const kept of ['Blocco note + rimario', 'Rimario offline', '● Registra',
      'Punch-in scelto', 'Doppie', 'Sporche', 'Armonie registrate',
      'preset-strip', 'Scarica traccia WAV', 'Scarica traccia MP3'])
      expect(studio).toContain(kept);
    expect(remix).toContain('Produci tutto automaticamente');
    expect(remix).toContain('downloadManyOnline');
    expect(online).toContain('Upload blocchi in parallelo (3 alla volta)');
  });
});
