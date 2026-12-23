import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AttackAnchor, AudioSource, Beat, BeatEdit, Clip, Material, Project, RecordTarget, RhymeEntry, STUDIO_PRESETS, StudioPreset, StudioScale, defaultBeatEdit, normalizeBeatEdit,
  PluginFxKey, Track, assistantSuggestions, normalizePluginFx, attackKey, barSeconds, defaultPluginFx, groupAtLine, lastWord, makeBackup, makeTrack, normalizeProject, parseLyrics, peaks,
  replaceLastWordOnLine, searchRhymes, splitClip, studioProcessingActive, syllables, toText, trimClip, uid,
} from './core';
import {
  anchorFor, buildTimeline, clearAttack, groupTimelineRange, mergeAutomaticAttacks,
  metronomeTimes, moveAttack, proposeAutomaticAttacks, sectionTimelineRange,
  setAttackLocked, snapToTimeline, targetKey, timelineBarAt, timelineGroupAt,
  type AttackTarget,
} from './attacks';
import { renderStudioMix, studioCacheKey, type StudioAnalysis } from './studioFx';
import { registerBack } from './backNav';
import { isRecordedTrack } from './punch';
import { VOCAL_PRESETS as DSP_PRESETS, VOCAL_PRESET_IDS, applyVocalPreset as applyDspPreset, isChainFxKey, type VocalPresetId } from './vocalPresets';
import { applyUserPreset, captureUserPreset, loadPhonePresets, mergeUserPresets, savePhonePresets } from './userPresets';
import { clampBpm, tapBpm } from './tempo';
import { loadHistory, loadNewerProjectSnapshot, saveHistory, saveProjectSnapshot } from './history';
import { currentMemoryPlan } from './memory';
import {
  activeAlignmentBars, applyAlignmentToAttacks, defaultRecordTarget,
  emptyVoiceTraining, forcedAlignTake, grammarForTarget,
  loadVoiceTrainingLocal, normalizeVoiceTraining, parseVoiceTraining, saveVoiceTrainingLocal,
  shiftAlignment, targetForBars, targetMatchesParsed,
  type VoiceTrainingProfile,
} from './alignment';
import { alignmentEngineAvailable, cancelAlignment, prepareAlignmentModel, recognizeTargetWords } from './voskNative';
import { assertExportFile, bufferToPcm, encodeAac, encodeWav, type Pcm } from './audio';
import { ENGLISH_RAP_WORDS, RIMARIO_SOURCE, loadRimario } from './rimario';
import { deliverFile, deliverFiles, safeName } from './files';
import * as db from './db';
import { APP_NAME, APP_SLUG } from './branding';
import {
  LatestWins, PLAY_LEAD_SEC, isSyntheticClickAfterPointer, playbackPosition,
  shouldSwitchToStudioRender, shouldSyncMeterState, shouldSyncPlayheadState,
  shouldSyncRenderProgress, transportStartMode,
} from './transport';
import { WorkerUnavailableError, renderInWorker, warmRenderWorker } from './renderClient';
import { installSessionFlush, loadSession, patchStudioSession } from './session';
import { notifyJobProblem, notifyTrackReady, onBackgroundCancel, startBackgroundJob, stopBackgroundJob, updateBackgroundJob } from './background';
import {
  analyzeFinalExport, chooseTakeInProject, editedBeatDuration, editedBeatPeaks,
  isBeatEditActive, mixVersionCacheDiscriminator, mixVersionSettings,
  renderEditedBeatPcm, transformTimeForBeatEditChange, type FinalExportAnalysis,
} from './enhancements';


const loadSourcesByIds = async (ids: Iterable<string>) => { const out: AudioSource[] = []; for (const id of new Set(ids)) { const src = await db.get<AudioSource>('recordings', id); if (src) out.push(src); } return out; };
function PluginControl({ label, hint, value, min=0, max=1, step=.01, reset=.5, format, onStart, onChange }: {
  label:string; hint?:string; value:number; min?:number; max?:number; step?:number; reset?:number;
  format?:(v:number)=>string; onStart?:()=>void; onChange:(v:number)=>void;
}) {
  const clamp=(v:number)=>Math.max(min,Math.min(max,Math.round(v/step)*step));
  // Slider tipo Voloco: il dito muove subito il controllo locale; il
  // progetto (e il render latest-wins) si aggiorna al massimo una
  // volta per frame, mai a ogni pixel. Fine gesto = commit finale.
  const [local, setLocal] = useState(value);
  const draggingRef = useRef(false);
  const pendingRef = useRef<number>();
  const rafRef = useRef(0);
  const changeRef = useRef(onChange); changeRef.current = onChange;
  useEffect(() => { if (!draggingRef.current) setLocal(value); }, [value]);
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  const commit = (v: number) => {
    pendingRef.current = v;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      if (pendingRef.current !== undefined) changeRef.current(pendingRef.current);
      pendingRef.current = undefined;
    });
  };
  const shown = draggingRef.current ? local : value;
  return <div className="plugin-control" onDoubleClick={()=>{onStart?.();setLocal(reset);onChange(reset);}}>
    <div className="row spread"><strong>{label}</strong><span>{format?format(shown):`${Math.round(shown*100)}%`}</span></div>
    <div className="plugin-control-row">
      <button type="button" aria-label={`Diminuisci ${label}`} onClick={()=>{onStart?.();const v=clamp(shown-step);setLocal(v);onChange(v);}}>−</button>
      <input type="range" min={min} max={max} step={step} value={shown} aria-label={label}
        onFocus={onStart}
        onPointerDown={e=>{draggingRef.current=true;onStart?.();e.currentTarget.setPointerCapture?.(e.pointerId);}}
        onPointerUp={()=>{draggingRef.current=false;cancelAnimationFrame(rafRef.current);rafRef.current=0;
          if(pendingRef.current!==undefined){changeRef.current(pendingRef.current);pendingRef.current=undefined;}}}
        onPointerCancel={()=>{draggingRef.current=false;cancelAnimationFrame(rafRef.current);rafRef.current=0;if(pendingRef.current!==undefined){changeRef.current(pendingRef.current);pendingRef.current=undefined;}}}
        onChange={e=>{const v=clamp(+e.target.value);setLocal(v);commit(v);}} />
      <button type="button" aria-label={`Aumenta ${label}`} onClick={()=>{onStart?.();const v=clamp(shown+step);setLocal(v);onChange(v);}}>+</button>
    </div>
    {hint && <small>{hint} · doppio tocco reset</small>}
  </div>;
}

function EditorToggle({ label, hint, on, disabled, onChange }: {
  label: string; hint: string; on: boolean; disabled?: boolean; onChange: (on: boolean) => void;
}) {
  return <button type="button" className={on ? 'editor-toggle on' : 'editor-toggle'} aria-pressed={on}
    disabled={disabled} onClick={() => onChange(!on)}>
    <span><strong>{label}</strong><small>{hint}</small></span><b>{on ? 'ON' : 'OFF'}</b>
  </button>;
}

type Tab = 'scrivi' | 'registra' | 'editor';
type WriteView = 'testo' | 'struttura' | 'focus';
type Tool = 'attacchi' | 'voce' | 'studio' | 'rimario' | 'assistente' | 'materiale' | 'importa' | 'versioni';
type Version = { id: string; projectId: string; at: number; data: Project; kind?: 'manuale' | 'automatico'; bytes?: number };
type LoopRange = { start: number; end: number; label: string };
const fmt = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
const fmtMs = (s: number) => `${fmt(s)}.${Math.floor((Math.max(0, s) % 1) * 10)}`;
const mixChannels=(buffer:AudioBuffer)=>{const out=new Float32Array(buffer.length);for(let ch=0;ch<buffer.numberOfChannels;ch++){const d=buffer.getChannelData(ch);for(let i=0;i<d.length;i++)out[i]=Math.max(out[i],Math.abs(d[i]));}return out;};

export default function Studio({ initial, beat, back, fail, notice }: {
  initial: Project; beat: Beat; back: () => void; fail: (e: unknown) => void; notice: (s: string) => void;
}) {
  const [p, setP] = useState<Project>(() => {
    const loaded = normalizeProject(initial);
    return loadNewerProjectSnapshot(loaded) ?? loaded;
  });
  const restoredStudio = loadSession().studio[initial.id] ?? {};
  const [tab, setTab] = useState<Tab>(restoredStudio.tab === 'registra' ? 'registra' : restoredStudio.tab === 'editor' || restoredStudio.tab === 'strumenti' ? 'editor' : 'scrivi');
  const [writeView, setWriteView] = useState<WriteView>((restoredStudio.writeView as WriteView) || 'testo');
  const [tool, setTool] = useState<Tool>((restoredStudio.tool as Tool) || 'attacchi');
  const [past, setPast] = useState<Project[]>(() => loadHistory(initial.id).past);
  const [future, setFuture] = useState<Project[]>(() => loadHistory(initial.id).future);
  const [versions, setVersions] = useState<Version[]>([]);
  const [sources, setSources] = useState<AudioSource[]>([]);
  const [saveState, setSaveState] = useState('Salvato');
  const [cursorLine, setCursorLine] = useState(restoredStudio.cursorLine ?? 0);
  const [focusGroup, setFocusGroup] = useState(restoredStudio.focusGroup ?? 0);
  const [playhead, setPlayhead] = useState(restoredStudio.playhead ?? 0);
  const [playing, setPlaying] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [loop, setLoop] = useState<LoopRange | undefined>(restoredStudio.loop);
  const [metro] = useState(false); // niente metronomo visibile/udibile
  const [metroVol, setMetroVol] = useState(restoredStudio.metroVol ?? 0.3);
  const [countdown, setCountdown] = useState(restoredStudio.countdown ?? true);
  const [selectedTrack, setSelectedTrack] = useState<string | undefined>(restoredStudio.selectedTrack ?? p.tracks[0]?.id);
  const [selectedClip, setSelectedClip] = useState<string | undefined>(restoredStudio.selectedClip);
  const [zoom, setZoom] = useState(restoredStudio.zoom ?? 18);
  const [showAllTracks, setShowAllTracks] = useState(restoredStudio.showAllTracks ?? false);
  const [snapOn, setSnapOn] = useState(restoredStudio.snapOn ?? true);
  const [restartPoint, setRestartPoint] = useState<number | undefined>(restoredStudio.restartPoint);
  const [exportName, setExportName] = useState(restoredStudio.exportName ?? '');
  const abGainRef = useRef(1);
  const lyricsLiveRef = useRef<HTMLDivElement>(null);
  const lyricsManualScrollRef = useRef(0);
  const [vocalPresetId, setVocalPresetId] = useState(() => p.tracks.find(t=>t.manual?.vocalPreset)?.manual?.vocalPreset ?? 'custom');
  // ZENO 2.9 design Voloco: Live Vocals / Key & Scale bottom sheet,
  // catena a 5 cerchi, lane Vocals visibili una alla volta (Add Layer).
  const [sheet, setSheet] = useState<'live' | 'key' | null>(null);
  const [chainSlot, setChainSlot] = useState<'FX' | 'Compressor' | 'EQ' | 'Echo' | 'Reverb'>('FX');
  // Indietro Android/UI: prima chiude la sheet aperta, poi torna alla
  // schermata precedente (editor/registra -> blocco note), infine App
  // chiude il progetto. Mai bloccato dentro una sheet.
  const sheetRef = useRef(sheet); sheetRef.current = sheet;
  const tabRef = useRef(tab); tabRef.current = tab;
  useEffect(() => registerBack(() => {
    if (sheetRef.current) { setSheet(null); return true; }
    if (tabRef.current !== 'scrivi') { setTab('scrivi'); return true; }
    return false;
  }), []);
  const [visibleLanes, setVisibleLanes] = useState(() => {
    const rec = p.tracks.filter(t => isRecordedTrack(t)).slice(0, 4);
    const withClips = rec.reduce((m, t, i) => t.clips.some(c => c.active !== false) ? i + 1 : m, 1);
    const sel = Math.max(0, rec.findIndex(t => t.id === (restoredStudio.selectedTrack ?? p.tracks[0]?.id)));
    return Math.min(4, Math.max(1, withClips, sel + 1));
  });
  const timelineRef = useRef<HTMLDivElement>(null);
  const [beatMutedFrom, setBeatMutedFrom] = useState<number>();
  const [presetName, setPresetName] = useState('');
  const [phonePresets, setPhonePresets] = useState(() => loadPhonePresets());
  const tapTimesRef = useRef<number[]>([]);
  const [recording, setRecording] = useState(false);
  const [count, setCount] = useState(0);
  const [micLevel, setMicLevel] = useState(0);
  const [clipping, setClipping] = useState(false);
  const [monitor, setMonitor] = useState(restoredStudio.monitor ?? false);
  const [latencyMs, setLatencyMs] = useState(() => { const v = Number(localStorage.getItem('sedici-latency-ms') ?? 0); return Number.isFinite(v) ? Math.max(-500, Math.min(500, v)) : 0; });
  const [importText, setImportText] = useState(restoredStudio.importText ?? '');
  const [rhymeIndex, setRhymeIndex] = useState<RhymeEntry[] | null>(null);
  const [rhymeQuery, setRhymeQuery] = useState(restoredStudio.rhymeQuery ?? '');
  const [includeEnglish, setIncludeEnglish] = useState(restoredStudio.includeEnglish ?? true);
  const [rhymeSyllables, setRhymeSyllables] = useState(restoredStudio.rhymeSyllables ?? 0);
  const [busy, setBusy] = useState('');
  const [renderProgress, setRenderProgress] = useState<{ phase: string; ratio: number } | null>(null);
  const [studioInfo, setStudioInfo] = useState<{ analysis: StudioAnalysis; lufs: number; truePeakDb: number } | null>(null);
  const [selectedAttack, setSelectedAttack] = useState(restoredStudio.selectedAttack ?? 'gruppo:0');
  const [shiftFollowing, setShiftFollowing] = useState(restoredStudio.shiftFollowing ?? false);
  const [attackZoom, setAttackZoom] = useState(restoredStudio.attackZoom ?? Math.max(6, Math.min(22, 340 / Math.max(1, beat.duration))));
  const [attackBusy, setAttackBusy] = useState(false);
  const [recordTarget, setRecordTarget] = useState<RecordTarget | undefined>(restoredStudio.recordTarget as RecordTarget | undefined);
  const [voiceTraining, setVoiceTraining] = useState<VoiceTrainingProfile>(() => emptyVoiceTraining());
  const [alignmentProgress, setAlignmentProgress] = useState<{ ratio: number } | null>(null);
  const [trainingWord, setTrainingWord] = useState('');
  const [trainingHeard, setTrainingHeard] = useState('');
  const [beatDraft, setBeatDraft] = useState<BeatEdit>(() => normalizeBeatEdit(initial.beatEdit, beat.duration));
  const [comparePreviewId, setComparePreviewId] = useState<string>();
  const [mixPreviewPreset, setMixPreviewPreset] = useState<StudioPreset>();
  const [finalCheck, setFinalCheck] = useState<FinalExportAnalysis>();
  const [finalCheckBusy, setFinalCheckBusy] = useState(false);
  const [partialTake, setPartialTake] = useState<any>();
  const [abMode, setAbMode] = useState<'scelto' | 'grezzo' | 'originale'>((restoredStudio.abMode as any) || 'scelto');
  const parsed = useMemo(() => parseLyrics(p.text), [p.text]);
  const timeline = useMemo(() => buildTimeline(parsed, p.bpm, p.attacks, p.offset, activeAlignmentBars(p)), [parsed, p.bpm, p.attacks, p.offset, p.tracks]);
  const currentGroup = groupAtLine(parsed, cursorLine);
  const selectedBarLine = parsed.lines[cursorLine]?.kind === 'bar' ? cursorLine : currentGroup?.lines[0]?.lineIndex ?? cursorLine;
  const selectedLine = parsed.lines[selectedBarLine]?.raw ?? '';
  const track = p.tracks.find(t => t.id === selectedTrack) ?? p.tracks[0];
  const clip = track?.clips.find(c => c.id === selectedClip);
  const beatEdit = normalizeBeatEdit(p.beatEdit, beat.duration);
  const effectiveBeatDuration = editedBeatDuration(beatEdit, beat.duration);
  const duration = Math.max(effectiveBeatDuration, ...p.tracks.flatMap(t => t.clips.map(c => c.start + c.duration)), 1);
  const effectiveBeatPeaks = useMemo(() => editedBeatPeaks(beat.peaks, beatEdit, beat.duration, 240),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [beat.peaks, beat.duration, JSON.stringify(beatEdit)]);
  const firstSave = useRef(true);
  const ctxRef = useRef<AudioContext>();
  const beatBufRef = useRef<AudioBuffer>();
  const sourceBufRef = useRef(new Map<string, AudioBuffer>());
  const nodesRef = useRef<AudioScheduledSourceNode[]>([]);
  const playRef = useRef<{ startedAt: number; startPos: number; loop?: LoopRange }>();
  const rafRef = useRef(0);
  const streamRef = useRef<MediaStream>();
  const recorderRef = useRef<MediaRecorder>();
  const micPromiseRef = useRef<Promise<MediaStream>>(); const meterRafRef = useRef(0); const micNodesRef = useRef<AudioNode[]>([]); const takeSeqRef = useRef(0); const latestTakeSeqRef = useRef(new Map<string, number>()); const selectedTrackRef = useRef(selectedTrack); selectedTrackRef.current = selectedTrack; const monitorRef = useRef(monitor); monitorRef.current = monitor; const warnedSourcesRef = useRef(new Set<string>()); const renderPromiseRef = useRef(new Map<string, Promise<{pcm:Pcm;buffer?:AudioBuffer;offset?:number;info:{analysis:StudioAnalysis;lufs:number;truePeakDb:number}}>>());
  const renderMetaRef = useRef(new Map<string,{quiet:boolean;controller:AbortController}>());
  const recRef = useRef<{ trackId: string; startPos: number; loop?: LoopRange; takeGroup: string; target?: RecordTarget; seq?: number }>();
  const alignmentAbortRef = useRef<AbortController>();
  const voiceTrainingRef = useRef(voiceTraining); voiceTrainingRef.current = voiceTraining;
  const timersRef = useRef<number[]>([]);
  const analyserRef = useRef<AnalyserNode>();
  const monitorGainRef = useRef<GainNode>();
  const stateRef = useRef({ p, metro, metroVol, recording });
  stateRef.current = { p, metro, metroVol, recording };
  const pRef = useRef(p); pRef.current = p;
  const startingRef = useRef(false);
  const scheduleTokenRef = useRef(0);
  const playheadRef = useRef(restoredStudio.playhead ?? 0);
  const lyricsRef = useRef<HTMLTextAreaElement>(null);
  const studioCacheRef = useRef(new Map<string, { pcm: Pcm; buffer?: AudioBuffer; offset?: number; info: { analysis: StudioAnalysis; lufs: number; truePeakDb: number } }>());
  const [liveRenderState,setLiveRenderState]=useState<'pronto'|'aggiorno'|'errore'>('pronto');
  const renderAbortRef = useRef<AbortController>();
  const renderControllersRef = useRef(new Map<string, AbortController>());
  const failRef = useRef(fail); failRef.current = fail;
  const saveSeqRef = useRef(0);
  const pastRef = useRef<Project[]>([]); pastRef.current = past;
  const futureRef = useRef<Project[]>([]); futureRef.current = future;
  const lastSnapRef = useRef('');
  const sourceSigRef = useRef(new Map<string,string>());
  const beatSigRef = useRef('');
  const scrollByTabRef = useRef<Record<string, number>>(restoredStudio.scrollByTab ?? {});
  const previousTabRef = useRef<Tab>((restoredStudio.tab as Tab) || 'scrivi');
  const attackAutoRef = useRef(false);
  const metroUntilRef = useRef(0);
  const masterGainRef = useRef<GainNode>();
  const beatPcmRef = useRef<Pcm>();
  const editedBeatRef = useRef<{ signature: string; pcm: Pcm; buffer?: AudioBuffer }>();
  const comparePreviewRef = useRef<string>(); comparePreviewRef.current = comparePreviewId;
  const mixPreviewRef = useRef<StudioPreset>(); mixPreviewRef.current = mixPreviewPreset;
  const playbackProjectRef = useRef<Project>();
  const draftPreviewRef = useRef<Project>();
  const sourcePcmRef = useRef(new Map<string, Pcm>());
  const decodePromiseRef = useRef<Promise<void>>();
  const playingRef = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const seekRef = useRef<HTMLInputElement>(null);
  const transportTimeRef = useRef<HTMLElement>(null);
  const meterBarRef = useRef<HTMLSpanElement>(null);
  const playheadSyncRef = useRef(0);
  const meterSyncRef = useRef(0);
  const renderProgressSyncRef = useRef(0);
  const pointerTransportRef = useRef(0);
  const previewRenderRef = useRef(new LatestWins());
  const liveGainRef = useRef(new Map<string, { gain: GainNode; pan: StereoPannerNode }>());
  const beatGainRef = useRef<{ gain: GainNode; pan: StereoPannerNode }>();
  const renderedModeRef = useRef(false);
  const liveFxRef = useRef<{eq:BiquadFilterNode;comp:DynamicsCompressorNode;delayWet:GainNode;reverbWet:GainNode;dryGain:GainNode;tunedGain:GainNode}>();
  const lastRenderedProjRef = useRef<Project>();
  const exportBlobCacheRef = useRef(new Map<string, Blob>());
  const zoomRef = useRef(zoom); zoomRef.current = zoom;
  const durationRef = useRef(duration); durationRef.current = duration;
  const setPlayingNow = (v: boolean) => { playingRef.current = v; setPlaying(v); };

  useEffect(() => {
    db.all<Version>('versions').then(v => setVersions(v.filter(x => x.projectId === p.id && x.kind !== 'automatico').sort((a, b) => b.at - a.at))).catch(fail);
    loadSourcesByIds(p.tracks.flatMap(t => t.clips.map(c => c.sourceId))).then(setSources).catch(fail);
    const profile = loadVoiceTrainingLocal();
    setVoiceTraining(profile); voiceTrainingRef.current = profile;
    const vv = window.visualViewport;
    let maxViewportHeight = Math.max(window.innerHeight, vv?.height ?? 0);
    let keyboardWasOpen = false;
    const onResize = () => {
      const el = document.activeElement;
      const editing = el instanceof HTMLTextAreaElement
        || (el instanceof HTMLInputElement && !['range','checkbox','file'].includes(el.type))
        || el instanceof HTMLSelectElement;
      maxViewportHeight = Math.max(maxViewportHeight, window.innerHeight, vv?.height ?? 0);
      const shrunk = !!vv && (vv.height < maxViewportHeight * 0.86 || vv.offsetTop > 40);
      // Su Android la WebView può ridimensionarsi insieme alla tastiera:
      // se stai scrivendo su schermo piccolo nascondo player/nav comunque.
      const smallTouch = window.innerWidth <= 760 && matchMedia('(pointer: coarse)').matches;
      const open = editing && (shrunk || smallTouch);
      document.body.classList.toggle('keyboard-open', open);
      if (open && !keyboardWasOpen && el instanceof HTMLElement)
        setTimeout(() => el.scrollIntoView({ block: 'center', behavior: 'smooth' }), 80);
      keyboardWasOpen = open;
    };
    vv?.addEventListener('resize', onResize); vv?.addEventListener('scroll', onResize);
    document.addEventListener('focusin', onResize); document.addEventListener('focusout', onResize); onResize();
    return () => { vv?.removeEventListener('resize', onResize); vv?.removeEventListener('scroll', onResize); document.removeEventListener('focusin', onResize); document.removeEventListener('focusout', onResize); document.body.classList.remove('keyboard-open'); stopTransport(); stopMic(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id]);
  useEffect(() => {
    const warm = () => {
      const ctx = getCtx();
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      void decodeBuffers().catch(() => {});
    };
    window.addEventListener('pointerdown', warm, { once: true, passive: true });
    return () => window.removeEventListener('pointerdown', warm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Pre-decodifica beat/voci all'apertura: Play non deve aspettare decode.
  useEffect(() => {
    warmRenderWorker(); const id = setTimeout(() => { void decodeBuffers().catch(() => {}); }, 40);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat.id, sources.length]);
  // Render Studio pre-scaldato in idle (cache), senza bloccare l'apertura.
  useEffect(() => {
    // Niente render inutili: pre-scalda solo se sei in Editor.
    if (tab !== 'editor' || !studioProcessingActive(p.studio) || beat.duration > 150) return;
    const id = setTimeout(() => {
      if (!recording && renderControllersRef.current.size === 0)
        void ensureStudioRender('mix').catch(() => {});
    }, 2600);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id, sources.length, tab]);
  useEffect(() => { setFinalCheck(undefined); }, [p]);
  useEffect(() => {
    if (!recordTarget && parsed.bars) setRecordTarget(defaultRecordTarget(parsed, timelineBarAt(timeline, playhead)?.bar ?? 1));
    if (recordTarget && (recordTarget.bars.some(b => b > parsed.bars) || !targetMatchesParsed(parsed, recordTarget))) setRecordTarget(defaultRecordTarget(parsed, 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed]);
  useEffect(() => {
    if (firstSave.current) { firstSave.current = false; return; }
    const seq = ++saveSeqRef.current;
    const snapId = setTimeout(() => saveProjectSnapshot(pRef.current), 600);
    setSaveState('Salvataggio…');
    const id = setTimeout(() => db.put(p).then(() => {
      if (saveSeqRef.current === seq) setSaveState('Salvato');
    }).catch(e => {
      if (saveSeqRef.current === seq) { setSaveState('Non salvato'); failRef.current(e); }
    }), 300);
    return () => { clearTimeout(id); clearTimeout(snapId); };
  }, [p]);
  useEffect(() => { localStorage.setItem('sedici-latency-ms', String(latencyMs)); }, [latencyMs]);
  useEffect(() => { const id=setTimeout(()=>saveHistory(initial.id, past, future),800); return ()=>clearTimeout(id); }, [initial.id, past, future]);
  useEffect(() => {
    if (focusGroup >= parsed.groups.length) setFocusGroup(Math.max(0, parsed.groups.length - 1));
    const lineCount = p.text.split('\n').length;
    if (cursorLine >= lineCount) setCursorLine(Math.max(0, lineCount - 1));
    const target = targetFromKey(selectedAttack);
    if (target.kind === 'gruppo' && target.groupIndex >= parsed.groups.length)
      setSelectedAttack(parsed.groups.length ? `gruppo:${parsed.groups.length - 1}` : 'beat');
    if (target.kind === 'barra' && target.bar > parsed.bars)
      setSelectedAttack(parsed.bars ? `barra:${parsed.bars}` : 'beat');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed.groups.length, parsed.bars, p.text]);
  useEffect(() => {
    if (!p.tracks.some(t => t.id === selectedTrack)) setSelectedTrack(p.tracks[0]?.id);
    if (selectedClip && !p.tracks.some(t => t.clips.some(c => c.id === selectedClip))) setSelectedClip(undefined);
  }, [p.tracks, selectedTrack, selectedClip]);
  const flushSave = async (): Promise<boolean> => {
    const seq = ++saveSeqRef.current;
    try { await db.put(pRef.current); if (saveSeqRef.current === seq) setSaveState('Salvato'); return true; }
    catch (e) { setSaveState('Non salvato'); fail(e); return false; }
  };
  useEffect(() => { const flush=()=>{ void db.put(pRef.current).catch(()=>{}); }; const vis=()=>{ if(document.hidden) flush(); }; window.addEventListener('pagehide',flush); document.addEventListener('visibilitychange',vis); return ()=>{window.removeEventListener('pagehide',flush);document.removeEventListener('visibilitychange',vis);}; }, []);
  useEffect(() => {
    const save = () => {
      void db.put(pRef.current).catch(() => {});
      const ta = lyricsRef.current;
      patchStudioSession(pRef.current.id, {
        tab, writeView, tool, cursorLine, focusGroup,
        selectionStart: ta?.selectionStart, selectionEnd: ta?.selectionEnd,
        textareaScrollTop: ta?.scrollTop,
        playhead: playbackPosition(playRef.current, ctxRef.current?.currentTime ?? 0, playheadRef.current, duration),
        wasPlaying: playingRef.current, loop, metro, metroVol, countdown,
        selectedTrack, selectedClip, zoom, showAllTracks, snapOn, restartPoint, exportName,
        monitor, importText, rhymeQuery, includeEnglish, rhymeSyllables,
        selectedAttack, shiftFollowing, attackZoom, abMode,
        scrollY: window.scrollY, scrollByTab: scrollByTabRef.current,
        recordTarget,
      });
    };
    const id = setTimeout(save, 250);
    const off = installSessionFlush(save);
    const interval = setInterval(save, 4000);
    const onVisible = () => {
      if (!document.hidden && ctxRef.current?.state === 'suspended') void ctxRef.current.resume().catch(() => {});
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => { clearTimeout(id); clearInterval(interval); off(); document.removeEventListener('visibilitychange', onVisible); save(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, writeView, tool, cursorLine, focusGroup, loop, metro, metroVol, countdown, selectedTrack, selectedClip, zoom, showAllTracks, snapOn, monitor, importText, rhymeQuery, includeEnglish, rhymeSyllables, selectedAttack, shiftFollowing, attackZoom, abMode, recordTarget, restartPoint, exportName]);
  useEffect(() => {
    // Rientro esatto: scroll, cursore/selezione testo e posizione player.
    const y = restoredStudio.scrollByTab?.[tab] ?? restoredStudio.scrollY;
    if (y) requestAnimationFrame(() => window.scrollTo({ top: y }));
    const ta = lyricsRef.current;
    if (ta && restoredStudio.selectionStart !== undefined) {
      ta.scrollTop = restoredStudio.textareaScrollTop ?? 0;
      try { ta.setSelectionRange(restoredStudio.selectionStart, restoredStudio.selectionEnd ?? restoredStudio.selectionStart); } catch {}
    }
    db.get<any>('jobs', `partial-take:${initial.id}`).then(rec => { if (rec?.blob?.size) setPartialTake(rec); }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    const previous = previousTabRef.current;
    if (previous !== tab) {
      scrollByTabRef.current[previous] = window.scrollY;
      previousTabRef.current = tab;
      requestAnimationFrame(() => window.scrollTo({ top: scrollByTabRef.current[tab] ?? 0 }));
    }
    if (tab !== 'registra' && !recording) stopMic();
  }, [tab, recording]);
  const firstViewRef = useRef(true); useEffect(() => { if (firstViewRef.current) { firstViewRef.current = false; return; } window.scrollTo({ top: 0 }); }, [writeView, tool]);
  useEffect(() => {
    if (attackAutoRef.current) return;
    const hasGroup = p.attacks.some(a => a.kind === 'gruppo' || a.kind === 'barra');
    const beatAnchor = p.attacks.find(a => a.kind === 'beat');
    if (hasGroup && beatAnchor && beatAnchor.origin !== 'predefinito') { attackAutoRef.current = true; return; }
    attackAutoRef.current = true;
    const id = setTimeout(() => { void analyzeAttacks(false).catch(() => {}); }, 700);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources.length]);
  useEffect(() => {
    if (tab === 'scrivi' && !rhymeIndex)
      loadRimario().then(setRhymeIndex).catch(fail);
  }, [tab, tool, rhymeIndex, fail]);

  const snap = () => {
    const json = JSON.stringify(pRef.current);
    if (json === lastSnapRef.current) return;
    lastSnapRef.current = json;
    const next = [...pastRef.current.slice(-49), structuredClone(pRef.current)];
    pastRef.current = next; setPast(next);
  };
  const edit = (fn: (d: Project) => void, keepFuture = false) => {
    const d = structuredClone(pRef.current); fn(d); d.updatedAt = Date.now();
    pRef.current = d; setP(d);
    if (!keepFuture) { futureRef.current = []; setFuture([]); }
    draftPreviewRef.current = undefined; setAbMode('scelto'); abGainRef.current = 1;
    setMixPreviewPreset(undefined); setComparePreviewId(undefined);
    setFinalCheck(undefined);
  };
  const change = (fn: (d: Project) => void) => { snap(); edit(fn); };
  // Slider: clone leggero (solo studio/tracce manual), niente clone
  // intero progetto a ogni frame. Feedback audio live immediato.
  const editLight = (fn: (d: Project) => void) => {
    const cur = pRef.current;
    const d: Project = { ...cur, studio: { ...cur.studio, production: { ...cur.studio.production } },
      tracks: cur.tracks.map(t => ({ ...t, manual: t.manual ? { ...t.manual, fx: t.manual.fx ? { ...t.manual.fx } : undefined, chain: t.manual.chain ? { ...t.manual.chain } : undefined, touched: t.manual.touched ? [...t.manual.touched] : undefined } : undefined })) };
    fn(d); d.updatedAt = Date.now(); pRef.current = d; setP(d);
    if (futureRef.current.length) { futureRef.current = []; setFuture([]); }
    updateLiveFx(d);
  };
  const syncDerived=(proj:Project)=>{ setBeatDraft(normalizeBeatEdit(proj.beatEdit,beat.duration)); setFinalCheck(undefined); setComparePreviewId(undefined); setMixPreviewPreset(undefined); draftPreviewRef.current=undefined; setAbMode('scelto'); lastSnapRef.current=''; };
  const undo = () => {
    const last = pastRef.current.at(-1); if (!last) return; stopTransport();
    const nextFuture = [structuredClone(pRef.current), ...futureRef.current].slice(0, 50);
    futureRef.current = nextFuture; setFuture(nextFuture);
    const nextPast = pastRef.current.slice(0, -1); pastRef.current = nextPast; setPast(nextPast);
    pRef.current = last; setP(last); syncDerived(last);
  };
  const redo = () => {
    const next = futureRef.current[0]; if (!next) return; stopTransport();
    const nextPast = [...pastRef.current.slice(-49), structuredClone(pRef.current)];
    pastRef.current = nextPast; setPast(nextPast);
    const nextFuture = futureRef.current.slice(1); futureRef.current = nextFuture; setFuture(nextFuture);
    pRef.current = next; setP(next); syncDerived(next);
  };

  function getCtx() {
    if (!ctxRef.current) {
      try { ctxRef.current = new AudioContext({ latencyHint: 'interactive' }); }
      catch { ctxRef.current = new AudioContext(); }
    }
    const ctx = ctxRef.current;
    if (!masterGainRef.current) {
      masterGainRef.current = ctx.createGain();
      masterGainRef.current.gain.value = 1;
      masterGainRef.current.connect(ctx.destination);
    }
    return ctx;
  }
  async function decodeBuffers() {
    if (decodePromiseRef.current) return decodePromiseRef.current;
    const job = (async () => {
      const ctx = getCtx();
      const beatSig = `${beat.id}:${beat.blob.size}:${beat.duration}:${beat.name}`;
      if (!beatBufRef.current || beatSigRef.current !== beatSig) {
        try { beatBufRef.current = await ctx.decodeAudioData(await beat.blob.arrayBuffer()); }
        catch { throw new Error(`Il beat «${beat.name}» è corrotto o in un formato non leggibile da questa WebView.`); }
        beatSigRef.current = beatSig;
        beatPcmRef.current = bufferToPcm(beatBufRef.current);
        editedBeatRef.current = undefined;
      }
      getEditedBeatPcm();
      // Voci in parallelo, non una dopo l'altra al click Play.
      const neededIds=new Set(pRef.current.tracks.flatMap(t=>t.clips.filter(c=>c.active!==false).map(c=>c.sourceId)));
      let available = sources;
      if ([...neededIds].some(id => !available.some(src => src.id === id))) {
        const all = await loadSourcesByIds(neededIds).catch(() => [] as AudioSource[]);
        const byId = new Map([...available, ...all].map(src => [src.id, src]));
        available = [...byId.values()];
        const referenced = available.filter(src => src.projectId === pRef.current.id || neededIds.has(src.id));
        if (referenced.length !== sources.length) setSources(referenced);
      }
      const toDecode = available.filter(src => {
        if (!neededIds.has(src.id)) return false;
        const sig = `${src.blob.size}:${src.duration}:${src.name}:${src.createdAt}`;
        if (sourceBufRef.current.has(src.id) && sourceSigRef.current.get(src.id) === sig) return false;
        sourceSigRef.current.set(src.id, sig);
        return true;
      });
      // Pre-decode in parallelo (max 3): buffer pronti prima del Play.
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(3, toDecode.length) }, async () => {
        while (cursor < toDecode.length) {
          const src = toDecode[cursor++];
          try {
            const buf = await ctx.decodeAudioData(await src.blob.arrayBuffer());
            sourceBufRef.current.set(src.id, buf);
            sourcePcmRef.current.set(src.id, bufferToPcm(buf));
            warnedSourcesRef.current.delete(src.id);
          } catch { if(!warnedSourcesRef.current.has(src.id)){warnedSourcesRef.current.add(src.id); fail(new Error(`La registrazione «${src.name}» non è leggibile: resta salvata, ma non suonerà finché non la sostituisci o reimporti il backup.`));} }
        }
      }));
    })();
    decodePromiseRef.current = job;
    try { await job; } finally { if (decodePromiseRef.current === job) decodePromiseRef.current = undefined; }
  }
  function getEditedBeatPcm(proj = pRef.current): Pcm {
    if (!beatPcmRef.current) throw new Error('Beat non ancora decodificato.');
    const edit = normalizeBeatEdit(proj.beatEdit, beat.duration);
    const signature = JSON.stringify([beat.id, edit]);
    if (editedBeatRef.current?.signature !== signature) {
      editedBeatRef.current = {
        signature,
        pcm: isBeatEditActive(edit, beat.duration) ? renderEditedBeatPcm(beatPcmRef.current, edit) : beatPcmRef.current,
      };
    }
    return editedBeatRef.current.pcm;
  }
  function getEditedBeatBuffer(ctx: AudioContext, proj = pRef.current): AudioBuffer | undefined {
    if (!beatBufRef.current) return undefined;
    const edit = normalizeBeatEdit(proj.beatEdit, beat.duration);
    if (!isBeatEditActive(edit, beat.duration)) return beatBufRef.current;
    const pcm = getEditedBeatPcm(proj);
    editedBeatRef.current!.buffer ??= pcmToBuffer(ctx, pcm);
    return editedBeatRef.current!.buffer;
  }
  async function ensureCtx() {
    const ctx = getCtx();
    if (ctx.state === 'suspended') await ctx.resume();
    await decodeBuffers();
    return ctx;
  }
  function stopNodes(immediate = false) {
    const nodes = nodesRef.current; nodesRef.current = [];
    const ctx = ctxRef.current; const master = masterGainRef.current;
    if (!immediate && ctx && master && nodes.length) {
      // Ramp brevissima anti-click, poi stop: la pausa resta immediata.
      const now = ctx.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(0, now + 0.006);
      nodes.forEach(n => { try { n.stop(now + 0.009); } catch { /* già fermo */ } });
      setTimeout(() => { if (masterGainRef.current === master) master.gain.value = abGainRef.current; }, 24);
    } else {
      nodes.forEach(n => { try { n.stop(); } catch { /* già fermo */ } });
      if (master) master.gain.value = abGainRef.current;
    }
  }
  function click(ctx: AudioContext, when: number, accent: boolean, vol = stateRef.current.metroVol) {
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.frequency.value = accent ? 1560 : 1040;
    gain.gain.setValueAtTime(vol * (accent ? 1 : 0.65), when);
    gain.gain.exponentialRampToValueAtTime(0.001, when + 0.055);
    osc.connect(gain).connect(masterGainRef.current ?? ctx.destination); osc.start(when); osc.stop(when + 0.07);
    nodesRef.current.push(osc);
  }

  function pcmToBuffer(ctx: AudioContext, pcm: Pcm): AudioBuffer {
    const buffer = ctx.createBuffer(2, Math.max(1, pcm.channels[0]?.length ?? 1), pcm.sampleRate);
    buffer.getChannelData(0).set(pcm.channels[0]);
    buffer.getChannelData(1).set(pcm.channels[1] ?? pcm.channels[0]);
    return buffer;
  }
  function studioRenderKey(mode: 'mix' | 'voices' | 'stem', onlyTrackId: string | undefined, proj: Project, win?: {start:number;duration:number}) {
    const sourceIds = [...new Set(proj.tracks.flatMap(t => t.clips.map(c => c.sourceId)))]
      .map(id => `${id}:${sourceSigRef.current.get(id) ?? sources.find(src => src.id === id)?.blob.size ?? '?'}`);
    return studioCacheKey({ project: proj, mode, onlyTrackId, sourceIds }) + (win ? `:win${win.start.toFixed(2)}:${win.duration}` : ':full');
  }
  const previewWindow = (center: number) => {
    const dur = Math.min(5, Math.max(3, duration));
    const start = Math.max(0, Math.min(Math.max(0, duration - dur), center - 1));
    return { start, duration: dur };
  };
  // ZENO 2.7 come Voloco: nel render entrano solo Voce 1-4 + Beat,
  // preset vocali, catena FX/Compressore/EQ/Echo/Riverbero/Volume e
  // Auto-Tune globale. Layer generati ed effetti extra di vecchi
  // progetti non suonano nascosti: il DSP core resta intatto.
  const volocoProject = (input: Project): Project => {
    const proj = structuredClone(input);
    proj.studio.production = { ...proj.studio.production,
      doubles: false, sporche: false, harmonies: false, adlibEnhance: false };
    proj.studio.autotuneScope = 'tutto';
    for (const kind of Object.keys(proj.studio.autotuneTracks) as (keyof typeof proj.studio.autotuneTracks)[])
      proj.studio.autotuneTracks[kind] = true;
    for (const t of proj.tracks) {
      if (t.manual?.generatedKind && t.manual.generatedKind !== 'originale') t.muted = true;
      // Fx/manual del preset vocale intatti: vocoder, chorus, talkbox,
      // pitch e formant sono il carattere scelto dalla lista, mai
      // strippati nel render. Solo i layer generati restano fuori.
    }
    return proj;
  };
  async function ensureStudioRender(mode: 'mix' | 'voices' | 'stem' = 'mix', onlyTrackId?: string, projIn = pRef.current, quiet = false, win?: {start:number;duration:number}) {
    let proj = volocoProject(projIn);
    if (win) {
      // Anteprima live Voloco: render breve intorno al playhead, non
      // tutta la canzone. Il cambio si sente in secondi; il render
      // completo resta per export e sostituisce l'anteprima dopo.
      proj = structuredClone(proj);
      proj.offset -= win.start;
      proj.attacks = (proj.attacks ?? []).map(a => ({...a, time: a.time - win.start}));
      for (const t of proj.tracks) t.clips = t.clips.flatMap(c => {
        const start = Math.max(c.start, win.start), end = Math.min(c.start + c.duration, win.start + win.duration);
        if (end <= start) return [];
        return [{...c, start: start - win.start, duration: end - start,
          sourceStart: c.sourceStart + (start - c.start), fadeIn: start > c.start ? 0 : c.fadeIn,
          fadeOut: end < c.start + c.duration ? 0 : c.fadeOut, alignment: undefined}];
      });
    }
    // Cache prima di decode/PCM: Play con render pronto non copia audio.
    const key = studioRenderKey(mode, onlyTrackId, projIn, win);
    const cached = studioCacheRef.current.get(key);
    if (cached) { studioCacheRef.current.delete(key); studioCacheRef.current.set(key,cached); setStudioInfo(cached.info); return cached; }
    const existing = renderPromiseRef.current.get(key);
    const existingMeta = renderMetaRef.current.get(key);
    if (existing && existingMeta && !existingMeta.controller.signal.aborted
      && (quiet || !existingMeta.quiet)) return existing;
    if (existingMeta?.quiet && !quiet) existingMeta.controller.abort();
    // Token/controller PRIMA del decode: ordine latest-wins = ordine
    // di chiamata, un vecchio decode lento non uccide il nuovo.
    const controller = new AbortController();
    if (quiet) previewRenderRef.current.adopt(controller);
    renderControllersRef.current.set(key, controller);
    renderMetaRef.current.set(key,{quiet,controller});
    let beatPcm: Pcm, sourcePcm: Map<string,Pcm>;
    try { ({ beatPcm, sourcePcm } = await decodeAll(proj)); }
    catch(e){ renderMetaRef.current.delete(key); renderControllersRef.current.delete(key); throw e; }
    if (controller.signal.aborted) { renderMetaRef.current.delete(key); renderControllersRef.current.delete(key);
      const e=new Error('Render annullato.'); e.name='AbortError'; throw e; }
    renderAbortRef.current = controller;
    if (!quiet) setRenderProgress({ phase: 'Analisi automatica sul telefono', ratio: 0 });
    const bgJobId = `studio-${pRef.current.id}`;
    const bgTimer = setTimeout(() => {
      void startBackgroundJob(bgJobId, `ZENO produce ${pRef.current.title}`, 'Studio automatico in corso', 0, { projectId: pRef.current.id });
    }, 2500);
    const offBgCancel = onBackgroundCancel(bgJobId, () => controller.abort());
    const job = (async () => {
      const beatForRender = win ? { sampleRate: beatPcm.sampleRate,
        channels: beatPcm.channels.map(c => c.slice(Math.round(win.start*beatPcm.sampleRate),
          Math.round((win.start+win.duration)*beatPcm.sampleRate))) } : beatPcm;
      // Solo i campioni della finestra: niente copia/trasferimento
      // dell'intera take per un'anteprima di 5 secondi.
      const slicedSources = win ? new Map([...sourcePcm.entries()].map(([id, pcm]) => {
        const clips = proj.tracks.flatMap(t => t.clips).filter(c => c.sourceId === id);
        if (!clips.length) return [id, pcm] as const;
        const from = Math.max(0, Math.min(...clips.map(c => c.sourceStart)) - 0.25);
        const to = Math.max(...clips.map(c => c.sourceStart + c.duration)) + 0.25;
        const a = Math.floor(from * pcm.sampleRate), b = Math.ceil(to * pcm.sampleRate);
        return [id, { sampleRate: pcm.sampleRate, channels: pcm.channels.map(c => c.subarray(a, Math.min(c.length, b))) }] as const;
      })) : sourcePcm;
      if (win) for (const t of proj.tracks) for (const c of t.clips) {
        const orig = sourcePcm.get(c.sourceId); if (!orig) continue;
        const clips = proj.tracks.flatMap(x => x.clips).filter(x => x.sourceId === c.sourceId);
        const from = Math.max(0, Math.min(...clips.map(x => x.sourceStart)) - 0.25);
        c.sourceStart -= from;
      }
      const renderArgs = {
        project: proj, beat: beatForRender, sources: slicedSources,
        duration: win ? win.duration : Math.max(editedBeatDuration(normalizeBeatEdit(proj.beatEdit, beat.duration), beat.duration), ...proj.tracks.flatMap(t => t.clips.map(c => c.start + c.duration)), 1), mode, onlyTrackId,
      };
      const onProgress = (progress: { phase: string; ratio: number }) => {
        const now = performance.now();
        if (!shouldSyncRenderProgress(renderProgressSyncRef.current, now, progress.ratio)) return;
        renderProgressSyncRef.current = now;
        if (!quiet) setRenderProgress(progress);
        void updateBackgroundJob(bgJobId, progress.phase, progress.ratio, `ZENO produce ${pRef.current.title}`);
      };
      // Background vero: Web Worker, UI libera per play/slider.
      // Fallback inline (yield tra clip/fasi + abort) solo se il
      // worker non esiste o crasha: stesso render, stesso risultato.
      let result;
      try {
        result = await renderInWorker(renderArgs, controller.signal, onProgress);
      } catch (e) {
        if ((e as Error)?.name === 'AbortError') throw e;
        if (!(e instanceof WorkerUnavailableError)) throw e;
        result = await renderStudioMix({ ...renderArgs, signal: controller.signal, onProgress });
      }
      const info = { analysis: result.analysis, lufs: result.loudness.after.lufs, truePeakDb: result.loudness.after.truePeakDb };
      const entry: { pcm: Pcm; buffer?: AudioBuffer; offset?: number; info: typeof info } = { pcm: result.pcm, offset: win?.start ?? 0, info };
      studioCacheRef.current.set(key, entry);
      // Cache limitata anche in byte: 8 render lunghi sul telefono
      // possono occupare centinaia di MB e far chiudere la WebView.
      const plan = currentMemoryPlan(beat.duration, result.pcm.sampleRate);
      const cacheBytes = () => [...studioCacheRef.current.values()]
        .reduce((n, e) => n + e.pcm.channels.reduce((m, c) => m + c.byteLength, 0)
          + (e.buffer ? e.buffer.length * e.buffer.numberOfChannels * 4 : 0), 0);
      while (studioCacheRef.current.size > 1
        && (studioCacheRef.current.size > plan.maxCachedRenders || cacheBytes() > plan.cacheBytes))
        studioCacheRef.current.delete(studioCacheRef.current.keys().next().value!);
      if (studioRenderKey(mode, onlyTrackId, pRef.current, win) === key) setStudioInfo(info);
      // Buffer pronto in idle: il passaggio al render è istantaneo.
      const warmBuffer = () => { if (ctxRef.current && !entry.buffer) entry.buffer = pcmToBuffer(ctxRef.current, entry.pcm); };
      if ('requestIdleCallback' in window) requestIdleCallback(warmBuffer, { timeout: 1200 });
      else setTimeout(warmBuffer, 60);
      return entry;
    })();
    renderPromiseRef.current.set(key, job);
    try { return await job; }
    finally {
      clearTimeout(bgTimer); offBgCancel(); void stopBackgroundJob(bgJobId);
      if (renderMetaRef.current.get(key)?.controller===controller) renderMetaRef.current.delete(key);
      renderPromiseRef.current.delete(key);
      renderControllersRef.current.delete(key);
      if (renderAbortRef.current === controller) renderAbortRef.current = undefined;
      if (renderControllersRef.current.size === 0) setRenderProgress(null);
    }
  }
  function cancelStudioRender() {
    previewRenderRef.current.cancel();
    renderControllersRef.current.forEach(controller => controller.abort());
    renderAbortRef.current?.abort();
    setRenderProgress(null);
    notice('Elaborazione Studio automatico annullata. Le registrazioni originali sono intatte.');
  }
  const clampTime = (t: number) => Number.isFinite(t) ? Math.max(0, Math.min(duration, t)) : 0;
  async function schedule(from: number, loopRange?: LoopRange, allowRecording = false) {
    if (stateRef.current.recording && !allowRecording) { notice('Stai registrando: ferma la take prima di ascoltare anteprime o cambiare riproduzione.'); return; }
    const token = ++scheduleTokenRef.current;
    // Stato immediato al click: il pulsante diventa Pausa subito.
    setPlayingNow(true); setPreparing(true);
    let proj = draftPreviewRef.current ?? stateRef.current.p;
    if (!draftPreviewRef.current && mixPreviewRef.current) {
      proj = structuredClone(proj);
      proj.studio = mixVersionSettings(proj.studio, mixPreviewRef.current);
      void mixVersionCacheDiscriminator(proj.studio, mixPreviewRef.current);
    }
    proj = volocoProject(proj);
    playbackProjectRef.current = proj;
    const safeFrom = clampTime(from);
    setPlayhead(safeFrom); playheadRef.current = safeFrom;
    let ctx: AudioContext;
    try {
      ctx = getCtx();
      // Niente await sul percorso normale: resume parte in parallelo,
      // le source sono schedulate a +8 ms sul clock audio e suonano
      // appena il contesto gira. Buffer pre-decodificati = play <100 ms.
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      if (!beatBufRef.current) await decodeBuffers();
    } catch (e) {
      if (token === scheduleTokenRef.current) { setPlayingNow(false); setPreparing(false); fail(e); }
      return;
    }
    if (token !== scheduleTokenRef.current) return;
    const manualWanted = proj.studio.enabled && proj.tracks.some(t => t.manual && (
      (t.manual.touched?.length ?? 0) > 0
      || ['clean','delay','reverb'].some(k => Math.abs((t.manual as any)[k] - 0.5) > 0.001)
    ));
    const studioWanted = studioProcessingActive(proj.studio) || manualWanted;
    const win = previewWindow(safeFrom);
    const renderCached = studioWanted
      ? studioCacheRef.current.has(studioRenderKey('voices', undefined, proj))
        || studioCacheRef.current.has(studioRenderKey('voices', undefined, proj, win)) : false;
    const mode = transportStartMode(studioWanted, renderCached);
    if (mode === 'studio') {
      const cachedRender = studioCacheRef.current.get(studioRenderKey('voices', undefined, proj))
        ?? studioCacheRef.current.get(studioRenderKey('voices', undefined, proj, win));
      if (cachedRender) { lastRenderedProjRef.current = structuredClone(proj); startPlayback(ctx, safeFrom, loopRange, token, { ...cachedRender, voicesOnly: true }); setPreparing(false); return; }
      const rendered = await ensureStudioRender('voices', undefined, proj, true, win).catch(() => undefined);
      if (token !== scheduleTokenRef.current) return;
      if (rendered) { lastRenderedProjRef.current = structuredClone(proj); startPlayback(ctx, safeFrom, loopRange, token, { ...rendered, voicesOnly: true }); setPreparing(false); return; }
    }
    // Parte subito con beat+voci disponibili; Studio arriva dopo se serve.
    startPlayback(ctx, safeFrom, loopRange, token);
    setPreparing(false);
    if (mode === 'raw-now-render-later') {
      void ensureStudioRender('voices', undefined, proj, true, win).then(rendered => {
        if (!shouldSwitchToStudioRender({
          tokenAtStart: token, currentToken: scheduleTokenRef.current,
          playing: playingRef.current, recording: stateRef.current.recording,
        })) return;
        switchToRender({ ...rendered, voicesOnly: true });
        void ensureStudioRender('voices', undefined, proj, true).then(full => {
          if (shouldSwitchToStudioRender({tokenAtStart: token, currentToken: scheduleTokenRef.current,
            playing: playingRef.current, recording: stateRef.current.recording})) switchToRender({ ...full, voicesOnly: true });
        }).catch(()=>{});
      }).catch(e => {
        if ((e as Error)?.name !== 'AbortError' && token === scheduleTokenRef.current)
          notice('Studio automatico non pronto: continuo con l’audio grezzo, senza fermare il beat.');
      });
    }
    // Voci non ancora decodificate: appena pronte, riaggancia senza doppie source.
    if (proj.tracks.some(t => t.clips.some(c => c.active !== false && !sourceBufRef.current.has(c.sourceId)))) {
      void decodeBuffers().then(() => {
        if (!shouldSwitchToStudioRender({
          tokenAtStart: token, currentToken: scheduleTokenRef.current,
          playing: playingRef.current, recording: stateRef.current.recording,
        }) || mode === 'studio') return;
        const pos = playbackPosition(playRef.current, ctx.currentTime, playheadRef.current, duration);
        startPlayback(ctx, pos, playRef.current?.loop, token);
      }).catch(() => {});
    }
  }
  // Live preview: il play non si ferma mai per una modifica. Il nuovo
  // render entra alla posizione corrente con micro-rampa anti-click;
  // finché non è pronto continua a suonare quello precedente.
  function switchToRender(rendered: { pcm: Pcm; buffer?: AudioBuffer; offset?: number; voicesOnly?: boolean }) { lastRenderedProjRef.current = structuredClone(pRef.current);
    const ctx = ctxRef.current;
    if (!ctx || !playingRef.current || stateRef.current.recording) return;
    const pos = playbackPosition(playRef.current, ctx.currentTime, playheadRef.current, duration);
    stopNodes(false);
    startPlayback(ctx, Math.min(duration, pos + 0.02), playRef.current?.loop, scheduleTokenRef.current, rendered);
  }
  /** Playhead visivo fuori da React: CSS var + DOM diretto a ogni frame. */
  function paintPlayhead(pos: number) {
    const root = rootRef.current;
    if (root) {
      root.style.setProperty('--playhead-ratio', String(Math.max(0, Math.min(1, pos / Math.max(1, durationRef.current)))));
      root.style.setProperty('--playhead-x', `${pos * zoomRef.current}px`);
    }
    // Playhead centrale come Voloco: la timeline scorre sotto la linea.
    const tl = timelineRef.current;
    if (tl) tl.scrollLeft = Math.max(0, 104 + pos * zoomRef.current - tl.clientWidth / 2);
    if (seekRef.current && document.activeElement !== seekRef.current)
      seekRef.current.value = String(Math.min(pos, durationRef.current));
    if (transportTimeRef.current) transportTimeRef.current.textContent = fmtMs(pos);
  }
  const liveTrackGainValue = (t: Track, proj: Project) =>
    t.muted || (proj.tracks.some(x => x.solo) && !t.solo) ? 0 : t.volume;
  /**
   * Volume/pan/mute/solo live immediati: gain node per traccia.
   * Se sta suonando il render unico, si passa subito (sincrono) alle
   * sorgenti grezze con gain live; il nuovo render latest-wins entra
   * dopo senza fermare il play. Niente attesa del render per il volume.
   */
  // Feedback ISTANTANEO mentre muovi lo slider: nodi WebAudio sulla
  // sola voce (EQ/comp/echo/reverb + crossfade dry/tuned per Amount),
  // ramp 10 ms. Il render esatto sostituisce dopo, senza attesa udibile.
  function updateLiveFx(proj: Project) {
    const fx = liveFxRef.current; const ctx = ctxRef.current;
    if (!fx || !ctx || !playingRef.current) return;
    const now = ctx.currentTime; const last = lastRenderedProjRef.current;
    const tr = proj.tracks.find(t => t.clips.some(c => c.active !== false));
    const ltr = last?.tracks.find(t => t.id === tr?.id);
    const dDelay = (tr?.manual?.delay ?? .5) - (ltr?.manual?.delay ?? tr?.manual?.delay ?? .5);
    const dReverb = (tr?.manual?.reverb ?? .5) - (ltr?.manual?.reverb ?? tr?.manual?.reverb ?? .5);
    const dEq = (normalizePluginFx(tr?.manual?.fx).eq) - (normalizePluginFx(ltr?.manual?.fx).eq);
    const dComp = (normalizePluginFx(tr?.manual?.fx).compressor) - (normalizePluginFx(ltr?.manual?.fx).compressor);
    fx.delayWet.gain.setTargetAtTime(Math.max(0, dDelay) * .7, now, .01);
    fx.reverbWet.gain.setTargetAtTime(Math.max(0, dReverb) * .7, now, .01);
    fx.eq.gain.setTargetAtTime(dEq * 14, now, .01);
    fx.comp.threshold.setTargetAtTime(-18 - Math.max(0, dComp) * 24, now, .01);
    fx.comp.ratio.setTargetAtTime(1 + Math.max(0, dComp) * 8, now, .01);
    const amount = proj.studio.autotuneEnabled ? proj.studio.tuneAmount : 0;
    fx.tunedGain.gain.setTargetAtTime(amount, now, .01);
    fx.dryGain.gain.setTargetAtTime(1 - amount, now, .01);
  }
  function syncLiveGains() {
    const ctx = ctxRef.current;
    if (!ctx || !playingRef.current || stateRef.current.recording) return;
    const proj = pRef.current;
    if (renderedModeRef.current) {
      // Mai tornare grezzo per volume/mute: resta Auto-Tune/plugin,
      // l'anteprima finestra aggiornata entra appena pronta.
      playbackProjectRef.current = proj;
      return;
    }
    const now = ctx.currentTime;
    if (beatGainRef.current) {
      beatGainRef.current.gain.gain.setTargetAtTime(proj.beatVolume, now, 0.01);
      beatGainRef.current.pan.pan.setTargetAtTime(proj.beatPan, now, 0.01);
    }
    for (const t of proj.tracks) {
      const node = liveGainRef.current.get(t.id);
      if (!node) continue;
      node.gain.gain.setTargetAtTime(liveTrackGainValue(t, proj), now, 0.01);
      node.pan.pan.setTargetAtTime(t.pan, now, 0.01);
    }
  }
  function startPlayback(
    ctx: AudioContext, from: number, loopRange: LoopRange | undefined, token: number,
    rendered?: { pcm: Pcm; buffer?: AudioBuffer; offset?: number; voicesOnly?: boolean },
  ) {
    if (token !== scheduleTokenRef.current) return;
    stopNodes(true);
    if (masterGainRef.current) masterGainRef.current.gain.value = abGainRef.current;
    const proj = playbackProjectRef.current ?? stateRef.current.p;
    from = clampTime(from);
    const renderedEnd = rendered ? (rendered.offset ?? 0) + rendered.pcm.channels[0].length / rendered.pcm.sampleRate : duration;
    const end = loopRange ? Math.min(duration, Math.max(from + 0.01, loopRange.end)) : Math.max(from + 0.01, renderedEnd);
    const t0 = ctx.currentTime + PLAY_LEAD_SEC;
    renderedModeRef.current = !!rendered;
    liveGainRef.current.clear(); beatGainRef.current = undefined;
    const addBuffer = (buffer: AudioBuffer, start: number, sourceStart: number, dur: number, volume: number, pan: number, fadeIn = 0, fadeOut = 0, dest?: AudioNode) => {
      if (dur <= 0.01) return;
      const src = ctx.createBufferSource(); src.buffer = buffer;
      const gain = ctx.createGain(); const panner = ctx.createStereoPanner(); panner.pan.value = pan;
      const when = t0 + Math.max(0, start - from);
      const audible = Math.min(dur, end - Math.max(start, from));
      if (audible <= 0.01) return;
      gain.gain.setValueAtTime(fadeIn > 0 && start >= from ? 0 : volume, when);
      if (fadeIn > 0 && start >= from) gain.gain.linearRampToValueAtTime(volume, when + Math.min(fadeIn, audible));
      if (fadeOut > 0) { gain.gain.setValueAtTime(volume, Math.max(when, when + audible - fadeOut)); gain.gain.linearRampToValueAtTime(0, when + audible); }
      if (dest) src.connect(gain).connect(dest);
      else src.connect(gain).connect(panner).connect(masterGainRef.current ?? ctx.destination);
      const safeSourceStart = Math.max(0, Math.min(buffer.duration - 0.01, sourceStart));
      src.start(when, safeSourceStart, Math.min(audible + 0.02, buffer.duration - safeSourceStart));
      nodesRef.current.push(src);
    };
    // Bus voce live: EQ -> comp -> dry + echo + riverbero -> master.
    // Beat sempre grezzo separato, mai in questa catena.
    const voiceBus = ctx.createGain();
    const eq = ctx.createBiquadFilter(); eq.type = 'peaking'; eq.frequency.value = 3500; eq.Q.value = .8; eq.gain.value = 0;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = 0; comp.ratio.value = 1;
    const dryGain = ctx.createGain(); const tunedGain = ctx.createGain();
    const delayNode = ctx.createDelay(2); delayNode.delayTime.value = Math.max(.08, 60 / Math.max(40, proj.bpm) * .75);
    const delayFb = ctx.createGain(); delayFb.gain.value = .32;
    const delayWet = ctx.createGain(); delayWet.gain.value = 0;
    const convolver = ctx.createConvolver();
    { const len = Math.floor(ctx.sampleRate * 1.6); const ir = ctx.createBuffer(2, len, ctx.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.4) * .5; }
      convolver.buffer = ir; }
    const reverbWet = ctx.createGain(); reverbWet.gain.value = 0;
    voiceBus.connect(eq); eq.connect(comp); comp.connect(masterGainRef.current ?? ctx.destination);
    comp.connect(delayNode); delayNode.connect(delayFb); delayFb.connect(delayNode);
    delayNode.connect(delayWet); delayWet.connect(masterGainRef.current ?? ctx.destination);
    comp.connect(convolver); convolver.connect(reverbWet); reverbWet.connect(masterGainRef.current ?? ctx.destination);
    dryGain.connect(voiceBus); tunedGain.connect(voiceBus);
    liveFxRef.current = { eq, comp, delayWet, reverbWet, dryGain, tunedGain };
    const amount0 = proj.studio.autotuneEnabled ? proj.studio.tuneAmount : 0;
    tunedGain.gain.value = rendered?.voicesOnly ? amount0 : 0;
    dryGain.gain.value = rendered?.voicesOnly ? 1 - amount0 : 1;
    const addBeatRaw = () => {
      const editedBuffer = getEditedBeatBuffer(ctx, proj);
      const editedDuration = editedBeatDuration(normalizeBeatEdit(proj.beatEdit, beat.duration), beat.duration);
      if (editedBuffer && from < editedDuration) {
        const gain = ctx.createGain(); gain.gain.value = proj.beatVolume;
        const pan = ctx.createStereoPanner(); pan.pan.value = proj.beatPan;
        gain.connect(pan).connect(masterGainRef.current ?? ctx.destination);
        beatGainRef.current = { gain, pan };
        addBuffer(editedBuffer, from, from, Math.min(editedDuration, end) - from, 1, 0, 0, 0, gain);
      }
    };
    const addDryVoices = () => {
      for (const tr of proj.tracks) {
        const gain = ctx.createGain(); gain.gain.value = liveTrackGainValue(tr, proj);
        const pan = ctx.createStereoPanner(); pan.pan.value = tr.pan;
        gain.connect(pan).connect(dryGain);
        liveGainRef.current.set(tr.id, { gain, pan });
        for (const c of tr.clips) {
          const buf = sourceBufRef.current.get(c.sourceId);
          if (!buf || c.active === false || c.start + c.duration <= from || c.start >= end) continue;
          const skip = Math.max(0, from - c.start);
          addBuffer(buf, Math.max(c.start, from), c.sourceStart + skip, c.duration - skip, 1, 0, skip ? 0 : c.fadeIn, c.fadeOut, gain);
        }
      }
    };
    if (rendered && !rendered.voicesOnly) {
      rendered.buffer ??= pcmToBuffer(ctx, rendered.pcm);
      addBuffer(rendered.buffer, from, from - (rendered.offset ?? 0), Math.min(renderedEnd, end) - from, 1, 0);
    } else if (rendered?.voicesOnly) {
      addBeatRaw();
      rendered.buffer ??= pcmToBuffer(ctx, rendered.pcm);
      addBuffer(rendered.buffer, from, from - (rendered.offset ?? 0), Math.min(renderedEnd, end) - from, 1, 0, 0, 0, tunedGain);
      addDryVoices();
    } else { addBeatRaw(); addDryVoices();
    }
    const scheduleClicks = (clickFrom: number, clickTo: number) => {
      if (!stateRef.current.metro) return;
      const projTimeline = buildTimeline(parseLyrics(proj.text), proj.bpm, proj.attacks, proj.offset, activeAlignmentBars(proj));
      for (const m of metronomeTimes(projTimeline, clickFrom, Math.min(end, clickTo)))
        click(ctx, t0 + m.time - from, m.accent);
      metroUntilRef.current = Math.min(end, clickTo);
    };
    scheduleClicks(from, from + 20);
    playRef.current = { startedAt: t0, startPos: from, loop: loopRange };
    setPlayingNow(true); playheadRef.current = from; paintPlayhead(from);
    if (shouldSyncPlayheadState(playheadSyncRef.current, performance.now(), true)) {
      playheadSyncRef.current = performance.now(); setPlayhead(from);
    }
    cancelAnimationFrame(rafRef.current);
    const tick = () => {
      const pr = playRef.current; if (!pr || !ctxRef.current) return;
      const pos = pr.startPos + ctxRef.current.currentTime - pr.startedAt;
      if (pr.loop && pos >= pr.loop.end) {
        if (recRef.current?.loop) { void rotateLoopTake(); }
        void schedule(pr.loop.start, pr.loop, true);
        return;
      }
      if (pos >= end + 0.05) {
        if (rendered && end < duration - 0.1) { void schedule(end, pr.loop); return; }
        stopTransport(); setPlayhead(0); playheadRef.current = 0; paintPlayhead(0); return;
      }
      if (stateRef.current.metro && pos > metroUntilRef.current - 4 && metroUntilRef.current < end)
        scheduleClicks(metroUntilRef.current, metroUntilRef.current + 20);
      const clamped = Math.max(0, Math.min(duration, pos));
      playheadRef.current = clamped;
      paintPlayhead(clamped);
      const nowMs = performance.now();
      if (shouldSyncPlayheadState(playheadSyncRef.current, nowMs)) {
        playheadSyncRef.current = nowMs; setPlayhead(clamped);
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }
  function stopTransport() {
    scheduleTokenRef.current++;
    const pos = playbackPosition(playRef.current, ctxRef.current?.currentTime ?? 0, playheadRef.current, duration);
    cancelAnimationFrame(rafRef.current);
    setPlayingNow(false); setPreparing(false);
    setPlayhead(pos); playheadRef.current = pos; paintPlayhead(pos);
    renderedModeRef.current = false;
    stopNodes(); playRef.current = undefined; setComparePreviewId(undefined); setMixPreviewPreset(undefined);
  }
  const seekTimerRef = useRef(0);
  const seek = (t: number) => { if (recording) return; const pos = Math.max(0, Math.min(duration, t));
    playheadRef.current = pos; paintPlayhead(pos);
    window.clearTimeout(seekTimerRef.current);
    seekTimerRef.current = window.setTimeout(() => { setPlayhead(pos);
      const nextLoop = loop && (pos < loop.start || pos >= loop.end) ? undefined : loop;
      if (loop && !nextLoop) { setLoop(undefined); notice('Sei uscito dal loop.'); }
      if (playingRef.current) void schedule(pos, nextLoop); }, 90); };
  const playGroup = (index: number) => {
    if (recording) { notice('Ferma prima la registrazione.'); return; }
    const g = parsed.groups[index]; if (!g) return;
    const range = { ...groupTimelineRange(timeline, index), label: `${g.section} · ${g.label} · barre ${g.startBar}–${g.endBar}` };
    if (range.start >= duration || range.end <= range.start + 0.05) { notice('Attacchi di questo gruppo incoerenti: correggi i marker prima del loop.'); return; }
    setLoop(range); setFocusGroup(index); void schedule(range.start, range);
  };
  const playSection = (index: number) => {
    if (recording) { notice('Ferma prima la registrazione.'); return; }
    const g = parsed.groups[index]; if (!g) return;
    const r = sectionTimelineRange(timeline, index);
    const range = { start: r.start, end: r.end, label: `${r.label} · barre ${g.startBar}–${g.startBar + r.bars - 1}` };
    if (range.start >= duration || range.end <= range.start + 0.05) { notice('Attacchi di questa sezione incoerenti: correggi i marker prima del loop.'); return; }
    setLoop(range); setFocusGroup(index); void schedule(range.start, range);
  };

  async function ensureMic(): Promise<MediaStream> { if(streamRef.current?.active) return streamRef.current; micPromiseRef.current ??= ensureMicNow().finally(()=>{micPromiseRef.current=undefined}); return micPromiseRef.current; }
  async function ensureMicNow() {
    if (streamRef.current?.active) return streamRef.current;
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined')
      throw new Error('Registrazione non disponibile in questa WebView: serve il permesso microfono Android e MediaRecorder.');
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
    } catch (e) {
      const name = (e as Error)?.name;
      throw new Error(name === 'NotAllowedError'
        ? 'Permesso microfono negato: consenti il microfono a ${APP_NAME} nelle impostazioni Android, poi riprova.'
        : name === 'NotFoundError' ? 'Nessun microfono trovato sul dispositivo.'
          : `Microfono non disponibile: ${(e as Error)?.message ?? e}`);
    }
    stream.getAudioTracks().forEach(t => { t.onended = () => { if (stateRef.current.recording) stopRecording(); setMicLevel(0); }; });
    streamRef.current = stream;
    const ctx = await ensureCtx();
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser(); analyser.fftSize = 2048; src.connect(analyser); analyserRef.current = analyser;
    const gain = ctx.createGain(); gain.gain.value = monitorRef.current ? 0.7 : 0; micNodesRef.current=[src,analyser,gain]; src.connect(gain).connect(ctx.destination); monitorGainRef.current = gain;
    const data = new Float32Array(analyser.fftSize);
    const meter = () => {
      if (!streamRef.current?.active) return;
      analyser.getFloatTimeDomainData(data);
      let peak = 0;
      for (let i = 0; i < data.length; i++) { const v = Math.abs(data[i]); if (v > peak) peak = v; }
      const level = Math.min(1, peak);
      // Barra via DOM a ogni frame; stato React al massimo 10/s.
      if (meterBarRef.current) {
        meterBarRef.current.style.width = `${level * 100}%`;
        meterBarRef.current.className = peak > 0.98 ? 'over' : '';
      }
      const nowMs = performance.now();
      if (shouldSyncMeterState(meterSyncRef.current, nowMs, peak > 0.98)) {
        meterSyncRef.current = nowMs; setMicLevel(level);
        if (peak > 0.98) setClipping(true);
      }
      meterRafRef.current=requestAnimationFrame(meter);
    };
    meter();
    return stream;
  }
  function stopMic() {
    cancelAnimationFrame(meterRafRef.current); micNodesRef.current.forEach(n=>{try{n.disconnect()}catch{}}); micNodesRef.current=[]; analyserRef.current=undefined; monitorGainRef.current=undefined;
    streamRef.current?.getTracks().forEach(t => t.stop()); streamRef.current = undefined;
    setMicLevel(0);
  }
  useEffect(() => { if (monitorGainRef.current) monitorGainRef.current.gain.value = monitor ? 0.7 : 0; }, [monitor]);

  async function saveTake(blob: Blob, info: NonNullable<typeof recRef.current>, namePrefix: string) {
    const ctx = await ensureCtx();
    let buffer: AudioBuffer | undefined;
    try { buffer = await ctx.decodeAudioData(await blob.arrayBuffer()); } catch { /* salva comunque l'originale */ }
    const fallbackDuration = info.loop ? info.loop.end - info.startPos
      : Math.max(0.05, duration - info.startPos);
    const sourceDuration = buffer?.duration ?? Math.max(0.05, fallbackDuration);
    const source: AudioSource = {
      id: uid(), projectId: pRef.current.id, name: `${namePrefix} ${new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
      blob, duration: sourceDuration,
      peaks: buffer ? peaks(mixChannels(buffer), 160) : Array(160).fill(0), createdAt: Date.now(),
    };
    await db.add('recordings', source);
    if (buffer) sourceBufRef.current.set(source.id, buffer);
    setSources(s => [...s, source]);
    const start = Math.max(0, info.startPos - latencyMs / 1000);
    const maxDur = info.loop ? info.loop.end - info.startPos : sourceDuration;
    const newClip: Clip = { id: uid(), sourceId: source.id, name: source.name, start, duration: Math.min(sourceDuration, Math.max(0.05, maxDur)), sourceStart: 0, fadeIn: 0, fadeOut: 0, takeGroup: info.takeGroup, active: true, target: info.target };
    const isLatest = (info.seq ?? 0) >= (latestTakeSeqRef.current.get(info.takeGroup) ?? 0); if(isLatest) latestTakeSeqRef.current.set(info.takeGroup, info.seq ?? 0);
    let recovered=false;
    change(d => { let t = d.tracks.find(x => x.id === info.trackId); if (!t) { t=d.tracks.find(x=>x.kind==='Voce principale') ?? d.tracks[0]; recovered=true; } if(!t) return;
      if(isLatest) t.clips.forEach(c => { if (c.takeGroup === info.takeGroup) c.active = false; }); newClip.active=isLatest; t.clips.push(newClip); });
    if(recovered) notice('La traccia di registrazione era stata eliminata: take recuperata sulla Voce principale, non persa.');
    setSelectedTrack(info.trackId); setSelectedClip(newClip.id);
    notice(buffer
      ? 'Take salvata come originale intoccabile. Puoi tagliarla o spostarla senza modificarla.'
      : 'Take salvata, ma questa WebView non riesce a decodificarla: l’originale è nel backup, prova a riaprire il progetto.');
    const savedTrack = pRef.current.tracks.find(t => t.id === info.trackId);
    if (buffer && info.target?.bars.length && (savedTrack?.kind === 'Voce principale' || savedTrack?.kind === 'Cori'))
      setTimeout(() => { void analyzeTakeAlignment(info.trackId, newClip.id).catch(() => {}); }, 350);
    else if (buffer) setTimeout(() => { void analyzeAttacks(false).catch(() => {}); }, 350);
  }
  function beginRecorder(info: NonNullable<typeof recRef.current>) {
    const stream = streamRef.current; if (!stream) return;
    const chunks: Blob[] = []; info.seq = ++takeSeqRef.current;
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(m => MediaRecorder.isTypeSupported(m));
    const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    void startBackgroundJob(`record-${pRef.current.id}`, `ZENO registra ${pRef.current.title}`, 'Registrazione in corso: take protetta', 0, { projectId: pRef.current.id });
    recorder.ondataavailable = e => {
      if (!e.data.size) return;
      chunks.push(e.data);
      // Take parziale su disco ogni chunk: se Android uccide il processo,
      // al rientro ZENO la propone per il recupero invece di perderla.
      const partial = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      void db.putIn('jobs', { id: `partial-take:${pRef.current.id}`, projectId: pRef.current.id, blob: partial, info, at: Date.now() }).catch(() => {});
    };
    recorder.onstop = () => {
      void stopBackgroundJob(`record-${pRef.current.id}`);
      const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
      if (blob.size) saveTake(blob, info, pRef.current.tracks.find(t => t.id === info.trackId)?.name ?? 'Voce')
        .then(() => db.remove('jobs', `partial-take:${pRef.current.id}`).catch(() => {}))
        .catch(fail);
    };
    recorder.onerror = () => { fail(new Error('Registrazione interrotta dal dispositivo: la take parziale verrà salvata se disponibile.')); stopRecording(); };
    recorderRef.current = recorder; recRef.current = info; recorder.start(250);
  }
  async function rotateLoopTake() {
    const info = recRef.current; const recorder = recorderRef.current;
    if (!info?.loop || !recorder || recorder.state === 'inactive') return;
    recorder.stop();
    setTimeout(() => { if (stateRef.current.recording) beginRecorder({ ...info, takeGroup: info.takeGroup }); }, 80);
  }
  async function startRecording(opts?: { fromPoint?: number }) {
    if (!track || recording || startingRef.current) return;
    startingRef.current = true;
    setClipping(false);
    try {
      await ensureMic();
      if (studioProcessingActive(pRef.current.studio)) await ensureStudioRender('mix').catch(()=>notice('Studio non pronto: registro comunque la voce grezza, originale intoccabile.'));
    } catch (e) { startingRef.current = false; throw e; }
    const startPos = opts?.fromPoint ?? playhead;
    const selectedNow = pRef.current.tracks.find(t=>t.id===selectedTrackRef.current);
    const currentTrack = (selectedNow && isRecordedTrack(selectedNow) ? selectedNow : undefined)
      ?? pRef.current.tracks.find(t => isRecordedTrack(t)) ?? track;
    const info = { trackId: currentTrack.id, startPos, takeGroup: uid(), target: recordTarget };
    const bar = barSeconds(p.bpm);
    const playbackFrom = Math.max(0, startPos - (countdown ? bar : 0));
    setRecording(true); startingRef.current = false;
    const begin = () => {
      void schedule(playbackFrom, undefined, true);
      const delay = Math.max(0, (startPos - playbackFrom) * 1000);
      timersRef.current.push(window.setTimeout(() => beginRecorder(info), delay));
    };
    if (countdown) {
      const ctx = await ensureCtx(); const beatDur = 60 / p.bpm;
      for (let i = 0; i < 4; i++) {
        timersRef.current.push(window.setTimeout(() => setCount(4 - i), i * beatDur * 1000));
        click(ctx, ctx.currentTime + 0.05 + i * beatDur, i === 0, 0.4);
      }
      timersRef.current.push(window.setTimeout(() => { setCount(0); begin(); }, 4 * beatDur * 1000));
    } else begin();
  }
  function stopRecording() {
    startingRef.current = false;
    timersRef.current.forEach(clearTimeout); timersRef.current = [];
    setCount(0); setRecording(false);
    if (recorderRef.current?.state !== 'inactive') recorderRef.current?.stop();
    recRef.current = undefined;
    stopTransport();
  }

  async function decodeAll(proj = pRef.current): Promise<{ beatPcm: Pcm; sourcePcm: Map<string, Pcm> }> {
    const ctx = await ensureCtx();
    const sourcePcm = new Map<string, Pcm>();
    const needed = new Set(proj.tracks.flatMap(t => t.clips.map(c => c.sourceId)));
    for (const id of needed) {
      const src = sources.find(x => x.id === id)
        ?? await db.get<AudioSource>('recordings', id);
      if (!src) throw new Error('Una registrazione usata nel progetto manca dal dispositivo: importa di nuovo il backup completo.');
      const sig = `${src.blob.size}:${src.duration}:${src.name}:${src.createdAt}`;
      const cachedPcm = sourceSigRef.current.get(id) === sig ? sourcePcmRef.current.get(id) : undefined;
      if (cachedPcm) { sourcePcm.set(id, cachedPcm); continue; }
      sourceSigRef.current.set(id, sig);
      let buf = sourceBufRef.current.get(id);
      if (!buf || !cachedPcm) {
        try { buf = await ctx.decodeAudioData(await src.blob.arrayBuffer()); }
        catch { throw new Error(`La registrazione «${src.name}» è corrotta o in un formato non leggibile da questa WebView. L’originale resta salvato nel backup.`); }
        sourceBufRef.current.set(id, buf);
      }
      const pcm = bufferToPcm(buf);
      sourcePcmRef.current.set(id, pcm);
      sourcePcm.set(id, pcm);
    }
    if (!beatPcmRef.current || beatSigRef.current !== `${beat.id}:${beat.blob.size}:${beat.duration}:${beat.name}`) { beatPcmRef.current = bufferToPcm(beatBufRef.current!); beatSigRef.current = `${beat.id}:${beat.blob.size}:${beat.duration}:${beat.name}`; editedBeatRef.current = undefined; }
    return { beatPcm: getEditedBeatPcm(proj), sourcePcm };
  }
  async function analyzeAttacks(manual = true) {
    if (attackBusy) return;
    setAttackBusy(true);
    try {
      const proj = pRef.current;
      const projParsed = parseLyrics(proj.text);
      const { beatPcm, sourcePcm } = await decodeAll(proj);
      const voices = proj.tracks.flatMap(t => t.clips
        .filter(c => c.active !== false && sourcePcm.has(c.sourceId))
        .map(c => ({
          trackKind: t.kind, clipStart: c.start, sourceStart: c.sourceStart,
          duration: c.duration, pcm: sourcePcm.get(c.sourceId)!, active: c.active,
        })));
      // Lascia respirare la UI prima dell'analisi FFT locale.
      await new Promise(r => setTimeout(r, 30));
      const proposal = proposeAutomaticAttacks({ project: proj, parsed: projParsed, beatPcm, voices });
      if (pRef.current.text!==proj.text || pRef.current.bpm!==proj.bpm || JSON.stringify(pRef.current.tracks)!==JSON.stringify(proj.tracks)) { if(manual) notice('Progetto cambiato durante l’analisi attacchi: proposta scartata, riprova.'); return; }
      edit(d => {
        d.attacks = mergeAutomaticAttacks(d.attacks, proposal.anchors);
        // Un allineamento pronto/confermato è una prova più forte della
        // proposta generica frasi→gruppi: non deve essere contraddetto.
        for (const t of d.tracks) {
          if (t.kind !== 'Voce principale' && t.kind !== 'Cori') continue;
          for (const c of t.clips) {
            if (c.active !== false && c.alignment && c.alignment.status !== 'da-confermare')
              d.attacks = applyAlignmentToAttacks(d.attacks, projParsed, c.alignment);
          }
        }
        d.offset = d.attacks.find(a => a.kind === 'beat')?.time ?? d.offset;
      }, true);
      if (manual) notice('Attacchi pronti. I marker manuali non sono stati toccati.');
    } finally { setAttackBusy(false); }
  }

  async function saveVoiceTraining(profile: VoiceTrainingProfile) {
    const normalized = saveVoiceTrainingLocal(profile);
    setVoiceTraining(normalized); voiceTrainingRef.current = normalized;
  }
  async function analyzeTakeAlignment(trackId: string, clipId: string) {
    // Interno e silenzioso: i dati restano sulla clip per Auto-Tune e
    // sporche. Se il risultato non è solido non si chiede niente: la
    // timeline musicale (beat, BPM e attacchi) resta il riferimento.
    const proj = pRef.current;
    const tr = proj.tracks.find(t => t.id === trackId);
    const cl = tr?.clips.find(c => c.id === clipId);
    if (!tr || !cl?.target?.bars.length) return;
    if (tr.kind !== 'Voce principale' && tr.kind !== 'Cori') return;
    alignmentAbortRef.current?.abort();
    const controller = new AbortController();
    alignmentAbortRef.current = controller;
    setAlignmentProgress({ ratio: 0.02 });
    const bgJobId = `align-${proj.id}`;
    void startBackgroundJob(bgJobId, `ZENO prepara la take · ${proj.title}`, 'Preparo la take', 0.02, { projectId: proj.id });
    try {
      const { sourcePcm } = await decodeAll(proj);
      const full = sourcePcm.get(cl.sourceId);
      if (!full) return;
      const sr = full.sampleRate;
      const from = Math.max(0, Math.floor(cl.sourceStart * sr));
      const to = Math.min(full.channels[0]?.length ?? 0, Math.ceil((cl.sourceStart + cl.duration) * sr));
      const voicePcm: Pcm = { sampleRate: sr, channels: full.channels.map(c => c.subarray(from, Math.max(from, to))) };
      const projParsed = parseLyrics(proj.text);
      if (!targetMatchesParsed(projParsed, cl.target)) return;
      const grammar = grammarForTarget(projParsed, cl.target, voiceTrainingRef.current);
      const recognized = await recognizeTargetWords({
        pcm: voicePcm, grammar, signal: controller.signal,
        onProgress: ratio => { setAlignmentProgress({ ratio }); void updateBackgroundJob(bgJobId, 'Preparo la take', ratio); },
      });
      setAlignmentProgress({ ratio: 0.94 });
      const alignment = forcedAlignTake({
        parsed: projParsed, target: cl.target, asrWords: recognized.words,
        clipStart: cl.start, clipDuration: cl.duration, sourceStart: 0,
        bpm: proj.bpm, beatAttack: proj.attacks.find(a => a.kind === 'beat')?.time,
        voicePcm, training: voiceTrainingRef.current,
        engine: recognized.engine, model: recognized.model,
        unknownWords: recognized.unknownWords,
      });
      const nowClip = pRef.current.tracks.find(t => t.id === trackId)?.clips.find(c => c.id === clipId);
      if (!nowClip || nowClip.start !== cl.start || nowClip.duration !== cl.duration
        || nowClip.sourceStart !== cl.sourceStart
        || !targetMatchesParsed(parseLyrics(pRef.current.text), cl.target)) return;
      edit(d => {
        const targetClip = d.tracks.find(t => t.id === trackId)?.clips.find(c => c.id === clipId);
        if (targetClip) targetClip.alignment = alignment;
        if (alignment.status === 'pronta') {
          d.attacks = applyAlignmentToAttacks(d.attacks, parseLyrics(d.text), alignment);
          d.offset = d.attacks.find(a => a.kind === 'beat')?.time ?? d.offset;
        }
      }, true);
    } catch {
      // Fallback musicale silenzioso: take, testo e attacchi restano validi.
    } finally {
      void stopBackgroundJob(bgJobId);
      if (alignmentAbortRef.current === controller) { alignmentAbortRef.current = undefined; setAlignmentProgress(null); }
    }
  }

  function previewBeatDraft() {
    const proj = structuredClone(pRef.current);
    proj.beatEdit = normalizeBeatEdit(beatDraft, beat.duration);
    draftPreviewRef.current = proj;
    setComparePreviewId(undefined); setMixPreviewPreset(undefined);
    void schedule(0, undefined);
    notice('Anteprima beat sistemato: originale intatto, applica solo se ti piace.');
  }
  function applyBeatEdit() {
    if (recording) { notice('Ferma la registrazione prima di applicare il beat sistemato.'); return; } if (playing) stopTransport();
    const oldEdit = normalizeBeatEdit(pRef.current.beatEdit, beat.duration);
    const newEdit = normalizeBeatEdit(beatDraft, beat.duration);
    const previewTransform = (time: number) => transformTimeForBeatEditChange(oldEdit, newEdit, beat.duration, time);
    const clipsAtRisk = pRef.current.tracks.reduce((n, t) => n + t.clips.filter(c => previewTransform(c.start) === null).length, 0);
    if (clipsAtRisk && !confirm(`${clipsAtRisk} clip cadono nella parte tagliata e verranno tolte dal montaggio. Gli originali restano salvati e puoi annullare. Applicare comunque?`)) return;
    let removedClips = 0;
    change(d => {
      const transform = (time: number) => transformTimeForBeatEditChange(oldEdit, newEdit, beat.duration, time);
      d.attacks = d.attacks.flatMap(anchor => {
        const time = transform(anchor.time);
        return time === null ? [] : [{ ...anchor, time, candidates: (anchor.candidates ?? [])
          .map(c => transform(c)).filter((t): t is number => t !== null) }];
      });
      d.offset = d.attacks.find(a => a.kind === 'beat')?.time ?? transform(d.offset) ?? 0;
      for (const track of d.tracks) {
        track.clips = track.clips.flatMap(clip => {
          const start = transform(clip.start);
          const end = transform(clip.start + clip.duration);
          if (start === null) { removedClips++; return []; }
          const next = { ...clip, start };
          if (end !== null && end > start) next.duration = Math.max(0.05, end - start); else if (end === null) { const limit=editedBeatDuration(newEdit,beat.duration); next.duration=Math.max(0.05, Math.min(next.duration, limit-start)); }
          if (next.alignment) {
            next.alignment = { ...next.alignment, bars: next.alignment.bars.flatMap(bar => {
              const bs = transform(bar.start); const be = transform(bar.end);
              return bs === null || be === null ? [] : [{ ...bar, start: bs, end: be }];
            }) };
            if (!next.alignment.bars.length) next.alignment = undefined;
          }
          return [next];
        });
      }
      d.beatEdit = newEdit;
    });
    editedBeatRef.current = undefined;
    setBeatDraft(newEdit);
    setLoop(undefined); setPlayhead(0); playheadRef.current = 0;
    notice(removedClips
      ? `Beat sistemato. ${removedClips} clip cadevano nella parte tagliata e sono state tolte dal montaggio: originali e backup restano recuperabili. Controlla gli attacchi.`
      : 'Beat sistemato salvato nel progetto e nel backup. Attacchi e clip sono stati spostati con la nuova struttura; controllali a orecchio.');
    setTimeout(() => { void analyzeAttacks(false).catch(() => {}); }, 500);
  }
  async function runFinalCheck() {
    if (finalCheckBusy) return;
    setFinalCheckBusy(true);
    try {
      const proj=pRef.current; const allSources=await loadSourcesByIds(proj.tracks.flatMap(t => t.clips.map(c => c.sourceId))); const missing = [...new Set(proj.tracks.flatMap(t => t.clips.map(c => c.sourceId)))]
        .filter(id => !allSources.some(s => s.id === id)).length;
      const mix = await ensureStudioRender('mix');
      const voices = proj.tracks.some(t => t.clips.some(c => c.active !== false))
        ? await ensureStudioRender('voices') : undefined;
      const { beatPcm } = await decodeAll(proj);
      const bp = Math.max(-1, Math.min(1, proj.beatPan));
      const panGain = [1 - Math.max(0, bp), 1 + Math.min(0, bp)]; // centro=1 come il mix vero
      const beatOnly: Pcm = { sampleRate: beatPcm.sampleRate, channels: beatPcm.channels.map((c, ch) => {
        const out = new Float32Array(Math.round(duration * beatPcm.sampleRate));
        out.set(c.subarray(0, Math.min(c.length, out.length)).map(v => v * proj.beatVolume * (panGain[ch] ?? panGain[0])));
        return out;
      }) };
      setFinalCheck(analyzeFinalExport({
        mix: mix.pcm, voices: voices?.pcm, beat: beatOnly,
        missingSources: missing, expectedDuration: Math.max(duration, mix.pcm.channels[0].length/mix.pcm.sampleRate),
      }));
    } finally { setFinalCheckBusy(false); }
  }
  async function previewMixVersion(preset: StudioPreset) {
    setMixPreviewPreset(preset); setComparePreviewId(undefined); draftPreviewRef.current = undefined; setAbMode('scelto'); abGainRef.current = 1;
    const proj = structuredClone(pRef.current);
    proj.studio = mixVersionSettings(proj.studio, preset);
    // Cache separata per preset: riascoltare A/B/C non rifà render già pronti.
    await ensureStudioRender('mix', undefined, proj);
    await schedule(loop?.start ?? playheadRef.current, loop);
  }
  function applyMixVersion(preset: StudioPreset) {
    change(d => { d.studio = mixVersionSettings(d.studio, preset); });
    setMixPreviewPreset(undefined);
    notice(`Versione ${preset === 'trap' ? 'Trap forte' : preset} scelta per ascolto ed export. Zone Auto-Tune invariate.`);
  }
  async function exportAudio(kind: 'wav' | 'aac' | 'stems') {
    if (busy) return;
    const proj = volocoProject(pRef.current);
    setBusy('Preparo export…');
    const bgJobId = `export-${proj.id}`;
    void startBackgroundJob(bgJobId, `ZENO produce ${proj.title}`, 'Preparazione traccia', 0.05, { projectId: proj.id });
    try {
      const name = safeName(exportName.trim() || proj.title);
      if (kind === 'stems') {
        const files: { name: string; blob: Blob }[] = [];
        const beatProject = structuredClone(proj);
        beatProject.tracks = [];
        beatProject.studio = { ...beatProject.studio, enabled: false, autotuneEnabled: false };
        const beatStem = await ensureStudioRender('mix', undefined, beatProject);
        const beatBlob = encodeWav(beatStem.pcm); assertExportFile(beatBlob, beatStem.pcm, 'wav');
        files.push({ name: `${name}-beat.wav`, blob: beatBlob });
        const stemTracks = proj.tracks.filter(t => isRecordedTrack(t)
          && t.clips.some(c => c.active !== false)).slice(0, 4);
        for (const [i, t] of stemTracks.entries()) {
          const rendered = await ensureStudioRender('stem', t.id, proj);
          const blob = encodeWav(rendered.pcm); assertExportFile(blob, rendered.pcm, 'wav');
          files.push({ name: `${name}-voce-${i + 1}.wav`, blob });
        }
        const delivered = await deliverFiles(files);
        if (delivered === 'cancelled') { notice('Export stem annullato.'); return; }
        void notifyTrackReady(proj.title, { projectId: proj.id });
        notice(`${files.length} stem WAV pronti: Beat + Voce 1-${stemTracks.length}.`);
      } else {
        const rendered = await ensureStudioRender('mix', undefined, proj);
        const blob = kind === 'aac' ? await encodeAac(rendered.pcm) : encodeWav(rendered.pcm);
        const verified = assertExportFile(blob, rendered.pcm, kind);
        const delivered = await deliverFile(`${name}-traccia.${kind}`, blob);
        if (delivered === 'cancelled') { notice('Export annullato.'); return; }
        void notifyTrackReady(proj.title, { projectId: proj.id });
        notice(`${kind.toUpperCase()} verificato (${fmt(verified.duration)}, ${(verified.size / 1048576).toFixed(1)} MB): beat e voce in un unico file.`);
      }
    } catch (e) {
      if ((e as Error)?.name === 'AbortError') notice('Export annullato. Originali intatti.');
      else { void notifyJobProblem('errore', 'Produzione ZENO interrotta', 'Riapri il progetto: stato e scelte sono salvati.', { projectId: proj.id }); throw e; }
    } finally { void stopBackgroundJob(bgJobId); setBusy(''); }
  }
  async function exportBackup() {
    if (busy) return;
    setBusy('Preparo backup completo…');
    try {
    const referenced = new Set(pRef.current.tracks.flatMap(t => t.clips.map(c => c.sourceId)));
    const allSources = await loadSourcesByIds(referenced);
    const backup = await makeBackup(pRef.current, beat, allSources);
    const delivered=await deliverFile(`${safeName(p.title)}.${APP_SLUG}.json`, new Blob([JSON.stringify(backup)], { type: 'application/json' })); if(delivered==='cancelled'){notice('Backup annullato: non lo segno come fatto.');return;}
    localStorage.setItem('zeno-last-full-backup-at', String(Date.now()));
    localStorage.setItem(`zeno-last-full-backup-at:${p.id}`, String(Date.now()));
    notice('Backup completo pronto: beat, testo, attacchi, tracce e registrazioni del progetto.');
    } finally { setBusy(''); }
  }
  async function importAudio(file: File) {
    if (!track) return;
    if (file.size > 250 * 1024 * 1024) throw new Error('File audio troppo grande per importarlo in sicurezza sul telefono (oltre 250 MB).');
    const ctx = await ensureCtx();
    let buffer: AudioBuffer;
    try { buffer = await ctx.decodeAudioData(await file.arrayBuffer()); }
    catch { throw new Error(`«${file.name}» non è leggibile da questa WebView: prova WAV, MP3, M4A o FLAC supportato dal telefono.`); }
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error('Audio importato senza durata valida.');
    if (buffer.duration > 3600) throw new Error('Audio troppo lungo per una clip vocale (oltre 60 minuti).');
    const source: AudioSource = { id: uid(), projectId: p.id, name: file.name, blob: file, duration: buffer.duration, peaks: peaks(mixChannels(buffer), 160), createdAt: Date.now() };
    const dest = pRef.current.tracks.find(t => t.id === selectedTrackRef.current) ?? track;
    const pos = Math.max(0, Math.min(duration, playheadRef.current));
    const target = dest.kind === 'Voce principale' || dest.kind === 'Cori' ? recordTarget : undefined;
    const newClip: Clip = { id: uid(), sourceId: source.id, name: file.name, start: pos, duration: buffer.duration, sourceStart: 0, fadeIn: 0, fadeOut: 0, target };
    await db.add('recordings', source);
    try {
      sourceBufRef.current.set(source.id, buffer); sourcePcmRef.current.set(source.id, bufferToPcm(buffer));
      sourceSigRef.current.set(source.id, `${source.blob.size}:${source.duration}:${source.name}:${source.createdAt}`);
      setSources(s => [...s, source]);
      change(d => { (d.tracks.find(t => t.id === dest.id) ?? d.tracks[0])?.clips.push(newClip); });
    } catch (e) {
      await db.remove('recordings', source.id).catch(() => {});
      throw e;
    }
    setSelectedClip(newClip.id); notice(`Audio importato su ${dest.name} alla posizione ${fmtMs(pos)}.`);
    if (target?.bars.length && (dest.kind === 'Voce principale' || dest.kind === 'Cori'))
      setTimeout(() => { void analyzeTakeAlignment(dest.id, newClip.id).catch(() => {}); }, 350);
    else setTimeout(() => { void analyzeAttacks(false).catch(() => {}); }, 350);
  }

  const rhymeResults = useMemo(() => rhymeIndex
    ? searchRhymes(rhymeIndex, rhymeQuery || selectedLine, { includeEnglish, syllables: rhymeSyllables || undefined })
    : { exact: [], assonant: [] }, [rhymeIndex, rhymeQuery, selectedLine, includeEnglish, rhymeSyllables]);
  const suggestions = useMemo(() => tab !== 'scrivi' ? [] : assistantSuggestions(p, selectedLine,
    rhymeIndex ? searchRhymes(rhymeIndex, selectedLine, { includeEnglish: true, limit: 12 }).exact.map(e => e.word) : []),
  [p, selectedLine, rhymeIndex]);
  const importParsed = useMemo(() => importText.trim() ? parseLyrics(importText) : null, [importText]);
  const mixSignature = useMemo(() => JSON.stringify([p.bpm,p.offset,p.beatVolume,p.beatPan,p.studio,p.key,metro,metroVol,p.tracks.map(t=>[t.kind,t.volume,t.pan,t.muted,t.solo,t.manual])]), [p]);
  const firstMix = useRef(true);
  const livePreviewSeqRef = useRef(0);
  useEffect(() => {
    if (firstMix.current) { firstMix.current = false; return; }
    setStudioInfo(null); // metriche vecchie non devono sembrare del nuovo render
    if (recording) return;
    // Live preview tipo Voloco: debounce leggero, render in cache in
    // background, play continuo. Mentre modifichi plugin/Auto-Tune
    // continua a suonare; appena il nuovo render è pronto entra alla
    // posizione corrente, senza ripartire e senza anteprima separata.
    // In pausa scalda solo la cache: Play parte subito già processato.
    const seq = ++livePreviewSeqRef.current;
    const id = setTimeout(() => {
      const proj = volocoProject(draftPreviewRef.current ?? pRef.current);
      const manualWanted = proj.studio.enabled && proj.tracks.some(t => t.manual
        && (t.manual.touched?.length ?? 0) > 0);
      if (!studioProcessingActive(proj.studio) && !manualWanted) {
        if (playingRef.current) void schedule(playheadRef.current, loop);
        return;
      }
      const win = previewWindow(playheadRef.current);
      const key = studioRenderKey('voices', undefined, proj, win);
      const cached = studioCacheRef.current.get(key)
        ?? studioCacheRef.current.get(studioRenderKey('voices', undefined, proj));
      if (cached) { setLiveRenderState('pronto'); if (playingRef.current) switchToRender({ ...cached, voicesOnly: true }); return; }
      if (!playingRef.current && tab !== 'editor' && tab !== 'registra') return;
      setLiveRenderState('aggiorno');
      void ensureStudioRender('voices', undefined, proj, true, win).then(rendered => {
        if (seq !== livePreviewSeqRef.current) return;
        if (studioRenderKey('voices', undefined, volocoProject(draftPreviewRef.current ?? pRef.current), win) !== key) return;
        setLiveRenderState('pronto');
        if (playingRef.current) switchToRender({ ...rendered, voicesOnly: true });
        // Completo solo a slider fermo: non compete con l'anteprima.
        setTimeout(() => { if (seq !== livePreviewSeqRef.current) return;
        void ensureStudioRender('voices', undefined, proj, true).then(full => {
          if (seq === livePreviewSeqRef.current && playingRef.current) switchToRender({ ...full, voicesOnly: true });
        }).catch(()=>{}); }, 1500);
      }).catch(e => { if ((e as Error)?.name !== 'AbortError') setLiveRenderState('errore'); });
    }, playing ? 0 : 120);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mixSignature]);
  const updateTrack = (id: string, fn: (t: Track) => void, history = false) => (history ? change : edit)(d => { const t = d.tracks.find(x => x.id === id); if (t) { fn(t); if (t.manual?.generatedKind && t.manual.generatedKind !== 'originale') t.manual.locked = true; } });
  const updateClip = (fn: (c: Clip) => void, history = true) => {
    if (!track || !clip) return;
    (history ? change : edit)(d => { const t = d.tracks.find(t => t.id === track.id); const c = t?.clips.find(x => x.id === clip.id); if (c) { fn(c); if (t?.manual?.generatedKind) t.manual.locked = true; } });
  };
  const materialFields: { key: keyof Material; label: string; hint: string }[] = [
    { key: 'filo', label: 'Filo del brano', hint: 'Di cosa parla, dall’inizio alla fine' },
    { key: 'immagini', label: 'Immagini raccolte', hint: 'Scene, oggetti, dettagli concreti' },
    { key: 'direzioni', label: 'Direzioni da sviluppare', hint: 'Angoli, contrasti, svolte' },
    { key: 'frasi', label: 'Frasi e punchline', hint: 'Una per riga' },
    { key: 'note', label: 'Note', hint: 'Tutto il resto' },
  ];
  const currentTimelineBar = timelineBarAt(timeline, playhead);
  const currentBar = currentTimelineBar?.bar ?? 0;
  const playingTimelineGroup = timelineGroupAt(timeline, playhead);
  useEffect(() => {
    // Testo segue la barra corrente, ma lo scroll manuale vince per 8 s.
    if (Date.now() - lyricsManualScrollRef.current < 8000) return;
    const el = lyricsLiveRef.current?.querySelector(`[data-bar="${currentBar}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentBar]);
  const playingGroup = playingTimelineGroup?.group;
  const transportSectionLabel = currentTimelineBar
    ? `Barra ${currentTimelineBar.bar} · ${currentTimelineBar.section}`
    : !timeline.groups.length ? 'Nessuna barra'
      : playhead < timeline.groups[0].start ? 'Intro · prima della strofa'
        : playhead >= timeline.groups[timeline.groups.length - 1].end ? 'Dopo l’ultima barra'
          : 'Pausa tra sezioni';

  const targetFromKey = (key: string): AttackTarget => {
    if (key === 'beat') return { kind: 'beat' };
    if (key === 'voce') return { kind: 'voce' };
    if (key.startsWith('barra:')) return { kind: 'barra', bar: Math.max(1, Number(key.slice(6)) || 1) };
    return { kind: 'gruppo', groupIndex: Math.max(0, Number(key.slice(7)) || 0) };
  };
  const selectedTarget = targetFromKey(selectedAttack);
  const selectedAnchor = anchorFor(
    p.attacks, selectedTarget.kind,
    selectedTarget.kind === 'gruppo' ? selectedTarget.groupIndex : undefined,
    selectedTarget.kind === 'barra' ? selectedTarget.bar : undefined,
  );
  const selectedAttackTime = selectedTarget.kind === 'beat' ? timeline.beatTime
    : selectedTarget.kind === 'voce' ? (timeline.voiceTime ?? timeline.groups[0]?.start ?? 0)
      : selectedTarget.kind === 'gruppo' ? (timeline.groups[selectedTarget.groupIndex]?.start ?? 0)
        : (timeline.bars.find(b => b.bar === selectedTarget.bar)?.start ?? 0);
  const selectedAttackLabel = selectedTarget.kind === 'beat' ? 'Attacco beat / primo 1'
    : selectedTarget.kind === 'voce' ? 'Prima voce'
      : selectedTarget.kind === 'gruppo'
        ? `${parsed.groups[selectedTarget.groupIndex]?.section ?? 'Gruppo'} · ${parsed.groups[selectedTarget.groupIndex]?.label ?? ''}`
        : `Barra ${selectedTarget.bar}`;
  const setAttackTime = (target: AttackTarget, time: number, history = true) => {
    (history ? change : edit)(d => {
      d.attacks = moveAttack(d.attacks, parseLyrics(d.text), d.bpm, target, Math.max(0, time), shiftFollowing);
      d.offset = d.attacks.find(a => a.kind === 'beat')?.time ?? d.offset;
    });
  };
  const attackRows: { key: string; label: string; time: number; origin: string }[] = [
    {
      key: 'beat', label: 'Attacco beat / primo 1', time: timeline.beatTime,
      origin: anchorFor(p.attacks, 'beat')?.origin ?? 'predefinito',
    },
    {
      key: 'voce', label: 'Prima voce', time: timeline.voiceTime ?? timeline.groups[0]?.start ?? 0,
      origin: anchorFor(p.attacks, 'voce')?.origin ?? 'automatico',
    },
    ...timeline.groups.map(tg => ({
      key: `gruppo:${tg.group.index}`,
      label: `${tg.group.section} · ${tg.group.label} · barre ${tg.group.startBar}–${tg.group.endBar}`,
      time: tg.start, origin: tg.origin,
    })),
  ];
  const selectedGroupIndex = selectedTarget.kind === 'gruppo' ? selectedTarget.groupIndex
    : selectedTarget.kind === 'barra'
      ? Math.max(0, parsed.groups.findIndex(g => selectedTarget.bar >= g.startBar && selectedTarget.bar <= g.endBar))
      : 0;


  const NOTE_NAMES = ['C', 'C#/Db', 'D', 'D#/Eb', 'E', 'F', 'F#/Gb', 'G', 'G#/Ab', 'A', 'A#/Bb', 'B'];
  const SCALE_OPTIONS: [StudioScale, string][] = [
    ['maggiore', 'Major'], ['minore', 'Minor'],
    ['pentatonica-maggiore', 'Major Pentatonic'], ['pentatonica-minore', 'Minor Pentatonic'],
    ['minore-armonica', 'Harmonic Minor'], ['minore-melodica', 'Melodic Minor'],
    ['dorica', 'Dorian'], ['frigia', 'Phrygian'], ['lidia', 'Lydian'],
    ['misolidia', 'Mixolydian'], ['locria', 'Locrian'],
    ['blues', 'Blues'], ['cromatica', 'Chromatic'],
  ];
  // Voloco 2.7: solo Voce 1-4 + Beat in timeline. Vecchie tracce
  // registrate oltre la quarta con clip restano visibili sotto, mai
  // nascoste; i layer generati non entrano in timeline né nel render.
  const recordedTracks = p.tracks.filter(t => isRecordedTrack(t));
  const voiceTracks = recordedTracks.slice(0, 4);
  const laneTracks = [...voiceTracks,
    ...recordedTracks.slice(4).filter(t => t.clips.some(c => c.active !== false))];
  const laneLabel = (t: Track, i: number) => i < 4 ? `Vocals ${i + 1}` : t.name;
  const fxTrack = laneTracks.find(t => t.id === track?.id) ?? voiceTracks[0] ?? track;
  const fxLaneIndex = Math.max(0, laneTracks.findIndex(t => t.id === fxTrack?.id));
  const keyLabel = p.studio.keyMode === 'manuale'
    ? `${NOTE_NAMES[p.studio.root]} ${SCALE_OPTIONS.find(([v]) => v === p.studio.scale)?.[1] ?? p.studio.scale}`
    : studioInfo?.analysis.key.label || p.key || 'Auto';

  type VocalPreset = { id: string; dspId?: VocalPresetId; label: string; hint: string; amount: number; speed: number;
    compressor: number; eq: number; echo: number; reverb: number; space: number };
  const VOCAL_PRESETS: VocalPreset[] = [
    { id: 'modern-rap-1', dspId: 'rap-moderno', label: 'Modern Rap I', hint: 'Auto-Tune forte, voce davanti',
      amount: 1, speed: .96, compressor: .62, eq: .58, echo: .55, reverb: .5, space: .5 },
    { id: 'modern-rap-2', dspId: 'tune-duro', label: 'Modern Rap II', hint: 'Più echo e spazio nei vuoti',
      amount: 1, speed: .9, compressor: .6, eq: .56, echo: .72, reverb: .68, space: .66 },
    { id: 'jazz', dspId: 'melodica-dolce', label: 'Jazz', hint: 'Naturale e morbida, poco spazio',
      amount: .72, speed: .38, compressor: .52, eq: .5, echo: .35, reverb: .42, space: .34 },
    { id: 'custom', label: 'Custom', hint: 'La tua catena: regola e salva',
      amount: p.studio.tuneAmount, speed: p.studio.tuneSpeed,
      compressor: normalizePluginFx(fxTrack?.manual?.fx).compressor,
      eq: normalizePluginFx(fxTrack?.manual?.fx).eq,
      echo: fxTrack?.manual?.delay ?? .5, reverb: fxTrack?.manual?.reverb ?? .5, space: p.studio.space },
  ];
  const applyVocalPreset = (preset: VocalPreset) => {
    setVocalPresetId(preset.id);
    if (preset.id === 'custom' || !fxTrack) {
      notice('Custom: regola catena e Auto-Tune qui sotto, poi Salva preset.');
      return;
    }
    change(d => {
      if (preset.dspId) {
        const active = d.tracks.filter(t=>t.clips.some(c=>c.active!==false));
        for (const t of (active.length?active:[fxTrack])) applyDspPreset(d, preset.dspId, t.id);
      }
      d.studio.enabled = true;
      d.studio.autotuneEnabled = true; d.studio.autotuneScope = 'tutto';
      d.studio.production = { ...d.studio.production, delay: true, reverb: true,
        doubles: false, sporche: false, harmonies: false, adlibEnhance: false };
    });
    notice(`Preset ${preset.label} su ${laneLabel(fxTrack, fxLaneIndex)}: ascolta live, export uguale.`);
  };
  const myPresets = mergeUserPresets(p.userPresets ?? [], phonePresets);
  const saveMyPreset = () => {
    const name = presetName.trim();
    if (!name) { notice('Scrivi un nome per il preset, poi Salva.'); return; }
    const preset = captureUserPreset(name, pRef.current, fxTrack);
    const next = mergeUserPresets([preset, ...(pRef.current.userPresets ?? [])], phonePresets);
    change(d => { d.userPresets = next; });
    setPhonePresets(next); savePhonePresets(next);
    setPresetName(''); setVocalPresetId('custom');
    notice(`Preset “${name}” salvato in Custom, nel progetto e sul telefono.`);
  };
  const loadMyPreset = (id: string) => {
    const preset = myPresets.find(x => x.id === id); if (!preset) return;
    change(d => { applyUserPreset(d, preset, fxTrack?.id);
      d.studio.autotuneScope = 'tutto';
      d.studio.production = { ...d.studio.production, doubles: false, sporche: false, harmonies: false, adlibEnhance: false };
      d.userPresets = mergeUserPresets(d.userPresets ?? [], phonePresets); });
    setVocalPresetId('custom');
    notice(`Preset “${preset.name}” applicato su ${fxTrack ? laneLabel(fxTrack, fxLaneIndex) : 'voce'}: ascolta live.`);
  };
  const deleteMyPreset = (id: string) => {
    const preset = myPresets.find(x => x.id === id);
    if (!preset || !confirm(`Eliminare il preset “${preset.name}” da progetto e telefono?`)) return;
    const next = myPresets.filter(x => x.id !== id);
    change(d => { d.userPresets = next; });
    setPhonePresets(next); savePhonePresets(next);
    notice(`Preset “${preset.name}” eliminato.`);
  };
  const chainSlider = (key: 'delay' | 'reverb', label: string, hint: string) => !fxTrack ? null :
    <PluginControl key={key} label={label} hint={hint}
      value={fxTrack.manual?.chain ? Math.min(1,(key==='delay'?fxTrack.manual.chain.echoMix:fxTrack.manual.chain.reverbMix)/.55) : fxTrack.manual?.[key] ?? .5}
      reset={.5} onStart={snap}
      onChange={v => { setVocalPresetId('custom'); editLight(d => {
        d.studio.enabled = true;
        d.studio.production = { ...d.studio.production, [key]: v > .01 };
        const t = d.tracks.find(x => x.id === fxTrack.id); if (!t) return;
        const touched = new Set(t.manual?.touched ?? []); touched.add(key);
        // Modifica proporzionale della chain, mai cancellazione totale:
        // un piccolo movimento = piccolo cambio di suono.
        const chain = t.manual?.chain ? { ...t.manual.chain,
          ...(key==='delay' ? { echoMix: v*.55 } : { reverbMix: v*.55 }) } : undefined;
        t.manual = { ...t.manual, [key]: v, touched: [...touched], chain, vocalPreset: undefined };
      }); }} />;
  const fxChainSlider = (key: PluginFxKey, label: string, hint: string) => !fxTrack ? null :
    <PluginControl key={key} label={label} hint={hint}
      value={fxTrack.manual?.chain && key==='compressor' ? Math.min(1,Math.max(0,(fxTrack.manual.chain.compRatio-1)/7))
        : fxTrack.manual?.chain && key==='eq' ? Math.min(1,Math.max(0,(fxTrack.manual.chain.eqHighMidDb+6)/12))
        : normalizePluginFx(fxTrack.manual?.fx)[key]} reset={.5} onStart={snap}
      onChange={v => { if (isChainFxKey(key)) setVocalPresetId('custom'); editLight(d => {
        d.studio.enabled = true;
        const t = d.tracks.find(x => x.id === fxTrack.id); if (!t) return;
        let chain = t.manual?.chain ? { ...t.manual.chain } : undefined;
        if (chain && key==='compressor') chain = { ...chain,
          compRatio: 1+v*7, compMakeupDb: v*6, compThresholdDb: -12-v*12 };
        if (chain && key==='eq') chain = { ...chain,
          eqLowDb: -(v-.5)*6, eqLowMidDb: -(v-.5)*8, eqMidDb: (v-.5)*4,
          eqHighMidDb: (v-.5)*12, eqHighDb: (v-.5)*10 };
        t.manual = { ...t.manual,
          fx: { ...normalizePluginFx(t.manual?.fx), [key]: v }, fxPreset: 'personalizzato',
          chain, vocalPreset: isChainFxKey(key) ? undefined : t.manual?.vocalPreset };
      }); }} />;
  const pitchCorrection = (
    <div className="pitch-correction"><small className="live-render-state" role="status">{liveRenderState === 'aggiorno' ? '● Aggiorno suono…' : liveRenderState === 'errore' ? 'Aggiornamento non riuscito: riprova' : '● Suono aggiornato'}</small>
      <div className="row spread">
        <strong>FX</strong>
        <span className="segmented hard-natural" role="group" aria-label="Hard Tune o Natural Tune">
          <button type="button" aria-pressed={p.studio.tuneSpeed >= .8}
            className={p.studio.tuneSpeed >= .8 ? 'on' : ''}
            onClick={() => {setVocalPresetId('custom');change(d => { d.studio.autotuneEnabled = true; d.studio.autotuneScope = 'tutto'; d.studio.tuneSpeed = .96; });}}>Hard Tune</button>
          <button type="button" aria-pressed={p.studio.tuneSpeed < .8}
            className={p.studio.tuneSpeed < .8 ? 'on' : ''}
            onClick={() => {setVocalPresetId('custom');change(d => { d.studio.autotuneEnabled = true; d.studio.autotuneScope = 'tutto'; d.studio.tuneSpeed = .38; });}}>Natural Tune</button>
        </span>
      </div>
      <PluginControl label="Pitch correction strength" hint="100 = correzione piena, senti subito il cambio"
        value={p.studio.tuneAmount} reset={1} format={v => `${Math.round(v * 100)}`}
        onStart={snap} onChange={v => {setVocalPresetId('custom');editLight(d => {
          d.studio.autotuneEnabled = true; d.studio.autotuneScope = 'tutto'; d.studio.tuneAmount = v;
        });}} />
      <PluginControl label="Retune · Velocità" hint="Alta = effetto Hard, bassa = Natural"
        value={p.studio.tuneSpeed} reset={.96} format={v => `${Math.round(v * 100)}`}
        onStart={snap} onChange={v => {setVocalPresetId('custom');editLight(d => {
          d.studio.autotuneEnabled = true; d.studio.autotuneScope = 'tutto'; d.studio.tuneSpeed = v;
        });}} />
    </div>
  );
  const presetButtons = (className: string) => (
    <div className={className} role="group" aria-label="Preset vocali">
      {VOCAL_PRESETS.map(preset =>
        <button key={preset.id} type="button" disabled={recording}
          aria-pressed={vocalPresetId === preset.id}
          className={vocalPresetId === preset.id ? 'preset-row on' : 'preset-row'}
          onClick={() => applyVocalPreset(preset)}>
          <strong>{preset.label}</strong><small>{preset.hint}</small>
          <b aria-hidden="true">{vocalPresetId === preset.id ? '●' : '○'}</b>
        </button>)}
    </div>
  );
  const multitrackTimeline = (
    <div className="timeline voloco-timeline" ref={timelineRef} role="region" aria-label="Timeline Vocals 1-4 e Beat">
      <div className="timeline-time" aria-hidden="true">{fmtMs(playhead)}</div>
      <div className="center-playhead" aria-hidden="true" />
      <div className="timeline-inner" style={{ width: Math.max(360, duration * zoom + 104) }}>
        <div className="timeline-ruler" aria-hidden="true">
          {Array.from({ length: Math.floor(duration / (240 / p.bpm)) + 1 }, (_, i) =>
            <span key={i} style={{ left: `calc(var(--head) + ${i * (240 / p.bpm) * zoom}px)` }}>{i + 1}</span>)}
        </div>
        <div className="timeline-spacer" aria-hidden="true" />
        {visibleLanes < 4 && <button type="button" className="add-layer"
          onClick={() => { const next = Math.min(4, visibleLanes + 1); setVisibleLanes(next);
            const t = laneTracks[next - 1]; if (t) { setSelectedTrack(t.id); setSelectedClip(undefined); } }}>
          <span aria-hidden="true">+</span> Add Layer</button>}
        <div className="playhead-line" />
        {loop && <div className="loop-region" style={{ left: `calc(var(--head) + ${loop.start * zoom}px)`, width: (loop.end - loop.start) * zoom }} />}
        {laneTracks.slice(0, Math.max(visibleLanes, laneTracks.slice(4).length ? laneTracks.length : visibleLanes)).map((tr, laneIndex) => <div key={tr.id}
          className={fxTrack?.id === tr.id ? 'track-row on' : 'track-row'}>
          <div className="track-head" >
            <button type="button" className="track-name" aria-pressed={fxTrack?.id === tr.id}
              onClick={() => { setSelectedTrack(tr.id); setSelectedClip(undefined); }}>
              <strong>{laneLabel(tr, laneIndex)}</strong>
              <small>{tr.clips.filter(c => c.active !== false).length ? `${tr.clips.filter(c => c.active !== false).length} clip` : 'vuota · tocca e registra'}</small>
            </button>
            <span className="ms-row">
              <button type="button" aria-label={`Mute ${laneLabel(tr, laneIndex)}`} aria-pressed={tr.muted}
                className={tr.muted ? 'ms on' : 'ms'}
                onClick={() => { updateTrack(tr.id, t => { t.muted = !t.muted; }, true); syncLiveGains(); }}>M</button>
              <button type="button" aria-label={`Solo ${laneLabel(tr, laneIndex)}`} aria-pressed={tr.solo}
                className={tr.solo ? 'ms on' : 'ms'}
                onClick={() => { updateTrack(tr.id, t => { t.solo = !t.solo; }, true); syncLiveGains(); }}>S</button>
            </span>
          </div>
          <div className="lane" onClick={e => {
            const r = e.currentTarget.getBoundingClientRect();
            seek((e.clientX - r.left) / zoom);
          }}>
            {tr.clips.map(c => {
              const src = sources.find(s2 => s2.id === c.sourceId);
              return <button key={c.id}
                className={`${selectedClip === c.id ? 'clip on' : 'clip'}${c.active === false ? ' inactive' : ''}`}
                style={{ left: c.start * zoom, width: Math.max(44, c.duration * zoom) }}
                onClick={e => { e.stopPropagation(); setSelectedTrack(tr.id); setSelectedClip(c.id); }}
                onPointerDown={e => {
                  const startX = e.clientX; const original = c.start; snap();
                  const move = (ev: PointerEvent) => {
                    let next = Math.max(0, original + (ev.clientX - startX) / zoom);
                    if (snapOn) next = snapToTimeline(next, timeline, 'beat');
                    edit(d => { const cc = d.tracks.find(t => t.id === tr.id)?.clips.find(x => x.id === c.id);
                      if (cc) { const delta = next - cc.start; cc.start = next; cc.alignment = shiftAlignment(cc.alignment, delta); } });
                  };
                  const up = () => { removeEventListener('pointermove', move);
                    removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
                  addEventListener('pointermove', move);
                  addEventListener('pointerup', up);
                  addEventListener('pointercancel', up);
                }}>
                <span>{c.name}</span>
                {src && (() => { const a = Math.floor((c.sourceStart / src.duration) * src.peaks.length);
                  const b = Math.max(a + 1, Math.ceil(((c.sourceStart + c.duration) / src.duration) * src.peaks.length));
                  const slice = src.peaks.slice(a, b);
                  return <svg viewBox={`0 0 ${slice.length} 28`} preserveAspectRatio="none" aria-hidden="true">
                    {slice.map((v, i) => <rect key={i} x={i} y={14 - v * 13} width=".8" height={Math.max(1, v * 26)} />)}</svg>; })()}
              </button>;
            })}
          </div>
        </div>)}
        <div className="track-row beat-row">
          <div className="track-head beat-head">
            <span className="track-name"><strong>Beat</strong><small className="wrap">{beat.name}</small></span>
            <span className="ms-row">
              <button type="button" aria-label="Mute Beat" aria-pressed={p.beatVolume === 0}
                className={p.beatVolume === 0 ? 'ms on' : 'ms'}
                onClick={() => {
                  if (p.beatVolume === 0) { edit(d => { d.beatVolume = beatMutedFrom ?? .9; }); setBeatMutedFrom(undefined); }
                  else { setBeatMutedFrom(p.beatVolume); edit(d => { d.beatVolume = 0; }); }
                  syncLiveGains();
                }}>M</button>
            </span>
          </div>
          <div className="lane beat-lane" onClick={e => {
            const r = e.currentTarget.getBoundingClientRect();
            seek((e.clientX - r.left) / zoom);
          }}>
            <svg className="beat-wave" viewBox="0 0 240 40" preserveAspectRatio="none" aria-hidden="true">
              {effectiveBeatPeaks.map((v, i) =>
                <rect key={i} x={i} y={20 - v * 18} width=".8" height={Math.max(1, v * 36)} />)}
            </svg>
          </div>
        </div>
      </div>
    </div>
  );
  const clipMenu = clip && fxTrack && (
    <section className="layer-menu" aria-label={`Menu ${laneLabel(fxTrack, fxLaneIndex)}`}>
      <strong>{laneLabel(fxTrack, fxLaneIndex)} · {clip.name}</strong>
      <div className="layer-menu-grid">
        <button type="button" className="primary"
          onClick={() => document.getElementById('fx-volume')?.scrollIntoView({ behavior: 'smooth' })}>
          FX &amp; Volume</button>
        <span className="layer-menu-item"><small>Time Shift</small>
          <span className="row tight">
            <button type="button" aria-label="Time Shift indietro" onClick={() => updateClip(c => {
              const next = Math.max(0, snapOn ? snapToTimeline(c.start - 60 / p.bpm, timeline, 'beat') : c.start - 0.1);
              c.alignment = shiftAlignment(c.alignment, next - c.start); c.start = next; })}>←</button>
            <button type="button" aria-label="Time Shift avanti" onClick={() => updateClip(c => {
              const next = snapOn ? snapToTimeline(c.start + 60 / p.bpm, timeline, 'beat') : c.start + 0.1;
              c.alignment = shiftAlignment(c.alignment, next - c.start); c.start = next; })}>→</button>
          </span></span>
        <button type="button" onClick={() => change(d => {
          const t = d.tracks.find(x => x.id === fxTrack.id);
          t?.clips.push({ ...clip, id: uid(), name: `${clip.name} copia`,
            start: clip.start + clip.duration, alignment: shiftAlignment(clip.alignment, clip.duration) });
        })}>Copy</button>
        <button type="button" aria-pressed={p.studio.production.clean}
          className={p.studio.production.clean ? 'toggle on' : 'toggle'}
          onClick={() => change(d => { d.studio.enabled = true;
            d.studio.production = { ...d.studio.production, clean: !d.studio.production.clean }; })}>
          Denoise Voice {p.studio.production.clean ? 'ON' : 'OFF'}</button>
        <button type="button" className="danger-ghost" onClick={() => {
          if (!confirm('Remove: eliminare questa clip dalla timeline? L’originale resta salvato e puoi annullare.')) return;
          change(d => { const t = d.tracks.find(x => x.id === fxTrack.id);
            if (t) t.clips = t.clips.filter(c => c.id !== clip.id); });
          setSelectedClip(undefined);
        }}>Remove</button>
      </div>
      <div className="fade-row">
        <strong>Fade</strong>
        <label>In {fmtMs(clip.fadeIn)}<input type="range" min="0" max="2" step="0.01" value={clip.fadeIn}
          aria-label="Fade in" onChange={e => updateClip(c => { c.fadeIn = +e.target.value; }, false)} /></label>
        <label>Out {fmtMs(clip.fadeOut)}<input type="range" min="0" max="2" step="0.01" value={clip.fadeOut}
          aria-label="Fade out" onChange={e => updateClip(c => { c.fadeOut = +e.target.value; }, false)} /></label>
        <button type="button" onClick={() => change(d => {
          const t = d.tracks.find(x => x.id === fxTrack.id); if (!t) return;
          t.clips = t.clips.flatMap(c => c.id === clip.id
            ? splitClip(c, playhead).map(part => ({ ...part, alignment: undefined })) : [c]);
        })}>Dividi al playhead</button>
      </div>
    </section>
  );
  const fxPanel = (
    <section className="fx-panel" id="fx-volume" aria-label="FX e Volume">
      <div className="row spread"><div>
        <p className="eyebrow">FX &amp; Volume</p>
        <h3>{fxTrack ? laneLabel(fxTrack, fxLaneIndex) : 'Vocals 1'}</h3></div>
        <span className="count-pill">{VOCAL_PRESETS.find(x => x.id === vocalPresetId)?.label ?? 'Custom'}</span>
      </div>
      <div className="fx-chain">
        <div className="fx-chain-row"><strong>FX</strong>
          <span>{VOCAL_PRESETS.find(x => x.id === vocalPresetId)?.label ?? 'Custom'} · scegli dalla lista sotto</span></div>
        {fxChainSlider('compressor', 'Compressor · Compressore', 'Voce ferma e davanti, senza pumping')}
        {fxChainSlider('eq', 'EQ', 'Presenza e aria, fango sotto controllo')}
        {chainSlider('delay', 'Echo', 'Eco a tempo sul beat, nei vuoti')}
        {chainSlider('reverb', 'Reverb · Riverbero', 'Spazio intorno alla voce')}
        {fxTrack && <PluginControl label="Volume" hint="Volume di questa voce, live"
          min={0} max={1.5} step={.01} value={fxTrack.volume} reset={.9} onStart={snap}
          onChange={v => { updateTrack(fxTrack.id, t => { t.volume = v; }); syncLiveGains(); }} />}
      </div>
      <h4>Preset vocali</h4>
      {presetButtons('preset-list')}
      <div className="preset-list all-presets" role="group" aria-label="Tutti i preset vocali">
        {VOCAL_PRESET_IDS.map(id => { const preset = DSP_PRESETS[id]; return (
          <button key={id} type="button" disabled={recording}
            aria-pressed={vocalPresetId === id}
            className={vocalPresetId === id ? 'preset-row on' : 'preset-row'}
            onClick={() => { if (!fxTrack) return; setVocalPresetId(id);
              change(d => { applyDspPreset(d, id, fxTrack.id);
                d.studio.autotuneScope = 'tutto';
                d.studio.production = { ...d.studio.production,
                  doubles: false, sporche: false, harmonies: false, adlibEnhance: false }; });
              notice(`Preset ${preset.label} su ${laneLabel(fxTrack, fxLaneIndex)}: ascolta live, export uguale.`); }}>
            <strong>{preset.label}</strong><small>{preset.hint}</small>
            <b aria-hidden="true">{vocalPresetId === id ? '●' : '○'}</b>
          </button>); })}
      </div>
      <div className="custom-presets">
        <strong>Custom · I miei preset</strong>
        <div className="row wrap-row">
          <input className="grow" aria-label="Nome preset mio" placeholder="Nome preset, es. Voce mia"
            value={presetName} onChange={e => setPresetName(e.target.value)} />
          <button type="button" className="primary" disabled={recording} onClick={saveMyPreset}>Save As · Salva preset</button>
        </div>
        {myPresets.map(preset => <div key={preset.id} className="row wrap-row">
          <button type="button" className="grow preset-row" disabled={recording}
            onClick={() => loadMyPreset(preset.id)}>
            <strong>{preset.name}</strong><small>Carica su {fxTrack ? laneLabel(fxTrack, fxLaneIndex) : 'voce'} e ascolta live</small>
          </button>
          <button type="button" className="danger-ghost" disabled={recording}
            aria-label={`Elimina preset ${preset.name}`} onClick={() => deleteMyPreset(preset.id)}>Elimina</button>
        </div>)}
      </div>
    </section>
  );
  const autotunePanel = (
    <section className="fx-panel autotune-panel" id="auto-tune" aria-label="Auto-Tune">
      <div className="row spread"><div>
        <p className="eyebrow">Auto-Tune</p><h3>Key &amp; Scale</h3></div>
        <button type="button" aria-pressed={p.studio.autotuneEnabled}
          className={p.studio.autotuneEnabled ? 'studio-power on' : 'studio-power'}
          onClick={() => change(d => { d.studio.autotuneEnabled = !d.studio.autotuneEnabled;
            d.studio.autotuneScope = 'tutto'; })}>
          {p.studio.autotuneEnabled ? '● ON' : '○ OFF'}</button>
      </div>
      <div className="settings-grid key-scale-grid">
        <label>Key · Tonalità
          <select aria-label="Key tonalità" value={p.studio.keyMode === 'manuale' ? String(p.studio.root) : 'auto'}
            onChange={e => change(d => {
              if (e.target.value === 'auto') { d.studio.keyMode = 'automatica'; d.key = ''; }
              else { d.studio.keyMode = 'manuale'; d.studio.root = +e.target.value;
                d.key = `${NOTE_NAMES[d.studio.root]} ${d.studio.scale}`; }
            })}>
            <option value="auto">Automatica · {keyLabel}</option>
            {NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
          </select></label>
        <label>Scale · Scala
          <select aria-label="Scale scala" value={p.studio.scale}
            onChange={e => change(d => { d.studio.keyMode = 'manuale';
              if (p.studio.keyMode !== 'manuale' && studioInfo?.analysis.key) d.studio.root = studioInfo.analysis.key.root;
              d.studio.scale = e.target.value as StudioScale;
              d.key = `${NOTE_NAMES[d.studio.root]} ${d.studio.scale}`; })}>
            {SCALE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
      </div>
      <small>{p.studio.keyMode === 'manuale'
        ? `Manuale: ${keyLabel}. Vince su quella rilevata e si salva nel progetto.`
        : `Automatica da beat e voce: ${keyLabel}. Scegli una nota per passare a manuale.`}</small>
      {pitchCorrection}
    </section>
  );
  const autoMixMasterPanel = (
    <section className="fx-panel" aria-label="Auto Mix e Auto Master">
      <p className="eyebrow">Auto Mix · Auto Master</p>
      <div className="auto-mix-grid">
        <button type="button" aria-pressed={p.studio.production.mix}
          className={p.studio.production.mix ? 'auto-toggle on' : 'auto-toggle'}
          onClick={() => change(d => { d.studio.enabled = true;
            const on = !d.studio.production.mix;
            d.studio.production = { ...d.studio.production, mix: on, balanceDucking: on }; })}>
          <strong>Auto Mix</strong><small>Voce e beat bilanciati</small>
          <b>{p.studio.production.mix ? 'ON' : 'OFF'}</b></button>
        <button type="button" aria-pressed={p.studio.production.master}
          className={p.studio.production.master ? 'auto-toggle on' : 'auto-toggle'}
          onClick={() => change(d => { d.studio.enabled = true;
            const on = !d.studio.production.master;
            d.studio.production = { ...d.studio.production, master: on, finalCheck: on }; })}>
          <strong>Auto Master</strong><small>Volume finale pronto, senza distorsione</small>
          <b>{p.studio.production.master ? 'ON' : 'OFF'}</b></button>
      </div>
      <PluginControl label="Intensità Auto Mix/Master" hint="Pulizia, presenza, compressione e loudness"
        value={p.studio.mixMaster} reset={.85} onStart={snap}
        onChange={v => edit(d => { d.studio.enabled = true; d.studio.mixMaster = v; })} />
      {renderProgress && <div className="render-progress" role="status">
        <div><span style={{ width: `${Math.round(renderProgress.ratio * 100)}%` }} /></div>
        <small>{renderProgress.phase} · {Math.round(renderProgress.ratio * 100)}%</small>
        <button onClick={cancelStudioRender}>Annulla</button>
      </div>}
    </section>
  );
  const livelliPanel = (
    <section className="fx-panel" aria-label="Livelli">
      <p className="eyebrow">Livelli</p><h3>Mute · Solo · Volume</h3>
      {laneTracks.map((tr, i) => <div key={tr.id} className="level-row">
        <button type="button" className="level-name" aria-pressed={fxTrack?.id === tr.id}
          onClick={() => { setSelectedTrack(tr.id); setSelectedClip(undefined); }}>
          <strong>{laneLabel(tr, i)}</strong></button>
        <button type="button" aria-label={`Mute ${laneLabel(tr, i)}`} aria-pressed={tr.muted}
          className={tr.muted ? 'ms on' : 'ms'}
          onClick={() => { updateTrack(tr.id, t => { t.muted = !t.muted; }, true); syncLiveGains(); }}>M</button>
        <button type="button" aria-label={`Solo ${laneLabel(tr, i)}`} aria-pressed={tr.solo}
          className={tr.solo ? 'ms on' : 'ms'}
          onClick={() => { updateTrack(tr.id, t => { t.solo = !t.solo; }, true); syncLiveGains(); }}>S</button>
        <PluginControl label={`Volume ${laneLabel(tr, i)}`} min={0} max={1.5} step={.01}
          value={tr.volume} reset={.9} onStart={snap}
          onChange={v => { updateTrack(tr.id, t => { t.volume = v; }); syncLiveGains(); }} />
      </div>)}
      <div className="level-row">
        <span className="level-name"><strong>Beat</strong></span>
        <button type="button" aria-label="Mute Beat" aria-pressed={p.beatVolume === 0}
          className={p.beatVolume === 0 ? 'ms on' : 'ms'}
          onClick={() => {
            if (p.beatVolume === 0) { edit(d => { d.beatVolume = beatMutedFrom ?? .9; }); setBeatMutedFrom(undefined); }
            else { setBeatMutedFrom(p.beatVolume); edit(d => { d.beatVolume = 0; }); }
            syncLiveGains();
          }}>M</button>
        <span className="ms-spacer" aria-hidden="true" />
        <PluginControl label="Volume Beat" min={0} max={1.2} step={.01}
          value={p.beatVolume} reset={.9} onStart={snap}
          onChange={v => { edit(d => { d.beatVolume = v; }); syncLiveGains(); }} />
      </div>
    </section>
  );
  const exportPanel = (
    <section className="export-box" id="export" aria-label="Export">
      <p className="eyebrow">Export</p><h3>Scarica traccia</h3>
      <label>Nome traccia
        <input aria-label="Nome traccia download" placeholder={p.title} value={exportName}
          onChange={e => setExportName(e.target.value)} />
      </label>
      <div className="download-track export-grid">
        <button className="primary" disabled={recording || !!busy}
          onClick={() => exportAudio('wav').catch(fail)}>
          <strong>⬇ WAV</strong><small>Beat + voce · qualità massima</small></button>
        <button className="primary" disabled={recording || !!busy}
          onClick={() => exportAudio('aac').catch(fail)}>
          <strong>⬇ AAC</strong><small>Beat + voce · leggero da condividere</small></button>
        <button disabled={recording || !!busy}
          onClick={() => exportAudio('stems').catch(fail)}>
          <strong>⬇ Stem</strong><small>Beat + Vocals 1-4 separati</small></button>
      </div>
      <small>Un unico file con beat e voce come li ascolti: preset, catena, Auto-Tune, Auto Mix/Master e livelli inclusi.</small>
    </section>
  );


  const chainSlots: { label: 'FX' | 'Compressor' | 'EQ' | 'Echo' | 'Reverb'; icon: string; value: string; on: boolean }[] = [
    { label: 'FX', icon: '|||', value: p.studio.tuneSpeed >= .8 ? 'Hard Tune' : 'Natural Tune', on: p.studio.autotuneEnabled },
    { label: 'Compressor', icon: '/', value: `${Math.round(normalizePluginFx(fxTrack?.manual?.fx).compressor * 100)}%`, on: p.studio.production.voiceEffects },
    { label: 'EQ', icon: '▂▄▆', value: `${Math.round(normalizePluginFx(fxTrack?.manual?.fx).eq * 100)}%`, on: p.studio.production.voiceEffects },
    { label: 'Echo', icon: ')))', value: `${Math.round((fxTrack?.manual?.delay ?? .5) * 100)}%`, on: p.studio.production.delay },
    { label: 'Reverb', icon: '◎', value: `${Math.round((fxTrack?.manual?.reverb ?? .5) * 100)}%`, on: p.studio.production.reverb },
  ];
  const presetLabel = VOCAL_PRESETS.find(x => x.id === vocalPresetId)?.label
    ?? DSP_PRESETS[vocalPresetId as VocalPresetId]?.label ?? 'Custom';
  const chainCircles = (
    <div className="vocal-chain" role="group" aria-label="Catena FX Compressor EQ Echo Reverb">
      {chainSlots.map(slot =>
        <button key={slot.label} type="button" aria-pressed={chainSlot === slot.label}
          className={`chain-slot${slot.on ? ' on' : ' off'}${chainSlot === slot.label ? ' selected' : ''}`}
          onClick={() => { setChainSlot(slot.label); setSheet('live'); }}>
          <span className="chain-circle" aria-hidden="true">{slot.icon}</span>
          <strong>{slot.label}</strong><small>{slot.on ? slot.value : '(Off)'}</small>
        </button>)}
    </div>
  );
  const vocalControls = (
    <div className="vocal-controls" aria-label="Live Vocals">
      <button type="button" className="preset-bar" onClick={() => setSheet('live')}>
        <span className="preset-square" aria-hidden="true">⚙</span>
        <span className="preset-meta"><strong>{presetLabel}</strong>
          <small>{chainSlots.map(x => x.on ? x.value : '(Off)').join(' · ')}</small></span>
        <b aria-hidden="true">›</b>
      </button>
      {chainCircles}
    </div>
  );

  const liveVocalsSheet = sheet === 'live' && (
    <div className="sheet-backdrop" onClick={() => setSheet(null)}>
      <section className="bottom-sheet live-vocals" role="dialog" aria-modal="true" aria-label="Live Vocals"
        onClick={e => e.stopPropagation()}>
        <div className="sheet-grabber" aria-hidden="true" />
        <button type="button" className="preset-bar" onClick={() => { setSheet(null); setTab('editor');
          setTimeout(() => document.getElementById('fx-volume')?.scrollIntoView({ behavior: 'smooth' }), 60); }}>
          <span className="preset-square" aria-hidden="true">⚙</span>
          <span className="preset-meta"><strong>{presetLabel}</strong>
            <small>{chainSlots.map(x => x.on ? x.value : '(Off)').join(' · ')}</small></span>
          <b aria-hidden="true">›</b>
        </button>
        {chainCircles}
        <div className="sheet-card">
          <div className="row spread">
            <strong>{chainSlot}</strong>
            <button type="button" role="switch" aria-checked={chainSlots.find(x => x.label === chainSlot)?.on}
              aria-label={`${chainSlot} on off`}
              className={chainSlots.find(x => x.label === chainSlot)?.on ? 'voloco-switch on' : 'voloco-switch'}
              onClick={() => change(d => { d.studio.enabled = true;
                if (chainSlot === 'FX') { d.studio.autotuneEnabled = !d.studio.autotuneEnabled; d.studio.autotuneScope = 'tutto'; }
                else if (chainSlot === 'Echo') d.studio.production = { ...d.studio.production, delay: !d.studio.production.delay };
                else if (chainSlot === 'Reverb') d.studio.production = { ...d.studio.production, reverb: !d.studio.production.reverb };
                else d.studio.production = { ...d.studio.production, voiceEffects: !d.studio.production.voiceEffects };
              })}><span /></button>
          </div>
          {chainSlot === 'FX' && pitchCorrection}
          {chainSlot === 'Compressor' && fxChainSlider('compressor', 'Compressor', 'Voce ferma e davanti, senza pumping')}
          {chainSlot === 'EQ' && fxChainSlider('eq', 'EQ', 'Presenza e aria, fango sotto controllo')}
          {chainSlot === 'Echo' && chainSlider('delay', 'Echo', 'Eco a tempo sul beat, nei vuoti')}
          {chainSlot === 'Reverb' && chainSlider('reverb', 'Reverb', 'Spazio intorno alla voce')}
          {chainSlot === 'FX' && <div className="preset-chips" role="group" aria-label="Preset FX">
            {VOCAL_PRESETS.filter(x => x.id !== 'custom').map(preset =>
              <button key={preset.id} type="button" disabled={recording}
                aria-pressed={vocalPresetId === preset.id}
                className={vocalPresetId === preset.id ? 'preset-chip on' : 'preset-chip'}
                onClick={() => applyVocalPreset(preset)}>{preset.label}</button>)}
          </div>}
        </div>
        <div className="sheet-bottom">
          <button type="button" aria-label="Cuffie monitor" aria-pressed={monitor}
            className={monitor ? 'sheet-icon on' : 'sheet-icon'}
            onClick={() => { setMonitor(!monitor); if (!monitor) ensureMic().catch(fail); }}>🎧</button>
          <button type="button" aria-label="Indietro" className="sheet-icon"
            onClick={() => setSheet(null)}>←</button>
          <button type="button" aria-label={recording ? 'Stop registrazione' : 'Registra'}
            className={recording ? 'record-btn on' : 'record-btn'}
            onClick={() => recording ? stopRecording() : startRecording().catch(fail)}>
            {count ? count : recording ? '■' : ''}</button>
          <button type="button" aria-label={playing ? 'Pausa' : 'Play'} className="sheet-icon"
            onClick={() => playingRef.current ? stopTransport() : void schedule(playheadRef.current, loop)}>
            {playing ? '❚❚' : '▶'}</button>
          <button type="button" aria-label="Continua" className="sheet-next"
            onClick={() => { setSheet(null); setTab('editor'); }}>→</button>
        </div>
      </section>
    </div>
  );

  const keyScaleSheet = sheet === 'key' && (
    <div className="sheet-backdrop" onClick={() => setSheet(null)}>
      <section className="bottom-sheet key-scale-sheet" role="dialog" aria-modal="true" aria-label="Key & Scale"
        onClick={e => e.stopPropagation()}>
        <div className="sheet-grabber" aria-hidden="true" />
        <div className="sheet-head">
          <button type="button" aria-label="Indietro" className="sheet-icon" onClick={() => setSheet(null)}>←</button>
          <strong>Key &amp; Scale</strong><span />
        </div>
        <div className="row spread automatic-row">
          <strong>Automatic</strong>
          <button type="button" role="switch" aria-checked={p.studio.keyMode !== 'manuale'}
            aria-label="Automatic Key and Scale"
            className={p.studio.keyMode !== 'manuale' ? 'voloco-switch on' : 'voloco-switch'}
            onClick={() => change(d => {
              if (d.studio.keyMode === 'manuale') { d.studio.keyMode = 'automatica'; d.key = ''; }
              else { d.studio.keyMode = 'manuale';
                if (studioInfo?.analysis.key) d.studio.root = studioInfo.analysis.key.root;
                d.key = `${NOTE_NAMES[d.studio.root]} ${d.studio.scale}`; }
            })}><span /></button>
        </div>
        <div className="key-wheels">
          <div className="key-wheel" role="listbox" aria-label="Key">
            {NOTE_NAMES.map((n, i) =>
              <button key={n} type="button" role="option" aria-selected={p.studio.root === i}
                className={p.studio.root === i ? 'wheel-item on' : 'wheel-item'}
                onClick={() => change(d => { d.studio.keyMode = 'manuale'; d.studio.root = i;
                  d.key = `${NOTE_NAMES[i]} ${d.studio.scale}`; })}>{n}</button>)}
          </div>
          <div className="key-wheel" role="listbox" aria-label="Scale">
            {SCALE_OPTIONS.map(([value, label]) =>
              <button key={value} type="button" role="option" aria-selected={p.studio.scale === value}
                className={p.studio.scale === value ? 'wheel-item on' : 'wheel-item'}
                onClick={() => change(d => { d.studio.keyMode = 'manuale';
                  if (p.studio.keyMode !== 'manuale' && studioInfo?.analysis.key) d.studio.root = studioInfo.analysis.key.root;
                  d.studio.scale = value; d.key = `${NOTE_NAMES[d.studio.root]} ${value}`; })}>{label}</button>)}
          </div>
        </div>
        <small>{p.studio.keyMode === 'manuale' ? `Manuale: ${keyLabel}` : `Automatica: ${keyLabel}`}</small>
      </section>
    </div>
  );

  const rimarioPanel = <div className="tool-panel">
        <h3>Rimario offline</h3>
        <p className="hint">{rhymeIndex ? `${rhymeIndex.length.toLocaleString('it-IT')} parole reali nell’indice` : 'Carico l’indice…'} · barra corrente: <strong>{selectedLine || 'nessuna'}</strong></p>
        <div className="row">
          <input className="grow" aria-label="Parola da rimare" placeholder={lastWord(selectedLine) || 'Parola da rimare'} value={rhymeQuery} onChange={e => setRhymeQuery(e.target.value)} />
          <select aria-label="Sillabe" value={rhymeSyllables} onChange={e => setRhymeSyllables(+e.target.value)}>
            <option value={0}>Sillabe: tutte</option>{[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <label className="check"><input type="checkbox" checked={includeEnglish} onChange={e => setIncludeEnglish(e.target.checked)} /> Inglesismi</label>
        </div>
        <h4>Rime</h4><div className="words">{rhymeResults.exact.map(e =>
          <button key={e.word} className="word" onClick={() => { if (!confirm(`Sostituire l’ultima parola della barra corrente con «${e.word}»? Puoi annullare.`)) return; change(d => { d.text = replaceLastWordOnLine(d.text, selectedBarLine, e.word); }); notice(`«${e.word}» inserita nella barra corrente.`); }}>
            {e.word}{e.english ? ' 🇬🇧' : ''}<small>{e.syllables}</small></button>)}
          {rhymeIndex && !rhymeResults.exact.length && <span className="hint">Nessuna rima piena: prova le assonanze.</span>}
          {!rhymeIndex && <span className="hint">Indice in caricamento…</span>}</div>
        <h4>Assonanze</h4><div className="words">{rhymeResults.assonant.map(e =>
          <button key={e.word} className="word alt" onClick={() => { if (!confirm(`Sostituire l’ultima parola della barra corrente con «${e.word}»? Puoi annullare.`)) return; change(d => { d.text = replaceLastWordOnLine(d.text, selectedBarLine, e.word); }); notice(`«${e.word}» inserita nella barra corrente.`); }}>
            {e.word}{e.english ? ' 🇬🇧' : ''}<small>{e.syllables}</small></button>)}
          {rhymeIndex && !rhymeResults.assonant.length && <span className="hint">Nessuna assonanza trovata.</span>}</div>
        <p className="hint">{RIMARIO_SOURCE} Inglesismi rap curati inclusi nel rimario.</p>
      </div>;

  return <div className={`studio voloco29 tab-${tab}`} ref={rootRef}>
    <header className="studio-head">
      <button className="icon-btn exit-btn" onClick={() => { void (async()=>{
        if (recording && !confirm('Stai registrando. Fermare la take, salvarla e tornare ai progetti?')) return;
        if (recording) { stopRecording(); await new Promise(r => setTimeout(r, 700)); }
        stopTransport(); stopMic();
        if (await flushSave()) back();
        else notice('Salvataggio non riuscito: resto nel progetto per non perdere modifiche.');
      })(); }} aria-label="Esci dal progetto">⎋</button>
      <div className="head-segment" role="group" aria-label="Lyrics o timeline">
        <button type="button" aria-pressed={tab === 'scrivi'} className={tab === 'scrivi' ? 'on' : ''}
          onClick={() => setTab('scrivi')} aria-label="Lyrics blocco note">✎</button>
        <button type="button" aria-pressed={tab !== 'scrivi'} className={tab !== 'scrivi' ? 'on' : ''}
          onClick={() => setTab(tab === 'editor' ? 'editor' : 'registra')} aria-label="Timeline">|||</button>
      </div>
      <span className="head-brand">ZENO</span>
      <button type="button" className="icon-btn key-gear" aria-label="Key & Scale"
        onClick={() => setSheet('key')}>𝄞⚙</button>
    </header>
    <div className="project-meta-row">
      <input className="project-title" aria-label="Titolo progetto" value={p.title} onFocus={snap}
        onChange={e => edit(d => { d.title = e.target.value; })} />
      <small>{beat.name} · {p.bpm} BPM · {keyLabel}</small>
      <span className={`save-pill ${saveState === 'Salvato' ? 'ok' : saveState === 'Non salvato' ? 'bad' : ''}`} role="status">{saveState}</span>
      <button type="button" className="meta-icon" aria-label="Export"
        onClick={() => { setTab('editor');
          setTimeout(() => document.getElementById('export')?.scrollIntoView({ behavior: 'smooth' }), 60); }}>⬇</button>
    </div>
    {busy && <p className="notice" role="status">{busy}</p>}
      {partialTake && !recording && <div className="alert" role="alert"><strong>Take parziale recuperata.</strong> Android aveva interrotto ZENO durante la registrazione: l’audio salvato non è perso.
        <div className="row"><button className="primary" onClick={() => { const rec = partialTake; setPartialTake(undefined); saveTake(rec.blob, rec.info, 'Voce recuperata').then(() => db.remove('jobs', `partial-take:${p.id}`)).catch(fail); }}>Recupera take parziale</button>
        <button onClick={() => { setPartialTake(undefined); void db.remove('jobs', `partial-take:${p.id}`); }}>Scarta</button></div></div>}


    {tab === 'scrivi' && <section className="screen write-screen">
      <div className="screen-title"><div><p className="eyebrow">Blocco note + rimario</p><h2>Blocco note intelligente</h2></div>
        <span className="count-pill">{parsed.bars} barre · {parsed.groups.length} gruppi</span></div>
        <p className="write-help">Una riga = una barra. <strong>Riga vuota = nuovo gruppo.</strong> La parte che si ripete viene riconosciuta automaticamente come ritornello.</p>
        <div className="group-strip" aria-label="Gruppi riconosciuti">
          {parsed.groups.map(g => <button key={g.index} className={currentGroup?.index === g.index ? 'group-chip on' : 'group-chip'}
            onClick={() => { setCursorLine(g.startLine); setFocusGroup(g.index);
              const ta = lyricsRef.current; if (ta) { const off = p.text.split('\n').slice(0, g.startLine).join('\n').length + (g.startLine ? 1 : 0); ta.focus(); ta.setSelectionRange(off, off); } }}>
            {g.section} · {g.label}<small>barre {g.startBar}–{g.endBar} · attacco {fmtMs(timeline.groups[g.index]?.start ?? 0)}</small></button>)}
          {!parsed.groups.length && <span className="hint">Scrivi la prima barra qui sotto.</span>}
        </div>
        <textarea ref={lyricsRef} className="lyrics" aria-label="Testo libero del brano" spellCheck={false} value={p.text}
          placeholder={'[Strofa]\nprima barra\nseconda barra\nterza barra\n\nquarta barra…'}
          onFocus={snap}
          onSelect={e => setCursorLine(e.currentTarget.value.slice(0, e.currentTarget.selectionStart).split('\n').length - 1)}
          onChange={e => { edit(d => { d.text = e.target.value; }); setCursorLine(e.target.value.slice(0, e.target.selectionStart).split('\n').length - 1); }} />
        <div className="cursor-bar">
          <span>{parsed.lines[cursorLine]?.kind === 'bar'
            ? <>Barra <strong>{parsed.lines[cursorLine].barNumber}</strong> · circa {syllables(selectedLine)} sillabe · {currentGroup?.label}</>
            : currentGroup ? <>{currentGroup.section} · {currentGroup.label} · barre {currentGroup.startBar}–{currentGroup.endBar}</> : 'Nessun gruppo ancora'}</span>
          {currentGroup && <button className="primary small" onClick={() => playGroup(currentGroup.index)}>↻ Loop {currentGroup.lines.length} barre</button>}
        </div>
      {rimarioPanel}
    </section>}

    {tab === 'registra' && <section className="screen record-screen">
      {multitrackTimeline}
      <div className="edit-icon-row" aria-label="Modifica">
        <button type="button" onClick={undo} disabled={!past.length || recording} aria-label="Annulla">↩</button>
        <button type="button" onClick={redo} disabled={!future.length || recording} aria-label="Ripeti">↪</button>
        <button type="button" aria-label="Edit" onClick={() => setTab('editor')}>✂</button>
        <button type="button" aria-label="Mix livelli" onClick={() => { setTab('editor');
          setTimeout(() => document.getElementById('fx-volume')?.scrollIntoView({ behavior: 'smooth' }), 60); }}>≋</button>
        <label className="count-toggle"><input type="checkbox" checked={countdown}
          onChange={e => setCountdown(e.target.checked)} /> Conta 4</label>
      </div>
      <div className="meter" role="meter" aria-label="Livello microfono" aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.round(micLevel * 100)}>
        <span ref={meterBarRef} style={{ width: `${micLevel * 100}%` }} className={clipping ? 'over' : ''} /></div>
      <span className="sr-only" aria-live="polite">{count ? `Conto alla rovescia ${count}` : recording ? 'Registrazione in corso' : ''}</span>
      {clipping && <small>⚠ Picco troppo alto: allontanati dal microfono.</small>}
      {vocalControls}
      <div className="record-controls">
        <button type="button" aria-label="Cuffie monitor" aria-pressed={monitor}
          className={monitor ? 'headphones on' : 'headphones'}
          onClick={() => { setMonitor(!monitor); if (!monitor) ensureMic().catch(fail); }}>🎧</button>
        <button className={recording ? 'record-btn on' : 'record-btn'}
          aria-label={recording ? 'Stop registrazione' : 'Registra'}
          onClick={() => recording ? stopRecording() : startRecording().catch(fail)}>
          {count ? count : recording ? '■' : ''}
        </button>
        <button type="button" className="add-beat" aria-label="Add Beat"
          onClick={() => { setTab('editor');
            setTimeout(() => document.getElementById('fx-volume')?.scrollIntoView({ behavior: 'smooth' }), 60);
            notice(`Beat già nel progetto: ${beat.name}. Qui regoli il volume.`); }}>
          <span>Add Beat</span><b aria-hidden="true">+</b></button>
      </div>
      {monitor && <small>Monitoraggio grezzo: se senti eco o fischi, spegnilo e usa le cuffie.</small>}
      <div className="row wrap-row record-tools">
        <button onClick={() => ensureMic().then(() => notice('Microfono pronto. Parla e guarda il livello.')).catch(fail)}>Prova microfono</button>
        <label className="upload-btn">Importa voce su {fxTrack ? laneLabel(fxTrack, fxLaneIndex) : 'Vocals 1'}
          <input type="file" accept="audio/*,.flac,.m4a"
            onChange={e => { const f = e.target.files?.[0]; if (f) importAudio(f).catch(fail); e.target.value = ''; }} /></label>
      </div>
      <div className="lyrics-live" aria-label="Testo blocco note sempre visibile">
        <small>Testo dal Blocco note · scorri a mano quando vuoi</small>
        <div className="lyrics-live-scroll" ref={lyricsLiveRef} tabIndex={0}
          onScroll={() => { lyricsManualScrollRef.current = Date.now(); }}>
          {parsed.groups.length ? parsed.groups.map(g =>
            <div key={g.index} className="lyrics-live-group">
              <strong>{g.section} · barre {g.startBar}–{g.endBar}</strong>
              {g.lines.map(l =>
                <p key={l.barNumber} data-bar={l.barNumber}
                  className={currentBar === l.barNumber ? 'active' : ''}>
                  <b>{l.barNumber}</b>{l.text}
                </p>)}
            </div>)
            : <p>Scrivi il testo nel Blocco note.</p>}
        </div>
      </div>
    </section>}

    {tab === 'editor' && <section className="screen editor-screen">
      <div className="edit-title-row"><span /><h2>Edit</h2>
        <button type="button" className="icon-btn key-gear" aria-label="Key & Scale"
          onClick={() => setSheet('key')}>𝄞⚙</button></div>
      {multitrackTimeline}
      {clipMenu}
      {vocalControls}
      {fxPanel}
      {autotunePanel}
      {autoMixMasterPanel}
      {livelliPanel}
      {exportPanel}
      <div className="edit-bottom">
        <button type="button" className="record-more" onClick={() => setTab('registra')}>🎤 Record More</button>
        <button type="button" className="continue-btn"
          onClick={() => document.getElementById('export')?.scrollIntoView({ behavior: 'smooth' })}>
          Continue →</button>
      </div>
    </section>}

    {liveVocalsSheet}
    {keyScaleSheet}
    <div className="transport">
      <button className={playing ? 'play on' : 'play'} aria-label={recording ? 'Stop registrazione' : playing ? 'Pausa' : 'Play'} aria-pressed={playing}
        onPointerDown={e => {
          if (e.pointerType === 'mouse' && e.button !== 0) return;
          e.preventDefault();
          pointerTransportRef.current = performance.now();
          if (recording) stopRecording();
          else if (playingRef.current) stopTransport();
          else void schedule(playheadRef.current, loop);
        }}
        onClick={() => {
          if (isSyntheticClickAfterPointer(pointerTransportRef.current, performance.now())) return;
          if (recording) stopRecording();
          else if (playingRef.current) stopTransport();
          else void schedule(playheadRef.current, loop);
        }}>{recording ? '■' : preparing ? '…' : playing ? '❚❚' : '▶'}</button>
      <div className="transport-pos"><strong ref={transportTimeRef}>{fmtMs(playhead)}</strong><small>{transportSectionLabel} · {fmt(duration)}</small></div>
      {loop && <button className="chip on" onClick={() => { setLoop(undefined); if (playing) void schedule(playhead); }} aria-label="Ferma loop">↻ ✕</button>}
      <input ref={seekRef} className="seek" type="range" aria-label="Posizione nel progetto" min="0" max={duration} step="0.01" value={Math.min(playhead, duration)} onChange={e => seek(+e.target.value)} />
    </div>
    {tab === 'scrivi' && <nav className="bottom-nav" aria-label="Sezioni progetto">
      {([['scrivi', '✎', 'Blocco note'], ['registra', '●', 'Registra'], ['editor', '◆', 'Editor']] as [Tab, string, string][]).map(([v, icon, label]) =>
        <button key={v} disabled={recording && v !== 'registra'} aria-pressed={tab === v} className={tab === v ? 'on' : ''} onClick={() => setTab(v)}><span aria-hidden="true">{icon}</span>{label}</button>)}
    </nav>}
  </div>;
}
