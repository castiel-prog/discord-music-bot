/**
 * Audio filters applied through ffmpeg's -af chain.
 * `speed` is how fast the source is consumed (needed to keep the progress bar accurate).
 * Every chain is prefixed with aresample=48000 so rate-based effects behave the same for any source.
 */
export const FILTERS = {
  bassboost: { label: 'Bass Boost', emoji: '🔊', af: 'bass=g=10:f=110:w=0.6' },
  superbass: { label: 'Super Bass', emoji: '💥', af: 'bass=g=18:f=90:w=0.5,volume=-4dB' },
  nightcore: { label: 'Nightcore', emoji: '🌙', af: 'asetrate=48000*1.25,aresample=48000', speed: 1.25 },
  vaporwave: { label: 'Vaporwave', emoji: '🌴', af: 'asetrate=48000*0.8,aresample=48000', speed: 0.8 },
  slowedreverb: {
    label: 'Slowed + Reverb', emoji: '🌫️',
    af: 'asetrate=48000*0.85,aresample=48000,aecho=0.8:0.85:70|110:0.3|0.2', speed: 0.85,
  },
  speedup: { label: 'Sped Up (same pitch)', emoji: '⏩', af: 'atempo=1.25', speed: 1.25 },
  eightd: { label: '8D Audio', emoji: '🎧', af: 'apulsator=hz=0.09' },
  karaoke: { label: 'Karaoke (vocal cut)', emoji: '🎤', af: 'stereotools=mlev=0.03' },
  treble: { label: 'Treble Boost', emoji: '🎼', af: 'treble=g=6' },
  vibrato: { label: 'Vibrato', emoji: '〰️', af: 'vibrato=f=6:d=0.4' },
  tremolo: { label: 'Tremolo', emoji: '📳', af: 'tremolo=f=6:d=0.5' },
  echo: { label: 'Echo', emoji: '🏔️', af: 'aecho=0.8:0.88:60:0.4' },
  normalizer: { label: 'Normalizer', emoji: '📏', af: 'dynaudnorm=f=150:g=15' },
  mono: { label: 'Mono', emoji: '🔈', af: 'pan=mono|c0=0.5*c0+0.5*c1' },
};

// Speed-changing filters run first so the others process the final audio.
const ORDER = ['nightcore', 'vaporwave', 'slowedreverb', 'speedup'];

export function buildFilterChain(active) {
  const names = [...active].sort((a, b) => {
    const ia = ORDER.indexOf(a), ib = ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });
  const parts = ['aresample=48000', ...names.map((n) => FILTERS[n]?.af).filter(Boolean)];
  return parts.join(',');
}

export function filterSpeed(active) {
  let speed = 1;
  for (const name of active) speed *= FILTERS[name]?.speed ?? 1;
  return speed;
}

export function describeFilters(active) {
  if (!active.size) return 'None';
  return [...active].map((n) => `${FILTERS[n].emoji} ${FILTERS[n].label}`).join(', ');
}
