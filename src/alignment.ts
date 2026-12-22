import {
  AlignedBar, AlignedWord, AttackAnchor, ParsedLyrics, Project, RecordTarget,
  TakeAlignment, attackKey, barSeconds, normalizeAttacks, syllables,
} from './core';
import { APP_NAME } from './branding';
import { analyzeVoicePhrases, type VoicePhrase } from './attacks';
import type { Pcm } from './audio';

export type AsrWord = { word: string; start: number; end: number; conf: number };
// Vosk/worker legacy possono usare text/confidence: mai fidarsi del JSON grezzo.
export type RawAsrWord = Partial<AsrWord> & { text?: unknown; confidence?: unknown };
export type PronunciationEntry = {
  word: string; heardAs: string[]; count: number; updatedAt: number;
};
export type VoiceTrainingProfile = {
  format: 'sedici-voice-training'; version: 1; updatedAt: number;
  pronunciations: PronunciationEntry[];
  confirmedBars: number; checkedBars: number;
  correctionMsTotal: number; correctionSamples: number;
  syllablesPerSecond: number[]; pauseSeconds: number[];
  learnedNotes: string[];
};
export const emptyVoiceTraining = (): VoiceTrainingProfile => ({
  format: 'sedici-voice-training', version: 1, updatedAt: Date.now(),
  pronunciations: [], confirmedBars: 0, checkedBars: 0,
  correctionMsTotal: 0, correctionSamples: 0,
  syllablesPerSecond: [], pauseSeconds: [], learnedNotes: [],
});
const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};
export function normalizeVoiceTraining(input: unknown): VoiceTrainingProfile {
  const d = emptyVoiceTraining();
  if (!input || typeof input !== 'object') return d;
  const p = input as Partial<VoiceTrainingProfile>;
  const nums = (v: unknown, max: number) => (Array.isArray(v) ? v : [])
    .map(Number).filter(x => Number.isFinite(x) && x > 0 && x <= max).slice(-200);
  return {
    ...d,
    updatedAt: Number.isFinite(Number(p.updatedAt)) ? Number(p.updatedAt) : d.updatedAt,
    pronunciations: (Array.isArray(p.pronunciations) ? p.pronunciations : [])
      .filter(x => x && typeof x === 'object' && typeof x.word === 'string')
      .slice(0, 2000).map(x => ({
        word: normalizeWord(x.word),
        heardAs: [...new Set((Array.isArray(x.heardAs) ? x.heardAs : [])
          .filter(y => typeof y === 'string').map(normalizeWord).filter(Boolean))].slice(0, 20),
        count: Math.max(1, Math.round(Number(x.count) || 1)),
        updatedAt: Number.isFinite(Number(x.updatedAt)) ? Number(x.updatedAt) : Date.now(),
      })).filter(x => x.word),
    confirmedBars: Math.max(0, Math.round(Number(p.confirmedBars) || 0)),
    checkedBars: Math.max(0, Math.round(Number(p.checkedBars) || 0)),
    correctionMsTotal: Math.max(0, Number(p.correctionMsTotal) || 0),
    correctionSamples: Math.max(0, Math.round(Number(p.correctionSamples) || 0)),
    syllablesPerSecond: nums(p.syllablesPerSecond, 30),
    pauseSeconds: nums(p.pauseSeconds, 30),
    learnedNotes: (Array.isArray(p.learnedNotes) ? p.learnedNotes : [])
      .filter(x => typeof x === 'string').slice(-50),
  };
}
const VOICE_TRAINING_LOCAL_KEY = 'sedici-voice-training-profile';
export function loadVoiceTrainingLocal(): VoiceTrainingProfile {
  try {
    const raw = localStorage.getItem(VOICE_TRAINING_LOCAL_KEY);
    return raw ? parseVoiceTraining(raw) : emptyVoiceTraining();
  } catch { return emptyVoiceTraining(); }
}
export function saveVoiceTrainingLocal(profile: VoiceTrainingProfile): VoiceTrainingProfile {
  const normalized = normalizeVoiceTraining(profile);
  try { localStorage.setItem(VOICE_TRAINING_LOCAL_KEY, JSON.stringify(normalized)); } catch { /* export separato resta disponibile */ }
  return normalized;
}
export function parseVoiceTraining(json: string): VoiceTrainingProfile {
  if (!json || json.length > 5 * 1024 * 1024) throw new Error('Profilo voce troppo grande o non leggibile.');
  let data: unknown;
  try { data = JSON.parse(json); } catch { throw new Error('Profilo voce non valido: JSON non leggibile.'); }
  if (!data || typeof data !== 'object'
    || (data as VoiceTrainingProfile).format !== 'sedici-voice-training')
    throw new Error(`Questo file non è un profilo voce ${APP_NAME}.`);
  return normalizeVoiceTraining(data);
}

const NUMBER_WORDS: Record<string, string> = {
  '0': 'zero', '1': 'uno', '2': 'due', '3': 'tre', '4': 'quattro', '5': 'cinque',
  '6': 'sei', '7': 'sette', '8': 'otto', '9': 'nove', '10': 'dieci',
  '16': 'sedici', '100': 'cento', '1000': 'mille',
};
export function normalizeWord(word: unknown): string {
  if (typeof word !== 'string' && typeof word !== 'number') return '';
  return String(word).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[’‘`]/g, "'").replace(/[^a-z0-9']/g, '').replace(/^'+|'+$/g, '');
}
export function tokenizeLine(text: unknown): string[] {
  if (typeof text !== 'string') return [];
  return text.replace(/[’‘`]/g, "'").split(/[^A-Za-zÀ-ÖØ-öø-ÿ0-9']+/)
    .flatMap(raw => {
      const w = normalizeWord(raw);
      if (!w) return [];
      if (NUMBER_WORDS[w]) return [NUMBER_WORDS[w]];
      // Elisioni: l'italiano cantato le lega; teniamo anche la forma intera
      // come token principale per non inventare parole nel testo.
      return [w.replace(/'/g, '')];
    }).filter(Boolean);
}
const ENGLISH_HEARD: Record<string, string[]> = {
  cash: ['ches', 'cash', 'kash'], flow: ['flo', 'flow'], trap: ['trep', 'trap'],
  beat: ['bit', 'beat'], real: ['ril', 'real'], king: ['ching', 'king'],
  baby: ['bebi', 'baby'], money: ['mani', 'money'], gang: ['gheng', 'gang'],
  check: ['cec', 'check'], flex: ['flex'], drip: ['drip'], ice: ['ais', 'ice'],
  night: ['nait', 'night'], life: ['laif', 'life'], love: ['lav', 'love'],
  street: ['strit', 'street'], block: ['bloc', 'block'], boss: ['bos', 'boss'],
};
function phoneticKey(word: unknown): string {
  return normalizeWord(word)
    .replace(/ch/g, 'k').replace(/gh/g, 'g').replace(/gn/g, 'n')
    .replace(/sc([ei])/g, 's$1').replace(/([aeiou])h/g, '$1')
    .replace(/(.)\1+/g, '$1').replace(/y/g, 'i').replace(/j/g, 'i')
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/x/g, 'ks');
}
function editSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1,
      dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return clamp01(1 - dp[a.length][b.length] / Math.max(a.length, b.length));
}
export function wordSimilarity(expected: unknown, heard: unknown, training?: VoiceTrainingProfile): number {
  const e = normalizeWord(expected); const h = normalizeWord(heard);
  if (!e || !h || h === '[unk]' || h === 'unk') return 0;
  if (e === h) return 1;
  const learned = training?.pronunciations.find(p => p.word === e);
  if (learned?.heardAs.includes(h)) return 0.97;
  if (ENGLISH_HEARD[e]?.includes(h)) return 0.92;
  const phonetic = editSimilarity(phoneticKey(e), phoneticKey(h));
  const graphic = editSimilarity(e, h);
  const prefix = e.length >= 4 && h.length >= 4 && (e.startsWith(h.slice(0, 4)) || h.startsWith(e.slice(0, 4))) ? 0.72 : 0;
  return Math.max(graphic, phonetic * 0.94, prefix);
}

export function targetForBars(parsed: ParsedLyrics, bars: number[], origin: RecordTarget['origin'] = 'utente'): RecordTarget {
  const unique = [...new Set(bars)].filter(b => b >= 1 && b <= parsed.bars).sort((a, b) => a - b);
  const groups = parsed.groups.filter(g => unique.some(b => b >= g.startBar && b <= g.endBar));
  const section = groups.length && groups.every(g => g.section === groups[0].section)
    ? groups[0].section : 'Parte scelta';
  const label = unique.length === 1 ? `${section} · barra ${unique[0]}`
    : `${section} · barre ${unique[0]}–${unique[unique.length - 1]}`;
  const lines = groups.flatMap(g => g.lines.filter(l => unique.includes(l.barNumber)).map(l => l.text));
  let hash = 2166136261;
  for (const ch of `${section}\n${lines.join('\n')}`) { hash ^= ch.codePointAt(0) ?? 0; hash = Math.imul(hash, 16777619); }
  return { bars: unique, groupIndexes: groups.map(g => g.index), section, label, origin,
    textHash: (hash >>> 0).toString(16).padStart(8, '0'), lines };
}
export function targetMatchesParsed(parsed: ParsedLyrics, target: RecordTarget): boolean {
  if (!target.textHash) return true; // target legacy: nessun snapshot da confrontare
  return targetForBars(parsed, target.bars, target.origin).textHash === target.textHash;
}
export function defaultRecordTarget(parsed: ParsedLyrics, playheadBar = 1): RecordTarget {
  if (!parsed.groups.length) return { bars: [], groupIndexes: [], section: 'Testo', label: 'Nessuna barra', origin: 'automatico' };
  const group = parsed.groups.find(g => playheadBar >= g.startBar && playheadBar <= g.endBar)
    ?? parsed.groups.find(g => g.startBar >= playheadBar) ?? parsed.groups[0];
  // Se il gruppo fa parte di una sezione consecutiva, il default naturale è
  // tutta la sezione (strofa/ritornello), non una quartina isolata.
  let lo=group.index, hi=group.index; while(lo>0 && parsed.groups[lo-1].section===group.section) lo--; while(hi<parsed.groups.length-1 && parsed.groups[hi+1].section===group.section) hi++; const consecutive=parsed.groups.slice(lo,hi+1);
  const bars = consecutive.flatMap(g => g.lines.map(l => l.barNumber));
  return targetForBars(parsed, bars, 'automatico');
}
export function grammarForTarget(
  parsed: ParsedLyrics, target: RecordTarget, training?: VoiceTrainingProfile,
): string[] {
  const phrases = new Set<string>();
  const words = new Set<string>();
  for (const group of parsed.groups) for (const line of group.lines) {
    if (!target.bars.includes(line.barNumber)) continue;
    const tokens = tokenizeLine(line.text);
    tokens.forEach(w => words.add(w));
    if (tokens.length) phrases.add(tokens.join(' '));
    for (let i = 0; i + 1 < tokens.length; i++) phrases.add(`${tokens[i]} ${tokens[i + 1]}`);
    for (let i = 0; i + 2 < tokens.length; i++) phrases.add(`${tokens[i]} ${tokens[i + 1]} ${tokens[i + 2]}`);
  }
  for (const entry of training?.pronunciations ?? []) {
    if (!words.has(entry.word)) continue;
    entry.heardAs.forEach(w => words.add(w));
  }
  for (const word of [...words]) ENGLISH_HEARD[word]?.forEach(w => words.add(w));
  return [...words, '[unk]', ...phrases].slice(0, 4000);
}

type ExpectedToken = { text: string; bar: number; section: string; groupIndex: number; lineText: string; indexInBar: number };
function expectedTokens(parsed: ParsedLyrics, target: RecordTarget): ExpectedToken[] {
  const out: ExpectedToken[] = [];
  for (const group of parsed.groups) for (const line of group.lines) {
    if (!target.bars.includes(line.barNumber)) continue;
    tokenizeLine(line.text).forEach((text, indexInBar) => out.push({
      text, bar: line.barNumber, section: group.section, groupIndex: group.index,
      lineText: line.text, indexInBar,
    }));
  }
  return out;
}

type DpCell = { score: number; prevI: number; prevJ: number; action: 'match' | 'skip-asr' | 'skip-expected' | 'start' };
function alignTokens(expected: ExpectedToken[], asr: AsrWord[], training?: VoiceTrainingProfile) {
  const n = expected.length; const m = asr.length;
  const dp: DpCell[][] = Array.from({ length: n + 1 }, () =>
    Array.from({ length: m + 1 }, () => ({ score: -Infinity, prevI: -1, prevJ: -1, action: 'start' as const })));
  dp[0][0] = { score: 0, prevI: -1, prevJ: -1, action: 'start' };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    const cell = dp[i][j];
    if (!Number.isFinite(cell.score)) continue;
    if (i < n && j < m) {
      const sim = wordSimilarity(expected[i].text, asr[j].word, training);
      const conf = clamp01(asr[j].conf);
      // Un match debole non deve vincere solo perché è in sequenza: sotto
      // soglia è quasi come saltare entrambe, e il gate bloccherà la barra.
      const reward = sim >= 0.58
        ? 2.2 * sim + 0.9 * conf + (sim === 1 ? 0.7 : 0)
        : -1.4 + sim;
      const next = dp[i + 1][j + 1];
      if (cell.score + reward > next.score)
        dp[i + 1][j + 1] = { score: cell.score + reward, prevI: i, prevJ: j, action: 'match' };
    }
    if (j < m) {
      const unknown = normalizeWord(asr[j].word) === 'unk' || asr[j].word === '[unk]';
      const penalty = unknown ? -0.18 : -0.72;
      const next = dp[i][j + 1];
      if (cell.score + penalty > next.score)
        dp[i][j + 1] = { score: cell.score + penalty, prevI: i, prevJ: j, action: 'skip-asr' };
    }
    if (i < n) {
      const next = dp[i + 1][j];
      if (cell.score - 1.55 > next.score)
        dp[i + 1][j] = { score: cell.score - 1.55, prevI: i, prevJ: j, action: 'skip-expected' };
    }
  }
  const matches = new Map<number, { asrIndex: number; similarity: number }>();
  let i = n; let j = m;
  while (i > 0 || j > 0) {
    const cell = dp[i][j];
    if (cell.prevI < 0 && cell.prevJ < 0) break;
    if (cell.action === 'match') {
      matches.set(cell.prevI, {
        asrIndex: cell.prevJ,
        similarity: wordSimilarity(expected[cell.prevI].text, asr[cell.prevJ].word, training),
      });
    }
    i = cell.prevI; j = cell.prevJ;
  }
  return { matches, score: dp[n][m].score };
}

function phraseNear(phrases: VoicePhrase[], time: number, tolerance = 0.45): VoicePhrase | undefined {
  return phrases
    .map(p => ({ p, d: Math.min(Math.abs(p.start - time), Math.abs(p.end - time)) }))
    .filter(x => x.d <= tolerance).sort((a, b) => a.d - b.d)[0]?.p;
}

export type AlignmentInput = {
  parsed: ParsedLyrics; target: RecordTarget; asrWords: RawAsrWord[];
  clipStart: number; clipDuration: number; sourceStart?: number;
  bpm: number; beatAttack?: number; voicePcm?: Pcm;
  training?: VoiceTrainingProfile; engine?: string; model?: string;
  unknownWords?: unknown[];
};

/**
 * Forced alignment sul testo noto. ASR vincolata, onset vocale, pause,
 * sillabe e griglia vengono fusi; se le prove non bastano la barra resta
 * "da-confermare" e NON viene applicata alla timeline.
 */
export function forcedAlignTake(input: AlignmentInput): TakeAlignment {
  const expected = expectedTokens(input.parsed, input.target);
  const sourceStart = input.sourceStart ?? 0;
  const asr = (Array.isArray(input.asrWords) ? input.asrWords : [])
    .filter(w => w && typeof w === 'object' && Number.isFinite(Number(w.start)) && Number.isFinite(Number(w.end)) && Number(w.end) >= Number(w.start))
    .map(w => ({
      word: typeof w.word === 'string' ? w.word : typeof w.text === 'string' ? w.text : '',
      conf: clamp01(Number(w.conf ?? w.confidence)),
      start: input.clipStart + Math.max(0, Number(w.start) - sourceStart),
      end: input.clipStart + Math.max(0, Number(w.end) - sourceStart),
    }))
    .filter(w => normalizeWord(w.word))
    .filter(w => w.end >= input.clipStart - 0.05 && w.start <= input.clipStart + input.clipDuration + 0.05)
    .sort((a, b) => a.start - b.start);
  const phrases = input.voicePcm ? analyzeVoicePhrases(input.voicePcm).phrases.map(p => ({
    ...p, start: input.clipStart + Math.max(0, p.start - sourceStart),
    end: input.clipStart + Math.max(0, p.end - sourceStart),
  })) : [];
  const training = input.training ? normalizeVoiceTraining(input.training) : undefined;
  const { matches } = alignTokens(expected, asr, training);
  const barSec = barSeconds(input.bpm);
  const pace = median(training?.syllablesPerSecond ?? []) || 5.2;
  const bars: AlignedBar[] = [];
  const allConflicts: string[] = [];

  for (const barNumber of input.target.bars) {
    const group = input.parsed.groups.find(g => barNumber >= g.startBar && barNumber <= g.endBar);
    const line = group?.lines.find(l => l.barNumber === barNumber);
    const tokenIndexes = expected.map((t, i) => t.bar === barNumber ? i : -1).filter(i => i >= 0);
    const words: AlignedWord[] = [];
    let matched = 0; let simTotal = 0; let confTotal = 0;
    for (const tokenIndex of tokenIndexes) {
      const token = expected[tokenIndex];
      const match = matches.get(tokenIndex);
      const heard = match ? asr[match.asrIndex] : undefined;
      const good = !!match && match.similarity >= 0.58;
      if (good) { matched++; simTotal += match.similarity; confTotal += heard!.conf; }
      words.push({
        text: token.text, heard: heard?.word, bar: barNumber,
        start: heard?.start ?? 0, end: heard?.end ?? 0,
        confidence: good ? clamp01(match.similarity * 0.65 + heard!.conf * 0.35) : 0,
        matched: good, estimated: !good,
      });
    }
    const coverage = tokenIndexes.length ? matched / tokenIndexes.length : 0;
    const meanSim = matched ? simTotal / matched : 0;
    const meanConf = matched ? confTotal / matched : 0;
    const matchedWords = words.filter(w => w.matched);
    const conflicts: string[] = [];
    let start = matchedWords[0]?.start ?? 0;
    let end = matchedWords[matchedWords.length - 1]?.end ?? 0;

    // Parole finali/rime: se l'ultima parola non aggancia, la fine barra è
    // debole anche se l'inizio è certo.
    const lastWord = words[words.length - 1];
    const firstWord = words[0];
    if (firstWord && !firstWord.matched) conflicts.push('Prima parola non riconosciuta con sicurezza');
    if (lastWord && !lastWord.matched) conflicts.push('Ultima parola/rima non riconosciuta con sicurezza');
    if (coverage < 0.62) conflicts.push(`Solo ${matched}/${tokenIndexes.length} parole agganciate al testo`);
    if (matched && meanConf < 0.42) conflicts.push('Confidenza ASR bassa sulle parole agganciate');

    // Stima bordi mancanti da sillabe/ritmo personale, dichiarata stimata.
    const expectedDuration = Math.max(0.35, Math.min(barSec * 1.35,
      Math.max(1, syllables(line?.text ?? '')) / Math.max(2.5, pace)));
    if (!matchedWords.length) {
      const previous = bars[bars.length - 1];
      start = previous ? previous.end + median(training?.pauseSeconds ?? []) : input.clipStart;
      end = start + expectedDuration;
      conflicts.push('Nessuna parola della barra riconosciuta: non assegno in automatico');
    } else {
      if (!firstWord?.matched) start = Math.max(input.clipStart, start - expectedDuration * 0.22);
      if (!lastWord?.matched) end = Math.min(input.clipStart + input.clipDuration, end + expectedDuration * 0.22);
    }
    // Interpola tempi parola mancanti dentro la barra.
    words.forEach((word, i) => {
      if (word.matched) return;
      const a = start + (end - start) * (i / Math.max(1, words.length));
      const b = start + (end - start) * ((i + 1) / Math.max(1, words.length));
      word.start = a; word.end = Math.max(a + 0.01, b);
    });

    const phrase = phrases.find(p => start >= p.start - 0.18 && start <= p.end + 0.18) ?? phraseNear(phrases, start);
    const insidePhrase = phrase ? start >= phrase.start - 0.18 && start <= phrase.end + 0.18 : false;
    const onsetDistance = phrase ? Math.abs(phrase.start - start) : Infinity;
    if (phrases.length && !insidePhrase && onsetDistance > Math.max(0.42, barSec * 0.24))
      conflicts.push('Attacco voce e parole riconosciute non coincidono');
    const duration = end - start;
    if (duration < expectedDuration * 0.38 || duration > Math.max(barSec * 1.7, expectedDuration * 2.5))
      conflicts.push('Durata barra poco plausibile per testo e BPM');
    const previous = bars[bars.length - 1];
    if (previous && start < previous.start + 0.08)
      conflicts.push('Ordine barre non coerente con la registrazione');
    if (previous && start < previous.end - 0.25)
      conflicts.push('Barra sovrapposta alla precedente oltre il margine possibile');

    // Candidati alternativi da onset/griglia: se sono vicini allo score
    // scelto, il sistema si ferma invece di scegliere in silenzio.
    const candidates = [
      { start, end, score: coverage * 2 + meanSim + meanConf, label: 'Parole riconosciute' },
      ...(phrase ? [{ start: phrase.start, end: phrase.start + duration, score: coverage * 1.55 + phrase.confidence, label: 'Attacco della voce' }] : []),
      ...(input.beatAttack !== undefined ? [{
        start: input.beatAttack + Math.max(0, barNumber - input.target.bars[0]) * barSec,
        end: input.beatAttack + Math.max(0, barNumber - input.target.bars[0]) * barSec + duration,
        score: coverage * 1.2 + 0.35, label: 'Griglia del beat',
      }] : []),
    ].sort((a, b) => b.score - a.score);
    const alternative = candidates.find(c => Math.abs(c.start - start) > 0.28);
    if (alternative && candidates[0].score - alternative.score < 0.34 && coverage < 0.86)
      conflicts.push('Due attacchi possibili troppo vicini come prove');

    const confidence = clamp01(
      coverage * 0.46 + meanSim * 0.27 + meanConf * 0.17
      + (phrase && (insidePhrase || onsetDistance <= 0.28) ? 0.1 : 0)
      - conflicts.length * 0.055,
    );
    const ready = coverage >= 0.62 && confidence >= 0.62 && conflicts.length === 0;
    if (!ready && !conflicts.length) conflicts.push('Prove insufficienti per applicare la barra senza conferma');
    bars.push({
      bar: barNumber, section: group?.section ?? input.target.section,
      groupIndex: group?.index ?? 0, text: line?.text ?? '', start, end,
      confidence, coverage, status: ready ? 'pronta' : 'da-confermare',
      words, conflicts, candidates: candidates.slice(0, 3),
    });
    allConflicts.push(...conflicts.map(c => `Barra ${barNumber}: ${c}`));
  }

  const confidence = bars.length ? bars.reduce((s, b) => s + b.confidence, 0) / bars.length : 0;
  return {
    status: bars.every(b => b.status === 'pronta') ? 'pronta' : 'da-confermare',
    engine: input.engine ?? 'Vosk Android offline',
    model: input.model ?? 'vosk-model-small-it-0.22',
    createdAt: Date.now(), targetBars: [...input.target.bars], bars, confidence,
    conflicts: allConflicts,
    recognizedWords: bars.reduce((s, b) => s + b.words.filter(w => w.matched).length, 0),
    expectedWords: expected.length,
    unknownWords: [...new Set([...(Array.isArray(input.unknownWords) ? input.unknownWords.filter((x): x is string => typeof x === 'string') : []), ...(asr.some(w => normalizeWord(w.word) === 'unk' || w.word === '[unk]') ? bars.flatMap(b => b.words.filter(w => !w.matched).map(w => w.text)) : [])])].slice(0, 100),
  };
}

export function confirmAlignment(
  alignment: TakeAlignment,
  corrections: Record<number, { start: number; end: number }>,
): TakeAlignment {
  const bars = alignment.bars.map(bar => {
    const correction = corrections[bar.bar];
    if (!correction && bar.status === 'pronta') return { ...bar, status: 'confermata' as const, conflicts: [] };
    const start = Math.max(0, correction?.start ?? bar.start);
    const end = Math.max(start + 0.03, correction?.end ?? bar.end);
    return {
      ...bar, start, end, status: 'confermata' as const, confidence: 1,
      conflicts: [], words: bar.words.map((word, i) => {
        if (word.matched && !correction) return word;
        const a = start + (end - start) * (i / Math.max(1, bar.words.length));
        const b = start + (end - start) * ((i + 1) / Math.max(1, bar.words.length));
        return { ...word, start: a, end: Math.max(a + 0.01, b), estimated: true };
      }),
    };
  });
  return { ...alignment, bars, status: 'confermata', confidence: 1, conflicts: [] };
}

/** Applica solo allineamenti pronti/confermati; mai barre bloccate. */
export function applyAlignmentToAttacks(
  attacksInput: AttackAnchor[], parsed: ParsedLyrics, alignment: TakeAlignment,
): AttackAnchor[] {
  if (alignment.status === 'da-confermare' || alignment.status === 'errore') return normalizeAttacks(attacksInput);
  const byKey = new Map(normalizeAttacks(attacksInput).map(a => [attackKey(a), a]));
  const confirmed = alignment.status === 'confermata';
  for (const bar of alignment.bars) {
    if (bar.status === 'da-confermare') continue;
    const key = `barra:${bar.bar}`;
    const existing = byKey.get(key);
    if (existing?.origin === 'manuale') continue;
    byKey.set(key, {
      id: existing?.id ?? `attacco-barra-${bar.bar}`, kind: 'barra', bar: bar.bar,
      groupIndex: bar.groupIndex, section: bar.section, label: `Barra ${bar.bar} · ${bar.section}`,
      time: bar.start, origin: confirmed ? 'manuale' : 'automatico',
      confidence: confirmed ? 1 : bar.confidence, locked: confirmed,
      candidates: bar.candidates?.map(c => c.start),
    });
    const groupKey = `gruppo:${bar.groupIndex}`;
    const group = parsed.groups[bar.groupIndex];
    if (group && bar.bar === group.startBar) {
      const existingGroup = byKey.get(groupKey);
      if (existingGroup?.origin !== 'manuale') {
        byKey.set(groupKey, {
          id: existingGroup?.id ?? `attacco-gruppo-${bar.groupIndex}`, kind: 'gruppo',
          groupIndex: bar.groupIndex, section: bar.section,
          label: `${bar.section} · ${group.label}`, time: bar.start,
          origin: confirmed ? 'manuale' : 'automatico',
          confidence: confirmed ? 1 : bar.confidence, locked: confirmed,
        });
      }
    }
  }
  const first = alignment.bars[0];
  if (first) {
    const existingVoice = byKey.get('voce');
    if (existingVoice?.origin !== 'manuale') {
      byKey.set('voce', {
        id: existingVoice?.id ?? 'attacco-voce', kind: 'voce', time: first.start,
        origin: confirmed ? 'manuale' : 'automatico',
        confidence: confirmed ? 1 : first.confidence, locked: confirmed, label: 'Prima voce',
      });
    }
  }
  return normalizeAttacks([...byKey.values()]);
}

export function learnFromConfirmedAlignment(
  profileInput: VoiceTrainingProfile,
  before: TakeAlignment,
  after: TakeAlignment,
): VoiceTrainingProfile {
  const profile = normalizeVoiceTraining(profileInput);
  const byWord = new Map(profile.pronunciations.map(p => [p.word, { ...p, heardAs: [...p.heardAs] }]));
  let correctionMs = 0; let correctionSamples = 0;
  for (const bar of after.bars) {
    const old = before.bars.find(b => b.bar === bar.bar);
    if (old) {
      correctionMs += Math.abs(bar.start - old.start) * 1000;
      correctionSamples++;
    }
    const duration = Math.max(0.1, bar.end - bar.start);
    const pace = syllables(bar.text) / duration;
    if (pace >= 2 && pace <= 14) profile.syllablesPerSecond.push(pace);
    for (const word of bar.words) {
      const expected = normalizeWord(word.text);
      const heard = normalizeWord(word.heard ?? '');
      if (!word.matched || !expected || !heard || expected === heard || heard === 'unk') continue;
      const entry = byWord.get(expected) ?? { word: expected, heardAs: [], count: 0, updatedAt: Date.now() };
      if (!entry.heardAs.includes(heard)) entry.heardAs.push(heard);
      entry.count++; entry.updatedAt = Date.now();
      byWord.set(expected, entry);
    }
  }
  const sorted = [...after.bars].sort((a, b) => a.start - b.start);
  for (let i = 1; i < sorted.length; i++) {
    const pause = sorted[i].start - sorted[i - 1].end;
    if (pause >= 0 && pause <= 8) profile.pauseSeconds.push(pause);
  }
  profile.pronunciations = [...byWord.values()].sort((a, b) => b.count - a.count).slice(0, 2000);
  profile.confirmedBars += after.bars.length;
  profile.checkedBars += after.bars.length;
  profile.correctionMsTotal += correctionMs;
  profile.correctionSamples += correctionSamples;
  profile.syllablesPerSecond = profile.syllablesPerSecond.slice(-200);
  profile.pauseSeconds = profile.pauseSeconds.slice(-200);
  profile.updatedAt = Date.now();
  const learned = [
    ...(profile.pronunciations.length ? [`${profile.pronunciations.length} pronunce personali`] : []),
    ...(profile.syllablesPerSecond.length ? [`ritmo medio ${median(profile.syllablesPerSecond).toFixed(1)} sillabe/s`] : []),
    ...(profile.pauseSeconds.length ? [`pause tipiche ${median(profile.pauseSeconds).toFixed(2)} s`] : []),
  ];
  profile.learnedNotes = learned;
  return profile;
}
export function trainingSummary(profile: VoiceTrainingProfile): string[] {
  const p = normalizeVoiceTraining(profile);
  const out: string[] = [];
  if (p.pronunciations.length) out.push(`Ho imparato ${p.pronunciations.length} pronunce tue, inclusi slang e parole inglesi corrette da te.`);
  if (p.syllablesPerSecond.length) out.push(`Il tuo ritmo confermato è circa ${median(p.syllablesPerSecond).toFixed(1)} sillabe al secondo.`);
  if (p.pauseSeconds.length) out.push(`Le tue pause tipiche tra barre sono circa ${median(p.pauseSeconds).toFixed(2)} secondi.`);
  if (p.correctionSamples) out.push(`Correzione media sulle barre confermate: ${Math.round(p.correctionMsTotal / p.correctionSamples)} ms.`);
  if (!out.length) out.push('Non ho ancora esempi confermati: registra e conferma una take, oppure usa Allenamento voce.');
  return out;
}
export function activeAlignmentBars(project: Project): AlignedBar[] {
  const bars: {bar:AlignedBar;rank:number}[] = []; const anySolo=project.tracks.some(t=>t.solo);
  for (const track of project.tracks) {
    if (track.muted || (anySolo && !track.solo)) continue;
    if (track.kind !== 'Voce principale' && track.kind !== 'Cori') continue;
    for (const clip of track.clips) {
      if (clip.active === false || !clip.alignment) continue;
      if (clip.alignment.status !== 'pronta' && clip.alignment.status !== 'confermata') continue;
      const rank=(clip.alignment.status==='confermata'?4:0)+(track.kind==='Voce principale'?2:0); clip.alignment.bars.filter(b => b.status !== 'da-confermare').forEach(bar=>bars.push({bar,rank}));
    }
  }
  // In caso di take sovrapposte vince l'ultima attiva nel progetto; le
  // altre restano salvate sulla clip e tornano se la riattivi.
  const byBar = new Map<number, {bar:AlignedBar;rank:number}>(); bars.forEach(x=>{const old=byBar.get(x.bar.bar); if(!old||x.rank>=old.rank) byBar.set(x.bar.bar,x)});
  return [...byBar.values()].map(x=>x.bar).sort((a, b) => a.bar - b.bar);
}
export function shiftAlignment(alignment: TakeAlignment | undefined, delta: number): TakeAlignment | undefined {
  if (!alignment || !delta) return alignment;
  return { ...alignment, bars: alignment.bars.map(bar => ({
    ...bar, start: Math.max(0, bar.start + delta), end: Math.max(0.03, bar.end + delta),
    words: bar.words.map(w => ({ ...w, start: Math.max(0, w.start + delta), end: Math.max(0.01, w.end + delta) })),
    candidates: bar.candidates?.map(c => ({ ...c, start: Math.max(0, c.start + delta), end: Math.max(0.03, c.end + delta) })),
  })) };
}
