export const VIDEO_PLAYBACK_RATES = Object.freeze([0.75, 1, 1.25, 1.5, 1.75, 2, 2.3]);
export const VIDEO_MIN_PLAYBACK_RATE = VIDEO_PLAYBACK_RATES[0];
export const VIDEO_MAX_PLAYBACK_RATE = VIDEO_PLAYBACK_RATES[VIDEO_PLAYBACK_RATES.length - 1];

export function clampVideoPlaybackRate(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return 1;
  return Math.min(VIDEO_MAX_PLAYBACK_RATE, Math.max(VIDEO_MIN_PLAYBACK_RATE, parsed));
}

export function nextVideoTime(currentTime, duration, deltaSeconds) {
  const current = Number.isFinite(Number(currentTime)) ? Number(currentTime) : 0;
  const delta = Number.isFinite(Number(deltaSeconds)) ? Number(deltaSeconds) : 0;
  const end = Number.isFinite(Number(duration)) && Number(duration) >= 0
    ? Number(duration)
    : Number.POSITIVE_INFINITY;
  return Math.min(end, Math.max(0, current + delta));
}

export function formatMediaTime(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(Number(seconds)) ? Number(seconds) : 0));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  return hours
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`
    : `${minutes}:${String(remainingSeconds).padStart(2, "0")}`;
}
