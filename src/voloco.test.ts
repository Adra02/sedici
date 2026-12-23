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
    expect(shouldSyncPlayheadState(0, 250)).toBe(false);
    expect(shouldSyncPlayheadState(0, 1000)).toBe(true);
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

describe('ZENO 2.9 design Voloco, home intatta', () => {
  it('timeline Voce 1-4 + Beat, menu layer Voloco, niente generati/punch/generi/tecnica', () => {
    for (const label of ['Timeline Vocals 1-4 e Beat', 'Vocals ${i + 1}', '>Beat<',
      'FX &amp; Volume', 'Time Shift', 'Fade', 'Copy', 'Denoise Voice', 'Remove',
      'Modern Rap I', 'Modern Rap II', 'Jazz', 'Custom', 'Save As · Salva preset'])
      expect(studio, label).toContain(label);
    // Catena visibile in ordine Voloco: FX/Compressor/EQ/Echo/Reverb/Volume.
    const chain = ['>FX<', 'Compressor · Compressore', "fxChainSlider('eq', 'EQ'",
      "chainSlider('delay', 'Echo'", "chainSlider('reverb', 'Reverb · Riverbero'", 'label="Volume"'];
    const positions = chain.map(x => studio.indexOf(x));
    expect(positions.every(x => x >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    // Auto-Tune visibile: Key/Scale auto+manuale, Amount 100, Hard/Natural, Retune.
    for (const label of ['Key &amp; Scale', 'Key · Tonalità', 'Scale · Scala', 'Automatica ·',
      'Pitch correction strength', 'Hard Tune', 'Natural Tune', 'Retune · Velocità',
      'Auto Mix', 'Auto Master', 'Livelli', 'Mute', 'Solo'])
      expect(studio, label).toContain(label);
    // Export Voloco WAV/AAC/Stem, un solo pannello.
    for (const label of ["exportAudio('wav')", "exportAudio('aac')", "exportAudio('stems')",
      '⬇ WAV', '⬇ AAC', '⬇ Stem'])
      expect(studio, label).toContain(label);
    // Eliminati dalla UI: doppie/sporche generate, punch-in, preset
    // generi, effetti extra, pannelli tecnica/avanzate nascosti.
    for (const dead of ['Punch-in', 'Punch dal punto', 'GENRE_PRESETS', 'Trap professionale',
      'Crea doppia voce', 'Crea le sporche', 'Armonie create', 'Armonizzatore',
      'Backverb', 'Stutter', 'Chorus', 'Vocoder', 'Flanger', 'Phaser', 'Tremolo',
      'Grafico note', 'className="advanced"', 'plugin-dock', 'editorPanel',
      'Doppia registrata', 'Sporche registrate', 'Cambio voce'])
      expect(studio, dead).not.toContain(dead);
    // Render sanitizzato: layer generati muti, produzione generata off.
    expect(studio).toContain('doubles: false, sporche: false, harmonies: false');
    expect(studio).toContain("generatedKind !== 'originale') t.muted = true");
    // Integrazione DSP: preset veri da vocalPresets, fx creativi mai
    // strippati, slider catena cancellano chain+vocalPreset.
    expect(studio).toContain("from './vocalPresets'");
    expect(studio).toContain('applyDspPreset(d, preset.dspId, t.id)');
    expect(studio).toContain('isChainFxKey(key)');
    expect(studio).toContain('Modifica proporzionale della chain');
    expect(studio).toContain('vocoder, chorus, talkbox');
    expect(css).toContain('.voloco29 .voloco-timeline .track-row{grid-template-columns:104px 1fr');
    expect(css).toContain('.preset-list{display:grid');
    expect(studio).toContain('vocal-controls');
    expect(studio).toContain('preset-bar');
    expect(css).toContain('.vocal-chain{display:grid;grid-template-columns:repeat(5');
    expect(css).toContain('.voloco29 .record-controls{display:grid;grid-template-columns:1fr auto 1fr');
  });

  it('Demo già fatta senza layer generati, blocco note extra resta', () => {
    expect(remix).toContain('doubles: false, sporche: false, harmonies: false');
    expect(remix).not.toContain('Creo doppie, sporche e armonie');
    expect(remix).not.toContain('-doppie.wav');
    expect(remix).toContain('Scarica traccia AAC');
    expect(remix).toContain('Produci tutto automaticamente');
    expect(online).toContain('Upload blocchi in parallelo (3 alla volta)');
    for (const kept of ['Blocco note + rimario', 'Rimario offline', 'preset-list', 'Testo dal Blocco note'])
      expect(studio, kept).toContain(kept);
  });
});

describe('ZENO 2.9 design Voloco da screenshot ufficiali', () => {
  it('nero piatto, timeline enorme playhead centrale, Vocals 1 + Add Layer, record rosso cuffie/Add Beat', () => {
    for (const label of ['Add Layer', 'Add Beat', 'headphones', 'center-playhead', 'timeline-spacer',
      'head-segment', 'Lyrics blocco note', 'key-gear', 'edit-icon-row', 'Record More', 'Continue →'])
      expect(studio, label).toContain(label);
    expect(studio).toContain('tl.scrollLeft = Math.max(0, 104 + pos * zoomRef.current - tl.clientWidth / 2)');
    expect(css).toContain('body{background:#000}');
    expect(css).toContain('--voloco-blue:#3b82f6');
    expect(css).toContain('--voloco-red:#e10600');
    expect(css).toContain('.voloco29 .voloco-timeline{position:relative;height:min(54dvh,560px)');
    expect(css).toContain('.center-playhead{position:absolute;left:50%');
    expect(css).toContain('background:var(--voloco-red)');
    // Niente neon lime nel design 2.9 Studio.
    const css29 = css.slice(css.indexOf('ZENO 2.9'));
    expect(css29).not.toContain('--lime');
    expect(css29).not.toContain('#b7ff2e');
  });

  it('catena 5 cerchi, Live Vocals sheet, Key & Scale ruote', () => {
    for (const label of ['chain-circle', 'Live Vocals', 'bottom-sheet live-vocals',
      'Pitch correction strength', 'Hard Tune', 'Natural Tune', 'preset-chip',
      'Key &amp; Scale', 'Automatic', 'key-wheels', 'wheel-item', 'Major Pentatonic',
      'Minor Pentatonic', "'C#/Db'", 'voloco-switch', 'sheet-grabber'])
      expect(studio, label).toContain(label);
    expect(css).toContain('.chain-circle{display:grid;place-items:center;width:58px;height:58px;border-radius:50%');
    expect(css).toContain('.voloco29 .chain-slot.selected .chain-circle{background:var(--voloco-blue)');
    expect(css).toContain('.bottom-sheet{width:min(860px,100%)');
    expect(css).toContain('scroll-snap-type:y mandatory');
    // Fix Auto-Tune 2.8 intatto: Amount globale nel DSP.
    const fx = readFileSync('src/studioFx.ts', 'utf8');
    expect(fx).toContain('Pitch Correction Strength globale');
  });
});
