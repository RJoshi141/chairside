import { db } from "@/db/client";
import { claimWebhook, ensureCall, finishCall } from "@/db/calls";
import { currentShopId } from "@/lib/shop";
import { endOfCallReportOf, parseVapiMessage, promptVersionOf, statusOf, verifyVapiSignature } from "@/lib/vapi";

// Vapi server messages other than tool calls. Each handled event is claimed in
// the webhook_events ledger inside the transaction that applies it, so a retry
// of a processed event is a no-op and a failed one can be retried.
export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifyVapiSignature(raw, req.headers, process.env.VAPI_SERVER_SECRET)) {
    return Response.json({ error: "invalid signature" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return Response.json({ error: "invalid JSON" }, { status: 400 });
  }
  const message = parseVapiMessage(body);
  if (!message) return Response.json({ error: "missing message" }, { status: 400 });

  const status = statusOf(message);
  const dedupeKey =
    message.type === "end-of-call-report" ? `${message.callId}:end-of-call-report`
    : message.type === "status-update" && status ? `${message.callId}:status-update:${status}`
    : null;
  // Other message types (transcripts, speech updates) aren't stored. 200 so Vapi doesn't retry.
  if (!dedupeKey || !message.callId) return Response.json({ ok: true, ignored: message.type });

  const shopId = currentShopId();
  const vapiCallId = message.callId;
  const processed = await db.transaction().execute(async (trx) => {
    const claimed = await claimWebhook(trx, {
      shopId, provider: "vapi", dedupeKey, eventType: message.type, payload: message.raw,
    });
    if (!claimed) return false;
    const callId = await ensureCall(trx, { shopId, vapiCallId, promptVersion: promptVersionOf(message) });
    if (message.type === "end-of-call-report") await finishCall(trx, callId, endOfCallReportOf(message));
    return true;
  });
  return Response.json({ ok: true, duplicate: !processed });
}
