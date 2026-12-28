import { useEffect, useRef, useState } from 'react';
import { getSpeechRecognitionCtor, createSpeechController } from './lib/speech.js';
import { useStudentExamStore } from './store.js';

interface SpeakingPanelProps {
  qid: string;
  prepSeconds: number;
  speakSeconds: number;
}

export default function SpeakingPanel({ qid, prepSeconds, speakSeconds }: SpeakingPanelProps) {
  const { spokenAnswers, pendingSpokenQids, saveSpokenAnswer, retrySpokenUpload } = useStudentExamStore();
  const savedAnswer = spokenAnswers[qid];
  const isPendingUpload = pendingSpokenQids.includes(qid);

  const [phase, setPhase] = useState<'prep' | 'speaking' | 'done'>(() => (savedAnswer ? 'done' : 'prep'));
  const [timer, setTimer] = useState<number>(prepSeconds);
  const [finalText, setFinalText] = useState<string>(savedAnswer?.transcript || '');
  const [interimText, setInterimText] = useState<string>('');
  const [sttError, setSttError] = useState<string | null>(savedAnswer?.sttError || null);
  const [saving, setSaving] = useState(false);
  const [micLevel, setMicLevel] = useState(0);

  const phaseRef = useRef(phase);
  const timerRef = useRef(timer);
  const startedAtRef = useRef<number | null>(null);
  const speechCtrlRef = useRef<ReturnType<typeof createSpeechController> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const finishedRef = useRef(false);
  const activeQidRef = useRef(qid);
  activeQidRef.current = qid;

  phaseRef.current = phase;
  timerRef.current = timer;

  // Reset local view state when switching between questions
  useEffect(() => {
    const existing = useStudentExamStore.getState().spokenAnswers[qid];
    finishedRef.current = Boolean(existing);
    setPhase(existing ? 'done' : 'prep');
    setTimer(prepSeconds);
    setFinalText(existing?.transcript || '');
    setInterimText('');
    setSttError(existing?.sttError || null);
    return () => {
      stopMediaOnly();
    };
  }, [qid, prepSeconds]);

  const stopMicMeter = () => {
    if (rafRef.current != null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setMicLevel(0);
  };

  const stopMediaOnly = () => {
    stopMicMeter();
    if (speechCtrlRef.current) {
      speechCtrlRef.current.stop();
      speechCtrlRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
  };

  const finishAndSave = async () => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const targetQid = qid;
    setPhase('done');
    setSaving(true);

    const ctrl = speechCtrlRef.current;
    if (ctrl) {
      ctrl.stop();
      speechCtrlRef.current = null;
    }

    const transcript = ctrl ? ctrl.getTranscript() : finalText;
    const errorCode = ctrl?.getLastError() || sttError;
    const durationMs = startedAtRef.current ? Math.max(0, Date.now() - startedAtRef.current) : 0;

    let audioBlob: Blob | null = null;
    let audioMime: string | null = null;

    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      const rec = recorderRef.current;
      audioMime = rec.mimeType || 'audio/webm';
      await new Promise<void>((resolve) => {
        const fallbackTimer = setTimeout(resolve, 1500);
        rec.onstop = () => {
          clearTimeout(fallbackTimer);
          resolve();
        };
        try {
          rec.stop();
        } catch {
          clearTimeout(fallbackTimer);
          resolve();
        }
      });
      if (chunksRef.current.length > 0) {
        audioBlob = new Blob(chunksRef.current, { type: audioMime });
      }
    }

    stopMicMeter();
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }

    if (activeQidRef.current === targetQid) {
      setFinalText(transcript);
      setInterimText('');
    }
    try {
      await saveSpokenAnswer({
        qid: targetQid,
        transcript,
        durationMs,
        sttError: errorCode,
        audioBlob,
        audioMime
      });
    } finally {
      if (activeQidRef.current === targetQid) {
        setSaving(false);
      }
    }
  };

  const startSpeaking = async () => {
    if (phaseRef.current === 'speaking' || finishedRef.current) return;
    setPhase('speaking');
    setTimer(speakSeconds);
    startedAtRef.current = Date.now();
    chunksRef.current = [];
    setSttError(null);

    // Start MediaRecorder for audio backup
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        streamRef.current = stream;

        // Live microphone level bar so students know their mic is active
        try {
          const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
          if (AudioCtx) {
            const ctx = new AudioCtx();
            audioCtxRef.current = ctx;
            const src = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            src.connect(analyser);
            const data = new Uint8Array(analyser.frequencyBinCount);
            const tick = () => {
              if (!audioCtxRef.current) return;
              analyser.getByteFrequencyData(data);
              const avg = data.reduce((a, b) => a + b, 0) / data.length;
              setMicLevel(Math.min(100, Math.round((avg / 128) * 100)));
              rafRef.current = requestAnimationFrame(tick);
            };
            tick();
          }
        } catch {
          // Ignore Web Audio errors on restricted devices
        }

        if (typeof MediaRecorder !== 'undefined') {
          const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 24000 });
          recorder.ondataavailable = (ev) => {
            if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
          };
          recorder.start(1000);
          recorderRef.current = recorder;
        }
      }
    } catch (err: any) {
      setSttError(err?.name || 'mic_error');
    }

    // Start SpeechRecognition (en-IN, continuous, auto-restart while time remains)
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setSttError('speech_not_supported');
      return;
    }

    const ctrl = createSpeechController({
      SpeechRecognitionCtor: Ctor,
      lang: 'en-IN',
      initialTranscript: finalText,
      hasTimeRemaining: () => phaseRef.current === 'speaking' && timerRef.current > 0,
      onTranscript: (ft, it) => {
        setFinalText(ft);
        setInterimText(it);
      },
      onError: (code) => {
        setSttError(code);
      }
    });
    speechCtrlRef.current = ctrl;
    try {
      ctrl.start();
    } catch {
      setSttError('start_failed');
    }
  };

  // Countdown timer for prep -> speaking -> done
  useEffect(() => {
    if (phase === 'done') return;
    const id = setInterval(() => {
      setTimer((prev) => {
        if (prev <= 1) {
          if (phaseRef.current === 'prep') {
            startSpeaking();
            return speakSeconds;
          }
          if (phaseRef.current === 'speaking') {
            finishAndSave();
            return 0;
          }
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [phase, speakSeconds]);

  const formatTimer = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="bg-[#fcfafa] border-2 border-brand-600 rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <span className="text-xs font-bold uppercase tracking-wider text-brand-700">
            {phase === 'prep' ? 'Get Ready' : phase === 'speaking' ? 'Recording Your Answer' : 'Answer Recorded'}
          </span>
          <p className="text-xs text-neutral-500 mt-0.5">
            {phase === 'prep'
              ? 'Read the question carefully. Recording starts when the timer hits zero, or click Start Speaking Now.'
              : phase === 'speaking'
                ? 'Speak clearly into your microphone. Click Stop & Save when you finish.'
                : saving
                  ? 'Saving your answer...'
                  : isPendingUpload
                    ? 'Saved on your device. Click Try Again to send it.'
                    : 'Your answer is saved.'}
          </p>
        </div>
        {phase !== 'done' && (
          <div className={`px-3 py-1.5 rounded-lg font-mono font-bold text-base border ${
            phase === 'speaking' ? 'bg-red-600 text-white border-red-600' : 'bg-white text-brand-700 border-red-200'
          }`}>
            {formatTimer(timer)}
          </div>
        )}
      </div>

      {sttError && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 px-3 py-2 rounded-lg text-xs space-y-1">
          <div>
            We had trouble turning your voice into text. Your voice is still recorded and your teacher will listen to it.
          </div>
          {(sttError === 'NotAllowedError' || sttError === 'not-allowed') && (
            <div className="text-xs text-amber-800">
              To turn on your mic in Chrome: click the <strong>lock icon</strong> next to the website address → set <strong>Microphone</strong> to <strong>Allow</strong> → click <strong>Record Again</strong>.
            </div>
          )}
          {(sttError === 'NotFoundError' || sttError === 'audio-capture') && (
            <div className="text-xs text-amber-800">
              We could not find a microphone. Plug in your headset/mic or type your answer in the box below.
            </div>
          )}
        </div>
      )}

      {phase === 'speaking' && (
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-neutral-500">
            <span>Mic Sound</span>
            <span>{micLevel > 5 ? 'We can hear you' : 'Very quiet'}</span>
          </div>
          <div className="w-full h-2 bg-red-50 rounded-full overflow-hidden border border-red-100">
            <div className="h-full bg-emerald-500 transition-all duration-75" style={{ width: `${micLevel}%` }} />
          </div>
        </div>
      )}

      {phase === 'done' ? (
        <textarea
          value={finalText}
          onChange={e => setFinalText(e.target.value)}
          rows={4}
          placeholder="No voice heard — you can type or fix your answer here, then click Save Answer."
          className="w-full bg-white border border-red-200 rounded-lg p-3 text-sm leading-relaxed text-[#2a2424] focus:outline-none focus:ring-2 focus:ring-brand-500"
        />
      ) : (
        <div className="bg-white border border-red-100 rounded-lg p-3 min-h-[100px] max-h-[220px] overflow-y-auto text-sm leading-relaxed text-[#2a2424]">
          {finalText || interimText ? (
            <>
              <span>{finalText}</span>
              {interimText && <span className="text-neutral-600 italic"> {interimText}</span>}
            </>
          ) : (
            <span className="text-neutral-600 italic">
              {phase === 'prep' ? 'Your words will appear here when you start speaking...' : 'Listening...'}
            </span>
          )}
        </div>
      )}

      <div className="flex items-center space-x-2.5">
        {phase === 'prep' && (
          <button type="button" onClick={startSpeaking} className="btn-primary btn-md">
            Start Speaking Now
          </button>
        )}
        {phase === 'speaking' && (
          <button type="button" onClick={finishAndSave} className="btn-primary btn-md">
            Stop &amp; Save Answer
          </button>
        )}
        {phase === 'done' && (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={async () => {
                setSaving(true);
                try {
                  await saveSpokenAnswer({
                    qid,
                    transcript: finalText,
                    durationMs: savedAnswer?.durationMs ?? 0,
                    sttError: null,
                    audioBlob: null,
                    audioMime: null
                  });
                } finally {
                  setSaving(false);
                }
              }}
              className="btn-primary btn-md"
            >
              {saving ? 'Saving...' : 'Save Answer'}
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={() => {
                stopMediaOnly();
                finishedRef.current = false;
                setFinalText('');
                setInterimText('');
                setSttError(null);
                setTimer(prepSeconds);
                setPhase('prep');
              }}
              className="btn-secondary btn-md"
            >
              Record Again
            </button>
          </>
        )}
        {phase === 'done' && isPendingUpload && !saving && (
          <button type="button" onClick={() => retrySpokenUpload(qid)} className="btn-secondary btn-md">
            Try Sending Again
          </button>
        )}
      </div>
    </div>
  );
}
