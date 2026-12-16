import {
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
  setPersistence,
  signOut
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { collection, doc, getDoc, getDocs } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { COURSE_LABELS } from "./config.js";

const dynamicCourseLabels = new Map(Object.entries(COURSE_LABELS));
let courseCatalogCache = null;

async function clearPrivateVideoCache() {
  try {
    const { clearAllVideoCache } = await import("./video-cache.js");
    await clearAllVideoCache();
  } catch (error) {
    console.warn("Private video cache cleanup skipped.", error);
  }
}

export function waitForAuth() {
  return new Promise((resolve) => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      unsubscribe();
      resolve(user);
    });
  });
}

export async function loadProfile(uid) {
  const snapshot = await getDoc(doc(db, "users", uid));
  return snapshot.exists() ? { uid, ...snapshot.data() } : null;
}

export async function loadCourseCatalog(forceRefresh = false) {
  if (courseCatalogCache && !forceRefresh) return courseCatalogCache;
  const fallback = [
    { id: "11_pcm", name: COURSE_LABELS["11_pcm"] || "Class 11 PCM" },
    { id: "12_pcm", name: COURSE_LABELS["12_pcm"] || "Class 12 PCM" }
  ];
  try {
    const snapshot = await getDocs(collection(db, "courses"));
    const items = snapshot.docs
      .map((item) => ({ id: item.id, ...item.data() }))
      .filter((item) => item.id && item.name);
    if (items.length) {
      items.sort((a, b) => String(a.name).localeCompare(String(b.name), undefined, { numeric: true, sensitivity: "base" }));
      items.forEach((item) => dynamicCourseLabels.set(item.id, item.name));
      courseCatalogCache = items;
      return items;
    }
  } catch (err) {
    console.warn("Could not load courses catalog from Firestore:", err);
  }
  courseCatalogCache = fallback;
  return fallback;
}

export function registerCourseLabels(items = []) {
  for (const item of items) {
    if (item?.id && item?.name) {
      dynamicCourseLabels.set(item.id, item.name);
    }
  }
}

export function getAllowedCourses(profile) {
  if (!profile) return [];
  if (profile.role === "admin") {
    const catalogIds = (courseCatalogCache || []).map((c) => c.id);
    return catalogIds.length ? catalogIds : ["11_pcm", "12_pcm"];
  }
  if (Array.isArray(profile.courses) && profile.courses.length) {
    return [...new Set(profile.courses.map((c) => String(c || "").trim()).filter(Boolean))];
  }
  return profile.course ? [String(profile.course).trim()] : ["11_pcm"];
}

export async function setRememberedSession(remember) {
  await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
}

export function getSelectedCourse() {
  return sessionStorage.getItem("piratedWeb.selectedCourse")
    || sessionStorage.getItem("piratedWeb.adminCourse")
    || null;
}

export function setSelectedCourse(course) {
  const clean = String(course || "").trim();
  if (!clean) throw new Error("Invalid course selection.");
  sessionStorage.setItem("piratedWeb.selectedCourse", clean);
  sessionStorage.setItem("piratedWeb.adminCourse", clean);
}

export function getAdminSelectedCourse() {
  return getSelectedCourse();
}

export function setAdminSelectedCourse(course) {
  setSelectedCourse(course);
}

export function effectiveCourse(profile) {
  const allowed = getAllowedCourses(profile);
  const selected = getSelectedCourse();
  if (selected && allowed.includes(selected)) return selected;
  return allowed[0] || profile?.course || "11_pcm";
}

export async function requireSession(options = {}) {
  const { adminOnly = false, allowFirstLogin = false } = options;
  const user = await waitForAuth();
  if (!user) {
    window.location.replace("/index.html");
    return null;
  }

  const profile = await loadProfile(user.uid);
  if (!profile) {
    await clearPrivateVideoCache();
    await signOut(auth);
    window.location.replace("/index.html?error=missing-profile");
    return null;
  }

  if (profile.active !== true || profile.suspended === true) {
    await clearPrivateVideoCache();
    await signOut(auth);
    window.location.replace("/index.html?error=suspended");
    return null;
  }

  if (!allowFirstLogin && profile.firstLoginCompleted !== true) {
    window.location.replace("/setup.html");
    return null;
  }

  if (adminOnly && profile.role !== "admin") {
    window.location.replace("/dashboard.html");
    return null;
  }

  const catalog = await loadCourseCatalog();
  const allowedCourses = getAllowedCourses(profile);
  const course = effectiveCourse(profile);
  return { user, profile, course, allowedCourses, catalog };
}

export async function logout() {
  sessionStorage.removeItem("piratedWeb.selectedCourse");
  sessionStorage.removeItem("piratedWeb.adminCourse");
  await clearPrivateVideoCache();
  await signOut(auth);
  window.location.replace("/index.html");
}

export function profileInitial(profile) {
  return String(profile?.name || profile?.loginId || "U").trim().charAt(0).toUpperCase() || "U";
}

export function courseLabel(course) {
  return dynamicCourseLabels.get(course) || COURSE_LABELS[course] || course || "Unassigned";
}
