import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adtsHeader, assertExportFile, encodeAac, encodeMp3, encodeWav, type Pcm } from './audio';

const studio = readFileSync('src/Studio.tsx', 'utf8');
const remix = readFileSync('src/Remix.tsx', 'utf8');
const css = readFileSync('src/style.css', 'utf8');

describe('app finale: solo blocco note+rimario, Registra, Demo automatica, Editor', () => {
  it('Studio: tre sezioni visibili, rimario nel blocco note, plugin in Editor', () => {
    expect(studio).toContain("['scrivi', '✎', 'Blocco note'], ['registra', '●', 'Registra'], ['editor', '◆', 'Editor']");
    expect(studio).not.toContain("tab === 'beat'");
    expect(studio).not.toContain("{tab === 'strumenti'");
    expect(studio).not.toContain('>Strumenti</button>');
    expect(studio).not.toContain('Assistente locale guidato');
    expect(studio).not.toContain('Materiale del brano');
    expect(studio).not.toContain('Importa testo sul beat');
    expect(studio).not.toContain('Versioni, export e backup');
    const scrivi = studio.indexOf("{tab === 'scrivi'");
    const rimario = studio.indexOf('{rimarioPanel}', scrivi);
    const registra = studio.indexOf("{tab === 'registra'");
    const editor = studio.indexOf("{tab === 'editor'");
    expect(scrivi).toBeGreaterThan(-1);
    expect(rimario).toBeGreaterThan(scrivi);
    expect(registra).toBeGreaterThan(rimario);
    expect(editor).toBeGreaterThan(registra);
    // Registra = performance Voloco: timeline, preset, Pitch Correction,
    // record tondo. Editor = stessa timeline + FX/Auto-Tune/export.
    const recordBlock = studio.slice(registra, editor);
    expect(recordBlock).toContain('Add Beat');
    expect(recordBlock).toContain('headphones');
    expect(recordBlock).toContain('{multitrackTimeline}');
    expect(recordBlock).toContain('{vocalControls}');
    expect(studio).toContain('Live Vocals');
    expect(studio).toContain('Pitch correction strength');
    const editorBlock = studio.slice(editor);
    expect(editorBlock).toContain('{multitrackTimeline}');
    expect(editorBlock).toContain('{clipMenu}');
    expect(editorBlock).toContain('{fxPanel}');
    expect(editorBlock).toContain('{autotunePanel}');
    expect(editorBlock).toContain('{exportPanel}');
    // Infrastruttura invisibile conservata.
    expect(studio).toContain('forcedAlignTake');
    expect(studio).toContain('analyzeAttacks');
    expect(studio).toContain('exportBackup');
  });

  it('Remix: separazione automatica, niente pannelli di scelte', () => {
    expect(remix).not.toContain('ProductionChoices');
    expect(remix).not.toContain('Testo facoltativo');
    expect(remix).not.toContain('Dove produce');
    expect(remix).not.toContain('Come deve suonare');
    expect(remix).toContain('Produci tutto automaticamente');
    expect(remix).toContain('automaticSettings');
    expect(remix).toContain('doubles: false, sporche: false, harmonies: false');
    expect(remix).toContain('continuo automaticamente sul telefono');
    expect(remix).toContain('Scarica traccia WAV');
    expect(remix).toContain('Scarica traccia AAC');
    expect(css).toContain('.download-track button{min-height:76px');
    // Niente anteprima separata né tre versioni: una produzione, editor live.
    expect(studio).not.toContain('Tre versioni');
    expect(remix).not.toContain('Tre versioni');
    expect(studio).not.toContain('mix-versions');
    expect(remix).not.toContain('mix-versions');
    expect(studio).toContain('Live preview tipo Voloco');
    expect(studio).toContain('switchToRender');
    expect(studio).toContain('livePreviewSeqRef');
    expect(studio).toContain("ensureStudioRender('voices', undefined, proj, true)");
    expect(studio).toContain('FX &amp; Volume');
  });
});

describe('Scarica traccia: verifica file non vuoto e durata', () => {
  const sr = 44100;
  const tone = (sec: number, amp = 0.4): Pcm => ({
    sampleRate: sr,
    channels: [0, 1].map(() => Float32Array.from({ length: sr * sec },
      (_, i) => amp * Math.sin(2 * Math.PI * 220 * i / sr))),
  });
  it('WAV e MP3 veri passano con durata coerente', async () => {
    const pcm = tone(2);
    const wav = assertExportFile(encodeWav(pcm), pcm, 'wav');
    expect(wav.duration).toBeCloseTo(2, 2);
    expect(wav.size).toBe(44 + sr * 2 * 4);
    const mp3 = assertExportFile(await encodeMp3(pcm), pcm, 'mp3');
    expect(mp3.duration).toBeCloseTo(2, 2);
    expect(mp3.size).toBeGreaterThan(20_000);
  });
  it('AAC: header ADTS corretto, encoder assente dichiarato onesto', async () => {
    const h = adtsHeader(200, 44100, 2);
    expect(h[0]).toBe(0xff); expect((h[1] & 0xf6)).toBe(0xf0);
    expect(((h[3] & 3) << 11) | (h[4] << 3) | (h[5] >> 5)).toBe(207);
    await expect(encodeAac(tone(1))).rejects.toThrow(/AAC non disponibile|scarica WAV/);
  });
  it('silenzio, file vuoto e WAV troncato vengono rifiutati', () => {
    const silent = tone(2, 0);
    expect(() => assertExportFile(encodeWav(silent), silent, 'wav')).toThrow(/vuoto/);
    const pcm = tone(2);
    expect(() => assertExportFile(new Blob([]), pcm, 'wav')).toThrow(/vuoto/);
    expect(() => assertExportFile(new Blob([new Uint8Array(2048)]), pcm, 'wav')).toThrow(/incompleto/);
    expect(() => assertExportFile(new Blob([new Uint8Array(2048)]), pcm, 'mp3')).toThrow(/incompleto/);
  });
});
