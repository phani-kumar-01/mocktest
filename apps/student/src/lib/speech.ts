export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: any) => void) | null;
  onerror: ((event: any) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export function getSpeechRecognitionCtor(win?: any): SpeechRecognitionCtor | null {
  const target = win ?? (typeof window !== 'undefined' ? window : null);
  if (!target) return null;
  return target.SpeechRecognition || target.webkitSpeechRecognition || null;
}

/**
 * Determine whether the speaking panel should be open for a given question.
 * Always compares using ORIGINAL option keys so shuffled options work identically.
 */
export function shouldOpenExplainPanel(
  type: string | undefined,
  explainOn: string | null | undefined,
  chosenOriginalKey: string | null | undefined
): boolean {
  const qType = type || 'mcq';
  if (qType === 'speak') return true;
  if (qType === 'choose_explain') {
    if (!explainOn || !chosenOriginalKey) return false;
    return chosenOriginalKey.trim().toLowerCase() === explainOn.trim().toLowerCase();
  }
  return false;
}

/**
 * Merge newly finalized transcript segment onto accumulated finalized text
 * without losing words or duplicating overlapping boundaries when browsers
 * restart SpeechRecognition after silence.
 */
function mergeFinalSegment(accumulated: string, incoming: string): string {
  const base = accumulated.trim();
  const next = incoming.trim();
  if (!next) return base;
  if (!base) return next;
  if (base === next || base.endsWith(next)) return base;
  if (next.startsWith(base)) return next;

  // Check word-level suffix/prefix overlap
  const baseWords = base.split(/\s+/);
  const nextWords = next.split(/\s+/);
  const maxOverlap = Math.min(baseWords.length, nextWords.length, 15);
  for (let len = maxOverlap; len > 0; len--) {
    const suffix = baseWords.slice(-len).join(' ').toLowerCase();
    const prefix = nextWords.slice(0, len).join(' ').toLowerCase();
    if (suffix === prefix) {
      return [...baseWords, ...nextWords.slice(len)].join(' ');
    }
  }

  return `${base} ${next}`;
}

export interface SpeechControllerOptions {
  SpeechRecognitionCtor: SpeechRecognitionCtor;
  lang?: string;
  initialTranscript?: string;
  hasTimeRemaining: () => boolean;
  onTranscript?: (finalText: string, interimText: string) => void;
  onError?: (errorCode: string) => void;
}

export function createSpeechController(options: SpeechControllerOptions) {
  let finalTranscript = (options.initialTranscript || '').trim();
  let interimTranscript = '';
  let lastError: string | null = null;
  let stoppedManually = false;
  let instance: SpeechRecognitionLike | null = null;

  const ensureInstance = () => {
    if (instance) return instance;
    const rec = new options.SpeechRecognitionCtor();
    rec.lang = options.lang || 'en-IN';
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event: any) => {
      let localInterim = '';
      const results = event?.results || [];
      for (let i = event?.resultIndex ?? 0; i < results.length; i++) {
        const res = results[i];
        const text = String(res?.[0]?.transcript || '').trim();
        if (!text) continue;
        if (res.isFinal) {
          finalTranscript = mergeFinalSegment(finalTranscript, text);
        } else {
          localInterim = localInterim ? `${localInterim} ${text}` : text;
        }
      }
      interimTranscript = localInterim;
      options.onTranscript?.(finalTranscript, interimTranscript);
    };

    rec.onerror = (event: any) => {
      const code = String(event?.error || 'unknown');
      if (code === 'aborted' && stoppedManually) return;
      lastError = code;
      options.onError?.(code);
    };

    rec.onend = () => {
      if (!stoppedManually && options.hasTimeRemaining()) {
        try {
          rec.start();
        } catch {
          // Browser may throw if already restarting; next tick/event will handle
        }
      }
    };

    instance = rec;
    return rec;
  };

  return {
    start() {
      stoppedManually = false;
      const rec = ensureInstance();
      rec.start();
    },
    stop() {
      stoppedManually = true;
      if (interimTranscript.trim()) {
        finalTranscript = mergeFinalSegment(finalTranscript, interimTranscript);
        interimTranscript = '';
        options.onTranscript?.(finalTranscript, '');
      }
      if (instance) {
        try {
          instance.stop();
        } catch {
          // Ignore stop errors if already ended
        }
      }
    },
    getTranscript() {
      return finalTranscript;
    },
    getLastError() {
      return lastError;
    },
    getInstance() {
      return instance;
    }
  };
}
