import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AutotuneScope, Beat, Project, STUDIO_PRESETS, StudioPreset, TakeAlignment, Track,
  estimateBpm, makeTrack, parseLyrics, peaks, uid,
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
import { detectKey, measureLoudness, renderStudioMix, type StudioAnalysis } from './studioFx';
import ProductionChoices from './ProductionChoices';
import { generateProductionLayersAsync, type ProductionLayers } from './production';
import { currentMemoryPlan, isMemoryError, yieldToUi } from './memory';
import { analyzeFinalExport, type FinalExportAnalysis } from './enhancements';
import { deliverFile, deliverFiles, safeName } from './files';
import * as db from './db';
import { APP_NAME, APP_SLUG } from './branding';
import { installSessionFlush, jobProgress, loadSession, patchRemixSession, shouldResumeJob, type ProductionJob } from './session';
import { notifyJobProblem, notifyTrackReady, onBackgroundCancel, startBackgroundJob, stopBackgroundJob, updateBackgroundJob } from './background';
import { scaleGate, stemRoute } from './qualityGate';
import { downloadOnline, loadOnlineConfig, onlineConfigured, produceOnline, saveOnlineConfig } from './online';

type LoadedTrack = { file: File; pcm: Pcm; duration: number; url: string };
type RemixResult = {
  separation: SeparationResult; finalPcm: Pcm; finalUrl: string;
  vocalsUrl: string; beatUrl: string; project: Project; sourceId: string;
  bpm: number; bpmConfidence: number; keyLabel: string; analysis: StudioAnalysis;
  loudness: { lufs: number; truePeakDb: number }; alignment?: TakeAlignment;
  notes: string[]; layers?: ProductionLayers; layerUrls?: Record<string,string>;
  versions?: { preset: StudioPreset; label: string; pcm: Pcm; url: string }[]; safeMode?: boolean;
  finalCheck?: FinalExportAnalysis; stale?: boolean;
  settings: RemixSettings; lyrics: string; keyText: string; separated: boolean;
  selectedPreset: StudioPreset;
  savedProjectId?: string; savedBeatId?: string; savedSourceRemap?: Record<string,string>;
};
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const mono = (pcm: Pcm) => {
  const out = new Float32Array(pcm.channels[0]?.length ?? 0);
  for (const c of pcm.channels) for (let i = 0; i < c.length; i++) out[i] += c[i] / pcm.channels.length;
  return out;
};
const sumPcm = (parts: { pcm: Pcm; gain: number }[]): Pcm => {
  const sampleRate = parts[0]?.pcm.sampleRate ?? 44100;
  const frames = Math.max(0, ...parts.map(p => p.pcm.channels[0]?.length ?? 0));
  const channels = [new Float32Array(frames), new Float32Array(frames)];
  for (const { pcm, gain } of parts) {
    const n = pcm.channels[0]?.length ?? 0;
    for (let i = 0; i < n; i++) {
      channels[0][i] += pcm.channels[0][i] * gain;
      channels[1][i] += (pcm.channels[1]?.[i] ?? pcm.channels[0][i]) * gain;
    }
  }
  return { sampleRate, channels };
};

export default function Remix({ fail, notice, onOpenProject, onProjectSaved, initialFile }: {
  fail: (e: unknown) => void; notice: (s: string) => void;
  onOpenProject: (id: string) => Promise<void>;
  onProjectSaved?: (id: string) => Promise<void> | void;
  initialFile?: File;
}) {
  const [loaded, setLoaded] = useState<LoadedTrack>();
  const restoredRemix = loadSession().remix;
  const [settings, setSettings] = useState<RemixSettings>(() => ({ ...defaultRemixSettings(), ...((restoredRemix.settings as Partial<RemixSettings> | undefined) ?? {}), production: { ...defaultRemixSettings().production, ...(((restoredRemix.settings as any)?.production) ?? {}) } }));
  const [lyrics, setLyrics] = useState(restoredRemix.lyrics ?? '');
  const [keyText, setKeyText] = useState(restoredRemix.keyText ?? '');
  const [progress, setProgress] = useState<{ ratio: number; phase: string }>();
  const [result, setResult] = useState<RemixResult>();
  const [busy, setBusy] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const [alignmentCorrections, setAlignmentCorrections] = useState<Record<number, { start: number; end: number }>>(restoredRemix.alignmentCorrections ?? {});
  const [training, setTraining] = useState<VoiceTrainingProfile>(emptyVoiceTraining());
  const [checkpoint, setCheckpoint] = useState<string>();
  const [onlineConfig, setOnlineConfig] = useState(loadOnlineConfig);
  const [useOnline, setUseOnline] = useState(() => onlineConfigured(loadOnlineConfig()));
  const [restoredResultUrl, setRestoredResultUrl] = useState<string>();
  const audioTimesRef = useRef<Record<string, number>>(restoredRemix.audioTimes ?? {});
  const jobRef = useRef<ProductionJob | undefined>(restoredRemix.job);
  const resumeAttemptedRef = useRef(false);
  const abortRef = useRef<AbortController>();
  const initialLoadedRef = useRef<File>(); const loadTokenRef=useRef(0); const loadedRef=useRef<LoadedTrack>(); loadedRef.current=loaded; const resultRef=useRef<RemixResult>(); resultRef.current=result; const savingPromiseRef=useRef<Promise<string | undefined>>(); const layerSourcesRef=useRef(new Map<string,Map<string,Pcm>>()); const separationCacheRef=useRef<{key:string;result:SeparationResult}>();
  const parsed = useMemo(() => parseLyrics(lyrics), [lyrics]);
  const reportProgress = (next: { ratio: number; phase: string }) => {
    setProgress(next);
    if (jobRef.current) {
      jobRef.current = jobProgress(jobRef.current, next.phase, next.ratio);
      patchRemixSession({ job: jobRef.current });
      void updateBackgroundJob(jobRef.current.id, next.phase, next.ratio, jobRef.current.title);
    }
  };
  const resultSettingsRef = useRef<string>();
  useEffect(() => {
    if (result && resultSettingsRef.current && resultSettingsRef.current !== JSON.stringify([settings,lyrics,keyText]))
      setResult(r => r && !r.stale ? { ...r, stale: true } : r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, lyrics, keyText]);
  useEffect(() => {
    if (result?.alignment?.status === 'da-confermare')
      setAlignmentCorrections(Object.fromEntries(result.alignment.bars.map(b => [b.bar, { start: b.start, end: b.end }])));
  }, [result?.alignment]);

  useEffect(() => {
    const save = () => patchRemixSession({
      settings, lyrics, keyText, alignmentCorrections, scrollY: window.scrollY,
      demoName: loadedRef.current?.file.name ?? restoredRemix.demoName,
      demoDuration: loadedRef.current?.duration ?? restoredRemix.demoDuration,
      job: jobRef.current, audioTimes: audioTimesRef.current,
    });
    save();
    const id = setTimeout(save, 250);
    const off = installSessionFlush(save);
    const interval = setInterval(save, 5000);
    return () => { clearTimeout(id); clearInterval(interval); off(); save(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings, lyrics, keyText, alignmentCorrections, loaded?.file.name]);
  useEffect(() => {
    setTraining(loadVoiceTrainingLocal());
    try { const c=localStorage.getItem('zeno-demo-checkpoint'); if(c) setCheckpoint(c); } catch {}
    // Ripristino dopo cambio app/processo ucciso: demo, risultato e job
    // sono in IndexedDB; niente ricarica manuale e niente ripartenza da capo.
    void (async () => {
      const [demo, final] = await Promise.all([
        db.get<any>('jobs', 'demo-current').catch(() => undefined),
        db.get<any>('jobs', 'demo-result').catch(() => undefined),
      ]);
      if (final?.blob instanceof Blob) setRestoredResultUrl(URL.createObjectURL(final.blob));
      if (demo?.blob instanceof Blob && !loadedRef.current && !initialFile) {
        const file = new File([demo.blob], demo.name || restoredRemix.demoName || 'demo.audio', { type: demo.blob.type || 'audio/*' });
        await loadFile(file, true);
        const y = loadSession().remix.scrollY;
        if (y) requestAnimationFrame(() => window.scrollTo({ top: y }));
        if (shouldResumeJob(jobRef.current) && !resumeAttemptedRef.current) {
          resumeAttemptedRef.current = true;
          notice('Produzione ripresa automaticamente dal punto salvato: non riparti da capo.');
          setTimeout(() => { void process(true).catch(fail); }, 350);
        }
      }
    })().catch(() => {});
    // Mai abort/revoke per cambio schermata: produzione e risultato
    // continuano in background e rientrando sono esattamente qui.
    return () => {};
    // URL correnti gestiti anche nei cambi file/risultato.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function loadFile(file: File, restoring = false) {
    const token=++loadTokenRef.current; validateRemixFile(file);
    const ctx = new AudioContext();
    try {
      const buffer = await ctx.decodeAudioData(await file.arrayBuffer()); if(token!==loadTokenRef.current) return;
      validateRemixFile(file, buffer.duration);
      if (loadedRef.current) URL.revokeObjectURL(loadedRef.current.url);
      const r=resultRef.current; if (r) [r.finalUrl,r.vocalsUrl,r.beatUrl,...Object.values(r.layerUrls??{}),...(r.versions?.map(v=>v.url)??[])].forEach(u=>{if(u!==loadedRef.current?.url)URL.revokeObjectURL(u)});
      if (!restoring) { setResult(undefined); setRestoredResultUrl(undefined); jobRef.current = undefined; separationCacheRef.current = undefined; }
      setLoaded({ file, pcm: bufferToPcm(buffer), duration: buffer.duration, url: URL.createObjectURL(file) });
      // Copia persistente locale: se Android uccide ZENO, la demo si
      // ricarica da sola con scelte/testo/job, senza chiedere il file.
      void db.putIn('jobs', { id: 'demo-current', name: file.name, blob: file, duration: buffer.duration, at: Date.now() }).catch(() => {});
      patchRemixSession({ demoName: file.name, demoDuration: buffer.duration, ...(restoring ? {} : { job: undefined, result: undefined }) });
      if (!restoring) notice(`Traccia pronta: ${file.name} · ${fmt(buffer.duration)}. L’originale resta intoccabile.`);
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

  async function renderFromSeparation(
    separation: SeparationResult,
    confirmedAlignment?: TakeAlignment,
    activeSettings: RemixSettings = settings,
    snapshot: { lyrics: string; keyText: string; separated: boolean; settingsKey: string } =
      { lyrics, keyText, separated: true, settingsKey: JSON.stringify([settings, lyrics, keyText]) },
  ) {
    if (!loaded) throw new Error('Carica prima una traccia.');
    const signal = abortRef.current?.signal;
    const parsed = parseLyrics(snapshot.lyrics);
    const lyrics = snapshot.lyrics;
    const keyText = snapshot.keyText;
    const duration = pcmDuration(separation.vocals);
    const bpmInfo = estimateBpm(mono(separation.beat), separation.beat.sampleRate);
    const bpm = Math.round(bpmInfo.bpm * 10) / 10;
    const sourceId = uid();
    const target = parsed.bars ? targetForBars(parsed, parsed.groups.flatMap(g =>
      Array.from({ length: g.endBar - g.startBar + 1 }, (_, i) => g.startBar + i)), 'utente') : undefined;
    let project = makeRemixProject({
      title: loaded.file.name.replace(/\.[^.]+$/, '') + ` · remix ${APP_NAME}`,
      beatId: 'remix-temporaneo', sourceId, duration, bpm, keyText, lyrics,
      settings: activeSettings, target,
    });
    const proposed = proposeAutomaticAttacks({
      project, parsed, beatPcm: separation.beat,
      voices: [{ pcm: separation.vocals, clipStart: 0, sourceStart: 0, duration, trackKind: 'Voce principale' }],
    });
    project = { ...project, attacks: proposed.anchors };
    let alignment = confirmedAlignment;
    const notes = [...proposed.notes];
    const needsAlignment = snapshot.separated && parsed.bars && target && !alignment
      && ((activeSettings.autotuneEnabled && activeSettings.autotuneScope !== 'tutto')
        || activeSettings.production.doubles || activeSettings.production.sporche
        || activeSettings.production.harmonies);
    if (needsAlignment && alignmentEngineAvailable()) {
      reportProgress({ ratio: 0.9, phase: 'Collego il testo alla voce separata, barra per barra' });
      const recognized = await recognizeTargetWords({
        pcm: separation.vocals, grammar: grammarForTarget(parsed, target, training), signal,
        onProgress: (ratio, phase) => reportProgress({ ratio: 0.88 + ratio * 0.05, phase }),
      });
      alignment = forcedAlignTake({
        parsed, target, asrWords: recognized.words, clipStart: 0, clipDuration: duration,
        bpm, beatAttack: proposed.beat.time, voicePcm: separation.vocals,
        training, engine: recognized.engine, model: recognized.model,
        unknownWords: recognized.unknownWords,
      });
    }
    if (alignment?.status === 'da-confermare' && activeSettings.autotuneEnabled && activeSettings.autotuneScope !== 'tutto') {
      project = makeRemixProject({
        title: project.title, beatId: project.beatId, sourceId, duration, bpm,
        keyText, lyrics, settings: activeSettings, attacks: project.attacks, target, alignment,
      });
      setResult({
        separation, finalPcm: separation.original441, finalUrl: loaded.url,
        vocalsUrl: URL.createObjectURL(encodeWav(separation.vocals)),
        beatUrl: URL.createObjectURL(encodeWav(separation.beat)),
        project, sourceId, bpm, bpmConfidence: bpmInfo.confidence,
        keyLabel: 'Da rilevare dopo conferma', analysis: { key: { root: 9, scale: 'minore', label: '—', confidence: 0, source: 'conservativa' }, notes: 0, correctedNotes: 0, medianCorrectionCents: 0, voicedRatio: 0 },
        loudness: { lufs: 0, truePeakDb: 0 }, alignment,
        notes: [...notes, 'Mi fermo prima di mettere Auto-Tune sulle barre sbagliate: correggi inizio/fine di ogni barra se serve, poi conferma.'],
        settings: activeSettings, lyrics, keyText, separated: snapshot.separated,
        selectedPreset: activeSettings.preset,
      });
      resultSettingsRef.current = snapshot.settingsKey;
      if (jobRef.current) {
        jobRef.current = { ...jobRef.current, status: 'da-confermare', phase: 'Serve la tua conferma sulle barre', ratio: 0.9, updatedAt: Date.now() };
        patchRemixSession({ job: jobRef.current });
        void stopBackgroundJob(jobRef.current.id);
        void notifyJobProblem('conferma', 'ZENO ha bisogno di te', 'Controlla le barre della demo e conferma: la produzione riprende da lì.', { tab: 'remix' });
      }
      return;
    }
    if (alignment) {
      project = makeRemixProject({
        title: project.title, beatId: project.beatId, sourceId, duration, bpm,
        keyText, lyrics, settings: activeSettings,
        attacks: applyAlignmentToAttacks(project.attacks, parsed, alignment),
        target, alignment,
      });
    }
    if (!snapshot.separated) project.tracks = [];
    reportProgress({ ratio: 0.92, phase: snapshot.separated ? 'Creo doppie, sporche e armonie dalla tua voce' : 'Master sulla demo originale' });
    const key = detectKey({ beat: separation.beat, voices: snapshot.separated ? [separation.vocals] : [], keyText, settings: project.studio });
    if (snapshot.separated) {
      const route = stemRoute(separation.metrics);
      notes.push(route.reason);
      const blocked = [
        activeSettings.production.doubles && route.blocked.some(x => x.includes('doppie')) ? 'doppie' : '',
        activeSettings.production.harmonies && route.blocked.some(x => x.includes('armonie')) ? 'armonie' : '',
        activeSettings.production.sporche && route.route === 'bleed-severo' ? 'sporche' : '',
      ].filter(Boolean);
      if (blocked.length) throw new Error(`${route.reason} Non creo ${blocked.join(', ')} su uno stem così: spegni quelle spunte oppure usa una demo più pulita. Non consegno un pasticcio in silenzio.`);
      const scale = scaleGate(key);
      if (scale.uncertain && activeSettings.autotuneEnabled) notes.push(scale.message);
    }
    const groupAnchors = project.attacks.filter(a => a.kind === 'gruppo')
      .sort((a, b) => (a.groupIndex ?? 0) - (b.groupIndex ?? 0));
    const chorusRanges = parsed.groups.filter(g => /^ritornello/i.test(g.section)).map(g => {
      const bars = alignment?.bars.filter(b => b.groupIndex === g.index) ?? [];
      if (bars.length) return { start: Math.min(...bars.map(b => b.start)), end: Math.max(...bars.map(b => b.end)) };
      const anchor = groupAnchors.find(a => a.groupIndex === g.index);
      const next = groupAnchors.find(a => (a.groupIndex ?? 0) > g.index);
      return anchor ? { start: anchor.time, end: next?.time ?? duration } : { start: 0, end: 0 };
    }).filter(r => r.end > r.start);
    const layers = await generateProductionLayersAsync({ signal,
      vocal: separation.vocals, key, settings: activeSettings.production, bpm, alignment, chorusRanges,
    });
    const layerSources = new Map<string, Pcm>([[sourceId, separation.vocals]]);
    const addGeneratedTrack = (kind: 'doppie'|'sporche'|'armonie', name: string, trackKind: Track['kind'], pcm: Pcm, volume: number) => {
      const id = uid(); layerSources.set(id, pcm);
      const track = makeTrack(name, trackKind, project.tracks.length);
      track.volume = volume; track.manual = { generatedKind: kind, locked: false, clean: .5, presence: .5, compression: .5, saturation: .5, delay: .5, reverb: .5, width: .5, tuneAmount: .92, touched: [] };
      track.clips = [{ id: uid(), sourceId: id, name, start: 0, duration, sourceStart: 0, fadeIn: .005, fadeOut: .01, active: true }];
      project.tracks.push(track);
    };
    if (activeSettings.production.doubles) addGeneratedTrack('doppie', 'Doppie L/R', 'Doppia', layers.doubles, .9);
    if (activeSettings.production.sporche) addGeneratedTrack('sporche', 'Sporche create', 'Sporche', layers.sporche, .95);
    if (activeSettings.production.harmonies) addGeneratedTrack('armonie', 'Armonie / Cori', 'Cori', layers.harmonies, .9);
    if (snapshot.separated) {
      const originalTrack = makeTrack('Originale demo', 'Altra voce', project.tracks.length);
      const originalId = uid(); layerSources.set(originalId, separation.original441);
      originalTrack.muted = true; originalTrack.manual = { generatedKind: 'originale', locked: true };
      originalTrack.clips = [{ id: uid(), sourceId: originalId, name: 'Originale demo', start: 0, duration, sourceStart: 0, fadeIn: 0, fadeOut: 0, active: true }];
      project.tracks.push(originalTrack);
    }
    layerSourcesRef.current.set(project.id, layerSources);
    reportProgress({ ratio: 0.94, phase: 'Effetti, Auto-Tune solo voce, mix e master' });
    const rendered = await renderStudioMix({
      project, beat: separation.beat, sources: layerSources,
      duration, mode: 'mix', signal,
      onProgress: p => reportProgress({ ratio: 0.94 + p.ratio * 0.04, phase: `Produzione · ${p.phase}` }),
    });
    // Una sola versione in RAM: le altre si creano on-demand quando
    // Alessandro le chiede, sostituendo l'alternativa precedente.
    const versions: NonNullable<RemixResult['versions']> = [{
      preset: activeSettings.preset,
      label: activeSettings.preset === 'trap' ? 'Trap forte' : activeSettings.preset[0].toUpperCase()+activeSettings.preset.slice(1),
      pcm: rendered.pcm, url: URL.createObjectURL(encodeWav(rendered.pcm)),
    }];
    await yieldToUi();
    const finalCheck = activeSettings.production.finalCheck ? analyzeFinalExport({
      mix: rendered.pcm, voices: snapshot.separated ? separation.vocals : undefined,
      beat: separation.beat, missingSources: 0, expectedDuration: duration,
    }) : undefined;
    const old = resultRef.current;
    if (old) [old.finalUrl, old.vocalsUrl, old.beatUrl, ...Object.values(old.layerUrls ?? {}),
      ...(old.versions?.map(v => v.url) ?? [])]
      .forEach(u => { if (u !== loaded.url) URL.revokeObjectURL(u); });
    setResult({
      separation, finalPcm: rendered.pcm,
      finalUrl: versions[0].url,
      vocalsUrl: '', beatUrl: '',
      project, sourceId, bpm, bpmConfidence: bpmInfo.confidence,
      keyLabel: `${rendered.key.label} · ${Math.round(rendered.key.confidence * 100)}%`,
      analysis: rendered.analysis, loudness: rendered.loudness.after,
      alignment, notes, layers, versions, finalCheck,
      settings: activeSettings, lyrics, keyText, separated: snapshot.separated,
      selectedPreset: activeSettings.preset,
      layerUrls: {}, safeMode: currentMemoryPlan(duration, separation.vocals.sampleRate).safe,
    });
    resultSettingsRef.current = snapshot.settingsKey;
    // Risultato persistente: rientrando trovi audio/progetto, non una pagina vuota.
    void db.putIn('jobs', { id: 'demo-result', name: `${loaded.file.name.replace(/\.[^.]+$/, '')}-zeno.wav`, blob: encodeWav(rendered.pcm), projectId: project.id, at: Date.now() }).catch(() => {});
    patchRemixSession({ result: { projectId: project.id, title: project.title, selectedPreset: activeSettings.preset, at: Date.now() } });
    notice(snapshot.separated
      ? 'Demo pronta: ascolta A/B, scegli la versione ed esporta. Il progetto non si apre da solo.'
      : 'Demo originale masterizzata senza separazione. Originale intatto.');
  }

  async function process(resuming = false) {
    if (!loaded || busy) return;
    const activeSettings = structuredClone((resuming && jobRef.current?.settings ? jobRef.current.settings : settings) as RemixSettings);
    const snapshot = {
      lyrics: resuming && jobRef.current?.lyrics !== undefined ? jobRef.current.lyrics : lyrics, keyText: resuming && jobRef.current?.keyText !== undefined ? jobRef.current.keyText : keyText, separated: activeSettings.production.separate,
      settingsKey: JSON.stringify([settings, lyrics, keyText]),
    };
    if (snapshot.separated && !separationAvailable())
      throw new Error(`La separazione beat/voce è disponibile nell’app Android ${APP_NAME}: in anteprima web non invio la traccia online. Puoi spegnere “Separa voce e beat” per fare solo master e controllo finale.`);
    if (snapshot.separated && !parsed.bars && activeSettings.autotuneEnabled
      && activeSettings.autotuneScope !== 'tutto' && activeSettings.autotuneScope !== 'nessuna')
      throw new Error('Hai scelto Auto-Tune solo su ritornello/strofe ma non hai incollato il testo: aggiungi il testo oppure scegli “Tutto il brano”. Non lo applico ovunque in silenzio.');
    if (snapshot.separated && parsed.bars && activeSettings.autotuneEnabled
      && activeSettings.autotuneScope !== 'tutto' && !alignmentEngineAvailable())
      throw new Error('Per Auto-Tune solo su strofe/ritornello serve il riconoscimento testo offline dell’app Android.');
    setBusy(true);
    abortRef.current = new AbortController();
    const title = loaded.file.name.replace(/\.[^.]+$/, '');
    if (!resuming || !jobRef.current) jobRef.current = {
      id: uid(), kind: 'demo', title, status: 'in-corso', phase: 'Produzione avviata', ratio: 0,
      startedAt: Date.now(), updatedAt: Date.now(), demoName: loaded.file.name,
      settings: activeSettings, lyrics: snapshot.lyrics, keyText: snapshot.keyText,
    };
    else jobRef.current = { ...jobRef.current, status: 'in-corso', phase: 'Produzione ripresa dal punto salvato', updatedAt: Date.now(), error: undefined };
    patchRemixSession({ settings: activeSettings, lyrics: snapshot.lyrics, keyText: snapshot.keyText, job: jobRef.current, demoName: loaded.file.name, demoDuration: loaded.duration });
    const offCancel = onBackgroundCancel(jobRef.current.id, () => abortRef.current?.abort());
    void startBackgroundJob(jobRef.current.id, `ZENO produce ${title}`, jobRef.current.phase, jobRef.current.ratio, { tab: 'remix' });
    const plan = currentMemoryPlan(loaded.duration, loaded.pcm.sampleRate || 44100);
    try { localStorage.setItem('zeno-demo-checkpoint', JSON.stringify({ file: loaded.file.name, duration: loaded.duration, at: Date.now(), safe: plan.safe })); } catch {}
    if (plan.safe) notice(`Modalità sicura memoria attiva (${plan.reason}): una versione alla volta, stem creati solo quando li ascolti/esporti. Qualità e spunte restano le tue.`);
    try {
      if (!loaded.pcm.channels[0]?.length) await loadFile(loaded.file);
      const loadedNow = loadedRef.current!;
      if (!snapshot.separated) {
        reportProgress({ ratio: 0.05, phase: 'Preparo master sulla demo originale' });
        const silent: Pcm = { sampleRate: loadedNow.pcm.sampleRate, channels: [new Float32Array(0), new Float32Array(0)] };
        const separation: SeparationResult = {
          vocals: silent, beat: loadedNow.pcm, original441: loadedNow.pcm, cacheKey: 'no-separation', chunks: 0, reusedChunks: 0, engine: 'Nessuna separazione scelta',
          metrics: { vocalEnergyRatio: 0, beatEnergyRatio: 1, correlation: 0, reconstructionError: 0, vocalPeak: 0, beatPeak: 1, warnings: ['Separazione spenta: non creo doppie/sporche/armonie e non metto Auto-Tune sul beat. Applico solo master e controllo finale scelti alla demo originale.'] },
        };
        const safeSettings: RemixSettings = {
          ...activeSettings, autotuneEnabled: false,
          production: {
            ...activeSettings.production, clean: false, doubles: false, sporche: false,
            harmonies: false, adlibEnhance: false, voiceEffects: false, delay: false,
            reverb: false, balanceDucking: false, mix: false,
          },
        };
        await renderFromSeparation(separation, undefined, safeSettings, snapshot);
      } else {
      const separationKey = [loadedNow.file.name, loadedNow.file.size, loadedNow.file.lastModified, loadedNow.duration.toFixed(3), activeSettings.quality].join('|');
      let separation = separationCacheRef.current?.key === separationKey
        ? separationCacheRef.current.result : undefined;
      if (separation) {
        reportProgress({ ratio: 0.77, phase: 'Uso la separazione già pronta in memoria: niente ricalcolo' });
      } else {
        reportProgress({ ratio: 0.01, phase: 'Preparo i modelli offline sul telefono' });
        await prepareSeparationModel();
        separation = await separateTrack({
          pcm: loadedNow.pcm, quality: activeSettings.quality, signal: abortRef.current.signal,
          onProgress: (ratio, phase) => reportProgress({ ratio: ratio * 0.88, phase }),
        });
        separationCacheRef.current = { key: separationKey, result: separation };
      }
      // Libera la copia caricata: separati/originale441 bastano; se rifai,
      // ZENO ricarica dal file invece di tenere due demo complete in RAM.
      if (loadedNow.pcm !== separation.original441) setLoaded({ ...loadedNow, pcm: { sampleRate: loadedNow.pcm.sampleRate, channels: [new Float32Array(0), new Float32Array(0)] } });
      await yieldToUi();
      await renderFromSeparation(separation, undefined, activeSettings, snapshot);
      try { localStorage.removeItem('zeno-demo-checkpoint'); setCheckpoint(undefined); } catch {}
      }
      const currentResult = resultRef.current;
      if (jobRef.current && currentResult?.alignment?.status !== 'da-confermare') {
        jobRef.current = { ...jobRef.current, status: 'pronta', phase: 'Traccia pronta', ratio: 1, updatedAt: Date.now(), resultProjectId: currentResult?.project.id, notifiedAt: Date.now() };
        patchRemixSession({ job: jobRef.current });
        void notifyTrackReady(title, { tab: 'remix' });
      }
    } catch (e) {
      const aborted = (e as Error)?.name === 'AbortError';
      if (jobRef.current) {
        jobRef.current = { ...jobRef.current, status: aborted ? 'annullata' : 'errore', phase: aborted ? 'Produzione annullata' : 'Produzione interrotta: ripresa salvata', error: (e as Error)?.message ?? String(e), updatedAt: Date.now() };
        patchRemixSession({ job: jobRef.current });
        if (!aborted) void notifyJobProblem('errore', 'Produzione ZENO interrotta', 'Ho salvato il punto di ripresa: riapri ZENO e continua senza ricominciare da capo.', { tab: 'remix' });
      }
      if (aborted) notice('Elaborazione annullata. Originale intatto; i blocchi separati restano in cache per riprendere più veloce.');
      else if (isMemoryError(e)) throw new Error('Memoria del telefono esaurita durante la produzione. Ho salvato il punto di ripresa: chiudi altre app, riapri ZENO e riprova; userò la modalità sicura con una versione alla volta e stem solo su richiesta. Originale intatto.');
      else throw e;
    } finally {
      offCancel();
      if (jobRef.current) void stopBackgroundJob(jobRef.current.id);
      setBusy(false); setProgress(undefined);
    }
  }


  async function processOnline() {
    if (!loaded || busy) return;
    const activeSettings = structuredClone(settings) as RemixSettings;
    const snapshot = { lyrics, keyText, separated: activeSettings.production.separate, settingsKey: JSON.stringify([settings, lyrics, keyText]) };
    setBusy(true); abortRef.current = new AbortController();
    const title = loaded.file.name.replace(/\.[^.]+$/, '');
    jobRef.current = { id: uid(), kind: 'demo', title, status: 'in-corso', phase: 'Produzione online avviata', ratio: 0, startedAt: Date.now(), updatedAt: Date.now(), demoName: loaded.file.name, settings: activeSettings, lyrics, keyText };
    patchRemixSession({ settings: activeSettings, lyrics, keyText, job: jobRef.current, demoName: loaded.file.name, demoDuration: loaded.duration });
    const offCancel = onBackgroundCancel(jobRef.current.id, () => abortRef.current?.abort());
    void startBackgroundJob(jobRef.current.id, `ZENO produce online ${title}`, jobRef.current.phase, 0, { tab: 'remix' });
    try {
      saveOnlineConfig(onlineConfig);
      const done = await produceOnline({ config: onlineConfig, file: loaded.file, settings: activeSettings, lyrics, keyText, signal: abortRef.current.signal,
        onProgress: (ratio, phase) => reportProgress({ ratio, phase }) });
      reportProgress({ ratio: .97, phase: 'Scarico traccia pronta e stem dal server privato' });
      const kinds = ['final','meta','vocals','beat','doppie','sporche','armonie'].filter(k => done.state.outputs?.[k]);
      const blobs: Record<string,Blob> = {};
      for (const kind of kinds) blobs[kind] = await downloadOnline(onlineConfig, done.jobId, kind, abortRef.current.signal);
      const meta = JSON.parse(await blobs.meta.text());
      const decode = async (blob?: Blob): Promise<Pcm> => {
        if (!blob) return { sampleRate: 44100, channels: [new Float32Array(0), new Float32Array(0)] };
        const ctx = new AudioContext();
        try { return bufferToPcm(await ctx.decodeAudioData(await blob.arrayBuffer())); }
        finally { await ctx.close().catch(() => {}); }
      };
      const [finalPcm, vocals, beat, doppie, sporche, armonie] = await Promise.all([
        decode(blobs.final), decode(blobs.vocals), decode(blobs.beat), decode(blobs.doppie), decode(blobs.sporche), decode(blobs.armonie)]);
      const project = meta.project as Project;
      const separation: SeparationResult = { vocals, beat: meta.separated ? beat : loaded.pcm, original441: loaded.pcm,
        cacheKey: `online-${done.jobId}`, chunks: 0, reusedChunks: 0, engine: meta.engine, metrics: meta.metrics };
      const layers: ProductionLayers = { doubles: doppie, harmonies: armonie, sporche,
        sporcheEvents: meta.sporcheEvents ?? [], metrics: meta.layerMetrics ?? { doublesRms:0, harmoniesRms:0, sporcheRms:0, sporchePeak:0 } };
      const layerSources = new Map<string,Pcm>([[meta.sourceId, vocals]]);
      for (const track of project.tracks) {
        const kind = track.manual?.generatedKind;
        const pcm = kind === 'doppie' ? doppie : kind === 'sporche' ? sporche : kind === 'armonie' ? armonie : kind === 'originale' ? loaded.pcm : undefined;
        if (pcm && track.clips[0]) layerSources.set(track.clips[0].sourceId, pcm);
      }
      layerSourcesRef.current.set(project.id, layerSources);
      const old = resultRef.current;
      if (old) [old.finalUrl, old.vocalsUrl, old.beatUrl, ...Object.values(old.layerUrls ?? {})].forEach(u => { if (u && u !== loaded.url) URL.revokeObjectURL(u); });
      setResult({ separation, finalPcm, finalUrl: URL.createObjectURL(blobs.final), vocalsUrl:'', beatUrl:'',
        project, sourceId: meta.sourceId, bpm: meta.bpm, bpmConfidence: meta.bpmConfidence, keyLabel: meta.keyLabel,
        analysis: meta.analysis, loudness: meta.loudness, alignment: meta.alignment, notes: meta.notes ?? [], layers,
        finalCheck: meta.finalCheck, settings: activeSettings, lyrics, keyText, separated: !!meta.separated,
        selectedPreset: meta.selectedPreset ?? activeSettings.preset, layerUrls: {} });
      resultSettingsRef.current = snapshot.settingsKey;
      void db.putIn('jobs', { id:'demo-result', name:`${title}-zeno.wav`, blob:blobs.final, projectId:project.id, at:Date.now() }).catch(()=>{});
      patchRemixSession({ result:{ projectId:project.id, title:project.title, selectedPreset:activeSettings.preset, at:Date.now() } });
      if (jobRef.current) { jobRef.current={...jobRef.current,status:'pronta',phase:'Traccia pronta',ratio:1,updatedAt:Date.now(),resultProjectId:project.id,notifiedAt:Date.now()}; patchRemixSession({job:jobRef.current}); void notifyTrackReady(title,{tab:'remix'}); }
      notice('Traccia pronta online: telefono libero, originale intatto, progetto modificabile salvabile.');
    } catch (e) {
      const aborted=(e as Error)?.name==='AbortError';
      if (jobRef.current) { jobRef.current={...jobRef.current,status:aborted?'annullata':'errore',phase:aborted?'Produzione annullata':'Produzione online interrotta',error:(e as Error)?.message,updatedAt:Date.now()}; patchRemixSession({job:jobRef.current});
        if(!aborted) void notifyJobProblem('errore','Produzione online ZENO interrotta','Riapri ZENO: puoi riprovare online o usare il fallback locale.',{tab:'remix'}); }
      if (aborted) notice('Produzione online annullata. Originale intatto.'); else throw e;
    } finally { offCancel(); if(jobRef.current) void stopBackgroundJob(jobRef.current.id); setBusy(false); setProgress(undefined); }
  }

  async function confirmAndRender() {
    const current = resultRef.current;
    if (!current?.alignment || !loaded || busy) return;
    setBusy(true); abortRef.current = new AbortController();
    if (jobRef.current) {
      jobRef.current = { ...jobRef.current, status: 'in-corso', phase: 'Conferma ricevuta: completo la produzione', updatedAt: Date.now() };
      patchRemixSession({ job: jobRef.current, alignmentCorrections });
      void startBackgroundJob(jobRef.current.id, `ZENO produce ${jobRef.current.title}`, jobRef.current.phase, jobRef.current.ratio, { tab: 'remix' });
    }
    try {
      const confirmed = confirmAlignment(current.alignment, alignmentCorrections);
      const learned = learnFromConfirmedAlignment(training, current.alignment, confirmed);
      setTraining(learned);
      saveVoiceTrainingLocal(learned);
      await renderFromSeparation(current.separation, confirmed, current.settings, {
        lyrics: current.lyrics, keyText: current.keyText, separated: current.separated,
        settingsKey: resultSettingsRef.current ?? JSON.stringify([settings, lyrics, keyText]),
      });
      if (jobRef.current) {
        jobRef.current = { ...jobRef.current, status: 'pronta', phase: 'Traccia pronta', ratio: 1, updatedAt: Date.now(), notifiedAt: Date.now() };
        patchRemixSession({ job: jobRef.current });
        void notifyTrackReady(jobRef.current.title, { tab: 'remix' });
      }
    } catch (e) {
      if (jobRef.current) {
        jobRef.current = { ...jobRef.current, status: 'errore', phase: 'Produzione interrotta: ripresa salvata', error: (e as Error)?.message ?? String(e), updatedAt: Date.now() };
        patchRemixSession({ job: jobRef.current });
        void notifyJobProblem('errore', 'Produzione ZENO interrotta', 'Ho salvato il punto di ripresa: riapri ZENO e continua da lì.', { tab: 'remix' });
      }
      throw e;
    } finally { if (jobRef.current) void stopBackgroundJob(jobRef.current.id); setBusy(false); setProgress(undefined); }
  }

  async function chooseVersion(preset: StudioPreset) {
    const current = resultRef.current;
    if (!current || busy || current.selectedPreset === preset) return;
    let version = current.versions?.find(v => v.preset === preset);
    if (!version) {
      setBusy(true); abortRef.current = new AbortController();
      try {
        reportProgress({ ratio: 0.1, phase: `Preparo solo la versione ${preset === 'trap' ? 'Trap forte' : preset}` });
        const altProject = structuredClone(current.project);
        altProject.studio = { ...altProject.studio, preset, ...STUDIO_PRESETS[preset], production: current.settings.production };
        const sources = layerSourcesRef.current.get(current.project.id) ?? new Map();
        const alt = await renderStudioMix({
          project: altProject, beat: current.separation.beat, sources,
          duration: pcmDuration(current.separation.beat), mode: 'mix', signal: abortRef.current.signal,
          onProgress: p => reportProgress({ ratio: 0.1 + p.ratio * 0.85, phase: `Versione ${preset} · ${p.phase}` }),
        });
        version = { preset, label: preset === 'trap' ? 'Trap forte' : preset[0].toUpperCase()+preset.slice(1), pcm: alt.pcm, url: URL.createObjectURL(encodeWav(alt.pcm)) };
        // Tieni scelta precedente + nuova alternativa: mai tre mix completi.
        const keep = current.versions?.find(v => v.preset === current.selectedPreset);
        current.versions?.forEach(v => { if (v !== keep && v.url !== current.finalUrl) URL.revokeObjectURL(v.url); });
        current.versions = [...(keep ? [keep] : []), version];
      } finally { setBusy(false); setProgress(undefined); }
    }
    const chosen = version;
    setResult(cur => {
      if (!cur) return cur;
      const project = structuredClone(cur.project);
      project.studio = { ...project.studio, preset, ...STUDIO_PRESETS[preset], production: cur.settings.production };
      const measured = measureLoudness(chosen.pcm);
      return {
        ...cur, project, versions: current.versions, finalPcm: chosen.pcm, finalUrl: chosen.url,
        selectedPreset: preset, settings: { ...cur.settings, preset, ...STUDIO_PRESETS[preset] },
        loudness: { lufs: measured.lufs, truePeakDb: measured.truePeakDb },
        finalCheck: cur.settings.production.finalCheck ? analyzeFinalExport({
          mix: chosen.pcm, voices: cur.separated ? cur.separation.vocals : undefined,
          beat: cur.separation.beat, missingSources: 0, expectedDuration: pcmDuration(cur.separation.beat),
        }) : undefined,
      };
    });
    void db.putIn('jobs', { id: 'demo-result', name: `${baseName}-zeno.wav`, blob: encodeWav(chosen.pcm), projectId: current.project.id, at: Date.now() }).catch(() => {});
    patchRemixSession({ result: { projectId: current.project.id, savedProjectId: current.savedProjectId, title: current.project.title, selectedPreset: preset, at: Date.now() } });
    notice(`Versione ${preset === 'trap' ? 'Trap forte' : preset} scelta per export e progetto modificabile.`);
  }
  function lazyAudioUrl(kind: 'vocals'|'beat'|'doppie'|'sporche'|'armonie') {
    const current = resultRef.current; if (!current) return;
    const pcm = kind === 'vocals' ? current.separation.vocals : kind === 'beat' ? current.separation.beat : kind==='doppie'?current.layers?.doubles:kind==='sporche'?current.layers?.sporche:current.layers?.harmonies;
    if (!pcm?.channels[0]?.length) return;
    const url = URL.createObjectURL(encodeWav(pcm));
    setResult(cur => {
      if (!cur) return cur;
      if (kind === 'vocals') { if (cur.vocalsUrl) URL.revokeObjectURL(cur.vocalsUrl); return { ...cur, vocalsUrl: url }; }
      if (kind === 'beat') { if (cur.beatUrl) URL.revokeObjectURL(cur.beatUrl); return { ...cur, beatUrl: url }; }
      const old = cur.layerUrls?.[kind]; if (old) URL.revokeObjectURL(old);
      return { ...cur, layerUrls: { ...(cur.layerUrls ?? {}), [kind]: url } };
    });
  }

  async function saveAsProject(openAfter = false, auto = false): Promise<string | undefined> {
    if (savingPromiseRef.current) {
      const id = await savingPromiseRef.current;
      if (openAfter && id) await onOpenProject(id);
      return id;
    }
    const current = resultRef.current;
    const loadedNow = loadedRef.current;
    if (!current || !loadedNow) return undefined;
    const job = (async (): Promise<string> => {
      setSavingProject(true);
      try {
        if (current.savedProjectId && current.savedBeatId && current.savedSourceRemap) {
          const cleanProject = structuredClone(current.project);
          const project: Project = {
            ...cleanProject, id: current.savedProjectId, beatId: current.savedBeatId,
            updatedAt: Date.now(),
            tracks: cleanProject.tracks.map(t => ({
              ...t,
              clips: t.clips.map(c => ({ ...c, sourceId: current.savedSourceRemap![c.sourceId] ?? c.sourceId })),
            })),
          };
          await db.put(project);
          if (!auto) notice('Progetto modificabile aggiornato con la versione scelta.');
          return project.id;
        }
        const beatId = uid();
        const beat: Beat = {
          id: beatId,
          name: `${loadedNow.file.name.replace(/\.[^.]+$/, '')} · ${current.separated ? 'beat separato' : 'demo originale'}.wav`,
          blob: encodeWav(current.separation.beat), duration: pcmDuration(current.separation.beat), bpm: current.bpm,
          confidence: current.bpmConfidence, peaks: peaks(current.separation.beat.channels[0]),
          favorite: false, folder: 'Demo pronte',
          tags: current.separated ? ['demo', 'separato'] : ['demo', 'originale'], createdAt: Date.now(),
        };
        const cleanProject = structuredClone(current.project);
        const project: Project = { ...cleanProject, id: uid(), beatId, updatedAt: Date.now() };
        const sourceRemap = new Map<string,string>();
        project.tracks.forEach(t => t.clips.forEach(c => {
          if (!sourceRemap.has(c.sourceId)) sourceRemap.set(c.sourceId, uid());
        }));
        const layerSources = layerSourcesRef.current.get(current.project.id);
        const added: string[] = [];
        try {
          await db.add('beats', beat);
          for (const track of project.tracks) {
            for (const clip of track.clips) {
              const oldId = clip.sourceId;
              const pcm = layerSources?.get(oldId)
                ?? (oldId === current.sourceId ? current.separation.vocals : undefined);
              if (!pcm) throw new Error(`Manca l’audio della traccia «${track.name}»: progetto non salvato a metà.`);
              if (added.includes(oldId)) continue;
              await db.add('recordings', {
                id: sourceRemap.get(oldId)!, projectId: project.id, name: `${track.name}.wav`,
                blob: encodeWav(pcm), duration: pcmDuration(pcm), peaks: peaks(pcm.channels[0]), createdAt: Date.now(),
              });
              added.push(oldId); await yieldToUi();
            }
          }
          project.tracks.forEach(t => t.clips.forEach(c => {
            c.sourceId = sourceRemap.get(c.sourceId) ?? c.sourceId;
          }));
          await db.put(project);
          await db.add('versions', {
            id: uid(), projectId: project.id, at: Date.now(),
            data: structuredClone(project), kind: 'manuale',
          });
        } catch (e) {
          for (const id of added) await db.remove('recordings', sourceRemap.get(id) ?? id).catch(() => {});
          await db.remove('beats', beatId).catch(() => {});
          throw e;
        }
        setResult(r => r && r.project.id === current.project.id ? {
          ...r, savedProjectId: project.id, savedBeatId: beatId,
          savedSourceRemap: Object.fromEntries(sourceRemap),
        } : r);
        notice(auto
          ? 'Progetto modificabile salvato in background. Resta qui: ascolta A/B ed esporta quando vuoi.'
          : 'Progetto modificabile salvato: ogni traccia si può sistemare a mano.');
        patchRemixSession({ result: { projectId: current.project.id, savedProjectId: project.id, title: project.title, selectedPreset: current.selectedPreset, at: Date.now() } });
        await onProjectSaved?.(project.id);
        return project.id;
      } finally { setSavingProject(false); }
    })();
    savingPromiseRef.current = job;
    try {
      const id = await job;
      if (openAfter && id) await onOpenProject(id);
      return id;
    } finally {
      if (savingPromiseRef.current === job) savingPromiseRef.current = undefined;
    }
  }

  const autoSavedRef = useRef<string>();
  useEffect(() => {
    if (!result || result.stale || !result.settings.production.saveProject
      || result.alignment?.status === 'da-confermare') return;
    const key = `${result.project.id}:${result.selectedPreset}:${result.savedProjectId ?? 'new'}`;
    if (autoSavedRef.current === key) return;
    autoSavedRef.current = key;
    const id = setTimeout(() => { saveAsProject(false, true).catch(fail); }, 700);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result?.project.id, result?.selectedPreset, result?.savedProjectId, result?.stale]);
  const audioProps = (key: string) => ({
    onLoadedMetadata: (e: any) => { const t = audioTimesRef.current[key]; if (t && Math.abs(e.currentTarget.currentTime - t) > .5) e.currentTarget.currentTime = Math.min(t, e.currentTarget.duration || t); },
    onTimeUpdate: (e: any) => { audioTimesRef.current[key] = e.currentTarget.currentTime; },
    onPause: (e: any) => { audioTimesRef.current[key] = e.currentTarget.currentTime; patchRemixSession({ audioTimes: audioTimesRef.current }); },
  });
  const baseName = safeName(loaded?.file.name.replace(/\.[^.]+$/, '') ?? 'traccia-pronta');
  return <section className="remix-section">
    <div className="remix-hero">
      <p className="eyebrow">Demo pronta</p>
      <h2>Metti la demo. {APP_NAME} la produce tutta.</h2>
      <p>Separa beat e voce, pulisce, intona, crea doppie, sporche e armonie, poi mix e master. Alla fine ascolti A/B, esporti e apri il progetto modificabile quando vuoi tu.</p>
      <div className="remix-badges"><span>ONLINE · TELEFONO LIBERO</span><span>Fallback locale</span><span>Originale intoccabile</span></div>
    </div>

    <label className="upload remix-upload"><span>{loaded ? `↻ Cambia traccia · ${loaded.file.name}` : '+ Metti la demo · Produci tutto'}</span>
      <small>WAV, MP3, M4A o FLAC supportati dal telefono · da 3 secondi a 12 minuti · massimo 250 MB</small>
      <input type="file" accept="audio/*,.wav,.mp3,.m4a,.flac" disabled={busy}
        onChange={e => { const f = e.target.files?.[0]; if (f) loadFile(f).catch(fail); e.target.value = ''; }} />
    </label>
    {checkpoint && !result && !loaded && <p className="alert">Produzione precedente salvata: sto ricaricando la demo e riprendo dal punto salvato, senza ricominciare da zero.</p>}
    {restoredResultUrl && !result && <div className="remix-result"><h3>Traccia pronta salvata</h3><p>Ultimo risultato ritrovato esattamente dove eri.</p><audio controls src={restoredResultUrl} {...audioProps('finale')} />{restoredRemix.result?.savedProjectId && <button className="primary" onClick={() => onOpenProject(restoredRemix.result!.savedProjectId!)}>Apri progetto modificabile</button>}</div>}
    {loaded && <div className="remix-original"><strong>Originale</strong><span>{fmt(loaded.duration)} · {loaded.pcm.sampleRate} Hz</span><audio controls src={loaded.url} {...audioProps('originale')} /></div>}

    <ProductionChoices value={settings.production} autotune={settings.autotuneEnabled}
      disabled={busy} context="demo" separateAvailable={separationAvailable()}
      onAutotuneChange={autotuneEnabled => setSettings({ ...settings, autotuneEnabled })}
      onChange={production => setSettings({ ...settings, production })} />
    <div className="remix-grid">
      <div className="tool-panel">
        <h3>Come deve suonare</h3>
        <div className="segmented" aria-label="Qualità separazione">
          {(['rapida', 'professionale'] as const).map(q =>
            <button key={q} className={settings.quality === q ? 'on' : ''} disabled={busy}
              onClick={() => setSettings({ ...settings, quality: q })}>{q === 'rapida' ? 'Rapida' : 'Professionale'}</button>)}
        </div>
        <small>{settings.quality === 'professionale'
          ? 'Professionale: doppia passata per ridurre gli artefatti. Più lenta, qualità prima.'
          : 'Rapida: una passata. Utile per provare, poi rifai in Professionale.'}</small>
        <div className="segmented" aria-label="Preset effetti">
          {(['naturale', 'professionale', 'trap'] as StudioPreset[]).map(p =>
            <button key={p} className={settings.preset === p ? 'on' : ''} disabled={busy}
              onClick={() => setSettings({ ...settings, preset: p, ...STUDIO_PRESETS[p] })}>{p === 'trap' ? 'Trap forte' : p[0].toUpperCase() + p.slice(1)}</button>)}
        </div>
        <small>Solo tocchi e spunte qui: quantità, Auto-Tune, effetti, mix e master li regoli dopo, a mano e con precisione, nel progetto modificabile.</small>
      </div>

      <div className="tool-panel">
        <h3>Testo facoltativo</h3>
        <p>Incolla il testo se vuoi che {APP_NAME} colleghi ogni barra alla voce separata e metta Auto-Tune solo dove decidi. Senza testo, Auto-Tune lavora su tutta la voce separata.</p>
        <textarea className="remix-lyrics" value={lyrics} disabled={busy} rows={10}
          placeholder={'[Strofa]\nprima barra\nseconda barra\n\n[Ritornello]\nbarra che si ripete'}
          onChange={e => setLyrics(e.target.value)} />
        <small>{parsed.bars ? `${parsed.bars} barre · ${parsed.groups.length} gruppi · ${parsed.sections.join(', ')}` : 'Nessun testo: va bene lo stesso.'}</small>
        <p className="honest-note">Separazione onesta: voce già effettata/compressa può lasciare bleed o artefatti. {APP_NAME} non finge stem originali perfetti e non rovina l’originale.</p>
      </div>
    </div>

    <div className="tool-panel">
      <h3>Dove produce {APP_NAME}?</h3>
      <div className="segmented" aria-label="Produzione online o locale">
        <button className={useOnline ? 'on' : ''} disabled={busy} onClick={() => setUseOnline(true)}>Online · consigliato</button>
        <button className={!useOnline ? 'on' : ''} disabled={busy} onClick={() => setUseOnline(false)}>Sul telefono · fallback</button>
      </div>
      {useOnline ? <>
        <p>Il lavoro pesante lo fa il server privato gratuito: il telefono carica la demo, mostra il progresso e scarica la traccia pronta. Audio cancellato dal server entro 24 ore.</p>
        <label>Indirizzo server ZENO<input value={onlineConfig.apiUrl} disabled={busy} placeholder="https://zeno-online.vercel.app" onChange={e=>setOnlineConfig({...onlineConfig,apiUrl:e.target.value})} /></label>
        <label>PIN personale<input value={onlineConfig.pin} disabled={busy} type="password" autoComplete="off" placeholder="Il tuo PIN ZENO" onChange={e=>setOnlineConfig({...onlineConfig,pin:e.target.value})} /></label>
        {!onlineConfigured(onlineConfig) && <small>Server non ancora collegato: inserisci indirizzo e PIN dopo il deploy, oppure usa il fallback locale. Nessun token permanente nell’app.</small>}
      </> : <p>Fallback locale ottimizzato: stessa qualità professionale, ma su telefono debole può essere lento. Progresso vivo e checkpoint per blocco attivi.</p>}
    </div>

    {progress && <div className="alignment-progress" role="status">
      <strong>{progress.phase}</strong><span>{Math.round(progress.ratio * 100)}%</span>
      <progress max="1" value={progress.ratio} />
      <button onClick={() => abortRef.current?.abort()}>Annulla</button>
    </div>}
    <button className="primary wide remix-run" disabled={!loaded || busy} onClick={() => (useOnline ? processOnline() : process()).catch(fail)}>
      {busy ? (useOnline ? 'Il server sta producendo…' : 'Sto lavorando sul telefono…') : !loaded ? 'Metti prima la demo qui sopra' : 'Produci tutto secondo le mie spunte'}
    </button>
    {!loaded && <small className="center-hint">Carica la demo: poi scegli le spunte e premi Produci tutto.</small>}
    {loaded && settings.production.separate && !separationAvailable() &&
      <small className="center-hint">Anteprima web: per separare serve l’app Android. Spegni “Separa voce e beat” se vuoi solo master e controllo finale qui.</small>}

    {result && <div className="remix-result">
      <h3>{result.alignment?.status === 'da-confermare'
        ? 'Separazione pronta, allineamento da confermare'
        : result.separated ? 'Demo prodotta' : 'Demo originale masterizzata'}</h3>
      <div className="project-meta">
        <span>{result.bpm} BPM stimati</span><span>Tonalità {result.keyLabel}</span>
        <span>Note corrette {result.analysis.correctedNotes}/{result.analysis.notes}</span>
        <span>{Number.isFinite(result.loudness.lufs) && result.loudness.lufs !== 0 ? `${result.loudness.lufs.toFixed(1)} LUFS · ${result.loudness.truePeakDb.toFixed(1)} dBTP` : 'Master dopo conferma'}</span>
        <span>Versione {result.selectedPreset === 'trap' ? 'Trap forte' : result.selectedPreset}</span>
        {result.separated && <span>Blocchi ripresi {result.separation.reusedChunks}/{result.separation.chunks}</span>}
        {result.savedProjectId && <span>Progetto modificabile salvato</span>}
      </div>
      {result.stale && <p className="alert" role="alert">Hai cambiato le scelte: questo risultato è da rifare con “Produci tutto”. Export e progetto restano bloccati per non consegnare la versione sbagliata.</p>}
      {result.finalCheck && <div className="summary-box"><strong>Controllo finale</strong>
        {result.finalCheck.issues.map(i => <p key={i.code}>{i.level === 'ok' ? '✓' : '⚠'} {i.title} — {i.detail}</p>)}</div>}
      {!!result.layers?.sporcheEvents.length && <p className="notice">Sporche create: {result.layers.sporcheEvents.length} ({result.layers.sporcheEvents.map(e => e.label).slice(0,8).join(', ')}).</p>}
      {result.separation.metrics.warnings.map(w => <p key={w} className="honest-note">{w}</p>)}
      {result.notes.map(n => <p key={n}><small>{n}</small></p>)}
      {result.alignment && <div className="alignment-result">
        <strong>Testo collegato: {result.alignment.status}</strong>
        <small>{result.alignment.recognizedWords}/{result.alignment.expectedWords} parole agganciate · sicurezza {Math.round(result.alignment.confidence * 100)}%</small>
        {result.alignment.conflicts.slice(0, 8).map(c => <p key={c} className="conflict">{c}</p>)}
        <div className="alignment-bars">{result.alignment.bars.map(b =>
          <div className="alignment-bar-edit" key={b.bar}>
            <p><strong>Barra {b.bar}</strong> · {b.text} · {Math.round(b.coverage*100)}%</p>
            {result.alignment?.status === 'da-confermare' ? <div className="settings-grid">
              <label>Inizio (secondi)<input type="number" min="0" step="0.01" disabled={busy}
                value={alignmentCorrections[b.bar]?.start ?? b.start}
                onChange={e => setAlignmentCorrections(c => ({ ...c, [b.bar]: { start: +e.target.value, end: c[b.bar]?.end ?? b.end } }))} /></label>
              <label>Fine (secondi)<input type="number" min="0" step="0.01" disabled={busy}
                value={alignmentCorrections[b.bar]?.end ?? b.end}
                onChange={e => setAlignmentCorrections(c => ({ ...c, [b.bar]: { start: c[b.bar]?.start ?? b.start, end: +e.target.value } }))} /></label>
            </div> : <small>{fmt(b.start)}–{fmt(b.end)}</small>}
          </div>)}</div>
        {result.alignment.status === 'da-confermare' &&
          <button className="primary" disabled={busy || result.stale} onClick={() => confirmAndRender().catch(fail)}>
            Conferma barre corrette e fai il remix
          </button>}
      </div>}
      <div className="ab-grid">
        <label>A · Originale<audio controls src={loaded?.url} {...audioProps('originale')} /></label>
        <label>B · Traccia completa {APP_NAME}<audio controls src={result.finalUrl} {...audioProps('finale')} /></label>
        {result.separated && <label>Voce separata{result.vocalsUrl ? <audio controls src={result.vocalsUrl} /> : <button onClick={() => lazyAudioUrl('vocals')}>Prepara ascolto voce</button>}</label>}
        {result.separated && <label>Beat separato{result.beatUrl ? <audio controls src={result.beatUrl} /> : <button onClick={() => lazyAudioUrl('beat')}>Prepara ascolto beat</button>}</label>}
        {result.settings.production.doubles && <label>Doppie L/R{result.layerUrls?.doppie ? <audio controls src={result.layerUrls.doppie} /> : <button onClick={() => lazyAudioUrl('doppie')}>Prepara ascolto doppie</button>}</label>}
        {result.settings.production.sporche && <label>Sporche create{result.layerUrls?.sporche ? <audio controls src={result.layerUrls.sporche} /> : <button onClick={() => lazyAudioUrl('sporche')}>Prepara ascolto sporche</button>}</label>}
        {result.settings.production.harmonies && <label>Armonie / Cori{result.layerUrls?.armonies ? <audio controls src={result.layerUrls.armonies} /> : <button onClick={() => lazyAudioUrl('armonie')}>Prepara ascolto armonie</button>}</label>}
      </div>
      {result.alignment?.status !== 'da-confermare' && <div className="mix-versions"><strong>Tre versioni · una alla volta per non far crashare il telefono</strong><div className="mix-version-grid">
        {(['naturale','professionale','trap'] as StudioPreset[]).map(preset => {
          const v = result.versions?.find(x => x.preset === preset);
          const label = preset === 'trap' ? 'Trap forte' : preset[0].toUpperCase()+preset.slice(1);
          return <div className={`mix-version ${result.selectedPreset === preset ? 'chosen' : ''}`} key={preset}><strong>{label}</strong>
            {v ? <audio controls src={v.url} /> : <small>Si crea solo quando la chiedi.</small>}
            <button disabled={busy || result.stale || result.selectedPreset === preset} aria-pressed={result.selectedPreset === preset}
              onClick={() => chooseVersion(preset).catch(fail)}>
              {result.selectedPreset === preset ? 'Versione scelta' : v ? 'Usa questa' : 'Crea e usa questa'}</button></div>;
        })}
      </div></div>}
      <div className="row wrap-row">
        {result.settings.production.exportWav && <button className="primary" disabled={busy || result.stale || result.alignment?.status==='da-confermare'} onClick={() => deliverFile(`${baseName}-${APP_SLUG}-demo.wav`, encodeWav(result.finalPcm)).catch(fail)}>Traccia completa WAV</button>}
        {result.settings.production.exportMp3 && <button disabled={busy || result.stale || result.alignment?.status==='da-confermare'} onClick={() => encodeMp3(result.finalPcm).then(b => deliverFile(`${baseName}-${APP_SLUG}-demo.mp3`, b)).catch(fail)}>Traccia completa MP3</button>}
        {result.settings.production.exportStems && <button disabled={busy || result.stale || result.alignment?.status==='da-confermare'} onClick={() => deliverFiles(result.separated ? [
          { name: `${baseName}-beat.wav`, blob: encodeWav(result.separation.beat) },
          { name: `${baseName}-voce.wav`, blob: encodeWav(result.separation.vocals) },
          ...(result.settings.production.doubles && result.layers ? [{ name: `${baseName}-doppie.wav`, blob: encodeWav(result.layers.doubles) }] : []),
          ...(result.settings.production.sporche && result.layers ? [{ name: `${baseName}-sporche.wav`, blob: encodeWav(result.layers.sporche) }] : []),
          ...(result.settings.production.harmonies && result.layers ? [{ name: `${baseName}-armonie.wav`, blob: encodeWav(result.layers.harmonies) }] : []),
        ] : [
          { name: `${baseName}-demo-originale.wav`, blob: encodeWav(result.separation.original441) },
        ]).catch(fail)}>{result.separated ? 'Tracce separate' : 'Demo originale WAV'}</button>}
        <button disabled={busy || savingProject || result.stale || result.alignment?.status==='da-confermare'}
          onClick={() => saveAsProject(true).catch(fail)}>
          {savingProject ? 'Salvo progetto…' : result.savedProjectId ? 'Apri progetto modificabile salvato' : 'Salva e apri progetto modificabile'}
        </button>
      </div>
    </div>}
  </section>;
}
