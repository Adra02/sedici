import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  AudioSource, Beat, Project, defaultTracks, duplicateProject, emptyMaterial, estimateBpm, filterBeats,
  defaultAttacks, defaultStudioSettings, filterProjects, normalizeBeat, normalizeProject, parseBackup, parseLyrics, peaks, uid,
} from './core';
import { autoBackupRotation, backupReminder, parseSharedAudioPayload, sharedAudioDestination } from './enhancements';
import { clearSharedAudio, getPendingSharedAudio, onSharedAudio, readSharedAudioFile, type SharedAudioMeta } from './shareImport';
const Studio = lazy(() => import('./Studio'));
const Remix = lazy(() => import('./Remix'));
import { APP_NAME, APP_TAGLINE } from './branding';
import * as db from './db';
import { installSessionFlush, loadSession, patchAppSession, patchStudioSession } from './session';
import { consumeNotificationTarget, onNotificationTarget } from './background';
import { startUpdateChecker, type UpdateController, type UpdateUiState } from './update';
import { handleBack } from './backNav';
import './style.css';

type Version = { id: string; projectId: string; at: number; data: Project; kind?: 'manuale' | 'automatico'; bytes?: number };
type SharedChoice = { meta: SharedAudioMeta; destination: 'beat' | 'remix' | 'ignora' };
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function App() {
  const restored = loadSession();
  const [beats, setBeats] = useState<Beat[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [openId, setOpen] = useState<string | undefined>(restored.app.openProjectId);
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  // 'beat' interno = home (tre scelte): nessuna tab Beat/Progetti visibile.
  const [tab, setTab] = useState<'beat' | 'progetti' | 'remix'>(() => new URLSearchParams(location.search).get('tab') === 'remix' || restored.app.tab === 'remix' ? 'remix' : 'beat');
  const [beatQuery, setBeatQuery] = useState(restored.app.beatQuery);
  const [folder, setFolder] = useState(restored.app.folder);
  const [onlyFav, setOnlyFav] = useState(restored.app.onlyFav);
  const [projectQuery, setProjectQuery] = useState(restored.app.projectQuery);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [pickerMode, setPickerMode] = useState<'scrivi' | 'registra' | undefined>();
  const [remixSharedId, setRemixSharedId] = useState<string>();
  const [autoBackups, setAutoBackups] = useState<Version[]>([]);
  const [shared, setShared] = useState<SharedChoice[]>([]);
  const [sharedBusy, setSharedBusy] = useState(false);
  const [remixSharedFile, setRemixSharedFile] = useState<File>();
  const [remixMounted, setRemixMounted] = useState(restored.app.tab === 'remix' || !!restored.remix.job || !!restored.remix.demoName);
  const [update, setUpdate] = useState<UpdateUiState>({ kind: 'idle' });
  const updateRef = useRef<UpdateController | null>(null);
  useEffect(() => {
    // Aggiornamento automatico: controllo all'avvio, ogni 6 ore e al
    // ritorno in primo piano; download in background, banner unico.
    const controller = startUpdateChecker(setUpdate);
    updateRef.current = controller;
    return () => { controller.stop(); updateRef.current = null; };
  }, []);
  const autoBackupDone = useRef(false); const uploadBusy = useRef(false);
  const fail = (e: unknown) => setMsg((e as Error)?.name === 'QuotaExceededError'
    ? 'Spazio esaurito sul dispositivo: esporta backup e testi, poi libera memoria.'
    : `Operazione non riuscita: ${(e as Error)?.message ?? e}`);
  const notice = (s: string) => { setOk(s); };
  const load = async () => {
    const rawBeats = await db.all<Beat>('beats');
    const rawProjects = await db.all<Project>('projects');
    setBeats((Array.isArray(rawBeats) ? rawBeats : [])
      .filter(b => b && typeof b === 'object' && b.blob instanceof Blob).map(normalizeBeat));
    const loadedProjects = (Array.isArray(rawProjects) ? rawProjects : [])
      .filter(p => p && typeof p === 'object').map(p => normalizeProject(p as never));
    setProjects(loadedProjects);
    const versions = (await db.all<Version>('versions')).filter(v => v && v.kind === 'automatico' && v.data && typeof v.data.title==='string' && Array.isArray(v.data.tracks));
    setAutoBackups(versions.sort((a, b) => b.at - a.at));
    setLoading(false); setLoadError('');
    if (!autoBackupDone.current && loadedProjects.length) {
      autoBackupDone.current = true;
      // Snapshot locali rotanti in background: non bloccano home/apertura.
      setTimeout(() => { void makeAutoBackups(loadedProjects, versions).catch(() => {}); }, 900);
    }
  };
  useEffect(() => { if (tab === 'remix' || remixSharedFile) setRemixMounted(true); }, [tab, remixSharedFile]);
  useEffect(() => { navigator.storage?.persist?.().catch(() => {}); load().catch(e => { setLoading(false); setLoadError((e as Error)?.message ?? String(e)); fail(e); }); }, []);
  useEffect(() => {
    const onVis = () => document.body.classList.toggle('app-hidden', document.hidden);
    document.addEventListener('visibilitychange', onVis); onVis();
    return () => document.removeEventListener('visibilitychange', onVis);
  }, []);
  const sessionRef = useRef({ tab, openId, beatQuery, folder, onlyFav, projectQuery, pickerMode });
  sessionRef.current = { tab, openId, beatQuery, folder, onlyFav, projectQuery, pickerMode };
  useEffect(() => {
    const save = () => patchAppSession({
      tab: sessionRef.current.tab, openProjectId: sessionRef.current.openId,
      beatQuery: sessionRef.current.beatQuery, folder: sessionRef.current.folder,
      onlyFav: sessionRef.current.onlyFav, projectQuery: sessionRef.current.projectQuery,
      scrollY: window.scrollY,
    });
    save();
    const id = setTimeout(save, 250);
    const onScroll = () => { /* salvataggio leggero durante scroll */ };
    window.addEventListener('scroll', onScroll, { passive: true });
    const offFlush = installSessionFlush(save);
    const interval = setInterval(save, 5000);
    return () => { clearTimeout(id); clearInterval(interval); window.removeEventListener('scroll', onScroll); offFlush(); save(); };
  }, [tab, openId, beatQuery, folder, onlyFav, projectQuery]);
  useEffect(() => {
    if (loading) return;
    const y = loadSession().app.scrollY;
    if (y > 0 && !openId) requestAnimationFrame(() => window.scrollTo({ top: y }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading]);
  useEffect(() => {
    const applyTarget = (target?: { tab?: string; projectId?: string }) => {
      if (!target) return;
      if (target.projectId) setOpen(target.projectId);
      else if (target.tab === 'remix') { setOpen(undefined); setPickerMode(undefined); setTab('remix'); }
      else if (target.tab === 'beat' || target.tab === 'progetti') { setOpen(undefined); setPickerMode(undefined); setTab('beat'); }
    };
    consumeNotificationTarget().then(applyTarget).catch(() => {});
    return onNotificationTarget(applyTarget);
  }, []);
  useEffect(() => {
    // Tasto Indietro Android: torna dentro ZENO invece di chiudere da capo.
    history.replaceState({ zeno: true }, '');
    history.pushState({ zeno: true }, '');
    const onPop = () => {
      history.pushState({ zeno: true }, '');
      // Prima chiudi sheet/pannello/schermata più interna (stack Studio/
      // Remix); solo se niente lo gestisce si risale di livello in App.
      if (handleBack()) return;
      if (sessionRef.current.openId) setOpen(undefined);
      else if (sessionRef.current.pickerMode) setPickerMode(undefined);
      else if (sessionRef.current.tab !== 'beat') setTab('beat');
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  useEffect(() => { if (!ok) return; const id=setTimeout(()=>setOk(''),6000); return ()=>clearTimeout(id); }, [ok]);
  // Gli errori restano finché Alessandro li chiude: niente sparizioni dopo 9 secondi.
  useEffect(() => {
    let alive = true;
    const receive = (payload: unknown, shareErrors?: string[]) => {
      const errs = shareErrors ?? (payload && typeof payload === 'object' && Array.isArray((payload as { errors?: unknown }).errors)
        ? (payload as { errors: string[] }).errors : []);
      if (errs.length) fail(new Error(errs.join(' ')));
      const metas = parseSharedAudioPayload(payload);
      if (!alive || !metas.length) return;
      setShared(current => {
        const known = new Set(current.map(x => x.meta.id));
        return [...current, ...metas.filter(m => !known.has(m.id)).map(meta => {
          const suggested = sharedAudioDestination(meta.name, meta.mime);
          return { meta, destination: suggested === 'chiedi' ? 'beat' as const : suggested };
        })];
      });
      notice('Audio ricevuto in ZENO: scegli se è un beat o una demo già fatta.');
    };
    const off = onSharedAudio(receive);
    getPendingSharedAudio().then(receive).catch(() => {});
    return () => { alive = false; off(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function confirmShared() {
    if (sharedBusy || !shared.length) return;
    setSharedBusy(true);
    const remaining: SharedChoice[] = [];
    try {
      let remixFile: File | undefined;
      for (const choice of shared) {
        try {
          if (choice.destination === 'ignora') { await clearSharedAudio(choice.meta.id); continue; }
          const file = await readSharedAudioFile(choice.meta);
          if (choice.destination === 'remix') {
            if (!remixFile) {
              remixFile = file;
              setRemixSharedId(choice.meta.id);
            }
            // Non cancellare i pending Demo pronta finché non sono salvati
            // come progetto: se cambia schermata restano recuperabili e
            // gli altri non vengono trasformati in beat in silenzio.
            remaining.push(choice);
            continue;
          }
          const result = await upload([file]);
          if (result.added || result.duplicates) await clearSharedAudio(choice.meta.id);
          else remaining.push(choice);
        } catch (e) { remaining.push(choice); fail(e); }
      }
      setShared(remaining);
      if (remixFile) { setRemixSharedFile(remixFile); setTab('remix'); notice('Demo condivisa pronta in Demo già fatta. Resta tra i ricevuti finché non la salvi come progetto o la ignori; eventuali altre demo restano in attesa.'); }
      else if (!remaining.length) notice('Audio condiviso importato in ZENO.');
      else fail(new Error('Alcuni file condivisi non sono stati importati: restano qui, non sono stati cancellati.'));
    } finally { setSharedBusy(false); }
  }

  async function makeAutoBackups(list: Project[], existing: Version[]) {
    const now = Date.now();
    const records = [...existing];
    for (const project of list) {
      const latest = records.filter(v => v.projectId === project.id).sort((a, b) => b.at - a.at)[0];
      if (latest && latest.data.updatedAt >= project.updatedAt) continue;
      if (latest && now - latest.at < 2 * 60 * 1000) continue;
      const data = structuredClone(project);
      const record: Version = { id: uid(), projectId: project.id, at: now, data, kind: 'automatico', bytes: JSON.stringify(data).length };
      await db.add('versions', record); records.push(record);
    }
    const rotation = autoBackupRotation(records, { maxPerProject: 5, maxTotalBytes: 8 * 1024 * 1024, now });
    for (const record of rotation.remove) await db.remove('versions', record.id).catch(() => {});
    setAutoBackups(rotation.keep.sort((a, b) => b.at - a.at));
  }
  async function restoreAutoBackup(record: Version) {
    if (busyAction) return; setBusyAction('restore');
    try {
    const sourceIds = [...new Set(record.data.tracks.flatMap(t => t.clips.map(c => c.sourceId)))];
    const recordings = await db.all<AudioSource>('recordings');
    const missing = sourceIds.filter(id => !recordings.some(s => s.id === id));
    const copy = duplicateProject(normalizeProject(structuredClone(record.data) as never));
    copy.title = `${record.data.title} · backup ${new Date(record.at).toLocaleDateString('it-IT')}`;
    // Copia nuova: il progetto attuale non viene mai sovrascritto alla cieca.
    const map = new Map<string, string>();
    try {
      for (const source of recordings.filter(s => sourceIds.includes(s.id))) {
        const id = uid(); map.set(source.id, id);
        await db.add('recordings', { ...source, id, projectId: copy.id });
      }
      copy.tracks.forEach(t => t.clips.forEach(c => { c.sourceId = map.get(c.sourceId) ?? c.sourceId; }));
      await db.put(copy);
    } catch (e) {
      for (const id of map.values()) await db.remove('recordings', id).catch(() => {});
      throw e;
    }
    await load();
    notice(missing.length
      ? `Backup ripristinato come copia. Attenzione: ${missing.length} registrazioni originali non sono più sul telefono.`
      : 'Backup automatico ripristinato come copia: progetto attuale intatto.');
    if (beats.some(b => b.id === copy.beatId)) setOpen(copy.id);
    else notice('Copia ripristinata, ma il beat non è più in libreria: ricollegalo dalla scheda Progetti.');
    } finally { setBusyAction(''); }
  }
  async function upload(files: FileList | File[]): Promise<{added:number;duplicates:number;failed:string[];ids:string[]}> {
    if (uploadBusy.current) { notice('Sto già importando audio: aspetta che finisca, non ho perso i file.'); return {added:0,duplicates:0,failed:[...files].map(f=>f.name),ids:[]}; } uploadBusy.current=true;
    const ctx = new AudioContext(); let added = 0; let duplicates=0; const failed:string[]=[]; const ids:string[]=[]; const seen = new Set<string>();
    try {
      for (const f of files) {
        try {
          if (f.size > 250 * 1024 * 1024) throw new Error('oltre 250 MB');
          setMsg(`Analizzo ${f.name}…`); setOk('');
          const buf = await f.arrayBuffer();
          const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
          if (seen.has(id) || (await db.all<Beat>('beats')).some(b => b.id === id)) {
            duplicates++; ids.push(id); setMsg(`${f.name} è già in libreria.`); continue;
          }
          seen.add(id);
          let a: AudioBuffer;
          try { a = await ctx.decodeAudioData(buf.slice(0)); }
          catch { throw new Error('formato non leggibile da questa WebView (prova WAV, MP3, M4A o FLAC supportato)'); }
          if (!Number.isFinite(a.duration) || a.duration <= 0) throw new Error('durata audio non valida');
          if (a.duration > 3600) throw new Error('beat oltre 60 minuti');
          // Mix di tutti i canali: un beat con transienti solo a destra
          // non deve risultare silenzioso/BPM sbagliato.
          const x = new Float32Array(a.length);
          for (let ch = 0; ch < a.numberOfChannels; ch++) {
            const data = a.getChannelData(ch);
            for (let i = 0; i < data.length; i++) x[i] += data[i] / a.numberOfChannels;
          }
          await db.add('beats', normalizeBeat({
            id, name: f.name || 'Beat senza nome', blob: f, duration: a.duration, peaks: peaks(x),
            favorite: false, folder: 'Senza cartella', tags: [], createdAt: Date.now(), ...estimateBpm(x, a.sampleRate),
          }));
          added++; ids.push(id);
        } catch (e) {
          failed.push(f.name); setMsg(`Beat non aggiunto (${f.name}): ${(e as Error)?.message ?? e}`);
        }
      }
    } finally { await ctx.close().catch(() => {}); uploadBusy.current=false; }
    await load();
    const summary = [
      added ? `${added} beat aggiunti` : '',
      duplicates ? `${duplicates} già in libreria` : '',
      failed.length ? `${failed.length} non importati (${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''})` : '',
    ].filter(Boolean).join(' · ');
    if (summary) notice(summary + '.');
    if (failed.length) fail(new Error(`Non importati: ${failed.join(', ')}`));
    return {added,duplicates,failed,ids};
  }
  async function create(b: Beat, openTab?: 'scrivi' | 'registra') {
    if (busyAction) return; setBusyAction('create');
    try {
    const now = Date.now();
    const p: Project = {
      id: uid(), title: b.name.replace(/\.[^.]+$/, ''), beatId: b.id, bpm: b.bpm, offset: 0, key: '',
      text: '[Strofa]\n', material: emptyMaterial(), tracks: defaultTracks(), beatVolume: 0.9, beatPan: 0, studio: defaultStudioSettings(), attacks: defaultAttacks(),
      createdAt: now, updatedAt: now,
    };
    await db.put(p); await load();
    // Home 2.5: lo Studio legge la sessione al mount e parte dritto
    // da Blocco note (scrivi) o Registra, come scelto in home.
    if (openTab) patchStudioSession(p.id, { tab: openTab, scrollY: 0 });
    setOpen(p.id);
    } finally { setBusyAction(''); }
  }
  // Apertura da home (Blocco note / Registra ora): progetto recente o
  // beat scelto -> crea/apri e atterra nella sezione scelta.
  function openProjectIn(p: Project, mode: 'scrivi' | 'registra') {
    patchStudioSession(p.id, { tab: mode, scrollY: 0 });
    setPickerMode(undefined);
    setOpen(p.id);
  }
  async function openOnBeat(b: Beat, mode: 'scrivi' | 'registra') {
    const existing = projects.filter(p => p.beatId === b.id)
      .sort((a, z) => z.updatedAt - a.updatedAt)[0];
    if (existing) openProjectIn(existing, mode);
    else { setPickerMode(undefined); await create(b, mode); }
  }
  // Nessun beat (o beat nuovo dal selettore): carica il beat e parti
  // subito nella sezione scelta, sul progetto di quel beat.
  async function uploadAndOpen(files: FileList | File[], mode: 'scrivi' | 'registra') {
    const result = await upload(files);
    const id = result.ids[0];
    if (!id) return;
    const fresh = (await db.all<Beat>('beats'))
      .filter(b => b && typeof b === 'object' && b.blob instanceof Blob)
      .map(normalizeBeat).find(b => b.id === id);
    if (fresh) await openOnBeat(fresh, mode);
  }
  async function saveBeat(b: Beat) { await db.putIn('beats', b); setBeats(bs => bs.map(x => x.id === b.id ? b : x)); }
  async function deleteProjectData(p: Project) {
    await db.remove('projects', p.id);
    for (const v of (await db.all<Version>('versions')).filter(v => v.projectId === p.id)) await db.remove('versions', v.id);
    for (const s of (await db.all<AudioSource>('recordings')).filter(s => s.projectId === p.id)) await db.remove('recordings', s.id);
  }
  async function deleteBeat(b: Beat) {
    const linked = projects.filter(p => p.beatId === b.id);
    const linkedNames = linked.slice(0, 3).map(p => p.title.slice(0, 60)).join(', ');
    const question = linked.length
      ? `«${b.name.slice(0, 80)}» è usato da ${linked.length} progett${linked.length === 1 ? 'o' : 'i'}: ${linkedNames}${linked.length > 3 ? ` e altri ${linked.length - 3}` : ''}. Eliminare beat, progetti, versioni e registrazioni collegati? Non si può annullare.`
      : `Eliminare «${b.name.slice(0, 80)}» dalla libreria? Non si può annullare.`;
    if (!confirm(question)) return;
    for (const p of linked) await deleteProjectData(p);
    await db.remove('beats', b.id); await load(); notice('Beat eliminato.');
  }
  async function duplicate(p: Project) {
    if (busyAction) return; setBusyAction('duplicate');
    try {
    const copy = duplicateProject(p);
    const referenced = new Set(p.tracks.flatMap(t => t.clips.map(c => c.sourceId)));
    const oldSources = (await db.all<AudioSource>('recordings')).filter(s => referenced.has(s.id));
    const map = new Map<string, string>();
    try {
      for (const s of oldSources) {
        const id = uid(); map.set(s.id, id);
        await db.add('recordings', { ...s, id, projectId: copy.id });
      }
      copy.tracks.forEach(t => t.clips.forEach(c => { c.sourceId = map.get(c.sourceId) ?? c.sourceId; }));
      await db.put(copy);
    } catch (e) {
      for (const id of map.values()) await db.remove('recordings', id).catch(() => {});
      throw e;
    }
    await load(); notice('Progetto duplicato con testo, attacchi, tracce e registrazioni.');
    } finally { setBusyAction(''); }
  }
  async function importBackupFile(f: File) {
    if (f.size > 512 * 1024 * 1024) throw new Error('Backup oltre 512 MB: troppo grande per importarlo in sicurezza sul telefono.');
    const parsed = parseBackup(await f.text()); const { project, sources } = parsed; let beat = parsed.beat;
    const existingBeat = (await db.all<Beat>('beats')).find(b => b.id === beat.id);
    const sameBeat = existingBeat && existingBeat.blob.size===beat.blob.size && Math.abs(existingBeat.duration-beat.duration)<0.05 && existingBeat.name===beat.name;
    if (existingBeat && !sameBeat) { beat = { ...beat, id: uid() }; project.beatId = beat.id; }
    const addedBeat = !sameBeat;
    const addedSources: string[] = [];
    try {
      if (addedBeat) await db.add('beats', beat);
      for (const s of sources) { await db.add('recordings', s); addedSources.push(s.id); }
      await db.put(project);
    } catch (e) {
      for (const id of addedSources) await db.remove('recordings', id).catch(() => {});
      if (addedBeat) await db.remove('beats', beat.id).catch(() => {});
      throw e;
    }
    await load();
    notice(`Backup importato come nuovo progetto: «${project.title}».`);
    setOpen(project.id);
  }

  const current = projects.find(x => x.id === openId);
  const beat = current && beats.find(b => b.id === current.beatId);
  const folders = ['Tutte', ...Array.from(new Set(beats.map(b => b.folder))).sort((a, b) => a.localeCompare(b, 'it'))];
  useEffect(()=>{ if(!folders.includes(folder)) setFolder('Tutte'); },[beats.length]);
  const shownBeats = filterBeats(beats, beatQuery, folder, onlyFav);
  const shownProjects = filterProjects(projects, projectQuery);
  const recentProjects = [...projects].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 5);

  return <main>
    <div className="toast-stack" aria-live="polite">
      {msg && <p className="alert" role="alert"><span>{msg}</span><button aria-label="Chiudi avviso" onClick={()=>setMsg('')}>✕</button></p>}
      {ok && <p className="notice" role="status"><span>{ok}</span><button aria-label="Chiudi avviso" onClick={()=>setOk('')}>✕</button></p>}
    </div>
    {update.kind !== 'idle' && !update.snoozed && <section className="update-banner" role="status" aria-label="Aggiornamento ZENO">
      <div className="update-banner-text">
        <p className="eyebrow">Aggiornamento ZENO {update.version}</p>
        {update.kind === 'available' && <p><strong>Nuova versione disponibile.</strong> La scarico da solo in background.</p>}
        {update.kind === 'downloading' && <>
          <p><strong>Scarico l’aggiornamento… {update.percent ?? 0}%</strong> Puoi continuare a usare ZENO.</p>
          <div className="update-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={update.percent ?? 0}>
            <span style={{ width: `${update.percent ?? 0}%` }} /></div>
        </>}
        {update.kind === 'ready' && <p><strong>Aggiornamento pronto.</strong> Android ti chiederà un ultimo tocco su Installa. Non disinstallare: progetti e dati restano.</p>}
        {update.kind === 'needs-permission' && <p><strong>Manca un permesso Android.</strong> Nella schermata che si apre, consenti a ZENO di installare app, poi torna qui e tocca Aggiorna ora. Non disinstallare: progetti e dati restano.</p>}
        {(update.kind === 'blocked' || update.kind === 'error') && <p><strong>Aggiornamento non installato.</strong> {update.message}</p>}
      </div>
      <div className="update-banner-actions">
        {update.kind !== 'blocked' && <button className="primary" disabled={update.kind === 'downloading'}
          onClick={() => updateRef.current?.installNow().catch(fail)}>
          {update.kind === 'downloading' ? `Scaricamento ${update.percent ?? 0}%`
            : update.kind === 'needs-permission' ? 'Apri impostazioni Android' : 'Aggiorna ora'}</button>}
        <button onClick={() => updateRef.current?.later()}>Più tardi</button>
      </div>
    </section>}
    {openId && loading
      ? <p className="empty">Riapro esattamente il tuo progetto…</p>
      : current && beat
      ? <Suspense fallback={<p className="empty">Apro il progetto…</p>}><Studio key={current.id} initial={current} beat={beat} fail={fail} notice={notice}
          back={() => { setOpen(undefined); load().catch(fail); }} /></Suspense>
      : <>
        <header className="hero hero-compact">
          <div className="brand-row">
            <div className="brand-mark" aria-hidden="true"><svg viewBox="0 0 500 500" role="img"><defs><linearGradient id="zeno-silver" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#ffffff"/><stop offset=".38" stopColor="#d7dae0"/><stop offset=".62" stopColor="#8f96a3"/><stop offset="1" stopColor="#f4f5f7"/></linearGradient><linearGradient id="zeno-lime" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stopColor="#b7ff2e"/><stop offset="1" stopColor="#42ff9e"/></linearGradient></defs><rect width="500" height="500" rx="112" fill="#07080a"/><path d="M118 118 H392 L392 176 L205 338 H392 V392 H108 V334 L295 172 H118 Z" fill="url(#zeno-silver)"/><path d="M92 255 H176 L198 214 L226 300 L252 255 H408" fill="none" stroke="#050505" strokeWidth="24" strokeLinecap="round" strokeLinejoin="round"/><path d="M92 255 H176 L198 214 L226 300 L252 255 H408" fill="none" stroke="url(#zeno-lime)" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round"/><circle cx="408" cy="255" r="10" fill="#b7ff2e"/></svg></div>
            <div><p className="eyebrow">{APP_TAGLINE}</p><h1>{APP_NAME}</h1></div>
          </div>
        </header>
        {tab !== 'remix' && !pickerMode && <section className="home-choices" aria-label="Cosa vuoi fare">
          {([
            ['scrivi', '✎', 'Blocco note + rimario', 'Scrivi sul beat, rime sempre a portata', 'Carica un beat e scrivi con il rimario'],
            ['registra', '●', 'Registra ora', 'Scegli un beat e parti subito in Registra', 'Carica un beat e parti subito in Registra'],
          ] as const).map(([mode, icon, title, withBeats, noBeats]) => loading
            ? <button key={mode} className={`home-choice ${mode}`} disabled>
                <span aria-hidden="true">{icon}</span><strong>{title}</strong>
                <small>Carico la tua libreria locale…</small>
              </button>
            : beats.length
            ? <button key={mode} className={`home-choice ${mode}`} disabled={!!busyAction}
                onClick={() => setPickerMode(mode)}>
                <span aria-hidden="true">{icon}</span><strong>{title}</strong>
                <small>{withBeats}</small>
              </button>
            : <label key={mode} className={`home-choice ${mode}`}>
                <span aria-hidden="true">{icon}</span><strong>{title}</strong>
                <small>{noBeats}</small>
                <input type="file" accept="audio/*,.flac,.m4a"
                  onChange={e => { if (e.target.files?.length) uploadAndOpen(e.target.files, mode).catch(fail); e.target.value = ''; }} />
              </label>)}
          <button className="home-choice demo" onClick={() => { setPickerMode(undefined); setTab('remix'); }}>
            <span aria-hidden="true">✦</span><strong>Demo già fatta</strong>
            <small>Separazione automatica voce/beat, pulizia, mix e master</small>
          </button>
        </section>}
        {tab !== 'remix' && pickerMode && <section className="entry-picker"
          aria-label={pickerMode === 'registra' ? 'Registra ora' : 'Blocco note + rimario'}>
          <button className="back-home" onClick={() => setPickerMode(undefined)}>← Home</button>
          <p className="eyebrow">{pickerMode === 'registra' ? 'Registra ora' : 'Blocco note + rimario'}</p>
          <h2>{pickerMode === 'registra' ? 'Registra ora' : 'Blocco note + rimario'}</h2>
          {!!recentProjects.length && <>
            <h3>Progetti recenti</h3>
            <div className="record-beats">
              {recentProjects.map(pr => {
                const b = beats.find(x => x.id === pr.beatId);
                return <div key={pr.id} className="recent-project">
                  <button className="record-beat" disabled={!b || !!busyAction}
                    onClick={() => openProjectIn(pr, pickerMode)}>
                    <span className="min0"><strong className="wrap">{pr.title || 'Senza titolo'}</strong>
                      <small>{b ? `${b.name} · ${pr.bpm} BPM` : 'Beat mancante: ricollegalo qui sotto'} · {new Date(pr.updatedAt).toLocaleDateString('it-IT')}</small></span>
                    <b>{b ? (pickerMode === 'registra' ? 'Apri in Registra' : 'Apri nel Blocco note') : 'Beat mancante'} →</b>
                  </button>
                  {!b && !!beats.length && <label className="relink-beat">Ricollega beat
                    <select defaultValue="" aria-label={`Ricollega beat a ${pr.title}`}
                      onChange={e => {
                        const beatId = e.target.value; if (!beatId) return;
                        db.put({ ...pr, beatId, updatedAt: Date.now() }).then(load)
                          .then(() => notice('Beat ricollegato: ora puoi aprire il progetto.')).catch(fail);
                      }}>
                      <option value="">Scegli un beat…</option>
                      {beats.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                    </select></label>}
                </div>;
              })}
            </div>
          </>}
          <h3>Scegli il beat</h3>
          <p className="hint">Se su quel beat hai già un progetto lo riapro, altrimenti ne creo uno nuovo: arrivi dritto in {pickerMode === 'registra' ? 'Registra' : 'Blocco note'}.</p>
          <div className="record-beats">
            {[...beats].sort((a, z) => Number(z.favorite) - Number(a.favorite) || z.createdAt - a.createdAt).map(b => {
              const existing = projects.filter(pr => pr.beatId === b.id)
                .sort((a, z) => z.updatedAt - a.updatedAt)[0];
              return <button key={b.id} className="record-beat" disabled={!!busyAction}
                onClick={() => openOnBeat(b, pickerMode).catch(fail)}>
                <span className="min0"><strong className="wrap">{b.name}</strong>
                  <small>{b.bpm} BPM stimati · {fmt(b.duration)}</small></span>
                <b>{existing ? `Apri progetto · ${existing.title}` : 'Nuovo progetto'} →</b>
              </button>;
            })}
          </div>
          <label className="upload-btn record-upload">+ Carica un altro beat e {pickerMode === 'registra' ? 'registra' : 'scrivi'}
            <input type="file" accept="audio/*,.flac,.m4a"
              onChange={e => { if (e.target.files?.length) uploadAndOpen(e.target.files, pickerMode).catch(fail); e.target.value = ''; }} />
          </label>
        </section>}
        {!!shared.length && <section className="shared-import" aria-label="Audio condiviso in ZENO">
          <div className="row spread"><div><p className="eyebrow">Ricevuto da un’altra app</p><h2>Dove lo metto?</h2></div>
            <button disabled={sharedBusy} onClick={() => {
              if (!confirm(`Ignorare ${shared.length} audio ricevuti? Le copie in ZENO verranno cancellate, gli originali nelle altre app restano.`)) return;
              clearSharedAudio().then(()=>{ setShared([]); setRemixSharedFile(undefined); setRemixSharedId(undefined); }).catch(fail);
            }}>Ignora tutto</button></div>
          {shared.map((choice, i) => <div className="shared-row" key={choice.meta.id}>
            <div className="min0"><strong className="wrap">{choice.meta.name}</strong><small>{(choice.meta.size / 1024 / 1024).toFixed(1)} MB · copia locale, originale intatto</small></div>
            <div className="segmented shared-destination" role="group" aria-label={`Destinazione ${choice.meta.name}`}>
              {([['beat', 'Per registrare/scrivere'], ['remix', 'Demo già fatta'], ['ignora', 'Ignora']] as const).map(([value, label]) =>
                <button key={value} className={choice.destination === value ? 'on' : ''} disabled={sharedBusy}
                  onClick={() => setShared(list => list.map((x, j) => j === i ? { ...x, destination: value } : x))}>{label}</button>)}
            </div>
          </div>)}
          <button className="primary wide" disabled={sharedBusy} onClick={() => confirmShared().catch(fail)}>
            {sharedBusy ? 'Copio in ZENO…' : 'Importa in ZENO'}</button>
          <small>Se scegli Demo già fatta per più file, elaboro il primo e gli altri restano in attesa qui: niente viene trasformato in beat senza che tu lo scelga.</small>
        </section>}
        {tab === 'remix' && <button className="back-home" onClick={() => setTab('beat')}>← Home</button>}
        {loading && <p className="empty">{openId ? 'Riapro esattamente il tuo progetto…' : tab === 'remix' ? 'Riapro Demo già fatta dove eri…' : 'Carico la tua libreria locale…'}</p>}
        {!loading && loadError && <div className="empty" role="alert"><strong>Non riesco a leggere la libreria locale.</strong>
          <p>{loadError}</p><button className="primary" onClick={() => { setLoading(true); load().catch(e => { setLoading(false); setLoadError((e as Error)?.message ?? String(e)); fail(e); }); }}>Riprova</button></div>}
      </>}
    {remixMounted && <div hidden={!!openId || tab !== 'remix'} aria-hidden={!!openId || tab !== 'remix'}>
      <Suspense fallback={<p className="empty">Apro Demo già fatta…</p>}><Remix fail={fail} notice={notice} initialFile={remixSharedFile}
        onProjectSaved={async () => {
          if (remixSharedId) {
            await clearSharedAudio(remixSharedId).catch(() => {});
            setShared(list => list.filter(x => x.meta.id !== remixSharedId));
            setRemixSharedId(undefined); setRemixSharedFile(undefined);
          }
          await load().catch(() => {});
        }}
        onOpenProject={async id => { await load(); setOpen(id); }} /></Suspense>
    </div>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
