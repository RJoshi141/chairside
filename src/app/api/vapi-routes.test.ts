// The tool and webhook routes end to end: signed requests in, rows in the test database out.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db/client";
import { signVapiBody } from "@/lib/vapi";
import { POST as toolsPOST } from "./tools/route";
import { POST as webhookPOST } from "./webhooks/vapi/route";
import { resetActivity } from "../../../test/helpers";

// Routes use the real clock, so pick a Wednesday at least 3 days out (Maya, Jordan and Priya all work).
const WED = (() => {
  for (let d = 3; ; d++) {
    const at = new Date(Date.now() + d * 86_400_000);
    const tz = "America/Los_Angeles";
    if (new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "long" }).format(at) === "Wednesday") {
      return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(at);
    }
  }
})();

const PHONE = "(503) 555-0100";
const E164 = "+15035550100";
let seq = 0;

function signed(url: string, body: unknown, secret = process.env.VAPI_SERVER_SECRET!) {
  const raw = JSON.stringify(body);
  return new Request(url, { method: "POST", body: raw, headers: { "content-type": "application/json", ...signVapiBody(raw, secret) } });
}

/** Sends one tool call through the route and returns the parsed tool result. */
async function tool(vapiCallId: string, name: string, args: unknown, toolCallId = `tc_${++seq}`) {
  const res = await toolsPOST(
    signed("http://localhost/api/tools", {
      message: {
        type: "tool-calls",
        call: { id: vapiCallId },
        assistant: { metadata: { promptVersion: "test-v1" } },
        toolCallList: [{ id: toolCallId, type: "function", function: { name, arguments: args } }],
      },
    }),
  );
  expect(res.status).toBe(200);
  const { results } = await res.json();
  expect(results).toHaveLength(1);
  expect(results[0].toolCallId).toBe(toolCallId);
  return { ...results[0], output: results[0].result ? JSON.parse(results[0].result) : undefined };
}

const webhook = (body: unknown) => webhookPOST(signed("http://localhost/api/webhooks/vapi", body));

const endOfCall = (vapiCallId: string, extra: object = {}) => ({
  message: {
    type: "end-of-call-report",
    call: { id: vapiCallId },
    endedReason: "customer-ended-call",
    startedAt: "2026-12-10T18:00:00.000Z",
    endedAt: "2026-12-10T18:03:00.000Z",
    cost: 0.21,
    artifact: { messages: [{ role: "bot", message: "Thanks for calling Fern & Fade." }] },
    ...extra,
  },
});

const callRow = (vapiCallId: string) =>
  db.selectFrom("calls").selectAll().where("vapi_call_id", "=", vapiCallId).executeTakeFirstOrThrow();
const count = async (table: "appointments" | "callbacks" | "calls" | "webhook_events") =>
  Number((await db.selectFrom(table).select((eb) => eb.fn.countAll().as("n")).executeTakeFirstOrThrow()).n);

/** Availability then booking, the way the agent does it. */
async function bookFirstSlot(vapiCallId: string, service = "womens-cut", toolCallId?: string) {
  const avail = await tool(vapiCallId, "check_availability", { service, date_from: WED });
  expect(avail.output.ok).toBe(true);
  const slot = avail.output.slots[0];
  return tool(
    vapiCallId,
    "book_appointment",
    { service, stylist: slot.stylist, starts_at: slot.startsAt, client_name: "Sam Rivera", client_phone: PHONE },
    toolCallId,
  );
}

beforeEach(resetActivity);
afterAll(() => db.destroy());

describe("auth", () => {
  it("rejects unsigned and wrongly signed requests without touching the database", async () => {
    const body = { message: { type: "tool-calls", call: { id: "call_x" }, toolCallList: [] } };
    const unsigned = new Request("http://localhost/api/tools", { method: "POST", body: JSON.stringify(body) });
    expect((await toolsPOST(unsigned)).status).toBe(401);
    expect((await toolsPOST(signed("http://localhost/api/tools", body, "wrong"))).status).toBe(401);
    expect((await webhookPOST(signed("http://localhost/api/webhooks/vapi", endOfCall("call_x"), "wrong"))).status).toBe(401);
    expect(await count("calls")).toBe(0);
  });
});

describe("tool calls", () => {
  it("books from an offered slot and ties the booking to the call", async () => {
    const r = await bookFirstSlot("call_book");
    expect(r.output).toMatchObject({ ok: true, alreadyBooked: false, appointment: { service: "Women's cut" } });

    const call = await callRow("call_book");
    expect(call).toMatchObject({ prompt_version: "test-v1", outcome: "booked", caller_name: "Sam Rivera", caller_phone: E164 });
    expect(call.client_id).not.toBeNull();
    const appt = await db.selectFrom("appointments").selectAll().executeTakeFirstOrThrow();
    expect(appt.call_id).toBe(call.id);
  });

  it("returns the original booking when Vapi retries the same tool call", async () => {
    const first = await bookFirstSlot("call_retry", "womens-cut", "tc_same");
    const again = await bookFirstSlot("call_retry", "womens-cut", "tc_same");
    expect(again.output).toMatchObject({ ok: true, alreadyBooked: true });
    expect(again.output.appointment.id).toBe(first.output.appointment.id);
    expect(await count("appointments")).toBe(1);
  });

  it("refuses consult-only services whatever the agent sends", async () => {
    const r = await tool("call_consult", "book_appointment", {
      service: "color-correction", stylist: "Maya", starts_at: `${WED}T18:00:00.000Z`,
      client_name: "Sam Rivera", client_phone: PHONE,
    });
    expect(r.output).toMatchObject({ ok: false, error: "requires_consult" });
    expect(await count("appointments")).toBe(0);
    expect((await callRow("call_consult")).outcome).toBeNull();
  });

  it("refuses a time that check_availability wouldn't offer", async () => {
    const r = await tool("call_invent", "book_appointment", {
      service: "womens-cut", stylist: "Maya", starts_at: `${WED}T18:07:00.000Z`, // off the 15 minute grid
      client_name: "Sam Rivera", client_phone: PHONE,
    });
    expect(r.output).toMatchObject({ ok: false, error: "slot_unavailable" });
  });

  it("reports bad arguments and unknown tools to the agent instead of failing the request", async () => {
    const bad = await tool("call_args", "check_availability", { service: "fade", date_from: "next tuesday" });
    expect(bad.output).toMatchObject({ ok: false, error: "invalid_input" });
    expect(bad.output.message).toContain("date_from");
    const unknown = await tool("call_args", "book_everything", {});
    expect(unknown.output).toMatchObject({ ok: false, error: "invalid_input" });
  });

  it("marks a free consult booking as consult_booked, and a real booking outranks it", async () => {
    await bookFirstSlot("call_mix", "consult");
    expect((await callRow("call_mix")).outcome).toBe("consult_booked");
    await bookFirstSlot("call_mix", "mens-cut");
    expect((await callRow("call_mix")).outcome).toBe("booked");
  });

  it("finds and cancels an appointment by phone", async () => {
    await bookFirstSlot("call_a");
    const found = await tool("call_b", "find_appointments", { client_phone: "503-555-0100" });
    expect(found.output).toMatchObject({ ok: true, clientName: "Sam Rivera" });
    const id = found.output.appointments[0].id;

    const cancelled = await tool("call_b", "cancel_appointment", { appointment_id: id, client_phone: PHONE });
    expect(cancelled.output).toMatchObject({ ok: true, alreadyCancelled: false });
    expect((await callRow("call_b")).outcome).toBe("cancelled");
  });

  it("queues one callback per call and reason, even on retry", async () => {
    const args = {
      client_name: "Alex Kim", client_phone: "5035550199", reason: "consult_declined",
      service: "color-correction", details: "Box-dye black, wants platinum. Didn't want a consult this week.",
    };
    const first = await tool("call_cb", "request_callback", args);
    const again = await tool("call_cb", "request_callback", args);
    expect(first.output).toMatchObject({ ok: true, alreadyQueued: false });
    expect(again.output).toMatchObject({ ok: true, alreadyQueued: true, callbackId: first.output.callbackId });
    expect(await count("callbacks")).toBe(1);
    expect((await callRow("call_cb")).outcome).toBe("callback_queued");
  });
});

describe("webhooks", () => {
  it("applies an end-of-call report once, however many times it arrives", async () => {
    await bookFirstSlot("call_end");
    const first = await webhook(endOfCall("call_end"));
    const again = await webhook(endOfCall("call_end"));
    expect(await first.json()).toMatchObject({ ok: true, duplicate: false });
    expect(await again.json()).toMatchObject({ ok: true, duplicate: true });
    expect(await count("webhook_events")).toBe(1);

    const call = await callRow("call_end");
    expect(call).toMatchObject({ outcome: "booked", ended_reason: "customer-ended-call", cost_cents: 21 });
    expect(call.transcript).toEqual([{ role: "bot", message: "Thanks for calling Fern & Fade." }]);
    expect(await count("callbacks")).toBe(0); // booked calls don't need a callback
  });

  it("queues a callback for a call that ended with nothing captured", async () => {
    await tool("call_nothing", "find_appointments", { client_phone: "5035550123" }); // unknown caller
    await webhook(endOfCall("call_nothing", { analysis: { summary: "Asked about prices, hung up." } }));
    expect((await callRow("call_nothing")).outcome).toBe("no_outcome");
    const cb = await db.selectFrom("callbacks").selectAll().executeTakeFirstOrThrow();
    expect(cb).toMatchObject({ reason: "no_booking", caller_phone: "+15035550123", details: "Asked about prices, hung up." });
  });

  it("doesn't queue a callback when there's no number to call", async () => {
    await webhook(endOfCall("call_anon"));
    expect((await callRow("call_anon")).outcome).toBe("no_outcome");
    expect(await count("callbacks")).toBe(0);
  });

  it("creates the call from whichever message arrives first, with its prompt version", async () => {
    await webhook({
      message: {
        type: "status-update", status: "in-progress", call: { id: "call_status" },
        assistant: { metadata: { promptVersion: "test-v2" } },
      },
    });
    await webhook({ message: { type: "status-update", status: "in-progress", call: { id: "call_status" } } });
    expect(await count("webhook_events")).toBe(1);
    expect((await callRow("call_status")).prompt_version).toBe("test-v2");
  });

  it("acknowledges message types it doesn't store", async () => {
    const res = await webhook({ message: { type: "speech-update", call: { id: "call_x" } } });
    expect(await res.json()).toMatchObject({ ok: true, ignored: "speech-update" });
    expect(await count("calls")).toBe(0);
  });
});
