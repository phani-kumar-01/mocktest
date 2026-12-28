import { useEffect, useRef, useState } from 'react';
import { getSpeechRecognitionCtor, createSpeechController } from './lib/speech.js';

interface MicCheckProps {
  onReady: () => void;
  onCancel: () => void;
}

export default function MicCheck({ onReady, onCancel }: MicCheckProps) {
  const [speechSupported] = useState<boolean>(() => Boolean(getSpeechRecognitionCtor()));
  const [micStatus, setMicStatus] = useState<'idle' | 'requesting' | 'ready' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [testTranscript, setTestTranscript] = useState('');
  const [testingSpeech, setTestingSpeech] = useState(false);

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const speechCtrlRef = useRef<ReturnType<typeof createSpeechController> | null>(null);

  const cleanup = () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (speechCtrlRef.current) {
      speechCtrlRef.current.stop();
      speechCtrlRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    setTestingSpeech(false);
  };

  useEffect(() => cleanup, []);

  const requestMic = async () => {
    cleanup();
    setMicStatus('requesting');
    setErrorMsg(null);
    setTestTranscript('');

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setMicStatus('error');
      setErrorMsg('Your browser cannot use the microphone. Please open this test in Google Chrome.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const ctx = new AudioCtx();
      audioCtxRef.current = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      const loop = () => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sum += v * v;
        }
        const rms = Math.sqrt(sum / data.length);
        setLevel(Math.min(100, Math.round(rms * 300)));
        rafRef.current = requestAnimationFrame(loop);
      };
      loop();
      setMicStatus('ready');
    } catch (err: any) {
      setMicStatus('error');
      if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') {
        setErrorMsg('Microphone access is blocked. Click the lock icon next to the website address, allow the microphone, and click Try Again.');
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        setErrorMsg('We could not find a microphone. Plug in your headset or mic and click Try Again.');
      } else {
        setErrorMsg('We could not turn on your microphone. Please check your sound settings and try again.');
      }
    }
  };

  const toggleTestSentence = () => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) return;
    if (testingSpeech && speechCtrlRef.current) {
      speechCtrlRef.current.stop();
      speechCtrlRef.current = null;
      setTestingSpeech(false);
      return;
    }
    setTestTranscript('');
    const ctrl = createSpeechController({
      SpeechRecognitionCtor: Ctor,
      lang: 'en-IN',
      hasTimeRemaining: () => true,
      onTranscript: (finalText, interimText) => {
        setTestTranscript(`${finalText} ${interimText}`.trim());
      },
      onError: () => {
        setErrorMsg('We could not hear you clearly. Please check your mic and try speaking again.');
      }
    });
    speechCtrlRef.current = ctrl;
    ctrl.start();
    setTestingSpeech(true);
  };

  return (
    <div className="bg-white max-w-lg w-full rounded-xl border border-red-100 p-8 text-left space-y-5 shadow-sm">
      <div>
        <span className="text-xs font-semibold uppercase tracking-wider text-brand-700 bg-brand-50 border border-red-100 px-2.5 py-0.5 rounded-full">
          Quick Check
        </span>
        <h2 className="text-xl font-bold text-[#2a2424] mt-2">Test Your Microphone</h2>
        <p className="text-xs text-neutral-500 mt-1">
          This test has speaking questions. Let&apos;s make sure your microphone works before you begin. Nothing counts against you during this check.
        </p>
      </div>

      {!speechSupported && (
        <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-lg text-sm space-y-1">
          <p className="font-semibold">Please Use Google Chrome</p>
          <p className="text-xs">
            This browser cannot turn your voice into text for speaking questions. Please open this test in Google Chrome to continue.
          </p>
        </div>
      )}

      {errorMsg && (
        <div className="bg-amber-50 border border-amber-200 text-amber-900 p-3.5 rounded-lg text-xs">
          {errorMsg}
        </div>
      )}

      <div className="space-y-3 bg-[#fcfafa] p-4 rounded-lg border border-red-100">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#2a2424]">1. Check Sound</span>
          {micStatus === 'ready' ? (
            <span className="text-xs font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">Connected</span>
          ) : (
            <button type="button" onClick={requestMic} disabled={micStatus === 'requesting'} className="btn-secondary btn-sm">
              {micStatus === 'requesting' ? 'Checking...' : (micStatus === 'error' ? 'Try Again' : 'Turn On Mic')}
            </button>
          )}
        </div>
        <div className="w-full h-3 bg-neutral-200 rounded-full overflow-hidden">
          <div
            className="h-full bg-brand-600 transition-all duration-75"
            style={{ width: `${level}%` }}
          />
        </div>
      </div>

      <div className="space-y-2 bg-[#fcfafa] p-4 rounded-lg border border-red-100">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-[#2a2424]">2. Test Sentence (Optional)</span>
          <button
            type="button"
            disabled={micStatus !== 'ready' || !speechSupported}
            onClick={toggleTestSentence}
            className="btn-soft btn-sm"
          >
            {testingSpeech ? 'Stop Test' : 'Speak Test'}
          </button>
        </div>
        <p className="text-xs text-neutral-500">Say: &ldquo;My microphone is working properly for this test.&rdquo;</p>
        <div className="min-h-[44px] bg-white border border-red-100 rounded p-2 text-xs text-[#2a2424]">
          {testTranscript || <span className="text-neutral-600 italic">Your words will show up here when you speak...</span>}
        </div>
      </div>

      <div className="flex items-center justify-end space-x-2.5 pt-2">
        <button
          type="button"
          onClick={() => {
            cleanup();
            onCancel();
          }}
          className="btn-secondary btn-md"
        >
          Back
        </button>
        <button
          type="button"
          disabled={!speechSupported || micStatus !== 'ready'}
          onClick={() => {
            cleanup();
            onReady();
          }}
          className="btn-primary btn-md"
        >
          Continue to Test
        </button>
      </div>
    </div>
  );
}
