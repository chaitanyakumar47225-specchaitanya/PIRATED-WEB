const DEFAULT_ESTIMATED_BYTES_PER_SEC = 125_000; // ~1 Mbps fallback estimate if Drive duration hasn't been synced yet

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

export function resolveVideoDuration(file, entry) {
  const recorded = Number(entry?.duration || 0);
  if (recorded > 0) return { seconds: recorded, isEstimated: false };
  const driveDur = Number(file?.durationSeconds || 0);
  if (driveDur > 0) return { seconds: driveDur, isEstimated: false };
  const sizeBytes = Number(file?.size || 0);
  if (sizeBytes > 0) {
    const est = Math.max(300, Math.min(21_600, Math.round(sizeBytes / DEFAULT_ESTIMATED_BYTES_PER_SEC)));
    return { seconds: est, isEstimated: true };
  }
  return { seconds: 3600, isEstimated: true };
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
    const { seconds: dur, isEstimated } = resolveVideoDuration(file, entry);
    if (isEstimated) estimatedCount += 1;
    totalDurationSeconds += dur;

    if (entry?.completed) {
      completedVideos += 1;
      watchedSeconds += dur;
    } else {
      const watched = Math.min(dur, Math.max(0, Number(entry?.watched || 0)));
      if (watched >= 10) inProgressVideos += 1;
      watchedSeconds += watched;
      backlogSeconds += Math.max(0, dur - watched);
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
