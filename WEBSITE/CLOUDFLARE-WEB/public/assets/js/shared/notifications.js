import {
  collection,
  doc,
  getDocs,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch
} from "https://www.gstatic.com/firebasejs/12.16.0/firebase-firestore.js";
import { db } from "./firebase.js";

export function subscribeRelevantNotifications(session, callback, onError = console.error) {
  const { user, course } = session;
  const collectionRef = collection(db, "notifications");
  const queries = [
    query(collectionRef, where("audience", "==", "all"), where("active", "==", true)),
    query(collectionRef, where("audience", "==", "course"), where("active", "==", true), where("courses", "array-contains", course)),
    query(collectionRef, where("audience", "==", "user"), where("active", "==", true), where("userUids", "array-contains", user.uid))
  ];

  const groups = new Map();
  const emit = () => {
    const merged = new Map();
    groups.forEach((docs) => docs.forEach((item) => merged.set(item.id, item)));
    const result = Array.from(merged.values())
      .filter((item) => item.active !== false)
      .filter((item) => !item.expiresAt || item.expiresAt.toDate() > new Date())
      .sort((a, b) => (b.createdAt?.toMillis?.() || 0) - (a.createdAt?.toMillis?.() || 0));
    callback(result);
  };

  const unsubscribers = queries.map((q, index) => onSnapshot(q, (snapshot) => {
    groups.set(index, snapshot.docs.map((item) => ({ id: item.id, ...item.data() })));
    emit();
  }, onError));

  return () => unsubscribers.forEach((unsubscribe) => unsubscribe());
}

export async function getReadNotificationIds(uid) {
  const snapshot = await getDocs(collection(db, "users", uid, "notificationReads"));
  return new Set(snapshot.docs.filter((item) => item.data().read === true).map((item) => item.id));
}

export async function markNotificationRead(uid, notificationId) {
  await setDoc(doc(db, "users", uid, "notificationReads", notificationId), {
    notificationId,
    read: true,
    readAt: serverTimestamp()
  }, { merge: true });
}

export async function markNotificationsRead(uid, notificationIds) {
  const ids = Array.from(new Set(notificationIds));
  for (let offset = 0; offset < ids.length; offset += 450) {
    const batch = writeBatch(db);
    ids.slice(offset, offset + 450).forEach((id) => {
      batch.set(doc(db, "users", uid, "notificationReads", id), {
        notificationId: id,
        read: true,
        readAt: serverTimestamp()
      }, { merge: true });
    });
    await batch.commit();
  }
}
