import { KeyPoint } from '@elite/shared';

export type LlmJudgeProvider = 'gemini' | 'groq' | 'openrouter' | 'disabled';

export interface LlmJudgePointResult {
  text: string;
  status: 'covered' | 'partial' | 'missing';
  marks: number;
  reason: string;
}

export interface LlmJudgeVerdict {
  provider: string;
  model: string;
  contradiction: boolean;
  shortFeedback: string;
  suggestedScore: number;
  pointResults: LlmJudgePointResult[];
}

export interface BatchJudgeItem {
  id: string; // Real DB id (never sent to the LLM)
  rollNo?: string | null; // Used only to derive anonymous 1-letter + 4-digit code (e.g. A0542)
  transcript: string;
}

const DEFAULT_MODELS: Record<Exclude<LlmJudgeProvider, 'disabled'>, string> = {
  gemini: 'gemini-3.1-flash-lite',
  groq: 'openai/gpt-oss-20b',
  openrouter: 'meta-llama/llama-3.3-70b-instruct:free'
};

export function getLlmJudgeConfig(): {
  provider: LlmJudgeProvider;
  apiKey: string;
  model: string;
} {
  const raw = (process.env.LLM_JUDGE_PROVIDER || 'disabled').toLowerCase();
  const provider: LlmJudgeProvider =
    raw === 'gemini' || raw === 'groq' || raw === 'openrouter' ? raw : 'disabled';
  const apiKey = process.env.LLM_JUDGE_API_KEY || '';
  const model = process.env.LLM_JUDGE_MODEL || (provider === 'disabled' ? '' : DEFAULT_MODELS[provider]);
  return { provider, apiKey, model };
}

export function isLlmJudgeEnabled(): boolean {
  const cfg = getLlmJudgeConfig();
  return cfg.provider !== 'disabled' && Boolean(cfg.apiKey);
}

/**
 * Generates collision-proof anonymous codes in the format: 1 uppercase letter + last 4 digits (e.g. A0542).
 * Protects student privacy (no names/emails/full roll numbers sent) while preventing mixed answers in bulk batches.
 */
export function buildAnonymousBatchCodes(items: BatchJudgeItem[]): {
  anonToReal: Map<string, string>;
  codeById: Map<string, string>;
} {
  const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // excludes I/O for visual clarity
  const used = new Set<string>();
  const anonToReal = new Map<string, string>();
  const codeById = new Map<string, string>();

  items.forEach((item, idx) => {
    const digitsOnly = String(item.rollNo || item.id).replace(/\D/g, '');
    const last4 = (digitsOnly.slice(-4) || String(idx + 1)).padStart(4, '0');
    let letterIdx = idx % LETTERS.length;
    let code = `${LETTERS[letterIdx]}${last4}`;
    let guard = 0;
    while (used.has(code) && guard < LETTERS.length) {
      letterIdx = (letterIdx + 1) % LETTERS.length;
      code = `${LETTERS[letterIdx]}${last4}`;
      guard += 1;
    }
    if (used.has(code)) {
      code = `${LETTERS[letterIdx]}${last4}_${idx}`;
    }
    used.add(code);
    anonToReal.set(code, item.id);
    codeById.set(item.id, code);
  });

  return { anonToReal, codeById };
}

function normalizePointResults(
  keyPoints: KeyPoint[],
  rawPoints: unknown
): { pointResults: LlmJudgePointResult[]; suggestedScore: number } {
  const points = Array.isArray(rawPoints) ? rawPoints : [];
  const pointResults: LlmJudgePointResult[] = keyPoints.map((kp, i) => {
    const match = (points[i] as Record<string, unknown>) || {};
    const status: 'covered' | 'partial' | 'missing' =
      match.status === 'covered' || match.status === 'partial' ? match.status : 'missing';
    const maxMarks = Number(kp.marks || 1);
    const rawMarks = typeof match.marks === 'number' && Number.isFinite(match.marks)
      ? Math.max(0, Math.min(maxMarks, match.marks))
      : (status === 'covered' ? maxMarks : status === 'partial' ? maxMarks * 0.5 : 0);

    return {
      text: kp.text,
      status,
      marks: Number(rawMarks.toFixed(2)),
      reason: typeof match.reason === 'string' ? match.reason.slice(0, 180) : ''
    };
  });

  const suggestedScore = Number(pointResults.reduce((sum, p) => sum + p.marks, 0).toFixed(2));
  return { pointResults, suggestedScore };
}

async function callLlmProvider(
  prompt: string,
  timeoutMs: number
): Promise<{ status: number; json: Record<string, unknown> | null; provider: string; model: string }> {
  const { provider, apiKey, model } = getLlmJudgeConfig();
  if (provider === 'disabled' || !apiKey) {
    return { status: 0, json: null, provider, model };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let rawJsonText = '';
    let status = 0;

    if (provider === 'gemini') {
      const url = 'https://generativelanguage.googleapis.com/v1beta/interactions';
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          input: prompt
        })
      });
      status = res.status;
      if (res.ok) {
        const data = (await res.json()) as {
          output_text?: string;
          steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
          outputs?: Array<{ type?: string; text?: string }>;
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const stepTexts = (data?.steps || [])
          .filter(s => s?.type === 'model_output')
          .flatMap(s => s?.content || [])
          .filter(c => c?.type === 'text' && typeof c.text === 'string')
          .map(c => c.text as string);
        const outputTexts = (data?.outputs || [])
          .filter(o => o?.type === 'text' && typeof o.text === 'string')
          .map(o => o.text as string);
        rawJsonText =
          stepTexts.join('\n') ||
          outputTexts.join('\n') ||
          data?.output_text ||
          data?.candidates?.[0]?.content?.parts?.[0]?.text ||
          '';
      }
    } else {
      const endpoint = provider === 'groq'
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://openrouter.ai/api/v1/chat/completions';
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      };
      if (provider === 'openrouter') {
        headers['HTTP-Referer'] = process.env.APP_URL || 'https://elite-mock-test.local';
        headers['X-Title'] = 'Elite Mock Test Scorer';
      }
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: 'json_object' },
          messages: [{ role: 'user', content: prompt }]
        })
      });
      status = res.status;
      if (res.ok) {
        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        rawJsonText = data?.choices?.[0]?.message?.content || '';
      }
    }

    if (!rawJsonText.trim()) return { status, json: null, provider, model };
    const cleaned = rawJsonText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    return { status, json: JSON.parse(cleaned) as Record<string, unknown>, provider, model };
  } catch {
    return { status: 0, json: null, provider, model };
  } finally {
    clearTimeout(timer);
  }
}

export async function judgeTranscriptWithLlm(params: {
  questionBody?: string;
  transcript: string;
  keyPoints: KeyPoint[];
  timeoutMs?: number;
}): Promise<LlmJudgeVerdict | null> {
  if (!isLlmJudgeEnabled() || !params.transcript.trim() || params.keyPoints.length === 0) return null;

  const prompt = [
    'You are a strict, fair exam grader. Grade the student spoken answer (may have minor STT errors like a dropped keyword) ONLY against the rubric key points.',
    'Watch carefully for OPPOSITE MEANING / NEGATION traps (e.g. "mutable" instead of "immutable", "faster" instead of "slower").',
    'Treat synonyms like "cannot be changed" and "immutable" as equivalent, and accept ANY valid alternative approach, phrasing, or example listed in each key point\'s "alternatives" (or any other technically accurate approach).',
    'Return ONLY valid JSON: {"contradiction": boolean, "shortFeedback": string, "points": [{"text": string, "status": "covered"|"partial"|"missing", "marks": number, "reason": string}]}',
    params.questionBody ? `Question: ${params.questionBody}` : '',
    `Key points: ${JSON.stringify(params.keyPoints)}`,
    `Student answer: ${params.transcript}`
  ].filter(Boolean).join('\n');

  const { json, provider, model } = await callLlmProvider(prompt, params.timeoutMs ?? 12_000);
  if (!json) return null;

  const { pointResults, suggestedScore } = normalizePointResults(params.keyPoints, json.points);
  return {
    provider,
    model,
    contradiction: Boolean(json.contradiction),
    shortFeedback: typeof json.shortFeedback === 'string' ? json.shortFeedback.slice(0, 220) : '',
    suggestedScore,
    pointResults
  };
}

export async function judgeBatchWithLlm(params: {
  questionBody?: string;
  keyPoints: KeyPoint[];
  items: BatchJudgeItem[];
  batchSize?: number;
  timeoutMs?: number;
}): Promise<Map<string, LlmJudgeVerdict>> {
  const results = new Map<string, LlmJudgeVerdict>();
  if (!isLlmJudgeEnabled() || params.keyPoints.length === 0 || params.items.length === 0) return results;

  const nonEmpty = params.items.filter(i => i.transcript.trim().length > 0);
  if (nonEmpty.length === 0) return results;

  const batchSize = Math.max(1, Math.min(params.batchSize ?? 50, 200));

  async function callChunk(chunk: BatchJudgeItem[], allowRetry: boolean): Promise<void> {
    const { anonToReal, codeById } = buildAnonymousBatchCodes(chunk);
    const payloadAnswers = chunk.map(item => ({
      id: codeById.get(item.id)!,
      answer: item.transcript.trim()
    }));

    const prompt = [
      'You are a strict, fair exam grader. Grade EACH student answer (may contain minor STT errors) ONLY against the rubric key points.',
      'Each answer has a unique ID (1 uppercase letter + 4 digits, e.g. A0542). Return that EXACT ID for every answer so results never mix.',
      'Watch carefully for OPPOSITE MEANING / NEGATION traps.',
      'Accept ANY valid alternative approach, phrasing, or synonym listed in each key point\'s "alternatives" (or any other technically correct approach).',
      'Return ONLY valid JSON: {"results": [{"id": "A0542", "contradiction": boolean, "shortFeedback": string, "points": [{"text": string, "status": "covered"|"partial"|"missing", "marks": number, "reason": string}]}]}',
      params.questionBody ? `Question: ${params.questionBody}` : '',
      `Key points: ${JSON.stringify(params.keyPoints)}`,
      `Student answers: ${JSON.stringify(payloadAnswers)}`
    ].filter(Boolean).join('\n');

    const { status, json, provider, model } = await callLlmProvider(prompt, params.timeoutMs ?? 45_000);

    if (status === 429 && allowRetry) {
      await new Promise(r => setTimeout(r, 15_000));
      await callChunk(chunk, false);
      return;
    }
    if (!json) return;

    const rows = Array.isArray(json.results) ? json.results : [];
    for (const rawRow of rows) {
      const row = rawRow as Record<string, unknown>;
      const realId = anonToReal.get(String(row?.id || ''));
      if (!realId) continue;

      const { pointResults, suggestedScore } = normalizePointResults(params.keyPoints, row.points);
      results.set(realId, {
        provider,
        model,
        contradiction: Boolean(row.contradiction),
        shortFeedback: typeof row.shortFeedback === 'string' ? row.shortFeedback.slice(0, 220) : '',
        suggestedScore,
        pointResults
      });
    }

    if (allowRetry) {
      const missing = chunk.filter(item => !results.has(item.id));
      if (missing.length > 0 && missing.length < chunk.length) {
        for (let i = 0; i < missing.length; i += 15) {
          await callChunk(missing.slice(i, i + 15), false);
        }
      }
    }
  }

  for (let i = 0; i < nonEmpty.length; i += batchSize) {
    await callChunk(nonEmpty.slice(i, i + batchSize), true);
  }

  return results;
}
