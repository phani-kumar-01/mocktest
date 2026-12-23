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
      setErrorMsg('Your browser does not support microphone access. Please use Google Chrome.');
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
        setErrorMsg('Microphone permission was denied. Please allow microphone access in your browser address bar and click Retry.');
      } else if (err?.name === 'NotFoundError' || err?.name === 'DevicesNotFoundError') {
        setErrorMsg('No microphone detected. Please plug in your headset/microphone and click Retry.');
      } else {
        setErrorMsg(err?.message || 'Unable to access microphone. Please check your device settings and retry.');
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
      onError: (code) => {
        setErrorMsg(`Speech recognition notice: ${code}`);
      }
    });
    speechCtrlRef.current = ctrl;
    ctrl.start();
    setTestingSpeech(true);
  };

  return (
    <div className="bg-white max-w-lg w-full rounded-xl border border-red-100 p-8 text-left space-y-5 shadow-sm">
      <div>
        <span className="text-[11px] font-semibold uppercase tracking-wider text-brand-700 bg-brand-50 border border-red-100 px-2.5 py-0.5 rounded-full">
          Pre-Exam Check
        </span>
        <h2 className="text-xl font-bold text-[#2a2424] mt-2">Microphone &amp; Speech Check</h2>
        <p className="text-xs text-neutral-500 mt-1">
          This exam includes speaking questions. Complete this check before entering fullscreen. No security warnings are counted during this step.
        </p>
      </div>

      {!speechSupported && (
        <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-lg text-sm space-y-1">
          <p className="font-semibold">Speech Recognition Not Supported</p>
          <p className="text-xs">
            Your current browser does not support built-in speech recognition (`SpeechRecognition`). Please open this exam in Google Chrome (or a supported Chromium browser) before starting.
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
          <span className="text-xs font-semibold text-[#2a2424]">1. Microphone Level</span>
          {micStatus === 'ready' ? (
            <span className="text-[11px] font-medium text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">Connected</span>
          ) : (
            <button type="button" onClick={requestMic} disabled={micStatus === 'requesting'} className="btn-secondary btn-sm">
              {micStatus === 'requesting' ? 'Requesting...' : (micStatus === 'error' ? 'Retry Mic' : 'Enable Mic')}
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
        <p className="text-[11px] text-neutral-500">Say: &ldquo;My microphone is working properly for this exam.&rdquo;</p>
        <div className="min-h-[44px] bg-white border border-red-100 rounded p-2 text-xs text-[#2a2424]">
          {testTranscript || <span className="text-neutral-400 italic">Your test transcript will appear here...</span>}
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
          Continue to Exam
        </button>
      </div>
    </div>
  );
}
