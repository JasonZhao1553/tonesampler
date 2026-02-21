import { useState, useRef, useCallback, useEffect } from 'react';
import { AudioEngine } from './audioEngine';
import {
  detectPitch,
  getTargetFrequency,
  getCentsOffset,
  applyPitchShift,
  trimBuffer,
  findAutoTrimPoints,
  calculateRMS,
  normalizeBufferRMS,
  getLoudnessCompensationDb,
  applyGainDb,
  reduceNoise,
} from './pitchUtils';
import Knob from './components/Knob';
import PianoKeyboard from './components/PianoKeyboard';
import './index.css';

type NoteKey = 'C3' | 'C4' | 'C5';
type RecState = 'idle' | 'listening' | 'recording';
const NOTES: NoteKey[] = ['C3', 'C4', 'C5'];

const SILENCE_THRESHOLD = 0.006;
const SILENCE_FRAMES_NEEDED = 25;

function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

export default function App() {
  const engineRef = useRef<AudioEngine>(new AudioEngine());
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animFrameRef = useRef<number>(0);
  const silenceFrames = useRef(0);
  const recStateRef = useRef<RecState>('idle');
  const selectedNoteRef = useRef<NoteKey>('C3');
  const thresholdDbRef = useRef(-30);
  const rawSamplesRef = useRef<Record<NoteKey, AudioBuffer | null>>({
    C3: null, C4: null, C5: null,
  });
  const trimStartsRef = useRef<Record<NoteKey, number>>({ C3: 0, C4: 0, C5: 0 });
  const trimEndsRef = useRef<Record<NoteKey, number>>({ C3: 1, C4: 1, C5: 1 });

  const [initialized, setInitialized] = useState(false);
  const [selectedNote, setSelectedNote] = useState<NoteKey>('C3');
  const [recState, setRecState] = useState<RecState>('idle');
  const [thresholdDb, setThresholdDb] = useState(-30);
  const [rawSamples, setRawSamples] = useState<Record<NoteKey, AudioBuffer | null>>({
    C3: null, C4: null, C5: null,
  });
  const [trimStarts, setTrimStarts] = useState<Record<NoteKey, number>>({ C3: 0, C4: 0, C5: 0 });
  const [trimEnds, setTrimEnds] = useState<Record<NoteKey, number>>({ C3: 1, C4: 1, C5: 1 });
  const [detectedPitches, setDetectedPitches] = useState<Record<NoteKey, number | null>>({
    C3: null, C4: null, C5: null,
  });
  const [autoTune, setAutoTune] = useState(true);
  const [noiseReduce, setNoiseReduce] = useState(true);
  const [noiseStrength, setNoiseStrength] = useState(3.0);
  const [manualCents, setManualCents] = useState<Record<NoteKey, number>>({ C3: 0, C4: 0, C5: 0 });
  const [instrumentReady, setInstrumentReady] = useState(false);
  const [gain, setGain] = useState(0.8);
  const [reverb, setReverb] = useState(0);
  const [phaser, setPhaser] = useState(0);
  const [chorus, setChorus] = useState(0);
  const [delayTime, setDelayTime] = useState(0.25);
  const [delayFeedback, setDelayFeedback] = useState(0.3);

  // Keep refs in sync
  useEffect(() => { recStateRef.current = recState; }, [recState]);
  useEffect(() => { selectedNoteRef.current = selectedNote; }, [selectedNote]);
  useEffect(() => { thresholdDbRef.current = thresholdDb; }, [thresholdDb]);
  useEffect(() => { rawSamplesRef.current = rawSamples; }, [rawSamples]);
  useEffect(() => { trimStartsRef.current = trimStarts; }, [trimStarts]);
  useEffect(() => { trimEndsRef.current = trimEnds; }, [trimEnds]);

  // Initialization
  const handleInit = useCallback(async () => {
    if (initialized) return;
    try {
      await engineRef.current.init();
      setInitialized(true);
    } catch (e) {
      console.error('Init failed:', e);
    }
  }, [initialized]);

  // Waveform drawing
  const drawWaveform = useCallback(
    (data: Float32Array, peak: number, threshLin: number,
      sample: AudioBuffer | null, tStart: number, tEnd: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const dpr = window.devicePixelRatio || 1;
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
        canvas.width = w * dpr;
        canvas.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // Background
      ctx.fillStyle = '#081a0c';
      ctx.fillRect(0, 0, w, h);

      // Scanlines
      ctx.fillStyle = 'rgba(0,0,0,0.15)';
      for (let y = 0; y < h; y += 3) {
        ctx.fillRect(0, y, w, 1);
      }

      const isLive = recStateRef.current !== 'idle';

      // Display gain to amplify quiet signals for visibility
      const displayGain = 5;

      if (isLive) {
        // Threshold band (scaled by display gain for visibility)
        const threshY = Math.min(h / 2 - 2, threshLin * displayGain * (h / 2));
        ctx.fillStyle = 'rgba(255,140,0,0.06)';
        ctx.fillRect(0, h / 2 - threshY, w, threshY * 2);
        ctx.strokeStyle = 'rgba(255,140,0,0.5)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(0, h / 2 - threshY);
        ctx.lineTo(w, h / 2 - threshY);
        ctx.moveTo(0, h / 2 + threshY);
        ctx.lineTo(w, h / 2 + threshY);
        ctx.stroke();
        ctx.setLineDash([]);

        // Waveform line (amplified for visibility)
        const color = recStateRef.current === 'recording' ? '#ff4444' : '#33ff66';
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        ctx.shadowColor = color;
        ctx.shadowBlur = 4;
        ctx.beginPath();
        const step = data.length / w;
        for (let i = 0; i < w; i++) {
          const idx = Math.floor(i * step);
          const v = Math.max(-1, Math.min(1, (data[idx] ?? 0) * displayGain));
          const y = (1 - v) * (h / 2);
          if (i === 0) ctx.moveTo(i, y);
          else ctx.lineTo(i, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Level meter (dB scale for useful range)
        const meterW = 5;
        const meterH = h - 16;
        const meterX = w - meterW - 5;
        const meterY = 8;
        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        ctx.fillRect(meterX, meterY, meterW, meterH);
        // Convert to dB for display: -60dB to 0dB → 0 to 1
        const peakDb = 20 * Math.log10(Math.max(peak, 0.00001));
        const meterFrac = Math.max(0, Math.min(1, (peakDb + 60) / 60));
        const levelH = meterFrac * meterH;
        ctx.fillStyle = peak > threshLin ? '#ff4444' : '#33ff66';
        ctx.fillRect(meterX, meterY + meterH - levelH, meterW, levelH);
        // Threshold mark on meter (also dB scale)
        const threshDb = 20 * Math.log10(Math.max(threshLin, 0.00001));
        const threshFrac = Math.max(0, Math.min(1, (threshDb + 60) / 60));
        ctx.fillStyle = '#ff8c00';
        const threshMeterY = meterY + meterH - threshFrac * meterH;
        ctx.fillRect(meterX - 2, threshMeterY - 1, meterW + 4, 2);
      } else if (sample) {
        // Static sample waveform
        const sData = sample.getChannelData(0);
        const startPx = tStart * w;
        const endPx = tEnd * w;

        // Dim outside trim
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.fillRect(0, 0, startPx, h);
        ctx.fillRect(endPx, 0, w - endPx, h);

        // Waveform
        ctx.strokeStyle = '#33ff66';
        ctx.lineWidth = 1;
        ctx.shadowColor = '#33ff66';
        ctx.shadowBlur = 3;
        ctx.beginPath();
        const step = sData.length / w;
        for (let i = 0; i < w; i++) {
          const idx = Math.floor(i * step);
          const v = sData[idx] ?? 0;
          const y = (1 - v) * (h / 2);
          if (i === 0) ctx.moveTo(i, y);
          else ctx.lineTo(i, y);
        }
        ctx.stroke();
        ctx.shadowBlur = 0;

        // Trim handles
        ctx.strokeStyle = '#ff8c00';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(startPx, 0);
        ctx.lineTo(startPx, h);
        ctx.moveTo(endPx, 0);
        ctx.lineTo(endPx, h);
        ctx.stroke();

        ctx.fillStyle = '#ff8c00';
        for (const px of [startPx, endPx]) {
          ctx.beginPath();
          ctx.moveTo(px - 5, 0);
          ctx.lineTo(px + 5, 0);
          ctx.lineTo(px, 8);
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(px - 5, h);
          ctx.lineTo(px + 5, h);
          ctx.lineTo(px, h - 8);
          ctx.fill();
        }
      } else {
        // Empty
        ctx.strokeStyle = 'rgba(51,255,102,0.12)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(0, h / 2);
        ctx.lineTo(w, h / 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(51,255,102,0.25)';
        ctx.font = '12px "Courier New", monospace';
        ctx.textAlign = 'center';
        ctx.fillText('NO SIGNAL', w / 2, h / 2 + 4);
      }
    },
    []
  );

  // Stop recording handler (needs stable ref)
  const handleStopRecordingRef = useRef<() => void>(() => {});
  const handleStopRecording = useCallback(async () => {
    const engine = engineRef.current;
    const wasRecording = recStateRef.current === 'recording';
    setRecState('idle');
    recStateRef.current = 'idle';

    if (!wasRecording) return;

    const buffer = await engine.stopCapture();
    if (!buffer) return;

    const threshLin = dbToLinear(thresholdDbRef.current);
    const { start, end } = findAutoTrimPoints(buffer, threshLin * 0.5);
    const trimmed = trimBuffer(buffer, start, end);
    const pitchResult = detectPitch(trimmed);

    const note = selectedNoteRef.current;

    setRawSamples((prev) => ({ ...prev, [note]: buffer }));
    rawSamplesRef.current = { ...rawSamplesRef.current, [note]: buffer };
    setTrimStarts((prev) => ({ ...prev, [note]: start }));
    trimStartsRef.current = { ...trimStartsRef.current, [note]: start };
    setTrimEnds((prev) => ({ ...prev, [note]: end }));
    trimEndsRef.current = { ...trimEndsRef.current, [note]: end };
    setDetectedPitches((prev) => ({
      ...prev,
      [note]: pitchResult?.frequency ?? null,
    }));

    if (pitchResult) {
      const target = getTargetFrequency(note);
      const cents = getCentsOffset(pitchResult.frequency, target);
      setManualCents((prev) => ({ ...prev, [note]: Math.round(-cents) }));
    }
  }, []);
  handleStopRecordingRef.current = handleStopRecording;

  // Animation loop (runs once)
  useEffect(() => {
    let running = true;

    const loop = () => {
      if (!running) return;

      const engine = engineRef.current;
      const note = selectedNoteRef.current;
      const data = engine.getWaveformData();
      const peak = engine.getPeakAmplitude(data);
      const threshLin = dbToLinear(thresholdDbRef.current);
      const sample = rawSamplesRef.current[note];

      drawWaveform(
        data, peak, threshLin, sample,
        trimStartsRef.current[note],
        trimEndsRef.current[note]
      );

      // Threshold crossing detection (capture already running since listening started)
      if (recStateRef.current === 'listening' && peak > threshLin) {
        setRecState('recording');
        recStateRef.current = 'recording';
        silenceFrames.current = 0;
      }

      // Silence detection
      if (recStateRef.current === 'recording') {
        if (peak < SILENCE_THRESHOLD) {
          silenceFrames.current++;
          if (silenceFrames.current >= SILENCE_FRAMES_NEEDED) {
            handleStopRecordingRef.current();
          }
        } else {
          silenceFrames.current = 0;
        }
      }

      animFrameRef.current = requestAnimationFrame(loop);
    };

    animFrameRef.current = requestAnimationFrame(loop);
    return () => {
      running = false;
      cancelAnimationFrame(animFrameRef.current);
    };
  }, [drawWaveform]);

  // Redraw static waveform when trim/note changes and idle
  useEffect(() => {
    if (recState !== 'idle') return;
    const note = selectedNote;
    const sample = rawSamples[note];
    if (!sample) return;
    const data = engineRef.current.getWaveformData();
    const peak = engineRef.current.getPeakAmplitude(data);
    drawWaveform(data, peak, dbToLinear(thresholdDb), sample, trimStarts[note], trimEnds[note]);
  }, [recState, selectedNote, rawSamples, trimStarts, trimEnds, thresholdDb, drawWaveform]);

  // Recording handlers
  const handleStartListening = useCallback(async () => {
    const engine = engineRef.current;
    if (!engine.initialized) await engine.init();
    await engine.startMicrophone();
    // Start capture immediately so we don't lose the attack transient
    engine.beginCapture();
    silenceFrames.current = 0;
    setRecState('listening');
  }, []);

  const handleCancelListening = useCallback(async () => {
    // Discard the capture
    await engineRef.current.stopCapture();
    setRecState('idle');
    recStateRef.current = 'idle';
  }, []);

  // Reference tone
  const handleReferenceTone = useCallback(async (note: NoteKey) => {
    if (!engineRef.current.initialized) await engineRef.current.init();
    engineRef.current.playReferenceTone(note);
  }, []);

  // Preview sample
  const handlePreviewSample = useCallback(() => {
    const raw = rawSamples[selectedNote];
    if (!raw) return;
    const trimmed = trimBuffer(raw, trimStarts[selectedNote], trimEnds[selectedNote]);
    engineRef.current.previewSample(trimmed);
  }, [selectedNote, rawSamples, trimStarts, trimEnds]);

  // Create instrument
  const handleCreateInstrument = useCallback(async () => {
    const engine = engineRef.current;
    const processedSamples: Record<string, AudioBuffer> = {};

    for (const note of NOTES) {
      let raw = rawSamples[note];
      if (!raw) return;

      if (noiseReduce) {
        raw = reduceNoise(raw, trimStarts[note], noiseStrength);
      }

      let buf = trimBuffer(raw, trimStarts[note], trimEnds[note]);

      if (autoTune && detectedPitches[note]) {
        const target = getTargetFrequency(note);
        const cents = getCentsOffset(detectedPitches[note]!, target);
        buf = await applyPitchShift(buf, -cents);
      } else if (!autoTune && manualCents[note] !== 0) {
        buf = await applyPitchShift(buf, manualCents[note]);
      }

      processedSamples[note] = buf;
    }

    // Volume equalization: RMS-normalize all samples to the same energy
    const rmsValues = NOTES.map((n) => calculateRMS(processedSamples[n]));
    const avgRMS = rmsValues.reduce((a, b) => a + b, 0) / rmsValues.length;
    if (avgRMS > 1e-6) {
      for (const note of NOTES) {
        normalizeBufferRMS(processedSamples[note], avgRMS);
      }
    }

    // Equal-loudness compensation (Fletcher-Munson): boost lows, cut highs
    for (const note of NOTES) {
      const db = getLoudnessCompensationDb(note);
      applyGainDb(processedSamples[note], db);
    }

    engine.createInstrument(processedSamples);
    engine.stopMicrophone();
    setInstrumentReady(true);
  }, [rawSamples, trimStarts, trimEnds, autoTune, detectedPitches, manualCents, noiseReduce, noiseStrength]);

  const allSamplesRecorded = NOTES.every((n) => rawSamples[n] !== null);

  // Effects sync
  useEffect(() => {
    if (!instrumentReady) return;
    const e = engineRef.current;
    e.setGain(gain);
    e.setReverb(reverb);
    e.setPhaser(phaser);
    e.setChorus(chorus);
    e.setDelayTime(delayTime);
    e.setDelayFeedback(delayFeedback);
  }, [instrumentReady, gain, reverb, phaser, chorus, delayTime, delayFeedback]);

  // Piano handlers
  const handleNoteOn = useCallback((note: string) => {
    engineRef.current.attackNote(note);
  }, []);

  const handleNoteOff = useCallback((note: string) => {
    engineRef.current.releaseNote(note);
  }, []);

  // Scroll keyboard to center (C4) when instrument becomes ready
  const keyboardSectionRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (instrumentReady && keyboardSectionRef.current) {
      const el = keyboardSectionRef.current;
      // C4 starts at white key index 7 (7 white keys per octave, second octave)
      const scrollTo = (el.scrollWidth / 3) - (el.clientWidth / 2);
      el.scrollLeft = Math.max(0, scrollTo);
    }
  }, [instrumentReady]);

  // Cleanup
  useEffect(() => {
    return () => engineRef.current.dispose();
  }, []);

  const currentSample = rawSamples[selectedNote];
  const currentPitch = detectedPitches[selectedNote];

  // Init screen
  if (!initialized) {
    return (
      <div className="init-overlay" onClick={handleInit}>
        <div className="init-device">
          <div className="init-screen">
            <div className="init-text">SAMPLETRON</div>
            <div className="init-sub">3000</div>
            <div className="init-prompt">TAP TO POWER ON</div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sampler-device">
      {/* Header */}
      <header className="device-header">
        <div className="brand">
          <span className="brand-name">SAMPLETRON</span>
          <span className="brand-model">3000</span>
        </div>
        <div className="header-leds">
          {NOTES.map((n) => (
            <div
              key={n}
              className={`led ${rawSamples[n] ? 'led-green' : ''} ${
                selectedNote === n && recState !== 'idle' ? 'led-red led-blink' : ''
              }`}
            />
          ))}
        </div>
      </header>

      {/* LCD Screen */}
      <div className="lcd-bezel">
        <div className="lcd-screen">
          <canvas ref={canvasRef} className="waveform-canvas" />
          <div className="lcd-overlay">
            <span className="lcd-note">{selectedNote}</span>
            <span className="lcd-status">
              {recState === 'listening'
                ? 'LISTENING...'
                : recState === 'recording'
                ? '\u25CF REC'
                : currentSample
                ? `${currentSample.duration.toFixed(1)}s`
                : 'READY'}
            </span>
            {currentPitch && recState === 'idle' && (
              <span className="lcd-pitch">
                {currentPitch.toFixed(1)}Hz
                {' ('}
                {getCentsOffset(currentPitch, getTargetFrequency(selectedNote)) > 0 ? '+' : ''}
                {getCentsOffset(currentPitch, getTargetFrequency(selectedNote)).toFixed(0)}
                {'¢)'}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Note tabs */}
      <div className="note-tabs">
        {NOTES.map((n) => (
          <button
            key={n}
            className={`note-tab ${selectedNote === n ? 'active' : ''} ${
              rawSamples[n] ? 'recorded' : ''
            }`}
            onClick={() => { if (recState === 'idle') setSelectedNote(n); }}
            disabled={recState !== 'idle'}
          >
            <span className="tab-note">{n}</span>
            <span className="tab-status">{rawSamples[n] ? '\u2713' : '\u2014'}</span>
          </button>
        ))}
      </div>

      {/* Controls */}
      <div className="controls-row">
        {recState === 'idle' ? (
          <button className="btn btn-rec" onClick={handleStartListening}>
            <span className="btn-dot rec-dot" />REC
          </button>
        ) : (
          <button
            className="btn btn-stop"
            onClick={recState === 'recording' ? handleStopRecording : handleCancelListening}
          >
            <span className="btn-dot stop-dot" />
            {recState === 'recording' ? 'STOP' : 'CANCEL'}
          </button>
        )}
        <button className="btn btn-ref" onClick={() => handleReferenceTone(selectedNote)}>
          <span className="btn-icon">{'\u266B'}</span>REF {selectedNote}
        </button>
        {currentSample && recState === 'idle' && (
          <button className="btn btn-play" onClick={handlePreviewSample}>
            <span className="btn-icon">{'\u25B6'}</span>PLAY
          </button>
        )}
      </div>

      {/* Threshold */}
      <div className="slider-group">
        <label className="slider-label">
          THRESHOLD <span className="slider-value">{thresholdDb} dB</span>
        </label>
        <input
          type="range"
          min={-60}
          max={-6}
          step={1}
          value={thresholdDb}
          onChange={(e) => setThresholdDb(Number(e.target.value))}
          className="styled-range"
        />
      </div>

      {/* Trim */}
      {currentSample && recState === 'idle' && (
        <div className="trim-group">
          <div className="slider-group">
            <label className="slider-label">
              TRIM START <span className="slider-value">{(trimStarts[selectedNote] * 100).toFixed(0)}%</span>
            </label>
            <input
              type="range" min={0} max={Math.max(0, trimEnds[selectedNote] * 100 - 1)} step={0.5}
              value={trimStarts[selectedNote] * 100}
              onChange={(e) => setTrimStarts((p) => ({ ...p, [selectedNote]: Number(e.target.value) / 100 }))}
              className="styled-range"
            />
          </div>
          <div className="slider-group">
            <label className="slider-label">
              TRIM END <span className="slider-value">{(trimEnds[selectedNote] * 100).toFixed(0)}%</span>
            </label>
            <input
              type="range" min={trimStarts[selectedNote] * 100 + 1} max={100} step={0.5}
              value={trimEnds[selectedNote] * 100}
              onChange={(e) => setTrimEnds((p) => ({ ...p, [selectedNote]: Number(e.target.value) / 100 }))}
              className="styled-range"
            />
          </div>
        </div>
      )}

      {/* Tuning */}
      {allSamplesRecorded && recState === 'idle' && (
        <div className="tuning-section">
          <div className="tuning-toggle-row">
            <span className="tuning-label">PITCH CORRECT</span>
            <button
              className={`toggle-btn ${autoTune ? 'toggle-on' : 'toggle-off'}`}
              onClick={() => setAutoTune(!autoTune)}
            >
              <span className="toggle-thumb" />
              <span className="toggle-text">{autoTune ? 'AUTO' : 'MAN'}</span>
            </button>
          </div>
          <div className="tuning-toggle-row">
            <span className="tuning-label">NOISE REDUCE</span>
            <button
              className={`toggle-btn ${noiseReduce ? 'toggle-on' : 'toggle-off'}`}
              onClick={() => setNoiseReduce(!noiseReduce)}
            >
              <span className="toggle-thumb" />
              <span className="toggle-text">{noiseReduce ? 'ON' : 'OFF'}</span>
            </button>
          </div>
          {noiseReduce && (
            <div className="slider-group">
              <label className="slider-label">
                NR STRENGTH <span className="slider-value">{noiseStrength.toFixed(1)}x</span>
              </label>
              <input
                type="range" min={0.5} max={8} step={0.5}
                value={noiseStrength}
                onChange={(e) => setNoiseStrength(Number(e.target.value))}
                className="styled-range"
              />
            </div>
          )}
          {!autoTune && (
            <div className="slider-group">
              <label className="slider-label">
                TUNE {selectedNote}{' '}
                <span className="slider-value">
                  {manualCents[selectedNote] > 0 ? '+' : ''}
                  {manualCents[selectedNote]}&cent;
                </span>
              </label>
              <input
                type="range" min={-100} max={100} step={1}
                value={manualCents[selectedNote]}
                onChange={(e) =>
                  setManualCents((p) => ({ ...p, [selectedNote]: Number(e.target.value) }))
                }
                className="styled-range"
              />
            </div>
          )}
        </div>
      )}

      {/* Create button */}
      {allSamplesRecorded && recState === 'idle' && !instrumentReady && (
        <button className="btn btn-create" onClick={handleCreateInstrument}>
          CREATE INSTRUMENT
        </button>
      )}

      {/* Instrument status */}
      {instrumentReady && (
        <div className="instrument-status">
          <span className="status-led" />
          <span className="status-text">INSTRUMENT LOADED</span>
          <button
            className="btn btn-small"
            onClick={() => {
              setInstrumentReady(false);
              setRawSamples({ C3: null, C4: null, C5: null });
              setDetectedPitches({ C3: null, C4: null, C5: null });
              setTrimStarts({ C3: 0, C4: 0, C5: 0 });
              setTrimEnds({ C3: 1, C4: 1, C5: 1 });
              setManualCents({ C3: 0, C4: 0, C5: 0 });
            }}
          >
            RE-RECORD
          </button>
        </div>
      )}

      {/* Effects rack */}
      <div className={`effects-rack ${!instrumentReady ? 'effects-disabled' : ''}`}>
        <div className="rack-label">EFFECTS</div>
        <div className="knobs-row">
          <Knob label="GAIN" value={gain} min={0} max={2}
            onChange={(v) => { setGain(v); if (instrumentReady) engineRef.current.setGain(v); }} />
          <Knob label="REVERB" value={reverb} min={0} max={1}
            onChange={(v) => { setReverb(v); if (instrumentReady) engineRef.current.setReverb(v); }} />
          <Knob label="PHASER" value={phaser} min={0} max={1}
            onChange={(v) => { setPhaser(v); if (instrumentReady) engineRef.current.setPhaser(v); }} />
          <Knob label="CHORUS" value={chorus} min={0} max={1}
            onChange={(v) => { setChorus(v); if (instrumentReady) engineRef.current.setChorus(v); }} />
          <Knob label="D.TIME" value={delayTime} min={0.01} max={1} unit="s"
            onChange={(v) => { setDelayTime(v); if (instrumentReady) engineRef.current.setDelayTime(v); }} />
          <Knob label="D.FDBK" value={delayFeedback} min={0} max={0.9}
            onChange={(v) => { setDelayFeedback(v); if (instrumentReady) engineRef.current.setDelayFeedback(v); }} />
        </div>
      </div>

      {/* Keyboard */}
      <div ref={keyboardSectionRef} className={`keyboard-section ${!instrumentReady ? 'keyboard-disabled' : ''}`}>
        <PianoKeyboard
          onNoteOn={handleNoteOn}
          onNoteOff={handleNoteOff}
          disabled={!instrumentReady}
        />
      </div>

      {/* Decorative screws */}
      <div className="screw screw-tl" />
      <div className="screw screw-tr" />
      <div className="screw screw-bl" />
      <div className="screw screw-br" />
    </div>
  );
}
