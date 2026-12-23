import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AttackAnchor, AudioSource, AutotuneScope, Beat, BeatEdit, Clip, Material, ProductionPreset, ProductionSettings, Project, RecordTarget, RhymeEntry, STUDIO_PRESETS, SporcheAmount, StudioPreset, StudioScale, defaultBeatEdit, normalizeBeatEdit, productionPresetSettings,
  GENRE_PRESETS, GenrePreset, PLUGIN_PRESETS, PluginFxKey, PluginPreset, TRACK_KINDS, Track, TrackKind, assistantSuggestions, attackKey, barSeconds, defaultPluginFx, defaultStudioSettings, normalizePluginFx,
  autotuneActiveAt, groupAtLine, lastWord, makeBackup, makeTrack, normalizeProject, parseLyrics, peaks,
  replaceLastWordOnLine, searchRhymes, splitClip, studioProcessingActive, syllables, toText, trimClip, uid,
} from './core';
import {
  anchorFor, buildTimeline, clearAttack, groupTimelineRange, mergeAutomaticAttacks,
  metronomeTimes, moveAttack, proposeAutomaticAttacks, sectionTimelineRange,
  setAttackLocked, snapToTimeline, targetKey, timelineBarAt, timelineGroupAt,
  type AttackTarget,
} from './attacks';
import { analyzePitchTrack, detectKey, measureLoudness, renderStudioMix, segmentNotes, studioCacheKey, type NoteSegment, type StudioAnalysis } from './studioFx';
import { applyPunchTake, isRecordedTrack, punchRangeForBar, punchRangeForGroup, restorePunchOriginal, trackOriginLabel, type PunchRange } from './punch';
import { applyUserPreset, captureUserPreset, loadPhonePresets, mergeUserPresets, savePhonePresets } from './userPresets';
import { clampBpm, tapBpm } from './tempo';
import { loadHistory, loadNewerProjectSnapshot, saveHistory, saveProjectSnapshot } from './history';
import { generateProductionLayers } from './production';
import { currentMemoryPlan } from './memory';
import {
  activeAlignmentBars, applyAlignmentToAttacks, defaultRecordTarget,
  emptyVoiceTraining, forcedAlignTake, grammarForTarget,
  loadVoiceTrainingLocal, normalizeVoiceTraining, parseVoiceTraining, saveVoiceTrainingLocal,
  shiftAlignment, targetForBars, targetMatchesParsed,
  type VoiceTrainingProfile,
} from './alignment';
import { alignmentEngineAvailable, cancelAlignment, prepareAlignmentModel, recognizeTargetWords } from './voskNative';
import { assertExportFile, bufferToPcm, encodeMp3, encodeWav, mixPcm, type Pcm } from './audio';
import { ENGLISH_RAP_WORDS, RIMARIO_SOURCE, loadRimario } from './rimario';
import { deliverFile, deliverFiles, safeName } from './files';
import * as db from './db';
import { APP_NAME, APP_SLUG } from './branding';
import { playbackPosition, shouldSwitchToStudioRender, transportStartMode } from './transport';
import { installSessionFlush, loadSession, patchStudioSession } from './session';
import { notifyJobProblem, notifyTrackReady, onBackgroundCancel, startBackgroundJob, stopBackgroundJob, updateBackgroundJob } from './background';
import {
  analyzeFinalExport, analyzeTakePcm, chooseTakeInProject, editedBeatDuration, editedBeatPeaks,
  groupComparableTakes, isBeatEditActive, mixVersionCacheDiscriminator, mixVersionSettings,
  renderEditedBeatPcm, transformTimeForBeatEditChange, type FinalExportAnalysis,
} from './enhancements';


const loadSourcesByIds = async (ids: Iterable<string>) => { const out: AudioSource[] = []; for (const id of new Set(ids)) { const src = await db.get<AudioSource>('recordings', id); if (src) out.push(src); } return out; };
function PluginControl({ label, hint, value, min=0, max=1, step=.01, reset=.5, format, onStart, onChange }: {
  label:string; hint?:string; value:number; min?:number; max?:number; step?:number; reset?:number;
  format?:(v:number)=>string; onStart?:()=>void; onChange:(v:number)=>void;
}) {
  const clamp=(v:number)=>Math.max(min,Math.min(max,Math.round(v/step)*step));
  return <div className="plugin-control" onDoubleClick={()=>{onStart?.();onChange(reset);}}>
    <div className="row spread"><strong>{label}</strong><span>{format?format(value):`${Math.round(value*100)}%`}</span></div>
    <div className="plugin-control-row">
      <button type="button" aria-label={`Diminuisci ${label}`} onClick={()=>{onStart?.();onChange(clamp(value-step));}}>−</button>
      <input type="range" min={min} max={max} step={step} value={value} aria-label={label}
        onFocus={onStart} onPointerDown={onStart} onChange={e=>onChange(clamp(+e.target.value))} />
      <button type="button" aria-label={`Aumenta ${label}`} onClick={()=>{onStart?.();onChange(clamp(value+step));}}>+</button>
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
type EditorPanel = 'autotune' | 'voce' | 'effetti' | 'armonie' | 'mix';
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
  const [punchIn, setPunchIn] = useState<number | undefined>(restoredStudio.punchIn);
  const [punchOut, setPunchOut] = useState<number | undefined>(restoredStudio.punchOut);
  const [punchLabel, setPunchLabel] = useState(restoredStudio.punchLabel ?? '');
  const [restartPoint, setRestartPoint] = useState<number | undefined>(restoredStudio.restartPoint);
  const [exportName, setExportName] = useState(restoredStudio.exportName ?? '');
  const abGainRef = useRef(1);
  const lyricsLiveRef = useRef<HTMLDivElement>(null);
  const lyricsManualScrollRef = useRef(0);
  const [noteGraph, setNoteGraph] = useState<{ clipId: string; notes: NoteSegment[] }>();
  const [selectedNote, setSelectedNote] = useState(0);
  const [lastPunch, setLastPunch] = useState<{ trackId: string; clipId: string; label: string; start: number }>();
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
  const [editorPanel, setEditorPanel] = useState<EditorPanel>(() => {
    const saved = restoredStudio.editorPanel;
    return saved === 'voce' || saved === 'effetti' || saved === 'armonie' || saved === 'mix'
      ? saved : saved === 'doppie' || saved === 'sporche' ? 'armonie'
      : saved === 'delay' || saved === 'riverbero' ? 'effetti'
      : saved === 'master' ? 'mix' : 'autotune';
  });
  const [trainingWord, setTrainingWord] = useState('');
  const [trainingHeard, setTrainingHeard] = useState('');
  const [beatDraft, setBeatDraft] = useState<BeatEdit>(() => normalizeBeatEdit(initial.beatEdit, beat.duration));
  const [comparePreviewId, setComparePreviewId] = useState<string>();
  const [compareMetrics, setCompareMetrics] = useState<Record<string, ReturnType<typeof analyzeTakePcm>>>({});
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
  const micPromiseRef = useRef<Promise<MediaStream>>(); const meterRafRef = useRef(0); const micNodesRef = useRef<AudioNode[]>([]); const takeSeqRef = useRef(0); const latestTakeSeqRef = useRef(new Map<string, number>()); const selectedTrackRef = useRef(selectedTrack); selectedTrackRef.current = selectedTrack; const monitorRef = useRef(monitor); monitorRef.current = monitor; const warnedSourcesRef = useRef(new Set<string>()); const renderPromiseRef = useRef(new Map<string, Promise<{pcm:Pcm;buffer?:AudioBuffer;info:{analysis:StudioAnalysis;lufs:number;truePeakDb:number}}>>());
  const recRef = useRef<{ trackId: string; startPos: number; loop?: LoopRange; punchOut?: number; punch?: PunchRange; takeGroup: string; target?: RecordTarget; seq?: number }>();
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
  const studioCacheRef = useRef(new Map<string, { pcm: Pcm; buffer?: AudioBuffer; info: { analysis: StudioAnalysis; lufs: number; truePeakDb: number } }>());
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
  // Pre-decodifica beat/voci all'apertura: Play non deve aspettare decode.
  useEffect(() => {
    const id = setTimeout(() => { void decodeBuffers().catch(() => {}); }, 40);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [beat.id, sources.length]);
  // Render Studio pre-scaldato in idle (cache), senza bloccare l'apertura.
  useEffect(() => {
    if (!studioProcessingActive(p.studio) || beat.duration > 150) return;
    const id = setTimeout(() => {
      if (!recording && renderControllersRef.current.size === 0)
        void ensureStudioRender('mix').catch(() => {});
    }, 2600);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.id, sources.length]);
  useEffect(() => { setFinalCheck(undefined); }, [p]);
  useEffect(() => {
    if (!recordTarget && parsed.bars) setRecordTarget(defaultRecordTarget(parsed, timelineBarAt(timeline, playhead)?.bar ?? 1));
    if (recordTarget && (recordTarget.bars.some(b => b > parsed.bars) || !targetMatchesParsed(parsed, recordTarget))) setRecordTarget(defaultRecordTarget(parsed, 1));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [parsed]);
  useEffect(() => {
    if (firstSave.current) { firstSave.current = false; return; }
    const seq = ++saveSeqRef.current;
    saveProjectSnapshot(p);
    setSaveState('Salvataggio…');
    const id = setTimeout(() => db.put(p).then(() => {
      if (saveSeqRef.current === seq) setSaveState('Salvato');
    }).catch(e => {
      if (saveSeqRef.current === seq) { setSaveState('Non salvato'); failRef.current(e); }
    }), 300);
    return () => clearTimeout(id);
  }, [p]);
  useEffect(() => { localStorage.setItem('sedici-latency-ms', String(latencyMs)); }, [latencyMs]);
  useEffect(() => { saveHistory(initial.id, past, future); }, [initial.id, past, future]);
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
        selectedTrack, selectedClip, zoom, showAllTracks, snapOn, punchIn, punchOut, punchLabel, editorPanel, restartPoint, exportName,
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
  }, [tab, writeView, tool, cursorLine, focusGroup, loop, metro, metroVol, countdown, selectedTrack, selectedClip, zoom, showAllTracks, snapOn, punchIn, punchOut, monitor, importText, rhymeQuery, includeEnglish, rhymeSyllables, selectedAttack, shiftFollowing, attackZoom, abMode, recordTarget, punchLabel, editorPanel, restartPoint, exportName, p]);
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
    ctxRef.current ??= new AudioContext();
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
      for (const src of available.filter(src => {
        if (!neededIds.has(src.id)) return false;
        const sig = `${src.blob.size}:${src.duration}:${src.name}:${src.createdAt}`;
        if (sourceBufRef.current.has(src.id) && sourceSigRef.current.get(src.id) === sig) return false;
        sourceSigRef.current.set(src.id, sig);
        return true;
      })) {
        try {
          const buf = await ctx.decodeAudioData(await src.blob.arrayBuffer());
          sourceBufRef.current.set(src.id, buf);
          sourcePcmRef.current.set(src.id, bufferToPcm(buf));
          warnedSourcesRef.current.delete(src.id);
        } catch { if(!warnedSourcesRef.current.has(src.id)){warnedSourcesRef.current.add(src.id); fail(new Error(`La registrazione «${src.name}» non è leggibile: resta salvata, ma non suonerà finché non la sostituisci o reimporti il backup.`));} }
        await new Promise(resolve => setTimeout(resolve, 0));
      }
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
      master.gain.linearRampToValueAtTime(0, now + 0.012);
      nodes.forEach(n => { try { n.stop(now + 0.016); } catch { /* già fermo */ } });
      setTimeout(() => { if (masterGainRef.current === master) master.gain.value = abGainRef.current; }, 40);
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
  function studioRenderKey(mode: 'mix' | 'voices' | 'stem', onlyTrackId: string | undefined, proj: Project) {
    const sourceIds = [...new Set(proj.tracks.flatMap(t => t.clips.map(c => c.sourceId)))]
      .map(id => `${id}:${sourceSigRef.current.get(id) ?? sources.find(src => src.id === id)?.blob.size ?? '?'}`);
    return studioCacheKey({ project: proj, mode, onlyTrackId, sourceIds });
  }
  async function ensureStudioRender(mode: 'mix' | 'voices' | 'stem' = 'mix', onlyTrackId?: string, proj = pRef.current, quiet = false) {
    // Cache prima di decode/PCM: Play con render pronto non copia audio.
    const key = studioRenderKey(mode, onlyTrackId, proj);
    const cached = studioCacheRef.current.get(key);
    if (cached) { setStudioInfo(cached.info); return cached; }
    const existing = renderPromiseRef.current.get(key);
    if (existing) return existing;
    const { beatPcm, sourcePcm } = await decodeAll(proj);
    const controller = new AbortController();
    renderControllersRef.current.set(key, controller);
    renderAbortRef.current = controller;
    if (!quiet) setRenderProgress({ phase: 'Analisi automatica sul telefono', ratio: 0 });
    const bgJobId = `studio-${pRef.current.id}`;
    const bgTimer = setTimeout(() => {
      void startBackgroundJob(bgJobId, `ZENO produce ${pRef.current.title}`, 'Studio automatico in corso', 0, { projectId: pRef.current.id });
    }, 2500);
    const offBgCancel = onBackgroundCancel(bgJobId, () => controller.abort());
    const job = (async () => {
      const result = await renderStudioMix({
        project: proj, beat: beatPcm, sources: sourcePcm,
        duration: Math.max(editedBeatDuration(normalizeBeatEdit(proj.beatEdit, beat.duration), beat.duration), ...proj.tracks.flatMap(t => t.clips.map(c => c.start + c.duration)), 1), mode, onlyTrackId,
        signal: controller.signal,
        onProgress: progress => { if (!quiet) setRenderProgress(progress); void updateBackgroundJob(bgJobId, progress.phase, progress.ratio, `ZENO produce ${pRef.current.title}`); },
      });
      const info = { analysis: result.analysis, lufs: result.loudness.after.lufs, truePeakDb: result.loudness.after.truePeakDb };
      const entry: { pcm: Pcm; buffer?: AudioBuffer; info: typeof info } = { pcm: result.pcm, info };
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
      if (studioRenderKey(mode, onlyTrackId, pRef.current) === key || proj !== pRef.current) setStudioInfo(info);
      return entry;
    })();
    renderPromiseRef.current.set(key, job);
    try { return await job; }
    finally {
      clearTimeout(bgTimer); offBgCancel(); void stopBackgroundJob(bgJobId);
      renderPromiseRef.current.delete(key);
      renderControllersRef.current.delete(key);
      if (renderAbortRef.current === controller) renderAbortRef.current = undefined;
      if (renderControllersRef.current.size === 0) setRenderProgress(null);
    }
  }
  function cancelStudioRender() {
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
    if (!draftPreviewRef.current && comparePreviewRef.current) {
      // Anteprima confronto: solo take scelta temporaneamente, progetto vero intatto.
      const group = groupComparableTakes(proj).find(g => g.clips.some(c => c.id === comparePreviewRef.current));
      if (group) proj = chooseTakeInProject(structuredClone(proj), group.trackId, group.clips.map(c => c.id), comparePreviewRef.current);
    } else if (!draftPreviewRef.current && mixPreviewRef.current) {
      proj = structuredClone(proj);
      proj.studio = mixVersionSettings(proj.studio, mixPreviewRef.current);
      void mixVersionCacheDiscriminator(proj.studio, mixPreviewRef.current);
    }
    playbackProjectRef.current = proj;
    const safeFrom = clampTime(from);
    setPlayhead(safeFrom); playheadRef.current = safeFrom;
    let ctx: AudioContext;
    try {
      ctx = getCtx();
      if (ctx.state === 'suspended') await ctx.resume();
      // Se la pre-decodifica è finita (caso normale) qui non si aspetta nulla.
      if (!beatBufRef.current) await decodeBuffers();
    } catch (e) {
      if (token === scheduleTokenRef.current) { setPlayingNow(false); setPreparing(false); fail(e); }
      return;
    }
    if (token !== scheduleTokenRef.current) return;
    const manualWanted = proj.studio.enabled && proj.tracks.some(t => t.manual && (
      (t.manual.touched?.length ?? 0) > 0
      || ['clean','presence','compression','saturation','delay','reverb','width'].some(k => Math.abs((t.manual as any)[k] - 0.5) > 0.001)
    ));
    const studioWanted = studioProcessingActive(proj.studio) || manualWanted;
    const renderCached = studioWanted
      ? studioCacheRef.current.has(studioRenderKey('mix', undefined, proj)) : false;
    const mode = transportStartMode(studioWanted, renderCached);
    if (mode === 'studio') {
      const rendered = await ensureStudioRender('mix', undefined, proj).catch(() => undefined);
      if (token !== scheduleTokenRef.current) return;
      if (rendered) { startPlayback(ctx, safeFrom, loopRange, token, rendered); setPreparing(false); return; }
    }
    // Parte subito con beat+voci disponibili; Studio arriva dopo se serve.
    startPlayback(ctx, safeFrom, loopRange, token);
    setPreparing(false);
    if (mode === 'raw-now-render-later') {
      void ensureStudioRender('mix', undefined, proj, true).then(rendered => {
        if (!shouldSwitchToStudioRender({
          tokenAtStart: token, currentToken: scheduleTokenRef.current,
          playing: playingRef.current, recording: stateRef.current.recording,
        })) return;
        switchToRender(rendered);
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
  function switchToRender(rendered: { pcm: Pcm; buffer?: AudioBuffer }) {
    const ctx = ctxRef.current;
    if (!ctx || !playingRef.current || stateRef.current.recording) return;
    const pos = playbackPosition(playRef.current, ctx.currentTime, playheadRef.current, duration);
    stopNodes(false);
    startPlayback(ctx, Math.min(duration, pos + 0.02), playRef.current?.loop, scheduleTokenRef.current, rendered);
  }
  function startPlayback(
    ctx: AudioContext, from: number, loopRange: LoopRange | undefined, token: number,
    rendered?: { pcm: Pcm; buffer?: AudioBuffer },
  ) {
    if (token !== scheduleTokenRef.current) return;
    stopNodes(true);
    if (masterGainRef.current) masterGainRef.current.gain.value = abGainRef.current;
    const proj = playbackProjectRef.current ?? stateRef.current.p;
    const projParsed = parseLyrics(proj.text);
    const projTimeline = buildTimeline(projParsed, proj.bpm, proj.attacks, proj.offset, activeAlignmentBars(proj));
    from = clampTime(from);
    const renderedEnd = rendered ? Math.max(duration, rendered.pcm.channels[0].length / rendered.pcm.sampleRate) : duration;
    const end = loopRange ? Math.min(duration, Math.max(from + 0.01, loopRange.end)) : Math.max(from + 0.01, renderedEnd);
    const t0 = ctx.currentTime + 0.03;
    const addBuffer = (buffer: AudioBuffer, start: number, sourceStart: number, dur: number, volume: number, pan: number, fadeIn = 0, fadeOut = 0) => {
      if (dur <= 0.01) return;
      const src = ctx.createBufferSource(); src.buffer = buffer;
      const gain = ctx.createGain(); const panner = ctx.createStereoPanner(); panner.pan.value = pan;
      const when = t0 + Math.max(0, start - from);
      const audible = Math.min(dur, end - Math.max(start, from));
      if (audible <= 0.01) return;
      gain.gain.setValueAtTime(fadeIn > 0 && start >= from ? 0 : volume, when);
      if (fadeIn > 0 && start >= from) gain.gain.linearRampToValueAtTime(volume, when + Math.min(fadeIn, audible));
      if (fadeOut > 0) { gain.gain.setValueAtTime(volume, Math.max(when, when + audible - fadeOut)); gain.gain.linearRampToValueAtTime(0, when + audible); }
      src.connect(gain).connect(panner).connect(masterGainRef.current ?? ctx.destination);
      const safeSourceStart = Math.max(0, Math.min(buffer.duration - 0.01, sourceStart));
      src.start(when, safeSourceStart, Math.min(audible + 0.02, buffer.duration - safeSourceStart));
      nodesRef.current.push(src);
    };
    if (rendered) {
      rendered.buffer ??= pcmToBuffer(ctx, rendered.pcm);
      addBuffer(rendered.buffer, from, from, Math.min(rendered.buffer.duration, end) - from, 1, 0);
    } else {
      const editedBuffer = getEditedBeatBuffer(ctx, proj);
      const editedDuration = editedBeatDuration(normalizeBeatEdit(proj.beatEdit, beat.duration), beat.duration);
      if (editedBuffer && from < editedDuration)
        addBuffer(editedBuffer, from, from, Math.min(editedDuration, end) - from, proj.beatVolume, proj.beatPan);
      const anySolo = proj.tracks.some(t => t.solo);
      for (const tr of proj.tracks) {
        if (tr.muted || (anySolo && !tr.solo)) continue;
        for (const c of tr.clips) {
          const buf = sourceBufRef.current.get(c.sourceId);
          if (!buf || c.active === false || c.start + c.duration <= from || c.start >= end) continue;
          const skip = Math.max(0, from - c.start);
          addBuffer(buf, Math.max(c.start, from), c.sourceStart + skip, c.duration - skip, tr.volume, tr.pan, skip ? 0 : c.fadeIn, c.fadeOut);
        }
      }
    }
    const scheduleClicks = (clickFrom: number, clickTo: number) => {
      if (!stateRef.current.metro) return;
      for (const m of metronomeTimes(projTimeline, clickFrom, Math.min(end, clickTo)))
        click(ctx, t0 + m.time - from, m.accent);
      metroUntilRef.current = Math.min(end, clickTo);
    };
    scheduleClicks(from, from + 20);
    playRef.current = { startedAt: t0, startPos: from, loop: loopRange };
    setPlayingNow(true); setPlayhead(from); playheadRef.current = from;
    cancelAnimationFrame(rafRef.current);
    const tick = () => {
      const pr = playRef.current; if (!pr || !ctxRef.current) return;
      const pos = pr.startPos + ctxRef.current.currentTime - pr.startedAt;
      if (pr.loop && pos >= pr.loop.end) {
        if (recRef.current?.loop) { void rotateLoopTake(); }
        void schedule(pr.loop.start, pr.loop, true);
        return;
      }
      if (pos >= end + 0.05) { stopTransport(); setPlayhead(0); playheadRef.current = 0; return; }
      if (stateRef.current.metro && pos > metroUntilRef.current - 4 && metroUntilRef.current < end)
        scheduleClicks(metroUntilRef.current, metroUntilRef.current + 20);
      setPlayhead(Math.max(0, Math.min(duration, pos))); playheadRef.current = Math.max(0, Math.min(duration, pos));
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }
  function stopTransport() {
    scheduleTokenRef.current++;
    const pos = playbackPosition(playRef.current, ctxRef.current?.currentTime ?? 0, playheadRef.current, duration);
    cancelAnimationFrame(rafRef.current);
    setPlayingNow(false); setPreparing(false);
    setPlayhead(pos); playheadRef.current = pos;
    stopNodes(); playRef.current = undefined; setComparePreviewId(undefined); setMixPreviewPreset(undefined);
  }
  const seek = (t: number) => { if (recording) return; const pos = Math.max(0, Math.min(duration, t)); const nextLoop = loop && (pos < loop.start || pos >= loop.end) ? undefined : loop; if(loop && !nextLoop){setLoop(undefined);notice('Sei uscito dal loop.');} setPlayhead(pos); playheadRef.current = pos; if (playing) void schedule(pos, nextLoop); };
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
      const peak = Math.max(...data.map(Math.abs));
      setMicLevel(Math.min(1, peak)); if (peak > 0.98) setClipping(true);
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
      : info.punchOut ? info.punchOut - info.startPos : Math.max(0.05, duration - info.startPos);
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
    const maxDur = info.loop ? info.loop.end - info.startPos : info.punchOut ? info.punchOut - info.startPos : sourceDuration;
    const newClip: Clip = { id: uid(), sourceId: source.id, name: source.name, start, duration: Math.min(sourceDuration, Math.max(0.05, maxDur)), sourceStart: 0, fadeIn: 0, fadeOut: 0, takeGroup: info.takeGroup, active: true, target: info.target };
    const isLatest = (info.seq ?? 0) >= (latestTakeSeqRef.current.get(info.takeGroup) ?? 0); if(isLatest) latestTakeSeqRef.current.set(info.takeGroup, info.seq ?? 0);
    let recovered=false; let punchReplaced=0;
    change(d => { let t = d.tracks.find(x => x.id === info.trackId); if (!t) { t=d.tracks.find(x=>x.kind==='Voce principale') ?? d.tracks[0]; recovered=true; } if(!t) return;
      if (info.punch && isLatest) { punchReplaced = applyPunchTake(t, newClip, info.punch); return; }
      if(isLatest) t.clips.forEach(c => { if (c.takeGroup === info.takeGroup) c.active = false; }); newClip.active=isLatest; t.clips.push(newClip); });
    if(recovered) notice('La traccia di registrazione era stata eliminata: take recuperata sulla Voce principale, non persa.');
    setSelectedTrack(info.trackId); setSelectedClip(newClip.id);
    if (info.punch && buffer) {
      setLastPunch({ trackId: info.trackId, clipId: newClip.id, label: info.punch.label, start: info.punch.start });
      notice(`Punch registrato su ${info.punch.label}: crossfade pulito${punchReplaced ? ', originale conservato per il ripristino' : ''}. Ascolta subito da una barra prima.`);
      const from = Math.max(0, info.punch.start - barSeconds(pRef.current.bpm));
      setTimeout(() => { void schedule(from); }, 250);
    } else notice(buffer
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
  async function startRecording(opts?: { fromPoint?: number; punch?: PunchRange }) {
    if (!track || recording || startingRef.current) return;
    startingRef.current = true;
    setClipping(false);
    try {
      await ensureMic();
      if (studioProcessingActive(pRef.current.studio)) await ensureStudioRender('mix').catch(()=>notice('Studio non pronto: registro comunque la voce grezza, originale intoccabile.'));
    } catch (e) { startingRef.current = false; throw e; }
    const punchRange = opts?.punch ?? (punchIn !== undefined && punchOut !== undefined && punchOut > punchIn
      ? { start: punchIn, end: punchOut, label: punchLabel || `Punch ${fmtMs(punchIn)}–${fmtMs(punchOut)}` } : undefined);
    const usePunch = opts?.fromPoint === undefined && !!punchRange;
    const startPos = opts?.fromPoint ?? (usePunch ? punchRange!.start : playhead);
    const currentTrack = pRef.current.tracks.find(t=>t.id===selectedTrackRef.current) ?? track; const info = { trackId: currentTrack.id, startPos, punchOut: usePunch ? punchRange!.end : undefined, punch: usePunch ? punchRange : undefined, takeGroup: uid(), target: recordTarget };
    const bar = barSeconds(p.bpm);
    const playbackFrom = Math.max(0, startPos - (usePunch || countdown ? bar : 0));
    setRecording(true); startingRef.current = false;
    const begin = () => {
      void schedule(playbackFrom, undefined, true);
      const delay = Math.max(0, (startPos - playbackFrom) * 1000);
      timersRef.current.push(window.setTimeout(() => beginRecorder(info), delay));
      if (usePunch) timersRef.current.push(window.setTimeout(() => stopRecording(), delay + (punchRange!.end - punchRange!.start) * 1000));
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
      const panAngle = ((Math.max(-1, Math.min(1, proj.beatPan)) + 1) * Math.PI) / 4;
      const panGain = [Math.cos(panAngle), Math.sin(panAngle)];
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
  async function previewTake(trackId: string, clipId: string) {
    const group = groupComparableTakes(pRef.current).find(g => g.trackId === trackId && g.clips.some(c => c.id === clipId));
    const clip = group?.clips.find(c => c.id === clipId);
    if (!group || !clip) return;
    setComparePreviewId(clipId); setMixPreviewPreset(undefined); draftPreviewRef.current = undefined; setAbMode('scelto'); abGainRef.current = 1;
    const start = Math.max(0, Math.min(...group.clips.map(c => c.start)));
    const end = Math.max(...group.clips.map(c => c.start + c.duration));
    const range = { start, end, label: `Confronto take · ${group.label}` };
    setLoop(range);
    await schedule(start, range);
  }
  function chooseComparedTake(trackId: string, clipIds: string[], chosenId: string) {
    change(d => {
      const next = chooseTakeInProject(d, trackId, clipIds, chosenId);
      d.tracks = next.tracks;
      const chosen = d.tracks.find(t => t.id === trackId)?.clips.find(c => c.id === chosenId);
      if (chosen?.alignment && chosen.alignment.status !== 'da-confermare')
        d.attacks = applyAlignmentToAttacks(d.attacks, parseLyrics(d.text), chosen.alignment);
    });
    setComparePreviewId(undefined);
    notice('Take scelta attiva. Le altre restano salvate.');
  }

  async function exportAudio(kind: 'mix-wav' | 'mix-mp3' | 'voices-wav' | 'voices-mp3' | 'stems') {
    if (busy) return;
    const proj = pRef.current;
    const processing = studioProcessingActive(proj.studio);
    setBusy(processing ? 'Studio automatico: preparo export secondo le tue spunte…' : 'Preparo export grezzo (bypass)…');
    const bgJobId = `export-${proj.id}`;
    void startBackgroundJob(bgJobId, `ZENO produce ${proj.title}`, 'Preparazione traccia', 0.05, { projectId: proj.id });
    try {
      const name = safeName(exportName.trim() || proj.title);
      const suffix = processing ? 'studio' : 'grezzo';
      if (kind === 'stems') {
        const files: { name: string; blob: Blob }[] = [];
        // Stem beat separato: volume/pan del progetto, senza voci.
        const beatProject = structuredClone(proj);
        beatProject.tracks = [];
        beatProject.studio = { ...beatProject.studio, enabled: false, autotuneEnabled: false };
        const beatStem = await ensureStudioRender('mix', undefined, beatProject);
        const beatBlob = encodeWav(beatStem.pcm); assertExportFile(beatBlob, beatStem.pcm, 'wav');
        files.push({ name: `${name}-beat-${suffix}.wav`, blob: beatBlob });
        for (const t of proj.tracks.filter(t => t.clips.some(c => c.active !== false))) {
          const rendered = await ensureStudioRender('stem', t.id, proj);
          const trackSuffix = t.manual?.generatedKind === 'originale' ? 'originale-intatto' : suffix;
          const stemBlob = encodeWav(rendered.pcm); assertExportFile(stemBlob, rendered.pcm, 'wav');
          files.push({ name: `${name}-${safeName(t.name)}-${trackSuffix}.wav`, blob: stemBlob });
        }
        // Layer richiesti dalle spunte ma non ancora materializzati come tracce.
        const generatedLabels = { doppie: 'Doppie L-R', sporche: 'Sporche create', armonie: 'Armonie-Cori' } as const;
        for (const generatedKind of ['doppie', 'sporche', 'armonie'] as const) {
          const wanted = proj.studio.enabled && proj.studio.production[generatedKind === 'doppie' ? 'doubles' : generatedKind === 'sporche' ? 'sporche' : 'harmonies'];
          const exists = proj.tracks.some(t => t.manual?.generatedKind === generatedKind
            && t.clips.some(c => c.active !== false));
          if (wanted && !exists) {
            try {
              const rendered = await ensureStudioRender('stem', `generated:${generatedKind}`, proj);
              const layerBlob = encodeWav(rendered.pcm); assertExportFile(layerBlob, rendered.pcm, 'wav');
              files.push({ name: `${name}-${safeName(generatedLabels[generatedKind])}-${suffix}.wav`, blob: layerBlob });
            } catch (e) {
              // Armonie/doppie non sicure non devono bloccare tutti gli stem.
              // Le sporche spuntate restano obbligatorie: il loro errore passa.
              if (generatedKind === 'sporche') throw e;
              notice(`${generatedLabels[generatedKind]} saltate in export stem: layer non sicuro. Gli altri stem continuano.`);
            }
          }
        }
        const delivered = await deliverFiles(files);
        if (delivered === 'cancelled') { notice('Export stem annullato.'); return; }
        void notifyTrackReady(proj.title, { projectId: proj.id });
        notice(`${files.length} stem WAV pronti: beat, tracce${processing ? ' secondo le tue spunte Studio' : ' grezze'}${proj.tracks.some(t => t.manual?.generatedKind === 'originale') ? ', Originale demo intatto senza effetti' : ''}.`);
      } else {
        const voicesOnly = kind.startsWith('voices');
        const rendered = await ensureStudioRender(voicesOnly ? 'voices' : 'mix', undefined, proj);
        const mp3 = kind.endsWith('mp3');
        const blob = mp3 ? await encodeMp3(rendered.pcm) : encodeWav(rendered.pcm);
        const verified = assertExportFile(blob, rendered.pcm, mp3 ? 'mp3' : 'wav');
        const delivered = await deliverFile(`${name}-${voicesOnly ? 'sole-voci' : 'traccia'}-${suffix}.${mp3 ? 'mp3' : 'wav'}`, blob);
        if (delivered === 'cancelled') { notice('Export annullato.'); return; }
        void notifyTrackReady(proj.title, { projectId: proj.id });
        notice(processing
          ? `${mp3 ? 'MP3' : 'WAV'} verificato (${fmt(verified.duration)}, ${(verified.size / 1048576).toFixed(1)} MB) pronto secondo le tue spunte: ${[
              proj.studio.production.clean && 'pulizia',
              proj.studio.autotuneEnabled && 'Auto-Tune solo dove acceso',
              proj.studio.production.doubles && 'doppie',
              proj.studio.production.sporche && 'sporche',
              proj.studio.production.harmonies && 'armonie',
              proj.studio.production.voiceEffects && 'effetti voce',
              proj.studio.production.delay && 'delay',
              proj.studio.production.reverb && 'riverbero',
              proj.studio.production.mix && 'mix',
              proj.studio.production.master && 'master',
            ].filter(Boolean).join(', ') || 'produzione automatica'}.`
          : `${mp3 ? 'MP3' : 'WAV'} grezzo pronto: bypass attivo, nessun plugin.`);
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

  async function regenerateTrack(trackId: string) {
    const target = pRef.current.tracks.find(t => t.id === trackId);
    const kind = target?.manual?.generatedKind;
    if (!target || !kind || kind === 'originale') return;
    const editedClips = target.clips.length > 1 || target.clips.some(c => c.start > 0.01 || c.sourceStart > 0.01 || c.fadeIn > 0.02 || c.fadeOut > 0.02);
    if ((target.manual?.locked || editedClips) && !confirm(`“${target.name}” ha clip o modifiche manuali. Rigenerare solo questa traccia e sostituire le sue clip? Le altre tracce, gli slider manuali e le scelte non cambiano. Puoi annullare con ↩.`)) return;
    setBusy(`Rigenero solo ${target.name}…`);
    try {
      const { beatPcm, sourcePcm } = await decodeAll(pRef.current);
      const mainTracks = pRef.current.tracks
        .filter(t => t.kind === 'Voce principale' && t.clips.some(c => c.active !== false && sourcePcm.has(c.sourceId)))
        .map(t => ({ ...t, muted: false, solo: false, volume: 1, pan: 0 }));
      if (!mainTracks.length) throw new Error('Non c’è una Voce principale attiva da cui rigenerare questa parte.');
      const vocalDuration = Math.max(duration, ...mainTracks.flatMap(t => t.clips.map(c => c.start + c.duration)));
      const vocal = mixPcm({ sampleRate: beatPcm.sampleRate, duration: vocalDuration, tracks: mainTracks, sources: sourcePcm, voicesOnly: true });
      const vocalPeak = Math.max(0, ...vocal.channels.map(ch => ch.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
      if (vocalPeak < 0.0005) throw new Error('La Voce principale è silenziosa: non rigenero una parte vuota fingendo che sia pronta.');
      const key = detectKey({ beat: beatPcm, voices: [vocal], keyText: pRef.current.key, settings: pRef.current.studio });
      const storedAlignment = mainTracks.flatMap(t => t.clips).find(c => c.active !== false && c.alignment)?.alignment;
      const alignment = storedAlignment
        ? { ...storedAlignment, bars: storedAlignment.bars.filter(b => b.status !== 'da-confermare') }
        : undefined;
      const layers = generateProductionLayers({
        vocal, key, bpm: pRef.current.bpm, alignment: alignment?.bars.length ? alignment : undefined,
        chorusRanges: timeline.groups.filter(g => /^ritornello/i.test(g.group.section)).map(g => ({ start: g.start, end: g.end })),
        settings: { ...pRef.current.studio.production, doubles: kind === 'doppie', sporche: kind === 'sporche', harmonies: kind === 'armonie' },
      });
      if (layers.skipped?.includes(kind as 'doppie' | 'armonie')) {
        notice(layers.warnings?.[0] ?? `${target.name} non rigenerata: layer non sicuro. Traccia attuale intatta.`);
        return;
      }
      const pcm = kind === 'doppie' ? layers.doubles : kind === 'sporche' ? layers.sporche : layers.harmonies;
      const source: AudioSource = { id: uid(), projectId: p.id, name: `${target.name} rigenerata.wav`, blob: encodeWav(pcm), duration: pcm.channels[0].length / pcm.sampleRate, peaks: peaks(pcm.channels[0], 160), createdAt: Date.now() };
      await db.add('recordings', source);
      try {
        sourcePcmRef.current.set(source.id, pcm);
        sourceSigRef.current.set(source.id, `${source.blob.size}:${source.duration}:${source.name}:${source.createdAt}`);
        setSources(list => [...list, source]);
        change(d => {
          const t = d.tracks.find(x => x.id === trackId); if (!t) throw new Error('Traccia non più presente.');
          t.clips = [{ id: uid(), sourceId: source.id, name: target.name, start: 0, duration: source.duration, sourceStart: 0, fadeIn: .005, fadeOut: .01, active: true }];
          t.manual = { ...t.manual, generatedKind: kind, locked: false };
        });
      } catch (e) {
        await db.remove('recordings', source.id).catch(() => {});
        throw e;
      }
      notice(`${target.name} rigenerata. Le altre tracce e le scelte manuali sono intatte.`);
    } finally { setBusy(''); }
  }
  async function replaceTrackWithImport(trackId: string, file: File) {
    const target = pRef.current.tracks.find(t => t.id === trackId); if (!target) return;
    if (file.size > 250 * 1024 * 1024) throw new Error('File audio troppo grande per importarlo in sicurezza sul telefono (oltre 250 MB).');
    if (!confirm(`Sostituire le clip di “${target.name}” con ${file.name}? Mantengo posizione e fade della prima clip se c’è. Puoi annullare e gli originali restano salvati.`)) return;
    const ctx = await ensureCtx();
    let buffer: AudioBuffer;
    try { buffer = await ctx.decodeAudioData(await file.arrayBuffer()); }
    catch { throw new Error(`«${file.name}» non è leggibile da questa WebView: prova WAV, MP3, M4A o FLAC supportato dal telefono.`); }
    if (!Number.isFinite(buffer.duration) || buffer.duration <= 0) throw new Error('Audio importato senza durata valida.');
    if (buffer.duration > 3600) throw new Error('Audio troppo lungo per una clip vocale (oltre 60 minuti).');
    const first = target.clips.find(c => c.active !== false) ?? target.clips[0];
    const source: AudioSource = { id: uid(), projectId: p.id, name: file.name, blob: file, duration: buffer.duration, peaks: peaks(mixChannels(buffer), 160), createdAt: Date.now() };
    await db.add('recordings', source);
    try {
      sourceBufRef.current.set(source.id, buffer); sourcePcmRef.current.set(source.id, bufferToPcm(buffer));
      sourceSigRef.current.set(source.id, `${source.blob.size}:${source.duration}:${source.name}:${source.createdAt}`);
      setSources(list => [...list, source]);
      change(d => {
        const t = d.tracks.find(x => x.id === trackId); if (!t) throw new Error('Traccia non più presente.');
        t.clips = [{
          id: uid(), sourceId: source.id, name: file.name,
          start: first?.start ?? 0,
          duration: first ? Math.min(buffer.duration, first.duration) : buffer.duration,
          sourceStart: 0, fadeIn: first?.fadeIn ?? .005, fadeOut: first?.fadeOut ?? .01, active: true,
          target: first?.target,
        }];
        if (t.manual?.generatedKind) t.manual.locked = true;
      });
    } catch (e) {
      await db.remove('recordings', source.id).catch(() => {});
      throw e;
    }
    notice(`${target.name} sostituita con la tua registrazione/import${first ? `, stessa posizione ${fmtMs(first.start)}` : ''}.`);
  }

  const rhymeResults = useMemo(() => rhymeIndex
    ? searchRhymes(rhymeIndex, rhymeQuery || selectedLine, { includeEnglish, syllables: rhymeSyllables || undefined })
    : { exact: [], assonant: [] }, [rhymeIndex, rhymeQuery, selectedLine, includeEnglish, rhymeSyllables]);
  const suggestions = useMemo(() => assistantSuggestions(p, selectedLine,
    rhymeIndex ? searchRhymes(rhymeIndex, selectedLine, { includeEnglish: true, limit: 12 }).exact.map(e => e.word) : []),
  [p, selectedLine, rhymeIndex]);
  const importParsed = useMemo(() => importText.trim() ? parseLyrics(importText) : null, [importText]);
  const comparableGroups = useMemo(() => groupComparableTakes(p), [p]);
  useEffect(() => {
    if (tab !== 'registra' || !comparableGroups.length) return;
    let alive = true;
    const id = setTimeout(() => {
      void decodeAll(pRef.current).then(({ sourcePcm }) => {
        if (!alive) return;
        const metrics: Record<string, ReturnType<typeof analyzeTakePcm>> = {};
        for (const group of comparableGroups) for (const clip of group.clips) {
          const pcm = sourcePcm.get(clip.sourceId);
          if (pcm) metrics[clip.id] = analyzeTakePcm(pcm, clip);
        }
        setCompareMetrics(metrics);
      }).catch(() => {});
    }, 250);
    return () => { alive = false; clearTimeout(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, comparableGroups.map(g => g.clips.map(c => `${c.id}:${c.sourceId}:${c.sourceStart}:${c.duration}:${c.start}`).join(',')).join('|')]);

  const mixSignature = JSON.stringify([p.bpm, p.offset, p.attacks, p.beatEdit, p.beatVolume, p.beatPan, p.studio, p.key, p.text, metro, metroVol,
    p.tracks.map(t => [t.kind, t.volume, t.pan, t.muted, t.solo, t.manual, t.clips.map(c => [c.start, c.duration, c.sourceStart, c.fadeIn, c.fadeOut, c.active])])]);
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
      const proj = draftPreviewRef.current ?? pRef.current;
      const manualWanted = proj.studio.enabled && proj.tracks.some(t => t.manual
        && (t.manual.touched?.length ?? 0) > 0);
      if (!studioProcessingActive(proj.studio) && !manualWanted) {
        if (playingRef.current) void schedule(playheadRef.current, loop);
        return;
      }
      const key = studioRenderKey('mix', undefined, proj);
      const cached = studioCacheRef.current.get(key);
      if (cached) { if (playingRef.current) switchToRender(cached); return; }
      if (!playingRef.current && tab !== 'editor') return;
      void ensureStudioRender('mix', undefined, proj, true).then(rendered => {
        if (seq !== livePreviewSeqRef.current) return; // modifica più recente vince
        if (studioRenderKey('mix', undefined, draftPreviewRef.current ?? pRef.current) !== key) return;
        if (playingRef.current) switchToRender(rendered);
      }).catch(() => { /* il play continua col render precedente */ });
    }, playing ? 400 : 650);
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

  const alignmentPanel = (
    <section className="alignment-panel" aria-label="Cosa registri">
      <div className="alignment-head">
        <div>
          <p className="eyebrow">Testo ↔ voce</p>
          <h3>Scegli cosa registri</h3>
          <p>Tocca una sezione o le singole barre. Al resto pensa {APP_NAME}, in automatico.</p>
        </div>
      </div>
      <div className="target-picker" aria-label="Sezione o barre da registrare">
        <strong>Registrerai: {recordTarget?.label ?? 'scegli una sezione'}</strong>
        <div className="target-groups">
          {parsed.groups.map(group => {
            const bars = group.lines.map(l => l.barNumber);
            const active = bars.every(b => recordTarget?.bars.includes(b));
            return <button key={group.index} type="button" className={active ? 'on' : ''} aria-pressed={active}
              onClick={() => setRecordTarget(targetForBars(parsed, bars, 'utente'))}>
              {group.section}<small>{group.label} · barre {group.startBar}–{group.endBar}</small>
            </button>;
          })}
        </div>
        {!!parsed.groups.length && <div className="target-bars" aria-label="Barre personalizzate">
          {parsed.groups.flatMap(g => g.lines).map(line => {
            const active = recordTarget?.bars.includes(line.barNumber);
            return <button key={line.barNumber} type="button" className={active ? 'on' : ''} aria-pressed={!!active}
              aria-label={`Barra ${line.barNumber}: ${line.text}`}
              onClick={() => {
                const current = new Set(recordTarget?.bars ?? []);
                if (current.has(line.barNumber)) current.delete(line.barNumber); else current.add(line.barNumber);
                if (current.size) setRecordTarget(targetForBars(parsed, [...current], 'utente'));
              }}>{line.barNumber}</button>;
          })}
        </div>}
        {!parsed.groups.length && <p className="hint">Scrivi prima il testo: qui sceglierai strofa, ritornello o singole barre.</p>}
      </div>
      {alignmentProgress && <div className="alignment-progress" role="status">
        <strong>Preparo la take…</strong>
        <span><i style={{ width: `${Math.round(alignmentProgress.ratio * 100)}%` }} /></span>
        <button onClick={() => { alignmentAbortRef.current?.abort(); void cancelAlignment(); }}>Annulla</button>
      </div>}
    </section>
  );
  const voiceTrainingPanel = (
    <section className="alignment-panel training-panel" aria-label="Allenamento voce personale">
      <p className="eyebrow">Allenamento voce</p>
      <h3>{APP_NAME} impara come pronunci tu</h3>
      <p>Non è un fine-tuning neurale finto: è adattamento personale locale di pronunce, slang, ritmo e pause. La voce resta sul telefono.</p>
      {!!voiceTraining.pronunciations.length && <p className="hint">{voiceTraining.pronunciations.length} pronunce tue salvate sul telefono.</p>}
      <div className="row">
        <button className="primary" onClick={() => {
          const main = p.tracks.find(t => t.kind === 'Voce principale') ?? p.tracks[0];
          if (main) setSelectedTrack(main.id);
          setTab('registra');
          notice(`Registra ${recordTarget?.label ?? 'la parte scelta'}.`);
        }}>Registra una frase nota</button>
        <button disabled={!alignmentEngineAvailable()} onClick={() => prepareAlignmentModel()
          .then(() => notice('Modello italiano offline pronto sul telefono.')).catch(fail)}>
          Prepara modello offline
        </button>
      </div>
      <div className="settings-grid">
        <label>Parola del testo<input value={trainingWord} onChange={e => setTrainingWord(e.target.value)} placeholder="es. cash" /></label>
        <label>Come la pronunci / viene sentita<input value={trainingHeard} onChange={e => setTrainingHeard(e.target.value)} placeholder="es. ches" /></label>
      </div>
      <button disabled={!trainingWord.trim() || !trainingHeard.trim()} onClick={() => {
        const word = trainingWord.trim().toLowerCase(); const heard = trainingHeard.trim().toLowerCase();
        const profile = normalizeVoiceTraining(voiceTrainingRef.current);
        const entry = profile.pronunciations.find(x => x.word === word);
        if (entry) { if (!entry.heardAs.includes(heard)) entry.heardAs.push(heard); entry.count++; entry.updatedAt = Date.now(); }
        else profile.pronunciations.push({ word, heardAs: [heard], count: 1, updatedAt: Date.now() });
        void saveVoiceTraining(profile).then(() => { setTrainingWord(''); setTrainingHeard(''); notice('Pronuncia personale salvata sul telefono.'); }).catch(fail);
      }}>Aggiungi pronuncia</button>
      {!!voiceTraining.pronunciations.length && <div className="pronunciation-list">
        {voiceTraining.pronunciations.map(entry => <div key={entry.word}>
          <span><strong>{entry.word}</strong> → {entry.heardAs.join(', ')} <small>×{entry.count}</small></span>
          <button aria-label={`Elimina pronuncia ${entry.word}`} onClick={() => {
            const profile = normalizeVoiceTraining(voiceTrainingRef.current);
            profile.pronunciations = profile.pronunciations.filter(x => x.word !== entry.word);
            void saveVoiceTraining(profile).catch(fail);
          }}>Elimina</button>
        </div>)}
      </div>}
      <div className="row">
        <button onClick={() => deliverFile(`profilo-voce-${APP_SLUG}.json`,
          new Blob([JSON.stringify(voiceTraining, null, 2)], { type: 'application/json' })).catch(fail)}>
          Esporta profilo voce
        </button>
        <label className="upload-btn">Importa profilo voce<input type="file" accept="application/json,.json" onChange={e => {
          const file = e.target.files?.[0]; e.target.value = '';
          if (!file) return;
          file.text().then(text => saveVoiceTraining(parseVoiceTraining(text)))
            .then(() => notice('Profilo voce importato sul telefono.')).catch(fail);
        }} /></label>
        <button className="danger-ghost" onClick={() => {
          if (confirm('Cancellare pronunce e ritmo imparati? Le take e i progetti restano.'))
            void saveVoiceTraining(emptyVoiceTraining()).catch(fail);
        }}>Cancella allenamento</button>
      </div>
    </section>
  );
  const attackPanel = (
    <section className="attack-panel" aria-label="Attacchi del brano">
      <div className="attack-head">
        <div>
          <p className="eyebrow">Attacchi reali</p>
          <h3>La strofa non parte per forza col beat</h3>
          <p>{APP_NAME} riconosce beat, prima voce e sezioni. Se in una canzone è difficile, correggi tu: il marker manuale vince sempre.</p>
        </div>
        <button className="primary" disabled={attackBusy || recording}
          onClick={() => analyzeAttacks(true).catch(fail)}>
          {attackBusy ? 'Analizzo…' : '↻ Riconosci attacchi'}
        </button>
      </div>

      <div className="attack-wave-wrap">
        <div className="attack-wave" style={{ width: Math.max(360, duration * attackZoom) }}
          role="group" aria-label="Waveform con marker degli attacchi"
          onClick={e => {
            const r = e.currentTarget.getBoundingClientRect();
            seek((e.clientX - r.left) / attackZoom);
          }}>
          <svg viewBox="0 0 240 72" preserveAspectRatio="none" aria-hidden="true">
            {beat.peaks.map((v, i) => <rect key={i} x={i} y={36 - v * 34} width=".72" height={Math.max(1, v * 68)} />)}
          </svg>
          {timeline.groups.map(tg => <span key={tg.group.index} className="attack-region"
            style={{ left: tg.start * attackZoom, width: Math.max(8, (tg.end - tg.start) * attackZoom) }}>
            <small>{tg.group.section}</small>
          </span>)}
          <span className="attack-playhead" style={{ left: playhead * attackZoom }} />
          {attackRows.map(row => <button key={row.key} type="button"
            className={`attack-marker marker-${row.key.split(':')[0]}${selectedAttack === row.key ? ' on' : ''}`}
            style={{ left: row.time * attackZoom }}
            aria-label={`Marker ${row.label} a ${fmtMs(row.time)}`}
            aria-pressed={selectedAttack === row.key}
            onClick={e => { e.stopPropagation(); setSelectedAttack(row.key); seek(row.time); }}
            onPointerDown={e => {
              e.stopPropagation(); setSelectedAttack(row.key); snap();
              const startX = e.clientX; const original = row.time;
              const target = targetFromKey(row.key);
              const move = (ev: PointerEvent) => {
                const next = Math.max(0, original + (ev.clientX - startX) / attackZoom);
                edit(d => {
                  d.attacks = moveAttack(d.attacks, parseLyrics(d.text), d.bpm, target, next, shiftFollowing);
                  d.offset = d.attacks.find(a => a.kind === 'beat')?.time ?? d.offset;
                });
              };
              const up = () => {
                removeEventListener('pointermove', move);
                removeEventListener('pointerup', up);
                removeEventListener('pointercancel', up);
              };
              addEventListener('pointermove', move);
              addEventListener('pointerup', up);
              addEventListener('pointercancel', up);
            }}>
            <span>{row.key === 'beat' ? '1' : row.key === 'voce' ? 'V' : row.label.split(' ')[0].slice(0, 2)}</span>
          </button>)}
        </div>
      </div>
      <label className="range-row">Zoom waveform
        <input type="range" min="6" max="90" step="1" value={attackZoom}
          aria-label="Zoom waveform attacchi" onChange={e => setAttackZoom(+e.target.value)} />
      </label>

      <div className="attack-list" role="list" aria-label="Lista attacchi">
        {attackRows.map(row => <button key={row.key} type="button" role="listitem"
          className={selectedAttack === row.key ? 'attack-row on' : 'attack-row'}
          aria-pressed={selectedAttack === row.key}
          onClick={() => { setSelectedAttack(row.key); seek(row.time); }}>
          <span><strong>{row.label}</strong>
            <small>{row.origin === 'manuale' ? 'Segnato da te' : 'Automatico'}</small></span>
          <b>{fmtMs(row.time)}</b>
        </button>)}
        {!parsed.groups.length && <p className="hint">Scrivi il testo: qui compariranno strofe, ritornelli e gruppi con i loro attacchi.</p>}
      </div>

      {!!parsed.groups[selectedGroupIndex] && <div className="attack-bars">
        <small>Singole barre di {parsed.groups[selectedGroupIndex].section} — tocca per correggere solo quella barra</small>
        <div>
          {parsed.groups[selectedGroupIndex].lines.map(line => {
            const bar = timeline.bars.find(b => b.bar === line.barNumber);
            return <button key={line.barNumber} type="button"
              className={selectedAttack === `barra:${line.barNumber}` ? 'on' : ''}
              aria-pressed={selectedAttack === `barra:${line.barNumber}`}
              onClick={() => { setSelectedAttack(`barra:${line.barNumber}`); if (bar) seek(bar.start); }}>
              {line.barNumber}<small>{bar ? fmtMs(bar.start) : ''}</small>
            </button>;
          })}
        </div>
      </div>}

      <div className="attack-editor">
        <strong>{selectedAttackLabel} · {fmtMs(selectedAttackTime)}</strong>
        <small>{selectedAnchor?.origin === 'manuale' ? 'Segnato da te' : 'Automatico'}{selectedAnchor?.locked ? ' · bloccato' : ''}</small>
        <button className="primary wide attack-here" disabled={recording}
          onClick={() => {
            setAttackTime(selectedTarget, playheadRef.current);
            notice(`${selectedAttackLabel}: attacco segnato a ${fmtMs(playheadRef.current)}.`);
          }}>
          ● L’attacco è qui ({fmtMs(playhead)})
        </button>
        <p className="hint">Puoi premerlo mentre ascolti: segna l’attacco in quel momento.</p>
        <div className="row">
          {[-0.1, -0.01, 0.01, 0.1].map(delta => <button key={delta}
            onClick={() => setAttackTime(selectedTarget, selectedAttackTime + delta)}>
            {delta === -0.1 ? '− molto' : delta === -0.01 ? '− poco' : delta === 0.01 ? '+ poco' : '+ molto'}
          </button>)}
          <button onClick={() => setAttackTime(selectedTarget,
            selectedTarget.kind === 'beat' ? selectedAttackTime : snapToTimeline(selectedAttackTime, timeline, 'beat'))}>
            Aggancia al beat
          </button>
          <button onClick={() => { seek(Math.max(0, selectedAttackTime - 0.35)); void schedule(Math.max(0, selectedAttackTime - 0.35), loop); }}>
            ▶ Ascolta da qui
          </button>
        </div>
        <label className="check">
          <input type="checkbox" checked={shiftFollowing} onChange={e => setShiftFollowing(e.target.checked)} />
          Sposta anche le sezioni seguenti dello stesso tempo
        </label>
        <div className="row">
          <button aria-pressed={!!selectedAnchor?.locked}
            onClick={() => change(d => {
              d.attacks = setAttackLocked(d.attacks, parseLyrics(d.text), d.bpm, selectedTarget, !selectedAnchor?.locked);
            })}>
            {selectedAnchor?.locked ? '🔓 Sblocca' : '🔒 Blocca'}
          </button>
          <button disabled={attackBusy}
            onClick={() => {
              change(d => { d.attacks = clearAttack(d.attacks, selectedTarget); });
              setTimeout(() => { void analyzeAttacks(true).catch(fail); }, 60);
            }}>
            Usa automatico
          </button>
        </div>
        {!!selectedAnchor?.candidates?.length && <div className="attack-candidates">
          <small>Altri punti da provare:</small>
          <div className="row tight">
            {selectedAnchor.candidates.map(candidate => <button key={candidate} className="chip"
              onClick={() => setAttackTime(selectedTarget, candidate)}>{fmtMs(candidate)}</button>)}
          </div>
        </div>}
      </div>
    </section>
  );


  const NOTE_NAMES = ['Do', 'Do#', 'Re', 'Re#', 'Mi', 'Fa', 'Fa#', 'Sol', 'Sol#', 'La', 'La#', 'Si'];
  const studioCustom = Object.entries(STUDIO_PRESETS[p.studio.preset]).some(([k, v]) => Math.abs(Number(p.studio[k as keyof typeof STUDIO_PRESETS[StudioPreset]]) - Number(v)) > 0.001);
  const applyPreset = (preset: StudioPreset) => {
    if (studioCustom && !confirm('Hai slider Studio personalizzati. Applicare il preset e sostituire intensità, velocità, mix/master e spazio? Zone Auto-Tune e spunte produzione restano.')) return;
    change(d => { d.studio = { ...d.studio, preset, ...STUDIO_PRESETS[preset] }; });
    notice(`Studio automatico: preset ${preset === 'trap' ? 'Trap forte' : preset}.`);
  };
  const studioSlider = (label: string, hint: string, key: 'tuneAmount' | 'tuneSpeed' | 'mixMaster' | 'space') => (
    <PluginControl label={label} hint={hint} value={p.studio[key]} reset={STUDIO_PRESETS[p.studio.preset][key]}
      onStart={snap} onChange={v => edit(d => { d.studio[key] = v; if (key === 'mixMaster' || key === 'space') d.studio.enabled = true; else d.studio.autotuneEnabled = true; })} />
  );

  const beatEditorPanel = <section className="tool-panel beat-editor" aria-label="Taglia e sistema il beat">
    <div className="row spread"><div><p className="eyebrow">Beat</p><h3>Taglia e sistema</h3></div>
      <span className="badge">{JSON.stringify(beatDraft)!==JSON.stringify(beatEdit)?'Bozza non applicata · ':''}{fmt(editedBeatDuration(beatDraft,beat.duration))} anteprima</span></div>
    <small>Originale intoccabile. Anteprima immediata; quando applichi, attacchi e clip si spostano con la nuova struttura.</small>
    <div className="settings-grid">
      <PluginControl label="Intro finisce a" hint="Tocca o trascina" min={0} max={beat.duration} step={0.1}
        value={beatDraft.trimStart} reset={0} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, trimStart: v }, beat.duration))} />
      <PluginControl label="Outro finisce a" hint="Tocca o trascina" min={0} max={beat.duration} step={0.1}
        value={beatDraft.trimEnd ?? beat.duration} reset={beat.duration} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, trimEnd: v }, beat.duration))} />
      <PluginControl label="Ripeti da" hint="Parte da ripetere" min={0} max={beat.duration} step={0.1}
        value={beatDraft.repeatStart ?? beatDraft.trimStart} reset={beatDraft.trimStart} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, repeatStart: v, repeatCount: beatDraft.repeatCount || 1 }, beat.duration))} />
      <PluginControl label="Ripeti fino a" hint="Fine della parte ripetuta" min={0} max={beat.duration} step={0.1}
        value={beatDraft.repeatEnd ?? beatDraft.trimEnd ?? beat.duration} reset={beat.duration} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, repeatEnd: v, repeatCount: beatDraft.repeatCount || 1 }, beat.duration))} />
      <PluginControl label="Copie extra" hint="Quante volte si ripete" min={0} max={16} step={1}
        value={beatDraft.repeatCount} reset={0} format={v => `${Math.round(v)}`}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, repeatCount: Math.round(v) }, beat.duration))} />
      <PluginControl label="Fade in" hint="Entrata dolce del beat" min={0} max={30} step={0.5}
        value={beatDraft.fadeIn} reset={0} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, fadeIn: v }, beat.duration))} />
      <PluginControl label="Fade out" hint="Uscita dolce del beat" min={0} max={30} step={0.5}
        value={beatDraft.fadeOut} reset={0} format={fmtMs}
        onChange={v => setBeatDraft(normalizeBeatEdit({ ...beatDraft, fadeOut: v }, beat.duration))} />
    </div>
    <div className="row wrap-row">
      <button onClick={() => setBeatDraft(d => normalizeBeatEdit({ ...d, trimStart: playhead }, beat.duration))}>Intro finisce qui {fmtMs(playhead)}</button>
      <button onClick={() => setBeatDraft(d => normalizeBeatEdit({ ...d, trimEnd: playhead }, beat.duration))}>Outro da qui</button>
      <button onClick={() => setBeatDraft(d => normalizeBeatEdit({ ...d, repeatStart: loop?.start ?? playhead, repeatEnd: loop?.end ?? Math.min(beat.duration, playhead + barSeconds(p.bpm) * 4), repeatCount: d.repeatCount || 1 }, beat.duration))}>Ripeti loop/4 barre</button>
    </div>
    <div className="row wrap-row">
      <button onClick={previewBeatDraft}>▶ Anteprima</button>
      <button className="primary" disabled={JSON.stringify(beatDraft)===JSON.stringify(beatEdit)} onClick={applyBeatEdit}>Applica al progetto</button>
      <button onClick={() => setBeatDraft(d => normalizeBeatEdit({ ...d, repeatStart: undefined, repeatEnd: undefined, repeatCount: 0 }, beat.duration))}>Niente ripetizione</button>
      <button onClick={() => setBeatDraft(defaultBeatEdit())}>Beat intero</button>
    </div>
    <small>Durata anteprima: {fmt(editedBeatDuration(beatDraft, beat.duration))}. BPM e testo non cambiano; se tagli una parte con clip, ZENO te lo dice.</small>
  </section>;

  const takeComparePanel = !!comparableGroups.length && <section className="tool-panel take-compare" aria-label="Confronta take">
    <div className="row spread"><div><p className="eyebrow">Take</p><h3>Confronta e scegli tu</h3></div><span className="badge">loop A/B/C</span></div>
    <small>Ascolta in loop, guarda clipping/livello/ritardo. ZENO non decide al posto tuo.</small>
    {comparableGroups.map(group => <div className="compare-group" key={`${group.trackId}-${group.key}`}>
      <strong>{group.trackName} · {group.label}</strong>
      <div className="compare-stack">
        {group.clips.map((clip, index) => {
          const metric = compareMetrics[clip.id];
          const source = sources.find(x => x.id === clip.sourceId);
          return <article className={`compare-take ${comparePreviewId === clip.id ? 'previewing' : ''} ${clip.active !== false ? 'chosen' : ''}`} key={clip.id}>
            <div className="row spread"><strong>{String.fromCharCode(65 + index)} · {clip.name}</strong>
              {clip.active !== false && <span className="badge">attiva</span>}</div>
            <svg className="mini-wave" viewBox="0 0 240 36" preserveAspectRatio="none" aria-hidden="true">
              {(source?.peaks ?? []).map((v, i) => <rect key={i} x={i * 240 / Math.max(1, source?.peaks.length ?? 1)} y={18 - v * 16} width="1.2" height={Math.max(1, v * 32)} />)}
            </svg>
            <div className="project-meta">
              <span>{metric ? `Picco ${Number.isFinite(metric.peakDb) ? metric.peakDb.toFixed(1) : '−∞'} dB` : 'Livello…'}</span>
              <span>{metric ? `Media ${Number.isFinite(metric.rmsDb) ? metric.rmsDb.toFixed(1) : '−∞'} dB` : ''}</span>
              <span className={metric?.clippingSamples ? 'metric-bad' : ''}>{metric?.clippingSamples ? `Clipping ${metric.clippingSamples}` : 'Niente clipping'}</span>
              <span>{metric?.firstVoiceOffset !== undefined ? `Voce da ${fmtMs(metric.firstVoiceOffset)}` : 'Voce non rilevata'}</span>
            </div>
            <div className="row">
              <button className="grow" onClick={() => previewTake(group.trackId, clip.id).catch(fail)}>▶ Ascolta {String.fromCharCode(65 + index)}</button>
              <button className="primary grow" disabled={clip.active !== false}
                onClick={() => chooseComparedTake(group.trackId, group.clips.map(c => c.id), clip.id)}>Usa questa</button>
            </div>
          </article>;
        })}
      </div>
    </div>)}
  </section>;

  const finalCheckPanel = <section className="tool-panel final-check" aria-label="Controllo finale export">
    <div className="row spread"><div><p className="eyebrow">Prima di esportare</p><h3>Controllo finale</h3></div>
      <button disabled={finalCheckBusy} onClick={() => runFinalCheck().catch(fail)}>{finalCheckBusy ? 'Controllo…' : 'Controlla'}</button></div>
    {!finalCheck && <small>Volume, clipping, silenzi, voce contro beat e sorgenti mancanti. Gli avvisi non bloccano l’export.</small>}
    {finalCheck && <>
      <div className="project-meta">
        <span>{Number.isFinite(finalCheck.lufs) ? `${finalCheck.lufs.toFixed(1)} LUFS` : 'LUFS —'}</span>
        <span>{Number.isFinite(finalCheck.truePeakDb)?`${finalCheck.truePeakDb.toFixed(1)} dBTP`:'dBTP —'}</span>
        <span>Picco {Number.isFinite(finalCheck.samplePeakDb)?`${finalCheck.samplePeakDb.toFixed(1)} dB`:'—'}</span>
        <span>Silenzio inizio {finalCheck.leadingSilence.toFixed(1)} s</span>
        <span>Silenzio fine {finalCheck.trailingSilence.toFixed(1)} s</span>
        {finalCheck.voiceBeatRatioDb !== undefined && <span>Voce/beat {finalCheck.voiceBeatRatioDb > 0 ? '+' : ''}{finalCheck.voiceBeatRatioDb.toFixed(1)} dB</span>}
      </div>
      {finalCheck.issues.map(issue => <p key={issue.code} className={`final-issue ${issue.level}`}>
        <strong>{issue.level === 'ok' ? '✓' : issue.level === 'avviso' ? '!' : '×'} {issue.title}</strong>
        <span>{issue.detail}</span>{issue.action && <small>{issue.action}</small>}
      </p>)}
    </>}
  </section>;


  const applyProduction = (production: ProductionSettings) => {
    const previousPreset = pRef.current.studio.production.preset;
    change(d => {
      d.studio.production = production;
      d.studio.enabled = true;
      if (production.preset !== previousPreset
        && (production.preset === 'naturale' || production.preset === 'trap' || production.preset === 'tutto' || production.preset === 'solo-mix-master')) {
        const preset = production.preset === 'trap' ? 'trap'
          : production.preset === 'naturale' ? 'naturale' : 'professionale';
        d.studio.preset = preset; Object.assign(d.studio, STUDIO_PRESETS[preset]);
      }
    });
  };
  const productionToggle = (
    key: 'clean' | 'doubles' | 'sporche' | 'harmonies' | 'adlibEnhance' | 'voiceEffects' | 'delay' | 'reverb' | 'balanceDucking' | 'mix' | 'master' | 'finalCheck',
    label: string, hint: string,
  ) => <EditorToggle key={key} label={label} hint={hint} on={p.studio.production[key]} disabled={recording}
    onChange={on => applyProduction({ ...p.studio.production, [key]: on, preset: 'personalizzato' })} />;
  const productionSlider = (
    key: 'doublesAmount' | 'doublesWidth' | 'harmoniesAmount', label: string, hint: string, reset: number,
  ) => <PluginControl key={key} label={label} hint={hint} value={p.studio.production[key]} reset={reset}
    onStart={snap} onChange={v => edit(d => {
      d.studio.enabled = true;
      d.studio.production = { ...d.studio.production, [key]: v, preset: 'personalizzato' };
    })} />;
  const manualSlider = (
    key: 'clean' | 'presence' | 'compression' | 'saturation' | 'delay' | 'reverb' | 'width' | 'tuneAmount',
    label: string, hint: string,
  ) => !track ? null
    : track.manual?.generatedKind === 'originale'
      ? <p key={key} className="hint">Originale intoccabile: seleziona un’altra traccia per {label.toLowerCase()}.</p>
      : <PluginControl key={key} label={`${label} · ${track.name}`} hint={hint}
    value={(track.manual?.[key] ?? (key === 'tuneAmount' ? p.studio.tuneAmount : .5)) as number}
    reset={key === 'tuneAmount' ? p.studio.tuneAmount : .5}
    onStart={snap} onChange={v => edit(d => {
      d.studio.enabled = true;
      const t = d.tracks.find(x => x.id === track.id); if (!t) return;
      const touched = new Set(t.manual?.touched ?? []); touched.add(key);
      t.manual = { ...t.manual, [key]: v, touched: [...touched] };
      if (t.manual.generatedKind && t.manual.generatedKind !== 'originale') t.manual.locked = true;
    })} />;
  const fxSlider = (key: PluginFxKey, label: string, hint: string, reset: number) => !track ? null
    : track.manual?.generatedKind === 'originale'
      ? <p key={key} className="hint">Originale intoccabile: seleziona un’altra traccia per {label.toLowerCase()}.</p>
      : <PluginControl key={key} label={`${label} · ${track.name}`} hint={hint}
        value={normalizePluginFx(track.manual?.fx)[key]} reset={reset}
        format={key === 'pitch' ? v => `${Math.round((v - .5) * 24)} semitoni`
          : key === 'formant' ? v => v < .48 ? 'più grossa' : v > .52 ? 'più piccola' : 'naturale' : undefined}
        onStart={snap} onChange={v => edit(d => {
          d.studio.enabled = true;
          const t = d.tracks.find(x => x.id === track.id); if (!t) return;
          t.manual = { ...t.manual, fx: { ...normalizePluginFx(t.manual?.fx), [key]: v }, fxPreset: 'personalizzato' };
          if (t.manual.generatedKind && t.manual.generatedKind !== 'originale') t.manual.locked = true;
        })} />;
  const applyPluginPreset = (preset: PluginPreset) => {
    if (!track || track.manual?.generatedKind === 'originale') return;
    change(d => {
      d.studio.enabled = true;
      const t = d.tracks.find(x => x.id === track.id); if (!t) return;
      t.manual = { ...t.manual, fx: { ...PLUGIN_PRESETS[preset].fx }, fxPreset: preset };
      if (t.manual.generatedKind) t.manual.locked = true;
    });
    notice(`Plugin ${PLUGIN_PRESETS[preset].label} su ${track.name}: ascolta live ed export con le stesse scelte.`);
  };
  const myPresets = mergeUserPresets(p.userPresets ?? [], phonePresets);
  const saveMyPreset = () => {
    const name = presetName.trim();
    if (!name) { notice('Scrivi un nome per il preset, poi Salva.'); return; }
    const preset = captureUserPreset(name, pRef.current, track);
    const next = mergeUserPresets([preset, ...(pRef.current.userPresets ?? [])], phonePresets);
    change(d => { d.userPresets = next; });
    setPhonePresets(next); savePhonePresets(next);
    setPresetName('');
    notice(`Preset “${name}” salvato nel progetto e sul telefono: Auto-Tune, plugin ed effetti di ${track?.name}.`);
  };
  const loadMyPreset = (id: string) => {
    const preset = myPresets.find(x => x.id === id); if (!preset) return;
    change(d => { applyUserPreset(d, preset, track?.id); d.userPresets = mergeUserPresets(d.userPresets ?? [], phonePresets); });
    notice(`Preset “${preset.name}” applicato su ${track?.name}: ascolta live, export con le stesse scelte.`);
  };
  const deleteMyPreset = (id: string) => {
    const preset = myPresets.find(x => x.id === id);
    if (!preset || !confirm(`Eliminare il preset “${preset.name}” da progetto e telefono?`)) return;
    const next = myPresets.filter(x => x.id !== id);
    change(d => { d.userPresets = next; });
    setPhonePresets(next); savePhonePresets(next);
    notice(`Preset “${preset.name}” eliminato.`);
  };
  const applyGenrePreset = (genre: GenrePreset) => {
    const def = GENRE_PRESETS[genre];
    change(d => applyUserPreset(d,
      { id: genre, name: def.label, createdAt: Date.now(), ...structuredClone(def.preset) }, track?.id));
    notice(`Preset ${def.label} applicato su ${track?.name}: ascolta subito live, controlli manuali sotto.`);
  };
  const analyzeNotes = async () => {
    if (!track || !clip) { notice('Seleziona una clip in Editor, poi analizza le note.'); return; }
    await decodeBuffers();
    const buf = sourceBufRef.current.get(clip.sourceId);
    if (!buf) { notice('Clip non ancora decodificata: premi Play una volta e riprova.'); return; }
    const mono = buf.getChannelData(0).slice(
      Math.round(clip.sourceStart * buf.sampleRate),
      Math.round((clip.sourceStart + clip.duration) * buf.sampleRate));
    const key = detectKey({ beat: undefined, voices: [], keyText: p.key, settings: p.studio });
    const notes = segmentNotes(analyzePitchTrack(mono, buf.sampleRate), buf.sampleRate, key);
    setNoteGraph({ clipId: clip.id, notes });
    setSelectedNote(0);
    notice(notes.length ? `${notes.length} note nel grafico: tocca una nota e correggila a mano.` : 'Nessuna nota intonata trovata in questa clip.');
  };
  const editNote = (delta: number) => {
    const note = noteGraph?.notes[selectedNote];
    if (!track || !clip || !note) return;
    change(d => {
      d.studio.enabled = true;
      const t = d.tracks.find(x => x.id === track.id); if (!t) return;
      const edits = [...(t.manual?.noteEdits ?? [])];
      const idx = edits.findIndex(e => Math.abs(e.start - note.start) < 0.03 && Math.abs(e.end - note.end) < 0.03);
      const semitones = Math.min(12, Math.max(-12, (idx >= 0 ? edits[idx].semitones : 0) + delta));
      if (idx >= 0) edits.splice(idx, 1);
      if (semitones !== 0) edits.push({ start: note.start, end: note.end, semitones });
      t.manual = { ...t.manual, noteEdits: edits };
      if (t.manual.generatedKind && t.manual.generatedKind !== 'originale') t.manual.locked = true;
    });
    notice('Nota corretta a mano: ascolto immediato live, salvata nel progetto.');
  };
  const selectRecordedTrack = (kind: TrackKind, label: string) => {
    const existing = p.tracks.find(t => t.kind === kind && isRecordedTrack(t));
    if (existing) { setSelectedTrack(existing.id); setSelectedClip(undefined); notice(`Registri su ${existing.name} (${trackOriginLabel(existing)}), sopra beat e voce.`); return; }
    const n = p.tracks.filter(t => t.kind === kind).length + 1;
    const t = makeTrack(`${label} ${n}`, kind, p.tracks.length);
    change(d => { d.tracks.push(t); });
    setSelectedTrack(t.id); setSelectedClip(undefined);
    notice(`Nuova traccia ${t.name}: registrata da te, separata da quelle create da ZENO.`);
  };
  const setPunchRange = (range: PunchRange | undefined) => {
    if (!range) { notice('Parte non valida: controlla attacchi e testo.'); return; }
    setPunchIn(range.start); setPunchOut(range.end); setPunchLabel(range.label);
    notice(`Punch su ${range.label}: ${countdown ? 'conto 4 battiti, ' : ''}una barra di pre-ascolto, registri solo lì.`);
  };
  const restoreLastPunch = () => {
    if (!lastPunch) return;
    let ok = false;
    change(d => { const t = d.tracks.find(x => x.id === lastPunch.trackId); if (t) ok = restorePunchOriginal(t, lastPunch.clipId); });
    if (ok) { notice(`Originale ripristinato su ${lastPunch.label}. La take punch è fuori dalla traccia.`); setLastPunch(undefined); }
    else notice('Niente da ripristinare: originale già a posto.');
  };
  const generatedTrack = (kind: 'doppie' | 'sporche' | 'armonie') =>
    p.tracks.find(t => t.manual?.generatedKind === kind);
  const regenerateButton = (kind: 'doppie' | 'sporche' | 'armonie', label: string) => {
    const existing = generatedTrack(kind);
    return existing
      ? <button disabled={recording} onClick={() => regenerateTrack(existing.id).catch(fail)}>Rigenera {label} con queste scelte</button>
      : <small className="hint">Si crea nel render e negli stem con queste scelte.</small>;
  };
  const historyButtons = (
    <div className="editor-history big-history" role="group" aria-label="Annulla e ripristina ultima modifica">
      <button type="button" className="big-history-btn" onClick={undo} disabled={!past.length || recording}>
        ↩ Annulla<small>{past.length ? `ultima modifica · storico salvato (${past.length})` : 'niente da annullare'}</small>
      </button>
      <button type="button" className="big-history-btn" onClick={redo} disabled={!future.length || recording}>
        ↪ Ripristina<small>{future.length ? `modifica annullata (${future.length})` : 'niente da ripristinare'}</small>
      </button>
    </div>
  );
  const leadTrack = p.tracks.find(t => t.kind === 'Voce principale' && isRecordedTrack(t)) ?? p.tracks[0];
  const bigVolumes = (
    <div className="big-volumes" aria-label="Volumi grandi beat e voce">
      <h4>Volumi · ascolto immediato live</h4>
      <div className="studio-sliders">
        <PluginControl label="Volume BEAT" hint="Solo il beat, live mentre suona" min={0} max={1.2} step={.01}
          value={p.beatVolume} reset={.9} onStart={snap}
          onChange={v => edit(d => { d.beatVolume = v; })} />
        {leadTrack && <PluginControl label={`Volume VOCE · ${leadTrack.name}`} hint="Voce principale, live mentre suona"
          min={0} max={1.5} step={.01} value={leadTrack.volume} reset={.9} onStart={snap}
          onChange={v => edit(d => { const t = d.tracks.find(x => x.id === leadTrack.id); if (t) t.volume = v; })} />}
        {track && track.id !== leadTrack?.id && <PluginControl
          label={`Volume ${track.name} · ${trackOriginLabel(track)}`}
          hint="Doppie, sporche e armonie registrate o create: volume proprio, live"
          min={0} max={1.5} step={.01} value={track.volume} reset={.9} onStart={snap}
          onChange={v => edit(d => { const t = d.tracks.find(x => x.id === track.id); if (t) t.volume = v; })} />}
      </div>
      <div className="row wrap-row" role="group" aria-label="Volume per traccia">
        {p.tracks.filter(t => t.clips.some(c => c.active !== false) || t.id === track?.id).map(t =>
          <button key={t.id} type="button" className={track?.id === t.id ? 'toggle on' : 'toggle'}
            aria-pressed={track?.id === t.id}
            onClick={() => { setSelectedTrack(t.id); setSelectedClip(undefined); }}>
            {t.name} · {Math.round(t.volume * 100)}%{t.muted ? ' · M' : ''}{t.solo ? ' · S' : ''}
          </button>)}
      </div>
    </div>
  );
  const pointWaveform = (
    <div className="loop-waveform-box">
      <div className="row spread">
        <strong>Punto di ripartenza</strong>
        <span>{restartPoint !== undefined ? `${fmtMs(restartPoint)} · salvato` : 'Tocca un punto sulla waveform'}</span>
      </div>
      <div className="loop-waveform" role="slider" aria-label="Seleziona punto di ripartenza sulla waveform"
        aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(restartPoint ?? playhead)}
        onPointerDown={e => {
          if (recording) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const raw = Math.max(0, Math.min(duration,
            ((e.clientX - rect.left) / Math.max(1, rect.width)) * duration));
          const point = snapOn ? snapToTimeline(raw, timeline, 'beat') : raw;
          setRestartPoint(point);
          setLoop(undefined);
          setPlayhead(point); playheadRef.current = point;
          // Ripartenza singola da lì: niente loop. Solo riselezionando riparte.
          void schedule(point);
        }}>
        {effectiveBeatPeaks.map((peak, i) => {
          const t = (i / Math.max(1, effectiveBeatPeaks.length)) * duration;
          const near = restartPoint !== undefined && Math.abs(t - restartPoint) < duration / Math.max(1, effectiveBeatPeaks.length);
          return <span key={i} className={near ? 'on' : ''}
            style={{ height: `${Math.max(8, peak * 100)}%` }} />;
        })}
        {restartPoint !== undefined && <span className="loop-waveform-region" style={{
          left: `${(restartPoint / Math.max(1, duration)) * 100}%`, width: '3px',
        }} />}
      </div>
      <div className="row wrap-row">
        <button type="button" className="primary" disabled={restartPoint === undefined || recording}
          onClick={() => restartPoint !== undefined && void schedule(restartPoint)}>
          ▶ Riparti dal punto scelto
        </button>
        <button type="button" disabled={restartPoint === undefined || recording}
          onClick={() => restartPoint !== undefined && startRecording({ fromPoint: restartPoint }).catch(fail)}>
          ● Registra dal punto
        </button>
        <button type="button" disabled={restartPoint === undefined || recording}
          onClick={() => {
            if (restartPoint === undefined) return;
            const bar = timeline.bars.find(b => restartPoint >= b.start && restartPoint < b.end)
              ?? timeline.bars.find(b => b.start > restartPoint);
            const end = bar && bar.end > restartPoint + 0.1 ? bar.end : Math.min(duration, restartPoint + barSeconds(p.bpm));
            const range = { start: restartPoint, end, label: `Punch dal punto ${fmtMs(restartPoint)}` };
            setPunchRange(range);
            void startRecording({ punch: range }).catch(fail);
          }}>
          ● Punch dal punto
        </button>
      </div>
      <small>Niente loop automatico: la traccia riparte dal punto scelto una volta sola. Per ripartire, riseleziona il punto o premi Riparti. Punto salvato e ripreso riaprendo.</small>
    </div>
  );
  const toggleAbMatched = async () => {
    if (abMode !== 'scelto') {
      draftPreviewRef.current = undefined; setAbMode('scelto'); abGainRef.current = 1;
      setMixPreviewPreset(undefined); setComparePreviewId(undefined);
      abGainRef.current = 1;
      notice('Modificata: come hai scelto tu, a pari volume.');
      void schedule(playheadRef.current);
      return;
    }
    const draft = structuredClone(pRef.current);
    const original = draft.tracks.find(t => t.manual?.generatedKind === 'originale');
    if (original) {
      draft.tracks.forEach(t => { t.solo = t.id === original.id; t.muted = t.id !== original.id; });
      draft.beatVolume = 0;
    }
    draft.studio = { ...draft.studio, enabled: false, autotuneEnabled: false };
    try {
      const [chosen, raw] = await Promise.all([
        ensureStudioRender('mix', undefined, pRef.current),
        ensureStudioRender('mix', undefined, draft),
      ]);
      const chosenLufs = measureLoudness(chosen.pcm).lufs;
      const rawLufs = measureLoudness(raw.pcm).lufs;
      abGainRef.current = Number.isFinite(chosenLufs) && Number.isFinite(rawLufs)
        ? Math.min(4, Math.max(0.25, 10 ** ((chosenLufs - rawLufs) / 20))) : 1;
    } catch { abGainRef.current = 1; }
    draftPreviewRef.current = draft;
    setAbMode(original ? 'originale' : 'grezzo');
    setMixPreviewPreset(undefined); setComparePreviewId(undefined);
    notice(`${original ? 'Originale' : 'Grezza'} a pari volume con la modificata: un tocco per tornare.`);
    void schedule(playheadRef.current);
  };
  const editorPanels: [EditorPanel, string][] = [
    ['autotune', 'Auto-Tune'], ['voce', 'Voce'], ['effetti', 'Effetti'],
    ['armonie', 'Armonie'], ['mix', 'Mix/Master'],
  ];

  const studioPanel = (
    <section className={p.studio.enabled ? 'studio-plugin on editor-zeno' : 'studio-plugin editor-zeno'} aria-label="Editor ZENO">
      <div className="studio-plugin-head">
        <div>
          <p className="eyebrow">Dopo la produzione · tocca e ascolta</p>
          <h3>Editor {APP_NAME}</h3>
          <p>Ogni pannello cambia davvero ascolto ed export. Gli originali restano intoccabili.</p>
        </div>
        <button className={p.studio.enabled ? 'studio-power on' : 'studio-power'} aria-pressed={p.studio.enabled}
          onClick={() => {
            const next = !p.studio.enabled;
            change(d => { d.studio.enabled = next; });
            notice(next
              ? 'Produzione accesa: valgono le scelte qui sotto. Auto-Tune resta come lo hai scelto tu.'
              : 'Produzione spenta. Auto-Tune resta come lo hai scelto tu.');
                  }}>
          {p.studio.enabled ? '● PRODUZIONE ON' : '○ PRODUZIONE OFF'}
        </button>
      </div>
      {historyButtons}
      <button type="button" className="primary wide" disabled={recording}
        aria-pressed={abMode !== 'scelto'} onClick={() => toggleAbMatched().catch(fail)}>
        ⇄ {abMode === 'scelto' ? 'Ascolta originale' : 'Torna alla modificata'} · pari volume, un tocco
      </button>
      <div className="studio-ab" role="group" aria-label="Confronto A B">
        <button aria-pressed={abMode === 'scelto'} className={abMode === 'scelto' ? 'on' : ''} onClick={() => {
          draftPreviewRef.current = undefined; setAbMode('scelto'); abGainRef.current = 1; setMixPreviewPreset(undefined); setComparePreviewId(undefined);
          notice('Ascolti come hai scelto tu. Le impostazioni salvate non sono cambiate.');
          void schedule(playheadRef.current, loop);
        }}>A · Come ho scelto</button>
        <button aria-pressed={abMode === 'grezzo'} className={abMode === 'grezzo' ? 'on' : ''} onClick={() => {
          const draft = structuredClone(pRef.current);
          draft.studio = { ...draft.studio, enabled: false, autotuneEnabled: false };
          draftPreviewRef.current = draft; setAbMode('grezzo'); setMixPreviewPreset(undefined); setComparePreviewId(undefined);
          notice('Anteprima tutto grezzo: non cambia le tue impostazioni salvate.');
          void schedule(playheadRef.current, loop);
        }}>B · Tutto grezzo</button>
        {p.tracks.some(t => t.manual?.generatedKind === 'originale') && <button
          aria-pressed={abMode === 'originale'} className={abMode === 'originale' ? 'on' : ''}
          onClick={() => {
            const draft = structuredClone(pRef.current);
            const original = draft.tracks.find(t => t.manual?.generatedKind === 'originale');
            if (!original) return;
            draft.tracks.forEach(t => { t.solo = t.id === original.id; t.muted = t.id !== original.id; });
            draft.beatVolume = 0;
            draft.studio = { ...draft.studio, enabled: false, autotuneEnabled: false };
            draftPreviewRef.current = draft; setAbMode('originale'); setMixPreviewPreset(undefined); setComparePreviewId(undefined);
            notice('Anteprima Originale demo intatto: volume beat e solo salvati non cambiano.');
            void schedule(playheadRef.current, loop);
          }}>Originale demo</button>}
      </div>
      {abMode !== 'scelto' && <p className="hint">Stai ascoltando un’anteprima A/B. Export e salvataggio usano sempre “Come ho scelto”.</p>}
      <nav className="editor-nav" aria-label="Pannelli editor">
        {editorPanels.map(([key, label]) =>
          <button key={key} type="button" aria-pressed={editorPanel === key}
            className={editorPanel === key ? 'on' : ''} onClick={() => setEditorPanel(key)}>{label}</button>)}
      </nav>

      {editorPanel === 'autotune' && <div className="editor-panel" aria-label="Pannello Auto-Tune">
      <div className="autotune-box">
        <div className="autotune-head">
          <div><strong>Auto-Tune</strong><small>Decidi tu: acceso/spento, in quali barre e in quali tracce.</small></div>
          <button className={p.studio.autotuneEnabled ? 'studio-power on' : 'studio-power'} aria-pressed={p.studio.autotuneEnabled}
            onClick={() => {
              const next = !p.studio.autotuneEnabled;
              change(d => { d.studio.autotuneEnabled = next; });
              notice(next ? 'Auto-Tune acceso dove hai scelto tu.' : 'Auto-Tune spento ovunque. Mix & Master non cambiano.');
                      }}>{p.studio.autotuneEnabled ? '● ON' : '○ OFF'}</button>
        </div>
        <div className="autotune-scopes" role="group" aria-label="Dove applicare Auto-Tune">
          {([['tutto', 'Tutto il brano'], ['ritornello', 'Solo ritornello'], ['strofe', 'Solo strofe'], ['personalizzato', 'Personalizzato'], ['nessuna', 'Nessuna barra']] as [AutotuneScope, string][]).map(([scope, label]) =>
            <button key={scope} disabled={!p.studio.autotuneEnabled} className={p.studio.autotuneScope === scope ? 'on' : ''}
              onClick={() => change(d => {
                if (scope === 'personalizzato' && d.studio.autotuneScope !== 'personalizzato') {
                  d.studio.autotuneBars = parsed.groups.flatMap(g => g.lines.map(l => l.barNumber)
                    .filter(bar => autotuneActiveAt(d.studio, g.section, bar)));
                }
                d.studio.autotuneScope = scope;
              })}>{label}</button>)}
        </div>
        <p className="autotune-map-hint">Tocca un gruppo o una singola barra per accendere/spegnere lì l’Auto-Tune. Verde = acceso, scuro = spento.</p>
        <div className="autotune-map" aria-label="Mappa barre Auto-Tune">
          {parsed.groups.length ? parsed.groups.map(g => {
            const bars = g.lines.map(l => l.barNumber);
            const activeCount = bars.filter(bar => autotuneActiveAt(p.studio, g.section, bar)).length;
            return <div key={g.index} className="autotune-group">
              <button disabled={!p.studio.autotuneEnabled} className={activeCount === bars.length ? 'group-toggle on' : activeCount ? 'group-toggle partial' : 'group-toggle'}
                onClick={() => change(d => {
                  const current = new Set(d.studio.autotuneScope === 'personalizzato' ? d.studio.autotuneBars
                    : parsed.groups.flatMap(x => x.lines.map(l => l.barNumber).filter(bar => autotuneActiveAt(d.studio, x.section, bar))));
                  const turnOn = activeCount < bars.length;
                  bars.forEach(bar => turnOn ? current.add(bar) : current.delete(bar));
                  d.studio.autotuneScope = 'personalizzato';
                  d.studio.autotuneBars = [...current].sort((a, b) => a - b);
                })}>
                <strong>{g.section} · {g.label}</strong><small>barre {g.startBar}–{g.endBar} · attacco {fmtMs(timeline.groups[g.index]?.start ?? 0)} · {activeCount}/{bars.length} ON</small>
              </button>
              <div className="autotune-bars">
                {g.lines.map(l => {
                  const on = autotuneActiveAt(p.studio, g.section, l.barNumber);
                  return <button key={l.barNumber} disabled={!p.studio.autotuneEnabled} className={on ? 'bar-toggle on' : 'bar-toggle'}
                    aria-pressed={on} aria-label={`Auto-Tune barra ${l.barNumber} ${on ? 'acceso' : 'spento'}: ${l.text}`}
                    title={l.text}
                    onClick={() => change(d => {
                      const current = new Set(d.studio.autotuneScope === 'personalizzato' ? d.studio.autotuneBars
                        : parsed.groups.flatMap(x => x.lines.map(y => y.barNumber).filter(bar => autotuneActiveAt(d.studio, x.section, bar))));
                      if (current.has(l.barNumber)) current.delete(l.barNumber); else current.add(l.barNumber);
                      d.studio.autotuneScope = 'personalizzato';
                      d.studio.autotuneBars = [...current].sort((a, b) => a - b);
                    })}>{l.barNumber}</button>;
                })}
              </div>
            </div>;
          }) : <p className="hint">Scrivi il testo: qui apparirà la mappa delle barre.</p>}
        </div>
        <div className="autotune-tracks" aria-label="Auto-Tune per tipo traccia">
          <small>Su quali voci</small>
          <div>{TRACK_KINDS.map(kind =>
            <button key={kind} disabled={!p.studio.autotuneEnabled} aria-pressed={p.studio.autotuneTracks[kind]}
              className={p.studio.autotuneTracks[kind] ? 'on' : ''}
              onClick={() => change(d => { d.studio.autotuneTracks[kind] = !d.studio.autotuneTracks[kind]; })}>
              {kind} {p.studio.autotuneTracks[kind] ? 'ON' : 'OFF'}
            </button>)}</div>
        </div>
      </div>
        <div className="note-graph-box">
          <h4>Grafico note Auto-Tune</h4>
          <p className="hint">Seleziona una clip, analizza le note e correggile a mano nota per nota. Ascolto immediato live, salvataggio automatico.</p>
          <div className="row wrap-row">
            <button type="button" disabled={recording || !clip} onClick={() => analyzeNotes().catch(fail)}>
              Analizza note{clip ? ` · ${clip.name}` : ' (seleziona una clip)'}
            </button>
            {noteGraph && noteGraph.clipId === clip?.id && noteGraph.notes.length > 0 && <>
              <button type="button" onClick={() => editNote(-1)}>−1 semitono</button>
              <button type="button" onClick={() => editNote(1)}>+1 semitono</button>
              <button type="button" onClick={() => {
                const note = noteGraph.notes[selectedNote];
                if (!track || !note) return;
                change(d => { const t = d.tracks.find(x => x.id === track.id);
                  if (t?.manual) t.manual = { ...t.manual, noteEdits: (t.manual.noteEdits ?? []).filter(e => Math.abs(e.start - note.start) > 0.03) }; });
              }}>Reset nota</button>
            </>}
          </div>
          {noteGraph && noteGraph.clipId === clip?.id && (noteGraph.notes.length
            ? <svg className="note-graph" viewBox="0 0 100 40" role="group" aria-label="Grafico note modificabili">
                {noteGraph.notes.map((note, i) => {
                  const midis = noteGraph.notes.map(n => n.medianMidi);
                  const lo = Math.min(...midis) - 2; const hi = Math.max(...midis) + 2;
                  const dur = Math.max(0.1, clip?.duration ?? 1);
                  const edit = track?.manual?.noteEdits?.find(e => Math.abs(e.start - note.start) < 0.03);
                  const y = 38 - ((note.medianMidi + (edit?.semitones ?? 0) - lo) / Math.max(1, hi - lo)) * 36;
                  return <rect key={i} x={(note.start / dur) * 100} y={y - 1.6}
                    width={Math.max(1.2, ((note.end - note.start) / dur) * 100)} height={3.2} rx={1.2}
                    className={i === selectedNote ? 'note-on' : 'note-off'}
                    onClick={() => setSelectedNote(i)}>
                    <title>{`Nota ${i + 1} · ${fmtMs(note.start)}${edit ? ` · corretta ${edit.semitones > 0 ? '+' : ''}${edit.semitones}` : ''}`}</title>
                  </rect>;
                })}
              </svg>
            : <small>Nessuna nota intonata in questa clip.</small>)}
          {noteGraph?.notes[selectedNote] && <small>
            Nota {selectedNote + 1}/{noteGraph.notes.length} a {fmtMs(noteGraph.notes[selectedNote].start)}
            {track?.manual?.noteEdits?.find(e => Math.abs(e.start - noteGraph.notes[selectedNote].start) < 0.03)
              ? ` · corretta a mano ${track.manual.noteEdits.find(e => Math.abs(e.start - noteGraph.notes[selectedNote].start) < 0.03)!.semitones} semitoni`
              : ' · originale'}
          </small>}
        </div>
        <div className="studio-sliders">
          {studioSlider('Intensità Auto-Tune', 'Quanto porta ogni nota nella scala', 'tuneAmount')}
          {studioSlider('Velocità', 'Bassa naturale, alta effetto trap', 'tuneSpeed')}
          {manualSlider('tuneAmount', 'Auto-Tune traccia', 'Solo per la traccia selezionata')}
        </div>
      <div className="tempo-key-box">
        <h4>BPM e tonalità</h4>
        <p className="hint">Automatici dal beat e dalla voce. Se li cambi a mano, il manuale vince, si salva nel progetto e cambia subito delay a tempo e Auto-Tune in ascolto live.</p>
        <div className="row wrap-row">
          <strong>{p.bpm} BPM {p.bpmManual ? '· manuale' : '· automatico'}</strong>
          <button type="button" disabled={recording} onClick={() => {
            const now = performance.now();
            tapTimesRef.current = [...tapTimesRef.current.filter(t => now - t < 3000), now];
            const bpm = tapBpm(tapTimesRef.current);
            if (bpm) { edit(d => { d.bpm = bpm; d.bpmManual = true; }); notice(`Tap tempo: ${bpm} BPM manuale, delay aggiornato live.`); }
            else notice('Tocca a tempo ancora 2-3 volte sul beat.');
          }}>👆 Tap tempo</button>
          <button type="button" disabled={recording} onClick={() => edit(d => { d.bpm = clampBpm(d.bpm - 1); d.bpmManual = true; })}>−1</button>
          <button type="button" disabled={recording} onClick={() => edit(d => { d.bpm = clampBpm(d.bpm + 1); d.bpmManual = true; })}>+1</button>
          {p.bpmManual && <button type="button" disabled={recording} onClick={() => {
            edit(d => { d.bpm = clampBpm(beat.bpm); d.bpmManual = false; });
            notice(`BPM automatico dal beat: ${clampBpm(beat.bpm)}.`);
          }}>Torna automatico ({clampBpm(beat.bpm)})</button>}
        </div>
        <PluginControl label="BPM" hint="Slider manuale, effetto immediato su delay e punch"
          min={40} max={240} step={0.5} value={p.bpm} reset={clampBpm(beat.bpm)}
          format={v => `${v} BPM`} onStart={snap}
          onChange={v => edit(d => { d.bpm = clampBpm(v); d.bpmManual = true; })} />
        <small>Tonalità {p.studio.keyMode === 'manuale' ? 'manuale: vince su quella rilevata e si salva' : 'automatica da beat + voce'}.</small>
      </div>
      <div className="settings-grid studio-key-grid">
        <label>Tonalità
          <select value={p.studio.keyMode} onChange={e => change(d => { d.studio.keyMode = e.target.value as 'automatica' | 'manuale'; })}>
            <option value="automatica">Automatica da beat + voce</option>
            <option value="manuale">Scelgo io</option>
          </select>
        </label>
        <label>Nota
          <select disabled={p.studio.keyMode !== 'manuale'} value={p.studio.root}
            onChange={e => change(d => { d.studio.root = +e.target.value; d.key = `${NOTE_NAMES[d.studio.root]} ${d.studio.scale}`; })}>
            {NOTE_NAMES.map((n, i) => <option key={n} value={i}>{n}</option>)}
          </select>
        </label>
        <label>Scala
          <select disabled={p.studio.keyMode !== 'manuale'} value={p.studio.scale}
            onChange={e => change(d => { d.studio.scale = e.target.value as StudioScale; d.key = `${NOTE_NAMES[d.studio.root]} ${d.studio.scale}`; })}>
            <option value="minore">Minore</option>
            <option value="maggiore">Maggiore</option>
            <option value="minore-armonica">Minore armonica</option>
            <option value="minore-melodica">Minore melodica</option>
            <option value="dorica">Dorica</option>
            <option value="frigia">Frigia</option>
            <option value="lidia">Lidia</option>
            <option value="misolidia">Misolidia</option>
            <option value="locria">Locria</option>
            <option value="pentatonica-minore">Pentatonica minore</option>
            <option value="pentatonica-maggiore">Pentatonica maggiore</option>
            <option value="blues">Blues</option>
            <option value="cromatica">Cromatica</option>
          </select>
        </label>
      </div>
      </div>}

      {editorPanel === 'voce' && <div className="editor-panel" aria-label="Pannello Voce">
        <div className="editor-toggles">
          {productionToggle('clean', 'Pulisci la voce', 'Rumore, respiri forti e sibilanti dure')}
          {productionToggle('voiceEffects', 'Effetti voce', 'Presenza, corpo e compressione')}
          {productionToggle('adlibEnhance', 'Valorizza adlib', 'Adlib già presenti, più chiari e larghi')}
        </div>
        <h4>Cambio voce · formante</h4>
        <div className="preset-grid editor-presets" role="group" aria-label="Cambio voce">
          {([['Naturale', .5, .5, 0], ['Profonda', .44, .34, 0], ['Mostro', .36, .2, .15],
            ['Ragazzino', .58, .72, 0], ['Alieno', .62, .8, .35], ['Robot', .5, .5, .85]] as [string, number, number, number][]).map(([label, pitch, formant, vocoder]) =>
            <button key={label} type="button" disabled={recording}
              onClick={() => edit(d => {
                d.studio.enabled = true;
                const t = d.tracks.find(x => x.id === track?.id); if (!t) return;
                t.manual = { ...t.manual, fx: { ...normalizePluginFx(t.manual?.fx), pitch, formant, vocoder }, fxPreset: 'personalizzato' };
              })}><strong>{label}</strong><small>Pitch + formante, ascolto immediato</small></button>)}
        </div>
        <div className="studio-sliders">
          {fxSlider('formant', 'Formante', 'Centro naturale, giù grossa, su piccola', .5)}
          {fxSlider('pitch', 'Pitch voce', 'Centro originale, ±12 semitoni', .5)}
          {fxSlider('vocoder', 'Vocoder / voce robot', 'Carrier modulato dalla tua voce', 0)}
          {fxSlider('presence', 'Presenza professionale', 'Voce davanti, de-esser di guardia anti-sibilanti', .5)}
          {fxSlider('air', 'Aria professionale', 'Brillo alto senza sibilanti dure', .5)}
          {fxSlider('satPro', 'Saturazione professionale', 'Calore compensato, niente salto volume', 0)}
          {fxSlider('cleanNoise', 'Pulizia rumori', 'Espansore professionale nei vuoti', 0)}
          {fxSlider('cleanBreath', 'Pulizia respiri', 'Respiri attenuati tra le frasi', 0)}
          {fxSlider('cleanSibilant', 'Pulizia sibilanti', 'De-esser extra sulle S dure', 0)}
          {manualSlider('clean', 'Pulizia', 'Solo per la traccia selezionata')}
          {manualSlider('presence', 'Presenza / EQ', 'Solo per la traccia selezionata')}
          {manualSlider('compression', 'Compressione', 'Solo per la traccia selezionata')}
        </div>
      </div>}

      {editorPanel === 'effetti' && <div className="editor-panel" aria-label="Pannello Effetti">
        <div className="editor-toggles">
          {productionToggle('voiceEffects', 'Effetti voce', 'Presenza, corpo e compressione')}
          {productionToggle('adlibEnhance', 'Valorizza adlib', 'Adlib già presenti, più chiari e larghi')}
          {productionToggle('delay', 'Delay a tempo', 'Eco agganciata ai BPM')}
          {productionToggle('reverb', 'Riverbero', 'Spazio intorno alla voce')}
        </div>
        <h4>I miei preset</h4>
        <p className="hint">Salva Auto-Tune + plugin + effetti con un nome, nel progetto e sul telefono. Caricarlo lo applica subito mentre ascolti live.</p>
        <div className="row wrap-row">
          <input className="grow" aria-label="Nome preset mio" placeholder="Nome preset, es. Trap mia"
            value={presetName} onChange={e => setPresetName(e.target.value)} />
          <button type="button" className="primary" disabled={recording} onClick={saveMyPreset}>Salva preset</button>
        </div>
        {myPresets.length ? <div className="preset-grid editor-presets" role="group" aria-label="Preset miei salvati">
          {myPresets.map(preset => <div key={preset.id} className="row wrap-row">
            <button type="button" className="grow" disabled={recording} onClick={() => loadMyPreset(preset.id)}>
              <strong>{preset.name}</strong><small>Carica su {track?.name} e ascolta live</small>
            </button>
            <button type="button" className="danger-ghost" disabled={recording}
              aria-label={`Elimina preset ${preset.name}`} onClick={() => deleteMyPreset(preset.id)}>Elimina</button>
          </div>)}
        </div> : <small>Nessun preset tuo: regola Auto-Tune e plugin, scrivi un nome e salva.</small>}
        <h4>Preset pronti professionali</h4>
        <div className="preset-grid editor-presets" role="group" aria-label="Preset generi professionali">
          {(Object.keys(GENRE_PRESETS) as GenrePreset[]).map(genre =>
            <button key={genre} type="button" disabled={recording}
              onClick={() => applyGenrePreset(genre)}>
              <strong>{GENRE_PRESETS[genre].label}</strong><small>{GENRE_PRESETS[genre].hint} · ascolto immediato</small>
            </button>)}
        </div>
        <h4>Plugin · {track?.name} <small>{track ? trackOriginLabel(track) : ''}</small></h4>
        <p className="hint">Preset semplici o controlli a mano, solo per questa traccia. Default sicuri: voce secca davanti, effetti creativi paralleli e solo nei vuoti. Ascolto live ed export usano lo stesso render.</p>
        <div className="preset-grid editor-presets" role="group" aria-label="Preset plugin">
          {(Object.keys(PLUGIN_PRESETS) as PluginPreset[]).map(preset =>
            <button key={preset} type="button" disabled={recording || track?.manual?.generatedKind === 'originale'}
              aria-pressed={track?.manual?.fxPreset === preset}
              className={track?.manual?.fxPreset === preset ? 'on' : ''}
              onClick={() => applyPluginPreset(preset)}>
              <strong>{PLUGIN_PRESETS[preset].label}</strong><small>{PLUGIN_PRESETS[preset].hint}</small>
            </button>)}
        </div>
        <div className="studio-sliders">
          {fxSlider('throw', 'Throw delay/reverb', 'Solo nei vuoti, mai sopra le parole', .5)}
          <div className="row wrap-row" role="group" aria-label="Tipo delay a tempo BPM">
            <strong>Delay BPM</strong>
            {['Ottavo puntato', 'Quarto', 'Ottavo', 'Sedicesimo', 'Slapback', 'Ping-pong lungo'].map((label, i) =>
              <button key={label} type="button"
                className={Math.round(normalizePluginFx(track?.manual?.fx).delayType * 5) === i ? 'toggle on' : 'toggle'}
                aria-pressed={Math.round(normalizePluginFx(track?.manual?.fx).delayType * 5) === i}
                onClick={() => edit(d => { d.studio.enabled = true;
                  const t = d.tracks.find(x => x.id === track?.id); if (!t) return;
                  t.manual = { ...t.manual, fx: { ...normalizePluginFx(t.manual?.fx), delayType: i / 5 }, fxPreset: 'personalizzato' }; })}>
                {label}</button>)}
          </div>
          <div className="row wrap-row" role="group" aria-label="Tipo riverbero professionale">
            <strong>Riverbero</strong>
            {['Stanza', 'Plate', 'Hall', 'Cattedrale', 'Spring'].map((label, i) =>
              <button key={label} type="button"
                className={Math.round(normalizePluginFx(track?.manual?.fx).reverbType * 4) === i ? 'toggle on' : 'toggle'}
                aria-pressed={Math.round(normalizePluginFx(track?.manual?.fx).reverbType * 4) === i}
                onClick={() => edit(d => { d.studio.enabled = true;
                  const t = d.tracks.find(x => x.id === track?.id); if (!t) return;
                  t.manual = { ...t.manual, fx: { ...normalizePluginFx(t.manual?.fx), reverbType: i / 4 }, fxPreset: 'personalizzato' }; })}>
                {label}</button>)}
          </div>
          {fxSlider('width', 'Larghezza stereo mono-safe', 'Centro naturale, mono compatibile', .5)}
          {fxSlider('backverb', 'Backverb', 'Salita rovescia prima dell’attacco', 0)}
          {fxSlider('stutter', 'Stutter', 'Ripetizioni a tempo solo nei vuoti', 0)}
          {fxSlider('doubler', 'Doubler', 'Doppia stretta incrociata L/R', .5)}
          {fxSlider('chorus', 'Chorus', 'Modulazione larga sotto la secca', 0)}
          {fxSlider('distortion', 'Distorsione / saturazione', 'Grinta con volume compensato', 0)}
          {fxSlider('radio', 'Radio / telefono', 'Banda stretta mono, per intro e sporche', 0)}
          {fxSlider('octave', 'Ottava sotto', 'Layer -12 sotto la voce, con tetto', 0)}
          {fxSlider('formant', 'Formante', 'Centro naturale, giù grossa, su piccola', .5)}
          {fxSlider('pitch', 'Pitch', 'Centro originale, ±12 semitoni', .5)}
          {fxSlider('eq', 'EQ', 'Presenza, aria e fango insieme', .5)}
          {fxSlider('compressor', 'Compressore', 'Centro professionale, senza pumping', .5)}
          {fxSlider('deesser', 'De-esser', 'Solo sibilanti dure', .5)}
          {fxSlider('gate', 'Gate', 'Rumore tra le frasi, senza tagliare code', .5)}
          {fxSlider('width', 'Larghezza', 'Centro naturale, mono compatibile', .5)}
          {fxSlider('vocoder', 'Vocoder / voce robot', 'Carrier modulato dalla tua voce', 0)}
          {fxSlider('flanger', 'Flanger', 'Delay cortissimo modulato', 0)}
          {fxSlider('phaser', 'Phaser', 'Fasi che si muovono sotto la secca', 0)}
          {fxSlider('tremolo', 'Tremolo', 'Volume che pulsa a tempo', 0)}
          {fxSlider('reverse', 'Reverse', 'Clip rovescia miscelata', 0)}
          {fxSlider('halfSpeed', 'Mezza velocità', 'Articolazione lenta, pitch giù', 0)}
          {fxSlider('cleanNoise', 'Pulizia rumori', 'Espansore professionale nei vuoti', 0)}
          {fxSlider('cleanBreath', 'Pulizia respiri', 'Respiri attenuati tra le frasi', 0)}
          {fxSlider('cleanSibilant', 'Pulizia sibilanti', 'De-esser extra sulle S dure', 0)}
          {fxSlider('eqLow', 'EQ bassi 90 Hz', 'Centro neutro, ±12 dB touch', .5)}
          {fxSlider('eqLowMid', 'EQ medio-bassi 300 Hz', 'Centro neutro, ±12 dB touch', .5)}
          {fxSlider('eqMid', 'EQ medi 1 kHz', 'Centro neutro, ±12 dB touch', .5)}
          {fxSlider('eqHighMid', 'EQ presenza 3,5 kHz', 'Centro neutro, ±12 dB touch', .5)}
          {fxSlider('eqHigh', 'EQ aria 9 kHz', 'Centro neutro, ±12 dB touch', .5)}
          {fxSlider('compThreshold', 'Compressore soglia', 'Centro professionale', .5)}
          {fxSlider('compRatio', 'Compressore ratio', 'Centro professionale', .5)}
          {fxSlider('compAttack', 'Compressore attacco', 'Centro professionale', .5)}
          {fxSlider('compRelease', 'Compressore rilascio', 'Centro professionale', .5)}
          {manualSlider('saturation', 'Saturazione base', 'Solo per la traccia selezionata')}
          {studioSlider('Spazio', 'Delay e riverbero insieme', 'space')}
        </div>
      </div>}

      {editorPanel === 'armonie' && <div className="editor-panel" aria-label="Pannello Armonie">
        <div className="editor-toggles">
          {productionToggle('doubles', 'Crea doppia voce', 'Due copie della tua voce a sinistra e destra')}
        </div>
        <div className="studio-sliders">
          {productionSlider('doublesAmount', 'Quantità doppie', 'Quanto si sentono', .65)}
          {productionSlider('doublesWidth', 'Larghezza doppie', 'Quanto sono aperte L/R', .75)}
          {manualSlider('width', 'Larghezza traccia', 'Solo per la traccia selezionata')}
        </div>
        {regenerateButton('doppie', 'doppie')}
        <h4>Armonizzatore completo</h4>
        <p className="hint">Voci parallele in intervallo con pan ai lati, sotto la secca. Ascolto immediato.</p>
        <div className="studio-sliders">
          {fxSlider('harmThird', 'Armonia terza sopra', 'Pan sinistra', 0)}
          {fxSlider('harmFifth', 'Armonia quinta sopra', 'Pan destra', 0)}
          {fxSlider('harmOctaveUp', 'Armonia ottava sopra', 'Brillo sopra la voce', 0)}
          {fxSlider('harmBelow', 'Armonia quarta sotto', 'Corpo sotto la voce', 0)}
          {fxSlider('octave', 'Ottava sotto', 'Sub armonia', 0)}
        </div>
      </div>}

      {editorPanel === 'armonie' && <div className="editor-panel" aria-label="Pannello Sporche">
        <div className="editor-toggles">
          {productionToggle('sporche', 'Crea le sporche', 'Dai finali reali della tua voce')}
        </div>
        <div className="segmented" role="group" aria-label="Quantità sporche">
          {(['poche', 'normali', 'tante'] as SporcheAmount[]).map(amount =>
            <button key={amount} type="button" disabled={recording}
              aria-pressed={p.studio.production.sporcheAmount === amount}
              className={p.studio.production.sporcheAmount === amount ? 'on' : ''}
              onClick={() => applyProduction({ ...p.studio.production, sporche: true, sporcheAmount: amount, preset: 'personalizzato' })}>
              {amount[0].toUpperCase() + amount.slice(1)}
            </button>)}
        </div>
        {regenerateButton('sporche', 'sporche')}
      </div>}

      {editorPanel === 'armonie' && <div className="editor-panel" aria-label="Pannello Armonie">
        <div className="editor-toggles">
          {productionToggle('harmonies', 'Crea armonie / cori', 'Voci in tonalità sopra la tua')}
        </div>
        <div className="studio-sliders">
          {productionSlider('harmoniesAmount', 'Quantità armonie', 'Quanto si sentono', .45)}
          {manualSlider('width', 'Larghezza traccia', 'Solo per la traccia selezionata')}
        </div>
        {regenerateButton('armonie', 'armonie')}
      </div>}

      {editorPanel === 'effetti' && <div className="editor-panel" aria-label="Pannello Delay">
        <div className="editor-toggles">
          {productionToggle('delay', 'Delay a tempo', 'Eco musicale agganciata ai BPM del beat')}
        </div>
        <div className="studio-sliders">
          {studioSlider('Spazio', 'Delay e riverbero insieme', 'space')}
          {manualSlider('delay', 'Delay traccia', 'Solo per la traccia selezionata')}
        </div>
      </div>}

      {editorPanel === 'effetti' && <div className="editor-panel" aria-label="Pannello Riverbero">
        <div className="editor-toggles">
          {productionToggle('reverb', 'Riverbero', 'Spazio intorno alla voce, senza coprirla')}
        </div>
        <div className="studio-sliders">
          {studioSlider('Spazio', 'Delay e riverbero insieme', 'space')}
          {manualSlider('reverb', 'Riverbero traccia', 'Solo per la traccia selezionata')}
        </div>
      </div>}

      {editorPanel === 'mix' && <div className="editor-panel" aria-label="Pannello Mix Master">
        {bigVolumes}
        <div className="editor-toggles">
          {productionToggle('mix', 'Mix professionale', 'Volumi, panoramica e larghezza insieme')}
          {productionToggle('balanceDucking', 'Bilancia voce e beat', 'La voce resta davanti al beat')}
        </div>
        <div className="studio-sliders">
          {studioSlider('Mix & Master', 'Pulizia, presenza, compressione e loudness', 'mixMaster')}
          <PluginControl label="Volume beat" hint="Solo il beat" min={0} max={1.2} step={.01}
            value={p.beatVolume} reset={.9} onStart={snap}
            onChange={v => edit(d => { d.beatVolume = v; })} />
          <PluginControl label="Pan beat" hint="Sinistra, centro o destra" min={-1} max={1} step={.01}
            value={p.beatPan} reset={0} onStart={snap}
            format={v => v === 0 ? 'centro' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`}
            onChange={v => edit(d => { d.beatPan = v; })} />
        </div>
        <h4>Tracce</h4>
        <div className="editor-tracks">
          {p.tracks.filter(tr => tr.clips.length || tr.id === track?.id).map(tr =>
            <div key={tr.id} className={track?.id === tr.id ? 'editor-track on' : 'editor-track'}>
              <div className="row spread">
                <button type="button" className="editor-track-name" onClick={() => { setSelectedTrack(tr.id); setSelectedClip(undefined); }}>
                  <strong>{tr.name}</strong><small>{tr.kind}</small>
                </button>
                <span className="row tight">
                  <button type="button" className={tr.muted ? 'toggle on' : 'toggle'} aria-pressed={tr.muted}
                    onClick={() => updateTrack(tr.id, t => { t.muted = !t.muted; }, true)}>Mute</button>
                  <button type="button" className={tr.solo ? 'toggle on' : 'toggle'} aria-pressed={tr.solo}
                    onClick={() => updateTrack(tr.id, t => { t.solo = !t.solo; }, true)}>Solo</button>
                </span>
              </div>
              <div className="studio-sliders">
                <PluginControl label={`Volume · ${tr.name}`} min={0} max={1.5} step={.01}
                  value={tr.volume} reset={.9} onStart={snap}
                  onChange={v => updateTrack(tr.id, t => { t.volume = v; })} />
                <PluginControl label={`Pan · ${tr.name}`} min={-1} max={1} step={.01}
                  value={tr.pan} reset={0} onStart={snap}
                  format={v => v === 0 ? 'centro' : v < 0 ? `L ${Math.round(-v * 100)}` : `R ${Math.round(v * 100)}`}
                  onChange={v => updateTrack(tr.id, t => { t.pan = v; })} />
              </div>
            </div>)}
          {!p.tracks.some(tr => tr.clips.length) && <p className="hint">Registra o importa una voce: qui regoli volume, pan, mute e solo di ogni traccia.</p>}
        </div>
      </div>}

      {editorPanel === 'mix' && <div className="editor-panel" aria-label="Pannello Mix Master">
        <div className="editor-toggles">
          {productionToggle('master', 'Master professionale', 'Volume finale pronto, senza distorsione')}
          {productionToggle('finalCheck', 'Controllo finale', 'Volume, picchi e clipping prima di esportare')}
        </div>
        <div className="studio-sliders">
          {studioSlider('Mix & Master', 'Pulizia, presenza, compressione e loudness', 'mixMaster')}
          <PluginControl label="Master spinta loudness" hint="Centro professionale, anti-drop: mai pumping per inseguire i LUFS"
            value={p.studio.masterDrive} reset={.5} onStart={snap}
            onChange={v => edit(d => { d.studio.masterDrive = v; d.studio.enabled = true; })} />
          <PluginControl label="Master tetto limiter" hint="Centro -1 dBTP circa, ascolto immediato"
            value={p.studio.masterCeiling} reset={.5} onStart={snap}
            format={v => `${(-1.35 + (v - .5) * 1.6).toFixed(1)} dB`}
            onChange={v => edit(d => { d.studio.masterCeiling = v; d.studio.enabled = true; })} />
        </div>
      <div className="studio-metrics" aria-live="polite">
        {studioInfo ? <>
          <span><small>Tonalità</small><strong>{studioInfo.analysis.key.label}</strong><em>dal beat e dalla voce</em></span>
          <span><small>Note corrette</small><strong>{studioInfo.analysis.correctedNotes}/{studioInfo.analysis.notes}</strong><em>mediana {Math.round(studioInfo.analysis.medianCorrectionCents)} cent</em></span>
          <span><small>Master</small><strong>{studioInfo.lufs.toFixed(1)} LUFS</strong><em>picco {studioInfo.truePeakDb.toFixed(1)} dBTP</em></span>
        </> : <p>Premi “Analizza e prepara” oppure Play: rilevo tonalità e note, poi preparo lo stesso render per ascolto ed export.</p>}
      </div>
      {renderProgress && <div className="render-progress" role="status">
        <div><span style={{ width: `${Math.round(renderProgress.ratio * 100)}%` }} /></div>
        <small>{renderProgress.phase} · {Math.round(renderProgress.ratio * 100)}%</small>
        <button onClick={cancelStudioRender}>Annulla</button>
      </div>}
        <div className="row">
          <button className="primary" disabled={recording || !!renderProgress}
            onClick={() => ensureStudioRender('mix').then(() => notice('Pronto: ascolto ed export useranno questo render.')).catch(e => { if ((e as Error)?.name !== 'AbortError') fail(e); })}>
            Analizza e prepara
          </button>
          <button disabled={recording} onClick={() => { if (!confirm('Riportare le impostazioni consigliate? Puoi annullare.')) return; change(d => { d.studio = defaultStudioSettings(); }); notice('Impostazioni consigliate ripristinate.'); }}>
            Reset automatico
          </button>
        </div>
        <h4>Export</h4>
        <label>Nome traccia per il download
          <input aria-label="Nome traccia download" placeholder={p.title} value={exportName}
            onChange={e => setExportName(e.target.value)} />
          <small>Usato per WAV e MP3, salvato. Vuoto = titolo progetto.</small>
        </label>
        <div className="row">
          <button className="primary" disabled={recording} onClick={() => exportAudio('mix-wav').catch(fail)}>Mix WAV</button>
          <button disabled={recording} onClick={() => exportAudio('mix-mp3').catch(fail)}>Mix MP3</button>
          <button disabled={recording} onClick={() => exportAudio('voices-wav').catch(fail)}>Sole voci WAV</button>
          <button disabled={recording} onClick={() => exportAudio('voices-mp3').catch(fail)}>Sole voci MP3</button>
          <button disabled={recording} onClick={() => exportAudio('stems').catch(fail)}>Stem per traccia</button>
        </div>
      </div>}
      <small className="studio-note">Ascolto live: premi Play e modifica plugin e Auto-Tune mentre suona, senza fermare il play. Le modifiche si salvano da sole; export con le stesse scelte.</small>
    </section>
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

  return <div className="studio">
    <header className="studio-head">
      <button className="icon-btn" onClick={() => { void (async()=>{
        if (recording && !confirm('Stai registrando. Fermare la take, salvarla e tornare ai progetti?')) return;
        if (recording) { stopRecording(); await new Promise(r => setTimeout(r, 700)); }
        stopTransport(); stopMic();
        if (await flushSave()) back();
        else notice('Salvataggio non riuscito: resto nel progetto per non perdere modifiche.');
      })(); }} aria-label="Torna ai progetti">←</button>
      <div className="min0 project-head-meta">
        <input className="project-title" aria-label="Titolo progetto" value={p.title} onFocus={snap}
          onChange={e => edit(d => { d.title = e.target.value; })} />
        <small className="project-beat-line">{beat.name}</small>
        <small>{p.bpm} BPM{p.key ? ` · ${p.key}` : ''}</small>
      </div>
      <span className={`save-pill ${saveState === 'Salvato' ? 'ok' : saveState === 'Non salvato' ? 'bad' : ''}`} role="status">{saveState}</span>
      <button className="icon-btn" onClick={undo} disabled={!past.length || recording} aria-label="Annulla">↩</button>
      <button className="icon-btn" onClick={redo} disabled={!future.length || recording} aria-label="Ripeti">↪</button>
    </header>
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
      <div className="screen-title"><div><p className="eyebrow">Registra ora</p><h2>Registra</h2></div>
        <span className="raw-pill">{p.studio.autotuneEnabled ? 'AUTO-TUNE: DECIDI TU DOVE' : 'AUTO-TUNE OFF'}</span></div>
      <p className="headphone">🎧 Usa le cuffie: così il beat non rientra nella voce. Registri l’originale intoccabile; Tu decidi dove applicare l’Auto-Tune; mix e master automatici sono separati.</p>
      <div className="record-panel">
        <div className="meter" role="meter" aria-label="Livello microfono" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(micLevel * 100)}><span style={{ width: `${micLevel * 100}%` }} className={clipping ? 'over' : ''} /></div>
        <span className="sr-only" aria-live="polite">{count ? `Conto alla rovescia ${count}` : recording ? 'Registrazione in corso' : ''}</span>
        <small>{clipping ? '⚠ Picco troppo alto: allontanati dal microfono o abbassa il volume di registrazione del telefono.' : 'Livello microfono reale · nessun effetto correttivo'}</small>
        <div className="row wrap-row" role="group" aria-label="Tracce registrabili">
          {([['Voce principale', 'Voce principale'], ['Doppia', 'Doppia registrata'], ['Sporche', 'Sporche registrate'], ['Adlib', 'Adlib registrati'], ['Cori', 'Armonie registrate']] as [TrackKind, string][]).map(([kind, label]) =>
            <button key={kind} type="button" disabled={recording}
              className={track?.kind === kind && isRecordedTrack(track) ? 'toggle on' : 'toggle'}
              aria-pressed={track?.kind === kind && isRecordedTrack(track)}
              onClick={() => selectRecordedTrack(kind, label)}>● {label}</button>)}
        </div>
        <small>Doppie, sporche e armonie registrate da te sono tracce separate sopra beat e voce, con volume, pan, mute, solo, plugin e Auto-Tune propri e punch-in. Quelle create da ZENO restano distinte in Editor.</small>
        {track?.kind === 'Cori' && isRecordedTrack(track) && <div className="row wrap-row" role="group" aria-label="Pan armonie">
          <strong>Armonie · pan</strong>
          {([['Sinistra', -0.7], ['Centro', 0], ['Destra', 0.7]] as [string, number][]).map(([label, pan]) =>
            <button key={label} type="button" disabled={recording}
              className={Math.abs(track.pan - pan) < 0.05 ? 'toggle on' : 'toggle'}
              aria-pressed={Math.abs(track.pan - pan) < 0.05}
              onClick={() => change(d => { const t = d.tracks.find(x => x.id === track.id); if (t) t.pan = pan; })}>{label}</button>)}
          <button type="button" disabled={recording || p.tracks.length >= 23} onClick={() => {
            const left = makeTrack('Armonie registrate L', 'Cori', p.tracks.length); left.pan = -0.7; left.volume = 0.75;
            const right = makeTrack('Armonie registrate R', 'Cori', p.tracks.length + 1); right.pan = 0.7; right.volume = 0.75;
            change(d => { d.tracks.push(left, right); });
            setSelectedTrack(left.id); setSelectedClip(undefined);
            notice('Coppia armonie L/R creata: registra prima a sinistra, poi seleziona la R. Plugin e Auto-Tune propri per lato.');
          }}>+ Coppia L/R</button>
        </div>}
        <label className="record-track">Registri su
          <select value={track?.id} disabled={recording} onChange={e => { setSelectedTrack(e.target.value); setSelectedClip(undefined); }}>
            {p.tracks.map(t => <option key={t.id} value={t.id}>{t.name} · {t.kind} · {trackOriginLabel(t)}</option>)}
          </select></label>
        <div className="record-actions">
          <button className={recording ? 'record-btn on' : 'record-btn'} onClick={() => recording ? stopRecording() : startRecording().catch(fail)}>
            {count ? count : recording ? '■ Stop' : '● Registra'}
          </button>
          <label className="check"><input type="checkbox" checked={countdown} onChange={e => setCountdown(e.target.checked)} /> Conta 4 battiti prima di registrare/punch (salvato)</label>
          <label className="check"><input type="checkbox" checked={monitor} onChange={e => { setMonitor(e.target.checked); if (e.target.checked) ensureMic().catch(fail); }} /> Ascolta la mia voce</label>
        </div>
        {monitor && <small>Monitoraggio grezzo: se senti eco, ritardo o fischi, spegnilo subito e usa le cuffie.</small>}
        {historyButtons}
        {bigVolumes}
        <div className="lyrics-live" aria-label="Testo blocco note sempre visibile">
          <small>Testo sempre visibile · scorri a mano quando vuoi · {track?.name} · {track ? trackOriginLabel(track) : ''}</small>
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
        <div className="row">
          <button onClick={() => ensureMic().then(() => notice('Microfono pronto. Parla e guarda il livello.')).catch(fail)}>Prova microfono</button>
          <button onClick={() => { stopMic(); notice('Microfono chiuso.'); }}>Chiudi microfono</button>
          <label className="upload-btn">Importa voce/audio<input type="file" accept="audio/*,.flac,.m4a" onChange={e => { const f = e.target.files?.[0]; if (f) importAudio(f).catch(fail); e.target.value = ''; }} /></label>
        </div>
        {pointWaveform}
        <div className="punch-row">
          <strong>Punch-in scelto · {track?.name}</strong>
          <div className="row wrap-row" role="group" aria-label="Parte da rifare">
            {parsed.groups.map(g =>
              <button key={g.index} type="button" disabled={recording}
                className={punchLabel.startsWith(g.section) && punchIn !== undefined ? 'toggle on' : 'toggle'}
                onClick={() => setPunchRange(punchRangeForGroup(timeline, g.index))}>
                {g.section} · barre {g.startBar}–{g.endBar}</button>)}
          </div>
          <label>Singola barra
            <select aria-label="Barra punch" disabled={recording || !timeline.bars.length} defaultValue=""
              onChange={e => { if (e.target.value) setPunchRange(punchRangeForBar(timeline, Number(e.target.value))); e.target.value = ''; }}>
              <option value="">Scegli barra…</option>
              {timeline.bars.map(b => <option key={b.bar} value={b.bar}>Barra {b.bar} · {b.section} · {fmtMs(b.start)}</option>)}
            </select></label>
          <button onClick={() => { setPunchIn(snapOn ? snapToTimeline(playhead, timeline, 'beat') : playhead); setPunchLabel('Punch manuale'); }}>In {punchIn !== undefined ? fmtMs(punchIn) : ''}</button>
          <button onClick={() => { setPunchOut(snapOn ? snapToTimeline(playhead, timeline, 'beat') : playhead); setPunchLabel('Punch manuale'); }}>Out {punchOut !== undefined ? fmtMs(punchOut) : ''}</button>
          <button disabled={punchIn === undefined && punchOut === undefined} onClick={() => { setPunchIn(undefined); setPunchOut(undefined); setPunchLabel(''); }}>Azzera punch</button>
          <small>{punchIn !== undefined && punchOut !== undefined && punchOut > punchIn
            ? `${punchLabel || 'Punch'} ${fmtMs(punchIn)}–${fmtMs(punchOut)} su ${track?.name}: ${countdown ? 'conta 4 battiti, ' : ''}una barra di pre-ascolto, registri solo lì, crossfade pulito e ascolto immediato. Funziona anche su doppie e sporche registrate.`
            : 'Scegli una parte o una barra: registri solo quella, sopra beat e voce.'}</small>
          {lastPunch && <div className="row wrap-row">
            <button onClick={() => void schedule(Math.max(0, lastPunch.start - barSeconds(p.bpm)))}>▶ Riascolta punch</button>
            <button onClick={restoreLastPunch}>↩ Ripristina originale</button>
            <button onClick={undo} disabled={!past.length}>Annulla</button>
          </div>}
        </div>
        <label className="range-row">Correzione ritardo voce {latencyMs} ms
          <input type="range" min="-500" max="500" step="5" value={latencyMs} onChange={e => setLatencyMs(+e.target.value)} />
          <small>Se la take risulta sempre in ritardo, aumenta il valore; se è in anticipo, diminuiscilo. Salvato su questo dispositivo.</small>
        </label>
      </div>

    </section>}

    {tab === 'editor' && <section className="screen editor-screen">
      <div className="screen-title"><div><p className="eyebrow">Editor · plugin</p><h2>Editor e plugin</h2></div></div>
      {takeComparePanel}
      {studioPanel}
      {pointWaveform}
      <div className="timeline-head">
        <strong>{p.tracks.length} tracce</strong><button className="chip" onClick={() => setShowAllTracks(v=>!v)}>{showAllTracks?'Nascondi vuote':'Mostra tutte'}</button>
        <label>Zoom<input type="range" min="6" max="60" step="1" value={zoom} onChange={e => setZoom(+e.target.value)} /></label>
        <label className="check"><input type="checkbox" checked={snapOn} onChange={e => setSnapOn(e.target.checked)} /> Snap battito</label>
        <button disabled={p.tracks.length >= 24 || recording} onClick={() => {
          const t = makeTrack(`Altra voce ${p.tracks.length + 1}`, 'Altra voce', p.tracks.length);
          change(d => { d.tracks.push(t); }); setSelectedTrack(t.id);
        }}>+ Traccia</button>
      </div>
      <div className="timeline" role="region" aria-label="Timeline multitraccia">
        <div className="timeline-inner" style={{ width: Math.max(360, duration * zoom + 150) }}>
          <div className="playhead-line" style={{ left: `calc(var(--head) + ${playhead * zoom}px)` }} />
          {punchIn !== undefined && punchOut !== undefined && punchOut > punchIn && <div className="punch-region" style={{ left: `calc(var(--head) + ${punchIn * zoom}px)`, width: (punchOut - punchIn) * zoom }} />}
          {loop && <div className="loop-region" style={{ left: `calc(var(--head) + ${loop.start * zoom}px)`, width: (loop.end - loop.start) * zoom }} />}
          {timeline.groups.map(tg => <span key={`attack-${tg.group.index}`} className="timeline-attack"
            style={{ left: `calc(var(--head) + ${tg.start * zoom}px)` }} title={`${tg.group.section} ${fmtMs(tg.start)}`}>
            <small>{tg.group.section}</small>
          </span>)}
          {p.tracks.filter(tr=>showAllTracks||tr.clips.length||tr.id===selectedTrack||tr.kind==='Voce principale').map(tr => <div key={tr.id} className={track?.id === tr.id ? 'track-row on' : 'track-row'}>
            <button className="track-head" style={{ borderLeftColor: tr.color }} onClick={() => { setSelectedTrack(tr.id); setSelectedClip(undefined); }}>
              <strong>{tr.name}</strong><small>{tr.kind} · {trackOriginLabel(tr)} · {tr.clips.filter(c => c.active !== false).length} clip{tr.muted ? ' · M' : ''}{tr.solo ? ' · S' : ''}</small>
            </button>
            <div className="lane" onClick={e => {
              const r = e.currentTarget.getBoundingClientRect();
              seek((e.clientX - r.left) / zoom);
            }}>
              {tr.clips.map(c => {
                const src = sources.find(s => s.id === c.sourceId);
                return <button key={c.id} className={`${selectedClip === c.id ? 'clip on' : 'clip'}${c.active === false ? ' inactive' : ''}`}
                  style={{ left: c.start * zoom, width: Math.max(44, c.duration * zoom), background: tr.color }}
                  onClick={e => { e.stopPropagation(); setSelectedTrack(tr.id); setSelectedClip(c.id); }}
                  onPointerDown={e => {
                    const startX = e.clientX; const original = c.start; snap();
                    const move = (ev: PointerEvent) => {
                      let next = Math.max(0, original + (ev.clientX - startX) / zoom);
                      if (snapOn) next = snapToTimeline(next, timeline, 'beat');
                      edit(d => { const cc = d.tracks.find(t => t.id === tr.id)?.clips.find(x => x.id === c.id); if (cc) { const delta = next - cc.start; cc.start = next; cc.alignment = shiftAlignment(cc.alignment, delta); } });
                    };
                    const up = () => {
                      removeEventListener('pointermove', move);
                      removeEventListener('pointerup', up);
                      removeEventListener('pointercancel', up);
                    };
                    addEventListener('pointermove', move);
                    addEventListener('pointerup', up);
                    addEventListener('pointercancel', up);
                  }}>
                  <span>{c.name}</span>
                  {src && (() => { const a = Math.floor((c.sourceStart / src.duration) * src.peaks.length); const b = Math.max(a + 1, Math.ceil(((c.sourceStart + c.duration) / src.duration) * src.peaks.length)); const slice = src.peaks.slice(a, b);
                    return <svg viewBox={`0 0 ${slice.length} 28`} preserveAspectRatio="none" aria-hidden="true">{slice.map((v, i) => <rect key={i} x={i} y={14 - v * 13} width=".8" height={Math.max(1, v * 26)} />)}</svg>; })()}
                </button>;
              })}
            </div>
          </div>)}
        </div>
      </div>

      {track && <div className="track-editor">
        <div className="settings-grid">
          <label>Nome traccia<input value={track.name} onFocus={snap} onChange={e => updateTrack(track.id, t => { t.name = e.target.value; })} /></label>
          <label>Tipo<select value={track.kind} onChange={e => updateTrack(track.id, t => { t.kind = e.target.value as TrackKind; }, true)}>
            {TRACK_KINDS.map(k => <option key={k}>{k}</option>)}</select></label>
          <label>Volume {Math.round(track.volume * 100)}%<input type="range" min="0" max="1.5" step="0.01" value={track.volume} onChange={e => updateTrack(track.id, t => { t.volume = +e.target.value; })} /></label>
          <label>Pan {track.pan === 0 ? 'centro' : track.pan < 0 ? `L ${Math.round(-track.pan * 100)}` : `R ${Math.round(track.pan * 100)}`}
            <input type="range" min="-1" max="1" step="0.01" value={track.pan} onChange={e => updateTrack(track.id, t => { t.pan = +e.target.value; })} /></label>
        </div>
        <div className="row">
          <button className={track.muted ? 'toggle on' : 'toggle'} aria-pressed={track.muted} onClick={() => updateTrack(track.id, t => { t.muted = !t.muted; }, true)}>Mute</button>
          <button className={track.solo ? 'toggle on' : 'toggle'} aria-pressed={track.solo} onClick={() => updateTrack(track.id, t => { t.solo = !t.solo; }, true)}>Solo</button>
          <button onClick={() => {
            const copy: Track = { ...structuredClone(track), id: uid(), name: `${track.name} copia`, clips: track.clips.map(c => ({ ...c, id: uid() })) };
            change(d => { d.tracks.splice(d.tracks.findIndex(t => t.id === track.id) + 1, 0, copy); }); setSelectedTrack(copy.id);
          }}>Duplica traccia</button>
          <button className="danger-ghost" disabled={p.tracks.length <= 1} onClick={() => {
            if (!confirm(`Eliminare la traccia «${track.name}» e le sue clip? Le registrazioni originali restano nel backup finché non elimini il progetto. Puoi annullare.`)) return;
            change(d => { d.tracks = d.tracks.filter(t => t.id !== track.id); });
            setSelectedTrack(p.tracks.find(t => t.id !== track.id)?.id); setSelectedClip(undefined);
          }}>Elimina traccia</button>
        </div>
        <div className="manual-track">
          <strong>Plugin manuali · {track.name}</strong>
          <small>{trackOriginLabel(track)}. {track.manual?.generatedKind ? `Creata da ZENO${track.manual.locked ? ' · modifiche manuali bloccate: la rigenerazione non le sovrascrive senza conferma' : ''}` : 'Registrata da te: volume, pan, mute, solo, plugin e Auto-Tune propri, punch-in incluso. Le regolazioni si salvano da sole.'}</small>
          <div className="settings-grid">
            {([['clean','Voce · Pulizia'],['presence','Voce · Presenza / EQ'],['compression','Voce · Compressione'],['saturation','Voce · Saturazione'],['delay','Delay'],['reverb','Riverbero'],['width','Doppie/Armonie · Larghezza'],['tuneAmount','Auto-Tune traccia']] as const).map(([key,label]) =>
              <PluginControl key={key} label={label} value={(track.manual?.[key] ?? .5) as number} reset={.5}
                hint="Ascolto live mentre modifichi, play continuo"
                onStart={snap} onChange={v => edit(d => {
                  d.studio.enabled = true;
                  const t = d.tracks.find(x => x.id === track.id); if (!t) return;
                  const touched = new Set(t.manual?.touched ?? []); touched.add(key);
                  t.manual = { ...t.manual, [key]: v, touched: [...touched] };
                  if (t.manual.generatedKind && t.manual.generatedKind !== 'originale') t.manual.locked = true;
                })} />)}
          </div>
          <div className="row">
            {track.manual?.generatedKind && track.manual.generatedKind !== 'originale' &&
              <button onClick={() => regenerateTrack(track.id).catch(fail)}>Rigenera solo questa parte</button>}
            <label className="upload-btn">Sostituisci con registrazione/import
              <input type="file" accept="audio/*,.flac,.m4a" onChange={e => { const f=e.target.files?.[0]; if(f) replaceTrackWithImport(track.id,f).catch(fail); e.target.value=''; }} />
            </label>
            {track.manual?.generatedKind && <button className={track.manual.locked ? 'toggle on' : 'toggle'}
              onClick={() => change(d => { const t=d.tracks.find(x=>x.id===track.id); if(t) t.manual={...t.manual,locked:!t.manual?.locked}; })}>
              {track.manual.locked ? '🔒 Manuale bloccato' : 'Blocca modifiche manuali'}</button>}
          </div>
          <small>Per registrare sopra questa traccia: selezionala in “Registri su” e premi Registra. Solo/muta, volume, pan, sposta/taglia/divide/duplica/elimina/fade sono qui sotto.</small>
        </div>
        {clip && <div className="row wrap-row">
          <button disabled={recording} onClick={() => { setPunchRange({ start: clip.start, end: clip.start + clip.duration, label: `Clip ${clip.name}` }); setTab('registra'); }}>● Punch su questa clip</button>
          {track.clips.some(c => c.punchOf === clip.id && c.punchBackup) &&
            <button onClick={() => { let ok = false; change(d => { const t = d.tracks.find(x => x.id === track.id); if (t) ok = restorePunchOriginal(t, clip.id); }); notice(ok ? 'Originale ripristinato.' : 'Niente da ripristinare.'); }}>↩ Ripristina originale punch</button>}
        </div>}
        {clip ? <div className="clip-editor">
          <strong>Clip: {clip.name}</strong><small>Inizio {fmtMs(clip.start)} · durata {fmtMs(clip.duration)} · {clip.active === false ? 'take muta (non suona)' : 'take attiva'} · originale intoccabile</small>
          <div className="row">
            <button onClick={() => updateClip(c => { const next = Math.max(0, snapOn ? snapToTimeline(c.start - 60 / p.bpm, timeline, 'beat') : c.start - 0.1); c.alignment = shiftAlignment(c.alignment, next - c.start); c.start = next; })}>← Sposta</button>
            <button onClick={() => updateClip(c => { const next = snapOn ? snapToTimeline(c.start + 60 / p.bpm, timeline, 'beat') : c.start + 0.1; c.alignment = shiftAlignment(c.alignment, next - c.start); c.start = next; })}>Sposta →</button>
            <button onClick={() => { const src = sources.find(s => s.id === clip.sourceId); updateClip(c => { Object.assign(c, trimClip(c, 'start', 0.1, src?.duration ?? c.duration)); c.alignment = undefined; }); }}>Taglia inizio +0,1s</button>
            <button onClick={() => { const src = sources.find(s => s.id === clip.sourceId); updateClip(c => { Object.assign(c, trimClip(c, 'start', -0.1, src?.duration ?? c.duration)); c.alignment = undefined; }); }}>Allunga inizio</button>
            <button onClick={() => { const src = sources.find(s => s.id === clip.sourceId); updateClip(c => { Object.assign(c, trimClip(c, 'end', -0.1, src?.duration ?? c.duration)); c.alignment = undefined; }); }}>Taglia fine −0,1s</button>
            <button onClick={() => { const src = sources.find(s => s.id === clip.sourceId); updateClip(c => { Object.assign(c, trimClip(c, 'end', 0.1, src?.duration ?? c.duration)); c.alignment = undefined; }); }}>Allunga fine</button>
            <button className={clip.active === false ? 'toggle on' : 'toggle'} onClick={() => updateClip(c => { c.active = c.active === false; })}>
              {clip.active === false ? 'Riattiva take' : 'Muta take'}</button>
            <button onClick={() => change(d => {
              const t = d.tracks.find(x => x.id === track.id); if (!t) return;
              t.clips = t.clips.flatMap(c => c.id === clip.id ? splitClip(c, playhead).map(part => ({ ...part, alignment: undefined })) : [c]);
            })}>Dividi al playhead</button>
            <button onClick={() => change(d => {
              const t = d.tracks.find(x => x.id === track.id);
              t?.clips.push({ ...clip, id: uid(), name: `${clip.name} copia`, start: clip.start + clip.duration, alignment: shiftAlignment(clip.alignment, clip.duration) });
            })}>Duplica clip</button>
            <button className="danger-ghost" onClick={() => {
              if (!confirm('Eliminare questa clip dalla timeline? L’originale resta salvato e puoi annullare.')) return;
              change(d => { const t = d.tracks.find(x => x.id === track.id); if (t) t.clips = t.clips.filter(c => c.id !== clip.id); });
              setSelectedClip(undefined);
            }}>Elimina clip</button>
          </div>
          <div className="settings-grid">
            <label>Fade in {fmtMs(clip.fadeIn)}<input type="range" min="0" max="2" step="0.01" value={clip.fadeIn} onChange={e => updateClip(c => { c.fadeIn = +e.target.value; }, false)} /></label>
            <label>Fade out {fmtMs(clip.fadeOut)}<input type="range" min="0" max="2" step="0.01" value={clip.fadeOut} onChange={e => updateClip(c => { c.fadeOut = +e.target.value; }, false)} /></label>
          </div>
        </div> : <p className="hint">Tocca una clip per tagliarla, dividerla, duplicarla o darle fade. Trascinala per spostarla.</p>}
      </div>}
      <div className="export-box">
        <h3>Scarica traccia</h3>
        <p className="hint">Un unico file con beat e voce integrati, come lo hai scelto nell’editor. Prima di salvare o condividere verifico che il file non sia vuoto e che la durata torni.</p>
        <label>Nome traccia
          <input aria-label="Nome traccia download" placeholder={p.title} value={exportName}
            onChange={e => setExportName(e.target.value)} />
          <small>Scegli il nome prima di scaricare WAV o MP3. Salvato.</small>
        </label>
        <div className="download-track">
          <button className="primary" disabled={recording || !!busy} onClick={() => exportAudio('mix-wav').catch(fail)}><strong>⬇ Scarica traccia WAV</strong><small>Beat + voce · qualità massima</small></button>
          <button className="primary" disabled={recording || !!busy} onClick={() => exportAudio('mix-mp3').catch(fail)}><strong>⬇ Scarica traccia MP3</strong><small>Beat + voce · leggero da condividere</small></button>
        </div>
        <div className="row">
          <button disabled={recording} onClick={() => exportAudio('voices-wav').catch(fail)}>Sole voci WAV</button>
          <button disabled={recording} onClick={() => exportAudio('voices-mp3').catch(fail)}>Sole voci MP3</button>
          <button disabled={recording} onClick={() => exportAudio('stems').catch(fail)}>Stem per traccia</button>
        </div>
        <small>Gli stem esportano beat, ogni traccia con clip e i layer richiesti dalle spunte; Originale demo resta intatto. {studioProcessingActive(p.studio) ? 'Valgono le spunte Studio e l’Auto-Tune solo dove lo hai acceso.' : 'Bypass attivo: export grezzo con solo volume, pan, fade, mute/solo e tagli.'}</small>
      </div>
    </section>}

    <div className="transport">
      <button className={playing ? 'play on' : 'play'} aria-label={recording ? 'Stop registrazione' : playing ? 'Pausa' : 'Play'} aria-pressed={playing} onClick={() => recording ? stopRecording() : playing ? stopTransport() : void schedule(playhead, loop)}>{recording ? '■' : preparing ? '…' : playing ? '❚❚' : '▶'}</button>
      <button className="chip" onClick={() => {
        const prev = [...timeline.bars].reverse().find(b => b.start < playhead - 0.05);
        seek(prev?.start ?? Math.max(0, playhead - barSeconds(p.bpm)));
      }} aria-label="Barra precedente">−1</button>
      <button className="chip" onClick={() => {
        const next = timeline.bars.find(b => b.start > playhead + 0.05);
        seek(next?.start ?? Math.min(duration, playhead + barSeconds(p.bpm)));
      }} aria-label="Barra successiva">+1</button>
      <div className="transport-pos"><strong>{fmtMs(playhead)}</strong><small>{transportSectionLabel} · {fmt(duration)}</small></div>
      {loop ? <button className="chip on" onClick={() => { setLoop(undefined); if (playing) void schedule(playhead); }} aria-label="Ferma loop">↻ ✕</button>
        : currentGroup && <button className="chip" onClick={() => playGroup(currentGroup.index)} aria-label="Loop gruppo corrente">↻</button>}
      <input className="seek" type="range" aria-label="Posizione nel progetto" min="0" max={duration} step="0.01" value={Math.min(playhead, duration)} onChange={e => seek(+e.target.value)} />
    </div>
    <nav className="bottom-nav" aria-label="Sezioni progetto">
      {([['scrivi', '✎', 'Blocco note'], ['registra', '●', 'Registra'], ['editor', '◆', 'Editor']] as [Tab, string, string][]).map(([v, icon, label]) =>
        <button key={v} disabled={recording && v !== 'registra'} aria-pressed={tab === v} className={tab === v ? 'on' : ''} onClick={() => setTab(v)}><span aria-hidden="true">{icon}</span>{label}</button>)}
    </nav>
  </div>;
}
