/**
 * Optional ambient sound for the 3D office, made in the browser (no sound files):
 * light rain, a trickle of water, soft keyboard clicks while someone works, and a wind chime when a job finishes.
 * It is off until the owner turns it on, and nothing is created before that.
 */

export interface Ambience {
  setTyping(on: boolean): void;
  chime(): void;
  stop(): void;
}

export function startAmbience(): Ambience | null {
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  const ctx = new Ctor();
  const master = ctx.createGain();
  master.gain.value = 0;
  master.connect(ctx.destination);
  master.gain.linearRampToValueAtTime(1, ctx.currentTime + 1.5);

  // two seconds of soft noise, looped: the raw material for rain, water and key clicks
  const noise = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const loop = (): AudioBufferSourceNode => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    src.loop = true;
    src.start();
    return src;
  };

  // light rain: a high, even hiss
  const rain = loop();
  const rainBand = ctx.createBiquadFilter();
  rainBand.type = "bandpass";
  rainBand.frequency.value = 5200;
  rainBand.Q.value = 0.5;
  const rainGain = ctx.createGain();
  rainGain.gain.value = 0.022;
  rain.connect(rainBand).connect(rainGain).connect(master);

  // water: a lower band that swells slowly, like a spout over a stone basin
  const water = loop();
  const waterBand = ctx.createBiquadFilter();
  waterBand.type = "bandpass";
  waterBand.frequency.value = 900;
  waterBand.Q.value = 1.4;
  const waterGain = ctx.createGain();
  waterGain.gain.value = 0.02;
  const swell = ctx.createOscillator();
  swell.frequency.value = 0.23;
  const swellDepth = ctx.createGain();
  swellDepth.gain.value = 0.012;
  swell.connect(swellDepth).connect(waterGain.gain);
  swell.start();
  water.connect(waterBand).connect(waterGain).connect(master);

  // keyboard: very short, quiet ticks at uneven intervals
  let typing = false;
  let keyTimer = 0;
  const key = () => {
    if (typing && ctx.state === "running") {
      const src = ctx.createBufferSource();
      src.buffer = noise;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 1800 + Math.random() * 1400;
      const g = ctx.createGain();
      const t = ctx.currentTime;
      g.gain.setValueAtTime(0.028 + Math.random() * 0.02, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.028);
      src.connect(hp).connect(g).connect(master);
      src.start(t, Math.random(), 0.035);
    }
    keyTimer = window.setTimeout(key, 80 + Math.random() * 230);
  };
  key();

  return {
    setTyping(on) {
      typing = on;
    },
    chime() {
      // a wind chime: four glass-like notes, each fading over a couple of seconds
      const t0 = ctx.currentTime + 0.02;
      [1318.5, 1760, 2093, 1568].forEach((freq, i) => {
        const t = t0 + i * 0.16 + Math.random() * 0.05;
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = freq * (1 + (Math.random() - 0.5) * 0.004);
        const g = ctx.createGain();
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.07, t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 2.6);
        osc.connect(g).connect(master);
        osc.start(t);
        osc.stop(t + 2.7);
      });
    },
    stop() {
      window.clearTimeout(keyTimer);
      master.gain.cancelScheduledValues(ctx.currentTime);
      master.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.3);
      window.setTimeout(() => void ctx.close(), 400);
    },
  };
}
