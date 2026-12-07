import {
  browserLocalPersistence,
  browserSessionPersistence,
  onAuthStateChanged,
  setPersistence,
  signOut
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { auth, db } from "./firebase.js";
import { COURSE_LABELS } from "./config.js";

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

export async function setRememberedSession(remember) {
  await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
}

export function getAdminSelectedCourse() {
  const value = sessionStorage.getItem("piratedWeb.adminCourse");
  return value === "12_pcm" ? "12_pcm" : value === "11_pcm" ? "11_pcm" : null;
}

export function setAdminSelectedCourse(course) {
  if (!["11_pcm", "12_pcm"].includes(course)) {
    throw new Error("Invalid administrator course selection.");
  }
  sessionStorage.setItem("piratedWeb.adminCourse", course);
}

export function effectiveCourse(profile) {
  if (profile.role === "admin") return getAdminSelectedCourse() || "11_pcm";
  return profile.course;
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

  return { user, profile, course: effectiveCourse(profile) };
}

export async function logout() {
  sessionStorage.removeItem("piratedWeb.adminCourse");
  await clearPrivateVideoCache();
  await signOut(auth);
  window.location.replace("/index.html");
}

export function profileInitial(profile) {
  return String(profile?.name || profile?.loginId || "U").trim().charAt(0).toUpperCase() || "U";
}

export function courseLabel(course) {
  return COURSE_LABELS[course] || course || "Unassigned";
}
