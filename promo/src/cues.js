// Every time in the film. Picture (film.js) and sound (score.mjs) both read this. 120 BPM: a beat is 0.5 s.
export const DUR = 15, FPS = 60;
export const SNAPS = [2.5, 2.75, 3.25];
export const CLICK = 4.5;
export const LANES = [
  { type: 'MOV', n: 54, tint: '#F28A1E' }, { type: 'MP4', n: 46, tint: '#FFB45E' }, { type: 'PNG', n: 50, tint: '#FFDDA8' },
  { type: 'WAV', n: 40, tint: '#FF6A1C' }, { type: 'AEP', n: 30, tint: '#C9551C' }, { type: 'TTF', n: 38, tint: '#FFF0D6' }];
export const landAt = (lane, j) => 6.62 + lane * 0.07 + 1.2 * Math.pow(j / LANES[lane].n, 0.85);
export const RELINK = 7.75, HERO_LAND = 8.25, FOLD = 8.8, THUD = 10, RING = [10.12, 10.95], FLAT = 11;
export const TEXT = {
  everywhere: [0.12, 2.0], breaks: [2.1, 4.0], footage: [4.95, 6.7], ae: [5.25, 6.75], fonts: [5.55, 6.8],
  sorted: [7.0, 9.1], relinked: [7.6, 9.1], checked: [8.15, 9.1] };
export const SHOTS = [[0, 2.1], [2.1, 3.7], [3.7, 4.6], [4.6, 6.8], [6.8, 8.9], [8.9, 10.05], [10.05, 11.05], [11.05, 15]];
