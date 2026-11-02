import { doc, getDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { escapeHtml, getQueryParam, redirectAndStop } from "../shared/utils.js";
import { fillUserUi, renderEmpty, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const attemptId = getQueryParam("id");
if (!attemptId) await redirectAndStop("/tests.html");
const attemptSnapshot = await getDoc(doc(db, "testAttempts", attemptId));
if (!attemptSnapshot.exists()) await redirectAndStop("/tests.html");
const attempt = attemptSnapshot.data();
if (attempt.userUid !== session.user.uid && session.profile.role !== "admin") await redirectAndStop("/tests.html");
const testSnapshot = await getDoc(doc(db, "tests", attempt.testId));
const test = testSnapshot.exists() ? testSnapshot.data() : { title: "Test" };

document.getElementById("analysisTitle").textContent = test.title;
document.getElementById("analysisMeta").textContent = attempt.status === "graded" ? "Graded result" : "This attempt is awaiting administrator grading.";
const list = document.getElementById("analysisList");
if (attempt.status !== "graded") {
  renderEmpty(list, "Analysis not published", "The administrator must grade this attempt before answers and explanations become visible.");
} else {
  document.getElementById("scoreCard").hidden = false;
  document.getElementById("scoreValue").textContent = `${Number(attempt.score || 0)} / ${Number(attempt.totalMarks || 0)}`;
  document.getElementById("scoreLabel").textContent = `${Number(attempt.percentage || 0).toFixed(1)}%`;
  const analysis = Array.isArray(attempt.analysis) ? attempt.analysis : [];
  list.innerHTML = analysis.map((item, index) => `
    <article class="question">
      <div><span class="badge ${item.correct ? "badge-success" : "badge-danger"}">${item.correct ? "Correct" : "Incorrect"}</span></div>
      <h3>${index + 1}. ${escapeHtml(item.text || "Question")}</h3>
      <p>Your answer: <strong>${escapeHtml(item.selectedText ?? "Not answered")}</strong></p>
      <p>Correct answer: <strong>${escapeHtml(item.correctText ?? "")}</strong></p>
      ${item.explanation ? `<p>${escapeHtml(item.explanation)}</p>` : ""}
    </article>`).join("");
}
