import { doc, serverTimestamp, updateDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "./firebase.js";
import {
  ENCODED_SPEED_MULTIPLIER,
  computeVideoStats,
  formatBacklogHours,
  getBacklogAlarmTier,
  mergeProgressMaps,
  resolveVideoDuration
} from "./progress-math.js?v=8.17.4";

export { ENCODED_SPEED_MULTIPLIER, computeVideoStats, formatBacklogHours, getBacklogAlarmTier, mergeProgressMaps, resolveVideoDuration };

const LOCAL_MAP_PREFIX = "pw_progress_v1_";

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function loadLocalProgressMap(uid) {
  if (!uid || typeof localStorage === "undefined") return {};
  const map = safeReadJson(`${LOCAL_MAP_PREFIX}${uid}`, {});
  return map && typeof map === "object" ? map : {};
}

export function saveLocalProgressMap(uid, map) {
  if (!uid || typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(`${LOCAL_MAP_PREFIX}${uid}`, JSON.stringify(map));
  } catch {}
}

export function getInitialProgressMap(session) {
  const uid = session?.user?.uid;
  const cloudMap = session?.profile?.videoProgress && typeof session.profile.videoProgress === "object"
    ? session.profile.videoProgress
    : {};
  const localMap = loadLocalProgressMap(uid);
  const merged = mergeProgressMaps(cloudMap, localMap);
  if (uid) saveLocalProgressMap(uid, merged);
  return merged;
}

export async function persistVideoProgress(uid, progressMap, fileId, patch) {
  if (!uid || !fileId) return null;
  const prev = progressMap[fileId] || {};
  const next = {
    watched: Math.max(0, Math.floor(Number(patch.watched ?? prev.watched ?? 0))),
    duration: Math.max(0, Math.floor(Number(patch.duration ?? prev.duration ?? 0))),
    completed: Boolean(patch.completed ?? prev.completed ?? false),
    updatedAt: Number(patch.updatedAt || Date.now())
  };
  if (next.completed && next.duration > 0) {
    next.watched = Math.max(next.watched, next.duration);
  }
  progressMap[fileId] = next;
  saveLocalProgressMap(uid, progressMap);

  try {
    await updateDoc(doc(db, "users", uid), {
      [`videoProgress.${fileId}`]: next,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    console.warn("Could not sync video progress to Firestore:", err);
  }
  return next;
}

export async function persistLastWatched(uid, data) {
  if (!data || !data.fileId) return;
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem("pw_last_watched", JSON.stringify(data));
      localStorage.setItem(`pw_prog_${data.fileId}`, String(data.time || 0));
    } catch {}
  }
  if (!uid) return;
  try {
    await updateDoc(doc(db, "users", uid), {
      lastWatched: data,
      updatedAt: serverTimestamp()
    });
  } catch (err) {
    console.warn("Could not sync lastWatched to Firestore:", err);
  }
}
