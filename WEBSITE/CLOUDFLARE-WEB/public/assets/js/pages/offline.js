"use strict";

const retryButton = document.getElementById("retryConnection");
retryButton?.addEventListener("click", () => window.location.reload());
window.addEventListener("online", () => window.location.replace("/index.html"));
