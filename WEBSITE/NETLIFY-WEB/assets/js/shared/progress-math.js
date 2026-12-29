const DEFAULT_ESTIMATED_BYTES_PER_SEC = 125_000; // ~1 Mbps fallback estimate if Drive duration hasn't been synced yet
export const ENCODED_SPEED_MULTIPLIER = 2; // Lectures are encoded at 2x speed, so watching at actual 0.5x (UI 1x) takes 2x raw duration

export function mergeProgressMaps(cloudMap = {}, localMap = {}) {
  const merged = {};
  const allKeys = new Set([...Object.keys(cloudMap || {}), ...Object.keys(localMap || {})]);
  for (const key of allKeys) {
    const c = cloudMap?.[key];
    const l = localMap?.[key];
    if (c && l) {
      merged[key] = Number(l.updatedAt || 0) >= Number(c.updatedAt || 0) ? { ...c, ...l } : { ...l, ...c };
    } else {
      merged[key] = { ...(c || l) };
    }
  }
  return merged;
}

// Returns REAL watch duration at actual 0.5x playback (UI 1x)
export function resolveVideoDuration(file, entry) {
  const recordedRaw = Number(entry?.duration || 0);
  if (recordedRaw > 0) return { seconds: recordedRaw * ENCODED_SPEED_MULTIPLIER, rawSeconds: recordedRaw, isEstimated: false };
  const driveDurRaw = Number(file?.durationSeconds || 0);
  if (driveDurRaw > 0) return { seconds: driveDurRaw * ENCODED_SPEED_MULTIPLIER, rawSeconds: driveDurRaw, isEstimated: false };
  const sizeBytes = Number(file?.size || 0);
  if (sizeBytes > 0) {
    const estRaw = Math.max(300, Math.min(21_600, Math.round(sizeBytes / DEFAULT_ESTIMATED_BYTES_PER_SEC)));
    return { seconds: estRaw * ENCODED_SPEED_MULTIPLIER, rawSeconds: estRaw, isEstimated: true };
  }
  return { seconds: 3600 * ENCODED_SPEED_MULTIPLIER, rawSeconds: 3600, isEstimated: true };
}

export function computeVideoStats(videoFiles = [], progressMap = {}) {
  let totalVideos = 0;
  let completedVideos = 0;
  let inProgressVideos = 0;
  let totalDurationSeconds = 0;
  let watchedSeconds = 0;
  let backlogSeconds = 0;
  let estimatedCount = 0;

  for (const file of videoFiles) {
    if (!file || !file.driveFileId) continue;
    totalVideos += 1;
    const entry = progressMap[file.driveFileId] || null;
    const { seconds: realDur, isEstimated } = resolveVideoDuration(file, entry);
    if (isEstimated) estimatedCount += 1;
    totalDurationSeconds += realDur;

    if (entry?.completed) {
      completedVideos += 1;
      watchedSeconds += realDur;
    } else {
      const realWatched = Math.min(realDur, Math.max(0, Number(entry?.watched || 0) * ENCODED_SPEED_MULTIPLIER));
      if (realWatched >= 20) inProgressVideos += 1;
      watchedSeconds += realWatched;
      backlogSeconds += Math.max(0, realDur - realWatched);
    }
  }

  const remainingVideos = Math.max(0, totalVideos - completedVideos);
  const percentComplete = totalVideos > 0 ? Math.round((completedVideos / totalVideos) * 100) : 0;

  return {
    totalVideos,
    completedVideos,
    inProgressVideos,
    remainingVideos,
    percentComplete,
    totalDurationSeconds,
    watchedSeconds,
    backlogSeconds,
    estimatedCount
  };
}

export function formatBacklogHours(seconds) {
  const safe = Math.max(0, Math.round(Number(seconds || 0)));
  if (safe < 60) return "0m";
  const totalMinutes = Math.round(safe / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return minutes > 0 ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${hours}h`;
}

export function getBacklogAlarmTier(backlogSeconds, scope = "overall") {
  const safeSec = Math.max(0, Number(backlogSeconds || 0));
  if (safeSec < 60) {
    return { key: "cleared", level: 0, label: "All caught up", shortLabel: "Cleared", color: "#34d399", isPulsing: false };
  }
  const hours = safeSec / 3600;
  const cuts = scope === "folder" ? [2, 6, 12, 25] : [5, 15, 30, 50];
  if (hours < cuts[0]) {
    return { key: "low", level: 1, label: "On track", shortLabel: "Low", color: "#38bdf8", isPulsing: false };
  }
  if (hours < cuts[1]) {
    return { key: "moderate", level: 2, label: "Backlog building", shortLabel: "Moderate", color: "#f59e0b", isPulsing: false };
  }
  if (hours < cuts[2]) {
    return { key: "high", level: 3, label: "High backlog", shortLabel: "High", color: "#f97316", isPulsing: false };
  }
  if (hours < cuts[3]) {
    return { key: "severe", level: 4, label: "SEVERE BACKLOG — Lock in", shortLabel: "Severe", color: "#ef4444", isPulsing: false };
  }
  return { key: "critical", level: 5, label: "CRITICAL EMERGENCY — Clear now!", shortLabel: "Critical", color: "#ff2d55", isPulsing: true };
}
