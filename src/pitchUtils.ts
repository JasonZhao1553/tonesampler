import { PitchDetector } from 'pitchy';

const NOTE_FREQUENCIES: Record<string, number> = {
  C3: 130.81,
  C4: 261.63,
  C5: 523.25,
};

export function getTargetFrequency(note: string): number {
  return NOTE_FREQUENCIES[note] ?? 261.63;
}

export function detectPitch(
  buffer: AudioBuffer
): { frequency: number; clarity: number } | null {
  const data = buffer.getChannelData(0);
  const sampleRate = buffer.sampleRate;
  const windowSize = 4096;

  const pitches: number[] = [];
  const step = Math.max(
    windowSize,
    Math.floor((data.length - windowSize) / 8)
  );

  const detector = PitchDetector.forFloat32Array(windowSize);

  for (let i = step; i + windowSize < data.length; i += step) {
    const window = data.slice(i, i + windowSize);
    const [pitch, clarity] = detector.findPitch(window, sampleRate);
    if (clarity > 0.8 && pitch > 60 && pitch < 1200) {
      pitches.push(pitch);
    }
  }

  if (pitches.length === 0) return null;

  pitches.sort((a, b) => a - b);
  const median = pitches[Math.floor(pitches.length / 2)];
  return { frequency: median, clarity: 0.9 };
}

export function getCentsOffset(detectedHz: number, targetHz: number): number {
  return 1200 * Math.log2(detectedHz / targetHz);
}

export async function applyPitchShift(
  buffer: AudioBuffer,
  cents: number
): Promise<AudioBuffer> {
  if (Math.abs(cents) < 0.5) return buffer;

  const rate = Math.pow(2, cents / 1200);
  const newLength = Math.ceil(buffer.length / rate);
  const offline = new OfflineAudioContext(
    buffer.numberOfChannels,
    Math.max(1, newLength),
    buffer.sampleRate
  );
  const source = offline.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = rate;
  source.connect(offline.destination);
  source.start();
  return offline.startRendering();
}

export function trimBuffer(
  buffer: AudioBuffer,
  startFraction: number,
  endFraction: number
): AudioBuffer {
  const data = buffer.getChannelData(0);
  const startIdx = Math.floor(startFraction * data.length);
  const endIdx = Math.floor(endFraction * data.length);
  const length = Math.max(1, endIdx - startIdx);

  const trimmed = new AudioBuffer({
    length,
    sampleRate: buffer.sampleRate,
    numberOfChannels: 1,
  });
  trimmed.copyToChannel(data.slice(startIdx, endIdx), 0);
  return trimmed;
}

export function findAutoTrimPoints(
  buffer: AudioBuffer,
  threshold: number = 0.008
): { start: number; end: number } {
  const data = buffer.getChannelData(0);
  const windowSize = 256;

  let startIdx = 0;
  for (let i = 0; i < data.length - windowSize; i += windowSize) {
    let peak = 0;
    for (let j = 0; j < windowSize && i + j < data.length; j++) {
      peak = Math.max(peak, Math.abs(data[i + j]));
    }
    if (peak > threshold) {
      startIdx = Math.max(0, i - windowSize);
      break;
    }
  }

  let endIdx = data.length;
  for (let i = data.length - windowSize; i >= startIdx; i -= windowSize) {
    let peak = 0;
    for (let j = 0; j < windowSize && i + j < data.length; j++) {
      peak = Math.max(peak, Math.abs(data[i + j]));
    }
    if (peak > threshold) {
      endIdx = Math.min(data.length, i + windowSize * 3);
      break;
    }
  }

  return {
    start: startIdx / data.length,
    end: Math.min(1, endIdx / data.length),
  };
}
