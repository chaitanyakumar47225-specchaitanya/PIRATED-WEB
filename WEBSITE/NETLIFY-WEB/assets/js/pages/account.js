import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-auth.js";
import {
  doc,
  getDoc,
  serverTimestamp,
  updateDoc
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { auth, db } from "../shared/firebase.js";
import { requireSession } from "../shared/auth.js";
import { setStatus } from "../shared/utils.js";
import { fillUserUi, setBusy, showToast, wireCommonUi, wirePasswordToggles } from "../shared/ui.js";

const session = await requireSession();
if (!session) throw new Error("Session required");
fillUserUi(session.profile, session.course);
wireCommonUi();
wirePasswordToggles();

document.getElementById("accountName").value = session.profile.name || "";
if (session.profile.suspended) {
  document.getElementById("accountStatus").textContent = "Suspended";
  document.getElementById("accountStatusText").textContent = "Contact the administrator.";
}

const privateCodeRef = doc(db, "users", session.user.uid, "private", "referral");
const privateCodeSnapshot = await getDoc(privateCodeRef);
const referralCode = privateCodeSnapshot.exists() ? privateCodeSnapshot.data() : null;
const referralCodeCard = document.getElementById("referralCodeCard");
const referralCodeElement = document.getElementById("referralCode");
const copyButton = document.getElementById("copyReferralCode");
if (!referralCode?.code) {
  if (referralCodeCard) referralCodeCard.hidden = true;
  copyButton.disabled = true;
} else if (referralCode.used === true) {
  if (referralCodeCard) referralCodeCard.hidden = false;
  referralCodeElement.textContent = "USED";
  document.getElementById("referralCodeNote").textContent = "This one-time code has already been consumed.";
  copyButton.disabled = true;
} else {
  if (referralCodeCard) referralCodeCard.hidden = false;
  referralCodeElement.textContent = referralCode.code;
}

copyButton.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(referralCodeElement.textContent);
    showToast("Security code copied.", "success");
  } catch {
    showToast("Copy failed. Select the code manually.", "error");
  }
});

const referralSnapshot = await getDoc(doc(db, "referrals", session.user.uid));
if (referralSnapshot.exists()) {
  const referral = referralSnapshot.data();
  document.getElementById("referralStatus").textContent = "Yes";
  document.getElementById("referralStatusText").textContent = `Status: ${referral.status || "pending"}.`;
  referralCodeElement.textContent = "USED";
  document.getElementById("referralCodeNote").textContent = "This one-time code has already been consumed by a successful referral transaction.";
  copyButton.disabled = true;
} else {
  document.getElementById("referralStatus").textContent = "No";
  document.getElementById("referralStatusText").textContent = "No referral has been registered for this account.";
}

document.getElementById("nameForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const name = document.getElementById("accountName").value.trim();
  const button = document.getElementById("saveNameButton");
  const status = document.getElementById("nameStatus");
  if (name.length < 2 || name.length > 60) {
    document.getElementById("nameError").textContent = "Name must contain 2 to 60 characters.";
    return;
  }
  document.getElementById("nameError").textContent = "";
  setBusy(button, true, "Saving…");
  try {
    await updateDoc(doc(db, "users", session.user.uid), { name, updatedAt: serverTimestamp() });
    document.querySelectorAll("[data-user-name]").forEach((element) => { element.textContent = name; });
    document.querySelectorAll("[data-user-initial]").forEach((element) => { element.textContent = name.charAt(0).toUpperCase(); });
    setStatus(status, "Name updated successfully.", "success");
  } catch (error) {
    console.error(error);
    setStatus(status, error.message || "Name update failed.", "error");
  } finally {
    setBusy(button, false);
  }
});

document.getElementById("passwordForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const currentPassword = document.getElementById("currentPassword").value;
  const newPassword = document.getElementById("newPassword").value;
  const confirmPassword = document.getElementById("confirmPassword").value;
  const button = document.getElementById("changePasswordButton");
  const status = document.getElementById("passwordStatus");
  if (newPassword.length < 10 || !/[A-Z]/.test(newPassword) || !/[a-z]/.test(newPassword) || !/\d/.test(newPassword) || !/[^A-Za-z0-9]/.test(newPassword)) {
    setStatus(status, "Use at least 10 characters with uppercase, lowercase, a number and a symbol.", "error");
    return;
  }
  if (newPassword !== confirmPassword) {
    setStatus(status, "New passwords do not match.", "error");
    return;
  }
  setBusy(button, true, "Updating…");
  try {
    const credential = EmailAuthProvider.credential(auth.currentUser.email, currentPassword);
    await reauthenticateWithCredential(auth.currentUser, credential);
    await updatePassword(auth.currentUser, newPassword);
    await updateDoc(doc(db, "users", session.user.uid), { passwordChangedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    event.currentTarget.reset();
    setStatus(status, "Password changed successfully.", "success");
  } catch (error) {
    console.error(error);
    setStatus(status, error.code === "auth/invalid-credential" ? "The current password is incorrect." : error.message || "Password update failed.", "error");
  } finally {
    setBusy(button, false);
  }
});
