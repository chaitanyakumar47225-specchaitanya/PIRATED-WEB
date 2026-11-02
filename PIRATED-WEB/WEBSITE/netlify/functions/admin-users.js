import admin from "firebase-admin";

const AUTH_DOMAIN = "users.awesome-f9dcf.web.app";

function getServiceAccount() {
  if (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) {
    return {
      project_id: process.env.GOOGLE_CLOUD_PROJECT_ID || "awesome-f9dcf",
      client_email: process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL,
      private_key: process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY.replace(/\\n/g, "\n")
    };
  }
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT || process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  if (raw) {
    try { return JSON.parse(raw); } catch (e) { console.error("JSON parse error:", e); }
  }
  return null;
}

function getAdminApp() {
  if (admin.apps.length) return admin.app();
  const creds = getServiceAccount();
  if (!creds) return null;
  try {
    return admin.initializeApp({
      credential: admin.credential.cert(creds),
      projectId: creds.project_id || "awesome-f9dcf"
    });
  } catch (err) {
    console.error("Failed to initialize Firebase Admin:", err);
    return null;
  }
}

function generatePassword() {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%^&*";
  const all = upper + lower + digits + symbols;
  let pwd = [
    upper[Math.floor(Math.random() * upper.length)],
    lower[Math.floor(Math.random() * lower.length)],
    digits[Math.floor(Math.random() * digits.length)],
    symbols[Math.floor(Math.random() * symbols.length)]
  ];
  for (let i = 0; i < 8; i++) {
    pwd.push(all[Math.floor(Math.random() * all.length)]);
  }
  return pwd.sort(() => Math.random() - 0.5).join("");
}

export async function handler(event) {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, body: JSON.stringify({ error: "Method not allowed" }) };
  }

  const app = getAdminApp();
  if (!app) {
    return {
      statusCode: 503,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        error: "Google Service Account is not configured. Please ensure GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY are set."
      })
    };
  }

  const authHeader = event.headers.authorization || event.headers.Authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return { statusCode: 401, body: JSON.stringify({ error: "Missing or invalid authorization token" }) };
  }

  const token = match[1];
  let decodedUser;
  try {
    decodedUser = await admin.auth().verifyIdToken(token);
  } catch (err) {
    return { statusCode: 401, body: JSON.stringify({ error: "Session expired or invalid: " + err.message }) };
  }

  const db = admin.firestore();
  const callerDoc = await db.collection("users").doc(decodedUser.uid).get();
  if (!callerDoc.exists || callerDoc.data()?.role !== "admin") {
    return { statusCode: 403, body: JSON.stringify({ error: "Administrator privileges required" }) };
  }

  let body;
  try {
    body = JSON.parse(event.body || "{}");
  } catch {
    return { statusCode: 400, body: JSON.stringify({ error: "Invalid JSON body" }) };
  }

  const { action } = body;

  try {
    if (action === "create") {
      const { name, role = "student", course = "11_pcm" } = body;
      if (!name || name.trim().length < 2) {
        return { statusCode: 400, body: JSON.stringify({ error: "Name must be at least 2 characters" }) };
      }

      let loginId;
      let counter = 0;
      do {
        const randomNum = Math.floor(1000 + Math.random() * 9000);
        loginId = role === "admin"
          ? `admin_${randomNum}`
          : `user_${course.replace(/[^a-z0-9]/g, "")}_${randomNum}`;
        const existing = await db.collection("directory").doc(loginId).get();
        if (!existing.exists) break;
        counter++;
      } while (counter < 10);

      const email = `${loginId}@${AUTH_DOMAIN}`;
      const temporaryPassword = generatePassword();

      const userRecord = await admin.auth().createUser({
        email,
        password: temporaryPassword,
        displayName: name.trim()
      });

      const now = admin.firestore.FieldValue.serverTimestamp();
      await db.collection("users").doc(userRecord.uid).set({
        uid: userRecord.uid,
        loginId,
        email,
        name: name.trim(),
        role,
        course,
        active: true,
        suspended: false,
        firstLoginCompleted: false,
        createdAt: now,
        updatedAt: now
      });

      await db.collection("directory").doc(loginId).set({
        uid: userRecord.uid,
        loginId,
        name: name.trim(),
        role,
        course,
        active: true,
        suspended: false
      });

      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ok: true,
          credentials: {
            loginId,
            temporaryPassword,
            name: name.trim(),
            role,
            course
          }
        })
      };
    } else if (action === "resetPassword") {
      const { uid } = body;
      if (!uid) return { statusCode: 400, body: JSON.stringify({ error: "Target UID required" }) };

      const userDoc = await db.collection("users").doc(uid).get();
      if (!userDoc.exists) return { statusCode: 404, body: JSON.stringify({ error: "User not found" }) };

      const userData = userDoc.data();
      const temporaryPassword = generatePassword();

      await admin.auth().updateUser(uid, { password: temporaryPassword });
      await db.collection("users").doc(uid).update({
        firstLoginCompleted: false,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ok: true,
          credentials: {
            loginId: userData.loginId,
            temporaryPassword,
            name: userData.name,
            role: userData.role,
            course: userData.course
          }
        })
      };
    } else if (action === "setSuspended") {
      const { uid, suspended } = body;
      if (!uid) return { statusCode: 400, body: JSON.stringify({ error: "Target UID required" }) };

      const userDoc = await db.collection("users").doc(uid).get();
      if (!userDoc.exists) return { statusCode: 404, body: JSON.stringify({ error: "User not found" }) };

      const userData = userDoc.data();
      await admin.auth().updateUser(uid, { disabled: Boolean(suspended) });
      await db.collection("users").doc(uid).update({
        suspended: Boolean(suspended),
        active: !suspended,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      if (userData.loginId) {
        await db.collection("directory").doc(userData.loginId).update({
          suspended: Boolean(suspended),
          active: !suspended
        }).catch(() => {});
      }

      return {
        statusCode: 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ok: true })
      };
    } else {
      return { statusCode: 400, body: JSON.stringify({ error: `Unknown action: ${action}` }) };
    }
  } catch (err) {
    console.error("adminUserRequest error:", err);
    return {
      statusCode: 500,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ error: err.message || "Internal server error" })
    };
  }
}
