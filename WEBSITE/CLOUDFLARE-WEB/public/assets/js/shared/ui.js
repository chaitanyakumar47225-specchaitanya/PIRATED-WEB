import { auth } from "./firebase.js";
import { courseLabel, logout, profileInitial } from "./auth.js";

export function wirePasswordToggles(root = document) {
  root.querySelectorAll("[data-password-toggle]").forEach((button) => {
    button.addEventListener("click", () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;
      const visible = input.type === "text";
      input.type = visible ? "password" : "text";
      button.textContent = visible ? "Show" : "Hide";
      button.setAttribute("aria-pressed", String(!visible));
    });
  });
}

export function fillUserUi(profile, course = profile.course) {
  document.querySelectorAll("[data-user-name]").forEach((element) => {
    element.textContent = profile.name || profile.loginId;
  });
  document.querySelectorAll("[data-user-login]").forEach((element) => {
    element.textContent = profile.loginId || "";
  });
  document.querySelectorAll("[data-user-role]").forEach((element) => {
    element.textContent = profile.role === "admin" ? "Administrator" : "Student";
  });
  document.querySelectorAll("[data-user-course]").forEach((element) => {
    element.textContent = courseLabel(course);
  });
  document.querySelectorAll("[data-user-initial]").forEach((element) => {
    element.textContent = profileInitial(profile);
  });
  document.querySelectorAll("[data-admin-only]").forEach((element) => {
    element.hidden = profile.role !== "admin";
  });
}

export function wireCommonUi() {
  document.querySelectorAll("[data-back]").forEach((button) => {
    button.addEventListener("click", () => {
      const destination = button.dataset.back;
      if (destination) window.location.href = destination;
      else history.back();
    });
  });
  document.querySelectorAll("[data-logout]").forEach((button) => {
    button.addEventListener("click", async () => {
      if (confirm("Log out of PIRATED WEB?")) await logout();
    });
  });
  document.querySelectorAll("[data-current-year]").forEach((element) => {
    element.textContent = String(new Date().getFullYear());
  });
}

export function showToast(message, type = "info", duration = 3200) {
  let region = document.getElementById("toastRegion");
  if (!region) {
    region = document.createElement("div");
    region.id = "toastRegion";
    region.className = "toast-region";
    region.setAttribute("aria-live", "polite");
    document.body.append(region);
  }
  const toast = document.createElement("div");
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  region.append(toast);
  setTimeout(() => toast.remove(), duration);
}

export function renderEmpty(container, title, message) {
  container.innerHTML = `
    <div class="empty-state">
      <div class="empty-icon" aria-hidden="true">○</div>
      <h3>${title}</h3>
      <p>${message}</p>
    </div>`;
}

export function setBusy(button, busy, busyLabel = "Working…") {
  if (!button) return;
  if (!button.dataset.originalLabel) button.dataset.originalLabel = button.textContent;
  button.disabled = busy;
  button.textContent = busy ? busyLabel : button.dataset.originalLabel;
}

export function authDebugLabel() {
  return auth.currentUser?.uid ? `Authenticated: ${auth.currentUser.uid}` : "Not authenticated";
}
