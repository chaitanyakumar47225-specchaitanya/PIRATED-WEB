"use strict";

let deferredInstallPrompt = null;
let installButton = null;

function announce(message, kind = "info") {
  let region = document.getElementById("pwaStatusRegion");
  if (!region) {
    region = document.createElement("div");
    region.id = "pwaStatusRegion";
    region.className = "pwa-status-region";
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "true");
    document.body.append(region);
  }
  const item = document.createElement("div");
  item.className = `pwa-status pwa-status-${kind}`;
  item.textContent = message;
  region.append(item);
  window.setTimeout(() => item.remove(), 4500);
}

function ensureInstallButton() {
  if (installButton || !deferredInstallPrompt) return;
  installButton = document.createElement("button");
  installButton.type = "button";
  installButton.className = "pwa-install-button";
  installButton.textContent = "Install app";
  installButton.setAttribute("aria-label", "Install PIRATED WEB on this device");
  installButton.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    installButton.disabled = true;
    deferredInstallPrompt.prompt();
    const choice = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    installButton.remove();
    installButton = null;
    if (choice.outcome === "accepted") announce("PIRATED WEB installation started.", "success");
  });
  document.body.append(installButton);
}

window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  deferredInstallPrompt = event;
  ensureInstallButton();
});

window.addEventListener("appinstalled", () => {
  deferredInstallPrompt = null;
  installButton?.remove();
  installButton = null;
  announce("PIRATED WEB is installed.", "success");
});

window.addEventListener("offline", () => announce("You are offline. Private content may be unavailable.", "warning"));
window.addEventListener("online", () => announce("Connection restored.", "success"));

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", {
      scope: "/",
      updateViaCache: "none"
    });

    registration.addEventListener("updatefound", () => {
      const worker = registration.installing;
      if (!worker) return;
      worker.addEventListener("statechange", () => {
        if (worker.state === "installed" && navigator.serviceWorker.controller) {
          announce("A new version is ready. Refresh to update.", "info");
        }
      });
    });
  } catch (error) {
    console.error("Service worker registration failed:", error);
  }
}

window.addEventListener("load", registerServiceWorker, { once: true });
