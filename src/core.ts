export type Material = { filo: string; immagini: string; direzioni: string; frasi: string; note: string };
export type TrackKind = 'Voce principale' | 'Doppia' | 'Sporche' | 'Adlib' | 'Cori' | 'Altra voce';
export type Clip = {
  id: string; sourceId: string; name: string; start: number; duration: number;
  sourceStart: number; fadeIn: number; fadeOut: number; takeGroup?: string; active?: boolean;
};
export type Track = {
  id: string; name: string; kind: TrackKind; color: string; volume: number; pan: number;
  muted: boolean; solo: boolean; clips: Clip[];
};
export type StudioPreset = 'naturale' | 'professionale' | 'trap';
export type StudioScale = 'minore' | 'maggiore' | 'minore-armonica' | 'dorica' | 'cromatica';
export type AutotuneScope = 'tutto' | 'ritornello' | 'strofe' | 'personalizzato' | 'nessuna';
export type StudioSettings = {
  /** Mix & master automatici. Separati dall'Auto-Tune: uno può restare attivo senza l'altro. */
  enabled: boolean; preset: StudioPreset;
  /** Alessandro decide se e dove usare l'Auto-Tune: mai imposto ovunque. */
  autotuneEnabled: boolean; autotuneScope: AutotuneScope; autotuneBars: number[];
  autotuneTracks: Record<TrackKind, boolean>;
  tuneAmount: number; tuneSpeed: number; mixMaster: number; space: number;
  keyMode: 'automatica' | 'manuale'; root: number; scale: StudioScale;
};
export const STUDIO_PRESETS: Record<StudioPreset, Omit<StudioSettings, 'enabled' | 'preset' | 'autotuneEnabled' | 'autotuneScope' | 'autotuneBars' | 'autotuneTracks' | 'keyMode' | 'root' | 'scale'>> = {
  naturale: { tuneAmount: 0.72, tuneSpeed: 0.38, mixMaster: 0.62, space: 0.28 },
  professionale: { tuneAmount: 0.92, tuneSpeed: 0.68, mixMaster: 0.85, space: 0.45 },
  trap: { tuneAmount: 1, tuneSpeed: 0.96, mixMaster: 0.92, space: 0.58 },
};
export const defaultAutotuneTracks = (): Record<TrackKind, boolean> => ({
  'Voce principale': true, Doppia: true, Sporche: true, Adlib: true, Cori: true, 'Altra voce': true,
});
export const defaultStudioSettings = (): StudioSettings => ({
  enabled: true, preset: 'professionale', ...STUDIO_PRESETS.professionale,
  autotuneEnabled: true, autotuneScope: 'tutto', autotuneBars: [], autotuneTracks: defaultAutotuneTracks(),
  keyMode: 'automatica', root: 9, scale: 'minore',
});
/** True solo dove Alessandro ha deciso di accendere l'Auto-Tune. */
export function autotuneActiveAt(settings: StudioSettings, section: string, bar: number, kind?: TrackKind): boolean {
  if (!settings.autotuneEnabled) return false;
  if (kind && settings.autotuneTracks?.[kind] === false) return false;
  const chorus = /^ritornello(?:\s*\d+)?$/i.test(section.trim());
  switch (settings.autotuneScope) {
    case 'tutto': return true;
    case 'ritornello': return chorus;
    case 'strofe': return !chorus;
    case 'personalizzato': return settings.autotuneBars.includes(bar);
    case 'nessuna': return false;
  }
}
export function normalizeStudioSettings(input?: Partial<StudioSettings> | null): StudioSettings {
  const d = defaultStudioSettings();
  const preset = input?.preset && input.preset in STUDIO_PRESETS ? input.preset : d.preset;
  const clamp01 = (v: unknown, fallback: number) => Math.min(1, Math.max(0, finite(v, fallback)));
  const scales: StudioScale[] = ['minore', 'maggiore', 'minore-armonica', 'dorica', 'cromatica'];
  const scopes: AutotuneScope[] = ['tutto', 'ritornello', 'strofe', 'personalizzato', 'nessuna'];
  const trackDefaults = defaultAutotuneTracks();
  return {
    enabled: input?.enabled !== false, preset,
    autotuneEnabled: input?.autotuneEnabled !== false,
    autotuneScope: input?.autotuneScope && scopes.includes(input.autotuneScope) ? input.autotuneScope : d.autotuneScope,
    autotuneBars: [...new Set((Array.isArray(input?.autotuneBars) ? input.autotuneBars : [])
      .map(v => Math.round(finite(v, 0))).filter(v => v > 0))].sort((a, b) => a - b),
    autotuneTracks: Object.fromEntries(Object.entries(trackDefaults)
      .map(([kind, fallback]) => [kind, input?.autotuneTracks?.[kind as TrackKind] !== false && fallback])) as Record<TrackKind, boolean>,
    tuneAmount: clamp01(input?.tuneAmount, STUDIO_PRESETS[preset].tuneAmount),
    tuneSpeed: clamp01(input?.tuneSpeed, STUDIO_PRESETS[preset].tuneSpeed),
    mixMaster: clamp01(input?.mixMaster, STUDIO_PRESETS[preset].mixMaster),
    space: clamp01(input?.space, STUDIO_PRESETS[preset].space),
    keyMode: input?.keyMode === 'manuale' ? 'manuale' : 'automatica',
    root: ((Math.round(finite(input?.root, d.root)) % 12) + 12) % 12,
    scale: input?.scale && scales.includes(input.scale) ? input.scale : d.scale,
  };
}
export type Project = {
  id: string; title: string; beatId: string; bpm: number; offset: number; key: string;
  text: string; material: Material; tracks: Track[]; beatVolume: number; beatPan: number;
  studio: StudioSettings;
  createdAt: number; updatedAt: number;
};
export type Beat = {
  id: string; name: string; blob: Blob; duration: number; bpm: number; confidence: number; peaks: number[];
  favorite: boolean; folder: string; tags: string[]; createdAt: number;
};
export type AudioSource = {
  id: string; projectId: string; name: string; blob: Blob; duration: number; peaks: number[]; createdAt: number;
};
type LegacySection = { id?: string; name: string; quartine: string[][] };
type LegacyProject = Partial<Project> & Pick<Project, 'id' | 'title' | 'beatId' | 'bpm' | 'offset' | 'key'> & { sections?: LegacySection[] };

export const emptyMaterial = (): Material => ({ filo: '', immagini: '', direzioni: '', frasi: '', note: '' });
export const uid = (): string => crypto.randomUUID();
export const barSeconds = (bpm: number) => 240 / Math.max(1, bpm);
export const barAt = (t: number, bpm: number, offset: number) => Math.floor((t - offset) / barSeconds(bpm)) + 1;
export const TRACK_KINDS: TrackKind[] = ['Voce principale', 'Doppia', 'Sporche', 'Adlib', 'Cori', 'Altra voce'];
export const TRACK_COLORS = ['#ffb627', '#39d5c0', '#ff6b9d', '#8b5cf6', '#4cc9f0', '#f72585', '#80ed99', '#ffd166', '#90e0ef', '#c77dff', '#ff9770', '#a7c957'];
export function makeTrack(name: string, kind: TrackKind, index = 0): Track {
  return { id: uid(), name, kind, color: TRACK_COLORS[index % TRACK_COLORS.length], volume: 0.9, pan: 0, muted: false, solo: false, clips: [] };
}
export function defaultTracks(): Track[] {
  const defs: [string, TrackKind][] = [
    ['Voce principale', 'Voce principale'], ['Doppia 1', 'Doppia'], ['Sporche 1', 'Sporche'], ['Adlib 1', 'Adlib'],
    ['Cori 1', 'Cori'], ['Altra voce 1', 'Altra voce'], ['Doppia 2', 'Doppia'], ['Sporche 2', 'Sporche'],
    ['Adlib 2', 'Adlib'], ['Cori 2', 'Cori'], ['Altra voce 2', 'Altra voce'], ['Voce principale 2', 'Voce principale'],
  ];
  return defs.map(([name, kind], i) => makeTrack(name, kind, i));
}
function legacyText(sections?: LegacySection[]): string {
  if (!sections?.length) return '[Strofa]\n';
  return sections.map(s => {
    const groups = (s.quartine ?? []).map(q => {
      const lines = [...q];
      while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
      return lines.join('\n');
    }).filter(g => g.trim());
    return `[${s.name || 'Strofa'}]${groups.length ? `\n${groups.join('\n\n')}` : '\n'}`;
  }).join('\n\n');
}
const finite = (v: unknown, fallback: number) => Number.isFinite(Number(v)) ? Number(v) : fallback;
export function normalizeProject(input: LegacyProject): Project {
  const now = Date.now();
  const tracks = Array.isArray(input.tracks) && input.tracks.length ? input.tracks.filter(t => t && typeof t === 'object').map((t, i) => ({
    ...makeTrack(t.name || `Traccia ${i + 1}`, TRACK_KINDS.includes(t.kind) ? t.kind : 'Altra voce', i),
    ...t,
    volume: Math.min(1.5, Math.max(0, finite(t.volume, 0.9))),
    pan: Math.min(1, Math.max(-1, finite(t.pan, 0))),
    clips: Array.isArray(t.clips) ? t.clips.filter(c => c && typeof c.sourceId === 'string').map(c => ({
      ...c, start: Math.max(0, finite(c.start, 0)), duration: Math.max(0.05, finite(c.duration, 0.05)),
      sourceStart: Math.max(0, finite(c.sourceStart, 0)), fadeIn: Math.max(0, finite(c.fadeIn, 0)),
      fadeOut: Math.max(0, finite(c.fadeOut, 0)), active: c.active !== false })) : [],
  })) : defaultTracks();
  return {
    id: input.id, title: input.title ?? 'Senza titolo', beatId: input.beatId,
    bpm: Math.min(240, Math.max(40, finite(input.bpm, 140))), offset: Math.max(0, finite(input.offset, 0)), key: input.key ?? '',
    text: typeof input.text === 'string' ? input.text : legacyText(input.sections),
    material: { ...emptyMaterial(), ...(input.material ?? {}) }, tracks,
    beatVolume: Math.min(1.5, Math.max(0, finite(input.beatVolume, 0.9))),
    beatPan: Math.min(1, Math.max(-1, finite(input.beatPan, 0))),
    studio: normalizeStudioSettings(input.studio),
    createdAt: input.createdAt ?? now, updatedAt: input.updatedAt ?? input.createdAt ?? now,
  };
}
export function normalizeBeat(b: Beat): Beat {
  return { ...b, favorite: !!b.favorite, folder: b.folder ?? 'Senza cartella', tags: Array.isArray(b.tags) ? b.tags : [], createdAt: b.createdAt ?? 0 };
}
export function duplicateProject(p: Project): Project {
  const now = Date.now();
  return { ...structuredClone(p), id: uid(), title: `${p.title || 'Senza titolo'} (copia)`, createdAt: now, updatedAt: now,
    tracks: p.tracks.map(t => ({ ...structuredClone(t), id: uid(), clips: t.clips.map(c => ({ ...c, id: uid() })) })) };
}
export const toText = (p: Project) => `${p.title}\n\n${p.text.replace(/\r\n?/g, '\n')}`;

/* ---------------- Testo libero: unica fonte di verità ---------------- */
export type LyricLine = { raw: string; index: number; kind: 'bar' | 'blank' | 'heading'; barNumber?: number; section: string; groupIndex?: number };
export type LyricGroup = {
  index: number; section: string; label: string; startBar: number; endBar: number;
  startLine: number; endLine: number; lines: { text: string; barNumber: number; lineIndex: number }[];
};
export type ParsedLyrics = { lines: LyricLine[]; groups: LyricGroup[]; bars: number; sections: string[] };
const SECTION_RE = /^(intro|strofa|ritornello|bridge|outro|pre[-\s]?ritornello|hook|verse|chorus)(\s*\d+)?\s*:?$/i;
export function headingName(raw: string): string | null {
  const line = raw.trim();
  const bracket = line.match(/^\[(.+)\]$/);
  if (bracket?.[1]?.trim()) return bracket[1].trim();
  if (SECTION_RE.test(line)) return line.replace(/:$/, '').trim();
  return null;
}
export function groupLabel(n: number): string {
  return ({ 1: 'Singola', 2: 'Coppia', 3: 'Terzina', 4: 'Quartina', 5: 'Gruppo da 5 barre', 6: 'Sestina', 7: 'Gruppo da 7 barre', 8: 'Ottava' } as Record<number, string>)[n]
    ?? `Gruppo da ${n} barre`;
}
export function parseLyrics(text: string): ParsedLyrics {
  const rawLines = text.replace(/\r\n?/g, '\n').split('\n');
  const lines: LyricLine[] = []; const groups: LyricGroup[] = []; const sections: string[] = [];
  let section = 'Testo'; let bar = 0; let current: LyricGroup | null = null;
  const close = () => { if (current) { current.label = groupLabel(current.lines.length); current.endBar = current.lines.at(-1)!.barNumber; groups.push(current); current = null; } };
  rawLines.forEach((raw, index) => {
    const heading = headingName(raw);
    if (heading) {
      close(); section = heading;
      if (!sections.includes(section)) sections.push(section);
      lines.push({ raw, index, kind: 'heading', section });
      return;
    }
    if (!raw.trim()) { close(); lines.push({ raw, index, kind: 'blank', section }); return; }
    bar++;
    if (!current) current = { index: groups.length, section, label: '', startBar: bar, endBar: bar, startLine: index, endLine: index, lines: [] };
    current.endLine = index;
    current.lines.push({ text: raw, barNumber: bar, lineIndex: index });
    lines.push({ raw, index, kind: 'bar', barNumber: bar, section, groupIndex: current.index });
  });
  close();
  detectRepeatedChorus(groups, lines);
  const detectedSections = [...new Set(groups.map(g => g.section))];
  return { lines, groups, bars: bar, sections: detectedSections.length ? detectedSections : sections };
}

function normalizedLyricLine(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'").replace(/[^a-z0-9']+/g, ' ').trim().replace(/\s+/g, ' ');
}

/**
 * Il ritornello è la parte del brano che si ripete: non serve scriverlo come
 * intestazione. Cerchiamo la sequenza di gruppi ripetuta più lunga (anche con
 * punteggiatura/maiuscole diverse o una piccola variazione) e la chiamiamo
 * Ritornello, Ritornello 2, ecc. Il testo originale non viene mai modificato.
 */
function detectRepeatedChorus(groups: LyricGroup[], lines: LyricLine[]) {
  if (groups.length < 2) return;
  const normalized = groups.map(g => g.lines.map(l => normalizedLyricLine(l.text)));
  const sequenceBars = (start: number, length: number) =>
    groups.slice(start, start + length).reduce((n, g) => n + g.lines.length, 0);
  const matches = (a: number, b: number, length: number) => {
    let total = 0; let equal = 0;
    for (let offset = 0; offset < length; offset++) {
      const left = normalized[a + offset]; const right = normalized[b + offset];
      if (!left || !right || left.length !== right.length) return false;
      total += left.length;
      equal += left.filter((line, i) => line === right[i]).length;
    }
    return total >= 2 && equal >= Math.max(2, Math.ceil(total * 0.75));
  };

  let best: { start: number; length: number; bars: number; occurrences: number[] } | null = null;
  for (let start = 0; start < groups.length; start++) {
    for (let length = 1; length <= Math.min(8, groups.length - start); length++) {
      const bars = sequenceBars(start, length);
      if (bars < 2 || bars > 32) continue;
      const occurrences: number[] = [];
      for (let candidate = 0; candidate + length <= groups.length; candidate++) {
        if (occurrences.some(o => candidate < o + length && o < candidate + length)) continue;
        if (matches(start, candidate, length)) occurrences.push(candidate);
      }
      if (occurrences.length < 2) continue;
      const score = bars * 100 + occurrences.length;
      const bestScore = best ? best.bars * 100 + best.occurrences.length : -1;
      if (score > bestScore) best = { start, length, bars, occurrences };
    }
  }
  if (!best) return;

  const chorusGroups = new Set<number>();
  best.occurrences.forEach((start, occurrence) => {
    const name = occurrence ? `Ritornello ${occurrence + 1}` : 'Ritornello';
    for (let offset = 0; offset < best!.length; offset++) {
      const group = groups[start + offset];
      chorusGroups.add(group.index);
      // Un'intestazione esplicita diversa (Intro, Bridge, Outro...) vince;
      // Strofa/Testo generici vengono corretti perché questa parte si ripete.
      if (/^(testo|strofa(?:\s*\d+)?|ritornello(?:\s*\d+)?|hook|chorus)$/i.test(group.section)) group.section = name;
    }
  });

  // Senza intestazioni, le parti non ripetute sono le strofe.
  if (groups.every(g => /^(testo|strofa(?:\s*\d+)?|ritornello(?:\s*\d+)?)$/i.test(g.section))) {
    let verse = 0; let inVerse = false;
    for (const group of groups) {
      if (chorusGroups.has(group.index)) { inVerse = false; continue; }
      if (!inVerse) { verse++; inVerse = true; }
      group.section = verse > 1 ? `Strofa ${verse}` : 'Strofa';
    }
  }
  for (const line of lines) {
    if (line.kind === 'bar' && line.groupIndex !== undefined) line.section = groups[line.groupIndex].section;
  }
}
export function groupAtLine(parsed: ParsedLyrics, lineIndex: number): LyricGroup | undefined {
  return parsed.groups.find(g => lineIndex >= g.startLine && lineIndex <= g.endLine)
    ?? [...parsed.groups].reverse().find(g => g.endLine < lineIndex)
    ?? parsed.groups[0];
}
export function groupLoopRange(group: LyricGroup, bpm: number, offset: number) {
  const bar = barSeconds(bpm);
  return { start: Math.max(0, offset + (group.startBar - 1) * bar), end: Math.max(0, offset + group.endBar * bar), bars: group.lines.length };
}
export function replaceLastWordOnLine(text: string, lineIndex: number, word: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (!lines[lineIndex]?.trim() || headingName(lines[lineIndex])) return text;
  lines[lineIndex] = lines[lineIndex].replace(/\S+\s*$/, word);
  return lines.join('\n');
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
    const k = Math.floor(lag), f = lag - k; let s = 0;
    for (let i = 0; i + k + 1 < frames; i++) s += on[i] * (on[i + k] * (1 - f) + on[i + k + 1] * f);
    return s;
  };
  const zero = at(0); let bpm = 130, best = 0, raw = 0;
  for (let b = 70; b <= 180; b += 0.5) {
    const r = at((60 * rate) / hop / b);
    const score = r * Math.exp(-0.5 * (Math.log2(b / 130) / 0.9) ** 2);
    if (score > best) { best = score; bpm = b; raw = r; }
  }
  return { bpm, confidence: zero ? Math.min(1, raw / zero) : 0 };
}

/* ---------------- Rime per suono approssimato ---------------- */
export const cleanWord = (w: string) => w.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z'-]/g, '').replace(/^'+|'+$/g, '');
export const lastWord = (line: string) => cleanWord(line.trim().split(/\s+/).pop() ?? '');
export function phonetic(word: string, english = false): string {
  let w = cleanWord(word).replace(/[-']/g, '');
  if (!w) return '';
  if (english) {
    w = w.replace(/tion$/g, 'scion').replace(/sion$/g, 'scion').replace(/ture$/g, 'ciur')
      .replace(/ight/g, 'ait').replace(/eigh/g, 'ei').replace(/igh/g, 'ai')
      .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/qu/g, 'kw').replace(/x/g, 'ks')
      .replace(/ch/g, 'c').replace(/sh/g, 'sc').replace(/th/g, 't').replace(/wh/g, 'u')
      .replace(/ea/g, 'i').replace(/ee/g, 'i').replace(/oo/g, 'u')
      .replace(/ow$/g, 'O').replace(/ow/g, 'U').replace(/ou/g, 'U').replace(/oa/g, 'O')
      .replace(/ay/g, 'E').replace(/ey/g, 'E').replace(/ai/g, 'A').replace(/oi/g, 'Y').replace(/oy/g, 'Y')
      .replace(/o$/g, 'O').replace(/y$/g, 'i').replace(/e$/g, '').replace(/h/g, '');
  } else {
    w = w.replace(/gli/g, 'li').replace(/gn/g, 'ni')
      .replace(/che/g, 'ke').replace(/chi/g, 'ki').replace(/ghe/g, 'ge').replace(/ghi/g, 'gi')
      .replace(/qu/g, 'kw').replace(/([iu])([aeo])/g, '$2').replace(/h/g, '').replace(/z/g, 'ts').replace(/x/g, 'ks').replace(/y/g, 'i').replace(/j/g, 'i').replace(/w/g, 'u');
  }
  return w.replace(/(.)\1+/g, '$1');
}
const VOWELS = 'aeiouAEOUY';
export function rhymeKey(word: string, english = false): string {
  const p = phonetic(word, english); const groups: number[] = [];
  for (let i = 0; i < p.length; i++) if (VOWELS.includes(p[i]) && !VOWELS.includes(p[i - 1] ?? '')) groups.push(i);
  if (!groups.length) return p;
  return p.slice(groups.length >= 2 ? groups[groups.length - 2] : groups[0]);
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
  italian.forEach(w => add(w, false)); english.forEach(w => add(w, true));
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

/* ---------------- Assistente locale guidato (non è AI) ---------------- */
export type Suggestion = { title: string; body: string };
export function assistantSuggestions(p: Project, selectedLine: string, rhymeWords: string[] = []): Suggestion[] {
  const parsed = parseLyrics(p.text);
  const lines = parsed.groups.flatMap(g => g.lines.map(l => l.text));
  const counts = lines.map(syllables).filter(Boolean).sort((a, b) => a - b);
  const target = counts.length ? counts[Math.floor(counts.length / 2)] : 0;
  const material = [p.material.filo, p.material.immagini, p.material.direzioni, p.material.frasi]
    .flatMap(t => t.split(/[\n.;]+/).map(s => s.trim()).filter(s => s.length > 2));
  const out: Suggestion[] = [];
  out.push(material.length
    ? { title: 'Dal materiale del brano', body: `Prova a chiudere la barra con un'immagine tua: «${material[lines.length % material.length]}». È una direzione, non una barra già scritta.` }
    : { title: 'Materiale vuoto', body: 'Scrivi filo, immagini e frasi nel Materiale del brano: l’assistente locale li userà per darti direzioni concrete.' });
  if (selectedLine.trim() && target) {
    const n = syllables(selectedLine);
    out.push({ title: 'Misura della barra', body: n === target ? `La barra ha circa ${n} sillabe, in linea con la mediana del testo (${target}).` : `La barra ha circa ${n} sillabe; la mediana del testo è ${target}: ${n > target ? 'prova a tagliare una parola debole' : 'hai spazio per un dettaglio concreto'} senza forzare la rima.` });
  }
  const end = lastWord(selectedLine);
  if (rhymeWords.length) out.push({ title: `Rime per «${end}»`, body: rhymeWords.slice(0, 12).join(' · ') });
  else if (end) out.push({ title: `Rime per «${end}»`, body: 'Apri il Rimario: cerca per suono approssimato, anche con inglesismi rap/trap.' });
  out.push({ title: 'Struttura libera', body: parsed.groups.length
    ? `${parsed.bars} barre in ${parsed.groups.length} gruppi (${parsed.groups.map(g => g.label.toLowerCase()).join(', ')}). Le righe vuote decidono i gruppi: nessuna quartina è forzata.`
    : 'Scrivi una barra per riga e lascia una riga vuota tra un gruppo e l’altro.' });
  const endings = lines.map(lastWord).filter(Boolean);
  const repeated = endings.find((w, i) => endings.indexOf(w) !== i);
  if (repeated) out.push({ title: 'Finale ripetuto', body: `«${repeated}» chiude più di una barra: tienilo solo se è voluto, altrimenti cerca una rima interna o un sinonimo.` });
  return out;
}

/* ---------------- Clip: operazioni non distruttive ---------------- */
export const snapTime = (t: number, bpm: number, offset: number, division: 'beat' | 'bar' = 'beat') => {
  const step = division === 'bar' ? barSeconds(bpm) : 60 / bpm;
  return Math.max(0, offset + Math.round((t - offset) / step) * step);
};
export function splitClip(clip: Clip, at: number): Clip[] {
  if (at <= clip.start + 0.01 || at >= clip.start + clip.duration - 0.01) return [clip];
  const firstDur = at - clip.start;
  return [
    { ...clip, duration: firstDur, fadeOut: Math.min(clip.fadeOut, firstDur) },
    { ...clip, id: uid(), name: `${clip.name} (2)`, start: at, duration: clip.duration - firstDur, sourceStart: clip.sourceStart + firstDur, fadeIn: Math.min(clip.fadeIn, clip.duration - firstDur) },
  ];
}
export function trimClip(clip: Clip, edge: 'start' | 'end', delta: number, sourceDuration: number): Clip {
  if (edge === 'end') return { ...clip, duration: Math.max(0.05, Math.min(sourceDuration - clip.sourceStart, clip.duration + delta)) };
  const move = Math.max(-clip.sourceStart, -clip.start, Math.min(clip.duration - 0.05, delta));
  return { ...clip, start: Math.max(0, clip.start + move), sourceStart: clip.sourceStart + move, duration: clip.duration - move };
}

/* ---------------- Backup v2 + lettura v1 ---------------- */
type EncodedBlob = { mime: string; base64: string };
export type BackupV2 = {
  format: 'sedici-backup'; version: 2; exportedAt: string; project: Project;
  beat: Omit<Beat, 'blob'> & EncodedBlob;
  sources: (Omit<AudioSource, 'blob'> & EncodedBlob)[];
};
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
const encodeBlob = async (blob: Blob): Promise<EncodedBlob> => ({ mime: blob.type || 'audio/*', base64: bytesToBase64(new Uint8Array(await blob.arrayBuffer())) });
export async function makeBackup(p: Project, b: Beat, sources: AudioSource[] = []): Promise<BackupV2> {
  const { blob, ...beatRest } = b;
  return {
    format: 'sedici-backup', version: 2, exportedAt: new Date().toISOString(), project: structuredClone(p),
    beat: { ...beatRest, ...(await encodeBlob(blob)) },
    sources: await Promise.all(sources.map(async s => { const { blob: sb, ...rest } = s; return { ...rest, ...(await encodeBlob(sb)) }; })),
  };
}
export function parseBackup(json: string): { project: Project; beat: Beat; sources: AudioSource[] } {
  const data = JSON.parse(json) as BackupV2 & { version: number; project: LegacyProject; sources?: BackupV2['sources'] };
  if (data?.format !== 'sedici-backup' || ![1, 2].includes(data.version) || !data.project || !data.beat?.base64)
    throw new Error('Questo file non è un backup Sedici valido.');
  const { mime, base64, ...beatRest } = data.beat;
  const beatBytes = base64ToBytes(base64);
  const beat = normalizeBeat({ ...beatRest, blob: new Blob([beatBytes.buffer as ArrayBuffer], { type: mime || 'audio/*' }) });
  const projectId = uid();
  const sourceIdMap = new Map<string, string>();
  const sources = (data.sources ?? []).map(s => {
    const { mime: sm, base64: sb, ...rest } = s;
    const bytes = base64ToBytes(sb); const id = uid(); sourceIdMap.set(s.id, id);
    return { ...rest, id, projectId, blob: new Blob([bytes.buffer as ArrayBuffer], { type: sm || 'audio/*' }) } as AudioSource;
  });
  const normalized = normalizeProject({ ...data.project, id: projectId, beatId: beat.id, updatedAt: Date.now() });
  normalized.tracks = normalized.tracks.map(t => ({ ...t, id: uid(), clips: t.clips.map(c => ({ ...c, id: uid(), sourceId: sourceIdMap.get(c.sourceId) ?? c.sourceId })) }));
  return { project: normalized, beat, sources };
}

/* ---------------- Filtri libreria ---------------- */
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function filterBeats(beats: Beat[], query: string, folder: string, onlyFavorites: boolean): Beat[] {
  const q = norm(query.trim());
  return beats.filter(b => (!onlyFavorites || b.favorite) && (folder === 'Tutte' || b.folder === folder) &&
    (!q || norm(`${b.name} ${b.folder} ${b.tags.join(' ')} ${Math.round(b.bpm)}`).includes(q)))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.createdAt - a.createdAt || a.name.localeCompare(b.name, 'it'));
}
export function filterProjects(projects: Project[], query: string): Project[] {
  const q = norm(query.trim());
  return projects.filter(p => !q || norm(`${p.title} ${p.key} ${p.text}`).includes(q)).sort((a, b) => b.updatedAt - a.updatedAt);
}
