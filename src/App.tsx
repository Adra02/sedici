import { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Beat, Material, Project, RhymeEntry, Section, assistantSuggestions, barAt, barSeconds, duplicateProject,
  emptyMaterial, estimateBpm, filterBeats, filterProjects, lastWord, makeBackup, normalizeBeat, normalizeProject,
  parseBackup, parseImportedText, peaks, quartina, rhyme, searchRhymes, section, syllables, toText, uid,
} from './core';
import { Capacitor } from '@capacitor/core';
import { Share } from '@capacitor/share';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { ENGLISH_RAP_WORDS, RIMARIO_SOURCE, loadRimario } from './rimario';
import * as db from './db';
import './style.css';

type Version = { id: string; projectId: string; at: number; data: Project };
type Mode = 'scrivi' | 'struttura' | 'focus';
type Panel = 'materiale' | 'assistente' | 'rimario' | 'importa' | 'versioni' | null;
type Sel = { si: number; qi: number; i: number };
const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const safeName = (s: string) => (s || 'sedici').replace(/[^\wàèéìòù -]+/gi, '').trim().replace(/\s+/g, '-') || 'sedici';

async function deliverFile(name: string, content: string, mime: string) {
  if (Capacitor.isNativePlatform()) {
    const written = await Filesystem.writeFile({ path: name, data: content, directory: Directory.Cache, encoding: Encoding.UTF8 });
    await Share.share({ title: name, files: [written.uri] });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: mime }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
}

function Editor({ initial, beat, back, fail, notice }: {
  initial: Project; beat: Beat; back: () => void; fail: (e: unknown) => void; notice: (s: string) => void;
}) {
  const [p, setP] = useState<Project>(() => normalizeProject(initial));
  const [past, setPast] = useState<Project[]>([]);
  const [future, setFuture] = useState<Project[]>([]);
  const [versions, setVersions] = useState<Version[]>([]);
  const [mode, setMode] = useState<Mode>('scrivi');
  const [panel, setPanel] = useState<Panel>(null);
  const [sel, setSel] = useState<Sel>({ si: 0, qi: 0, i: 0 });
  const [focusQ, setFocusQ] = useState(0);
  const [time, setTime] = useState(0);
  const [loop, setLoop] = useState<number>();
  const [url, setUrl] = useState<string>();
  const [playing, setPlaying] = useState(false);
  const [saveState, setSaveState] = useState('Salvato');
  const [metro, setMetro] = useState(false);
  const [metroVol, setMetroVol] = useState(0.35);
  const [importText, setImportText] = useState('');
  const [importPreview, setImportPreview] = useState<Section[] | null>(null);
  const [rhymeIndex, setRhymeIndex] = useState<RhymeEntry[] | null>(null);
  const [rhymeQuery, setRhymeQuery] = useState('');
  const [includeEnglish, setIncludeEnglish] = useState(true);
  const [rhymeSyllables, setRhymeSyllables] = useState(0);
  const audio = useRef<HTMLAudioElement>(null);
  const firstSave = useRef(true);
  const bar = barSeconds(p.bpm);
  const flatQ = useMemo(() => p.sections.flatMap((s, si) => s.quartine.map((q, qi) => ({ s, si, q, qi }))), [p]);
  const selectedLine = p.sections[sel.si]?.quartine[sel.qi]?.[sel.i] ?? '';

  useEffect(() => { const u = URL.createObjectURL(beat.blob); setUrl(u); return () => URL.revokeObjectURL(u); }, [beat]);
  useEffect(() => {
    if (firstSave.current) { firstSave.current = false; return; }
    setSaveState('Salvataggio…');
    const id = setTimeout(() => db.put(p).then(() => setSaveState('Salvato')).catch(e => { setSaveState('Salvataggio non riuscito'); fail(e); }), 350);
    return () => clearTimeout(id);
  }, [p]);
  useEffect(() => {
    db.all<Version>('versions')
      .then(v => setVersions(v.filter(x => x.projectId === p.id).sort((a, b) => b.at - a.at))).catch(fail);
  }, [p.id]);

  useEffect(() => {
    let id = 0;
    const tick = () => {
      const a = audio.current;
      if (a) {
        const from = p.offset + (loop ?? 0) * 4 * bar;
        if (loop !== undefined && !a.paused && (a.currentTime >= from + 4 * bar || a.ended)) {
          a.currentTime = from;
          a.play().catch(fail);
        }
        setTime(a.currentTime);
      }
      id = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(id);
  }, [loop, bar, p.offset]);

  /* Metronomo: click Web Audio allineato a BPM e attacco dell'1; accento sulla prima battuta. */
  useEffect(() => {
    if (!metro) return;
    const ctx = new AudioContext();
    const beatDur = 60 / p.bpm;
    let lastBeat = -1;
    let nextStandalone = ctx.currentTime + 0.05;
    let standaloneCount = 0;
    const click = (when: number, accent: boolean) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain();
      osc.frequency.value = accent ? 1560 : 1040;
      gain.gain.setValueAtTime(metroVol * (accent ? 1 : 0.65), when);
      gain.gain.exponentialRampToValueAtTime(0.001, when + 0.055);
      osc.connect(gain).connect(ctx.destination);
      osc.start(when); osc.stop(when + 0.07);
    };
    const timer = setInterval(() => {
      const a = audio.current;
      if (a && !a.paused) {
        const pos = a.currentTime - p.offset;
        const idx = Math.ceil(pos / beatDur - 0.001);
        if (idx !== lastBeat) {
          const delay = Math.max(0, p.offset + idx * beatDur - a.currentTime);
          if (delay < 0.18) { click(ctx.currentTime + delay, ((idx % 4) + 4) % 4 === 0); lastBeat = idx; }
        }
      } else if (ctx.currentTime >= nextStandalone - 0.12) {
        click(Math.max(ctx.currentTime, nextStandalone), standaloneCount % 4 === 0);
        standaloneCount++; nextStandalone += beatDur;
        if (nextStandalone < ctx.currentTime) nextStandalone = ctx.currentTime + beatDur;
      }
    }, 25);
    return () => { clearInterval(timer); ctx.close().catch(() => {}); };
  }, [metro, p.bpm, p.offset, metroVol]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const a = audio.current;
      if (e.code !== 'Space' || !a || (e.target as HTMLElement).closest('input,button,select,textarea')) return;
      e.preventDefault();
      if (a.paused) a.play().catch(fail); else a.pause();
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, []);

  const snap = () => setPast(h => (h.at(-1) && JSON.stringify(h.at(-1)) === JSON.stringify(p) ? h : [...h.slice(-99), structuredClone(p)]));
  const edit = (fn: (d: Project) => void) => {
    const d = structuredClone(p); fn(d); d.updatedAt = Date.now(); setP(d); setFuture([]);
  };
  const change = (fn: (d: Project) => void) => { snap(); edit(fn); };
  const undo = () => {
    const last = past.at(-1); if (!last) return;
    setFuture(f => [structuredClone(p), ...f]); setP(last); setPast(past.slice(0, -1));
  };
  const redo = () => {
    const next = future[0]; if (!next) return;
    setPast(h => [...h, structuredClone(p)]); setP(next); setFuture(future.slice(1));
  };
  const seek = (t: number) => { setLoop(undefined); if (audio.current) audio.current.currentTime = Math.max(0, Math.min(t, beat.duration)); };
  const playLoop = (n: number) => {
    const a = audio.current; if (!a) return;
    a.currentTime = Math.max(0, p.offset + n * 4 * bar); setLoop(n); a.play().catch(fail);
  };
  const globalQ = (si: number, qi: number) => p.sections.slice(0, si).reduce((n, s) => n + s.quartine.length, 0) + qi;

  const saveVersion = async () => {
    const v: Version = { id: uid(), projectId: p.id, at: Date.now(), data: structuredClone(p) };
    await db.add('versions', v);
    setVersions(vs => [v, ...vs]);
    notice('Versione salvata in locale.');
  };
  const exportTxt = async () => {
    if (Capacitor.isNativePlatform()) { await Share.share({ title: p.title, text: toText(p) }); return; }
    await deliverFile(`${safeName(p.title)}.txt`, toText(p), 'text/plain;charset=utf-8');
  };
  const exportBackup = async () => {
    const backup = await makeBackup(p, beat);
    await deliverFile(`${safeName(p.title)}.sedici.json`, JSON.stringify(backup), 'application/json');
    notice('Backup con progetto e beat pronto.');
  };

  const ensureRimario = async () => {
    if (rhymeIndex) return rhymeIndex;
    const idx = await loadRimario(); setRhymeIndex(idx); return idx;
  };
  useEffect(() => {
    if (panel === 'rimario' || panel === 'assistente') ensureRimario().catch(fail);
  }, [panel]);
  const rhymeResults = useMemo(() => rhymeIndex
    ? searchRhymes(rhymeIndex, rhymeQuery || selectedLine, { includeEnglish, syllables: rhymeSyllables || undefined })
    : { exact: [], assonant: [] }, [rhymeIndex, rhymeQuery, selectedLine, includeEnglish, rhymeSyllables]);
  const suggestions = useMemo(() => assistantSuggestions(p, selectedLine,
    rhymeIndex ? searchRhymes(rhymeIndex, selectedLine, { includeEnglish: true, limit: 12 }).exact.map(e => e.word) : []),
  [p, selectedLine, rhymeIndex]);

  const applyRhyme = (word: string, replace: boolean) => {
    if (!p.sections[sel.si]?.quartine[sel.qi]) { notice('Tocca prima una barra, poi scegli la rima.'); return; }
    change(d => {
      const line = d.sections[sel.si].quartine[sel.qi][sel.i];
      d.sections[sel.si].quartine[sel.qi][sel.i] = replace && line.trim()
        ? line.replace(/\S+\s*$/, word) : `${line.trim()} ${word}`.trim();
    });
    notice(`«${word}» inserita nella barra selezionata.`);
  };

  const ends = p.sections.flatMap(s => s.quartine.flat()).map(rhyme);
  const tint = (line: string) => {
    const r = rhyme(line);
    return r && ends.filter(x => x === r).length > 1
      ? { borderColor: `hsl(${[...r].reduce((a, c) => a * 31 + c.charCodeAt(0), 7) % 360} 85% 66%)` } : undefined;
  };

  const lineRow = (si: number, qi: number, i: number, big = false) => {
    const n = globalQ(si, qi) * 4 + i + 1;
    const line = p.sections[si].quartine[qi][i];
    const active = sel.si === si && sel.qi === qi && sel.i === i;
    return <label className={`line${active ? ' active' : ''}${big ? ' big' : ''}`} key={i}>
      <b>{n}</b>
      <input value={line} style={tint(line)} aria-label={`Barra ${n}`} placeholder="Scrivi la barra…"
        onFocus={() => { snap(); setSel({ si, qi, i }); }}
        onChange={e => edit(d => { d.sections[si].quartine[qi][i] = e.target.value; })} />
      <small title="Sillabe (stima)">{syllables(line) || '–'}</small>
    </label>;
  };

  const quartinaCard = (si: number, qi: number) => {
    const n = globalQ(si, qi);
    return <div className={`q${loop === n ? ' on' : ''}`} key={qi}>
      <div className="qhead">
        <span>Quartina {n + 1} · barre {n * 4 + 1}–{n * 4 + 4}</span>
        <button className={loop === n ? 'chip on' : 'chip'} onClick={() => (loop === n ? setLoop(undefined) : playLoop(n))}>
          {loop === n ? '■ Ferma loop' : '↻ Loop'}
        </button>
      </div>
      {[0, 1, 2, 3].map(i => lineRow(si, qi, i))}
    </div>;
  };

  const materialFields: { key: keyof Material; label: string; hint: string }[] = [
    { key: 'filo', label: 'Filo del brano', hint: 'Di cosa parla, dall’inizio alla fine' },
    { key: 'immagini', label: 'Immagini raccolte', hint: 'Scene, oggetti, dettagli concreti' },
    { key: 'direzioni', label: 'Direzioni da sviluppare', hint: 'Angoli, contrasti, svolte' },
    { key: 'frasi', label: 'Frasi e punchline', hint: 'Una per riga' },
    { key: 'note', label: 'Note', hint: 'Tutto il resto' },
  ];

  return <div className="editor">
    <div className="topbar">
      <button className="ghost" onClick={back}>← Progetti</button>
      <span className="save">{saveState}</span>
      <button className="ghost" onClick={undo} disabled={!past.length}>Annulla</button>
      <button className="ghost" onClick={redo} disabled={!future.length}>Ripeti</button>
    </div>

    <input className="title" aria-label="Titolo" value={p.title} onFocus={snap}
      onChange={e => edit(d => { d.title = e.target.value; })} />
    <p className="beatline">Beat: <strong>{beat.name}</strong> · {fmt(beat.duration)} · prima il beat, poi il testo</p>

    <div className="card controls">
      <label>BPM
        <input type="number" min="40" max="240" step="0.5" key={p.bpm} defaultValue={p.bpm}
          onBlur={e => { const v = +e.target.value; if (v >= 40 && v <= 240 && v !== p.bpm) change(d => { d.bpm = v; }); }} />
      </label>
      <button className="chip" onClick={() => change(d => { d.bpm = Math.max(40, d.bpm / 2); })}>½</button>
      <button className="chip" onClick={() => change(d => { d.bpm = Math.min(240, d.bpm * 2); })}>×2</button>
      <label>Tonalità
        <input placeholder="es. La minore" value={p.key} onFocus={snap}
          onChange={e => edit(d => { d.key = e.target.value; })} />
      </label>
      <small className="wide">BPM stimato {beat.bpm}, confidenza {beat.confidence > 0.4 ? 'alta' : beat.confidence > 0.2 ? 'media' : 'bassa'}: controllalo a orecchio e correggilo se serve.</small>
    </div>

    <nav className="modes" aria-label="Modalità editor">
      {(['scrivi', 'struttura', 'focus'] as Mode[]).map(m =>
        <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
          {m === 'scrivi' ? '✎ Scrivi' : m === 'struttura' ? '▦ Struttura' : '◎ Focus'}
        </button>)}
    </nav>
    <datalist id="tipi">{['Intro', 'Strofa', 'Pre-ritornello', 'Ritornello', 'Bridge', 'Outro'].map(t => <option key={t} value={t} />)}</datalist>

    {mode === 'scrivi' && p.sections.map((s, si) => <section className="card section" key={s.id}>
      <div className="row">
        <input className="section-name" aria-label="Nome sezione" list="tipi" value={s.name} onFocus={snap}
          onChange={e => edit(d => { d.sections[si].name = e.target.value; })} />
        <button className="chip" onClick={() => change(d => { d.sections.splice(si + 1, 0, { ...structuredClone(d.sections[si]), id: uid() }); })}>Duplica</button>
        <button className="chip danger" onClick={() => confirm('Eliminare la sezione? Puoi annullare.') && change(d => { d.sections.splice(si, 1); })}>Elimina</button>
      </div>
      {s.quartine.map((_, qi) => quartinaCard(si, qi))}
      <button className="add" onClick={() => change(d => { d.sections[si].quartine.push(quartina()); })}>+ Quartina</button>
    </section>)}
    {mode === 'scrivi' && <button className="add big" onClick={() => change(d => { d.sections.push(section('Ritornello')); })}>+ Aggiungi sezione</button>}

    {mode === 'struttura' && <div>
      <p className="hint">Panoramica del brano: sposta, duplica o elimina sezioni e quartine, poi torna a Scrivi.</p>
      {p.sections.map((s, si) => {
        const bars = s.quartine.length * 4;
        const filled = s.quartine.flat().filter(l => l.trim()).length;
        return <section className="card section" key={s.id}>
          <div className="row spread">
            <div><strong>{s.name}</strong><small>{bars} barre · {filled}/{bars} scritte · barre {globalQ(si, 0) * 4 + 1}–{globalQ(si, 0) * 4 + bars}</small></div>
            <div className="row tight">
              <button className="chip" disabled={!si} aria-label="Sposta sezione su" onClick={() => change(d => { d.sections.splice(si - 1, 0, ...d.sections.splice(si, 1)); })}>↑</button>
              <button className="chip" disabled={si === p.sections.length - 1} aria-label="Sposta sezione giù" onClick={() => change(d => { d.sections.splice(si + 1, 0, ...d.sections.splice(si, 1)); })}>↓</button>
              <button className="chip" onClick={() => { setMode('scrivi'); }}>Scrivi</button>
            </div>
          </div>
          <div className="progress"><span style={{ width: `${bars ? (filled / bars) * 100 : 0}%` }} /></div>
          {s.quartine.map((q, qi) => <div className="struct-q" key={qi}>
            <span>Q{globalQ(si, qi) + 1}: {q.find(l => l.trim()) || 'vuota'}</span>
            <span className="row tight">
              <button className="chip" disabled={!qi} aria-label="Sposta quartina su" onClick={() => change(d => { d.sections[si].quartine.splice(qi - 1, 0, ...d.sections[si].quartine.splice(qi, 1)); })}>↑</button>
              <button className="chip" disabled={qi === s.quartine.length - 1} aria-label="Sposta quartina giù" onClick={() => change(d => { d.sections[si].quartine.splice(qi + 1, 0, ...d.sections[si].quartine.splice(qi, 1)); })}>↓</button>
              <button className="chip" onClick={() => change(d => { d.sections[si].quartine.splice(qi + 1, 0, [...d.sections[si].quartine[qi]]); })}>Duplica</button>
              <button className="chip danger" onClick={() => confirm('Eliminare la quartina? Puoi annullare.') && change(d => { d.sections[si].quartine.splice(qi, 1); })}>Elimina</button>
            </span>
          </div>)}
          <button className="add" onClick={() => change(d => { d.sections[si].quartine.push(quartina()); })}>+ Quartina</button>
        </section>;
      })}
      <button className="add big" onClick={() => change(d => { d.sections.push(section('Strofa')); })}>+ Aggiungi sezione</button>
    </div>}

    {mode === 'focus' && flatQ.length > 0 && (() => {
      const cur = flatQ[Math.min(focusQ, flatQ.length - 1)];
      const n = globalQ(cur.si, cur.qi);
      return <section className="card focus">
        <p className="hint">{cur.s.name} · quartina {n + 1} di {flatQ.length} · barre {n * 4 + 1}–{n * 4 + 4}</p>
        {[0, 1, 2, 3].map(i => lineRow(cur.si, cur.qi, i, true))}
        <div className="row spread">
          <button disabled={focusQ <= 0} onClick={() => setFocusQ(focusQ - 1)}>← Prima</button>
          <button className={loop === n ? 'primary on' : 'primary'} onClick={() => (loop === n ? setLoop(undefined) : playLoop(n))}>
            {loop === n ? '■ Ferma loop' : '↻ Loop quartina'}
          </button>
          <button disabled={focusQ >= flatQ.length - 1} onClick={() => setFocusQ(focusQ + 1)}>Dopo →</button>
        </div>
      </section>;
    })()}

    <nav className="panels" aria-label="Strumenti di scrittura">
      {([['materiale', 'Materiale'], ['assistente', 'Assistente'], ['rimario', 'Rimario'], ['importa', 'Importa testo'], ['versioni', 'Versioni e backup']] as [Panel, string][])
        .map(([key, label]) => <button key={label} className={panel === key ? 'chip on' : 'chip'}
          onClick={() => setPanel(panel === key ? null : key)}>{label}</button>)}
    </nav>

    {panel === 'materiale' && <section className="card">
      <h2>Materiale del brano</h2>
      {materialFields.map(f => <label className="field" key={f.key}>{f.label}<small>{f.hint}</small>
        <textarea rows={3} value={p.material[f.key]} onFocus={snap}
          onChange={e => edit(d => { d.material[f.key] = e.target.value; })} />
      </label>)}
    </section>}

    {panel === 'assistente' && <section className="card">
      <h2>Assistente locale guidato</h2>
      <p className="hint">Non è un’AI e non scrive al posto tuo: usa materiale, sillabe, struttura e rimario, tutto sul dispositivo. Nessun testo viene inviato fuori.</p>
      <p className="hint">Barra selezionata: <strong>{selectedLine.trim() || 'nessuna (tocca una barra)'}</strong></p>
      {suggestions.map(s => <article className="suggestion" key={s.title}><strong>{s.title}</strong><p>{s.body}</p></article>)}
    </section>}

    {panel === 'rimario' && <section className="card">
      <h2>Rimario offline</h2>
      <p className="hint">{rhymeIndex ? `${rhymeIndex.length.toLocaleString('it-IT')} parole reali nell’indice` : 'Carico l’indice…'} · rime per suono approssimato, non solo grafia.</p>
      <div className="row">
        <input className="grow" aria-label="Parola da rimare" placeholder={lastWord(selectedLine) || 'Parola da rimare'}
          value={rhymeQuery} onChange={e => setRhymeQuery(e.target.value)} />
        <select aria-label="Sillabe" value={rhymeSyllables} onChange={e => setRhymeSyllables(+e.target.value)}>
          <option value={0}>Sillabe: tutte</option>
          {[1, 2, 3, 4, 5, 6].map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <label className="check"><input type="checkbox" checked={includeEnglish} onChange={e => setIncludeEnglish(e.target.checked)} /> Inglesismi</label>
      </div>
      <h3>Rime</h3>
      <div className="words">{rhymeResults.exact.map(e =>
        <button key={e.word} className="word" title="Sostituisci l’ultima parola della barra selezionata"
          onClick={() => applyRhyme(e.word, true)}>{e.word}{e.english ? ' 🇬🇧' : ''}<small>{e.syllables}</small></button>)}
        {!rhymeResults.exact.length && <span className="hint">Nessuna rima piena: prova le assonanze.</span>}</div>
      <h3>Assonanze</h3>
      <div className="words">{rhymeResults.assonant.map(e =>
        <button key={e.word} className="word alt" onClick={() => applyRhyme(e.word, true)}>{e.word}{e.english ? ' 🇬🇧' : ''}<small>{e.syllables}</small></button>)}
        {!rhymeResults.assonant.length && <span className="hint">Nessuna assonanza trovata.</span>}</div>
      <p className="hint">Tocca una parola per sostituire l’ultima della barra selezionata (puoi annullare). {RIMARIO_SOURCE} Inglesismi curati: {ENGLISH_RAP_WORDS.length} termini prima della deduplica.</p>
    </section>}

    {panel === 'importa' && <section className="card">
      <h2>Importa testo sul beat</h2>
      <p className="hint">Il beat è già scelto, quindi ora il testo si divide in sezioni e quartine. Usa righe come [Strofa], [Ritornello] o Strofa: per separare le sezioni. Prima vedi l’anteprima, poi decidi.</p>
      <label className="upload small">Carica file TXT
        <input type="file" accept=".txt,text/plain" onChange={e => {
          const f = e.target.files?.[0]; if (!f) return;
          f.text().then(t => { setImportText(t); setImportPreview(parseImportedText(t)); }).catch(fail);
        }} />
      </label>
      <textarea className="import" rows={9} aria-label="Testo da importare" placeholder={'[Strofa]\nprima barra\nseconda barra\n…'}
        value={importText} onChange={e => { setImportText(e.target.value); setImportPreview(e.target.value.trim() ? parseImportedText(e.target.value) : null); }} />
      {importPreview && <div className="preview">
        <strong>Anteprima:</strong>
        {importPreview.map(s => <p key={s.id}>{s.name}: {s.quartine.length} quartine, {s.quartine.flat().filter(l => l.trim()).length} barre scritte</p>)}
        <div className="row">
          <button className="primary" onClick={() => { change(d => { d.sections.push(...structuredClone(importPreview).map(s => ({ ...s, id: uid() }))); }); notice('Testo importato in coda.'); }}>Aggiungi in coda</button>
          <button onClick={() => confirm('Sostituire tutto il testo attuale? Puoi annullare.') &&
            change(d => { d.sections = structuredClone(importPreview).map(s => ({ ...s, id: uid() })); })}>Sostituisci tutto</button>
        </div>
      </div>}
    </section>}

    {panel === 'versioni' && <section className="card">
      <h2>Versioni e backup</h2>
      <div className="row">
        <button className="primary" onClick={() => saveVersion().catch(fail)}>Salva versione</button>
        <button onClick={() => exportTxt().catch(fail)}>{Capacitor.isNativePlatform() ? 'Condividi testo' : 'Esporta TXT'}</button>
        <button onClick={() => exportBackup().catch(fail)}>Backup progetto + beat</button>
      </div>
      {!versions.length && <p className="hint">Nessuna versione salvata. Il salvataggio automatico locale è sempre attivo.</p>}
      <ul className="plain">{versions.map(v => <li key={v.id}>
        <span>{new Date(v.at).toLocaleString('it-IT')}</span>
        <span className="row tight">
          <button className="chip" onClick={() => { snap(); setP(normalizeProject({ ...structuredClone(v.data), updatedAt: Date.now() })); notice('Versione ripristinata.'); }}>Ripristina</button>
          <button className="chip danger" onClick={() => confirm('Eliminare questa versione?') &&
            db.remove('versions', v.id).then(() => setVersions(vs => vs.filter(x => x.id !== v.id))).catch(fail)}>Elimina</button>
        </span>
      </li>)}</ul>
    </section>}

    <div className="player">
      <audio ref={audio} src={url} preload="metadata" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
      <svg viewBox="0 0 240 60" preserveAspectRatio="none" aria-hidden="true" onClick={e => {
        const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
        seek(((e.clientX - r.left) / r.width) * beat.duration);
      }}>
        {beat.peaks.map((v, i) => <rect key={i} x={i} y={30 - v * 29} width=".7" height={Math.max(1, v * 58)}
          className={(i / 240) * beat.duration <= time ? 'played' : ''} />)}
        <line x1={(time / beat.duration) * 240} x2={(time / beat.duration) * 240} y1="0" y2="60" />
      </svg>
      <input type="range" aria-label="Posizione nel beat" min="0" max={beat.duration} step="0.01" value={Math.min(time, beat.duration)}
        onChange={e => seek(+e.target.value)} />
      <div className="row player-row">
        <button className="play" aria-label={playing ? 'Pausa' : 'Play'} onClick={() => {
          const a = audio.current; if (!a) return;
          if (a.paused) a.play().catch(fail); else a.pause();
        }}>{playing ? '❚❚' : '▶'}</button>
        {[-4, -1, 1, 4].map(n => <button className="chip" key={n} aria-label={`${n} barre`} onClick={() => seek(time + n * bar)}>{n > 0 ? '+' : ''}{n}</button>)}
        <button className="chip" onClick={() => change(d => { d.offset = time; })}>L’1 è qui</button>
        <button className={metro ? 'chip on' : 'chip'} aria-pressed={metro} onClick={() => setMetro(!metro)}>Metronomo</button>
        <span className="pos">Barra {time < p.offset ? '–' : barAt(time, p.bpm, p.offset)} · {fmt(time)}/{fmt(beat.duration)}</span>
      </div>
      <div className="row player-row small-row">
        <label>Volume beat <input type="range" aria-label="Volume beat" min="0" max="1" step="0.05" defaultValue="1"
          onChange={e => { if (audio.current) audio.current.volume = +e.target.value; }} /></label>
        <label>Click <input type="range" aria-label="Volume metronomo" min="0" max="1" step="0.05" value={metroVol}
          onChange={e => setMetroVol(+e.target.value)} /></label>
        {loop !== undefined && <span className="loopbadge">Loop quartina {loop + 1}</span>}
      </div>
    </div>
  </div>;
}

function App() {
  const [beats, setBeats] = useState<Beat[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [openId, setOpen] = useState<string>();
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  const [tab, setTab] = useState<'beat' | 'progetti'>('beat');
  const [beatQuery, setBeatQuery] = useState('');
  const [folder, setFolder] = useState('Tutte');
  const [onlyFav, setOnlyFav] = useState(false);
  const [projectQuery, setProjectQuery] = useState('');
  const fail = (e: unknown) => setMsg((e as Error)?.name === 'QuotaExceededError'
    ? 'Spazio esaurito sul dispositivo: esporta backup e testi, poi libera memoria.'
    : `Operazione non riuscita: ${(e as Error)?.message ?? e}`);
  const notice = (s: string) => { setOk(s); setMsg(''); };
  const load = async () => {
    setBeats((await db.all<Beat>('beats')).map(normalizeBeat));
    setProjects((await db.all<Project>('projects')).map(normalizeProject));
  };
  useEffect(() => { navigator.storage?.persist?.().catch(() => {}); load().catch(fail); }, []);

  async function upload(files: FileList) {
    const ctx = new AudioContext();
    let added = 0;
    for (const f of files) {
      try {
        setMsg(`Analizzo ${f.name}…`);
        const buf = await f.arrayBuffer();
        const id = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', buf)),
          b => b.toString(16).padStart(2, '0')).join('');
        if ((await db.all<Beat>('beats')).some(b => b.id === id)) { setMsg(`${f.name} è già in libreria.`); continue; }
        const a = await ctx.decodeAudioData(buf.slice(0));
        const x = a.getChannelData(0);
        await db.add('beats', normalizeBeat({
          id, name: f.name, blob: f, duration: a.duration, peaks: peaks(x),
          favorite: false, folder: 'Senza cartella', tags: [], createdAt: Date.now(), ...estimateBpm(x, a.sampleRate),
        }));
        added++;
      } catch (e) { fail(e); }
    }
    await ctx.close().catch(() => {});
    await load();
    if (added) notice(added === 1 ? 'Beat aggiunto alla libreria.' : `${added} beat aggiunti alla libreria.`);
  }

  async function create(b: Beat) {
    const now = Date.now();
    const p: Project = {
      id: uid(), title: b.name.replace(/\.[^.]+$/, ''), beatId: b.id, bpm: b.bpm, offset: 0, key: '',
      sections: [section('Strofa')], material: emptyMaterial(), createdAt: now, updatedAt: now,
    };
    await db.put(p);
    await load();
    setOpen(p.id);
  }

  async function saveBeat(b: Beat) {
    await db.putIn('beats', b);
    setBeats(bs => bs.map(x => (x.id === b.id ? b : x)));
  }
  async function deleteBeat(b: Beat) {
    const linked = projects.filter(p => p.beatId === b.id);
    const question = linked.length
      ? `«${b.name}» è usato da ${linked.length} progett${linked.length === 1 ? 'o' : 'i'} (${linked.map(p => p.title).join(', ')}). Eliminare beat E progetti collegati? Non si può annullare.`
      : `Eliminare «${b.name}» dalla libreria? Non si può annullare.`;
    if (!confirm(question)) return;
    for (const p of linked) {
      await db.remove('projects', p.id);
      const vs = await db.all<Version>('versions');
      for (const v of vs.filter(v => v.projectId === p.id)) await db.remove('versions', v.id);
    }
    await db.remove('beats', b.id);
    await load();
    notice('Beat eliminato.');
  }
  async function importBackupFile(f: File) {
    const { project, beat } = parseBackup(await f.text());
    const existing = (await db.all<Beat>('beats')).find(b => b.id === beat.id);
    if (!existing) await db.add('beats', beat);
    await db.put(project);
    await load();
    notice(`Backup importato: «${project.title}».`);
    setOpen(project.id);
  }

  const current = projects.find(x => x.id === openId);
  const beat = current && beats.find(b => b.id === current.beatId);
  const folders = ['Tutte', ...Array.from(new Set(beats.map(b => b.folder))).sort((a, b) => a.localeCompare(b, 'it'))];
  const shownBeats = filterBeats(beats, beatQuery, folder, onlyFav);
  const shownProjects = filterProjects(projects, projectQuery);

  return <main>
    {msg && <p className="alert" role="alert">{msg}</p>}
    {ok && <p className="notice" role="status">{ok}</p>}
    {current && beat
      ? <Editor key={current.id} initial={current} beat={beat} fail={fail} notice={notice}
          back={() => { setOpen(undefined); load().catch(fail); }} />
      : <>
        <header className="hero">
          <p className="eyebrow">Studio di scrittura personale</p>
          <h1>Sedici</h1>
          <p>Prima il beat, poi le barre. Beat, testi e versioni restano su questo dispositivo.</p>
          <div className="stats">
            <span><strong>{beats.length}</strong> beat</span>
            <span><strong>{projects.length}</strong> progetti</span>
            <span><strong>{beats.filter(b => b.favorite).length}</strong> preferiti</span>
          </div>
        </header>

        <nav className="modes" aria-label="Sezioni">
          <button className={tab === 'beat' ? 'on' : ''} onClick={() => setTab('beat')}>♪ Libreria beat</button>
          <button className={tab === 'progetti' ? 'on' : ''} onClick={() => setTab('progetti')}>✎ Progetti</button>
        </nav>

        {tab === 'beat' && <>
          <label className="upload">+ Carica i tuoi beat
            <small>Puoi sceglierne più di uno. Non vengono caricati online.</small>
            <input type="file" accept="audio/*,.flac,.m4a" multiple
              onChange={e => { if (e.target.files) upload(e.target.files).catch(fail); e.target.value = ''; }} />
          </label>
          <div className="card filters">
            <input className="grow" aria-label="Cerca beat" placeholder="Cerca nome, cartella, tag o BPM…"
              value={beatQuery} onChange={e => setBeatQuery(e.target.value)} />
            <select aria-label="Cartella" value={folder} onChange={e => setFolder(e.target.value)}>
              {folders.map(f => <option key={f}>{f}</option>)}
            </select>
            <label className="check"><input type="checkbox" checked={onlyFav} onChange={e => setOnlyFav(e.target.checked)} /> Solo preferiti</label>
          </div>
          {!beats.length && <p className="empty">Ancora nessun beat: caricane uno per iniziare. Il progetto nasce sempre dal beat.</p>}
          {!!beats.length && !shownBeats.length && <p className="empty">Nessun beat con questi filtri.</p>}
          <div className="cards">{shownBeats.map(b => {
            const linked = projects.filter(p => p.beatId === b.id).length;
            return <article className="card beat-card" key={b.id}>
              <div className="row spread">
                <div className="min0">
                  <strong className="wrap">{b.name}</strong>
                  <small>{b.bpm} BPM stimati · {fmt(b.duration)} · {linked} progett{linked === 1 ? 'o' : 'i'}</small>
                </div>
                <button className={b.favorite ? 'fav on' : 'fav'} aria-label={b.favorite ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}
                  aria-pressed={b.favorite} onClick={() => saveBeat({ ...b, favorite: !b.favorite }).catch(fail)}>
                  {b.favorite ? '★' : '☆'}
                </button>
              </div>
              <svg className="mini-wave" viewBox="0 0 240 40" preserveAspectRatio="none" aria-hidden="true">
                {b.peaks.map((v, i) => <rect key={i} x={i} y={20 - v * 19} width=".7" height={Math.max(1, v * 38)} />)}
              </svg>
              <div className="grid2">
                <label>Nome beat
                  <input defaultValue={b.name} key={`n-${b.id}-${b.name}`}
                    onBlur={e => { const v = e.target.value.trim(); if (v && v !== b.name) saveBeat({ ...b, name: v }).catch(fail); }} />
                </label>
                <label>Cartella
                  <input defaultValue={b.folder} list="cartelle" key={`f-${b.id}-${b.folder}`}
                    onBlur={e => { const v = e.target.value.trim() || 'Senza cartella'; if (v !== b.folder) saveBeat({ ...b, folder: v }).catch(fail); }} />
                </label>
                <label>Tag (separati da virgola)
                  <input defaultValue={b.tags.join(', ')} key={`t-${b.id}-${b.tags.join(',')}`} placeholder="trap, dark, 140"
                    onBlur={e => saveBeat({ ...b, tags: e.target.value.split(',').map(t => t.trim()).filter(Boolean) }).catch(fail)} />
                </label>
              </div>
              <div className="row spread">
                <button className="primary" onClick={() => create(b).catch(fail)}>Nuovo progetto</button>
                <button className="danger-ghost" onClick={() => deleteBeat(b).catch(fail)}>Elimina beat</button>
              </div>
            </article>;
          })}</div>
          <datalist id="cartelle">{folders.filter(f => f !== 'Tutte').map(f => <option key={f} value={f} />)}</datalist>
        </>}

        {tab === 'progetti' && <>
          <div className="card filters">
            <input className="grow" aria-label="Cerca progetti" placeholder="Cerca titolo, tonalità o sezione…"
              value={projectQuery} onChange={e => setProjectQuery(e.target.value)} />
            <label className="upload small">Importa backup
              <input type="file" accept=".json,.sedici.json,application/json"
                onChange={e => { const f = e.target.files?.[0]; if (f) importBackupFile(f).catch(fail); e.target.value = ''; }} />
            </label>
          </div>
          {!projects.length && <p className="empty">Nessun progetto: scegli un beat dalla libreria e crea il primo.</p>}
          {!!projects.length && !shownProjects.length && <p className="empty">Nessun progetto con questa ricerca.</p>}
          <div className="cards">{shownProjects.map(p => {
            const b = beats.find(x => x.id === p.beatId);
            const bars = p.sections.flatMap(s => s.quartine.flat());
            return <article className="card" key={p.id}>
              <div className="row spread">
                <div className="min0">
                  <strong className="wrap">{p.title || 'Senza titolo'}</strong>
                  <small>{b ? b.name : 'Beat mancante'} · {p.bpm} BPM{p.key ? ` · ${p.key}` : ''}</small>
                  <small>{bars.filter(l => l.trim()).length}/{bars.length} barre · aggiornato {new Date(p.updatedAt).toLocaleDateString('it-IT')}</small>
                </div>
              </div>
              <div className="progress"><span style={{ width: `${bars.length ? (bars.filter(l => l.trim()).length / bars.length) * 100 : 0}%` }} /></div>
              <div className="row">
                <button className="primary" disabled={!b} onClick={() => setOpen(p.id)}>Apri</button>
                <button onClick={() => db.put(duplicateProject(p)).then(load).then(() => notice('Progetto duplicato.')).catch(fail)}>Duplica</button>
                <button className="danger-ghost" onClick={() => {
                  if (!confirm(`Eliminare «${p.title}» e le sue versioni? Il beat resta in libreria.`)) return;
                  (async () => {
                    await db.remove('projects', p.id);
                    const vs = await db.all<Version>('versions');
                    for (const v of vs.filter(v => v.projectId === p.id)) await db.remove('versions', v.id);
                    await load(); notice('Progetto eliminato.');
                  })().catch(fail);
                }}>Elimina</button>
              </div>
            </article>;
          })}</div>
        </>}
        <footer className="hint center">Dati locali, nessuna chiave API nel client, nessun invio online dei testi.</footer>
      </>}
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
