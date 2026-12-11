export function normalizeLoginId(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function loginIdToEmail(loginId, domain) {
  const normalized = normalizeLoginId(loginId);
  if (!/^[a-z0-9._-]{3,64}$/.test(normalized)) {
    throw new Error("Login ID contains unsupported characters.");
  }
  return `${normalized}@${domain}`;
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

export function formatDate(value, options = {}) {
  if (value === null || value === undefined || value === "") return "Date unavailable";
  const date = value?.toDate ? value.toDate() : new Date(value);
  if (Number.isNaN(date.getTime())) return "Date unavailable";
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    ...options
  }).format(date);
}

export function formatDateTime(value) {
  return formatDate(value, { hour: "2-digit", minute: "2-digit" });
}

export function naturalCompare(a, b) {
  return String(a ?? "").localeCompare(String(b ?? ""), undefined, {
    numeric: true,
    sensitivity: "base"
  });
}

export function slugify(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function getQueryParam(name) {
  return new URLSearchParams(window.location.search).get(name);
}

export function setStatus(element, message = "", type = "") {
  if (!element) return;
  element.textContent = message;
  element.className = `status ${type}`.trim();
}

export function show(element) {
  if (element) element.hidden = false;
}

export function hide(element) {
  if (element) element.hidden = true;
}

export function debounce(fn, delay = 250) {
  let timeout;
  return (...args) => {
    clearTimeout(timeout);
    timeout = setTimeout(() => fn(...args), delay);
  };
}

export function assert(condition, message) {
  if (!condition) throw new Error(message);
}

export async function sha256(value) {
  const bytes = new TextEncoder().encode(String(value));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export function randomCode(length = 20) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const values = new Uint32Array(length);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join("");
}

export function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function safeExternalUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href : "";
  } catch {
    return "";
  }
}

export function pageTitle(value) {
  document.title = `${value} | PIRATED WEB`;
}

export async function redirectAndStop(path) {
  window.location.replace(path);
  await new Promise(() => {});
}
