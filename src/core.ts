export type Section = { id: string; name: string; quartine: string[][] };
export type Material = { filo: string; immagini: string; direzioni: string; frasi: string; note: string };
export type Project = {
  id: string; title: string; beatId: string; bpm: number; offset: number; key: string;
  sections: Section[]; material: Material; createdAt: number; updatedAt: number;
};
export type Beat = {
  id: string; name: string; blob: Blob; duration: number; bpm: number; confidence: number; peaks: number[];
  favorite: boolean; folder: string; tags: string[]; createdAt: number;
};
export const emptyMaterial = (): Material => ({ filo: '', immagini: '', direzioni: '', frasi: '', note: '' });
export const uid = (): string => crypto.randomUUID();
export const quartina = () => ['', '', '', ''];
export const section = (name: string): Section => ({ id: uid(), name, quartine: [quartina()] });
export const barSeconds = (bpm: number) => 240 / bpm;
export const barAt = (t: number, bpm: number, offset: number) => Math.floor((t - offset) / barSeconds(bpm)) + 1;
export const toText = (p: Project) => p.title + '\n\n' + p.sections.map(s => `[${s.name}]\n` + s.quartine.map(q => q.join('\n')).join('\n\n')).join('\n\n');

export function normalizeProject(p: Partial<Project> & Pick<Project, 'id' | 'title' | 'beatId' | 'bpm' | 'offset' | 'key' | 'sections'>): Project {
  const now = Date.now();
  return { ...p, material: { ...emptyMaterial(), ...(p.material ?? {}) }, createdAt: p.createdAt ?? now, updatedAt: p.updatedAt ?? p.createdAt ?? now };
}
export function normalizeBeat(b: Beat): Beat {
  return { ...b, favorite: !!b.favorite, folder: b.folder ?? 'Senza cartella', tags: Array.isArray(b.tags) ? b.tags : [], createdAt: b.createdAt ?? 0 };
}
export function duplicateProject(p: Project): Project {
  const now = Date.now();
  return { ...structuredClone(p), id: uid(), title: `${p.title || 'Senza titolo'} (copia)`, createdAt: now, updatedAt: now,
    sections: p.sections.map(s => ({ ...structuredClone(s), id: uid() })) };
}

export function syllables(line: string) {
  let n = 0;
  for (const g of line.toLowerCase().match(/[aeiouàèéìíòóùúy]+/g) ?? [])
    n += 1 + (g.match(/[aeoàèéòóìù](?=[aeoàèéòóìù])/g)?.length ?? 0);
  return n;
}
export function peaks(x: Float32Array, n = 240) {
  const size = Math.max(1, Math.floor(x.length / n));
  return Array.from({ length: n }, (_, i) => {
    let m = 0;
    for (let j = i * size; j < Math.min((i + 1) * size, x.length); j++) m = Math.max(m, Math.abs(x[j]));
    return m;
  });
}
export function estimateBpm(x: Float32Array, rate: number) {
  const hop = 256, frames = Math.floor(x.length / hop);
  const env = new Float64Array(frames);
  for (let i = 0; i < frames; i++) {
    let e = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) e += x[j] * x[j];
    env[i] = Math.sqrt(e / hop);
  }
  const rise = env.map((v, i) => Math.max(0, v - (env[i - 1] ?? 0)));
  const on = rise.map((v, i) => (rise[i - 1] ?? 0) / 2 + v + (rise[i + 1] ?? 0) / 2);
  const at = (lag: number) => {
    const k = Math.floor(lag), f = lag - k;
    let s = 0;
    for (let i = 0; i + k + 1 < frames; i++) s += on[i] * (on[i + k] * (1 - f) + on[i + k + 1] * f);
    return s;
  };
  const zero = at(0);
  let bpm = 130, best = 0, raw = 0;
  for (let b = 70; b <= 180; b += 0.5) {
    const r = at((60 * rate) / hop / b);
    const score = r * Math.exp(-0.5 * (Math.log2(b / 130) / 0.9) ** 2);
    if (score > best) { best = score; bpm = b; raw = r; }
  }
  return { bpm, confidence: zero ? Math.min(1, raw / zero) : 0 };
}

/* ---------- Rime per suono approssimato ---------- */
export const cleanWord = (w: string) => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z'-]/g, '').replace(/^'+|'+$/g, '');
export const lastWord = (line: string) => cleanWord(line.trim().split(/\s+/).pop() ?? '');

/** Trascrizione fonetica semplificata: meglio della sola grafia, non è IPA. */
export function phonetic(word: string, english = false): string {
  let w = cleanWord(word).replace(/[-']/g, '');
  if (!w) return '';
  if (english) {
    w = w
      .replace(/tion$/g, 'scion').replace(/sion$/g, 'scion').replace(/ture$/g, 'ciur')
      .replace(/ight/g, 'ait').replace(/eigh/g, 'ei').replace(/igh/g, 'ai')
      .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/qu/g, 'kw').replace(/x/g, 'ks')
      .replace(/ch/g, 'c').replace(/sh/g, 'sc').replace(/th/g, 't').replace(/wh/g, 'u')
      .replace(/ea/g, 'i').replace(/ee/g, 'i').replace(/oo/g, 'u')
      .replace(/ow$/g, 'O').replace(/ow/g, 'U').replace(/ou/g, 'U').replace(/oa/g, 'O')
      .replace(/ay/g, 'E').replace(/ey/g, 'E').replace(/ai/g, 'A').replace(/oi/g, 'Y').replace(/oy/g, 'Y')
      .replace(/o$/g, 'O').replace(/y$/g, 'i')
      .replace(/e$/g, '').replace(/h/g, '');
  } else {
    w = w
      .replace(/gli/g, 'li').replace(/gn/g, 'ni')
      .replace(/che/g, 'ke').replace(/chi/g, 'ki').replace(/ghe/g, 'ge').replace(/ghi/g, 'gi')
      .replace(/qu/g, 'kw').replace(/([iu])([aeo])/g, '$2').replace(/h/g, '').replace(/z/g, 'ts').replace(/x/g, 'ks').replace(/y/g, 'i').replace(/j/g, 'i').replace(/w/g, 'u');
  }
  return w.replace(/(.)\1+/g, '$1');
}
const VOWELS = 'aeiouAEOUY';
/** Chiave di rima: dalla vocale della penultima sillaba (accento italiano più comune). */
export function rhymeKey(word: string, english = false): string {
  const p = phonetic(word, english);
  const groups: number[] = [];
  for (let i = 0; i < p.length; i++) if (VOWELS.includes(p[i]) && !VOWELS.includes(p[i - 1] ?? '')) groups.push(i);
  if (!groups.length) return p;
  const start = groups.length >= 2 ? groups[groups.length - 2] : groups[0];
  return p.slice(start);
}
export const rhyme = (line: string) => rhymeKey(lastWord(line));
export const assonanceKey = (word: string, english = false) => rhymeKey(word, english).replace(/[^aeiouAEOUY]/g, '');

export type RhymeEntry = { word: string; english: boolean; syllables: number; key: string; assonance: string };
export function buildRhymeIndex(italian: string[], english: string[]): RhymeEntry[] {
  const seen = new Set<string>(); const out: RhymeEntry[] = [];
  const add = (raw: string, eng: boolean) => {
    const word = cleanWord(raw);
    if (word.length < 3 || seen.has(word)) return;
    seen.add(word);
    out.push({ word, english: eng, syllables: Math.max(1, syllables(word)), key: rhymeKey(word, eng), assonance: assonanceKey(word, eng) });
  };
  italian.forEach(w => add(w, false));
  english.forEach(w => add(w, true));
  return out;
}
export function searchRhymes(index: RhymeEntry[], query: string, opts: { includeEnglish?: boolean; syllables?: number; limit?: number } = {}) {
  const q = lastWord(query);
  if (!q) return { exact: [] as RhymeEntry[], assonant: [] as RhymeEntry[] };
  const isEnglish = index.some(e => e.english && e.word === q);
  const key = rhymeKey(q, isEnglish), ass = assonanceKey(q, isEnglish), limit = opts.limit ?? 80;
  const ok = (e: RhymeEntry) => e.word !== q && (opts.includeEnglish !== false || !e.english) && (!opts.syllables || e.syllables === opts.syllables);
  const exact = index.filter(e => ok(e) && e.key === key).slice(0, limit);
  const exactWords = new Set(exact.map(e => e.word));
  const assonant = index.filter(e => ok(e) && !exactWords.has(e.word) && e.assonance === ass && ass.length >= 2).slice(0, limit);
  return { exact, assonant };
}

/* ---------- Import testo (solo dopo il beat) ---------- */
const SECTION_RE = /^(intro|strofa|ritornello|bridge|outro|pre[-\s]?ritornello|hook|verse|chorus)(\s*\d+)?$/i;
export function parseImportedText(text: string): Section[] {
  const sections: Section[] = [];
  let current: Section | null = null; let lines: string[] = [];
  const flush = () => {
    if (!current) { if (!lines.some(l => l.trim())) { lines = []; return; } current = section('Strofa'); sections.push(current); }
    const clean = lines.map(l => l.trim());
    while (clean.length && !clean[clean.length - 1]) clean.pop();
    current.quartine = [];
    for (let i = 0; i < clean.length; i += 4) current.quartine.push([...clean.slice(i, i + 4), '', '', '', ''].slice(0, 4));
    if (!current.quartine.length) current.quartine = [quartina()];
    lines = [];
  };
  for (const raw of text.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const bracket = line.match(/^\[(.+)\]$/);
    const name = bracket?.[1]?.trim() ?? (SECTION_RE.test(line.replace(/:$/, '')) ? line.replace(/:$/, '') : null);
    if (name) { flush(); current = section(name.replace(/\b\w/g, c => c.toUpperCase())); sections.push(current); continue; }
    lines.push(raw);
  }
  flush();
  return sections.length ? sections : [section('Strofa')];
}

/* ---------- Assistente locale guidato (non è AI) ---------- */
export type Suggestion = { title: string; body: string };
export function assistantSuggestions(p: Project, selectedLine: string, rhymeWords: string[] = []): Suggestion[] {
  const lines = p.sections.flatMap(s => s.quartine.flat()).filter(l => l.trim());
  const counts = lines.map(syllables).filter(Boolean).sort((a, b) => a - b);
  const target = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  const out: Suggestion[] = [];
  const material = [p.material.filo, p.material.immagini, p.material.direzioni, p.material.frasi]
    .flatMap(t => t.split(/[\n.;]+/).map(s => s.trim()).filter(s => s.length > 2));
  if (material.length) out.push({ title: 'Dal materiale del brano', body: `Prova a chiudere la barra con un'immagine tua: «${material[lines.length % material.length]}». È una direzione, non una barra già scritta.` });
  else out.push({ title: 'Materiale vuoto', body: 'Scrivi filo, immagini e frasi nel Materiale del brano: l’assistente locale li userà per darti direzioni concrete.' });
  if (selectedLine.trim() && target) {
    const n = syllables(selectedLine);
    out.push({ title: 'Misura della barra', body: n === target ? `La barra ha circa ${n} sillabe, in linea con la mediana del testo (${target}).` : `La barra ha circa ${n} sillabe; la mediana del testo è ${target}: ${n > target ? 'prova a tagliare una parola debole' : 'hai spazio per un dettaglio concreto'} senza forzare la rima.` });
  }
  const end = lastWord(selectedLine);
  if (rhymeWords.length) out.push({ title: `Rime per «${end}»`, body: rhymeWords.slice(0, 12).join(' · ') });
  else if (end) out.push({ title: `Rime per «${end}»`, body: 'Apri il Rimario qui sotto: cerca per suono approssimato, anche con inglesismi rap/trap.' });
  const empty = p.sections.flatMap(s => s.quartine.flat()).filter(l => !l.trim()).length;
  out.push({ title: 'Struttura', body: empty ? `Restano ${empty} barre vuote. Completa prima una quartina intera, poi passa alla successiva.` : 'Nessuna barra vuota nelle quartine presenti: rileggi ad alta voce sul loop e segna dove inciampi.' });
  const endings = lines.map(lastWord).filter(Boolean);
  const repeated = endings.find((w, i) => endings.indexOf(w) !== i);
  if (repeated) out.push({ title: 'Finale ripetuto', body: `«${repeated}» chiude più di una barra: tienilo solo se è un ritornello voluto, altrimenti cerca una rima interna o un sinonimo.` });
  return out;
}

/* ---------- Backup progetto + beat ---------- */
export type Backup = { format: 'sedici-backup'; version: 1; exportedAt: string; project: Project; beat: Omit<Beat, 'blob'> & { mime: string; base64: string } };
export function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64); const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export async function makeBackup(p: Project, b: Beat): Promise<Backup> {
  const { blob, ...rest } = b;
  return { format: 'sedici-backup', version: 1, exportedAt: new Date().toISOString(), project: structuredClone(p),
    beat: { ...rest, mime: blob.type || 'audio/*', base64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) } };
}
export function parseBackup(json: string): { project: Project; beat: Beat } {
  const data = JSON.parse(json) as Backup;
  if (data?.format !== 'sedici-backup' || data.version !== 1 || !data.project?.sections || !data.beat?.base64)
    throw new Error('Questo file non è un backup Sedici valido.');
  const { mime, base64, ...beatRest } = data.beat;
  const bytes = base64ToBytes(base64);
  const beat = normalizeBeat({ ...beatRest, blob: new Blob([bytes.buffer as ArrayBuffer], { type: mime || 'audio/*' }) });
  const project = normalizeProject({ ...data.project, id: uid(), beatId: beat.id, updatedAt: Date.now(),
    sections: data.project.sections.map(s => ({ ...s, id: uid() })) });
  return { project, beat };
}

/* ---------- Filtri libreria ---------- */
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function filterBeats(beats: Beat[], query: string, folder: string, onlyFavorites: boolean): Beat[] {
  const q = norm(query.trim());
  return beats.filter(b => (!onlyFavorites || b.favorite) && (folder === 'Tutte' || b.folder === folder) &&
    (!q || norm(`${b.name} ${b.folder} ${b.tags.join(' ')} ${Math.round(b.bpm)}`).includes(q)))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.createdAt - a.createdAt || a.name.localeCompare(b.name, 'it'));
}
export function filterProjects(projects: Project[], query: string): Project[] {
  const q = norm(query.trim());
  return projects.filter(p => !q || norm(`${p.title} ${p.key} ${p.sections.map(s => s.name).join(' ')}`).includes(q))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}
