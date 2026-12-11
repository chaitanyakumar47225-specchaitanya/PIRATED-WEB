import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import { doc, serverTimestamp, updateDoc } from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { auth, db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { redirectAndStop, setStatus } from "../shared/utils.js";
import { fillUserUi, setBusy, showToast, wireCommonUi, wirePasswordToggles } from "../shared/ui.js";

const session = await requireSession({ allowFirstLogin: true });
if (!session) throw new Error("Session required");
if (session.profile.firstLoginCompleted === true) await redirectAndStop("/dashboard.html");

fillUserUi(session.profile, session.course);
wireCommonUi();
wirePasswordToggles();

const form = document.getElementById("setupForm");
const button = document.getElementById("setupButton");
const status = document.getElementById("setupStatus");

function validatePassword(password) {
  return password.length >= 10
    && /[a-z]/.test(password)
    && /[A-Z]/.test(password)
    && /\d/.test(password)
    && /[^A-Za-z0-9]/.test(password);
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus(status);
  const currentPassword = document.getElementById("currentPassword").value;
  const newPassword = document.getElementById("newPassword").value;
  const confirmPassword = document.getElementById("confirmPassword").value;
  document.querySelectorAll(".field-error").forEach((element) => { element.textContent = ""; });

  let valid = true;
  if (!currentPassword) {
    document.getElementById("currentPasswordError").textContent = "Current password is required.";
    valid = false;
  }
  if (!validatePassword(newPassword)) {
    document.getElementById("newPasswordError").textContent = "Use at least 10 characters with uppercase, lowercase, a number and a symbol.";
    valid = false;
  }
  if (newPassword !== confirmPassword) {
    document.getElementById("confirmPasswordError").textContent = "Passwords do not match.";
    valid = false;
  }
  if (newPassword === currentPassword) {
    document.getElementById("newPasswordError").textContent = "The new password must differ from the temporary password.";
    valid = false;
  }
  if (!valid) return;

  setBusy(button, true, "Updating…");
  try {
    const credential = EmailAuthProvider.credential(auth.currentUser.email, currentPassword);
    await reauthenticateWithCredential(auth.currentUser, credential);
    await updatePassword(auth.currentUser, newPassword);
    await updateDoc(doc(db, "users", session.user.uid), {
      firstLoginCompleted: true,
      passwordChangedAt: serverTimestamp(),
      updatedAt: serverTimestamp()
    });
    showToast("Password updated successfully.", "success");
    await redirectAndStop("/dashboard.html");
  } catch (error) {
    console.error(error);
    const message = error.code === "auth/invalid-credential"
      ? "The current password is incorrect."
      : "The password could not be updated. Please try again.";
    setStatus(status, message, "error");
  } finally {
    setBusy(button, false);
  }
});
