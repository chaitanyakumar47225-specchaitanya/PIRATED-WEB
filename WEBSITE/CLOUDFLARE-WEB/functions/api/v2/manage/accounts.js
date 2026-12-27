import {
  getGoogleAccessToken,
  getServiceAccount,
  jsonResponse, checkMinApkVersion,
  verifyFirebaseIdToken
} from "../../../../lib/google-auth.js";

const AUTH_DOMAIN = "users.awesome-f9dcf.web.app";
const ADMIN_SCOPES = [
  "https://www.googleapis.com/auth/identitytoolkit",
  "https://www.googleapis.com/auth/datastore"
];

function randomInt(max) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return arr[0] % max;
}

function generatePassword() {
  const upper = "ABCDEFGHJKLMNPQRSTUVWXYZ";
  const lower = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const symbols = "!@#$%^&*";
  const all = upper + lower + digits + symbols;
  const pwd = [
    upper[randomInt(upper.length)],
    lower[randomInt(lower.length)],
    digits[randomInt(digits.length)],
    symbols[randomInt(symbols.length)]
  ];
  for (let i = 0; i < 8; i++) {
    pwd.push(all[randomInt(all.length)]);
  }
  for (let i = pwd.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [pwd[i], pwd[j]] = [pwd[j], pwd[i]];
  }
  return pwd.join("");
}

function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (val instanceof Date) return { timestampValue: val.toISOString() };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => toFirestoreValue(item)) } };
  }
  if (typeof val === "object") {
    return { mapValue: { fields: toFirestoreFields(val) } };
  }
  return { stringValue: String(val) };
}

function toFirestoreFields(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj || {})) {
    fields[k] = toFirestoreValue(v);
  }
  return fields;
}

function fromFirestoreValue(v) {
  if (!v || typeof v !== "object") return null;
  if ("stringValue" in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return Number(v.doubleValue);
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue?.values || []).map((item) => fromFirestoreValue(item));
  if ("mapValue" in v) return fromFirestoreFields(v.mapValue?.fields || {});
  return null;
}

function fromFirestoreFields(fields = {}) {
  const out = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = fromFirestoreValue(v);
  }
  return out;
}

function sanitizeCoursesAndPayments(rawCourses, fallbackCourse, rawCoursePayments, legacyPaid = false, legacyAmount = "") {
  const courseList = Array.isArray(rawCourses)
    ? [...new Set(rawCourses.map((c) => String(c || "").trim()).filter(Boolean))]
    : [];
  if (!courseList.length && fallbackCourse) {
    courseList.push(String(fallbackCourse).trim());
  }
  if (!courseList.length) {
    courseList.push("11_pcm");
  }

  const coursePayments = {};
  const inputMap = (rawCoursePayments && typeof rawCoursePayments === "object") ? rawCoursePayments : {};
  let anyPaid = false;
  let totalNumericAmount = 0;
  const amountLabels = [];

  for (const cid of courseList) {
    const entry = inputMap[cid] || {};
    const paid = entry.paid !== undefined ? Boolean(entry.paid) : Boolean(legacyPaid && courseList.length === 1);
    const amount = String(entry.amount ?? (courseList.length === 1 ? legacyAmount : "") ?? "").trim().slice(0, 20);
    coursePayments[cid] = { paid, amount, updatedAt: new Date().toISOString() };
    if (paid) {
      anyPaid = true;
      const num = Number(amount.replace(/[^0-9.]/g, ""));
      if (Number.isFinite(num) && num > 0) totalNumericAmount += num;
      else if (amount) amountLabels.push(amount);
    }
  }

  const summaryAmount = totalNumericAmount > 0
    ? String(totalNumericAmount)
    : (amountLabels.join(", ") || String(legacyAmount || "").trim().slice(0, 20));

  return {
    courses: courseList,
    primaryCourse: courseList[0],
    coursePayments,
    paymentPaid: anyPaid,
    paymentAmount: summaryAmount
  };
}

async function firestoreGet(projectId, accessToken, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${accessToken}` }
  });
  if (res.status === 404) return null;
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Firestore read error (${res.status})`);
  return fromFirestoreFields(data.fields);
}

async function firestorePatch(projectId, accessToken, docPath, obj, updateMask = null) {
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const params = new URLSearchParams();
  if (Array.isArray(updateMask)) {
    for (const field of updateMask) params.append("updateMask.fieldPaths", field);
  }
  const url = params.toString() ? `${base}?${params.toString()}` : base;
  const res = await fetch(url, {
    method: "PATCH",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({ fields: toFirestoreFields(obj) })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error?.message || `Firestore write error (${res.status})`);
  return data;
}

async function firestoreDelete(projectId, accessToken, docPath) {
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${docPath}`;
  const res = await fetch(url, {
    method: "DELETE",
    headers: { authorization: `Bearer ${accessToken}` }
  });
  if (res.status === 404) return true;
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error?.message || `Firestore delete error (${res.status})`);
  }
  return true;
}

async function identityToolkitCall(projectId, accessToken, endpoint, payload) {
  const url = `https://identitytoolkit.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/${endpoint}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || `Firebase Auth API error (${res.status})`);
  }
  return data;
}

export async function onRequest(context) {
  const { request, env } = context;
  const verBlock = checkMinApkVersion(request, env);
  if (verBlock) return verBlock;
  if (request.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const creds = getServiceAccount(env);
  if (!creds) {
    return jsonResponse(
      { error: "Google Service Account is not configured in Cloudflare Pages environment variables." },
      503
    );
  }

  const authHeader = request.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return jsonResponse({ error: "Missing or invalid authorization token" }, 401);
  }

  const projectId = creds.project_id || "awesome-f9dcf";
  let decodedUser;
  try {
    decodedUser = await verifyFirebaseIdToken(match[1], projectId);
  } catch (err) {
    return jsonResponse({ error: "Session expired or invalid: " + err.message }, 401);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  try {
    const accessToken = await getGoogleAccessToken(creds, ADMIN_SCOPES);
    const callerData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(decodedUser.uid)}`);
    if (!callerData || callerData.role !== "admin") {
      return jsonResponse({ error: "Administrator privileges required" }, 403);
    }

    const { action } = body || {};

    if (action === "create") {
      const {
        name,
        role = "student",
        course = "11_pcm",
        courses = null,
        coursePayments = null,
        phone = "",
        contactEmail = "",
        paymentPaid = false,
        paymentAmount = ""
      } = body;
      if (role === "admin") {
        return jsonResponse(
          { error: "Administrator accounts cannot be created via API. Provision them directly in Firebase Console." },
          403
        );
      }
      if (!name || String(name).trim().length < 2) {
        return jsonResponse({ error: "Name must be at least 2 characters" }, 400);
      }

      const cleanName = String(name).trim();
      const cleanPhone = String(phone || "").trim().slice(0, 30);
      const cleanContactEmail = String(contactEmail || "").trim().slice(0, 120);
      const normalized = sanitizeCoursesAndPayments(courses, course, coursePayments, paymentPaid, paymentAmount);

      let loginId;
      const loginPrefix = normalized.courses.length > 1
        ? "multi"
        : String(normalized.primaryCourse).replace(/[^a-z0-9]/gi, "").slice(0, 12).toLowerCase() || "course";
      for (let counter = 0; counter < 10; counter++) {
        const randomNum = 1000 + randomInt(9000);
        loginId = `user_${loginPrefix}_${randomNum}`;
        const existing = await firestoreGet(projectId, accessToken, `directory/${encodeURIComponent(loginId)}`);
        if (!existing) break;
      }

      const email = `${loginId}@${AUTH_DOMAIN}`;
      const temporaryPassword = generatePassword();
      const created = await identityToolkitCall(projectId, accessToken, "accounts", {
        email,
        password: temporaryPassword,
        displayName: cleanName
      });
      const uid = created.localId;
      const now = new Date();

      await firestorePatch(projectId, accessToken, `users/${encodeURIComponent(uid)}`, {
        uid,
        loginId,
        email,
        name: cleanName,
        phone: cleanPhone,
        contactEmail: cleanContactEmail,
        paymentPaid: normalized.paymentPaid,
        paymentAmount: normalized.paymentAmount,
        coursePayments: normalized.coursePayments,
        role: "student",
        course: normalized.primaryCourse,
        courses: normalized.courses,
        active: true,
        suspended: false,
        firstLoginCompleted: false,
        createdAt: now,
        updatedAt: now
      });

      await firestorePatch(projectId, accessToken, `directory/${encodeURIComponent(loginId)}`, {
        uid,
        loginId,
        name: cleanName,
        role: "student",
        course: normalized.primaryCourse,
        courses: normalized.courses,
        active: true,
        suspended: false
      });

      return jsonResponse({
        ok: true,
        credentials: {
          loginId,
          temporaryPassword,
          name: cleanName,
          phone: cleanPhone,
          contactEmail: cleanContactEmail,
          paymentPaid: normalized.paymentPaid,
          paymentAmount: normalized.paymentAmount,
          coursePayments: normalized.coursePayments,
          role: "student",
          course: normalized.primaryCourse,
          courses: normalized.courses
        }
      });
    }

    if (action === "updateUser") {
      const { uid, name, phone, contactEmail, courses, coursePayments } = body;
      if (!uid) return jsonResponse({ error: "Target UID required" }, 400);
      const userData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (!userData) return jsonResponse({ error: "User not found" }, 404);

      const cleanName = name !== undefined ? String(name).trim() : (userData.name || "");
      if (cleanName.length < 2) {
        return jsonResponse({ error: "Name must be at least 2 characters" }, 400);
      }
      const cleanPhone = phone !== undefined ? String(phone || "").trim().slice(0, 30) : (userData.phone || "");
      const cleanContactEmail = contactEmail !== undefined ? String(contactEmail || "").trim().slice(0, 120) : (userData.contactEmail || "");
      const normalized = sanitizeCoursesAndPayments(
        courses,
        userData.course || "11_pcm",
        coursePayments !== undefined ? coursePayments : (userData.coursePayments || {}),
        userData.paymentPaid,
        userData.paymentAmount
      );

      const patchData = {
        name: cleanName,
        phone: cleanPhone,
        contactEmail: cleanContactEmail,
        course: normalized.primaryCourse,
        courses: normalized.courses,
        coursePayments: normalized.coursePayments,
        paymentPaid: normalized.paymentPaid,
        paymentAmount: normalized.paymentAmount,
        updatedAt: new Date()
      };
      await firestorePatch(
        projectId,
        accessToken,
        `users/${encodeURIComponent(uid)}`,
        patchData,
        Object.keys(patchData)
      );

      if (userData.loginId) {
        await firestorePatch(
          projectId,
          accessToken,
          `directory/${encodeURIComponent(userData.loginId)}`,
          { name: cleanName, course: normalized.primaryCourse, courses: normalized.courses },
          ["name", "course", "courses"]
        ).catch(() => {});
      }

      return jsonResponse({ ok: true, updated: patchData });
    }

    if (action === "resetPassword") {
      const { uid } = body;
      if (!uid) return jsonResponse({ error: "Target UID required" }, 400);
      const userData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (!userData) return jsonResponse({ error: "User not found" }, 404);

      const temporaryPassword = generatePassword();
      await identityToolkitCall(projectId, accessToken, "accounts:update", {
        localId: uid,
        password: temporaryPassword
      });
      await firestorePatch(
        projectId,
        accessToken,
        `users/${encodeURIComponent(uid)}`,
        { firstLoginCompleted: false, updatedAt: new Date() },
        ["firstLoginCompleted", "updatedAt"]
      );
      return jsonResponse({
        ok: true,
        credentials: {
          loginId: userData.loginId,
          temporaryPassword,
          name: userData.name,
          role: userData.role,
          course: userData.course
        }
      });
    }

    if (action === "setSuspended") {
      const { uid, suspended } = body;
      if (!uid) return jsonResponse({ error: "Target UID required" }, 400);
      const userData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (!userData) return jsonResponse({ error: "User not found" }, 404);

      const isSuspended = Boolean(suspended);
      await identityToolkitCall(projectId, accessToken, "accounts:update", {
        localId: uid,
        disableUser: isSuspended
      });
      await firestorePatch(
        projectId,
        accessToken,
        `users/${encodeURIComponent(uid)}`,
        { suspended: isSuspended, active: !isSuspended, updatedAt: new Date() },
        ["suspended", "active", "updatedAt"]
      );
      if (userData.loginId) {
        await firestorePatch(
          projectId,
          accessToken,
          `directory/${encodeURIComponent(userData.loginId)}`,
          { suspended: isSuspended, active: !isSuspended },
          ["suspended", "active"]
        ).catch(() => {});
      }
      return jsonResponse({ ok: true });
    }

    if (action === "setPayment") {
      const { uid, paymentPaid, paymentAmount } = body;
      if (!uid) return jsonResponse({ error: "Target UID required" }, 400);
      const userData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (!userData) return jsonResponse({ error: "User not found" }, 404);

      const patchData = {
        paymentPaid: Boolean(paymentPaid),
        updatedAt: new Date()
      };
      const mask = ["paymentPaid", "updatedAt"];
      if (paymentAmount !== undefined) {
        patchData.paymentAmount = String(paymentAmount ?? "").trim().slice(0, 20);
        mask.push("paymentAmount");
      }
      await firestorePatch(projectId, accessToken, `users/${encodeURIComponent(uid)}`, patchData, mask);
      return jsonResponse({ ok: true });
    }

    if (action === "delete") {
      const { uid } = body;
      if (!uid) return jsonResponse({ error: "Target UID required" }, 400);
      if (uid === decodedUser.uid) {
        return jsonResponse({ error: "You cannot delete your own administrator account" }, 400);
      }
      const userData = await firestoreGet(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (userData?.role === "admin") {
        return jsonResponse({ error: "Administrator accounts cannot be deleted via API" }, 403);
      }

      try {
        await identityToolkitCall(projectId, accessToken, "accounts:delete", { localId: uid });
      } catch (authErr) {
        if (!String(authErr.message || "").includes("USER_NOT_FOUND")) {
          throw authErr;
        }
      }

      await firestoreDelete(projectId, accessToken, `users/${encodeURIComponent(uid)}/private/referral`).catch(() => {});
      await firestoreDelete(projectId, accessToken, `users/${encodeURIComponent(uid)}`);
      if (userData?.loginId) {
        await firestoreDelete(projectId, accessToken, `directory/${encodeURIComponent(userData.loginId)}`).catch(() => {});
      }
      return jsonResponse({ ok: true, deletedUid: uid });
    }

    return jsonResponse({ error: `Unknown action: ${action}` }, 400);
  } catch (err) {
    console.error("adminUserRequest error:", err);
    return jsonResponse({ error: err.message || "Internal server error" }, 500);
  }
}
