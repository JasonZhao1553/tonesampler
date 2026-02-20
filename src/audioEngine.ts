import * as Tone from 'tone';

export class AudioEngine {
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private analyser: AnalyserNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private context: AudioContext | null = null;

  private sampler: Tone.Sampler | null = null;
  private gainNode!: Tone.Gain;
  private reverbNode!: Tone.Reverb;
  private phaserNode!: Tone.Phaser;
  private chorusNode!: Tone.Chorus;
  private delayNode!: Tone.FeedbackDelay;
  private referenceSynth!: Tone.Synth;
  private previewPlayer: Tone.Player | null = null;

  private _initialized = false;

  get initialized() {
    return this._initialized;
  }

  async init() {
    if (this._initialized) return;
    await Tone.start();
    this.context = Tone.getContext().rawContext as AudioContext;

    this.gainNode = new Tone.Gain(1);
    this.reverbNode = new Tone.Reverb({ decay: 2.5, wet: 0 });
    this.phaserNode = new Tone.Phaser({
      frequency: 0.5,
      octaves: 3,
      baseFrequency: 350,
      wet: 0,
    });
    this.chorusNode = new Tone.Chorus({
      frequency: 1.5,
      delayTime: 3.5,
      depth: 0.7,
      wet: 0,
    }).start();
    this.delayNode = new Tone.FeedbackDelay({
      delayTime: 0.25,
      feedback: 0.3,
      wet: 0,
    });
    this.referenceSynth = new Tone.Synth({
      oscillator: { type: 'triangle8' },
      envelope: { attack: 0.005, decay: 0.4, sustain: 0.2, release: 1.5 },
    }).toDestination();

    // Wire up effects chain (static)
    this.gainNode.chain(
      this.chorusNode,
      this.phaserNode,
      this.delayNode,
      this.reverbNode,
      Tone.getDestination()
    );

    this._initialized = true;
  }

  async startMicrophone() {
    if (this.micStream) return;
    if (!this.context) throw new Error('Engine not initialized');

    this.micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    this.micSource = this.context.createMediaStreamSource(this.micStream);
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 2048;
    this.micSource.connect(this.analyser);
  }

  stopMicrophone() {
    if (this.micStream) {
      this.micStream.getTracks().forEach((t) => t.stop());
      this.micStream = null;
    }
    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    this.analyser = null;
  }

  getWaveformData(): Float32Array {
    if (!this.analyser) return new Float32Array(1024);
    const data = new Float32Array(this.analyser.frequencyBinCount);
    this.analyser.getFloatTimeDomainData(data);
    return data;
  }

  getPeakAmplitude(data?: Float32Array): number {
    const d = data ?? this.getWaveformData();
    let peak = 0;
    for (let i = 0; i < d.length; i++) {
      peak = Math.max(peak, Math.abs(d[i]));
    }
    return peak;
  }

  /** Begin capturing audio from the mic via MediaRecorder */
  beginCapture() {
    if (!this.micStream) return;
    this.recordedChunks = [];

    const mimeType = this.getSupportedMimeType();
    this.mediaRecorder = new MediaRecorder(
      this.micStream,
      mimeType ? { mimeType } : undefined
    );

    this.mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) this.recordedChunks.push(e.data);
    };

    this.mediaRecorder.start(50);
  }

  /** Stop capturing and return the decoded AudioBuffer */
  async stopCapture(): Promise<AudioBuffer | null> {
    return new Promise((resolve) => {
      if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
        resolve(null);
        return;
      }

      this.mediaRecorder.onstop = async () => {
        if (this.recordedChunks.length === 0) {
          resolve(null);
          return;
        }
        const blob = new Blob(this.recordedChunks, {
          type: this.recordedChunks[0]?.type || 'audio/webm',
        });
        try {
          const arrayBuffer = await blob.arrayBuffer();
          const audioBuffer = await this.context!.decodeAudioData(arrayBuffer);
          resolve(audioBuffer);
        } catch (e) {
          console.error('Failed to decode recording:', e);
          resolve(null);
        }
      };

      this.mediaRecorder.stop();
    });
  }

  private getSupportedMimeType(): string {
    const types = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
    ];
    for (const type of types) {
      if (MediaRecorder.isTypeSupported(type)) return type;
    }
    return '';
  }

  playReferenceTone(note: string) {
    if (!this._initialized) return;
    this.referenceSynth.triggerAttackRelease(note, '1.5');
  }

  /** Play a sample buffer through speakers for preview */
  async previewSample(buffer: AudioBuffer) {
    if (this.previewPlayer) {
      this.previewPlayer.stop();
      this.previewPlayer.dispose();
    }
    const toneBuffer = new Tone.ToneAudioBuffer(buffer);
    this.previewPlayer = new Tone.Player(toneBuffer).toDestination();
    this.previewPlayer.start();
  }

  createInstrument(samples: Record<string, AudioBuffer>) {
    if (this.sampler) {
      this.sampler.disconnect();
      this.sampler.dispose();
    }

    this.sampler = new Tone.Sampler({
      onload: () => {
        console.log('Sampler loaded and ready');
      },
    });

    for (const [note, buf] of Object.entries(samples)) {
      this.sampler.add(note, buf);
    }

    this.sampler.connect(this.gainNode);
  }

  get instrumentReady(): boolean {
    return this.sampler?.loaded ?? false;
  }

  attackNote(note: string) {
    if (this.sampler?.loaded) {
      this.sampler.triggerAttack(note);
    }
  }

  releaseNote(note: string) {
    if (this.sampler?.loaded) {
      this.sampler.triggerRelease(note);
    }
  }

  releaseAll() {
    if (this.sampler?.loaded) {
      this.sampler.releaseAll();
    }
  }

  setGain(v: number) {
    this.gainNode.gain.rampTo(v, 0.05);
  }
  setReverb(v: number) {
    this.reverbNode.wet.rampTo(v, 0.05);
  }
  setPhaser(v: number) {
    this.phaserNode.wet.rampTo(v, 0.05);
  }
  setChorus(v: number) {
    this.chorusNode.wet.rampTo(v, 0.05);
  }
  setDelayTime(v: number) {
    this.delayNode.delayTime.rampTo(v, 0.05);
  }
  setDelayFeedback(v: number) {
    this.delayNode.feedback.rampTo(v, 0.05);
  }

  dispose() {
    this.stopMicrophone();
    this.previewPlayer?.dispose();
    this.sampler?.dispose();
    this.gainNode?.dispose();
    this.reverbNode?.dispose();
    this.phaserNode?.dispose();
    this.chorusNode?.dispose();
    this.delayNode?.dispose();
    this.referenceSynth?.dispose();
  }
}
