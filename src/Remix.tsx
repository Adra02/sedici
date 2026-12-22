import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AutotuneScope, Beat, Project, STUDIO_PRESETS, StudioPreset, TakeAlignment,
  estimateBpm, parseLyrics, peaks, uid,
} from './core';
import { bufferToPcm, encodeMp3, encodeWav, pcmDuration, type Pcm } from './audio';
import { proposeAutomaticAttacks } from './attacks';
import {
  applyAlignmentToAttacks, confirmAlignment, emptyVoiceTraining, forcedAlignTake,
  grammarForTarget, learnFromConfirmedAlignment, loadVoiceTrainingLocal,
  saveVoiceTrainingLocal, targetForBars,
  type VoiceTrainingProfile,
} from './alignment';
import { recognizeTargetWords, alignmentEngineAvailable } from './voskNative';
import {
  RemixSettings, SeparationResult, defaultRemixSettings, makeRemixProject,
  prepareSeparationModel, separateTrack, separationAvailable, validateRemixFile,
} from './separation';
import { renderStudioMix, type StudioAnalysis } from './studioFx';
import { deliverFile, deliverFiles, safeName } from './files';
import * as db from './db';
import { APP_NAME, APP_SLUG } from './branding';

type LoadedTrack = { file: File; pcm: Pcm; duration: number; url: string };
type RemixResult = {
  separation: SeparationResult; finalPcm: Pcm; finalUrl: string;
  vocalsUrl: string; beatUrl: string; project: Project; sourceId: string;
  bpm: number; bpmConfidence: number; keyLabel: string; analysis: StudioAnalysis;
  loudness: { lufs: number; truePeakDb: number }; alignment?: TakeAlignment;
  notes: string[];
};
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mono = (pcm: Pcm) => {
  const out = new Float32Array(pcm.channels[0]?.length ?? 0);
  for (const c of pcm.channels) for (let i = 0; i < c.length; i++) out[i] += c[i] / pcm.channels.length;
  return out;
};

export default function Remix({ fail, notice, onOpenProject, initialFile }: {
  fail: (e: unknown) => void; notice: (s: string) => void;
  onOpenProject: (id: string) => Promise<void>; initialFile?: File;
}) {
  const [loaded, setLoaded] = useState<LoadedTrack>();
  const [settings, setSettings] = useState<RemixSettings>(defaultRemixSettings);
  const [lyrics, setLyrics] = useState('');
  const [keyText, setKeyText] = useState('');
  const [progress, setProgress] = useState<{ ratio: number; phase: string }>();
  const [result, setResult] = useState<RemixResult>();
  const [busy, setBusy] = useState(false);
  const [training, setTraining] = useState<VoiceTrainingProfile>(emptyVoiceTraining());
  const abortRef = useRef<AbortController>();
  const initialLoadedRef = useRef<File>();
  const parsed = useMemo(() => parseLyrics(lyrics), [lyrics]);

  useEffect(() => {
    setTraining(loadVoiceTrainingLocal());
    return () => {
      abortRef.current?.abort();
      if (loaded) URL.revokeObjectURL(loaded.url);
      if (result) [result.finalUrl, result.vocalsUrl, result.beatUrl].forEach(u => URL.revokeObjectURL(u));
    };
    // URL correnti gestiti anche nei cambi file/risultato.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadFile(file: File) {
    validateRemixFile(file);
    const ctx = new AudioContext();
    try {
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
      validateRemixFile(file, buffer.duration);
      if (loaded) URL.revokeObjectURL(loaded.url);
      if (result) [result.finalUrl, result.vocalsUrl, result.beatUrl].forEach(u => URL.revokeObjectURL(u));
      setResult(undefined);
      setLoaded({ file, pcm: bufferToPcm(buffer), duration: buffer.duration, url: URL.createObjectURL(file) });
      notice(`Traccia pronta: ${file.name} · ${fmt(buffer.duration)}. L’originale resta intoccabile.`);
    } catch (e) {
      if ((e as Error)?.message?.includes('Traccia') || (e as Error)?.message?.includes('Formato')) throw e;
      throw new Error('Formato non leggibile da questa WebView: prova WAV, MP3, M4A o FLAC supportato dal telefono.');
    } finally { await ctx.close().catch(() => {}); }
  }

  useEffect(() => {
    if (!initialFile || initialLoadedRef.current === initialFile) return;
    initialLoadedRef.current = initialFile;
    loadFile(initialFile).catch(fail);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFile]);

  async function renderFromSeparation(separation: SeparationResult, confirmedAlignment?: TakeAlignment) {
    if (!loaded) throw new Error('Carica prima una traccia.');
    const signal = abortRef.current?.signal;
    const duration = pcmDuration(separation.vocals);
    const bpmInfo = estimateBpm(mono(separation.beat), separation.beat.sampleRate);
    const bpm = Math.round(bpmInfo.bpm * 10) / 10;
    const sourceId = uid();
    const target = parsed.bars ? targetForBars(parsed, parsed.groups.flatMap(g =>
      Array.from({ length: g.endBar - g.startBar + 1 }, (_, i) => g.startBar + i)), 'utente') : undefined;
    let project = makeRemixProject({
      title: loaded.file.name.replace(/\.[^.]+$/, '') + ` · remix ${APP_NAME}`,
      beatId: 'remix-temporaneo', sourceId, duration, bpm, keyText, lyrics,
      settings, target,
    });
    const proposed = proposeAutomaticAttacks({
      project, parsed, beatPcm: separation.beat,
      voices: [{ pcm: separation.vocals, clipStart: 0, sourceStart: 0, duration, trackKind: 'Voce principale' }],
    });
    project = { ...project, attacks: proposed.anchors };
    let alignment = confirmedAlignment;
    const notes = [...proposed.notes];
    if (parsed.bars && target && !alignment) {
      setProgress({ ratio: 0.9, phase: 'Collego il testo alla voce separata, barra per barra' });
      const recognized = await recognizeTargetWords({
        pcm: separation.vocals, grammar: grammarForTarget(parsed, target, training), signal,
        onProgress: (ratio, phase) => setProgress({ ratio: 0.88 + ratio * 0.05, phase }),
      });
      alignment = forcedAlignTake({
        parsed, target, asrWords: recognized.words, clipStart: 0, clipDuration: duration,
        bpm, beatAttack: proposed.beat.time, voicePcm: separation.vocals,
        training, engine: recognized.engine, model: recognized.model,
        unknownWords: recognized.unknownWords,
      });
    }
    if (alignment?.status === 'da-confermare' && settings.autotuneEnabled && settings.autotuneScope !== 'tutto') {
      project = makeRemixProject({
        title: project.title, beatId: project.beatId, sourceId, duration, bpm,
        keyText, lyrics, settings, attacks: project.attacks, target, alignment,
      });
      setResult({
        separation, finalPcm: separation.original441, finalUrl: loaded.url,
        vocalsUrl: URL.createObjectURL(encodeWav(separation.vocals)),
        beatUrl: URL.createObjectURL(encodeWav(separation.beat)),
        project, sourceId, bpm, bpmConfidence: bpmInfo.confidence,
        keyLabel: 'Da rilevare dopo conferma', analysis: { key: { root: 9, scale: 'minore', label: '—', confidence: 0, source: 'conservativa' }, notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 },
        loudness: { lufs: 0, truePeakDb: 0 }, alignment,
        notes: [...notes, 'Mi fermo prima di mettere Auto-Tune sulle barre sbagliate: conferma l’allineamento o scegli “Tutto il brano”.'],
      });
      return;
    }
    if (alignment) {
      project = makeRemixProject({
        title: project.title, beatId: project.beatId, sourceId, duration, bpm,
        keyText, lyrics, settings,
        attacks: applyAlignmentToAttacks(project.attacks, parsed, alignment),
        target, alignment,
      });
    }
    setProgress({ ratio: 0.94, phase: 'Effetti automatici, Auto-Tune solo sulla voce, mix e master' });
    const rendered = await renderStudioMix({
      project, beat: separation.beat,
      sources: new Map([[sourceId, separation.vocals]]),
      duration, mode: 'mix', signal,
      onProgress: p => setProgress({ ratio: 0.94 + p.ratio * 0.06, phase: `Studio automatico · ${p.phase}` }),
    });
    if (result) [result.finalUrl, result.vocalsUrl, result.beatUrl].forEach(u => { if (u !== loaded.url) URL.revokeObjectURL(u); });
    setResult({
      separation, finalPcm: rendered.pcm,
      finalUrl: URL.createObjectURL(encodeWav(rendered.pcm)),
      vocalsUrl: URL.createObjectURL(encodeWav(separation.vocals)),
      beatUrl: URL.createObjectURL(encodeWav(separation.beat)),
      project, sourceId, bpm, bpmConfidence: bpmInfo.confidence,
      keyLabel: `${rendered.key.label} · ${Math.round(rendered.key.confidence * 100)}%`,
      analysis: rendered.analysis, loudness: rendered.loudness.after,
      alignment, notes,
    });
    notice('Traccia completa pronta: beat e voce separati, effetti automatici, Auto-Tune solo sulla voce, mix e master.');
  }

  async function process() {
    if (!loaded) return;
    if (!separationAvailable()) throw new Error(`La separazione beat/voce è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la traccia online.`);
    if (parsed.bars && settings.autotuneScope !== 'tutto' && !alignmentEngineAvailable())
      throw new Error('Per Auto-Tune solo su strofe/ritornello serve il riconoscimento testo offline dell’app Android.');
    setBusy(true);
    abortRef.current = new AbortController();
    try {
      setProgress({ ratio: 0.01, phase: 'Preparo i modelli offline sul telefono' });
      await prepareSeparationModel();
      const separation = await separateTrack({
        pcm: loaded.pcm, quality: settings.quality, signal: abortRef.current.signal,
        onProgress: (ratio, phase) => setProgress({ ratio: ratio * 0.88, phase }),
      });
      await renderFromSeparation(separation);
    } catch (e) {
      if ((e as Error)?.name !== 'AbortError') throw e;
      notice('Elaborazione annullata. Originale intatto; i blocchi separati restano in cache per riprendere più veloce.');
    } finally { setBusy(false); setProgress(undefined); }
  }

  async function confirmAndRender() {
    if (!result?.alignment || !loaded) return;
    setBusy(true); abortRef.current = new AbortController();
    try {
      const confirmed = confirmAlignment(result.alignment, {});
      const learned = learnFromConfirmedAlignment(training, result.alignment, confirmed);
      setTraining(learned);
      saveVoiceTrainingLocal(learned); setTraining(learned);
      await renderFromSeparation(result.separation, confirmed);
    } finally { setBusy(false); setProgress(undefined); }
  }

  async function saveAsProject() {
    if (!result || !loaded) return;
    const beatBlob = encodeWav(result.separation.beat);
    const beatId = uid();
    const beat: Beat = {
      id: beatId, name: `${loaded.file.name.replace(/\.[^.]+$/, '')} · beat separato.wav`,
      blob: beatBlob, duration: pcmDuration(result.separation.beat), bpm: result.bpm,
      confidence: result.bpmConfidence, peaks: peaks(mono(result.separation.beat)),
      favorite: false, folder: 'Tracce pronte', tags: ['remix', 'separato'], createdAt: Date.now(),
    };
    const project: Project = { ...result.project, id: uid(), beatId, updatedAt: Date.now() };
    await db.add('beats', beat);
    await db.add('recordings', {
      id: result.sourceId, projectId: project.id, name: 'Voce separata.wav',
      blob: encodeWav(result.separation.vocals), duration: pcmDuration(result.separation.vocals),
      peaks: peaks(mono(result.separation.vocals)), createdAt: Date.now(),
    });
    await db.put(project);
    notice('Progetto salvato con beat separato, voce, testo, attacchi e impostazioni Studio.');
    await onOpenProject(project.id);
  }

  const baseName = safeName(loaded?.file.name.replace(/\.[^.]+$/, '') ?? 'traccia-pronta');
  return <section className="remix-section">
    <div className="remix-hero">
      <p className="eyebrow">Traccia pronta · Remix automatico</p>
      <h2>Metti la traccia. {APP_NAME} separa beat e voce e la rimette insieme meglio.</h2>
      <p>Separazione, effetti automatici, Auto-Tune solo sulla voce, mix e master. Tutto offline sul telefono.</p>
      <div className="remix-badges"><span>{separationAvailable() ? 'OFFLINE SUL TELEFONO' : 'APP ANDROID'}</span><span>Modello 66,8 MB incluso</span><span>Originale intoccabile</span></div>
    </div>

    <label className="upload remix-upload"><span>{loaded ? `↻ Cambia traccia · ${loaded.file.name}` : '+ Metti una traccia già registrata'}</span>
      <small>WAV, MP3, M4A o FLAC supportati dal telefono · massimo 250 MB / 12 minuti</small>
      <input type="file" accept="audio/*,.wav,.mp3,.m4a,.flac" disabled={busy}
        onChange={e => { const f = e.target.files?.[0]; if (f) loadFile(f).catch(fail); e.target.value = ''; }} />
    </label>
    {loaded && <div className="remix-original"><strong>Originale</strong><span>{fmt(loaded.duration)} · {loaded.pcm.sampleRate} Hz</span><audio controls src={loaded.url} /></div>}

    <div className="remix-grid">
      <div className="tool-panel">
        <h3>Come deve suonare</h3>
        <div className="segmented" aria-label="Qualità separazione">
          {(['rapida', 'professionale'] as const).map(q =>
            <button key={q} className={settings.quality === q ? 'on' : ''} disabled={busy}
              onClick={() => setSettings({ ...settings, quality: q })}>{q === 'rapida' ? 'Rapida' : 'Professionale'}</button>)}
        </div>
        <small>{settings.quality === 'professionale'
          ? 'Professionale: doppia passata con inversione per ridurre artefatti. Più lenta, qualità prima.'
          : 'Rapida: una passata MDX. Utile per provare, poi rifai in Professionale.'}</small>
        <div className="segmented" aria-label="Preset effetti">
          {(['naturale', 'professionale', 'trap'] as StudioPreset[]).map(p =>
            <button key={p} className={settings.preset === p ? 'on' : ''} disabled={busy}
              onClick={() => setSettings({ ...settings, preset: p, ...STUDIO_PRESETS[p] })}>{p}</button>)}
        </div>
        <label className="switch-row"><span>Auto-Tune sulla voce separata</span>
          <input type="checkbox" checked={settings.autotuneEnabled} disabled={busy}
            onChange={e => setSettings({ ...settings, autotuneEnabled: e.target.checked })} /></label>
        <label>Dove mettere Auto-Tune
          <select value={settings.autotuneScope} disabled={busy || !settings.autotuneEnabled}
            onChange={e => setSettings({ ...settings, autotuneScope: e.target.value as AutotuneScope })}>
            <option value="tutto">Tutto il brano</option>
            <option value="ritornello">Solo ritornello (serve testo)</option>
            <option value="strofe">Solo strofe (serve testo)</option>
            <option value="nessuna">Nessuna barra</option>
          </select></label>
        {([
          ['tuneAmount', 'Intensità Auto-Tune'], ['tuneSpeed', 'Velocità Auto-Tune'],
          ['mixMaster', 'Mix & master'], ['space', 'Spazio: delay e riverbero'],
        ] as const).map(([key, label]) =>
          <label key={key}>{label} · {Math.round(settings[key] * 100)}%
            <input type="range" min="0" max="1" step="0.01" value={settings[key]} disabled={busy}
              onChange={e => setSettings({ ...settings, [key]: Number(e.target.value) })} /></label>)}
        <label>Volume voce · {Math.round(settings.voiceBalance * 100)}%
          <input type="range" min="0.2" max="1.6" step="0.01" value={settings.voiceBalance} disabled={busy}
            onChange={e => setSettings({ ...settings, voiceBalance: Number(e.target.value) })} /></label>
        <label>Volume beat · {Math.round(settings.beatBalance * 100)}%
          <input type="range" min="0.2" max="1.6" step="0.01" value={settings.beatBalance} disabled={busy}
            onChange={e => setSettings({ ...settings, beatBalance: Number(e.target.value) })} /></label>
        <label className="switch-row"><span>Doubler automatico leggero</span>
          <input type="checkbox" checked={settings.doubler} disabled={busy}
            onChange={e => setSettings({ ...settings, doubler: e.target.checked })} /></label>
        <small>Doubler disattivabile. Non invento sporche: senza una seconda voce reale sarebbero finte.</small>
      </div>

      <div className="tool-panel">
        <h3>Testo facoltativo</h3>
        <p>Incolla il testo se vuoi che {APP_NAME} colleghi ogni barra alla voce separata e metta Auto-Tune solo dove decidi. Senza testo, Auto-Tune lavora su tutta la voce separata.</p>
        <textarea className="remix-lyrics" value={lyrics} disabled={busy} rows={10}
          placeholder={'[Strofa]\nprima barra\nseconda barra\n\n[Ritornello]\nbarra che si ripete'}
          onChange={e => setLyrics(e.target.value)} />
        <small>{parsed.bars ? `${parsed.bars} barre · ${parsed.groups.length} gruppi · ${parsed.sections.join(', ')}` : 'Nessun testo: va bene lo stesso.'}</small>
        <label>Tonalità se la sai (facoltativo)
          <input value={keyText} disabled={busy} placeholder="Es. La minore, F# minor"
            onChange={e => setKeyText(e.target.value)} /></label>
        <p className="honest-note">Separazione onesta: voce già effettata/compressa può lasciare bleed o artefatti. {APP_NAME} non finge stem originali perfetti e non rovina l’originale.</p>
      </div>
    </div>

    {progress && <div className="alignment-progress" role="status">
      <strong>{progress.phase}</strong><span>{Math.round(progress.ratio * 100)}%</span>
      <progress max="1" value={progress.ratio} />
      <button onClick={() => abortRef.current?.abort()}>Annulla</button>
    </div>}
    <button className="primary wide remix-run" disabled={!loaded || busy} onClick={() => process().catch(fail)}>
      {busy ? 'Sto lavorando sul telefono…' : 'Separa, fai mix e master, ridammi la traccia completa'}
    </button>

    {result && <div className="remix-result">
      <h3>{result.alignment?.status === 'da-confermare' && result.finalUrl === loaded?.url
        ? 'Separazione pronta, allineamento da confermare'
        : 'Traccia completa pronta'}</h3>
      <div className="project-meta">
        <span>{result.bpm} BPM stimati</span><span>Tonalità {result.keyLabel}</span>
        <span>Note corrette {result.analysis.correctedNotes}/{result.analysis.notes}</span>
        <span>{result.loudness.lufs ? `${result.loudness.lufs.toFixed(1)} LUFS · ${result.loudness.truePeakDb.toFixed(1)} dBTP` : 'Master dopo conferma'}</span>
        <span>Cache blocchi {result.separation.reusedChunks}/{result.separation.chunks}</span>
      </div>
      {result.separation.metrics.warnings.map(w => <p key={w} className="honest-note">{w}</p>)}
      {result.notes.map(n => <p key={n}><small>{n}</small></p>)}
      {result.alignment && <div className="alignment-result">
        <strong>Testo collegato: {result.alignment.status}</strong>
        <small>{result.alignment.recognizedWords}/{result.alignment.expectedWords} parole agganciate · sicurezza {Math.round(result.alignment.confidence * 100)}%</small>
        {result.alignment.conflicts.slice(0, 8).map(c => <p key={c} className="conflict">{c}</p>)}
        {result.alignment.status === 'da-confermare' &&
          <button className="primary" disabled={busy} onClick={() => confirmAndRender().catch(fail)}>
            Conferma barre mostrate e fai il remix
          </button>}
      </div>}
      <div className="ab-grid">
        <label>A · Originale<audio controls src={loaded?.url} /></label>
        <label>B · Traccia completa {APP_NAME}<audio controls src={result.finalUrl} /></label>
        <label>Voce separata<audio controls src={result.vocalsUrl} /></label>
        <label>Beat separato<audio controls src={result.beatUrl} /></label>
      </div>
      <div className="row wrap-row">
        <button className="primary" disabled={busy} onClick={() => deliverFile(`${baseName}-${APP_SLUG}-remix.wav`, encodeWav(result.finalPcm)).catch(fail)}>Traccia completa WAV</button>
        <button disabled={busy} onClick={() => encodeMp3(result.finalPcm).then(b => deliverFile(`${baseName}-${APP_SLUG}-remix.mp3`, b)).catch(fail)}>Traccia completa MP3</button>
        <button disabled={busy} onClick={() => deliverFiles([
          { name: `${baseName}-voce-separata.wav`, blob: encodeWav(result.separation.vocals) },
          { name: `${baseName}-beat-separato.wav`, blob: encodeWav(result.separation.beat) },
        ]).catch(fail)}>Stem voce + beat</button>
        <button disabled={busy} onClick={() => saveAsProject().catch(fail)}>Salva come progetto {APP_NAME}</button>
      </div>
    </div>}
  </section>;
}
