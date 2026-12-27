import { getServiceAccount, jsonResponse } from "../../../../lib/google-auth.js";

export async function onRequest(context) {
  const { request, env } = context;
  if (request.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const creds = getServiceAccount(env);
  if (!creds) {
    return jsonResponse(
      {
        ok: false,
        error: "Google Service Account is not configured. Please check GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY in Cloudflare Pages environment variables."
      },
      503
    );
  }

  return jsonResponse({
    ok: true,
    status: "connected",
    platform: "cloudflare-pages",
    serviceAccount: creds.client_email,
    projectId: creds.project_id || "awesome-f9dcf",
    rootFolderId: env.DRIVE_ROOT_FOLDER_ID || "1EATjsGNTuP-ju-pmq6Z_O0dQTLZ0zhOu",
    class11FolderId: env.DRIVE_CLASS_11_FOLDER_ID || "146Q9WQnlbVNlkG1yK37tGZdheABsgrvv",
    class12FolderId: env.DRIVE_CLASS_12_FOLDER_ID || "1rRRR2alWfHn3jiSHDGhc1IlC1XB4Gtlx"
  });
}
