import { KeyPoint } from '@elite/shared';

export type EmbedderFn = (texts: string[]) => Promise<number[][]>;

export interface ScoringThresholds {
  coveredThreshold: number; // default 0.65
  partialThreshold: number; // default 0.45
  borderlineBand: number;   // default 0.05
  windowSize: number;       // default 40 words
  windowStep: number;       // default 20 words
}

export interface PointScoreResult {
  text: string;
  maxMarks: number;
  awardedMarks: number;
  similarity: number;
  matchedWindow: string;
  status: 'covered' | 'partial' | 'missing';
  flags: string[];
}

export interface TranscriptScoringOutput {
  suggestedScore: number | null;
  pointResults: PointScoreResult[];
  flags: string[];
  wordCount: number;
}

export function getScoringThresholds(): ScoringThresholds {
  const num = (envKey: string, fallback: number) => {
    const raw = process.env[envKey];
    if (!raw) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  return {
    coveredThreshold: num('SPEAKING_COVERED_THRESHOLD', 0.65),
    partialThreshold: num('SPEAKING_PARTIAL_THRESHOLD', 0.45),
    borderlineBand: num('SPEAKING_BORDERLINE_BAND', 0.05),
    windowSize: num('SPEAKING_WINDOW_SIZE', 40),
    windowStep: num('SPEAKING_WINDOW_STEP', 20)
  };
}

const STT_NORMALIZATION_RULES: [RegExp, string][] = [
  [/\bno\s+sequel\b/gi, 'NoSQL'],
  [/\b(?:ess\s+queue\s+ell|s\s+q\s+l|sequel)\b/gi, 'SQL'],
  [/\b(?:life[\s-]+o|lie\s+foe)\b/gi, 'LIFO'],
  [/\b(?:fife[\s-]+o|fie\s+foe)\b/gi, 'FIFO'],
  [/\b(?:fibonachi|fib\s+o\s+nachi)\b/gi, 'Fibonacci'],
  [/\bjay\s+son\b/gi, 'JSON'],
  [/\bmew\s+tex\b/gi, 'mutex'],
  [/\bsema\s+four\b/gi, 'semaphore'],
  [/\bpoly\s+morphism\b/gi, 'polymorphism'],
  [/\bbig\s+oh\b/gi, 'Big-O'],
  [/\bd\s+n\s+s\b/gi, 'DNS'],
  [/\bt\s+c\s+p\b/gi, 'TCP'],
  [/\bu\s+d\s+p\b/gi, 'UDP'],
  [/\ba\s+p\s+i\b/gi, 'API'],
  [/\bh\s+t\s+t\s+p\s+s\b/gi, 'HTTPS'],
  [/\bh\s+t\s+t\s+p\b/gi, 'HTTP'],
  [/\bo\s+o\s+p\b/gi, 'OOP'],
  [/\bd\s+b\s+m\s+s\b/gi, 'DBMS'],
  [/\b(?:b\s+tree|bee\s+tree)\b/gi, 'B-tree'],
  [/\breg\s+ex\b/gi, 'regex'],
  [/\bc\s+i\s+c\s+d\b/gi, 'CI/CD']
];

const FILLER_WORDS_RE = /\b(?:um+|uh+|er+|erm+|ah+|hmm+|you\s+know)\b[,.]?/gi;

/**
 * Non-destructively normalize common STT mishears and strip pure vocal fillers
 * before embedding windowing. Preserves negation and opposing terms so trap
 * detection remains strict.
 */
export function normalizeTranscriptForScoring(transcript: string): string {
  let text = (transcript || '').trim();
  if (!text) return '';
  for (const [pattern, replacement] of STT_NORMALIZATION_RULES) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(FILLER_WORDS_RE, ' ');
  return text.replace(/\s+([.,!?;:])/g, '$1').replace(/\s{2,}/g, ' ').trim();
}

export function splitTranscriptWindows(
  transcript: string,
  windowSize = 40,
  windowStep = 20
): string[] {
  const clean = transcript.trim();
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];

  const windows: string[] = [];
  const seen = new Set<string>();
  const addWindow = (w: string) => {
    const t = w.trim();
    if (t && !seen.has(t)) {
      seen.add(t);
      windows.push(t);
    }
  };

  // Put sliding word windows first so long transcripts always start with bounded chunks
  if (words.length <= windowSize) {
    addWindow(words.join(' '));
  } else {
    for (let start = 0; start < words.length; start += windowStep) {
      const slice = words.slice(start, start + windowSize);
      if (slice.length === 0) break;
      addWindow(slice.join(' '));
      if (start + windowSize >= words.length) break;
    }
  }

  // Append shorter sentence/clause windows to reduce cross-sentence negation false positives
  const clauses = clean
    .split(/(?<=[.!?;])\s+|\bwhile\b|\bwhereas\b/i)
    .map(c => c.trim())
    .filter(c => {
      const len = c.split(/\s+/).length;
      return len >= 3 && len <= windowSize;
    });
  for (const c of clauses) {
    addWindow(c);
  }
  return windows;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.max(Math.sqrt(normA) * Math.sqrt(normB), 1e-12);
  if (normA === 0 || normB === 0) return 0;
  return dot / denom;
}

const NO_ANSWER_ADMISSION_RE = /^(?:(?:sorry|um+|uh+|well|sir|madam)[,\s]+)*(?:i\s+(?:don'?t|do\s+not|cannot|can'?t|did\s+not|didn'?t|have\s+not|haven'?t|am\s+not|never)\s+(?:know|remember|recall|studied|learned|sure|heard\s+of|done\s+any)|i\s+forgot|not\s+sure|no\s+idea)\b/i;

const NEGATION_RE = /\b(not|no|never|none|nothing|neither|nor|cannot|can't|don't|doesn't|didn't|won't|wouldn't|shouldn't|isn't|aren't|wasn't|weren't|without)\b/i;

const KNOWN_OPPOSING_PAIRS: [string, string][] = [
  ['lifo', 'fifo'],
  ['stack', 'queue'],
  ['push', 'pop'],
  ['enqueue', 'dequeue'],
  ['min', 'max'],
  ['ascending', 'descending'],
  ['synchronous', 'asynchronous'],
  ['mutable', 'immutable'],
  ['static', 'dynamic'],
  ['compiled', 'interpreted'],
  ['tcp', 'udp'],
  ['faster', 'slower'],
  ['increases', 'decreases'],
  ['higher', 'lower'],
  ['true', 'false'],
  ['left', 'right'],
  ['linear', 'binary'],
  ['best case', 'worst case'],
  ['pass by value', 'pass by reference'],
  ['o(1)', 'o(n)']
];

function hasNegation(text: string): boolean {
  return NEGATION_RE.test(text);
}

function hasOpposingTermMismatch(keyPoint: string, matchedWindow: string): boolean {
  const kpLower = keyPoint.toLowerCase();
  const winLower = matchedWindow.toLowerCase();
  for (const [a, b] of KNOWN_OPPOSING_PAIRS) {
    const aRe = new RegExp(`\\b${a}\\b`, 'i');
    const bRe = new RegExp(`\\b${b}\\b`, 'i');
    if (aRe.test(kpLower) && !bRe.test(kpLower) && bRe.test(winLower) && !aRe.test(winLower)) {
      return true;
    }
    if (bRe.test(kpLower) && !aRe.test(kpLower) && aRe.test(winLower) && !bRe.test(winLower)) {
      return true;
    }
  }
  return false;
}

const MAX_KP_CACHE_ENTRIES = 500;
const defaultKeyPointCache = new Map<string, number[][]>();

export function clearKeyPointCache() {
  defaultKeyPointCache.clear();
}

export async function scoreTranscriptWithEmbedder(params: {
  transcript: string;
  keyPoints: KeyPoint[];
  sttError?: string | null;
  embedder: EmbedderFn;
  questionId?: string;
  keyPointCache?: Map<string, number[][]>;
  thresholds?: Partial<ScoringThresholds>;
}): Promise<TranscriptScoringOutput> {
  const thresholds: ScoringThresholds = {
    ...getScoringThresholds(),
    ...(params.thresholds || {})
  };

  const trimmed = (params.transcript || '').trim();
  const words = trimmed ? trimmed.split(/\s+/).filter(Boolean) : [];
  const wordCount = words.length;
  const globalFlags = new Set<string>();

  if (params.sttError) {
    globalFlags.add('stt_error');
  }

  // Empty transcript goes directly to teacher review (never auto-zeroed)
  if (wordCount === 0) {
    globalFlags.add('empty_transcript');
    return {
      suggestedScore: null,
      wordCount: 0,
      flags: Array.from(globalFlags),
      pointResults: params.keyPoints.map(kp => ({
        text: kp.text,
        maxMarks: kp.marks,
        awardedMarks: 0,
        similarity: 0,
        matchedWindow: '',
        status: 'missing',
        flags: ['empty_transcript']
      }))
    };
  }

  if (wordCount < 10) {
    globalFlags.add('short_transcript');
  }

  // Detect pure short "I don't know / forgot / cannot recall" admissions so repeating
  // question keywords in an admission never inflates Pass 1 similarity scores.
  if (wordCount < 18 && NO_ANSWER_ADMISSION_RE.test(trimmed)) {
    globalFlags.add('no_answer_admission');
    return {
      suggestedScore: 0,
      wordCount,
      flags: Array.from(globalFlags),
      pointResults: params.keyPoints.map(kp => ({
        text: kp.text,
        maxMarks: kp.marks,
        awardedMarks: 0,
        similarity: 0,
        matchedWindow: trimmed,
        status: 'missing',
        flags: ['no_answer_admission']
      }))
    };
  }

  const normalizedForScoring = normalizeTranscriptForScoring(trimmed) || trimmed;
  const windows = splitTranscriptWindows(normalizedForScoring, thresholds.windowSize, thresholds.windowStep);
  const kpVariants = params.keyPoints.map(k => {
    const alts = Array.isArray(k.alternatives) ? k.alternatives.map(a => a.trim()).filter(Boolean) : [];
    return [k.text, ...alts];
  });
  const flatKpTexts = kpVariants.flat();
  const kpRanges: Array<{ start: number; count: number }> = [];
  let cursor = 0;
  for (const vars of kpVariants) {
    kpRanges.push({ start: cursor, count: vars.length });
    cursor += vars.length;
  }

  const cache = params.keyPointCache ?? (params.questionId ? defaultKeyPointCache : undefined);
  const cacheKey = params.questionId ? `${params.questionId}::${flatKpTexts.join('|')}` : undefined;

  let kpEmbeds: number[][];
  let winEmbeds: number[][];

  if (cache && cacheKey && cache.has(cacheKey)) {
    kpEmbeds = cache.get(cacheKey)!;
    winEmbeds = await params.embedder(windows);
  } else {
    // Batch key point variants + windows in a single inference call (faster on CPU)
    const embeddings = await params.embedder([...flatKpTexts, ...windows]);
    kpEmbeds = embeddings.slice(0, flatKpTexts.length);
    winEmbeds = embeddings.slice(flatKpTexts.length);

    if (cache && cacheKey && kpEmbeds.length > 0) {
      if (cache.size >= MAX_KP_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey !== undefined) cache.delete(oldestKey);
      }
      cache.set(cacheKey, kpEmbeds);
    }
  }

  let suggestedScore = 0;
  const pointResults: PointScoreResult[] = [];

  for (let i = 0; i < params.keyPoints.length; i++) {
    const kp = params.keyPoints[i];
    const range = kpRanges[i];
    const vars = kpVariants[i];
    let bestSim = -1;
    let bestWindow = windows[0] || '';
    let bestVariantText = kp.text;

    for (let v = 0; v < range.count; v++) {
      const kpVec = kpEmbeds[range.start + v] || [];
      const varText = vars[v];
      for (let j = 0; j < windows.length; j++) {
        const sim = cosineSimilarity(kpVec, winEmbeds[j] || []);
        if (sim > bestSim) {
          bestSim = sim;
          bestWindow = windows[j];
          bestVariantText = varText;
        }
      }
    }

    const sim = bestSim < 0 ? 0 : Math.round(bestSim * 1000) / 1000;
    let status: 'covered' | 'partial' | 'missing' = 'missing';
    let awardedMarks = 0;

    if (sim >= thresholds.coveredThreshold) {
      status = 'covered';
      awardedMarks = kp.marks;
    } else if (sim >= thresholds.partialThreshold) {
      status = 'partial';
      awardedMarks = Math.round((kp.marks / 2) * 100) / 100;
    }

    const pointFlags: string[] = [];
    if (
      Math.abs(sim - thresholds.coveredThreshold) <= thresholds.borderlineBand ||
      Math.abs(sim - thresholds.partialThreshold) <= thresholds.borderlineBand
    ) {
      pointFlags.push('borderline_score');
      globalFlags.add('borderline_score');
    }

    // Ignore false negation_mismatch when key point uses "cannot" to define a positive synonym like "immutable"
    const kpIsImmutableDef = /\bimmutable\b/i.test(bestVariantText) && /\bcannot\b|\bcan't\b/i.test(bestVariantText);
    const winSaysImmutable = /\bimmutable\b/i.test(bestWindow) && !/\bnot\s+immutable\b/i.test(bestWindow);
    if (hasNegation(bestVariantText) !== hasNegation(bestWindow) && !(kpIsImmutableDef && winSaysImmutable)) {
      pointFlags.push('negation_mismatch');
      globalFlags.add('negation_mismatch');
    }

    if (hasOpposingTermMismatch(bestVariantText, bestWindow)) {
      pointFlags.push('term_mismatch');
      globalFlags.add('term_mismatch');
    }

    suggestedScore += awardedMarks;
    pointResults.push({
      text: kp.text,
      maxMarks: kp.marks,
      awardedMarks,
      similarity: sim,
      matchedWindow: bestWindow,
      status,
      flags: pointFlags
    });
  }

  return {
    suggestedScore: Math.round(suggestedScore * 100) / 100,
    pointResults,
    flags: Array.from(globalFlags),
    wordCount
  };
}

let cachedPipelinePromise: Promise<any> | null = null;

/**
 * Lazy-load Xenova/all-MiniLM-L6-v2 (dtype: 'q8', mean pooling, normalised)
 * with low-memory ONNX Runtime settings tuned for 512 MB / fractional vCPU hosts.
 */
export async function getDefaultEmbedder(): Promise<EmbedderFn> {
  if (!cachedPipelinePromise) {
    cachedPipelinePromise = (async () => {
      const modName = '@huggingface/transformers';
      const { pipeline } = await import(modName);
      return pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
        dtype: 'q8',
        session_options: {
          enableCpuMemArena: false,
          intraOpNumThreads: 1,
          interOpNumThreads: 1,
          executionMode: 'sequential',
          graphOptimizationLevel: 'all'
        }
      });
    })();
  }

  const extractor = await cachedPipelinePromise;
  return async (texts: string[]) => {
    if (texts.length === 0) return [];
    const out = await extractor(texts, { pooling: 'mean', normalize: true });
    try {
      if (typeof out?.tolist === 'function') {
        return out.tolist() as number[][];
      }
      return [];
    } finally {
      // Explicitly free native tensor memory right after copying to JS arrays
      if (typeof out?.dispose === 'function') {
        out.dispose();
      }
    }
  };
}
