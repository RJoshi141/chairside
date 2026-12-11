import { db } from "@/db/client";
import { ensureCall } from "@/db/calls";
import { runTool } from "@/lib/tool-dispatch";
import { currentShopId } from "@/lib/shop";
import { parseVapiMessage, promptVersionOf, toolCallsOf, verifyVapiSignature } from "@/lib/vapi";

// Vapi "tool-calls" messages. Vapi ignores anything but a 200, so per-tool
// failures go in the results body; only auth and malformed requests get 4xx.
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
  if (message?.type !== "tool-calls" || !message.callId) {
    return Response.json({ error: "expected a tool-calls message with a call id" }, { status: 400 });
  }

  const shopId = currentShopId();
  const callId = await ensureCall(db, { shopId, vapiCallId: message.callId, promptVersion: promptVersionOf(message) });

  // Sequential on purpose: two bookings in one turn shouldn't race each other for the same slot.
  const results = [];
  for (const call of toolCallsOf(message)) {
    try {
      const output = await runTool({ db, shopId, callId, toolCallId: call.id }, call.name, call.args);
      // Expected failures go in `result` so the agent reads the message and recovers.
      results.push({ toolCallId: call.id, result: JSON.stringify(output) });
    } catch (err) {
      console.error(`tool ${call.name} failed`, err);
      results.push({ toolCallId: call.id, error: "Something went wrong on our side. Offer to have the shop call back." });
    }
  }
  return Response.json({ results });
}
