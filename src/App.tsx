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
import { installSessionFlush, loadSession, patchAppSession } from './session';
import { consumeNotificationTarget, onNotificationTarget } from './background';
import { startUpdateChecker, type UpdateController, type UpdateUiState } from './update';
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
  const [tab, setTab] = useState<'beat' | 'progetti' | 'remix'>(() => new URLSearchParams(location.search).get('tab') === 'remix' ? 'remix' : restored.app.tab);
  const [beatQuery, setBeatQuery] = useState(restored.app.beatQuery);
  const [folder, setFolder] = useState(restored.app.folder);
  const [onlyFav, setOnlyFav] = useState(restored.app.onlyFav);
  const [projectQuery, setProjectQuery] = useState(restored.app.projectQuery);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busyAction, setBusyAction] = useState('');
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
  const sessionRef = useRef({ tab, openId, beatQuery, folder, onlyFav, projectQuery });
  sessionRef.current = { tab, openId, beatQuery, folder, onlyFav, projectQuery };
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
      else if (target.tab === 'beat' || target.tab === 'progetti' || target.tab === 'remix') { setOpen(undefined); setTab(target.tab); }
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
      if (sessionRef.current.openId) setOpen(undefined);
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
      notice('Audio ricevuto in ZENO: scegli se è un beat o una demo pronta.');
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
      if (remixFile) { setRemixSharedFile(remixFile); setTab('remix'); notice('Demo condivisa pronta in Demo pronta. Resta tra i ricevuti finché non la salvi come progetto o la ignori; eventuali altre demo restano in attesa.'); }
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
  async function upload(files: FileList | File[]): Promise<{added:number;duplicates:number;failed:string[]}> {
    if (uploadBusy.current) { notice('Sto già importando audio: aspetta che finisca, non ho perso i file.'); return {added:0,duplicates:0,failed:[...files].map(f=>f.name)}; } uploadBusy.current=true;
    const ctx = new AudioContext(); let added = 0; let duplicates=0; const failed:string[]=[]; const seen = new Set<string>();
    try {
      for (const f of files) {
        try {
          if (f.size > 250 * 1024 * 1024) throw new Error('oltre 250 MB');
          setMsg(`Analizzo ${f.name}…`); setOk('');
          const buf = await f.arrayBuffer();
          const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)), b => b.toString(16).padStart(2, '0')).join('');
          if (seen.has(id) || (await db.all<Beat>('beats')).some(b => b.id === id)) {
            duplicates++; setMsg(`${f.name} è già in libreria.`); continue;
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
          added++;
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
    return {added,duplicates,failed};
  }
  async function create(b: Beat) {
    if (busyAction) return; setBusyAction('create');
    try {
    const now = Date.now();
    const p: Project = {
      id: uid(), title: b.name.replace(/\.[^.]+$/, ''), beatId: b.id, bpm: b.bpm, offset: 0, key: '',
      text: '[Strofa]\n', material: emptyMaterial(), tracks: defaultTracks(), beatVolume: 0.9, beatPan: 0, studio: defaultStudioSettings(), attacks: defaultAttacks(),
      createdAt: now, updatedAt: now,
    };
    await db.put(p); await load(); setOpen(p.id);
    } finally { setBusyAction(''); }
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
  const lastProject = [...projects].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const lastBeat = lastProject && beats.find(b => b.id === lastProject.beatId);
  const lastFullBackupAt = Number(localStorage.getItem('zeno-last-full-backup-at') ?? 0) || undefined;
  const reminder = backupReminder(lastFullBackupAt, Date.now(), projects.some(p => p.tracks.some(t => t.clips.length)));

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
          {lastProject && lastBeat && <button className="last-project" onClick={() => setOpen(lastProject.id)}>
            <span><small>Continua da dove eri</small><strong>{lastProject.title}</strong><small>{lastBeat.name} · {lastProject.bpm} BPM</small></span><b>Apri →</b>
          </button>}
          {reminder.due && <div className="backup-reminder" role="status"><span>{reminder.message}</span>{lastProject && <button onClick={()=>{setOpen(lastProject.id);notice('Apri Strumenti → Versioni / export → Backup completo.');}}>Apri progetto per backup</button>}</div>}
        </header>
        {!!shared.length && <section className="shared-import" aria-label="Audio condiviso in ZENO">
          <div className="row spread"><div><p className="eyebrow">Ricevuto da un’altra app</p><h2>Dove lo metto?</h2></div>
            <button disabled={sharedBusy} onClick={() => {
              if (!confirm(`Ignorare ${shared.length} audio ricevuti? Le copie in ZENO verranno cancellate, gli originali nelle altre app restano.`)) return;
              clearSharedAudio().then(()=>{ setShared([]); setRemixSharedFile(undefined); setRemixSharedId(undefined); }).catch(fail);
            }}>Ignora tutto</button></div>
          {shared.map((choice, i) => <div className="shared-row" key={choice.meta.id}>
            <div className="min0"><strong className="wrap">{choice.meta.name}</strong><small>{(choice.meta.size / 1024 / 1024).toFixed(1)} MB · copia locale, originale intatto</small></div>
            <div className="segmented shared-destination" role="group" aria-label={`Destinazione ${choice.meta.name}`}>
              {([['beat', 'Beat'], ['remix', 'Demo pronta'], ['ignora', 'Ignora']] as const).map(([value, label]) =>
                <button key={value} className={choice.destination === value ? 'on' : ''} disabled={sharedBusy}
                  onClick={() => setShared(list => list.map((x, j) => j === i ? { ...x, destination: value } : x))}>{label}</button>)}
            </div>
          </div>)}
          <button className="primary wide" disabled={sharedBusy} onClick={() => confirmShared().catch(fail)}>
            {sharedBusy ? 'Copio in ZENO…' : 'Importa in ZENO'}</button>
          <small>Se scegli Demo pronta per più file, elaboro il primo e gli altri restano in attesa qui: niente viene trasformato in beat senza che tu lo scelga.</small>
        </section>}
        {tab === 'beat' && <section className="demo-home" aria-label="Demo pronta">
          <p className="eyebrow">Hai già una demo?</p>
          <h2>Demo pronta</h2>
          <p>Metti la demo completa: separazione, pulizia, Auto-Tune solo sulla voce, doppie, sporche, armonie, mix e master. Poi ascolti A/B ed esporti.</p>
          <button className="primary" onClick={() => setTab('remix')}>Vai a Demo pronta</button>
        </section>}
        <nav className="home-tabs" aria-label="Sezioni">
          <button aria-pressed={tab === 'beat'} className={tab === 'beat' ? 'on' : ''} onClick={() => setTab('beat')}><span aria-hidden="true">♪</span> Beat</button>
          <button aria-pressed={tab === 'progetti'} className={tab === 'progetti' ? 'on' : ''} onClick={() => setTab('progetti')}><span aria-hidden="true">✎</span> Progetti</button>
          <button aria-pressed={tab === 'remix'} className={tab === 'remix' ? 'on' : ''} onClick={() => setTab('remix')}><span aria-hidden="true">✦</span> Demo pronta</button>
        </nav>
        {loading && <p className="empty">{openId ? 'Riapro esattamente il tuo progetto…' : tab === 'remix' ? 'Riapro Demo pronta dove eri…' : 'Carico la tua libreria locale…'}</p>}
        {!loading && loadError && <div className="empty" role="alert"><strong>Non riesco a leggere la libreria locale.</strong>
          <p>{loadError}</p><button className="primary" onClick={() => { setLoading(true); load().catch(e => { setLoading(false); setLoadError((e as Error)?.message ?? String(e)); fail(e); }); }}>Riprova</button></div>}
        <div id="home-content" />

        {!loading && tab === 'beat' && <>
          <label className="upload"><span>+ Carica i tuoi beat</span>
            <small>Puoi sceglierne più di uno. Restano sul dispositivo, mai online.</small>
            <input type="file" accept="audio/*,.flac,.m4a" multiple
              onChange={e => { if (e.target.files) upload(e.target.files).catch(fail); e.target.value = ''; }} />
          </label>
          {!!beats.length && <div className="filters">
            <input className="grow" aria-label="Cerca beat" placeholder="Cerca beat…" value={beatQuery} onChange={e => setBeatQuery(e.target.value)} />
            <select aria-label="Cartella" value={folder} onChange={e => setFolder(e.target.value)}>{folders.map(f => <option key={f}>{f}</option>)}</select>
            <label className="check"><input type="checkbox" checked={onlyFav} onChange={e => setOnlyFav(e.target.checked)} /> Preferiti</label>
          </div>}
          {!beats.length && <div className="empty big-empty"><strong>Parti dal beat</strong><p>Carica il primo beat dalla tua libreria. Il progetto nasce sempre dalla base, così strofa e ritornello hanno subito il loro tempo.</p></div>}
          {!!beats.length && !shownBeats.length && <p className="empty">Nessun beat con questi filtri.</p>}
          <div className="cards">{shownBeats.map(b => {
            const linked = projects.filter(p => p.beatId === b.id).length;
            return <article className="item-card" key={b.id}>
              <div className="row spread">
                <div className="min0"><strong className="wrap">{b.name}</strong>
                  <small>{b.bpm} BPM stimati · {fmt(b.duration)} · {linked} progett{linked === 1 ? 'o' : 'i'} · {b.folder}</small></div>
                <button className={b.favorite ? 'fav on' : 'fav'} aria-label={b.favorite ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}
                  aria-pressed={b.favorite} onClick={() => saveBeat({ ...b, favorite: !b.favorite }).catch(fail)}>{b.favorite ? '★' : '☆'}</button>
              </div>
              <svg className="mini-wave" viewBox="0 0 240 44" preserveAspectRatio="none" aria-hidden="true">
                {b.peaks.map((v, i) => <rect key={i} x={i} y={22 - v * 20} width=".72" height={Math.max(1, v * 40)} />)}
              </svg>
              <button className="primary wide" disabled={!!busyAction} onClick={() => create(b).catch(fail)}>{busyAction === 'create' ? 'Creo progetto…' : 'Nuovo progetto su questo beat'}</button>
              <details className="beat-details"><summary>Nome, cartella, tag ed eliminazione</summary>
                <div className="settings-grid">
                  <label>Nome beat<input defaultValue={b.name} key={`n-${b.id}-${b.name}`}
                    onBlur={e => { const v = e.target.value.trim(); if (v && v !== b.name) saveBeat({ ...b, name: v }).catch(fail); }} /></label>
                  <label>Cartella<input defaultValue={b.folder} list="cartelle" key={`f-${b.id}-${b.folder}`}
                    onBlur={e => { const v = e.target.value.trim() || 'Senza cartella'; if (v !== b.folder) saveBeat({ ...b, folder: v }).catch(fail); }} /></label>
                  <label>Tag separati da virgola<input defaultValue={b.tags.join(', ')} key={`t-${b.id}-${b.tags.join(',')}`} placeholder="trap, dark, 140"
                    onBlur={e => saveBeat({ ...b, tags: e.target.value.split(',').map(t => t.trim()).filter(Boolean) }).catch(fail)} /></label>
                </div>
                <button className="danger-ghost" onClick={() => deleteBeat(b).catch(fail)}>Elimina beat</button>
              </details>
            </article>;
          })}</div>
          <datalist id="cartelle">{folders.filter(f => f !== 'Tutte').map(f => <option key={f} value={f} />)}</datalist>
        </>}
        {!loading && tab === 'progetti' && <>
          <div className="filters">
            <input className="grow" aria-label="Cerca progetti" placeholder="Cerca progetto…" value={projectQuery} onChange={e => setProjectQuery(e.target.value)} />
            <label className="upload-btn">Importa backup<input type="file" accept=".json,.zeno.json,.sedici.json,application/json"
              onChange={e => { const f = e.target.files?.[0]; if (f) importBackupFile(f).catch(fail); e.target.value = ''; }} /></label>
          </div>
          {!projects.length && <div className="empty big-empty"><strong>Nessun progetto ancora</strong><p>Scegli un beat dalla scheda Beat: testo e tracce vocali nasceranno già sul tempo giusto.</p></div>}
          {!!projects.length && !shownProjects.length && <p className="empty">Nessun progetto con questa ricerca.</p>}
          {!!autoBackups.length && <details className="auto-backups"><summary>Backup automatici locali ({autoBackups.length})</summary>
            <p className="hint">Snapshot sul telefono, massimo 5 per progetto. Il ripristino crea una copia e non sovrascrive il progetto attuale. Non è un backup cloud.</p>
            {autoBackups.slice(0, 12).map(record => <div className="row spread" key={record.id}>
              <span><strong>{record.data.title}</strong><small>{new Date(record.at).toLocaleString('it-IT')}</small></span>
              <button disabled={!!busyAction} onClick={() => restoreAutoBackup(record).catch(fail)}>{busyAction === 'restore' ? 'Ripristino…' : 'Ripristina come copia'}</button>
            </div>)}
          </details>}
          <div className="cards">{shownProjects.map(p => {
            const b = beats.find(x => x.id === p.beatId);
            const parsed = parseLyrics(p.text);
            const clips = p.tracks.reduce((n, t) => n + t.clips.length, 0);
            return <article className="item-card" key={p.id}>
              <strong className="wrap project-name">{p.title || 'Senza titolo'}</strong>
              <small>{b ? b.name : 'Beat mancante'} · {p.bpm} BPM{p.key ? ` · ${p.key}` : ''}</small>
              <div className="project-meta"><span>{parsed.bars} barre</span><span>{parsed.groups.length} gruppi</span><span>{clips} clip vocali</span>
                <span>{new Date(p.updatedAt).toLocaleDateString('it-IT')}</span></div>
              {!b && <div className="missing-beat" role="alert">
                <strong>Beat mancante:</strong> il progetto e il testo sono salvi, ma per aprirlo ricollega un beat dalla libreria.
                {!!beats.length && <label>Ricollega beat
                  <select defaultValue="" aria-label={`Ricollega beat a ${p.title}`}
                    onChange={e => {
                      const beatId = e.target.value; if (!beatId) return;
                      db.put({ ...p, beatId, updatedAt: Date.now() }).then(load)
                        .then(() => notice('Beat ricollegato: ora puoi aprire il progetto.')).catch(fail);
                    }}>
                    <option value="">Scegli un beat…</option>
                    {beats.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                  </select></label>}
                <button onClick={() => {
                  const blob = new Blob([`${p.title}\n\n${p.text}`], { type: 'text/plain;charset=utf-8' });
                  const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
                  a.download = `${p.title || 'progetto'}.txt`; a.click();
                  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                }}>Esporta testo</button>
              </div>}
              <div className="row">
                <button className="primary grow" disabled={!b} onClick={() => setOpen(p.id)}>{b ? 'Apri progetto' : 'Apri progetto (beat mancante)'}</button>
                <button disabled={!!busyAction} onClick={() => duplicate(p).catch(fail)}>{busyAction === 'duplicate' ? 'Duplico…' : 'Duplica'}</button>
                <button className="danger-ghost" onClick={() => {
                  if (!confirm(`Eliminare «${p.title}», versioni e registrazioni? Il beat resta in libreria.`)) return;
                  deleteProjectData(p).then(load).then(() => notice('Progetto eliminato.')).catch(fail);
                }}>Elimina</button>
              </div>
            </article>;
          })}</div>
        </>}
        <footer className="hint center">Attiva in background · stato sempre salvato · audio mai online</footer>
      </>}
    {remixMounted && <div hidden={!!openId || tab !== 'remix'} aria-hidden={!!openId || tab !== 'remix'}>
      <Suspense fallback={<p className="empty">Apro Demo pronta…</p>}><Remix fail={fail} notice={notice} initialFile={remixSharedFile}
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
