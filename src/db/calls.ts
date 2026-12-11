import { sql, type Kysely, type Transaction } from "kysely";
import type { DB } from "./types";
import { fail, pgCode, type Result } from "./result";
import { getServiceBySlug } from "./catalog";
import { normalizeUsPhone } from "@/lib/phone";
import type { EndOfCallReport } from "@/lib/vapi";

type Db = Kysely<DB> | Transaction<DB>;

export type CallOutcome =
  | "booked"
  | "consult_booked"
  | "rescheduled"
  | "cancelled"
  | "callback_queued"
  | "question_answered"
  | "no_outcome";

// A call can do several things; the dashboard shows the one that matters most.
const OUTCOME_RANK: CallOutcome[] = [
  "booked", "consult_booked", "rescheduled", "cancelled", "callback_queued", "question_answered", "no_outcome",
];

/**
 * Returns our call id for a Vapi call, creating the row on first sight. Tool calls
 * and webhooks can arrive in any order, so whichever comes first creates it.
 */
export async function ensureCall(
  db: Db,
  input: { shopId: string; vapiCallId: string; promptVersion: string },
): Promise<string> {
  const row = await db
    .insertInto("calls")
    .values({ shop_id: input.shopId, vapi_call_id: input.vapiCallId, prompt_version: input.promptVersion })
    // No-op update so RETURNING yields the existing row too. The first prompt
    // version recorded wins; a call can't change prompts midway.
    .onConflict((oc) => oc.column("vapi_call_id").doUpdateSet({ vapi_call_id: (eb) => eb.ref("excluded.vapi_call_id") }))
    .returning(["id", "shop_id"])
    .executeTakeFirstOrThrow();
  if (row.shop_id !== input.shopId) throw new Error(`Vapi call ${input.vapiCallId} belongs to another shop`);
  return row.id;
}

/** Keeps the strongest outcome seen so far. */
export async function recordOutcome(db: Db, callId: string, outcome: CallOutcome) {
  const ranks = sql.join(OUTCOME_RANK.map((o) => sql.lit(o)));
  await db
    .updateTable("calls")
    .set({
      outcome: sql<CallOutcome>`case
        when outcome is null or array_position(array[${ranks}], ${outcome}::text) < array_position(array[${ranks}], outcome)
        then ${outcome}::text else outcome end`,
    })
    .where("id", "=", callId)
    .execute();
}

/** Who's on the line, as given to a tool. No caller ID in v1, so this is all we know. */
export async function noteCaller(db: Db, callId: string, caller: { name?: string | null; phone?: string | null }) {
  const phone = caller.phone ? normalizeUsPhone(caller.phone) : null;
  const name = caller.name?.trim() || null;
  if (!phone && !name) return;
  const client = phone
    ? await db
        .selectFrom("calls as c")
        .innerJoin("clients as cl", (j) => j.onRef("cl.shop_id", "=", "c.shop_id").on("cl.phone", "=", phone))
        .select("cl.id")
        .where("c.id", "=", callId)
        .executeTakeFirst()
    : undefined;
  await db
    .updateTable("calls")
    .set((eb) => ({
      caller_name: name ?? eb.ref("caller_name"),
      caller_phone: phone ?? eb.ref("caller_phone"),
      client_id: client?.id ?? eb.ref("client_id"),
    }))
    .where("id", "=", callId)
    .execute();
}

export interface CallbackInput {
  shopId: string;
  callId: string;
  callerName: string;
  callerPhone: string;
  reason: "consult_declined" | "other";
  serviceSlug?: string | null;
  details: string;
}

export type CallbackResult = Result<{ callbackId: string; alreadyQueued: boolean }>;

/** Owner callback request. One per call and reason, so a retried tool call can't queue it twice. */
export async function queueCallback(db: Db, input: CallbackInput): Promise<CallbackResult> {
  const phone = normalizeUsPhone(input.callerPhone);
  if (!phone) return fail("invalid_phone", "That doesn't look like a 10 digit US phone number. Ask the caller to repeat it.");
  const name = input.callerName.trim();
  if (!name) return fail("invalid_input", "Caller name is required for a callback.");
  const details = input.details.trim();
  if (!details) return fail("invalid_input", "Say what the callback is about, in the caller's words where possible.");

  let serviceId: string | null = null;
  if (input.serviceSlug) {
    const service = await getServiceBySlug(db, input.shopId, input.serviceSlug);
    if (!service) return fail("unknown_service", `No service called "${input.serviceSlug}".`);
    serviceId = service.id;
  }
  const client = await db
    .selectFrom("clients")
    .select("id")
    .where("shop_id", "=", input.shopId)
    .where("phone", "=", phone)
    .executeTakeFirst();

  const inserted = await db
    .insertInto("callbacks")
    .values({
      shop_id: input.shopId,
      call_id: input.callId,
      client_id: client?.id ?? null,
      caller_name: name,
      caller_phone: phone,
      reason: input.reason,
      service_id: serviceId,
      details,
    })
    .onConflict((oc) => oc.columns(["call_id", "reason"]).doNothing())
    .returning("id")
    .executeTakeFirst();
  if (inserted) return { ok: true, callbackId: inserted.id, alreadyQueued: false };

  const existing = await db
    .selectFrom("callbacks")
    .select("id")
    .where("call_id", "=", input.callId)
    .where("reason", "=", input.reason)
    .executeTakeFirstOrThrow();
  return { ok: true, callbackId: existing.id, alreadyQueued: true };
}

/**
 * Claims a webhook in the idempotency ledger. Returns false if it was already
 * processed. Run inside the transaction that does the work, so a failure
 * releases the claim and Vapi's retry gets processed.
 */
export async function claimWebhook(
  db: Transaction<DB>,
  input: { shopId: string; provider: string; dedupeKey: string; eventType: string; payload: unknown },
): Promise<boolean> {
  try {
    const row = await db
      .insertInto("webhook_events")
      .values({
        shop_id: input.shopId,
        provider: input.provider,
        dedupe_key: input.dedupeKey,
        event_type: input.eventType,
        payload: JSON.stringify(input.payload),
      })
      .onConflict((oc) => oc.columns(["provider", "dedupe_key"]).doNothing())
      .returning("id")
      .executeTakeFirst();
    return row !== undefined;
  } catch (err) {
    if (pgCode(err) === "23505") return false;
    throw err;
  }
}

/**
 * Applies the end-of-call report. A call that ended with nothing captured goes to
 * the owner's callback queue, as long as we know who to call back.
 */
export async function finishCall(db: Db, callId: string, report: EndOfCallReport) {
  const call = await db
    .updateTable("calls")
    .set((eb) => ({
      started_at: report.startedAt ?? eb.ref("started_at"),
      ended_at: report.endedAt ?? eb.ref("ended_at"),
      ended_reason: report.endedReason,
      summary: report.summary ?? eb.ref("summary"),
      transcript: report.transcript ? JSON.stringify(report.transcript) : eb.ref("transcript"),
      cost_cents: report.costCents,
      outcome: sql<CallOutcome>`coalesce(outcome, 'no_outcome')`,
    }))
    .where("id", "=", callId)
    .returning(["shop_id", "outcome", "caller_name", "caller_phone", "client_id"])
    .executeTakeFirstOrThrow();

  if (call.outcome === "no_outcome" && call.caller_phone) {
    await db
      .insertInto("callbacks")
      .values({
        shop_id: call.shop_id,
        call_id: callId,
        client_id: call.client_id,
        caller_name: call.caller_name,
        caller_phone: call.caller_phone,
        reason: "no_booking",
        details: report.summary ?? "Call ended without a booking.",
      })
      .onConflict((oc) => oc.columns(["call_id", "reason"]).doNothing())
      .execute();
  }
}
