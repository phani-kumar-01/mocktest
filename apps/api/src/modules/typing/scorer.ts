export interface TypingMistake {
  index: number;
  expected: string;
  actual: string;
}

export interface TypingScoreResult {
  wpm: number;
  accuracyPct: number;
  correctChars: number;
  totalChars: number;
  mistakes: TypingMistake[];
}

/**
 * Server-authoritative typing scorer.
 * Uses standard 5-characters-per-word formula for WPM and character-level accuracy.
 */
export function scoreTypingAttempt(params: {
  referenceText: string;
  typedText: string;
  durationMs: number;
}): TypingScoreResult {
  const ref = (params.referenceText || '').trim();
  const typed = (params.typedText || '').trim();
  const minutes = Math.max(params.durationMs / 60_000, 1 / 60); // floor 1s to avoid Infinity

  const maxLen = Math.max(ref.length, typed.length);
  if (ref.length === 0) {
    return { wpm: 0, accuracyPct: 0, correctChars: 0, totalChars: typed.length, mistakes: [] };
  }

  let correctChars = 0;
  for (let i = 0; i < Math.min(ref.length, typed.length); i++) {
    if (ref[i] === typed[i]) correctChars += 1;
  }

  const accuracyPct = maxLen > 0 ? Number(((correctChars / maxLen) * 100).toFixed(1)) : 0;
  const rawWords = correctChars / 5;
  const wpm = Number((rawWords / minutes).toFixed(1));

  // Capture word-level mismatches (first 25 for feedback/analytics)
  const refWords = ref.split(/\s+/).filter(Boolean);
  const typedWords = typed.split(/\s+/).filter(Boolean);
  const mistakes: TypingMistake[] = [];
  for (let i = 0; i < refWords.length && mistakes.length < 25; i++) {
    const expected = refWords[i];
    const actual = typedWords[i] ?? '';
    if (expected !== actual) {
      mistakes.push({ index: i, expected, actual });
    }
  }

  return {
    wpm,
    accuracyPct,
    correctChars,
    totalChars: ref.length,
    mistakes
  };
}
