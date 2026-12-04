/**
 * AudioWorklet z syntezatorem silnika (engineSynth.ts). Wątek główny wysyła konfigurację głosu
 * przy zmianie pojazdu i stan silnika co klatkę; próbki liczą się w wątku audio, bez przerw.
 */
import { EngineSynth, type EngineState, type EngineVoice } from './engineSynth';

// Globalne obiekty zasięgu AudioWorklet (brak ich w bibliotece DOM TypeScriptu).
declare const sampleRate: number;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(name: string, ctor: new () => AudioWorkletProcessor): void;

export type EngineMessage = { voice: EngineVoice } | { state: EngineState };

class EngineProcessor extends AudioWorkletProcessor {
  private readonly synth = new EngineSynth(sampleRate);

  constructor() {
    super();
    this.port.onmessage = (ev: MessageEvent<EngineMessage>) => {
      const m = ev.data;
      if ('voice' in m) this.synth.configure(m.voice);
      else this.synth.setState(m.state);
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const out = outputs[0]?.[0];
    if (out) this.synth.render(out);
    return true;
  }
}

registerProcessor('engine-synth', EngineProcessor);
