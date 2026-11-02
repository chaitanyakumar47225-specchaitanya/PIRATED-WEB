import {
  doc,
  getDoc,
  runTransaction,
  serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { normalizeLoginId, setStatus, sha256 } from "../shared/utils.js";
import { fillUserUi, setBusy, showToast, wireCommonUi } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();

const form = document.getElementById("referForm");
const button = document.getElementById("referButton");
const status = document.getElementById("referStatus");

function clearErrors() {
  ["targetLoginIdError", "securityCodeError", "upiIdError"].forEach((id) => { document.getElementById(id).textContent = ""; });
  setStatus(status);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  clearErrors();
  const targetLoginId = normalizeLoginId(document.getElementById("targetLoginId").value);
  const securityCode = document.getElementById("securityCode").value.trim().toUpperCase();
  const upiId = document.getElementById("upiId").value.trim();
  const confirmed = document.getElementById("confirmReferral").checked;
  let valid = true;
  if (!targetLoginId) { document.getElementById("targetLoginIdError").textContent = "User ID is required."; valid = false; }
  if (targetLoginId === normalizeLoginId(session.profile.loginId)) { document.getElementById("targetLoginIdError").textContent = "You cannot refer your own account."; valid = false; }
  if (!securityCode) { document.getElementById("securityCodeError").textContent = "Security code is required."; valid = false; }
  if (!/^[a-zA-Z0-9._-]{2,256}@[a-zA-Z0-9.-]{2,64}$/.test(upiId)) { document.getElementById("upiIdError").textContent = "Enter a valid UPI ID such as name@bank."; valid = false; }
  if (!confirmed) { setStatus(status, "Confirm that the referral details are correct.", "error"); valid = false; }
  if (!valid) return;

  setBusy(button, true, "Verifying…");
  try {
    const directoryRef = doc(db, "directory", targetLoginId);
    const directorySnapshot = await getDoc(directoryRef);
    if (!directorySnapshot.exists()) throw new Error("This User ID is not registered.");
    const target = directorySnapshot.data();
    if (target.uid === session.user.uid) throw new Error("You cannot refer your own account.");
    if (target.role !== "student" || target.active !== true || target.suspended === true) throw new Error("This account is not eligible for referral.");

    const codeHash = await sha256(securityCode);
    const codeRef = doc(db, "referralCodes", codeHash);
    const referralRef = doc(db, "referrals", target.uid);

    await runTransaction(db, async (transaction) => {
      const [codeSnapshot, referralSnapshot] = await Promise.all([
        transaction.get(codeRef),
        transaction.get(referralRef)
      ]);
      if (referralSnapshot.exists()) throw new Error("This account has already been referred.");
      if (!codeSnapshot.exists()) throw new Error("The security code is incorrect.");
      const code = codeSnapshot.data();
      if (code.targetUid !== target.uid || code.used === true || code.active !== true) throw new Error("The security code is invalid or has already been used.");

      transaction.set(referralRef, {
        referrerUid: session.user.uid,
        referrerLoginId: session.profile.loginId,
        referredUid: target.uid,
        referredLoginId: target.loginId,
        referredCourse: target.course,
        codeHash,
        upiId,
        status: "pending",
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      transaction.update(codeRef, {
        used: true,
        usedByUid: session.user.uid,
        usedAt: serverTimestamp()
      });
    });

    form.reset();
    setStatus(status, "Referral submitted successfully. The administrator will review it.", "success");
    showToast("Referral submitted.", "success");
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "Referral submission failed.", "error");
  } finally {
    setBusy(button, false);
  }
});
