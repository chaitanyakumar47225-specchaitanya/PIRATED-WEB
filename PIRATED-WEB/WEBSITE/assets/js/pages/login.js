import {
  signInWithEmailAndPassword,
  signOut
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { auth } from "../shared/firebase.js";
import { APP } from "../shared/config.js";
import {
  loadProfile,
  setAdminSelectedCourse,
  setRememberedSession,
  waitForAuth
} from "../shared/auth.js";
import { loginIdToEmail, normalizeLoginId, setStatus } from "../shared/utils.js";
import { setBusy, showToast, wirePasswordToggles } from "../shared/ui.js";

const form = document.getElementById("loginForm");
const loginIdInput = document.getElementById("loginId");
const passwordInput = document.getElementById("password");
const rememberInput = document.getElementById("rememberLogin");
const loginButton = document.getElementById("loginButton");
const status = document.getElementById("loginStatus");
const courseModal = document.getElementById("courseModal");

wirePasswordToggles();

document.getElementById("adminModalLogout")?.addEventListener("click", async () => {
  await signOut(auth);
  courseModal.hidden = true;
  form.reset();
  setStatus(status, "Signed out successfully.", "info");
});

function showErrorFromQuery() {
  const code = new URLSearchParams(location.search).get("error");
  if (code === "missing-profile") setStatus(status, "Authentication succeeded, but no Firestore user profile exists for this account.", "error");
  if (code === "suspended") setStatus(status, "This account is inactive or suspended.", "error");
}

async function routeSignedInUser(user) {
  const profile = await loadProfile(user.uid);
  if (!profile) {
    await signOut(auth);
    throw new Error("No Firestore profile exists for this Authentication user.");
  }
  if (profile.active !== true || profile.suspended === true) {
    await signOut(auth);
    throw new Error("This account is inactive or suspended.");
  }
  if (profile.firstLoginCompleted !== true) {
    location.replace("/setup.html");
    return;
  }
  if (profile.role === "admin") {
    courseModal.hidden = false;
    courseModal.querySelectorAll("[data-admin-course]").forEach((button) => {
      button.addEventListener("click", () => {
        setAdminSelectedCourse(button.dataset.adminCourse);
        location.replace("/dashboard.html");
      }, { once: true });
    });
    return;
  }
  location.replace("/dashboard.html");
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus(status);
  const loginId = normalizeLoginId(loginIdInput.value);
  const password = passwordInput.value;
  if (!loginId) {
    document.getElementById("loginIdError").textContent = "Login ID is required.";
    return;
  }
  if (!password) {
    document.getElementById("passwordError").textContent = "Password is required.";
    return;
  }
  document.getElementById("loginIdError").textContent = "";
  document.getElementById("passwordError").textContent = "";
  setBusy(loginButton, true, "Signing in…");
  try {
    await setRememberedSession(rememberInput.checked);
    const email = loginIdToEmail(loginId, APP.authEmailDomain);
    const credential = await signInWithEmailAndPassword(auth, email, password);
    await routeSignedInUser(credential.user);
  } catch (error) {
    console.error(error);
    const message = ["auth/invalid-credential", "auth/user-not-found", "auth/wrong-password"].includes(error.code)
      ? "Incorrect Login ID or password."
      : error.message || "Login failed.";
    setStatus(status, message, "error");
    showToast(message, "error");
  } finally {
    setBusy(loginButton, false);
  }
});

[loginIdInput, passwordInput].forEach((input) => input.addEventListener("input", () => {
  document.getElementById(`${input.id}Error`)?.replaceChildren();
  setStatus(status);
}));

showErrorFromQuery();
const existingUser = await waitForAuth();
if (existingUser) {
  try {
    await routeSignedInUser(existingUser);
  } catch (error) {
    setStatus(status, error.message, "error");
  }
}
