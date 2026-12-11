import type { Kysely } from "kysely";
import type { DB } from "@/db/types";
import { checkAvailability } from "@/db/availability";
import { book, cancel, findUpcomingAppointments, reschedule } from "@/db/appointments";
import { noteCaller, queueCallback, recordOutcome } from "@/db/calls";
import { fail, type Fail } from "@/db/result";
import { isToolName, toolArgs, type ToolArgs, type ToolName } from "@/agent/tools";

export interface ToolContext {
  db: Kysely<DB>;
  shopId: string;
  callId: string; // our calls.id
  toolCallId: string; // Vapi's id; the booking idempotency key
  now?: Date;
}

type ToolOutput = ({ ok: true } & object) | Fail;

/**
 * Runs one tool call. Expected failures (bad input, slot gone, consult-only
 * service) come back as { ok: false, error, message } for the agent to act on.
 * Only unexpected errors throw.
 */
export async function runTool(ctx: ToolContext, name: string, rawArgs: unknown): Promise<ToolOutput> {
  if (!isToolName(name)) return fail("invalid_input", `Unknown tool "${name}".`);
  const parsed = toolArgs[name].safeParse(rawArgs);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");
    return fail("invalid_input", `Invalid arguments for ${name}: ${issues}`);
  }
  return handlers[name](ctx, parsed.data as never);
}

type Handler<T extends ToolName> = (ctx: ToolContext, args: ToolArgs<T>) => Promise<ToolOutput>;

const handlers: { [T in ToolName]: Handler<T> } = {
  async check_availability({ db, shopId, now }, a) {
    return checkAvailability(db, {
      shopId,
      serviceSlug: a.service,
      stylistName: a.stylist,
      dateFrom: a.date_from,
      dateTo: a.date_to,
      timeFrom: a.time_from,
      timeTo: a.time_to,
      now,
    });
  },

  async book_appointment(ctx, a) {
    const r = await book(ctx.db, {
      shopId: ctx.shopId,
      serviceSlug: a.service,
      stylistName: a.stylist,
      startsAt: a.starts_at,
      clientName: a.client_name,
      clientPhone: a.client_phone,
      idempotencyKey: ctx.toolCallId,
      callId: ctx.callId,
      now: ctx.now,
    });
    // After book(), so the client row it may have created gets linked to the call.
    await noteCaller(ctx.db, ctx.callId, { name: a.client_name, phone: a.client_phone });
    if (r.ok) await recordOutcome(ctx.db, ctx.callId, r.appointment.serviceSlug === "consult" ? "consult_booked" : "booked");
    return r;
  },

  async find_appointments(ctx, a) {
    await noteCaller(ctx.db, ctx.callId, { phone: a.client_phone });
    return findUpcomingAppointments(ctx.db, { shopId: ctx.shopId, phone: a.client_phone, now: ctx.now });
  },

  async reschedule_appointment(ctx, a) {
    await noteCaller(ctx.db, ctx.callId, { phone: a.client_phone });
    const r = await reschedule(ctx.db, {
      shopId: ctx.shopId,
      appointmentId: a.appointment_id,
      clientPhone: a.client_phone,
      startsAt: a.starts_at,
      stylistName: a.stylist,
      now: ctx.now,
    });
    if (r.ok) await recordOutcome(ctx.db, ctx.callId, "rescheduled");
    return r;
  },

  async cancel_appointment(ctx, a) {
    await noteCaller(ctx.db, ctx.callId, { phone: a.client_phone });
    const r = await cancel(ctx.db, {
      shopId: ctx.shopId,
      appointmentId: a.appointment_id,
      clientPhone: a.client_phone,
      now: ctx.now,
    });
    if (r.ok) await recordOutcome(ctx.db, ctx.callId, "cancelled");
    return r;
  },

  async request_callback(ctx, a) {
    await noteCaller(ctx.db, ctx.callId, { name: a.client_name, phone: a.client_phone });
    const r = await queueCallback(ctx.db, {
      shopId: ctx.shopId,
      callId: ctx.callId,
      callerName: a.client_name,
      callerPhone: a.client_phone,
      reason: a.reason,
      serviceSlug: a.service,
      details: a.details,
    });
    if (r.ok) await recordOutcome(ctx.db, ctx.callId, "callback_queued");
    return r;
  },
};
