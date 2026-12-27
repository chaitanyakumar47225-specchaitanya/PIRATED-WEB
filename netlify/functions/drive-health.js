export const handler = async () => ({
  statusCode: 426,
  headers: {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  },
  body: JSON.stringify({
    error: "This older APK version is no longer supported. Please download the latest PIRATED WEB APK at https://pirated.silent-key.in/PIRATED.apk",
    code: "APK_UPDATE_REQUIRED",
    downloadUrl: "https://pirated.silent-key.in/PIRATED.apk"
  })
});
