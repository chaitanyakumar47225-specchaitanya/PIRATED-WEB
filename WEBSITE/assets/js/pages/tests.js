import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { escapeHtml, formatDateTime, safeExternalUrl } from "../shared/utils.js";
import { fillUserUi, renderEmpty, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const list = document.getElementById("testList");
let tests = [];
let selectedTab = "live";
const attempts = new Map();

const attemptSnapshot = await getDocs(query(collection(db, "testAttempts"), where("userUid", "==", session.user.uid)));
attemptSnapshot.forEach((item) => attempts.set(item.data().testId, { id: item.id, ...item.data() }));

function stateForTest(test) {
  const now = Date.now();
  const start = test.startAt?.toMillis?.() || new Date(test.startAt || 0).getTime();
  const end = test.endAt?.toMillis?.() || new Date(test.endAt || 0).getTime();
  if (test.published !== true) return "hidden";
  if (now < start) return "upcoming";
  if (now <= end) return "live";
  return "past";
}

function render() {
  const visible = tests.filter((test) => {
    const state = stateForTest(test);
    return selectedTab === "live" ? ["live", "upcoming"].includes(state) : state === "past";
  });
  if (!visible.length) {
    renderEmpty(list, selectedTab === "live" ? "No live tests" : "No past tests", "Tests published by the administrator will appear here.");
    return;
  }
  list.innerHTML = visible.map((test) => {
    const state = stateForTest(test);
    const attempt = attempts.get(test.id);
    let action = "";
    if (attempt?.status === "graded") action = `<a class="button button-small" href="/test-analysis.html?id=${encodeURIComponent(attempt.id)}">View analysis</a>`;
    else if (attempt) action = `<span class="badge badge-warning">Submitted · awaiting grading</span>`;
    else if (state === "live") action = `<a class="button button-small" href="/test-attempt.html?id=${encodeURIComponent(test.id)}">Attempt</a>`;
    else if (state === "upcoming") action = `<span class="badge">Upcoming</span>`;
    else action = `<span class="badge">Not attempted</span>`;

    const questionLink = safeExternalUrl(test.questionPdfUrl);
    const solutionLink = safeExternalUrl(test.solutionPdfUrl);
    return `<article class="list-item">
      <div class="list-item-main"><div><span class="badge ${state === "live" ? "badge-success" : state === "upcoming" ? "badge-warning" : ""}">${escapeHtml(state)}</span></div><strong>${escapeHtml(test.title)}</strong><p>${escapeHtml(test.subject || "General")} · ${Number(test.durationMinutes || 0)} minutes · ${Number(test.totalMarks || 0)} marks</p><small>${formatDateTime(test.startAt)} to ${formatDateTime(test.endAt)}</small></div>
      <div class="list-item-actions">${questionLink ? `<a class="button button-secondary button-small" href="${escapeHtml(questionLink)}" target="_blank" rel="noopener">Question PDF</a>` : ""}${selectedTab === "past" && solutionLink ? `<a class="button button-secondary button-small" href="${escapeHtml(solutionLink)}" target="_blank" rel="noopener">Solution PDF</a>` : ""}${action}</div>
    </article>`;
  }).join("");
}

document.querySelectorAll("[data-test-tab]").forEach((button) => button.addEventListener("click", () => {
  selectedTab = button.dataset.testTab;
  document.querySelectorAll("[data-test-tab]").forEach((item) => item.classList.toggle("active", item === button));
  render();
}));

try {
  const snapshot = await getDocs(query(collection(db, "tests"), where("course", "==", session.course), where("published", "==", true)));
  tests = snapshot.docs.map((item) => ({ id: item.id, ...item.data() }))
    .filter((test) => test.published === true)
    .sort((a, b) => (b.startAt?.toMillis?.() || 0) - (a.startAt?.toMillis?.() || 0));
  render();
} catch (error) {
  console.error(error);
  renderEmpty(list, "Tests unavailable", "Please refresh the page or contact the administrator.");
}
