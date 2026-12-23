import { describe, it, expect, vi } from 'vitest';
import {
  getSpeechRecognitionCtor,
  createSpeechController,
  shouldOpenExplainPanel
} from './speech.js';

describe('Student Speech Helpers (T07, T08, T09, T11, T12)', () => {
  it('T09: returns null when browser lacks SpeechRecognition / webkitSpeechRecognition', () => {
    expect(getSpeechRecognitionCtor({} as any)).toBeNull();
  });

  it('T07 & T08: shouldOpenExplainPanel only opens when current chosen original key matches explainOn', () => {
    expect(shouldOpenExplainPanel('choose_explain', 'b', 'b')).toBe(true);
    expect(shouldOpenExplainPanel('choose_explain', 'b', 'a')).toBe(false);
    expect(shouldOpenExplainPanel('choose_explain', 'b', null)).toBe(false);
    expect(shouldOpenExplainPanel('mcq', 'a', 'a')).toBe(false);
    expect(shouldOpenExplainPanel('speak', null, null)).toBe(true);
  });

  it('T11: restarts on onend while time remains without losing or duplicating finalized words', () => {
    let instances: FakeRecognition[] = [];
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
      abort = vi.fn();
      constructor() {
        instances.push(this);
      }
    }

    let timeRemaining = true;
    const updates: string[] = [];
    const ctrl = createSpeechController({
      SpeechRecognitionCtor: FakeRecognition as any,
      lang: 'en-IN',
      hasTimeRemaining: () => timeRemaining,
      onTranscript: (finalText, interimText) => {
        updates.push(`${finalText}${interimText ? ` [${interimText}]` : ''}`.trim());
      }
    });

    ctrl.start();
    expect(instances.length).toBe(1);
    const rec = instances[0];
    expect(rec.lang).toBe('en-IN');
    expect(rec.continuous).toBe(true);
    expect(rec.interimResults).toBe(true);

    // First utterance finalized
    rec.onresult?.({
      resultIndex: 0,
      results: [
        Object.assign([{ transcript: 'A stack uses LIFO' }], { isFinal: true })
      ]
    });
    expect(ctrl.getTranscript()).toBe('A stack uses LIFO');

    // Browser fires onend on silence while time remains -> should restart
    rec.onend?.();
    expect(rec.start).toHaveBeenCalledTimes(2);

    // Second utterance repeats index 0 boundary + new finalized text -> no duplication
    rec.onresult?.({
      resultIndex: 0,
      results: [
        Object.assign([{ transcript: 'A stack uses LIFO' }], { isFinal: true }),
        Object.assign([{ transcript: 'and push pops from top' }], { isFinal: true })
      ]
    });
    expect(ctrl.getTranscript()).toBe('A stack uses LIFO and push pops from top');

    // Now time ends -> onend should NOT restart
    timeRemaining = false;
    rec.onend?.();
    expect(rec.start).toHaveBeenCalledTimes(2);
    ctrl.stop();
  });

  it('T12: records speech network error without clearing captured transcript', () => {
    let errorSeen: string | null = null;
    class FakeRecognition {
      lang = '';
      continuous = false;
      interimResults = false;
      onresult: ((e: any) => void) | null = null;
      onerror: ((e: any) => void) | null = null;
      onend: (() => void) | null = null;
      start = vi.fn();
      stop = vi.fn();
    }

    const ctrl = createSpeechController({
      SpeechRecognitionCtor: FakeRecognition as any,
      hasTimeRemaining: () => true,
      onError: (err) => { errorSeen = err; }
    });

    ctrl.start();
    const rec = (ctrl as any).getInstance() as FakeRecognition;
    rec.onresult?.({
      resultIndex: 0,
      results: [Object.assign([{ transcript: 'Queue uses FIFO' }], { isFinal: true })]
    });
    rec.onerror?.({ error: 'network' });

    expect(errorSeen).toBe('network');
    expect(ctrl.getLastError()).toBe('network');
    expect(ctrl.getTranscript()).toBe('Queue uses FIFO');
    ctrl.stop();
  });
});
