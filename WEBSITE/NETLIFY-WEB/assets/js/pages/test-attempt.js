import {
  doc,
  getDoc,
  serverTimestamp,
  setDoc
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { escapeHtml, formatDateTime, getQueryParam, redirectAndStop, setStatus } from "../shared/utils.js";
import { fillUserUi, renderEmpty, setBusy, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const testId = getQueryParam("id");
if (!testId) await redirectAndStop("/tests.html");
const testRef = doc(db, "tests", testId);
const testSnapshot = await getDoc(testRef);
if (!testSnapshot.exists()) await redirectAndStop("/tests.html");
const test = { id: testSnapshot.id, ...testSnapshot.data() };
if (test.course !== session.course || test.published !== true) await redirectAndStop("/tests.html");

const now = Date.now();
const start = test.startAt?.toMillis?.() || 0;
const end = test.endAt?.toMillis?.() || 0;
if (now < start || now > end) await redirectAndStop("/tests.html");

const attemptId = `${test.id}_${session.user.uid}`;
const existingAttempt = await getDoc(doc(db, "testAttempts", attemptId));
if (existingAttempt.exists()) {
  const existing = existingAttempt.data();
  await redirectAndStop(existing.status === "graded" ? `/test-analysis.html?id=${attemptId}` : "/tests.html");
}

document.getElementById("testTitle").textContent = test.title;
document.getElementById("testMeta").textContent = `${test.subject || "General"} · ${test.durationMinutes} minutes · ends ${formatDateTime(test.endAt)}`;
document.title = `${test.title} | PIRATED WEB`;

const questions = Array.isArray(test.questions) ? test.questions : [];
const questionList = document.getElementById("questionList");
if (!questions.length) renderEmpty(questionList, "No questions", "This test does not contain any questions. Please contact the administrator.");
else questionList.innerHTML = questions.map((question, index) => `
  <section class="question">
    <h3>${index + 1}. ${escapeHtml(question.text)}</h3>
    <div class="option-list">${(question.options || []).map((option, optionIndex) => `<label class="option"><input type="radio" name="${escapeHtml(question.id)}" value="${optionIndex}"><span>${escapeHtml(option)}</span></label>`).join("")}</div>
  </section>`).join("");

const timerElement = document.getElementById("testTimer");
const storageKey = `pirated_test_start_${attemptId}`;
let testStartTime = Number(localStorage.getItem(storageKey));
if (!testStartTime || testStartTime > Date.now()) {
  testStartTime = Date.now();
  localStorage.setItem(storageKey, String(testStartTime));
}
const durationEnd = Math.min(end, testStartTime + Number(test.durationMinutes || 0) * 60000);
let submitted = false;
let timer;

function updateTimer() {
  const remaining = Math.max(0, durationEnd - Date.now());
  const minutes = Math.floor(remaining / 60000);
  const seconds = Math.floor((remaining % 60000) / 1000);
  timerElement.textContent = `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  if (remaining <= 0) submitAttempt(true);
}

timer = setInterval(updateTimer, 1000);
updateTimer();

async function submitAttempt(autoSubmitted = false) {
  if (submitted) return;
  submitted = true;
  clearInterval(timer);
  const button = document.getElementById("submitAttemptButton");
  const status = document.getElementById("attemptStatus");
  setBusy(button, true, "Submitting…");
  const responses = {};
  questions.forEach((question) => {
    const selected = document.querySelector(`input[name="${CSS.escape(question.id)}"]:checked`);
    responses[question.id] = selected ? Number(selected.value) : null;
  });
  try {
    await setDoc(doc(db, "testAttempts", attemptId), {
      testId: test.id,
      userUid: session.user.uid,
      userLoginId: session.profile.loginId,
      course: session.course,
      responses,
      status: "submitted",
      autoSubmitted,
      submittedAt: serverTimestamp(),
      score: null,
      totalMarks: Number(test.totalMarks || 0)
    });
    localStorage.removeItem(storageKey);
    setStatus(status, "Test submitted. Results will appear after administrator grading.", "success");
    setTimeout(() => location.replace("/tests.html"), 1000);
  } catch (error) {
    console.error(error);
    submitted = false;
    setStatus(status, "The test could not be submitted. Check your connection and try again.", "error");
    setBusy(button, false);
  }
}

document.getElementById("attemptForm").addEventListener("submit", (event) => {
  event.preventDefault();
  if (confirm("Submit this test? You cannot edit the attempt afterward.")) submitAttempt(false);
});
window.addEventListener("beforeunload", (event) => {
  if (!submitted) {
    event.preventDefault();
    event.returnValue = "";
  }
});
