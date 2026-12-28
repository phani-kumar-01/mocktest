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

const DEFAULT_MODELS: Record<Exclude<LlmJudgeProvider, 'disabled'>, string> = {
  gemini: 'gemini-2.0-flash',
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
 * Optional Pass 2 judge for flagged/borderline/opposite-meaning spoken answers.
 * Supports free tiers: Google AI Studio (gemini), Groq (groq), and OpenRouter (openrouter).
 * Runs over HTTP (~0 MB RAM on Service 2) and returns null on any error/timeout
 * so the scorer always falls back gracefully to Pass 1 (MiniLM + teacher review).
 */
export async function judgeTranscriptWithLlm(params: {
  questionBody?: string;
  transcript: string;
  keyPoints: KeyPoint[];
  timeoutMs?: number;
}): Promise<LlmJudgeVerdict | null> {
  const { provider, apiKey, model } = getLlmJudgeConfig();
  if (provider === 'disabled' || !apiKey) return null;
  if (!params.transcript.trim() || params.keyPoints.length === 0) return null;

  const prompt = [
    'You are a strict, fair exam grader. Grade the student spoken answer (which may have minor speech-to-text errors like a dropped keyword) ONLY against the rubric key points.',
    'Watch carefully for OPPOSITE MEANING / NEGATION traps (e.g. saying "mutable" instead of "immutable", or "faster" instead of "slower").',
    'Treat synonyms like "cannot be changed" and "immutable" as equivalent.',
    'Return ONLY valid JSON matching this schema:',
    '{"contradiction": boolean, "shortFeedback": string, "points": [{"text": string, "status": "covered"|"partial"|"missing", "marks": number, "reason": string}]}',
    '',
    params.questionBody ? `Question: ${params.questionBody}` : '',
    `Key points: ${JSON.stringify(params.keyPoints)}`,
    `Student answer: ${params.transcript}`
  ].filter(Boolean).join('\n');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 12_000);

  try {
    let rawJsonText = '';

    if (provider === 'gemini') {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0,
            responseMimeType: 'application/json'
          }
        })
      });
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      rawJsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    } else if (provider === 'groq' || provider === 'openrouter') {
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
      if (!res.ok) return null;
      const data = (await res.json()) as any;
      rawJsonText = data?.choices?.[0]?.message?.content || '';
    }

    if (!rawJsonText.trim()) return null;
    const cleaned = rawJsonText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
    const parsed = JSON.parse(cleaned);
    const points = Array.isArray(parsed.points) ? parsed.points : [];

    const normalizedPoints: LlmJudgePointResult[] = params.keyPoints.map((kp, i) => {
      const match = points[i] || {};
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

    const suggestedScore = Number(
      normalizedPoints.reduce((sum, p) => sum + p.marks, 0).toFixed(2)
    );

    return {
      provider,
      model,
      contradiction: Boolean(parsed.contradiction),
      shortFeedback: typeof parsed.shortFeedback === 'string' ? parsed.shortFeedback.slice(0, 220) : '',
      suggestedScore,
      pointResults: normalizedPoints
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface BatchJudgeItem {
  id: string; // Real DB id (never sent to the LLM; mapped to anonymous s1..sN)
  transcript: string;
}

/**
 * Grade many student answers for ONE question in large batched calls (default 50/call).
 * Uses anonymous short IDs (s1..sN) to save output tokens and protect student privacy,
 * verifies every ID is returned, and retries missing IDs once in smaller chunks.
 * Safe fallback: returns verdicts only for successfully graded items.
 */
export async function judgeBatchWithLlm(params: {
  questionBody?: string;
  keyPoints: KeyPoint[];
  items: BatchJudgeItem[];
  batchSize?: number;
  timeoutMs?: number;
}): Promise<Map<string, LlmJudgeVerdict>> {
  const results = new Map<string, LlmJudgeVerdict>();
  const { provider, apiKey, model } = getLlmJudgeConfig();
  if (provider === 'disabled' || !apiKey) return results;
  if (params.keyPoints.length === 0 || params.items.length === 0) return results;

  const nonEmpty = params.items.filter(i => i.transcript.trim().length > 0);
  if (nonEmpty.length === 0) return results;

  const batchSize = Math.max(1, Math.min(params.batchSize ?? 50, 200));

  async function callChunk(chunk: BatchJudgeItem[], allowRetry: boolean): Promise<void> {
    const anonToReal = new Map<string, string>();
    const payloadAnswers = chunk.map((item, idx) => {
      const anonId = `s${idx + 1}`;
      anonToReal.set(anonId, item.id);
      return { id: anonId, answer: item.transcript.trim() };
    });

    const prompt = [
      'You are a strict, fair exam grader. Grade EACH student answer (may contain minor speech-to-text errors like a dropped keyword) ONLY against the rubric key points.',
      'Watch carefully for OPPOSITE MEANING / NEGATION traps (e.g. "mutable" instead of "immutable", "faster" instead of "slower").',
      'Treat synonyms like "cannot be changed" and "immutable" as equivalent.',
      'Return ONLY valid JSON matching this exact schema, with one entry per input id:',
      '{"results": [{"id": "s1", "contradiction": boolean, "shortFeedback": string, "points": [{"text": string, "status": "covered"|"partial"|"missing", "marks": number, "reason": string}]}]}',
      '',
      params.questionBody ? `Question: ${params.questionBody}` : '',
      `Key points: ${JSON.stringify(params.keyPoints)}`,
      `Student answers: ${JSON.stringify(payloadAnswers)}`
    ].filter(Boolean).join('\n');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), params.timeoutMs ?? 45_000);

    try {
      let rawJsonText = '';
      let status = 200;

      if (provider === 'gemini') {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
        const res = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0,
              responseMimeType: 'application/json'
            }
          })
        });
        status = res.status;
        if (res.ok) {
          const data = (await res.json()) as any;
          rawJsonText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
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
          const data = (await res.json()) as any;
          rawJsonText = data?.choices?.[0]?.message?.content || '';
        }
      }

      if (status === 429 && allowRetry) {
        clearTimeout(timer);
        await new Promise(r => setTimeout(r, 15_000));
        await callChunk(chunk, false);
        return;
      }
      if (!rawJsonText.trim()) return;

      const cleaned = rawJsonText.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
      const parsed = JSON.parse(cleaned);
      const rows = Array.isArray(parsed.results) ? parsed.results : [];

      for (const row of rows) {
        const realId = anonToReal.get(String(row?.id || ''));
        if (!realId) continue;

        const points = Array.isArray(row.points) ? row.points : [];
        const normalizedPoints: LlmJudgePointResult[] = params.keyPoints.map((kp, i) => {
          const match = points[i] || {};
          const pStatus: 'covered' | 'partial' | 'missing' =
            match.status === 'covered' || match.status === 'partial' ? match.status : 'missing';
          const maxMarks = Number(kp.marks || 1);
          const rawMarks = typeof match.marks === 'number' && Number.isFinite(match.marks)
            ? Math.max(0, Math.min(maxMarks, match.marks))
            : (pStatus === 'covered' ? maxMarks : pStatus === 'partial' ? maxMarks * 0.5 : 0);

          return {
            text: kp.text,
            status: pStatus,
            marks: Number(rawMarks.toFixed(2)),
            reason: typeof match.reason === 'string' ? match.reason.slice(0, 180) : ''
          };
        });

        const suggestedScore = Number(
          normalizedPoints.reduce((sum, p) => sum + p.marks, 0).toFixed(2)
        );

        results.set(realId, {
          provider,
          model,
          contradiction: Boolean(row.contradiction),
          shortFeedback: typeof row.shortFeedback === 'string' ? row.shortFeedback.slice(0, 220) : '',
          suggestedScore,
          pointResults: normalizedPoints
        });
      }

      // Retry any dropped/missing IDs once in smaller sub-batches (max 15)
      if (allowRetry) {
        const missing = chunk.filter(item => !results.has(item.id));
        if (missing.length > 0 && missing.length < chunk.length) {
          for (let i = 0; i < missing.length; i += 15) {
            await callChunk(missing.slice(i, i + 15), false);
          }
        }
      }
    } catch {
      // Safe fallback: caller keeps Pass 1 MiniLM score for any ungraded items
    } finally {
      clearTimeout(timer);
    }
  }

  for (let i = 0; i < nonEmpty.length; i += batchSize) {
    await callChunk(nonEmpty.slice(i, i + batchSize), true);
  }

  return results;
}
