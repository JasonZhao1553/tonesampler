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

// ---- Volume equalization ----

export function calculateRMS(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    sum += data[i] * data[i];
  }
  return Math.sqrt(sum / data.length);
}

/** Scale buffer amplitude so its RMS matches targetRMS. Mutates the buffer. */
export function normalizeBufferRMS(
  buffer: AudioBuffer,
  targetRMS: number
): AudioBuffer {
  const currentRMS = calculateRMS(buffer);
  if (currentRMS < 1e-6) return buffer; // silence, skip

  const gain = targetRMS / currentRMS;
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.max(-1, Math.min(1, data[i] * gain));
  }
  return buffer;
}

/**
 * Equal-loudness compensation (simplified Fletcher-Munson).
 * Returns a dB offset to apply so that lower notes are boosted
 * to sound perceptually equal to mid-range notes.
 * C4 is the 0 dB reference.
 */
const LOUDNESS_COMPENSATION_DB: Record<string, number> = {
  C3: 5,   // low freq perceived quieter → boost
  C4: 0,   // reference
  C5: -1,  // high freq perceived slightly louder → cut
};

export function getLoudnessCompensationDb(note: string): number {
  return LOUDNESS_COMPENSATION_DB[note] ?? 0;
}

export function applyGainDb(buffer: AudioBuffer, db: number): AudioBuffer {
  if (Math.abs(db) < 0.01) return buffer;
  const gain = Math.pow(10, db / 20);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    data[i] = Math.max(-1, Math.min(1, data[i] * gain));
  }
  return buffer;
}

// ---- FFT-based spectral noise reduction ----

/**
 * In-place Cooley-Tukey radix-2 FFT (or IFFT when inverse=true).
 * `re` and `im` are Float64Arrays whose length must be a power of 2.
 */
function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      let tmp = re[i]; re[i] = re[j]; re[j] = tmp;
      tmp = im[i]; im[i] = im[j]; im[j] = tmp;
    }
  }
  // Butterfly passes
  const dir = inverse ? -1 : 1;
  for (let len = 2; len <= n; len *= 2) {
    const halfLen = len / 2;
    const angle = (dir * 2 * Math.PI) / len;
    const wRe = Math.cos(angle);
    const wIm = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let curRe = 1, curIm = 0;
      for (let j = 0; j < halfLen; j++) {
        const a = i + j;
        const b = i + j + halfLen;
        const tRe = curRe * re[b] - curIm * im[b];
        const tIm = curRe * im[b] + curIm * re[b];
        re[b] = re[a] - tRe;
        im[b] = im[a] - tIm;
        re[a] += tRe;
        im[a] += tIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n;
      im[i] /= n;
    }
  }
}

/**
 * Spectral-subtraction noise reduction.
 * Uses the pre-trim silence region (0 … noiseEndFraction) as a noise profile,
 * then subtracts it from the full signal via overlapping FFT frames.
 */
export function reduceNoise(
  buffer: AudioBuffer,
  noiseEndFraction: number,
  strength: number = 2.0,
): AudioBuffer {
  const fftSize = 2048;
  const hopSize = 512;
  const data = buffer.getChannelData(0);
  const n = data.length;
  const noiseEnd = Math.floor(noiseEndFraction * n);

  // Build Hann window
  const win = new Float64Array(fftSize);
  for (let i = 0; i < fftSize; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (fftSize - 1)));
  }

  // --- 1. Compute average noise magnitude spectrum ---
  const noiseMag = new Float64Array(fftSize);
  let noiseFrames = 0;
  const re = new Float64Array(fftSize);
  const im = new Float64Array(fftSize);

  for (let pos = 0; pos + fftSize <= noiseEnd; pos += hopSize) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < fftSize; i++) re[i] = data[pos + i] * win[i];
    fft(re, im);
    for (let i = 0; i < fftSize; i++) {
      noiseMag[i] += Math.sqrt(re[i] * re[i] + im[i] * im[i]);
    }
    noiseFrames++;
  }

  if (noiseFrames === 0) return buffer; // no noise profile available
  for (let i = 0; i < fftSize; i++) noiseMag[i] /= noiseFrames;

  // --- 2. Process full signal: FFT → subtract → IFFT, overlap-add ---
  const output = new Float64Array(n);
  const winSum = new Float64Array(n); // for normalizing overlap-add

  for (let pos = 0; pos + fftSize <= n; pos += hopSize) {
    re.fill(0); im.fill(0);
    for (let i = 0; i < fftSize; i++) re[i] = data[pos + i] * win[i];
    fft(re, im);

    // Spectral subtraction
    for (let i = 0; i < fftSize; i++) {
      const mag = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
      const phase = Math.atan2(im[i], re[i]);
      const cleaned = Math.max(0, mag - strength * noiseMag[i]);
      re[i] = cleaned * Math.cos(phase);
      im[i] = cleaned * Math.sin(phase);
    }

    fft(re, im, true); // IFFT

    for (let i = 0; i < fftSize; i++) {
      output[pos + i] += re[i] * win[i];
      winSum[pos + i] += win[i] * win[i];
    }
  }

  // Normalize by overlap-add window sum
  for (let i = 0; i < n; i++) {
    if (winSum[i] > 1e-8) output[i] /= winSum[i];
  }

  // --- 3. Return new AudioBuffer ---
  const result = new AudioBuffer({
    length: n,
    sampleRate: buffer.sampleRate,
    numberOfChannels: 1,
  });
  const outF32 = new Float32Array(n);
  for (let i = 0; i < n; i++) outF32[i] = output[i];
  result.copyToChannel(outF32, 0);
  return result;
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
