// Pay by AgentLabs — pay.agentlabs.cc is the single public Stripe webhook
// host (platform T6 cutover, VibeTechnologies/platform#418). This Pages
// Function proxies POST /stripe/webhook to the platform-service
// (https://platform.agentlabs.cc/webhooks/stripe), forwarding the request
// body as a raw byte stream and all headers unchanged (incl.
// Stripe-Signature) — Stripe signature verification depends on the
// byte-exact body, so the body is never parsed or re-serialized here.
const TARGET = "https://platform.agentlabs.cc/webhooks/stripe";

export async function onRequest(context) {
  if (context.request.method !== "POST") {
    return new Response(null, { status: 405 });
  }
  const headers = new Headers(context.request.headers);
  headers.delete("host");
  return fetch(TARGET, {
    method: "POST",
    headers,
    body: context.request.body,
    duplex: "half",
    redirect: "manual",
  });
}
