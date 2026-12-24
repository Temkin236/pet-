let ctx;
export const sound = { on: localStorage.getItem('sound') !== 'off' };

export function tone(freq, { length = 0.25, type = 'sine', volume = 0.12, slide = 0, delay = 0 } = {}) {
  if (!sound.on) return;
  ctx ??= new AudioContext();
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (slide) osc.frequency.exponentialRampToValueAtTime(freq * slide, t + length);
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(volume, t + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(gain).connect(ctx.destination);
  osc.start(t);
  osc.stop(t + length);
}

export const PAD_NOTES = [262, 330, 392, 494, 587];
export const chirp = () => { tone(620, { length: 0.12, slide: 1.5 }); tone(880, { length: 0.14, slide: 1.3, delay: 0.11 }); };
export const thud = () => tone(150, { length: 0.2, type: 'triangle', slide: 0.5, volume: 0.2 });
