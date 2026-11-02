export async function onRequestPost(context) {
  return new Response(JSON.stringify({
    error: "User provisioning is restricted to authorized administrators via the Firebase Console."
  }), {
    status: 403,
    headers: { "content-type": "application/json" }
  });
}
