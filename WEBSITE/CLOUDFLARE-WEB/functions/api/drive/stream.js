import { jsonResponse } from "../../../lib/google-auth.js";

export async function onRequest() {
  return jsonResponse(
    {
      error: "This older APK version is no longer supported. Please download the latest PIRATED WEB APK at https://pirated.silent-key.in/PIRATED.apk",
      code: "APK_UPDATE_REQUIRED",
      downloadUrl: "https://pirated.silent-key.in/PIRATED.apk"
    },
    426
  );
}
